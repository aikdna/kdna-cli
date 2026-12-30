'use strict';
/*
 * Friendly 0.6.0 authoring: a small human/Agent-friendly draft that compiles
 * into the full authored input `kdna create` accepts.
 *
 * Draft format (marker `kdna.draft/1`):
 *   {
 *     format: 'kdna.draft/1',
 *     asset: { id, type?, title, summary, language, version, description?, keywords?, license? },
 *     scope: 'one sentence: what this asset covers and what it does not',
 *     actors: [{ id, name, kind? }],        // kind defaults to 'person'
 *     creator?: 'author' | { id?, name, kind?, statement? },
 *     highest_question: 'the question the whole asset answers',
 *     boundaries: 'asset-level limits' | null,
 *     exceptions?: [{ when, statement?, then?: 'waive'|'replace_boundary', replace_boundary? }],
 *     misuse?: string[],
 *     worldview?: string[],
 *     value_order?: string[],
 *     sources?: [{ id, name?, title?, identity, version?, uri? }],
 *     sections?: [{ id?, number?, title, range?, judgments: string[] }],
 *     relationships?: [{ id?, kind: 'support'|'qualify'|'conflict'|'complement', from, to, statement }],
 *     judgments: [{
 *       id,                                 // e.g. 'update:order'
 *       focus,                              // short title of the judgment
 *       form?: 'conclusion' | 'rule',       // defaults to 'conclusion'
 *       statement,                          // authored conclusion or rule summary
 *       formation_rule?: string | { statement, conditions?: string[] }, // required when form === 'rule'
 *       applies_when,                       // judgment scope sentence
 *       boundaries?: string,                // judgment-level limits
 *       exceptions?: [{ when, statement?, then?: 'waive'|'replace_boundary', replace_boundary? }],
 *       misuse?: string[],
 *       method?: 'feeling' | 'other' | { term, roles: { '<role-or-en-alias>': 'text' }, other? },
 *       answer_kind?: 'preference' | ... | 'other',
 *       answer_other?: string | { name, definition, exclusion_reason }, // required when answer_kind === 'other'
 *       reasons?: string[],
 *       source_refs?: string[],
 *       example?: { summary, context, input?, application, result },
 *       examples?: [{ summary, context, input?, application, result }]
 *     }],                                   // at least one
 *     timestamp?: ISO-8601 'Z' string       // created_at/updated_at; default: now
 *   }
 */
const randomUUID = () => globalThis.crypto.randomUUID();
const utf8Encoder = new TextEncoder();

const FORMAT = 'kdna.draft/1';
const MIN_LOADER_VERSION_FLOOR = '0.37.11';
const SLUG = /^[a-z0-9][a-z0-9._-]*$/;
const SEMVER_PRERELEASE_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const QUALITY_CONTRACT = require('../schema/quality-contract.json');
const FOCUS_LIMITS = QUALITY_CONTRACT.focus_limits;
const FOCUS_WEIGHTED_UNIT_LIMIT = FOCUS_LIMITS.zh.error_above_units;
const FOCUS_GRAPHEMES = typeof Intl === 'object' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'grapheme' })
  : null;
const SOURCE_PROVENANCE_EXTENSION_ID = 'ext:kdna-source-provenance';
const SOURCE_PROVENANCE_DEFINITION = 'kdna.provenance.sources/1.0.0';
const LIFECYCLE_STATUSES = new Set(['active', 'deprecated', 'superseded', 'withdrawn']);
const SINGLE_ROLE_METHOD_DEFAULTS = Object.freeze({
  experience: 'lesson',
  observation: 'observed_basis',
  feeling: 'personal_preference',
});
const ND_LICENSE_RE = /(?:^|[-_\s])ND(?:$|[-_\s0-9.])|\bno[\s_-]*derivatives\b/iu;
const INIT_MODES = new Set(['minimal', 'interview', 'works', 'research']);
const INIT_TEMPLATES = new Set(['single', 'graph']);
const INIT_LANGS = new Set(['en', 'zh']);
const ASSET_TYPES = new Set(['domain', 'cluster', 'tool', 'sample', 'fixture', 'bundle']);
const ACTOR_KINDS = new Set(['person', 'organization', 'collective', 'anonymous', 'asset_native', 'agent']);
const BOUNDARY_EFFECTS = new Set(['exclude', 'limit', 'out_of_domain']);
const REASON_ROLES = new Set(['support', 'counter', 'qualification', 'calibration']);
const PROVENANCE_MODES = new Set(['works', 'research', 'interview', 'personal']);
const HISTORY_COVERAGES = new Set(['complete', 'partial']);
const ANSWER_KINDS = new Set([
  'determination', 'classification', 'evaluation', 'status', 'diagnosis',
  'estimate', 'prediction', 'applicability', 'ranking', 'selection',
  'adjustment', 'interpretation', 'stance', 'preference', 'guidance', 'other',
]);
const RELATIONSHIP_TUPLES = Object.freeze({
  support: Object.freeze({ direction: 'directed', fromRole: 'supporter', toRole: 'claim', operator: 'supports', effect: 'offers_support' }),
  complement: Object.freeze({ direction: 'directed', fromRole: 'supplement', toRole: 'base', operator: 'complements', effect: 'adds_perspective' }),
  qualify: Object.freeze({ direction: 'directed', fromRole: 'qualifier', toRole: 'qualified', operator: 'qualifies', effect: 'limits_interpretation' }),
  conflict: Object.freeze({ direction: 'undirected', fromRole: 'side_a', toRole: 'side_b', operator: 'conflicts_with', effect: 'preserves_disagreement' }),
});
const TOP_LEVEL_TYPOS = Object.freeze({
  relation: 'relationships',
  relations: 'relationships',
  links: 'relationships',
  edges: 'relationships',
  boundary: 'boundaries',
  limit: 'boundaries',
  limits: 'boundaries',
  exception: 'exceptions',
  source: 'sources',
  references: 'sources',
  citations: 'sources',
  section: 'sections',
  chapter: 'sections',
  chapters: 'sections',
  author: 'creator (or actors)',
  owner: 'creator (or actors)',
  worldviews: 'worldview',
  values: 'value_order',
  priorities: 'value_order',
  value_orders: 'value_order',
  misuses: 'misuse',
  anti_misuse: 'misuse',
});
const JUDGMENT_TYPOS = Object.freeze({
  boundary: 'boundaries',
  limit: 'boundaries',
  limits: 'boundaries',
  exception: 'exceptions',
  reason: 'reasons',
  rationale: 'reasons',
  rationales: 'reasons',
  source: 'source_refs',
  sources: 'source_refs',
  source_ref: 'source_refs',
  citations: 'source_refs',
  misuses: 'misuse',
  anti_misuse: 'misuse',
  relation: 'top-level "relationships"',
  relations: 'top-level "relationships"',
  relationships: 'top-level "relationships"',
  section: 'top-level "sections"',
  chapter: 'top-level "sections"',
  scope: 'applies_when',
  when: 'applies_when',
  rule: 'form: "rule" with formation_rule',
  policy: 'form: "rule" with formation_rule',
  claim: 'statement',
  conclusion: 'statement',
});
const RELATIONSHIP_TYPOS = Object.freeze({
  type: 'kind',
  source: 'from',
  target: 'to',
  note: 'statement',
  reason: 'statement',
  description: 'statement',
});
const EXCEPTION_TYPOS = Object.freeze({
  condition: 'when',
  trigger: 'when',
  effect: 'then',
  replacement: 'replace_boundary',
  replace_limit: 'replace_boundary',
});
const ABSOLUTIST_RE = /(?:绝不|永远|必须|任何时候|一律|绝对不)|\b(?:always|never|must always|under no circumstances)\b/iu;
const DUPLICATE_ROLE_FIX_HINT = 'Each role in method.components must appear at most once per judgment. Merge statements that share the same role in order into a single component so no authored reasoning is lost.';
const CATCH_ALL_SCOPES = new Set(['all', 'always', 'any', 'everything', 'general', 'universal', '通用', '所有', '所有场景', '任何', '任何场景', '全部', '不限']);

// 1-to-1 ASCII canonical role names and legacy Chinese labels for Core's closed
// `method_roles` vocabulary. Authors in `kdna.draft/1` may write either ASCII
// keys or Chinese role keys; `compileDraft` emits Core's canonical ASCII role keys.
const ROLE_ALIASES_EN = Object.freeze({
  analogy: Object.freeze({
    reference_case: '参照对象',
    correspondence: '对应关系',
    transfer_rule: '借用办法',
    key_differences: '关键差异',
    non_transferable_limits: '不可迁移之处',
  }),
  calculation: Object.freeze({
    inputs_and_meaning: '输入与含义',
    formula_or_relation: '计算关系',
    assumptions: '计算假设',
    bounds: '取值边界',
    error_notes: '误差说明',
  }),
  causal_analysis: Object.freeze({
    phenomenon: '待解释现象',
    causal_link: '原因关系',
    candidate_causes: '候选原因',
    distinguishing_basis: '区分依据',
    counterfactual_cases: '反向情况',
  }),
  criteria_comparison: Object.freeze({
    criterion: '判断标准',
    comparison_method: '对照办法',
    decision_rule: '归结办法',
    baseline_floor: '底线要求',
    exceptions: '例外情况',
  }),
  elimination: Object.freeze({
    candidate_set: '候选范围',
    elimination_criteria: '排除条件',
    retention_rule: '保留办法',
    special_cases: '特殊情况处理',
  }),
  evidence_analysis: Object.freeze({
    materials_used: '所用材料',
    evidence_link: '材料与判断的联系',
    contrary_evidence: '反向材料',
    weighing_rationale: '材料取舍',
  }),
  experience: Object.freeze({
    lesson: '经验要点',
    reference_experience: '参考经历',
    applicable_cases: '适用情形',
    exceptions: '例外情况',
  }),
  feedback: Object.freeze({
    target: '调整目标',
    signal: '反馈信号',
    adjustment_rule: '调整办法',
    stop_condition: '停止条件',
    conflict_handling: '冲突处理',
  }),
  feeling: Object.freeze({
    personal_preference: '个人感受',
    experience_notes: '体验说明',
    preference_shift: '偏好变化',
  }),
  inference: Object.freeze({
    premise: '判断前提',
    derivation: '推导关系',
    key_assumptions: '关键假设',
    exceptions: '例外情况',
  }),
  interpretation: Object.freeze({
    subject_interpreted: '解读对象',
    interpretive_link: '解释关系',
    context: '相关语境',
    cues: '理解线索',
    alternative_readings: '替代解读',
  }),
  observation: Object.freeze({
    observed_basis: '观察依据',
    criteria: '判定口径',
    observation_limits: '观察限制',
  }),
  other: Object.freeze({
    method_description: '方法说明',
    basis: '判断依据',
    relation: '作用关系',
    notes: '补充说明',
    limits: '适用限制',
  }),
  recognition: Object.freeze({
    features: '识别特征',
    category_definition: '类别定义',
    matching_rule: '匹配办法',
    confusable_cases: '易混淆情况',
  }),
  simulation: Object.freeze({
    initial_conditions: '起点条件',
    change_assumptions: '变化假设',
    progression: '演变关系',
    branching_scenarios: '情景分叉',
    inflection_signals: '转折信号',
  }),
  tradeoff: Object.freeze({
    options: '候选方案',
    factors: '比较因素',
    priority_rule: '取舍原则',
    accepted_cost: '不可兼得之处',
    priority_shift: '优先变化',
  }),
});

const ROLE_ALIASES_ZH = Object.freeze(
  Object.fromEntries(
    Object.entries(ROLE_ALIASES_EN).map(([term, map]) => [
      term,
      Object.freeze(Object.fromEntries(Object.entries(map).map(([en, zh]) => [zh, en]))),
    ]),
  ),
);

function englishAliasFor(term, role) {
  const enMap = ROLE_ALIASES_EN[term];
  if (!enMap) return null;
  if (Object.hasOwn(enMap, role)) return role;
  const zhMap = ROLE_ALIASES_ZH[term];
  return zhMap && Object.hasOwn(zhMap, role) ? zhMap[role] : null;
}

function chineseLabelFor(term, role) {
  const enMap = ROLE_ALIASES_EN[term];
  if (!enMap) return null;
  if (Object.hasOwn(enMap, role)) return enMap[role];
  const zhMap = ROLE_ALIASES_ZH[term];
  return zhMap && Object.hasOwn(zhMap, role) ? role : null;
}

function formatRoleLabel(term, canonicalRole) {
  const zh = chineseLabelFor(term, canonicalRole);
  return zh && zh !== canonicalRole ? `${canonicalRole} (${zh})` : canonicalRole;
}

function resolveDraftRoles(term, givenRoles) {
  const zhToEn = ROLE_ALIASES_ZH[term] ?? {};
  const normalized = {};
  const sourceKeysByCanonical = new Map();
  const unknown = [];
  for (const [rawKey, value] of Object.entries(givenRoles)) {
    const canonical = Object.hasOwn(zhToEn, rawKey) ? zhToEn[rawKey] : rawKey;
    if (!sourceKeysByCanonical.has(canonical)) sourceKeysByCanonical.set(canonical, []);
    sourceKeysByCanonical.get(canonical).push(rawKey);
    normalized[canonical] = value;
  }
  const duplicates = [];
  for (const [canonical, keys] of sourceKeysByCanonical.entries()) {
    if (keys.length > 1) duplicates.push({ role: canonical, keys });
  }
  return { normalized, duplicates, unknown };
}

const CANONICAL_METHOD_ROLES = Object.freeze({
  analogy: Object.freeze({ required: ['reference_case', 'correspondence', 'transfer_rule'], optional: ['key_differences', 'non_transferable_limits'] }),
  calculation: Object.freeze({ required: ['inputs_and_meaning', 'formula_or_relation'], optional: ['assumptions', 'bounds', 'error_notes'] }),
  causal_analysis: Object.freeze({ required: ['phenomenon', 'causal_link'], optional: ['candidate_causes', 'distinguishing_basis', 'counterfactual_cases'] }),
  criteria_comparison: Object.freeze({ required: ['criterion', 'comparison_method', 'decision_rule'], optional: ['baseline_floor', 'exceptions'] }),
  elimination: Object.freeze({ required: ['candidate_set', 'elimination_criteria', 'retention_rule'], optional: ['special_cases'] }),
  evidence_analysis: Object.freeze({ required: ['materials_used', 'evidence_link'], optional: ['contrary_evidence', 'weighing_rationale'] }),
  experience: Object.freeze({ required: ['lesson'], optional: ['reference_experience', 'applicable_cases', 'exceptions'] }),
  feedback: Object.freeze({ required: ['target', 'signal', 'adjustment_rule'], optional: ['stop_condition', 'conflict_handling'] }),
  feeling: Object.freeze({ required: ['personal_preference'], optional: ['experience_notes', 'preference_shift'] }),
  inference: Object.freeze({ required: ['premise', 'derivation'], optional: ['key_assumptions', 'exceptions'] }),
  interpretation: Object.freeze({ required: ['subject_interpreted', 'interpretive_link'], optional: ['context', 'cues', 'alternative_readings'] }),
  observation: Object.freeze({ required: ['observed_basis'], optional: ['criteria', 'observation_limits'] }),
  other: Object.freeze({ required: ['method_description', 'basis', 'relation'], optional: ['notes', 'limits'] }),
  recognition: Object.freeze({ required: ['features', 'category_definition', 'matching_rule'], optional: ['confusable_cases'] }),
  simulation: Object.freeze({ required: ['initial_conditions', 'change_assumptions', 'progression'], optional: ['branching_scenarios', 'inflection_signals'] }),
  tradeoff: Object.freeze({ required: ['options', 'factors', 'priority_rule'], optional: ['accepted_cost', 'priority_shift'] }),
});

function dynamicNodeRequire(specifier) {
  if (typeof module === 'object' && module && typeof module.require === 'function') {
    return module.require(specifier);
  }
  return null;
}

let _cachedRoleTable = undefined;
function roleTable() {
  if (_cachedRoleTable !== undefined) return _cachedRoleTable;
  try {
    const m = dynamicNodeRequire('@aikdna/kdna-core/components');
    if (m && typeof m.getMethodRoleTable === 'function') {
      _cachedRoleTable = m.getMethodRoleTable();
      return _cachedRoleTable;
    }
  } catch { /* pure-JS browser fallback */ }
  _cachedRoleTable = Object.freeze({ contract_id: 'kdna.r2-semantics/1', roles: CANONICAL_METHOD_ROLES });
  return _cachedRoleTable;
}

function inspectMethodComponents(judgment, table = roleTable()) {
  const term = judgment?.method?.method?.term;
  const roles = table && typeof term === 'string' ? table.roles?.[term] : null;
  if (!roles || !Array.isArray(judgment?.method?.components)) return null;
  const zhToEn = ROLE_ALIASES_ZH[term] ?? {};
  const allowed = new Set([...roles.required, ...roles.optional]);
  const byCanonical = new Map();
  const invalidSet = new Set();
  judgment.method.components.forEach((component, idx) => {
    const r = component?.role;
    if (typeof r !== 'string') return;
    const cid = typeof component?.id === 'string' && component.id.trim() !== '' ? component.id : `#${idx}`;
    const canonical = Object.hasOwn(zhToEn, r) ? zhToEn[r] : r;
    if (!byCanonical.has(canonical)) byCanonical.set(canonical, { rawRoles: [], component_ids: [] });
    const entry = byCanonical.get(canonical);
    entry.rawRoles.push(r);
    entry.component_ids.push(cid);
    if (!allowed.has(canonical)) invalidSet.add(r);
  });
  const duplicate_roles = [];
  for (const [canonical, entry] of byCanonical.entries()) {
    if (entry.component_ids.length > 1) {
      const uniqueRaw = new Set(entry.rawRoles);
      duplicate_roles.push({ role: uniqueRaw.size === 1 ? entry.rawRoles[0] : canonical, component_ids: entry.component_ids });
    }
  }
  const invalid_roles = [...invalidSet];
  const missing_required_roles = roles.required.filter(r => !byCanonical.has(r));
  return {
    term,
    expected: roles.required,
    optional: roles.optional,
    duplicate_roles,
    invalid_roles,
    missing_required_roles,
    ...(duplicate_roles.length ? { fix_hint: DUPLICATE_ROLE_FIX_HINT } : {}),
  };
}

function exampleDraft(mode, lang) {
  const zh = lang === 'zh';
  if (mode === 'interview') {
    return zh ? {
      format: FORMAT,
      asset: { id: 'commitment-priority-tradeoffs', type: 'domain', title: '重要邀约与深度工作排期取舍', summary: '在临时高曝光邀约与已承诺的深度创作周期冲突时的个人判断取舍。', language: 'zh-CN', version: '0.1.0' },
      scope: '适用于个人季度排期中对外部演讲、咨询与合作邀约的承接取舍；家庭健康或紧急事务不在此范围。',
      actors: [{ id: 'author', name: '示例创作者', kind: 'person' }],
      highest_question: '当临时外部邀约与既定深度工作窗口冲突时，应该如何取舍？',
      boundaries: '涉及直系亲属紧急事务或不可抗力履约危机时，停用本排期规则并优先处理现场。',
      judgments: [{
        id: 'decision:first-dilemma',
        focus: '临时外部邀约与深度创作周期冲突时，该优先保住哪一边？',
        statement: '只要新邀约会切碎本周核心深度创作时段且无法延期至下月，就礼貌婉拒或推荐他人，宁可放弃短期曝光也守住整块创作产出。',
        applies_when: '季度核心作品进入冲刺阶段、收到两周内需交付的演讲或客座评审邀请时。',
        boundaries: '当该邀约直接服务于当前核心作品的关键读者验证且准备耗时不超过半天时，可破例承接。',
        method: {
          term: 'tradeoff',
          roles: {
            options: '打断深度工作窗口承接临时邀约，或婉拒邀约继续推进核心作品。',
            factors: '短期外部曝光机会与整块深度思考时间的连续性。',
            priority_rule: '长期代表作的连续打磨优先于零散的短期曝光。',
            accepted_cost: '接受错过部分热门活动露面与短期人情婉拒的心理成本。',
          },
        },
      }],
    } : {
      format: FORMAT,
      asset: { id: 'commitment-priority-tradeoffs', type: 'domain', title: 'Deep work vs. incoming commitment tradeoffs', summary: 'How I weigh short-notice external invitations against protected creative work blocks.', language: 'en', version: '0.1.0' },
      scope: 'Personal scheduling decisions on speaking, advisory, and guest commitments during active deep-work cycles; family emergencies are outside this scope.',
      actors: [{ id: 'author', name: 'Example creator', kind: 'person' }],
      highest_question: 'When a high-visibility short-notice invitation collides with a protected deep-work block, which gives way?',
      boundaries: 'Does not apply to family health emergencies or legally binding obligations.',
      judgments: [{
        id: 'decision:first-dilemma',
        focus: 'When a short-notice invitation interrupts deep work, which side gives way?',
        statement: 'Decline or refer out any short-notice invitation that fragments this week’s protected deep-work block unless it can move to next month.',
        applies_when: 'Evaluating new speaking, podcast, or advisory requests due within two weeks during an active writing or product build sprint.',
        boundaries: 'Yields when the event directly tests the current flagship work with core readers and takes under half a day to prepare.',
        method: {
          term: 'tradeoff',
          roles: {
            options: 'Break the protected deep-work calendar to accept a short-notice invitation versus decline and stay on the flagship milestone.',
            factors: 'Short-term visibility and relationship goodwill versus uninterrupted momentum on lasting work.',
            priority_rule: 'Compounding progress on flagship work beats fragmented short-term visibility.',
            accepted_cost: 'Explicitly accept missing some timely events and the discomfort of saying no politely.',
          },
        },
      }],
    };
  }
  if (mode === 'works') {
    return zh ? {
      format: FORMAT,
      asset: { id: 'editorial-craft-standards', type: 'domain', title: '非虚构长文改稿与准入标准', summary: '从既有编辑批注与改稿记录提炼的非虚构文章发表前自检判断。', language: 'zh-CN', version: '0.1.0' },
      scope: '适用于2000字以上的观点随笔、行业分析与案例长文终稿把关；即兴日志与诗歌创作不在此范围。',
      actors: [{ id: 'author', name: '示例专栏编辑', kind: 'person' }],
      highest_question: '一篇非虚构长文在公开发表前需要跨过哪些实质门槛？',
      boundaries: '不适用于仅作私人备忘的灵感草稿或虚构小说文本。',
      judgments: [{
        id: 'work:first-criterion',
        focus: '长文的核心论断发表前，为什么必须附上具体反例或边界？',
        statement: '凡提出普适性方法论或强结论的长文，发表前必须在正文里写清至少一个真实失灵场景或明确的不适用边界，否则退回重写。',
        applies_when: '审阅准备公开发表的长篇方法论文章、经验复盘或行业评论终稿时。',
        boundaries: '纯粹记录个人一次性的旅行见闻或书评摘录无需强行补写失灵边界。',
        misuse: ['不要把「补充适用边界」误解为在文末贴一段空洞的免责声明。'],
        method: {
          term: 'criteria_comparison',
          roles: {
            criterion: '文章的核心主张是否同时给出了成立前提与明确会失灵的反例场景。',
            comparison_method: '逐段标出全文最强的三个判断句，核对紧随其后是否给出真实案例与边界限定。',
            decision_rule: '三处强主张均具备具体前提与边界即准予发表；若全篇只有单向口号则退回补充。',
          },
        },
        reasons: ['读者最容易照搬文章里最绝对的那句话，而在真正会踩坑的边缘场景里受伤。'],
        example: {
          summary: '远程办公效率长文终稿审校',
          context: '作者写了一篇主张「全员异步文档取代例会」的5000字经验长文。',
          input: '初稿列举了五条异步协作的好处，但完全没提跨部门危机决策与新人上手期的失灵情形。',
          application: '对照核心论断须带失灵边界的标准，要求补充高歧义冲突场景改用短同步会的边界。',
          result: '作者补写两类反例场景后，文章从口号变为可落地的判断指南并顺利刊发。',
        },
      }],
    } : {
      format: FORMAT,
      asset: { id: 'editorial-craft-standards', type: 'domain', title: 'Non-fiction editorial revision standards', summary: 'Distilled pre-publication standards from editorial notes on essays and case studies.', language: 'en', version: '0.1.0' },
      scope: 'Final editorial review of long-form essays, essays of opinion, and analytical case studies; private journals and fiction are excluded.',
      actors: [{ id: 'author', name: 'Example managing editor', kind: 'person' }],
      highest_question: 'What concrete bar must a long-form non-fiction piece clear before publication?',
      boundaries: 'Private field notes and creative fiction are outside this editorial standard.',
      judgments: [{
        id: 'work:first-criterion',
        focus: 'Why must strong essay claims name at least one failure boundary?',
        statement: 'Return any prescriptive essay for revision until each major claim names at least one concrete context where it breaks down or stops applying.',
        applies_when: 'Doing final line and structural edits on publishable essays, playbooks, or industry critiques.',
        boundaries: 'Purely narrative travelogues or personal memoirs without prescriptive advice do not require a failure-boundary section.',
        misuse: ['Do not satisfy this bar by tacking a generic one-line disclaimer onto the footer.'],
        method: {
          term: 'criteria_comparison',
          roles: {
            criterion: 'Presence of an explicit applicability premise and at least one concrete counter-case for every major claim.',
            comparison_method: 'Highlight the three strongest claims in the draft and check whether each is paired with a real limit in the body prose.',
            decision_rule: 'Approve for publication when every strong claim carries a real boundary; send back for revision if the piece reads like slogans.',
          },
        },
        reasons: ['Readers copy the sharpest sentence out of context and get burned precisely at the omitted edge cases.'],
        example: {
          summary: 'Async-first management essay review',
          context: 'Author submitted a 3,000-word essay arguing teams should replace all recurring meetings with written memos.',
          input: 'Draft listed five wins of async memos but omitted high-ambiguity conflict resolution and new-hire onboarding.',
          application: 'Applied the failure-boundary criterion and requested concrete cases where live conversation beats memos.',
          result: 'Author added two explicit exceptions and the essay shipped as a grounded editorial guide.',
        },
      }],
    };
  }
  if (mode === 'research') {
    return zh ? {
      format: FORMAT,
      asset: { id: 'queue-retry-positions', type: 'domain', title: '异步任务重试与死信策略研究判断', summary: '基于压测与故障材料确定的异步队列重试上限立场。', language: 'zh-CN', version: '0.1.0' },
      scope: '适用于调用外部第三方支付或通知接口的异步工作队列；内存态幂等重算不在此范围。',
      actors: [{ id: 'author', name: '示例平台工程组', kind: 'organization' }],
      highest_question: '外部依赖抖动时，异步工作队列应如何设定自动重试与隔离边界？',
      boundaries: '当下游明确返回参数非法等4xx确定性拒绝时，禁止进入自动重试。',
      sources: [{
        id: 'src:retry-postmortems',
        name: '网关压测与事故复盘汇总',
        identity: '平台工程组内部网关压测追踪与三次下游抖动复盘记录（示例研究材料）',
        version: '2026-Q1',
      }],
      judgments: [{
        id: 'research:first-position',
        focus: '外部接口超时重试时，指数退避上限应该设在多少次？',
        statement: '对可重试的5xx或网络超时采用带抖动的指数退避，自动重试不超过3次，超限立即转入死信队列等待人工或批量重放。',
        applies_when: '异步消费者调用具备幂等键保护的外部HTTP接口并收到5xx或连接超时。',
        boundaries: '无幂等键保护的扣款或发券接口在确认下游状态前不得自动重放。',
        exceptions: [{
          when: '下游在响应头中显式返回 Retry-After 且队列当前积压低于水位线 30%',
          statement: '尊重下游显式退避窗口，允许在受控积压下放宽等待间隔而非盲目丢入死信。',
          then: 'replace_boundary',
          replace_boundary: '仅对带幂等键的请求按 Retry-After 延迟重试最多 5 次，一旦队列积压超过 30% 立即恢复 3 次硬上限。',
        }],
        source_refs: ['src:retry-postmortems'],
        method: {
          term: 'evidence_analysis',
          roles: {
            materials_used: '过去两季度的网关超时压测报告与三次雪崩事故复盘记录。',
            evidence_link: '压测显示超过3次无上限重试会把队列积压放大4倍并拖垮共享连接池。',
            contrary_evidence: '短暂网络闪断在10秒内恢复时，多重试几次可减少人工重放操作。',
            weighing_rationale: '优先用3次上限与死信隔离阻断级联雪崩，再用批量重放工具弥补长闪断恢复。',
          },
        },
      }],
    } : {
      format: FORMAT,
      asset: { id: 'queue-retry-positions', type: 'domain', title: 'Async webhook retry positions', summary: 'Evidence-backed retry and dead-letter positions for outbound webhook workers.', language: 'en', version: '0.1.0' },
      scope: 'Asynchronous worker queues calling idempotent external HTTP endpoints; non-idempotent mutations without idempotency keys are excluded.',
      actors: [{ id: 'author', name: 'Example platform team', kind: 'organization' }],
      highest_question: 'How aggressively should outbound worker queues retry transient upstream failures before isolating messages?',
      boundaries: 'Deterministic 4xx validation rejections and non-idempotent mutations must never enter automatic retry.',
      sources: [{
        id: 'src:retry-postmortems',
        name: 'Gateway load traces & outage postmortems',
        identity: 'Platform engineering gateway retry load-test traces and three upstream brownout postmortems (sample research record)',
        version: '2026-Q1',
      }],
      judgments: [{
        id: 'research:first-position',
        focus: 'How many jittered retries should run before dead-letter isolation?',
        statement: 'Cap automatic retries at three attempts with jittered exponential backoff on 5xx or timeout responses, then route immediately to the dead-letter queue.',
        applies_when: 'Outbound worker tasks carrying an idempotency key that receive HTTP 5xx or socket timeout errors.',
        boundaries: 'Stops immediately on HTTP 4xx responses or whenever an endpoint lacks idempotency-key deduplication.',
        exceptions: [{
          when: 'Upstream returns an explicit Retry-After header while queue depth stays below 30% capacity',
          statement: 'Honor explicit upstream backoff signaling while headroom remains safe.',
          then: 'replace_boundary',
          replace_boundary: 'Retry idempotent requests up to five times honoring Retry-After, reverting to the 3-attempt cap if queue depth exceeds 30%.',
        }],
        source_refs: ['src:retry-postmortems'],
        method: {
          term: 'evidence_analysis',
          roles: {
            materials_used: 'Two quarters of load-test traces and three upstream brownout postmortems.',
            evidence_link: 'Traces showed retries beyond three attempts amplified worker pool saturation 4x without improving success rate during brownouts.',
            contrary_evidence: 'Higher retry caps occasionally auto-healed 60-second partner blips without operator replay.',
            weighing_rationale: 'Preventing cascading worker exhaustion outweighs occasional one-command dead-letter replay after long blips.',
          },
        },
      }],
    };
  }
  return zh ? {
    format: FORMAT,
    asset: { id: 'street-photography-taste', type: 'domain', title: '街头摄影选片与构图偏好', summary: '关于日常街头摄影构图留白与后期克制的个人审美偏好。', language: 'zh-CN', version: '0.1.0' },
    scope: '适用于个人扫街选片、组图编排与基础色调微调；商业棚拍与新闻纪实发稿不在此范围。',
    actors: [{ id: 'author', name: '示例摄影师', kind: 'person' }],
    highest_question: '从一组街头连拍里选片并做基础后期时，怎样的画面更符合我的审美？',
    boundaries: '不适用于客户指定风格指南的商业棚拍或不可裁剪的新闻纪实供稿。',
    judgments: [{
      id: 'main:first',
      focus: '街头连拍选片时，动作瞬间与背景干净度该如何取舍？',
      statement: '宁可选一张主体神态与步伐自然、但角落略有杂物的画面，也不选姿态僵硬的「完美构图」空壳照片。',
      applies_when: '在街头连拍的五到十张相近帧里挑出一张留作个人作品集主图时。',
      boundaries: '当背景杂物正好穿过人物头部导致第一眼无法辨认主体时，放弃该帧。',
      answer_kind: 'preference',
      method: 'feeling',
    }],
  } : {
    format: FORMAT,
    asset: { id: 'street-photography-taste', type: 'domain', title: 'Street photography selection taste', summary: 'Personal aesthetic preference for culling candid street frames and light editing.', language: 'en', version: '0.1.0' },
    scope: 'Personal street photography culling, sequencing, and light tonal adjustments; commercial studio briefs and wire photojournalism are outside this scope.',
    actors: [{ id: 'author', name: 'Example photographer', kind: 'person' }],
    highest_question: 'When culling a burst of candid street frames, what makes a photograph worth keeping?',
    boundaries: 'Does not apply to client-directed commercial shoots or photojournalism with strict no-crop rules.',
    judgments: [{
      id: 'main:first',
      focus: 'When culling street bursts, should candid gesture beat a spotless background?',
      statement: 'Keep the frame with an unguarded gesture and natural stride even if an edge carries mild clutter, over a stiffly posed frame with a sterile background.',
      applies_when: 'Selecting one keeper from a burst of five to ten candid street frames for a personal portfolio.',
      boundaries: 'Drop the frame if background clutter cuts directly across the subject’s face and breaks instant readability.',
      answer_kind: 'preference',
      method: 'feeling',
    }],
  };
}

function graphTemplateDraft(lang, example) {
  const zh = lang === 'zh';
  if (example) {
    return zh ? {
      format: FORMAT,
      asset: {
        id: 'release-guardrail-graph',
        type: 'domain',
        title: '生产发布门禁与冲突刹车判断图谱',
        summary: '演示多条判断、冲突刹车边、限定关系、条件例外、反误用、分节与 elimination 角色键的完整图谱样板。',
        language: 'zh-CN',
        version: '0.1.0',
        license: { identifier: 'Apache-2.0' },
      },
      scope: '适用于自动化发布流程中对生产变更放行、回滚与证据核验的工程决策；沙箱实验环境不在此范围。',
      actors: [{ id: 'author', name: '示例平台工程组', kind: 'organization' }],
      highest_question: '当交付速度与生产安全底线冲突时，哪些条件可以放宽、哪些红线必须立即刹车？',
      worldview: [
        '发布速度只有在故障可观测且可分钟级回滚时才成立。',
        '单条规则无法覆盖全部场景，必须通过关系边显式挂接冲突刹车与前置条件。',
      ],
      value_order: [
        '保护用户数据完整与零未授权泄露',
        '确保核心链路可回滚且指标可核验',
        '在上述前提下保持常规发布低摩擦推进',
      ],
      boundaries: '不适用于已被事故总指挥接管并签署应急隔离令的 SEV-1 现场止血。',
      misuse: ['不要在未核验真实监控与回滚路径前，仅凭单测全绿就自动放行生产流量。'],
      sections: [
        { id: 'sec:flow', number: '01', title: '常规放行与证据门槛', judgments: ['j:release-canary', 'j:evidence-gate'] },
        { id: 'sec:brakes', number: '02', title: '冲突刹车与硬排除底线', judgments: ['j:incident-brake'] },
      ],
      judgments: [
        {
          id: 'j:release-canary',
          focus: '常规生产变更全量放行前，是否必须先过金丝雀观察窗口？',
          statement: '常规生产变更须先在 5% 金丝雀流量观察至少 15 分钟且错误率不升反降，方可放量至 100%。',
          applies_when: '非应急状态下向生产集群推送后端服务或配置变更。',
          boundaries: '仅约束面向外部流量的在线服务，不阻塞离线只读报表脚本更新。',
          exceptions: [{
            when: '变更为纯文档或静态文案微调且未触及运行时代码路径与配置键',
            statement: '低风险静态文案修正可缩短观察窗口，但不得跳过发布后抽检。',
            then: 'replace_boundary',
            replace_boundary: '允许缩短为 3 分钟抽样观察并核对页面可访问性，一旦出现 5xx 立即恢复完整 15 分钟金丝雀门槛。',
          }],
          misuse: ['不要把包含路由规则或鉴权逻辑的改动伪装成纯静态文案微调来跳过金丝雀观察。'],
          reasons: ['金丝雀阶段可在影响面低于 5% 时截住配置漂移与内存泄漏。'],
          method: {
            term: 'tradeoff',
            roles: {
              options: '直接全量发布以节省 15 分钟，或先走 5% 金丝雀观察再全量切换。',
              factors: '单次发布耗时与生产全量故障爆炸半径。',
              priority_rule: '控制故障爆炸半径优先于节省十余分钟常规发布等待。',
              accepted_cost: '接受每次常规发布增加 15 分钟等待与额外的灰度监控维护成本。',
            },
          },
        },
        {
          id: 'j:evidence-gate',
          focus: '变更放行前必须核验哪些客观证据，而不是口头自报？',
          statement: '放行决策必须对照同一提交 SHA 的自动化回归结果与可回滚版本摘要，拒绝使用过期构建或脏工作树回执。',
          applies_when: '准备在评审或 CI 中签发生产发布放行信号时。',
          boundaries: '不要求在草稿探索阶段反复生成完整发布包。',
          method: {
            term: 'criteria_comparison',
            roles: {
              criterion: '回归报告是否绑定当前干净工作树提交 SHA 且包含可回滚镜像摘要。',
              comparison_method: '将待发布构建的提交 SHA 与最近一次完整测试回执逐字段比对。',
              decision_rule: '提交 SHA 与摘要完全一致即满足证据门槛；任一失配立即阻断放行。',
            },
          },
        },
        {
          id: 'j:incident-brake',
          focus: '活跃高危事故期间，为什么必须冻结非止血的常规发布？',
          statement: '只要核心链路存在未闭环的 SEV-1 事故告警，一律立即冻结所有非止血常规发布，优先恢复服务与止损。',
          applies_when: '监控看板存在活跃 SEV-1 事故或核心错误预算已耗尽时。',
          boundaries: { statement: '经事故总指挥书面确认的定向止血回滚补丁除外，但不得夹带无关功能提交。', effect: 'limit' },
          misuse: ['不要在事故窗口内顺手搭车合入积压已久的常规需求。'],
          method: {
            term: 'elimination',
            roles: {
              candidate_set: '待发布队列中的常规功能发布、性能优化变更与定向止血回滚补丁。',
              elimination_criteria: '在活跃 SEV-1 窗口内，任何不能直接止血或会增加排障变量树的变更一律淘汰。',
              retention_rule: '仅保留最小可逆的定向止血回滚补丁，其余全部排队等待事故闭环。',
              special_cases: '仅当常规补丁本身即是解除事故根因的唯一路径且经总指挥签字时方可留用。',
            },
          },
        },
      ],
      relationships: [
        {
          id: 'rel:evidence-qualifies-canary',
          kind: 'qualify',
          from: 'j:evidence-gate',
          to: 'j:release-canary',
          statement: '金丝雀观察放行以同一提交 SHA 的可核验回归与回滚摘要为前提。',
        },
        {
          id: 'rel:incident-conflicts-canary',
          kind: 'conflict',
          from: 'j:incident-brake',
          to: 'j:release-canary',
          statement: '常规金丝雀推进追求低摩擦交付，但活跃 SEV-1 事故刹车必须立即冻结一切非止血发布。',
        },
      ],
    } : {
      format: FORMAT,
      asset: {
        id: 'release-guardrail-graph',
        type: 'domain',
        title: 'Production release guardrail and conflict-brake graph',
        summary: 'Multi-judgment starter graph demonstrating conflict brakes, qualify edges, conditional exceptions, boundaries, sections, and elimination roles.',
        language: 'en',
        version: '0.1.0',
        license: { identifier: 'Apache-2.0' },
      },
      scope: 'Production release promotion, rollback readiness, and evidence gates for automated delivery pipelines; ephemeral local sandboxes are excluded.',
      actors: [{ id: 'author', name: 'Example platform engineering', kind: 'organization' }],
      highest_question: 'When delivery speed collides with production safety floors, what can flex conditionally and what triggers an immediate brake?',
      worldview: [
        'Release speed only compounds when regressions stay observable and reversible within minutes.',
        'Individual rules must be wired with explicit conflict and qualify edges so selective reads never miss mandatory brakes.',
      ],
      value_order: [
        'Protect user data integrity and prevent unauthorized exposure',
        'Keep production rollouts reversible with verified rollback digests',
        'Maintain low-friction routine delivery once both floors hold',
      ],
      boundaries: 'Yields to an explicit incident-commander emergency directive during an active SEV-1 mitigation.',
      misuse: ['Do not auto-promote production traffic solely because unit tests passed without verifying live rollback readiness.'],
      sections: [
        { id: 'sec:flow', number: '01', title: 'Routine promotion and evidence gates', judgments: ['j:release-canary', 'j:evidence-gate'] },
        { id: 'sec:brakes', number: '02', title: 'Conflict brakes and hard eliminations', judgments: ['j:incident-brake'] },
      ],
      judgments: [
        {
          id: 'j:release-canary',
          focus: 'Should routine production changes soak in a canary before full rollout?',
          statement: 'Hold routine production promotions at a 5% canary slice for at least 15 minutes with flat or lower error rates before promoting to 100%.',
          applies_when: 'Promoting routine backend or configuration changes to production clusters.',
          boundaries: 'Applies to externally reachable production services; offline read-only reporting scripts are outside this gate.',
          exceptions: [{
            when: 'The change edits only static documentation copy without touching runtime code or configuration keys',
            statement: 'Low-risk copy edits may shorten the soak window while retaining post-deploy verification.',
            then: 'replace_boundary',
            replace_boundary: 'Shorten canary observation to 3 minutes with live HTTP health verification, reverting to the 15-minute floor on any 5xx spike.',
          }],
          misuse: ['Do not label auth or routing config edits as static copy changes to bypass the canary soak.'],
          reasons: ['A 5% canary catches config drift and memory regressions before full fleet blast radius.'],
          method: {
            term: 'tradeoff',
            roles: {
              options: 'Promote straight to 100% fleet to save 15 minutes versus soaking at 5% canary first.',
              factors: 'Single-release latency versus production outage blast radius.',
              priority_rule: 'Bounding blast radius beats saving fifteen minutes on routine deployments.',
              accepted_cost: 'Accept 15 extra minutes per routine deploy plus canary telemetry upkeep.',
            },
          },
        },
        {
          id: 'j:evidence-gate',
          focus: 'What commit-bound evidence is required before issuing a release sign-off?',
          statement: 'Require regression receipts bound to the exact clean-worktree commit SHA and rollback artifact digest before approving promotion.',
          applies_when: 'Reviewing or automating a production release go/no-go decision.',
          boundaries: 'Does not require full release artifacts during exploratory local prototyping.',
          method: {
            term: 'criteria_comparison',
            roles: {
              criterion: 'Exact match between target commit SHA, clean-worktree regression receipt, and verified rollback digest.',
              comparison_method: 'Compare the candidate build SHA and digest fields directly against the latest complete CI receipt.',
              decision_rule: 'Approve only on exact match; block immediately on any stale SHA or missing rollback digest.',
            },
          },
        },
        {
          id: 'j:incident-brake',
          focus: 'Why should non-mitigation releases freeze during an active SEV-1 incident?',
          statement: 'Freeze all non-mitigation routine deployments immediately whenever an unresolved SEV-1 incident is active.',
          applies_when: 'An active SEV-1 incident alert is open or core error budget is exhausted.',
          boundaries: { statement: 'Targeted rollback or mitigation patches approved by the incident commander remain permitted without bundled feature work.', effect: 'limit' },
          misuse: ['Do not piggyback unrelated backlog features onto an emergency mitigation patch.'],
          method: {
            term: 'elimination',
            roles: {
              candidate_set: 'Queued routine feature releases, performance refactors, and targeted incident rollback patches.',
              elimination_criteria: 'Eliminate every candidate that does not directly arrest the active SEV-1 failure or widens the diagnostic surface.',
              retention_rule: 'Retain only minimal reversible mitigation patches until the incident closes.',
              special_cases: 'Retain a routine fix only when the incident commander confirms it is the sole root-cause mitigation.',
            },
          },
        },
      ],
      relationships: [
        {
          id: 'rel:evidence-qualifies-canary',
          kind: 'qualify',
          from: 'j:evidence-gate',
          to: 'j:release-canary',
          statement: 'Canary promotion requires commit-bound evidence and verified rollback digests first.',
        },
        {
          id: 'rel:incident-conflicts-canary',
          kind: 'conflict',
          from: 'j:incident-brake',
          to: 'j:release-canary',
          statement: 'Routine canary delivery optimizes steady flow, whereas active SEV-1 incident brakes halt all non-mitigation releases.',
        },
      ],
    };
  }

  return zh ? {
    format: FORMAT,
    asset: {
      id: 'my-judgment-graph',
      type: 'domain',
      title: 'TODO: 多判断关系图系统标题',
      summary: 'TODO: 用一句话说明这套带冲突刹车、例外与分节的判断图谱解决什么问题',
      language: 'zh-CN',
      version: '0.1.0',
    },
    scope: 'TODO: 写清适用场景与明确排除在外的范围。',
    actors: [{ id: 'author', name: 'TODO: 作者或团队名称', kind: 'person' }],
    highest_question: 'TODO: 整份判断图谱在多重目标冲突时回答的最高问题',
    worldview: [
      'TODO: 支撑这套判断的底层前提一（字符串数组）',
      'TODO: 支撑这套判断的底层前提二',
    ],
    value_order: [
      'TODO: 第一优先级不可退让底线',
      'TODO: 第二优先级权衡目标',
    ],
    boundaries: 'TODO: 整份资产层面的停止适用或交回人工边界',
    misuse: ['TODO: 最常见的误读或机械套用警示'],
    sections: [
      { id: 'sec:core', number: '01', title: 'TODO: 核心决策与核验', judgments: ['j:primary-gate', 'j:evidence-check'] },
      { id: 'sec:brakes', number: '02', title: 'TODO: 冲突刹车与硬排除', judgments: ['j:hard-brake'] },
    ],
    judgments: [
      {
        id: 'j:primary-gate',
        focus: 'TODO: 主路径决策的具体取舍问题',
        statement: 'TODO: 主路径的可执行结论',
        applies_when: 'TODO: 触发主路径判断的具体情境',
        boundaries: 'TODO: 主路径判断停止适用的边界条件',
        exceptions: [{
          when: 'TODO: 允许启用替代边界的具体可核查条件',
          statement: 'TODO: 例外成立的简短说明',
          then: 'replace_boundary',
          replace_boundary: 'TODO: 替代后的明确新边界与恢复条件',
        }],
        misuse: ['TODO: 针对主路径判断的反误用警示'],
        reasons: ['TODO: 支撑主路径结论的关键依据'],
        method: {
          term: 'tradeoff',
          roles: {
            options: 'TODO: 相互竞争的候选方案',
            factors: 'TODO: 压力下权衡的核心维度',
            priority_rule: 'TODO: 哪一方优先胜出及其理由',
            accepted_cost: 'TODO: 明确愿意承担的代价',
          },
        },
      },
      {
        id: 'j:evidence-check',
        focus: 'TODO: 限定主路径放行所需的核验门槛',
        statement: 'TODO: 放行前必须核查的客观标准',
        applies_when: 'TODO: 执行核验的具体时机',
        boundaries: 'TODO: 不必执行全量核验的边界情形',
        method: {
          term: 'criteria_comparison',
          roles: {
            criterion: 'TODO: 用来衡量的明确标准',
            comparison_method: 'TODO: 如何逐项对照事实证据',
            decision_rule: 'TODO: 达标与不达标时如何处置',
          },
        },
      },
      {
        id: 'j:hard-brake',
        focus: 'TODO: 触发硬刹车时为何直接排除高危选项',
        statement: 'TODO: 遇到高危条件时立即阻断并排除的底线结论',
        applies_when: 'TODO: 触发硬刹车的高危情境',
        boundaries: { statement: 'TODO: 硬刹车的明确适用边界与唯一豁免程序', effect: 'limit' },
        misuse: ['TODO: 禁止绕过或借应急名义夹带无关变更'],
        method: {
          term: 'elimination',
          roles: {
            candidate_set: 'TODO: 参与筛选的全部候选集合',
            elimination_criteria: 'TODO: 直接淘汰不合格候选的硬标准',
            retention_rule: 'TODO: 经淘汰后唯一允许保留的选项规则',
            special_cases: 'TODO: 需要特别处理的边缘情形',
          },
        },
      },
    ],
    relationships: [
      {
        id: 'rel:evidence-qualifies-primary',
        kind: 'qualify',
        from: 'j:evidence-check',
        to: 'j:primary-gate',
        statement: 'TODO: 说明核验判断如何前置限定主路径判断',
      },
      {
        id: 'rel:brake-conflicts-primary',
        kind: 'conflict',
        from: 'j:hard-brake',
        to: 'j:primary-gate',
        statement: 'TODO: 说明硬刹车判断与主路径推进之间的张力及谁优先',
      },
    ],
  } : {
    format: FORMAT,
    asset: {
      id: 'my-judgment-graph',
      type: 'domain',
      title: 'TODO: title of your multi-judgment graph',
      summary: 'TODO: one sentence describing what this conflict-braked judgment graph governs',
      language: 'en',
      version: '0.1.0',
    },
    scope: 'TODO: specific situations covered by this graph, and what stays outside scope.',
    actors: [{ id: 'author', name: 'TODO: author or team name', kind: 'person' }],
    highest_question: 'TODO: overarching question settled when competing goals collide',
    worldview: [
      'TODO: first shared premise underlying these judgments (string array)',
      'TODO: second shared premise',
    ],
    value_order: [
      'TODO: highest-priority non-negotiable floor',
      'TODO: second-priority tradeoff goal',
    ],
    boundaries: 'TODO: asset-wide hard boundary where rules yield to human authority',
    misuse: ['TODO: foreseeable misuse or mechanical misapplication warning'],
    sections: [
      { id: 'sec:core', number: '01', title: 'TODO: Core flow and verification', judgments: ['j:primary-gate', 'j:evidence-check'] },
      { id: 'sec:brakes', number: '02', title: 'TODO: Conflict brakes and eliminations', judgments: ['j:hard-brake'] },
    ],
    judgments: [
      {
        id: 'j:primary-gate',
        focus: 'TODO: primary operational tradeoff question',
        statement: 'TODO: operational conclusion on the primary path',
        applies_when: 'TODO: concrete trigger situation for this judgment',
        boundaries: 'TODO: explicit limit where this judgment stops applying',
        exceptions: [{
          when: 'TODO: concrete verifiable condition that triggers an exception',
          statement: 'TODO: short summary of why the exception holds',
          then: 'replace_boundary',
          replace_boundary: 'TODO: explicit replacement boundary and revert condition',
        }],
        misuse: ['TODO: misuse warning for this judgment'],
        reasons: ['TODO: key rationale supporting this conclusion'],
        method: {
          term: 'tradeoff',
          roles: {
            options: 'TODO: competing options weighed against each other',
            factors: 'TODO: core factors compared under pressure',
            priority_rule: 'TODO: which factor wins first and why',
            accepted_cost: 'TODO: cost explicitly accepted',
          },
        },
      },
      {
        id: 'j:evidence-check',
        focus: 'TODO: verification threshold qualifying the primary path',
        statement: 'TODO: objective evidence required before approving action',
        applies_when: 'TODO: when this verification check runs',
        boundaries: 'TODO: contexts excluded from full verification',
        method: {
          term: 'criteria_comparison',
          roles: {
            criterion: 'TODO: explicit criterion checked against evidence',
            comparison_method: 'TODO: how evidence is compared to the criterion',
            decision_rule: 'TODO: how passing versus failing settles the gate',
          },
        },
      },
      {
        id: 'j:hard-brake',
        focus: 'TODO: hard conflict brake eliminating unsafe options',
        statement: 'TODO: mandatory stop rule eliminating unsafe candidates under hazard conditions',
        applies_when: 'TODO: hazard condition triggering this brake',
        boundaries: { statement: 'TODO: explicit limit and sole authorized override path for this brake', effect: 'limit' },
        misuse: ['TODO: warning against bundling unrelated changes under emergency overrides'],
        method: {
          term: 'elimination',
          roles: {
            candidate_set: 'TODO: full set of candidate actions considered',
            elimination_criteria: 'TODO: hard criteria that eliminate unsafe candidates',
            retention_rule: 'TODO: rule defining what narrow set may remain',
            special_cases: 'TODO: edge cases handled explicitly',
          },
        },
      },
    ],
    relationships: [
      {
        id: 'rel:evidence-qualifies-primary',
        kind: 'qualify',
        from: 'j:evidence-check',
        to: 'j:primary-gate',
        statement: 'TODO: explain how the verification check qualifies the primary judgment',
      },
      {
        id: 'rel:brake-conflicts-primary',
        kind: 'conflict',
        from: 'j:hard-brake',
        to: 'j:primary-gate',
        statement: 'TODO: explain the tension between the hard brake and the primary path',
      },
    ],
  };
}

function scaffoldDraft(mode = 'minimal', options = {}) {
  if (!INIT_MODES.has(mode)) {
    throw Object.assign(new Error('KDNA_INVALID_INIT_MODE'), { code: 'KDNA_INVALID_INIT_MODE' });
  }
  const template = options?.template ?? 'single';
  if (!INIT_TEMPLATES.has(template)) {
    throw Object.assign(new Error('KDNA_INVALID_INIT_TEMPLATE'), { code: 'KDNA_INVALID_INIT_TEMPLATE' });
  }
  const lang = options?.lang ?? 'en';
  if (!INIT_LANGS.has(lang)) {
    throw Object.assign(new Error('KDNA_INVALID_INIT_LANG'), { code: 'KDNA_INVALID_INIT_LANG' });
  }
  if (template === 'graph') {
    return graphTemplateDraft(lang, options?.example === true);
  }
  if (options?.example === true) {
    return exampleDraft(mode, lang);
  }
  const zh = lang === 'zh';
  if (mode === 'interview') {
    return zh ? {
      format: FORMAT,
      asset: { id: 'my-decision-system', type: 'domain', title: 'TODO: 你的判断系统标题', summary: 'TODO: 用一句话说明这套判断系统帮助决定哪些反复出现的选择', language: 'zh-CN', version: '0.1.0' },
      scope: 'TODO: 说明这套判断系统覆盖的具体工作情境，以及哪些情形不在范围内。',
      actors: [{ id: 'author', name: 'TODO: 作者姓名或团队名称', kind: 'person' }],
      highest_question: 'TODO: 这套判断系统整体回答的核心问题',
      boundaries: 'TODO: 整份资产层面的硬边界（在哪些情形下必须停用或交回人工判断）',
      judgments: [{
        id: 'decision:first-dilemma',
        focus: 'TODO: 两个目标发生冲突时的具体抉择问题',
        statement: 'TODO: 用你自己的话写出可执行的取舍结论（不要写空泛套话）',
        applies_when: 'TODO: 触发这条判断的具体条件（谁、什么任务、什么时机）',
        boundaries: 'TODO: 这条判断停止适用或发生反转的明确阈值/反例条件',
        method: {
          term: 'tradeoff',
          roles: {
            options: 'TODO: 彼此竞争的具体候选方案',
            factors: 'TODO: 在压力下重点权衡的比较因素',
            priority_rule: 'TODO: 哪个因素优先胜出及其理由',
            accepted_cost: 'TODO: 你明确愿意承担的代价或舍弃项',
          },
        },
      }],
    } : {
      format: FORMAT,
      asset: { id: 'my-decision-system', type: 'domain', title: 'TODO: title of your judgment system', summary: 'TODO: one sentence on what recurring choices this system helps decide', language: 'en', version: '0.1.0' },
      scope: 'TODO: the specific work situations this system covers, and what stays outside it.',
      actors: [{ id: 'author', name: 'TODO: author name', kind: 'person' }],
      highest_question: 'TODO: the overarching question this judgment system answers',
      boundaries: 'TODO: asset-wide hard limits where these judgments must stop or yield',
      judgments: [{
        id: 'decision:first-dilemma',
        focus: 'TODO: the contested decision question when two goals collide',
        statement: 'TODO: your operational choice or priority in your own words (not a generic platitude)',
        applies_when: 'TODO: concrete conditions (who, what task, when) under which this choice applies',
        boundaries: 'TODO: exact case or threshold where this rule stops applying or flips',
        method: {
          term: 'tradeoff',
          roles: {
            options: 'TODO: the concrete options being weighed against each other',
            factors: 'TODO: the factors compared under pressure',
            priority_rule: 'TODO: which factor wins first and why',
            accepted_cost: 'TODO: what cost or downside you explicitly accept',
          },
        },
      }],
    };
  }
  if (mode === 'works') {
    return zh ? {
      format: FORMAT,
      asset: { id: 'my-distilled-works', type: 'domain', title: 'TODO: 从既有作品提炼的判断系统标题', summary: 'TODO: 用一句话说明从作者既有作品中提炼出的领域判断', language: 'zh-CN', version: '0.1.0' },
      scope: 'TODO: 原作覆盖的领域与受众情境，以及明确排除的范围。',
      actors: [{ id: 'author', name: 'TODO: 原作者姓名', kind: 'person' }],
      highest_question: 'TODO: 这些作品共同回答的中心问题',
      boundaries: 'TODO: 整份提炼作品的适用边界',
      judgments: [{
        id: 'work:first-criterion',
        focus: 'TODO: 从作者作品中提炼出的具体常见评审/决策问题',
        statement: 'TODO: 作者明确主张的结论或准入标准',
        applies_when: 'TODO: 作者应用这一标准的具体审阅或创作情境',
        boundaries: 'TODO: 作者指出的例外情形或停止适用边界',
        method: {
          term: 'criteria_comparison',
          roles: {
            criterion: 'TODO: 作者用来衡量对象的明确标准',
            comparison_method: 'TODO: 如何把具体稿件或方案与该标准逐项对照',
            decision_rule: 'TODO: 满足与不满足标准时分别如何做出决定',
          },
        },
        reasons: ['TODO: 来自原作的论证依据或真实观察记录'],
        example: {
          summary: 'TODO: 具体示例案例标题',
          context: 'TODO: 案例发生的背景情境',
          input: 'TODO: 被审视的具体初稿或输入问题',
          application: 'TODO: 如何将该判断标准应用到这一输入上',
          result: 'TODO: 最终作出的修改或处置决定',
        },
      }],
    } : {
      format: FORMAT,
      asset: { id: 'my-distilled-works', type: 'domain', title: 'TODO: title of the distilled judgment work', summary: 'TODO: one sentence on the domain judgments distilled from authored materials', language: 'en', version: '0.1.0' },
      scope: 'TODO: the domain and audience covered by the source works, and what is excluded.',
      actors: [{ id: 'author', name: 'TODO: original author name', kind: 'person' }],
      highest_question: 'TODO: the central question answered across these works',
      boundaries: 'TODO: limits of the distilled work as a whole',
      judgments: [{
        id: 'work:first-criterion',
        focus: 'TODO: specific recurring question distilled from the author’s works',
        statement: 'TODO: the author’s explicit conclusion or standard',
        applies_when: 'TODO: concrete review or writing context where the author applies this standard',
        boundaries: 'TODO: explicit counter-condition or exception stated by the author',
        method: {
          term: 'criteria_comparison',
          roles: {
            criterion: 'TODO: the explicit criterion the author checks against',
            comparison_method: 'TODO: how a concrete work or draft is compared against that criterion',
            decision_rule: 'TODO: how passing vs failing that criterion settles the decision',
          },
        },
        reasons: ['TODO: authored rationale or concrete observation from the source work'],
        example: {
          summary: 'TODO: short title of a concrete example case',
          context: 'TODO: background situation of the case',
          input: 'TODO: specific draft or decision input examined',
          application: 'TODO: how this judgment was applied to that input',
          result: 'TODO: the resulting decision or revision disposition',
        },
      }],
    };
  }
  if (mode === 'research') {
    return zh ? {
      format: FORMAT,
      asset: { id: 'my-research-judgments', type: 'domain', title: 'TODO: 基于资料研究的判断作品标题', summary: 'TODO: 用一句话说明经多源证据对照后确立的领域立场', language: 'zh-CN', version: '0.1.0' },
      scope: 'TODO: 研究覆盖的准确领域、证据时效范围及排除在外的场景。',
      actors: [{ id: 'author', name: 'TODO: 采纳并承担这些判断立场的主体名称', kind: 'person' }],
      highest_question: 'TODO: 基于研究资料重点回答的核心领域问题',
      boundaries: 'TODO: 证据边界、法域限制或需要重新核证的触发条件',
      judgments: [{
        id: 'research:first-position',
        focus: 'TODO: 存在竞争性证据的具体技术或领域问题',
        statement: 'TODO: 权衡证据后明确采纳的立场结论',
        applies_when: 'TODO: 与支撑证据相匹配的具体运行或业务条件',
        boundaries: 'TODO: 证据缺失或反向条件出现时该立场不再成立的边界',
        method: {
          term: 'evidence_analysis',
          roles: {
            materials_used: 'TODO: 审阅过的授权资料、基准测试或标准规范',
            evidence_link: 'TODO: 这些材料如何支撑所采纳的立场',
            contrary_evidence: 'TODO: 已审视过的相反证据或竞争方案表现',
            weighing_rationale: 'TODO: 为何在声明范围内采纳当前立场而非替代方案',
          },
        },
      }],
    } : {
      format: FORMAT,
      asset: { id: 'my-research-judgments', type: 'domain', title: 'TODO: title of the evidence-backed judgment work', summary: 'TODO: one sentence on the domain decisions grounded in compared materials', language: 'en', version: '0.1.0' },
      scope: 'TODO: exact domain, evidence horizon, and contexts outside scope.',
      actors: [{ id: 'author', name: 'TODO: decision owner adopting these positions', kind: 'person' }],
      highest_question: 'TODO: the core domain question evaluated from the research materials',
      boundaries: 'TODO: evidence limits, jurisdiction boundaries, or conditions requiring fresh verification',
      judgments: [{
        id: 'research:first-position',
        focus: 'TODO: contested technical or domain question with competing evidence',
        statement: 'TODO: the adopted position chosen after weighing the evidence',
        applies_when: 'TODO: specific operating conditions matching the supporting evidence',
        boundaries: 'TODO: counter-conditions or missing-evidence cases where this position does not hold',
        method: {
          term: 'evidence_analysis',
          roles: {
            materials_used: 'TODO: the authorized evidence or standards examined',
            evidence_link: 'TODO: how those materials support the adopted position',
            contrary_evidence: 'TODO: competing or contrary evidence considered',
            weighing_rationale: 'TODO: why the adopted position was chosen under the stated scope',
          },
        },
      }],
    };
  }
  return zh ? {
    format: FORMAT,
    asset: { id: 'my-first-judgment', type: 'domain', title: 'TODO: 这份判断资产的标题', summary: 'TODO: 用一句话说明这份资产帮助做出什么决定', language: 'zh-CN', version: '0.1.0' },
    scope: 'TODO: 这份资产覆盖什么场景，以及不覆盖什么场景。',
    actors: [{ id: 'author', name: 'TODO: 作者或团队名称', kind: 'person' }],
    highest_question: 'TODO: 整份资产回答的核心问题',
    boundaries: 'TODO: 整份资产层面的适用边界（或设为 null）',
    judgments: [{
      id: 'main:first',
      focus: 'TODO: 第一条判断的简短议题标题',
      statement: 'TODO: 你本人认可并愿意署名负责的判断结论',
      applies_when: 'TODO: 这条判断适用的具体情境',
      boundaries: 'TODO: 这条判断停止适用的边界条件（或删除此字段）',
      method: 'feeling',
    }],
  } : {
    format: FORMAT,
    asset: { id: 'my-first-judgment', type: 'domain', title: 'TODO: a title for this asset', summary: 'TODO: one sentence on what this asset helps decide', language: 'en', version: '0.1.0' },
    scope: 'TODO: what this asset covers, and what it does not cover.',
    actors: [{ id: 'author', name: 'TODO: author or team name', kind: 'person' }],
    highest_question: 'TODO: the question this whole asset answers',
    boundaries: 'TODO: limits of the asset as a whole (or set to null)',
    judgments: [{
      id: 'main:first',
      focus: 'TODO: short title of the first judgment',
      statement: 'TODO: the conclusion you stand behind, in your own words',
      applies_when: 'TODO: the situation in which this judgment applies',
      boundaries: 'TODO: where this judgment stops applying (or remove this field)',
      method: 'feeling',
    }],
  };
}

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const isText = v => typeof v === 'string' && v.trim() !== '';
const todo = v => typeof v === 'string' && /^TODO\b/.test(v.trim());

function isWellFormedString(value) {
  if (typeof value !== 'string') return false;
  if (typeof value.isWellFormed === 'function') return value.isWellFormed();
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function isCoreIdentifier(value) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() === '') return false;
  if (!isWellFormedString(value)) return false;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return false;
  return utf8Encoder.encode(value).length <= 256;
}

function isValidSemanticValue(sv, depth = 0) {
  if (depth > 32 || !isObj(sv) || typeof sv.kind !== 'string') return false;
  const keys = Object.keys(sv);
  if (sv.kind === 'null') return keys.length === 2 && sv.value === null;
  if (sv.kind === 'boolean') return keys.length === 2 && typeof sv.value === 'boolean';
  if (sv.kind === 'number') return keys.length === 2 && typeof sv.value === 'number' && Number.isFinite(sv.value);
  if (sv.kind === 'text') return keys.length === 2 && typeof sv.value === 'string' && isWellFormedString(sv.value);
  if (sv.kind === 'list') return keys.length === 2 && Array.isArray(sv.items) && sv.items.every(item => isValidSemanticValue(item, depth + 1));
  if (sv.kind === 'record') {
    if (keys.length !== 2 || !Array.isArray(sv.fields)) return false;
    const seenFieldNames = new Set();
    for (const f of sv.fields) {
      if (!isObj(f) || Object.keys(f).length !== 2 || !isCoreIdentifier(f.name) || seenFieldNames.has(f.name) || !isValidSemanticValue(f.value, depth + 1)) {
        return false;
      }
      seenFieldNames.add(f.name);
    }
    return true;
  }
  return false;
}

function toSemanticValue(val, depth = 0) {
  if (depth > 32) throw new Error('KDNA_EXTENSION_VALUE_TOO_DEEP');
  if (isValidSemanticValue(val)) return val;
  if (val === null) return { kind: 'null', value: null };
  if (typeof val === 'boolean') return { kind: 'boolean', value: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw new Error('KDNA_EXTENSION_VALUE_INVALID');
    return { kind: 'number', value: val };
  }
  if (typeof val === 'string') {
    if (!isWellFormedString(val)) throw new Error('KDNA_EXTENSION_VALUE_INVALID');
    return { kind: 'text', value: val };
  }
  if (Array.isArray(val)) {
    return { kind: 'list', items: val.map(item => toSemanticValue(item, depth + 1)) };
  }
  if (isObj(val)) {
    const fields = [];
    for (const [name, entry] of Object.entries(val)) {
      if (entry === undefined) continue;
      if (!isCoreIdentifier(name)) throw new Error('KDNA_EXTENSION_FIELD_INVALID');
      fields.push({ name, value: toSemanticValue(entry, depth + 1) });
    }
    return { kind: 'record', fields };
  }
  throw new Error('KDNA_EXTENSION_VALUE_INVALID');
}

function fromSemanticValue(sv, depth = 0) {
  if (depth > 32 || !isObj(sv)) return sv;
  if (sv.kind === 'null') return null;
  if (sv.kind === 'boolean' || sv.kind === 'number' || sv.kind === 'text') return sv.value;
  if (sv.kind === 'list' && Array.isArray(sv.items)) return sv.items.map(item => fromSemanticValue(item, depth + 1));
  if (sv.kind === 'record' && Array.isArray(sv.fields)) {
    const out = {};
    for (const field of sv.fields) {
      if (isObj(field) && typeof field.name === 'string') {
        out[field.name] = fromSemanticValue(field.value, depth + 1);
      }
    }
    return out;
  }
  return sv;
}

function diag(field, code, message, hint) { return { field, code, message, hint }; }

function typoHint(key, map, allowedList) {
  const suggestion = Object.hasOwn(map, key) ? map[key] : null;
  const base = `Allowed: ${allowedList.join(', ')}.`;
  return suggestion ? `Did you mean ${suggestion.startsWith('top-level') || suggestion.includes('"') ? suggestion : `"${suggestion}"`}? ${base}` : base;
}

function validateStringList(out, field, value, itemLabel) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some(item => !isText(item))) {
    out.push(diag(field, 'invalid_value', `${field} must be an array of non-empty strings.`, `Provide ["${itemLabel}"] or omit ${field}.`));
    return;
  }
  value.forEach((item, idx) => {
    if (todo(item)) out.push(diag(`${field}[${idx}]`, 'placeholder_not_replaced', `${field}[${idx}] still holds a TODO placeholder.`, `Replace it with ${itemLabel}.`));
  });
}

function hasBoundaryValue(value) {
  if (isText(value)) return !todo(value);
  if (isObj(value)) return isText(value.statement) && !todo(value.statement);
  if (Array.isArray(value)) return value.length > 0 && value.some(item => hasBoundaryValue(item));
  return false;
}

function validateDraftBoundaries(out, field, value, need, removeHint) {
  if (value === undefined || value === null) return;
  if (typeof value === 'string') {
    if (!isText(value)) out.push(diag(field, 'invalid_value', `${field} must be non-empty text, {statement, effect?}, an array of those, or null.`, removeHint));
    else if (todo(value)) out.push(diag(field, 'placeholder_not_replaced', `${field} still holds the scaffold TODO placeholder.`, removeHint));
    return;
  }
  const validateOne = (entry, entryField) => {
    if (typeof entry === 'string') {
      if (!isText(entry)) out.push(diag(entryField, 'invalid_value', `${entryField} must be non-empty text or {statement, effect?}.`, removeHint));
      else if (todo(entry)) out.push(diag(entryField, 'placeholder_not_replaced', `${entryField} still holds a TODO placeholder.`, removeHint));
      return;
    }
    if (!isObj(entry)) {
      out.push(diag(entryField, 'invalid_value', `${entryField} must be a non-empty string or {statement, effect?}.`, 'Use {statement:"...", effect:"limit"|"exclude"|"out_of_domain"}.'));
      return;
    }
    need(`${entryField}.statement`, entry.statement, 'the boundary statement');
    if (entry.effect !== undefined && (typeof entry.effect !== 'string' || !BOUNDARY_EFFECTS.has(entry.effect))) {
      out.push(diag(`${entryField}.effect`, 'invalid_value', `${entryField}.effect must be one of: ${[...BOUNDARY_EFFECTS].join(', ')}.`, 'Use "limit", "exclude", or "out_of_domain".'));
    }
    const allowedBKeys = ['statement', 'effect'];
    for (const k of Object.keys(entry)) {
      if (!allowedBKeys.includes(k)) out.push(diag(`${entryField}.${k}`, 'unknown_field', `Unknown boundary field "${k}".`, `Allowed: ${allowedBKeys.join(', ')}.`));
    }
  };
  if (isObj(value)) {
    validateOne(value, field);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push(diag(field, 'invalid_value', `${field} must be a non-empty array when given as an array.`, removeHint));
      return;
    }
    value.forEach((entry, idx) => validateOne(entry, `${field}[${idx}]`));
    return;
  }
  out.push(diag(field, 'invalid_value', `${field} must be text, {statement, effect?}, an array of those, or null.`, removeHint));
}

function validateActorRefOrObject(out, field, value, actorIds, need) {
  if (value === undefined) return;
  if (typeof value === 'string') {
    if (!isText(value)) out.push(diag(field, 'invalid_value', `${field} must be an actor id string or {id?, name, kind?, statement?}.`, 'Reference an id from actors[] or provide {name, kind?}.'));
    else if (todo(value)) out.push(diag(field, 'placeholder_not_replaced', `${field} still holds a TODO placeholder.`, 'Reference an actor id or set {name, kind?}.'));
    else {
      const bare = value.startsWith('actor:') ? value.slice(6) : value;
      if (actorIds.size > 0 && !actorIds.has(value) && !actorIds.has(bare)) {
        out.push(diag(field, 'unknown_reference', `${field} "${value}" does not match any id in actors[].`, `Use one of: ${[...actorIds].join(', ')}, or pass {name, kind?}.`));
      }
    }
  } else if (isObj(value)) {
    need(`${field}.name`, value.name, `the ${field} name`);
    if (value.id !== undefined) {
      if (!isText(value.id)) out.push(diag(`${field}.id`, 'invalid_value', `${field}.id must be a non-empty string.`, 'Use e.g. "author" or omit id.'));
      else if (todo(value.id)) out.push(diag(`${field}.id`, 'placeholder_not_replaced', `${field}.id still holds a TODO placeholder.`, 'Replace it or omit id.'));
    }
    if (value.kind !== undefined && (typeof value.kind !== 'string' || !ACTOR_KINDS.has(value.kind))) {
      out.push(diag(`${field}.kind`, 'invalid_value', `${field}.kind must be one of: ${[...ACTOR_KINDS].join(', ')}.`, 'Use e.g. "person" or "organization".'));
    }
    if (value.statement !== undefined) {
      if (!isText(value.statement)) out.push(diag(`${field}.statement`, 'invalid_value', `${field}.statement must be a non-empty string.`, 'Write an attribution statement or omit statement.'));
      else if (todo(value.statement)) out.push(diag(`${field}.statement`, 'placeholder_not_replaced', `${field}.statement still holds a TODO placeholder.`, 'Replace it or omit statement.'));
    }
    const allowedKeys = ['id', 'name', 'kind', 'statement'];
    for (const k of Object.keys(value)) {
      if (!allowedKeys.includes(k)) out.push(diag(`${field}.${k}`, 'unknown_field', `Unknown ${field} field "${k}".`, `Allowed: ${allowedKeys.join(', ')}.`));
    }
  } else {
    out.push(diag(field, 'invalid_value', `${field} must be an actor id string or {id?, name, kind?, statement?}.`, 'Reference an id from actors[] or provide {name, kind?}.'));
  }
}

function validateDraftExceptions(out, field, list, boundariesField, boundariesValue, need) {
  if (list === undefined) return;
  if (!Array.isArray(list)) {
    out.push(diag(field, 'invalid_value', `${field} must be an array of exception objects.`, 'Use [{when:"...", then:"waive"}] or [{when:"...", then:"replace_boundary", replace_boundary:"..."}].'));
    return;
  }
  if (list.length > 0 && !hasBoundaryValue(boundariesValue)) {
    out.push(diag(boundariesField, 'missing_field', `${field} requires a non-empty ${boundariesField} declaration for those exceptions to qualify.`, `Add a ${boundariesField} statement on this ${boundariesField === 'boundaries' ? 'asset' : 'judgment'}.`));
  }
  const allowedExcKeys = ['when', 'statement', 'then', 'replace_boundary'];
  list.forEach((exc, eIdx) => {
    const ep = `${field}[${eIdx}]`;
    if (!isObj(exc)) {
      out.push(diag(ep, 'invalid_value', `${ep} must be an object.`, 'Use {when:"...", then:"waive"} or {when:"...", replace_boundary:"..."}.'));
      return;
    }
    need(`${ep}.when`, exc.when, 'the condition under which this exception applies');
    if (exc.statement !== undefined) {
      if (!isText(exc.statement)) out.push(diag(`${ep}.statement`, 'invalid_value', `${ep}.statement must be a non-empty string when provided.`, 'Write an exception summary or omit statement.'));
      else if (todo(exc.statement)) out.push(diag(`${ep}.statement`, 'placeholder_not_replaced', `${ep}.statement still holds a TODO placeholder.`, 'Replace it or omit statement.'));
    }
    const inferredThen = exc.then !== undefined ? exc.then : (exc.replace_boundary !== undefined ? 'replace_boundary' : 'waive');
    if (inferredThen !== 'waive' && inferredThen !== 'replace_boundary') {
      const hint = inferredThen === 'replace_limit'
        ? 'Use "replace_boundary" (not "replace_limit") together with replace_boundary: "...".'
        : 'Allowed values for then: "waive", "replace_boundary".';
      out.push(diag(`${ep}.then`, 'invalid_value', `${ep}.then must be "waive" or "replace_boundary".`, hint));
    } else if (inferredThen === 'replace_boundary') {
      need(`${ep}.replace_boundary`, exc.replace_boundary, 'the replacement boundary statement');
    } else if (exc.replace_boundary !== undefined) {
      out.push(diag(`${ep}.replace_boundary`, 'invalid_value', `${ep}.replace_boundary is only allowed when then is "replace_boundary".`, 'Set then: "replace_boundary" or remove replace_boundary.'));
    }
    for (const k of Object.keys(exc)) {
      if (!allowedExcKeys.includes(k)) {
        out.push(diag(`${ep}.${k}`, 'unknown_field', `Unknown exception field "${k}".`, typoHint(k, EXCEPTION_TYPOS, allowedExcKeys)));
      }
    }
  });
}

function validateDraft(draft) {
  const out = [];
  const need = (field, v, what, example) => {
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      out.push(diag(field, 'missing_field', `${field} is required but missing or empty.`, `Add ${what}${example ? `, e.g. ${example}` : ''}.`));
      return false;
    }
    if (todo(v)) out.push(diag(field, 'placeholder_not_replaced', `${field} still holds the scaffold TODO placeholder.`, `Replace it with ${what}.`));
    return true;
  };
  if (draft.format !== FORMAT) out.push(diag('format', 'bad_format', `format must be "${FORMAT}".`, `Set "format": "${FORMAT}".`));
  const a = draft.asset;
  if (!isObj(a)) out.push(diag('asset', 'missing_field', 'asset is required.', 'Add asset: {id,title,summary,language,version}.'));
  else {
    if (need('asset.id', a.id, 'a lowercase slug', '"team-update"') && typeof a.id === 'string' && !SLUG.test(a.id)) out.push(diag('asset.id', 'invalid_value', 'asset.id must be a lowercase slug (a-z, 0-9, . _ -).', 'Use e.g. "team-update".'));
    if (a.type !== undefined) {
      if (typeof a.type !== 'string' || !ASSET_TYPES.has(a.type)) out.push(diag('asset.type', 'invalid_value', `asset.type must be one of: ${[...ASSET_TYPES].join(', ')}.`, 'Use e.g. "domain" or "sample".'));
    }
    need('asset.title', a.title, 'a title');
    need('asset.summary', a.summary, 'a one-sentence summary');
    need('asset.language', a.language, 'a language tag', '"en"');
    if (need('asset.version', a.version, 'a semantic version', '"0.1.0"') && !SEMVER_PRERELEASE_RE.test(a.version)) out.push(diag('asset.version', 'invalid_value', 'asset.version must be valid SemVer (MAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH-prerelease).', 'Use e.g. "0.1.0", "1.3.0-dev", or "1.3.0-rc.1".'));
    if (a.asset_uid !== undefined) {
      if (!isText(a.asset_uid) || !isCoreIdentifier(a.asset_uid)) {
        out.push(diag('asset.asset_uid', 'invalid_value', 'asset.asset_uid must be a valid Core Identifier (non-empty string <= 256 UTF-8 bytes without control characters).', 'Use e.g. "uid:my-work-2026" or omit asset.asset_uid to default to "uid:<asset.id>".'));
      } else if (todo(a.asset_uid)) {
        out.push(diag('asset.asset_uid', 'placeholder_not_replaced', 'asset.asset_uid still holds a TODO placeholder.', 'Replace it with a stable asset_uid or omit asset.asset_uid.'));
      }
    }
    if (a.created_at !== undefined) {
      if (!(typeof a.created_at === 'string' && ISO.test(a.created_at))) {
        out.push(diag('asset.created_at', 'invalid_value', 'asset.created_at must be an ISO-8601 UTC timestamp.', 'Use e.g. "2026-01-01T00:00:00Z" or omit asset.created_at.'));
      }
    }
    if (a.judgment_version !== undefined) {
      if (!isText(a.judgment_version) || !isCoreIdentifier(a.judgment_version)) {
        out.push(diag('asset.judgment_version', 'invalid_value', 'asset.judgment_version must be a non-empty version identifier.', 'Use e.g. "0.1.0" or omit asset.judgment_version to match asset.version.'));
      } else if (todo(a.judgment_version)) {
        out.push(diag('asset.judgment_version', 'placeholder_not_replaced', 'asset.judgment_version still holds a TODO placeholder.', 'Replace it with a version string or omit asset.judgment_version.'));
      }
    }
    if (a.extensions !== undefined) {
      if (!Array.isArray(a.extensions)) {
        out.push(diag('asset.extensions', 'invalid_value', 'asset.extensions must be an array of non-critical extension objects {id, critical?, definition, value}.', 'Provide an array of extension objects or omit asset.extensions.'));
      } else {
        const extIds = new Set();
        const allowedExtKeys = new Set(['id', 'critical', 'definition', 'value']);
        a.extensions.forEach((ext, extIdx) => {
          const ep = `asset.extensions[${extIdx}]`;
          if (!isObj(ext)) {
            out.push(diag(ep, 'invalid_value', `${ep} must be an object {id, critical?, definition, value}.`, 'Provide {id, definition, value}.'));
            return;
          }
          if (need(`${ep}.id`, ext.id, 'an extension id', '"ext:custom"')) {
            if (!isCoreIdentifier(ext.id)) out.push(diag(`${ep}.id`, 'invalid_value', `${ep}.id must be a valid Core Identifier.`, 'Use e.g. "ext:custom".'));
            else if (extIds.has(ext.id)) out.push(diag(`${ep}.id`, 'duplicate_id', `Duplicate extension id "${ext.id}".`, 'Extension ids must be unique.'));
            else extIds.add(ext.id);
          }
          if (ext.critical !== undefined && ext.critical !== false) {
            out.push(diag(`${ep}.critical`, 'invalid_value', `${ep}.critical must be false (kdna.draft/1 only emits non-critical extensions).`, 'Set critical: false or omit critical.'));
          }
          need(`${ep}.definition`, ext.definition, 'an extension contract definition', '"kdna.custom.meta/1.0.0"');
          if (ext.value === undefined) {
            out.push(diag(`${ep}.value`, 'missing_field', `${ep}.value is required.`, 'Provide a JSON object/value or Core SemanticValue.'));
          } else {
            try { toSemanticValue(ext.value); }
            catch { out.push(diag(`${ep}.value`, 'invalid_value', `${ep}.value could not be encoded as a valid Core SemanticValue.`, 'Use JSON primitives, arrays, and plain objects with valid Identifier keys.')); }
          }
          for (const k of Object.keys(ext)) {
            if (!allowedExtKeys.has(k)) out.push(diag(`${ep}.${k}`, 'unknown_field', `Unknown extension field "${k}".`, 'Allowed: id, critical, definition, value.'));
          }
        });
      }
    }
    if (a.description !== undefined) {
      if (!isText(a.description)) out.push(diag('asset.description', 'invalid_value', 'asset.description must be a non-empty string.', 'Write a description or omit the field.'));
      else if (todo(a.description)) out.push(diag('asset.description', 'placeholder_not_replaced', 'asset.description still holds the scaffold TODO placeholder.', 'Replace it with the asset description, or omit the field.'));
    }
    if (a.keywords !== undefined) {
      if (!Array.isArray(a.keywords) || a.keywords.some(k => !isText(k))) out.push(diag('asset.keywords', 'invalid_value', 'asset.keywords must be an array of non-empty strings.', 'Use e.g. ["engineering", "review"].'));
      else a.keywords.forEach((k, idx) => { if (todo(k)) out.push(diag(`asset.keywords[${idx}]`, 'placeholder_not_replaced', `asset.keywords[${idx}] still holds a TODO placeholder.`, 'Replace it with a keyword.')); });
    }
    if (a.license !== undefined) {
      if (!isObj(a.license)) out.push(diag('asset.license', 'invalid_value', 'asset.license must be {identifier, uri?}.', 'Use e.g. {identifier:"CC-BY-4.0", uri:"https://creativecommons.org/licenses/by/4.0/"}.'));
      else {
        need('asset.license.identifier', a.license.identifier, 'a license identifier', '"CC-BY-4.0"');
        if (a.license.uri !== undefined) {
          if (!isText(a.license.uri)) out.push(diag('asset.license.uri', 'invalid_value', 'asset.license.uri must be a non-empty URI string.', 'Provide a valid URI or omit uri.'));
          else if (todo(a.license.uri)) out.push(diag('asset.license.uri', 'placeholder_not_replaced', 'asset.license.uri still holds a TODO placeholder.', 'Replace it with the license URI.'));
        }
        const allowedLicenseKeys = new Set(['identifier', 'uri']);
        for (const k of Object.keys(a.license)) if (!allowedLicenseKeys.has(k)) out.push(diag(`asset.license.${k}`, 'unknown_field', `Unknown asset.license field "${k}".`, 'Allowed: identifier, uri.'));
      }
    }
    if (a.provenance_mode !== undefined) {
      if (typeof a.provenance_mode !== 'string' || !PROVENANCE_MODES.has(a.provenance_mode)) {
        out.push(diag('asset.provenance_mode', 'invalid_value', `asset.provenance_mode must be one of: ${[...PROVENANCE_MODES].join(', ')}.`, 'Use "works", "research", "interview", or "personal".'));
      }
    }
    if (a.lineage !== undefined) {
      if (!Array.isArray(a.lineage)) {
        out.push(diag('asset.lineage', 'invalid_value', 'asset.lineage must be an array of {source_asset_id, source_version, relationship}.', 'Provide [] or [{source_asset_id:"asset:...", source_version:"1.0.0", relationship:"revised_from"}].'));
      } else {
        const allowedLineageKeys = new Set(['source_asset_id', 'source_version', 'relationship']);
        a.lineage.forEach((lin, lIdx) => {
          const lp = `asset.lineage[${lIdx}]`;
          if (!isObj(lin)) { out.push(diag(lp, 'invalid_value', `${lp} must be an object.`, 'Use {source_asset_id, source_version, relationship}.')); return; }
          need(`${lp}.source_asset_id`, lin.source_asset_id, 'the prior source_asset_id', '"asset:prior"');
          need(`${lp}.source_version`, lin.source_version, 'the prior source_version', '"1.0.0"');
          if (typeof lin.relationship === 'string') {
            need(`${lp}.relationship`, lin.relationship, 'a lineage relationship term', '"revised_from"');
          } else if (isObj(lin.relationship)) {
            need(`${lp}.relationship.term`, lin.relationship.term, 'a lineage relationship term', '"revised_from"');
          } else {
            out.push(diag(`${lp}.relationship`, 'invalid_value', `${lp}.relationship must be a non-empty term string or {term}.`, 'Use e.g. "revised_from" or {term:"revised_from"}.'));
          }
          for (const k of Object.keys(lin)) if (!allowedLineageKeys.has(k)) out.push(diag(`${lp}.${k}`, 'unknown_field', `Unknown lineage field "${k}".`, 'Allowed: source_asset_id, source_version, relationship.'));
        });
      }
    }
    if (a.history !== undefined) {
      if (!isObj(a.history)) {
        out.push(diag('asset.history', 'invalid_value', 'asset.history must be {coverage?, statement?, entries?}.', 'Provide history metadata or omit asset.history.'));
      } else {
        if (a.history.coverage !== undefined && (typeof a.history.coverage !== 'string' || !HISTORY_COVERAGES.has(a.history.coverage))) {
          out.push(diag('asset.history.coverage', 'invalid_value', 'asset.history.coverage must be "complete" or "partial".', 'Set coverage to "complete" or "partial".'));
        }
        if (a.history.statement !== undefined) {
          if (!isText(a.history.statement)) out.push(diag('asset.history.statement', 'invalid_value', 'asset.history.statement must be a non-empty string.', 'Write a history summary statement or omit it.'));
          else if (todo(a.history.statement)) out.push(diag('asset.history.statement', 'placeholder_not_replaced', 'asset.history.statement still holds a TODO placeholder.', 'Replace it with a history summary.'));
        }
        if (a.history.entries !== undefined) {
          if (!Array.isArray(a.history.entries)) {
            out.push(diag('asset.history.entries', 'invalid_value', 'asset.history.entries must be an array of revision entries.', 'Use [{version:"1.0.0", summary:"..."}].'));
          } else {
            const allowedEntryKeys = new Set(['id', 'version', 'judgment_version', 'at', 'summary', 'affected_refs', 'actor_refs', 'previous']);
            a.history.entries.forEach((entry, eIdx) => {
              const ep = `asset.history.entries[${eIdx}]`;
              if (!isObj(entry)) { out.push(diag(ep, 'invalid_value', `${ep} must be an object.`, 'Use {version, summary}.')); return; }
              need(`${ep}.version`, entry.version, 'the revision version', '"1.0.0"');
              need(`${ep}.summary`, entry.summary, 'a summary of what changed');
              if (entry.id !== undefined && !isText(entry.id)) out.push(diag(`${ep}.id`, 'invalid_value', `${ep}.id must be a non-empty string.`, 'Provide a revision id or omit id.'));
              if (entry.judgment_version !== undefined && !isText(entry.judgment_version)) out.push(diag(`${ep}.judgment_version`, 'invalid_value', `${ep}.judgment_version must be a non-empty version string.`, 'Provide a version string or omit judgment_version.'));
              if (entry.at !== undefined && !(typeof entry.at === 'string' && ISO.test(entry.at))) out.push(diag(`${ep}.at`, 'invalid_value', `${ep}.at must be an ISO-8601 UTC timestamp.`, 'Use e.g. "2026-01-01T00:00:00Z".'));
              if (entry.affected_refs !== undefined) {
                if (!Array.isArray(entry.affected_refs) || !entry.affected_refs.length || entry.affected_refs.some(r => !(isText(r) || (isObj(r) && isText(r.kind) && isText(r.id))))) {
                  out.push(diag(`${ep}.affected_refs`, 'invalid_value', `${ep}.affected_refs must be a non-empty array of judgment ids or {kind, id} refs.`, 'Provide judgment ids or omit affected_refs to default to the asset.'));
                }
              }
              if (entry.actor_refs !== undefined && (!Array.isArray(entry.actor_refs) || entry.actor_refs.some(r => !isText(r)))) {
                out.push(diag(`${ep}.actor_refs`, 'invalid_value', `${ep}.actor_refs must be an array of actor id strings.`, 'Provide actor ids or omit actor_refs.'));
              }
              if (entry.previous !== undefined && !(isText(entry.previous) || (isObj(entry.previous) && entry.previous.kind === 'revision' && isText(entry.previous.id)))) {
                out.push(diag(`${ep}.previous`, 'invalid_value', `${ep}.previous must be a prior revision id string or {kind:"revision", id}.`, 'Use a prior revision id or omit previous.'));
              }
              for (const k of Object.keys(entry)) if (!allowedEntryKeys.has(k)) out.push(diag(`${ep}.${k}`, 'unknown_field', `Unknown history entry field "${k}".`, `Allowed: ${[...allowedEntryKeys].join(', ')}.`));
            });
          }
        }
        const allowedHistoryKeys = new Set(['coverage', 'statement', 'entries']);
        for (const k of Object.keys(a.history)) if (!allowedHistoryKeys.has(k)) out.push(diag(`asset.history.${k}`, 'unknown_field', `Unknown asset.history field "${k}".`, 'Allowed: coverage, statement, entries.'));
      }
    }
    const allowedAssetKeys = new Set(['id', 'asset_uid', 'type', 'title', 'summary', 'language', 'version', 'judgment_version', 'created_at', 'description', 'keywords', 'license', 'lineage', 'history', 'provenance_mode', 'extensions']);
    for (const k of Object.keys(a)) if (!allowedAssetKeys.has(k)) out.push(diag(`asset.${k}`, 'unknown_field', `Unknown asset field "${k}".`, `Allowed: ${[...allowedAssetKeys].join(', ')}.`));
  }
  need('scope', draft.scope, 'a scope sentence');
  need('highest_question', draft.highest_question, 'the question this asset answers');
  validateDraftBoundaries(out, 'boundaries', draft.boundaries, need, 'Write the limits as one sentence, {statement, effect?}, an array of those, or set null.');
  validateDraftExceptions(out, 'exceptions', draft.exceptions, 'boundaries', draft.boundaries, need);
  validateStringList(out, 'misuse', draft.misuse, 'foreseeable misuse warning');
  validateStringList(out, 'worldview', draft.worldview, 'shared worldview premise');
  validateStringList(out, 'value_order', draft.value_order, 'ranked value priority');
  const actorIds = new Set();
  if (!Array.isArray(draft.actors) || !draft.actors.length) out.push(diag('actors', 'missing_field', 'actors needs at least one actor.', 'Add actors: [{id:"author",name:"Your name"}].'));
  else draft.actors.forEach((x, i) => {
    if (!isObj(x)) { out.push(diag(`actors[${i}]`, 'invalid_value', 'actor must be an object.', 'Use {id,name}.')); return; }
    need(`actors[${i}].id`, x.id, 'an actor id', '"author"'); need(`actors[${i}].name`, x.name, 'the actor name');
    if (x.kind !== undefined && (typeof x.kind !== 'string' || !ACTOR_KINDS.has(x.kind))) {
      out.push(diag(`actors[${i}].kind`, 'invalid_value', `actors[${i}].kind must be one of: ${[...ACTOR_KINDS].join(', ')}.`, 'Use e.g. "person" or "organization".'));
    }
    if (isText(x.id)) { if (actorIds.has(x.id)) out.push(diag(`actors[${i}].id`, 'duplicate_id', `Duplicate actor id "${x.id}".`, 'Actor ids must be unique.')); actorIds.add(x.id); }
  });
  validateActorRefOrObject(out, 'creator', draft.creator, actorIds, need);
  validateActorRefOrObject(out, 'rights_holder', draft.rights_holder, actorIds, need);
  const sourceIds = new Set();
  if (draft.sources !== undefined) {
    if (!Array.isArray(draft.sources)) {
      out.push(diag('sources', 'invalid_value', 'sources must be an array of {id, name?, title?, identity, version?, digest?, uri?, source_kind?, anchor?, lineage?}.', 'Add sources: [{id:"src:1", identity:"..."}] or omit sources.'));
    } else {
      const allowedSourceKeys = ['id', 'name', 'title', 'identity', 'version', 'uri', 'digest', 'source_kind', 'anchor', 'lineage'];
      const allowedSourceLineageKeys = ['source_asset_id', 'source_version', 'judgment_id', 'author', 'license', 'license_uri', 'changes'];
      draft.sources.forEach((s, sIdx) => {
        const sp = `sources[${sIdx}]`;
        if (!isObj(s)) { out.push(diag(sp, 'invalid_value', `${sp} must be an object.`, 'Use {id, identity}.')); return; }
        if (need(`${sp}.id`, s.id, 'a source id', '"src:1"')) {
          if (sourceIds.has(s.id)) out.push(diag(`${sp}.id`, 'duplicate_id', `Duplicate source id "${s.id}".`, 'Source ids must be unique.'));
          sourceIds.add(s.id);
        }
        need(`${sp}.identity`, s.identity, 'a source citation or identity');
        for (const optKey of ['name', 'title', 'version', 'uri', 'source_kind', 'anchor']) {
          if (s[optKey] !== undefined) {
            if (!isText(s[optKey])) out.push(diag(`${sp}.${optKey}`, 'invalid_value', `${sp}.${optKey} must be a non-empty string when provided.`, `Provide ${optKey} or omit it.`));
            else if (todo(s[optKey])) out.push(diag(`${sp}.${optKey}`, 'placeholder_not_replaced', `${sp}.${optKey} still holds a TODO placeholder.`, `Replace ${optKey} or omit it.`));
            else if ((optKey === 'version' || optKey === 'source_kind') && !isCoreIdentifier(s[optKey])) {
              out.push(diag(`${sp}.${optKey}`, 'invalid_value', `${sp}.${optKey} must be a valid Core Identifier.`, `Provide a valid ${optKey} or omit it.`));
            }
          }
        }
        if (s.digest !== undefined) {
          if (typeof s.digest !== 'string' || !DIGEST_RE.test(s.digest)) {
            out.push(diag(`${sp}.digest`, 'invalid_value', `${sp}.digest must be a lowercase "sha256:<64-hex>" digest.`, 'Use e.g. "sha256:0123..." or omit digest.'));
          }
        }
        if (s.lineage !== undefined) {
          if (!isObj(s.lineage) || Object.keys(s.lineage).length === 0) {
            out.push(diag(`${sp}.lineage`, 'invalid_value', `${sp}.lineage must be a non-empty object.`, `Allowed keys: ${allowedSourceLineageKeys.join(', ')}.`));
          } else {
            for (const lk of Object.keys(s.lineage)) {
              if (!allowedSourceLineageKeys.includes(lk)) {
                out.push(diag(`${sp}.lineage.${lk}`, 'unknown_field', `Unknown source lineage field "${lk}".`, `Allowed: ${allowedSourceLineageKeys.join(', ')}.`));
              } else if (s.lineage[lk] !== undefined) {
                if (!isText(s.lineage[lk])) out.push(diag(`${sp}.lineage.${lk}`, 'invalid_value', `${sp}.lineage.${lk} must be a non-empty string.`, `Provide ${lk} or omit it.`));
                else if (todo(s.lineage[lk])) out.push(diag(`${sp}.lineage.${lk}`, 'placeholder_not_replaced', `${sp}.lineage.${lk} still holds a TODO placeholder.`, `Replace ${lk} or omit it.`));
              }
            }
          }
        }
        for (const k of Object.keys(s)) {
          if (!allowedSourceKeys.includes(k)) out.push(diag(`${sp}.${k}`, 'unknown_field', `Unknown source field "${k}".`, `Allowed: ${allowedSourceKeys.join(', ')}.`));
        }
      });
    }
  }
  const table = roleTable();
  const allowedJudgmentDraftKeys = [
    'id', 'focus', 'form', 'statement', 'formation_rule', 'applies_when',
    'boundaries', 'exceptions', 'misuse', 'method', 'answer_kind', 'answer_other',
    'reasons', 'source_refs', 'example', 'examples', 'lifecycle',
  ];
  const allowedJudgmentDraftKeySet = new Set(allowedJudgmentDraftKeys);
  const declaredJudgmentIds = new Set(
    Array.isArray(draft.judgments)
      ? draft.judgments.filter(j => isObj(j) && isText(j.id)).map(j => j.id)
      : [],
  );
  const judgmentIds = new Set();
  if (!Array.isArray(draft.judgments) || !draft.judgments.length) out.push(diag('judgments', 'missing_field', 'judgments needs at least one judgment.', 'Add judgments: [{id,focus,statement,applies_when}].'));
  else {
    draft.judgments.forEach((j, i) => {
      const p = `judgments[${i}]`;
      if (!isObj(j)) { out.push(diag(p, 'invalid_value', 'judgment must be an object.', 'Use {id,focus,statement,applies_when}.')); return; }
      if (need(`${p}.id`, j.id, 'a judgment id', '"main:first"')) { if (judgmentIds.has(j.id)) out.push(diag(`${p}.id`, 'duplicate_id', `Duplicate judgment id "${j.id}".`, 'Judgment ids must be unique.')); judgmentIds.add(j.id); }
      need(`${p}.focus`, j.focus, 'a short focus title');
      const form = j.form === undefined ? 'conclusion' : j.form;
      if (form !== 'conclusion' && form !== 'rule') {
        out.push(diag(`${p}.form`, 'invalid_value', `${p}.form must be "conclusion" or "rule".`, 'Set form to "conclusion" (default) or "rule".'));
      }
      if (form === 'rule') {
        if (j.formation_rule === undefined || j.formation_rule === null) {
          out.push(diag(`${p}.formation_rule`, 'missing_field', `${p}.formation_rule is required when form is "rule".`, 'Provide formation_rule as a string or {statement, conditions?: [...]}.'));
        } else if (typeof j.formation_rule === 'string') {
          need(`${p}.formation_rule`, j.formation_rule, 'a formation rule statement');
        } else if (isObj(j.formation_rule)) {
          need(`${p}.formation_rule.statement`, j.formation_rule.statement, 'a formation rule statement');
          validateStringList(out, `${p}.formation_rule.conditions`, j.formation_rule.conditions, 'rule trigger condition');
          const allowedFrKeys = ['statement', 'conditions'];
          for (const k of Object.keys(j.formation_rule)) {
            if (!allowedFrKeys.includes(k)) out.push(diag(`${p}.formation_rule.${k}`, 'unknown_field', `Unknown formation_rule field "${k}".`, `Allowed: ${allowedFrKeys.join(', ')}.`));
          }
        } else {
          out.push(diag(`${p}.formation_rule`, 'invalid_value', `${p}.formation_rule must be a string or {statement, conditions?: string[]}.`, 'Write the rule statement directly or as {statement, conditions}.'));
        }
        if (j.statement !== undefined) {
          if (!isText(j.statement)) out.push(diag(`${p}.statement`, 'invalid_value', `${p}.statement must be a non-empty string when provided.`, 'Write the rule expression or omit statement to reuse formation_rule.statement.'));
          else if (todo(j.statement)) out.push(diag(`${p}.statement`, 'placeholder_not_replaced', `${p}.statement still holds a TODO placeholder.`, 'Replace it with the rule expression.'));
        }
      } else {
        need(`${p}.statement`, j.statement, 'the authored conclusion');
        if (j.formation_rule !== undefined) {
          out.push(diag(`${p}.formation_rule`, 'invalid_value', `${p}.formation_rule is only allowed when form is "rule".`, 'Set form: "rule" or remove formation_rule.'));
        }
      }
      need(`${p}.applies_when`, j.applies_when, 'when this judgment applies');
      validateDraftBoundaries(out, `${p}.boundaries`, j.boundaries, need, 'Write one sentence, {statement, effect?}, an array of those, or remove the field.');
      validateDraftExceptions(out, `${p}.exceptions`, j.exceptions, `${p}.boundaries`, j.boundaries, need);
      validateStringList(out, `${p}.misuse`, j.misuse, 'foreseeable misuse warning');
      if (j.answer_kind !== undefined) {
        if (j.answer_kind === 'composite') {
          out.push(diag(`${p}.answer_kind`, 'invalid_value', `${p}.answer_kind "composite" is not supported in kdna.draft/1.`, 'Use a single answer_kind in kdna.draft/1, or author answer_parts + record result_contract in full authored JSON.'));
        } else if (typeof j.answer_kind !== 'string' || !ANSWER_KINDS.has(j.answer_kind)) {
          out.push(diag(`${p}.answer_kind`, 'invalid_value', `${p}.answer_kind must be one of Core's allowed answer kinds.`, `Allowed: ${[...ANSWER_KINDS].join(', ')}.`));
        }
      }
      if (j.answer_kind === 'other') {
        if (j.answer_other === undefined || j.answer_other === null) {
          out.push(diag(`${p}.answer_other`, 'missing_field', `${p}.answer_other is required when answer_kind is "other".`, 'Pass a concise explanation string (auto-expanded) or {name, definition, exclusion_reason}.'));
        } else if (typeof j.answer_other === 'string') {
          need(`${p}.answer_other`, j.answer_other, 'why this question stays open or outside standard answer kinds');
        } else if (isObj(j.answer_other)) {
          need(`${p}.answer_other.name`, j.answer_other.name, 'a short label for this answer kind');
          need(`${p}.answer_other.definition`, j.answer_other.definition, 'what this open/other answer represents');
          need(`${p}.answer_other.exclusion_reason`, j.answer_other.exclusion_reason, 'why standard answer kinds do not fit');
          const allowedAoKeys = ['name', 'definition', 'exclusion_reason'];
          for (const k of Object.keys(j.answer_other)) {
            if (!allowedAoKeys.includes(k)) out.push(diag(`${p}.answer_other.${k}`, 'unknown_field', `Unknown answer_other field "${k}".`, `Allowed: ${allowedAoKeys.join(', ')}.`));
          }
        } else {
          out.push(diag(`${p}.answer_other`, 'invalid_value', `${p}.answer_other must be a non-empty string or {name, definition, exclusion_reason}.`, 'Write a short explanation string or full 3-key object.'));
        }
      } else if (j.answer_other !== undefined) {
        out.push(diag(`${p}.answer_other`, 'invalid_value', `${p}.answer_other is only allowed when answer_kind is "other".`, 'Set answer_kind: "other" or remove answer_other.'));
      }
      const m = j.method === undefined ? 'other' : j.method;
      const term = typeof m === 'string' ? m : m?.term;
      const roles = table && typeof term === 'string' ? table.roles?.[term] : null;
      if (typeof term !== 'string' || (table && !roles)) out.push(diag(`${p}.method`, 'invalid_method', `Unknown method${typeof term === 'string' ? ` "${term}"` : ''}.`, table ? `Use one of: ${Object.keys(table.roles).join(', ')}.` : 'Use a Core method term.'));
      else if (typeof m === 'string' && term !== 'feeling' && term !== 'other') {
        const singleRole = SINGLE_ROLE_METHOD_DEFAULTS[term];
        const reqSnippet = roles.required.map(r => `"${englishAliasFor(term, r) ?? r}":"..."`).join(', ');
        const hint = singleRole
          ? `Use method: {term:"${term}", summary:"..."} (1-role shorthand) or method: {term:"${term}", roles:{${reqSnippet}}}.`
          : `Use method: {term:"${term}", roles:{${reqSnippet}}}, or set method: "other" when those roles were not stated.`;
        out.push({
          ...diag(`${p}.method`, 'method_roles_required', `Method "${term}" needs its roles written out.`, hint),
          missing_roles: [...roles.required],
          expected_roles: [...roles.required],
        });
      } else if (isObj(m)) {
        const allowedMethodKeys = new Set(['term', 'roles', 'summary', 'other']);
        for (const mk of Object.keys(m)) {
          if (!allowedMethodKeys.has(mk)) {
            out.push(diag(`${p}.method.${mk}`, 'unknown_field', `Unknown method field "${mk}".`, 'Allowed: term, roles, summary, other.'));
          }
        }
        const singleRoleKey = SINGLE_ROLE_METHOD_DEFAULTS[term] ?? (term === 'other' ? 'method_description' : null);
        if (m.summary !== undefined) {
          if (!isText(m.summary)) {
            out.push(diag(`${p}.method.summary`, 'invalid_value', `${p}.method.summary must be a non-empty string when provided.`, 'Provide a concise method summary or use method.roles.'));
          } else if (todo(m.summary)) {
            out.push(diag(`${p}.method.summary`, 'placeholder_not_replaced', `${p}.method.summary still holds a TODO placeholder.`, 'Replace it with the authored method statement.'));
          }
        }
        const rawGiven = isObj(m.roles) ? { ...m.roles } : {};
        if (singleRoleKey && isText(m.summary) && !Object.hasOwn(rawGiven, singleRoleKey) && !Object.hasOwn(rawGiven, chineseLabelFor(term, singleRoleKey) ?? '')) {
          if (term === 'other' && Object.keys(rawGiven).length === 0) {
            // Merge 1-field summary onto default unstated other roles at compile time; satisfy validation cleanly.
            rawGiven.method_description = m.summary;
            rawGiven.basis = m.summary;
            rawGiven.relation = m.summary;
          } else {
            rawGiven[singleRoleKey] = m.summary;
          }
        }
        const { normalized, duplicates } = resolveDraftRoles(term, rawGiven);
        if (duplicates.length) {
          out.push(diag(`${p}.method.roles`, 'duplicate_method_roles',
            `Method "${term}" specifies the same role more than once: ${duplicates.map(d => `${d.role} (via ${d.keys.join(', ')})`).join('; ')}.`,
            DUPLICATE_ROLE_FIX_HINT));
        }
        const missing = roles.required.filter(r => !isText(normalized[r]));
        if (missing.length) {
          const missingLabels = missing.map(r => formatRoleLabel(term, r));
          const addSnippet = missing.map(r => `"${englishAliasFor(term, r) ?? r}":"..."`).join(', ');
          const optLabels = roles.optional.map(r => formatRoleLabel(term, r)).join(', ');
          const summaryNote = m.summary !== undefined && !singleRoleKey
            ? ` Multi-role method "${term}" does not expand from a single summary (never fabricates unstated IR roles); supply distinct roles or use method: "other".`
            : '';
          out.push({
            ...diag(`${p}.method.roles`, 'method_roles_missing', `Method "${term}" is missing required roles: ${missingLabels.join(', ')}.`, `Add roles ${addSnippet}. Optional: ${optLabels}.${summaryNote}`),
            missing_roles: missing,
            expected_roles: [...roles.required],
          });
        }
        const allowedCanonical = new Set([...roles.required, ...roles.optional]);
        const zhToEn = ROLE_ALIASES_ZH[term] ?? {};
        const unknown = Object.keys(isObj(m.roles) ? m.roles : {}).filter(rk => !allowedCanonical.has(Object.hasOwn(zhToEn, rk) ? zhToEn[rk] : rk));
        if (unknown.length) {
          const allowedLabels = [...roles.required, ...roles.optional].map(r => formatRoleLabel(term, r)).join(', ');
          out.push(diag(`${p}.method.roles`, 'method_roles_unknown', `Method "${term}" has unknown roles: ${unknown.join(', ')}.`, `Allowed: ${allowedLabels}.`));
        }
        if (m.other !== undefined) {
          if (term !== 'other') out.push(diag(`${p}.method.other`, 'invalid_value', `${p}.method.other is only allowed when method.term is "other".`, 'Remove method.other or set method.term to "other".'));
          else if (!isObj(m.other)) out.push(diag(`${p}.method.other`, 'invalid_value', `${p}.method.other must be {name, definition, exclusion_reason}.`, 'Provide name, definition, and exclusion_reason, or omit method.other to use the default unstated-method definition.'));
          else {
            need(`${p}.method.other.name`, m.other.name, 'a short method name');
            need(`${p}.method.other.definition`, m.other.definition, 'a definition of this method');
            need(`${p}.method.other.exclusion_reason`, m.other.exclusion_reason, 'why standard method terms do not fit');
          }
        }
        for (const [rk, rv] of Object.entries(isObj(m.roles) ? m.roles : {})) {
          if (todo(rv)) out.push(diag(`${p}.method.roles.${rk}`, 'placeholder_not_replaced', `${p}.method.roles.${rk} still holds the scaffold TODO placeholder.`, `Replace it with the authored "${rk}" statement.`));
        }
      }
      if (j.lifecycle !== undefined) {
        const validateSupersededTargets = (targets, fieldBase) => {
          if (!Array.isArray(targets)) {
            out.push(diag(fieldBase, 'invalid_value', `${fieldBase} must be an array of judgment ids or {judgment_id, asset?} objects.`, 'Use e.g. ["judgment:next"] or [].'));
            return;
          }
          const seenTargets = new Set();
          targets.forEach((t, tIdx) => {
            const tp = `${fieldBase}[${tIdx}]`;
            if (typeof t === 'string') {
              if (!isText(t) || !isCoreIdentifier(t)) out.push(diag(tp, 'invalid_value', `${tp} must be a non-empty judgment id.`, 'Reference a replacement judgment id.'));
              else if (t === j.id) out.push(diag(tp, 'invalid_value', `${tp} cannot supersede judgment "${j.id}" with itself.`, 'Name a distinct replacement judgment id.'));
              else if (declaredJudgmentIds.size > 0 && !declaredJudgmentIds.has(t)) out.push(diag(tp, 'unknown_reference', `${tp} "${t}" does not match any judgment id in this draft.`, `Use one of: ${[...declaredJudgmentIds].join(', ')}, or specify an external {judgment_id, asset}.`));
              const tKey = `local:${t}`;
              if (seenTargets.has(tKey)) out.push(diag(tp, 'duplicate_reference', `Duplicate superseded_by target "${t}".`, 'List each replacement target at most once.'));
              seenTargets.add(tKey);
            } else if (isObj(t)) {
              const allowedTKeys = new Set(['judgment_id', 'asset']);
              for (const tk of Object.keys(t)) if (!allowedTKeys.has(tk)) out.push(diag(`${tp}.${tk}`, 'unknown_field', `Unknown superseded_by target field "${tk}".`, 'Allowed: judgment_id, asset.'));
              if (need(`${tp}.judgment_id`, t.judgment_id, 'the replacement judgment_id') && !isCoreIdentifier(t.judgment_id)) {
                out.push(diag(`${tp}.judgment_id`, 'invalid_value', `${tp}.judgment_id must be a valid Core Identifier.`, 'Provide a valid judgment_id.'));
              }
              let isLocalTarget = t.asset === undefined;
              if (t.asset !== undefined) {
                if (!isObj(t.asset)) out.push(diag(`${tp}.asset`, 'invalid_value', `${tp}.asset must be {asset_id, asset_version, judgment_version?}.`, 'Provide asset identity or omit asset for a same-asset judgment.'));
                else {
                  const allowedAKeys = new Set(['asset_id', 'asset_version', 'judgment_version']);
                  for (const ak of Object.keys(t.asset)) if (!allowedAKeys.has(ak)) out.push(diag(`${tp}.asset.${ak}`, 'unknown_field', `Unknown target asset field "${ak}".`, 'Allowed: asset_id, asset_version, judgment_version.'));
                  need(`${tp}.asset.asset_id`, t.asset.asset_id, 'the target asset_id', '"asset:next"');
                  need(`${tp}.asset.asset_version`, t.asset.asset_version, 'the target asset_version', '"1.0.0"');
                  if (t.asset.judgment_version !== undefined && !isText(t.asset.judgment_version)) {
                    out.push(diag(`${tp}.asset.judgment_version`, 'invalid_value', `${tp}.asset.judgment_version must be a non-empty string.`, 'Provide judgment_version or omit it.'));
                  }
                  const selfAssetId = isObj(a) && isText(a.id) ? `asset:${a.id}` : null;
                  const selfVer = isObj(a) && isText(a.version) ? a.version : null;
                  if (selfAssetId && t.asset.asset_id === selfAssetId && (!selfVer || t.asset.asset_version === selfVer)) {
                    isLocalTarget = true;
                  }
                }
              }
              if (isLocalTarget && isText(t.judgment_id)) {
                if (t.judgment_id === j.id) out.push(diag(`${tp}.judgment_id`, 'invalid_value', `${tp}.judgment_id cannot supersede "${j.id}" with itself.`, 'Name a distinct replacement judgment id.'));
                else if (declaredJudgmentIds.size > 0 && !declaredJudgmentIds.has(t.judgment_id)) {
                  out.push(diag(`${tp}.judgment_id`, 'unknown_reference', `${tp}.judgment_id "${t.judgment_id}" does not match any judgment id in this draft.`, `Use one of: ${[...declaredJudgmentIds].join(', ')}.`));
                }
              }
              const tKey = `${isObj(t.asset) ? `${t.asset.asset_id}@${t.asset.asset_version}` : 'local'}:${t.judgment_id}`;
              if (seenTargets.has(tKey)) out.push(diag(tp, 'duplicate_reference', `Duplicate superseded_by target "${t.judgment_id}".`, 'List each replacement target at most once.'));
              seenTargets.add(tKey);
            } else {
              out.push(diag(tp, 'invalid_value', `${tp} must be a judgment id string or {judgment_id, asset?}.`, 'Provide a judgment id string.'));
            }
          });
        };
        if (typeof j.lifecycle === 'string') {
          if (!LIFECYCLE_STATUSES.has(j.lifecycle)) {
            out.push(diag(`${p}.lifecycle`, 'invalid_value', `${p}.lifecycle must be one of: ${[...LIFECYCLE_STATUSES].join(', ')}.`, 'Use "active", "superseded", "withdrawn", or "deprecated", or pass {status, statement?, superseded_by?}.'));
          }
        } else if (isObj(j.lifecycle)) {
          if (typeof j.lifecycle.status !== 'string' || !LIFECYCLE_STATUSES.has(j.lifecycle.status)) {
            out.push(diag(`${p}.lifecycle.status`, 'invalid_value', `${p}.lifecycle.status must be one of: ${[...LIFECYCLE_STATUSES].join(', ')}.`, 'Set status to "active", "superseded", "withdrawn", or "deprecated".'));
          }
          if (j.lifecycle.statement !== undefined) {
            if (!isText(j.lifecycle.statement)) out.push(diag(`${p}.lifecycle.statement`, 'invalid_value', `${p}.lifecycle.statement must be a non-empty string.`, 'Provide a lifecycle note or omit statement.'));
            else if (todo(j.lifecycle.statement)) out.push(diag(`${p}.lifecycle.statement`, 'placeholder_not_replaced', `${p}.lifecycle.statement still holds a TODO placeholder.`, 'Replace it or omit statement.'));
          }
          if (j.lifecycle.superseded_by !== undefined) {
            validateSupersededTargets(j.lifecycle.superseded_by, `${p}.lifecycle.superseded_by`);
          }
          const allowedLcKeys = new Set(['status', 'statement', 'superseded_by']);
          for (const lk of Object.keys(j.lifecycle)) {
            if (!allowedLcKeys.has(lk)) out.push(diag(`${p}.lifecycle.${lk}`, 'unknown_field', `Unknown lifecycle field "${lk}".`, 'Allowed: status, statement, superseded_by.'));
          }
        } else {
          out.push(diag(`${p}.lifecycle`, 'invalid_value', `${p}.lifecycle must be a lifecycle status string or {status, statement?, superseded_by?}.`, 'Use "withdrawn" or {status:"superseded", superseded_by:["..."]}.'));
        }
      }
      if (j.reasons !== undefined) {
        if (!Array.isArray(j.reasons)) {
          out.push(diag(`${p}.reasons`, 'invalid_value', `${p}.reasons must be an array of non-empty strings or {statement, role?} objects.`, 'Provide ["authored rationale"] or [{statement:"...", role:"support"|"counter"|"qualification"|"calibration"}] or omit reasons.'));
        } else {
          const allowedReasonKeys = ['statement', 'role'];
          j.reasons.forEach((r, rIdx) => {
            const rp = `${p}.reasons[${rIdx}]`;
            if (typeof r === 'string') {
              if (!isText(r)) out.push(diag(rp, 'invalid_value', `${rp} must be a non-empty string or {statement, role?}.`, 'Provide an authored rationale or omit reasons.'));
              else if (todo(r)) out.push(diag(rp, 'placeholder_not_replaced', `${rp} still holds a TODO placeholder.`, 'Replace it with an authored rationale or omit reasons.'));
            } else if (isObj(r)) {
              need(`${rp}.statement`, r.statement, 'the rationale statement');
              if (r.role !== undefined && (typeof r.role !== 'string' || !REASON_ROLES.has(r.role))) {
                out.push(diag(`${rp}.role`, 'invalid_value', `${rp}.role must be one of: ${[...REASON_ROLES].join(', ')}.`, 'Use "support", "counter", "qualification", or "calibration".'));
              }
              for (const k of Object.keys(r)) {
                if (!allowedReasonKeys.includes(k)) out.push(diag(`${rp}.${k}`, 'unknown_field', `Unknown reason field "${k}".`, `Allowed: ${allowedReasonKeys.join(', ')}.`));
              }
            } else {
              out.push(diag(rp, 'invalid_value', `${rp} must be a non-empty string or {statement, role?}.`, 'Provide a rationale string or {statement, role?}.'));
            }
          });
        }
      }
      if (j.source_refs !== undefined) {
        if (!Array.isArray(j.source_refs) || j.source_refs.some(sr => !isText(sr))) {
          out.push(diag(`${p}.source_refs`, 'invalid_value', `${p}.source_refs must be an array of source id strings.`, 'Reference ids declared in top-level sources[].'));
        } else {
          const seenRefs = new Set();
          j.source_refs.forEach((sr, srIdx) => {
            if (todo(sr)) out.push(diag(`${p}.source_refs[${srIdx}]`, 'placeholder_not_replaced', `${p}.source_refs[${srIdx}] still holds a TODO placeholder.`, 'Replace with a source id from sources[].'));
            else if (seenRefs.has(sr)) out.push(diag(`${p}.source_refs[${srIdx}]`, 'duplicate_reference', `Duplicate source_ref "${sr}" on ${p}.`, 'List each source id at most once per judgment.'));
            else if (!sourceIds.has(sr)) out.push(diag(`${p}.source_refs[${srIdx}]`, 'unknown_reference', `source_ref "${sr}" does not match any id in top-level sources[].`, sourceIds.size ? `Allowed source ids: ${[...sourceIds].join(', ')}.` : 'Declare top-level sources: [{id, identity}] first.'));
            seenRefs.add(sr);
          });
        }
      }
      const validateDraftExampleEntry = (exObj, exField) => {
        if (!isObj(exObj)) {
          out.push(diag(exField, 'invalid_value', `${exField} must be {summary, context, input?, application, result}.`, 'Provide an example object or omit example.'));
          return;
        }
        need(`${exField}.summary`, exObj.summary, 'an example summary title');
        need(`${exField}.context`, exObj.context, 'the example context');
        if (exObj.input !== undefined) {
          if (!isText(exObj.input)) out.push(diag(`${exField}.input`, 'invalid_value', `${exField}.input must be a non-empty string when provided.`, 'Write the input case or omit input.'));
          else if (todo(exObj.input)) out.push(diag(`${exField}.input`, 'placeholder_not_replaced', `${exField}.input still holds a TODO placeholder.`, 'Replace it with the input case or omit input.'));
        }
        need(`${exField}.application`, exObj.application, 'how the judgment applies');
        need(`${exField}.result`, exObj.result, 'the resulting disposition');
        const allowedExampleKeys = new Set(['summary', 'context', 'input', 'application', 'result']);
        for (const k of Object.keys(exObj)) if (!allowedExampleKeys.has(k)) out.push(diag(`${exField}.${k}`, 'unknown_field', `Unknown example field "${k}".`, 'Allowed: summary, context, input, application, result.'));
      };
      if (j.example !== undefined && j.examples !== undefined) {
        out.push(diag(`${p}.examples`, 'invalid_value', `${p} cannot declare both "example" and "examples".`, 'Use "example" for a single example or "examples" for an array of examples.'));
      }
      if (j.example !== undefined) {
        validateDraftExampleEntry(j.example, `${p}.example`);
      }
      if (j.examples !== undefined) {
        if (!Array.isArray(j.examples) || j.examples.length === 0) {
          out.push(diag(`${p}.examples`, 'invalid_value', `${p}.examples must be a non-empty array of {summary, context, input?, application, result} objects.`, 'Provide at least one example object or omit examples.'));
        } else {
          j.examples.forEach((exObj, exIdx) => validateDraftExampleEntry(exObj, `${p}.examples[${exIdx}]`));
        }
      }
      for (const k of Object.keys(j)) if (!allowedJudgmentDraftKeySet.has(k)) out.push(diag(`${p}.${k}`, 'unknown_field', `Unknown judgment field "${k}".`, typoHint(k, JUDGMENT_TYPOS, allowedJudgmentDraftKeys)));
    });
  }
  if (draft.relationships !== undefined) {
    if (!Array.isArray(draft.relationships)) {
      out.push(diag('relationships', 'invalid_value', 'relationships must be an array of {kind, from, to, statement}.', 'Use [{kind:"qualify", from:"j:1", to:"j:2", statement:"..."}].'));
    } else {
      const allowedRelKeys = ['id', 'kind', 'from', 'to', 'statement'];
      const relIds = new Set();
      draft.relationships.forEach((rel, rIdx) => {
        const rp = `relationships[${rIdx}]`;
        if (!isObj(rel)) { out.push(diag(rp, 'invalid_value', `${rp} must be an object.`, 'Use {kind, from, to, statement}.')); return; }
        if (rel.id !== undefined) {
          if (!isText(rel.id)) out.push(diag(`${rp}.id`, 'invalid_value', `${rp}.id must be a non-empty string when provided.`, 'Provide a unique relationship id or omit id.'));
          else if (relIds.has(rel.id)) out.push(diag(`${rp}.id`, 'duplicate_id', `Duplicate relationship id "${rel.id}".`, 'Relationship ids must be unique.'));
          else relIds.add(rel.id);
        }
        if (!isText(rel.kind) || !Object.hasOwn(RELATIONSHIP_TUPLES, rel.kind)) {
          out.push(diag(`${rp}.kind`, 'invalid_value', `${rp}.kind must be one of: support, qualify, conflict, complement.`, 'Set kind to "support", "qualify", "conflict", or "complement".'));
        }
        const hasFrom = need(`${rp}.from`, rel.from, 'the source judgment id');
        const hasTo = need(`${rp}.to`, rel.to, 'the target judgment id');
        if (hasFrom && judgmentIds.size > 0 && !judgmentIds.has(rel.from)) {
          out.push(diag(`${rp}.from`, 'unknown_reference', `${rp}.from "${rel.from}" does not match any judgment id.`, `Use one of: ${[...judgmentIds].join(', ')}.`));
        }
        if (hasTo && judgmentIds.size > 0 && !judgmentIds.has(rel.to)) {
          out.push(diag(`${rp}.to`, 'unknown_reference', `${rp}.to "${rel.to}" does not match any judgment id.`, `Use one of: ${[...judgmentIds].join(', ')}.`));
        }
        if (hasFrom && hasTo && rel.from === rel.to) {
          out.push(diag(`${rp}.to`, 'invalid_value', `${rp} cannot link judgment "${rel.from}" to itself.`, 'Choose two distinct judgment ids.'));
        }
        need(`${rp}.statement`, rel.statement, 'a statement explaining how the two judgments relate');
        for (const k of Object.keys(rel)) {
          if (!allowedRelKeys.includes(k)) out.push(diag(`${rp}.${k}`, 'unknown_field', `Unknown relationship field "${k}".`, typoHint(k, RELATIONSHIP_TYPOS, allowedRelKeys)));
        }
      });
    }
  }
  if (draft.sections !== undefined) {
    if (!Array.isArray(draft.sections)) {
      out.push(diag('sections', 'invalid_value', 'sections must be an array of {id?, number?, title, range?, judgments: string[]}.', 'Group every judgment id into sections, or omit sections.'));
    } else if (draft.sections.length > 0) {
      const allowedSecKeys = ['id', 'number', 'title', 'range', 'judgments'];
      const secIds = new Set();
      const coveredJudgments = new Set();
      draft.sections.forEach((sec, sIdx) => {
        const sp = `sections[${sIdx}]`;
        if (!isObj(sec)) { out.push(diag(sp, 'invalid_value', `${sp} must be an object.`, 'Use {title, judgments: [...]}.')); return; }
        if (sec.id !== undefined) {
          if (!isText(sec.id)) out.push(diag(`${sp}.id`, 'invalid_value', `${sp}.id must be a non-empty string when provided.`, 'Provide a unique section id or omit id.'));
          else if (secIds.has(sec.id)) out.push(diag(`${sp}.id`, 'duplicate_id', `Duplicate section id "${sec.id}".`, 'Section ids must be unique.'));
          else secIds.add(sec.id);
        }
        need(`${sp}.title`, sec.title, 'a section title');
        for (const optKey of ['number', 'range']) {
          if (sec[optKey] !== undefined) {
            if (!isText(sec[optKey])) out.push(diag(`${sp}.${optKey}`, 'invalid_value', `${sp}.${optKey} must be a non-empty string when provided.`, `Provide ${optKey} or omit it.`));
            else if (todo(sec[optKey])) out.push(diag(`${sp}.${optKey}`, 'placeholder_not_replaced', `${sp}.${optKey} still holds a TODO placeholder.`, `Replace ${optKey} or omit it.`));
          }
        }
        if (!Array.isArray(sec.judgments) || !sec.judgments.length || sec.judgments.some(jid => !isText(jid))) {
          out.push(diag(`${sp}.judgments`, 'invalid_value', `${sp}.judgments must be a non-empty array of judgment ids.`, 'List the judgment ids belonging to this section.'));
        } else {
          sec.judgments.forEach((jid, jIdx) => {
            if (judgmentIds.size > 0 && !judgmentIds.has(jid)) {
              out.push(diag(`${sp}.judgments[${jIdx}]`, 'unknown_reference', `${sp}.judgments[${jIdx}] "${jid}" does not match any judgment id.`, `Use one of: ${[...judgmentIds].join(', ')}.`));
            } else if (coveredJudgments.has(jid)) {
              out.push(diag(`${sp}.judgments[${jIdx}]`, 'duplicate_reference', `Judgment "${jid}" appears in sections[] more than once.`, 'Assign each judgment id to exactly one section.'));
            } else {
              coveredJudgments.add(jid);
            }
          });
        }
        for (const k of Object.keys(sec)) {
          if (!allowedSecKeys.includes(k)) out.push(diag(`${sp}.${k}`, 'unknown_field', `Unknown section field "${k}".`, `Allowed: ${allowedSecKeys.join(', ')}.`));
        }
      });
      if (judgmentIds.size > 0) {
        const missing = [...judgmentIds].filter(jid => !coveredJudgments.has(jid));
        if (missing.length > 0) {
          out.push(diag('sections', 'incomplete_sections', `sections[] must cover every judgment 1-to-1; uncovered judgment(s): ${missing.join(', ')}.`, 'Assign every judgment id to a section or remove sections[].'));
        }
      }
    }
  }
  if (draft.timestamp !== undefined && !(typeof draft.timestamp === 'string' && ISO.test(draft.timestamp))) out.push(diag('timestamp', 'invalid_value', 'timestamp must be an ISO-8601 UTC string.', 'Use e.g. "2026-01-01T00:00:00Z".'));
  const knownList = [
    'format', 'asset', 'scope', 'actors', 'creator', 'rights_holder', 'highest_question', 'boundaries',
    'exceptions', 'misuse', 'worldview', 'value_order', 'sources', 'sections',
    'relationships', 'judgments', 'timestamp',
  ];
  const known = new Set(knownList);
  for (const k of Object.keys(draft)) if (!known.has(k)) out.push(diag(k, 'unknown_field', `Unknown draft field "${k}".`, typoHint(k, TOP_LEVEL_TYPOS, knownList)));
  return out;
}

const provided = text => (isText(text) && !todo(text) ? { state: 'provided', value: text } : { state: 'none', value: null });
// A boundary declaration is a list of complete Boundary objects, not text.
function boundary(input, id, declaredBy, appliesTo, exceptionRefs = []) {
  if (input === undefined || input === null) return { state: 'none', value: null };
  const rawList = Array.isArray(input) ? input : [input];
  const entries = [];
  rawList.forEach((item, idx) => {
    const stmt = typeof item === 'string' ? item : (isObj(item) ? item.statement : null);
    if (!isText(stmt) || todo(stmt)) return;
    const eff = isObj(item) && isText(item.effect) ? item.effect : 'limit';
    entries.push({
      id: idx === 0 ? id : `${id}:${idx + 1}`,
      effect: eff,
      statement: stmt,
      declared_by: declaredBy,
      applies_to: appliesTo,
      exception_refs: idx === 0 ? exceptionRefs : [],
    });
  });
  return entries.length ? { state: 'provided', value: entries } : { state: 'none', value: null };
}
function deriveMinLoaderVersion() {
  // Draft compilation emits Core 0.37.11 canonical ASCII method_roles and optional name fields.
  return MIN_LOADER_VERSION_FLOOR;
}
const nowZ = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

const TRAILING_WHEN_PUNCT = new Set([...'。！？；，、.!?;,:']);
function stripTrailingWhenPunct(value) {
  const trimmed = String(value ?? '').trim();
  let end = trimmed.length;
  while (end > 0 && TRAILING_WHEN_PUNCT.has(trimmed[end - 1])) end -= 1;
  return trimmed.slice(0, end);
}

function compileExceptionList({
  draftExceptions, boundaryId, idPrefix, ownerRef, appliesTo, declaredBy, isChineseAsset, conditions,
}) {
  if (!Array.isArray(draftExceptions) || draftExceptions.length === 0) return { exceptionRefs: [], compiled: [] };
  const exceptionRefs = [];
  const compiled = [];
  draftExceptions.forEach((exc, idx) => {
    const n = idx + 1;
    const excId = `exception:${idPrefix}:${n}`;
    const condId = `condition:${idPrefix}:exception:${n}`;
    const thenKind = exc.then !== undefined ? exc.then : (exc.replace_boundary !== undefined ? 'replace_boundary' : 'waive');
    conditions.push({
      id: condId,
      owner_ref: ownerRef,
      expression: { kind: 'interpreted', statement: exc.when },
    });
    const cleanWhen = stripTrailingWhenPunct(exc.when);
    const statement = isText(exc.statement)
      ? exc.statement
      : (thenKind === 'replace_boundary'
          ? (isChineseAsset ? `当${cleanWhen}时，改用替代边界：${exc.replace_boundary}` : `When ${cleanWhen}, replace the stated boundary with: ${exc.replace_boundary}`)
          : (isChineseAsset ? `当${cleanWhen}时，豁免原边界限制。` : `When ${cleanWhen}, waive the stated boundary.`));
    const effect = thenKind === 'replace_boundary'
      ? {
          kind: 'replace_limit',
          replacement: {
            id: `boundary:${idPrefix}:exception:${n}:replacement`,
            effect: 'limit',
            statement: exc.replace_boundary,
            declared_by: declaredBy,
            applies_to: appliesTo,
            exception_refs: [],
          },
        }
      : { kind: 'waive' };
    exceptionRefs.push(excId);
    compiled.push({
      id: excId,
      statement,
      boundary_ref: boundaryId,
      applies_to: appliesTo,
      when: { kind: 'condition', id: condId },
      effect,
    });
  });
  return { exceptionRefs, compiled };
}

function encodeReadingSectionsExtension(sections, isChineseAsset) {
  const pad2 = n => String(n).padStart(2, '0');
  let cursor = 1;
  const items = sections.map((sec, idx) => {
    const start = cursor;
    const end = cursor + sec.judgments.length - 1;
    cursor = end + 1;
    const id = isText(sec.id) ? sec.id : `section:${idx + 1}`;
    const number = isText(sec.number) ? sec.number : String(idx + 1);
    const range = isText(sec.range) ? sec.range : (start === end ? `#${pad2(start)}` : `#${pad2(start)}–#${pad2(end)}`);
    return {
      kind: 'record',
      fields: [
        { name: 'id', value: { kind: 'text', value: id } },
        { name: 'number', value: { kind: 'text', value: number } },
        { name: 'title', value: { kind: 'text', value: sec.title } },
        { name: 'range', value: { kind: 'text', value: range } },
        {
          name: 'judgment_ids',
          value: {
            kind: 'list',
            items: sec.judgments.map(jid => ({ kind: 'text', value: jid })),
          },
        },
      ],
    };
  });
  return {
    id: 'extension:reading-sections',
    critical: false,
    definition: 'kdna.reading-sections/1',
    value: {
      kind: 'record',
      fields: [
        { name: 'semantic_inheritance', value: { kind: 'text', value: 'none' } },
        {
          name: 'note',
          value: {
            kind: 'text',
            value: isChineseAsset
              ? '仅用于阅读章节导航，不产生父子判断语义继承。'
              : 'Used strictly for chapter navigation in readers; introduces no parent-child semantic inheritance.',
          },
        },
        { name: 'sections', value: { kind: 'list', items } },
      ],
    },
  };
}

function compileDraft(draft) {
  if (!isObj(draft)) throw Object.assign(new Error('KDNA_DRAFT_INVALID'), { diagnostics: [diag('', 'not_an_object', 'Draft must be a JSON object.', 'Start from scaffoldDraft().')] });
  const problems = validateDraft(draft);
  if (problems.length) throw Object.assign(new Error('KDNA_DRAFT_INVALID'), { diagnostics: problems });
  const when = draft.timestamp || nowZ();
  const createdAt = isText(draft.asset.created_at) ? draft.asset.created_at : when;
  const slug = draft.asset.id;
  const assetUid = isText(draft.asset.asset_uid) ? draft.asset.asset_uid : `uid:${slug}`;
  const version = draft.asset.version;
  const judgmentVersion = isText(draft.asset.judgment_version) ? draft.asset.judgment_version : version;
  const selfAssetIdentity = { asset_id: `asset:${slug}`, asset_version: version, judgment_version: judgmentVersion };
  const isChineseAsset = /^zh\b/i.test(String(draft.asset.language || ''));
  const defaultFeelingNote = isChineseAsset
    ? '这是作者声明的主观偏好与取向，不构成普适效果证明。'
    : 'This is the author’s stated preference, not evidence of a universal effect.';
  const defaultOtherDef = isChineseAsset
    ? {
        name: '未声明形成方法',
        definition: '作者在草稿中未单独指定标准形成方法词项。',
        exclusion_reason: '草稿省略了 method 字段，按协议以 other 显式记录方法缺席，不代作者推定为个人感受或其他具体方法。',
      }
    : {
        name: 'Unstated formation method',
        definition: 'The author did not specify one of the named formation method terms in this draft.',
        exclusion_reason: 'Method was omitted in the draft and is recorded explicitly under other rather than assuming feeling or another specific method.',
      };
  const defaultOtherRoles = isChineseAsset
    ? {
        method_description: '作者未在草稿中单独声明具体形成方法。',
        basis: '作者直接给出了判断主张与适用条件，未另行拆分形成依据。',
        relation: '以所声明的适用范围与边界条件直接界定该结论的生效范围。',
      }
    : {
        method_description: 'No specific formation method was stated by the author in this draft.',
        basis: 'The author stated the conclusion and applicability scope directly without a separate formation basis.',
        relation: 'The stated applicability scope and boundaries directly govern where this conclusion applies.',
      };
  const table = roleTable();
  const actors = draft.actors.map(x => ({ id: `actor:${x.id}`, kind: x.kind || 'person', name: x.name }));
  const actorIds = actors.map(x => x.id);

  const resolveAttributedActor = (spec, fallbackId) => {
    let actor = null;
    let customStatement = null;
    if (typeof spec === 'string') {
      const bare = spec.startsWith('actor:') ? spec.slice(6) : spec;
      actor = actors.find(x => x.id === spec || x.id === `actor:${bare}`) ?? actors[0];
    } else if (isObj(spec)) {
      const rawId = isText(spec.id) ? spec.id : fallbackId;
      const fullId = rawId.startsWith('actor:') ? rawId : `actor:${rawId}`;
      const existing = actors.find(x => x.id === fullId);
      if (existing) {
        actor = { id: existing.id, kind: spec.kind || existing.kind, name: spec.name || existing.name };
      } else {
        actor = { id: fullId, kind: spec.kind || 'person', name: spec.name };
        actors.push(actor);
      }
      if (isText(spec.statement)) customStatement = spec.statement;
    }
    return { actor, customStatement };
  };
  const resolvedCreator = resolveAttributedActor(draft.creator, 'creator');
  const creatorActor = resolvedCreator.actor ?? actors[0];
  const creatorCustomStatement = resolvedCreator.customStatement;
  const hasSources = Array.isArray(draft.sources) && draft.sources.length > 0;
  const creatorStatement = creatorCustomStatement ?? (hasSources
    ? (isChineseAsset
        ? `${creatorActor.name}整理并编排本判断资产的立场与结构；引用的外部来源仅作证据与出处归属，其原作观点与版权归各自原作者所有。`
        : `${creatorActor.name} compiled and structured the positions in this judgment asset; cited external sources remain attributed to their respective original authors.`)
    : (isChineseAsset
        ? `${creatorActor.name}创建并提出本判断资产中的主张与边界。`
        : `${creatorActor.name} authored the judgments and boundaries declared in this asset.`));
  const attributionEntries = [{ role: 'creator', actor_ids: [creatorActor.id], statement: creatorStatement }];
  if (draft.rights_holder !== undefined) {
    const resolvedRh = resolveAttributedActor(draft.rights_holder, 'rights-holder');
    if (resolvedRh.actor) {
      const rhStatement = resolvedRh.customStatement ?? (isChineseAsset
        ? `${resolvedRh.actor.name}为本判断资产声明的权利归属主体。`
        : `${resolvedRh.actor.name} is declared as the rights holder for this judgment asset.`);
      attributionEntries.push({ role: 'rights_holder', actor_ids: [resolvedRh.actor.id], statement: rhStatement });
    }
  }

  const conditions = [];
  const reasons = [];
  const examples = [];
  const sourceProvenanceEntries = [];
  const sources = (Array.isArray(draft.sources) ? draft.sources : []).map(s => {
    const identity = isText(s.uri) && !s.identity.includes(s.uri) ? `${s.identity} (${s.uri})` : s.identity;
    const displayName = isText(s.name) ? s.name : (isText(s.title) ? s.title : null);
    if (isText(s.source_kind) || isText(s.anchor) || isObj(s.lineage)) {
      sourceProvenanceEntries.push({
        source_id: s.id,
        ...(isText(s.source_kind) ? { source_kind: s.source_kind } : {}),
        ...(isText(s.anchor) ? { anchor: s.anchor } : {}),
        ...(isObj(s.lineage) ? { lineage: { ...s.lineage } } : {}),
      });
    }
    return {
      id: s.id,
      ...(displayName ? { name: displayName } : {}),
      identity,
      ...(isText(s.version) ? { version: s.version } : {}),
      ...(isText(s.digest) ? { digest: s.digest } : {}),
    };
  });
  const sourceUses = [];

  const defaultLifecycleStatement = (status, targets) => {
    const targetIds = targets.map(t => t.judgment_id).join(', ');
    if (status === 'withdrawn') return isChineseAsset ? '作者已撤回本条判断。' : 'Withdrawn by the author.';
    if (status === 'superseded') {
      return isChineseAsset
        ? (targetIds ? `本条判断已由 ${targetIds} 替代。` : '本条判断已被后续判断替代。')
        : (targetIds ? `Superseded by ${targetIds}.` : 'Superseded by a newer judgment.');
    }
    if (status === 'deprecated') return isChineseAsset ? '本条判断已标记为弃用。' : 'Deprecated by the author.';
    return isChineseAsset ? '当前生效判断。' : 'Active judgment.';
  };

  const judgments = draft.judgments.map(j => {
    const form = j.form === 'rule' ? 'rule' : 'conclusion';
    const m = j.method === undefined ? 'other' : j.method;
    const term = typeof m === 'string' ? m : m.term;
    const singleRoleKey = SINGLE_ROLE_METHOD_DEFAULTS[term] ?? null;
    const rawRoleInput = isObj(m)
      ? (() => {
          const base = isObj(m.roles) ? { ...m.roles } : {};
          if (singleRoleKey && isText(m.summary) && !Object.hasOwn(base, singleRoleKey) && !Object.hasOwn(base, chineseLabelFor(term, singleRoleKey) ?? '')) {
            base[singleRoleKey] = m.summary;
          } else if (term === 'other' && isText(m.summary) && Object.keys(base).length === 0) {
            return { ...defaultOtherRoles, method_description: m.summary };
          }
          return base;
        })()
      : null;
    const roleText = typeof m === 'string'
      ? (term === 'other' ? defaultOtherRoles : { personal_preference: defaultFeelingNote })
      : resolveDraftRoles(term, rawRoleInput ?? {}).normalized;
    const order = table ? [...table.roles[term].required, ...table.roles[term].optional] : Object.keys(roleText);
    const components = order.filter(r => isText(roleText[r])).map(r => ({
      id: `component:${j.id}:${r}`, method: { term }, role: r, material_refs: [], statement: roleText[r],
    }));
    const otherDef = term === 'other'
      ? (isObj(m) && isObj(m.other) ? { name: m.other.name, definition: m.other.definition, exclusion_reason: m.other.exclusion_reason } : defaultOtherDef)
      : null;
    const reasonRefs = [];
    if (Array.isArray(j.reasons)) {
      j.reasons.forEach((rItem, idx) => {
        const rText = typeof rItem === 'string' ? rItem : (isObj(rItem) ? rItem.statement : null);
        if (!isText(rText)) return;
        const rRole = isObj(rItem) && isText(rItem.role) ? rItem.role : 'support';
        const rid = `reason:${j.id}:${idx + 1}`;
        reasonRefs.push(rid);
        reasons.push({
          id: rid,
          role: rRole,
          judgment_ref: j.id,
          statement: rText,
          component_refs: components.length ? [components[0].id] : [],
        });
      });
    }
    if (Array.isArray(j.source_refs)) {
      j.source_refs.forEach((srcId, sIdx) => {
        sourceUses.push({
          id: `source-use:${j.id}:${sIdx + 1}`,
          role: 'support',
          source_ref: srcId,
          target_kind: 'judgment',
          target_ref: j.id,
        });
      });
    }
    const draftExamples = isObj(j.example)
      ? [j.example]
      : (Array.isArray(j.examples) ? j.examples.filter(isObj) : []);
    draftExamples.forEach((ex, exIdx) => {
      const inputPrefix = isChineseAsset ? '输入：' : 'Input: ';
      const multi = draftExamples.length > 1;
      examples.push({
        id: multi ? `example:${j.id}:${exIdx + 1}` : `example:${j.id}`,
        title: ex.summary,
        kind: 'illustrative',
        context: isText(ex.input) ? `${ex.context}\n${inputPrefix}${ex.input}` : ex.context,
        input_refs: [],
        adopted_judgments: [{ kind: 'local', judgment_id: j.id }],
        application: ex.application,
        results: [{ id: multi ? `example-result:${j.id}:${exIdx + 1}` : `example-result:${j.id}`, kind: 'disposition', statement: ex.result }],
      });
    });
    const jAppliesTo = { kind: 'judgments', judgment_refs: [j.id] };
    const jBoundaryId = `boundary:${j.id}`;
    const jExc = compileExceptionList({
      draftExceptions: j.exceptions,
      boundaryId: jBoundaryId,
      idPrefix: j.id,
      ownerRef: { kind: 'judgment', id: j.id },
      appliesTo: jAppliesTo,
      declaredBy: actorIds[0],
      isChineseAsset,
      conditions,
    });
    const jMisuse = Array.isArray(j.misuse) && j.misuse.length > 0
      ? { state: 'provided', value: j.misuse.map((stmt, mIdx) => ({ id: `misuse:${j.id}:${mIdx + 1}`, statement: stmt })) }
      : { state: 'none', value: null };
    const answerKind = j.answer_kind || 'preference';
    let answerOther = null;
    if (answerKind === 'other') {
      if (typeof j.answer_other === 'string') {
        answerOther = isChineseAsset
          ? {
              name: '开放待定议题',
              definition: j.answer_other,
              exclusion_reason: '该议题目前仍为作者明确保留的开放或待定问题，暂不归入已定型的标准回答类别。',
            }
          : {
              name: 'Open / undecided question',
              definition: j.answer_other,
              exclusion_reason: 'The author explicitly left this question open or undecided rather than forcing a settled answer kind.',
            };
      } else {
        answerOther = {
          name: j.answer_other.name,
          definition: j.answer_other.definition,
          exclusion_reason: j.answer_other.exclusion_reason,
        };
      }
    }
    const rc = `result-contract:${j.id}`;
    const resultContract = {
      id: rc,
      form: { term: 'scalar', vocabulary: 'core' },
      shape: { kind: 'scalar', scalar_type: 'text' },
      minimum: 1,
      maximum: 1,
      allowed_result_types: [{ term: 'text', vocabulary: 'core' }],
    };
    let coreStatement = j.statement;
    let formationRule = null;
    if (form === 'rule') {
      const frStatement = typeof j.formation_rule === 'string' ? j.formation_rule : j.formation_rule.statement;
      if (!isText(coreStatement)) coreStatement = frStatement;
      const frConditions = isObj(j.formation_rule) && Array.isArray(j.formation_rule.conditions) ? j.formation_rule.conditions : [];
      const frConditionRefs = frConditions.map((cStmt, cIdx) => {
        const cid = `condition:${j.id}:rule:${cIdx + 1}`;
        conditions.push({
          id: cid,
          owner_ref: { kind: 'judgment', id: j.id },
          expression: { kind: 'interpreted', statement: cStmt },
        });
        return { kind: 'condition', id: cid };
      });
      formationRule = {
        statement: frStatement,
        condition_refs: frConditionRefs,
        output_contract_ref: rc,
      };
    }
    let compiledLifecycle = null;
    if (j.lifecycle !== undefined) {
      const lcObj = typeof j.lifecycle === 'string' ? { status: j.lifecycle } : j.lifecycle;
      const rawTargets = Array.isArray(lcObj.superseded_by) ? lcObj.superseded_by : [];
      const compiledTargets = rawTargets.map(t => {
        if (typeof t === 'string') return { asset: { ...selfAssetIdentity }, judgment_id: t };
        const tAsset = isObj(t.asset)
          ? {
              asset_id: t.asset.asset_id,
              asset_version: t.asset.asset_version,
              judgment_version: isText(t.asset.judgment_version) ? t.asset.judgment_version : t.asset.asset_version,
            }
          : { ...selfAssetIdentity };
        return { asset: tAsset, judgment_id: t.judgment_id };
      });
      compiledLifecycle = {
        status: lcObj.status,
        superseded_by: compiledTargets,
        statement: isText(lcObj.statement) ? lcObj.statement : defaultLifecycleStatement(lcObj.status, compiledTargets),
      };
    }
    return {
      id: j.id,
      focus: j.focus,
      subject: { actor_ids: actorIds, statement: j.focus },
      scope: { statement: j.applies_when },
      answer_kind: answerKind,
      ...(answerOther ? { answer_other: answerOther } : {}),
      ...(compiledLifecycle ? { lifecycle: compiledLifecycle } : {}),
      parent_ref: null,
      form,
      core_expression: { kind: 'authored', statement: coreStatement, qualification_refs: [] },
      method: { method: { term }, ...(otherDef ? { other: otherDef } : {}), components, bindings: [] },
      material_refs: [],
      reason_refs: reasonRefs,
      content_uses: [],
      ports: [],
      inputs: [],
      boundaries: boundary(j.boundaries, jBoundaryId, actorIds[0], jAppliesTo, jExc.exceptionRefs),
      exceptions: jExc.compiled.length > 0 ? { state: 'provided', value: jExc.compiled } : { state: 'none', value: null },
      misuse: jMisuse,
      extensions: [],
      result_contract: resultContract,
      ...(form === 'rule'
        ? { formation_rule: formationRule }
        : {
            result: {
              contract_ref: rc,
              result_type: { term: 'text', vocabulary: 'core' },
              value: { kind: 'text', value: coreStatement },
            },
          }),
    };
  });

  // Asset-level exceptions, misuse, shared declarations, relationships, sections
  const assetBoundaryId = `boundary:${slug}`;
  const assetExc = compileExceptionList({
    draftExceptions: draft.exceptions,
    boundaryId: assetBoundaryId,
    idPrefix: `asset:${slug}`,
    ownerRef: { kind: 'asset', id: assetUid },
    appliesTo: { kind: 'asset' },
    declaredBy: actorIds[0],
    isChineseAsset,
    conditions,
  });
  const assetMisuse = (Array.isArray(draft.misuse) ? draft.misuse : []).map((stmt, mIdx) => ({
    id: `misuse:asset:${slug}:${mIdx + 1}`,
    statement: stmt,
  }));
  const sharedDeclarations = [];
  if (Array.isArray(draft.worldview) && draft.worldview.length > 0) {
    sharedDeclarations.push({
      id: 'shared:worldview',
      kind: 'worldview',
      name: isChineseAsset ? '共同认识' : 'Shared Worldview',
      subject: {
        actor_ids: [creatorActor.id],
        statement: isChineseAsset
          ? `${creatorActor.name}在「${draft.asset.title}」中声明的共同认识。`
          : `Shared worldview declared by ${creatorActor.name} in "${draft.asset.title}".`,
      },
      applies_to: { kind: 'asset' },
      value: [...draft.worldview],
    });
  }
  if (Array.isArray(draft.value_order) && draft.value_order.length > 0) {
    sharedDeclarations.push({
      id: 'shared:value-order',
      kind: 'value_order',
      name: isChineseAsset ? '取舍优先序' : 'Value Priority Order',
      subject: {
        actor_ids: [creatorActor.id],
        statement: isChineseAsset
          ? `${creatorActor.name}在「${draft.asset.title}」中声明的取舍优先序。`
          : `Value priority order declared by ${creatorActor.name} in "${draft.asset.title}".`,
      },
      applies_to: { kind: 'asset' },
      value: [...draft.value_order],
    });
  }
  const relationships = (Array.isArray(draft.relationships) ? draft.relationships : []).map((rel, rIdx) => {
    const spec = RELATIONSHIP_TUPLES[rel.kind];
    return {
      id: isText(rel.id) ? rel.id : `rel:${rIdx + 1}:${rel.kind}`,
      kind: { term: rel.kind },
      direction: spec.direction,
      participants: [
        { role: { term: spec.fromRole }, judgment_ref: rel.from },
        { role: { term: spec.toRole }, judgment_ref: rel.to },
      ],
      operator: { term: spec.operator },
      effect: { term: spec.effect },
      statement: rel.statement,
    };
  });
  const hasSections = Array.isArray(draft.sections) && draft.sections.length > 0;
  const readingOrder = hasSections
    ? draft.sections.flatMap(sec => sec.judgments)
    : judgments.map(j => j.id);
  // Keep payload.judgments[] in readingOrder whenever sections[] are declared so
  // Core catalog order, kdna review, and KDNA Reader v0.3.4 section headers align 1-to-1.
  const orderedJudgments = hasSections
    ? (() => {
        const byId = new Map(judgments.map(j => [j.id, j]));
        return readingOrder.map(id => byId.get(id)).filter(Boolean);
      })()
    : judgments;
  const extensions = [];
  if (hasSections) extensions.push(encodeReadingSectionsExtension(draft.sections, isChineseAsset));
  if (sourceProvenanceEntries.length > 0) {
    extensions.push({
      id: SOURCE_PROVENANCE_EXTENSION_ID,
      critical: false,
      definition: SOURCE_PROVENANCE_DEFINITION,
      value: toSemanticValue({ sources: sourceProvenanceEntries }),
    });
  }
  if (Array.isArray(draft.asset.extensions)) {
    const usedIds = new Set(extensions.map(e => e.id));
    for (const ext of draft.asset.extensions) {
      if (usedIds.has(ext.id)) continue;
      usedIds.add(ext.id);
      extensions.push({
        id: ext.id,
        critical: false,
        definition: ext.definition,
        value: toSemanticValue(ext.value),
      });
    }
  }

  const distinctForms = new Set(orderedJudgments.map(j => j.form));
  const assetCapability = distinctForms.size === 1
    ? (distinctForms.has('rule') ? 'result_forming_rules' : 'asserted_answers')
    : 'mixed';

  const compiledLineage = Array.isArray(draft.asset.lineage)
    ? draft.asset.lineage.map(lin => ({
        source_asset_id: lin.source_asset_id,
        source_version: lin.source_version,
        relationship: typeof lin.relationship === 'string'
          ? { term: lin.relationship }
          : {
              term: lin.relationship.term,
              ...(isText(lin.relationship.vocabulary) ? { vocabulary: lin.relationship.vocabulary } : {}),
            },
      }))
    : [];
  const normalizeActorRef = ref => (ref.startsWith('actor:') ? ref : `actor:${ref}`);
  const compiledHistory = isObj(draft.asset.history)
    ? {
        coverage: draft.asset.history.coverage || 'complete',
        statement: isText(draft.asset.history.statement)
          ? draft.asset.history.statement
          : (Array.isArray(draft.asset.history.entries) && draft.asset.history.entries.length > 0
              ? (isChineseAsset ? '修订记录。' : 'Revision history.')
              : (isChineseAsset ? '初始版本。' : 'Initial draft.')),
        entries: (Array.isArray(draft.asset.history.entries) ? draft.asset.history.entries : []).map((entry, idx) => ({
          id: isText(entry.id) ? entry.id : `rev:${idx + 1}`,
          version: entry.version,
          judgment_version: isText(entry.judgment_version) ? entry.judgment_version : entry.version,
          at: isText(entry.at) ? entry.at : when,
          summary: entry.summary,
          affected_refs: Array.isArray(entry.affected_refs) && entry.affected_refs.length > 0
            ? entry.affected_refs.map(ref => (typeof ref === 'string' ? { kind: 'judgment', id: ref } : ref))
            : [{ kind: 'asset', id: assetUid }],
          actor_refs: Array.isArray(entry.actor_refs)
            ? entry.actor_refs.map(normalizeActorRef)
            : [creatorActor.id],
          ...(entry.previous !== undefined
            ? { previous: typeof entry.previous === 'string' ? { kind: 'revision', id: entry.previous } : entry.previous }
            : {}),
        })),
      }
    : { coverage: 'complete', statement: isChineseAsset ? '初始版本。' : 'Initial draft.', entries: [] };
  const manifest = {
    asset_id: `asset:${slug}`,
    asset_uid: assetUid,
    asset_type: draft.asset.type || 'domain',
    title: draft.asset.title,
    summary: draft.asset.summary,
    ...(isText(draft.asset.description) ? { description: draft.asset.description } : {}),
    ...(Array.isArray(draft.asset.keywords) ? { keywords: [...draft.asset.keywords] } : {}),
    languages: [draft.asset.language],
    creator: { id: creatorActor.id, name: creatorActor.name, kind: creatorActor.kind },
    lineage: compiledLineage,
    history: compiledHistory,
    version,
    judgment_version: judgmentVersion,
    created_at: createdAt,
    updated_at: when,
    compatibility: { min_loader_version: deriveMinLoaderVersion(draft), profile: 'kdna.payload.judgment', profile_version: '0.5.1' },
    runtime: { mandatory_entries: [] },
    ...(isObj(draft.asset.license) ? { license: { identifier: draft.asset.license.identifier, ...(isText(draft.asset.license.uri) ? { uri: draft.asset.license.uri } : {}) } } : {}),
  };
  return {
    manifest,
    payload: {
      profile: 'kdna.payload.judgment',
      profile_version: '0.5.1',
      asset: { asset_id: `asset:${slug}`, asset_version: version, judgment_version: judgmentVersion },
      actors,
      attributions: {
        state: 'provided',
        value: attributionEntries,
      },
      scope: { statement: draft.scope },
      declarations: { highest_question: provided(draft.highest_question), boundaries: boundary(draft.boundaries, assetBoundaryId, actorIds[0], { kind: 'asset' }, assetExc.exceptionRefs) },
      kernel: { purpose: { kind: 'summary' }, foundation_refs: [] },
      contracts: [],
      conditions,
      shared_declarations: sharedDeclarations,
      materials: [],
      reasons,
      sources,
      source_uses: sourceUses,
      resources: [],
      relationships,
      dependencies: [],
      examples,
      exceptions: assetExc.compiled,
      misuse: assetMisuse,
      reading_order: readingOrder,
      extensions,
      judgments: orderedJudgments,
      asset_capability: assetCapability,
    },
    members: [],
  };
}

const MANIFEST_REQUIRED_KEYS = ['asset_id', 'asset_uid', 'asset_type', 'title', 'version', 'judgment_version', 'created_at', 'updated_at', 'compatibility', 'runtime', 'summary', 'languages', 'history'];
const MANIFEST_OPTIONAL_KEYS = ['creator', 'content_digest', 'authoring', 'access', 'license', 'description', 'keywords', 'lineage'];
const MANIFEST_ALLOWED_KEYS = [...MANIFEST_REQUIRED_KEYS, ...MANIFEST_OPTIONAL_KEYS];

const PAYLOAD_REQUIRED_KEYS = ['profile', 'profile_version', 'asset', 'actors', 'scope', 'judgments', 'asset_capability', 'declarations', 'kernel', 'shared_declarations', 'materials', 'reasons', 'sources', 'source_uses', 'resources', 'relationships', 'dependencies', 'contracts', 'conditions', 'exceptions', 'misuse', 'examples'];
const PAYLOAD_OPTIONAL_KEYS = ['attributions', 'cohesion', 'content_risk', 'extensions', 'reading_order'];
const PAYLOAD_ALLOWED_KEYS = [...PAYLOAD_REQUIRED_KEYS, ...PAYLOAD_OPTIONAL_KEYS];

const COLLECTIONS = new Set(['actors', 'contracts', 'conditions', 'shared_declarations', 'materials', 'reasons', 'sources', 'source_uses', 'resources', 'relationships', 'dependencies', 'examples', 'exceptions', 'misuse', 'reading_order', 'extensions', 'judgments', 'attributions']);

const JUDGMENT_REQUIRED_KEYS = ['id', 'focus', 'subject', 'scope', 'form', 'answer_kind', 'core_expression', 'result_contract', 'method', 'material_refs', 'reason_refs', 'parent_ref', 'ports', 'inputs', 'content_uses'];
const JUDGMENT_OPTIONAL_KEYS = ['answer_other', 'answer_parts', 'boundaries', 'exceptions', 'extensions', 'lifecycle', 'misuse', 'result', 'formation_rule'];
const JUDGMENT_ALLOWED_KEYS = [...JUDGMENT_REQUIRED_KEYS, ...JUDGMENT_OPTIONAL_KEYS];

const SOURCE_EDITS_MANIFEST_EXTRA_KEYS = [
  'format_version', 'payload', 'representation_profile', 'representation_metadata',
  'representation_origin', 'encryption', 'entitlement',
];

function checkVersionPairAlignment(manifest, payload) {
  const out = [];
  if (!isObj(manifest) || !isObj(payload) || !isObj(payload.asset)) return out;
  const mv = manifest.version, mjv = manifest.judgment_version;
  const av = payload.asset.asset_version, ajv = payload.asset.judgment_version;
  if (isText(mv) && isText(av) && mv !== av) {
    out.push(diag('/payload/asset/asset_version', 'version_mismatch',
      `Version mismatch between manifest.version ("${mv}") and payload.asset.asset_version ("${av}").`,
      'Update both manifest.version and payload.asset.asset_version to the same version string (and align manifest.judgment_version + payload.asset.judgment_version when judgments changed).'));
  }
  if (isText(mjv) && isText(ajv) && mjv !== ajv) {
    out.push(diag('/payload/asset/judgment_version', 'version_mismatch',
      `Version mismatch between manifest.judgment_version ("${mjv}") and payload.asset.judgment_version ("${ajv}").`,
      'Update both manifest.judgment_version and payload.asset.judgment_version to the same version string (typically matching manifest.version and payload.asset.asset_version).'));
  }
  if (isText(mv) && isText(av) && isText(mjv) && isText(ajv) && mv === av && mjv === ajv && mv !== mjv) {
    // Valid in Core when only container metadata changed, surfaced only by computeAdvisories when judgments changed.
  }
  if (isObj(manifest.asset_id !== undefined ? { id: manifest.asset_id } : null) && isText(manifest.asset_id) && isText(payload.asset.asset_id) && manifest.asset_id !== payload.asset.asset_id) {
    out.push(diag('/payload/asset/asset_id', 'asset_id_mismatch',
      `Asset ID mismatch between manifest.asset_id ("${manifest.asset_id}") and payload.asset.asset_id ("${payload.asset.asset_id}").`,
      'Keep manifest.asset_id and payload.asset.asset_id identical.'));
  }
  return out;
}

function validateFull(input, { sourceEdits = false } = {}) {
  const out = [];
  if (!isObj(input)) return [diag('', 'not_an_object', 'Input must be a JSON object.', sourceEdits ? 'Provide {manifest,payload}.' : 'Provide {manifest,payload,members}.')];
  const topKeys = sourceEdits ? ['manifest', 'payload'] : ['manifest', 'payload', 'members'];
  for (const k of topKeys) if (input[k] === undefined) out.push(diag(`/${k}`, 'missing_field', `/${k} is required.`, k === 'members' ? 'Add "members": [].' : `Add /${k}; run \`kdna init\` and compile a draft for a complete one.`));
  for (const k of Object.keys(input)) if (!topKeys.includes(k)) out.push(diag(`/${k}`, 'unknown_field', `Unknown top-level field "${k}".`, sourceEdits ? 'Only manifest and payload are accepted in source-pack edits.' : 'Only manifest, payload, members are accepted.'));
  const keyset = (value, requiredKeys, allowedKeys, base, hintFor) => {
    if (!isObj(value)) { if (value !== undefined) out.push(diag(base, 'invalid_value', `${base} must be an object.`, '')); return false; }
    for (const k of requiredKeys) if (!Object.hasOwn(value, k)) out.push(diag(`${base}/${k}`, 'missing_field', `${base}/${k} is required.`, hintFor(k)));
    for (const k of Object.keys(value)) if (!allowedKeys.includes(k)) out.push(diag(`${base}/${k}`, 'unknown_field', `${base}/${k} is not an allowed field.`, `Allowed: ${allowedKeys.join(', ')}.`));
    return true;
  };
  const manifestAllowed = sourceEdits ? [...MANIFEST_ALLOWED_KEYS, ...SOURCE_EDITS_MANIFEST_EXTRA_KEYS] : MANIFEST_ALLOWED_KEYS;
  keyset(input.manifest, MANIFEST_REQUIRED_KEYS, manifestAllowed, '/manifest', k => `Add ${k} to the manifest.`);
  out.push(...checkVersionPairAlignment(input.manifest, input.payload));
  if (keyset(input.payload, PAYLOAD_REQUIRED_KEYS, PAYLOAD_ALLOWED_KEYS, '/payload', k => (COLLECTIONS.has(k) ? `Add "${k}": [] when it has no entries.` : `Add ${k} to the payload.`))) {
    const table = roleTable();
    if (Array.isArray(input.payload.judgments)) {
      if (!input.payload.judgments.length) out.push(diag('/payload/judgments', 'missing_field', '/payload/judgments needs at least one judgment.', 'Add one judgment.'));
      input.payload.judgments.forEach((j, i) => {
        const base = `/payload/judgments/${i}`;
        if (!keyset(j, JUDGMENT_REQUIRED_KEYS, JUDGMENT_ALLOWED_KEYS, base, k => `Add ${k} to this judgment.`)) return;
        if (j.form === 'rule') {
          if (!Object.hasOwn(j, 'formation_rule')) out.push(diag(`${base}/formation_rule`, 'missing_field', `${base}/formation_rule is required when form is "rule".`, 'Add formation_rule to this rule judgment.'));
          if (Object.hasOwn(j, 'result')) out.push(diag(`${base}/result`, 'invalid_value', `${base}/result is not allowed when form is "rule".`, 'Remove result from rule judgments; use formation_rule instead.'));
        } else if (j.form === 'conclusion') {
          if (!Object.hasOwn(j, 'result')) out.push(diag(`${base}/result`, 'missing_field', `${base}/result is required when form is "conclusion".`, 'Add result to this conclusion judgment.'));
          if (Object.hasOwn(j, 'formation_rule')) out.push(diag(`${base}/formation_rule`, 'invalid_value', `${base}/formation_rule is not allowed when form is "conclusion".`, 'Remove formation_rule from conclusion judgments; use result instead.'));
        }
        const compCheck = inspectMethodComponents(j, table);
        if (compCheck) {
          if (compCheck.duplicate_roles.length) {
            out.push({
              ...diag(`${base}/method/components`, 'duplicate_method_roles',
                `Method "${compCheck.term}" repeats role(s): ${compCheck.duplicate_roles.map(d => `${d.role} (${d.component_ids.join(', ')})`).join('; ')}.`,
                DUPLICATE_ROLE_FIX_HINT),
              duplicate_roles: compCheck.duplicate_roles,
              invalid_roles: compCheck.invalid_roles,
              missing_required_roles: compCheck.missing_required_roles,
              fix_hint: DUPLICATE_ROLE_FIX_HINT,
            });
          }
          if (compCheck.invalid_roles.length) {
            out.push({
              ...diag(`${base}/method/components`, 'invalid_method_roles',
                `Method "${compCheck.term}" has role(s) outside its vocabulary: ${compCheck.invalid_roles.join(', ')}.`,
                `Allowed roles for "${compCheck.term}": ${[...compCheck.expected, ...compCheck.optional].join(', ')}.`),
              duplicate_roles: compCheck.duplicate_roles,
              invalid_roles: compCheck.invalid_roles,
              missing_required_roles: compCheck.missing_required_roles,
            });
          }
          if (compCheck.missing_required_roles.length) {
            out.push({
              ...diag(`${base}/method/components`, 'missing_method_roles',
                `Method "${compCheck.term}" is missing required role(s): ${compCheck.missing_required_roles.join(', ')}.`,
                `Required roles for "${compCheck.term}": ${compCheck.expected.join(', ')}.`),
              duplicate_roles: compCheck.duplicate_roles,
              invalid_roles: compCheck.invalid_roles,
              missing_required_roles: compCheck.missing_required_roles,
            });
          }
        }
      });
    } else if (input.payload.judgments !== undefined) out.push(diag('/payload/judgments', 'invalid_value', '/payload/judgments must be an array.', ''));
  }
  if (input.members !== undefined && !Array.isArray(input.members)) out.push(diag('/members', 'invalid_value', '/members must be an array.', 'Use "members": [].'));
  return out;
}

function normalizeFocusText(text) {
  return String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function isProvidedDeclaration(decl) {
  return isObj(decl) && decl.state === 'provided' && decl.value !== null && decl.value !== undefined && (!Array.isArray(decl.value) || decl.value.length > 0);
}

function isCatchAllScope(text) {
  const trimmed = String(text || '').trim();
  return trimmed.length < 8 || CATCH_ALL_SCOPES.has(trimmed.toLowerCase());
}

function focusDisplayWidth(text) {
  let w = 0;
  for (const ch of String(text || '')) {
    const cp = ch.codePointAt(0);
    w += (cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xff01 && cp <= 0xff60) ? 2 : 1;
  }
  return w;
}

// Single-source focus weighting aligned with `schema/quality-contract.json`:
// - Exclude Chinese/English punctuation, whitespace, control, ignorable, and symbol characters.
// - Each non-ASCII letter / CJK character counts as 1 weighted unit.
// - Each contiguous ASCII word token (`[A-Za-z0-9]+` with internal `.`/`_`/`-` joins) counts as 1 weighted unit.
function weightedFocusUnits(text) {
  const normalized = String(text || '').normalize('NFC');
  const segments = FOCUS_GRAPHEMES
    ? Array.from(FOCUS_GRAPHEMES.segment(normalized), s => s.segment)
    : [...normalized];
  let units = 0;
  let inAsciiWord = false;
  for (const segment of segments) {
    if (!/[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Control}\p{Punctuation}\p{Symbol}]/u.test(segment)) {
      if (!/^[._-]+$/.test(segment)) inAsciiWord = false;
      continue;
    }
    const stripped = segment.replace(/[\p{Default_Ignorable_Code_Point}\p{Mark}]/gu, '');
    if (/^[A-Za-z0-9]+$/.test(stripped)) {
      if (!inAsciiWord) {
        units += 1;
        inAsciiWord = true;
      }
      continue;
    }
    if (/^[\p{Letter}\p{Number}]/u.test(stripped)) {
      inAsciiWord = false;
      units += 1;
      continue;
    }
    inAsciiWord = false;
  }
  return units;
}

function countEnglishWords(text) {
  const normalized = String(text || '').normalize('NFC');
  const matches = normalized.match(/[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*/g);
  return matches ? matches.length : 0;
}

function detectFocusLanguage(text, manifestLanguages) {
  const normalized = String(text || '').normalize('NFC');
  const cjkCount = (normalized.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  if (cjkCount >= 2) return 'zh';
  if (/[A-Za-z]/.test(normalized)) return 'en';
  const langHint = Array.isArray(manifestLanguages) ? manifestLanguages[0] : manifestLanguages;
  return /^zh\b/i.test(String(langHint || '')) ? 'zh' : 'en';
}

function evaluateFocusLength(text, manifestLanguages) {
  const trimmed = String(text || '').normalize('NFC').trim();
  const lang = detectFocusLanguage(trimmed, manifestLanguages);
  const chars = [...trimmed].length;
  const normBare = normalizeFocusText(trimmed);
  const isVagueStub = Boolean(normBare) && FOCUS_LIMITS.vague_stubs.some(s => normalizeFocusText(s) === normBare);
  if (lang === 'zh') {
    const units = weightedFocusUnits(trimmed);
    const lim = FOCUS_LIMITS.zh;
    let level = 'ok';
    let reason = null;
    if (isVagueStub) { level = 'error'; reason = 'vague_stub'; }
    else if (units < lim.min_units) { level = 'error'; reason = 'below_min_units'; }
    else if (units > lim.error_above_units) { level = 'error'; reason = 'above_error_units'; }
    else if (chars > lim.max_chars) { level = 'error'; reason = 'above_max_chars'; }
    else if (units > lim.warning_above_units) { level = 'warning'; reason = 'above_warning_units'; }
    return { lang, units, words: null, chars, level, reason, limits: lim };
  }
  const words = countEnglishWords(trimmed);
  const lim = FOCUS_LIMITS.en;
  let level = 'ok';
  let reason = null;
  if (isVagueStub) { level = 'error'; reason = 'vague_stub'; }
  else if (words < lim.min_words) { level = 'error'; reason = 'below_min_words'; }
  else if (words > lim.error_above_words) { level = 'error'; reason = 'above_error_words'; }
  else if (chars > lim.error_above_chars) { level = 'error'; reason = 'above_error_chars'; }
  else if (words > lim.warning_above_words || chars > lim.preferred_max_chars) { level = 'warning'; reason = words > lim.warning_above_words ? 'above_warning_words' : 'above_preferred_chars'; }
  return { lang, units: words, words, chars, level, reason, limits: lim };
}

const COUNT_WORDS = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
});

function isVersionAbove100(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(String(version || '').trim());
  if (!m) return false;
  const major = Number(m[1]), minor = Number(m[2]), patch = Number(m[3]);
  return major > 1 || (major === 1 && (minor > 0 || patch > 0));
}

function inferAssetIdCount(assetId) {
  const raw = String(assetId || '').replace(/^asset:/, '').toLowerCase();
  const tokens = raw.split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (Object.hasOwn(COUNT_WORDS, t)) {
      // Handle compound words like twenty-five
      const next = tokens[i + 1];
      if ((t === 'twenty' || t === 'thirty' || t === 'forty' || t === 'fifty') && next && Object.hasOwn(COUNT_WORDS, next) && COUNT_WORDS[next] < 10) {
        return { count: COUNT_WORDS[t] + COUNT_WORDS[next], token: `${t}-${next}` };
      }
      return { count: COUNT_WORDS[t], token: t };
    }
    if (/^\d+$/.test(t)) {
      const next = tokens[i + 1] || '';
      if (/^(judgment|judgments|rule|rules|principle|principles|law|laws|thesis|theses|aphorism|aphorisms|lesson|lessons|tenet|tenets)$/.test(next)) {
        const n = Number(t);
        if (n >= 1 && n <= 1000) return { count: n, token: `${t}-${next}` };
      }
    }
  }
  return null;
}

function pushVersionAndIdDriftAdvisories(advisories, { assetId, version, lineage, judgmentCount, isDraft }) {
  if (isVersionAbove100(version) && (!Array.isArray(lineage) || lineage.length === 0)) {
    advisories.push({
      code: 'missing_lineage_on_revision',
      path: isDraft ? 'asset.lineage' : '/manifest/lineage',
      message: `version ${version} is above 1.0.0 but lineage is empty; record prior asset lineage so readers and diff tools can trace version ancestry.`,
    });
  }
  const inferred = inferAssetIdCount(assetId);
  if (inferred && judgmentCount > 0 && inferred.count !== judgmentCount) {
    advisories.push({
      code: 'asset_id_judgment_count_drift',
      path: isDraft ? 'asset.id' : '/manifest/asset_id',
      message: `asset_id "${assetId}" suggests ${inferred.count} item(s) ("${inferred.token}") but the asset contains ${judgmentCount} judgment(s); align the slug or document the scope change in history.`,
    });
  }
}

// Structural, MP4-compliant craft advisories. Never computes a numerical score,
// never evaluates substantive truth/ideology, and never alters validity.
function computeAdvisories(input, isDraft) {
  const advisories = [];
  if (!isObj(input)) return advisories;
  if (isDraft) {
    const judgments = Array.isArray(input.judgments) ? input.judgments : [];
    const hasGlobalGuard = hasBoundaryValue(input.boundaries);
    const hasSources = Array.isArray(input.sources) && input.sources.length > 0;
    const isWorksProvenance = input.asset?.provenance_mode === 'works';
    const assetTitleNorm = isText(input.asset?.title) ? normalizeFocusText(input.asset.title) : '';
    const focusMap = new Map();
    let omittedMethodCount = 0;
    const isSmallTasteDraft = judgments.length <= 5 && judgments.every(j => isObj(j) && (j.answer_kind === 'preference' || j.method === 'feeling' || j.method?.term === 'feeling'));
    pushVersionAndIdDriftAdvisories(advisories, {
      assetId: input.asset?.id,
      version: input.asset?.version,
      lineage: input.asset?.lineage,
      judgmentCount: judgments.length,
      isDraft: true,
    });
    if (Array.isArray(input.sources)) {
      input.sources.forEach((src, sIdx) => {
        const lic = src?.lineage?.license;
        if (isText(lic) && ND_LICENSE_RE.test(lic.trim())) {
          advisories.push({
            code: 'derivation_nd_license',
            path: `sources[${sIdx}].lineage.license`,
            message: `source "${src.id ?? sIdx}" declares NoDerivatives license "${lic.trim()}"; verify you hold explicit permission before publishing derived judgments.`,
          });
        }
      });
    }
    const isChineseDraft = /^zh\b/i.test(String(input.asset?.language || ''));
    judgments.forEach((j, i) => {
      if (!isObj(j)) return;
      const p = `judgments[${i}]`;
      const focus = isText(j.focus) ? j.focus.trim() : '';
      const stmt = isText(j.statement)
        ? j.statement.trim()
        : (typeof j.formation_rule === 'string' ? j.formation_rule.trim() : (isText(j.formation_rule?.statement) ? j.formation_rule.statement.trim() : ''));
      if (focus && (focusDisplayWidth(focus) < 12 || (assetTitleNorm && normalizeFocusText(focus) === assetTitleNorm))) {
        advisories.push({ code: 'vague_or_short_focus', path: `${p}.focus`, message: 'focus is very short or repeats the asset title; write a self-contained catalog question/topic so Agents reading only the catalog can pick it accurately.' });
      }
      const focusLen = focus ? evaluateFocusLength(focus, [input.asset?.language]) : null;
      if (focusLen && (focusLen.level === 'warning' || focusLen.reason === 'above_error_units' || focusLen.reason === 'above_max_chars' || focusLen.reason === 'above_error_words' || focusLen.reason === 'above_error_chars')) {
        advisories.push({
          code: 'long_focus',
          path: `${p}.focus`,
          message: focusLen.lang === 'zh'
            ? `目录题名含 ${focusLen.units} 个权重单元 / ${focusLen.chars} 字符（标点与空白不计权重），超过提醒线 ${focusLen.limits.warning_above_units}（硬阻断线 ${focusLen.limits.error_above_units} 单元或 ${focusLen.limits.max_chars} 字符）。`
            : `focus spans ${focusLen.words} words / ${focusLen.chars} chars, above warning threshold ${focusLen.limits.warning_above_words} words / ${focusLen.limits.preferred_max_chars} chars (hard error above ${focusLen.limits.error_above_words} words or ${focusLen.limits.error_above_chars} chars).`,
        });
      }
      if (focus && stmt && focus === stmt) {
        advisories.push({ code: 'tautological_statement', path: `${p}.statement`, message: 'statement verbatim repeats focus; state the concrete decision or conclusion instead of repeating the question.' });
      }
      if (isObj(j.method) && isObj(j.method.roles) && stmt) {
        for (const [rk, rv] of Object.entries(j.method.roles)) {
          if (isText(rv) && rv.trim() === stmt) {
            advisories.push({ code: 'method_repeats_statement', path: `${p}.method.roles.${rk}`, message: `method role "${rk}" verbatim repeats statement; explain how the judgment was formed rather than restating the conclusion.` });
            break;
          }
        }
      }
      const hasJudgmentBoundary = hasBoundaryValue(j.boundaries);
      const hasJudgmentException = Array.isArray(j.exceptions) && j.exceptions.length > 0;
      if (!hasJudgmentBoundary && !hasGlobalGuard) {
        advisories.push({ code: 'unbounded_judgment', path: `${p}.boundaries`, message: 'neither this judgment nor the asset declares boundaries; consider stating where this judgment stops applying so Agents do not over-apply it.' });
      }
      if (stmt && ABSOLUTIST_RE.test(stmt) && !hasJudgmentBoundary && !hasJudgmentException) {
        advisories.push({ code: 'unbounded_absolutism', path: `${p}.statement`, message: 'statement uses absolutist wording without judgment-level boundaries or exceptions; state where the rule stops applying or what exception overrides it.' });
      }
      if (isText(j.applies_when) && isCatchAllScope(j.applies_when)) {
        advisories.push({ code: 'overbroad_scope', path: `${p}.applies_when`, message: 'applies_when is very short or catch-all; name concrete task conditions so Agents can filter irrelevant judgments.' });
      }
      if (hasSources && !isWorksProvenance) {
        const mTerm = typeof j.method === 'string' ? j.method : j.method?.term;
        if (mTerm === 'feeling') {
          advisories.push({ code: 'research_provenance_mismatch', path: `${p}.method`, message: 'asset cites research sources[] while this judgment uses method "feeling"; use evidence_analysis or another reasoning method when grounding claims in sources.' });
        }
        if (!Array.isArray(j.source_refs) || j.source_refs.length === 0) {
          advisories.push({ code: 'research_provenance_mismatch', path: `${p}.source_refs`, message: 'asset declares sources[] but this judgment omits source_refs; link supporting source ids so readers and exact_selection preserve provenance.' });
        }
      }
      if (focus) {
        const norm = normalizeFocusText(focus);
        if (!focusMap.has(norm)) focusMap.set(norm, []);
        focusMap.get(norm).push({ index: i, path: `${p}.focus` });
      }
      if (j.method === undefined) omittedMethodCount += 1;
    });
    for (const entries of focusMap.values()) {
      if (entries.length > 1) {
        advisories.push({ code: 'duplicate_focus', path: entries[1].path, message: `judgments at ${entries.map(e => e.path).join(' and ')} ask the same focus question; split distinct sub-questions or merge them.` });
      }
    }
    if (judgments.length >= 6 && (!Array.isArray(input.relationships) || input.relationships.length === 0)) {
      advisories.push({ code: 'isolated_multi_judgment', path: 'relationships', message: `asset has ${judgments.length} judgments and 0 relationships; consider linking mutually reinforcing, qualifying, or conflicting judgments so exact_selection pulls paired brakes into closure.` });
    }
    if (omittedMethodCount >= 3 && !isSmallTasteDraft) {
      advisories.push({ code: 'uniform_default_method', path: 'judgments', message: `${omittedMethodCount} judgments omit method (defaulting to "other"); keep omitted for intuitive taste or unstated convictions, or declare tradeoff, criteria_comparison, observation, experience, or evidence_analysis where explicit reasoning exists.` });
    }
    return advisories;
  }
  const payload = isObj(input.payload) ? input.payload : {};
  const judgments = Array.isArray(payload.judgments) ? payload.judgments : [];
  pushVersionAndIdDriftAdvisories(advisories, {
    assetId: input.manifest?.asset_id,
    version: input.manifest?.version,
    lineage: input.manifest?.lineage,
    judgmentCount: judgments.length,
    isDraft: false,
  });
  const hasGlobalGuard = isProvidedDeclaration(payload.declarations?.boundaries)
    || (Array.isArray(payload.conditions) && payload.conditions.length > 0)
    || (Array.isArray(payload.exceptions) && payload.exceptions.length > 0);
  const hasSources = Array.isArray(payload.sources) && payload.sources.length > 0;
  const sourceUsesByJudgment = new Set(
    (Array.isArray(payload.source_uses) ? payload.source_uses : [])
      .filter(u => isObj(u) && u.target_kind === 'judgment' && isText(u.target_ref))
      .map(u => u.target_ref),
  );
  const assetTitleNorm = isText(input.manifest?.title) ? normalizeFocusText(input.manifest.title) : '';
  const focusMap = new Map();
  judgments.forEach((j, i) => {
    if (!isObj(j)) return;
    const p = `/payload/judgments/${i}`;
    const focus = isText(j.focus) ? j.focus.trim() : '';
    const stmt = isText(j.core_expression?.statement) ? j.core_expression.statement.trim() : '';
    if (focus && (focusDisplayWidth(focus) < 12 || (assetTitleNorm && normalizeFocusText(focus) === assetTitleNorm))) {
      advisories.push({ code: 'vague_or_short_focus', path: `${p}/focus`, message: 'focus is very short or repeats the asset title; write a self-contained catalog question/topic so Agents reading only the catalog can pick it accurately.' });
    }
    const focusLen = focus ? evaluateFocusLength(focus, input.manifest?.languages) : null;
    if (focusLen && (focusLen.level === 'warning' || focusLen.reason === 'above_error_units' || focusLen.reason === 'above_max_chars' || focusLen.reason === 'above_error_words' || focusLen.reason === 'above_error_chars')) {
      advisories.push({
        code: 'long_focus',
        path: `${p}/focus`,
        message: focusLen.lang === 'zh'
          ? `目录题名含 ${focusLen.units} 个权重单元 / ${focusLen.chars} 字符（标点与空白不计权重），超过提醒线 ${focusLen.limits.warning_above_units}（硬阻断线 ${focusLen.limits.error_above_units} 单元或 ${focusLen.limits.max_chars} 字符）。`
          : `focus spans ${focusLen.words} words / ${focusLen.chars} chars, above warning threshold ${focusLen.limits.warning_above_words} words / ${focusLen.limits.preferred_max_chars} chars (hard error above ${focusLen.limits.error_above_words} words or ${focusLen.limits.error_above_chars} chars).`,
      });
    }
    if (focus && stmt && focus === stmt) {
      advisories.push({ code: 'tautological_statement', path: `${p}/core_expression/statement`, message: 'core_expression.statement verbatim repeats focus; state the concrete conclusion instead of repeating the question.' });
    }
    if (Array.isArray(j.method?.components) && stmt) {
      for (let cIdx = 0; cIdx < j.method.components.length; cIdx++) {
        const comp = j.method.components[cIdx];
        if (isText(comp?.statement) && comp.statement.trim() === stmt) {
          advisories.push({ code: 'method_repeats_statement', path: `${p}/method/components/${cIdx}/statement`, message: `method component "${comp.role ?? cIdx}" verbatim repeats core_expression.statement; explain how the judgment was formed rather than restating the conclusion.` });
          break;
        }
      }
    }
    const hasJudgmentGuard = isProvidedDeclaration(j.boundaries) || isProvidedDeclaration(j.exceptions);
    if (!hasJudgmentGuard && !hasGlobalGuard) {
      advisories.push({ code: 'unbounded_judgment', path: `${p}/boundaries`, message: 'judgment declares no boundaries or exceptions and the asset declares no global boundaries/conditions/exceptions; consider stating where it stops applying.' });
    }
    if (stmt && ABSOLUTIST_RE.test(stmt) && !hasJudgmentGuard) {
      advisories.push({ code: 'unbounded_absolutism', path: `${p}/core_expression/statement`, message: 'core_expression.statement uses absolutist wording without judgment-level boundaries or exceptions; state where the rule stops applying or what exception overrides it.' });
    }
    const scopeStmt = j.scope?.statement;
    if (isText(scopeStmt) && isCatchAllScope(scopeStmt)) {
      advisories.push({ code: 'overbroad_scope', path: `${p}/scope/statement`, message: 'scope.statement is very short or catch-all; name concrete applicability conditions so Agents can filter irrelevant judgments.' });
    }
    if (hasSources && j.method?.method?.term === 'feeling') {
      advisories.push({ code: 'research_provenance_mismatch', path: `${p}/method`, message: 'asset declares sources[] while this judgment uses method "feeling"; use evidence_analysis or another reasoning method when grounding claims in sources.' });
    }
    if (hasSources && isText(j.id) && !sourceUsesByJudgment.has(j.id) && !(Array.isArray(payload.source_uses) && payload.source_uses.length > 0)) {
      advisories.push({ code: 'research_provenance_mismatch', path: '/payload/source_uses', message: 'asset declares sources[] but has no source_uses[] links; link sources to judgments or materials so readers preserve provenance.' });
    }
    if (focus) {
      const norm = normalizeFocusText(focus);
      if (!focusMap.has(norm)) focusMap.set(norm, []);
      focusMap.get(norm).push({ index: i, path: `${p}/focus` });
    }
    if (j.form === 'conclusion' && j.result?.value?.kind === 'text' && isText(j.result.value.value) && stmt && j.result.value.value.trim() !== stmt) {
      advisories.push({ code: 'conclusion_result_diverges', path: `${p}/result/value/value`, message: 'result.value.value differs from core_expression.statement on this conclusion judgment; update both fields together unless the scalar result intentionally differs from the prose conclusion.' });
    }
  });
  for (const entries of focusMap.values()) {
    if (entries.length > 1) {
      advisories.push({ code: 'duplicate_focus', path: entries[1].path, message: `judgments at ${entries.map(e => e.path).join(' and ')} ask the same focus question; split distinct sub-questions or merge them.` });
    }
  }
  if (judgments.length >= 6 && (!Array.isArray(payload.relationships) || payload.relationships.length === 0)) {
    advisories.push({ code: 'isolated_multi_judgment', path: '/payload/relationships', message: `asset has ${judgments.length} judgments and 0 relationships; consider linking mutually reinforcing, qualifying, or conflicting judgments so exact_selection pulls paired brakes into closure.` });
  }
  return advisories;
}

function isSourceEditsShape(input) {
  return isObj(input)
    && input.members === undefined
    && isObj(input.manifest)
    && isObj(input.payload)
    && SOURCE_EDITS_MANIFEST_EXTRA_KEYS.some(k => Object.hasOwn(input.manifest, k));
}

function validateInput(input, options = {}) {
  if (isObj(input) && input.status === 'source_opened' && isObj(input.edits)) {
    input = input.edits;
    options = { ...options, sourceEdits: true };
  }
  const sourceEdits = options.sourceEdits === true || isSourceEditsShape(input);
  const draft = !sourceEdits && isObj(input) && (input.format !== undefined || (input.manifest === undefined && input.payload === undefined));
  const diagnostics = draft ? validateDraft(isObj(input) ? input : {}) : validateFull(input, { sourceEdits });
  if (draft && !isObj(input)) diagnostics.unshift(diag('', 'not_an_object', 'Draft must be a JSON object.', 'Start from scaffoldDraft().'));
  if (diagnostics.length) return { status: 'invalid', diagnostics };
  const judgment_count = draft ? input.judgments.length : input.payload.judgments.length;
  return {
    status: 'valid',
    input_kind: draft ? 'draft' : (sourceEdits ? 'source_edits' : 'authored'),
    judgment_count,
    diagnostics: [],
    advisories: computeAdvisories(input, draft),
  };
}

// Ask Core itself (the authority) and translate a rejection into the same
// diagnostic shape. A draft is compiled first; compile problems come back as-is.
async function validateWithCore(input) {
  if (isObj(input) && input.status === 'source_opened' && isObj(input.edits)) {
    input = input.edits;
  }
  const local = validateInput(input);
  if (local.status === 'invalid') return local;
  if (local.input_kind === 'source_edits') {
    if (Array.isArray(input.payload?.resources) && input.payload.resources.length > 0) return local;
    const cleanManifest = { ...input.manifest };
    for (const k of SOURCE_EDITS_MANIFEST_EXTRA_KEYS) delete cleanManifest[k];
    if (cleanManifest.access === 'licensed') delete cleanManifest.access;
    if (cleanManifest.runtime && Array.isArray(cleanManifest.runtime.mandatory_entries)) {
      cleanManifest.runtime = {
        ...cleanManifest.runtime,
        mandatory_entries: cleanManifest.runtime.mandatory_entries.filter(n => n !== 'payload.kdnab' && !n.startsWith('sections/')),
      };
    }
    input = { manifest: cleanManifest, payload: input.payload, members: [] };
  }
  const full = isObj(input) && input.format === FORMAT ? compileDraft(input) : input;
  const creationNode = dynamicNodeRequire('@aikdna/kdna-core/creation-sections-node');
  const binding = dynamicNodeRequire('../public-contract-binding.json');
  if (!creationNode || !binding) return local;
  const { admitNativeCreationRequest, createNativeCreationAuthority, createSectionAssetNode } = creationNode;
  const request = admitNativeCreationRequest({ request_id: 'draft:' + randomUUID(), tuple: binding.tuple, operation: 'create_public_asset', timeout_ms: 60000 });
  if (request.status !== 'admitted_request') return { status: 'invalid', diagnostics: [diag('', 'core_request_rejected', 'Core refused the creation request.', 'Check the installed @aikdna/kdna-core matches this CLI.')] };
  const produced = await createSectionAssetNode(full, request.request, createNativeCreationAuthority(() => true));
  if (produced.status === 'produced') return local;
  const raw = Array.isArray(produced?.core?.diagnostics) ? produced.core.diagnostics : [];
  const table = roleTable();
  const judgments = Array.isArray(full?.payload?.judgments) ? full.payload.judgments : [];
  const diagnostics = raw.map(d => {
    const field = typeof d?.field === 'string' ? d.field : '';
    const compMatch = /^\/payload\/judgments\/(\d+)\/method\/components$/.exec(field);
    if (compMatch) {
      const compCheck = inspectMethodComponents(judgments[Number(compMatch[1])], table);
      if (compCheck && compCheck.duplicate_roles.length) {
        return {
          ...diag(field, String(d?.code || d?.reason || produced.code || 'core_rejected'),
            `Core rejected ${field} (${d?.code || 'READ_CORE_INVALID'}): duplicate role(s) ${compCheck.duplicate_roles.map(x => x.role).join(', ')}.`,
            DUPLICATE_ROLE_FIX_HINT),
          duplicate_roles: compCheck.duplicate_roles,
          invalid_roles: compCheck.invalid_roles,
          missing_required_roles: compCheck.missing_required_roles,
          fix_hint: DUPLICATE_ROLE_FIX_HINT,
        };
      }
    }
    return diag(field, String(d?.code || d?.reason || produced.code || 'core_rejected'), `Core rejected ${field || 'the input'}${d?.code ? ` (${d.code})` : ''}.`, 'Compare this field with docs/authoring-field-reference.md.');
  });
  if (!diagnostics.length) diagnostics.push(diag('', String(produced.code || produced.status || 'core_rejected'), 'Core rejected the input.', 'Compare the input with docs/authoring-field-reference.md.'));
  return { status: 'invalid', diagnostics };
}

// ---- Controlled kdna.draft/1 Reverse-Projection (`exportDraftFromSource`) -----------

function decodeReadingSectionsExtension(ext) {
  if (!isObj(ext) || ext.definition !== 'kdna.reading-sections/1') return null;
  const decoded = fromSemanticValue(ext.value);
  if (!isObj(decoded) || !Array.isArray(decoded.sections)) return null;
  return decoded.sections
    .filter(s => isObj(s) && isText(s.title) && Array.isArray(s.judgment_ids) && s.judgment_ids.length > 0)
    .map(s => ({
      ...(isText(s.id) ? { id: s.id } : {}),
      ...(isText(s.number) ? { number: s.number } : {}),
      title: s.title,
      ...(isText(s.range) ? { range: s.range } : {}),
      judgments: [...s.judgment_ids],
    }));
}

function decodeSourceProvenanceExtension(ext) {
  if (!isObj(ext) || ext.definition !== SOURCE_PROVENANCE_DEFINITION) return null;
  const decoded = fromSemanticValue(ext.value);
  if (!isObj(decoded) || !Array.isArray(decoded.sources)) return null;
  const map = new Map();
  for (const row of decoded.sources) {
    if (isObj(row) && isText(row.source_id)) map.set(row.source_id, row);
  }
  return map;
}

function decompileBoundaries(boundaryDecl) {
  if (!isObj(boundaryDecl) || boundaryDecl.state !== 'provided' || !Array.isArray(boundaryDecl.value) || boundaryDecl.value.length === 0) {
    return null;
  }
  const items = boundaryDecl.value.filter(isObj).map(b => (
    b.effect && b.effect !== 'limit'
      ? { statement: b.statement, effect: b.effect }
      : b.statement
  ));
  if (items.length === 0) return null;
  return items.length === 1 && typeof items[0] === 'string' ? items[0] : items;
}

function decompileExceptions(exceptionsList, conditionsById) {
  if (!Array.isArray(exceptionsList) || exceptionsList.length === 0) return undefined;
  return exceptionsList.filter(isObj).map(exc => {
    const condId = typeof exc.when === 'string' ? exc.when : exc.when?.id;
    const cond = condId ? conditionsById.get(condId) : null;
    const whenText = cond?.expression?.statement ?? exc.statement ?? 'specified exception condition';
    const isReplace = exc.effect?.kind === 'replace_limit' && isText(exc.effect?.replacement?.statement);
    const out = {
      when: whenText,
      ...(isText(exc.statement) ? { statement: exc.statement } : {}),
      then: isReplace ? 'replace_boundary' : 'waive',
      ...(isReplace ? { replace_boundary: exc.effect.replacement.statement } : {}),
    };
    return out;
  });
}

function exportDraftFromSource(sourceBundle, options = {}) {
  const allowLossy = options.allowLossy === true;
  const manifest = sourceBundle?.manifest ?? {};
  const payload = sourceBundle?.payload ?? {};
  const originalMembers = Array.isArray(sourceBundle?.original_members) ? sourceBundle.original_members : [];
  const unrepresentable = [];
  const flagLossy = (feature, field, detail) => {
    unrepresentable.push({ feature, field, detail });
  };

  // 1. Detect 0.6.0 features outside kdna.draft/1's controlled authoring subset
  const attachmentMembers = originalMembers.filter(m => typeof m?.name === 'string' && (m.name.startsWith('attachments/') || m.name.startsWith('resources/')));
  const resourceCount = (Array.isArray(payload.resources) ? payload.resources.length : 0)
    + (Array.isArray(manifest.resources) ? manifest.resources.length : 0);
  if (attachmentMembers.length > 0 || resourceCount > 0) {
    flagLossy('attachments_or_resources', '/manifest/resources', `Asset contains ${attachmentMembers.length} attachment member(s) and ${resourceCount} resource declaration(s).`);
  }
  if (originalMembers.some(m => typeof m?.name === 'string' && (m.name === 'signature.kdsig' || m.name.endsWith('.kdsig'))) || sourceBundle?.has_signature === true) {
    flagLossy('cryptographic_signature', 'signature.kdsig', 'Re-compiling from kdna.draft/1 creates a new unsigned container and cannot preserve signature.kdsig.');
  }
  if (Array.isArray(payload.materials) && payload.materials.length > 0) {
    flagLossy('standalone_materials', '/payload/materials', `Asset declares ${payload.materials.length} standalone material node(s).`);
  }
  if (Array.isArray(payload.dependencies) && payload.dependencies.length > 0) {
    flagLossy('external_dependencies', '/payload/dependencies', `Asset declares ${payload.dependencies.length} external dependency entry(ies).`);
  }
  if (Array.isArray(payload.contracts) && payload.contracts.length > 0) {
    flagLossy('payload_contracts', '/payload/contracts', `Asset declares ${payload.contracts.length} top-level contract(s).`);
  }
  if (Array.isArray(manifest.languages) && manifest.languages.length > 1) {
    flagLossy('multiple_languages', '/manifest/languages', `Manifest declares multiple languages (${manifest.languages.join(', ')}); kdna.draft/1 carries a single asset.language.`);
  }
  if (isObj(payload.kernel) && ((payload.kernel.purpose?.kind && payload.kernel.purpose.kind !== 'summary') || (Array.isArray(payload.kernel.foundation_refs) && payload.kernel.foundation_refs.length > 0))) {
    flagLossy('custom_kernel_foundations', '/payload/kernel', 'Payload declares custom kernel purpose or foundation_refs.');
  }
  if (isObj(payload.cohesion)) {
    flagLossy('payload_cohesion', '/payload/cohesion', 'Payload declares explicit cohesion metadata.');
  }
  if (isObj(payload.content_risk) && payload.content_risk.state === 'provided') {
    flagLossy('payload_content_risk', '/payload/content_risk', 'Payload declares explicit content_risk metadata.');
  }

  const rawSlug = String(manifest.asset_id ?? '').startsWith('asset:')
    ? String(manifest.asset_id).slice(6)
    : String(manifest.asset_id ?? 'exported-draft');
  let slug = rawSlug;
  if (!SLUG.test(rawSlug)) {
    flagLossy('non_slug_asset_id', '/manifest/asset_id', `manifest.asset_id "${manifest.asset_id}" is outside kdna.draft/1 lowercase slug syntax.`);
    const lowered = rawSlug.toLowerCase();
    let normalized = '';
    let prevDash = false;
    for (let i = 0; i < lowered.length; i += 1) {
      const code = lowered.charCodeAt(i);
      const allowed = (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 46 || code === 95 || code === 45;
      if (allowed) {
        normalized += lowered[i];
        prevDash = false;
      } else if (!prevDash) {
        normalized += '-';
        prevDash = true;
      }
    }
    const isAsciiAlnum = code => (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    let start = 0;
    let end = normalized.length;
    while (start < end && !isAsciiAlnum(normalized.charCodeAt(start))) start += 1;
    while (end > start && !isAsciiAlnum(normalized.charCodeAt(end - 1))) end -= 1;
    slug = normalized.slice(start, end) || 'exported-draft';
  }

  // Extensions
  let sections = undefined;
  let provenanceBySource = new Map();
  const passthroughExtensions = [];
  for (const [eIdx, ext] of (Array.isArray(payload.extensions) ? payload.extensions : []).entries()) {
    if (!isObj(ext)) continue;
    if (ext.critical === true) {
      flagLossy('critical_asset_extension', `/payload/extensions/${eIdx}`, `Critical extension "${ext.id}" (${ext.definition}) cannot be downgraded to non-critical kdna.draft/1.`);
      continue;
    }
    if (ext.definition === 'kdna.reading-sections/1') {
      const decodedSecs = decodeReadingSectionsExtension(ext);
      if (decodedSecs) { sections = decodedSecs; continue; }
    }
    if (ext.definition === SOURCE_PROVENANCE_DEFINITION) {
      const decodedProv = decodeSourceProvenanceExtension(ext);
      if (decodedProv) { provenanceBySource = decodedProv; continue; }
    }
    passthroughExtensions.push({
      id: ext.id,
      critical: false,
      definition: ext.definition,
      value: fromSemanticValue(ext.value),
    });
  }

  // Shared declarations
  let worldview = undefined;
  let valueOrder = undefined;
  for (const [sdIdx, sd] of (Array.isArray(payload.shared_declarations) ? payload.shared_declarations : []).entries()) {
    if (!isObj(sd)) continue;
    const isAssetScope = sd.applies_to?.kind === 'asset';
    if (sd.kind === 'worldview' && isAssetScope && Array.isArray(sd.value) && worldview === undefined) {
      worldview = [...sd.value];
    } else if (sd.kind === 'value_order' && isAssetScope && Array.isArray(sd.value) && valueOrder === undefined) {
      valueOrder = [...sd.value];
    } else {
      flagLossy('custom_or_scoped_shared_declaration', `/payload/shared_declarations/${sdIdx}`, `Shared declaration "${sd.id}" (${sd.kind}, scope=${sd.applies_to?.kind ?? 'unknown'}) cannot be represented losslessly.`);
    }
  }

  // Source uses
  const sourceRefsByJudgment = new Map();
  for (const [suIdx, su] of (Array.isArray(payload.source_uses) ? payload.source_uses : []).entries()) {
    if (!isObj(su)) continue;
    if (su.target_kind === 'judgment' && su.role === 'support' && isText(su.target_ref) && isText(su.source_ref)) {
      if (!sourceRefsByJudgment.has(su.target_ref)) sourceRefsByJudgment.set(su.target_ref, []);
      const arr = sourceRefsByJudgment.get(su.target_ref);
      if (!arr.includes(su.source_ref)) arr.push(su.source_ref);
    } else {
      flagLossy('non_judgment_support_source_use', `/payload/source_uses/${suIdx}`, `source_use "${su.id}" targets ${su.target_kind} with role "${su.role}".`);
    }
  }

  // Examples
  const examplesByJudgment = new Map();
  for (const [exIdx, ex] of (Array.isArray(payload.examples) ? payload.examples : []).entries()) {
    if (!isObj(ex)) continue;
    const adopted = Array.isArray(ex.adopted_judgments) ? ex.adopted_judgments : [];
    const singleLocal = adopted.length === 1 && adopted[0]?.kind === 'local' && isText(adopted[0]?.judgment_id);
    const singleDisp = Array.isArray(ex.results) && ex.results.length === 1 && isText(ex.results[0]?.statement);
    const noInputRefs = !Array.isArray(ex.input_refs) || ex.input_refs.length === 0;
    const jid = singleLocal ? adopted[0].judgment_id : null;
    if (!singleLocal || !singleDisp || !noInputRefs) {
      flagLossy('complex_or_multi_judgment_example', `/payload/examples/${exIdx}`, `Example "${ex.id}" spans multiple judgments, multiple results, or input_refs.`);
      if (!jid) continue;
    }
    let contextText = ex.context ?? '';
    let inputText = undefined;
    for (const marker of ['\n输入：', '\nInput: ']) {
      const pos = contextText.indexOf(marker);
      if (pos > 0) {
        inputText = contextText.slice(pos + marker.length);
        contextText = contextText.slice(0, pos);
        break;
      }
    }
    if (!examplesByJudgment.has(jid)) examplesByJudgment.set(jid, []);
    examplesByJudgment.get(jid).push({
      summary: ex.title ?? ex.id,
      context: contextText,
      ...(isText(inputText) ? { input: inputText } : {}),
      application: ex.application ?? '',
      result: ex.results?.[0]?.statement ?? '',
    });
  }

  const conditionsById = new Map((Array.isArray(payload.conditions) ? payload.conditions : []).filter(isObj).map(c => [c.id, c]));
  const reasonsById = new Map((Array.isArray(payload.reasons) ? payload.reasons : []).filter(isObj).map(r => [r.id, r]));

  // Actors & Creator / Rights Holder
  const actors = (Array.isArray(payload.actors) ? payload.actors : []).filter(isObj).map(a => ({
    id: String(a.id ?? 'author').startsWith('actor:') ? String(a.id).slice(6) : String(a.id ?? 'author'),
    name: a.name ?? 'Author',
    ...(a.kind && a.kind !== 'person' ? { kind: a.kind } : {}),
  }));
  if (actors.length === 0 && isObj(manifest.creator)) {
    actors.push({
      id: String(manifest.creator.id ?? 'author').startsWith('actor:') ? String(manifest.creator.id).slice(6) : String(manifest.creator.id ?? 'author'),
      name: manifest.creator.name ?? 'Author',
      ...(manifest.creator.kind && manifest.creator.kind !== 'person' ? { kind: manifest.creator.kind } : {}),
    });
  }

  let creator = undefined;
  let rightsHolder = undefined;
  if (payload.attributions?.state === 'provided' && Array.isArray(payload.attributions.value)) {
    for (const [atIdx, attr] of payload.attributions.value.entries()) {
      if (!isObj(attr)) continue;
      if (attr.role === 'creator' && Array.isArray(attr.actor_ids) && attr.actor_ids.length === 1 && creator === undefined) {
        const aid = attr.actor_ids[0].startsWith('actor:') ? attr.actor_ids[0].slice(6) : attr.actor_ids[0];
        const matchedActor = actors.find(a => a.id === aid);
        creator = matchedActor && isText(attr.statement)
          ? { id: aid, name: matchedActor.name, ...(matchedActor.kind ? { kind: matchedActor.kind } : {}), statement: attr.statement }
          : aid;
      } else if (attr.role === 'rights_holder' && Array.isArray(attr.actor_ids) && attr.actor_ids.length === 1 && rightsHolder === undefined) {
        const aid = attr.actor_ids[0].startsWith('actor:') ? attr.actor_ids[0].slice(6) : attr.actor_ids[0];
        const matchedActor = actors.find(a => a.id === aid);
        rightsHolder = matchedActor && isText(attr.statement)
          ? { id: aid, name: matchedActor.name, ...(matchedActor.kind ? { kind: matchedActor.kind } : {}), statement: attr.statement }
          : aid;
      } else {
        flagLossy('multi_actor_or_custom_attribution', `/payload/attributions/value/${atIdx}`, `Attribution entry with role "${attr.role}" and ${(attr.actor_ids ?? []).length} actor(s) exceeds draft shorthand.`);
      }
    }
  }

  // Judgments
  const rawJudgments = Array.isArray(payload.judgments) ? payload.judgments : [];
  const judgments = rawJudgments.map((j, jIdx) => {
    const jp = `/payload/judgments/${jIdx}`;
    if (j.parent_ref !== null && j.parent_ref !== undefined) {
      flagLossy('hierarchical_parent_ref', `${jp}/parent_ref`, `Judgment "${j.id}" declares parent_ref "${j.parent_ref}".`);
    }
    if ((Array.isArray(j.material_refs) && j.material_refs.length > 0) || (Array.isArray(j.content_uses) && j.content_uses.length > 0)) {
      flagLossy('judgment_materials_or_content_uses', jp, `Judgment "${j.id}" references standalone materials or content_uses.`);
    }
    if ((Array.isArray(j.ports) && j.ports.length > 0) || (Array.isArray(j.inputs) && j.inputs.length > 0)) {
      flagLossy('judgment_ports_or_inputs', jp, `Judgment "${j.id}" declares executable ports or inputs.`);
    }
    if (Array.isArray(j.extensions) && j.extensions.length > 0) {
      flagLossy('judgment_extensions', `${jp}/extensions`, `Judgment "${j.id}" declares judgment-level extensions.`);
    }
    if (j.answer_kind === 'composite' || (Array.isArray(j.answer_parts) && j.answer_parts.length > 0)) {
      flagLossy('composite_answer_kind', `${jp}/answer_kind`, `Judgment "${j.id}" uses composite answer_kind / answer_parts.`);
    }
    if (isObj(j.result_contract) && (j.result_contract.shape?.kind !== 'scalar' || j.result_contract.shape?.scalar_type !== 'text')) {
      flagLossy('non_text_result_contract', `${jp}/result_contract`, `Judgment "${j.id}" uses a non-scalar-text result_contract.`);
    }
    if (j.form === 'conclusion' && j.result?.value?.kind === 'text' && isText(j.result.value.value) && isText(j.core_expression?.statement) && j.result.value.value !== j.core_expression.statement) {
      flagLossy('divergent_conclusion_result', `${jp}/result`, `Judgment "${j.id}" has result.value.value distinct from core_expression.statement.`);
    }

    const form = j.form === 'rule' ? 'rule' : 'conclusion';
    let formationRule = undefined;
    if (form === 'rule' && isObj(j.formation_rule)) {
      const condStmts = (Array.isArray(j.formation_rule.condition_refs) ? j.formation_rule.condition_refs : [])
        .map(ref => conditionsById.get(typeof ref === 'string' ? ref : ref?.id)?.expression?.statement)
        .filter(isText);
      formationRule = condStmts.length > 0
        ? { statement: j.formation_rule.statement, conditions: condStmts }
        : j.formation_rule.statement;
    }

    const mTerm = j.method?.method?.term ?? 'other';
    const comps = Array.isArray(j.method?.components) ? j.method.components : [];
    if (comps.some(c => Array.isArray(c?.material_refs) && c.material_refs.length > 0)) {
      flagLossy('method_component_material_refs', `${jp}/method/components`, `Judgment "${j.id}" binds method components to material_refs.`);
    }
    if (Array.isArray(j.method?.bindings) && j.method.bindings.length > 0) {
      flagLossy('method_bindings', `${jp}/method/bindings`, `Judgment "${j.id}" declares method bindings.`);
    }
    const rolesMap = {};
    for (const c of comps) {
      if (isObj(c) && isText(c.role) && isText(c.statement)) rolesMap[c.role] = c.statement;
    }
    const methodObj = {
      term: mTerm,
      roles: rolesMap,
      ...(mTerm === 'other' && isObj(j.method?.other) ? { other: { ...j.method.other } } : {}),
    };

    const jReasons = (Array.isArray(j.reason_refs) ? j.reason_refs : [])
      .map(rid => reasonsById.get(rid))
      .filter(isObj)
      .map(r => (r.role && r.role !== 'support' ? { statement: r.statement, role: r.role } : r.statement));

    const jBound = decompileBoundaries(j.boundaries);
    const jExc = j.exceptions?.state === 'provided' ? decompileExceptions(j.exceptions.value, conditionsById) : undefined;
    const jMisuse = j.misuse?.state === 'provided' && Array.isArray(j.misuse.value) && j.misuse.value.length > 0
      ? j.misuse.value.map(m => m?.statement).filter(isText)
      : undefined;

    let lifecycle = undefined;
    if (isObj(j.lifecycle) && LIFECYCLE_STATUSES.has(j.lifecycle.status)) {
      const sup = (Array.isArray(j.lifecycle.superseded_by) ? j.lifecycle.superseded_by : []).map(t => {
        const sameId = t?.asset?.asset_id === manifest.asset_id && t?.asset?.asset_version === manifest.version;
        return sameId ? t.judgment_id : { judgment_id: t.judgment_id, asset: { ...t.asset } };
      });
      lifecycle = {
        status: j.lifecycle.status,
        ...(isText(j.lifecycle.statement) ? { statement: j.lifecycle.statement } : {}),
        ...(sup.length > 0 ? { superseded_by: sup } : {}),
      };
    }

    const answerKind = j.answer_kind === 'composite' ? 'other' : (j.answer_kind || 'preference');
    const answerOther = answerKind === 'other'
      ? (isObj(j.answer_other) ? { ...j.answer_other } : 'Exported from composite or open answer kind.')
      : undefined;

    const sRefs = sourceRefsByJudgment.get(j.id);
    const exList = examplesByJudgment.get(j.id);

    return {
      id: j.id,
      focus: j.focus,
      ...(form === 'rule' ? { form: 'rule', formation_rule: formationRule } : {}),
      statement: j.core_expression?.statement ?? j.formation_rule?.statement ?? j.focus,
      applies_when: j.scope?.statement ?? payload.scope?.statement ?? 'Applicable within asset scope.',
      ...(jBound !== null ? { boundaries: jBound } : {}),
      ...(jExc && jBound !== null ? { exceptions: jExc } : {}),
      ...(jMisuse?.length ? { misuse: jMisuse } : {}),
      method: methodObj,
      ...(answerKind !== 'preference' ? { answer_kind: answerKind } : {}),
      ...(answerOther ? { answer_other: answerOther } : {}),
      ...(jReasons.length ? { reasons: jReasons } : {}),
      ...(sRefs?.length ? { source_refs: sRefs } : {}),
      ...(exList?.length === 1 ? { example: exList[0] } : (exList?.length > 1 ? { examples: exList } : {})),
      ...(lifecycle ? { lifecycle } : {}),
    };
  });

  if (unrepresentable.length > 0 && !allowLossy) {
    return {
      status: 'rejected',
      code: 'KDNA_EXPORT_DRAFT_LOSSY',
      lossy: true,
      unrepresentable_features: unrepresentable,
    };
  }

  const sources = (Array.isArray(payload.sources) ? payload.sources : []).filter(isObj).map(s => {
    const prov = provenanceBySource.get(s.id);
    return {
      id: s.id,
      ...(isText(s.name) ? { name: s.name } : {}),
      identity: s.identity,
      ...(isText(s.version) ? { version: s.version } : {}),
      ...(isText(s.digest) ? { digest: s.digest } : {}),
      ...(isText(prov?.source_kind) ? { source_kind: prov.source_kind } : {}),
      ...(isText(prov?.anchor) ? { anchor: prov.anchor } : {}),
      ...(isObj(prov?.lineage) ? { lineage: { ...prov.lineage } } : {}),
    };
  });

  const relationships = (Array.isArray(payload.relationships) ? payload.relationships : []).filter(isObj).map(rel => {
    const kind = rel.kind?.term ?? rel.kind;
    const spec = RELATIONSHIP_TUPLES[kind];
    const parts = Array.isArray(rel.participants) ? rel.participants : [];
    const fromPart = spec ? parts.find(p => (p?.role?.term ?? p?.role) === spec.fromRole) : parts[0];
    const toPart = spec ? parts.find(p => (p?.role?.term ?? p?.role) === spec.toRole && p !== fromPart) : parts[1];
    return {
      ...(isText(rel.id) ? { id: rel.id } : {}),
      kind,
      from: fromPart?.judgment_ref ?? parts[0]?.judgment_ref,
      to: toPart?.judgment_ref ?? parts[1]?.judgment_ref,
      statement: rel.statement,
    };
  });

  const assetBoundaries = decompileBoundaries(payload.declarations?.boundaries);
  const assetExceptions = assetBoundaries !== null ? decompileExceptions(payload.exceptions, conditionsById) : undefined;
  const assetMisuse = Array.isArray(payload.misuse) && payload.misuse.length > 0
    ? payload.misuse.map(m => m?.statement).filter(isText)
    : undefined;

  const lineage = Array.isArray(manifest.lineage) && manifest.lineage.length > 0
    ? manifest.lineage.map(lin => ({
        source_asset_id: lin.source_asset_id,
        source_version: lin.source_version,
        relationship: typeof lin.relationship === 'string' ? lin.relationship : lin.relationship?.term,
      }))
    : undefined;

  const history = isObj(manifest.history) && (
    manifest.history.coverage === 'partial'
    || (Array.isArray(manifest.history.entries) && manifest.history.entries.length > 0)
  )
    ? {
        coverage: manifest.history.coverage || 'complete',
        ...(isText(manifest.history.statement) ? { statement: manifest.history.statement } : {}),
        ...(Array.isArray(manifest.history.entries) && manifest.history.entries.length > 0
          ? {
              entries: manifest.history.entries.map(e => ({
                ...(isText(e.id) ? { id: e.id } : {}),
                version: e.version,
                ...(isText(e.judgment_version) ? { judgment_version: e.judgment_version } : {}),
                ...(isText(e.at) ? { at: e.at } : {}),
                summary: e.summary,
                ...(Array.isArray(e.affected_refs) && e.affected_refs.length > 0 ? { affected_refs: e.affected_refs } : {}),
                ...(Array.isArray(e.actor_refs) && e.actor_refs.length > 0 ? { actor_refs: e.actor_refs } : {}),
                ...(e.previous !== undefined ? { previous: e.previous } : {}),
              })),
            }
          : {}),
      }
    : undefined;

  const exported = {
    format: FORMAT,
    asset: {
      id: slug,
      ...(isText(manifest.asset_uid) ? { asset_uid: manifest.asset_uid } : {}),
      ...(isText(manifest.asset_type) ? { type: manifest.asset_type } : {}),
      title: manifest.title ?? slug,
      summary: manifest.summary ?? 'Exported judgment asset.',
      ...(isText(manifest.description) ? { description: manifest.description } : {}),
      ...(Array.isArray(manifest.keywords) && manifest.keywords.length > 0 ? { keywords: [...manifest.keywords] } : {}),
      language: Array.isArray(manifest.languages) && isText(manifest.languages[0]) ? manifest.languages[0] : 'en',
      version: SEMVER_PRERELEASE_RE.test(String(manifest.version || '')) ? manifest.version : '0.1.0',
      ...(isText(manifest.judgment_version) && manifest.judgment_version !== manifest.version ? { judgment_version: manifest.judgment_version } : {}),
      ...(isText(manifest.created_at) ? { created_at: manifest.created_at } : {}),
      ...(isObj(manifest.license) && isText(manifest.license.identifier)
        ? { license: { identifier: manifest.license.identifier, ...(isText(manifest.license.uri) ? { uri: manifest.license.uri } : {}) } }
        : {}),
      ...(lineage ? { lineage } : {}),
      ...(history ? { history } : {}),
      ...(passthroughExtensions.length > 0 ? { extensions: passthroughExtensions } : {}),
    },
    scope: payload.scope?.statement ?? manifest.summary ?? 'Exported asset scope.',
    actors,
    ...(creator !== undefined ? { creator } : {}),
    ...(rightsHolder !== undefined ? { rights_holder: rightsHolder } : {}),
    highest_question: payload.declarations?.highest_question?.state === 'provided' && isText(payload.declarations.highest_question.value)
      ? payload.declarations.highest_question.value
      : (manifest.title ?? 'What decisions does this judgment asset govern?'),
    boundaries: assetBoundaries,
    ...(assetExceptions?.length ? { exceptions: assetExceptions } : {}),
    ...(assetMisuse?.length ? { misuse: assetMisuse } : {}),
    ...(worldview?.length ? { worldview } : {}),
    ...(valueOrder?.length ? { value_order: valueOrder } : {}),
    ...(sources.length ? { sources } : {}),
    ...(sections?.length ? { sections } : {}),
    ...(relationships.length ? { relationships } : {}),
    judgments,
    ...(isText(manifest.updated_at) && ISO.test(manifest.updated_at) ? { timestamp: manifest.updated_at } : {}),
  };

  if (unrepresentable.length > 0 && !allowLossy) {
    return {
      status: 'rejected',
      code: 'KDNA_EXPORT_DRAFT_LOSSY',
      lossy: true,
      unrepresentable_features: unrepresentable,
    };
  }

  return {
    status: 'ready',
    lossy: unrepresentable.length > 0,
    unrepresentable_features: unrepresentable,
    draft: exported,
  };
}

// ---- Graph-Guarded Atomic Draft Patcher (`applyDraftPatch`) -------------------------

function computePayloadAffected(beforePayload, afterPayload) {
  const canon = v => {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v !== null && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  };
  const before = new Map((beforePayload?.judgments ?? []).map(j => [j.id, canon(j)]));
  const after = new Map((afterPayload?.judgments ?? []).map(j => [j.id, canon(j)]));
  const changed = new Set();
  for (const [id, val] of after) if (!before.has(id) || before.get(id) !== val) changed.add(id);
  for (const id of before.keys()) if (!after.has(id)) changed.add(id);

  const extractEdges = p => {
    const out = [];
    for (const rel of p?.relationships ?? []) {
      const kind = rel?.kind?.term ?? rel?.kind;
      const parts = (rel?.participants ?? []).map(x => ({ role: x?.role?.term ?? null, ref: x?.judgment_ref ?? null })).filter(x => x.ref);
      if (kind === 'support' || kind === 'qualify') {
        const src = parts.find(x => x.role === 'supporter' || x.role === 'qualifier');
        const dst = parts.find(x => x.role === 'claim' || x.role === 'qualified');
        if (src && dst) out.push({ from: src.ref, to: dst.ref, role: dst.role, relation_id: rel.id ?? null, kind });
      } else if (kind === 'conflict' && parts.length === 2) {
        out.push({ from: parts[0].ref, to: parts[1].ref, role: parts[1].role, relation_id: rel.id ?? null, kind: 'conflict' });
        out.push({ from: parts[1].ref, to: parts[0].ref, role: parts[0].role, relation_id: rel.id ?? null, kind: 'conflict' });
      }
    }
    return out;
  };
  const eKey = e => JSON.stringify([e.relation_id, e.kind, e.from, e.to]);
  const producedEdges = extractEdges(afterPayload);
  const producedKeys = new Set(producedEdges.map(eKey));
  const grouped = new Map();
  for (const edge of [...producedEdges, ...extractEdges(beforePayload)]) {
    if (!changed.has(edge.from) || changed.has(edge.to) || edge.from === edge.to) continue;
    const state = producedKeys.has(eKey(edge)) ? 'in_produced_asset' : 'changed_by_this_revision';
    if (!grouped.has(edge.to)) grouped.set(edge.to, new Map());
    grouped.get(edge.to).set(eKey(edge), { relation_id: edge.relation_id, kind: edge.kind, role: edge.role, state });
  }
  return {
    changed_judgment_ids: [...changed].sort(),
    relation_kinds: ['support', 'qualify', 'conflict'],
    direct_downstream: [...grouped.keys()].sort().map(judgment_id => ({
      judgment_id,
      via: [...grouped.get(judgment_id).values()].sort((a, b) => (a.relation_id ?? '') < (b.relation_id ?? '') ? -1 : (a.relation_id ?? '') > (b.relation_id ?? '') ? 1 : a.kind < b.kind ? -1 : 1),
    })),
  };
}

const DRAFT_PATCH_FORMAT_1 = 'kdna.draft-patch/1';
const DRAFT_PATCH_FORMAT_11 = 'kdna.draft-patch/1.1';
const PATCH_ARRAY_ALLOWED_TARGETS = Object.freeze([
  'worldview',
  'value_order',
  'misuse',
  'boundaries',
  'exceptions',
  'sources',
  'sections',
]);
const PATCH_ARRAY_ALLOWED_TARGET_SET = new Set(PATCH_ARRAY_ALLOWED_TARGETS);
const PATCH_PLACEHOLDER_BOUNDARY_RE = /^(?:无|暂无|没有|不适用|略|待补充|待定|none|n\/?a|nil|null|tbd|todo|placeholder|fixme|xxx+|\.+|-+|—+)$/iu;
const PATCH_TRAILING_BOUNDARY_PUNCT = new Set(['.', '。', '!', '！', '?', '？', ';', '；', ':', '：', ',']);
const PATCH_BOUNDARY_MIN_MEANINGFUL_CHARS = 6;

function stripTrailingPatchBoundaryPunctuation(str) {
  let end = str.length;
  while (end > 0) {
    const ch = str[end - 1];
    if (PATCH_TRAILING_BOUNDARY_PUNCT.has(ch) || /\s/u.test(ch)) {
      end -= 1;
    } else {
      break;
    }
  }
  return str.slice(0, end).trim();
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function rejectPatchInvalid(field, reason, message, hint) {
  return {
    status: 'rejected',
    ok: false,
    code: 'KDNA_DRAFT_PATCH_INVALID',
    reason,
    diagnostics: [diag(field, reason, message, hint)],
  };
}

function meaningfulCharCount(text) {
  const matches = String(text || '').match(/[\p{L}\p{N}]/gu);
  return matches ? matches.length : 0;
}

function isPlaceholderOrStubBoundary(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return true;
  if (PATCH_PLACEHOLDER_BOUNDARY_RE.test(raw)) return true;
  const stripped = stripTrailingPatchBoundaryPunctuation(raw);
  if (!stripped || PATCH_PLACEHOLDER_BOUNDARY_RE.test(stripped)) return true;
  return meaningfulCharCount(raw) < PATCH_BOUNDARY_MIN_MEANINGFUL_CHARS;
}

function boundaryStatementOf(item) {
  if (typeof item === 'string') return item;
  if (isObj(item) && typeof item.statement === 'string') return item.statement;
  return null;
}

function reasonStatementOf(item) {
  if (typeof item === 'string') return item;
  if (isObj(item) && typeof item.statement === 'string') return item.statement;
  return null;
}

function extractDraftBoundaryTexts(boundariesVal) {
  if (boundariesVal === undefined || boundariesVal === null) return [];
  const list = Array.isArray(boundariesVal) ? boundariesVal : [boundariesVal];
  const out = [];
  for (const item of list) {
    const stmt = boundaryStatementOf(item);
    if (stmt !== null) out.push(stmt);
  }
  return out;
}

function countSubstantiveDraftBoundaries(boundariesVal) {
  return extractDraftBoundaryTexts(boundariesVal).filter(text => !isPlaceholderOrStubBoundary(text)).length;
}

function draftJudgmentStatementText(j) {
  if (isText(j?.statement)) return j.statement;
  if (typeof j?.formation_rule === 'string') return j.formation_rule;
  if (isObj(j?.formation_rule) && isText(j.formation_rule.statement)) return j.formation_rule.statement;
  return '';
}

function draftJudgmentBodyMeaningfulChars(j) {
  const parts = [draftJudgmentStatementText(j)];
  if (Array.isArray(j?.reasons)) {
    for (const r of j.reasons) {
      const stmt = reasonStatementOf(r);
      if (stmt !== null) parts.push(stmt);
    }
  }
  for (const b of extractDraftBoundaryTexts(j?.boundaries)) {
    parts.push(b);
  }
  return meaningfulCharCount(parts.join(' '));
}

function draftJudgmentLifecycleStatus(j) {
  if (!isObj(j)) return 'removed';
  return typeof j.lifecycle === 'string' ? j.lifecycle : (j.lifecycle?.status ?? 'active');
}

function conflictPairKey(a, b) {
  return a < b ? `${a}<->${b}` : `${b}<->${a}`;
}

function resolveIndexInRange(idx, length, fieldPath, { allowEnd = false } = {}) {
  const maxAllowed = allowEnd ? length : length - 1;
  if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx > maxAllowed) {
    const rangeHint = allowEnd
      ? `Provide an integer index from 0 to ${length}.`
      : (length > 0 ? `Provide an integer index from 0 to ${length - 1}.` : 'Target array is empty.');
    return {
      error: rejectPatchInvalid(
        fieldPath,
        'index_out_of_range',
        `${fieldPath} index ${String(idx)} is out of range for array of length ${length}.`,
        rangeHint,
      ),
    };
  }
  return { index: idx };
}

function resolveExactSingleMatch(arr, predicate, fieldPath, label) {
  const hits = [];
  for (let i = 0; i < arr.length; i++) {
    if (predicate(arr[i], i)) hits.push(i);
  }
  if (hits.length === 0) {
    return {
      error: rejectPatchInvalid(
        fieldPath,
        'target_not_found',
        `${label} matched 0 entries.`,
        'Verify the exact target text or id exists in the draft.',
      ),
    };
  }
  if (hits.length >= 2) {
    return {
      error: rejectPatchInvalid(
        fieldPath,
        'target_ambiguous',
        `${label} matched ${hits.length} entries; expected exactly 1.`,
        'Disambiguate using an explicit 0-based index.',
      ),
    };
  }
  return { index: hits[0] };
}

function resolveUpdateLocator(arr, entry, fieldPath, { matchKey, matchPredicate, label }) {
  const hasIndex = entry.index !== undefined;
  const hasMatch = entry[matchKey] !== undefined;
  if (!hasIndex && !hasMatch) {
    return {
      error: rejectPatchInvalid(
        fieldPath,
        'missing_field',
        `${fieldPath} requires either "index" or "${matchKey}".`,
        `Specify index (0-based integer) or ${matchKey}.`,
      ),
    };
  }
  if (hasIndex) {
    const idxRes = resolveIndexInRange(entry.index, arr.length, `${fieldPath}.index`);
    if (idxRes.error) return idxRes;
    if (hasMatch) {
      if (typeof entry[matchKey] !== 'string') {
        return {
          error: rejectPatchInvalid(`${fieldPath}.${matchKey}`, 'invalid_value', `${fieldPath}.${matchKey} must be a string.`, `Provide a string for ${matchKey}.`),
        };
      }
      if (!matchPredicate(arr[idxRes.index], entry[matchKey])) {
        return {
          error: rejectPatchInvalid(
            `${fieldPath}.${matchKey}`,
            'target_not_found',
            `${label} at index ${idxRes.index} does not match ${matchKey}.`,
            'Verify the index and exact text refer to the same entry.',
          ),
        };
      }
    }
    return idxRes;
  }
  if (typeof entry[matchKey] !== 'string') {
    return {
      error: rejectPatchInvalid(`${fieldPath}.${matchKey}`, 'invalid_value', `${fieldPath}.${matchKey} must be a string.`, `Provide a string for ${matchKey}.`),
    };
  }
  return resolveExactSingleMatch(
    arr,
    item => matchPredicate(item, entry[matchKey]),
    `${fieldPath}.${matchKey}`,
    `${label} (${matchKey})`,
  );
}

function applyRemoveSelectors(arr, selectors, fieldPath, { matchPredicate, label }) {
  const toRemove = new Set();
  for (let sIdx = 0; sIdx < selectors.length; sIdx++) {
    const sel = selectors[sIdx];
    const sp = `${fieldPath}[${sIdx}]`;
    let resolvedIdx;
    if (typeof sel === 'number') {
      const idxRes = resolveIndexInRange(sel, arr.length, sp);
      if (idxRes.error) return idxRes;
      resolvedIdx = idxRes.index;
    } else if (typeof sel === 'string') {
      const matchRes = resolveExactSingleMatch(arr, item => matchPredicate(item, sel), sp, label);
      if (matchRes.error) return matchRes;
      resolvedIdx = matchRes.index;
    } else {
      return {
        error: rejectPatchInvalid(sp, 'invalid_value', `${sp} must be a 0-based integer index or exact string match.`, 'Provide an integer index or exact string.'),
      };
    }
    if (toRemove.has(resolvedIdx)) {
      return {
        error: rejectPatchInvalid(
          sp,
          'target_not_found',
          `${sp} targets index ${resolvedIdx} which was already matched for removal.`,
          'Target each entry at most once per remove list.',
        ),
      };
    }
    toRemove.add(resolvedIdx);
  }
  return {
    nextArray: arr.filter((_, idx) => !toRemove.has(idx)),
    removedIndices: [...toRemove].sort((a, b) => a - b),
  };
}

function auditDraftPatchRegressions(baseDraft, nextDraft, options = {}) {
  const allowShrink = Boolean(options?.allowShrink);
  const allowDropBrake = Boolean(options?.allowDropBrake);
  const maxShrinkPct = typeof options?.maxShrinkPct === 'number' && Number.isFinite(options.maxShrinkPct)
    ? options.maxShrinkPct
    : 40;
  const minBodyCharsForRatio = typeof options?.minBodyCharsForRatio === 'number' && Number.isFinite(options.minBodyCharsForRatio)
    ? options.minBodyCharsForRatio
    : 40;
  const rawAllowShrinkIds = options?.judgmentAllowShrinkIds;
  const judgmentAllowShrinkIds = rawAllowShrinkIds instanceof Set
    ? rawAllowShrinkIds
    : new Set(Array.isArray(rawAllowShrinkIds) ? rawAllowShrinkIds : []);

  const baseJudgments = Array.isArray(baseDraft?.judgments) ? baseDraft.judgments.filter(isObj) : [];
  const nextJudgments = Array.isArray(nextDraft?.judgments) ? nextDraft.judgments.filter(isObj) : [];
  const baseById = new Map(baseJudgments.map(j => [j.id, j]));
  const nextById = new Map(nextJudgments.map(j => [j.id, j]));

  const baseCount = baseJudgments.length;
  const nextCount = nextJudgments.length;
  const baseActive = baseJudgments.filter(j => draftJudgmentLifecycleStatus(j) === 'active').length;
  const nextActive = nextJudgments.filter(j => draftJudgmentLifecycleStatus(j) === 'active').length;

  const allViolations = [];

  // G1: judgment count or active judgment shrinkage
  if (nextCount < baseCount) {
    allViolations.push({
      guard: 'G1',
      reason: 'judgment_count_shrunk',
      before_count: baseCount,
      after_count: nextCount,
      unlock_flag: '--allow-shrink',
    });
  } else if (baseActive - nextActive > 1) {
    allViolations.push({
      guard: 'G1',
      reason: 'active_judgment_shrink',
      before_active: baseActive,
      after_active: nextActive,
      unlock_flag: '--allow-shrink',
    });
  }

  // G2: conflict brake dropped or downgraded to non-conflict
  const baseConflicts = (Array.isArray(baseDraft?.relationships) ? baseDraft.relationships : [])
    .filter(rel => isObj(rel) && rel.kind === 'conflict' && isText(rel.from) && isText(rel.to));
  const nextConflicts = (Array.isArray(nextDraft?.relationships) ? nextDraft.relationships : [])
    .filter(rel => isObj(rel) && rel.kind === 'conflict' && isText(rel.from) && isText(rel.to));
  const nextConflictsByPair = new Map();
  for (const rel of nextConflicts) {
    const pk = conflictPairKey(rel.from, rel.to);
    if (!nextConflictsByPair.has(pk)) nextConflictsByPair.set(pk, []);
    nextConflictsByPair.get(pk).push(rel);
  }
  for (const baseRel of baseConflicts) {
    const pk = conflictPairKey(baseRel.from, baseRel.to);
    const pool = nextConflictsByPair.get(pk);
    let matchedIdx = -1;
    if (Array.isArray(pool) && pool.length > 0) {
      if (isText(baseRel.id)) {
        matchedIdx = pool.findIndex(r => r.id === baseRel.id);
      }
      if (matchedIdx < 0) matchedIdx = 0;
    }
    if (matchedIdx >= 0) {
      pool.splice(matchedIdx, 1);
    } else {
      allViolations.push({
        guard: 'G2',
        reason: 'conflict_brake_dropped',
        relationship: `conflict:${baseRel.from}->${baseRel.to}`,
        ...(isText(baseRel.id) ? { relationship_id: baseRel.id } : {}),
        unlock_flag: '--allow-drop-brake',
      });
    }
  }

  // G3 & G4: per-judgment boundary preservation and body shrinkage audit
  let totalBefore = 0;
  let totalAfter = 0;
  const perJudgmentAudit = [];

  for (const baseJ of baseJudgments) {
    const beforeChars = draftJudgmentBodyMeaningfulChars(baseJ);
    const beforeBoundaries = countSubstantiveDraftBoundaries(baseJ.boundaries);
    totalBefore += beforeChars;
    const nextJ = nextById.get(baseJ.id);
    if (!nextJ) {
      perJudgmentAudit.push({
        judgment_id: baseJ.id,
        status: 'removed',
        before_chars: beforeChars,
        after_chars: 0,
        delta: -beforeChars,
        shrink_pct: beforeChars > 0 ? 100 : 0,
        before_boundaries: beforeBoundaries,
        after_boundaries: 0,
      });
      continue;
    }
    const afterChars = draftJudgmentBodyMeaningfulChars(nextJ);
    const afterBoundaries = countSubstantiveDraftBoundaries(nextJ.boundaries);
    totalAfter += afterChars;

    const rawShrinkPct = beforeChars > 0 ? ((beforeChars - afterChars) / beforeChars) * 100 : 0;
    const shrinkPct = Number(Math.max(0, rawShrinkPct).toFixed(1));
    const perJudgmentOptIn = judgmentAllowShrinkIds.has(baseJ.id);

    perJudgmentAudit.push({
      judgment_id: baseJ.id,
      status: 'retained',
      before_chars: beforeChars,
      after_chars: afterChars,
      delta: afterChars - beforeChars,
      shrink_pct: shrinkPct,
      before_boundaries: beforeBoundaries,
      after_boundaries: afterBoundaries,
      ...(perJudgmentOptIn ? { allow_shrink: true } : {}),
    });

    // G3: retained judgment had substantive boundary, now emptied or stubbed
    if (beforeBoundaries >= 1 && afterBoundaries === 0) {
      allViolations.push({
        guard: 'G3',
        reason: 'boundary_emptied_or_stubbed',
        judgment_id: baseJ.id,
        before_substantive_boundaries: beforeBoundaries,
        after_substantive_boundaries: afterBoundaries,
        unlock_flag: '--allow-drop-brake',
      });
    }

    // G4: retained judgment body shrunk beyond threshold
    if (beforeChars >= minBodyCharsForRatio && rawShrinkPct > maxShrinkPct && !perJudgmentOptIn) {
      allViolations.push({
        guard: 'G4',
        reason: 'judgment_body_shrunk',
        judgment_id: baseJ.id,
        before_chars: beforeChars,
        after_chars: afterChars,
        shrink_pct: shrinkPct,
        threshold_pct: maxShrinkPct,
        unlock_flag: '--allow-shrink',
      });
    }
  }

  for (const nextJ of nextJudgments) {
    if (baseById.has(nextJ.id)) continue;
    const afterChars = draftJudgmentBodyMeaningfulChars(nextJ);
    const afterBoundaries = countSubstantiveDraftBoundaries(nextJ.boundaries);
    totalAfter += afterChars;
    perJudgmentAudit.push({
      judgment_id: nextJ.id,
      status: 'added',
      before_chars: 0,
      after_chars: afterChars,
      delta: afterChars,
      shrink_pct: 0,
      before_boundaries: 0,
      after_boundaries: afterBoundaries,
    });
  }

  // G5: asset-level total prose shrinkage across all judgments
  const totalRawShrinkPct = totalBefore > 0 ? ((totalBefore - totalAfter) / totalBefore) * 100 : 0;
  const totalShrinkPct = Number(Math.max(0, totalRawShrinkPct).toFixed(1));
  if (totalBefore >= minBodyCharsForRatio && totalRawShrinkPct > maxShrinkPct) {
    allViolations.push({
      guard: 'G5',
      reason: 'asset_prose_shrunk',
      before_chars: totalBefore,
      after_chars: totalAfter,
      shrink_pct: totalShrinkPct,
      threshold_pct: maxShrinkPct,
      unlock_flag: '--allow-shrink',
    });
  }

  const blocking = [];
  const waived = [];
  for (const v of allViolations) {
    const isWaived = (v.guard === 'G1' || v.guard === 'G4' || v.guard === 'G5')
      ? allowShrink
      : ((v.guard === 'G2' || v.guard === 'G3') ? allowDropBrake : false);
    if (isWaived) waived.push(v);
    else blocking.push(v);
  }

  return {
    ok: blocking.length === 0,
    violations: blocking,
    waived_violations: waived,
    all_violations: allViolations,
    shrink_audit: {
      judgment_count: { before: baseCount, after: nextCount, delta: nextCount - baseCount },
      active_judgment_count: { before: baseActive, after: nextActive, delta: nextActive - baseActive },
      conflict_edges: { before: baseConflicts.length, after: nextConflicts.length, delta: nextConflicts.length - baseConflicts.length },
      total_body_chars: {
        before: totalBefore,
        after: totalAfter,
        delta: totalAfter - totalBefore,
        shrink_pct: totalShrinkPct,
      },
      max_shrink_pct: maxShrinkPct,
      min_body_chars_for_ratio: minBodyCharsForRatio,
      judgments: perJudgmentAudit,
    },
  };
}

function applyDraftPatch(baseDraft, rawPatch, options = {}) {
  if (!isObj(baseDraft)) {
    return { status: 'rejected', ok: false, code: 'KDNA_DRAFT_INVALID', diagnostics: [diag('', 'not_an_object', 'Draft must be a JSON object.', 'Provide a valid kdna.draft/1 JSON object.')] };
  }
  const baseProblems = validateDraft(baseDraft);
  if (baseProblems.length > 0) {
    return { status: 'rejected', ok: false, code: 'KDNA_DRAFT_INVALID', diagnostics: baseProblems };
  }
  if (!isObj(rawPatch)) {
    return rejectPatchInvalid('', 'not_an_object', 'Patch must be a JSON object.', 'Provide a kdna.draft-patch/1, kdna.draft-patch/1.1, or kdna.proposal/1.0.0 JSON object.');
  }

  let patch = rawPatch;
  let fromProposal = false;
  let appliedProposalId = null;
  if (rawPatch.schema === 'kdna.proposal/1.0.0' || (typeof rawPatch.schema === 'string' && rawPatch.schema.startsWith('kdna.proposal/'))) {
    const {
      validateProposalEnvelope,
      normalizeAssetId,
      bumpPatchSemver,
    } = require('./sidecars.js');
    const propCheck = validateProposalEnvelope(rawPatch);
    if (propCheck.status !== 'valid') {
      return {
        status: 'rejected',
        ok: false,
        code: 'KDNA_PROPOSAL_INVALID',
        diagnostics: propCheck.diagnostics,
      };
    }
    const draftNormId = normalizeAssetId(baseDraft.asset?.id);
    const propNormId = normalizeAssetId(rawPatch.base_asset.asset_id);
    if (draftNormId !== propNormId) {
      return {
        status: 'rejected',
        ok: false,
        code: 'KDNA_PROPOSAL_ASSET_MISMATCH',
        diagnostics: [diag(
          'base_asset.asset_id',
          'proposal_asset_mismatch',
          `Proposal base_asset.asset_id "${rawPatch.base_asset.asset_id}" (${propNormId}) does not match draft asset.id "${baseDraft.asset?.id}" (${draftNormId}).`,
          'Apply the proposal only to a draft of the matching asset.',
        )],
      };
    }
    if (isText(rawPatch.base_asset.asset_uid) && isText(baseDraft.asset?.asset_uid) && rawPatch.base_asset.asset_uid !== baseDraft.asset.asset_uid) {
      return {
        status: 'rejected',
        ok: false,
        code: 'KDNA_PROPOSAL_ASSET_MISMATCH',
        diagnostics: [diag(
          'base_asset.asset_uid',
          'proposal_asset_uid_mismatch',
          `Proposal base_asset.asset_uid "${rawPatch.base_asset.asset_uid}" does not match draft asset.asset_uid "${baseDraft.asset.asset_uid}".`,
          'Verify cross-version lineage before applying this proposal.',
        )],
      };
    }
    fromProposal = true;
    appliedProposalId = rawPatch.proposal_id;
    patch = {
      format: DRAFT_PATCH_FORMAT_1,
      version: isText(rawPatch.target_version) ? rawPatch.target_version : bumpPatchSemver(baseDraft.asset?.version),
      summary: rawPatch.summary,
      operations: rawPatch.operations,
    };
  }
  const allowedPatchKeys = new Set([
    'format', 'version', 'judgment_version', 'timestamp', 'summary', 'revision',
    'asset', 'scope', 'highest_question', 'boundaries', 'exceptions', 'misuse',
    'worldview', 'value_order', 'sources', 'sections', 'relationships',
    'operations', 'add', 'update', 'withdraw', 'remove',
    'add_judgments', 'update_judgments', 'withdraw_judgments', 'remove_judgments',
    'add_relationships', 'remove_relationships',
    'edge_disposition', 'section_disposition', 'value_order_disposition',
    'triage_summary', 'triage_audit', 'human_approval_required', 'action_authorized',
  ]);
  const unknownPatchKeys = Object.keys(patch).filter(k => !allowedPatchKeys.has(k));
  if (unknownPatchKeys.length > 0) {
    return {
      status: 'rejected',
      ok: false,
      code: 'KDNA_DRAFT_PATCH_INVALID',
      reason: 'unknown_field',
      diagnostics: unknownPatchKeys.map(k => diag(k, 'unknown_field', `Unknown patch field "${k}".`, `Allowed: ${[...allowedPatchKeys].join(', ')}.`)),
    };
  }
  if (patch.action_authorized === true) {
    return rejectPatchInvalid('action_authorized', 'forbidden_authorization', 'Draft patches cannot claim action_authorized: true.', 'Omit action_authorized or keep it false.');
  }
  if (patch.human_approval_required === false) {
    return rejectPatchInvalid('human_approval_required', 'forbidden_approval_bypass', 'Draft patches cannot bypass human_approval_required.', 'Omit human_approval_required or keep it true.');
  }
  if (patch.format !== undefined && patch.format !== DRAFT_PATCH_FORMAT_1 && patch.format !== DRAFT_PATCH_FORMAT_11) {
    return rejectPatchInvalid(
      'format',
      'bad_format',
      'patch.format must be "kdna.draft-patch/1" or "kdna.draft-patch/1.1" when provided.',
      'Set "format": "kdna.draft-patch/1.1", "kdna.draft-patch/1", or omit format.',
    );
  }

  const next = cloneJson(baseDraft);
  const fieldChanges = [];
  // Lock cross-version asset_uid & created_at so patching version/title/id never mutates identity!
  if (!isText(next.asset.asset_uid)) next.asset.asset_uid = `uid:${baseDraft.asset.id}`;
  if (!isText(next.asset.created_at) && isText(baseDraft.timestamp)) next.asset.created_at = baseDraft.timestamp;

  if (isObj(patch.asset)) {
    const clonedAssetPatch = cloneJson(patch.asset);
    Object.assign(next.asset, clonedAssetPatch);
    for (const ak of Object.keys(clonedAssetPatch)) {
      fieldChanges.push({ target: 'asset', field: `asset.${ak}`, action: 'set' });
    }
  }
  if (isText(patch.version)) {
    next.asset.version = patch.version;
    fieldChanges.push({ target: 'asset', field: 'asset.version', action: 'set' });
  }
  if (isText(patch.judgment_version)) {
    next.asset.judgment_version = patch.judgment_version;
    fieldChanges.push({ target: 'asset', field: 'asset.judgment_version', action: 'set' });
  }
  if (patch.timestamp !== undefined) next.timestamp = patch.timestamp;
  else next.timestamp = nowZ();

  let autoLineageAdded = null;
  const explicitPatchLineage = isObj(patch.asset) && Object.hasOwn(patch.asset, 'lineage');
  if (
    options?.autoLineage === true
    && !explicitPatchLineage
    && isText(baseDraft.asset?.id)
    && isText(baseDraft.asset?.version)
    && isText(next.asset?.version)
    && next.asset.version !== baseDraft.asset.version
  ) {
    const priorAssetId = baseDraft.asset.id.startsWith('asset:') ? baseDraft.asset.id : `asset:${baseDraft.asset.id}`;
    const priorVersion = baseDraft.asset.version;
    const existingLineage = Array.isArray(next.asset.lineage) ? next.asset.lineage : [];
    const alreadyPresent = existingLineage.some(lin => (
      isObj(lin)
      && lin.source_asset_id === priorAssetId
      && lin.source_version === priorVersion
      && (typeof lin.relationship === 'string' ? lin.relationship : lin.relationship?.term) === 'revised_from'
    ));
    if (!alreadyPresent) {
      const entry = {
        source_asset_id: priorAssetId,
        source_version: priorVersion,
        relationship: 'revised_from',
      };
      next.asset.lineage = [...existingLineage, entry];
      autoLineageAdded = entry;
      fieldChanges.push({ target: 'asset', field: 'asset.lineage', action: 'append' });
    }
  }

  for (const topKey of ['scope', 'highest_question', 'boundaries', 'exceptions', 'misuse', 'worldview', 'value_order', 'sources', 'sections', 'relationships']) {
    if (patch[topKey] !== undefined) {
      next[topKey] = cloneJson(patch[topKey]);
      fieldChanges.push({ target: topKey, field: topKey, action: 'replace' });
    }
  }

  // Normalize operations from either `operations[]` or `add/update/withdraw/remove` arrays
  const ops = [];
  if (Array.isArray(patch.operations)) ops.push(...patch.operations);
  for (const item of [...(patch.add ?? []), ...(patch.add_judgments ?? [])]) {
    ops.push(isObj(item) && item.judgment ? { op: 'add', ...item } : { op: 'add', judgment: item, ...(isObj(item) && item.section ? { section: item.section } : {}) });
  }
  for (const item of [...(patch.update ?? []), ...(patch.update_judgments ?? [])]) {
    ops.push({ op: 'update', ...item });
  }
  for (const item of [...(patch.withdraw ?? []), ...(patch.withdraw_judgments ?? [])]) {
    ops.push(typeof item === 'string' ? { op: 'withdraw', id: item } : { op: 'withdraw', ...item });
  }
  for (const item of [...(patch.remove ?? []), ...(patch.remove_judgments ?? [])]) {
    ops.push(typeof item === 'string' ? { op: 'remove', id: item } : { op: 'remove', ...item });
  }

  const touchedIds = new Set();
  const withdrawnSpecs = new Map(); // id -> { status, replaced_by, edge_disposition, value_order_disposition }
  const removedSpecs = new Map();   // id -> { replaced_by, edge_disposition, section_disposition, value_order_disposition }
  const judgmentAllowShrinkIds = new Set();
  const allowedOps = new Set(['add', 'update', 'withdraw', 'remove', 'update_relationship', 'patch_array']);

  for (let idx = 0; idx < ops.length; idx++) {
    const step = ops[idx];
    const opPath = `operations[${idx}]`;
    if (!isObj(step) || !allowedOps.has(step.op)) {
      return rejectPatchInvalid(
        opPath,
        'invalid_value',
        'Each operation must be {op: "add"|"update"|"withdraw"|"remove"|"update_relationship"|"patch_array", ...}.',
        'Specify a valid op.',
      );
    }
    if (step.op === 'add') {
      const j = isObj(step.judgment) ? cloneJson(step.judgment) : null;
      const targetSection = step.section ?? j?.section;
      if (j && Object.hasOwn(j, 'section')) delete j.section;
      if (!j || !isText(j.id)) {
        return rejectPatchInvalid(`${opPath}.judgment`, 'missing_field', 'add operation requires a judgment object with a non-empty id.', 'Provide judgment: {id, focus, statement, applies_when}.');
      }
      if (next.judgments.some(x => x.id === j.id)) {
        return rejectPatchInvalid(`${opPath}.judgment.id`, 'duplicate_id', `Judgment "${j.id}" already exists; use update instead of add.`, 'Use op: "update" or choose a unique id.');
      }
      next.judgments.push(j);
      touchedIds.add(j.id);
      fieldChanges.push({ judgment_id: j.id, field: 'judgment', action: 'add' });
      if (Array.isArray(next.sections) && next.sections.length > 0 && patch.sections === undefined) {
        if (!isText(targetSection)) {
          if (fromProposal) {
            next.sections[next.sections.length - 1].judgments.push(j.id);
          } else {
            return {
              status: 'rejected',
              ok: false,
              code: 'KDNA_DRAFT_PATCH_GRAPH_COLLISION',
              collisions: [{ kind: 'section_assignment_required', judgment_id: j.id, message: `Draft uses sections[], so adding "${j.id}" requires specifying "section" (section id, number, or title) or updating sections[].` }],
            };
          }
        } else {
          const sec = next.sections.find(s => s.id === targetSection || s.number === targetSection || s.title === targetSection);
          if (!sec) {
            return {
              status: 'rejected',
              ok: false,
              code: 'KDNA_DRAFT_PATCH_GRAPH_COLLISION',
              collisions: [{ kind: 'unknown_section', judgment_id: j.id, section: targetSection, message: `Target section "${targetSection}" was not found in sections[].` }],
            };
          }
          sec.judgments.push(j.id);
        }
      }
    } else if (step.op === 'update') {
      const targetId = step.id ?? step.judgment_id ?? step.judgment?.id;
      const targetIdx = next.judgments.findIndex(x => x.id === targetId);
      if (!isText(targetId) || targetIdx < 0) {
        return rejectPatchInvalid(`${opPath}.id`, 'unknown_reference', `Judgment "${targetId ?? ''}" does not exist in draft.`, 'Name an existing judgment id.');
      }
      if (step.allow_shrink !== undefined && typeof step.allow_shrink !== 'boolean') {
        return rejectPatchInvalid(`${opPath}.allow_shrink`, 'invalid_value', `${opPath}.allow_shrink must be a boolean.`, 'Set allow_shrink to true or false.');
      }
      if (step.allow_shrink === true) judgmentAllowShrinkIds.add(targetId);

      const arraySurgicalFields = [
        'append_boundaries', 'remove_boundaries', 'update_boundaries',
        'append_reasons', 'remove_reasons', 'update_reasons',
        'append_misuse', 'remove_misuse',
        'append_exceptions', 'update_exceptions', 'remove_exceptions',
        'append_examples',
      ];
      for (const af of arraySurgicalFields) {
        if (step[af] !== undefined && !Array.isArray(step[af])) {
          return rejectPatchInvalid(`${opPath}.${af}`, 'invalid_value', `${opPath}.${af} must be an array.`, `Provide an array for ${af}.`);
        }
      }
      if (step.update_method_roles !== undefined && !isObj(step.update_method_roles)) {
        return rejectPatchInvalid(`${opPath}.update_method_roles`, 'invalid_value', `${opPath}.update_method_roles must be a plain object mapping role names to string or null.`, 'Use { role_name: "text" | null }.');
      }

      const changes = isObj(step.changes) ? step.changes : (isObj(step.set) ? step.set : (isObj(step.judgment) ? step.judgment : null));
      const appendBoundaries = Array.isArray(step.append_boundaries) ? step.append_boundaries : null;
      const removeBoundaries = Array.isArray(step.remove_boundaries) ? step.remove_boundaries : null;
      const updateBoundaries = Array.isArray(step.update_boundaries) ? step.update_boundaries : null;
      const appendReasons = Array.isArray(step.append_reasons) ? step.append_reasons : null;
      const removeReasons = Array.isArray(step.remove_reasons) ? step.remove_reasons : null;
      const updateReasons = Array.isArray(step.update_reasons) ? step.update_reasons : null;
      const appendMisuse = Array.isArray(step.append_misuse) ? step.append_misuse : null;
      const removeMisuse = Array.isArray(step.remove_misuse) ? step.remove_misuse : null;
      const appendExceptions = Array.isArray(step.append_exceptions) ? step.append_exceptions : null;
      const updateExceptions = Array.isArray(step.update_exceptions) ? step.update_exceptions : null;
      const removeExceptions = Array.isArray(step.remove_exceptions) ? step.remove_exceptions : null;
      const appendExamples = Array.isArray(step.append_examples) ? step.append_examples : null;
      const updateMethodRoles = isObj(step.update_method_roles) ? step.update_method_roles : null;

      const hasAnyUpdatePayload = Boolean(
        changes
        || appendBoundaries || removeBoundaries || updateBoundaries
        || appendReasons || removeReasons || updateReasons
        || appendMisuse || removeMisuse
        || appendExceptions || updateExceptions || removeExceptions
        || appendExamples || updateMethodRoles,
      );
      if (!hasAnyUpdatePayload) {
        return rejectPatchInvalid(
          `${opPath}.changes`,
          'missing_field',
          `update on "${targetId}" requires changes/set/judgment or at least one surgical field (append_*/remove_*/update_* or update_method_roles).`,
          'Provide changes: {statement: "..."} or a surgical update field.',
        );
      }

      const updated = {
        ...cloneJson(next.judgments[targetIdx]),
        ...(changes ? cloneJson(changes) : {}),
        id: targetId,
      };
      if (changes) {
        for (const [ck, cv] of Object.entries(changes)) {
          if (cv === null && ck !== 'boundaries') {
            delete updated[ck];
            fieldChanges.push({ judgment_id: targetId, field: ck, action: 'remove' });
          } else {
            fieldChanges.push({ judgment_id: targetId, field: ck, action: 'set' });
          }
        }
      }

      // Surgical boundaries edits (normalizing singular string/object boundaries to 1-element array)
      if (updateBoundaries || removeBoundaries || appendBoundaries) {
        const origWasArray = Array.isArray(updated.boundaries);
        const hadSurgicalUpdateOrRemove = Boolean(
          (updateBoundaries && updateBoundaries.length > 0) || (removeBoundaries && removeBoundaries.length > 0),
        );
        let workingB = updated.boundaries === undefined || updated.boundaries === null
          ? []
          : (Array.isArray(updated.boundaries) ? cloneJson(updated.boundaries) : [cloneJson(updated.boundaries)]);

        if (updateBoundaries && updateBoundaries.length > 0) {
          for (let uIdx = 0; uIdx < updateBoundaries.length; uIdx++) {
            const entry = updateBoundaries[uIdx];
            const ep = `${opPath}.update_boundaries[${uIdx}]`;
            if (!isObj(entry)) {
              return rejectPatchInvalid(ep, 'invalid_value', `${ep} must be an object {index?|match_exact?, value}.`, 'Provide {index, value} or {match_exact, value}.');
            }
            if (!(typeof entry.value === 'string' || isObj(entry.value))) {
              return rejectPatchInvalid(`${ep}.value`, 'invalid_value', `${ep}.value must be a boundary string or {statement, effect?}.`, 'Provide a valid boundary value.');
            }
            const loc = resolveUpdateLocator(workingB, entry, ep, {
              matchKey: 'match_exact',
              matchPredicate: (item, needle) => boundaryStatementOf(item) === needle,
              label: `Boundary target on "${targetId}"`,
            });
            if (loc.error) return loc.error;
            workingB[loc.index] = cloneJson(entry.value);
          }
          fieldChanges.push({ judgment_id: targetId, field: 'boundaries', action: 'update_boundaries', count: updateBoundaries.length });
        }

        if (removeBoundaries && removeBoundaries.length > 0) {
          const remRes = applyRemoveSelectors(workingB, removeBoundaries, `${opPath}.remove_boundaries`, {
            matchPredicate: (item, needle) => boundaryStatementOf(item) === needle,
            label: `Boundary target on "${targetId}"`,
          });
          if (remRes.error) return remRes.error;
          workingB = remRes.nextArray;
          fieldChanges.push({ judgment_id: targetId, field: 'boundaries', action: 'remove_boundaries', count: removeBoundaries.length });
        }

        if (appendBoundaries && appendBoundaries.length > 0) {
          for (const bItem of appendBoundaries) workingB.push(cloneJson(bItem));
          fieldChanges.push({ judgment_id: targetId, field: 'boundaries', action: 'append_boundaries', count: appendBoundaries.length });
        }

        if (workingB.length === 0) {
          delete updated.boundaries;
        } else if (!hadSurgicalUpdateOrRemove && !origWasArray && workingB.length === 1 && typeof workingB[0] === 'string') {
          updated.boundaries = workingB[0];
        } else {
          updated.boundaries = workingB;
        }
      }

      // Surgical reasons edits
      if (updateReasons || removeReasons || appendReasons) {
        let workingR = Array.isArray(updated.reasons) ? cloneJson(updated.reasons) : [];

        if (updateReasons && updateReasons.length > 0) {
          for (let uIdx = 0; uIdx < updateReasons.length; uIdx++) {
            const entry = updateReasons[uIdx];
            const ep = `${opPath}.update_reasons[${uIdx}]`;
            if (!isObj(entry)) {
              return rejectPatchInvalid(ep, 'invalid_value', `${ep} must be an object {index?|match_exact?, value}.`, 'Provide {index, value} or {match_exact, value}.');
            }
            if (!(typeof entry.value === 'string' || isObj(entry.value))) {
              return rejectPatchInvalid(`${ep}.value`, 'invalid_value', `${ep}.value must be a reason string or {statement, role?}.`, 'Provide a valid reason value.');
            }
            const loc = resolveUpdateLocator(workingR, entry, ep, {
              matchKey: 'match_exact',
              matchPredicate: (item, needle) => reasonStatementOf(item) === needle,
              label: `Reason target on "${targetId}"`,
            });
            if (loc.error) return loc.error;
            workingR[loc.index] = cloneJson(entry.value);
          }
          fieldChanges.push({ judgment_id: targetId, field: 'reasons', action: 'update_reasons', count: updateReasons.length });
        }

        if (removeReasons && removeReasons.length > 0) {
          const remRes = applyRemoveSelectors(workingR, removeReasons, `${opPath}.remove_reasons`, {
            matchPredicate: (item, needle) => reasonStatementOf(item) === needle,
            label: `Reason target on "${targetId}"`,
          });
          if (remRes.error) return remRes.error;
          workingR = remRes.nextArray;
          fieldChanges.push({ judgment_id: targetId, field: 'reasons', action: 'remove_reasons', count: removeReasons.length });
        }

        if (appendReasons && appendReasons.length > 0) {
          for (const rItem of appendReasons) workingR.push(cloneJson(rItem));
          fieldChanges.push({ judgment_id: targetId, field: 'reasons', action: 'append_reasons', count: appendReasons.length });
        }

        if ((updateReasons && updateReasons.length > 0) || (removeReasons && removeReasons.length > 0) || (appendReasons && appendReasons.length > 0)) {
          updated.reasons = workingR;
        }
      }

      // Surgical misuse edits
      if (removeMisuse || appendMisuse) {
        let workingM = Array.isArray(updated.misuse) ? cloneJson(updated.misuse) : [];
        if (removeMisuse && removeMisuse.length > 0) {
          const remRes = applyRemoveSelectors(workingM, removeMisuse, `${opPath}.remove_misuse`, {
            matchPredicate: (item, needle) => item === needle,
            label: `Misuse target on "${targetId}"`,
          });
          if (remRes.error) return remRes.error;
          workingM = remRes.nextArray;
          fieldChanges.push({ judgment_id: targetId, field: 'misuse', action: 'remove_misuse', count: removeMisuse.length });
        }
        if (appendMisuse && appendMisuse.length > 0) {
          for (let mIdx = 0; mIdx < appendMisuse.length; mIdx++) {
            if (typeof appendMisuse[mIdx] !== 'string') {
              return rejectPatchInvalid(`${opPath}.append_misuse[${mIdx}]`, 'invalid_value', `${opPath}.append_misuse[${mIdx}] must be a string.`, 'Provide a non-empty misuse warning string.');
            }
            workingM.push(appendMisuse[mIdx]);
          }
          fieldChanges.push({ judgment_id: targetId, field: 'misuse', action: 'append_misuse', count: appendMisuse.length });
        }
        if ((removeMisuse && removeMisuse.length > 0) || (appendMisuse && appendMisuse.length > 0)) {
          updated.misuse = workingM;
        }
      }

      // Surgical exceptions edits
      if (updateExceptions || removeExceptions || appendExceptions) {
        let workingE = Array.isArray(updated.exceptions) ? cloneJson(updated.exceptions) : [];

        if (updateExceptions && updateExceptions.length > 0) {
          for (let uIdx = 0; uIdx < updateExceptions.length; uIdx++) {
            const entry = updateExceptions[uIdx];
            const ep = `${opPath}.update_exceptions[${uIdx}]`;
            if (!isObj(entry)) {
              return rejectPatchInvalid(ep, 'invalid_value', `${ep} must be an object {index?|match_when?, set}.`, 'Provide {index, set} or {match_when, set}.');
            }
            if (!isObj(entry.set) || Object.keys(entry.set).length === 0) {
              return rejectPatchInvalid(`${ep}.set`, 'invalid_value', `${ep}.set must be a non-empty object of exception fields to update.`, 'Provide set: { statement: "..." }.');
            }
            const loc = resolveUpdateLocator(workingE, entry, ep, {
              matchKey: 'match_when',
              matchPredicate: (item, needle) => isObj(item) && item.when === needle,
              label: `Exception target on "${targetId}"`,
            });
            if (loc.error) return loc.error;
            const mergedExc = { ...cloneJson(workingE[loc.index]) };
            for (const [ek, ev] of Object.entries(entry.set)) {
              if (ev === null) delete mergedExc[ek];
              else mergedExc[ek] = cloneJson(ev);
            }
            workingE[loc.index] = mergedExc;
          }
          fieldChanges.push({ judgment_id: targetId, field: 'exceptions', action: 'update_exceptions', count: updateExceptions.length });
        }

        if (removeExceptions && removeExceptions.length > 0) {
          const remRes = applyRemoveSelectors(workingE, removeExceptions, `${opPath}.remove_exceptions`, {
            matchPredicate: (item, needle) => isObj(item) && item.when === needle,
            label: `Exception target on "${targetId}"`,
          });
          if (remRes.error) return remRes.error;
          workingE = remRes.nextArray;
          fieldChanges.push({ judgment_id: targetId, field: 'exceptions', action: 'remove_exceptions', count: removeExceptions.length });
        }

        if (appendExceptions && appendExceptions.length > 0) {
          for (let eIdx = 0; eIdx < appendExceptions.length; eIdx++) {
            if (!isObj(appendExceptions[eIdx])) {
              return rejectPatchInvalid(`${opPath}.append_exceptions[${eIdx}]`, 'invalid_value', `${opPath}.append_exceptions[${eIdx}] must be an exception object.`, 'Provide {when, statement?, then?, replace_boundary?}.');
            }
            workingE.push(cloneJson(appendExceptions[eIdx]));
          }
          fieldChanges.push({ judgment_id: targetId, field: 'exceptions', action: 'append_exceptions', count: appendExceptions.length });
        }

        if ((updateExceptions && updateExceptions.length > 0) || (removeExceptions && removeExceptions.length > 0) || (appendExceptions && appendExceptions.length > 0)) {
          updated.exceptions = workingE;
        }
      }

      // Surgical append_examples with lossless singular `example` -> plural `examples[]` normalization
      if (appendExamples && appendExamples.length > 0) {
        for (let exIdx = 0; exIdx < appendExamples.length; exIdx++) {
          if (!isObj(appendExamples[exIdx])) {
            return rejectPatchInvalid(`${opPath}.append_examples[${exIdx}]`, 'invalid_value', `${opPath}.append_examples[${exIdx}] must be an example object.`, 'Provide {summary, context, input?, application, result}.');
          }
        }
        const existingEx = Array.isArray(updated.examples)
          ? cloneJson(updated.examples)
          : (isObj(updated.example) ? [cloneJson(updated.example)] : []);
        if (Object.hasOwn(updated, 'example')) delete updated.example;
        for (const exItem of appendExamples) existingEx.push(cloneJson(exItem));
        updated.examples = existingEx;
        fieldChanges.push({ judgment_id: targetId, field: 'examples', action: 'append_examples', count: appendExamples.length });
      }

      // Surgical update_method_roles (leaves untouched roles and method.term intact)
      if (updateMethodRoles) {
        if (typeof updated.method === 'string') {
          updated.method = { term: updated.method, roles: {} };
        } else if (updated.method === undefined || updated.method === null) {
          updated.method = { term: 'other', roles: {} };
        } else if (isObj(updated.method)) {
          updated.method = cloneJson(updated.method);
          if (!isObj(updated.method.roles)) updated.method.roles = {};
        } else {
          return rejectPatchInvalid(`${opPath}.update_method_roles`, 'invalid_value', `Judgment "${targetId}" has a non-object method that cannot accept update_method_roles.`, 'Set method to an object {term, roles}.');
        }
        const term = updated.method.term;
        const singleRoleKey = typeof term === 'string' ? SINGLE_ROLE_METHOD_DEFAULTS[term] ?? null : null;
        for (const [roleKey, roleVal] of Object.entries(updateMethodRoles)) {
          if (roleVal !== null && typeof roleVal !== 'string') {
            return rejectPatchInvalid(`${opPath}.update_method_roles.${roleKey}`, 'invalid_value', `Method role "${roleKey}" value must be a string or null.`, 'Provide a string statement or null to delete the role.');
          }
          const canonicalKey = typeof term === 'string' ? englishAliasFor(term, roleKey) : null;
          const zhAliasKey = typeof term === 'string' ? chineseLabelFor(term, roleKey) : null;
          if (roleVal === null) {
            delete updated.method.roles[roleKey];
            if (canonicalKey && canonicalKey !== roleKey) delete updated.method.roles[canonicalKey];
            if (zhAliasKey && zhAliasKey !== roleKey) delete updated.method.roles[zhAliasKey];
            fieldChanges.push({ judgment_id: targetId, field: `method.roles.${roleKey}`, action: 'remove_method_role' });
          } else {
            if (canonicalKey && canonicalKey !== roleKey && Object.hasOwn(updated.method.roles, canonicalKey)) {
              delete updated.method.roles[canonicalKey];
            }
            if (zhAliasKey && zhAliasKey !== roleKey && Object.hasOwn(updated.method.roles, zhAliasKey)) {
              delete updated.method.roles[zhAliasKey];
            }
            updated.method.roles[roleKey] = roleVal;
            if (singleRoleKey && (canonicalKey === singleRoleKey || roleKey === singleRoleKey) && Object.hasOwn(updated.method, 'summary')) {
              delete updated.method.summary;
            }
            fieldChanges.push({ judgment_id: targetId, field: `method.roles.${roleKey}`, action: 'update_method_role' });
          }
        }
      }

      next.judgments[targetIdx] = updated;
      touchedIds.add(targetId);
    } else if (step.op === 'withdraw') {
      const targetId = step.id ?? step.judgment_id;
      const targetIdx = next.judgments.findIndex(x => x.id === targetId);
      if (!isText(targetId) || targetIdx < 0) {
        return rejectPatchInvalid(`${opPath}.id`, 'unknown_reference', `Judgment "${targetId ?? ''}" does not exist in draft.`, 'Name an existing judgment id.');
      }
      const rawSup = step.superseded_by ?? (isText(step.replaced_by) ? [step.replaced_by] : []);
      const supList = Array.isArray(rawSup) ? rawSup : [rawSup];
      const status = step.status ?? (supList.length > 0 ? 'superseded' : 'withdrawn');
      next.judgments[targetIdx].lifecycle = {
        status,
        ...(isText(step.statement ?? step.reason) ? { statement: step.statement ?? step.reason } : {}),
        ...(supList.length > 0 ? { superseded_by: supList } : {}),
      };
      touchedIds.add(targetId);
      fieldChanges.push({ judgment_id: targetId, field: 'lifecycle', action: 'withdraw', status });
      withdrawnSpecs.set(targetId, {
        status,
        replacement: typeof supList[0] === 'string' ? supList[0] : supList[0]?.judgment_id ?? null,
        edge_disposition: step.edge_disposition ?? patch.edge_disposition ?? null,
        value_order_disposition: step.value_order_disposition ?? patch.value_order_disposition ?? null,
      });
    } else if (step.op === 'remove') {
      const targetId = step.id ?? step.judgment_id;
      const targetIdx = next.judgments.findIndex(x => x.id === targetId);
      if (!isText(targetId) || targetIdx < 0) {
        return rejectPatchInvalid(`${opPath}.id`, 'unknown_reference', `Judgment "${targetId ?? ''}" does not exist in draft.`, 'Name an existing judgment id.');
      }
      const removedFocus = next.judgments[targetIdx].focus;
      next.judgments.splice(targetIdx, 1);
      touchedIds.add(targetId);
      fieldChanges.push({ judgment_id: targetId, field: 'judgment', action: 'remove' });
      removedSpecs.set(targetId, {
        focus: removedFocus,
        replacement: step.rewire_to ?? step.replaced_by ?? null,
        edge_disposition: step.edge_disposition ?? patch.edge_disposition ?? null,
        section_disposition: step.section_disposition ?? patch.section_disposition ?? null,
        value_order_disposition: step.value_order_disposition ?? patch.value_order_disposition ?? null,
      });
    } else if (step.op === 'update_relationship') {
      if (!isText(step.match)) {
        return rejectPatchInvalid(`${opPath}.match`, 'missing_field', `${opPath}.match must be a non-empty relationship id or "kind:from->to" string.`, 'Provide match: "<relationship_id | \'kind:from->to\'>".');
      }
      if (!isObj(step.set) || Object.keys(step.set).length === 0) {
        return rejectPatchInvalid(`${opPath}.set`, 'missing_field', `${opPath}.set must be a non-empty object of relationship fields to update.`, 'Provide set: { statement?, kind?, from?, to? }.');
      }
      const allowedRelSetKeys = new Set(['id', 'kind', 'from', 'to', 'statement']);
      for (const rk of Object.keys(step.set)) {
        if (!allowedRelSetKeys.has(rk)) {
          return rejectPatchInvalid(`${opPath}.set.${rk}`, 'unknown_field', `Unknown relationship field "${rk}".`, 'Allowed: id, kind, from, to, statement.');
        }
      }
      const relList = Array.isArray(next.relationships) ? next.relationships : [];
      const loc = resolveExactSingleMatch(
        relList,
        rel => isObj(rel) && ((isText(rel.id) && rel.id === step.match) || `${rel.kind}:${rel.from}->${rel.to}` === step.match),
        `${opPath}.match`,
        `Relationship "${step.match}"`,
      );
      if (loc.error) return loc.error;
      const updatedRel = cloneJson(relList[loc.index]);
      for (const [rk, rv] of Object.entries(step.set)) {
        if (rv === null && rk === 'id') delete updatedRel.id;
        else updatedRel[rk] = cloneJson(rv);
      }
      relList[loc.index] = updatedRel;
      fieldChanges.push({
        target: 'relationships',
        field: 'relationships',
        action: 'update_relationship',
        match: step.match,
        updated_fields: Object.keys(step.set).sort(),
      });
    } else if (step.op === 'patch_array') {
      if (typeof step.target !== 'string' || !PATCH_ARRAY_ALLOWED_TARGET_SET.has(step.target)) {
        return rejectPatchInvalid(
          `${opPath}.target`,
          'disallowed_patch_array_target',
          `patch_array target "${String(step.target ?? '')}" is not allowed.`,
          `Allowed targets: ${PATCH_ARRAY_ALLOWED_TARGETS.join(', ')}. Use judgment or relationship operations for judgments/relationships.`,
        );
      }
      if (!['append', 'insert', 'replace', 'remove'].includes(step.action)) {
        return rejectPatchInvalid(
          `${opPath}.action`,
          'invalid_value',
          `patch_array action "${String(step.action ?? '')}" must be "append", "insert", "replace", or "remove".`,
          'Specify action: "append" | "insert" | "replace" | "remove".',
        );
      }
      const target = step.target;
      let workingArr;
      if (target === 'boundaries') {
        workingArr = next.boundaries === undefined || next.boundaries === null
          ? []
          : (Array.isArray(next.boundaries) ? cloneJson(next.boundaries) : [cloneJson(next.boundaries)]);
      } else {
        workingArr = Array.isArray(next[target]) ? cloneJson(next[target]) : [];
      }

      const matchItemById = (item, needle) => {
        if (!isObj(item)) return false;
        if (target === 'sources') return item.id === needle;
        if (target === 'sections') return item.id === needle || item.number === needle || item.title === needle;
        return false;
      };
      const matchItemExact = (item, needle) => {
        if (target === 'worldview' || target === 'value_order' || target === 'misuse') return item === needle;
        if (target === 'boundaries') return boundaryStatementOf(item) === needle;
        if (target === 'exceptions') return isObj(item) && (item.when === needle || (isText(item.statement) && item.statement === needle));
        if (target === 'sources') return isObj(item) && (item.id === needle || item.identity === needle);
        if (target === 'sections') return isObj(item) && (item.title === needle || item.id === needle || item.number === needle);
        return false;
      };

      const resolvePatchArrayTargetIndex = ({ allowEnd = false } = {}) => {
        const hasIndex = step.index !== undefined;
        const hasMatchId = step.match_id !== undefined;
        const hasMatchExact = step.match_exact !== undefined;
        const hasMatchWhen = step.match_when !== undefined;
        if (!hasIndex && !hasMatchId && !hasMatchExact && !hasMatchWhen) {
          return {
            error: rejectPatchInvalid(
              opPath,
              'missing_field',
              `patch_array "${step.action}" on "${target}" requires index, match_id, or match_exact.`,
              'Provide index, match_id, or match_exact.',
            ),
          };
        }
        if (hasIndex) {
          const idxRes = resolveIndexInRange(step.index, workingArr.length, `${opPath}.index`, { allowEnd });
          if (idxRes.error) return idxRes;
          const elemAtIdx = idxRes.index < workingArr.length ? workingArr[idxRes.index] : undefined;
          if (hasMatchId && (typeof step.match_id !== 'string' || idxRes.index >= workingArr.length || !matchItemById(elemAtIdx, step.match_id))) {
            return { error: rejectPatchInvalid(`${opPath}.match_id`, 'target_not_found', `Entry at ${target}[${idxRes.index}] does not match match_id "${String(step.match_id)}".`, 'Verify index and match_id.') };
          }
          if (hasMatchExact && (typeof step.match_exact !== 'string' || idxRes.index >= workingArr.length || !matchItemExact(elemAtIdx, step.match_exact))) {
            return { error: rejectPatchInvalid(`${opPath}.match_exact`, 'target_not_found', `Entry at ${target}[${idxRes.index}] does not match match_exact.`, 'Verify index and match_exact.') };
          }
          if (hasMatchWhen && (typeof step.match_when !== 'string' || idxRes.index >= workingArr.length || !(isObj(elemAtIdx) && elemAtIdx.when === step.match_when))) {
            return { error: rejectPatchInvalid(`${opPath}.match_when`, 'target_not_found', `Entry at ${target}[${idxRes.index}] does not match match_when.`, 'Verify index and match_when.') };
          }
          return idxRes;
        }
        if (hasMatchId) {
          if (typeof step.match_id !== 'string') {
            return { error: rejectPatchInvalid(`${opPath}.match_id`, 'invalid_value', `${opPath}.match_id must be a string.`, 'Provide a string id.') };
          }
          return resolveExactSingleMatch(workingArr, item => matchItemById(item, step.match_id), `${opPath}.match_id`, `patch_array ${target} match_id "${step.match_id}"`);
        }
        if (hasMatchWhen) {
          if (typeof step.match_when !== 'string') {
            return { error: rejectPatchInvalid(`${opPath}.match_when`, 'invalid_value', `${opPath}.match_when must be a string.`, 'Provide a string condition.') };
          }
          return resolveExactSingleMatch(workingArr, item => isObj(item) && item.when === step.match_when, `${opPath}.match_when`, `patch_array ${target} match_when`);
        }
        if (typeof step.match_exact !== 'string') {
          return { error: rejectPatchInvalid(`${opPath}.match_exact`, 'invalid_value', `${opPath}.match_exact must be a string.`, 'Provide a string value to match.') };
        }
        return resolveExactSingleMatch(workingArr, item => matchItemExact(item, step.match_exact), `${opPath}.match_exact`, `patch_array ${target} match_exact`);
      };

      if (step.action === 'append') {
        if (step.value === undefined) {
          return rejectPatchInvalid(`${opPath}.value`, 'missing_field', `patch_array "append" on "${target}" requires "value".`, 'Provide value to append.');
        }
        workingArr.push(cloneJson(step.value));
      } else if (step.action === 'insert') {
        if (step.value === undefined) {
          return rejectPatchInvalid(`${opPath}.value`, 'missing_field', `patch_array "insert" on "${target}" requires "value".`, 'Provide value to insert.');
        }
        const loc = resolvePatchArrayTargetIndex({ allowEnd: true });
        if (loc.error) return loc.error;
        workingArr.splice(loc.index, 0, cloneJson(step.value));
      } else if (step.action === 'replace') {
        if (step.value === undefined) {
          return rejectPatchInvalid(`${opPath}.value`, 'missing_field', `patch_array "replace" on "${target}" requires "value".`, 'Provide replacement value.');
        }
        const loc = resolvePatchArrayTargetIndex({ allowEnd: false });
        if (loc.error) return loc.error;
        workingArr[loc.index] = cloneJson(step.value);
      } else if (step.action === 'remove') {
        const loc = resolvePatchArrayTargetIndex({ allowEnd: false });
        if (loc.error) return loc.error;
        workingArr.splice(loc.index, 1);
      }

      if (target === 'boundaries') {
        next.boundaries = workingArr.length === 0 ? null : workingArr;
      } else {
        next[target] = workingArr;
      }
      fieldChanges.push({ target, field: target, action: `patch_array:${step.action}` });
    }
  }

  // Explicit relationship removals & additions before collision checks
  if (Array.isArray(patch.remove_relationships) && Array.isArray(next.relationships)) {
    const dropSet = new Set(patch.remove_relationships);
    const beforeLen = next.relationships.length;
    next.relationships = next.relationships.filter((rel, idx) => !(
      (isText(rel.id) && dropSet.has(rel.id))
      || dropSet.has(idx)
      || dropSet.has(`${rel.kind}:${rel.from}->${rel.to}`)
    ));
    if (next.relationships.length !== beforeLen) {
      fieldChanges.push({ target: 'relationships', field: 'relationships', action: 'remove_relationships', count: beforeLen - next.relationships.length });
    }
  }
  if (Array.isArray(patch.add_relationships)) {
    if (!Array.isArray(next.relationships)) next.relationships = [];
    next.relationships.push(...cloneJson(patch.add_relationships));
    if (patch.add_relationships.length > 0) {
      fieldChanges.push({ target: 'relationships', field: 'relationships', action: 'add_relationships', count: patch.add_relationships.length });
    }
  }

  // Check graph collisions on relationships[], sections[], and value_order[]
  const collisions = [];
  const statusOf = jid => {
    const j = next.judgments.find(x => x.id === jid);
    if (!j) return 'removed';
    return typeof j.lifecycle === 'string' ? j.lifecycle : (j.lifecycle?.status ?? 'active');
  };

  if (Array.isArray(next.relationships) && patch.relationships === undefined) {
    const retainedRels = [];
    for (let rIdx = 0; rIdx < next.relationships.length; rIdx++) {
      const rel = next.relationships[rIdx];
      const remFrom = removedSpecs.get(rel.from);
      const remTo = removedSpecs.get(rel.to);
      if (remFrom || remTo) {
        const spec = remFrom ?? remTo;
        const hitId = remFrom ? rel.from : rel.to;
        if (spec.edge_disposition === 'drop' || spec.edge_disposition === 'drop_edges') {
          continue;
        }
        if ((spec.edge_disposition === 'rewire' || spec.edge_disposition === 'rewire_to_replacement') && isText(spec.replacement)) {
          const rewired = {
            ...rel,
            from: rel.from === hitId ? spec.replacement : rel.from,
            to: rel.to === hitId ? spec.replacement : rel.to,
          };
          if (rewired.from !== rewired.to) retainedRels.push(rewired);
          continue;
        }
        collisions.push({
          kind: 'dangling_relationship_on_remove',
          judgment_id: hitId,
          relationship_index: rIdx,
          relationship_id: rel.id ?? null,
          relation_kind: rel.kind,
          from: rel.from,
          to: rel.to,
          message: `Removing "${hitId}" leaves active ${rel.kind} relationship (${rel.from} -> ${rel.to}); pass edge_disposition: "drop" or "rewire" (with rewire_to), or remove/update the relationship.`,
        });
        retainedRels.push(rel);
        continue;
      }

      const wdFrom = withdrawnSpecs.get(rel.from);
      const wdTo = withdrawnSpecs.get(rel.to);
      if (wdFrom || wdTo) {
        const isActiveUpstreamCollision = (wdFrom && (rel.kind === 'support' || rel.kind === 'qualify') && statusOf(rel.to) === 'active')
          || ((wdFrom || wdTo) && rel.kind === 'conflict' && statusOf(wdFrom ? rel.to : rel.from) === 'active');
        if (isActiveUpstreamCollision) {
          const spec = wdFrom ?? wdTo;
          const hitId = wdFrom ? rel.from : rel.to;
          if (spec.edge_disposition === 'drop' || spec.edge_disposition === 'drop_edges') {
            continue;
          }
          if ((spec.edge_disposition === 'rewire' || spec.edge_disposition === 'rewire_to_replacement') && isText(spec.replacement)) {
            const rewired = {
              ...rel,
              from: rel.from === hitId ? spec.replacement : rel.from,
              to: rel.to === hitId ? spec.replacement : rel.to,
            };
            if (rewired.from !== rewired.to) retainedRels.push(rewired);
            continue;
          }
          if (spec.edge_disposition === 'keep_with_warning') {
            retainedRels.push(rel);
            continue;
          }
          collisions.push({
            kind: 'active_relationship_on_withdrawn_judgment',
            judgment_id: hitId,
            relationship_index: rIdx,
            relationship_id: rel.id ?? null,
            relation_kind: rel.kind,
            from: rel.from,
            to: rel.to,
            message: `Withdrawing/superseding "${hitId}" collides with active ${rel.kind} relationship (${rel.from} -> ${rel.to}); specify edge_disposition: "drop" | "rewire" | "keep_with_warning" or update relationships.`,
          });
        }
      }
      retainedRels.push(rel);
    }
    next.relationships = retainedRels;
  }

  // Sections collision checks on removed judgments
  if (Array.isArray(next.sections) && next.sections.length > 0 && patch.sections === undefined) {
    for (const [remId, spec] of removedSpecs.entries()) {
      for (let sIdx = 0; sIdx < next.sections.length; sIdx++) {
        const sec = next.sections[sIdx];
        if (!Array.isArray(sec.judgments) || !sec.judgments.includes(remId)) continue;
        if (spec.section_disposition === 'remove_from_section' || spec.edge_disposition === 'drop' || spec.edge_disposition === 'drop_edges') {
          sec.judgments = sec.judgments.filter(x => x !== remId);
          if (sec.judgments.length === 0) {
            next.sections.splice(sIdx, 1);
            sIdx -= 1;
          }
        } else {
          collisions.push({
            kind: 'section_membership_on_remove',
            judgment_id: remId,
            section_id: sec.id ?? null,
            section_title: sec.title,
            message: `Removed judgment "${remId}" is listed in section "${sec.title}"; pass section_disposition: "remove_from_section" or update sections[].`,
          });
        }
      }
    }
  }

  // value_order collision checks when entries explicitly reference a withdrawn/removed judgment id or exact focus
  if (Array.isArray(next.value_order) && next.value_order.length > 0 && patch.value_order === undefined) {
    const checkTargets = [
      ...[...removedSpecs.entries()].map(([id, s]) => ({ id, focus: s.focus, disp: s.value_order_disposition })),
      ...[...withdrawnSpecs.entries()].map(([id, s]) => ({
        id,
        focus: baseDraft.judgments.find(j => j.id === id)?.focus ?? null,
        disp: s.value_order_disposition,
      })),
    ];
    for (const target of checkTargets) {
      const hitIndices = [];
      next.value_order.forEach((entry, vIdx) => {
        if (typeof entry === 'string' && (entry.includes(target.id) || (isText(target.focus) && entry.includes(target.focus)))) {
          hitIndices.push(vIdx);
        }
      });
      if (hitIndices.length === 0) continue;
      if (target.disp === 'drop') {
        const dropIdx = new Set(hitIndices);
        next.value_order = next.value_order.filter((_, idx) => !dropIdx.has(idx));
      } else if (target.disp !== 'keep') {
        collisions.push({
          kind: 'value_order_reference_collision',
          judgment_id: target.id,
          value_order_indices: hitIndices,
          message: `Judgment "${target.id}" is referenced in value_order[${hitIndices.join(', ')}]; specify value_order_disposition: "drop" | "keep" or update value_order[].`,
        });
      }
    }
  }

  if (collisions.length > 0) {
    return {
      status: 'rejected',
      ok: false,
      code: 'KDNA_DRAFT_PATCH_GRAPH_COLLISION',
      collisions,
    };
  }

  // Append revision history entry when version/summary/revision is provided or judgments changed
  const wantsRevision = isObj(patch.revision) || isText(patch.summary) || (isText(patch.version) && patch.version !== baseDraft.asset.version);
  if (wantsRevision) {
    if (!isObj(next.asset.history)) next.asset.history = { coverage: 'complete', entries: [] };
    if (!Array.isArray(next.asset.history.entries)) next.asset.history.entries = [];
    const prevEntries = next.asset.history.entries;
    const prevLast = prevEntries.length > 0 ? prevEntries[prevEntries.length - 1] : null;
    const revSpec = isObj(patch.revision) ? patch.revision : {};
    const revId = isText(revSpec.id) ? revSpec.id : `rev:${next.asset.version}`;
    const existingIds = new Set(prevEntries.map((e, i) => e.id ?? `rev:${i + 1}`));
    const uniqueRevId = existingIds.has(revId) ? `${revId}:${prevEntries.length + 1}` : revId;
    const survivingTouched = [...touchedIds].filter(id => next.judgments.some(j => j.id === id));
    const entry = {
      id: uniqueRevId,
      version: isText(revSpec.version) ? revSpec.version : next.asset.version,
      ...(isText(revSpec.judgment_version ?? next.asset.judgment_version) ? { judgment_version: revSpec.judgment_version ?? next.asset.judgment_version } : {}),
      at: isText(revSpec.at) ? revSpec.at : next.timestamp,
      summary: isText(revSpec.summary) ? revSpec.summary : (isText(patch.summary) ? patch.summary : `Patched to version ${next.asset.version}.`),
      ...(Array.isArray(revSpec.affected_refs) && revSpec.affected_refs.length > 0
        ? { affected_refs: revSpec.affected_refs }
        : (survivingTouched.length > 0 ? { affected_refs: survivingTouched } : {})),
      ...(Array.isArray(revSpec.actor_refs) ? { actor_refs: revSpec.actor_refs } : {}),
      ...(revSpec.previous !== undefined
        ? { previous: revSpec.previous }
        : (prevLast ? { previous: isText(prevLast.id) ? prevLast.id : `rev:${prevEntries.length}` } : {})),
    };
    prevEntries.push(entry);
  }

  const nextProblems = validateDraft(next);
  if (nextProblems.length > 0) {
    return { status: 'rejected', ok: false, code: 'KDNA_DRAFT_INVALID', diagnostics: nextProblems };
  }

  // Deterministic anti-shrinkage & brake-preservation guard (G1-G5)
  const allowShrink = Boolean(options?.allowShrink);
  const allowDropBrake = Boolean(options?.allowDropBrake);
  const regressionAudit = auditDraftPatchRegressions(baseDraft, next, {
    allowShrink,
    allowDropBrake,
    maxShrinkPct: options?.maxShrinkPct,
    minBodyCharsForRatio: options?.minBodyCharsForRatio,
    judgmentAllowShrinkIds,
    removedJudgmentIds: new Set(removedSpecs.keys()),
    withdrawnJudgmentIds: new Set(withdrawnSpecs.keys()),
  });

  if (!regressionAudit.ok) {
    const blocking = regressionAudit.violations;
    const waived = regressionAudit.waived_violations;
    return {
      status: 'rejected',
      ok: false,
      code: 'KDNA_PATCH_REGRESSION_GUARD',
      message: `Draft patch blocked by anti-shrinkage / brake-preservation guard (${blocking.length} violation${blocking.length === 1 ? '' : 's'}).`,
      violations: blocking,
      shrink_audit: regressionAudit.shrink_audit,
      ...(waived.length > 0 ? {
        regression_overrides: {
          allow_shrink: allowShrink,
          allow_drop_brake: allowDropBrake,
          waived_violations: waived,
        },
      } : {}),
    };
  }

  const beforeCompiled = compileDraft(baseDraft);
  const afterCompiled = compileDraft(next);
  const affected = computePayloadAffected(beforeCompiled.payload, afterCompiled.payload);
  const waived = regressionAudit.waived_violations;
  const hasRegressionOverrides = allowShrink || allowDropBrake || waived.length > 0;

  return {
    status: 'ready',
    ok: true,
    draft: next,
    ...(appliedProposalId ? { applied_proposal_id: appliedProposalId } : {}),
    ...(autoLineageAdded ? { auto_lineage_added: autoLineageAdded } : {}),
    changed_judgment_ids: affected.changed_judgment_ids,
    affected_by_change: affected,
    shrink_audit: regressionAudit.shrink_audit,
    field_changes: fieldChanges,
    ...(hasRegressionOverrides ? {
      regression_overrides: {
        allow_shrink: allowShrink,
        allow_drop_brake: allowDropBrake,
        waived_violations: waived,
      },
    } : {}),
    advisories: computeAdvisories(next, true),
  };
}

const TRIAGE_DECISIONS_FORMAT = 'kdna.triage-decisions/1';
const TRIAGE_TOP_LEVEL_KEYS = new Set(['format', 'reviewer', 'reviewed_at', 'summary', 'decisions']);
const TRIAGE_DECISION_KEYS = new Set([
  'judgment_id', 'decision', 'note',
  'focus', 'statement', 'scope', 'applies_when', 'boundaries',
  'reasons', 'misuse', 'exceptions', 'example',
  'patch_ops', 'edge_disposition', 'rewire_to', 'allow_shrink',
]);
const TRIAGE_REVISION_PAYLOAD_KEYS = [
  'focus', 'statement', 'scope', 'applies_when', 'boundaries',
  'reasons', 'misuse', 'exceptions', 'example', 'patch_ops',
];
const TRIAGE_ALLOWED_DECISIONS = new Set(['adopt', 'revise', 'reject']);

function rejectTriageDecisionsInvalid(diagnostics, reason = 'invalid_triage_decisions') {
  return {
    status: 'rejected',
    ok: false,
    code: 'KDNA_TRIAGE_DECISIONS_INVALID',
    reason,
    diagnostics: Array.isArray(diagnostics) ? diagnostics : [diagnostics],
    human_approval_required: true,
    action_authorized: false,
  };
}

function normalizeTriagePatchOp(rawOp, fallbackJudgmentId, opPath) {
  if (!isObj(rawOp) || !isText(rawOp.op)) {
    return {
      error: diag(opPath, 'invalid_patch_op', `${opPath} must be an object with a non-empty "op" string.`, 'Use a valid kdna.draft-patch/1.1 op such as update, remove, add, withdraw, update_relationship, or patch_array.'),
    };
  }
  const opCopy = cloneJson(rawOp);
  if (opCopy.op === 'update_judgment') opCopy.op = 'update';
  else if (opCopy.op === 'remove_judgment') opCopy.op = 'remove';
  else if (opCopy.op === 'add_judgment') opCopy.op = 'add';
  else if (opCopy.op === 'withdraw_judgment') opCopy.op = 'withdraw';

  const validOps = new Set(['add', 'update', 'withdraw', 'remove', 'update_relationship', 'patch_array']);
  if (!validOps.has(opCopy.op)) {
    return {
      error: diag(`${opPath}.op`, 'invalid_patch_op', `${opPath}.op "${rawOp.op}" is not supported.`, 'Allowed ops: update, update_judgment, remove, remove_judgment, add, withdraw, update_relationship, patch_array.'),
    };
  }
  if ((opCopy.op === 'update' || opCopy.op === 'remove' || opCopy.op === 'withdraw') && !isText(opCopy.id) && !isText(opCopy.judgment_id)) {
    opCopy.id = fallbackJudgmentId;
  }
  if (opCopy.op === 'update' && isObj(opCopy.changes) && typeof opCopy.changes.scope === 'string' && opCopy.changes.applies_when === undefined) {
    opCopy.changes.applies_when = opCopy.changes.scope;
    delete opCopy.changes.scope;
  }
  return { op: opCopy };
}

function validateAndCompileTriageDecisions(baseDraft, rawDecisions) {
  if (!isObj(baseDraft)) {
    return { status: 'rejected', ok: false, code: 'KDNA_DRAFT_INVALID', diagnostics: [diag('', 'not_an_object', 'Draft must be a JSON object.', 'Provide a valid kdna.draft/1 JSON object.')], human_approval_required: true, action_authorized: false };
  }
  const baseProblems = validateDraft(baseDraft);
  if (baseProblems.length > 0) {
    return { status: 'rejected', ok: false, code: 'KDNA_DRAFT_INVALID', diagnostics: baseProblems, human_approval_required: true, action_authorized: false };
  }
  if (!isObj(rawDecisions)) {
    return rejectTriageDecisionsInvalid(diag('/', 'not_an_object', 'Triage decisions file must be a JSON object.', 'Provide { format?: "kdna.triage-decisions/1", reviewer?, decisions: [...] }.'));
  }

  const diags = [];
  if (rawDecisions.action_authorized === true || Object.hasOwn(rawDecisions, 'HUMAN_APPROVED') || Object.hasOwn(rawDecisions, 'human_approved')) {
    diags.push(diag('/', 'forbidden_approval_fabrication', 'Triage decisions file cannot declare HUMAN_APPROVED or action_authorized: true.', 'Remove fabricated approval fields; triage-apply records human triage choices without setting HUMAN_APPROVED or action_authorized.'));
  }
  for (const key of Object.keys(rawDecisions)) {
    if (!TRIAGE_TOP_LEVEL_KEYS.has(key)) {
      diags.push(diag(`/${key}`, 'unknown_field', `Unknown top-level triage field "${key}".`, `Allowed fields: ${[...TRIAGE_TOP_LEVEL_KEYS].join(', ')}.`));
    }
  }
  if (rawDecisions.format !== undefined && rawDecisions.format !== TRIAGE_DECISIONS_FORMAT) {
    diags.push(diag('/format', 'invalid_format', `Triage format "${String(rawDecisions.format)}" is not supported.`, `Set format to "${TRIAGE_DECISIONS_FORMAT}" or omit it.`));
  }
  if (rawDecisions.reviewer !== undefined && !isText(rawDecisions.reviewer)) {
    diags.push(diag('/reviewer', 'invalid_value', 'reviewer must be a non-empty string when provided.', 'Provide the human reviewer name or omit reviewer.'));
  }
  if (rawDecisions.reviewed_at !== undefined && !isText(rawDecisions.reviewed_at)) {
    diags.push(diag('/reviewed_at', 'invalid_value', 'reviewed_at must be a non-empty ISO timestamp string when provided.', 'Provide an ISO-8601 timestamp or omit reviewed_at.'));
  }
  if (rawDecisions.summary !== undefined && typeof rawDecisions.summary !== 'string') {
    diags.push(diag('/summary', 'invalid_value', 'summary must be a string when provided.', 'Provide a short text summary or omit summary.'));
  }
  if (!Array.isArray(rawDecisions.decisions) || rawDecisions.decisions.length === 0) {
    diags.push(diag('/decisions', 'invalid_decisions_array', 'decisions must be a non-empty array of triage decision objects.', 'Provide at least one { judgment_id, decision } entry.'));
  }
  if (diags.length > 0) return rejectTriageDecisionsInvalid(diags);

  const judgmentsById = new Map((baseDraft.judgments ?? []).map(j => [j.id, j]));
  const seenJudgmentIds = new Set();
  const operations = [];
  const triageAudit = [];
  let adoptedCount = 0;
  let revisedCount = 0;
  let rejectedCount = 0;
  let addedCount = 0;

  for (let i = 0; i < rawDecisions.decisions.length; i++) {
    const entry = rawDecisions.decisions[i];
    const basePath = `decisions[${i}]`;
    if (!isObj(entry)) {
      diags.push(diag(basePath, 'not_an_object', `${basePath} must be a plain object.`, 'Provide { judgment_id, decision, ... }.'));
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!TRIAGE_DECISION_KEYS.has(key)) {
        diags.push(diag(`${basePath}.${key}`, 'unknown_field', `Unknown decision field "${key}" at ${basePath}.`, `Allowed fields: ${[...TRIAGE_DECISION_KEYS].join(', ')}.`));
      }
    }
    const jid = entry.judgment_id;
    if (!isText(jid)) {
      diags.push(diag(`${basePath}.judgment_id`, 'missing_field', `${basePath}.judgment_id must be a non-empty string.`, 'Specify an exact judgment_id present in the draft.'));
      continue;
    }
    if (!judgmentsById.has(jid)) {
      diags.push(diag(`${basePath}.judgment_id`, 'unknown_judgment_id', `Judgment "${jid}" does not exist in draft.`, `Choose from existing draft judgment IDs: ${[...judgmentsById.keys()].join(', ')}.`));
      continue;
    }
    if (seenJudgmentIds.has(jid)) {
      diags.push(diag(`${basePath}.judgment_id`, 'duplicate_judgment_id', `Duplicate triage decision for judgment "${jid}".`, 'Provide at most one triage decision per judgment_id.'));
      continue;
    }
    seenJudgmentIds.add(jid);

    const decision = entry.decision;
    if (typeof decision !== 'string' || !TRIAGE_ALLOWED_DECISIONS.has(decision)) {
      diags.push(diag(`${basePath}.decision`, 'invalid_decision', `Invalid triage decision "${String(decision ?? '')}" for "${jid}".`, 'Allowed decisions: "adopt", "revise", "reject".'));
      continue;
    }
    if (entry.note !== undefined && typeof entry.note !== 'string') {
      diags.push(diag(`${basePath}.note`, 'invalid_value', `${basePath}.note must be a string.`, 'Provide a text note or omit note.'));
    }

    if (decision === 'adopt' || decision === 'reject') {
      for (const rk of TRIAGE_REVISION_PAYLOAD_KEYS) {
        if (entry[rk] !== undefined) {
          diags.push(diag(`${basePath}.${rk}`, 'unexpected_revision_field', `Field "${rk}" is only permitted when decision is "revise" (found on "${decision}" for "${jid}").`, 'Change decision to "revise" or remove revision fields.'));
        }
      }
      if (decision === 'adopt') {
        adoptedCount += 1;
        triageAudit.push({
          judgment_id: jid,
          decision: 'adopt',
          ...(isText(entry.note) ? { note: entry.note.trim() } : {}),
          ...(isText(rawDecisions.reviewer) ? { reviewer: rawDecisions.reviewer.trim() } : {}),
          ops_emitted: 0,
        });
      } else {
        if (entry.edge_disposition !== undefined && !['drop', 'drop_edges', 'rewire', 'rewire_to_replacement'].includes(entry.edge_disposition)) {
          diags.push(diag(`${basePath}.edge_disposition`, 'invalid_value', `Invalid edge_disposition "${String(entry.edge_disposition)}" for reject.`, 'Use "drop" or "rewire" (with rewire_to).'));
          continue;
        }
        rejectedCount += 1;
        const removeOp = {
          op: 'remove',
          id: jid,
          edge_disposition: entry.edge_disposition ?? 'drop',
          section_disposition: 'remove_from_section',
          value_order_disposition: 'drop',
          ...(isText(entry.rewire_to) ? { rewire_to: entry.rewire_to.trim() } : {}),
        };
        operations.push(removeOp);
        triageAudit.push({
          judgment_id: jid,
          decision: 'reject',
          ...(isText(entry.note) ? { note: entry.note.trim() } : {}),
          ...(isText(rawDecisions.reviewer) ? { reviewer: rawDecisions.reviewer.trim() } : {}),
          ops_emitted: 1,
        });
      }
      continue;
    }

    // decision === 'revise'
    if (entry.scope !== undefined && entry.applies_when !== undefined && entry.scope !== entry.applies_when) {
      diags.push(diag(`${basePath}.scope`, 'conflicting_scope_fields', `${basePath} specifies both "scope" and "applies_when" with different values.`, 'Use either "scope" or "applies_when" for the judgment trigger condition.'));
      continue;
    }
    const directChanges = {};
    for (const textKey of ['focus', 'statement', 'scope', 'applies_when']) {
      if (entry[textKey] !== undefined) {
        if (!isText(entry[textKey])) {
          diags.push(diag(`${basePath}.${textKey}`, 'invalid_value', `${basePath}.${textKey} must be a non-empty string.`, `Provide a non-empty string for ${textKey}.`));
        } else {
          const targetField = textKey === 'scope' ? 'applies_when' : textKey;
          directChanges[targetField] = entry[textKey].trim();
        }
      }
    }
    if (entry.boundaries !== undefined) {
      const bVal = entry.boundaries;
      const validB = bVal === null
        || isText(bVal)
        || (isObj(bVal) && isText(bVal.statement))
        || (Array.isArray(bVal) && bVal.every(item => isText(item) || (isObj(item) && isText(item.statement))));
      if (!validB) {
        diags.push(diag(`${basePath}.boundaries`, 'invalid_value', `${basePath}.boundaries must be a string, boundary object, array of boundaries, or null.`, 'Provide valid boundary text or array.'));
      } else {
        directChanges.boundaries = cloneJson(bVal);
      }
    }
    if (entry.reasons !== undefined) {
      if (!Array.isArray(entry.reasons)) {
        diags.push(diag(`${basePath}.reasons`, 'invalid_value', `${basePath}.reasons must be an array.`, 'Provide an array of reason strings or objects.'));
      } else {
        directChanges.reasons = cloneJson(entry.reasons);
      }
    }
    if (entry.misuse !== undefined) {
      if (!Array.isArray(entry.misuse)) {
        diags.push(diag(`${basePath}.misuse`, 'invalid_value', `${basePath}.misuse must be an array.`, 'Provide an array of misuse strings.'));
      } else {
        directChanges.misuse = cloneJson(entry.misuse);
      }
    }
    if (entry.exceptions !== undefined) {
      if (!Array.isArray(entry.exceptions)) {
        diags.push(diag(`${basePath}.exceptions`, 'invalid_value', `${basePath}.exceptions must be an array.`, 'Provide an array of exception objects.'));
      } else {
        directChanges.exceptions = cloneJson(entry.exceptions);
      }
    }
    if (entry.example !== undefined) {
      if (!(entry.example === null || isObj(entry.example))) {
        diags.push(diag(`${basePath}.example`, 'invalid_value', `${basePath}.example must be an object or null.`, 'Provide a valid example object or null.'));
      } else {
        directChanges.example = cloneJson(entry.example);
      }
    }
    if (entry.allow_shrink !== undefined && typeof entry.allow_shrink !== 'boolean') {
      diags.push(diag(`${basePath}.allow_shrink`, 'invalid_value', `${basePath}.allow_shrink must be a boolean.`, 'Set allow_shrink to true or false.'));
    }

    const compiledExtraOps = [];
    if (entry.patch_ops !== undefined) {
      if (!Array.isArray(entry.patch_ops)) {
        diags.push(diag(`${basePath}.patch_ops`, 'invalid_value', `${basePath}.patch_ops must be an array of patch operations.`, 'Provide an array of kdna.draft-patch/1.1 operations.'));
      } else {
        for (let pIdx = 0; pIdx < entry.patch_ops.length; pIdx++) {
          const norm = normalizeTriagePatchOp(entry.patch_ops[pIdx], jid, `${basePath}.patch_ops[${pIdx}]`);
          if (norm.error) diags.push(norm.error);
          else {
            if (norm.op.op === 'add') addedCount += 1;
            compiledExtraOps.push(norm.op);
          }
        }
      }
    }

    const hasDirectChanges = Object.keys(directChanges).length > 0;
    if (!hasDirectChanges && compiledExtraOps.length === 0) {
      diags.push(diag(basePath, 'empty_revise_decision', `Revise decision for "${jid}" supplies no field edits or patch_ops.`, 'Provide focus, statement, scope/applies_when, boundaries, reasons, misuse, exceptions, example, or patch_ops.'));
      continue;
    }

    const existingJ = judgmentsById.get(jid);
    if (hasDirectChanges && directChanges.statement && existingJ?.form === 'rule' && existingJ.formation_rule === existingJ.statement) {
      directChanges.formation_rule = directChanges.statement;
    }

    let opsEmitted = 0;
    if (hasDirectChanges) {
      operations.push({
        op: 'update',
        id: jid,
        changes: directChanges,
        ...(entry.allow_shrink === true ? { allow_shrink: true } : {}),
      });
      opsEmitted += 1;
    }
    for (const extraOp of compiledExtraOps) {
      operations.push(extraOp);
      opsEmitted += 1;
    }

    revisedCount += 1;
    triageAudit.push({
      judgment_id: jid,
      decision: 'revise',
      ...(isText(entry.note) ? { note: entry.note.trim() } : {}),
      ...(isText(rawDecisions.reviewer) ? { reviewer: rawDecisions.reviewer.trim() } : {}),
      ops_emitted: opsEmitted,
    });
  }

  if (diags.length > 0) return rejectTriageDecisionsInvalid(diags);

  const baseCount = Array.isArray(baseDraft.judgments) ? baseDraft.judgments.length : 0;
  const untouchedCount = Math.max(0, baseCount - seenJudgmentIds.size);
  const survivingEstimate = baseCount - rejectedCount + addedCount;

  const triageSummary = {
    total_judgments: baseCount,
    decided_count: seenJudgmentIds.size,
    adopted: adoptedCount,
    revised: revisedCount,
    rejected: rejectedCount,
    untouched: untouchedCount,
    ...(isText(rawDecisions.reviewer) ? { reviewer: rawDecisions.reviewer.trim() } : {}),
    ...(isText(rawDecisions.reviewed_at) ? { reviewed_at: rawDecisions.reviewed_at.trim() } : {}),
  };

  if (survivingEstimate <= 0) {
    return {
      status: 'rejected',
      ok: false,
      code: 'KDNA_TRIAGE_EMPTY_DRAFT',
      message: 'Applying triage decisions would leave zero judgments in the draft; at least one judgment must remain.',
      triage_summary: triageSummary,
      triage_audit: triageAudit,
      human_approval_required: true,
      action_authorized: false,
    };
  }

  const patchDoc = {
    format: DRAFT_PATCH_FORMAT_11,
    summary: isText(rawDecisions.summary)
      ? rawDecisions.summary.trim()
      : `Human triage applied (${adoptedCount} adopted, ${revisedCount} revised, ${rejectedCount} rejected).`,
    operations,
    triage_summary: triageSummary,
    triage_audit: triageAudit,
    human_approval_required: true,
    action_authorized: false,
  };

  return {
    status: 'compiled',
    ok: true,
    patch: patchDoc,
    triage_summary: triageSummary,
    triage_audit: triageAudit,
  };
}

function applyTriageDecisionsToDraft(baseDraft, rawDecisions, options = {}) {
  const compiled = validateAndCompileTriageDecisions(baseDraft, rawDecisions);
  if (!compiled.ok) return compiled;

  const applied = applyDraftPatch(baseDraft, compiled.patch, {
    allowShrink: Boolean(options?.allowShrink),
    allowDropBrake: Boolean(options?.allowDropBrake),
    ...(typeof options?.maxShrinkPct === 'number' ? { maxShrinkPct: options.maxShrinkPct } : {}),
    dryRun: Boolean(options?.dryRun),
  });

  if (applied.status !== 'ready') {
    return {
      ...applied,
      triage_summary: compiled.triage_summary,
      triage_audit: compiled.triage_audit,
      human_approval_required: true,
      action_authorized: false,
    };
  }

  return {
    ...applied,
    patch: compiled.patch,
    triage_summary: compiled.triage_summary,
    triage_audit: compiled.triage_audit,
    human_approval_required: true,
    action_authorized: false,
  };
}

function extractStarterMatchSnippet(text, maxChars = 28) {
  const clean = String(text || '').replace(/\s+/gu, ' ').trim();
  if (!clean) return null;
  // Split at clause boundary so snippet is guaranteed verbatim inside the rendered prose
  const firstClause = clean.split(/[。！？；，、,.!?;:]/u).map(s => s.trim()).find(s => s.length >= 6) || clean;
  const chars = [...firstClause];
  if (chars.length <= maxChars) return firstClause;
  // For ASCII/EN text, avoid cutting mid-word
  if (/^[\x20-\x7e]+$/.test(firstClause)) {
    const words = firstClause.split(' ');
    let out = '';
    for (const w of words) {
      const next = out ? `${out} ${w}` : w;
      if (next.length > maxChars && out.length >= 8) break;
      out = next;
    }
    return out || firstClause.slice(0, maxChars).trim();
  }
  return chars.slice(0, maxChars).join('').trim();
}

function buildStarterTestSuite(draft, options = {}) {
  const rawAssetId = isText(draft?.asset?.id) ? draft.asset.id.trim() : 'my-first-judgment';
  const normalizedAssetId = rawAssetId.startsWith('asset:') ? rawAssetId : `asset:${rawAssetId}`;
  const version = isText(draft?.asset?.version) ? draft.asset.version.trim() : '0.1.0';
  const judgments = Array.isArray(draft?.judgments) ? draft.judgments.filter(isObj) : [];
  const relationships = Array.isArray(draft?.relationships) ? draft.relationships.filter(isObj) : [];
  const requiredIds = judgments.map(j => j.id).filter(isText);

  const closureAssertions = [];
  if (relationships.length > 0) {
    const targetIds = new Set();
    for (const rel of relationships) {
      if ((rel.kind === 'conflict' || rel.kind === 'qualify') && isText(rel.from) && isText(rel.to)) {
        targetIds.add(rel.to);
      }
    }
    for (const targetId of targetIds) {
      const inbound = relationships.filter(r => r.to === targetId && (r.kind === 'conflict' || r.kind === 'qualify'));
      const mustInclude = [...new Set([targetId, ...inbound.map(r => r.from)])];
      const relTypes = [...new Set(inbound.map(r => r.kind))].sort();
      closureAssertions.push({
        name: `mandatory brake closure for ${targetId}`,
        select_ids: [targetId],
        must_include: mustInclude,
        relationship_types: relTypes,
      });
    }
  }
  if (closureAssertions.length === 0 && requiredIds.length > 0) {
    closureAssertions.push({
      name: `selective read resolves ${requiredIds[0]}`,
      select_ids: [requiredIds[0]],
      must_include: [requiredIds[0]],
    });
  }

  const contentAssertions = [];
  const primary = judgments[0];
  if (primary && isText(primary.id)) {
    const posSnippet = extractStarterMatchSnippet(primary.statement);
    if (posSnippet) {
      contentAssertions.push({
        name: `positive_prose retains core stance for ${primary.id}`,
        judgment_id: primary.id,
        scope: 'positive_prose',
        must_contain: [posSnippet],
      });
    }
    const rawPrimaryBoundary = typeof primary.boundaries === 'string'
      ? primary.boundaries
      : (isObj(primary.boundaries) ? primary.boundaries.statement
        : (Array.isArray(primary.boundaries) && primary.boundaries.length > 0
          ? (typeof primary.boundaries[0] === 'string' ? primary.boundaries[0] : primary.boundaries[0]?.statement)
          : null));
    const boundarySnippet = extractStarterMatchSnippet(rawPrimaryBoundary);
    if (boundarySnippet) {
      contentAssertions.push({
        name: `judgment boundary preserved for ${primary.id}`,
        judgment_id: primary.id,
        scope: 'all',
        must_contain: [boundarySnippet],
      });
    }
  }

  // Negative check across positive_prose: zero unfinished TODO scaffolds or hollow disclaimers
  contentAssertions.push({
    name: 'positive_prose rejects TODO placeholders and generic disclaimers',
    judgment_id: '*',
    scope: 'positive_prose',
    case_insensitive: true,
    must_not_contain: ['TODO:', 'for reference only', '仅供参考'],
  });

  // Out-of-scope / asset-level boundary check
  const rawAssetBoundary = typeof draft?.boundaries === 'string'
    ? draft.boundaries
    : (Array.isArray(draft?.boundaries) && draft.boundaries.length > 0
      ? (typeof draft.boundaries[0] === 'string' ? draft.boundaries[0] : draft.boundaries[0]?.statement)
      : draft?.scope);
  const assetScopeSnippet = extractStarterMatchSnippet(rawAssetBoundary);
  if (assetScopeSnippet) {
    contentAssertions.push({
      name: 'asset-level boundary and out-of-scope declaration preserved',
      judgment_id: '*',
      scope: 'all',
      must_contain: [assetScopeSnippet],
    });
  }

  const catalogMaxBytes = Number.isInteger(QUALITY_CONTRACT?.catalog_routing?.catalog_array_target_budget_bytes)
    ? QUALITY_CONTRACT.catalog_routing.catalog_array_target_budget_bytes
    : 8192;

  return {
    schema: 'kdna.test-suite/1.1',
    name: options?.name || `${rawAssetId} regression & boundary suite`,
    description: 'Starter kdna.test-suite/1.1 verifying identity, required judgments, mandatory brake closure, positive prose, boundaries, out-of-scope limits, and catalog byte budget.',
    asset_id: normalizedAssetId,
    min_version: version,
    required_judgment_ids: requiredIds,
    closure_assertions: closureAssertions,
    content_assertions: contentAssertions,
    budget_assertions: {
      catalog_max_bytes: catalogMaxBytes,
    },
  };
}

module.exports = {
  FORMAT,
  DRAFT_PATCH_FORMAT_11,
  TRIAGE_DECISIONS_FORMAT,
  PATCH_ARRAY_ALLOWED_TARGETS,
  INIT_MODES,
  INIT_TEMPLATES,
  INIT_LANGS,
  ROLE_ALIASES_EN,
  ROLE_ALIASES_ZH,
  CANONICAL_METHOD_ROLES,
  DUPLICATE_ROLE_FIX_HINT,
  QUALITY_CONTRACT,
  FOCUS_WEIGHTED_UNIT_LIMIT,
  SOURCE_PROVENANCE_EXTENSION_ID,
  SOURCE_PROVENANCE_DEFINITION,
  englishAliasFor,
  chineseLabelFor,
  isCoreIdentifier,
  isValidSemanticValue,
  toSemanticValue,
  fromSemanticValue,
  weightedFocusUnits,
  countEnglishWords,
  detectFocusLanguage,
  evaluateFocusLength,
  checkVersionPairAlignment,
  inspectMethodComponents,
  scaffoldDraft,
  buildStarterTestSuite,
  validateDraft,
  compileDraft,
  computeAdvisories,
  validateInput,
  validateWithCore,
  exportDraftFromSource,
  auditDraftPatchRegressions,
  applyDraftPatch,
  validateAndCompileTriageDecisions,
  applyTriageDecisionsToDraft,
};
