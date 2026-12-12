'use strict';
const { parseStrictSemver, compareSemver } = require('./activate.js');

const SUITE_SCHEMA = 'kdna.test-suite/1';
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
]);
const CLOSURE_ASSERTION_KEYS = new Set([
  'name',
  'select_ids',
  'must_include',
  'must_not_include',
  'relationship_types',
]);
const CONTENT_ASSERTION_KEYS = new Set([
  'judgment_id',
  'must_contain',
  'must_not_contain',
]);
const VALID_RELATION_TYPES = new Set(['support', 'qualify', 'conflict', 'complement']);
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = v => typeof v === 'string' && v.trim().length > 0;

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
  if (suite.schema !== undefined && suite.schema !== SUITE_SCHEMA) {
    diagnostics.push({ field: '/schema', reason: 'invalid_schema', expected: SUITE_SCHEMA, actual: suite.schema });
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
        if (!isNonEmptyString(ct.judgment_id)) {
          diagnostics.push({ field: `${base}/judgment_id`, reason: 'expected_non_empty_string' });
        }
        if (ct.must_contain !== undefined) {
          const mcChk = checkStringArray(ct.must_contain, `${base}/must_contain`, { allowEmpty: true });
          if (!mcChk.ok) diagnostics.push(mcChk.error);
        }
        if (ct.must_not_contain !== undefined) {
          const mncChk = checkStringArray(ct.must_not_contain, `${base}/must_not_contain`, { allowEmpty: true });
          if (!mncChk.ok) diagnostics.push(mncChk.error);
        }
        const hasCheck = (Array.isArray(ct.must_contain) && ct.must_contain.length > 0)
          || (Array.isArray(ct.must_not_contain) && ct.must_not_contain.length > 0);
        if (!hasCheck) {
          diagnostics.push({
            field: base,
            reason: 'empty_content_assertion',
            message: 'Content assertion must specify at least one of must_contain or must_not_contain.',
          });
        }
      }
    }
  }

  const hasAnyAssertion = suite.asset_id !== undefined
    || suite.min_version !== undefined
    || suite.artifact_digest !== undefined
    || suite.ir_digest !== undefined
    || (Array.isArray(suite.required_judgment_ids) && suite.required_judgment_ids.length > 0)
    || (Array.isArray(suite.closure_assertions) && suite.closure_assertions.length > 0)
    || (Array.isArray(suite.content_assertions) && suite.content_assertions.length > 0);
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

async function runTestSuite({ suite, suiteFile, view, runExactSelection }) {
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
    const { judgmentsById, corpusByJudgment } = buildJudgmentCorpusMap(view);
    for (let i = 0; i < suite.content_assertions.length; i += 1) {
      const ct = suite.content_assertions[i];
      const label = `content:${ct.judgment_id}`;
      if (!judgmentsById.has(ct.judgment_id)) {
        record({
          kind: 'content',
          name: label,
          judgment_id: ct.judgment_id,
          passed: false,
          code: 'KDNA_JUDGMENT_ID_UNKNOWN',
          message: `Judgment "${ct.judgment_id}" was not found in the admitted asset.`,
        });
        continue;
      }
      const text = corpusByJudgment.get(ct.judgment_id) ?? '';
      const missingSubstrings = (ct.must_contain ?? []).filter(needle => !text.includes(needle));
      const forbiddenSubstrings = (ct.must_not_contain ?? []).filter(needle => text.includes(needle));
      const passed = missingSubstrings.length === 0 && forbiddenSubstrings.length === 0;
      const problems = [];
      if (missingSubstrings.length) problems.push(`missing expected text: ${JSON.stringify(missingSubstrings)}`);
      if (forbiddenSubstrings.length) problems.push(`matched forbidden text: ${JSON.stringify(forbiddenSubstrings)}`);
      record({
        kind: 'content',
        name: label,
        judgment_id: ct.judgment_id,
        passed,
        ...(missingSubstrings.length ? { missing_substrings: missingSubstrings } : {}),
        ...(forbiddenSubstrings.length ? { forbidden_substrings: forbiddenSubstrings } : {}),
        ...(!passed ? { message: `Content assertion on "${ct.judgment_id}" failed: ${problems.join('; ')}.` } : {}),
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
  validateTestSuite,
  buildJudgmentCorpusMap,
  runTestSuite,
};
