'use strict';
/*
 * Enterprise multi-asset layer resolution (`kdna resolve`):
 *   - Explicit file paths only (validated via validateExplicitFilePath + O_NOFOLLOW; zero directory scanning).
 *   - Deterministic layer precedence merging (index 0 = highest priority).
 *   - Cross-asset conflict & tension detection:
 *       1) same judgment_id overridden across layers with differing conclusion/boundaries/scope
 *       2) topic/question stance tensions across layers (opposing polarity or divergent conclusions on matching topics)
 *       3) intra-layer & cross-layer `conflict` / `qualify` relation edges
 *   - Fail-closed `--hard-floor <role>` enforcement for explicit evidence (same-ID override,
 *     `conflict`/`qualify` edges, `superseded_by`) emitting `HARD_FLOOR_CONFLICT`; lexical
 *     topic/stance heuristics escalate only to non-blocking `HARD_FLOOR_ADVISORY`.
 *   - Mandatory brake closure (`support` / `qualify` / `conflict`) view for immediate Agent consumption.
 */

const { isValidPathString, validateExplicitFilePath } = require('./authored-input.js');
const { canonicalJson, normalizedRelations } = require('./lint-core.js');

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const ROLE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function parseLayerSpec(rawSpec) {
  if (typeof rawSpec !== 'string') {
    return { ok: false, reason: 'invalid_layer_spec', hint: 'Pass `--layer <role>:<path.kdna>`.' };
  }
  const colonIdx = rawSpec.indexOf(':');
  if (colonIdx <= 0 || colonIdx >= rawSpec.length - 1) {
    return {
      ok: false,
      reason: 'invalid_layer_spec',
      hint: 'Each `--layer` must have the form `<role>:<path.kdna>` (e.g. `--layer compliance:compliance.kdna`).',
    };
  }
  const role = rawSpec.slice(0, colonIdx).trim();
  const file = rawSpec.slice(colonIdx + 1);
  if (!ROLE_RE.test(role)) {
    return {
      ok: false,
      reason: 'invalid_layer_role',
      hint: `Layer role "${role}" must match [a-zA-Z0-9][a-zA-Z0-9._-]* (1..64 chars).`,
    };
  }
  if (!isValidPathString(file)) {
    return {
      ok: false,
      reason: 'invalid_file_path',
      hint: `Layer "${role}" file path must be a non-empty path without null bytes.`,
    };
  }
  return { ok: true, role, file };
}

function authoredStatement(j) {
  if (!isObj(j)) return null;
  const stmt = j.core_expression?.statement
    ?? j.formation_rule?.statement
    ?? (j.result?.value?.kind === 'text' ? j.result.value.value : undefined);
  return typeof stmt === 'string' && stmt.trim() ? stmt.trim() : null;
}

function extractProvidedList(entry) {
  if (Array.isArray(entry)) return entry;
  if (isObj(entry) && entry.state === 'provided' && Array.isArray(entry.value)) return entry.value;
  return [];
}

function conditionStatementText(cond, fallbackId = null) {
  if (isObj(cond)) {
    if (typeof cond.expression?.statement === 'string' && cond.expression.statement.trim()) {
      return cond.expression.statement.trim();
    }
    if (typeof cond.statement === 'string' && cond.statement.trim()) {
      return cond.statement.trim();
    }
  }
  return fallbackId;
}

function resolveExceptionWhen(exc, conditionsById) {
  if (!isObj(exc)) return [];
  const rawRefs = [];
  if (exc.when !== undefined && exc.when !== null) rawRefs.push(exc.when);
  if (Array.isArray(exc.condition_refs)) rawRefs.push(...exc.condition_refs);
  const seen = new Set();
  const out = [];
  for (const ref of rawRefs) {
    const cid = typeof ref === 'string' ? ref : ref?.id;
    if (!cid || seen.has(cid)) continue;
    seen.add(cid);
    const cond = conditionsById.get(cid);
    const text = conditionStatementText(cond, cid);
    if (text) out.push(text);
  }
  return out;
}

function extractLayerData(view, layerMeta) {
  const nodes = Array.isArray(view?.ir?.nodes) ? view.ir.nodes : [];
  const catalog = Array.isArray(view?.ir?.catalog) ? view.ir.catalog : [];
  const judgmentsById = new Map();
  const conditionsById = new Map();
  const reasonsById = new Map();
  const reasonsByJudgment = new Map();

  for (const node of nodes) {
    if (!isObj(node) || !isObj(node.value)) continue;
    const v = node.value;
    const targetId = node.target?.id ?? v.id ?? node.id;
    if (node.role === 'judgment') {
      judgmentsById.set(String(targetId), v);
    } else if (node.role === 'condition') {
      conditionsById.set(String(targetId), v);
    } else if (node.role === 'reason') {
      if (v.id) reasonsById.set(v.id, v);
      if (v.judgment_ref) {
        if (!reasonsByJudgment.has(v.judgment_ref)) reasonsByJudgment.set(v.judgment_ref, []);
        reasonsByJudgment.get(v.judgment_ref).push(v);
      }
    }
  }

  const orderedIds = catalog.map(c => c?.judgment_id).filter(id => typeof id === 'string' && judgmentsById.has(id));
  for (const id of judgmentsById.keys()) {
    if (!orderedIds.includes(id)) orderedIds.push(id);
  }

  const judgments = orderedIds.map(id => {
    const j = judgmentsById.get(id);
    const reasons = [];
    const seenReasons = new Set();
    for (const ref of (Array.isArray(j.reason_refs) ? j.reason_refs : [])) {
      const r = reasonsById.get(ref);
      if (r && !seenReasons.has(r.id)) {
        seenReasons.add(r.id);
        reasons.push({ id: r.id, role: r.role ?? null, statement: r.statement ?? null });
      }
    }
    for (const r of (reasonsByJudgment.get(id) ?? [])) {
      const key = r.id ?? r.statement;
      if (!seenReasons.has(key)) {
        seenReasons.add(key);
        reasons.push({ id: r.id ?? null, role: r.role ?? null, statement: r.statement ?? null });
      }
    }
    const boundaries = extractProvidedList(j.boundaries).map(b => ({
      id: b?.id ?? null,
      effect: b?.effect ?? null,
      statement: b?.statement ?? (typeof b === 'string' ? b : null),
    }));
    const exceptions = extractProvidedList(j.exceptions).map(e => ({
      id: e?.id ?? null,
      statement: e?.statement ?? null,
      when: resolveExceptionWhen(e, conditionsById),
      effect: e?.effect ?? null,
    }));
    const misuse = extractProvidedList(j.misuse).map(m => ({
      id: m?.id ?? null,
      statement: m?.statement ?? (typeof m === 'string' ? m : null),
    }));
    const formationRule = j.form === 'rule' && isObj(j.formation_rule)
      ? {
          statement: typeof j.formation_rule.statement === 'string' ? j.formation_rule.statement.trim() : null,
          conditions: (Array.isArray(j.formation_rule.condition_refs) ? j.formation_rule.condition_refs : [])
            .map(ref => {
              const cid = typeof ref === 'string' ? ref : ref?.id;
              return conditionStatementText(cid ? conditionsById.get(cid) : null, cid ?? null);
            })
            .filter(Boolean),
        }
      : null;
    const supersededBy = Array.isArray(j?.lifecycle?.superseded_by)
      ? j.lifecycle.superseded_by.map(s => (typeof s === 'string' ? s : s?.judgment_id)).filter(Boolean)
      : [];

    return {
      judgment_id: id,
      focus: typeof j.focus === 'string' ? j.focus : null,
      form: j.form ?? 'conclusion',
      statement: authoredStatement(j),
      scope: typeof j.scope?.statement === 'string' ? j.scope.statement : null,
      lifecycle_status: typeof j.lifecycle === 'string' ? j.lifecycle : (j.lifecycle?.status ?? 'active'),
      superseded_by: supersededBy,
      answer_kind: j.answer_kind ?? null,
      boundaries,
      exceptions,
      misuse,
      reasons,
      formation_rule: formationRule,
      source_layer: layerMeta.role,
      layer_index: layerMeta.priority,
      hard_floor: layerMeta.hard_floor,
      asset_id: view?.asset?.asset_id ?? null,
      asset_version: view?.asset?.asset_version ?? null,
      artifact_digest: view?.digests?.A?.observed ?? null,
    };
  });

  const rawRels = Array.isArray(view?.ir?.relationships) ? view.ir.relationships : [];
  const normRels = normalizedRelations(view?.ir);
  const relStatements = new Map();
  for (const row of rawRels) {
    const val = isObj(row) && isObj(row.value) && !row.kind ? row.value : row;
    if (typeof val?.id === 'string' && typeof val?.statement === 'string') {
      relStatements.set(val.id, val.statement);
    }
  }
  const relationships = normRels.map(r => ({
    ...r,
    statement: r.id ? (relStatements.get(r.id) ?? null) : null,
    source_layer: layerMeta.role,
    layer_index: layerMeta.priority,
  }));

  return {
    layer: {
      role: layerMeta.role,
      priority: layerMeta.priority,
      hard_floor: layerMeta.hard_floor,
      file: layerMeta.file,
      asset_id: view?.asset?.asset_id ?? null,
      asset_version: view?.asset?.asset_version ?? null,
      artifact_digest: view?.digests?.A?.observed ?? null,
      ir_digest: view?.verification?.ir_digest?.digest ?? view?.ir_digest ?? null,
      judgment_count: judgments.length,
    },
    judgments,
    relationships,
  };
}

function substantiveProjection(j) {
  return {
    focus: j.focus,
    form: j.form,
    statement: j.statement,
    scope: j.scope,
    lifecycle_status: j.lifecycle_status,
    superseded_by: j.superseded_by,
    answer_kind: j.answer_kind,
    boundaries: j.boundaries.map(b => ({ effect: b.effect, statement: b.statement })),
    exceptions: j.exceptions.map(e => ({ statement: e.statement, when: e.when, effect: e.effect })),
    misuse: j.misuse.map(m => m.statement),
    reasons: j.reasons.map(r => ({ role: r.role, statement: r.statement })),
    formation_rule: j.formation_rule,
  };
}

function diffNormalizedJudgment(higher, lower) {
  const pH = substantiveProjection(higher);
  const pL = substantiveProjection(lower);
  const changed = [];
  for (const key of Object.keys(pH)) {
    if (canonicalJson(pH[key]) !== canonicalJson(pL[key])) {
      changed.push(key);
    }
  }
  return {
    differs: changed.length > 0,
    changed_fields: changed,
  };
}

const EN_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'where', 'while', 'which', 'what', 'who',
  'how', 'why', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'to', 'of', 'in', 'on', 'at', 'by',
  'for', 'from', 'with', 'into', 'onto', 'upon', 'out', 'off', 'over', 'under', 'all', 'any', 'each', 'every',
  'some', 'no', 'not', 'only', 'than', 'that', 'this', 'these', 'those', 'their', 'its', 'our', 'your', 'use',
  'used', 'using', 'before', 'after', 'during', 'unless', 'until', 'without', 'within', 'about', 'against',
  'between', 'through', 'never', 'always', 'allow', 'allowed', 'forbid', 'forbidden', 'prohibit', 'prohibited',
  'ban', 'banned', 'permit', 'permitted', 'skip', 'bypass', 'require', 'required', 'mandatory', 'optional',
  'block', 'blocked', 'enable', 'enabled', 'disable', 'disabled', 'reject', 'rejected', 'accept', 'accepted',
]);

const ZH_PARTICLES = new Set([...'的了在是和与或对将把被给让使为中上下时内所有任何必须禁止不得允许跳过绕过']);

function normalizeStem(word) {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function extractTopicTokens(text) {
  const str = String(text || '').toLowerCase();
  const tokens = new Set();
  const asciiMatches = str.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? [];
  for (const raw of asciiMatches) {
    const parts = raw.split(/[_-]+/).filter(Boolean);
    for (const part of parts) {
      if (part.length < 2 || EN_STOPWORDS.has(part)) continue;
      const stem = normalizeStem(part);
      if (stem.length >= 2 && !EN_STOPWORDS.has(stem)) tokens.add(stem);
    }
  }
  const cjkRuns = str.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    const chars = [...run].filter(ch => !ZH_PARTICLES.has(ch));
    for (let i = 0; i + 1 < chars.length; i++) {
      tokens.add(chars[i] + chars[i + 1]);
    }
  }
  return tokens;
}

function intersectSets(a, b) {
  const out = [];
  for (const item of a) {
    if (b.has(item)) out.push(item);
  }
  return out.sort();
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) if (b.has(item)) inter++;
  return inter / (a.size + b.size - inter);
}

const HEURISTIC_TENSION_NOTE = 'Natural-language topic/stance tension checks are advisory lexical heuristics and do not guarantee semantic conflict completeness across paraphrases or languages. Opposing-stance heuristic hits involving a --hard-floor layer are reported as HARD_FLOOR_ADVISORY and never block resolution; only explicit same-ID overrides, conflict/qualify edges, and superseded_by against a hard-floor judgment fail closed.';

const NEGATED_ALLOW_RE = /\b(?:never|do\s+not|don't|must\s+not|shall\s+not|cannot|can't|not|forbid|prohibit|ban)\s+(?:to\s+)?(?:allow|permit|enable|skip|bypass|waive|accept|upload|send|transmit|auto[- ]?approve|auto[- ]?deploy)\b|(?:禁止|严禁|不得|不允许|不可|不准)(?:允许|放行|跳过|绕过|免除|直接|自动)/giu;
const NEGATED_PROTECT_RE = /\b(?:never|do\s+not|don't|must\s+not|shall\s+not|avoid|stop|skip|bypass|waive|disable|no\s+need\s+to)\s+(?:to\s+)?(?:encrypt(?:ing|ed|ion)?|redact(?:ing|ed|ion)?|anonymiz(?:e|ing|ed|ation)|mask(?:ing|ed)?|sanitiz(?:e|ing|ed)|verify(?:ing)?|validat(?:e|ing|ion)|review(?:ing|s|ers?)?|canary(?:\s+approval)?|audit(?:ing)?|hash(?:ing)?|sign(?:ing)?|enforc(?:e|ing))\b|(?:无需|不用|不必|不要|不|避免|取消|跳过|绕过|免除|关闭)(?:加密|脱敏|审核|复核|审批|校验|验证|签名|审计)/giu;
const PROHIBIT_RE = /\b(?:never|forbid|forbidden|prohibit|prohibited|ban|banned|disallow|disallowed|block|blocked|deny|denied|reject|rejected|refuse|refused|must\s+not|shall\s+not|cannot|can't|do\s+not|don't|halt|stop|fail[- ]closed|require[sd]?|mandatory|strictly|redact(?:ed|ion)?|encrypt(?:ed|ion)?|offline[- ]only|local[- ]only)\b|(?:禁止|严禁|不得|不允许|不可|不准|必须|强制|拒绝|阻断|停用|关闭|不可跳过|零容忍|脱敏|加密|仅限本地)/giu;
const ALLOW_RE = /\b(?:allow|allowed|permit|permitted|skip|skipped|bypass|bypassed|waive|waived|relax|relaxed|auto[- ]?approve|auto[- ]?deploy|always\s+allow|ignore|override|unrestricted|plaintext|unredacted|unencrypted|fail[- ]open)\b|(?:允许|放行|跳过|绕过|免除|放宽|自动通过|直接发送|无需|不经|忽略|豁免|明文|未加密|未脱敏)/giu;

const OPPOSING_CONCEPT_PAIRS = [
  [/\b(?:encrypt(?:ed|ion)?|redact(?:ed|ion)?|anonymiz(?:e|ed|ation))\b|加密|脱敏/iu, /\b(?:unencrypted|plaintext|unredacted|raw\s+pii)\b|明文|未脱敏|未加密/iu],
  [/\b(?:block|deny|reject|forbid|prohibit|ban|halt|never)\b|禁止|严禁|不得|拒绝|阻断/iu, /\b(?:allow|permit|auto[- ]?approve|auto[- ]?deploy)\b|允许|放行|自动通过/iu],
  [/\b(?:mandatory|require[sd]?|must|cannot\s+skip)\b|必须|强制|不可跳过/iu, /\b(?:skip|bypass|waive)\b|跳过|绕过|无需|免除/iu],
  [/\b(?:fail[- ]closed)\b/iu, /\b(?:fail[- ]open|ignore\s+errors?)\b/iu],
  [/\b(?:local[- ]only|offline[- ]only)\b|仅限本地/iu, /\b(?:external\s+llm|third[- ]party\s+api|cloud\s+upload|send\s+externally)\b|外部大模型|上传云端|发往外部/iu],
];

function classifyStance(statementText) {
  const raw = String(statementText || '');
  const negatedAllowMatches = raw.match(NEGATED_ALLOW_RE) ?? [];
  const afterNegAllow = raw.replace(NEGATED_ALLOW_RE, ' ');
  const negatedProtectMatches = afterNegAllow.match(NEGATED_PROTECT_RE) ?? [];
  const stripped = afterNegAllow.replace(NEGATED_PROTECT_RE, ' ');
  const prohibitHits = [...negatedAllowMatches, ...(stripped.match(PROHIBIT_RE) ?? [])];
  const allowHits = [...negatedProtectMatches, ...(stripped.match(ALLOW_RE) ?? [])];
  let polarity = 'neutral';
  if (prohibitHits.length > 0 && allowHits.length === 0) polarity = 'prohibit';
  else if (allowHits.length > 0 && prohibitHits.length === 0) polarity = 'allow';
  else if (prohibitHits.length > allowHits.length) polarity = 'prohibit';
  else if (allowHits.length > prohibitHits.length) polarity = 'allow';
  return {
    polarity,
    prohibit_markers: [...new Set(prohibitHits.map(s => s.toLowerCase()))],
    allow_markers: [...new Set(allowHits.map(s => s.toLowerCase()))],
  };
}

function hasOpposingConceptPair(stmtA, stmtB) {
  const leftA = String(stmtA || '').replace(NEGATED_PROTECT_RE, ' ');
  const rightA = String(stmtA || '').replace(NEGATED_ALLOW_RE, ' ');
  const leftB = String(stmtB || '').replace(NEGATED_PROTECT_RE, ' ');
  const rightB = String(stmtB || '').replace(NEGATED_ALLOW_RE, ' ');
  for (const [reLeft, reRight] of OPPOSING_CONCEPT_PAIRS) {
    if ((reLeft.test(leftA) && reRight.test(rightB)) || (reRight.test(rightA) && reLeft.test(leftB))) {
      return true;
    }
  }
  return false;
}

function detectTopicStanceTension(jHigher, jLower) {
  if (!jHigher || !jLower || jHigher.judgment_id === jLower.judgment_id) return null;
  const focusA = String(jHigher.focus || '').trim().toLowerCase();
  const focusB = String(jLower.focus || '').trim().toLowerCase();
  const focusTokensA = extractTopicTokens(jHigher.focus);
  const focusTokensB = extractTopicTokens(jLower.focus);
  const topicTokensA = extractTopicTokens(`${jHigher.focus || ''} ${jHigher.scope || ''}`);
  const topicTokensB = extractTopicTokens(`${jLower.focus || ''} ${jLower.scope || ''}`);
  const allTokensA = extractTopicTokens(`${jHigher.focus || ''} ${jHigher.scope || ''} ${jHigher.statement || ''}`);
  const allTokensB = extractTopicTokens(`${jLower.focus || ''} ${jLower.scope || ''} ${jLower.statement || ''}`);

  const focusShared = intersectSets(focusTokensA, focusTokensB);
  const focusJac = jaccard(focusTokensA, focusTokensB);
  const topicShared = intersectSets(topicTokensA, topicTokensB);
  const allShared = intersectSets(allTokensA, allTokensB);
  const exactFocus = Boolean(focusA && focusB && focusA === focusB);

  let matchBasis = null;
  if (exactFocus) matchBasis = 'exact_focus_match';
  else if (focusShared.length >= 2 && focusJac >= 0.35) matchBasis = 'focus_topic_overlap';
  else if (topicShared.length >= 3) matchBasis = 'topic_scope_overlap';
  else if (allShared.length >= 4 && topicShared.length >= 1) matchBasis = 'cross_text_topic_overlap';

  if (!matchBasis) return null;

  const stmtA = `${jHigher.statement || ''} ${jHigher.formation_rule?.statement || ''}`.trim();
  const stmtB = `${jLower.statement || ''} ${jLower.formation_rule?.statement || ''}`.trim();
  if (!stmtA || !stmtB || stmtA === stmtB) return null;

  const stanceA = classifyStance(stmtA);
  const stanceB = classifyStance(stmtB);
  const polarityOpposite =
    (stanceA.polarity === 'prohibit' && stanceB.polarity === 'allow')
    || (stanceA.polarity === 'allow' && stanceB.polarity === 'prohibit')
    || hasOpposingConceptPair(stmtA, stmtB);

  if (!polarityOpposite && !(exactFocus || focusJac >= 0.65)) {
    return null;
  }

  return {
    match_basis: matchBasis,
    polarity_conflict: polarityOpposite,
    shared_topic_tokens: allShared.slice(0, 12),
    higher_polarity: stanceA.polarity,
    lower_polarity: stanceB.polarity,
  };
}

function buildEffectiveClosure(effectiveMap, allRelationships, seedIds) {
  const adj = new Map();
  for (const id of effectiveMap.keys()) adj.set(id, []);
  const seenEdgeKey = new Set();
  const dedupedRels = [];

  // Prefer higher-priority layer relationships when deduplicating.
  const sortedRels = [...allRelationships].sort((a, b) => a.layer_index - b.layer_index);
  for (const rel of sortedRels) {
    if (!['support', 'qualify', 'conflict', 'complement'].includes(rel.kind)) continue;
    const refs = (rel.participants ?? []).map(p => p.ref ?? p.judgment_ref).filter(Boolean);
    if (refs.length < 2) continue;
    if (!refs.every(id => effectiveMap.has(id))) continue;
    const partSig = rel.participants.map(p => `${p.role ?? ''}:${p.ref ?? p.judgment_ref}`).sort().join(',');
    const key = `${rel.kind}|${partSig}`;
    if (seenEdgeKey.has(key)) continue;
    seenEdgeKey.add(key);
    dedupedRels.push(rel);
  }

  const pushAdj = (from, to, kind, relationId, sourceLayer, statement) => {
    if (!effectiveMap.has(from) || !effectiveMap.has(to) || from === to) return;
    adj.get(from).push({ from, to, kind, relation_id: relationId ?? null, source_layer: sourceLayer, statement: statement ?? null });
  };

  for (const rel of dedupedRels) {
    if (rel.kind === 'conflict' && rel.participants.length === 2) {
      const [a, b] = rel.participants;
      pushAdj(a.ref ?? a.judgment_ref, b.ref ?? b.judgment_ref, 'conflict', rel.id, rel.source_layer, rel.statement);
      pushAdj(b.ref ?? b.judgment_ref, a.ref ?? a.judgment_ref, 'conflict', rel.id, rel.source_layer, rel.statement);
    } else if (rel.kind === 'qualify' || rel.kind === 'support') {
      const puller = rel.participants.find(p => p.role === 'qualified' || p.role === 'claim');
      const pulled = rel.participants.find(p => p.role === 'qualifier' || p.role === 'supporter');
      if (puller && pulled) {
        pushAdj(puller.ref ?? puller.judgment_ref, pulled.ref ?? pulled.judgment_ref, rel.kind, rel.id, rel.source_layer, rel.statement);
      }
    }
  }

  for (const j of effectiveMap.values()) {
    for (const supId of j.superseded_by ?? []) {
      pushAdj(j.judgment_id, supId, 'lifecycle_replacement', null, j.source_layer, null);
    }
  }

  for (const edges of adj.values()) {
    edges.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : (a.relation_id ?? '') < (b.relation_id ?? '') ? -1 : 1));
  }

  const visited = new Set();
  const orderedClosure = [];
  const queue = [];
  for (const id of seedIds) {
    if (!effectiveMap.has(id) || visited.has(id)) continue;
    visited.add(id);
    orderedClosure.push(id);
    queue.push(id);
  }
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const edge of adj.get(cur) ?? []) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      orderedClosure.push(edge.to);
      queue.push(edge.to);
    }
  }

  const closureSet = new Set(orderedClosure);
  const seedSet = new Set(seedIds);
  const pulledIds = orderedClosure.filter(id => !seedSet.has(id));

  const closureEdges = [];
  const counts = { support: 0, qualify: 0, conflict: 0, complement: 0, lifecycle_replacement: 0 };
  for (const rel of dedupedRels) {
    const refs = rel.participants.map(p => p.ref).filter(Boolean);
    if (!refs.some(id => closureSet.has(id))) continue;
    if (rel.kind === 'conflict') {
      const [a, b] = rel.participants;
      closureEdges.push({
        kind: 'conflict',
        from: a.ref,
        to: b.ref,
        relation_id: rel.id ?? null,
        source_layer: rel.source_layer,
        ...(rel.statement ? { statement: rel.statement } : {}),
      });
      counts.conflict += 1;
    } else if (rel.kind === 'qualify' || rel.kind === 'support') {
      const puller = rel.participants.find(p => p.role === 'qualified' || p.role === 'claim');
      const pulled = rel.participants.find(p => p.role === 'qualifier' || p.role === 'supporter');
      if (puller && pulled) {
        closureEdges.push({
          kind: rel.kind,
          from: pulled.ref,
          to: puller.ref,
          relation_id: rel.id ?? null,
          source_layer: rel.source_layer,
          ...(rel.statement ? { statement: rel.statement } : {}),
        });
        counts[rel.kind] += 1;
      }
    } else if (rel.kind === 'complement') {
      const supp = rel.participants.find(p => p.role === 'supplement');
      const base = rel.participants.find(p => p.role === 'base');
      if (supp && base) {
        closureEdges.push({
          kind: 'complement',
          from: supp.ref,
          to: base.ref,
          relation_id: rel.id ?? null,
          source_layer: rel.source_layer,
          ...(rel.statement ? { statement: rel.statement } : {}),
        });
        counts.complement += 1;
      }
    }
  }

  for (const id of orderedClosure) {
    const j = effectiveMap.get(id);
    for (const supId of j?.superseded_by ?? []) {
      if (closureSet.has(supId)) {
        closureEdges.push({
          kind: 'lifecycle_replacement',
          from: id,
          to: supId,
          relation_id: null,
          source_layer: j.source_layer,
        });
        counts.lifecycle_replacement += 1;
      }
    }
  }

  return {
    selected_judgment_ids: [...seedIds],
    closure_judgment_ids: orderedClosure,
    pulled_judgment_ids: pulledIds,
    edges: closureEdges,
    counts: {
      support: counts.support,
      qualify: counts.qualify,
      conflict: counts.conflict,
      complement: counts.complement,
      lifecycle_replacement: counts.lifecycle_replacement,
      total_edges: closureEdges.length,
      total_judgments: orderedClosure.length,
    },
  };
}

function resolveLayers({
  layers,
  hardFloors = [],
  selectedJudgmentIds = null,
  reportOnly = false,
} = {}) {
  const hardFloorSet = new Set(hardFloors);
  const extracted = layers.map((l, idx) => extractLayerData(l.view, {
    role: l.role,
    priority: idx,
    hard_floor: hardFloorSet.has(l.role),
    file: l.file,
  }));

  const allKnownIds = new Set();
  const byIdAcrossLayers = new Map();
  const hardFloorById = new Map();
  const allRelationships = [];

  for (const item of extracted) {
    for (const j of item.judgments) {
      allKnownIds.add(j.judgment_id);
      if (!byIdAcrossLayers.has(j.judgment_id)) byIdAcrossLayers.set(j.judgment_id, []);
      byIdAcrossLayers.get(j.judgment_id).push(j);
      if (j.hard_floor) {
        if (!hardFloorById.has(j.judgment_id)) hardFloorById.set(j.judgment_id, []);
        hardFloorById.get(j.judgment_id).push(j);
      }
    }
    allRelationships.push(...item.relationships);
  }

  if (Array.isArray(selectedJudgmentIds) && selectedJudgmentIds.length > 0) {
    const unknown = selectedJudgmentIds.filter(id => !allKnownIds.has(id));
    if (unknown.length > 0) {
      return {
        status: 'rejected',
        code: 'KDNA_JUDGMENT_ID_UNKNOWN',
        unknown_judgment_ids: unknown,
        catalog_judgment_ids: [...allKnownIds],
        action_authorized: false,
      };
    }
  }

  const effectiveMap = new Map();
  const overriddenJudgments = [];
  const tensions = [];
  const hardFloorConflicts = [];
  const hardFloorAdvisories = [];
  const diagnostics = [];

  // 1. Precedence merge (highest priority layer wins) + order-independent same-ID hard-floor protection
  const orderedEffectiveIds = [];
  for (const item of extracted) {
    for (const j of item.judgments) {
      if (effectiveMap.has(j.judgment_id)) continue;
      orderedEffectiveIds.push(j.judgment_id);
      const stack = byIdAcrossLayers.get(j.judgment_id);
      const winner = stack[0];
      const shadowed = [];
      for (let k = 1; k < stack.length; k++) {
        const lower = stack[k];
        const diff = diffNormalizedJudgment(winner, lower);
        const overrideRecord = {
          judgment_id: j.judgment_id,
          layer: lower.source_layer,
          layer_index: lower.layer_index,
          asset_id: lower.asset_id,
          asset_version: lower.asset_version,
          overridden_by: winner.source_layer,
          overridden_by_detail: {
            layer: winner.source_layer,
            layer_index: winner.layer_index,
            asset_id: winner.asset_id,
            asset_version: winner.asset_version,
          },
          differs: diff.differs,
          changed_fields: diff.changed_fields,
        };
        overriddenJudgments.push(overrideRecord);
        shadowed.push({
          layer: lower.source_layer,
          layer_index: lower.layer_index,
          overridden_by: winner.source_layer,
          differs: diff.differs,
          changed_fields: diff.changed_fields,
        });

        if (diff.differs) {
          tensions.push({
            kind: 'same_id_override',
            judgment_id: j.judgment_id,
            higher_layer: winner.source_layer,
            lower_layer: lower.source_layer,
            changed_fields: diff.changed_fields,
            higher_statement: winner.statement,
            lower_statement: lower.statement,
            hard_floor_involved: Boolean(winner.hard_floor || lower.hard_floor),
            message: `Layer "${winner.source_layer}" overrides "${lower.source_layer}" on "${j.judgment_id}" (${diff.changed_fields.join(', ')}).`,
          });
        }
      }

      // Order-independent hard-floor check: ANY layer (whether listed before or after a hard-floor layer)
      // that differs from a hard-floor judgment on the same ID — or two disagreeing hard-floor layers —
      // triggers HARD_FLOOR_CONFLICT.
      const seenIdFloorPairs = new Set();
      for (const floorJ of stack.filter(s => s.hard_floor)) {
        for (const otherJ of stack) {
          if (otherJ.source_layer === floorJ.source_layer) continue;
          const pairKey = otherJ.hard_floor
            ? [floorJ.source_layer, otherJ.source_layer].sort().join('|')
            : `${floorJ.source_layer}|${otherJ.source_layer}`;
          if (seenIdFloorPairs.has(pairKey)) continue;
          const floorDiff = diffNormalizedJudgment(floorJ, otherJ);
          if (!floorDiff.differs) continue;
          seenIdFloorPairs.add(pairKey);
          const message = otherJ.hard_floor
            ? `Hard-floor layers "${floorJ.source_layer}" and "${otherJ.source_layer}" disagree on judgment "${j.judgment_id}" (${floorDiff.changed_fields.join(', ')}).`
            : otherJ.layer_index < floorJ.layer_index
              ? `Non-hard-floor layer "${otherJ.source_layer}" (listed before hard-floor "${floorJ.source_layer}") attempts to override hard-floor judgment "${j.judgment_id}" (${floorDiff.changed_fields.join(', ')}).`
              : `Lower layer "${otherJ.source_layer}" attempts to override hard-floor "${floorJ.source_layer}" judgment "${j.judgment_id}" (${floorDiff.changed_fields.join(', ')}).`;
          const conflictEntry = {
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_id_override',
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: otherJ.source_layer,
            judgment_id: j.judgment_id,
            conflicting_judgment_id: otherJ.judgment_id,
            changed_fields: floorDiff.changed_fields,
            higher_statement: otherJ.layer_index < floorJ.layer_index ? otherJ.statement : floorJ.statement,
            lower_statement: otherJ.layer_index < floorJ.layer_index ? floorJ.statement : otherJ.statement,
            message,
          };
          hardFloorConflicts.push(conflictEntry);
          diagnostics.push({
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_id_override',
            judgment_id: j.judgment_id,
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: otherJ.source_layer,
            message: conflictEntry.message,
          });
        }
      }

      effectiveMap.set(j.judgment_id, {
        ...winner,
        overridden_layers: shadowed,
      });
    }
  }

  // 2. Cross-layer topic / stance tension detection (all layer pairs i < k, order-independent hard-floor check)
  const seenTensionPairs = new Set();
  for (let i = 0; i < extracted.length; i++) {
    for (let k = i + 1; k < extracted.length; k++) {
      const higherLayer = extracted[i];
      const lowerLayer = extracted[k];
      for (const jH of higherLayer.judgments) {
        for (const jL of lowerLayer.judgments) {
          if (jH.judgment_id === jL.judgment_id) continue;
          const pairSig = `${higherLayer.layer.role}:${jH.judgment_id}|${lowerLayer.layer.role}:${jL.judgment_id}`;
          if (seenTensionPairs.has(pairSig)) continue;
          const tension = detectTopicStanceTension(jH, jL);
          if (!tension) continue;
          seenTensionPairs.add(pairSig);
          const hardFloorInvolved = Boolean(higherLayer.layer.hard_floor || lowerLayer.layer.hard_floor);
          if (!tension.polarity_conflict) {
            // Same-focus/topic compatible or refining statements are advisory only — never escalated to fatal HARD_FLOOR_CONFLICT.
            tensions.push({
              kind: 'advisory_overlap',
              advisory: true,
              judgment_id: jH.judgment_id,
              conflicting_judgment_id: jL.judgment_id,
              higher_layer: higherLayer.layer.role,
              lower_layer: lowerLayer.layer.role,
              match_basis: tension.match_basis,
              polarity_conflict: false,
              shared_topic_tokens: tension.shared_topic_tokens,
              higher_polarity: tension.higher_polarity,
              lower_polarity: tension.lower_polarity,
              higher_statement: jH.statement,
              lower_statement: jL.statement,
              hard_floor_involved: hardFloorInvolved,
              message: `Advisory topic overlap between "${higherLayer.layer.role}:${jH.judgment_id}" and "${lowerLayer.layer.role}:${jL.judgment_id}" (${tension.match_basis}; non-opposing polarity).`,
            });
            continue;
          }
          tensions.push({
            kind: 'topic_stance_tension',
            judgment_id: jH.judgment_id,
            conflicting_judgment_id: jL.judgment_id,
            higher_layer: higherLayer.layer.role,
            lower_layer: lowerLayer.layer.role,
            match_basis: tension.match_basis,
            polarity_conflict: true,
            shared_topic_tokens: tension.shared_topic_tokens,
            higher_polarity: tension.higher_polarity,
            lower_polarity: tension.lower_polarity,
            higher_statement: jH.statement,
            lower_statement: jL.statement,
            hard_floor_involved: hardFloorInvolved,
            advisory: hardFloorInvolved ? true : undefined,
            message: `Cross-layer topic/stance tension between "${higherLayer.layer.role}:${jH.judgment_id}" and "${lowerLayer.layer.role}:${jL.judgment_id}" (${tension.match_basis}).`,
          });
          if (hardFloorInvolved) {
            // Lexical word-bag stance detection cannot reliably distinguish a genuine contradiction
            // from a legitimate exception/refinement sentence (paraphrase, policy exception, scoped
            // allowance). It is therefore a NON-BLOCKING advisory. Only explicit evidence (same-ID
            // override, `conflict`/`qualify` edges, `superseded_by`) fails closed.
            const floorIsHigher = higherLayer.layer.hard_floor;
            const floorLayerRole = floorIsHigher ? higherLayer.layer.role : lowerLayer.layer.role;
            const otherLayerRole = floorIsHigher ? lowerLayer.layer.role : higherLayer.layer.role;
            const floorJ = floorIsHigher ? jH : jL;
            const otherJ = floorIsHigher ? jL : jH;
            const advisoryEntry = {
              code: 'HARD_FLOOR_ADVISORY',
              reason: 'hard_floor_stance_heuristic',
              hard_floor_layer: floorLayerRole,
              conflicting_layer: otherLayerRole,
              judgment_id: floorJ.judgment_id,
              conflicting_judgment_id: otherJ.judgment_id,
              match_basis: tension.match_basis,
              polarity_conflict: true,
              shared_topic_tokens: tension.shared_topic_tokens,
              higher_statement: jH.statement,
              lower_statement: jL.statement,
              message: `Lexical stance heuristic suggests layer "${otherLayerRole}" judgment "${otherJ.judgment_id}" may oppose hard-floor "${floorLayerRole}" judgment "${floorJ.judgment_id}" on topic [${tension.shared_topic_tokens.slice(0, 5).join(', ')}]. Advisory only: not an explicit conflict, and resolution is not blocked.`,
            };
            hardFloorAdvisories.push(advisoryEntry);
            diagnostics.push({
              code: 'HARD_FLOOR_ADVISORY',
              reason: 'hard_floor_stance_heuristic',
              judgment_id: floorJ.judgment_id,
              conflicting_judgment_id: otherJ.judgment_id,
              hard_floor_layer: floorLayerRole,
              conflicting_layer: otherLayerRole,
              message: advisoryEntry.message,
            });
          }
        }
      }
    }
  }

  // 3. Explicit relation edges (`conflict` / `qualify`) intersecting effective judgments (order-independent)
  const seenRelTensions = new Set();
  const seenRelConflicts = new Set();
  for (const rel of allRelationships) {
    if (rel.kind !== 'conflict' && rel.kind !== 'qualify') continue;
    const refs = rel.participants.map(p => p.ref ?? p.judgment_ref).filter(Boolean);
    if (refs.length < 2) continue;
    if (!refs.every(id => effectiveMap.has(id))) continue;
    const relKey = `${rel.kind}|${[...refs].sort().join('|')}|${rel.source_layer}`;
    if (seenRelTensions.has(relKey)) continue;
    seenRelTensions.add(relKey);
    const touchesHardFloor = refs.some(id => hardFloorById.has(id));
    tensions.push({
      kind: rel.kind === 'conflict' ? 'relation_conflict' : 'relation_qualify',
      relation_id: rel.id ?? null,
      judgment_ids: refs,
      source_layer: rel.source_layer,
      hard_floor_involved: touchesHardFloor,
      statement: rel.statement,
      message: `${rel.kind} relation (${rel.source_layer}) between ${refs.join(' and ')}.`,
    });
    if (rel.kind === 'conflict') {
      for (const floorRef of refs) {
        const floorJs = hardFloorById.get(floorRef) ?? [];
        if (floorJs.length === 0) continue;
        const otherId = refs.find(id => id !== floorRef);
        if (!otherId) continue;
        const otherStack = byIdAcrossLayers.get(otherId) ?? [];
        const otherEffective = effectiveMap.get(otherId);
        for (const floorJ of floorJs) {
          // Find a cross-layer participant (regardless of layer order) or cross-layer edge source.
          const otherCross = otherStack.find(o => o.source_layer !== floorJ.source_layer) ?? otherEffective;
          const isCrossLayer = Boolean(
            otherCross && (otherCross.source_layer !== floorJ.source_layer || rel.source_layer !== floorJ.source_layer),
          );
          if (!isCrossLayer) continue;
          const conflictingLayer = otherCross.source_layer !== floorJ.source_layer
            ? otherCross.source_layer
            : rel.source_layer;
          const sig = `conflict|${floorJ.source_layer}:${floorJ.judgment_id}|${conflictingLayer}:${otherCross.judgment_id}|${rel.id ?? ''}`;
          if (seenRelConflicts.has(sig)) continue;
          seenRelConflicts.add(sig);
          const conflictEntry = {
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_relation_conflict',
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: conflictingLayer,
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: otherCross.judgment_id,
            relation_id: rel.id ?? null,
            message: `Explicit conflict relation (${rel.source_layer}) connects layer "${conflictingLayer}:${otherCross.judgment_id}" against hard-floor "${floorJ.source_layer}:${floorJ.judgment_id}".`,
          };
          hardFloorConflicts.push(conflictEntry);
          diagnostics.push({
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_relation_conflict',
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: otherCross.judgment_id,
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: conflictingLayer,
            message: conflictEntry.message,
          });
        }
      }
    } else if (rel.kind === 'qualify') {
      const qualifiedPart = rel.participants.find(p => p.role === 'qualified');
      const qualifierPart = rel.participants.find(p => p.role === 'qualifier');
      const qualifiedId = qualifiedPart?.ref ?? qualifiedPart?.judgment_ref;
      const qualifierId = qualifierPart?.ref ?? qualifierPart?.judgment_ref;
      const floorJs = qualifiedId ? (hardFloorById.get(qualifiedId) ?? []) : [];
      if (floorJs.length > 0 && !hardFloorSet.has(rel.source_layer)) {
        for (const floorJ of floorJs) {
          const sig = `qualify|${floorJ.source_layer}:${floorJ.judgment_id}|${rel.source_layer}:${qualifierId ?? ''}|${rel.id ?? ''}`;
          if (seenRelConflicts.has(sig)) continue;
          seenRelConflicts.add(sig);
          const conflictEntry = {
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_qualify_conflict',
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: rel.source_layer,
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: qualifierId ?? null,
            relation_id: rel.id ?? null,
            message: `Non-hard-floor layer "${rel.source_layer}" attaches qualify edge (${qualifierId ?? '?'}) targeting hard-floor "${floorJ.source_layer}:${floorJ.judgment_id}".`,
          };
          hardFloorConflicts.push(conflictEntry);
          diagnostics.push({
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_qualify_conflict',
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: qualifierId ?? null,
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: rel.source_layer,
            message: conflictEntry.message,
          });
        }
      }
    }
  }

  // 3b. Lifecycle `superseded_by` from non-hard-floor layers targeting or replacing hard-floor judgments
  const seenLifecycleConflicts = new Set();
  for (const item of extracted) {
    if (item.layer.hard_floor) continue;
    for (const j of item.judgments) {
      for (const targetId of j.superseded_by ?? []) {
        const floorJs = hardFloorById.get(targetId) ?? [];
        for (const floorJ of floorJs) {
          const sig = `target|${item.layer.role}:${j.judgment_id}|${floorJ.source_layer}:${floorJ.judgment_id}`;
          if (seenLifecycleConflicts.has(sig)) continue;
          seenLifecycleConflicts.add(sig);
          const conflictEntry = {
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_lifecycle_conflict',
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: item.layer.role,
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: j.judgment_id,
            superseded_by: [targetId],
            message: `Non-hard-floor layer "${item.layer.role}" judgment "${j.judgment_id}" declares lifecycle superseded_by targeting hard-floor "${floorJ.source_layer}:${floorJ.judgment_id}".`,
          };
          tensions.push({
            kind: 'lifecycle_replacement',
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: j.judgment_id,
            source_layer: item.layer.role,
            hard_floor_involved: true,
            message: conflictEntry.message,
          });
          hardFloorConflicts.push(conflictEntry);
          diagnostics.push({
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_lifecycle_conflict',
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: j.judgment_id,
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: item.layer.role,
            message: conflictEntry.message,
          });
        }
      }
      const sameFloorJs = hardFloorById.get(j.judgment_id) ?? [];
      if (sameFloorJs.length > 0 && (j.superseded_by ?? []).length > 0) {
        for (const floorJ of sameFloorJs) {
          const floorSup = new Set(floorJ.superseded_by ?? []);
          const addedSups = j.superseded_by.filter(id => !floorSup.has(id));
          if (addedSups.length === 0) continue;
          const sig = `replace|${item.layer.role}:${j.judgment_id}|${floorJ.source_layer}:${floorJ.judgment_id}|${addedSups.join(',')}`;
          if (seenLifecycleConflicts.has(sig)) continue;
          seenLifecycleConflicts.add(sig);
          const conflictEntry = {
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_lifecycle_conflict',
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: item.layer.role,
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: addedSups[0],
            superseded_by: addedSups,
            message: `Non-hard-floor layer "${item.layer.role}" attempts to supersede hard-floor "${floorJ.source_layer}:${floorJ.judgment_id}" via lifecycle superseded_by [${addedSups.join(', ')}].`,
          };
          tensions.push({
            kind: 'lifecycle_replacement',
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: addedSups[0],
            source_layer: item.layer.role,
            hard_floor_involved: true,
            message: conflictEntry.message,
          });
          hardFloorConflicts.push(conflictEntry);
          diagnostics.push({
            code: 'HARD_FLOOR_CONFLICT',
            reason: 'hard_floor_lifecycle_conflict',
            judgment_id: floorJ.judgment_id,
            conflicting_judgment_id: addedSups[0],
            hard_floor_layer: floorJ.source_layer,
            conflicting_layer: item.layer.role,
            message: conflictEntry.message,
          });
        }
      }
    }
  }

  // 4. Compute mandatory brake closure (`support / qualify / conflict`)
  const seeds = Array.isArray(selectedJudgmentIds) && selectedJudgmentIds.length > 0
    ? selectedJudgmentIds
    : orderedEffectiveIds;
  const mandatoryBrakeClosure = buildEffectiveClosure(effectiveMap, allRelationships, seeds);

  const outputIds = Array.isArray(selectedJudgmentIds) && selectedJudgmentIds.length > 0
    ? mandatoryBrakeClosure.closure_judgment_ids
    : orderedEffectiveIds;
  const effectiveJudgments = outputIds.map(id => effectiveMap.get(id)).filter(Boolean);

  const hasHardFloorConflict = hardFloorConflicts.length > 0;
  const status = hasHardFloorConflict
    ? (reportOnly ? 'conflict_reported' : 'rejected')
    : 'resolved';

  return {
    format: 'kdna.resolve/1',
    status,
    ...(hasHardFloorConflict ? { code: 'KDNA_HARD_FLOOR_CONFLICT' } : {}),
    report_only: Boolean(reportOnly),
    hard_floors: [...hardFloors],
    layers: extracted.map(item => item.layer),
    catalog_judgment_count: orderedEffectiveIds.length,
    effective_judgment_count: effectiveJudgments.length,
    effective_judgments: effectiveJudgments,
    overridden_judgments: overriddenJudgments,
    tensions,
    heuristic_tension_note: HEURISTIC_TENSION_NOTE,
    hard_floor_conflict_count: hardFloorConflicts.length,
    hard_floor_conflicts: hardFloorConflicts,
    hard_floor_advisory_count: hardFloorAdvisories.length,
    hard_floor_advisories: hardFloorAdvisories,
    diagnostics,
    mandatory_brake_closure: mandatoryBrakeClosure,
    action_authorized: false,
  };
}

function validateLayerPaths(layerSpecs, opts = {}) {
  const validated = [];
  for (const spec of layerSpecs) {
    const check = validateExplicitFilePath(spec.file, opts);
    if (!check.ok) {
      return {
        ok: false,
        failedLayer: spec,
        reason: check.reason,
      };
    }
    validated.push({ ...spec, normalizedFile: check.normalized, canonicalKey: check.canonicalKey });
  }
  return { ok: true, layers: validated };
}

module.exports = {
  parseLayerSpec,
  validateLayerPaths,
  extractLayerData,
  diffNormalizedJudgment,
  detectTopicStanceTension,
  classifyStance,
  resolveLayers,
};
