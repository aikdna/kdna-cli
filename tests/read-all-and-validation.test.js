'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { run } = require('../src/public-cli.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_BIN = path.join(REPO_ROOT, 'src', 'cli.js');

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: 'utf8',
    ...opts,
  });
}

async function invoke(args, { isTTY, stdoutIsTTY } = {}) {
  const chunks = [];
  const out = {
    isTTY: stdoutIsTTY,
    write(chunk) {
      chunks.push(String(chunk));
      return true;
    },
  };
  const input = (async function* () {})();
  const options = isTTY === undefined ? {} : { isTTY };
  const code = await run(args, out, input, options);
  const text = chunks.join('');
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON output */ }
  return { code, text, json };
}

function buildMultiJudgmentDraft(count, { assetId = `cap-test-${count}` } = {}) {
  const judgments = [];
  for (let i = 1; i <= count; i++) {
    const id = `rule:j-${String(i).padStart(2, '0')}`;
    judgments.push({
      id,
      focus: `Judgment focus #${i}`,
      statement: `Never skip verification step #${i} before shipping production artifacts.`,
      applies_when: `Applies to verification stage #${i}.`,
      boundaries: `Boundary #${i}: local dry-run tests with synthetic fixtures only.`,
      method: {
        term: 'experience',
        roles: {
          lesson: `Observed regression #${i} when step #${i} was skipped.`,
        },
      },
      reasons: [`Protects invariant #${i} against silent regressions.`],
    });
  }
  return {
    format: 'kdna.draft/1',
    asset: {
      id: assetId,
      version: '1.0.0',
      title: `Cap Test Asset (${count})`,
      summary: `Synthetic ${count}-judgment asset for verifying kdna read --all cap behavior.`,
      language: 'en',
    },
    actors: [{ id: 'author', name: 'Test Author' }],
    scope: 'Automated verification of kdna read --all cap behavior.',
    highest_question: 'How should single-step full reads bound context size?',
    judgments,
  };
}

function createAssetFromDraft(dir, name, draft) {
  const draftPath = path.join(dir, `${name}.draft.json`);
  const assetPath = path.join(dir, `${name}.kdna`);
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  const res = runCli(['create', '--draft', draftPath, '--output', assetPath]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return assetPath;
}

test('0.47.11 Fix 3: kdna read pre-validates --mode whitelist and required companion flags BEFORE touching the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-read-preval-'));
  try {
    const missingFile = path.join(dir, 'does-not-exist.kdna');
    const corruptFile = path.join(dir, 'not-a-kdna.txt');
    fs.writeFileSync(corruptFile, 'definitely not a zip container');

    for (const target of [missingFile, corruptFile]) {
      // 1. Unknown --mode fails BEFORE reading the file with KDNA_ARGUMENT_INVALID (never READ_INPUT_INVALID)
      for (const badMode of ['bogus', 'full', 'all', 'summary']) {
        const res = runCli(['read', target, '--mode', badMode]);
        assert.equal(res.status, 2, `expected exit 2 for --mode ${badMode}, got ${res.status}: ${res.stdout}`);
        const parsed = JSON.parse(res.stdout);
        assert.equal(parsed.code, 'KDNA_ARGUMENT_INVALID');
        assert.equal(parsed.diagnostic.flag, '--mode');
        assert.equal(parsed.diagnostic.value, badMode);
        assert.equal(parsed.diagnostic.reason, 'invalid_read_mode');
        for (const validMode of ['catalog', 'overview', 'whole_asset', 'exact_selection', 'expand']) {
          assert.ok(parsed.diagnostic.hint.includes(validMode), `hint must list valid mode "${validMode}": ${parsed.diagnostic.hint}`);
        }
      }

      // Human-formatted invalid --mode also renders cleanly without misleading READ_INPUT_INVALID
      const badModeHuman = runCli(['read', target, '--mode', 'bogus', '--format', 'human']);
      assert.equal(badModeHuman.status, 2);
      assert.match(badModeHuman.stdout, /KDNA_ARGUMENT_INVALID/);
      assert.match(badModeHuman.stdout, /catalog,\s+overview,\s+whole_asset,\s+exact_selection,\s+expand/);
      assert.doesNotMatch(badModeHuman.stdout, /READ_INPUT_INVALID/);

      // 2. --mode exact_selection without --judgment-id / --section / --all fails BEFORE reading the file
      const missingSel = runCli(['read', target, '--mode', 'exact_selection']);
      assert.equal(missingSel.status, 2, missingSel.stdout);
      const missingSelJson = JSON.parse(missingSel.stdout);
      assert.equal(missingSelJson.code, 'KDNA_ARGUMENT_INVALID');
      assert.equal(missingSelJson.diagnostic.flag, '--judgment-id');
      assert.equal(missingSelJson.diagnostic.reason, 'exact_selection_requires_judgment_id');
      assert.match(missingSelJson.diagnostic.hint, /--judgment-id/);
      assert.match(missingSelJson.diagnostic.hint, /--all/);

      // 3. --mode expand without --expand-target / --session fails BEFORE reading the file
      const missingExpand = runCli(['read', target, '--mode', 'expand']);
      assert.equal(missingExpand.status, 2, missingExpand.stdout);
      const missingExpandJson = JSON.parse(missingExpand.stdout);
      assert.equal(missingExpandJson.code, 'KDNA_ARGUMENT_INVALID');
      assert.equal(missingExpandJson.diagnostic.flag, '--mode');
      assert.equal(missingExpandJson.diagnostic.reason, 'expand_requires_target_or_session');
      assert.match(missingExpandJson.diagnostic.hint, /--expand-target/);
      assert.match(missingExpandJson.diagnostic.hint, /--session/);

      // 4. --all mutually exclusive with --judgment-id, incompatible --mode, --section, --expand-target, --session
      for (const badAllArgs of [
        ['read', target, '--all', '--judgment-id', 'j:01'],
        ['read', target, '--all', '--mode', 'catalog'],
        ['read', target, '--all', '--mode', 'overview'],
        ['read', target, '--all', '--mode', 'whole_asset'],
        ['read', target, '--all', '--mode', 'expand'],
        ['read', target, '--all', '--section', 'sec:1'],
        ['read', target, '--all', '--expand-target', 'example:ex:1'],
        ['read', target, '--all', '--session'],
      ]) {
        const res = runCli(badAllArgs);
        assert.equal(res.status, 2, `expected exit 2 for ${badAllArgs.join(' ')}, got ${res.status}: ${res.stdout}`);
        const parsed = JSON.parse(res.stdout);
        assert.equal(parsed.code, 'KDNA_ARGUMENT_INVALID', `expected KDNA_ARGUMENT_INVALID for ${badAllArgs.join(' ')}`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('0.47.11 Feature 4: kdna read --all reads <= 25 judgments in one step (preserving Reality > File, boundaries, exceptions, conflict brakes, TTY/JSON/protected) and fails closed above 25', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-read-all-'));
  try {
    // 0. Single-judgment compact starter fits under 32 KiB even in uncompacted JSON body mode
    const singleDraft = path.join(dir, 'single.draft.json');
    const singleAsset = path.join(dir, 'single.kdna');
    assert.equal(runCli(['init', '--example', '--output', singleDraft]).status, 0);
    assert.equal(runCli(['create', '--draft', singleDraft, '--output', singleAsset]).status, 0);
    const singleAllRes = runCli(['read', singleAsset, '--all']);
    assert.equal(singleAllRes.status, 0, singleAllRes.stdout + singleAllRes.stderr);
    assert.ok(Buffer.byteLength(singleAllRes.stdout, 'utf8') <= 32768);
    assert.equal(JSON.parse(singleAllRes.stdout).status, 'ready');

    // 1. Graph starter asset (3 judgments, boundaries, conditional exceptions, conflict brake)
    const graphDraft = path.join(dir, 'graph.draft.json');
    const graphAsset = path.join(dir, 'graph.kdna');
    assert.equal(runCli(['init', '--template', 'graph', '--example', '--output', graphDraft]).status, 0);
    assert.equal(runCli(['create', '--draft', graphDraft, '--output', graphAsset]).status, 0);

    const catJson = JSON.parse(runCli(['read', graphAsset, '--mode', 'catalog']).stdout);
    const expectedIds = catJson.content.catalog.map(c => c.judgment_id);
    assert.ok(expectedIds.length >= 2 && expectedIds.length <= 25);

    // Compact JSON --all fits well under 32 KiB without override
    const allCompactRes = runCli(['read', graphAsset, '--all', '--compact']);
    assert.equal(allCompactRes.status, 0, allCompactRes.stdout + allCompactRes.stderr);
    assert.ok(Buffer.byteLength(allCompactRes.stdout, 'utf8') <= 32768);
    const allCompact = JSON.parse(allCompactRes.stdout);
    assert.deepEqual(allCompact.judgments.map(j => j.id), expectedIds);
    assert.ok(Array.isArray(allCompact.relationships) && allCompact.relationships.some(r => (r.kind?.term ?? r.kind) === 'conflict'), 'conflict brake must be preserved');

    // Uncompacted piped JSON body (~65 KB) & --view full/raw fail closed under default 32 KiB guard (zero bypass!)
    // and succeed when caller passes explicit --max-all-bytes override
    const allUncompactedBlocked = runCli(['read', graphAsset, '--all']);
    assert.equal(allUncompactedBlocked.status, 1, allUncompactedBlocked.stdout);
    const blockedBodyJson = JSON.parse(allUncompactedBlocked.stdout);
    assert.equal(blockedBodyJson.code, 'KDNA_READ_ALL_TOO_LARGE');
    assert.equal(blockedBodyJson.basis, 'body');
    assert.ok(blockedBodyJson.projected_bytes > 32768);

    const allJsonRes = runCli(['read', graphAsset, '--all', '--max-all-bytes', String(blockedBodyJson.projected_bytes)]);
    assert.equal(allJsonRes.status, 0, allJsonRes.stdout + allJsonRes.stderr);
    const allJson = JSON.parse(allJsonRes.stdout);
    assert.equal(allJson.status, 'ready');
    assert.deepEqual(allJson.content.selected.judgment_ids, expectedIds);

    const allExplicitModeRes = runCli(['read', graphAsset, '--mode', 'exact_selection', '--all', '--compact']);
    assert.equal(allExplicitModeRes.status, 0, allExplicitModeRes.stdout + allExplicitModeRes.stderr);
    assert.deepEqual(JSON.parse(allExplicitModeRes.stdout).judgments.map(j => j.id), expectedIds);

    // --format human AND interactive TTY --all preserve Reality > File, boundaries, exceptions, and conflict brakes
    const allHumanRes = runCli(['read', graphAsset, '--all', '--format', 'human']);
    assert.equal(allHumanRes.status, 0, allHumanRes.stdout + allHumanRes.stderr);
    assert.match(allHumanRes.stdout, /Reality > File:/);
    assert.match(allHumanRes.stdout, /Boundaries:/);
    assert.match(allHumanRes.stdout, /Exceptions:/);
    assert.match(allHumanRes.stdout, /\[conflict\]/);
    for (const jid of expectedIds) {
      assert.ok(allHumanRes.stdout.includes(jid), `human output must include judgment ${jid}`);
    }

    const allTty = await invoke(['read', graphAsset, '--all'], { isTTY: true });
    assert.equal(allTty.code, 0, allTty.text);
    assert.equal(allTty.json, null, 'TTY --all must default to human output');
    assert.match(allTty.text, /Reality > File:/);
    assert.match(allTty.text, /\[conflict\]/);

    // Password-protected asset works seamlessly with --all (single decryption pass)
    const lockedAsset = path.join(dir, 'graph-locked.kdna');
    const pwEnv = { ...process.env, KDNA_ALL_TEST_PW: 'kdna-read-all-secret-passphrase' };
    assert.equal(runCli(['protect', graphAsset, '--output', lockedAsset, '--password-env', 'KDNA_ALL_TEST_PW'], { env: pwEnv }).status, 0);
    const lockedAll = runCli(['read', lockedAsset, '--all', '--compact', '--password-env', 'KDNA_ALL_TEST_PW'], { env: pwEnv });
    assert.equal(lockedAll.status, 0, lockedAll.stdout + lockedAll.stderr);
    assert.deepEqual(JSON.parse(lockedAll.stdout).judgments.map(j => j.id), expectedIds);

    // 2. Exact soft-cap boundary: 25 judgments succeeds cleanly in compact & human modes (both <= 32 KiB)
    const asset25 = createAssetFromDraft(dir, 'cap-25', buildMultiJudgmentDraft(25));
    const res25Compact = runCli(['read', asset25, '--all', '--compact']);
    assert.equal(res25Compact.status, 0, res25Compact.stdout + res25Compact.stderr);
    assert.ok(Buffer.byteLength(res25Compact.stdout, 'utf8') <= 32768);
    assert.equal(JSON.parse(res25Compact.stdout).judgments.length, 25);

    const res25Human = runCli(['read', asset25, '--all', '--format', 'human']);
    assert.equal(res25Human.status, 0, res25Human.stdout + res25Human.stderr);
    assert.ok(Buffer.byteLength(res25Human.stdout, 'utf8') <= 32768);

    // 3. Above soft cap: 26 judgments fails closed with KDNA_READ_ALL_LIMIT_EXCEEDED (JSON & human)
    const asset26 = createAssetFromDraft(dir, 'cap-26', buildMultiJudgmentDraft(26));
    const res26Json = runCli(['read', asset26, '--all']);
    assert.equal(res26Json.status, 1, res26Json.stdout + res26Json.stderr);
    const parsed26 = JSON.parse(res26Json.stdout);
    assert.equal(parsed26.status, 'rejected');
    assert.equal(parsed26.code, 'KDNA_READ_ALL_LIMIT_EXCEEDED');
    assert.equal(parsed26.judgment_count, 26);
    assert.equal(parsed26.max_judgments, 25);
    assert.equal(parsed26.action_authorized, false);
    assert.match(parsed26.message, /26/);
    assert.match(parsed26.message, /25/);
    assert.match(parsed26.message, /catalog/);
    assert.match(parsed26.message, /exact_selection/);

    const res26Human = runCli(['read', asset26, '--all', '--format', 'human']);
    assert.equal(res26Human.status, 1);
    assert.match(res26Human.stdout, /KDNA_READ_ALL_LIMIT_EXCEEDED/);
    assert.match(res26Human.stdout, /26/);
    assert.match(res26Human.stdout, /25/);
    assert.match(res26Human.stdout, /--mode catalog/);

    // 4. kdna explain documents KDNA_READ_ALL_LIMIT_EXCEEDED, slim --help stays 26 lines, read --help documents --all
    const exp = runCli(['explain', 'KDNA_READ_ALL_LIMIT_EXCEEDED']);
    assert.equal(exp.status, 0, exp.stdout);
    assert.equal(JSON.parse(exp.stdout).status, 'ok');

    const slimHelp = runCli(['--help']);
    assert.equal(slimHelp.status, 0);
    assert.equal(slimHelp.stdout.trimEnd().split('\n').length, 26, 'top-level --help must stay strictly 26 lines');

    const readHelp = runCli(['read', '--help']);
    assert.equal(readHelp.status, 0);
    assert.match(readHelp.stdout, /--all/);
    assert.match(readHelp.stdout, /--max-all-bytes/);
    assert.match(readHelp.stdout, /KDNA_READ_ALL_LIMIT_EXCEEDED/);
    assert.match(readHelp.stdout, /KDNA_READ_ALL_TOO_LARGE/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('byte-bounded kdna read --all rejects >32 KiB exemplars with KDNA_READ_ALL_TOO_LARGE and honors --max-all-bytes override', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-read-all-bytes-'));
  try {
    // 1. Pre-validation BEFORE touching file: --max-all-bytes requires --all, must be positive int, disallowed with --session
    const missingFile = path.join(dir, 'nonexistent.kdna');
    const withoutAll = runCli(['read', missingFile, '--max-all-bytes', '65536']);
    assert.equal(withoutAll.status, 2, withoutAll.stdout);
    assert.equal(JSON.parse(withoutAll.stdout).code, 'KDNA_ARGUMENT_INVALID');
    assert.equal(JSON.parse(withoutAll.stdout).diagnostic.reason, 'max_all_bytes_requires_all');

    for (const badVal of ['0', '-100', 'abc', '32.5']) {
      const badRes = runCli(['read', missingFile, '--all', '--max-all-bytes', badVal]);
      assert.equal(badRes.status, 2, `expected exit 2 for --max-all-bytes ${badVal}: ${badRes.stdout}`);
      assert.equal(JSON.parse(badRes.stdout).code, 'KDNA_ARGUMENT_INVALID');
      assert.equal(JSON.parse(badRes.stdout).diagnostic.reason, 'invalid_max_all_bytes');
    }

    const withSession = runCli(['read', missingFile, '--session', '--max-all-bytes', '65536']);
    assert.equal(withSession.status, 2, withSession.stdout);
    assert.equal(JSON.parse(withSession.stdout).code, 'KDNA_ARGUMENT_INVALID');
    assert.equal(JSON.parse(withSession.stdout).diagnostic.reason, 'flag_not_allowed_with_session');

    // 2. Build a dense 20-judgment exemplar (<= 25 judgments, but > 32,768 bytes in BOTH compact JSON and human output)
    const denseJudgments = [];
    const denseBlock = 'Always verify concrete live evidence, regression tests, security boundaries, and rollback paths before shipping changes to production workloads. '.repeat(12);
    for (let i = 1; i <= 20; i++) {
      denseJudgments.push({
        id: `dense:j-${String(i).padStart(2, '0')}`,
        focus: `Dense production engineering guardrail #${i}`,
        statement: `Rule #${i}: ${denseBlock}`,
        applies_when: `Applies to production change review stage #${i} across critical services.`,
        boundaries: `Boundary #${i}: only synthetic isolated unit tests may bypass live telemetry verification.`,
        misuse: [`Misuse #${i}: treating a passing mock test as proof of live production safety.`],
        method: {
          term: 'experience',
          roles: {
            lesson: `Incident #${i} demonstrated silent failure when guardrail #${i} was omitted. ${denseBlock.slice(0, 300)}`,
          },
        },
        reasons: [`Reason #${i}: protects operator trust and deterministic rollback guarantees.`],
      });
    }
    const denseDraft = {
      format: 'kdna.draft/1',
      asset: {
        id: 'dense-exemplar-20',
        version: '1.0.0',
        title: 'Dense 20-Judgment Exemplar',
        summary: 'Synthetic dense 20-judgment asset exceeding 32 KiB projected output.',
        language: 'en',
      },
      actors: [{ id: 'author', name: 'Test Author' }],
      scope: 'Regression coverage for byte-bounded kdna read --all.',
      highest_question: 'How should dense <=25 judgment works avoid blowing agent context windows?',
      judgments: denseJudgments,
    };
    const denseAsset = createAssetFromDraft(dir, 'dense-20', denseDraft);

    // Default --all (piped JSON, --compact, AND --format human) MUST fail closed with KDNA_READ_ALL_TOO_LARGE
    const denseJson = runCli(['read', denseAsset, '--all']);
    assert.equal(denseJson.status, 1, denseJson.stdout);
    const parsedDenseJson = JSON.parse(denseJson.stdout);
    assert.equal(parsedDenseJson.status, 'rejected');
    assert.equal(parsedDenseJson.code, 'KDNA_READ_ALL_TOO_LARGE');
    assert.equal(parsedDenseJson.max_all_bytes, 32768);
    assert.ok(parsedDenseJson.projected_bytes > 32768, `expected projected_bytes > 32768, got ${parsedDenseJson.projected_bytes}`);
    assert.equal(parsedDenseJson.judgment_count, 20);
    assert.equal(parsedDenseJson.action_authorized, false);
    assert.match(parsedDenseJson.message, /catalog/);
    assert.match(parsedDenseJson.message, /exact_selection/);
    assert.match(parsedDenseJson.message, /--max-all-bytes/);

    const denseCompact = runCli(['read', denseAsset, '--all', '--compact']);
    assert.equal(denseCompact.status, 1, denseCompact.stdout);
    const parsedDenseCompact = JSON.parse(denseCompact.stdout);
    assert.equal(parsedDenseCompact.code, 'KDNA_READ_ALL_TOO_LARGE');
    assert.equal(parsedDenseCompact.basis, 'compact');
    assert.ok(parsedDenseCompact.projected_bytes > 32768);
    assert.ok(parsedDenseJson.projected_bytes > parsedDenseCompact.projected_bytes, 'uncompacted body bytes must measure actual emitted body payload, not compact size');

    // Verify ZERO bypass on --view full and --view raw when compact fits under 32 KiB but uncompacted body/full/raw exceed 32 KiB!
    const sixAsset = createAssetFromDraft(dir, 'six-view-bypass', buildMultiJudgmentDraft(6, { assetId: 'six-view-bypass' }));
    const sixCompact = runCli(['read', sixAsset, '--all', '--compact']);
    assert.equal(sixCompact.status, 0, sixCompact.stdout + sixCompact.stderr);
    assert.ok(Buffer.byteLength(sixCompact.stdout, 'utf8') <= 32768);

    for (const [label, extraArgs, expectedBasis] of [
      ['piped body', [], 'body'],
      ['--view full', ['--view', 'full'], 'full'],
      ['--view raw', ['--view', 'raw'], 'raw'],
    ]) {
      const blocked = runCli(['read', sixAsset, '--all', ...extraArgs]);
      assert.equal(blocked.status, 1, `expected KDNA_READ_ALL_TOO_LARGE for ${label}: ${blocked.stdout.slice(0, 200)}`);
      const parsedBlocked = JSON.parse(blocked.stdout);
      assert.equal(parsedBlocked.code, 'KDNA_READ_ALL_TOO_LARGE', `${label} must fail closed`);
      assert.equal(parsedBlocked.basis, expectedBasis);
      assert.ok(parsedBlocked.projected_bytes > 32768, `${label} projected_bytes must reflect actual >32 KiB output`);
      // Passing exact --max-all-bytes override succeeds cleanly and matches measured byte size
      const allowed = runCli(['read', sixAsset, '--all', ...extraArgs, '--max-all-bytes', String(parsedBlocked.projected_bytes)]);
      assert.equal(allowed.status, 0, `override should pass for ${label}: ${allowed.stdout.slice(0, 200)}`);
      assert.ok(Buffer.byteLength(allowed.stdout, 'utf8') <= parsedBlocked.projected_bytes + 128);
    }

    const denseHuman = runCli(['read', denseAsset, '--all', '--format', 'human']);
    assert.equal(denseHuman.status, 1, denseHuman.stdout);
    assert.match(denseHuman.stdout, /KDNA_READ_ALL_TOO_LARGE/);
    assert.match(denseHuman.stdout, /--mode catalog/);
    assert.match(denseHuman.stdout, /--max-all-bytes/);

    // Explicit --max-all-bytes override succeeds cleanly across JSON, --compact, and --format human
    const overrideCap = String(parsedDenseCompact.projected_bytes + 1024);
    const okOverrideCompact = runCli(['read', denseAsset, '--all', '--compact', '--max-all-bytes', overrideCap]);
    assert.equal(okOverrideCompact.status, 0, okOverrideCompact.stdout + okOverrideCompact.stderr);
    const okCompactJson = JSON.parse(okOverrideCompact.stdout);
    assert.equal(okCompactJson.judgments.length, 20);
    assert.match(okCompactJson.precedence_notice, /^Reality > File:/);

    const okOverrideHuman = runCli(['read', denseAsset, '--all', '--format', 'human', '--max-all-bytes', overrideCap]);
    assert.equal(okOverrideHuman.status, 0, okOverrideHuman.stdout + okOverrideHuman.stderr);
    assert.match(okOverrideHuman.stdout, /Reality > File:/);
    assert.match(okOverrideHuman.stdout, /dense:j-20/);

    // Tight custom --max-all-bytes also bounds small assets deterministically
    const smallDraft = path.join(dir, 'small-graph.draft.json');
    const smallAsset = path.join(dir, 'small-graph.kdna');
    assert.equal(runCli(['init', '--template', 'graph', '--example', '--output', smallDraft]).status, 0);
    assert.equal(runCli(['create', '--draft', smallDraft, '--output', smallAsset]).status, 0);
    const tightRes = runCli(['read', smallAsset, '--all', '--compact', '--max-all-bytes', '2000']);
    assert.equal(tightRes.status, 1, tightRes.stdout);
    const tightJson = JSON.parse(tightRes.stdout);
    assert.equal(tightJson.code, 'KDNA_READ_ALL_TOO_LARGE');
    assert.equal(tightJson.max_all_bytes, 2000);

    // kdna explain documents KDNA_READ_ALL_TOO_LARGE
    const exp = runCli(['explain', 'KDNA_READ_ALL_TOO_LARGE']);
    assert.equal(exp.status, 0, exp.stdout);
    assert.equal(JSON.parse(exp.stdout).status, 'ok');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
