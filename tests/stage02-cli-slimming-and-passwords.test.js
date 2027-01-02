'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { run } = require('../src/public-cli.js');
const {
  WIN32_CREDMAN_SCRIPT,
  decodeWin32CredManBlob,
  parseKeychainSpec,
  parsePasswordCommand,
  resolvePasswordKeychain,
  resolvePasswordCmd,
} = require('../src/password-sources.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_BIN = path.join(REPO_ROOT, 'src', 'cli.js');
const FIXTURE_V05 = path.join(REPO_ROOT, 'tests', 'fixtures', 'canonical-0.5.0-public.kdna');

const PRIMARY_COMMANDS = Object.freeze([
  'init', 'extract-trace', 'create', 'lint', 'read', 'diff', 'protect', 'pull',
]);

const HIDDEN_COMMANDS = Object.freeze([
  'validate', 'inspect', 'review', 'unprotect', 'compile', 'validate-input',
  'export-draft', 'draft-patch', 'triage-apply', 'activate', 'hub-manifest', 'test', 'resolve', 'git-setup',
  'source-open', 'source-pack', 'convert', 'attribution-check',
  'proposal-check', 'proposal-pack', 'proposal-apply', 'propose', 'doctor', 'explain', 'help',
]);

const ALL_33_COMMANDS = Object.freeze([...PRIMARY_COMMANDS, ...HIDDEN_COMMANDS]);

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: 'utf8',
    ...opts,
  });
}

async function invoke(args, { isTTY, stdin, stdoutIsTTY } = {}) {
  const chunks = [];
  const out = {
    isTTY: stdoutIsTTY,
    write(chunk) {
      chunks.push(String(chunk));
      return true;
    },
  };
  const input = stdin ?? (async function* () {})();
  const options = isTTY === undefined ? {} : { isTTY };
  const code = await run(args, out, input, options);
  const text = chunks.join('');
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON output */ }
  return { code, text, json };
}

function sha256Prefixed(bytes) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

function makeTempWorkDir(prefix = 'kdna-stage02-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createSampleAsset(dir, name = 'sample') {
  const draftPath = path.join(dir, `${name}.draft.json`);
  const assetPath = path.join(dir, `${name}.kdna`);
  const initRes = runCli(['init', '--example', '--output', draftPath]);
  assert.equal(initRes.status, 0, initRes.stdout + initRes.stderr);
  const createRes = runCli(['create', '--draft', draftPath, '--output', assetPath]);
  assert.equal(createRes.status, 0, createRes.stdout + createRes.stderr);
  return { draftPath, assetPath };
}

test('Stage 2 (a): default --help is slim (<= 35 lines, < 2 KB, 8 primary verbs) and help --all / per-command help cover all 33 commands', () => {
  assert.equal(PRIMARY_COMMANDS.length, 8);
  assert.equal(HIDDEN_COMMANDS.length, 25);
  assert.equal(ALL_33_COMMANDS.length, 33);

  const baseline = runCli(['--help']);
  assert.equal(baseline.status, 0, baseline.stderr);
  const lines = baseline.stdout.trimEnd().split('\n');
  const bytes = Buffer.byteLength(baseline.stdout, 'utf8');
  assert.ok(lines.length <= 35, `Expected <= 35 lines in default --help, got ${lines.length}`);
  assert.ok(bytes < 2048, `Expected < 2048 bytes in default --help, got ${bytes}`);
  assert.ok(baseline.stdout.includes('Run "kdna help --all" to see all 33 commands.'));
  assert.ok(!baseline.stdout.includes('hub-manifest'), 'hub-manifest must remain hidden from default --help');
  for (const verb of PRIMARY_COMMANDS) {
    assert.ok(lines.some(l => l.startsWith('  ') && l.trimStart().startsWith(`${verb} `)), `Missing primary verb ${verb} in slim help`);
  }

  for (const args of [[], ['-h'], ['help']]) {
    const res = runCli(args);
    assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr}`);
    assert.equal(res.stdout, baseline.stdout, `Help output mismatch for args=${JSON.stringify(args)}`);
  }

  for (const args of [['help', '--all'], ['--help', '--all'], ['-h', '--all'], ['--all', '--help']]) {
    const full = runCli(args);
    assert.equal(full.status, 0, `${args.join(' ')}: ${full.stderr}`);
    assert.ok(full.stdout.length > baseline.stdout.length * 4, 'Full help must include full reference');
    for (const cmd of ALL_33_COMMANDS) {
      assert.ok(full.stdout.includes(`kdna ${cmd}`), `${args.join(' ')} missing command: ${cmd}`);
    }
  }

  for (const cmd of ALL_33_COMMANDS) {
    const viaFlag = runCli([cmd, '--help']);
    assert.equal(viaFlag.status, 0, `${cmd} --help failed: ${viaFlag.stderr}`);
    assert.ok(viaFlag.stdout.includes(`kdna ${cmd}`), `${cmd} --help missing usage line`);

    const viaHelpSub = runCli(['help', cmd]);
    assert.equal(viaHelpSub.status, 0, `help ${cmd} failed: ${viaHelpSub.stderr}`);
    assert.equal(viaHelpSub.stdout, viaFlag.stdout, `help ${cmd} must match ${cmd} --help`);
  }

  const badHelp = runCli(['help', 'nonexistent-subcmd']);
  assert.equal(badHelp.status, 2);
  assert.equal(JSON.parse(badHelp.stdout).code, 'KDNA_COMMAND_UNAVAILABLE');
});

test('Stage 2 (b): all 23 non-primary subcommands remain 100% callable as top-level commands', () => {
  for (const cmd of HIDDEN_COMMANDS) {
    const res = runCli([cmd, '--help']);
    assert.equal(res.status, 0, `${cmd} --help must exit 0`);
    assert.doesNotMatch(res.stdout, /KDNA_COMMAND_UNAVAILABLE/);
  }

  // Also invoke every hidden command without --help inside an isolated non-git temp dir
  // (real dispatch, never KDNA_COMMAND_UNAVAILABLE, zero side effects on live repo)
  const isolatedDir = makeTempWorkDir('kdna-s2-hidden-');
  try {
    for (const cmd of HIDDEN_COMMANDS) {
      const res = runCli([cmd], { cwd: isolatedDir });
      if (cmd === 'doctor' || cmd === 'help') {
        assert.equal(res.status, 0, `${cmd} should succeed`);
      } else {
        const parsed = JSON.parse(res.stdout);
        assert.notEqual(parsed.code, 'KDNA_COMMAND_UNAVAILABLE', `Hidden command "${cmd}" must remain callable`);
      }
    }
  } finally {
    fs.rmSync(isolatedDir, { recursive: true, force: true });
  }
});

test('Stage 2 (c): zero-friction explicit-path invocation works without --allow-*, --allow-* stay silent no-op aliases on every command, and zero auto-discovery is strictly enforced', () => {
  const dir = makeTempWorkDir('kdna-s2-allow-');
  try {
    // 1. create, read, validate, inspect, lint, review, export-draft, source-open, source-pack, test, resolve, extract-trace --format kdna, convert ALL work without --allow-*
    const { draftPath, assetPath } = createSampleAsset(dir, 'base');

    const readDirect = runCli(['read', assetPath, '--mode', 'catalog']);
    assert.equal(readDirect.status, 0, readDirect.stdout + readDirect.stderr);
    const readWithAlias = runCli(['read', assetPath, '--mode', 'catalog', '--allow-read']);
    assert.equal(readWithAlias.status, 0, readWithAlias.stdout + readWithAlias.stderr);
    assert.deepEqual(JSON.parse(readDirect.stdout).content, JSON.parse(readWithAlias.stdout).content);

    const revDirect = runCli(['review', assetPath]);
    assert.equal(revDirect.status, 0, revDirect.stdout + revDirect.stderr);
    const revAlias = runCli(['review', assetPath, '--allow-read']);
    assert.equal(revAlias.status, 0, revAlias.stdout + revAlias.stderr);
    assert.equal(revDirect.stdout, revAlias.stdout);

    const exportedPath = path.join(dir, 'exported.draft.json');
    const expDirect = runCli(['export-draft', assetPath, '--output', exportedPath]);
    assert.equal(expDirect.status, 0, expDirect.stdout + expDirect.stderr);
    assert.equal(fs.existsSync(exportedPath), true);

    const assetBytes = fs.readFileSync(assetPath);
    const assetDigest = sha256Prefixed(assetBytes);
    const editsPath = path.join(dir, 'edits.json');
    const openDirect = runCli(['source-open', assetPath, '--expected-a', assetDigest, '--output', editsPath]);
    assert.equal(openDirect.status, 0, openDirect.stdout + openDirect.stderr);

    const repackedPath = path.join(dir, 'repacked.kdna');
    const packDirect = runCli(['source-pack', assetPath, '--edits', editsPath, '--expected-a', assetDigest, '--output', repackedPath]);
    assert.equal(packDirect.status, 0, packDirect.stdout + packDirect.stderr);

    const catJson = JSON.parse(readDirect.stdout);
    const inspJson = JSON.parse(runCli(['inspect', assetPath]).stdout);
    const firstJid = catJson.content.catalog[0].judgment_id;
    const suitePath = path.join(dir, 'suite.json');
    fs.writeFileSync(suitePath, JSON.stringify({
      schema: 'kdna.test-suite/1',
      asset_id: inspJson.asset.asset_id,
      required_judgment_ids: [firstJid],
    }));
    const testDirect = runCli(['test', assetPath, '--suite', suitePath]);
    assert.equal(testDirect.status, 0, testDirect.stdout + testDirect.stderr);
    assert.equal(JSON.parse(testDirect.stdout).status, 'passed');

    const resolveDirect = runCli(['resolve', '--layer', `team:${assetPath}`]);
    assert.equal(resolveDirect.status, 0, resolveDirect.stdout + resolveDirect.stderr);
    assert.equal(JSON.parse(resolveDirect.stdout).status, 'resolved');

    const redlinesPath = path.join(dir, 'redlines.txt');
    fs.writeFileSync(redlinesPath, 'Before: Ship unverified claims directly to customers.\nAfter: Never ship unverified claims without checking primary logs first.\n');
    const extractedKdna = path.join(dir, 'extracted.kdna');
    const extractDirect = runCli([
      'extract-trace', '--redlines', redlinesPath,
      '--asset-id', 'trace-direct', '--title', 'Trace Direct Check',
      '--format', 'kdna', '--output', extractedKdna,
    ]);
    assert.equal(extractDirect.status, 0, extractDirect.stdout + extractDirect.stderr);
    assert.equal(JSON.parse(extractDirect.stdout).status, 'saved');
    assert.equal(fs.existsSync(extractedKdna), true);

    if (fs.existsSync(FIXTURE_V05)) {
      const v05Digest = sha256Prefixed(fs.readFileSync(FIXTURE_V05));
      const convOut = path.join(dir, 'converted.kdna');
      const convDirect = runCli(['convert', FIXTURE_V05, '--expected-a', v05Digest, '--output', convOut]);
      assert.equal(convDirect.status, 0, convDirect.stdout + convDirect.stderr);
      assert.equal(JSON.parse(convDirect.stdout).status, 'saved');
    }

    // 2. --allow-read, --allow-create, --allow-source NEVER throw KDNA_ARGUMENT_INVALID on ANY subcommand
    for (const [cmd, extraArgs] of [
      ['doctor', []],
      ['explain', ['KDNA_PASSWORD_REQUIRED']],
      ['validate', [assetPath]],
      ['inspect', [assetPath]],
      ['diff', [assetPath, repackedPath]],
      ['read', [assetPath, '--mode', 'catalog']],
      ['lint', [draftPath]],
      ['init', ['--example']],
    ]) {
      for (const allowFlag of ['--allow-read', '--allow-create', '--allow-source']) {
        const res = runCli([cmd, ...extraArgs, allowFlag]);
        assert.equal(res.status, 0, `${cmd} with silent no-op ${allowFlag} failed: ${res.stdout} ${res.stderr}`);
      }
    }

    // 3. Zero implicit auto-discovery: missing file path, directory path, and symlink all fail closed
    for (const cmd of ['read', 'inspect', 'validate', 'review', 'lint', 'export-draft', 'source-open', 'source-pack', 'convert', 'protect', 'unprotect', 'diff', 'test', 'resolve']) {
      const missing = runCli([cmd], { cwd: dir });
      assert.equal(missing.status, 2, `${cmd} without explicit path must fail closed (exit 2), got ${missing.status}`);
      assert.equal(JSON.parse(missing.stdout).code, 'KDNA_ARGUMENT_INVALID');
    }
    const dirRead = runCli(['read', dir, '--mode', 'catalog']);
    assert.equal(dirRead.status, 1);
    assert.equal(JSON.parse(dirRead.stdout).code, 'KDNA_ASSET_INPUT_INVALID');

    const linkPath = path.join(dir, 'link.kdna');
    fs.symlinkSync(assetPath, linkPath);
    const linkRead = runCli(['read', linkPath, '--mode', 'catalog']);
    assert.equal(linkRead.status, 1);
    assert.equal(JSON.parse(linkRead.stdout).code, 'KDNA_ASSET_INPUT_INVALID');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 2 (d): default output is JSON when piped (!isTTY) and human-readable ONLY when stdout.isTTY === true (overridable by --json / --format json)', async () => {
  const dir = makeTempWorkDir('kdna-s2-tty-');
  try {
    const { assetPath } = createSampleAsset(dir, 'tty');

    // Piped subprocess (real child process, !isTTY) -> 100% JSON across commands
    for (const args of [
      ['doctor'],
      ['validate', assetPath],
      ['inspect', assetPath],
      ['read', assetPath, '--mode', 'catalog'],
      ['lint', assetPath],
      ['diff', assetPath, assetPath],
    ]) {
      const piped = runCli(args);
      assert.equal(piped.status, 0, `${args.join(' ')} failed: ${piped.stdout}`);
      assert.doesNotThrow(() => JSON.parse(piped.stdout), `Piped ${args.join(' ')} MUST stay valid JSON`);
    }

    // In-process isTTY === false -> JSON; isTTY === true (both via option and stdout.isTTY) -> human
    for (const args of [
      ['doctor'],
      ['validate', assetPath],
      ['inspect', assetPath],
      ['read', assetPath, '--mode', 'catalog'],
      ['lint', assetPath],
      ['diff', assetPath, assetPath],
    ]) {
      const nonTty = await invoke(args, { isTTY: false });
      assert.equal(nonTty.code, 0, nonTty.text);
      assert.ok(nonTty.json !== null, `isTTY:false ${args.join(' ')} must output JSON`);

      const ttyOpt = await invoke(args, { isTTY: true });
      assert.equal(ttyOpt.code, 0, ttyOpt.text);
      assert.equal(ttyOpt.json, null, `isTTY:true ${args.join(' ')} must default to human output, got JSON`);
      assert.ok(ttyOpt.text.trim().length > 0);

      const ttyStream = await invoke(args, { stdoutIsTTY: true });
      assert.equal(ttyStream.code, 0, ttyStream.text);
      assert.equal(ttyStream.json, null, `stdout.isTTY:true ${args.join(' ')} must default to human output`);

      // --json forces JSON even on TTY
      const forcedJsonFlag = await invoke([...args, '--json'], { isTTY: true });
      assert.equal(forcedJsonFlag.code, 0, forcedJsonFlag.text);
      assert.ok(forcedJsonFlag.json !== null, `--json must force JSON on TTY for ${args.join(' ')}`);

      // --format json forces JSON even on TTY
      const forcedFmtJson = await invoke([...args, '--format', 'json'], { isTTY: true });
      assert.equal(forcedFmtJson.code, 0, forcedFmtJson.text);
      assert.ok(forcedFmtJson.json !== null, `--format json must force JSON on TTY for ${args.join(' ')}`);
    }

    // read --compact and --view raw stay JSON even on TTY (no conflict with implicit TTY default)
    const ttyCompact = await invoke(['read', assetPath, '--mode', 'catalog', '--compact'], { isTTY: true });
    assert.equal(ttyCompact.code, 0, ttyCompact.text);
    assert.ok(ttyCompact.json !== null, 'read --compact must remain JSON on TTY without conflict');

    const ttyRaw = await invoke(['read', assetPath, '--mode', 'catalog', '--view', 'raw'], { isTTY: true });
    assert.equal(ttyRaw.code, 0, ttyRaw.text);
    assert.ok(ttyRaw.json !== null, 'read --view raw must remain JSON on TTY');

    // extract-trace defaults to human on TTY and JSON when piped or --json
    const redlinesPath = path.join(dir, 'trace-tty.txt');
    fs.writeFileSync(redlinesPath, 'Before: Skip test verification.\nAfter: Always run verification before sign-off.\n');
    const etPiped = await invoke(['extract-trace', '--redlines', redlinesPath], { isTTY: false });
    assert.equal(etPiped.code, 0, etPiped.text);
    assert.ok(etPiped.json !== null);

    const etTty = await invoke(['extract-trace', '--redlines', redlinesPath], { isTTY: true });
    assert.equal(etTty.code, 0, etTty.text);
    assert.equal(etTty.json, null, 'extract-trace must default to human output on TTY');

    const etTtyJson = await invoke(['extract-trace', '--redlines', redlinesPath, '--json'], { isTTY: true });
    assert.equal(etTtyJson.code, 0, etTtyJson.text);
    assert.ok(etTtyJson.json !== null, 'extract-trace --json must force JSON on TTY');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 2 (e-1): --password-cmd positive round-trip (protect/read/inspect/validate/diff/review/export-draft/source-open/source-pack/unprotect/session) with zero temp files and zero secret leakage', () => {
  const dir = makeTempWorkDir('kdna-s2-pwcmd-');
  const helperDir = path.join(dir, 'helper with spaces');
  fs.mkdirSync(helperDir, { recursive: true });
  const SECRET_A = 'kdna-stage2-super-secret-alpha-918273';
  const SECRET_B = 'kdna-stage2-super-secret-beta-645321';

  try {
    const { assetPath } = createSampleAsset(dir, 'plain');
    const helperScript = path.join(helperDir, 'emit secret.js');
    fs.writeFileSync(helperScript, [
      'const label = process.argv[2];',
      `const map = { alpha: ${JSON.stringify(SECRET_A + '\n')}, beta: ${JSON.stringify(SECRET_B + '\r\n')} };`,
      'process.stdout.write(map[label] || "");',
    ].join('\n'), { mode: 0o600 });

    const cmdA = `"${process.execPath}" "${helperScript}" alpha`;
    const cmdB = `"${process.execPath}" "${helperScript}" beta`;

    const protectedA = path.join(dir, 'protected-a.kdna');
    const protectedB = path.join(dir, 'protected-b.kdna');
    const beforeFiles = new Set(fs.readdirSync(dir));

    const protA = runCli(['protect', assetPath, '--output', protectedA, '--password-cmd', cmdA]);
    assert.equal(protA.status, 0, protA.stdout + protA.stderr);
    assert.equal(protA.stdout.includes(SECRET_A), false, 'protect stdout must never leak secret');
    assert.equal(protA.stderr.includes(SECRET_A), false, 'protect stderr must never leak secret');

    const protB = runCli(['protect', assetPath, '--output', protectedB, '--password-cmd', cmdB]);
    assert.equal(protB.status, 0, protB.stdout + protB.stderr);

    // Inspect, validate, read (catalog + session), review, diff (left/right), export-draft, source-open, source-pack, unprotect
    const insp = runCli(['inspect', protectedA, '--password-cmd', cmdA]);
    assert.equal(insp.status, 0, insp.stdout + insp.stderr);
    assert.equal(insp.stdout.includes(SECRET_A), false);

    const val = runCli(['validate', protectedA, '--password-cmd', cmdA]);
    assert.equal(val.status, 0, val.stdout + val.stderr);
    assert.equal(val.stdout.includes(SECRET_A), false);

    const rd = runCli(['read', protectedA, '--mode', 'catalog', '--password-cmd', cmdA]);
    assert.equal(rd.status, 0, rd.stdout + rd.stderr);
    assert.equal(JSON.parse(rd.stdout).status, 'catalog_only');
    assert.equal(rd.stdout.includes(SECRET_A), false);
    assert.equal(rd.stderr.includes(SECRET_A), false);

    const sessReq = JSON.stringify({
      request_id: 'req:stage02-pwcmd-session',
      tuple: JSON.parse(insp.stdout).tuple,
      budget_bytes: 1000000,
      mode: 'catalog',
      selection: null,
      handle: null,
    }) + '\n';
    const sess = runCli(['read', protectedA, '--session', '--password-cmd', cmdA], { input: sessReq });
    assert.equal(sess.status, 0, sess.stdout + sess.stderr);
    assert.equal(JSON.parse(sess.stdout).status, 'catalog_only');
    assert.equal(sess.stdout.includes(SECRET_A), false);

    const rev = runCli(['review', protectedA, '--password-cmd', cmdA]);
    assert.equal(rev.status, 0, rev.stdout + rev.stderr);
    assert.equal(rev.stdout.includes(SECRET_A), false);

    const diffRes = runCli(['diff', protectedA, protectedB, '--left-password-cmd', cmdA, '--right-password-cmd', cmdB]);
    assert.equal(diffRes.status, 0, diffRes.stdout + diffRes.stderr);
    assert.equal(diffRes.stdout.includes(SECRET_A), false);
    assert.equal(diffRes.stdout.includes(SECRET_B), false);

    const expPath = path.join(dir, 'from-protected.draft.json');
    const expRes = runCli(['export-draft', protectedA, '--output', expPath, '--password-cmd', cmdA]);
    assert.equal(expRes.status, 0, expRes.stdout + expRes.stderr);

    const protDigest = sha256Prefixed(fs.readFileSync(protectedA));
    const editsPath = path.join(dir, 'prot-edits.json');
    const soRes = runCli(['source-open', protectedA, '--expected-a', protDigest, '--output', editsPath, '--password-cmd', cmdA]);
    assert.equal(soRes.status, 0, soRes.stdout + soRes.stderr);

    const repackedProt = path.join(dir, 'repacked-prot.kdna');
    const spRes = runCli(['source-pack', protectedA, '--edits', editsPath, '--expected-a', protDigest, '--output', repackedProt, '--password-cmd', cmdA]);
    assert.equal(spRes.status, 0, spRes.stdout + spRes.stderr);

    const unprotPath = path.join(dir, 'unprotected.kdna');
    const unpRes = runCli(['unprotect', protectedA, '--output', unprotPath, '--password-cmd', cmdA]);
    assert.equal(unpRes.status, 0, unpRes.stdout + unpRes.stderr);
    assert.equal(unpRes.stdout.includes(SECRET_A), false);

    // Verify no unexpected temp files were left behind in workdir
    const expectedAdded = new Set([
      'protected-a.kdna', 'protected-b.kdna', 'from-protected.draft.json',
      'prot-edits.json', 'repacked-prot.kdna', 'unprotected.kdna',
    ]);
    for (const f of fs.readdirSync(dir)) {
      if (!beforeFiles.has(f)) {
        assert.ok(expectedAdded.has(f), `Unexpected leftover file in workdir: ${f}`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 2 (e-2): --password-cmd & --password-keychain negative security checks fail closed with zero secret leakage', async () => {
  const dir = makeTempWorkDir('kdna-s2-pwsec-');
  const LEAK_SENTINEL = 'DO-NOT-LEAK-SENTINEL-774411';
  const PWNED_MARKER = path.join(dir, 'shell-injection-marker.txt');

  try {
    const { assetPath } = createSampleAsset(dir, 'sec');
    const protectedPath = path.join(dir, 'locked.kdna');
    const pwFile = path.join(dir, 'pw.txt');
    fs.writeFileSync(pwFile, 'valid-secret-passphrase\n', { mode: 0o600 });
    assert.equal(runCli(['protect', assetPath, '--output', protectedPath, '--password-file', pwFile]).status, 0);

    // 1. Shell injection metacharacters, empty, and unclosed quotes MUST fail closed before exec
    const unsafeCommands = [
      `echo ok; touch "${PWNED_MARKER}"`,
      `echo ok | cat`,
      `echo ok && touch "${PWNED_MARKER}"`,
      `echo \`touch ${PWNED_MARKER}\``,
      `echo $(touch ${PWNED_MARKER})`,
      `echo ok > "${PWNED_MARKER}"`,
      `cat < "${pwFile}"`,
      'echo ok\necho bad',
      'echo ok\recho bad',
      'echo ok\0bad',
      '',
      '   \t  ',
      'op read "unterminated',
      "op read 'unterminated",
    ];
    for (const badCmd of unsafeCommands) {
      assert.throws(() => parsePasswordCommand(badCmd), (err) => err && err.code === 'KDNA_PASSWORD_CMD_UNSAFE');
      if (badCmd.includes('\0')) {
        const res = await invoke(['read', protectedPath, '--password-cmd', badCmd]);
        assert.equal(res.code, 2);
        assert.equal(res.json.code, 'KDNA_PASSWORD_CMD_UNSAFE');
      } else {
        const res = runCli(['read', protectedPath, '--password-cmd', badCmd]);
        assert.equal(res.status, 2, `Expected exit 2 for unsafe cmd=${JSON.stringify(badCmd)}, got ${res.status}: ${res.stdout}`);
        assert.equal(JSON.parse(res.stdout).code, 'KDNA_PASSWORD_CMD_UNSAFE');
      }
      assert.equal(fs.existsSync(PWNED_MARKER), false, `Shell metacharacter MUST never execute for cmd=${JSON.stringify(badCmd)}`);
    }

    // 2. Non-zero exit command printing secret to stdout+stderr MUST fail closed without leaking stdout/stderr
    const failHelper = path.join(dir, 'fail-leak.js');
    fs.writeFileSync(failHelper, `process.stdout.write(${JSON.stringify(LEAK_SENTINEL)}); process.stderr.write(${JSON.stringify(LEAK_SENTINEL)}); process.exit(1);`);
    const failRes = runCli(['read', protectedPath, '--password-cmd', `"${process.execPath}" "${failHelper}"`]);
    assert.equal(failRes.status, 1);
    assert.equal(JSON.parse(failRes.stdout).code, 'KDNA_PASSWORD_CMD_FAILED');
    assert.equal(failRes.stdout.includes(LEAK_SENTINEL), false, 'stdout must never leak secret on cmd failure');
    assert.equal(failRes.stderr.includes(LEAK_SENTINEL), false, 'stderr must never leak secret on cmd failure');

    // 3. Empty output and whitespace-only newline output refused fail-closed
    const emptyHelper = path.join(dir, 'empty.js');
    fs.writeFileSync(emptyHelper, 'process.stdout.write("\\n");');
    const emptyRes = runCli(['read', protectedPath, '--password-cmd', `"${process.execPath}" "${emptyHelper}"`]);
    assert.equal(emptyRes.status, 1);
    assert.equal(JSON.parse(emptyRes.stdout).code, 'KDNA_PASSWORD_INVALID');

    // 4. NUL byte in secret output refused fail-closed
    const nulHelper = path.join(dir, 'nul.js');
    fs.writeFileSync(nulHelper, 'process.stdout.write(Buffer.from([0x61, 0x00, 0x62, 0x0a]));');
    const nulRes = runCli(['read', protectedPath, '--password-cmd', `"${process.execPath}" "${nulHelper}"`]);
    assert.equal(nulRes.status, 1);
    assert.equal(JSON.parse(nulRes.stdout).code, 'KDNA_PASSWORD_INVALID');

    // 5. Oversized output (> 4096 bytes) refused fail-closed
    const bigHelper = path.join(dir, 'big.js');
    fs.writeFileSync(bigHelper, 'process.stdout.write("x".repeat(5000));');
    const bigRes = runCli(['read', protectedPath, '--password-cmd', `"${process.execPath}" "${bigHelper}"`]);
    assert.equal(bigRes.status, 1);
    assert.equal(JSON.parse(bigRes.stdout).code, 'KDNA_PASSWORD_INVALID');

    // 6. Timeout enforced fail-closed
    const slowHelper = path.join(dir, 'slow.js');
    fs.writeFileSync(slowHelper, 'setTimeout(() => process.stdout.write("late"), 5000);');
    assert.throws(
      () => resolvePasswordCmd(`"${process.execPath}" "${slowHelper}"`, { timeout: 60 }),
      (err) => err && err.code === 'KDNA_PASSWORD_CMD_TIMEOUT',
    );

    // 7. Conflicting password sources refused with KDNA_ARGUMENT_CONFLICT (exit 2)
    for (const conflictArgs of [
      ['read', protectedPath, '--password-file', pwFile, '--password-cmd', `"${process.execPath}" "${emptyHelper}"`],
      ['read', protectedPath, '--password-env', 'KDNA_X', '--password-keychain', 'kdna:test-acct'],
      ['protect', assetPath, '--output', path.join(dir, 'x.kdna'), '--password-cmd', `"${process.execPath}" "${emptyHelper}"`, '--password-keychain', 'kdna:test-acct'],
      ['diff', protectedPath, protectedPath, '--password-cmd', `"${process.execPath}" "${emptyHelper}"`, '--left-password-keychain', 'kdna:test-acct'],
      ['inspect', protectedPath, '--metadata', '--password-keychain', 'kdna:test-acct'],
    ]) {
      const cRes = runCli(conflictArgs);
      assert.equal(cRes.status, 2, `Expected conflict exit 2 for ${conflictArgs.join(' ')}: ${cRes.stdout}`);
      assert.equal(JSON.parse(cRes.stdout).code, 'KDNA_ARGUMENT_CONFLICT');
    }

    // 8. --password-keychain safe argv construction across macOS, Linux, and Windows + fail-closed checks
    assert.deepEqual(parseKeychainSpec('my-asset'), { service: 'kdna', account: 'my-asset' });
    assert.deepEqual(parseKeychainSpec('com.aikdna.cli:asset:team'), { service: 'com.aikdna.cli', account: 'asset:team' });
    for (const badSpec of ['', '   ', ':acct', 'svc:', '-flag:acct', 'svc:-flag', 'svc:bad\0acct', 'svc:bad\nacct']) {
      assert.throws(() => parseKeychainSpec(badSpec), (err) => err && err.code === 'KDNA_PASSWORD_KEYCHAIN_INVALID');
      if (badSpec.includes('\0')) {
        const badKc = await invoke(['read', protectedPath, '--password-keychain', badSpec]);
        assert.equal(badKc.code, 2);
        assert.equal(badKc.json.code, 'KDNA_PASSWORD_KEYCHAIN_INVALID');
      } else {
        const badKc = runCli(['read', protectedPath, '--password-keychain', badSpec]);
        assert.equal(badKc.status, 2);
        assert.equal(JSON.parse(badKc.stdout).code, 'KDNA_PASSWORD_KEYCHAIN_INVALID');
      }
    }

    // macOS argv check
    let captured = null;
    const macSecret = resolvePasswordKeychain('kdna-svc:acct-1', {
      platform: 'darwin',
      execFileSync(bin, args, opts) {
        captured = { bin, args, opts };
        return Buffer.from('mac-secret\n');
      },
    });
    assert.equal(Buffer.from(macSecret).toString('utf8'), 'mac-secret');
    assert.equal(captured.bin, 'security');
    assert.deepEqual(captured.args, ['find-generic-password', '-w', '-s', 'kdna-svc', '-a', 'acct-1']);
    assert.equal(captured.opts.shell, false);

    // Linux argv check + fail-closed when secret-tool unavailable (ENOENT)
    const linuxSecret = resolvePasswordKeychain('acct-only', {
      platform: 'linux',
      execFileSync(bin, args, opts) {
        captured = { bin, args, opts };
        return Buffer.from('linux-secret\n');
      },
    });
    assert.equal(Buffer.from(linuxSecret).toString('utf8'), 'linux-secret');
    assert.equal(captured.bin, 'secret-tool');
    assert.deepEqual(captured.args, ['lookup', 'service', 'kdna', 'account', 'acct-only']);
    assert.equal(captured.opts.shell, false);

    assert.throws(
      () => resolvePasswordKeychain('kdna:acct', {
        platform: 'linux',
        execFileSync() {
          const e = new Error('spawnSync secret-tool ENOENT');
          e.code = 'ENOENT';
          throw e;
        },
      }),
      (err) => err && err.code === 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE',
    );

    // Windows argv check: static EncodedCommand, shell: false, target passed strictly via env (zero script interpolation)
    const winSecret = resolvePasswordKeychain('kdna-win:acct-w', {
      platform: 'win32',
      execFileSync(bin, args, opts) {
        captured = { bin, args, opts };
        return Buffer.from('win-secret\r\n');
      },
    });
    assert.equal(Buffer.from(winSecret).toString('utf8'), 'win-secret');
    assert.equal(captured.bin, 'powershell.exe');
    assert.equal(captured.args[0], '-NoProfile');
    assert.equal(captured.args[1], '-NonInteractive');
    assert.equal(captured.args[2], '-EncodedCommand');
    assert.equal(captured.opts.shell, false);
    assert.equal(captured.opts.env.KDNA_CREDMAN_TARGET, 'kdna-win:acct-w');

    // Unsupported platform fails closed
    assert.throws(
      () => resolvePasswordKeychain('kdna:acct', { platform: 'freebsd' }),
      (err) => err && err.code === 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE',
    );

    // Keychain lookup failure scrubs buffers and never leaks secret
    assert.throws(
      () => resolvePasswordKeychain('kdna:missing', {
        platform: 'darwin',
        execFileSync() {
          const e = new Error('security failed: ' + LEAK_SENTINEL);
          e.stdout = Buffer.from(LEAK_SENTINEL);
          e.stderr = Buffer.from(LEAK_SENTINEL);
          throw e;
        },
      }),
      (err) => err && err.code === 'KDNA_PASSWORD_KEYCHAIN_NOT_FOUND' && !String(err.message).includes(LEAK_SENTINEL),
    );

    // Live CLI keychain lookup for a non-existent entry fails closed cleanly
    const liveMissingKc = runCli(['read', protectedPath, '--password-keychain', 'kdna:nonexistent-stage02-regression-entry-999999']);
    assert.equal(liveMissingKc.status, 1);
    const liveKcJson = JSON.parse(liveMissingKc.stdout);
    assert.ok(
      liveKcJson.code === 'KDNA_PASSWORD_KEYCHAIN_NOT_FOUND' || liveKcJson.code === 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE',
      `Unexpected keychain error code: ${liveKcJson.code}`,
    );

    // 9. kdna explain documents all new password error codes
    for (const code of [
      'KDNA_PASSWORD_CMD_UNSAFE',
      'KDNA_PASSWORD_CMD_FAILED',
      'KDNA_PASSWORD_CMD_TIMEOUT',
      'KDNA_PASSWORD_KEYCHAIN_INVALID',
      'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE',
      'KDNA_PASSWORD_KEYCHAIN_NOT_FOUND',
    ]) {
      const exp = runCli(['explain', code]);
      assert.equal(exp.status, 0, `explain ${code} failed: ${exp.stdout}`);
      assert.equal(JSON.parse(exp.stdout).status, 'ok');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('0.47.11 Fix 1: Windows CredMan decoder handles pure CJK UTF-16LE (no NULs), UTF-16LE/UTF-8 BOMs, ASCII UTF-8/UTF-16LE, and fails closed on invalid blobs', () => {
  const decodeStr = (buf) => Buffer.from(decodeWin32CredManBlob(buf)).toString('utf8');

  // 1. ASCII UTF-8 and UTF-8 CJK
  assert.equal(decodeStr(Buffer.from('ascii-secret-123', 'utf8')), 'ascii-secret-123');
  assert.equal(decodeStr(Buffer.from('中文密码', 'utf8')), '中文密码');

  // 2. ASCII UTF-16LE (contains 0x00 high bytes)
  const asciiUtf16 = Buffer.from('win-ascii-pass!', 'utf16le');
  assert.ok(asciiUtf16.includes(0x00));
  assert.equal(decodeStr(asciiUtf16), 'win-ascii-pass!');

  // 3. Pure CJK/Chinese/Japanese UTF-16LE with ZERO 0x00 bytes (previously corrupted by $hasNull check!)
  for (const secret of ['中文密码', '密码测试', '日本語鍵']) {
    const rawUtf16 = Buffer.from(secret, 'utf16le');
    assert.equal(rawUtf16.includes(0x00), false, `fixture "${secret}" must have zero 0x00 bytes in UTF-16LE`);
    assert.equal(decodeStr(rawUtf16), secret, `failed to decode pure-CJK UTF-16LE "${secret}"`);
  }

  // 4. Ambiguous single-char "中" (U+4E2D = 0x2D 0x4E = ASCII "-N"):
  //    without BOM strict UTF-8 wins ("-N"), with UTF-16LE BOM (FF FE) decodes to "中"
  const zhongRaw = Buffer.from('中', 'utf16le');
  assert.deepEqual([...zhongRaw], [0x2d, 0x4e]);
  assert.equal(decodeStr(zhongRaw), '-N');
  assert.equal(decodeStr(Buffer.concat([Buffer.from([0xff, 0xfe]), zhongRaw])), '中');

  // 5. Explicit UTF-16LE BOM (FF FE) and UTF-8 BOM (EF BB BF)
  assert.equal(decodeStr(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文密码', 'utf16le')])), '中文密码');
  assert.equal(decodeStr(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('bom-ascii', 'utf16le')])), 'bom-ascii');
  assert.equal(decodeStr(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('中文密码', 'utf8')])), '中文密码');
  assert.equal(decodeStr(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('bom-utf8', 'utf8')])), 'bom-utf8');

  // 6. Fail-closed invalid blobs (empty, BOM-only, odd-length invalid bytes, lone surrogates, embedded NUL)
  const invalidBlobs = [
    Buffer.alloc(0),
    Buffer.from([0xff, 0xfe]),
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from([0xff, 0xfe, 0x61]),
    Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0xfe]),
    Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x00, 0x62]),
    Buffer.from([0xff, 0x80, 0x81]),
    Buffer.from([0x61, 0x00, 0x62]),
    Buffer.from([0x61, 0x00, 0x00, 0x00, 0x62, 0x00]),
    Buffer.from([0x01, 0xd8]),
    Buffer.from([0x00, 0xd8]),
  ];
  for (const bad of invalidBlobs) {
    assert.throws(
      () => decodeWin32CredManBlob(bad),
      (err) => err && err.code === 'KDNA_PASSWORD_INVALID',
      `expected KDNA_PASSWORD_INVALID for ${bad.toString('hex')}`,
    );
  }

  // 7. Embedded PowerShell script carries strict UTF-8/UTF-16LE decoding, BOM checks, and buffer wiping,
  //    and exit status 45 maps cleanly to KDNA_PASSWORD_INVALID on win32
  assert.ok(WIN32_CREDMAN_SCRIPT.includes('UTF8Encoding($false, $true)'));
  assert.ok(WIN32_CREDMAN_SCRIPT.includes('UnicodeEncoding($false, $false, $true)'));
  assert.ok(WIN32_CREDMAN_SCRIPT.includes('0xFF') && WIN32_CREDMAN_SCRIPT.includes('0xFE'));
  assert.ok(WIN32_CREDMAN_SCRIPT.includes('0xEF') && WIN32_CREDMAN_SCRIPT.includes('0xBB') && WIN32_CREDMAN_SCRIPT.includes('0xBF'));
  assert.ok(WIN32_CREDMAN_SCRIPT.includes('[Array]::Clear($b, 0, $b.Length)'));
  assert.throws(
    () => resolvePasswordKeychain('kdna:corrupt-blob', {
      platform: 'win32',
      execFileSync() {
        const e = new Error('powershell exit 45');
        e.status = 45;
        throw e;
      },
    }),
    (err) => err && err.code === 'KDNA_PASSWORD_INVALID',
  );
});

test('Windows PowerShell Constrained Language Mode / WDAC / AppLocker failures classify as KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE (never NOT_FOUND) with zero secret leakage', () => {
  const LEAK = 'CLM-STDERR-SENTINEL-998877';

  // 1. Embedded PowerShell script checks FullLanguage mode, uses $env:KDNA_CREDMAN_TARGET, and maps Add-Type failure to exit 46
  assert.ok(WIN32_CREDMAN_SCRIPT.includes('LanguageMode -ne "FullLanguage") { exit 46 }'));
  assert.ok(WIN32_CREDMAN_SCRIPT.includes('$env:KDNA_CREDMAN_TARGET'));
  assert.ok(WIN32_CREDMAN_SCRIPT.includes('} catch { exit 46 }'));

  // 2. Exit 46 (CLM / WDAC / AppLocker) -> KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE
  assert.throws(
    () => resolvePasswordKeychain('kdna:win-clm', {
      platform: 'win32',
      execFileSync() {
        const e = new Error('powershell exit 46');
        e.status = 46;
        throw e;
      },
    }),
    (err) => err && err.code === 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE' && err.reason === 'win32_powershell_clm_or_wdac_blocked',
  );

  // 3. Raw CLM / Add-Type / AppLocker / WDAC stderr diagnostics (even with exit 1) -> UNAVAILABLE + buffers zeroed!
  const clmStderrCases = [
    'Add-Type : Cannot add type. Definition of new types is not supported in this language mode. ' + LEAK,
    'ConstrainedLanguage mode blocked dynamic type compilation: ' + LEAK,
    'Application Control policy (WDAC) has blocked csc.exe: ' + LEAK,
    'AppLocker policy blocked execution by system administrator: ' + LEAK,
  ];
  for (const stderrText of clmStderrCases) {
    const outBuf = Buffer.from(LEAK, 'utf8');
    const errBuf = Buffer.from(stderrText, 'utf8');
    assert.throws(
      () => resolvePasswordKeychain('kdna:win-clm-msg', {
        platform: 'win32',
        execFileSync() {
          const e = new Error('Command failed');
          e.status = 1;
          e.stdout = outBuf;
          e.stderr = errBuf;
          throw e;
        },
      }),
      (err) => err
        && err.code === 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE'
        && err.reason === 'win32_powershell_clm_or_wdac_blocked'
        && !String(err.message).includes(LEAK),
    );
    assert.equal(outBuf.every(b => b === 0), true, 'stdout buffer must be wiped');
    assert.equal(errBuf.every(b => b === 0), true, 'stderr buffer must be wiped');
  }

  // 4. EACCES / non-44 PowerShell crash -> KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE; exit 44 -> STILL NOT_FOUND
  assert.throws(
    () => resolvePasswordKeychain('kdna:win-eacces', {
      platform: 'win32',
      execFileSync() {
        const e = new Error('spawnSync powershell.exe EACCES');
        e.code = 'EACCES';
        throw e;
      },
    }),
    (err) => err && err.code === 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE',
  );
  assert.throws(
    () => resolvePasswordKeychain('kdna:win-exit1', {
      platform: 'win32',
      execFileSync() {
        const e = new Error('powershell exit 1');
        e.status = 1;
        throw e;
      },
    }),
    (err) => err && err.code === 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE',
  );
  assert.throws(
    () => resolvePasswordKeychain('kdna:win-missing', {
      platform: 'win32',
      execFileSync() {
        const e = new Error('powershell exit 44');
        e.status = 44;
        throw e;
      },
    }),
    (err) => err && err.code === 'KDNA_PASSWORD_KEYCHAIN_NOT_FOUND',
  );

  // 5. kdna explain documents --password-cmd guidance for KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE
  const exp = runCli(['explain', 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE']);
  assert.equal(exp.status, 0, exp.stdout);
  const expJson = JSON.parse(exp.stdout);
  assert.match(expJson.summary, /Constrained Language Mode|WDAC|AppLocker/i);
  assert.match(expJson.next, /--password-cmd/);
});
