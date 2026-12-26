'use strict';

// AIKDNA 0.6.x Wave 1 security & 16 MiB ceiling verification suite:
//   1. ZIP-bomb fail-closed guards (DEFLATE ratio > 100 header & stream lie, > 128 entries, > 24 MiB cumulative uncompressed)
//   2. Duplicate `kdna.json` spoofing fail-closed across protect.js, source-input.js, and CLI commands
//   3. `resolve.js` stat-before-read & bounded chunked read guard (16 MiB ceiling, sparse file & TOCTOU growth)
//   4. Lawful ~10 MiB plaintext, ~10 MiB encrypted, and ~10 MiB deflated-entry acceptance at CLI layer (with > 16 MiB rejected)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

const target = process.env.KDNA_CLI_TARGET_ROOT || path.resolve(__dirname, '..');
const pkg = require(path.join(target, 'package.json'));
const bin = path.join(target, pkg.bin.kdna);
const authoredPath = path.join(target, 'examples', 'team-update', 'author.json');
const binding = require(path.join(target, 'public-contract-binding.json'));

const sourceInput = require(path.join(target, 'src', 'source-input.js'));
const protect = require(path.join(target, 'src', 'protect.js'));
const resolveMod = require(path.join(target, 'src', 'resolve.js'));
const { compileDraft } = require(path.join(target, 'src', 'draft.js'));
const { createSectionAssetNode, admitNativeCreationRequest, createNativeCreationAuthority } = require('@aikdna/kdna-core/creation-sections-node');
const { encodeStored } = require(path.join(path.dirname(require.resolve('@aikdna/kdna-core/package.json')), 'src/public-contract/container-writer.js'));

const runCli = (args, opts = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', ...opts });
const lastJson = (stdout) => JSON.parse(stdout.trim().split('\n').pop());

// Deterministic ZIP builder allowing controlled method, raw compressed body, and claimed uncompressed size.
function buildCustomZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const spec of entries) {
    const nameBytes = Buffer.from(spec.name, 'utf8');
    const method = spec.method ?? 0;
    const plain = spec.plain ? (Buffer.isBuffer(spec.plain) ? spec.plain : Buffer.from(spec.plain)) : Buffer.alloc(0);
    const body = spec.rawBody
      ? (Buffer.isBuffer(spec.rawBody) ? spec.rawBody : Buffer.from(spec.rawBody))
      : (method === 8 ? zlib.deflateRawSync(plain, { level: 6 }) : plain);
    const csize = spec.csize ?? body.length;
    const usize = spec.usize ?? plain.length;
    const crc = spec.crc ?? zlib.crc32(plain);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(csize >>> 0, 18);
    local.writeUInt32LE(usize >>> 0, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const localRec = Buffer.concat([local, nameBytes, body]);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(csize >>> 0, 20);
    central.writeUInt32LE(usize >>> 0, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset >>> 0, 42);
    const centralRec = Buffer.concat([central, nameBytes]);

    locals.push(localRec);
    centrals.push(centralRec);
    offset += localRec.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

// Builds a deterministic buffer of `size` bytes whose raw DEFLATE ratio stays safely
// inside (2, 100) by mixing `entropyBytes` pseudo-random bytes with zero padding inside
// each 4 KiB frame (well within DEFLATE's 32 KiB sliding window).
function makeControlledRatioBuffer(size, entropyBytesPer4k = 256) {
  const frameSize = 4096;
  const out = Buffer.alloc(size, 0);
  let state = 0x12345678;
  for (let off = 0; off < size; off += frameSize) {
    const limit = Math.min(entropyBytesPer4k, size - off);
    for (let i = 0; i < limit; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      out[off + i] = (state >>> 24) & 0xff;
    }
  }
  return out;
}

test('Core 0.38.0 security-parity limits are aligned across source-input, protect, and resolve', () => {
  assert.equal(sourceInput.MAX_CONTAINER_BYTES, 16 * 1024 * 1024);
  assert.equal(sourceInput.MAX_INFLATE_BYTES, 16 * 1024 * 1024);
  assert.equal(sourceInput.MAX_TOTAL_UNCOMPRESSED_BYTES, 24 * 1024 * 1024);
  assert.equal(sourceInput.MAX_ZIP_ENTRIES, 128);
  assert.equal(sourceInput.MAX_DEFLATE_RATIO, 100);

  assert.equal(protect.MAX_CONTAINER_BYTES, 16 * 1024 * 1024);
  assert.equal(protect.MAX_ENTRY_BYTES, 16 * 1024 * 1024);
  assert.equal(protect.MAX_TOTAL_UNCOMPRESSED_BYTES, 24 * 1024 * 1024);
  assert.equal(protect.MAX_ZIP_ENTRIES, 128);
  assert.equal(protect.MAX_DEFLATE_RATIO, 100);
  assert.equal(protect.MAX_ENVELOPE_DECODE_BYTES, 16 * 1024 * 1024);

  assert.equal(resolveMod.MAX_ASSET_BYTES, 16 * 1024 * 1024);
});

test('ZIP-bomb fail-closed: deflate ratio > 100, header-lying inflate bomb, > 128 entries, and > 24 MiB cumulative uncompressed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-wave1-zipbomb-'));
  try {
    const validManifest = Buffer.from(JSON.stringify({
      format_version: '0.6.0',
      asset_id: 'asset:bomb-test',
      version: '1.0.0',
      title: 'Bomb Test',
    }), 'utf8');

    // 1. Deflate ratio > 100 (512 KiB zeroes -> ~520 B compressed, ratio ~1000x > 100)
    const zeroes512k = Buffer.alloc(512 * 1024, 0);
    const deflatedZeroes = zlib.deflateRawSync(zeroes512k, { level: 9 });
    assert.ok(zeroes512k.length / deflatedZeroes.length > 100, 'fixture must exceed 100x ratio');
    assert.equal(sourceInput.decodeEntryData(8, deflatedZeroes, zeroes512k.length), null);

    const ratioBombZip = buildCustomZip([
      { name: 'mimetype', plain: 'application/vnd.kdna.asset', method: 0 },
      { name: 'kdna.json', plain: validManifest, method: 0 },
      { name: 'attachments/zeroes.bin', plain: zeroes512k, rawBody: deflatedZeroes, method: 8 },
    ]);
    const ratioClassified = sourceInput.classifySourceContainer(ratioBombZip);
    assert.equal(ratioClassified.kind, 'rejected');
    assert.equal(ratioClassified.code, 'KDNA_CONTAINER_INVALID');
    assert.equal(ratioClassified.reason, 'deflate_ratio_exceeded');
    assert.equal(sourceInput.readZipEntryTable(ratioBombZip), null);
    assert.equal(sourceInput.readRewritableContainer(ratioBombZip), null);
    assert.equal(protect.readUnencryptedManifestSummary(ratioBombZip), null);
    const ratioProbe = protect.inspectProtectionProbe(ratioBombZip);
    assert.equal(ratioProbe.protected, true);
    assert.equal(ratioProbe.invalid_reason, 'deflate_ratio_exceeded');

    const ratioPath = path.join(dir, 'ratio-bomb.kdna');
    fs.writeFileSync(ratioPath, ratioBombZip);
    const lintRatio = runCli(['lint', ratioPath, '--json']);
    assert.equal(lintRatio.status, 1, lintRatio.stdout);
    const inspectRatio = runCli(['inspect', ratioPath, '--json']);
    assert.equal(inspectRatio.status, 1, inspectRatio.stdout);
    assert.equal(lastJson(inspectRatio.stdout).status, 'rejected');
    const metaRatio = runCli(['inspect', ratioPath, '--metadata', '--json']);
    assert.equal(metaRatio.status, 1, metaRatio.stdout);

    // 2. Header-lying deflate bomb: header claims small usize (1024 B, ratio ~2x <= 100)
    //    while actual DEFLATE stream expands to 512 KiB. Must abort via maxOutputLength without OOM.
    assert.equal(sourceInput.decodeEntryData(8, deflatedZeroes, 1024), null);
    const lyingAttachmentBombZip = buildCustomZip([
      { name: 'mimetype', plain: 'application/vnd.kdna.asset', method: 0 },
      { name: 'kdna.json', plain: validManifest, method: 0 },
      { name: 'attachments/lying.bin', rawBody: deflatedZeroes, csize: deflatedZeroes.length, usize: 1024, method: 8, crc: 0 },
    ]);
    const lyingClassified = sourceInput.classifySourceContainer(lyingAttachmentBombZip);
    assert.equal(lyingClassified.kind, 'rejected');
    assert.equal(lyingClassified.reason, 'entry_inflate_failed');
    assert.equal(sourceInput.readZipEntryTable(lyingAttachmentBombZip), null);

    const lyingManifestBombZip = buildCustomZip([
      { name: 'mimetype', plain: 'application/vnd.kdna.asset', method: 0 },
      { name: 'kdna.json', rawBody: deflatedZeroes, csize: deflatedZeroes.length, usize: 1024, method: 8, crc: 0 },
    ]);
    assert.equal(protect.readUnencryptedManifestSummary(lyingManifestBombZip), null);
    assert.equal(protect.isProtectedBytes(lyingManifestBombZip), true);

    // 3. Entry count > 128 (129 entries) rejected BEFORE decompressing anything
    const manyEntries = [
      { name: 'mimetype', plain: 'application/vnd.kdna.asset', method: 0 },
      { name: 'kdna.json', plain: validManifest, method: 0 },
      // Include a corrupt method=8 payload; count check must reject before any inflate runs.
      { name: 'attachments/e-0.bin', rawBody: Buffer.from([0xff, 0xff, 0xff]), csize: 3, usize: 10, method: 8, crc: 0 },
    ];
    for (let i = 1; i <= 126; i++) {
      manyEntries.push({ name: `attachments/e-${i}.txt`, plain: `item-${i}`, method: 0 });
    }
    assert.equal(manyEntries.length, 129);
    const tooManyZip = buildCustomZip(manyEntries);
    const manyClassified = sourceInput.classifySourceContainer(tooManyZip);
    assert.equal(manyClassified.kind, 'rejected');
    assert.equal(manyClassified.code, 'KDNA_CONTAINER_INVALID');
    assert.equal(manyClassified.reason, 'too_many_entries');
    assert.equal(sourceInput.readZipEntryTable(tooManyZip), null);
    assert.equal(protect.readUnencryptedManifestSummary(tooManyZip), null);
    assert.equal(protect.inspectProtectionProbe(tooManyZip).invalid_reason, 'too_many_entries');

    const manyPath = path.join(dir, 'too-many.kdna');
    fs.writeFileSync(manyPath, tooManyZip);
    assert.equal(runCli(['lint', manyPath, '--json']).status, 1);
    const inspectMany = runCli(['inspect', manyPath, '--json']);
    assert.equal(inspectMany.status, 1);
    assert.equal(lastJson(inspectMany.stdout).status, 'rejected');

    // 4. Cumulative uncompressed > 24 MiB (4 entries x 7 MiB = 28 MiB; each <= 16 MiB and ratio <= 100)
    const sevenMib = makeControlledRatioBuffer(7 * 1024 * 1024, 256);
    const sevenMibDeflated = zlib.deflateRawSync(sevenMib, { level: 6 });
    const ratio7 = sevenMib.length / sevenMibDeflated.length;
    assert.ok(ratio7 > 2 && ratio7 <= 100, `expected lawful per-entry ratio in (2, 100], got ${ratio7}`);
    const overTotalZip = buildCustomZip([
      { name: 'mimetype', plain: 'application/vnd.kdna.asset', method: 0 },
      { name: 'kdna.json', plain: validManifest, method: 0 },
      { name: 'attachments/p0.bin', plain: sevenMib, rawBody: sevenMibDeflated, method: 8 },
      { name: 'attachments/p1.bin', plain: sevenMib, rawBody: sevenMibDeflated, method: 8 },
      { name: 'attachments/p2.bin', plain: sevenMib, rawBody: sevenMibDeflated, method: 8 },
      { name: 'attachments/p3.bin', plain: sevenMib, rawBody: sevenMibDeflated, method: 8 },
    ]);
    assert.ok(overTotalZip.length < 2 * 1024 * 1024, 'physical bomb archive stays small');
    const totalClassified = sourceInput.classifySourceContainer(overTotalZip);
    assert.equal(totalClassified.kind, 'rejected');
    assert.equal(totalClassified.reason, 'total_uncompressed_exceeds_limit');
    assert.equal(sourceInput.readZipEntryTable(overTotalZip), null);
    assert.equal(protect.readUnencryptedManifestSummary(overTotalZip), null);
    assert.equal(protect.inspectProtectionProbe(overTotalZip).invalid_reason, 'total_uncompressed_exceeded');

    const overTotalPath = path.join(dir, 'over-24mib-total.kdna');
    fs.writeFileSync(overTotalPath, overTotalZip);
    assert.equal(runCli(['lint', overTotalPath, '--json']).status, 1);
    assert.equal(runCli(['inspect', overTotalPath, '--json']).status, 1);

    // 5. Malformed ZIP fails closed (never falls back to 'plain'), while genuine non-ZIP JSON draft remains 'plain'
    const truncatedZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const truncClassified = sourceInput.classifySourceContainer(truncatedZip);
    assert.equal(truncClassified.kind, 'rejected');
    assert.equal(truncClassified.code, 'KDNA_CONTAINER_INVALID');

    const jsonDraft = Buffer.from(JSON.stringify({ format: 'kdna.draft/1', title: 'Draft', judgments: [] }), 'utf8');
    assert.deepEqual(sourceInput.classifySourceContainer(jsonDraft), { kind: 'plain' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Duplicate kdna.json spoofing is rejected fail-closed by protect.js, source-input.js, and CLI commands', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-wave1-dup-manifest-'));
  try {
    const manifestA = Buffer.from(JSON.stringify({
      format_version: '0.6.0',
      asset_id: 'asset:real-locked',
      version: '1.0.0',
      title: 'Confidential',
      encryption: { profile: 'kdna.envelope.aead', profile_version: '0.1.0', encrypted_entries: ['payload.kdnab'] },
      payload: { path: 'payload.kdnab', encoding: 'cbor', encrypted: true },
    }), 'utf8');
    const manifestB = Buffer.from(JSON.stringify({
      format_version: '0.6.0',
      asset_id: 'asset:spoofed-public',
      version: '1.0.0',
      title: 'Public Spoof',
    }), 'utf8');

    const dupZip = buildCustomZip([
      { name: 'mimetype', plain: 'application/vnd.kdna.asset', method: 0 },
      { name: 'kdna.json', plain: manifestA, method: 0 },
      { name: 'kdna.json', plain: manifestB, method: 0 },
    ]);

    // protect.js fail-closed
    assert.equal(protect.readUnencryptedManifestSummary(dupZip), null);
    const probe = protect.inspectProtectionProbe(dupZip);
    assert.equal(probe.protected, true);
    assert.equal(probe.reason, 'duplicate_manifest');
    const protRes = await protect.protectAsset(dupZip, Buffer.from('test-passphrase-1234', 'utf8'));
    assert.equal(protRes.status, 'failed');
    assert.equal(protRes.code, 'KDNA_CONTAINER_INVALID');

    // source-input.js fail-closed
    const classified = sourceInput.classifySourceContainer(dupZip);
    assert.equal(classified.kind, 'rejected');
    assert.equal(classified.code, 'KDNA_CONTAINER_INVALID');
    assert.equal(classified.reason, 'duplicate_entry');
    assert.equal(classified.entry, 'kdna.json');
    assert.equal(sourceInput.readZipEntryTable(dupZip), null);
    assert.equal(sourceInput.readRewritableContainer(dupZip), null);

    // CLI fail-closed: inspect --metadata, inspect, lint, protect
    const dupPath = path.join(dir, 'dup-manifest.kdna');
    const outPath = path.join(dir, 'dup-out.kdna');
    fs.writeFileSync(dupPath, dupZip);

    const metaRes = runCli(['inspect', dupPath, '--metadata', '--json']);
    assert.equal(metaRes.status, 1, metaRes.stdout);
    assert.equal(lastJson(metaRes.stdout).code, 'KDNA_ASSET_INPUT_INVALID');

    const inspectRes = runCli(['inspect', dupPath, '--json']);
    assert.equal(inspectRes.status, 1, inspectRes.stdout);
    assert.equal(lastJson(inspectRes.stdout).status, 'rejected');
    assert.notEqual(lastJson(inspectRes.stdout).code, 'KDNA_PASSWORD_REQUIRED');

    const lintRes = runCli(['lint', dupPath, '--json']);
    assert.equal(lintRes.status, 1, lintRes.stdout);

    const cliProtectRes = runCli(['protect', dupPath, '--output', outPath, '--password-env', 'KDNA_TEST_PW', '--json'], {
      env: { ...process.env, KDNA_TEST_PW: 'test-passphrase-1234' },
    });
    assert.equal(cliProtectRes.status, 1, cliProtectRes.stdout);
    assert.equal(lastJson(cliProtectRes.stdout).code, 'KDNA_CONTAINER_INVALID');
    assert.equal(fs.existsSync(outPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolve.js stat-before-read and bounded chunked read enforce 16 MiB ceiling before allocating oversize bytes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-wave1-resolve-'));
  try {
    // 1. Sparse oversize file (16 MiB + 1 byte): rejected at lstatSync BEFORE openSync / readSync
    const sparsePath = path.join(dir, 'oversize-sparse.kdna');
    const fd = fs.openSync(sparsePath, 'w');
    fs.ftruncateSync(fd, resolveMod.MAX_ASSET_BYTES + 1);
    fs.closeSync(fd);

    let openCalls = 0;
    let readCalls = 0;
    const spyFs = {
      constants: fs.constants,
      lstatSync: (...a) => fs.lstatSync(...a),
      openSync: (...a) => { openCalls += 1; return fs.openSync(...a); },
      fstatSync: (...a) => fs.fstatSync(...a),
      readSync: (...a) => { readCalls += 1; return fs.readSync(...a); },
      closeSync: (...a) => fs.closeSync(...a),
    };
    const statReject = resolveMod.readRegularFileNoFollow(sparsePath, resolveMod.MAX_ASSET_BYTES, { fs: spyFs });
    assert.equal(statReject.ok, false);
    assert.equal(statReject.reason, 'file_too_large');
    assert.equal(openCalls, 0, 'oversize file must be rejected at lstat before openSync');
    assert.equal(readCalls, 0, 'oversize file must be rejected before any readSync');

    // 2. loadResolveLockFile rejects oversize layer with KDNA_LOCK_TOO_LARGE (16 MiB limit)
    const lockPath = path.join(dir, 'kdna.lock');
    fs.writeFileSync(lockPath, JSON.stringify({
      schema: 'kdna.lock/1.1.0',
      layers: [{ role: 'oversize', file: './oversize-sparse.kdna' }],
    }), 'utf8');
    const lockRes = resolveMod.loadResolveLockFile(lockPath, { cwd: dir });
    assert.equal(lockRes.ok, false);
    assert.equal(lockRes.code, 'KDNA_LOCK_TOO_LARGE');
    assert.match(lockRes.message, /16 MiB/);

    // 3. TOCTOU growth after fstatSync: bounded chunked read stops at maxBytes + 1 without unbounded readFileSync
    const tinyPath = path.join(dir, 'growing.kdna');
    fs.writeFileSync(tinyPath, Buffer.alloc(128, 0x41));
    const maxBytes = 1024;
    let totalReadBytes = 0;
    let closed = false;
    const fakeStat = {
      isSymbolicLink: () => false,
      isDirectory: () => false,
      isFile: () => true,
      size: 128,
      dev: 1,
      ino: 42,
    };
    const growingFs = {
      constants: fs.constants,
      lstatSync: () => fakeStat,
      openSync: () => 999,
      fstatSync: () => fakeStat,
      readSync: (_fd, buf, offset, length) => {
        // Simulate unbounded stream growth after stat
        const toWrite = Math.min(length, 512);
        buf.fill(0x42, offset, offset + toWrite);
        totalReadBytes += toWrite;
        return toWrite;
      },
      closeSync: () => { closed = true; },
    };
    const growthRes = resolveMod.readRegularFileNoFollow(tinyPath, maxBytes, { fs: growingFs });
    assert.equal(growthRes.ok, false);
    assert.equal(growthRes.reason, 'file_too_large');
    assert.equal(closed, true, 'fd must always be closed');
    assert.ok(totalReadBytes <= maxBytes + 1, `bounded read must stop at maxBytes + 1, read ${totalReadBytes}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('10 MiB plaintext, 10 MiB encrypted, and 10 MiB deflated-entry .kdna are accepted at CLI layer while > 16 MiB is rejected', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-wave1-10mib-'));
  try {
    // 1. Build a lawful ~10.8 MiB plaintext .kdna using compileDraft + Core 0.38.0 creation-sections-node
    const proseBlock = 'Detailed empirical reasoning record for wave 1 ceiling verification. '.repeat(8200);
    const authoredPlain = compileDraft({
      format: 'kdna.draft/1',
      asset: {
        id: 'wave1-10mib-ceiling',
        title: 'Wave 1 10 MiB Ceiling Verification',
        version: '1.0.0',
        summary: 'Lawful multi-MiB asset verifying unified 16 MiB single-file acceptance.',
        language: 'en',
      },
      actors: [{ id: 'author', name: 'Wave1 Author' }],
      highest_question: 'Does the CLI accept lawful 10 MiB plaintext and encrypted containers?',
      scope: 'Wave 1 automated ceiling verification.',
      judgments: [{
        id: 'j:ceiling-check',
        focus: '16 MiB container acceptance',
        statement: 'Accept lawful 10 MiB plaintext and encrypted .kdna containers under the 16 MiB ceiling.',
        applies_when: 'Whenever inspecting, linting, protecting, or unprotecting containers <= 16 MiB.',
        boundaries: ['Reject containers exceeding 16 MiB fail-closed.'],
        reasons: Array.from({ length: 20 }, (_, i) => `reason-${i}: ${proseBlock}`),
        method: { term: 'observation', summary: 'Direct verification.' },
      }],
    });
    const req = admitNativeCreationRequest({
      request_id: 'test:' + randomUUID(),
      tuple: binding.tuple,
      operation: 'create_public_asset',
      timeout_ms: 60000,
    });
    assert.equal(req.status, 'admitted_request');
    const created = await createSectionAssetNode(
      authoredPlain,
      req.request,
      createNativeCreationAuthority(() => true),
    );
    assert.equal(created.status, 'produced', JSON.stringify(created));
    const plainBytes = new Uint8Array(created.bytes);
    assert.ok(plainBytes.length > 10 * 1024 * 1024 && plainBytes.length < 16 * 1024 * 1024,
      `expected ~10 MiB plaintext .kdna, got ${plainBytes.length}`);

    // source-input.js accepts ~10.8 MiB plaintext .kdna
    assert.equal(sourceInput.classifySourceContainer(plainBytes).kind, 'plain');
    const plainEntries = sourceInput.readZipEntryTable(plainBytes);
    assert.ok(plainEntries && plainEntries.has('kdna.json') && plainEntries.has('sections/pack-0.kdnab'));
    assert.ok(plainEntries.get('sections/pack-0.kdnab').decoded.length > 10 * 1024 * 1024);
    assert.equal(sourceInput.inspectContainerProtection(plainBytes).readable, true);

    // protect.js accepts ~10.8 MiB plaintext .kdna
    const plainSummary = protect.readUnencryptedManifestSummary(plainBytes);
    assert.ok(plainSummary && plainSummary.locked === false && plainSummary.asset.asset_id === 'asset:wave1-10mib-ceiling');
    assert.equal(protect.isProtectedBytes(plainBytes), false);

    // CLI inspect --metadata accepts ~10.8 MiB plaintext .kdna
    const plainFilePath = path.join(dir, 'ten-mib-plain.kdna');
    fs.writeFileSync(plainFilePath, plainBytes);
    const plainMetaCli = runCli(['inspect', plainFilePath, '--metadata', '--json']);
    assert.equal(plainMetaCli.status, 0, plainMetaCli.stdout + plainMetaCli.stderr);
    assert.equal(lastJson(plainMetaCli.stdout).asset.asset_id, 'asset:wave1-10mib-ceiling');

    // 2. Build a lawful ~10 MiB AEAD-encrypted .kdna (Core 0.38.0 protected envelope + 10 MiB attachment)
    const authoredSmall = JSON.parse(fs.readFileSync(authoredPath, 'utf8'));
    const reqSmall = admitNativeCreationRequest({
      request_id: 'test:' + randomUUID(),
      tuple: binding.tuple,
      operation: 'create_public_asset',
      timeout_ms: 60000,
    });
    const createdSmall = await createSectionAssetNode(
      { manifest: authoredSmall.manifest, payload: authoredSmall.payload, members: [] },
      reqSmall.request,
      createNativeCreationAuthority(() => true),
    );
    assert.equal(createdSmall.status, 'produced');
    const pw = Buffer.from('wave1-10mib-passphrase', 'utf8');
    const baseProt = await protect.protectAsset(new Uint8Array(createdSmall.bytes), pw);
    assert.equal(baseProt.status, 'produced', JSON.stringify(baseProt));
    const baseProtEntries = sourceInput.readZipEntryTable(new Uint8Array(baseProt.bytes));
    const encMembers = [...baseProtEntries.values()]
      .filter(e => e.name !== 'checksums.json')
      .map(e => ({ name: e.name, type: 'file', mode: 0o100644, bytes: new Uint8Array(e.decoded) }));
    encMembers.push({ name: 'attachments/ten-mib.bin', type: 'file', mode: 0o100644, bytes: new Uint8Array(Buffer.alloc(10 * 1024 * 1024, 0x5a)) });
    const encBytes = new Uint8Array(encodeStored(encMembers));
    assert.ok(encBytes.length > 10 * 1024 * 1024 && encBytes.length < 16 * 1024 * 1024,
      `expected ~10 MiB encrypted .kdna, got ${encBytes.length}`);

    // source-input.js accepts ~10 MiB encrypted .kdna
    assert.equal(sourceInput.classifySourceContainer(encBytes).kind, 'plain');
    const encEntries = sourceInput.readZipEntryTable(encBytes);
    assert.ok(encEntries && encEntries.has('payload.kdnab') && encEntries.has('kdna.json') && encEntries.has('attachments/ten-mib.bin'));
    const encProtInfo = sourceInput.inspectContainerProtection(encBytes);
    assert.equal(encProtInfo.readable, true);
    assert.equal(encProtInfo.protected, true);

    // protect.js accepts ~10 MiB encrypted .kdna (summary, probe, Core 0.38.0 AEAD admission + catalog read)
    const encSummary = protect.readUnencryptedManifestSummary(encBytes);
    assert.ok(encSummary && encSummary.locked === true && encSummary.asset.asset_id);
    assert.equal(protect.isProtectedBytes(encBytes), true);

    const admitted = await protect.admitProtectedWithPassword(encBytes, pw);
    assert.equal(admitted.status, 'accepted', JSON.stringify(admitted));
    try {
      const cat = await protect.readProtected(admitted, { mode: 'catalog' });
      assert.equal(cat.channel, 'read_envelope');
    } finally {
      admitted.dispose();
    }

    // resolve.js accepts ~10 MiB regular file within 16 MiB ceiling
    const encFilePath = path.join(dir, 'ten-mib-protected.kdna');
    fs.writeFileSync(encFilePath, encBytes);
    const resolvedRead = resolveMod.readRegularFileNoFollow(encFilePath, resolveMod.MAX_ASSET_BYTES);
    assert.equal(resolvedRead.ok, true);
    assert.equal(resolvedRead.bytes.length, encBytes.length);
    assert.equal(resolvedRead.digest, 'sha256:' + createHash('sha256').update(encBytes).digest('hex'));

    // CLI inspect --metadata accepts ~10 MiB encrypted .kdna
    const encMetaCli = runCli(['inspect', encFilePath, '--metadata', '--json']);
    assert.equal(encMetaCli.status, 0, encMetaCli.stdout + encMetaCli.stderr);
    assert.equal(lastJson(encMetaCli.stdout).locked, true);

    // 3. Lawful ~10 MiB DEFLATED (method=8) entry (> old 8 MiB inflate wall, <= 16 MiB, ratio <= 100)
    const tenMibSemi = makeControlledRatioBuffer(10 * 1024 * 1024, 256);
    const tenMibDeflated = zlib.deflateRawSync(tenMibSemi, { level: 6 });
    const ratio10 = tenMibSemi.length / tenMibDeflated.length;
    assert.ok(ratio10 > 2 && ratio10 <= 100, `expected lawful ratio in (2, 100], got ${ratio10}`);
    const decoded10 = sourceInput.decodeEntryData(8, tenMibDeflated, tenMibSemi.length);
    assert.ok(decoded10 && decoded10.length === tenMibSemi.length);

    const tenMibDeflatedZip = buildCustomZip([
      { name: 'mimetype', plain: 'application/vnd.kdna.asset', method: 0 },
      { name: 'kdna.json', plain: JSON.stringify({ format_version: '0.6.0', asset_id: 'asset:deflated-10m', version: '1.0.0', title: 'Deflated 10M' }), method: 8 },
      { name: 'attachments/semi-10m.bin', plain: tenMibSemi, rawBody: tenMibDeflated, method: 8 },
    ]);
    assert.equal(sourceInput.classifySourceContainer(tenMibDeflatedZip).kind, 'plain');
    const defTable = sourceInput.readZipEntryTable(tenMibDeflatedZip);
    assert.ok(defTable && defTable.get('attachments/semi-10m.bin').decoded.length === tenMibSemi.length);
    assert.equal(protect.readUnencryptedManifestSummary(tenMibDeflatedZip)?.asset?.asset_id, 'asset:deflated-10m');

    // 4. Oversize > 16 MiB container is rejected fail-closed by BOTH source-input.js and protect.js
    const over16Payload = Buffer.alloc(16 * 1024 * 1024, 0x43);
    const over16Zip = buildCustomZip([
      { name: 'mimetype', plain: 'application/vnd.kdna.asset', method: 0 },
      { name: 'kdna.json', plain: JSON.stringify({ format_version: '0.6.0', asset_id: 'asset:over-16m', version: '1.0.0' }), method: 0 },
      { name: 'attachments/huge.bin', plain: over16Payload, method: 0 },
    ]);
    assert.ok(over16Zip.length > 16 * 1024 * 1024);

    const overClassified = sourceInput.classifySourceContainer(over16Zip);
    assert.equal(overClassified.kind, 'rejected');
    assert.equal(overClassified.code, 'KDNA_CONTAINER_TOO_LARGE');
    assert.equal(overClassified.reason, 'container_exceeds_limit');
    assert.equal(sourceInput.readZipEntryTable(over16Zip), null);
    assert.equal(sourceInput.readRewritableContainer(over16Zip), null);

    assert.equal(protect.readUnencryptedManifestSummary(over16Zip), null);
    assert.equal(protect.inspectProtectionProbe(over16Zip).invalid_reason, 'container_too_large');
    const overProt = await protect.protectAsset(over16Zip, pw);
    assert.equal(overProt.status, 'failed');
    assert.equal(overProt.code, 'KDNA_CONTAINER_TOO_LARGE');
    const overUnprot = await protect.unprotectAsset(over16Zip, pw);
    assert.equal(overUnprot.status, 'failed');
    assert.equal(overUnprot.code, 'KDNA_CONTAINER_TOO_LARGE');
    const overAdmit = await protect.admitProtectedWithPassword(over16Zip, pw);
    assert.equal(overAdmit.status, 'failed');
    assert.equal(overAdmit.code, 'KDNA_CONTAINER_TOO_LARGE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
