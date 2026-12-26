'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI = path.join(REPO_ROOT, 'src', 'cli.js');

function runCli(args, { cwd = REPO_ROOT, input = undefined } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

function commonBytePrefixLength(leftStr, rightStr) {
  const left = Buffer.from(leftStr, 'utf8');
  const right = Buffer.from(rightStr, 'utf8');
  const limit = Math.min(left.length, right.length);
  let i = 0;
  while (i < limit && left[i] === right[i]) i++;
  return { prefixBytes: i, leftBytes: left.length, rightBytes: right.length };
}

function buildMultiJudgmentDraft() {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: 'phase0-cache-prefix-fixture',
      asset_uid: 'uid:phase0-cache-prefix-fixture',
      version: '1.0.0',
      language: 'en',
      title: 'Phase 0 Prompt-Cache Prefix Fixture',
      summary: 'Multi-judgment fixture verifying deterministic byte prefixes with tail Request/request_id placement.',
      license: { identifier: 'Apache-2.0' },
    },
    highest_question: 'How should deterministic engineering gates keep read outputs cache-friendly without losing brakes?',
    scope: 'Applies to automated engineering release and code review verification.',
    worldview: ['Deterministic machine-readable prefixes preserve LLM KV-cache locality across repeated tool reads.'],
    value_order: ['Safety boundaries first', 'Verified reality over stale notes', 'Deterministic prefix stability'],
    boundaries: ['Never skip artifact digest verification on production builds.'],
    misuse: ['Do not treat cached status summaries as live verification.'],
    actors: [{ id: 'author', name: 'Phase 0 Author' }],
    judgments: [
      {
        id: 'j:digest-gate',
        focus: 'When must release automation verify artifact SHA-256 and canonical IR digests?',
        statement: 'Always verify artifact SHA-256 and canonical IR digests before promoting any release artifact across environments.',
        applies_when: 'Evaluating a candidate package or binary before staging or production promotion.',
        reasons: [
          'Silent truncation in edge caches and transfer relays bypasses superficial filename and size checks.',
          'Deterministic digest verification catches corrupted artifacts before rollout begins.',
        ],
        boundaries: ['Never accept unverified bytes from an untrusted mirror or partial transfer.'],
        method: {
          term: 'observation',
          summary: 'Observed silent mirror truncation during staged promotion.',
        },
      },
      {
        id: 'j:incident-brake',
        focus: 'When must routine promotions halt during an active production incident?',
        statement: 'Halt all non-hotfix promotions while a SEV-1 incident remains open and unresolved.',
        applies_when: 'An active SEV-1 incident banner is open on the target production service.',
        reasons: [
          'Concurrent unrelated rollouts obscure root-cause isolation and delay recovery.',
        ],
        boundaries: ['Targeted incident-commander mitigation hotfixes remain explicitly permitted.'],
        method: {
          term: 'experience',
          summary: 'Unrelated deploys lengthened prior outage triage.',
        },
      },
      {
        id: 'j:minimal-diff',
        focus: 'How should hotfix diffs bound scope under time pressure?',
        statement: 'Restrict emergency hotfix diffs strictly to the root-cause fault path without opportunistic refactoring.',
        applies_when: 'Preparing a targeted production hotfix or release-blocker patch.',
        reasons: [
          'Narrow diffs minimize regression surface and keep rollback mechanical.',
        ],
        boundaries: ['Never bundle unrelated formatting or dependency upgrades into a hotfix.'],
        method: {
          term: 'experience',
          summary: 'Bundled refactors introduced secondary outages during emergency patches.',
        },
      },
      {
        id: 'j:receipt-audit',
        focus: 'What evidence must accompany a release readiness sign-off?',
        statement: 'Attach exact command exit codes, artifact hashes, and regression counts to every release sign-off.',
        applies_when: 'Declaring a release candidate verified and ready for operator review.',
        reasons: [
          'Reproducible verification receipts allow independent audit without re-running hidden steps.',
        ],
        boundaries: ['Never summarize untested paths as verified.'],
        method: {
          term: 'observation',
          summary: 'Explicit verification receipts eliminated release-gate ambiguity.',
        },
      },
    ],
    relationships: [
      {
        kind: 'conflict',
        from: 'j:incident-brake',
        to: 'j:digest-gate',
        statement: 'An active SEV-1 incident halts routine digest-verified promotions until incident closure.',
      },
    ],
  };
}

test('Bug 3A: consecutive kdna read runs keep Request:/request_id at tail with 100% identical prefix up to volatile IDs (>= 90%)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p0-prefix-'));
  try {
    const draftPath = path.join(dir, 'fixture.draft.json');
    const assetPath = path.join(dir, 'fixture.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(buildMultiJudgmentDraft(), null, 2));
    const created = runCli(['create', '--draft', draftPath, '--output', assetPath]);
    assert.equal(created.status, 0, created.stdout + created.stderr);

    // 1. JSON modes: --mode catalog --compact, --mode exact_selection --compact, --expand-target
    for (const [label, args] of [
      ['catalog --compact', ['read', assetPath, '--mode', 'catalog', '--compact']],
      ['exact_selection --compact', ['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:digest-gate,j:incident-brake', '--compact']],
      ['expand (json)', ['read', assetPath, '--expand-target', 'shared_declaration:shared:worldview']],
    ]) {
      const r1 = runCli(args);
      const r2 = runCli(args);
      assert.equal(r1.status, 0, `${label} run 1 failed: ${r1.stdout}${r1.stderr}`);
      assert.equal(r2.status, 0, `${label} run 2 failed: ${r2.stdout}${r2.stderr}`);

      const obj1 = JSON.parse(r1.stdout);
      const obj2 = JSON.parse(r2.stdout);
      const keys1 = Object.keys(obj1);
      assert.deepEqual(
        keys1.slice(-2),
        ['request_id', 'snapshot_id'],
        `${label}: request_id and snapshot_id must be the final two JSON keys, got ${JSON.stringify(keys1.slice(-4))}`,
      );
      assert.notEqual(obj1.request_id, obj2.request_id, `${label}: consecutive reads must mint distinct request_ids`);

      const marker = ',"request_id":"';
      const markerIdx1 = r1.stdout.indexOf(marker);
      const markerIdx2 = r2.stdout.indexOf(marker);
      assert.ok(markerIdx1 > 0 && markerIdx1 === markerIdx2, `${label}: request_id marker must start at identical byte offset`);
      assert.equal(
        r1.stdout.slice(0, markerIdx1),
        r2.stdout.slice(0, markerIdx2),
        `${label}: outputs must be 100% byte-identical up to request_id`,
      );

      const { prefixBytes, leftBytes } = commonBytePrefixLength(r1.stdout, r2.stdout);
      const ratio = prefixBytes / leftBytes;
      assert.ok(
        ratio >= 0.90,
        `${label}: shared identical prefix ratio ${(ratio * 100).toFixed(2)}% (${prefixBytes}/${leftBytes}) must be >= 90%`,
      );
    }

    // 2. Non-compact --view body JSON: fingerprint (with request_id/snapshot_id at its tail) sits at tail
    for (const [label, args] of [
      ['catalog (body json)', ['read', assetPath, '--mode', 'catalog']],
      ['exact_selection (body json)', ['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:digest-gate,j:incident-brake']],
    ]) {
      const r1 = runCli(args);
      const r2 = runCli(args);
      assert.equal(r1.status, 0, `${label}: ${r1.stdout}${r1.stderr}`);
      assert.equal(r2.status, 0, `${label}: ${r2.stdout}${r2.stderr}`);
      const obj1 = JSON.parse(r1.stdout);
      assert.equal(Object.keys(obj1).at(-1), 'fingerprint', `${label}: fingerprint must sit at tail of body JSON`);
      assert.deepEqual(
        Object.keys(obj1.fingerprint).slice(-2),
        ['request_id', 'snapshot_id'],
        `${label}: request_id/snapshot_id must sit at tail of fingerprint`,
      );
      const marker = ',"request_id":"';
      const idx1 = r1.stdout.indexOf(marker);
      const idx2 = r2.stdout.indexOf(marker);
      assert.ok(idx1 > 0 && idx1 === idx2);
      assert.equal(r1.stdout.slice(0, idx1), r2.stdout.slice(0, idx2));
      const { prefixBytes, leftBytes } = commonBytePrefixLength(r1.stdout, r2.stdout);
      assert.ok(prefixBytes / leftBytes >= 0.90, `${label}: prefix ${(prefixBytes / leftBytes * 100).toFixed(2)}% must be >= 90%`);
    }

    // 3. Human modes: catalog, exact_selection, overview, expand
    for (const [label, args] of [
      ['catalog --format human', ['read', assetPath, '--mode', 'catalog', '--format', 'human']],
      ['exact_selection --format human', ['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:digest-gate,j:incident-brake', '--format', 'human']],
      ['overview --format human', ['read', assetPath, '--mode', 'overview', '--format', 'human']],
      ['expand --format human', ['read', assetPath, '--expand-target', 'shared_declaration:shared:worldview', '--format', 'human']],
    ]) {
      const r1 = runCli(args);
      const r2 = runCli(args);
      assert.equal(r1.status, 0, `${label} run 1 failed: ${r1.stdout}${r1.stderr}`);
      assert.equal(r2.status, 0, `${label} run 2 failed: ${r2.stdout}${r2.stderr}`);

      const lines1 = r1.stdout.trimEnd().split('\n');
      const lines2 = r2.stdout.trimEnd().split('\n');
      assert.ok(lines1.at(-1).startsWith('Request: '), `${label}: final line must be Request:, got ${JSON.stringify(lines1.at(-1))}`);
      assert.ok(
        !lines1.slice(0, 5).some(l => l.startsWith('Request:')),
        `${label}: Request: must not appear in top header block`,
      );
      assert.notEqual(lines1.at(-1), lines2.at(-1), `${label}: consecutive reads must emit distinct Request: IDs`);

      const marker = '\nRequest: ';
      const idx1 = r1.stdout.lastIndexOf(marker);
      const idx2 = r2.stdout.lastIndexOf(marker);
      assert.ok(idx1 > 0 && idx1 === idx2, `${label}: Request: footer offset must match across runs`);
      assert.equal(
        r1.stdout.slice(0, idx1),
        r2.stdout.slice(0, idx2),
        `${label}: human output must be 100% byte-identical up to Request:`,
      );

      const { prefixBytes, leftBytes } = commonBytePrefixLength(r1.stdout, r2.stdout);
      const ratio = prefixBytes / leftBytes;
      assert.ok(
        ratio >= 0.90,
        `${label}: shared identical prefix ratio ${(ratio * 100).toFixed(2)}% (${prefixBytes}/${leftBytes}) must be >= 90%`,
      );
    }

    // 3b. whole_asset (JSON & human), overview JSON, single-judgment exact_selection with a reduced closure peer, & --session JSONL keep volatile IDs at tail
    const wholeHuman1 = runCli(['read', assetPath, '--mode', 'whole_asset', '--format', 'human']);
    const wholeHuman2 = runCli(['read', assetPath, '--mode', 'whole_asset', '--format', 'human']);
    assert.equal(wholeHuman1.status, 0, wholeHuman1.stdout + wholeHuman1.stderr);
    assert.equal(wholeHuman2.status, 0, wholeHuman2.stdout + wholeHuman2.stderr);
    const whLines1 = wholeHuman1.stdout.trimEnd().split('\n');
    assert.ok(whLines1.at(-1).startsWith('Request: '), 'whole_asset human: Request: must sit on final line');
    assert.ok(!whLines1.slice(0, 5).some(l => l.startsWith('Request:')), 'whole_asset human: Request: must not appear in top header');
    const whDeferredIdx = wholeHuman1.stdout.indexOf('\nDeferred items');
    assert.ok(whDeferredIdx > 0, 'whole_asset human: expected Deferred items footer');
    assert.equal(wholeHuman1.stdout.slice(0, whDeferredIdx), wholeHuman2.stdout.slice(0, whDeferredIdx), 'whole_asset human: top + body must be 100% deterministic');

    const wholeJson1 = runCli(['read', assetPath, '--mode', 'whole_asset']);
    const wholeJson2 = runCli(['read', assetPath, '--mode', 'whole_asset']);
    assert.equal(wholeJson1.status, 0, wholeJson1.stdout + wholeJson1.stderr);
    assert.equal(wholeJson2.status, 0, wholeJson2.stdout + wholeJson2.stderr);
    const wholeObj = JSON.parse(wholeJson1.stdout);
    assert.equal(Object.keys(wholeObj).at(-1), 'fingerprint');
    assert.deepEqual(Object.keys(wholeObj.fingerprint).slice(-2), ['request_id', 'snapshot_id']);
    const wholeDefIdx = wholeJson1.stdout.indexOf(',"deferred_summary":');
    assert.ok(wholeDefIdx > 0, 'whole_asset body json: expected deferred_summary');
    assert.equal(
      wholeJson1.stdout.slice(0, wholeDefIdx),
      wholeJson2.stdout.slice(0, wholeDefIdx),
      'whole_asset body json: entire body before deferred_summary must be 100% deterministic',
    );

    const ovJsonRun = runCli(['read', assetPath, '--mode', 'overview']);
    assert.equal(ovJsonRun.status, 0, ovJsonRun.stdout + ovJsonRun.stderr);
    assert.deepEqual(Object.keys(JSON.parse(ovJsonRun.stdout)).slice(-2), ['request_id', 'snapshot_id']);

    // Session overview with include_handles:false is 100% byte-identical up to request_id (>= 90%)
    const ovSess1 = runCli(['read', assetPath, '--session'], { input: JSON.stringify({ mode: 'overview', include_handles: false }) + '\n' });
    const ovSess2 = runCli(['read', assetPath, '--session'], { input: JSON.stringify({ mode: 'overview', include_handles: false }) + '\n' });
    assert.equal(ovSess1.status, 0, ovSess1.stdout + ovSess1.stderr);
    assert.equal(ovSess2.status, 0, ovSess2.stdout + ovSess2.stderr);
    const ovMarker = ',"request_id":"';
    const ovIdx1 = ovSess1.stdout.indexOf(ovMarker);
    const ovIdx2 = ovSess2.stdout.indexOf(ovMarker);
    assert.ok(ovIdx1 > 0 && ovIdx1 === ovIdx2);
    assert.equal(ovSess1.stdout.slice(0, ovIdx1), ovSess2.stdout.slice(0, ovIdx2));
    const ovPrefix = commonBytePrefixLength(ovSess1.stdout, ovSess2.stdout);
    assert.ok(ovPrefix.prefixBytes / ovPrefix.leftBytes >= 0.90);

    const singleSel = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:digest-gate', '--compact']);
    assert.equal(singleSel.status, 0, singleSel.stdout + singleSel.stderr);
    assert.deepEqual(Object.keys(JSON.parse(singleSel.stdout)).slice(-2), ['request_id', 'snapshot_id']);

    const sessInput = [
      JSON.stringify({ mode: 'catalog', compact: true }),
      JSON.stringify({ mode: 'exact_selection', selection: { judgment_ids: ['j:digest-gate', 'j:incident-brake'] }, compact: true }),
    ].join('\n') + '\n';
    const sessRun = runCli(['read', assetPath, '--session'], { input: sessInput });
    assert.equal(sessRun.status, 0, sessRun.stdout + sessRun.stderr);
    for (const row of sessRun.stdout.trim().split('\n').map(l => JSON.parse(l))) {
      assert.deepEqual(Object.keys(row).slice(-2), ['request_id', 'snapshot_id']);
    }

    // 4. Degrade floor byte precision (0 B drift) + tail UUIDs preserved on degraded output
    for (const [label, baseArgs] of [
      ['exact_selection --compact degrade', ['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:digest-gate', '--compact']],
      ['overview degrade', ['read', assetPath, '--mode', 'overview']],
    ]) {
      const rejRun = runCli([...baseArgs, '--budget', '100', '--budget-strategy', 'degrade']);
      assert.equal(rejRun.status, 1, `${label}: below-floor must fail closed`);
      const rej = JSON.parse(rejRun.stdout);
      assert.equal(rej.code, 'READ_BUDGET_INSUFFICIENT');
      const floorBytes = Number(rej.budget.floor_bytes);
      assert.equal(rej.truncation_diagnostic.actual_bytes, floorBytes, `${label}: floor_bytes must equal diagnostic actual_bytes`);

      const okRun = runCli([...baseArgs, '--budget', String(floorBytes), '--budget-strategy', 'degrade']);
      assert.equal(okRun.status, 0, `${label} retry at exact floor_bytes failed: ${okRun.stdout}${okRun.stderr}`);
      const okObj = JSON.parse(okRun.stdout);
      const actualBytes = Buffer.byteLength(JSON.stringify(okObj), 'utf8');
      assert.equal(actualBytes, floorBytes, `${label}: 0 B drift invariant violated (${actualBytes} vs ${floorBytes})`);
      assert.equal(okObj.truncation_diagnostic.actual_bytes, actualBytes);
      assert.deepEqual(
        Object.keys(okObj).slice(-2),
        ['request_id', 'snapshot_id'],
        `${label}: degraded output must keep request_id and snapshot_id at tail`,
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P0-3: README Quickstart avoids crashing code-review-system --all and starter --all workflow exits 0', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const guide = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'consumption-runtime.md'), 'utf8');

  assert.equal(
    readme.includes('read code-review-system.en.kdna --all'),
    false,
    'README.md must not instruct users to run `read code-review-system.en.kdna --all` (exceeds 32 KiB default ceiling)',
  );
  assert.match(readme, /<= 25.*<= 32 KiB/s, 'README.md must state the <= 25 judgments and <= 32 KiB --all ceiling');
  assert.match(guide, /<= 25.*<= 32 KiB/s, 'docs/consumption-runtime.md must state the <= 25 judgments and <= 32 KiB --all ceiling');

  // Execute the README starter workflow end-to-end and verify exit 0 on every step
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p0-starter-'));
  try {
    const draftPath = path.join(dir, 'draft.json');
    const assetPath = path.join(dir, 'my-judgments.kdna');

    const initRes = runCli(['init', '--example', '--mode', 'interview', '--output', draftPath], { cwd: dir });
    assert.equal(initRes.status, 0, initRes.stdout + initRes.stderr);

    const valRes = runCli(['validate-input', draftPath, '--format', 'human'], { cwd: dir });
    assert.equal(valRes.status, 0, valRes.stdout + valRes.stderr);

    const createRes = runCli(['create', '--draft', draftPath, '--output', assetPath, '--allow-create'], { cwd: dir });
    assert.equal(createRes.status, 0, createRes.stdout + createRes.stderr);

    const allRes = runCli(['read', assetPath, '--all'], { cwd: dir });
    assert.equal(allRes.status, 0, allRes.stdout + allRes.stderr);
    assert.ok(Buffer.byteLength(allRes.stdout, 'utf8') <= 32768, 'starter --all output must stay within 32 KiB default ceiling');
    const parsed = JSON.parse(allRes.stdout);
    assert.equal(parsed.status, 'ready');

    const allHumanRes = runCli(['read', assetPath, '--all', '--format', 'human'], { cwd: dir });
    assert.equal(allHumanRes.status, 0, allHumanRes.stdout + allHumanRes.stderr);
    assert.match(allHumanRes.stdout, /Reality > File:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
