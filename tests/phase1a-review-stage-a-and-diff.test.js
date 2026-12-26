'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'src', 'cli.js');

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  });
}

function makeRichDraft(overrides = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: overrides.assetId ?? 'review-stage-a-diff-test',
      asset_uid: overrides.assetUid ?? 'uid:review-stage-a-diff-test',
      type: 'domain',
      title: overrides.title ?? 'Release & Review Governance',
      summary: overrides.summary ?? 'Deterministic Stage A and diff-against review tests.',
      language: overrides.language ?? 'en',
      version: overrides.version ?? '1.0.0',
    },
    scope: overrides.scope ?? 'Applies to production software delivery and release engineering.',
    actors: [{ id: 'author', name: 'Release Eng', kind: 'person' }],
    highest_question: overrides.highest_question ?? 'What must be verified before approving a production change?',
    worldview: overrides.worldview ?? ['SENTINEL_WORLDVIEW_PROSE_995 Every release assumes rollback must remain verifiable.'],
    boundaries: overrides.boundaries ?? ['Applies only to production releases; excludes throwaway local prototypes.'],
    misuse: overrides.misuse ?? ['SENTINEL_ASSET_MISUSE_PROSE_998 Never equate CI green with human approval.'],
    ...(overrides.sections !== undefined ? { sections: overrides.sections } : {
      sections: [
        { id: 'sec:safety', number: '1', title: 'Release Safety', judgments: ['j:rollback', 'j:hotfix'] },
        { id: 'sec:stability', number: '2', title: 'Operational Stability', judgments: ['j:canary', 'j:observability'] },
      ],
    }),
    judgments: overrides.judgments ?? [
      {
        id: 'j:rollback',
        focus: 'When must a schema migration block merge for missing rollback proof?',
        statement: 'SENTINEL_STMT_PROSE_991 Block merging any stateful schema migration until a verified rollback or forward-fix recovery plan has been rehearsed on a staging snapshot and confirmed safe for live traffic.',
        applies_when: 'When reviewing production schema or state-format change proposals',
        reasons: [
          'SENTINEL_REASON_PROSE_992 Irreversible column drops or data rewrites can strand production services if an incident forces immediate rollback.',
        ],
        boundaries: [
          'SENTINEL_BOUNDARY_PROSE_996 Applies strictly to shared production databases; excludes ephemeral developer sandboxes.',
        ],
        exceptions: [
          { when: 'Adding a nullable column with zero backfill load', then: 'waive' },
        ],
        misuse: [
          'SENTINEL_MISUSE_PROSE_997 Do not treat an untested SQL comment as rollback proof.',
        ],
        method: {
          term: 'observation',
          roles: {
            observed_basis: 'SENTINEL_METHOD_PROSE_994 Multiple production outages turned multi-hour because rollback scripts had never been run.',
          },
        },
        example: {
          summary: 'SENTINEL_EXAMPLE_SUMMARY_993 Staging rollback rehearsal catches missing index lock',
          context: 'SENTINEL_EXAMPLE_CONTEXT_993 A billing table migration dropped a composite index.',
          application: 'SENTINEL_EXAMPLE_APP_993 Reviewer requested a timed rollback run on staging.',
          result: 'SENTINEL_EXAMPLE_RESULT_993 Rehearsal caught a 14-minute lock and prevented downtime.',
        },
      },
      {
        id: 'j:hotfix',
        focus: 'How should an emergency outage hotfix balance speed against verification?',
        statement: 'Scope emergency hotfixes strictly to the failing fault boundary, retain automated safety assertions, and verify recovery metrics immediately upon deploy.',
        applies_when: 'Emergency production outage hotfix under active incident',
        reasons: ['Unbounded emergency edits frequently introduce secondary regressions that worsen outage duration.'],
        boundaries: ['Applies strictly during active severity-1 or severity-2 production incidents.'],
      },
      {
        id: 'j:canary',
        focus: 'When should a service rollout pause at the canary stage?',
        statement: 'Halt progressive rollout immediately whenever canary error rate or tail latency breaches the agreed SLO budget for two consecutive windows.',
        applies_when: 'Progressive production canary deployment evaluation',
        reasons: ['Early canary halt caps user blast radius before global propagation.'],
        boundaries: ['Applies to multi-instance stateless and stateful services supporting traffic splitting.'],
      },
      {
        id: 'j:observability',
        focus: 'What telemetry must ship alongside every new background worker?',
        statement: 'Ship structured failure counters, queue lag gauges, and dead-letter alerts before enabling any background worker in production.',
        applies_when: 'Introducing or modifying asynchronous background queue workers',
        reasons: ['Silent queue stalls accumulate undetected backlog until downstream SLA exhaustion.'],
        boundaries: ['Applies to production asynchronous workers; excludes one-off local CLI utilities.'],
      },
    ],
    relationships: overrides.relationships ?? [
      {
        id: 'rel:conflict-rollback-hotfix',
        kind: 'conflict',
        from: 'j:rollback',
        to: 'j:hotfix',
        statement: 'Full staging rollback rehearsal competes with incident hotfix urgency; isolate fault scope first.',
      },
      {
        id: 'rel:support-obs-canary',
        kind: 'support',
        from: 'j:observability',
        to: 'j:canary',
        statement: 'Reliable failure and lag telemetry enables trustworthy automated canary halt decisions.',
      },
      {
        id: 'rel:qualify-canary-hotfix',
        kind: 'qualify',
        from: 'j:canary',
        to: 'j:hotfix',
        statement: 'Even emergency hotfixes should pass an abbreviated canary slice whenever traffic splitting exists.',
      },
    ],
  };
}

function packDraft(dir, name, draft) {
  const draftPath = path.join(dir, `${name}.draft.json`);
  const assetPath = path.join(dir, `${name}.kdna`);
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  const res = runCli(['create', '--draft', draftPath, '--output', assetPath, '--allow-create']);
  assert.equal(res.status, 0, `create failed for ${name}:\n${res.stdout}\n${res.stderr}`);
  return { draftPath, assetPath };
}

test('Spec 3.4 Test 1: review --stage-a emits kdna.review.stage-a/1, physically strips ALL body prose in JSON & Markdown, and works on both draft and .kdna', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-review-t1-'));
  try {
    const draft = makeRichDraft();
    const { draftPath, assetPath } = packDraft(dir, 'stage-a', draft);

    const sentinels = [
      'SENTINEL_STMT_PROSE_991',
      'SENTINEL_REASON_PROSE_992',
      'SENTINEL_EXAMPLE_SUMMARY_993',
      'SENTINEL_EXAMPLE_CONTEXT_993',
      'SENTINEL_EXAMPLE_APP_993',
      'SENTINEL_EXAMPLE_RESULT_993',
      'SENTINEL_METHOD_PROSE_994',
      'SENTINEL_WORLDVIEW_PROSE_995',
      'SENTINEL_BOUNDARY_PROSE_996',
      'SENTINEL_MISUSE_PROSE_997',
      'SENTINEL_ASSET_MISUSE_PROSE_998',
    ];
    const forbiddenTopicKeys = [
      'statement', 'reasons', 'examples', 'example', 'method', 'method_components',
      'boundaries', 'misuse', 'worldview', 'core_expression', 'exceptions',
    ];

    // 1. Draft JSON
    const draftJsonRun = runCli(['review', draftPath, '--stage-a', '--json']);
    assert.equal(draftJsonRun.status, 0, draftJsonRun.stdout + draftJsonRun.stderr);
    const stageADraft = JSON.parse(draftJsonRun.stdout);
    assert.equal(stageADraft.format, 'kdna.review.stage-a/1');
    assert.equal(stageADraft.source_kind, 'draft');
    assert.equal(stageADraft.human_approval_required, true);
    assert.equal(stageADraft.stage_b_evaluated, false);
    assert.equal(stageADraft.action_authorized, false);
    assert.equal(stageADraft.stage_a_summary.judgment_count, 4);
    assert.equal(stageADraft.stage_a_summary.sections_count, 2);
    assert.equal(stageADraft.stage_a_summary.without_boundary_count, 0);
    assert.equal(stageADraft.stage_a_summary.conflict_edge_count, 1);
    assert.equal(stageADraft.topics.length, 4);

    for (const topic of stageADraft.topics) {
      for (const badKey of forbiddenTopicKeys) {
        assert.equal(Object.prototype.hasOwnProperty.call(topic, badKey), false, `Stage A topic leaked forbidden key "${badKey}"`);
      }
      assert.equal(topic.triage_status, 'pending_human_review');
      assert.deepEqual(topic.allowed_actions, ['adopt', 'revise', 'reject']);
    }
    const rollbackTopic = stageADraft.topics.find(t => t.judgment_id === 'j:rollback');
    assert.equal(rollbackTopic.section, 'Release Safety');
    assert.equal(rollbackTopic.has_boundary, true);
    assert.equal(rollbackTopic.has_conflict, true);
    assert.equal(rollbackTopic.has_exception, true);

    for (const s of sentinels) {
      assert.equal(draftJsonRun.stdout.includes(s), false, `Stage A JSON leaked body sentinel ${s}`);
    }

    // 2. Draft Markdown
    const draftMdRun = runCli(['review', draftPath, '--stage-a', '--format', 'markdown']);
    assert.equal(draftMdRun.status, 0, draftMdRun.stdout + draftMdRun.stderr);
    assert.match(draftMdRun.stdout, /^# Stage A Review/m);
    assert.match(draftMdRun.stdout, /\| # \| Judgment ID \| Question \(focus\) \| Routing Cue \(when\) \| Signals \| Human Decision \|/);
    assert.match(draftMdRun.stdout, /## Release Safety/);
    assert.match(draftMdRun.stdout, /## Operational Stability/);
    assert.match(draftMdRun.stdout, /\[ \] Adopt \/ \[ \] Revise \/ \[ \] Reject/);
    assert.ok(
      draftMdRun.stdout.includes('Stage A locks scope & questions only. Proceed to Stage B full review / diff before issuing HUMAN_APPROVED.'),
      `missing exact Stage A footer:\n${draftMdRun.stdout}`,
    );
    for (const s of sentinels) {
      assert.equal(draftMdRun.stdout.includes(s), false, `Stage A Markdown leaked body sentinel ${s}`);
    }

    // 3. Compiled .kdna container with --allow-read
    const kdnaJsonRun = runCli(['review', assetPath, '--allow-read', '--stage-a', '--json']);
    assert.equal(kdnaJsonRun.status, 0, kdnaJsonRun.stdout + kdnaJsonRun.stderr);
    const stageAKdna = JSON.parse(kdnaJsonRun.stdout);
    assert.equal(stageAKdna.format, 'kdna.review.stage-a/1');
    assert.equal(stageAKdna.source_kind, 'container');
    assert.equal(stageAKdna.human_approval_required, true);
    assert.equal(stageAKdna.stage_b_evaluated, false);
    assert.equal(stageAKdna.action_authorized, false);
    assert.equal(stageAKdna.topics.length, 4);
    assert.deepEqual(
      stageAKdna.topics.map(t => t.judgment_id),
      stageADraft.topics.map(t => t.judgment_id),
    );
    for (const s of sentinels) {
      assert.equal(kdnaJsonRun.stdout.includes(s), false, `Stage A .kdna JSON leaked body sentinel ${s}`);
    }

    const kdnaMdRun = runCli(['review', assetPath, '--allow-read', '--stage-a', '--format', 'markdown']);
    assert.equal(kdnaMdRun.status, 0, kdnaMdRun.stdout + kdnaMdRun.stderr);
    for (const s of sentinels) {
      assert.equal(kdnaMdRun.stdout.includes(s), false, `Stage A .kdna Markdown leaked body sentinel ${s}`);
    }
    assert.ok(
      kdnaMdRun.stdout.includes('Stage A locks scope & questions only. Proceed to Stage B full review / diff before issuing HUMAN_APPROVED.'),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 3.4 Test 2: review --stage-a --diff-against conflicts with exit 2 and KDNA_ARGUMENT_CONFLICT', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-review-t2-'));
  try {
    const draft = makeRichDraft();
    const { draftPath, assetPath } = packDraft(dir, 'conflict-mode', draft);

    const res = runCli(['review', draftPath, '--stage-a', '--diff-against', assetPath, '--json']);
    assert.equal(res.status, 2, `expected exit 2, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
    const json = JSON.parse(res.stdout);
    assert.equal(json.code, 'KDNA_ARGUMENT_CONFLICT');
    assert.equal(json.diagnostic?.reason, 'conflicting_review_modes');
    assert.equal(json.action_authorized, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 3.4 Test 3: review --diff-against emits kdna.review.diff/1, exact metrics_delta, omits unchanged judgments, and fires ALL 6 objective regressions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-review-t3-'));
  try {
    const baseDraft = makeRichDraft({ version: '1.0.0' });
    const { assetPath: baseAsset } = packDraft(dir, 'baseline', baseDraft);

    // Part A: Regression candidate covering 5 of 6 regressions:
    // - removes j:observability -> KDNA_REVIEW_DIFF_JUDGMENT_COUNT_SHRUNK
    // - removes conflict edge rel:conflict-rollback-hotfix -> KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED
    // - empties j:hotfix boundary to ["none"] -> KDNA_REVIEW_DIFF_BOUNDARY_DROPPED
    // - shrinks j:rollback body >40% (from >250 chars to ~45 chars) -> KDNA_REVIEW_DIFF_BODY_SHRUNK
    // - keeps j:canary completely UNCHANGED -> must NOT appear in judgments_changed, judgments_unchanged_count === 1
    // - changes asset_uid -> KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH
    const revisedDraft = makeRichDraft({
      version: '1.1.0',
      assetUid: 'uid:different-asset-for-diff-check',
      sections: [
        { id: 'sec:safety', number: '1', title: 'Release Safety', judgments: ['j:rollback', 'j:hotfix'] },
        { id: 'sec:stability', number: '2', title: 'Operational Stability', judgments: ['j:canary'] },
      ],
      judgments: [
        {
          ...baseDraft.judgments[0],
          statement: 'Block risky migrations without rollback.',
          reasons: [],
          boundaries: ['Production databases only.'],
        },
        {
          ...baseDraft.judgments[1],
          boundaries: ['none'],
        },
        // j:canary unchanged!
        baseDraft.judgments[2],
      ],
      relationships: [
        // Conflict brake rel:conflict-rollback-hotfix dropped!
        // Keep qualify edge, drop support edge (since j:observability removed)
        baseDraft.relationships[2],
      ],
    });
    const revisedPath = path.join(dir, 'revised.draft.json');
    fs.writeFileSync(revisedPath, JSON.stringify(revisedDraft, null, 2));

    const diffRun = runCli(['review', revisedPath, '--diff-against', baseAsset, '--json']);
    assert.equal(diffRun.status, 0, diffRun.stdout + diffRun.stderr);
    const diffJson = JSON.parse(diffRun.stdout);

    assert.equal(diffJson.format, 'kdna.review.diff/1');
    assert.equal(diffJson.human_approval_required, true);
    assert.equal(diffJson.stage_b_evaluated, false);
    assert.equal(diffJson.action_authorized, false);
    assert.equal(diffJson.asset_uid_match, false);

    // Metrics delta verification
    assert.deepEqual(diffJson.metrics_delta.judgment_count, { before: 4, after: 3, delta: -1 });
    assert.deepEqual(diffJson.metrics_delta.conflict_edges, { before: 1, after: 0, delta: -1 });
    assert.deepEqual(diffJson.metrics_delta.qualify_edges, { before: 1, after: 1, delta: 0 });
    assert.deepEqual(diffJson.metrics_delta.support_edges, { before: 1, after: 0, delta: -1 });
    assert.equal(diffJson.metrics_delta.boundaries_total.delta, -1);
    assert.equal(diffJson.metrics_delta.exceptions_total.delta, 0);
    assert.equal(typeof diffJson.metrics_delta.catalog_utf8_bytes.delta, 'number');
    assert.equal(typeof diffJson.metrics_delta.catalog_weighted_units.delta, 'number');
    assert.equal(typeof diffJson.metrics_delta.max_closure_fanout.delta, 'number');

    // Changes verification: j:canary MUST NOT be in judgments_changed
    assert.equal(diffJson.changes.judgments_unchanged_count, 1);
    assert.deepEqual(diffJson.changes.judgments_removed.map(j => j.judgment_id), ['j:observability']);
    assert.deepEqual(diffJson.changes.judgments_added, []);
    const changedIds = diffJson.changes.judgments_changed.map(j => j.judgment_id).sort();
    assert.deepEqual(changedIds, ['j:hotfix', 'j:rollback']);
    assert.equal(changedIds.includes('j:canary'), false);
    assert.ok(diffJson.changes.manifest.some(m => m.field === 'version' && m.before === '1.0.0' && m.after === '1.1.0'));

    // Regressions verification (5 of 6 here)
    const regCodes = new Set(diffJson.regressions.map(r => r.code));
    assert.ok(regCodes.has('KDNA_REVIEW_DIFF_JUDGMENT_COUNT_SHRUNK'), JSON.stringify(diffJson.regressions));
    assert.ok(regCodes.has('KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED'), JSON.stringify(diffJson.regressions));
    assert.ok(regCodes.has('KDNA_REVIEW_DIFF_BOUNDARY_DROPPED'), JSON.stringify(diffJson.regressions));
    assert.ok(regCodes.has('KDNA_REVIEW_DIFF_BODY_SHRUNK'), JSON.stringify(diffJson.regressions));
    assert.ok(regCodes.has('KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH'), JSON.stringify(diffJson.regressions));

    const boundaryReg = diffJson.regressions.find(r => r.code === 'KDNA_REVIEW_DIFF_BOUNDARY_DROPPED' && r.judgment_id === 'j:hotfix');
    assert.ok(boundaryReg, JSON.stringify(diffJson.regressions));
    const bodyReg = diffJson.regressions.find(r => r.code === 'KDNA_REVIEW_DIFF_BODY_SHRUNK' && r.judgment_id === 'j:rollback');
    assert.ok(bodyReg && bodyReg.shrink_pct > 40, JSON.stringify(diffJson.regressions));

    // Markdown output omits unchanged judgments in 1 line
    const diffMdRun = runCli(['review', revisedPath, '--diff-against', baseAsset, '--format', 'markdown']);
    assert.equal(diffMdRun.status, 0, diffMdRun.stdout + diffMdRun.stderr);
    assert.match(diffMdRun.stdout, /1 unchanged judgments omitted/);
    assert.match(diffMdRun.stdout, /KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED/);
    assert.match(diffMdRun.stdout, /KDNA_REVIEW_DIFF_BODY_SHRUNK/);

    // Part B: 6th regression — KDNA_REVIEW_DIFF_CATALOG_BUDGET_REGRESSED (baseline exceeds=false -> candidate exceeds=true)
    const bloatJudgments = [...baseDraft.judgments];
    for (let i = 1; i <= 55; i++) {
      bloatJudgments.push({
        id: `j:bloat-${String(i).padStart(2, '0')}`,
        focus: `How should distributed service subsystem number ${i} validate configuration contracts before live traffic cutover?`,
        statement: `Validate configuration schema and dependency health for subsystem ${i} before directing live traffic.`,
        applies_when: `Production cutover readiness check for subsystem ${i} deployment`,
        boundaries: [`Applies to production service subsystem ${i} deployments only.`],
      });
    }
    const bloatedDraft = makeRichDraft({
      version: '1.2.0',
      sections: undefined,
      judgments: bloatJudgments,
      relationships: baseDraft.relationships,
    });
    delete bloatedDraft.sections;
    const bloatedPath = path.join(dir, 'bloated.draft.json');
    fs.writeFileSync(bloatedPath, JSON.stringify(bloatedDraft, null, 2));

    const budgetDiffRun = runCli(['review', bloatedPath, '--diff-against', baseAsset, '--json']);
    assert.equal(budgetDiffRun.status, 0, budgetDiffRun.stdout + budgetDiffRun.stderr);
    const budgetDiffJson = JSON.parse(budgetDiffRun.stdout);
    const budgetReg = budgetDiffJson.regressions.find(r => r.code === 'KDNA_REVIEW_DIFF_CATALOG_BUDGET_REGRESSED');
    assert.ok(budgetReg, `expected KDNA_REVIEW_DIFF_CATALOG_BUDGET_REGRESSED: ${JSON.stringify(budgetDiffJson.regressions)}`);
    assert.ok(budgetReg.after_utf8_bytes > budgetReg.byte_threshold || budgetReg.after_weighted_units > budgetReg.unit_threshold);
    assert.equal(budgetDiffJson.asset_uid_match, true);
    assert.equal(budgetDiffJson.changes.judgments_unchanged_count, 4);
    assert.equal(budgetDiffJson.changes.judgments_added.length, 55);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 3.4 Test 4: encrypted baseline .kdna unlocks via --baseline-password-env and --baseline-password-file; wrong password & invalid baseline fail closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-review-t4-'));
  try {
    const baseDraft = makeRichDraft({ version: '1.0.0' });
    const { assetPath: plainBase } = packDraft(dir, 'base-plain', baseDraft);
    const encBase = path.join(dir, 'base-encrypted.kdna');

    const pw = 'Stage3-Baseline-Secret-Passphrase-42!';
    const pwEnv = { ...process.env, KDNA_BASE_TEST_PW: pw };
    const protRun = runCli(
      ['protect', plainBase, '--output', encBase, '--password-env', 'KDNA_BASE_TEST_PW'],
      { env: pwEnv },
    );
    assert.equal(protRun.status, 0, protRun.stdout + protRun.stderr);

    const candDraft = makeRichDraft({ version: '1.0.1' });
    const candPath = path.join(dir, 'candidate.draft.json');
    fs.writeFileSync(candPath, JSON.stringify(candDraft, null, 2));

    // 1. Unlock via --baseline-password-env
    const envDiff = runCli(
      ['review', candPath, '--diff-against', encBase, '--baseline-password-env', 'KDNA_BASE_TEST_PW', '--json'],
      { env: pwEnv },
    );
    assert.equal(envDiff.status, 0, envDiff.stdout + envDiff.stderr);
    const envJson = JSON.parse(envDiff.stdout);
    assert.equal(envJson.format, 'kdna.review.diff/1');
    assert.equal(envJson.baseline.asset_version, '1.0.0');
    assert.equal(envJson.candidate.asset_version, '1.0.1');
    assert.equal(envJson.changes.judgments_unchanged_count, 4);

    // 2. Unlock via --baseline-password-file
    const pwFile = path.join(dir, 'base.pw');
    fs.writeFileSync(pwFile, `${pw}\n`, { mode: 0o600 });
    const fileDiff = runCli([
      'review', candPath, '--diff-against', encBase, '--baseline-password-file', pwFile, '--json',
    ]);
    assert.equal(fileDiff.status, 0, fileDiff.stdout + fileDiff.stderr);
    const fileJson = JSON.parse(fileDiff.stdout);
    assert.equal(fileJson.format, 'kdna.review.diff/1');
    assert.equal(fileJson.changes.judgments_unchanged_count, 4);

    // 3. Wrong password -> exit 1
    const wrongDiff = runCli(
      ['review', candPath, '--diff-against', encBase, '--baseline-password-env', 'KDNA_BASE_WRONG_PW', '--json'],
      { env: { ...process.env, KDNA_BASE_WRONG_PW: 'totally-wrong-passphrase-999' } },
    );
    assert.equal(wrongDiff.status, 1, `expected exit 1 on wrong password, got ${wrongDiff.status}`);
    const wrongJson = JSON.parse(wrongDiff.stdout);
    assert.equal(wrongJson.action_authorized, false);

    // 4. Non-existent baseline -> exit 1, KDNA_ASSET_INPUT_INVALID
    const missingBase = runCli([
      'review', candPath, '--diff-against', path.join(dir, 'does-not-exist.kdna'), '--json',
    ]);
    assert.equal(missingBase.status, 1);
    assert.equal(JSON.parse(missingBase.stdout).code, 'KDNA_ASSET_INPUT_INVALID');

    // 5. Invalid/corrupt baseline file -> exit 1, KDNA_ASSET_INPUT_INVALID
    const corruptPath = path.join(dir, 'corrupt.json');
    fs.writeFileSync(corruptPath, '<<<not valid json or zip>>>');
    const corruptBase = runCli([
      'review', candPath, '--diff-against', corruptPath, '--json',
    ]);
    assert.equal(corruptBase.status, 1);
    assert.equal(JSON.parse(corruptBase.stdout).code, 'KDNA_ASSET_INPUT_INVALID');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 3.4 Test 5: cross-asset diff with distinct asset_uid emits asset_uid_match: false and KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-review-t5-'));
  try {
    const draftA = makeRichDraft({
      assetId: 'work-alpha',
      assetUid: 'uid:work-alpha-1111',
      version: '1.0.0',
    });
    const draftB = makeRichDraft({
      assetId: 'work-beta',
      assetUid: 'uid:work-beta-2222',
      version: '1.0.0',
    });
    const { assetPath: assetA } = packDraft(dir, 'alpha', draftA);
    const { assetPath: assetB } = packDraft(dir, 'beta', draftB);

    const res = runCli(['review', assetB, '--allow-read', '--diff-against', assetA, '--json']);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const json = JSON.parse(res.stdout);
    assert.equal(json.asset_uid_match, false);
    const mismatch = json.regressions.find(r => r.code === 'KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH');
    assert.ok(mismatch, `expected KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH: ${JSON.stringify(json.regressions)}`);
    assert.equal(mismatch.baseline_asset_uid, 'uid:work-alpha-1111');
    assert.equal(mismatch.candidate_asset_uid, 'uid:work-beta-2222');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 3.4 Test 6: --output refuses to overwrite existing.md (KDNA_OUTPUT_EXISTS, exit 1) and writes new.md cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-review-t6-'));
  try {
    const draft = makeRichDraft({ version: '1.0.0' });
    const { draftPath, assetPath } = packDraft(dir, 'out-check', draft);

    const existingMd = path.join(dir, 'existing.md');
    const originalContent = '# Do Not Overwrite\n';
    fs.writeFileSync(existingMd, originalContent);

    const existingJson = path.join(dir, 'existing.json');
    const originalJson = '{"keep":true}\n';
    fs.writeFileSync(existingJson, originalJson);

    // Stage A refuse overwrite (.md default Markdown mode)
    const refuseStageAMd = runCli(['review', draftPath, '--stage-a', '--output', existingMd]);
    assert.equal(refuseStageAMd.status, 1, refuseStageAMd.stdout + refuseStageAMd.stderr);
    assert.match(refuseStageAMd.stdout, /KDNA_OUTPUT_EXISTS/);
    assert.equal(fs.readFileSync(existingMd, 'utf8'), originalContent);

    // Stage A refuse overwrite (.json --json mode)
    const refuseStageAJson = runCli(['review', draftPath, '--stage-a', '--output', existingJson, '--json']);
    assert.equal(refuseStageAJson.status, 1, refuseStageAJson.stdout + refuseStageAJson.stderr);
    assert.equal(JSON.parse(refuseStageAJson.stdout).code, 'KDNA_OUTPUT_EXISTS');
    assert.equal(fs.readFileSync(existingJson, 'utf8'), originalJson);

    // Diff-against refuse overwrite (.md default Markdown mode and .json --json mode)
    const refuseDiffMd = runCli(['review', draftPath, '--diff-against', assetPath, '--output', existingMd]);
    assert.equal(refuseDiffMd.status, 1, refuseDiffMd.stdout + refuseDiffMd.stderr);
    assert.match(refuseDiffMd.stdout, /KDNA_OUTPUT_EXISTS/);
    assert.equal(fs.readFileSync(existingMd, 'utf8'), originalContent);

    const refuseDiffJson = runCli(['review', draftPath, '--diff-against', assetPath, '--output', existingJson, '--json']);
    assert.equal(refuseDiffJson.status, 1, refuseDiffJson.stdout + refuseDiffJson.stderr);
    assert.equal(JSON.parse(refuseDiffJson.stdout).code, 'KDNA_OUTPUT_EXISTS');
    assert.equal(fs.readFileSync(existingJson, 'utf8'), originalJson);

    // Write new Stage A Markdown cleanly
    const newStageAMd = path.join(dir, 'new-stage-a.md');
    const writeStageA = runCli(['review', draftPath, '--stage-a', '--output', newStageAMd]);
    assert.equal(writeStageA.status, 0, writeStageA.stdout + writeStageA.stderr);
    assert.equal(fs.existsSync(newStageAMd), true);
    const stageAText = fs.readFileSync(newStageAMd, 'utf8');
    assert.match(stageAText, /^# Stage A Review/m);
    assert.equal(stageAText.includes('SENTINEL_STMT_PROSE_991'), false);

    // Write new diff Markdown cleanly
    const newDiffMd = path.join(dir, 'new-diff.md');
    const writeDiff = runCli(['review', draftPath, '--diff-against', assetPath, '--output', newDiffMd]);
    assert.equal(writeDiff.status, 0, writeDiff.stdout + writeDiff.stderr);
    assert.equal(fs.existsSync(newDiffMd), true);
    const diffText = fs.readFileSync(newDiffMd, 'utf8');
    assert.match(diffText, /^# Change Review Sheet/m);
    assert.match(diffText, /4 unchanged judgments omitted/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
