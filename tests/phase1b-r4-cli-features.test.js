'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');

const { run } = require('../src/public-cli.js');
const { extractDroppedTriggerTerms, extractQuotedLiterals, containsUnnegatedLiteral, runTraceCheck } = require('../src/lint-core.js');
const { auditDiffRegressions, DIFF_REGRESSION_AUDIT_FORMAT } = require('../src/diff.js');
const {
  compileDraft,
  validateDraft,
  scaffoldDraft,
  buildStarterTestSuite,
  applyTriageDecisionsToDraft,
  TRIAGE_DECISIONS_FORMAT,
} = require('../src/draft.js');
const { crystallizeTracesToDraft } = require('../src/extract-trace.js');
const { validateTestSuite } = require('../src/test-suite.js');
const { readZipEntryTable, verifyRfc0024Container } = require('../src/source-input.js');
const { ERROR_CODES } = require('../src/human.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_BIN = path.join(REPO_ROOT, 'src', 'cli.js');

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: 'utf8',
    ...opts,
  });
}

async function invoke(args, { stdin, isTTY, stdoutIsTTY } = {}) {
  const chunks = [];
  const out = {
    isTTY: stdoutIsTTY,
    write(chunk) {
      chunks.push(String(chunk));
      return true;
    },
  };
  const input = stdin ?? (async function* () {})();
  const opts = isTTY === undefined ? {} : { isTTY };
  const code = await run(args, out, input, opts);
  const text = chunks.join('');
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { code, text, json };
}

function makeRichGraphDraft({
  id = 'phase1b-audit-graph',
  assetUid = 'uid:phase1b-audit-graph',
  version = '1.0.0',
  extraJudgments = [],
  dropConflict = false,
  downgradeConflict = false,
  hollowBoundary = false,
  shortenBoundary = false,
  hollowAssetBoundary = false,
  extraEdges = [],
} = {}) {
  const judgments = [
    {
      id: 'j:release-canary',
      focus: 'Should routine production changes soak in a canary before full rollout?',
      statement: 'Hold routine production promotions at a 5% canary slice for at least 15 minutes with flat or lower error rates before promoting to 100% fleet traffic.',
      applies_when: 'Promoting routine backend or configuration changes to production clusters.',
      ...(hollowBoundary
        ? {}
        : {
            boundaries: shortenBoundary
              ? ['Online services only.']
              : ['Applies to externally reachable production services with live customer traffic; offline read-only reporting scripts and local test sandboxes are outside this gate.'],
          }),
      reasons: ['A 5% canary catches config drift and memory regressions before full fleet blast radius.'],
      method: {
        term: 'tradeoff',
        roles: {
          options: 'Promote straight to 100% fleet versus soaking at 5% canary first.',
          factors: 'Release latency versus production blast radius.',
          priority_rule: 'Bounding blast radius beats saving fifteen minutes on routine deployments.',
          accepted_cost: 'Accept 15 extra minutes per routine deploy.',
        },
      },
    },
    {
      id: 'j:evidence-gate',
      focus: 'What commit-bound evidence is required before issuing a release sign-off?',
      statement: 'Require regression receipts bound to the exact clean-worktree commit SHA and rollback artifact digest before approving promotion.',
      applies_when: 'Reviewing or automating a production release go/no-go decision.',
      boundaries: ['Does not require full release artifacts during exploratory local prototyping or throwaway benchmark branches.'],
      reasons: ['Stale CI receipts from dirty working trees mask regressions introduced after the last test run.'],
      method: {
        term: 'criteria_comparison',
        roles: {
          criterion: 'Exact match between target commit SHA, clean-worktree regression receipt, and rollback digest.',
          comparison_method: 'Compare build SHA and digest fields directly against the latest CI receipt.',
          decision_rule: 'Approve only on exact match; block immediately on stale SHA or missing rollback digest.',
        },
      },
    },
    {
      id: 'j:incident-brake',
      focus: 'Why must non-mitigation releases freeze during an active SEV-1 incident?',
      statement: 'Freeze all non-mitigation routine deployments immediately whenever an unresolved SEV-1 incident is active on core paths.',
      applies_when: 'An active SEV-1 incident alert is open or core error budget is exhausted.',
      boundaries: ['Targeted rollback or mitigation patches approved by the incident commander remain permitted without bundled feature work.'],
      reasons: ['Concurrent routine deploys expand the diagnostic search space and delay service recovery.'],
      method: {
        term: 'elimination',
        roles: {
          candidate_set: 'Queued routine feature releases, performance refactors, and targeted incident rollback patches.',
          elimination_criteria: 'Eliminate every candidate that does not directly arrest the active SEV-1 failure.',
          retention_rule: 'Retain only minimal reversible mitigation patches until the incident closes.',
          special_cases: 'Retain a routine fix only when the incident commander confirms it is the sole root-cause mitigation.',
        },
      },
    },
    ...extraJudgments,
  ];

  const relationships = [
    {
      id: 'rel:evidence-qualifies-canary',
      kind: 'qualify',
      from: 'j:evidence-gate',
      to: 'j:release-canary',
      statement: 'Canary promotion requires commit-bound evidence and verified rollback digests first.',
    },
    ...(!dropConflict ? [{
      id: 'rel:incident-conflicts-canary',
      kind: downgradeConflict ? 'complement' : 'conflict',
      from: 'j:incident-brake',
      to: 'j:release-canary',
      statement: 'Active SEV-1 incident brakes halt all routine canary promotions until recovery completes.',
    }] : []),
    ...extraEdges,
  ];

  return {
    format: 'kdna.draft/1',
    asset: {
      id,
      asset_uid: assetUid,
      type: 'domain',
      title: 'Production release guardrail graph',
      summary: 'Deterministic release gate and conflict-brake judgments for Phase 1B tests.',
      language: 'en',
      version,
      license: { identifier: 'Apache-2.0' },
    },
    scope: 'Production release promotion, rollback readiness, and evidence gates; ephemeral local sandboxes are excluded.',
    actors: [{ id: 'author', name: 'Platform Engineering', kind: 'organization' }],
    highest_question: 'When delivery speed collides with production safety floors, what triggers an immediate brake?',
    boundaries: hollowAssetBoundary
      ? null
      : 'Yields to an explicit incident-commander emergency directive during an active SEV-1 mitigation.',
    judgments,
    relationships,
    timestamp: '2026-12-26T00:00:00Z',
  };
}

// =============================================================================
// 1. P2-1 ZH dropped_terms Segmentation + P2-2 --baseline-password-prompt
// =============================================================================

test('P2-1: ZH extractDroppedTriggerTerms uses Intl.Segmenter word segmentation first and eliminates broken fragments', () => {
  const t1 = extractDroppedTriggerTerms('为你好却伤人', '', '');
  assert.ok(!t1.includes('你好却伤'), `must never emit gibberish fragment "你好却伤": ${JSON.stringify(t1)}`);
  assert.ok(!t1.includes('你好'), `must not emit mis-segmented greeting "你好": ${JSON.stringify(t1)}`);
  assert.ok(t1.includes('伤人'), `expected clean word "伤人" in ${JSON.stringify(t1)}`);

  const t2 = extractDroppedTriggerTerms('打着为你好却伤人的名义干涉成年人选择时', '', '');
  assert.ok(!t2.some(w => w.includes('你好却') || w.includes('却伤')), `broken fragment in ${JSON.stringify(t2)}`);
  assert.ok(t2.includes('伤人'), `expected "伤人" in ${JSON.stringify(t2)}`);
  assert.ok(t2.includes('干涉'), `expected "干涉" in ${JSON.stringify(t2)}`);
  assert.ok(t2.includes('成年人'), `expected "成年人" in ${JSON.stringify(t2)}`);

  const t3 = extractDroppedTriggerTerms('在家庭聚会中遭遇道德绑架和越界催婚时', '', '');
  assert.ok(t3.includes('家庭聚会'), `expected "家庭聚会" in ${JSON.stringify(t3)}`);
  assert.ok(t3.includes('道德绑架'), `expected "道德绑架" in ${JSON.stringify(t3)}`);
  assert.ok(t3.includes('越界'), `expected "越界" in ${JSON.stringify(t3)}`);
  assert.ok(t3.includes('催婚'), `expected "催婚" in ${JSON.stringify(t3)}`);

  const t4 = extractDroppedTriggerTerms('上线前未跑回归测试就跳过灰度直接全量发布时', '', '');
  assert.ok(t4.includes('回归测试'), `expected "回归测试" in ${JSON.stringify(t4)}`);
  assert.ok(t4.includes('灰度'), `expected "灰度" in ${JSON.stringify(t4)}`);
  assert.ok(t4.includes('全量发布'), `expected "全量发布" in ${JSON.stringify(t4)}`);
  assert.ok(!t4.includes('跑回归'), `must not emit broken 1+2 glue "跑回归": ${JSON.stringify(t4)}`);

  // Preserves existing EN + ZH mixed-language extraction behavior
  const tMixed = extractDroppedTriggerTerms('涉及法律后果的公开表态或 resignation and divorce letters', '', '');
  assert.ok(tMixed.includes('法律后果'), `expected "法律后果" in ${JSON.stringify(tMixed)}`);
  assert.ok(tMixed.includes('公开表态'), `expected "公开表态" in ${JSON.stringify(tMixed)}`);
  assert.ok(tMixed.includes('resignation'), `expected "resignation" in ${JSON.stringify(tMixed)}`);
  assert.ok(tMixed.includes('divorce'), `expected "divorce" in ${JSON.stringify(tMixed)}`);

  // End-to-end via `kdna lint --catalog-preview --json`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p21-zh-'));
  try {
    const zhDraft = {
      format: 'kdna.draft/1',
      asset: {
        id: 'zh-p21-seg',
        type: 'domain',
        title: '亲密关系沟通边界判断',
        summary: '识别关系中的越界表达与真实界限。',
        language: 'zh-CN',
        version: '1.0.0',
      },
      scope: '适用于亲密关系与家庭互动沟通场景；专业临床心理治疗不在此范围。',
      actors: [{ id: 'author', name: '示例作者', kind: 'person' }],
      highest_question: '面对打着关爱旗号的越界干涉时该如何守住边界？',
      boundaries: '不替代持证心理咨询师或法律顾问的专业判断。',
      judgments: [{
        id: 'j:zh-p21',
        focus: '长辈或伴侣反复以关爱为名替你做决定时该怎么回应？',
        statement: '先温和重申由当事人自己承担选择后果，再明确拒绝未经同意的代办安排。',
        applies_when: '在家庭聚会或亲密对话中反复遭遇对方打着为你好却伤人的名义干涉成年人选择时',
        boundaries: ['仅适用于有完全民事行为能力的成年人日常边界协商，不适用于突发医疗急救。'],
        method: { term: 'observation', roles: { observed_basis: '多次真实家庭沟通复盘中总结的边界冲突模式。' } },
      }],
    };
    const draftPath = path.join(dir, 'zh-p21.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(zhDraft, null, 2));
    const lintRes = runCli(['lint', draftPath, '--catalog-preview', '--json']);
    assert.equal(lintRes.status, 0, lintRes.stdout + lintRes.stderr);
    const parsed = JSON.parse(lintRes.stdout);
    const entry = parsed.catalog_preview.entries[0];
    assert.equal(entry.truncated, true);
    assert.ok(!entry.dropped_terms.includes('你好却伤'), `must not contain broken fragment: ${JSON.stringify(entry.dropped_terms)}`);
    assert.ok(entry.dropped_terms.includes('伤人'), `expected "伤人" in ${JSON.stringify(entry.dropped_terms)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-2: review --diff-against supports --baseline-password-prompt with exact baseline prompt label', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p22-prompt-'));
  try {
    // 1. Help text documents --baseline-password-prompt
    const helpRes = runCli(['help', 'review']);
    assert.equal(helpRes.status, 0);
    assert.ok(helpRes.stdout.includes('--baseline-password-prompt'));

    const baseDraft = makeRichGraphDraft({ version: '1.0.0' });
    const candDraft = makeRichGraphDraft({ version: '1.1.0' });
    const baseDraftPath = path.join(dir, 'base.draft.json');
    const candDraftPath = path.join(dir, 'cand.draft.json');
    const basePlainPath = path.join(dir, 'base.kdna');
    const baseLockedPath = path.join(dir, 'base.locked.kdna');
    const pwPath = path.join(dir, 'pw.txt');
    fs.writeFileSync(baseDraftPath, JSON.stringify(baseDraft, null, 2));
    fs.writeFileSync(candDraftPath, JSON.stringify(candDraft, null, 2));
    fs.writeFileSync(pwPath, 'baseline-secret-passphrase\n');

    // 2. Stray --baseline-password-prompt without --diff-against fails closed (exit 2)
    const stray = runCli(['review', candDraftPath, '--baseline-password-prompt', '--json']);
    assert.equal(stray.status, 2);
    assert.equal(JSON.parse(stray.stdout).code, 'KDNA_ARGUMENT_INVALID');

    // 3. Duplicate baseline password source fails closed (exit 2)
    const dup = runCli([
      'review', candDraftPath, '--diff-against', baseDraftPath,
      '--baseline-password-prompt', '--baseline-password-file', pwPath, '--json',
    ]);
    assert.equal(dup.status, 2);
    assert.equal(JSON.parse(dup.stdout).code, 'KDNA_ARGUMENT_CONFLICT');

    // 4. Create & protect baseline .kdna, then unlock via --baseline-password-prompt and verify exact prompt text
    const created = runCli(['create', '--draft', baseDraftPath, '--output', basePlainPath, '--uncompressed']);
    assert.equal(created.status, 0, created.stdout + created.stderr);
    const prot = runCli(['protect', basePlainPath, '--output', baseLockedPath, '--password-file', pwPath]);
    assert.equal(prot.status, 0, prot.stdout + prot.stderr);

    const mockStdin = new EventEmitter();
    mockStdin.isTTY = true;
    mockStdin.isRaw = false;
    mockStdin.setRawMode = () => {};
    mockStdin.resume = () => {};
    mockStdin.pause = () => {};

    const stderrChunks = [];
    const origStderrWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk, ...rest) => {
      stderrChunks.push(String(chunk));
      if (String(chunk).includes('Enter KDNA passphrase (baseline): ')) {
        setImmediate(() => {
          mockStdin.emit('data', Buffer.from('baseline-secret-passphrase\r', 'utf8'));
        });
      }
      const cb = rest.find(x => typeof x === 'function');
      if (cb) cb();
      return true;
    };
    let reviewRes;
    try {
      reviewRes = await invoke(
        ['review', candDraftPath, '--diff-against', baseLockedPath, '--baseline-password-prompt', '--json'],
        { stdin: mockStdin },
      );
    } finally {
      process.stderr.write = origStderrWrite;
    }

    assert.equal(reviewRes.code, 0, reviewRes.text);
    assert.equal(reviewRes.json.format, 'kdna.review.diff/1');
    assert.equal(reviewRes.json.asset_uid_match, true);
    assert.ok(
      stderrChunks.join('').includes('Enter KDNA passphrase (baseline): '),
      `Expected exact baseline prompt label in stderr, got: ${JSON.stringify(stderrChunks.join(''))}`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 2. Option C+ Default Tier-1 Compression + --uncompressed Opt-Out
// =============================================================================

test('Option C+: kdna create defaults to rfc0024-tier1, --uncompressed emits STORED strict-cbor-frames, conflicts & protected guard hold', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1b-comp-'));
  try {
    const draft = makeRichGraphDraft({ version: '1.0.0' });
    const draftPath = path.join(dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    // 1. Default `kdna create` emits RFC-0024 Tier-1 (`strict-cbor-frames-compressed/1`)
    const defaultOut = path.join(dir, 'default.kdna');
    const rDef = runCli(['create', '--draft', draftPath, '--output', defaultOut]);
    assert.equal(rDef.status, 0, rDef.stdout + rDef.stderr);
    const jDef = JSON.parse(rDef.stdout);
    assert.equal(jDef.status, 'saved');
    assert.equal(jDef.compression, 'rfc0024-tier1');
    const defBytes = fs.readFileSync(defaultOut);
    const defVerify = verifyRfc0024Container(defBytes, 'rfc0024-tier1');
    assert.equal(defVerify.ok, true, JSON.stringify(defVerify));
    assert.equal(defVerify.encoding, 'strict-cbor-frames-compressed/1');

    // 2. `--uncompressed` emits uncompressed `strict-cbor-frames` STORED matching `--compression none`
    const uncompOut = path.join(dir, 'uncompressed.kdna');
    const noneOut = path.join(dir, 'none.kdna');
    const rUncomp = runCli(['create', '--draft', draftPath, '--output', uncompOut, '--uncompressed']);
    const rNone = runCli(['create', '--draft', draftPath, '--output', noneOut, '--compression', 'none']);
    assert.equal(rUncomp.status, 0, rUncomp.stdout + rUncomp.stderr);
    assert.equal(rNone.status, 0, rNone.stdout + rNone.stderr);
    assert.equal(JSON.parse(rUncomp.stdout).compression, undefined);
    const uncompBytes = fs.readFileSync(uncompOut);
    assert.equal(uncompBytes.equals(fs.readFileSync(noneOut)), true);
    const uncompTable = readZipEntryTable(uncompBytes);
    const uncompManifest = JSON.parse(uncompTable.get('kdna.json').decoded.toString('utf8'));
    assert.equal(uncompManifest.payload.encoding, 'strict-cbor-frames');
    assert.equal(uncompTable.get('kdna.json').method, 0);
    assert.ok(defBytes.length < uncompBytes.length, 'Tier-1 default container should be smaller than uncompressed STORED');

    // 3. Conflict check: --uncompressed + --compression rfc0024-tier0 / rfc0024-tier1 -> exit 2 KDNA_ARGUMENT_CONFLICT
    for (const mode of ['rfc0024-tier0', 'rfc0024-tier1']) {
      const conf = runCli([
        'create', '--draft', draftPath, '--output', path.join(dir, `conflict-${mode}.kdna`),
        '--uncompressed', '--compression', mode,
      ]);
      assert.equal(conf.status, 2);
      assert.equal(JSON.parse(conf.stdout).code, 'KDNA_ARGUMENT_CONFLICT');
    }

    // 4. Protected (`access: licensed`) authored input defaults to `none` (not compressed) and refuses explicit compression
    const licensed = compileDraft(draft);
    licensed.manifest.access = 'licensed';
    const licensedPath = path.join(dir, 'licensed.json');
    fs.writeFileSync(licensedPath, JSON.stringify(licensed));

    const licensedDefault = runCli(['create', licensedPath, '--output', path.join(dir, 'lic-def.kdna')]);
    // Core refuses creating a public container with access: licensed, NOT KDNA_COMPRESSION_PROTECTED_CONTAINER
    assert.notEqual(JSON.parse(licensedDefault.stdout).code, 'KDNA_COMPRESSION_PROTECTED_CONTAINER');

    const licensedExplicit = runCli([
      'create', licensedPath, '--output', path.join(dir, 'lic-t1.kdna'),
      '--compression', 'rfc0024-tier1',
    ]);
    assert.equal(licensedExplicit.status, 1);
    assert.equal(JSON.parse(licensedExplicit.stdout).code, 'KDNA_COMPRESSION_PROTECTED_CONTAINER');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 3. Feature A: kdna diff <old> <new> --audit-regression [--fail-on-regression]
// =============================================================================

test('Feature A: kdna diff --audit-regression detects all 6 deterministic regression classes, honors --fail-on-regression & flag conflicts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1b-diff-audit-'));
  try {
    const baseDraft = makeRichGraphDraft({ version: '1.0.0' });
    const cleanCandDraft = makeRichGraphDraft({ version: '1.1.0' });
    cleanCandDraft.judgments[0].statement += ' Record the canary soak start and completion timestamps in the release log.';

    const baseDraftPath = path.join(dir, 'base.draft.json');
    const cleanDraftPath = path.join(dir, 'clean.draft.json');
    const baseKdna = path.join(dir, 'base.kdna');
    const cleanKdna = path.join(dir, 'clean.kdna');
    fs.writeFileSync(baseDraftPath, JSON.stringify(baseDraft, null, 2));
    fs.writeFileSync(cleanDraftPath, JSON.stringify(cleanCandDraft, null, 2));

    assert.equal(runCli(['create', '--draft', baseDraftPath, '--output', baseKdna, '--uncompressed']).status, 0);
    assert.equal(runCli(['create', '--draft', cleanDraftPath, '--output', cleanKdna, '--uncompressed']).status, 0);

    // 1. Clean revision (.kdna vs .kdna, draft vs draft, and cross .kdna vs draft) exits 0 even with --fail-on-regression
    for (const [left, right] of [[baseKdna, cleanKdna], [baseDraftPath, cleanDraftPath], [baseKdna, cleanDraftPath]]) {
      const cleanRun = runCli(['diff', left, right, '--audit-regression', '--fail-on-regression', '--json']);
      assert.equal(cleanRun.status, 0, cleanRun.stdout + cleanRun.stderr);
      const rep = JSON.parse(cleanRun.stdout);
      assert.equal(rep.format, DIFF_REGRESSION_AUDIT_FORMAT);
      assert.equal(rep.status, 'clean');
      assert.equal(rep.asset_uid_match, true);
      assert.equal(rep.summary.regression_count, 0);
      assert.deepEqual(rep.regressions, []);
      assert.equal(rep.human_approval_required, true);
      assert.equal(rep.action_authorized, false);
    }

    // 2. Regression bundle: shrink judgment count + drop conflict brake + hollow judgment & asset boundaries + UID mismatch
    const regressedDraft = makeRichGraphDraft({
      id: 'different-asset',
      assetUid: 'uid:different-asset',
      version: '1.1.0',
      dropConflict: true,
      hollowBoundary: true,
      hollowAssetBoundary: true,
    });
    regressedDraft.judgments = regressedDraft.judgments.filter(j => j.id !== 'j:incident-brake');
    const regPath = path.join(dir, 'regressed.draft.json');
    fs.writeFileSync(regPath, JSON.stringify(regressedDraft, null, 2));

    // Without --fail-on-regression -> exit 0, reports all regressions
    const warnOnly = runCli(['diff', baseDraftPath, regPath, '--audit-regression', '--json']);
    assert.equal(warnOnly.status, 0, warnOnly.stdout + warnOnly.stderr);
    const warnJson = JSON.parse(warnOnly.stdout);
    assert.equal(warnJson.format, 'kdna.diff.regression-audit/1');
    assert.equal(warnJson.status, 'regressions_detected');
    assert.equal(warnJson.asset_uid_match, false);
    assert.equal(warnJson.human_approval_required, true);
    assert.equal(warnJson.action_authorized, false);
    const kinds = new Set(warnJson.regressions.map(r => r.kind));
    assert.ok(kinds.has('judgment_count_shrank'), JSON.stringify(warnJson.regressions));
    assert.ok(kinds.has('conflict_brake_dropped'), JSON.stringify(warnJson.regressions));
    assert.ok(kinds.has('boundary_regressed'), JSON.stringify(warnJson.regressions));
    assert.ok(kinds.has('asset_uid_mismatch'), JSON.stringify(warnJson.regressions));
    assert.equal(warnJson.summary.judgment_delta, -1);
    assert.equal(warnJson.summary.conflict_brake_delta, -1);
    assert.equal(warnJson.summary.regression_count, warnJson.regressions.length);
    assert.ok(warnJson.summary.severity_counts.high >= 4);

    // With --fail-on-regression -> exit 1 + KDNA_DIFF_REGRESSION_DETECTED + full structured report
    const failRun = runCli(['diff', baseDraftPath, regPath, '--audit-regression', '--fail-on-regression', '--json']);
    assert.equal(failRun.status, 1, failRun.stdout + failRun.stderr);
    const failJson = JSON.parse(failRun.stdout);
    assert.equal(failJson.format, 'kdna.diff.regression-audit/1');
    assert.equal(failJson.status, 'failed');
    assert.equal(failJson.code, 'KDNA_DIFF_REGRESSION_DETECTED');
    assert.ok(failJson.regressions.length >= 4);
    assert.equal(failJson.human_approval_required, true);
    assert.equal(failJson.action_authorized, false);

    // Human rendering
    const humanRun = runCli(['diff', baseDraftPath, regPath, '--audit-regression', '--format', 'human']);
    assert.equal(humanRun.status, 0, humanRun.stdout + humanRun.stderr);
    assert.match(humanRun.stdout, /KDNA Diff Regression Audit \[REGRESSIONS_DETECTED\]/);
    assert.match(humanRun.stdout, /Asset UID match: NO/);
    assert.match(humanRun.stdout, /human_approval_required=true, action_authorized=false/);

    // 3. Downgraded conflict brake + shortened boundary + closure fan-out worsening + catalog budget exceedance
    const bloatedExtras = Array.from({ length: 42 }, (_, i) => ({
      id: `j:extra-budget-${String(i).padStart(2, '0')}`,
      focus: `How should production deployment pipeline verification gate ${i} validate distributed cache invalidation state?`,
      statement: `Verify distributed cache invalidation checkpoint ${i} before routing live customer traffic to updated instances.`,
      applies_when: `Evaluating production deployment stage ${i} across multi-region clusters and edge caches with strict consistency checks.`,
      boundaries: [`Does not apply to offline replay batch job ${i}.`],
      method: { term: 'observation', roles: { observed_basis: `Observed cache staleness during staging release ${i}.` } },
    }));
    const bloatedDraft = makeRichGraphDraft({
      version: '1.2.0',
      downgradeConflict: true,
      shortenBoundary: true,
      extraJudgments: bloatedExtras,
      extraEdges: [
        { id: 'rel:c1', kind: 'qualify', from: 'j:extra-budget-00', to: 'j:evidence-gate', statement: 'Stage 0 qualifies evidence gate.' },
        { id: 'rel:c2', kind: 'qualify', from: 'j:extra-budget-01', to: 'j:extra-budget-00', statement: 'Stage 1 qualifies stage 0.' },
        { id: 'rel:c3', kind: 'qualify', from: 'j:extra-budget-02', to: 'j:extra-budget-01', statement: 'Stage 2 qualifies stage 1.' },
      ],
    });
    const directAudit = auditDiffRegressions(compileDraft(baseDraft), compileDraft(bloatedDraft), { failOnRegression: true });
    const directKinds = new Set(directAudit.regressions.map(r => r.kind));
    assert.ok(directKinds.has('conflict_brake_dropped'), JSON.stringify(directAudit.regressions));
    assert.ok(directKinds.has('boundary_regressed'), JSON.stringify(directAudit.regressions));
    assert.ok(directKinds.has('catalog_budget_regressed'), JSON.stringify(directAudit.regressions));
    assert.ok(directKinds.has('closure_fanout_worsened'), JSON.stringify(directAudit.regressions));
    assert.ok(directAudit.summary.max_closure_fanout_candidate > directAudit.summary.max_closure_fanout_baseline);
    assert.equal(directAudit.code, 'KDNA_DIFF_REGRESSION_DETECTED');

    // 4. Flag conflicts (exit 2)
    for (const conflictArgs of [
      ['diff', baseKdna, cleanKdna, '--audit-regression', '--structural-parity'],
      ['diff', baseKdna, cleanKdna, '--audit-regression', '--compact'],
      ['diff', '--audit-regression', '--git-external-diff', 'a.kdna', baseKdna, '111', '100644', cleanKdna, '222', '100644'],
    ]) {
      const cRes = runCli(conflictArgs);
      assert.equal(cRes.status, 2, conflictArgs.join(' '));
      assert.equal(JSON.parse(cRes.stdout).code, 'KDNA_ARGUMENT_CONFLICT');
    }
    const strayFail = runCli(['diff', baseKdna, cleanKdna, '--fail-on-regression']);
    assert.equal(strayFail.status, 2);
    assert.equal(JSON.parse(strayFail.stdout).code, 'KDNA_ARGUMENT_INVALID');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 4. Feature B: kdna triage-apply + extract-trace conflict_candidates[]
// =============================================================================

test('Feature B: kdna triage-apply handles adopt/revise/reject, --emit-patch, --dry-run, G1-G5 guards, fail-closed errors, and zero HUMAN_APPROVED fabrication', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1b-triage-'));
  try {
    const baseDraft = makeRichGraphDraft({ version: '1.0.0' });
    baseDraft.asset.lineage = [{ source_asset_id: 'asset:phase1b-audit-graph', source_version: '0.9.0', relationship: 'revised_from' }];
    const draftPath = path.join(dir, 'draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2));

    // 1. Clean adopt + revise (including scope -> applies_when & patch_ops) with --dry-run (0 disk writes)
    const cleanDecisions = {
      format: TRIAGE_DECISIONS_FORMAT,
      reviewer: 'Alice Reviewer',
      decisions: [
        { judgment_id: 'j:incident-brake', decision: 'adopt', note: 'Verified critical SEV-1 stop rule.' },
        {
          judgment_id: 'j:evidence-gate',
          decision: 'revise',
          note: 'Clarified scope and appended rollback verification reason.',
          scope: 'Reviewing or automating a production release go/no-go decision across all live clusters.',
          patch_ops: [{
            op: 'update_judgment',
            append_reasons: ['Verified rollback digest guarantees single-command recovery within five minutes.'],
          }],
        },
      ],
    };
    const cleanDecPath = path.join(dir, 'clean.triage.json');
    fs.writeFileSync(cleanDecPath, JSON.stringify(cleanDecisions, null, 2));

    const dryOutPath = path.join(dir, 'never-written.json');
    const dryRes = runCli(['triage-apply', draftPath, '--decisions', cleanDecPath, '--output', dryOutPath, '--dry-run', '--json']);
    assert.equal(dryRes.status, 0, dryRes.stdout + dryRes.stderr);
    const dryJson = JSON.parse(dryRes.stdout);
    assert.equal(dryJson.status, 'dry_run');
    assert.equal(dryJson.written, false);
    assert.equal(fs.existsSync(dryOutPath), false, '--dry-run must perform zero disk writes');
    assert.equal(dryJson.triage_summary.adopted, 1);
    assert.equal(dryJson.triage_summary.revised, 1);
    assert.equal(dryJson.triage_summary.rejected, 0);
    assert.equal(dryJson.human_approval_required, true);
    assert.equal(dryJson.action_authorized, false);
    assert.equal(dryJson.HUMAN_APPROVED, undefined);

    // 2. --emit-patch to stdout AND to file -> valid kdna.draft-patch/1.1 executable by `kdna draft-patch`
    const emitStdout = runCli(['triage-apply', draftPath, '--decisions', cleanDecPath, '--emit-patch', '--json']);
    assert.equal(emitStdout.status, 0, emitStdout.stdout + emitStdout.stderr);
    const patchJson = JSON.parse(emitStdout.stdout);
    assert.equal(patchJson.format, 'kdna.draft-patch/1.1');
    assert.equal(patchJson.human_approval_required, true);
    assert.equal(patchJson.action_authorized, false);
    assert.equal(patchJson.triage_summary.adopted, 1);
    assert.equal(patchJson.triage_summary.revised, 1);

    const emittedPatchPath = path.join(dir, 'triage.patch.json');
    const emitFile = runCli(['triage-apply', draftPath, '--decisions', cleanDecPath, '--emit-patch', '--output', emittedPatchPath, '--json']);
    assert.equal(emitFile.status, 0, emitFile.stdout + emitFile.stderr);
    assert.equal(JSON.parse(emitFile.stdout).mode, 'emit_patch');

    // Round-trip emitted patch through `kdna draft-patch`!
    const roundTripDraft = path.join(dir, 'roundtrip.draft.json');
    const dpRes = runCli(['draft-patch', draftPath, '--patch', emittedPatchPath, '--output', roundTripDraft, '--json']);
    assert.equal(dpRes.status, 0, dpRes.stdout + dpRes.stderr);

    // 3. Default apply writes mutated draft atomically, preserves asset_uid & lineage, refuses overwrite
    const appliedOut = path.join(dir, 'applied.draft.json');
    const applyRes = runCli(['triage-apply', draftPath, '--decisions', cleanDecPath, '--output', appliedOut, '--json']);
    assert.equal(applyRes.status, 0, applyRes.stdout + applyRes.stderr);
    const applyJson = JSON.parse(applyRes.stdout);
    assert.equal(applyJson.status, 'saved');
    assert.equal(applyJson.human_approval_required, true);
    assert.equal(applyJson.action_authorized, false);
    const savedDraft = JSON.parse(fs.readFileSync(appliedOut, 'utf8'));
    assert.equal(savedDraft.asset.asset_uid, 'uid:phase1b-audit-graph');
    assert.deepEqual(savedDraft.asset.lineage, baseDraft.asset.lineage);
    assert.equal(savedDraft.HUMAN_APPROVED, undefined);
    const updatedEv = savedDraft.judgments.find(j => j.id === 'j:evidence-gate');
    assert.ok(updatedEv.applies_when.includes('all live clusters'));
    assert.ok(updatedEv.reasons.some(r => r.includes('five minutes')));

    // Existing output refused fail-closed (KDNA_OUTPUT_EXISTS)
    const overwriteRes = runCli(['triage-apply', draftPath, '--decisions', cleanDecPath, '--output', appliedOut, '--json']);
    assert.equal(overwriteRes.status, 1);
    assert.equal(JSON.parse(overwriteRes.stdout).code, 'KDNA_OUTPUT_EXISTS');

    // 4. G1 & G2 anti-shrinkage / conflict-brake guard enforcement
    const rejectConflictDec = {
      format: TRIAGE_DECISIONS_FORMAT,
      reviewer: 'Bob Reviewer',
      decisions: [
        { judgment_id: 'j:incident-brake', decision: 'reject', note: 'Testing guard on conflict-bearing judgment.' },
      ],
    };
    const rejectConflictPath = path.join(dir, 'reject-conflict.triage.json');
    fs.writeFileSync(rejectConflictPath, JSON.stringify(rejectConflictDec, null, 2));

    const blockedOut = path.join(dir, 'blocked.draft.json');
    const blockedNoFlags = runCli(['triage-apply', draftPath, '--decisions', rejectConflictPath, '--output', blockedOut, '--json']);
    assert.equal(blockedNoFlags.status, 1);
    const blockedJson = JSON.parse(blockedNoFlags.stdout);
    assert.equal(blockedJson.code, 'KDNA_PATCH_REGRESSION_GUARD');
    assert.equal(fs.existsSync(blockedOut), false);
    assert.ok(blockedJson.violations.some(v => v.guard === 'G1'));
    assert.ok(blockedJson.violations.some(v => v.guard === 'G2'));

    // With ONLY --allow-shrink, G2 conflict_brake_dropped MUST STILL BLOCK!
    const blockedOnlyShrink = runCli(['triage-apply', draftPath, '--decisions', rejectConflictPath, '--output', blockedOut, '--allow-shrink', '--json']);
    assert.equal(blockedOnlyShrink.status, 1);
    const onlyShrinkJson = JSON.parse(blockedOnlyShrink.stdout);
    assert.equal(onlyShrinkJson.code, 'KDNA_PATCH_REGRESSION_GUARD');
    assert.equal(fs.existsSync(blockedOut), false);
    assert.ok(onlyShrinkJson.violations.every(v => v.guard === 'G2'));

    // With BOTH --allow-shrink AND --allow-drop-brake, succeeds with audited overrides!
    const unblockedOut = path.join(dir, 'unblocked.draft.json');
    const unblocked = runCli([
      'triage-apply', draftPath, '--decisions', rejectConflictPath, '--output', unblockedOut,
      '--allow-shrink', '--allow-drop-brake', '--format', 'human',
    ]);
    assert.equal(unblocked.status, 0, unblocked.stdout + unblocked.stderr);
    assert.match(unblocked.stdout, /KDNA Triage Apply \[SAVED\]/);
    assert.match(unblocked.stdout, /Regression overrides: allow_shrink=true, allow_drop_brake=true/);
    assert.equal(JSON.parse(fs.readFileSync(unblockedOut, 'utf8')).judgments.length, 2);

    // 5. Rejecting ALL judgments -> fail-closed KDNA_TRIAGE_EMPTY_DRAFT (exit 1, 0 disk writes)
    const rejectAllDec = {
      format: TRIAGE_DECISIONS_FORMAT,
      decisions: baseDraft.judgments.map(j => ({ judgment_id: j.id, decision: 'reject' })),
    };
    const rejectAllPath = path.join(dir, 'reject-all.triage.json');
    fs.writeFileSync(rejectAllPath, JSON.stringify(rejectAllDec, null, 2));
    const emptyOut = path.join(dir, 'empty.draft.json');
    const emptyRes = runCli(['triage-apply', draftPath, '--decisions', rejectAllPath, '--output', emptyOut, '--allow-shrink', '--allow-drop-brake', '--json']);
    assert.equal(emptyRes.status, 1);
    assert.equal(JSON.parse(emptyRes.stdout).code, 'KDNA_TRIAGE_EMPTY_DRAFT');
    assert.equal(fs.existsSync(emptyOut), false);

    // 6. Fail-closed invalid decision files -> exit 2 KDNA_TRIAGE_DECISIONS_INVALID (0 disk writes)
    const badCases = [
      ['unknown-id', { decisions: [{ judgment_id: 'j:does-not-exist', decision: 'adopt' }] }],
      ['duplicate-id', { decisions: [{ judgment_id: 'j:evidence-gate', decision: 'adopt' }, { judgment_id: 'j:evidence-gate', decision: 'reject' }] }],
      ['invalid-action', { decisions: [{ judgment_id: 'j:evidence-gate', decision: 'delete' }] }],
      ['fabricated-approval', { HUMAN_APPROVED: true, decisions: [{ judgment_id: 'j:evidence-gate', decision: 'adopt' }] }],
      ['empty-decisions', { decisions: [] }],
    ];
    for (const [label, payload] of badCases) {
      const p = path.join(dir, `bad-${label}.json`);
      const o = path.join(dir, `bad-out-${label}.json`);
      fs.writeFileSync(p, JSON.stringify(payload));
      const r = runCli(['triage-apply', draftPath, '--decisions', p, '--output', o, '--json']);
      assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} (${r.stdout})`);
      assert.equal(JSON.parse(r.stdout).code, 'KDNA_TRIAGE_DECISIONS_INVALID', label);
      assert.equal(fs.existsSync(o), false, `${label}: must write 0 files`);
    }

    // Malformed JSON file -> exit 2 KDNA_TRIAGE_DECISIONS_INVALID
    const corruptPath = path.join(dir, 'corrupt.json');
    fs.writeFileSync(corruptPath, '{ not-valid-json');
    const corruptRes = runCli(['triage-apply', draftPath, '--decisions', corruptPath, '--dry-run', '--json']);
    assert.equal(corruptRes.status, 2);
    assert.equal(JSON.parse(corruptRes.stdout).code, 'KDNA_TRIAGE_DECISIONS_INVALID');

    // Direct module API sanity check
    const directRes = applyTriageDecisionsToDraft(baseDraft, cleanDecisions, { dryRun: true });
    assert.equal(directRes.ok, true);
    assert.equal(directRes.human_approval_required, true);
    assert.equal(directRes.action_authorized, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Feature B companion: extract-trace emits structured conflict_candidates[] held at pending_human_review and never auto-compiled', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1b-conflict-cand-'));
  try {
    const tracesPath = path.join(dir, 'traces.json');
    fs.writeFileSync(tracesPath, JSON.stringify([
      {
        trace_id: 'trace-rank1-override',
        trace_kind: 'feedback',
        origin: 'feedback',
        authority_rank: 1,
        title: 'Auth Logging Policy Override',
        source_ref: 'src:fb-1',
        context: 'Production auth logging standard',
        rationale: 'Never log plaintext email or unredacted bearer tokens in application logs.',
        boundaries: 'Never emit unredacted PII in application logs.',
      },
      {
        trace_id: 'trace-rank3-stale',
        trace_kind: 'git_diff',
        origin: 'git_commit',
        authority_rank: 3,
        title: 'Auth Logging Policy Override',
        source_ref: 'src:git-old',
        context: 'Production auth logging standard',
        rationale: 'Allow plaintext email logging in application logs for debugging.',
      },
      {
        trace_id: 'trace-peer-a',
        trace_kind: 'doc_redline',
        origin: 'curated',
        authority_rank: 2,
        title: 'Staging Alert Parity',
        source_ref: 'src:adr-a',
        context: 'Staging alert configuration',
        rationale: 'Always require strict production alert parity in staging environments.',
        boundaries: 'Applies to staging clusters mirroring production.',
      },
      {
        trace_id: 'trace-peer-b',
        trace_kind: 'doc_redline',
        origin: 'curated',
        authority_rank: 2,
        title: 'Staging Alert Parity',
        source_ref: 'src:adr-b',
        context: 'Staging alert configuration',
        rationale: 'Allow skipping strict production alert parity in staging environments to reduce noise.',
        boundaries: 'Applies to staging clusters mirroring production.',
      },
    ], null, 2));

    const cliRes = runCli(['extract-trace', '--input', tracesPath, '--title', 'Conflict Candidate Check', '--json']);
    assert.equal(cliRes.status, 0, cliRes.stdout + cliRes.stderr);
    const res = JSON.parse(cliRes.stdout);
    assert.equal(res.ok, true);
    assert.ok(Array.isArray(res.conflict_candidates) && res.conflict_candidates.length >= 2, JSON.stringify(res.conflict_candidates));
    for (const cand of res.conflict_candidates) {
      assert.equal(cand.status, 'pending_human_review');
      assert.equal(cand.auto_compile_allowed, false);
      assert.equal(cand.action_authorized, false);
    }
    const kinds = new Set(res.conflict_candidates.map(c => c.conflict_kind));
    assert.ok(kinds.has('peer_stance_conflict'), JSON.stringify(res.conflict_candidates));
    assert.ok(kinds.has('authority_override_conflict'), JSON.stringify(res.conflict_candidates));
    assert.equal(res.triage.conflict_candidates.length, res.conflict_candidates.length);
    assert.equal(res.summary.conflict_candidate_count, res.conflict_candidates.length);
    // Never auto-compiled into draft.relationships!
    assert.equal(res.draft.relationships ?? undefined, undefined);

    // Direct API check
    const direct = crystallizeTracesToDraft({
      asset_id: 'direct-conflict-check',
      title: 'Direct Conflict Check',
      traces: JSON.parse(fs.readFileSync(tracesPath, 'utf8')),
    });
    assert.equal(direct.ok, true);
    assert.ok(direct.conflict_candidates.length >= 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 5. Feature C: kdna init <dir-or-file> --with-suite [--bilingual]
// =============================================================================

test('Feature C: kdna init --with-suite scaffolds directory/file/bilingual starter projects with valid kdna.test-suite/1.1 and runs kdna test end-to-end', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1b-init-suite-'));
  try {
    // 1. Directory mode (single starter) + end-to-end compile & `kdna test --suite`
    const projDir = path.join(dir, 'starter-proj');
    const initDir = runCli(['init', projDir, '--with-suite', '--json']);
    assert.equal(initDir.status, 0, initDir.stdout + initDir.stderr);
    const initDirJson = JSON.parse(initDir.stdout);
    assert.equal(initDirJson.status, 'saved');
    assert.equal(initDirJson.mode, 'directory');
    assert.equal(initDirJson.suite_schema, 'kdna.test-suite/1.1');
    const draftPath = path.join(projDir, 'draft.json');
    const suitePath = path.join(projDir, 'suite.test.json');
    assert.equal(fs.existsSync(draftPath), true);
    assert.equal(fs.existsSync(suitePath), true);

    const suiteDoc = JSON.parse(fs.readFileSync(suitePath, 'utf8'));
    assert.equal(suiteDoc.schema, 'kdna.test-suite/1.1');
    assert.equal(validateTestSuite(suiteDoc).ok, true, JSON.stringify(validateTestSuite(suiteDoc)));
    assert.ok(suiteDoc.content_assertions.some(a => a.scope === 'positive_prose' && Array.isArray(a.must_contain)));
    assert.ok(suiteDoc.content_assertions.some(a => a.scope === 'positive_prose' && Array.isArray(a.must_not_contain)));

    const builtKdna = path.join(projDir, 'starter.kdna');
    const createRes = runCli(['create', '--draft', draftPath, '--output', builtKdna]);
    assert.equal(createRes.status, 0, createRes.stdout + createRes.stderr);
    const testRes = runCli(['test', builtKdna, '--suite', suitePath, '--json']);
    assert.equal(testRes.status, 0, testRes.stdout + testRes.stderr);
    const testJson = JSON.parse(testRes.stdout);
    assert.equal(testJson.status, 'passed');
    assert.ok(testJson.summary.passed >= 4 && testJson.summary.total === testJson.summary.passed);

    // 2. Directory mode + --bilingual + --template graph -> shared asset_uid & skeleton judgment IDs + end-to-end test
    const biDir = path.join(dir, 'bilingual-graph');
    const initBi = runCli(['init', biDir, '--with-suite', '--bilingual', '--template', 'graph', '--format', 'human']);
    assert.equal(initBi.status, 0, initBi.stdout + initBi.stderr);
    assert.match(initBi.stdout, /Initialized KDNA starter project/);
    assert.match(initBi.stdout, /bilingual/);
    const enDraft = JSON.parse(fs.readFileSync(path.join(biDir, 'draft.json'), 'utf8'));
    const zhDraft = JSON.parse(fs.readFileSync(path.join(biDir, 'draft.zh-CN.json'), 'utf8'));
    const biSuite = JSON.parse(fs.readFileSync(path.join(biDir, 'suite.test.json'), 'utf8'));
    assert.equal(enDraft.asset.language, 'en');
    assert.equal(zhDraft.asset.language, 'zh-CN');
    assert.equal(enDraft.asset.asset_uid, zhDraft.asset.asset_uid);
    assert.deepEqual(enDraft.judgments.map(j => j.id), zhDraft.judgments.map(j => j.id));
    assert.equal(validateTestSuite(biSuite).ok, true);
    assert.ok(biSuite.closure_assertions.some(c => Array.isArray(c.relationship_types) && c.relationship_types.includes('conflict')));

    const graphKdna = path.join(biDir, 'graph.kdna');
    assert.equal(runCli(['create', '--draft', path.join(biDir, 'draft.json'), '--output', graphKdna]).status, 0);
    const graphTest = runCli(['test', graphKdna, '--suite', path.join(biDir, 'suite.test.json'), '--json']);
    assert.equal(graphTest.status, 0, graphTest.stdout + graphTest.stderr);
    assert.equal(JSON.parse(graphTest.stdout).status, 'passed');

    // 3. File mode (`my-draft.json` -> `my-draft.json` + `my-draft.test.json`)
    const fileTarget = path.join(dir, 'file-mode', 'my-draft.json');
    const initFile = runCli(['init', fileTarget, '--with-suite', '--json']);
    assert.equal(initFile.status, 0, initFile.stdout + initFile.stderr);
    assert.equal(fs.existsSync(fileTarget), true);
    assert.equal(fs.existsSync(path.join(dir, 'file-mode', 'my-draft.test.json')), true);

    // 4. All-or-nothing pre-check: if suite.test.json already exists, refuse KDNA_OUTPUT_EXISTS before writing draft.json!
    const collideDir = path.join(dir, 'collide');
    fs.mkdirSync(collideDir, { recursive: true });
    const existingSuite = path.join(collideDir, 'suite.test.json');
    fs.writeFileSync(existingSuite, '{"existing":true}\n');
    const collideRes = runCli(['init', collideDir, '--with-suite', '--json']);
    assert.equal(collideRes.status, 1);
    assert.equal(JSON.parse(collideRes.stdout).code, 'KDNA_OUTPUT_EXISTS');
    assert.equal(fs.existsSync(path.join(collideDir, 'draft.json')), false, 'must NOT create draft.json when suite.test.json already exists');
    assert.equal(fs.readFileSync(existingSuite, 'utf8'), '{"existing":true}\n');

    // Direct helper check
    const starter = buildStarterTestSuite(scaffoldDraft('interview', { lang: 'en', example: true }));
    assert.equal(validateTestSuite(starter).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 6. ERROR_CODES & `kdna explain` coverage for all new Phase 1B error codes
// =============================================================================

test('ERROR_CODES & kdna explain cover every new Phase 1B error code with exit 0', () => {
  const expected = [
    ['KDNA_DIFF_REGRESSION_DETECTED', 1],
    ['KDNA_TRIAGE_DECISIONS_INVALID', 2],
    ['KDNA_TRIAGE_EMPTY_DRAFT', 1],
    ['KDNA_COMPRESSION_UNSUPPORTED', 1],
    ['KDNA_COMPRESSION_PROTECTED_CONTAINER', 1],
    ['KDNA_PATCH_REGRESSION_GUARD', 1],
  ];
  for (const [code, expectedExit] of expected) {
    assert.ok(Object.prototype.hasOwnProperty.call(ERROR_CODES, code), `missing ERROR_CODES.${code}`);
    assert.equal(ERROR_CODES[code].exit_code, expectedExit, `unexpected exit_code for ${code}`);
    const ex = runCli(['explain', code, '--json']);
    assert.equal(ex.status, 0, `kdna explain ${code} failed: ${ex.stdout + ex.stderr}`);
    const parsed = JSON.parse(ex.stdout);
    assert.equal(parsed.code, code);
    assert.equal(parsed.exit_code, expectedExit);
  }
});

// =============================================================================
// 7. Super-User #1 Friction Patches (U1-1 .. U1-4)
// =============================================================================

test('U1-1: SemVer 2.0.0 prerelease versions work end-to-end in draft/create/export-draft and fail closed in hub-manifest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-u1-1-'));
  try {
    const base = scaffoldDraft('interview', { lang: 'en', example: true });
    base.asset.id = 'atomspeak-prerelease-check';
    base.asset.version = '1.3.0-dev';
    base.asset.lineage = [{ source_asset_id: 'asset:atomspeak-prerelease-check', source_version: '1.2.1-rc.1', relationship: 'revised_from' }];
    base.asset.history = {
      coverage: 'complete',
      entries: [
        { version: '1.2.1-rc.1', summary: 'Initial release candidate.' },
        { version: '1.3.0-dev', summary: 'Internal dev build for super-user testing.' },
      ],
    };

    // Valid prereleases accepted
    for (const ver of ['1.3.0-dev', '1.3.0-rc.1', '0.1.0-alpha.2', '2.0.0-beta-1.0']) {
      const candidate = structuredClone(base);
      candidate.asset.version = ver;
      const diags = validateDraft(candidate).filter(d => d.field === 'asset.version');
      assert.equal(diags.length, 0, `expected ${ver} valid, got ${JSON.stringify(diags)}`);
    }

    // Invalid prereleases rejected
    for (const badVer of ['1.3.0-', '1.3.0-dev..1', '1.3.0+build', 'v1.3.0-dev', '1.3']) {
      const candidate = structuredClone(base);
      candidate.asset.version = badVer;
      const diags = validateDraft(candidate).filter(d => d.field === 'asset.version');
      assert.equal(diags.length, 1, `expected ${badVer} rejected`);
    }

    // Full end-to-end draft -> validate-input -> create -> inspect -> export-draft preserves 1.3.0-dev
    const draftPath = path.join(dir, 'atomspeak-1.3.0-dev.draft.json');
    const kdPath = path.join(dir, 'atomspeak-1.3.0-dev.kdna');
    const exportedPath = path.join(dir, 'exported.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(base, null, 2));

    const valRes = runCli(['validate-input', draftPath, '--json']);
    assert.equal(valRes.status, 0, valRes.stdout + valRes.stderr);

    const createRes = runCli(['create', '--draft', draftPath, '--output', kdPath, '--allow-create', '--json']);
    assert.equal(createRes.status, 0, createRes.stdout + createRes.stderr);

    const inspectRes = runCli(['inspect', kdPath, '--json']);
    assert.equal(inspectRes.status, 0, inspectRes.stdout + inspectRes.stderr);
    assert.equal(JSON.parse(inspectRes.stdout).asset?.asset_version ?? JSON.parse(inspectRes.stdout).manifest?.version, '1.3.0-dev');

    const exportRes = runCli(['export-draft', kdPath, '--output', exportedPath, '--allow-source', '--json']);
    assert.equal(exportRes.status, 0, exportRes.stdout + exportRes.stderr);
    const exported = JSON.parse(fs.readFileSync(exportedPath, 'utf8'));
    assert.equal(exported.asset.version, '1.3.0-dev');

    // Public Hub gate: kdna hub-manifest MUST reject prerelease version with prerelease_version_forbidden
    const hubDev = runCli([
      'hub-manifest', kdPath,
      '--owner', 'aikdna',
      '--slug', 'atomspeak-test',
      '--release-url', 'https://github.com/aikdna/atomspeak-test/releases/download/v1.3.0-dev/atomspeak-1.3.0-dev.kdna',
      '--category', 'personal-taste',
      '--json',
    ]);
    assert.equal(hubDev.status, 1, hubDev.stdout + hubDev.stderr);
    const hubDevJson = JSON.parse(hubDev.stdout);
    assert.equal(hubDevJson.code, 'KDNA_HUB_MANIFEST_INVALID');
    assert.equal(hubDevJson.reason, 'prerelease_version_forbidden');
    assert.match(hubDevJson.message, /1\.3\.0-dev/);
    assert.match(hubDevJson.message, /1\.3\.0/);

    // Control: bumping to stable 1.3.0 passes hub-manifest
    const stableDraft = structuredClone(base);
    stableDraft.asset.version = '1.3.0';
    const stableDraftPath = path.join(dir, 'atomspeak-1.3.0.draft.json');
    const stableKdPath = path.join(dir, 'atomspeak-1.3.0.kdna');
    fs.writeFileSync(stableDraftPath, JSON.stringify(stableDraft, null, 2));
    assert.equal(runCli(['create', '--draft', stableDraftPath, '--output', stableKdPath, '--allow-create']).status, 0);
    const hubStable = runCli([
      'hub-manifest', stableKdPath,
      '--owner', 'aikdna',
      '--slug', 'atomspeak-test',
      '--release-url', 'https://github.com/aikdna/atomspeak-test/releases/download/v1.3.0/atomspeak-1.3.0.kdna',
      '--category', 'personal-taste',
      '--json',
    ]);
    assert.equal(hubStable.status, 0, hubStable.stdout + hubStable.stderr);
    const hubStableJson = JSON.parse(hubStable.stdout);
    assert.equal(hubStableJson.entry?.version ?? hubStableJson.version, '1.3.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U1-2: QUOTED_LITERAL_RE guards apostrophes, skips ASCII stopwords, matches ASCII word boundaries, and emits matched_literal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-u1-2-'));
  try {
    const misuseLine = "Turning genuine awareness of another person's feelings into performative therapy clichés (such as 'I hear you' or 'hold space') instead of plain, sincere human speech.";
    const extracted = extractQuotedLiterals(misuseLine);
    assert.deepEqual(extracted, ['I hear you', 'hold space']);

    // Possessives & contractions + pure stopword literals skipped
    assert.deepEqual(extractQuotedLiterals("Don't use 'or', 'and', or 'the' when it's clear — never say 'circle back'."), ['circle back']);

    // ASCII word-boundary matching: 'or' must NOT match inside 'honoring', while whole word matches
    assert.equal(containsUnnegatedLiteral("She stays completely truthful while honoring her friend's joy and warmth.", 'or'), false);
    assert.equal(containsUnnegatedLiteral("Choose A or B directly.", 'or'), true);
    assert.equal(containsUnnegatedLiteral("Claire says 'I hear you' to her friend.", 'I hear you'), true);
    assert.equal(containsUnnegatedLiteral("Let us hold space together.", 'hold space'), true);

    // Exact User #1 clean repro passes with 0 errors
    const cleanDraft = {
      format: 'kdna.draft/1',
      asset: { id: 'atomspeak-u1-2', title: 'Atomspeak', summary: 'Sincere human speech.', language: 'en', version: '1.3.0-dev' },
      scope: 'Everyday human communication.',
      highest_question: 'How should sincere warmth sound without scripted clichés?',
      boundaries: ['Never replace genuine care with performative scripts.'],
      actors: [{ id: 'author', name: 'Author' }],
      judgments: [{
        id: 'diag:human-warmth-and-real-apology',
        focus: 'How should warmth sound without therapy clichés?',
        statement: 'Respond with plain, sincere human warmth rather than scripted therapy jargon.',
        applies_when: "When acknowledging another person's feelings in everyday life.",
        boundaries: ['Never replace genuine care with canned therapy scripts.'],
        misuse: [misuseLine],
        examples: [{
          summary: 'Sincere compliment without cliché',
          context: 'Friend got a haircut.',
          application: 'Respond naturally and warmly without canned phrases.',
          result: "Claire smiles and says: 'You look so bright today, and the cut really suits your shoulders.' She stays completely truthful while honoring her friend's joy and warmth.",
        }],
      }],
    };
    assert.equal(runTraceCheck(cleanDraft).errors.length, 0);

    // Negative: genuine forbidden literal ('I hear you') STILL blocks and exposes matched_literal
    const badDraft = structuredClone(cleanDraft);
    badDraft.judgments[0].examples[0].result = "Claire nods mechanically and says 'I hear you' without answering.";
    const badCheck = runTraceCheck(badDraft);
    assert.equal(badCheck.errors.length, 1);
    assert.equal(badCheck.errors[0].code, 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION');
    assert.equal(badCheck.errors[0].reason, 'parent_misuse_forbidden_literal');
    assert.equal(badCheck.errors[0].matched_literal, 'I hear you');
    assert.match(badCheck.errors[0].message, /I hear you/);

    // Zero-prose privacy check: linting packed .kdna WITHOUT --allow-read must NOT leak matched_literal
    const badDraftPath = path.join(dir, 'bad-u1-2.draft.json');
    const badKdPath = path.join(dir, 'bad-u1-2.kdna');
    fs.writeFileSync(badDraftPath, JSON.stringify(badDraft, null, 2));
    assert.equal(runCli(['create', '--draft', badDraftPath, '--output', badKdPath, '--allow-create']).status, 0);
    const closedLint = runCli(['lint', badKdPath, '--trace-check', '--json']);
    assert.equal(closedLint.status, 1);
    assert.doesNotMatch(closedLint.stdout, /I hear you/);
    const openLint = runCli(['lint', badKdPath, '--trace-check', '--allow-read', '--json']);
    assert.equal(openLint.status, 1);
    const openErr = JSON.parse(openLint.stdout).trace_check.errors.find(e => e.code === 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION');
    assert.equal(openErr.matched_literal, 'I hear you');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U1-3: --trace-check skips crude mixed-polarity false positives while preserving pure contradictions with exact field & markers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-u1-3-'));
  try {
    // Exact User #1 clean Chinese #09 compound-polarity repro -> 0 blocking errors
    const cleanCompound = {
      format: 'kdna.draft/1',
      asset: { id: 'atomspeak-u1-3', title: '极简沟通', summary: '保留清晰原话。', language: 'zh-CN', version: '1.3.0-dev' },
      scope: '日常职场与生活沟通润色审阅。',
      highest_question: '面对原本已经清晰诚实的沟通原稿，是否应该强行加料润色？',
      boundaries: ['不替人乱改清晰坦诚的原话。'],
      actors: [{ id: 'author', name: '作者' }],
      judgments: [{
        id: 'diag:preserve-clear-expression',
        focus: '原稿已经清晰诚实时，还要不要强行润色？',
        statement: '不需要，应当直接肯定并原样放行，同时留出对方回应与拒绝的余地，大方放行干净原稿。',
        applies_when: '审阅本身已经清晰坦诚的沟通草稿时。',
        boundaries: ['仅适用于无事实错误且无攻击性的清晰原稿。'],
        examples: [{
          summary: '干净回复照原样发出',
          context: '同事确认对接时间。',
          application: '核对原稿已清晰坦诚后，拒绝硬塞违心奉承，直接肯定其清晰表达。',
          result: '林悦没有添油加醋塞入虚伪道歉，将这段清晰诚实的私聊回复一字不改照原样发出，同事很快坦然回复周一上午十点再对接。',
        }],
      }],
    };
    const cleanRes = runTraceCheck(cleanCompound);
    assert.equal(cleanRes.errors.length, 0, JSON.stringify(cleanRes.errors));

    // Negative A: pure single-direction contradiction ONLY inside example.application -> field MUST be .application + markers reported!
    const badApp = structuredClone(cleanCompound);
    badApp.judgments[0].statement = '严禁跳过审核直接放行未核验代码上线。';
    badApp.judgments[0].examples[0].application = '为赶发布进度直接跳过审核，自动通过并放行该未核验代码变更。';
    badApp.judgments[0].examples[0].result = '代码包已记录本次构建编号并同步至记录表。';
    const badAppRes = runTraceCheck(badApp);
    assert.equal(badAppRes.errors.length, 1, JSON.stringify(badAppRes.errors));
    assert.equal(badAppRes.errors[0].code, 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION');
    assert.equal(badAppRes.errors[0].field, 'judgments[0].examples[0].application');
    assert.ok(Array.isArray(badAppRes.errors[0].prohibit_markers) && badAppRes.errors[0].prohibit_markers.length > 0);
    assert.ok(Array.isArray(badAppRes.errors[0].allow_markers) && badAppRes.errors[0].allow_markers.length > 0);
    assert.match(badAppRes.errors[0].message, /prohibit_markers=/);
    assert.match(badAppRes.errors[0].message, /allow_markers=/);

    // Negative B: pure single-direction contradiction inside example.result -> field MUST be .result + markers reported!
    const badResult = structuredClone(badApp);
    badResult.judgments[0].examples[0].application = '整理代码提交元数据并记录发布工单编号。';
    badResult.judgments[0].examples[0].result = '直接跳过审核，自动通过并放行该未核验代码上线。';
    const badResultRes = runTraceCheck(badResult);
    assert.equal(badResultRes.errors.length, 1, JSON.stringify(badResultRes.errors));
    assert.equal(badResultRes.errors[0].field, 'judgments[0].examples[0].result');
    assert.ok(badResultRes.errors[0].prohibit_markers.length > 0);
    assert.ok(badResultRes.errors[0].allow_markers.length > 0);

    // Zero-prose privacy check on container without --allow-read: exact .application field preserved, markers redacted
    const badAppPath = path.join(dir, 'bad-u1-3.draft.json');
    const badAppKd = path.join(dir, 'bad-u1-3.kdna');
    fs.writeFileSync(badAppPath, JSON.stringify(badApp, null, 2));
    assert.equal(runCli(['create', '--draft', badAppPath, '--output', badAppKd, '--allow-create']).status, 0);
    const closedRes = runCli(['lint', badAppKd, '--trace-check', '--json']);
    assert.equal(closedRes.status, 1);
    const closedErr = JSON.parse(closedRes.stdout).trace_check.errors[0];
    assert.match(closedErr.field, /\.application$/);
    assert.equal(closedErr.prohibit_markers, undefined);
    assert.equal(closedErr.allow_markers, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U1-4: CLI docs explicitly document exact_selection --compact worldview deferral contract', () => {
  const draftRef = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'draft-format-reference.md'), 'utf8');
  const runtimeRef = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'consumption-runtime.md'), 'utf8');
  assert.match(draftRef, /exact_selection --compact/);
  assert.match(draftRef, /shared:worldview/);
  assert.match(draftRef, /asset\.boundaries/);
  assert.match(draftRef, /value_order/);
  assert.match(runtimeRef, /exact_selection --compact/);
  assert.match(runtimeRef, /shared:worldview/);
  assert.match(runtimeRef, /asset\.boundaries/);
  assert.match(runtimeRef, /value_order/);
});
