'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'src', 'cli.js');
const localContractPath = path.join(repoRoot, 'schema', 'quality-contract.json');
const siblingContractPath = path.resolve(repoRoot, '..', 'kdna', 'schema', 'quality-contract.json');

const { evaluateCraftChecks, QUALITY_CONTRACT, IMPLEMENTED_CRAFT_RULE_IDS } = require('../src/lint-core.js');
const { scaffoldDraft, weightedFocusUnits, countEnglishWords, evaluateFocusLength } = require('../src/draft.js');
const { compactReadResult, renderReadHuman, ERROR_CODES } = require('../src/human.js');

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeDraft(judgments, extra = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: 'craft-test',
      type: 'domain',
      title: extra.title ?? 'Craft Test',
      summary: extra.summary ?? 'Testing deterministic craft gates.',
      language: extra.language ?? 'zh-CN',
      version: '0.1.0',
    },
    scope: extra.scope ?? '测试边界与判断质量。',
    actors: [{ id: 'author', name: 'Tester', kind: 'person' }],
    highest_question: '在冲突面前如何守住核心原则？',
    boundaries: '仅用于单元测试场景。',
    judgments,
    relationships: extra.relationships ?? [],
  };
}

test('single-source quality-contract.json matches sibling open/kdna copy byte-for-byte when present', () => {
  const localBytes = fs.readFileSync(localContractPath);
  const parsed = JSON.parse(localBytes.toString('utf8'));
  assert.equal(parsed.schema, 'kdna.quality-contract/1');
  assert.equal(QUALITY_CONTRACT.schema, parsed.schema);
  assert.equal(parsed.focus_limits.zh.warning_above_units, 30);
  assert.equal(parsed.focus_limits.zh.error_above_units, 38);
  assert.equal(parsed.focus_limits.zh.max_chars, 64);
  assert.equal(parsed.focus_limits.en.warning_above_words, 18);
  assert.equal(parsed.focus_limits.en.error_above_words, 24);
  assert.equal(parsed.focus_limits.en.preferred_max_chars, 115);
  assert.equal(parsed.focus_limits.en.error_above_chars, 150);
  if (fs.existsSync(siblingContractPath)) {
    const siblingBytes = fs.readFileSync(siblingContractPath);
    assert.equal(sha256(localBytes), sha256(siblingBytes), 'embedded schema/quality-contract.json drifted from ../kdna/schema/quality-contract.json');
  }
});

test('weightedFocusUnits excludes Chinese/English punctuation and whitespace', () => {
  assert.equal(weightedFocusUnits('「极简沟通」究竟是什么？'), 9);
  assert.equal(weightedFocusUnits('为什么 AI 时代仍需修炼沟通？'), 12);
  assert.equal(countEnglishWords('When AI drafts replies, why practice firsthand?'), 7);
  const okZh = evaluateFocusLength('「极简沟通」在高压谈话中究竟要帮人减掉什么？', ['zh-CN']);
  assert.equal(okZh.level, 'ok');
  const warnZh = evaluateFocusLength('为什么极简沟通以「选择」为核心，而重获选择仍不等于解决了现实沟通问题？', ['zh-CN']);
  assert.equal(warnZh.level, 'warning');
  const errZh = evaluateFocusLength('当一个 PR 并非十全十美还能挑出重构空间时审查者应当要求改到完美才放行还是只要整体有净提升就批准？', ['zh-CN']);
  assert.equal(errZh.level, 'error');
});

test('CRAFT_CHECKED enforces all 8 deterministic rules with anti-false-positive controls', () => {
  // 1. single_question_only
  const sq = evaluateCraftChecks(makeDraft([
    { id: 'j:none', focus: 'Using authentic screenshots versus mockups', statement: 'Prefer authentic shots.', applies_when: 'Review.' },
    { id: 'j:multi', focus: '先看什么？再看什么？', statement: '先看真实矛盾。', applies_when: '审稿时。' },
  ], { language: 'en' }));
  assert.equal(sq.errors.filter(e => e.rule_id === 'single_question_only').length, 2);

  // 2. no_imperative_question (catches imperatives, passes genuine questions including 哪三类 / 哪五条 / 哪三道 / 哪四把)
  const imp = evaluateCraftChecks(makeDraft([
    { id: 'j:en-imp', focus: 'Require fresh evidence before claiming fixed?', statement: 'Require fresh evidence.', applies_when: 'Release.' },
    { id: 'j:zh-imp', focus: '修缺陷前须先写能稳定复现失败的用例？', statement: '先写复现用例。', applies_when: '修 bug 时。' },
    { id: 'j:zh-ok1', focus: '一个开放生态需要哪五类角色？', statement: '需要五类角色。', applies_when: '生态设计时。' },
    { id: 'j:zh-ok2', focus: '应遵守哪五条原则？', statement: '遵守五条原则。', applies_when: '协作时。' },
    { id: 'j:zh-ok3', focus: '执行 DROP、TRUNCATE 或无条件 DELETE 前必须守住哪三道硬门槛？', statement: '守住备份、演练与审批三道硬门槛。', applies_when: '数据库变更时。' },
    { id: 'j:zh-ok4', focus: '依据哪四把尺子判断一份设计是否合格？', statement: '按四把尺子核对。', applies_when: '设计评审时。' },
    { id: 'j:en-ok', focus: 'When a draft is already candid, does it still need smoothing?', statement: 'No—stop polishing.', applies_when: 'Review.' },
  ]));
  const impHits = imp.errors.filter(e => e.rule_id === 'no_imperative_question');
  assert.deepEqual(impHits.map(e => e.judgment_id).sort(), ['j:en-imp', 'j:zh-imp']);

  // 4. no_strawman_binary (catches caricatures, preserves real tradeoffs)
  const st = evaluateCraftChecks(makeDraft([
    { id: 'j:bad1', focus: '为审核员铺平试跑路径，还是让审核员卡在空白首屏？', statement: '铺平路径。', applies_when: '提审时。' },
    { id: 'j:bad2', focus: '发布前先做验证，还是出了事再临场想办法？', statement: '先做验证。', applies_when: '发布时。' },
    { id: 'j:good1', focus: '开头先给结论，还是先呈现处境？', statement: '视读者而定。', applies_when: '写作时。' },
    { id: 'j:good2', focus: '先安抚情绪，还是先给核心价值？', statement: '看阻力在哪一维。', applies_when: '沟通僵局时。' },
  ]));
  assert.deepEqual(st.errors.filter(e => e.rule_id === 'no_strawman_binary').map(e => e.judgment_id).sort(), ['j:bad1', 'j:bad2']);

  // 5. no_repeated_substring_or_typo (catches 时时，, 与与, & repeated phrases; spares compound word boundaries)
  const rep = evaluateCraftChecks(makeDraft([
    {
      id: 'j:typo',
      focus: '遇到紧急故障该如何处置？',
      statement: '必须立即止血，以施压为目的的选项不应采用；我们要时时刻刻、从从容容、口口相传并两两核对长文文档与正文文字，数据库查询超时时静默返回也不行，而非非沟通现实限制。',
      applies_when: '持续数据损坏时时，改用替代边界：先隔离风险。',
      boundaries: '抓住最触动自己的一问抓住最触动自己的一问切入现场。',
      reasons: ['理清设计动机与与科学常识之间的差别。'],
    },
  ]));
  const repErrs = rep.errors.filter(e => e.rule_id === 'no_repeated_substring_or_typo');
  assert.equal(repErrs.length, 3, JSON.stringify(repErrs));
  assert.deepEqual(repErrs.map(e => e.reason).sort(), ['duplicate_char_typo', 'duplicate_char_typo', 'repeated_phrase']);

  // Positive control: zero false positives on legitimate Chinese compound boundaries
  const cleanCompounds = evaluateCraftChecks(makeDraft([
    {
      id: 'j:clean-compounds',
      focus: '长文文档与正文文字该如何校验？',
      statement: '数据库查询超时时静默返回空数组会掩盖故障，而非非沟通现实限制。',
      applies_when: '核对明文文件、实时时间与从从容容应对场景时。',
    },
  ]));
  assert.equal(cleanCompounds.errors.filter(e => e.rule_id === 'no_repeated_substring_or_typo').length, 0, JSON.stringify(cleanCompounds.errors));

  // Verify max_chars=64 allows ASCII technical identifiers within <=38 weighted units
  const techZh = evaluateFocusLength('隐私营养标签、PrivacyInfo.xcprivacy 与 Local-First 口径如何与真实抓包对齐？', ['zh-CN']);
  assert.equal(techZh.level, 'ok', JSON.stringify(techZh));

  // 6. qa_polarity_consistency (blocks bare binary on open question, allows yes/no answer)
  const pol = evaluateCraftChecks(makeDraft([
    { id: 'j:bad-zh', focus: '为什么应该拆分长函？', statement: '不是。应该按职责拆。', applies_when: '重构时。' },
    { id: 'j:bad-en', focus: 'How should retries be capped?', statement: 'No. Cap at three.', applies_when: 'Queue.' },
    { id: 'j:ok-yn-zh', focus: '就算完成真正的沟通了吗？', statement: '不算——还要看对方体验。', applies_when: '复盘时。' },
    { id: 'j:ok-yn-en', focus: 'Does good intent alone complete communication?', statement: 'No—check the outcome too.', applies_when: 'Review.' },
  ]));
  assert.deepEqual(pol.errors.filter(e => e.rule_id === 'qa_polarity_consistency').map(e => e.judgment_id).sort(), ['j:bad-en', 'j:bad-zh']);

  // 7. register_purity (warning only)
  const reg = evaluateCraftChecks(makeDraft([
    { id: 'diag:snf-check', focus: '如何保持自然沟通？', statement: '说明性情境：当用户生气时保持冷静并倾听用户。', applies_when: '沟通时。' },
  ], { title: '极简沟通指南', summary: '日常人际沟通与关系边界。', scope: '个人日常沟通场景。' }));
  assert.equal(reg.error_count, 0);
  const regReasons = new Set(reg.warnings.filter(w => w.rule_id === 'register_purity').map(w => w.reason));
  assert.ok(regReasons.has('internal_eval_id_token'));
  assert.ok(regReasons.has('boilerplate_template_prefix'));
  assert.ok(regReasons.has('domain_register_jargon_yonghu'));

  // 8. no_near_duplicate_focus (warning only)
  const dup = evaluateCraftChecks(makeDraft([
    { id: 'j:a', focus: '在高压冲突现场怎样优先照顾对方情绪并恢复沟通？', statement: '先稳住情绪。', applies_when: '冲突时。' },
    { id: 'j:b', focus: '在高压冲突现场怎样优先照顾对方情绪并恢复对话？', statement: '先听清诉求。', applies_when: '僵局时。' },
  ]));
  assert.equal(dup.error_count, 0);
  assert.ok(dup.warnings.some(w => w.rule_id === 'no_near_duplicate_focus'));
});

test('all kdna init --example drafts pass CRAFT_CHECKED lint with 0 error and 0 warning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-init-craft-'));
  try {
    const combos = [
      ...['minimal', 'interview', 'works', 'research'].flatMap(mode => ['en', 'zh'].map(lang => ({ mode, template: 'single', lang }))),
      ...['en', 'zh'].map(lang => ({ mode: 'minimal', template: 'graph', lang })),
    ];
    for (const c of combos) {
      const draft = scaffoldDraft(c.mode, { template: c.template, lang: c.lang, example: true });
      const file = path.join(dir, `${c.mode}-${c.template}-${c.lang}.json`);
      fs.writeFileSync(file, JSON.stringify(draft, null, 2));
      const res = runCli(['lint', file]);
      assert.equal(res.status, 0, `${file} failed lint:\n${res.stdout}\n${res.stderr}`);
      const rep = JSON.parse(res.stdout);
      assert.equal(rep.tiers.FORMAT_VALID, true);
      assert.equal(rep.tiers.CRAFT_CHECKED, 'passed');
      assert.equal(rep.tiers.HUMAN_APPROVED, 'not_evaluated');
      assert.equal(rep.craft_check.error_count, 0, `${file}: ${JSON.stringify(rep.craft_check.errors)}`);
      assert.equal(rep.craft_check.warning_count, 0, `${file}: ${JSON.stringify(rep.craft_check.warnings)}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna lint supports --format-only and protects .kdna prose when --allow-read is omitted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-lint-privacy-'));
  try {
    const badDraft = makeDraft([{
      id: 'j:bad',
      focus: 'Require secret-token-marker before shipping?',
      statement: 'Never leak secret-token-marker.',
      applies_when: 'Always.',
    }], { language: 'en' });
    const draftPath = path.join(dir, 'bad.draft.json');
    const kdnaPath = path.join(dir, 'bad.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(badDraft, null, 2));
    const created = runCli(['create', '--draft', draftPath, '--output', kdnaPath, '--allow-create']);
    assert.equal(created.status, 0, created.stdout + created.stderr);
    const createdJson = JSON.parse(created.stdout);
    assert.equal(createdJson.tiers.CRAFT_CHECKED, 'failed');
    assert.equal(createdJson.craft_check.error_count, 1);

    // Default lint blocks with exit 1 and hides prose when --allow-read is omitted
    const blocked = runCli(['lint', kdnaPath]);
    assert.equal(blocked.status, 1);
    assert.doesNotMatch(blocked.stdout, /secret-token-marker/);
    const blockedJson = JSON.parse(blocked.stdout);
    assert.equal(blockedJson.tiers.CRAFT_CHECKED, 'failed');
    assert.equal(blockedJson.read_disclosed, false);

    // Explicit --format-only skips CRAFT_CHECKED and exits 0
    const fmtOnly = runCli(['lint', kdnaPath, '--format-only']);
    assert.equal(fmtOnly.status, 0, fmtOnly.stdout + fmtOnly.stderr);
    const fmtJson = JSON.parse(fmtOnly.stdout);
    assert.equal(fmtJson.tiers.FORMAT_VALID, true);
    assert.equal(fmtJson.tiers.CRAFT_CHECKED, 'skipped');
    assert.equal(fmtJson.tiers.HUMAN_APPROVED, 'not_evaluated');

    // validate explicitly labels FORMAT_VALID only
    const valHuman = runCli(['validate', kdnaPath, '--format', 'human']);
    assert.equal(valHuman.status, 0);
    assert.match(valHuman.stdout, /Tier: FORMAT_VALID/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('compactReadResult and renderReadHuman preserve catalog routing hints and stay backward compatible', () => {
  // Legacy bare catalog stays unchanged
  const legacyEnv = {
    view_contract: 'kdna.read.model-view/0.2.0',
    view: 'body',
    status: 'catalog_only',
    request_id: 'cli:legacy',
    snapshot_id: 'snap:1',
    asset: { asset_id: 'asset:test', asset_version: '1.0.0', judgment_count: 1 },
    content: { catalog: [{ judgment_id: 'j:one', focus: 'What matters?' }] },
  };
  const legacyCompact = compactReadResult(legacyEnv);
  assert.deepEqual(legacyCompact.catalog, [{ judgment_id: 'j:one', focus: 'What matters?' }]);
  assert.equal(legacyCompact.catalog_routing_summary, undefined);

  // Enriched catalog preserves when, section, sparse brake flags, and summary header
  const enrichedEnv = {
    ...legacyEnv,
    content: {
      catalog: [
        { judgment_id: 'j:a', focus: 'First question?', when: 'When reviewing PRs…', has_conflict: true, has_exception: true },
        { judgment_id: 'j:b', focus: 'Second question?', when: 'When shipping hotfix…', has_qualify: true },
      ],
      catalog_routing_summary: { all_have_boundary: true, counts: { conflict: 1, qualify: 1, exception: 1, boundary: 2 } },
    },
  };
  const enrichedCompact = compactReadResult(enrichedEnv);
  assert.equal(enrichedCompact.catalog[0].when, 'When reviewing PRs…');
  assert.equal(enrichedCompact.catalog[0].has_conflict, true);
  assert.equal(enrichedCompact.catalog[0].has_exception, true);
  assert.equal(enrichedCompact.catalog[1].has_qualify, true);
  assert.equal(enrichedCompact.catalog_routing_summary.all_have_boundary, true);

  const rendered = renderReadHuman(enrichedCompact, { noWrap: true });
  assert.match(rendered, /Routing: all judgments declare boundaries; conflict=1, qualify=1, exception=1/);
  assert.match(rendered, /\[when: When reviewing PRs…\]/);
  assert.match(rendered, /\[conflict\] \[exception\]/);
  assert.match(rendered, /\[qualify\]/);
  assert.doesNotMatch(rendered, /\[boundary\]/, 'per-row [boundary] omitted when all_have_boundary=true');
});

test('Phase 1A Spec 1.2: quality-contract 1.1.0 aligns 9 craft rules with IMPLEMENTED_CRAFT_RULE_IDS and ERROR_CODES/kdna explain', () => {
  assert.equal(QUALITY_CONTRACT.version, '1.1.0');
  assert.equal(QUALITY_CONTRACT.catalog_routing.when_truncated_trigger_warn, true);
  assert.equal(QUALITY_CONTRACT.catalog_routing.when_duplicate_prefix_min_units, 6);

  const contractRuleIds = QUALITY_CONTRACT.craft_rules.map(r => r.id);
  assert.equal(contractRuleIds.length, 9);
  assert.equal(IMPLEMENTED_CRAFT_RULE_IDS.length, 9);
  assert.equal(new Set(contractRuleIds).size, 9, 'contract craft_rules must have unique ids');
  assert.equal(new Set(IMPLEMENTED_CRAFT_RULE_IDS).size, 9, 'IMPLEMENTED_CRAFT_RULE_IDS must have unique ids');
  assert.deepEqual([...contractRuleIds].sort(), [...IMPLEMENTED_CRAFT_RULE_IDS].sort());
  assert.ok(contractRuleIds.includes('highest_question_form'));

  // Verify the 9th rule (highest_question_form) actually fires as warning when highest_question lacks ?/？
  const hqCheck = evaluateCraftChecks({
    ...makeDraft([
      { id: 'j:ok', focus: '在冲突面前如何守住核心原则？', statement: '先守住核心原则。', applies_when: '发生冲突时。' },
    ]),
    highest_question: '这是一句陈述句而不是提问。',
  });
  assert.equal(hqCheck.error_count, 0);
  assert.ok(
    hqCheck.warnings.some(w => w.rule_id === 'highest_question_form' && w.code === 'KDNA_CRAFT_HIGHEST_QUESTION_FORM'),
    `expected highest_question_form warning: ${JSON.stringify(hqCheck.warnings)}`,
  );

  // Every craft rule in quality-contract.json must exist in ERROR_CODES and pass `kdna explain`
  for (const rule of QUALITY_CONTRACT.craft_rules) {
    const code = `KDNA_CRAFT_${rule.id.toUpperCase()}`;
    assert.ok(
      Object.prototype.hasOwnProperty.call(ERROR_CODES, code),
      `missing ERROR_CODES entry for craft rule "${rule.id}" (${code})`,
    );
    const exp = runCli(['explain', code]);
    assert.equal(exp.status, 0, `kdna explain ${code} failed:\n${exp.stdout}\n${exp.stderr}`);
    assert.match(exp.stdout, new RegExp(code));
  }

  // All 9 new Phase 1A error codes must exist in ERROR_CODES and exit 0 via `kdna explain`
  const phase1aErrorCodes = [
    'KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER',
    'KDNA_CRAFT_WHEN_DUPLICATE_PREFIX',
    'KDNA_REVIEW_DIFF_JUDGMENT_COUNT_SHRUNK',
    'KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED',
    'KDNA_REVIEW_DIFF_BOUNDARY_DROPPED',
    'KDNA_REVIEW_DIFF_BODY_SHRUNK',
    'KDNA_REVIEW_DIFF_CATALOG_BUDGET_REGRESSED',
    'KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH',
    'KDNA_PATCH_REGRESSION_GUARD',
  ];
  assert.equal(phase1aErrorCodes.length, 9);
  for (const code of phase1aErrorCodes) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(ERROR_CODES, code),
      `missing Phase 1A ERROR_CODES entry: ${code}`,
    );
    const exp = runCli(['explain', code]);
    assert.equal(exp.status, 0, `kdna explain ${code} failed:\n${exp.stdout}\n${exp.stderr}`);
    assert.match(exp.stdout, new RegExp(code));
  }
});

test('0.49.1 craft precision: quoted 的的不休 pun, natural Chinese 核实, and quoted negated 严禁/用户 avoid false positives while preserving real violations', () => {
  const { catalogWhenWeightedUnits, clipWhenCueForTierB, CATALOG_WHEN_CJK_WEIGHT } = require('../src/lint-core.js');

  // 1. Quoted literary pun / metalinguistic citation skips duplicate_char_typo; unquoted typos & long quoted typos STILL caught
  const punClean = evaluateCraftChecks(makeDraft([
    {
      id: 'j:pun-clean',
      focus: '如何去掉译文腔并让句式顺回地道母语？',
      statement: '拆掉“的的不休”与同义词轮换，顺回地道母语；修订说明中也可提及“消除双问与‘的的’”。',
      applies_when: '润色中文译文腔稿件时。',
    },
  ], { title: '活人感写作系统', summary: '日常中文写作与表达品味。', scope: '个人随笔与非虚构写作。' }));
  assert.equal(
    punClean.errors.filter(e => e.rule_id === 'no_repeated_substring_or_typo').length,
    0,
    JSON.stringify(punClean.errors),
  );

  const realTypoCaught = evaluateCraftChecks(makeDraft([
    {
      id: 'j:real-typo',
      focus: '修改草稿时为什么还要逐句通读一遍？',
      statement: '他说：“这是一段超过十二个字符的长引用里面出现了真实的重复打字错误时时，应当继续被拦下。”',
      applies_when: '整理文稿的的最终定稿阶段。',
    },
  ]));
  const realTypoErrs = realTypoCaught.errors.filter(e => e.rule_id === 'no_repeated_substring_or_typo');
  assert.equal(realTypoErrs.length, 2, JSON.stringify(realTypoErrs));

  // 2. Interpersonal negative controls (MUST NOT warn): natural Chinese 核实 + quoted negated 严禁/用户
  const interpersonalClean = evaluateCraftChecks(makeDraft([
    {
      id: 'j:interpersonal-natural',
      focus: '在陌生对话中不确定对方身份或事实时该如何把握分寸？',
      statement: '单凭对话无法核实身份，也不把未经核实的猜测当成定论；用一两个具体可核实的问题先确认客观事实。',
      applies_when: '面对线索不足、尚需核实客观事实的沟通场景时。',
      boundaries: '真实对话中不要动辄把身边亲友称为「用户」或甩出「严禁」之类的冷硬官话。',
      reasons: ['把实验室安全规程里的“严禁湿手触碰开关”直接搬进亲友闲聊会破坏关系温度。'],
    },
  ], { title: '日常沟通指南', summary: '日常人际沟通与关系边界。', scope: '日常人际沟通场景。' }));
  assert.equal(interpersonalClean.error_count, 0, JSON.stringify(interpersonalClean.errors));
  const cleanRegReasons = new Set(interpersonalClean.warnings.filter(w => w.rule_id === 'register_purity').map(w => w.reason));
  assert.equal(cleanRegReasons.has('domain_register_jargon_heshi'), false, JSON.stringify(interpersonalClean.warnings));
  assert.equal(cleanRegReasons.has('domain_register_jargon_yanjin'), false, JSON.stringify(interpersonalClean.warnings));
  assert.equal(cleanRegReasons.has('domain_register_jargon_yonghu'), false, JSON.stringify(interpersonalClean.warnings));

  // 3. Positive controls (MUST STILL warn): bureaucratic 核实工单/核实所有细节 + unquoted prescriptive 严禁 + unquoted 用户
  const positiveViolations = evaluateCraftChecks(makeDraft([
    {
      id: 'j:bureaucratic-bad',
      focus: '朋友倾诉压力时应该怎么回应？',
      statement: '严禁立刻讲道理，也不要急着核实所有细节；更不要像客服那样请先核实工单与客户信息，核实无误后再回复。',
      applies_when: '面对情绪激动的用户并准备安抚用户时。',
    },
  ], { title: '极简沟通指南', summary: '日常人际沟通与关系边界。', scope: '日常人际沟通场景。' }));
  const posRegReasons = new Set(positiveViolations.warnings.filter(w => w.rule_id === 'register_purity').map(w => w.reason));
  assert.ok(posRegReasons.has('domain_register_jargon_yanjin'), JSON.stringify(positiveViolations.warnings));
  assert.ok(posRegReasons.has('domain_register_jargon_heshi'), JSON.stringify(positiveViolations.warnings));
  assert.ok(posRegReasons.has('domain_register_jargon_yonghu'), JSON.stringify(positiveViolations.warnings));

  // 4. CJK 0.5 weighted `when` parity: <=24 CJK chars stay intact; >24 CJK chars truncate cleanly
  assert.equal(CATALOG_WHEN_CJK_WEIGHT, 0.5);
  assert.equal(catalogWhenWeightedUnits('高压交谈现场需要收束杂乱思绪、事前准备时使用。'), 10.5);
  assert.equal(
    clipWhenCueForTierB('高压交谈现场需要收束杂乱思绪、事前准备时使用。'),
    '高压交谈现场需要收束杂乱思绪、事前准备时使用。',
  );
  const longZh = clipWhenCueForTierB('回应“只有顶尖专家、权威或学者才配拥有判断文件”的精英化误区。');
  assert.ok(longZh.endsWith('…'));
  assert.ok(!longZh.endsWith('或”…') && !longZh.endsWith('或…'));
  assert.equal([...longZh].filter(c => c === '“').length, [...longZh].filter(c => c === '”').length);
});
