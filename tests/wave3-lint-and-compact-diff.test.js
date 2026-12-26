'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'src', 'cli.js');

const {
  evaluateCraftChecks,
  runTraceCheck,
  isPlaceholderBoundaryText,
  isSubstantiveBoundaryText,
} = require('../src/lint-core.js');
const { compactDiffResult } = require('../src/diff.js');
const { run: runCliInProcess } = require('../src/public-cli.js');
const { Writable } = require('node:stream');

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

function makeDraft(overrides = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: overrides.assetId ?? 'wave3-lint-diff-test',
      asset_uid: overrides.assetUid ?? 'uid:wave3-lint-diff-test',
      type: 'domain',
      title: overrides.title ?? 'Wave 3 Lint and Compact Diff Test',
      summary: overrides.summary ?? 'Regression tests for Wave 3 lint blind spots and compact diff.',
      language: overrides.language ?? 'zh-CN',
      version: overrides.version ?? '1.0.0',
      ...(overrides.lineage ? { lineage: overrides.lineage } : {}),
    },
    scope: overrides.scope ?? '适用于软件工程与质量门禁测试场景。',
    actors: [{ id: 'author', name: 'Tester', kind: 'person' }],
    highest_question: overrides.highest_question ?? '如何在保证零误报的前提下收紧静态门禁？',
    boundaries: overrides.boundaries ?? ['仅用于本地自动化回归测试，不用于生产决策。'],
    judgments: overrides.judgments ?? [
      {
        id: 'j:baseline',
        focus: '发布前如何验证核心变更的真实性？',
        statement: '每次发布前都以当次实测输出核对核心变更并留存可复现记录。',
        applies_when: '准备提交版本候选前。',
        boundaries: ['仅适用于受控工程发布流程。'],
        method: { term: 'observation', summary: '基于真实构建与测试观察。' },
      },
    ],
    relationships: overrides.relationships ?? [],
  };
}

function packDraft(dir, name, draft) {
  const draftPath = path.join(dir, `${name}.draft.json`);
  const assetPath = path.join(dir, `${name}.kdna`);
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  const res = runCli(['create', '--draft', draftPath, '--output', assetPath, '--allow-create']);
  assert.equal(res.status, 0, `create failed for ${name}:\n${res.stdout}\n${res.stderr}`);
  return { draftPath, assetPath, createJson: JSON.parse(res.stdout) };
}

test('W3-2 Part 1: placeholder boundary helpers classify empty, placeholder, short (<6), and substantive text', () => {
  const placeholderCases = [
    '',
    '   ',
    '无',
    '无。',
    '暂无',
    '暂无。',
    '没有',
    '没有。',
    '不适用',
    '不适用。',
    '略',
    '略。',
    'none',
    'None.',
    'n/a',
    'N/A',
    'N/A.',
    'na',
    'NA.',
    'nil',
    'null',
    'tbd',
    'TBD.',
    'todo',
    'TODO: add limit later',
    '-',
    '---',
    '—',
    'abc',
    '12345',
    '仅限内测。',
  ];
  for (const text of placeholderCases) {
    assert.equal(isPlaceholderBoundaryText(text), true, `expected placeholder for ${JSON.stringify(text)}`);
    assert.equal(isSubstantiveBoundaryText(text), false, `expected non-substantive for ${JSON.stringify(text)}`);
  }

  assert.equal(isSubstantiveBoundaryText('[TODO] Fill in real production scope limit later.'), false);

  const substantiveCases = [
    '不得跳过校验。',
    '仅限内部预发环境。',
    '不适用于公开文档与营销文案。',
    'Applies only to staging environments.',
    'Only valid for internal preview builds.',
  ];
  for (const text of substantiveCases) {
    assert.equal(isPlaceholderBoundaryText(text), false, `expected non-placeholder for ${JSON.stringify(text)}`);
    assert.equal(isSubstantiveBoundaryText(text), true, `expected substantive for ${JSON.stringify(text)}`);
  }
});

test('W3-2 Part 1: placeholder/short boundaries cannot escape KDNA_LINT_UNBRAKED_PLATITUDE and emit hygiene warning on draft and .kdna', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w3-placeholder-boundaries-'));
  try {
    const draft = makeDraft({
      judgments: [
        {
          id: 'j:b-wu',
          focus: '如何保持代码结构清晰可读？',
          statement: '保持代码结构清晰、命名易读、层次整洁。',
          applies_when: '日常编写模块代码时。',
          boundaries: ['无'],
          method: { term: 'experience', summary: '日常工程习惯。' },
        },
        {
          id: 'j:b-na',
          focus: 'How should teams write clear design docs?',
          statement: 'Write clear, crisp, well-organized technical design documents.',
          applies_when: 'Drafting architecture notes.',
          boundaries: ['N/A'],
          method: { term: 'experience', summary: 'Team documentation habit.' },
        },
        {
          id: 'j:b-zanwu',
          focus: '团队协作中如何提升沟通效率？',
          statement: '积极沟通并及时同步任务进展以提升团队效率。',
          applies_when: '跨团队协作时。',
          boundaries: ['暂无'],
          method: { term: 'experience', summary: '协作实践。' },
        },
        {
          id: 'j:b-bushiyong',
          focus: '如何持续优化系统性能体验？',
          statement: '持续打磨性能并提升整体系统响应体验。',
          applies_when: '做日常性能迭代时。',
          boundaries: ['不适用'],
          method: { term: 'experience', summary: '迭代经验。' },
        },
        {
          id: 'j:b-short',
          focus: 'How should teams maintain service quality?',
          statement: 'Maintain high service quality and thoughtful craftsmanship across features.',
          applies_when: 'Delivering product work.',
          boundaries: ['abc'],
          method: { term: 'experience', summary: 'General quality goal.' },
        },
        {
          id: 'j:b-substantive',
          focus: '如何编写清晰可维护的接口注释？',
          statement: '为每个公开接口编写清晰准确的参数与行为说明。',
          applies_when: '新增公开接口时。',
          boundaries: ['仅适用于对外公开导出的稳定接口。'],
          method: { term: 'experience', summary: '接口文档实践。' },
        },
        {
          id: 'j:open-placeholder-bound',
          focus: '跨区容灾演练频率应如何确定？',
          statement: '跨区容灾演练的具体执行频率仍在讨论阶段。',
          applies_when: '制定年度容灾演练计划时。',
          answer_kind: 'other',
          answer_other: '目前正在对比季度演练与半年度演练的成本与稳定性收益。',
          boundaries: ['无。'],
          method: { term: 'other', summary: '待团队决议。' },
        },
      ],
    });

    const { draftPath, assetPath } = packDraft(dir, 'placeholder-bounds', draft);

    // Check draft via CLI --trace-check
    const draftLint = runCli(['lint', draftPath, '--trace-check']);
    assert.equal(draftLint.status, 0, draftLint.stdout + draftLint.stderr);
    const draftJson = JSON.parse(draftLint.stdout);
    const draftWarns = draftJson.trace_check.warnings;

    for (const jid of ['j:b-wu', 'j:b-na', 'j:b-zanwu', 'j:b-bushiyong', 'j:b-short']) {
      assert.ok(
        draftWarns.some(w => w.judgment_id === jid && w.code === 'KDNA_LINT_UNBRAKED_PLATITUDE'),
        `${jid} must trigger KDNA_LINT_UNBRAKED_PLATITUDE; got ${JSON.stringify(draftWarns)}`,
      );
      assert.ok(
        draftWarns.some(w => w.judgment_id === jid && w.code === 'KDNA_LINT_OPEN_QUESTION_HYGIENE' && w.reason === 'placeholder_boundary_in_settled_judgment'),
        `${jid} must trigger placeholder_boundary_in_settled_judgment warning; got ${JSON.stringify(draftWarns)}`,
      );
    }

    // Legitimate >= 6 meaningful char boundary passes with 0 warnings
    assert.equal(
      draftWarns.some(w => w.judgment_id === 'j:b-substantive'),
      false,
      `substantive boundary must produce 0 warnings; got ${JSON.stringify(draftWarns.filter(w => w.judgment_id === 'j:b-substantive'))}`,
    );

    // Open question with placeholder boundary still triggers open_question_missing_deferral_guard
    assert.ok(
      draftWarns.some(w => w.judgment_id === 'j:open-placeholder-bound' && w.reason === 'open_question_missing_deferral_guard'),
      'placeholder boundary must not satisfy open_question deferral guard',
    );

    // Check compiled .kdna with --allow-read (parity with draft)
    const openKdnaLint = runCli(['lint', assetPath, '--trace-check', '--allow-read']);
    assert.equal(openKdnaLint.status, 0, openKdnaLint.stdout + openKdnaLint.stderr);
    const openKdnaJson = JSON.parse(openKdnaLint.stdout);
    assert.equal(openKdnaJson.trace_check.warning_count, draftJson.trace_check.warning_count);

    // Check compiled .kdna WITHOUT --allow-read (redaction intact: zero IDs or prose leaked)
    const closedKdnaLint = runCli(['lint', assetPath, '--trace-check']);
    assert.equal(closedKdnaLint.status, 0, closedKdnaLint.stdout + closedKdnaLint.stderr);
    const closedKdnaJson = JSON.parse(closedKdnaLint.stdout);
    assert.equal(closedKdnaJson.read_disclosed, false);
    assert.equal(closedKdnaJson.trace_check.warning_count, draftJson.trace_check.warning_count);
    assert.ok(closedKdnaJson.trace_check.warnings.every(w => w.redacted === true && w.judgment_id === undefined));
    assert.doesNotMatch(closedKdnaLint.stdout, /j:b-wu|j:b-short|不适用/);

    // Direct runTraceCheck check on empty whitespace boundary entry in raw draft
    const rawEmptyBoundDraft = makeDraft({
      judgments: [{
        id: 'j:b-blank',
        focus: '如何保持代码可读？',
        statement: '保持模块命名清晰与结构整洁。',
        applies_when: '编码时。',
        boundaries: ['   '],
      }],
    });
    const rawTrace = runTraceCheck(rawEmptyBoundDraft);
    assert.ok(rawTrace.warnings.some(w => w.judgment_id === 'j:b-blank' && w.code === 'KDNA_LINT_UNBRAKED_PLATITUDE'));
    assert.ok(rawTrace.warnings.some(w => w.judgment_id === 'j:b-blank' && w.reason === 'placeholder_boundary_in_settled_judgment'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('W3-2 Part 2: CRAFT_CHECKED highest_question_form warns on declarative / non-trailing ? and passes single + 2-question compound forms', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w3-highest-question-'));
  try {
    // 1. Declarative highest_question (missing_question_mark) on both draft and compiled .kdna
    const declarativeDraft = makeDraft({
      highest_question: 'SECRET_DECLARATIVE_HQ_MARKER 本资产规定工程发布门禁与代码评审准则。',
    });
    const { draftPath: declDraftPath, assetPath: declAssetPath } = packDraft(dir, 'decl-hq', declarativeDraft);

    const declDraftLint = runCli(['lint', declDraftPath]);
    assert.equal(declDraftLint.status, 0, 'highest_question_form is warning-only by default');
    const declDraftJson = JSON.parse(declDraftLint.stdout);
    assert.equal(declDraftJson.tiers.CRAFT_CHECKED, 'passed');
    const declDraftHit = declDraftJson.craft_check.warnings.find(w => w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM');
    assert.ok(declDraftHit, `expected KDNA_CRAFT_HIGHEST_QUESTION_FORM on draft; got ${JSON.stringify(declDraftJson.craft_check)}`);
    assert.equal(declDraftHit.rule_id, 'highest_question_form');
    assert.equal(declDraftHit.severity, 'warning');
    assert.equal(declDraftHit.reason, 'missing_question_mark');
    assert.equal(declDraftHit.field, 'highest_question');

    // Compiled .kdna with --allow-read
    const declKdnaOpen = runCli(['lint', declAssetPath, '--allow-read']);
    assert.equal(declKdnaOpen.status, 0);
    const declKdnaOpenJson = JSON.parse(declKdnaOpen.stdout);
    const declKdnaHit = declKdnaOpenJson.craft_check.warnings.find(w => w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM');
    assert.ok(declKdnaHit, 'expected KDNA_CRAFT_HIGHEST_QUESTION_FORM on compiled .kdna');
    assert.equal(declKdnaHit.reason, 'missing_question_mark');
    assert.equal(declKdnaHit.field, '/payload/declarations/highest_question');

    // Compiled .kdna without --allow-read must redact prose
    const declKdnaClosed = runCli(['lint', declAssetPath]);
    assert.equal(declKdnaClosed.status, 0);
    assert.doesNotMatch(declKdnaClosed.stdout, /SECRET_DECLARATIVE_HQ_MARKER/);
    const declKdnaClosedJson = JSON.parse(declKdnaClosed.stdout);
    assert.ok(declKdnaClosedJson.craft_check.warnings.some(w => w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM' && w.reason === 'missing_question_mark'));

    // Fails when --fail-on advisory is requested
    const declFailAdv = runCli(['lint', declDraftPath, '--fail-on', 'advisory']);
    assert.equal(declFailAdv.status, 1);

    // 2. Mid-sentence question mark (question_mark_not_trailing) on both draft and compiled .kdna
    const midQDraft = makeDraft({
      language: 'en',
      highest_question: 'How should teams gate releases? Always require reproducible verification.',
      scope: 'Applies to software engineering releases.',
      boundaries: ['Only used for unit testing.'],
      judgments: [{
        id: 'j:en-ok',
        focus: 'When must release artifacts be verified?',
        statement: 'Always verify release artifacts with fresh test runs before publishing.',
        applies_when: 'Preparing a release candidate.',
        boundaries: ['Applies only to production releases.'],
        method: { term: 'observation', summary: 'Verified release pipeline.' },
      }],
    });
    const { draftPath: midQDraftPath, assetPath: midQAssetPath } = packDraft(dir, 'mid-q-hq', midQDraft);

    for (const targetArgs of [[midQDraftPath], [midQAssetPath, '--allow-read']]) {
      const res = runCli(['lint', ...targetArgs]);
      assert.equal(res.status, 0);
      const json = JSON.parse(res.stdout);
      const hit = json.craft_check.warnings.find(w => w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM');
      assert.ok(hit, `expected question_mark_not_trailing on ${targetArgs.join(' ')}`);
      assert.equal(hit.rule_id, 'highest_question_form');
      assert.equal(hit.severity, 'warning');
      assert.equal(hit.reason, 'question_mark_not_trailing');
    }

    // 3. Valid single-question highest_question -> 0 warnings
    const singleQDraft = makeDraft({
      highest_question: '如何在高压交付中守住最核心的工程底线？',
    });
    const { assetPath: singleQAssetPath } = packDraft(dir, 'single-q-hq', singleQDraft);
    assert.equal(
      evaluateCraftChecks(singleQDraft).warnings.filter(w => w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM').length,
      0,
    );
    const singleQLint = JSON.parse(runCli(['lint', singleQAssetPath, '--allow-read']).stdout);
    assert.equal(singleQLint.craft_check.warnings.filter(w => w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM').length, 0);

    // 4. Valid 2-question compound highest_question (anti-false-positive control matching Whitepaper 2.2.2 ZH)
    const compoundQDraft = makeDraft({
      highest_question: '当 Agent 的执行力趋近无限，为什么人的选择、品味与判断值得一份独立开放文件？个人与组织又需要怎样的创作、消费、安全与演进边界？',
    });
    const { assetPath: compoundQAssetPath } = packDraft(dir, 'compound-q-hq', compoundQDraft);
    const compoundDraftCheck = evaluateCraftChecks(compoundQDraft);
    assert.equal(compoundDraftCheck.error_count, 0, 'compound highest_question must never trigger single_question_only error');
    assert.equal(compoundDraftCheck.warnings.filter(w => w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM').length, 0);
    const compoundKdnaLint = runCli(['lint', compoundQAssetPath, '--allow-read']);
    assert.equal(compoundKdnaLint.status, 0);
    const compoundKdnaJson = JSON.parse(compoundKdnaLint.stdout);
    assert.equal(compoundKdnaJson.craft_check.error_count, 0);
    assert.equal(compoundKdnaJson.craft_check.warnings.filter(w => w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM').length, 0);

    // 5. kdna explain KDNA_CRAFT_HIGHEST_QUESTION_FORM exits 0 with clear explanation
    const exp = runCli(['explain', 'KDNA_CRAFT_HIGHEST_QUESTION_FORM']);
    assert.equal(exp.status, 0, exp.stdout + exp.stderr);
    const expJson = JSON.parse(exp.stdout);
    assert.equal(expJson.status, 'ok');
    assert.equal(expJson.code, 'KDNA_CRAFT_HIGHEST_QUESTION_FORM');
    assert.equal(expJson.category, 'craft');
    assert.equal(expJson.exit_code, 0);
    assert.match(expJson.summary, /highest_question/);
    assert.match(expJson.next, /\?/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('W3-2 Part 3: compactDiffResult unit semantics & safety fallback when all changed judgment fields are internal', () => {
  const syntheticDiff = {
    format: 'kdna.diff/1',
    left: { asset: { asset_id: 'a', asset_version: '1.0.0' }, tuple: null, digests: { A: 'sha256:1', C: null, E: null }, ir_digest: 'sha256:i1', judgment_count: 2 },
    right: { asset: { asset_id: 'a', asset_version: '1.1.0' }, tuple: null, digests: { A: 'sha256:2', C: null, E: null }, ir_digest: 'sha256:i2', judgment_count: 2 },
    identical: false,
    manifest: { changed: [{ field: 'asset.asset_version', left: '1.0.0', right: '1.1.0' }] },
    digests: { changed: [{ field: 'digests.A', left: 'sha256:1', right: 'sha256:2' }] },
    judgments: {
      added: [],
      removed: [],
      changed: [
        {
          id: 'j:mixed',
          fields: [
            { path: 'core_expression.statement', left: 'Old statement.', right: 'New statement.' },
            { path: 'result.value.value', left: 'Old statement.', right: 'New statement.' },
            { path: 'subject.statement', left: 'Old scope.', right: 'New scope.' },
            { path: 'result.contract_ref', left: 'c:1', right: 'c:2' },
            { path: 'focus', left: 'Old question?', right: 'New question?' },
          ],
        },
        {
          id: 'j:internal-only',
          fields: [
            { path: 'boundaries.value[0].id', left: 'b:1', right: 'b:2' },
            { path: 'result.contract_ref', left: 'c:1', right: 'c:2' },
          ],
        },
      ],
      unchanged_count: 0,
    },
    conditions: { added: [], removed: [], changed: [], unchanged_count: 0 },
    relations: { added: [], removed: [], changed: [], unchanged_count: 0 },
    internal_references: {
      added: [{ id: 'ref:a1', value: {} }, { id: 'ref:a2', value: {} }],
      removed: [{ id: 'ref:r1', value: {} }],
      changed: [{ id: 'ref:c1', fields: [{ path: 'role', left: 'a', right: 'b' }] }],
      unchanged_count: 5,
    },
    declarations: { added: [], removed: [], changed: [], unchanged_count: 0 },
    affected_by_change: [{ judgment_id: 'j:internal-only', focus: 'Q?', affected_by: [{ judgment_id: 'j:mixed', kind: 'support', direction: 'outgoing' }] }],
  };

  const beforeSnapshot = JSON.stringify(syntheticDiff);
  const compact = compactDiffResult(syntheticDiff);

  // Must not mutate input
  assert.equal(JSON.stringify(syntheticDiff), beforeSnapshot);
  assert.equal(compact.compact, true);
  assert.equal(Object.hasOwn(compact, 'internal_references'), false);
  assert.deepEqual(compact.omitted_internal_counts, {
    internal_references: 4, // 2 added + 1 removed + 1 changed
    internal_judgment_fields: 3, // result.value.value (deduped) + subject.statement + result.contract_ref on j:mixed; 0 on j:internal-only fallback
  });

  // j:mixed keeps only semantic fields; j:internal-only keeps its internal fields via safety fallback
  assert.deepEqual(compact.judgments.changed[0].fields.map(f => f.path), ['core_expression.statement', 'focus']);
  assert.deepEqual(compact.judgments.changed[1].fields.map(f => f.path), ['boundaries.value[0].id', 'result.contract_ref']);

  // Semantic fields preserved 100%
  for (const key of ['format', 'left', 'right', 'identical', 'manifest', 'digests', 'conditions', 'relations', 'declarations', 'affected_by_change']) {
    assert.deepEqual(compact[key], syntheticDiff[key], `semantic field ${key} must be preserved`);
  }
});

test('W3-2 Part 3: kdna diff --format json unchanged, --compact strips internal noise, and rejects all conflicting flags with exit 2', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w3-compact-diff-'));
  try {
    const v1Draft = makeDraft({
      version: '1.0.0',
      judgments: [
        {
          id: 'j:one',
          focus: '发布前何时需要重新运行校验？',
          statement: '每次修改构建产物后都必须重新运行完整校验流程。',
          applies_when: '提交版本前。',
          boundaries: ['仅适用于受控发布分支。'],
          method: { term: 'observation', summary: '基于构建校验观察。' },
        },
        {
          id: 'j:two',
          focus: '发现回退信号时是否应立即止损？',
          statement: '出现关键指标回退时立即停止放量并回滚至稳定版本。',
          applies_when: '灰度放量期间。',
          boundaries: ['紧急安全补丁除外。'],
          method: { term: 'experience', summary: '发布止损实践。' },
        },
      ],
      relationships: [
        { kind: 'support', from: 'j:one', to: 'j:two', statement: '校验结论支撑止损决策。' },
      ],
    });
    const v2Draft = makeDraft({
      version: '1.1.0',
      lineage: [{ source_asset_id: 'wave3-lint-diff-test', source_version: '1.0.0', relationship: 'revised_from' }],
      judgments: [
        {
          id: 'j:one',
          focus: '发布前何时必须重跑全量校验？',
          statement: '只要代码或配置发生变化就必须重新运行全量离线校验流程。',
          applies_when: '准备生成发布候选包前。',
          boundaries: ['仅适用于受控发布分支与主干。'],
          method: { term: 'observation', summary: '基于构建校验观察。' },
        },
        {
          id: 'j:two',
          focus: '发现回退信号时是否应立即止损？',
          statement: '出现关键指标回退时立即停止放量并回滚至稳定版本。',
          applies_when: '灰度放量期间。',
          boundaries: ['紧急安全补丁除外。'],
          method: { term: 'experience', summary: '发布止损实践。' },
        },
        {
          id: 'j:three',
          focus: '何时应补充双语结构一致性核验？',
          statement: '同时维护中英文版本时在每次发版前运行结构同构检查。',
          applies_when: '维护多语种资产时。',
          boundaries: ['单语种内部草稿不强制要求。'],
          method: { term: 'observation', summary: '双语发布实践。' },
        },
      ],
      relationships: [
        { kind: 'support', from: 'j:one', to: 'j:two', statement: '校验结论支撑止损决策。' },
        { kind: 'qualify', from: 'j:three', to: 'j:one', statement: '双语资产补充结构核验。' },
      ],
    });

    const { assetPath: leftPath } = packDraft(dir, 'v1', v1Draft);
    const { assetPath: rightPath } = packDraft(dir, 'v2', v2Draft);

    // 1. Default JSON output is 100% unchanged
    const rawRes = runCli(['diff', leftPath, rightPath, '--format', 'json']);
    assert.equal(rawRes.status, 0, rawRes.stdout + rawRes.stderr);
    const rawDefaultRes = runCli(['diff', leftPath, rightPath]);
    assert.equal(rawDefaultRes.status, 0);
    assert.equal(rawRes.stdout, rawDefaultRes.stdout, 'default piped diff must match --format json byte-for-byte');
    const rawJson = JSON.parse(rawRes.stdout);
    assert.equal(rawJson.format, 'kdna.diff/1');
    assert.equal(Object.hasOwn(rawJson, 'internal_references'), true);
    assert.equal(Object.hasOwn(rawJson, 'compact'), false);
    assert.equal(Object.hasOwn(rawJson, 'omitted_internal_counts'), false);

    // 2. --format json --compact strips internal_references & internal judgment fields
    const compactRes = runCli(['diff', leftPath, rightPath, '--format', 'json', '--compact']);
    assert.equal(compactRes.status, 0, compactRes.stdout + compactRes.stderr);
    const compactDefaultRes = runCli(['diff', leftPath, rightPath, '--compact']);
    assert.equal(compactDefaultRes.status, 0);
    assert.equal(compactRes.stdout, compactDefaultRes.stdout, '--compact without --format must match --format json --compact');

    const compactJson = JSON.parse(compactRes.stdout);
    assert.deepEqual(compactJson, compactDiffResult(rawJson));
    assert.equal(compactJson.compact, true);
    assert.equal(Object.hasOwn(compactJson, 'internal_references'), false);
    assert.ok(compactJson.omitted_internal_counts.internal_references > 0, 'expected omitted internal_references > 0');
    assert.ok(compactJson.omitted_internal_counts.internal_judgment_fields > 0, 'expected omitted internal_judgment_fields > 0');
    assert.ok(compactRes.stdout.length < rawRes.stdout.length, 'compact JSON must be smaller than full JSON');

    // Verify semantic fields match 100%
    for (const key of ['format', 'left', 'right', 'identical', 'manifest', 'digests', 'conditions', 'relations', 'declarations', 'affected_by_change']) {
      assert.deepEqual(compactJson[key], rawJson[key]);
    }
    assert.deepEqual(compactJson.judgments.added, rawJson.judgments.added);
    assert.deepEqual(compactJson.judgments.removed, rawJson.judgments.removed);
    assert.equal(compactJson.judgments.unchanged_count, rawJson.judgments.unchanged_count);
    const jOneCompact = compactJson.judgments.changed.find(c => c.id === 'j:one');
    assert.ok(jOneCompact);
    assert.equal(jOneCompact.fields.some(f => f.path === 'subject.statement' || f.path === 'result.value.value'), false);
    assert.ok(jOneCompact.fields.some(f => f.path === 'core_expression.statement'));

    // 3. Even when stdoutIsTTY=true, `kdna diff <left> <right> --compact` outputs compact JSON (not human text)
    let ttyOut = '';
    const ttyStream = new Writable({
      write(chunk, _enc, cb) { ttyOut += chunk.toString('utf8'); cb(); },
    });
    const ttyCode = await runCliInProcess(['diff', leftPath, rightPath, '--compact'], ttyStream, process.stdin, { isTTY: true });
    assert.equal(ttyCode, 0);
    assert.deepEqual(JSON.parse(ttyOut), compactJson);

    // 4. All mutually exclusive flag combinations return KDNA_ARGUMENT_CONFLICT with exit code 2
    const conflictCases = [
      ['diff', leftPath, rightPath, '--compact', '--verbose'],
      ['diff', leftPath, rightPath, '--compact', '--structural-parity'],
      ['diff', leftPath, rightPath, '--compact', '--format', 'human'],
      ['diff', '--compact', '--git-external-diff', 'asset.kdna', leftPath, '1111111', '100644', rightPath, '2222222', '100644'],
    ];
    for (const argv of conflictCases) {
      const res = runCli(argv);
      assert.equal(res.status, 2, `expected exit 2 for ${argv.join(' ')}, got ${res.status}: ${res.stdout}`);
      if (argv.includes('human')) {
        assert.match(res.stdout, /KDNA_ARGUMENT_CONFLICT/);
      } else {
        const errJson = JSON.parse(res.stdout);
        assert.equal(errJson.code, 'KDNA_ARGUMENT_CONFLICT', `expected KDNA_ARGUMENT_CONFLICT for ${argv.join(' ')}`);
      }
    }

    // 5. Help text documents --compact
    const helpRes = runCli(['diff', '--help']);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /--compact/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
