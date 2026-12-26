'use strict';
const { parseStrictSemver, compareSemver } = require('./activate.js');

const SUITE_SCHEMA = 'kdna.test-suite/1';
const SUITE_SCHEMA_V1_1 = 'kdna.test-suite/1.1';
const SUPPORTED_SUITE_SCHEMAS = new Set([SUITE_SCHEMA, SUITE_SCHEMA_V1_1]);
const SUITE_KEYS = new Set([
  'schema',
  'name',
  'description',
  'asset_id',
  'min_version',
  'artifact_digest',
  'ir_digest',
  'required_judgment_ids',
  'closure_assertions',
  'content_assertions',
  'budget_assertions',
]);
const CLOSURE_ASSERTION_KEYS = new Set([
  'name',
  'select_ids',
  'must_include',
  'must_not_include',
  'relationship_types',
]);
const CONTENT_ASSERTION_KEYS = new Set([
  'name',
  'judgment_id',
  'scope',
  'case_insensitive',
  'must_contain',
  'must_not_contain',
  'regex',
  'must_match_regex',
  'forbidden_regex',
  'must_not_match_regex',
]);
const BUDGET_ASSERTION_KEYS = new Set([
  'catalog_max_bytes',
  'closure_max_bytes',
]);
const CONTENT_SCOPES = new Set([
  'positive_prose',
  'guardrails_misuse',
  'shared_declarations',
  'catalog',
  'all',
]);
const VALID_RELATION_TYPES = new Set(['support', 'qualify', 'conflict', 'complement']);
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const MAX_REGEX_PATTERN_LENGTH = 256;

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = v => typeof v === 'string' && v.trim().length > 0;

function validateSafeRegex(pattern) {
  if (!isNonEmptyString(pattern)) return { ok: false, reason: 'expected_non_empty_string' };
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    return { ok: false, reason: 'regex_too_long', max_length: MAX_REGEX_PATTERN_LENGTH };
  }
  // Reject backreferences (\1..\9) and classic catastrophic nested quantifier shapes (ReDoS guard).
  if (/\\[1-9]/.test(pattern)) {
    return { ok: false, reason: 'unsafe_regex_backreference' };
  }
  if (/\([^)]*[+*][^)]*\)[+*?{]/.test(pattern) || /[+*]{2,}/.test(pattern) || /[+*?]\{/.test(pattern)) {
    return { ok: false, reason: 'unsafe_regex_nested_quantifier' };
  }
  // Reject quantified overlapping alternations such as (a|aa)+ or (\w|\d)+ (classic exponential ReDoS).
  const altRepRe = /\((?:\?:)?([^()]*\|[^()]*)\)[+*?{]/g;
  let altMatch;
  while ((altMatch = altRepRe.exec(pattern)) !== null) {
    const branches = altMatch[1].split('|').map(b => b.trim());
    const hasEmpty = branches.some(b => b.length === 0);
    if (hasEmpty) return { ok: false, reason: 'unsafe_regex_overlapping_alternation' };
    for (let i = 0; i < branches.length; i += 1) {
      for (let j = i + 1; j < branches.length; j += 1) {
        const a = branches[i], b = branches[j];
        if (a === b || a.startsWith(b) || b.startsWith(a) || a.includes('.') || b.includes('.') || /\\[wdsWDS]/.test(a) || /\\[wdsWDS]/.test(b)) {
          return { ok: false, reason: 'unsafe_regex_overlapping_alternation' };
        }
      }
    }
  }
  if (/\(\?[<!=][^)]*[+*][^)]*\)/.test(pattern)) {
    return { ok: false, reason: 'unsafe_regex_quantified_lookaround' };
  }
  try {
    new RegExp(pattern, 'u');
  } catch {
    try {
      new RegExp(pattern);
    } catch {
      return { ok: false, reason: 'invalid_regex_syntax' };
    }
  }
  return { ok: true };
}

function compileSafeRegex(pattern, caseInsensitive = false) {
  const flags = caseInsensitive ? 'iu' : 'u';
  try {
    return new RegExp(pattern, flags);
  } catch {
    return new RegExp(pattern, caseInsensitive ? 'i' : '');
  }
}

function normalizeRegexList(val) {
  if (typeof val === 'string') return [val];
  if (Array.isArray(val)) return val;
  return [];
}

function checkRegexField(val, field) {
  if (typeof val === 'string') {
    const chk = validateSafeRegex(val);
    return chk.ok ? { ok: true } : { ok: false, error: { field, reason: chk.reason } };
  }
  if (!Array.isArray(val)) {
    return { ok: false, error: { field, reason: 'expected_string_or_array' } };
  }
  for (let i = 0; i < val.length; i += 1) {
    const chk = validateSafeRegex(val[i]);
    if (!chk.ok) return { ok: false, error: { field: `${field}[${i}]`, reason: chk.reason } };
  }
  return { ok: true };
}

function checkStringArray(val, field, { allowEmpty = false } = {}) {
  if (!Array.isArray(val)) return { ok: false, error: { field, reason: 'expected_array' } };
  if (!allowEmpty && val.length === 0) return { ok: false, error: { field, reason: 'empty_array' } };
  for (let i = 0; i < val.length; i += 1) {
    if (!isNonEmptyString(val[i])) {
      return { ok: false, error: { field: `${field}[${i}]`, reason: 'expected_non_empty_string' } };
    }
  }
  return { ok: true };
}

function validateTestSuite(suite) {
  const diagnostics = [];
  if (!isPlainObject(suite)) {
    return {
      ok: false,
      diagnostics: [{ field: '/', reason: 'not_an_object', message: 'Test suite must be a JSON object.' }],
    };
  }
  for (const key of Object.keys(suite)) {
    if (!SUITE_KEYS.has(key)) {
      diagnostics.push({ field: `/${key}`, reason: 'unknown_key', message: `Unknown suite key "${key}".` });
    }
  }
  if (suite.schema !== undefined && !SUPPORTED_SUITE_SCHEMAS.has(suite.schema)) {
    diagnostics.push({ field: '/schema', reason: 'invalid_schema', expected: [...SUPPORTED_SUITE_SCHEMAS], actual: suite.schema });
  }
  if (suite.name !== undefined && !isNonEmptyString(suite.name)) {
    diagnostics.push({ field: '/name', reason: 'expected_non_empty_string' });
  }
  if (suite.description !== undefined && typeof suite.description !== 'string') {
    diagnostics.push({ field: '/description', reason: 'expected_string' });
  }
  if (suite.asset_id !== undefined && !isNonEmptyString(suite.asset_id)) {
    diagnostics.push({ field: '/asset_id', reason: 'expected_non_empty_string' });
  }
  if (suite.min_version !== undefined && !parseStrictSemver(suite.min_version)) {
    diagnostics.push({ field: '/min_version', reason: 'invalid_semver', actual: suite.min_version });
  }
  if (suite.artifact_digest !== undefined && (typeof suite.artifact_digest !== 'string' || !DIGEST_RE.test(suite.artifact_digest))) {
    diagnostics.push({ field: '/artifact_digest', reason: 'invalid_sha256_digest', actual: suite.artifact_digest });
  }
  if (suite.ir_digest !== undefined && (typeof suite.ir_digest !== 'string' || !DIGEST_RE.test(suite.ir_digest))) {
    diagnostics.push({ field: '/ir_digest', reason: 'invalid_sha256_digest', actual: suite.ir_digest });
  }
  if (suite.required_judgment_ids !== undefined) {
    const chk = checkStringArray(suite.required_judgment_ids, '/required_judgment_ids', { allowEmpty: false });
    if (!chk.ok) diagnostics.push(chk.error);
  }
  if (suite.closure_assertions !== undefined) {
    if (!Array.isArray(suite.closure_assertions)) {
      diagnostics.push({ field: '/closure_assertions', reason: 'expected_array' });
    } else {
      for (let i = 0; i < suite.closure_assertions.length; i += 1) {
        const ca = suite.closure_assertions[i];
        const base = `/closure_assertions/${i}`;
        if (!isPlainObject(ca)) {
          diagnostics.push({ field: base, reason: 'not_an_object' });
          continue;
        }
        for (const k of Object.keys(ca)) {
          if (!CLOSURE_ASSERTION_KEYS.has(k)) {
            diagnostics.push({ field: `${base}/${k}`, reason: 'unknown_key' });
          }
        }
        if (ca.name !== undefined && !isNonEmptyString(ca.name)) {
          diagnostics.push({ field: `${base}/name`, reason: 'expected_non_empty_string' });
        }
        const selChk = checkStringArray(ca.select_ids, `${base}/select_ids`, { allowEmpty: false });
        if (!selChk.ok) diagnostics.push(selChk.error);
        if (ca.must_include !== undefined) {
          const incChk = checkStringArray(ca.must_include, `${base}/must_include`, { allowEmpty: true });
          if (!incChk.ok) diagnostics.push(incChk.error);
        }
        if (ca.must_not_include !== undefined) {
          const excChk = checkStringArray(ca.must_not_include, `${base}/must_not_include`, { allowEmpty: true });
          if (!excChk.ok) diagnostics.push(excChk.error);
        }
        if (ca.relationship_types !== undefined) {
          const relChk = checkStringArray(ca.relationship_types, `${base}/relationship_types`, { allowEmpty: true });
          if (!relChk.ok) {
            diagnostics.push(relChk.error);
          } else {
            for (let r = 0; r < ca.relationship_types.length; r += 1) {
              if (!VALID_RELATION_TYPES.has(ca.relationship_types[r])) {
                diagnostics.push({
                  field: `${base}/relationship_types/${r}`,
                  reason: 'invalid_relationship_type',
                  expected: [...VALID_RELATION_TYPES],
                  actual: ca.relationship_types[r],
                });
              }
            }
          }
        }
        const hasCheck = (Array.isArray(ca.must_include) && ca.must_include.length > 0)
          || (Array.isArray(ca.must_not_include) && ca.must_not_include.length > 0)
          || (Array.isArray(ca.relationship_types) && ca.relationship_types.length > 0);
        if (!hasCheck) {
          diagnostics.push({
            field: base,
            reason: 'empty_closure_assertion',
            message: 'Closure assertion must specify at least one of must_include, must_not_include, or relationship_types.',
          });
        }
      }
    }
  }
  if (suite.content_assertions !== undefined) {
    if (!Array.isArray(suite.content_assertions)) {
      diagnostics.push({ field: '/content_assertions', reason: 'expected_array' });
    } else {
      for (let i = 0; i < suite.content_assertions.length; i += 1) {
        const ct = suite.content_assertions[i];
        const base = `/content_assertions/${i}`;
        if (!isPlainObject(ct)) {
          diagnostics.push({ field: base, reason: 'not_an_object' });
          continue;
        }
        for (const k of Object.keys(ct)) {
          if (!CONTENT_ASSERTION_KEYS.has(k)) {
            diagnostics.push({ field: `${base}/${k}`, reason: 'unknown_key' });
          }
        }
        if (ct.name !== undefined && !isNonEmptyString(ct.name)) {
          diagnostics.push({ field: `${base}/name`, reason: 'expected_non_empty_string' });
        }
        if (!isNonEmptyString(ct.judgment_id)) {
          diagnostics.push({ field: `${base}/judgment_id`, reason: 'expected_non_empty_string' });
        }
        if (ct.scope !== undefined && (typeof ct.scope !== 'string' || !CONTENT_SCOPES.has(ct.scope))) {
          diagnostics.push({ field: `${base}/scope`, reason: 'invalid_scope', expected: [...CONTENT_SCOPES], actual: ct.scope });
        }
        if (ct.case_insensitive !== undefined && typeof ct.case_insensitive !== 'boolean') {
          diagnostics.push({ field: `${base}/case_insensitive`, reason: 'expected_boolean', actual: ct.case_insensitive });
        }
        if (ct.must_contain !== undefined) {
          const mcChk = checkStringArray(ct.must_contain, `${base}/must_contain`, { allowEmpty: true });
          if (!mcChk.ok) diagnostics.push(mcChk.error);
        }
        if (ct.must_not_contain !== undefined) {
          const mncChk = checkStringArray(ct.must_not_contain, `${base}/must_not_contain`, { allowEmpty: true });
          if (!mncChk.ok) diagnostics.push(mncChk.error);
        }
        for (const rk of ['regex', 'must_match_regex', 'forbidden_regex', 'must_not_match_regex']) {
          if (ct[rk] !== undefined) {
            const rChk = checkRegexField(ct[rk], `${base}/${rk}`);
            if (!rChk.ok) diagnostics.push(rChk.error);
          }
        }
        const hasCheck = (Array.isArray(ct.must_contain) && ct.must_contain.length > 0)
          || (Array.isArray(ct.must_not_contain) && ct.must_not_contain.length > 0)
          || normalizeRegexList(ct.regex).length > 0
          || normalizeRegexList(ct.must_match_regex).length > 0
          || normalizeRegexList(ct.forbidden_regex).length > 0
          || normalizeRegexList(ct.must_not_match_regex).length > 0;
        if (!hasCheck) {
          diagnostics.push({
            field: base,
            reason: 'empty_content_assertion',
            message: 'Content assertion must specify at least one of must_contain, must_not_contain, regex/must_match_regex, or forbidden_regex/must_not_match_regex.',
          });
        }
      }
    }
  }
  if (suite.budget_assertions !== undefined) {
    if (!isPlainObject(suite.budget_assertions)) {
      diagnostics.push({ field: '/budget_assertions', reason: 'not_an_object' });
    } else {
      const ba = suite.budget_assertions;
      for (const k of Object.keys(ba)) {
        if (!BUDGET_ASSERTION_KEYS.has(k)) {
          diagnostics.push({ field: `/budget_assertions/${k}`, reason: 'unknown_key' });
        }
      }
      if (ba.catalog_max_bytes !== undefined && (!Number.isSafeInteger(ba.catalog_max_bytes) || ba.catalog_max_bytes < 1)) {
        diagnostics.push({ field: '/budget_assertions/catalog_max_bytes', reason: 'expected_positive_integer', actual: ba.catalog_max_bytes });
      }
      if (ba.closure_max_bytes !== undefined && (!Number.isSafeInteger(ba.closure_max_bytes) || ba.closure_max_bytes < 1)) {
        diagnostics.push({ field: '/budget_assertions/closure_max_bytes', reason: 'expected_positive_integer', actual: ba.closure_max_bytes });
      }
      if (ba.catalog_max_bytes === undefined && ba.closure_max_bytes === undefined) {
        diagnostics.push({ field: '/budget_assertions', reason: 'empty_budget_assertions', message: 'budget_assertions must declare catalog_max_bytes and/or closure_max_bytes.' });
      }
    }
  }

  const hasAnyAssertion = suite.asset_id !== undefined
    || suite.min_version !== undefined
    || suite.artifact_digest !== undefined
    || suite.ir_digest !== undefined
    || (Array.isArray(suite.required_judgment_ids) && suite.required_judgment_ids.length > 0)
    || (Array.isArray(suite.closure_assertions) && suite.closure_assertions.length > 0)
    || (Array.isArray(suite.content_assertions) && suite.content_assertions.length > 0)
    || (isPlainObject(suite.budget_assertions) && (suite.budget_assertions.catalog_max_bytes !== undefined || suite.budget_assertions.closure_max_bytes !== undefined));
  if (!hasAnyAssertion) {
    diagnostics.push({
      field: '/',
      reason: 'empty_suite',
      message: 'Test suite must declare at least one assertion.',
    });
  }

  return { ok: diagnostics.length === 0, diagnostics };
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') {
    if (value.trim()) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return out;
  }
  if (isPlainObject(value)) {
    for (const val of Object.values(value)) collectStrings(val, out);
  }
  return out;
}

function buildJudgmentCorpusMap(view) {
  const nodes = Array.isArray(view?.ir?.nodes) ? view.ir.nodes : [];
  const judgmentsById = new Map();
  const reasonsById = new Map();
  const reasonsByJudgment = new Map();
  const conditionsById = new Map();
  const materialsById = new Map();
  const ownedNodesByJudgment = new Map();
  const examplesByJudgment = new Map();

  for (const node of nodes) {
    if (!isPlainObject(node) || !isPlainObject(node.value)) continue;
    const v = node.value;
    const targetId = node.target?.id ?? v.id ?? node.id;
    if (node.role === 'judgment') {
      judgmentsById.set(String(targetId), v);
    } else if (node.role === 'reason') {
      if (v.id) reasonsById.set(v.id, v);
      if (v.judgment_ref) {
        if (!reasonsByJudgment.has(v.judgment_ref)) reasonsByJudgment.set(v.judgment_ref, []);
        reasonsByJudgment.get(v.judgment_ref).push(v);
      }
    } else if (node.role === 'condition') {
      conditionsById.set(String(targetId), v);
    } else if (node.role === 'material') {
      materialsById.set(String(targetId), v);
    } else if (node.role === 'example') {
      for (const a of (Array.isArray(v.adopted_judgments) ? v.adopted_judgments : [])) {
        const jid = a?.judgment_id;
        if (jid) {
          if (!examplesByJudgment.has(jid)) examplesByJudgment.set(jid, []);
          examplesByJudgment.get(jid).push(v);
        }
      }
    }
    const ownerJ = node.owner_judgment_id ?? (node.owner?.kind === 'judgment' ? node.owner.id : null);
    if (ownerJ && node.role !== 'judgment') {
      if (!ownedNodesByJudgment.has(ownerJ)) ownedNodesByJudgment.set(ownerJ, []);
      ownedNodesByJudgment.get(ownerJ).push(v);
    }
  }

  const corpusByJudgment = new Map();
  for (const [jid, jVal] of judgmentsById.entries()) {
    const parts = [];
    collectStrings(jVal, parts);
    for (const ref of (Array.isArray(jVal.reason_refs) ? jVal.reason_refs : [])) {
      const r = reasonsById.get(ref);
      if (r) collectStrings(r, parts);
    }
    for (const r of (reasonsByJudgment.get(jid) ?? [])) collectStrings(r, parts);
    for (const owned of (ownedNodesByJudgment.get(jid) ?? [])) collectStrings(owned, parts);
    for (const ex of (examplesByJudgment.get(jid) ?? [])) collectStrings(ex, parts);
    for (const u of (Array.isArray(jVal.content_uses) ? jVal.content_uses : [])) {
      if (u?.target?.kind === 'material' && u.target.id && materialsById.has(u.target.id)) {
        collectStrings(materialsById.get(u.target.id), parts);
      }
    }
    const excList = isPlainObject(jVal.exceptions) && Array.isArray(jVal.exceptions.value)
      ? jVal.exceptions.value
      : (Array.isArray(jVal.exceptions) ? jVal.exceptions : []);
    for (const exc of excList) {
      const rawRefs = [];
      if (exc?.when !== undefined && exc?.when !== null) rawRefs.push(exc.when);
      if (exc?.condition_ref !== undefined && exc?.condition_ref !== null) rawRefs.push(exc.condition_ref);
      if (Array.isArray(exc?.condition_refs)) rawRefs.push(...exc.condition_refs);
      for (const ref of rawRefs) {
        const cid = typeof ref === 'string' ? ref : ref?.id;
        if (cid && conditionsById.has(cid)) collectStrings(conditionsById.get(cid), parts);
      }
    }
    const ruleConds = Array.isArray(jVal.formation_rule?.condition_refs) ? jVal.formation_rule.condition_refs : [];
    for (const ref of ruleConds) {
      const cid = typeof ref === 'string' ? ref : ref?.id;
      if (cid && conditionsById.has(cid)) collectStrings(conditionsById.get(cid), parts);
    }
    corpusByJudgment.set(jid, parts.join('\n'));
  }

  return { judgmentsById, corpusByJudgment };
}

function buildScopedCorpus(view) {
  const { judgmentsById, corpusByJudgment } = buildJudgmentCorpusMap(view);
  const nodes = Array.isArray(view?.ir?.nodes) ? view.ir.nodes : [];
  const reasonsById = new Map();
  const reasonsByJudgment = new Map();
  const examplesByJudgment = new Map();
  const exampleResultsByExample = new Map();
  const misuseNodesByJudgment = new Map();
  const assetMisuseParts = [];
  const sharedDeclParts = [];
  const assetAllParts = [];
  let assetDecl = null;

  for (const node of nodes) {
    if (!isPlainObject(node) || !isPlainObject(node.value)) continue;
    const v = node.value;
    if (node.role === 'asset_declaration') {
      assetDecl = v;
      collectStrings(v, assetAllParts);
      if (v.declarations?.misuse?.state === 'provided') collectStrings(v.declarations.misuse.value, assetMisuseParts);
      if (v.declarations?.highest_question?.state === 'provided') collectStrings(v.declarations.highest_question.value, sharedDeclParts);
      if (v.declarations?.worldview) collectStrings(v.declarations.worldview, sharedDeclParts);
      if (v.declarations?.value_order) collectStrings(v.declarations.value_order, sharedDeclParts);
    } else if (node.role === 'shared_declaration') {
      collectStrings(v, sharedDeclParts);
      collectStrings(v, assetAllParts);
    } else if (node.role === 'reason') {
      if (v.id) reasonsById.set(v.id, v);
      if (v.judgment_ref) {
        if (!reasonsByJudgment.has(v.judgment_ref)) reasonsByJudgment.set(v.judgment_ref, []);
        reasonsByJudgment.get(v.judgment_ref).push(v);
      }
    } else if (node.role === 'example_result' && typeof node.owner?.id === 'string') {
      if (!exampleResultsByExample.has(node.owner.id)) exampleResultsByExample.set(node.owner.id, []);
      exampleResultsByExample.get(node.owner.id).push(v);
    } else if (node.role === 'example') {
      collectStrings(v, assetAllParts);
      for (const a of (Array.isArray(v.adopted_judgments) ? v.adopted_judgments : [])) {
        const jid = a?.judgment_id;
        if (jid) {
          if (!examplesByJudgment.has(jid)) examplesByJudgment.set(jid, []);
          examplesByJudgment.get(jid).push(v);
        }
      }
    } else if (node.role === 'misuse') {
      collectStrings(v, assetAllParts);
      const ownerJ = node.owner_judgment_id ?? (node.owner?.kind === 'judgment' ? node.owner.id : null);
      if (ownerJ) {
        const key = String(ownerJ);
        if (!misuseNodesByJudgment.has(key)) misuseNodesByJudgment.set(key, []);
        misuseNodesByJudgment.get(key).push(v);
      } else if (node.owner?.kind === 'asset') {
        collectStrings(v, assetMisuseParts);
      }
    } else if (node.role === 'boundary' || node.role === 'exception' || node.role === 'relationship') {
      collectStrings(v, assetAllParts);
    }
  }

  const positiveProseByJudgment = new Map();
  const misuseByJudgment = new Map();
  const catalogByJudgment = new Map();
  const catalogEntries = Array.isArray(view?.ir?.catalog) ? view.ir.catalog : [];
  const catalogEntryMap = new Map(catalogEntries.map(c => [c?.judgment_id, c]));

  for (const [jid, jVal] of judgmentsById.entries()) {
    // positive_prose: focus, core_expression.statement (+ formation_rule/text result), method, reasons, examples, scope.statement
    // STRICTLY EXCLUDES misuse and asset-level misuse guardrail slots!
    const posParts = [];
    if (typeof jVal.focus === 'string' && jVal.focus.trim()) posParts.push(jVal.focus);
    if (typeof jVal.core_expression?.statement === 'string' && jVal.core_expression.statement.trim()) posParts.push(jVal.core_expression.statement);
    if (typeof jVal.formation_rule?.statement === 'string' && jVal.formation_rule.statement.trim()) posParts.push(jVal.formation_rule.statement);
    if (jVal.result?.value?.kind === 'text' && typeof jVal.result.value.value === 'string' && jVal.result.value.value.trim()) {
      posParts.push(jVal.result.value.value);
    }
    if (typeof jVal.scope?.statement === 'string' && jVal.scope.statement.trim()) posParts.push(jVal.scope.statement);
    if (jVal.method) collectStrings(jVal.method, posParts);
    const seenReasons = new Set();
    for (const ref of (Array.isArray(jVal.reason_refs) ? jVal.reason_refs : [])) {
      const r = reasonsById.get(ref);
      if (r && !seenReasons.has(ref)) {
        seenReasons.add(ref);
        collectStrings(r, posParts);
      }
    }
    for (const r of (reasonsByJudgment.get(jid) ?? [])) {
      const key = r.id ?? r.statement;
      if (!seenReasons.has(key)) {
        seenReasons.add(key);
        collectStrings(r, posParts);
      }
    }
    for (const ex of (examplesByJudgment.get(jid) ?? [])) {
      collectStrings(ex, posParts);
      for (const er of (exampleResultsByExample.get(ex.id) ?? [])) collectStrings(er, posParts);
    }
    positiveProseByJudgment.set(jid, posParts.join('\n'));

    // guardrails_misuse: ONLY judgment misuse slots
    const misParts = [];
    if (jVal.misuse?.state === 'provided') collectStrings(jVal.misuse.value, misParts);
    else if (Array.isArray(jVal.misuse)) collectStrings(jVal.misuse, misParts);
    for (const mn of (misuseNodesByJudgment.get(jid) ?? [])) collectStrings(mn, misParts);
    misuseByJudgment.set(jid, misParts.join('\n'));

    // catalog: focus + when (from catalog entry or scope.statement)
    const catParts = [];
    const catRow = catalogEntryMap.get(jid);
    if (typeof catRow?.focus === 'string' && catRow.focus.trim()) catParts.push(catRow.focus);
    else if (typeof jVal.focus === 'string' && jVal.focus.trim()) catParts.push(jVal.focus);
    if (typeof catRow?.when === 'string' && catRow.when.trim()) catParts.push(catRow.when);
    else if (typeof jVal.scope?.statement === 'string' && jVal.scope.statement.trim()) catParts.push(jVal.scope.statement);
    catalogByJudgment.set(jid, catParts.join('\n'));
  }

  return {
    judgmentsById,
    corpusByJudgment,
    positiveProseByJudgment,
    misuseByJudgment,
    catalogByJudgment,
    assetMisuseText: assetMisuseParts.join('\n'),
    sharedDeclarationsText: sharedDeclParts.join('\n'),
    assetAllText: assetAllParts.join('\n'),
    assetDecl,
  };
}

function resolveScopedSegments(corpus, judgmentId, scope) {
  if (judgmentId !== '*') {
    if (scope === 'positive_prose') return [{ slot: judgmentId, text: corpus.positiveProseByJudgment.get(judgmentId) ?? '' }];
    if (scope === 'guardrails_misuse') return [{ slot: judgmentId, text: corpus.misuseByJudgment.get(judgmentId) ?? '' }];
    if (scope === 'shared_declarations') return [{ slot: 'shared_declarations', text: corpus.sharedDeclarationsText }];
    if (scope === 'catalog') return [{ slot: `catalog:${judgmentId}`, text: corpus.catalogByJudgment.get(judgmentId) ?? '' }];
    return [{ slot: judgmentId, text: corpus.corpusByJudgment.get(judgmentId) ?? '' }];
  }
  const segments = [];
  if (scope === 'positive_prose') {
    for (const [jid, txt] of corpus.positiveProseByJudgment.entries()) segments.push({ slot: jid, text: txt });
    return segments;
  }
  if (scope === 'guardrails_misuse') {
    if (corpus.assetMisuseText) segments.push({ slot: 'asset:misuse', text: corpus.assetMisuseText });
    for (const [jid, txt] of corpus.misuseByJudgment.entries()) if (txt) segments.push({ slot: jid, text: txt });
    return segments;
  }
  if (scope === 'shared_declarations') {
    return [{ slot: 'shared_declarations', text: corpus.sharedDeclarationsText }];
  }
  if (scope === 'catalog') {
    for (const [jid, txt] of corpus.catalogByJudgment.entries()) segments.push({ slot: `catalog:${jid}`, text: txt });
    return segments;
  }
  // scope === 'all'
  if (corpus.assetAllText) segments.push({ slot: 'asset', text: corpus.assetAllText });
  for (const [jid, txt] of corpus.corpusByJudgment.entries()) segments.push({ slot: jid, text: txt });
  return segments;
}

async function runTestSuite({ suite, suiteFile, view, runExactSelection, measureBudget }) {
  const startMs = Date.now();
  const observedAssetId = view.asset?.asset_id ?? null;
  const observedVersion = view.asset?.asset_version ?? null;
  const observedArtifactDigest = view.digests?.A?.observed ?? null;
  const observedIrDigest = view.verification?.ir_digest?.digest ?? view.ir_digest ?? null;
  const catalogIds = new Set((view.ir?.catalog ?? []).map(c => c.judgment_id).filter(Boolean));
  const assertions = [];
  const failures = [];

  const record = (entry) => {
    assertions.push(entry);
    if (!entry.passed) failures.push(entry);
  };

  if (suite.asset_id !== undefined) {
    const passed = observedAssetId === suite.asset_id;
    record({
      kind: 'asset_id',
      name: 'asset_id',
      passed,
      expected: suite.asset_id,
      observed: observedAssetId,
      ...(!passed ? { message: `Expected asset_id "${suite.asset_id}", observed "${observedAssetId}".` } : {}),
    });
  }

  if (suite.min_version !== undefined) {
    const cmp = observedVersion ? compareSemver(observedVersion, suite.min_version) : null;
    const passed = cmp !== null && cmp >= 0;
    record({
      kind: 'min_version',
      name: 'min_version',
      passed,
      expected_min: suite.min_version,
      observed: observedVersion,
      ...(!passed ? { message: `Expected version >= ${suite.min_version}, observed "${observedVersion}".` } : {}),
    });
  }

  if (suite.artifact_digest !== undefined) {
    const passed = observedArtifactDigest === suite.artifact_digest;
    record({
      kind: 'artifact_digest',
      name: 'artifact_digest',
      passed,
      expected: suite.artifact_digest,
      observed: observedArtifactDigest,
      ...(!passed ? { message: `Expected artifact_digest ${suite.artifact_digest}, observed ${observedArtifactDigest}.` } : {}),
    });
  }

  if (suite.ir_digest !== undefined) {
    const passed = observedIrDigest === suite.ir_digest;
    record({
      kind: 'ir_digest',
      name: 'ir_digest',
      passed,
      expected: suite.ir_digest,
      observed: observedIrDigest,
      ...(!passed ? { message: `Expected ir_digest ${suite.ir_digest}, observed ${observedIrDigest}.` } : {}),
    });
  }

  if (Array.isArray(suite.required_judgment_ids)) {
    const missing = suite.required_judgment_ids.filter(id => !catalogIds.has(id));
    const passed = missing.length === 0;
    record({
      kind: 'required_judgment_ids',
      name: 'required_judgment_ids',
      passed,
      required_count: suite.required_judgment_ids.length,
      ...(missing.length > 0 ? {
        missing_ids: missing,
        message: `Missing required judgment ID(s): ${missing.join(', ')}.`,
      } : {}),
    });
  }

  if (Array.isArray(suite.closure_assertions)) {
    for (let i = 0; i < suite.closure_assertions.length; i += 1) {
      const ca = suite.closure_assertions[i];
      const label = ca.name || `closure[${i}] (${ca.select_ids.join(', ')})`;
      const readRes = await runExactSelection(ca.select_ids);
      if (!readRes || readRes.ok !== true) {
        record({
          kind: 'closure',
          name: label,
          select_ids: ca.select_ids,
          passed: false,
          code: readRes?.code ?? 'READ_FAILED',
          message: readRes?.message || `Selective read failed for [${ca.select_ids.join(', ')}]: ${readRes?.code ?? 'READ_FAILED'}.`,
        });
        continue;
      }
      const loadedSet = new Set(readRes.loaded_judgment_ids ?? []);
      const relSet = new Set(readRes.relationship_types ?? []);
      const missingInclude = (ca.must_include ?? []).filter(id => !loadedSet.has(id));
      const forbiddenIncluded = (ca.must_not_include ?? []).filter(id => loadedSet.has(id));
      const missingRelTypes = (ca.relationship_types ?? []).filter(t => !relSet.has(t));
      const passed = missingInclude.length === 0 && forbiddenIncluded.length === 0 && missingRelTypes.length === 0;
      const problems = [];
      if (missingInclude.length) problems.push(`missing from closure: [${missingInclude.join(', ')}]`);
      if (forbiddenIncluded.length) problems.push(`unexpectedly included in closure: [${forbiddenIncluded.join(', ')}]`);
      if (missingRelTypes.length) problems.push(`missing relationship type(s): [${missingRelTypes.join(', ')}]`);
      record({
        kind: 'closure',
        name: label,
        select_ids: ca.select_ids,
        loaded_judgment_ids: readRes.loaded_judgment_ids,
        relationship_types: [...relSet].sort(),
        passed,
        ...(missingInclude.length ? { missing_include: missingInclude } : {}),
        ...(forbiddenIncluded.length ? { forbidden_included: forbiddenIncluded } : {}),
        ...(missingRelTypes.length ? { missing_relationship_types: missingRelTypes } : {}),
        ...(!passed ? { message: `Closure assertion "${label}" failed: ${problems.join('; ')}.` } : {}),
      });
    }
  }

  if (Array.isArray(suite.content_assertions) && suite.content_assertions.length > 0) {
    const corpus = buildScopedCorpus(view);
    for (let i = 0; i < suite.content_assertions.length; i += 1) {
      const ct = suite.content_assertions[i];
      // Commander Precision #3:
      // - Specific single judgment_id with omitted scope -> defaults to "all" (100% v1 compat)
      // - judgment_id: "*" with omitted scope -> defaults to "positive_prose" (excludes misuse guardrails)
      const effectiveScope = ct.scope ?? (ct.judgment_id === '*' ? 'positive_prose' : 'all');
      const caseInsensitive = ct.case_insensitive === true;
      const label = ct.name || `content:${ct.judgment_id}${ct.scope ? `[${ct.scope}]` : ''}`;
      if (ct.judgment_id !== '*' && !corpus.judgmentsById.has(ct.judgment_id)) {
        record({
          kind: 'content',
          name: label,
          judgment_id: ct.judgment_id,
          scope: effectiveScope,
          passed: false,
          code: 'KDNA_JUDGMENT_ID_UNKNOWN',
          message: `Judgment "${ct.judgment_id}" was not found in the admitted asset.`,
        });
        continue;
      }
      const segments = resolveScopedSegments(corpus, ct.judgment_id, effectiveScope);
      const combinedText = segments.map(s => s.text).join('\n');
      const haystack = caseInsensitive ? combinedText.toLowerCase() : combinedText;
      const hasNeedle = (text, needle) => (caseInsensitive ? text.toLowerCase().includes(needle.toLowerCase()) : text.includes(needle));

      const missingSubstrings = (ct.must_contain ?? []).filter(needle => !haystack.includes(caseInsensitive ? needle.toLowerCase() : needle));
      const forbiddenSubstrings = [];
      const forbiddenMatchedSlots = new Set();
      for (const needle of (ct.must_not_contain ?? [])) {
        if (hasNeedle(combinedText, needle)) {
          forbiddenSubstrings.push(needle);
          for (const seg of segments) {
            if (hasNeedle(seg.text, needle)) forbiddenMatchedSlots.add(seg.slot);
          }
        }
      }

      const requiredRegexes = [...normalizeRegexList(ct.regex), ...normalizeRegexList(ct.must_match_regex)];
      const forbiddenRegexes = [...normalizeRegexList(ct.forbidden_regex), ...normalizeRegexList(ct.must_not_match_regex)];
      const missingRegexes = [];
      for (const pat of requiredRegexes) {
        const re = compileSafeRegex(pat, caseInsensitive);
        if (!re.test(combinedText)) missingRegexes.push(pat);
      }
      const matchedForbiddenRegexes = [];
      for (const pat of forbiddenRegexes) {
        const re = compileSafeRegex(pat, caseInsensitive);
        if (re.test(combinedText)) {
          matchedForbiddenRegexes.push(pat);
          for (const seg of segments) {
            if (re.test(seg.text)) forbiddenMatchedSlots.add(seg.slot);
          }
        }
      }

      const passed = missingSubstrings.length === 0
        && forbiddenSubstrings.length === 0
        && missingRegexes.length === 0
        && matchedForbiddenRegexes.length === 0;
      const problems = [];
      if (missingSubstrings.length) problems.push(`missing expected text: ${JSON.stringify(missingSubstrings)}`);
      if (forbiddenSubstrings.length) problems.push(`matched forbidden text: ${JSON.stringify(forbiddenSubstrings)}`);
      if (missingRegexes.length) problems.push(`missing expected regex: ${JSON.stringify(missingRegexes)}`);
      if (matchedForbiddenRegexes.length) problems.push(`matched forbidden regex: ${JSON.stringify(matchedForbiddenRegexes)}`);
      const matchedIn = [...forbiddenMatchedSlots].sort();
      record({
        kind: 'content',
        name: label,
        judgment_id: ct.judgment_id,
        scope: effectiveScope,
        ...(caseInsensitive ? { case_insensitive: true } : {}),
        passed,
        ...(missingSubstrings.length ? { missing_substrings: missingSubstrings } : {}),
        ...(forbiddenSubstrings.length ? { forbidden_substrings: forbiddenSubstrings } : {}),
        ...(missingRegexes.length ? { missing_regexes: missingRegexes } : {}),
        ...(matchedForbiddenRegexes.length ? { matched_forbidden_regexes: matchedForbiddenRegexes } : {}),
        ...(matchedIn.length ? { matched_in: matchedIn } : {}),
        ...(!passed ? { message: `Content assertion on "${ct.judgment_id}" (scope=${effectiveScope}) failed: ${problems.join('; ')}${matchedIn.length ? ` in [${matchedIn.join(', ')}]` : ''}.` } : {}),
      });
    }
  }

  if (isPlainObject(suite.budget_assertions)) {
    const ba = suite.budget_assertions;
    if (ba.catalog_max_bytes !== undefined) {
      const measured = typeof measureBudget === 'function'
        ? await measureBudget('catalog')
        : { ok: true, bytes: Buffer.byteLength(JSON.stringify(view?.ir?.catalog ?? []), 'utf8') };
      const observed = measured?.ok === true ? measured.bytes : null;
      const passed = typeof observed === 'number' && observed <= ba.catalog_max_bytes;
      record({
        kind: 'budget',
        name: 'budget:catalog_max_bytes',
        metric: 'catalog_max_bytes',
        max_bytes: ba.catalog_max_bytes,
        observed_bytes: observed,
        passed,
        ...(!passed ? { message: observed === null ? 'Unable to measure catalog compact bytes.' : `Catalog compact size (${observed} B) exceeds catalog_max_bytes (${ba.catalog_max_bytes} B).` } : {}),
      });
    }
    if (ba.closure_max_bytes !== undefined) {
      const measured = typeof measureBudget === 'function'
        ? await measureBudget('closure')
        : { ok: false, bytes: null };
      const observed = measured?.ok === true ? measured.bytes : null;
      const passed = typeof observed === 'number' && observed <= ba.closure_max_bytes;
      record({
        kind: 'budget',
        name: 'budget:closure_max_bytes',
        metric: 'closure_max_bytes',
        max_bytes: ba.closure_max_bytes,
        observed_bytes: observed,
        ...(measured?.judgment_id ? { worst_judgment_id: measured.judgment_id } : {}),
        passed,
        ...(!passed ? { message: observed === null ? 'Unable to measure worst-case closure compact bytes.' : `Worst-case closure compact size (${observed} B${measured?.judgment_id ? ` on ${measured.judgment_id}` : ''}) exceeds closure_max_bytes (${ba.closure_max_bytes} B).` } : {}),
      });
    }
  }

  const passedCount = assertions.filter(a => a.passed).length;
  const failedCount = failures.length;
  return {
    format: 'kdna.test/1',
    status: failedCount === 0 ? 'passed' : 'failed',
    ...(failedCount > 0 ? { code: 'KDNA_TEST_FAILED' } : {}),
    suite: {
      ...(suite.name ? { name: suite.name } : {}),
      schema: suite.schema,
      file: suiteFile,
    },
    asset: {
      asset_id: observedAssetId,
      asset_version: observedVersion,
      artifact_digest: observedArtifactDigest,
      ir_digest: observedIrDigest,
    },
    summary: {
      total: assertions.length,
      passed: passedCount,
      failed: failedCount,
    },
    assertions,
    failures,
    duration_ms: Math.max(0, Date.now() - startMs),
    action_authorized: false,
  };
}

module.exports = {
  SUITE_SCHEMA,
  SUITE_SCHEMA_V1_1,
  SUPPORTED_SUITE_SCHEMAS,
  CONTENT_SCOPES,
  validateSafeRegex,
  validateTestSuite,
  buildJudgmentCorpusMap,
  buildScopedCorpus,
  runTestSuite,
};
