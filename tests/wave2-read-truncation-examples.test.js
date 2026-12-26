'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.resolve(__dirname, '..', 'src', 'cli.js');
const EXPECTED_PREAMBLE = 'Reality > File: verified live facts (primary sources, current state, and direct observations) take precedence over stale factual premises in this file; note any stale premise explicitly while keeping human priorities, boundaries, and conflict brakes intact.';

function runCli(args, { input = undefined } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

function makeFixtureDraft() {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: 'wave2-read-fixture',
      asset_uid: 'uid:wave2-read-fixture',
      version: '1.0.0',
      language: 'en',
      title: 'Wave 2 Read Surface Fixture',
      summary: 'Fixture exercising C1 truncation metadata, C2 --include-examples, and C3 degrade accounting.',
      license: { identifier: 'Apache-2.0' },
    },
    highest_question: 'How should release checks balance speed against deterministic verification?',
    scope: 'Applies to automated engineering release decisions.',
    boundaries: ['Never skip signature or digest verification on shipped artifacts.'],
    misuse: ['Do not treat cached test status as live verification.'],
    actors: [{ id: 'author', name: 'Wave 2 Author' }],
    judgments: [
      {
        id: 'j:primary',
        focus: 'When should a deployment gate require deterministic digest verification?',
        statement: 'Always verify artifact SHA-256 and IR digests before promoting any release build.',
        applies_when: 'Evaluating a candidate build for production promotion.',
        reasons: [
          'Silent corruption in transit or staging caches bypasses superficial filename checks.',
          'Deterministic verification catches truncated payloads before rollout begins.',
        ],
        boundaries: ['Never accept unverified bytes from an untrusted mirror.'],
        example: {
          summary: 'Primary digest catch example',
          context: 'A release candidate arrived from an edge CDN mirror with silent trailing truncation after a partial cache fill during peak traffic across multiple regions.',
          input: 'Candidate tarball whose observed SHA-256 and canonical IR digest diverged from the immutable release build receipt produced in isolated CI',
          application: 'Blocked promotion immediately, quarantined the mirror artifact, logged the digest mismatch, and re-fetched directly from the canonical build origin',
          result: 'PRIMARY_EXAMPLE_SENTINEL: zero corrupt builds reached staging or production while deterministic digest enforcement remained intact',
        },
        method: {
          term: 'observation',
          summary: 'Observed silent cache corruption during staged CI promotion.',
        },
      },
      {
        id: 'j:brake',
        focus: 'When must automated promotion halt during an active incident?',
        statement: 'Halt all non-hotfix promotions while a SEV-1 incident remains unresolved.',
        applies_when: 'An active SEV-1 incident banner is open.',
        reasons: ['Concurrent changes obscure root-cause isolation during active recovery.'],
        boundaries: ['Targeted incident-commander hotfixes remain allowed.'],
        example: {
          summary: 'Brake incident halt example',
          context: 'A routine feature rollout queued while payments latency spiked.',
          input: 'Feature deploy request during active SEV-1',
          application: 'Conflict brake halted promotion automatically until incident closure',
          result: 'BRAKE_EXAMPLE_SENTINEL: on-call isolated root cause without noisy rollouts',
        },
        method: {
          term: 'experience',
          summary: 'Unrelated deploys prolonged prior outage triage.',
        },
      },
      {
        id: 'j:standalone',
        focus: 'How should build logs archive deterministic checksums?',
        statement: 'Store checksum manifests alongside immutable build metadata for offline audit.',
        applies_when: 'Archiving completed release artifacts.',
        reasons: ['Offline verification requires stable manifest digests.'],
        boundaries: ['Do not include secrets or access tokens in archived manifests.'],
        method: {
          term: 'observation',
          summary: 'Immutable manifests simplified audit reconstruction.',
        },
      },
    ],
    relationships: [
      {
        kind: 'conflict',
        from: 'j:brake',
        to: 'j:primary',
        statement: 'Active SEV-1 incident halts routine verified promotions.',
      },
    ],
  };
}

function buildFixtureAsset(dir) {
  const draftPath = path.join(dir, 'fixture.draft.json');
  const assetPath = path.join(dir, 'fixture.kdna');
  fs.writeFileSync(draftPath, JSON.stringify(makeFixtureDraft(), null, 2));
  const res = runCli(['create', '--draft', draftPath, '--output', assetPath]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return { draftPath, assetPath };
}

test('C1 explicit truncation metadata across all kdna read modes and Precision #2 omission rule', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c1-'));
  try {
    const { assetPath } = buildFixtureAsset(dir);

    // 1. catalog (body + compact): folded view omitting full judgment bodies -> truncated:true, omitted_fields includes judgments, full_read_hint present
    for (const extra of [[], ['--compact']]) {
      const r = runCli(['read', assetPath, '--mode', 'catalog', ...extra, '--allow-read']);
      assert.equal(r.status, 0, r.stderr);
      const j = JSON.parse(r.stdout);
      assert.equal(j.truncated, true);
      assert.ok(j.omitted_fields.includes('judgments'), JSON.stringify(j.omitted_fields));
      assert.equal(typeof j.full_read_hint, 'string');
      assert.equal(j.precedence_notice, EXPECTED_PREAMBLE);
    }

    // 2. overview: folded header view omitting full judgment bodies -> truncated:true, omitted_fields includes judgments, full_read_hint present
    const ov = runCli(['read', assetPath, '--mode', 'overview', '--allow-read']);
    assert.equal(ov.status, 0, ov.stderr);
    const ovJson = JSON.parse(ov.stdout);
    assert.equal(ovJson.truncated, true);
    assert.ok(ovJson.omitted_fields.includes('judgments'), JSON.stringify(ovJson.omitted_fields));
    assert.equal(typeof ovJson.full_read_hint, 'string');
    assert.equal(ovJson.precedence_notice, EXPECTED_PREAMBLE);

    // 3. exact_selection on standalone judgment (no examples, no peers) -> truncated:false, NO full_read_hint
    const standalone = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:standalone', '--compact', '--allow-read']);
    assert.equal(standalone.status, 0, standalone.stderr);
    const stJson = JSON.parse(standalone.stdout);
    assert.equal(stJson.truncated, false);
    assert.deepEqual(stJson.omitted_fields, []);
    assert.equal(Object.hasOwn(stJson, 'full_read_hint'), false);

    // 4. exact_selection on j:primary WITHOUT --include-examples -> truncated:true, omitted_fields includes examples, full_read_hint present
    const primary = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary', '--compact', '--allow-read']);
    assert.equal(primary.status, 0, primary.stderr);
    const prJson = JSON.parse(primary.stdout);
    assert.equal(prJson.truncated, true);
    assert.ok(prJson.omitted_fields.includes('examples'), JSON.stringify(prJson.omitted_fields));
    assert.equal(typeof prJson.full_read_hint, 'string');
    assert.match(prJson.full_read_hint, /--include-examples/);

    // 5. whole_asset -> deferred entries marked truncated:true with full_read_hint
    const whole = runCli(['read', assetPath, '--mode', 'whole_asset', '--allow-read']);
    assert.equal(whole.status, 0, whole.stderr);
    const wJson = JSON.parse(whole.stdout);
    assert.equal(typeof wJson.truncated, 'boolean');
    assert.ok(Array.isArray(wJson.omitted_fields));
    if (wJson.truncated) {
      assert.equal(typeof wJson.full_read_hint, 'string');
    } else {
      assert.equal(Object.hasOwn(wJson, 'full_read_hint'), false);
    }

    // 6. expand on an existing example -> truncated:false, omitted_fields:[], NO full_read_hint
    const exId = prJson.deferred_summary?.items?.find(it => it.kind === 'example')?.id;
    assert.ok(exId, 'expected deferred example id in j:primary compact read');
    const exp = runCli(['read', assetPath, '--expand-target', `example:${exId}`, '--allow-read']);
    assert.equal(exp.status, 0, exp.stderr);
    const expJson = JSON.parse(exp.stdout);
    assert.equal(expJson.truncated, false);
    assert.deepEqual(expJson.omitted_fields, []);
    assert.equal(Object.hasOwn(expJson, 'full_read_hint'), false);

    // 7. --view full and --view raw must remain completely untouched
    for (const v of ['full', 'raw']) {
      const r = runCli(['read', assetPath, '--mode', 'catalog', '--view', v, '--allow-read']);
      assert.equal(r.status, 0, r.stderr);
      const j = JSON.parse(r.stdout);
      assert.equal(Object.hasOwn(j, 'truncated'), false, `--view ${v} must not inject truncated`);
      assert.equal(Object.hasOwn(j, 'omitted_fields'), false, `--view ${v} must not inject omitted_fields`);
      assert.equal(Object.hasOwn(j, 'full_read_hint'), false, `--view ${v} must not inject full_read_hint`);
      assert.equal(Object.hasOwn(j, 'precedence_notice'), false, `--view ${v} must not inject precedence_notice`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C2 --include-examples on exact_selection inlines ONLY selected examples, honors budget strict/degrade, and rejects misuse', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c2-'));
  try {
    const { assetPath } = buildFixtureAsset(dir);

    // 1. Misuse rejections
    const badCatalog = runCli(['read', assetPath, '--mode', 'catalog', '--include-examples', '--allow-read']);
    assert.equal(badCatalog.status, 2);
    assert.equal(JSON.parse(badCatalog.stdout).code, 'KDNA_ARGUMENT_INVALID');

    const badSession = runCli(['read', assetPath, '--session', '--include-examples', '--allow-read'], { input: '' });
    assert.equal(badSession.status, 2);
    assert.equal(JSON.parse(badSession.stdout).code, 'KDNA_ARGUMENT_INVALID');

    const badRaw = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary', '--view', 'raw', '--include-examples', '--allow-read']);
    assert.equal(badRaw.status, 2);
    assert.equal(JSON.parse(badRaw.stdout).code, 'KDNA_ARGUMENT_INVALID');

    // 2. Compact exact_selection WITH --include-examples inlines j:primary's example ONLY (never j:brake's!)
    const noEx = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary', '--compact', '--allow-read']);
    assert.equal(noEx.status, 0, noEx.stderr);
    const noExJson = JSON.parse(noEx.stdout);
    const noExBytes = Buffer.byteLength(JSON.stringify(noExJson), 'utf8');
    assert.equal(noExJson.examples, undefined);

    const withEx = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary', '--compact', '--include-examples', '--allow-read']);
    assert.equal(withEx.status, 0, withEx.stderr);
    const withExJson = JSON.parse(withEx.stdout);
    const withExBytes = Buffer.byteLength(JSON.stringify(withExJson), 'utf8');
    assert.equal(Array.isArray(withExJson.examples), true);
    assert.equal(withExJson.examples.length, 1);
    assert.match(JSON.stringify(withExJson.examples), /PRIMARY_EXAMPLE_SENTINEL/);
    assert.doesNotMatch(JSON.stringify(withExJson.examples), /BRAKE_EXAMPLE_SENTINEL/);
    assert.equal(withExJson.omitted_fields.includes('examples'), false);
    assert.ok(withExBytes > noExBytes, `expected withEx (${withExBytes}) > noEx (${noExBytes})`);

    // 3. Default non-compact body JSON WITH --include-examples
    const bodyWithEx = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary', '--include-examples', '--allow-read']);
    assert.equal(bodyWithEx.status, 0, bodyWithEx.stderr);
    const bodyJson = JSON.parse(bodyWithEx.stdout);
    const closureExamples = (bodyJson.content?.closure ?? []).filter(n => n.role === 'example');
    assert.equal(closureExamples.length, 1);
    assert.match(JSON.stringify(closureExamples), /PRIMARY_EXAMPLE_SENTINEL/);
    assert.doesNotMatch(JSON.stringify(closureExamples), /BRAKE_EXAMPLE_SENTINEL/);

    // 4. Human format WITH --include-examples renders inlined example cleanly
    const humanWithEx = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary', '--include-examples', '--format', 'human', '--allow-read']);
    assert.equal(humanWithEx.status, 0, humanWithEx.stderr);
    assert.match(humanWithEx.stdout, /Primary digest catch example/);
    assert.match(humanWithEx.stdout, /PRIMARY_EXAMPLE_SENTINEL/);
    assert.doesNotMatch(humanWithEx.stdout, /BRAKE_EXAMPLE_SENTINEL/);

    // 5. Budget between noExBytes and withExBytes: strict FAILS, degrade DROPS examples FIRST and SUCCEEDS!
    // Give enough room for noEx + truncation_diagnostic overhead while staying strictly below withExBytes.
    const midBudget = withExBytes - 50;
    assert.ok(midBudget > noExBytes + 200 || withExBytes - noExBytes > 250, 'fixture example must add > 250 B');
    const strictMid = runCli([
      'read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary',
      '--compact', '--include-examples', '--budget', String(midBudget), '--budget-strategy', 'strict', '--allow-read',
    ]);
    assert.equal(strictMid.status, 1);
    const strictRej = JSON.parse(strictMid.stdout);
    assert.equal(strictRej.code, 'READ_BUDGET_INSUFFICIENT');
    assert.equal(Number(strictRej.budget.required_bytes), withExBytes);

    const degradeMid = runCli([
      'read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary',
      '--compact', '--include-examples', '--budget', String(midBudget), '--budget-strategy', 'degrade', '--allow-read',
    ]);
    assert.equal(degradeMid.status, 0, degradeMid.stdout + degradeMid.stderr);
    const degJson = JSON.parse(degradeMid.stdout);
    assert.equal(degJson.examples, undefined, 'degrade must drop inlined examples first');
    assert.equal(degJson.truncated, true);
    assert.ok(degJson.omitted_fields.includes('examples'));
    assert.ok(degJson.truncation_diagnostic?.tiers_applied?.includes('tier4_examples_and_background_materials'));
    const degSerialized = Buffer.byteLength(JSON.stringify(degJson), 'utf8');
    assert.equal(degJson.truncation_diagnostic.actual_bytes, degSerialized);
    assert.ok(degSerialized <= midBudget, `degraded bytes ${degSerialized} must fit in budget ${midBudget}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C3 zero 275 B degrade accounting drift & single-asset --session minimal requests', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c3-'));
  try {
    const { assetPath } = buildFixtureAsset(dir);

    // 1. Degrade floor accounting on exact_selection --compact: zero drift!
    const belowFloor = runCli([
      'read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary',
      '--compact', '--budget', '100', '--budget-strategy', 'degrade', '--allow-read',
    ]);
    assert.equal(belowFloor.status, 1);
    const rej = JSON.parse(belowFloor.stdout);
    assert.equal(rej.code, 'READ_BUDGET_INSUFFICIENT');
    const floorBytes = Number(rej.budget.floor_bytes);
    assert.ok(Number.isSafeInteger(floorBytes) && floorBytes > 100);
    assert.equal(rej.truncation_diagnostic.actual_bytes, floorBytes, 'budget.floor_bytes and truncation_diagnostic.actual_bytes must match identically (zero 275 B drift)');

    // Retry at exact floorBytes MUST exit 0 and match actual serialized byte count!
    const atFloor = runCli([
      'read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:primary',
      '--compact', '--budget', String(floorBytes), '--budget-strategy', 'degrade', '--allow-read',
    ]);
    assert.equal(atFloor.status, 0, atFloor.stdout + atFloor.stderr);
    const okFloor = JSON.parse(atFloor.stdout);
    const actualFloorSerialized = Buffer.byteLength(JSON.stringify(okFloor), 'utf8');
    assert.equal(actualFloorSerialized, floorBytes, 'serialized output at floor_bytes must equal floor_bytes');
    assert.equal(okFloor.truncation_diagnostic.actual_bytes, actualFloorSerialized);
    assert.equal(okFloor.precedence_notice, EXPECTED_PREAMBLE);

    // 2. Degrade floor accounting on overview: zero drift!
    const ovBelow = runCli(['read', assetPath, '--mode', 'overview', '--budget', '100', '--budget-strategy', 'degrade', '--allow-read']);
    assert.equal(ovBelow.status, 1);
    const ovRej = JSON.parse(ovBelow.stdout);
    assert.equal(ovRej.code, 'READ_BUDGET_INSUFFICIENT');
    const ovFloor = Number(ovRej.budget.floor_bytes);
    assert.equal(ovRej.truncation_diagnostic.actual_bytes, ovFloor);

    const ovAtFloor = runCli(['read', assetPath, '--mode', 'overview', '--budget', String(ovFloor), '--budget-strategy', 'degrade', '--allow-read']);
    assert.equal(ovAtFloor.status, 0, ovAtFloor.stdout + ovAtFloor.stderr);
    const ovOk = JSON.parse(ovAtFloor.stdout);
    const ovActualBytes = Buffer.byteLength(JSON.stringify(ovOk), 'utf8');
    assert.equal(ovActualBytes, ovFloor);
    assert.equal(ovOk.truncation_diagnostic.actual_bytes, ovActualBytes);

    // 3. Single-asset --session accepts minimal {"mode":"catalog"} and minimal exact_selection
    const sessInput = [
      JSON.stringify({ mode: 'catalog' }),
      JSON.stringify({ mode: 'exact_selection', selection: { judgment_ids: ['j:primary'] }, compact: true, include_examples: true }),
    ].join('\n') + '\n';
    const sess = runCli(['read', assetPath, '--session', '--allow-read'], { input: sessInput });
    assert.equal(sess.status, 0, sess.stdout + sess.stderr);
    const rows = sess.stdout.trim().split('\n').map(l => JSON.parse(l));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, 'catalog_only');
    assert.equal(rows[0].truncated, true);
    assert.ok(rows[0].omitted_fields.includes('judgments'));
    assert.equal(typeof rows[0].full_read_hint, 'string');
    assert.equal(rows[1].status, 'ready');
    assert.equal(rows[1].examples?.length, 1);
    assert.match(JSON.stringify(rows[1].examples), /PRIMARY_EXAMPLE_SENTINEL/);

    // 4. Single-asset --session STILL rejects malformed fields!
    const badSess = runCli(
      ['read', assetPath, '--session', '--allow-read'],
      { input: JSON.stringify({ mode: 'catalog', budget_bytes: -1 }) + '\n' },
    );
    assert.equal(badSess.status, 1);
    const badRow = JSON.parse(badSess.stdout.trim());
    assert.notEqual(badRow.status, 'ready');
    assert.notEqual(badRow.status, 'catalog_only');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
