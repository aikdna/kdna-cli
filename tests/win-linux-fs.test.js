'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Writable } = require('node:stream');

const {
  readAssetBytes,
  readBoundedFile,
  saveNewAsset,
  normalizePathForPlatform,
  canonicalPathKey,
  isSameCanonicalPath,
  isPathInsideRoot,
  validateExplicitFilePath,
} = require('../src/authored-input.js');
const { writeAtomicFile, activateAsset } = require('../src/activate.js');
const { readPasswordSource } = require('../src/protect.js');
const { run } = require('../src/public-cli.js');
const { ERROR_CODES } = require('../src/human.js');

async function invoke(argv) {
  const chunks = [];
  const stdout = new Writable({
    write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
  });
  const code = await run(argv, stdout);
  const text = Buffer.concat(chunks).toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { code, text, json };
}

test('Windows path normalization handles drive case, mixed separators, UNC paths, and junction escapes', () => {
  const identityRealpath = p => p;
  assert.equal(
    normalizePathForPlatform('c:/Users/Alice/../Alice/work.kdna', 'win32'),
    'c:\\Users\\Alice\\work.kdna',
  );
  assert.equal(
    isSameCanonicalPath('C:\\Team\\Work.kdna', 'c:/team/./sub/../work.kdna', {
      platform: 'win32',
      realpathSync: identityRealpath,
    }),
    true,
  );
  assert.equal(
    isSameCanonicalPath('C:\\Team\\Work.kdna', 'D:\\Team\\Work.kdna', {
      platform: 'win32',
      realpathSync: identityRealpath,
    }),
    false,
  );

  // UNC path equivalence across slash style and case, and cross-share isolation
  assert.equal(
    isSameCanonicalPath('\\\\FileServer\\KDNA\\assets\\demo.kdna', '//fileserver/kdna/assets/./demo.kdna', {
      platform: 'win32',
      realpathSync: identityRealpath,
    }),
    true,
  );
  assert.equal(
    isPathInsideRoot('\\\\FileServer\\ShareA\\vault', '\\\\FileServer\\ShareB\\vault\\demo.kdna', {
      platform: 'win32',
      realpathSync: identityRealpath,
    }),
    false,
  );

  // Simulated Windows Junction / symlink escape across drives or outside allowed root
  const mockLstat = target => ({
    isSymbolicLink: () => target.toLowerCase().endsWith('link.kdna'),
    isDirectory: () => false,
    isFile: () => !target.toLowerCase().endsWith('link.kdna'),
  });
  const mockRealpath = target => {
    const low = target.toLowerCase();
    if (low.includes('\\junction\\')) return 'D:\\Outside\\secret.kdna';
    return target;
  };

  assert.equal(
    isPathInsideRoot('C:\\Allowed\\Workspace', 'C:\\Allowed\\Workspace\\sub\\ok.kdna', {
      platform: 'win32',
      realpathSync: mockRealpath,
    }),
    true,
  );
  assert.equal(
    isPathInsideRoot('C:\\Allowed\\Workspace', 'C:\\Allowed\\Workspace\\junction\\secret.kdna', {
      platform: 'win32',
      realpathSync: mockRealpath,
    }),
    false,
  );

  const escaped = validateExplicitFilePath('C:\\Allowed\\Workspace\\junction\\secret.kdna', {
    platform: 'win32',
    lstatSync: mockLstat,
    realpathSync: mockRealpath,
    allowedRoot: 'C:\\Allowed\\Workspace',
  });
  assert.equal(escaped.ok, false);
  assert.equal(escaped.reason, 'symlink_escape_refused');

  const leafSymlink = validateExplicitFilePath('C:\\Allowed\\Workspace\\link.kdna', {
    platform: 'win32',
    lstatSync: mockLstat,
    realpathSync: mockRealpath,
    allowedRoot: 'C:\\Allowed\\Workspace',
  });
  assert.equal(leafSymlink.ok, false);
  assert.equal(leafSymlink.reason, 'symlink_refused');

  const validWin = validateExplicitFilePath('c:/Allowed/Workspace/sub/ok.kdna', {
    platform: 'win32',
    lstatSync: mockLstat,
    realpathSync: mockRealpath,
    allowedRoot: 'C:\\Allowed\\Workspace',
  });
  assert.equal(validWin.ok, true);
  assert.equal(validWin.canonicalKey, 'c:\\allowed\\workspace\\sub\\ok.kdna');
  assert.equal(canonicalPathKey('C:\\Allowed\\Workspace\\', { platform: 'win32', realpathSync: mockRealpath }), 'c:\\allowed\\workspace');
});

test('readBoundedFile, readAssetBytes, readPasswordSource, saveNewAsset, and --allow-read stay fail-closed on symlinks and directories', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-fs-security-'));
  try {
    const draftPath = path.join(dir, 'sample.draft.json');
    const assetPath = path.join(dir, 'sample.kdna');
    const draft = {
      format: 'kdna.draft/1',
      asset: { id: 'fs-sec-demo', version: '1.0.0', language: 'en', title: 'FS Security Demo', summary: 'Tests symlink and path hardening.' },
      highest_question: 'Does file loading fail closed on symlinks?',
      scope: 'Local filesystem security tests.',
      boundaries: ['Test fixture only.'],
      actors: [{ id: 'author', name: 'Test Author' }],
      judgments: [{
        id: 'j:1',
        focus: 'Reject symlinks on asset read',
        statement: 'Refuse symlinked asset targets before reading content.',
        applies_when: 'Loading a local .kdna asset.',
        method: { term: 'observation', summary: 'Verified symlink rejection in local filesystem checks.' },
      }],
    };
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2) + '\n');
    const created = await invoke(['create', '--draft', draftPath, '--output', assetPath, '--allow-create']);
    assert.equal(created.code, 0, created.text);

    const leafSymlink = path.join(dir, 'symlink-asset.kdna');
    fs.symlinkSync(assetPath, leafSymlink);

    // Leaf symlink rejected even if O_NOFOLLOW is 0 (simulating Windows)
    await assert.rejects(
      readBoundedFile(leafSymlink, 25 * 1024 * 1024, 'KDNA_ASSET_INPUT_INVALID', () => {}, { openFlags: fs.constants.O_RDONLY }),
      /KDNA_ASSET_INPUT_INVALID/,
    );
    await assert.rejects(readAssetBytes(leafSymlink), /KDNA_ASSET_INPUT_INVALID/);

    // TOCTOU swap between lstat and handle.stat (dev/ino mismatch) is rejected even when O_NOFOLLOW=0
    const mockFsPromises = {
      async lstat() { return { isSymbolicLink: () => false, isFile: () => true, size: 10, dev: 1, ino: 100 }; },
      async open() {
        return {
          async stat() { return { isFile: () => true, size: 10, dev: 1, ino: 200 }; },
          async read() { return { bytesRead: 0 }; },
          async close() {},
        };
      },
    };
    await assert.rejects(
      readBoundedFile(assetPath, 1024, 'KDNA_ASSET_INPUT_INVALID', () => {}, { fsPromises: mockFsPromises, openFlags: 0 }),
      /KDNA_ASSET_INPUT_INVALID/,
    );

    // CLI read --allow-read refuses symlink leaf and directory (zero directory scanning)
    const readLink = await invoke(['read', leafSymlink, '--mode', 'catalog', '--allow-read']);
    assert.equal(readLink.code, 1);
    assert.equal(readLink.json.code, 'KDNA_ASSET_INPUT_INVALID');

    const readDir = await invoke(['read', dir, '--mode', 'catalog', '--allow-read']);
    assert.equal(readDir.code, 1);
    assert.equal(readDir.json.code, 'KDNA_ASSET_INPUT_INVALID');

    // Null-byte path rejected at CLI argument parsing
    const badPathArg = await invoke(['read', `${assetPath}\0evil`, '--allow-read']);
    assert.equal(badPathArg.code, 2);
    assert.equal(badPathArg.json.code, 'KDNA_ARGUMENT_INVALID');

    // readPasswordSource refuses symlinked password files and oversized password files (>4096 bytes)
    const pwFile = path.join(dir, 'pw.txt');
    const pwLink = path.join(dir, 'pw-link.txt');
    const pwHuge = path.join(dir, 'pw-huge.txt');
    fs.writeFileSync(pwFile, 'passphrase-123\n');
    fs.symlinkSync(pwFile, pwLink);
    fs.writeFileSync(pwHuge, 'A'.repeat(4097) + '\n');
    assert.throws(() => readPasswordSource({ file: pwLink }), { code: 'KDNA_PASSWORD_SOURCE_UNREADABLE' });
    assert.throws(() => readPasswordSource({ file: pwHuge }), { code: 'KDNA_PASSWORD_INVALID' });

    // saveNewAsset refuses existing leaf symlink
    await assert.rejects(saveNewAsset(leafSymlink, Buffer.from('x')), { message: 'KDNA_OUTPUT_EXISTS' });

    // Symlinked parent alias for real regular file loads cleanly via realpathSync check,
    // while activateAsset detects incoming === target across the symlinked alias!
    const outsideDir = path.join(dir, 'outside');
    fs.mkdirSync(outsideDir);
    const parentAlias = path.join(outsideDir, 'alias-dir');
    fs.symlinkSync(dir, parentAlias);
    const aliasedAsset = path.join(parentAlias, 'sample.kdna');

    const readViaAlias = await invoke(['read', aliasedAsset, '--mode', 'catalog', '--allow-read']);
    assert.equal(readViaAlias.code, 0, readViaAlias.text);

    assert.equal(isSameCanonicalPath(assetPath, aliasedAsset), true);
    assert.equal(isPathInsideRoot(outsideDir, aliasedAsset), false);

    const selfActivate = await activateAsset({
      incomingFile: aliasedAsset,
      targetFile: assetPath,
      readAssetBytes,
      admitWhole: async () => ({ status: 'rejected' }),
      viewOf: () => null,
      assertActive: () => {},
    });
    assert.equal(selfActivate.status, 'rejected');
    assert.equal(selfActivate.code, 'KDNA_ARGUMENT_CONFLICT');
    assert.equal(selfActivate.reason, 'incoming_equals_target');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('activate replaces read-only 0o400 targets cleanly on POSIX and handles Windows EEXIST/EPERM/EBUSY fallback & rollback', async () => {
  // 1. Real POSIX: replacing an existing 0o400 live target and reusing 0o400 archive backup
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-activate-ro-'));
  try {
    const makeDraft = ver => JSON.stringify({
      format: 'kdna.draft/1',
      asset: { id: 'ro-replace-demo', asset_uid: 'uid:ro-replace-demo', version: ver, language: 'en', title: 'Read-only Replace', summary: 'Tests 0o400 replacement.' },
      highest_question: 'Can activate replace a read-only target?',
      scope: 'Activation test scope.',
      boundaries: ['Test only.'],
      actors: [{ id: 'author', name: 'Test Author' }],
      judgments: [{ id: 'j:1', focus: 'Check replacement', statement: `Version ${ver}`, applies_when: 'Testing.', method: { term: 'observation', summary: 'Observed read-only target replacement.' } }],
    }, null, 2) + '\n';

    const d1 = path.join(dir, 'd1.json');
    const d2 = path.join(dir, 'd2.json');
    const c1 = path.join(dir, 'c1.kdna');
    const c2 = path.join(dir, 'c2.kdna');
    const live = path.join(dir, 'live.kdna');
    fs.writeFileSync(d1, makeDraft('1.0.0'));
    fs.writeFileSync(d2, makeDraft('1.1.0'));
    assert.equal((await invoke(['create', '--draft', d1, '--output', c1, '--allow-create'])).code, 0);
    assert.equal((await invoke(['create', '--draft', d2, '--output', c2, '--allow-create'])).code, 0);

    assert.equal((await invoke(['activate', c1, '--target', live])).code, 0);
    fs.chmodSync(live, 0o400);

    const act2 = await invoke(['activate', c2, '--target', live]);
    assert.equal(act2.code, 0, act2.text);
    assert.equal(act2.json.status, 'activated');
    assert.equal(act2.json.previous.archive_mode, '0400');
    assert.equal(fs.statSync(act2.json.previous.archived_to).mode & 0o777, 0o400);

    // Re-activating back and forth reuses existing 0o400 archive without error
    const restore1 = await invoke(['activate', '--restore', act2.json.previous.archived_to, '--target', live]);
    assert.equal(restore1.code, 0, restore1.text);
    const act2Again = await invoke(['activate', c2, '--target', live]);
    assert.equal(act2Again.code, 0, act2Again.text);
    assert.equal(act2Again.json.previous.archive_reused, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 2. Simulated win32 writeAtomicFile: stage writable, chmod 0o400 after rename, EPERM/EEXIST retry & rollback
  function makeMockWinFs(initialFiles = new Map(), behavior = {}) {
    const files = new Map(initialFiles);
    const chmodCalls = [];
    const renameCalls = [];
    let renameAttempts = 0;

    const fsPromises = {
      async open(filePath, flags, mode) {
        if (flags === 'wx' && files.has(filePath)) {
          throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        }
        const entry = { bytes: Buffer.alloc(0), mode };
        files.set(filePath, entry);
        return {
          async writeFile(buf) { entry.bytes = Buffer.from(buf); },
          async sync() {},
          async chmod(m) { entry.mode = m; chmodCalls.push({ filePath, mode: m }); },
          async close() {},
        };
      },
      async lstat(filePath) {
        const entry = files.get(filePath);
        if (!entry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return {
          mode: entry.mode,
          isSymbolicLink: () => Boolean(entry.isSymlink),
          isFile: () => !entry.isSymlink,
        };
      },
      async chmod(filePath, mode) {
        const entry = files.get(filePath);
        if (!entry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        entry.mode = mode;
        chmodCalls.push({ filePath, mode });
      },
      async rename(src, dst) {
        renameAttempts += 1;
        renameCalls.push({ src, dst, attempt: renameAttempts });
        if (behavior.onRename) {
          const overrideErr = behavior.onRename({ src, dst, attempt: renameAttempts, files });
          if (overrideErr) throw overrideErr;
        }
        const srcEntry = files.get(src);
        if (!srcEntry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        const dstEntry = files.get(dst);
        if (dstEntry && (dstEntry.mode & 0o200) === 0) {
          throw Object.assign(new Error('EPERM: read-only destination'), { code: 'EPERM' });
        }
        files.delete(src);
        files.set(dst, srcEntry);
      },
      async unlink(filePath) {
        const entry = files.get(filePath);
        if (!entry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        if ((entry.mode & 0o200) === 0) {
          throw Object.assign(new Error('EPERM: read-only unlink'), { code: 'EPERM' });
        }
        files.delete(filePath);
      },
    };
    return { files, chmodCalls, renameCalls, fsPromises };
  }

  // Case A: Windows 0o400 destination triggers EPERM, cleared via chmod(0o600), retried, then 0o400 applied
  const destWin = 'C:\\live\\archive.kdna';
  const simA = makeMockWinFs(new Map([[destWin, { bytes: Buffer.from('old-bytes'), mode: 0o400 }]]));
  await writeAtomicFile(destWin, Buffer.from('new-bytes'), 0o400, () => {}, {
    fsPromises: simA.fsPromises,
    platform: 'win32',
    sleep: async () => {},
    randomId: () => 'stage-a',
  });
  assert.deepEqual(simA.files.get(destWin).bytes, Buffer.from('new-bytes'));
  assert.equal(simA.files.get(destWin).mode, 0o400);
  // Temp file was staged writable (0o600), not 0o400
  const tmpChmod = simA.chmodCalls.find(c => c.filePath.includes('.stage-'));
  assert.equal(tmpChmod, undefined);
  assert.ok(simA.chmodCalls.some(c => c.filePath === destWin && c.mode === 0o600));
  assert.ok(simA.chmodCalls.some(c => c.filePath === destWin && c.mode === 0o400));

  // Case B: MoveFileExW refuses replacing existing target (EEXIST), falls back to rollback-safe 2-step swap
  const simB = makeMockWinFs(new Map([[destWin, { bytes: Buffer.from('old-rev1'), mode: 0o644 }]]), {
    onRename({ src, dst, files }) {
      if (src.includes('.stage-') && dst === destWin && files.has(destWin)) {
        return Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      }
      return null;
    },
  });
  await writeAtomicFile(destWin, Buffer.from('new-rev2'), 0o400, () => {}, {
    fsPromises: simB.fsPromises,
    platform: 'win32',
    sleep: async () => {},
    randomId: () => 'stage-b',
  });
  assert.deepEqual(simB.files.get(destWin).bytes, Buffer.from('new-rev2'));
  assert.equal(simB.files.get(destWin).mode, 0o400);
  assert.equal(simB.files.size, 1);

  // Case C: If second rename fails mid-swap on a 0o400 destination, rollback restores both bytes AND original 0o400 mode!
  const simC = makeMockWinFs(new Map([[destWin, { bytes: Buffer.from('precious-live'), mode: 0o400 }]]), {
    onRename({ src, dst }) {
      if (src.includes('.stage-') && dst === destWin) {
        return Object.assign(new Error('EPERM'), { code: 'EPERM' });
      }
      return null;
    },
  });
  await assert.rejects(
    writeAtomicFile(destWin, Buffer.from('corrupt-candidate'), 0o644, () => {}, {
      fsPromises: simC.fsPromises,
      platform: 'win32',
      sleep: async () => {},
      randomId: () => 'stage-c',
    }),
    { code: 'EPERM' },
  );
  assert.deepEqual(simC.files.get(destWin).bytes, Buffer.from('precious-live'));
  assert.equal(simC.files.get(destWin).mode, 0o400, 'Windows rollback must restore original 0o400 read-only mode');
  assert.equal(simC.files.size, 1);

  // Case D: Windows symlink destPath is refused without overwriting
  const simD = makeMockWinFs(new Map([[destWin, { bytes: Buffer.from('target'), mode: 0o644, isSymlink: true }]]), {
    onRename({ dst, files }) {
      if (files.get(dst)?.isSymlink) return Object.assign(new Error('EPERM'), { code: 'EPERM' });
      return null;
    },
  });
  await assert.rejects(
    writeAtomicFile(destWin, Buffer.from('overwrite'), 0o644, () => {}, {
      fsPromises: simD.fsPromises,
      platform: 'win32',
      sleep: async () => {},
      randomId: () => 'stage-d',
    }),
    { code: 'EPERM' },
  );
  assert.equal(simD.files.get(destWin).isSymlink, true);
});

test('protect help text, signed-checksum refusal text, and draft-format-reference.md are consistent', async () => {
  const protectHelp = await invoke(['protect', '--help']);
  assert.equal(protectHelp.code, 0);
  assert.doesNotMatch(protectHelp.text, /source-open accepts public containers only/);
  assert.match(protectHelp.text, /kdna unprotect, kdna source-open, or kdna source-pack/);

  assert.doesNotMatch(ERROR_CODES.KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED.next, /then sign the new asset again/);
  assert.match(ERROR_CODES.KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED.next, /signing authority/);

  const draftDocPath = path.join(__dirname, '..', 'docs', 'draft-format-reference.md');
  assert.equal(fs.existsSync(draftDocPath), true);
  const draftDoc = fs.readFileSync(draftDocPath, 'utf8');
  for (const needle of ['kdna.draft/1', 'asset', 'sections', 'judgments', 'relationships', 'create --draft', 'export-draft', 'draft-patch']) {
    assert.ok(draftDoc.includes(needle), `draft-format-reference.md must document ${needle}`);
  }
});
