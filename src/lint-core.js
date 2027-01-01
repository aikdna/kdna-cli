'use strict';
/*
 * Pure-JS, zero-Node-fs semantic lint, closure cascade attribution, verbatim
 * quote verification, SPDX NoDerivatives license gating, and deterministic
 * staleness span scanning for KDNA 0.6.0 assets and kdna.draft/1 inputs.
 *
 * Exported publicly as `@aikdna/kdna-cli/lint-core` and safe to bundle for
 * browser / WebKit / worker targets with zero `node:*` built-in imports.
 */
const {
  FORMAT: DRAFT_FORMAT,
  QUALITY_CONTRACT,
  compileDraft,
  computeAdvisories,
  weightedFocusUnits,
  countEnglishWords,
  detectFocusLanguage,
  evaluateFocusLength,
  FOCUS_WEIGHTED_UNIT_LIMIT,
} = require('./draft.js');

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = v => typeof v === 'string' && v.trim() !== '';
const utf8Encoder = new TextEncoder();
const utf8Bytes = str => utf8Encoder.encode(String(str)).length;

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

// ---- System-integrity graph checks (5 canonical checks on IR or Payload) ------------

function normalizedRelations(source) {
  const rows = Array.isArray(source?.relationships)
    ? source.relationships
    : (source?.nodes ?? []).filter(node => node.role === 'relationship').map(node => node.value ?? {});
  const relations = [];
  for (const row of rows) {
    const value = isObj(row) && isObj(row.value) && !row.kind ? row.value : row;
    const kind = value?.kind?.term ?? value?.kind;
    if (!['support', 'qualify', 'conflict', 'complement'].includes(kind)) continue;
    const participants = (value.participants ?? [])
      .map(participant => ({
        role: participant?.role?.term ?? participant?.role ?? null,
        ref: typeof participant?.judgment_ref === 'string' ? participant.judgment_ref : null,
      }))
      .filter(participant => participant.ref !== null);
    relations.push({ id: typeof value.id === 'string' ? value.id : null, kind, participants });
  }
  return relations;
}

// Downstream propagation edges (upstream -> dependent downstream):
// if `from` changes or is withdrawn, `to` is affected.
function dependencyEdges(relations) {
  const edges = [];
  for (const relation of relations) {
    if (relation.kind === 'support' || relation.kind === 'qualify') {
      const source = relation.participants.find(participant => participant.role === 'supporter' || participant.role === 'qualifier');
      const target = relation.participants.find(participant => participant.role === 'claim' || participant.role === 'qualified');
      if (source && target) edges.push({ from: source.ref, to: target.ref, role: target.role, relation_id: relation.id, kind: relation.kind });
      continue;
    }
    if (relation.kind === 'conflict' && relation.participants.length === 2) {
      const [a, b] = relation.participants;
      edges.push({ from: a.ref, to: b.ref, role: b.role, relation_id: relation.id, kind: 'conflict' });
      edges.push({ from: b.ref, to: a.ref, role: a.role, relation_id: relation.id, kind: 'conflict' });
    }
  }
  return edges;
}

function extractJudgmentsFromIrOrPayload(source) {
  if (Array.isArray(source?.nodes)) {
    return source.nodes.filter(n => n?.role === 'judgment' && isObj(n.value)).map(n => n.value);
  }
  if (Array.isArray(source?.judgments)) {
    return source.judgments.filter(isObj);
  }
  return [];
}

function extractSharedDeclarationsFromIrOrPayload(source) {
  if (Array.isArray(source?.nodes)) {
    return source.nodes.filter(n => n?.role === 'shared_declaration' && isObj(n.value)).map(n => n.value);
  }
  if (Array.isArray(source?.shared_declarations)) {
    return source.shared_declarations.filter(isObj);
  }
  return [];
}

function lifecycleStatuses(source) {
  const statuses = new Map();
  for (const j of extractJudgmentsFromIrOrPayload(source)) {
    if (typeof j?.id !== 'string') continue;
    const status = typeof j.lifecycle === 'string' ? j.lifecycle : j.lifecycle?.status;
    statuses.set(j.id, typeof status === 'string' ? status : null);
  }
  return statuses;
}

const systemWarning = (code, message, detail) => ({
  code,
  severity: 'warning',
  stage: 'system',
  subject: null,
  field: null,
  message,
  detail,
});

const pairKey = (a, b) => (a < b ? a + '\u0000' + b : b + '\u0000' + a);

function edgesWithin(cycle, adjacency) {
  const edges = [];
  for (let i = 0; i < cycle.length; i++) {
    const from = cycle[i], to = cycle[(i + 1) % cycle.length];
    for (const edge of adjacency.get(from) ?? []) if (edge.to === to) edges.push(edge);
  }
  return edges;
}

function supportCycleWarnings(relations) {
  const adjacency = new Map();
  for (const edge of dependencyEdges(relations.filter(relation => relation.kind === 'support'))) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge);
  }
  const warnings = [], reported = new Set(), state = new Map();
  const stack = [];
  const visit = id => {
    state.set(id, 1); stack.push(id);
    for (const edge of adjacency.get(id) ?? []) {
      if (state.get(edge.to) === 1) {
        const cycle = stack.slice(stack.indexOf(edge.to));
        const pivot = cycle.indexOf([...cycle].sort()[0]);
        const rotated = [...cycle.slice(pivot), ...cycle.slice(0, pivot)];
        const key = rotated.join('\u0000');
        if (!reported.has(key)) {
          reported.add(key);
          warnings.push(systemWarning('KDNA_SYSTEM_SUPPORT_CYCLE',
            'Support relations form a cycle; no judgment in it can rest on the others.',
            {
              judgment_ids: rotated,
              relation_ids: [...new Set(edgesWithin(rotated, adjacency).map(e => e.relation_id))].filter(Boolean).sort(),
            }));
        }
      } else if (state.get(edge.to) !== 2) visit(edge.to);
    }
    state.set(id, 2); stack.pop();
  };
  for (const id of [...adjacency.keys()].sort()) if (!state.has(id)) visit(id);
  return warnings;
}

function supportConflictPairWarnings(relations) {
  const supports = new Map(), conflicts = new Map();
  for (const relation of relations) {
    if (relation.participants.length !== 2) continue;
    const key = pairKey(relation.participants[0].ref, relation.participants[1].ref);
    if (relation.kind === 'support') (supports.get(key) ?? supports.set(key, []).get(key)).push(relation.id);
    if (relation.kind === 'conflict') (conflicts.get(key) ?? conflicts.set(key, []).get(key)).push(relation.id);
  }
  const warnings = [];
  for (const key of [...supports.keys()].sort()) {
    if (!conflicts.has(key)) continue;
    warnings.push(systemWarning('KDNA_SYSTEM_SUPPORT_CONFLICT_PAIR',
      'One judgment pair is both supported and in conflict; the recorded standing of each is ambiguous.',
      {
        judgment_ids: key.split('\u0000').sort(),
        relation_ids: [...supports.get(key), ...conflicts.get(key)].filter(Boolean).sort(),
      }));
  }
  return warnings;
}

function withdrawnUpstreamWarnings(source, relations) {
  const statuses = lifecycleStatuses(source), grouped = new Map();
  for (const edge of dependencyEdges(relations.filter(relation => relation.kind === 'support' || relation.kind === 'qualify'))) {
    if (statuses.get(edge.from) !== 'withdrawn') continue;
    const downstream = statuses.get(edge.to);
    if (downstream !== null && downstream !== 'active') continue;
    const key = edge.from + '\u0000' + edge.to;
    if (!grouped.has(key)) grouped.set(key, { upstream: edge.from, downstream: edge.to, downstream_status: downstream ?? 'undeclared', relation_ids: new Set() });
    if (edge.relation_id) grouped.get(key).relation_ids.add(edge.relation_id);
  }
  return [...grouped.keys()].sort().map(key => {
    const entry = grouped.get(key);
    return systemWarning('KDNA_SYSTEM_WITHDRAWN_UPSTREAM',
      'A withdrawn judgment still carries an active downstream that depends on it.',
      {
        upstream_judgment_id: entry.upstream,
        downstream_judgment_id: entry.downstream,
        downstream_status: entry.downstream_status,
        relation_ids: [...entry.relation_ids].sort(),
      });
  });
}

function valueOrderWarnings(source) {
  const warnings = [];
  for (const declaration of extractSharedDeclarationsFromIrOrPayload(source)) {
    if (declaration?.kind !== 'value_order') continue;
    const entries = Array.isArray(declaration.value) ? declaration.value : [];
    const counts = new Map();
    for (const entry of entries) counts.set(entry, (counts.get(entry) ?? 0) + 1);
    const duplicated = [...counts].filter(([, count]) => count > 1).map(([entry]) => entry).sort();
    if (duplicated.length) warnings.push(systemWarning('KDNA_SYSTEM_VALUE_ORDER_DUPLICATE',
      'The ordered declaration repeats an entry, so the ranking is not a strict order.',
      { declaration_id: declaration.id, duplicated_entries: duplicated }));
    const scope = declaration.applies_to;
    if (scope?.kind === 'judgments' && Array.isArray(scope.judgment_refs)) {
      const scoped = new Set(scope.judgment_refs);
      if (entries.length < scoped.size) warnings.push(systemWarning('KDNA_SYSTEM_VALUE_ORDER_MISSING_ENTRIES',
        'The ordered declaration is scoped to more judgments than it ranks; scoped items may be missing from the order.',
        { declaration_id: declaration.id, scoped_judgment_count: scoped.size, entry_count: entries.length }));
    }
  }
  return warnings;
}

function resolveIrOrPayload(input) {
  if (!isObj(input)) return { judgments: [], relationships: [], shared_declarations: [] };
  if (input.format === DRAFT_FORMAT) {
    return compileDraft(input).payload;
  }
  if (Array.isArray(input.nodes)) return input;
  if (isObj(input.ir) && Array.isArray(input.ir.nodes)) return input.ir;
  if (isObj(input.payload)) return input.payload;
  return input;
}

function systemWarnings(input) {
  const source = resolveIrOrPayload(input);
  const relations = normalizedRelations(source);
  const warnings = [
    ...supportCycleWarnings(relations),
    ...supportConflictPairWarnings(relations),
    ...withdrawnUpstreamWarnings(source, relations),
    ...valueOrderWarnings(source),
  ];
  warnings.sort((a, b) => (
    a.code < b.code ? -1 : a.code > b.code ? 1 : JSON.stringify(a.detail) < JSON.stringify(b.detail) ? -1 : 1
  ));
  return { status: warnings.length ? 'warnings' : 'clean', warning_count: warnings.length, warnings };
}

const edgeKey = edge => JSON.stringify([edge.relation_id, edge.kind, edge.from, edge.to]);
function affectedByChange(originalPayload, editedPayload) {
  const before = new Map((originalPayload?.judgments ?? []).map(judgment => [judgment.id, canonicalJson(judgment)]));
  const after = new Map((editedPayload?.judgments ?? []).map(judgment => [judgment.id, canonicalJson(judgment)]));
  const changed = new Set();
  for (const [id, value] of after) if (!before.has(id) || before.get(id) !== value) changed.add(id);
  for (const id of before.keys()) if (!after.has(id)) changed.add(id);
  const producedEdges = dependencyEdges(normalizedRelations(editedPayload));
  const producedKeys = new Set(producedEdges.map(edgeKey));
  const grouped = new Map();
  for (const edge of [...producedEdges, ...dependencyEdges(normalizedRelations(originalPayload))]) {
    if (!changed.has(edge.from) || changed.has(edge.to) || edge.from === edge.to) continue;
    const state = producedKeys.has(edgeKey(edge)) ? 'in_produced_asset' : 'changed_by_this_revision';
    if (!grouped.has(edge.to)) grouped.set(edge.to, new Map());
    grouped.get(edge.to).set(edgeKey(edge), { relation_id: edge.relation_id, kind: edge.kind, role: edge.role, state });
  }
  return {
    changed_judgment_ids: [...changed].sort(),
    relation_kinds: ['support', 'qualify', 'conflict'],
    direct_downstream: [...grouped.keys()].sort().map(judgment_id => ({
      judgment_id,
      via: [...grouped.get(judgment_id).values()].sort((a, b) => (
        (a.relation_id ?? '') < (b.relation_id ?? '') ? -1
          : (a.relation_id ?? '') > (b.relation_id ?? '') ? 1
            : a.kind < b.kind ? -1 : 1
      )),
    })),
  };
}

// ---- Single-snapshot in-memory mandatory closure & BFS cascade attribution ----------

// Mandatory closure pull edges matching @aikdna/kdna-core r2-semantics.js:214,227-228:
// When judgment `from` is selected in `exact_selection`, it pulls `to` into closure:
// - `conflict`: undirected, `side_a <-> side_b`
// - `qualify`: selecting `qualified` pulls its `qualifier` (`qualified -> qualifier`)
// - `support`: selecting `claim` pulls its `supporter` (`claim -> supporter`)
// - `lifecycle.superseded_by`: selecting `j` pulls its local replacement (`j -> replacement`)
// (`complement` adds perspective without mandatory closure pull.)
function buildMandatoryPullGraph(judgments, relations) {
  const knownIds = new Set(judgments.map(j => j.id).filter(Boolean));
  const adj = new Map();
  for (const id of knownIds) adj.set(id, []);
  const pushEdge = (from, to, kind, relationId) => {
    if (!knownIds.has(from) || !knownIds.has(to) || from === to) return;
    adj.get(from).push({ from, to, kind, relation_id: relationId ?? null });
  };
  for (const rel of relations) {
    if (rel.kind === 'conflict' && rel.participants.length === 2) {
      const [a, b] = rel.participants;
      pushEdge(a.ref, b.ref, 'conflict', rel.id);
      pushEdge(b.ref, a.ref, 'conflict', rel.id);
    } else if (rel.kind === 'qualify' || rel.kind === 'support') {
      const puller = rel.participants.find(p => p.role === 'qualified' || p.role === 'claim');
      const pulled = rel.participants.find(p => p.role === 'qualifier' || p.role === 'supporter');
      if (puller && pulled) pushEdge(puller.ref, pulled.ref, rel.kind, rel.id);
    }
  }
  for (const j of judgments) {
    const sup = Array.isArray(j?.lifecycle?.superseded_by) ? j.lifecycle.superseded_by : [];
    for (const target of sup) {
      const tid = typeof target === 'string' ? target : target?.judgment_id;
      if (typeof tid === 'string') pushEdge(j.id, tid, 'lifecycle_replacement', null);
    }
  }
  for (const edges of adj.values()) {
    edges.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : (a.relation_id ?? '') < (b.relation_id ?? '') ? -1 : 1));
  }
  return adj;
}

function pruneForCompactEstimate(value) {
  if (Array.isArray(value)) {
    const items = value.map(pruneForCompactEstimate).filter(v => v !== undefined);
    return items.length ? items : undefined;
  }
  if (isObj(value)) {
    if (value.state === 'none' && value.value == null) return undefined;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const kept = pruneForCompactEstimate(v);
      if (kept !== undefined) out[k] = kept;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value === null ? undefined : value;
}

function slimRestrictionListForEstimate(list, ownerJudgmentId, assetCreatorId) {
  if (!Array.isArray(list)) return list;
  return list.map(entry => {
    if (!isObj(entry)) return entry;
    const copy = { ...entry };
    if (copy.applies_to && isObj(copy.applies_to)) {
      if (ownerJudgmentId === null && copy.applies_to.kind === 'asset' && Object.keys(copy.applies_to).length === 1) {
        delete copy.applies_to;
      } else if (
        ownerJudgmentId
        && copy.applies_to.kind === 'judgments'
        && Array.isArray(copy.applies_to.judgment_refs)
        && copy.applies_to.judgment_refs.length === 1
        && copy.applies_to.judgment_refs[0] === ownerJudgmentId
      ) {
        delete copy.applies_to;
      }
    }
    if (assetCreatorId && copy.declared_by === assetCreatorId) delete copy.declared_by;
    if (Array.isArray(copy.exception_refs) && copy.exception_refs.length === 0) delete copy.exception_refs;
    return copy;
  });
}

function estimateJudgmentCompactBytes(j, options = {}) {
  if (!isObj(j)) return 0;
  const assetCreatorId = options.assetCreatorId ?? null;
  const body = { ...j };
  delete body.result_contract;
  delete body.method_interpretation;
  delete body.id;
  delete body.focus;
  if (body.result?.value?.kind === 'text' && body.result.value.value === body.core_expression?.statement) {
    delete body.result;
  }
  if (Array.isArray(body.boundaries?.value)) {
    body.boundaries = { ...body.boundaries, value: slimRestrictionListForEstimate(body.boundaries.value, j.id ?? null, assetCreatorId) };
  }
  if (Array.isArray(body.exceptions?.value)) {
    body.exceptions = { ...body.exceptions, value: slimRestrictionListForEstimate(body.exceptions.value, j.id ?? null, assetCreatorId) };
  }
  const mapped = {
    id: j.id ?? null,
    focus: j.focus ?? null,
    body: pruneForCompactEstimate(body) ?? {},
  };
  return utf8Bytes(JSON.stringify(mapped));
}

function estimatePeerJudgmentCompactBytes(j, options = {}) {
  if (!isObj(j)) return 0;
  const assetCreatorId = options.assetCreatorId ?? null;
  const peerBody = {};
  if (j.core_expression !== undefined) {
    const ce = isObj(j.core_expression) ? { ...j.core_expression } : j.core_expression;
    if (isObj(ce)) {
      if (ce.kind === 'authored') delete ce.kind;
      if (Array.isArray(ce.qualification_refs) && ce.qualification_refs.length === 0) delete ce.qualification_refs;
    }
    peerBody.core_expression = ce;
  }
  if (j.scope !== undefined) peerBody.scope = j.scope;
  if (j.formation_rule !== undefined) peerBody.formation_rule = j.formation_rule;
  if (Array.isArray(j.boundaries?.value)) {
    peerBody.boundaries = { ...j.boundaries, value: slimRestrictionListForEstimate(j.boundaries.value, j.id ?? null, assetCreatorId) };
  }
  if (Array.isArray(j.exceptions?.value)) {
    peerBody.exceptions = { ...j.exceptions, value: slimRestrictionListForEstimate(j.exceptions.value, j.id ?? null, assetCreatorId) };
  }
  if (j.misuse !== undefined) peerBody.misuse = j.misuse;
  if (j.lifecycle !== undefined) peerBody.lifecycle = j.lifecycle;
  const mapped = {
    id: j.id ?? null,
    focus: j.focus ?? null,
    state: 'reduced',
    body: pruneForCompactEstimate(peerBody) ?? {},
  };
  return utf8Bytes(JSON.stringify(mapped)) + 95;
}

function extractClosureByteTables(source) {
  const isIr = Array.isArray(source?.nodes);
  const declNode = isIr ? source.nodes.find(n => n?.role === 'asset_declaration' && isObj(n.value))?.value : null;
  const assetCreatorId = declNode?.creator?.id ?? null;

  const reasonsById = new Map();
  const reasonsByJudgment = new Map();
  const rawReasons = isIr
    ? source.nodes.filter(n => n?.role === 'reason' && isObj(n.value)).map(n => n.value)
    : (Array.isArray(source?.reasons) ? source.reasons.filter(isObj) : []);
  for (const r of rawReasons) {
    const b = utf8Bytes(JSON.stringify(pruneForCompactEstimate(r) ?? r)) + 1;
    if (typeof r.id === 'string') reasonsById.set(r.id, b);
    if (typeof r.judgment_ref === 'string') {
      if (!reasonsByJudgment.has(r.judgment_ref)) reasonsByJudgment.set(r.judgment_ref, []);
      reasonsByJudgment.get(r.judgment_ref).push({ id: r.id ?? null, bytes: b });
    }
  }

  const conditionsById = new Map();
  const rawConditions = isIr
    ? source.nodes.filter(n => n?.role === 'condition' && isObj(n.value)).map(n => n.value)
    : (Array.isArray(source?.conditions) ? source.conditions.filter(isObj) : []);
  for (const c of rawConditions) {
    if (typeof c.id === 'string') {
      conditionsById.set(c.id, utf8Bytes(JSON.stringify(pruneForCompactEstimate(c) ?? c)) + 1);
    }
  }

  const rawRelations = Array.isArray(source?.relationships)
    ? source.relationships.map(r => (isObj(r) && isObj(r.value) && !r.kind ? r.value : r)).filter(isObj)
    : (isIr ? source.nodes.filter(n => n?.role === 'relationship' && isObj(n.value)).map(n => n.value) : []);
  const relationRecords = rawRelations.map(rel => ({
    kind: rel?.kind?.term ?? rel?.kind ?? null,
    participants: (rel?.participants ?? []).map(p => p?.judgment_ref).filter(id => typeof id === 'string' && id),
    bytes: utf8Bytes(JSON.stringify(pruneForCompactEstimate(rel) ?? rel)) + 1,
  }));

  const exampleCount = isIr
    ? source.nodes.filter(n => n?.role === 'example').length
    : (Array.isArray(source?.examples) ? source.examples.length : 0);

  const sourceUsesByJudgment = new Map();
  const rawSourceUses = isIr
    ? source.nodes.filter(n => n?.role === 'source_use' && isObj(n.value)).map(n => n.value)
    : (Array.isArray(source?.source_uses) ? source.source_uses.filter(isObj) : []);
  for (const su of rawSourceUses) {
    if (su?.target_kind === 'judgment' && typeof su.target_ref === 'string') {
      const prev = sourceUsesByJudgment.get(su.target_ref) ?? 0;
      sourceUsesByJudgment.set(su.target_ref, prev + utf8Bytes(JSON.stringify(pruneForCompactEstimate(su) ?? su)) + 1);
    }
  }

  return {
    assetCreatorId,
    reasonsById,
    reasonsByJudgment,
    conditionsById,
    relationRecords,
    exampleCount,
    sourceUsesByJudgment,
  };
}

function estimateGlobalCompactFloorBytes(source, tables = null) {
  const t = tables ?? extractClosureByteTables(source);
  // Realistic fixed compact envelope overhead:
  // precedence_notice (~280 B) + compact/view_contract/view/status/request_id/snapshot_id/
  // asset identity/trust/attested/loaded_judgment_ids/truncated/omitted_fields (~900 B).
  let sum = 1180;
  if (Array.isArray(source?.nodes)) {
    const assetBoundaries = [];
    const assetMisuse = [];
    const assetExceptions = [];
    for (const node of source.nodes) {
      if (node.role === 'asset_declaration') {
        const v = node.value ?? {};
        sum += utf8Bytes(JSON.stringify(pruneForCompactEstimate({
          title: v.title,
          summary: v.summary,
          languages: v.languages,
          declarations: v.declarations,
        }) ?? {}));
      } else if (node.role === 'shared_declaration' && isObj(node.value)) {
        if (node.value.kind === 'worldview') {
          sum += utf8Bytes(JSON.stringify({ id: node.value.id, kind: 'worldview', name: node.value.name, deferred: true })) + 1;
        } else {
          sum += utf8Bytes(JSON.stringify(pruneForCompactEstimate(node.value) ?? node.value)) + 1;
        }
      } else if (node.role === 'boundary' && node.owner?.kind === 'asset' && node.activation?.kind !== 'exception' && isObj(node.value)) {
        assetBoundaries.push(node.value);
      } else if (node.role === 'misuse' && node.owner?.kind === 'asset' && node.activation?.kind !== 'exception' && isObj(node.value)) {
        assetMisuse.push(node.value);
      } else if (node.role === 'exception' && node.owner?.kind === 'asset' && node.activation?.kind !== 'exception' && isObj(node.value)) {
        assetExceptions.push(node.value);
      }
    }
    if (assetBoundaries.length) {
      sum += utf8Bytes(JSON.stringify({ state: 'provided', value: slimRestrictionListForEstimate(assetBoundaries, null, t.assetCreatorId) })) + 16;
    }
    if (assetMisuse.length) {
      sum += utf8Bytes(JSON.stringify({ state: 'provided', value: assetMisuse })) + 12;
    }
    if (assetExceptions.length) {
      sum += utf8Bytes(JSON.stringify(slimRestrictionListForEstimate(assetExceptions, null, t.assetCreatorId))) + 16;
    }
  } else {
    const sds = (Array.isArray(source?.shared_declarations) ? source.shared_declarations : []).map(sd =>
      sd?.kind === 'worldview' ? { id: sd.id, kind: 'worldview', name: sd.name, deferred: true } : sd
    );
    sum += utf8Bytes(JSON.stringify(pruneForCompactEstimate({
      declarations: source?.declarations ?? null,
      shared_declarations: sds,
      exceptions: source?.exceptions ?? [],
      misuse: source?.misuse ?? [],
    }) ?? {}));
  }
  if (t.exampleCount > 0) {
    // deferred_summary envelope + per-example stub (~58 B per deferred example in exact_selection, capped at 64)
    sum += 100 + Math.min(64, t.exampleCount) * 58;
  }
  return sum;
}

function collectJudgmentConditionRefs(j) {
  const ids = new Set();
  const add = ref => {
    const id = typeof ref === 'string' ? ref : ref?.id;
    if (typeof id === 'string' && id) ids.add(id);
  };
  const excs = Array.isArray(j?.exceptions?.value) ? j.exceptions.value : (Array.isArray(j?.exceptions) ? j.exceptions : []);
  for (const e of excs) add(e?.when);
  for (const c of (Array.isArray(j?.formation_rule?.condition_refs) ? j.formation_rule.condition_refs : [])) add(c);
  for (const q of (Array.isArray(j?.core_expression?.qualification_refs) ? j.core_expression.qualification_refs : [])) {
    if (q?.kind === 'condition') add(q.id);
  }
  return ids;
}

function estimateSelectionClosureBytes({ selectedSet, closureIds, judgmentsById, compactBytesByJudgment, peerBytesByJudgment, globalFloor, tables }) {
  const closureSet = new Set(closureIds);
  let total = globalFloor;
  const seenReasonIds = new Set();
  const seenCondIds = new Set();

  for (const cid of closureIds) {
    const isSel = selectedSet.has(cid);
    const jBytes = isSel
      ? (compactBytesByJudgment.get(cid) ?? 0)
      : (peerBytesByJudgment?.get(cid) ?? compactBytesByJudgment.get(cid) ?? 0);
    total += jBytes + 1;
    const j = judgmentsById.get(cid);
    if (j) {
      for (const condId of collectJudgmentConditionRefs(j)) seenCondIds.add(condId);
    }
  }
  // Selected judgments include their own reasons and source_uses inline in compactReadResult.
  for (const sid of selectedSet) {
    const j = judgmentsById.get(sid);
    for (const ref of (Array.isArray(j?.reason_refs) ? j.reason_refs : [])) {
      if (!seenReasonIds.has(ref) && tables.reasonsById.has(ref)) {
        seenReasonIds.add(ref);
        total += tables.reasonsById.get(ref);
      }
    }
    for (const r of (tables.reasonsByJudgment.get(sid) ?? [])) {
      const rKey = r.id ?? `${sid}:${r.bytes}`;
      if (!seenReasonIds.has(rKey)) {
        seenReasonIds.add(rKey);
        total += r.bytes;
      }
    }
    total += tables.sourceUsesByJudgment.get(sid) ?? 0;
  }
  // Referenced conditions
  for (const condId of seenCondIds) {
    total += tables.conditionsById.get(condId) ?? 0;
  }
  // Kept relationships: any edge touching selectedSet, plus conflict/qualify inside closureSet
  for (const rel of tables.relationRecords) {
    if (rel.participants.some(id => selectedSet.has(id))) {
      total += rel.bytes;
    } else if ((rel.kind === 'conflict' || rel.kind === 'qualify') && rel.participants.length > 0 && rel.participants.every(id => closureSet.has(id))) {
      total += rel.bytes;
    }
  }
  return total;
}

function bfsClosureTree(rootId, adj) {
  const dist = new Map([[rootId, 0]]);
  const parentEdge = new Map();
  const children = new Map([[rootId, []]]);
  const order = [rootId];
  for (let idx = 0; idx < order.length; idx++) {
    const cur = order[idx];
    const d = dist.get(cur);
    for (const edge of adj.get(cur) ?? []) {
      if (dist.has(edge.to)) continue;
      dist.set(edge.to, d + 1);
      parentEdge.set(edge.to, edge);
      if (!children.has(cur)) children.set(cur, []);
      if (!children.has(edge.to)) children.set(edge.to, []);
      children.get(cur).push(edge.to);
      order.push(edge.to);
    }
  }
  // Compute BFS subtree sizes bottom-up to attribute cascade volume to bridge edges.
  const subtreeSize = new Map();
  for (let idx = order.length - 1; idx >= 0; idx--) {
    const node = order[idx];
    let count = 1;
    for (const child of children.get(node) ?? []) count += subtreeSize.get(child) ?? 1;
    subtreeSize.set(node, count);
  }
  const maxHops = order.reduce((m, id) => Math.max(m, dist.get(id) ?? 0), 0);
  const bridgeCandidates = [];
  for (const id of order) {
    if (id === rootId) continue;
    const edge = parentEdge.get(id);
    const hop = dist.get(id) ?? 1;
    const pulled = subtreeSize.get(id) ?? 1;
    const furtherPulled = pulled - 1;
    if (furtherPulled >= 1 || hop >= 2) {
      bridgeCandidates.push({
        relation_id: edge.relation_id,
        kind: edge.kind,
        from: edge.from,
        to: edge.to,
        hop,
        downstream_judgment_count: pulled,
        transitive_extra_count: furtherPulled,
      });
    }
  }
  bridgeCandidates.sort((a, b) => (
    b.transitive_extra_count - a.transitive_extra_count
    || a.hop - b.hop
    || b.downstream_judgment_count - a.downstream_judgment_count
    || (a.from < b.from ? -1 : 1)
  ));
  return { reached: order, dist, maxHops, bridgeCandidates };
}

function computeBfsReached(rootId, adj, excludedEdgeKey = null) {
  const visited = new Set([rootId]);
  const queue = [rootId];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    for (const edge of adj.get(cur) ?? []) {
      if (excludedEdgeKey !== null && edge._ablationKey === excludedEdgeKey) continue;
      if (!visited.has(edge.to)) {
        visited.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return queue;
}

function buildClosureFixHint({
  totalJudgments,
  relationsCount,
  cascadeWarnings,
  jointWarnings,
  topAmplifyingEdges,
  allowRead,
}) {
  if (totalJudgments >= 6 && relationsCount === 0) {
    return `Asset has ${totalJudgments} judgments and 0 relationships[] edges. Add top-level relationships[] entries (use "conflict" for genuine competing-priority brakes, "qualify" when one judgment narrows another, "support" for load-bearing premises, and "complement" for non-pulling cross-topic links) so exact_selection pulls paired brakes into mandatory closure.`;
  }
  if (cascadeWarnings.length === 0 && jointWarnings.length === 0) {
    return null;
  }
  const softAmplifiers = topAmplifyingEdges.filter(e => e.kind === 'qualify' || e.kind === 'support');
  const conflictAmplifiers = topAmplifyingEdges.filter(e => e.kind === 'conflict');
  const parts = [];
  if (softAmplifiers.length > 0) {
    if (allowRead) {
      const lead = softAmplifiers[0];
      const label = lead.relationship_id ? `${lead.kind} (${lead.relationship_id}) ${lead.from} -> ${lead.to}` : `${lead.kind} ${lead.from} -> ${lead.to}`;
      parts.push(`Top amplifying edge ${label} adds up to +${lead.added_judgments} judgment(s) (~${lead.added_bytes} B). Changing loose topical "qualify"/"support" edges to "complement" breaks transitive pull-in while preserving cross-topic visibility.`);
    } else {
      const lead = softAmplifiers[0];
      parts.push(`Top amplifying "${lead.kind}" edge adds up to +${lead.added_judgments} judgment(s) (~${lead.added_bytes} B). Changing loose topical "qualify"/"support" edges to "complement" breaks transitive pull-in while preserving cross-topic visibility.`);
    }
  } else if (conflictAmplifiers.length > 0) {
    parts.push('Amplification comes from "conflict" hubs or chains; keep genuine "conflict" pairs disjoint or split overcrowded hub judgments into narrower scoped issues.');
  } else {
    parts.push('Reduce mandatory closure fanout by converting loose topical "qualify"/"support" links to "complement" while preserving necessary brakes.');
  }
  parts.push('Never delete genuine "conflict" brakes just to shrink closure size.');
  if (!allowRead) {
    parts.push('Pass --allow-read to inspect exact judgment and relationship IDs.');
  }
  return parts.join(' ');
}

function analyzeClosureCascades(input, options = {}) {
  const allowRead = options.allowRead !== false;
  const source = resolveIrOrPayload(input);
  const judgments = extractJudgmentsFromIrOrPayload(source);
  const relations = normalizedRelations(source);
  const totalJudgments = judgments.length;
  const maxCatalogRatio = typeof options.maxCatalogRatio === 'number' ? options.maxCatalogRatio : 0.25;
  const minCascadeCount = Number.isInteger(options.minCascadeCount) ? options.minCascadeCount : 4;
  const hubFanoutThreshold = Number.isInteger(options.hubFanoutThreshold) ? options.hubFanoutThreshold : 4;
  const largeSingleClosureCount = Number.isInteger(options.largeSingleClosureCount) ? options.largeSingleClosureCount : 7;
  const largeSingleClosureBytes = Number.isInteger(options.largeSingleClosureBytes) ? options.largeSingleClosureBytes : 24576;

  const adj = buildMandatoryPullGraph(judgments, relations);
  // Tag every directed edge with a canonical relationship ablation key (grouping bidirectional conflict edges)
  const uniquePullEdges = new Map();
  for (const edges of adj.values()) {
    for (const edge of edges) {
      const canonEndpoints = edge.kind === 'conflict'
        ? (edge.from < edge.to ? `${edge.from}<->${edge.to}` : `${edge.to}<->${edge.from}`)
        : `${edge.from}->${edge.to}`;
      const abKey = `${edge.relation_id ?? ''}|${edge.kind}|${canonEndpoints}`;
      edge._ablationKey = abKey;
      if (!uniquePullEdges.has(abKey)) {
        uniquePullEdges.set(abKey, {
          abKey,
          relation_id: edge.relation_id ?? null,
          kind: edge.kind,
          from: edge.kind === 'conflict' && edge.from > edge.to ? edge.to : edge.from,
          to: edge.kind === 'conflict' && edge.from > edge.to ? edge.from : edge.to,
        });
      }
    }
  }

  const tables = extractClosureByteTables(source);
  const judgmentsById = new Map(judgments.map(j => [j.id, j]));
  const compactBytesByJudgment = new Map(
    judgments.map(j => [j.id, estimateJudgmentCompactBytes(j, { assetCreatorId: tables.assetCreatorId })]),
  );
  const peerBytesByJudgment = new Map(
    judgments.map(j => [j.id, estimatePeerJudgmentCompactBytes(j, { assetCreatorId: tables.assetCreatorId })]),
  );
  const globalFloor = estimateGlobalCompactFloorBytes(source, tables);

  // If compiled CanonicalIR is provided, compute exact raw IR closure node byte sums once.
  const hasIrClosures = Array.isArray(source?.nodes) && Array.isArray(source?.mandatory_closures);
  const nodeBytesById = new Map();
  const judgmentIdByNodeId = new Map();
  const irClosureByJudgment = new Map();
  if (hasIrClosures) {
    for (const node of source.nodes) {
      nodeBytesById.set(node.id, utf8Bytes(JSON.stringify(node)));
      if (node.role === 'judgment' && typeof node.value?.id === 'string') {
        judgmentIdByNodeId.set(node.id, node.value.id);
      }
    }
    for (const mc of source.mandatory_closures) {
      const jid = mc?.selection?.judgment_id;
      if (typeof jid === 'string') irClosureByJudgment.set(jid, mc.node_ids ?? []);
    }
  }

  const perJudgment = [];
  const internalPerJudgment = [];
  const cascadeWarnings = [];
  const culpritEdgeCounts = new Map();

  for (let idx = 0; idx < judgments.length; idx++) {
    const j = judgments[idx];
    const jid = j.id;
    const bfs = bfsClosureTree(jid, adj);
    const directFanout = new Set((adj.get(jid) ?? []).map(e => e.to)).size;
    let closureJudgmentIds = bfs.reached;
    let rawIrBytes = null;
    if (hasIrClosures && irClosureByJudgment.has(jid)) {
      const nodeIds = irClosureByJudgment.get(jid);
      rawIrBytes = nodeIds.reduce((acc, nid) => acc + (nodeBytesById.get(nid) ?? 0), 0);
      const irJudgments = nodeIds.map(nid => judgmentIdByNodeId.get(nid)).filter(Boolean);
      if (irJudgments.length > 0) closureJudgmentIds = irJudgments;
    }
    const estimatedFloorBytes = estimateSelectionClosureBytes({
      selectedSet: new Set([jid]),
      closureIds: closureJudgmentIds,
      judgmentsById,
      compactBytesByJudgment,
      peerBytesByJudgment,
      globalFloor,
      tables,
    });
    const count = closureJudgmentIds.length;
    const ratio = totalJudgments > 0 ? Number((count / totalJudgments).toFixed(4)) : 0;
    const isRatioCascade = totalJudgments >= minCascadeCount
      && bfs.maxHops >= 2
      && count >= minCascadeCount
      && ratio > maxCatalogRatio;
    const isLargeSingleCascade = totalJudgments >= largeSingleClosureCount
      && bfs.maxHops >= 2
      && (count >= largeSingleClosureCount || estimatedFloorBytes >= largeSingleClosureBytes);
    const isCascade = isRatioCascade || isLargeSingleCascade;
    const isHubFanout = !isCascade && totalJudgments >= (hubFanoutThreshold + 1) && directFanout >= hubFanoutThreshold;
    const isOversizedSingle = !isCascade && !isHubFanout && totalJudgments >= largeSingleClosureCount && (count >= largeSingleClosureCount || estimatedFloorBytes >= largeSingleClosureBytes);

    const topCulprits = isCascade
      ? bfs.bridgeCandidates.filter(c => c.transitive_extra_count >= 1).slice(0, 3)
      : [];

    for (const c of topCulprits) {
      const key = `${c.relation_id ?? ''}|${c.kind}|${c.from}->${c.to}`;
      const prev = culpritEdgeCounts.get(key) ?? {
        relation_id: c.relation_id,
        kind: c.kind,
        from: c.from,
        to: c.to,
        cascade_root_count: 0,
        max_downstream_judgment_count: 0,
      };
      prev.cascade_root_count += 1;
      prev.max_downstream_judgment_count = Math.max(prev.max_downstream_judgment_count, c.downstream_judgment_count);
      culpritEdgeCounts.set(key, prev);
    }

    internalPerJudgment.push({
      jid,
      closureSet: new Set(closureJudgmentIds),
      closureIds: closureJudgmentIds,
      count,
      estimatedFloorBytes,
      directFanout,
      maxHops: bfs.maxHops,
    });

    const redactCulprit = c => (allowRead ? c : {
      kind: c.kind,
      hop: c.hop,
      downstream_judgment_count: c.downstream_judgment_count,
      transitive_extra_count: c.transitive_extra_count,
      redacted: true,
    });

    const row = {
      ...(allowRead ? { judgment_id: jid } : { index: idx, redacted: true }),
      closure_judgment_count: count,
      direct_fanout: directFanout,
      catalog_ratio: ratio,
      max_brake_hops: bfs.maxHops,
      estimated_floor_bytes: estimatedFloorBytes,
      ...(rawIrBytes !== null ? { raw_ir_closure_bytes: rawIrBytes } : {}),
      ...(allowRead ? { closure_judgment_ids: closureJudgmentIds } : {}),
      ...(topCulprits.length ? { culprit_bridge_edges: topCulprits.map(redactCulprit) } : {}),
    };
    perJudgment.push(row);

    if (isCascade) {
      const lead = topCulprits[0];
      const leadDesc = allowRead && lead
        ? ` via ${lead.kind}${lead.relation_id ? ` (${lead.relation_id})` : ''} ${lead.from} -> ${lead.to} (hop ${lead.hop}, pulls ${lead.downstream_judgment_count} judgments)`
        : '';
      cascadeWarnings.push({
        code: 'KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE',
        ...(allowRead ? { judgment_id: jid } : { redacted: true }),
        closure_judgment_count: count,
        total_judgments: totalJudgments,
        catalog_ratio: ratio,
        max_brake_hops: bfs.maxHops,
        estimated_floor_bytes: estimatedFloorBytes,
        culprit_bridge_edges: topCulprits.map(redactCulprit),
        message: allowRead
          ? `Selecting "${jid}" pulls ${count}/${totalJudgments} judgments (${Math.round(ratio * 100)}%, ${bfs.maxHops} mandatory hops, ~${estimatedFloorBytes} B compact floor)${leadDesc}. Use "complement" for non-brake cross-topic links or keep "conflict" pairs disjoint.`
          : `Transitive closure cascade detected: one judgment pulls ${count}/${totalJudgments} judgments (${Math.round(ratio * 100)}%, ${bfs.maxHops} mandatory hops, ~${estimatedFloorBytes} B compact floor); pass --allow-read for detailed judgment and edge IDs.`,
      });
    } else if (isHubFanout || isOversizedSingle) {
      cascadeWarnings.push({
        code: 'KDNA_LINT_CLOSURE_HUB_FANOUT',
        ...(allowRead ? { judgment_id: jid } : { redacted: true }),
        direct_fanout: directFanout,
        closure_judgment_count: count,
        total_judgments: totalJudgments,
        catalog_ratio: ratio,
        max_brake_hops: bfs.maxHops,
        estimated_floor_bytes: estimatedFloorBytes,
        message: allowRead
          ? `Selecting "${jid}" triggers a ${isHubFanout ? `1-hop star-hub fanout (direct fanout ${directFanout})` : 'large single-ID closure'} pulling ${count}/${totalJudgments} judgments (${Math.round(ratio * 100)}%, ~${estimatedFloorBytes} B compact floor). Convert non-brake topical "qualify"/"support" edges to "complement" while preserving genuine "conflict" brakes.`
          : `Single-ID closure fanout warning: one judgment pulls ${count}/${totalJudgments} judgments (direct fanout ${directFanout}, ~${estimatedFloorBytes} B compact floor); pass --allow-read for detailed judgment and edge IDs.`,
      });
    }
  }

  // Worst-case 2-ID and 3-ID joint selection blast radius
  let best2 = null;
  let best3 = null;
  if (internalPerJudgment.length >= 2) {
    const candidatePool = internalPerJudgment.length <= 60
      ? internalPerJudgment
      : [...internalPerJudgment].sort((a, b) => b.count - a.count || b.estimatedFloorBytes - a.estimatedFloorBytes).slice(0, 32);
    const pairResults = [];
    for (let i = 0; i < candidatePool.length; i++) {
      for (let k = i + 1; k < candidatePool.length; k++) {
        const a = candidatePool[i], b = candidatePool[k];
        const union = new Set(a.closureSet);
        for (const id of b.closureSet) union.add(id);
        const unionIds = [...union];
        const unionCount = unionIds.length;
        const estBytes = estimateSelectionClosureBytes({
          selectedSet: new Set([a.jid, b.jid]),
          closureIds: unionIds,
          judgmentsById,
          compactBytesByJudgment,
          peerBytesByJudgment,
          globalFloor,
          tables,
        });
        const entry = {
          selected: [a.jid, b.jid].sort(),
          union,
          count: unionCount,
          ratio: totalJudgments > 0 ? Number((unionCount / totalJudgments).toFixed(4)) : 0,
          bytes: estBytes,
        };
        if (!best2 || entry.count > best2.count || (entry.count === best2.count && entry.bytes > best2.bytes)) {
          best2 = entry;
        }
        pairResults.push(entry);
      }
    }
    if (internalPerJudgment.length >= 3) {
      pairResults.sort((a, b) => b.count - a.count || b.bytes - a.bytes);
      const topPairs = pairResults.slice(0, 20);
      for (const pair of topPairs) {
        const pairSel = new Set(pair.selected);
        for (const c of candidatePool) {
          if (pairSel.has(c.jid)) continue;
          const union = new Set(pair.union);
          for (const id of c.closureSet) union.add(id);
          const unionIds = [...union];
          const unionCount = unionIds.length;
          const estBytes = estimateSelectionClosureBytes({
            selectedSet: new Set([...pair.selected, c.jid]),
            closureIds: unionIds,
            judgmentsById,
            compactBytesByJudgment,
            peerBytesByJudgment,
            globalFloor,
            tables,
          });
          const entry = {
            selected: [...pair.selected, c.jid].sort(),
            count: unionCount,
            ratio: totalJudgments > 0 ? Number((unionCount / totalJudgments).toFixed(4)) : 0,
            bytes: estBytes,
          };
          if (!best3 || entry.count > best3.count || (entry.count === best3.count && entry.bytes > best3.bytes)) {
            best3 = entry;
          }
        }
      }
    }
  }

  const jointWarnings = [];
  if (best2 && totalJudgments >= 6 && ((best2.count >= 6 && best2.ratio > 0.45) || best2.bytes >= 32768)) {
    jointWarnings.push({
      code: 'KDNA_LINT_JOINT_CLOSURE_BLAST_RADIUS',
      selection_size: 2,
      ...(allowRead ? { selected_ids: best2.selected } : { redacted: true }),
      closure_judgment_count: best2.count,
      total_judgments: totalJudgments,
      catalog_ratio: best2.ratio,
      estimated_floor_bytes: best2.bytes,
      message: allowRead
        ? `Joint 2-ID selection [${best2.selected.join(', ')}] pulls ${best2.count}/${totalJudgments} judgments (${Math.round(best2.ratio * 100)}%, ~${best2.bytes} B compact floor).`
        : `Joint 2-ID selection blast radius pulls ${best2.count}/${totalJudgments} judgments (${Math.round(best2.ratio * 100)}%, ~${best2.bytes} B compact floor); pass --allow-read to inspect IDs.`,
    });
  }
  if (best3 && totalJudgments >= 8 && ((best3.count >= 9 && best3.ratio > 0.55) || best3.bytes >= 44000)) {
    jointWarnings.push({
      code: 'KDNA_LINT_JOINT_CLOSURE_BLAST_RADIUS',
      selection_size: 3,
      ...(allowRead ? { selected_ids: best3.selected } : { redacted: true }),
      closure_judgment_count: best3.count,
      total_judgments: totalJudgments,
      catalog_ratio: best3.ratio,
      estimated_floor_bytes: best3.bytes,
      message: allowRead
        ? `Joint 3-ID selection [${best3.selected.join(', ')}] pulls ${best3.count}/${totalJudgments} judgments (${Math.round(best3.ratio * 100)}%, ~${best3.bytes} B compact floor).`
        : `Joint 3-ID selection blast radius pulls ${best3.count}/${totalJudgments} judgments (${Math.round(best3.ratio * 100)}%, ~${best3.bytes} B compact floor); pass --allow-read to inspect IDs.`,
    });
  }

  // Exact marginal ablation for top_amplifying_edges (Top-3)
  const rawAmplifiers = [];
  if (uniquePullEdges.size > 0 && internalPerJudgment.length > 0) {
    const baseByRoot = new Map(internalPerJudgment.map(r => [r.jid, r]));
    for (const edge of uniquePullEdges.values()) {
      let totalAddedJudgments = 0;
      let maxAddedJudgments = 0;
      let totalAddedBytes = 0;
      let maxAddedBytes = 0;
      for (const j of judgments) {
        const base = baseByRoot.get(j.id);
        const ablatedIds = computeBfsReached(j.id, adj, edge.abKey);
        const deltaJ = Math.max(0, base.count - ablatedIds.length);
        if (deltaJ === 0) continue;
        const ablatedSet = new Set(ablatedIds);
        let deltaB = 0;
        for (const cid of base.closureIds) {
          if (!ablatedSet.has(cid)) deltaB += (peerBytesByJudgment.get(cid) ?? compactBytesByJudgment.get(cid) ?? 0) + 1;
        }
        totalAddedJudgments += deltaJ;
        totalAddedBytes += deltaB;
        if (deltaJ > maxAddedJudgments || (deltaJ === maxAddedJudgments && deltaB > maxAddedBytes)) {
          maxAddedJudgments = deltaJ;
          maxAddedBytes = deltaB;
        }
      }
      if (totalAddedJudgments > 0) {
        rawAmplifiers.push({
          relationship_id: edge.relation_id,
          kind: edge.kind,
          from: edge.from,
          to: edge.to,
          added_judgments: maxAddedJudgments,
          added_bytes: maxAddedBytes,
          _totalAddedJudgments: totalAddedJudgments,
          _totalAddedBytes: totalAddedBytes,
        });
      }
    }
    rawAmplifiers.sort((a, b) => (
      b._totalAddedJudgments - a._totalAddedJudgments
      || b.added_judgments - a.added_judgments
      || b._totalAddedBytes - a._totalAddedBytes
      || b.added_bytes - a.added_bytes
      || (a.from < b.from ? -1 : a.from > b.from ? 1 : (a.to < b.to ? -1 : 1))
    ));
  }
  const topAmplifyingEdges = rawAmplifiers.slice(0, 3).map(e => ({
    relationship_id: allowRead ? e.relationship_id : null,
    kind: e.kind,
    from: allowRead ? e.from : null,
    to: allowRead ? e.to : null,
    added_judgments: e.added_judgments,
    added_bytes: e.added_bytes,
    ...(allowRead ? {} : { redacted: true }),
  }));

  const maxClosureCount = perJudgment.reduce((m, r) => Math.max(m, r.closure_judgment_count), 0);
  const maxFloorBytes = perJudgment.reduce((m, r) => Math.max(m, r.estimated_floor_bytes), 0);
  const maxBrakeHops = perJudgment.reduce((m, r) => Math.max(m, r.max_brake_hops), 0);
  const topBridgeEdges = [...culpritEdgeCounts.values()]
    .sort((a, b) => (
      b.cascade_root_count - a.cascade_root_count
      || b.max_downstream_judgment_count - a.max_downstream_judgment_count
      || (a.from < b.from ? -1 : 1)
    ))
    .map(e => (allowRead ? e : {
      kind: e.kind,
      cascade_root_count: e.cascade_root_count,
      max_downstream_judgment_count: e.max_downstream_judgment_count,
      redacted: true,
    }));

  const fixHint = buildClosureFixHint({
    totalJudgments,
    relationsCount: relations.length,
    cascadeWarnings,
    jointWarnings,
    topAmplifyingEdges: rawAmplifiers.slice(0, 3),
    allowRead,
  });

  const jointBlastRadius = {
    two_id: best2 ? {
      ...(allowRead ? { selected_ids: best2.selected } : { redacted: true }),
      closure_judgment_count: best2.count,
      catalog_ratio: best2.ratio,
      estimated_floor_bytes: best2.bytes,
    } : null,
    three_id: best3 ? {
      ...(allowRead ? { selected_ids: best3.selected } : { redacted: true }),
      closure_judgment_count: best3.count,
      catalog_ratio: best3.ratio,
      estimated_floor_bytes: best3.bytes,
    } : null,
  };

  return {
    status: cascadeWarnings.length > 0 ? 'cascade_detected' : 'clean',
    total_judgments: totalJudgments,
    max_closure_judgment_count: maxClosureCount,
    max_catalog_ratio: totalJudgments > 0 ? Number((maxClosureCount / totalJudgments).toFixed(4)) : 0,
    max_brake_hops: maxBrakeHops,
    max_estimated_floor_bytes: maxFloorBytes,
    joint_blast_radius: jointBlastRadius,
    joint_warnings: jointWarnings,
    top_amplifying_edges: topAmplifyingEdges,
    fix_hint: fixHint,
    top_culprit_bridge_edges: topBridgeEdges,
    cascade_warnings: cascadeWarnings,
    per_judgment: perJudgment,
  };
}

// ---- F1 Tier B Advisories & Offline Catalog Preview: Dual-Metric Budget,
//      Defensive Disclaimer Echo, and Deterministic Routing Diagnostics --------------

const CATALOG_WHEN_MAX_UNITS_TIER_B = Number.isInteger(QUALITY_CONTRACT?.catalog_routing?.when_max_weighted_units)
  ? QUALITY_CONTRACT.catalog_routing.when_max_weighted_units
  : 12;
const CATALOG_WHEN_CJK_WEIGHT = (
  typeof QUALITY_CONTRACT?.catalog_routing?.when_cjk_char_weight === 'number' &&
  Number.isFinite(QUALITY_CONTRACT.catalog_routing.when_cjk_char_weight) &&
  QUALITY_CONTRACT.catalog_routing.when_cjk_char_weight > 0
)
  ? QUALITY_CONTRACT.catalog_routing.when_cjk_char_weight
  : 0.5;
const WHEN_TRUNCATED_TRIGGER_WARN = QUALITY_CONTRACT?.catalog_routing?.when_truncated_trigger_warn !== false;
const WHEN_DUPLICATE_PREFIX_MIN_UNITS = Number.isInteger(QUALITY_CONTRACT?.catalog_routing?.when_duplicate_prefix_min_units)
  ? QUALITY_CONTRACT.catalog_routing.when_duplicate_prefix_min_units
  : 6;

const WORD_SEGMENTER_ZH = typeof Intl === 'object' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'word' })
  : null;

const WORD_SEGMENTER_EN = typeof Intl === 'object' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('en', { granularity: 'word' })
  : null;

const GRAPHEME_SEGMENTER_EN = typeof Intl === 'object' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('en', { granularity: 'grapheme' })
  : null;

const WHEN_CUE_TRAILING_PUNCT = new Set(['；', '。', '！', '？', ';', ',', '.', '—', '–', '、', '，', ':', '!', '?', '-']);
const WHEN_CUE_OPEN_BRACKETS = new Set([...'“‘「『《（([']);
const WHEN_CUE_OPEN_TO_CLOSE = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['《', '》'], ['（', '）'], ['(', ')'], ['[', ']']]);
const WHEN_CUE_ASYM_CLOSE = new Set(WHEN_CUE_OPEN_TO_CLOSE.values());
const WHEN_CUE_DANGLING_ZH = new Set([...'的或与及并是在向对为']);
const WHEN_CUE_DANGLING_EN = new Set([
  'of', 'to', 'for', 'with', 'and', 'or', 'in', 'on', 'at', 'by', 'from', 'as',
  'a', 'an', 'the', 'into', 'onto', 'about', 'without', 'under', 'over',
  'between', 'through', 'across', 'that', 'which', 'when', 'while', 'if',
  'is', 'are', 'was', 'were', 'be', 'not', 'nor', 'but', 'so', 'than',
  'per', 'via', 'after', 'before', 'during', 'within', 'against',
  'whether', 'whose', 'who', 'whom', 'where', 'how', 'why', 'what',
  'your', 'their', 'our', 'its', 'my', 'his', 'her', 'this', 'these', 'those', 'such',
  'both', 'either', 'neither', 'can', 'could', 'will', 'would', 'shall', 'should',
  'may', 'might', 'must', 'do', 'does', 'did', 'has', 'have', 'had', 'been', 'being',
]);
const WHEN_CUE_CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function isAsciiAlnumChar(ch) {
  return Boolean(ch) && ((ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'));
}

function isWhitespaceCharSimple(ch) {
  return Boolean(ch) && (ch <= ' ' || /\s/u.test(ch));
}

function isWhenPunctOrWs(ch) {
  return WHEN_CUE_TRAILING_PUNCT.has(ch) || isWhitespaceCharSimple(ch);
}

function stripTrailingWhenCuePunctuation(str) {
  let end = str.length;
  while (end > 0 && isWhenPunctOrWs(str[end - 1])) {
    end -= 1;
  }
  return str.slice(0, end).trim();
}

function catalogWhenWeightedUnits(text) {
  const normalized = String(text || '').normalize('NFC');
  const graphemes = GRAPHEME_SEGMENTER_EN
    ? Array.from(GRAPHEME_SEGMENTER_EN.segment(normalized), s => s.segment)
    : [...normalized];
  let units = 0;
  let inAsciiWord = false;
  for (let i = 0; i < graphemes.length; i++) {
    const g = graphemes[i];
    if (!/[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Control}\p{Punctuation}\p{Symbol}]/u.test(g)) {
      if (inAsciiWord && (g === '.' || g === '_' || g === '-' || g === "'" || g === '’')) {
        const next = graphemes[i + 1];
        if (!next || !/^[A-Za-z0-9]$/.test(next)) inAsciiWord = false;
      } else {
        inAsciiWord = false;
      }
      continue;
    }
    const stripped = g.replace(/[\p{Default_Ignorable_Code_Point}\p{Mark}]/gu, '');
    if (/^[A-Za-z0-9]+$/.test(stripped)) {
      if (!inAsciiWord) {
        units += 1;
        inAsciiWord = true;
      }
      continue;
    }
    if (WHEN_CUE_CJK_RE.test(stripped)) {
      inAsciiWord = false;
      units += CATALOG_WHEN_CJK_WEIGHT;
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

function tokenizeWhenCue(text, isCjk) {
  const segmenter = isCjk ? WORD_SEGMENTER_ZH : WORD_SEGMENTER_EN;
  const raw = segmenter
    ? [...segmenter.segment(text)].map(p => p.segment)
    : (text.match(/[A-Za-z0-9]+(?:[._\-'’][A-Za-z0-9]+)*|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|\s+|./gu) || []);
  const isWordStart = tok => tok.length > 0 && isAsciiAlnumChar(tok[0]) && !WHEN_CUE_CJK_RE.test(tok);
  const isWordEnd = tok => tok.length > 0 && isAsciiAlnumChar(tok[tok.length - 1]) && !WHEN_CUE_CJK_RE.test(tok);
  const merged = [];
  for (let i = 0; i < raw.length; i++) {
    const cur = raw[i];
    if (cur === '.' && i + 1 < raw.length && isWordStart(raw[i + 1])) {
      const prev = merged.length > 0 ? merged[merged.length - 1] : '';
      const prevLast = prev ? prev[prev.length - 1] : '';
      if (!prev || isWhitespaceCharSimple(prevLast) || WHEN_CUE_OPEN_BRACKETS.has(prevLast) || prevLast === '"' || prevLast === "'") {
        merged.push(cur + raw[i + 1]);
        i++;
        continue;
      }
    }
    if (
      merged.length > 0 &&
      (cur === '-' || cur === '_' || cur === '.' || cur === "'" || cur === '’') &&
      i + 1 < raw.length &&
      isWordEnd(merged[merged.length - 1]) &&
      isWordStart(raw[i + 1])
    ) {
      merged[merged.length - 1] += cur + raw[i + 1];
      i++;
      continue;
    }
    merged.push(cur);
  }
  return merged;
}

function countSingleAsciiQuotes(text) {
  const chars = [...text];
  let count = 0;
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "'") continue;
    const prev = chars[i - 1] || '';
    const next = chars[i + 1] || '';
    if (isAsciiAlnumChar(prev) && isAsciiAlnumChar(next)) continue;
    if (count % 2 === 0 && isAsciiAlnumChar(prev) && (!next || isWhitespaceCharSimple(next) || WHEN_CUE_TRAILING_PUNCT.has(next))) continue;
    count++;
  }
  return count;
}

function stripWhenCueTail(text, isCjk, maxUnits) {
  const base = stripTrailingWhenCuePunctuation(text);
  if (!base) return '';
  const tokens = tokenizeWhenCue(base, isCjk);
  const minFloor = isCjk ? Math.min(3, Math.max(1.5, maxUnits * 0.25)) : Math.min(3, Math.max(2, Math.floor(maxUnits * 0.25)));
  let end = tokens.length;
  let weight = catalogWhenWeightedUnits(base);
  while (end > 0) {
    const tok = tokens[end - 1];
    const current = tokens.slice(0, end).join('');
    let isPo = false;
    if (tok === '"') isPo = ([...current].filter(c => c === '"').length % 2) === 1;
    else if (tok === "'") isPo = (countSingleAsciiQuotes(current) % 2) === 1;
    else isPo = [...tok].every(ch => isWhenPunctOrWs(ch) || WHEN_CUE_OPEN_BRACKETS.has(ch));
    const isDw = !isPo && (
      (isCjk && WHEN_CUE_DANGLING_ZH.has(tok)) ||
      (/^[A-Za-z]+$/.test(tok) && WHEN_CUE_DANGLING_EN.has(tok.toLowerCase()))
    );
    if (!isPo && !isDw) break;
    const tw = isPo ? 0 : catalogWhenWeightedUnits(tok);
    if (isDw && weight - tw < minFloor) break;
    weight -= tw;
    end--;
  }
  return tokens.slice(0, end).join('').trim();
}

function balanceTruncatedWhenQuotes(text) {
  let out = text.trimEnd();
  while (out.length > 0) {
    const last = out[out.length - 1];
    if (WHEN_CUE_OPEN_BRACKETS.has(last)) { out = out.slice(0, -1).trimEnd(); continue; }
    if (last === '"' && ([...out].filter(c => c === '"').length % 2) === 1) { out = out.slice(0, -1).trimEnd(); continue; }
    if (last === "'" && (countSingleAsciiQuotes(out) % 2) === 1) { out = out.slice(0, -1).trimEnd(); continue; }
    break;
  }
  out = out.trim();
  const chars = [...out];
  const stack = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const prev = chars[i - 1] || '';
    const next = chars[i + 1] || '';
    if (WHEN_CUE_OPEN_TO_CLOSE.has(ch)) {
      stack.push(WHEN_CUE_OPEN_TO_CLOSE.get(ch));
    } else if (ch === '’') {
      if (isAsciiAlnumChar(prev) && isAsciiAlnumChar(next)) continue;
      const idx = stack.lastIndexOf('’');
      if (idx !== -1) stack.splice(idx, 1);
    } else if (WHEN_CUE_ASYM_CLOSE.has(ch)) {
      const idx = stack.lastIndexOf(ch);
      if (idx !== -1) stack.splice(idx, 1);
    } else if (ch === '"') {
      const idx = stack.lastIndexOf('"');
      if (idx !== -1) stack.splice(idx, 1);
      else stack.push('"');
    } else if (ch === "'") {
      if (isAsciiAlnumChar(prev) && isAsciiAlnumChar(next)) continue;
      const idx = stack.lastIndexOf("'");
      if (idx === -1 && isAsciiAlnumChar(prev) && (!next || isWhitespaceCharSimple(next) || WHEN_CUE_TRAILING_PUNCT.has(next))) continue;
      if (idx !== -1) stack.splice(idx, 1);
      else stack.push("'");
    }
  }
  while (stack.length > 0) out += stack.pop();
  return out;
}

function clipWhenCueForTierB(rawText, maxUnits = CATALOG_WHEN_MAX_UNITS_TIER_B, focus = null) {
  const clean = String(rawText || '').trim().replace(/\s+/gu, ' ');
  if (!clean) return '';
  if (typeof focus === 'string' && focus.trim() && clean === focus.trim().replace(/\s+/gu, ' ')) return '';
  const totalWeight = catalogWhenWeightedUnits(clean);
  if (totalWeight === 0) return '';
  if (totalWeight <= maxUnits) return clean;
  const isCjk = WHEN_CUE_CJK_RE.test(clean);
  const clauses = clean.split(/(?<=[；。！？;—–、，])|(?<=[.,:])(?=\s|$)/u);
  let out = '';
  for (const clause of clauses) {
    const candidate = stripTrailingWhenCuePunctuation(out + clause);
    if (catalogWhenWeightedUnits(candidate) <= maxUnits) out += clause;
    else break;
  }
  out = stripWhenCueTail(out, isCjk, maxUnits);
  if (out && catalogWhenWeightedUnits(out) >= Math.min(7, maxUnits * 0.45)) {
    return `${balanceTruncatedWhenQuotes(out)}…`;
  }
  const tokens = tokenizeWhenCue(clean, isCjk);
  const kept = [];
  let w = 0;
  const tokenBudget = isCjk ? Math.max(CATALOG_WHEN_CJK_WEIGHT, maxUnits - CATALOG_WHEN_CJK_WEIGHT) : Math.max(1, maxUnits - 1);
  for (const tok of tokens) {
    const tw = catalogWhenWeightedUnits(tok);
    if (w + tw > tokenBudget) {
      if (kept.some(t => catalogWhenWeightedUnits(t) > 0)) break;
      if (isCjk) {
        let partial = '';
        for (const ch of [...tok]) {
          const cw = catalogWhenWeightedUnits(ch);
          if (w + cw > tokenBudget) break;
          partial += ch;
          w += cw;
        }
        if (partial) kept.push(partial);
      } else {
        kept.push(tok);
      }
      break;
    }
    kept.push(tok);
    w += tw;
  }
  const acc = stripWhenCueTail(kept.join(''), isCjk, maxUnits);
  return acc ? `${balanceTruncatedWhenQuotes(acc)}…` : '';
}

function measureCatalogBudgetMetrics(input, options = {}) {
  const isDraft = isObj(input) && input.format === DRAFT_FORMAT;
  const source = resolveIrOrPayload(input);
  const judgments = isDraft
    ? (Array.isArray(input.judgments) ? input.judgments.filter(isObj) : [])
    : extractJudgmentsFromIrOrPayload(source);
  const assetDeclLanguages = Array.isArray(source?.nodes)
    ? (source.nodes.find(n => n?.role === 'asset_declaration')?.value?.languages ?? [])
    : [];
  const manifestLangs = isDraft
    ? [input.asset?.language]
    : (Array.isArray(input?.manifest?.languages) && input.manifest.languages.length > 0
        ? input.manifest.languages
        : (Array.isArray(assetDeclLanguages) ? assetDeclLanguages : []));
  const hasRoutingHints = isObj(options?.routingHints);
  const routingHints = hasRoutingHints ? options.routingHints : null;
  const maxWhenUnits = (Number.isInteger(options?.maxWhenUnits) && options.maxWhenUnits > 0)
    ? options.maxWhenUnits
    : CATALOG_WHEN_MAX_UNITS_TIER_B;

  const rows = [];
  let focusUnits = 0;
  let whenUnits = 0;
  let cjkChars = 0;
  let totalAlphaChars = 0;

  for (const j of judgments) {
    const jid = typeof j.id === 'string' ? j.id : '';
    const focus = typeof j.focus === 'string' ? j.focus.trim() : '';
    const rawScope = isDraft ? j.applies_when : j.scope?.statement;
    let when = '';
    if (hasRoutingHints) {
      const hintEntry = jid && Object.prototype.hasOwnProperty.call(routingHints, jid) ? routingHints[jid] : null;
      when = isObj(hintEntry) && typeof hintEntry.when === 'string' ? hintEntry.when : '';
    } else {
      when = clipWhenCueForTierB(rawScope, maxWhenUnits, focus);
    }
    const row = { judgment_id: jid, focus, ...(when ? { when } : {}) };
    rows.push(row);
    focusUnits += weightedFocusUnits(focus);
    whenUnits += weightedFocusUnits(when);
    const combined = `${focus} ${when}`;
    cjkChars += (combined.match(/[^\x00-\x7f]/gu) || []).length;
    totalAlphaChars += (combined.match(/[\p{L}\p{N}]/gu) || []).length;
  }

  const utf8_bytes = utf8Bytes(JSON.stringify(rows));
  const weighted_units = focusUnits + whenUnits;
  const langTagCjk = manifestLangs.some(l => typeof l === 'string' && /^(?:zh|ja|ko)\b/i.test(l.trim()));
  const ratioCjk = totalAlphaChars > 0 ? (cjkChars / totalAlphaChars) : 0;
  const language_profile = (langTagCjk || ratioCjk >= 0.25) ? 'zh' : 'en';
  const byte_threshold = language_profile === 'zh' ? 14336 : 8192;
  const unit_threshold = language_profile === 'zh' ? 1800 : 900;
  const exceeds = language_profile === 'zh'
    ? ((utf8_bytes > byte_threshold && weighted_units > unit_threshold) || utf8_bytes > 16384)
    : ((utf8_bytes > byte_threshold && weighted_units > unit_threshold) || utf8_bytes > 10240);

  return {
    judgment_count: rows.length,
    utf8_bytes,
    weighted_units,
    focus_units: focusUnits,
    when_units: whenUnits,
    language_profile,
    byte_threshold,
    unit_threshold,
    exceeds,
  };
}

const DEFENSIVE_DISCLAIMER_CANONICAL_PATTERNS = [
  { id: 'zh_depends_on_context', label: '视具体情况而定', re: /(?:视具体情况而定|具体情况具体分析|具体问题具体分析|视实际(?:情况|场景)而定|需结合实际情况|须结合实际情况|请以实际情况为准|不能一概而论)/gu },
  { id: 'zh_for_reference_only', label: '仅供参考', re: /(?:仅供参考|以上仅供参考|仅作参考|仅作为参考|不构成(?:任何)?(?:法律|医疗|投资|理财|专业)(?:建议|意见)|如有疑问请咨询专业人士|最终解释权)/gu },
  { id: 'en_depends_on_context', label: 'depends on specific context', re: /\b(?:depends on (?:the )?(?:specific )?(?:context|situation|circumstances)|on a case[- ]by[- ]case basis|subject to (?:specific )?(?:context|change)|results may vary)\b/giu },
  { id: 'en_for_reference_only', label: 'for reference only / not professional advice', re: /\b(?:for (?:reference|informational) purposes? only|for reference only|not (?:legal|medical|financial|investment) advice|consult a (?:qualified )?professional|without warranty|at your own risk|not a substitute for professional|always verify independently)\b/giu },
  { id: 'not_universal_law', label: 'not a universal law', re: /(?:并非普适(?:规律|法则|真理|定论)|并非放之四海而皆准|没有放之四海而皆准)|\b(?:not (?:a )?universal (?:law|rule|truth)|no one[- ]size[- ]fits[- ]all)\b/giu },
];

const DEFENSIVE_CLAUSE_CUE_RE = /(?:仅供参考|视具体情况|具体情况|结合实际|不构成.{0,6}(?:建议|意见)|免责|并非绝对|不能一概而论|请咨询专业|以实际为准|\b(?:for reference|for informational|depends on|case[- ]by[- ]case|not (?:legal|medical|financial)|consult a|without warranty|at your own risk|disclaimer|caveat|no guarantee|not a substitute|subject to change)\b)/iu;

const WHEN_TRIGGER_EN_EXTRA_EXCLUDE = new Set([
  'about', 'above', 'across', 'after', 'again', 'almost', 'alone', 'along', 'already', 'also', 'although',
  'always', 'among', 'another', 'around', 'asking', 'because', 'become', 'becomes', 'before', 'being',
  'below', 'beside', 'besides', 'beyond', 'doing', 'either', 'enough', 'especially', 'first', 'firsthand',
  'further', 'getting', 'given', 'going', 'having', 'hence', 'however', 'indeed', 'instead', 'itself',
  'jumping', 'just', 'large', 'later', 'likely', 'making', 'maybe', 'might', 'mostly', 'myself', 'neither',
  'never', 'nothing', 'often', 'other', 'others', 'otherwise', 'overall', 'people', 'perhaps', 'quite',
  'rather', 'really', 'several', 'should', 'simply', 'since', 'small', 'someone', 'something', 'sometimes',
  'still', 'taking', 'their', 'theirs', 'there', 'therefore', 'these', 'thing', 'things', 'think', 'those',
  'though', 'through', 'throughout', 'trying', 'under', 'unlike', 'usually', 'various', 'whether', 'which',
  'while', 'whole', 'whose', 'within', 'without', 'would', 'yourself',
]);

const WHEN_TRIGGER_ZH_BREAK_CHAR = new Set([
  ...'的了着过地得和与或及并而但且即则若如在于对把被将向从为给让使由以之时中内上下前后等也都就才又再还很更最太只仅已各每某该此其这那哪谁吗呢吧啊呀哦'
  + '却虽既便乃故因遂仍尚竟偏倒反亦纵宁岂何倘凡不没无非未别勿莫是有会能可要应须必敢愿想当正刚曾跟同替帮往朝到至起自离经按照据凭靠连除像似比所者们个种类些点件条次项份位',
]);

const WHEN_TRIGGER_ZH_PRODUCTIVE_PREFIX = new Set([
  ...'高低强弱硬软冷热全半多单双跨超反非伪重轻新旧长短大小严盲乱误越代',
]);

const WHEN_TRIGGER_ZH_PRODUCTIVE_SUFFIX = new Set([
  ...'感欲性化度率权法式型期层端面线点口区群人方员者体品款单案书信件',
]);

const WHEN_TRIGGER_ZH_POSSESSIVE_DE_STEM = new Set([
  ...'人我你他她它谁这那好坏大小多少',
]);

const WHEN_TRIGGER_ZH_STOPWORDS = new Set([
  '的时候', '情况下', '场景下', '前提下', '条件下', '基础上', '范围内',
  '时候', '情况', '场景', '条件', '方式', '方面', '程度', '问题',
  '以及', '或者', '还是', '如果', '要是', '假如', '但是', '可是', '不过', '然而',
  '并且', '而且', '同时', '此外', '另外', '因此', '所以', '虽然', '尽管', '无论', '不管',
  '需要', '应该', '应当', '必须', '可以', '可能', '能够', '愿意', '准备', '开始',
  '已经', '正在', '曾经', '仍然', '依然', '一直', '总是', '经常', '往往',
  '一般', '通常', '主要', '具体', '相关', '涉及', '包括', '包含', '属于', '作为',
  '进行', '开展', '实施', '执行', '处理', '操作', '使用', '采用', '出现', '发生',
  '处于', '面对', '针对', '关于', '对于', '通过', '基于', '根据', '按照', '用于',
  '其中', '其他', '其它', '一些', '某些', '任何', '所有', '全部', '各种', '不同', '相同',
  '自己', '对方', '别人', '他人', '人们', '大家', '某个', '某种', '这样', '那样',
  '你好', '您好', '名义', '以为', '认为', '觉得', '因为', '由于', '导致', '造成', '产生',
  '引起', '带来', '容易', '尚未', '直接', '遭遇', '遇到', '碰到',
]);

const WHEN_QUOTED_TERM_RE = /“([^”\n]{2,16})”|「([^」\n]{2,16})」|『([^』\n]{2,16})』|《([^》\n]{2,16})》|（([^）\n]{2,16})）|\(([^()\n]{2,16})\)/gu;

function computeWhenTruncation(rawScope, projectedWhen) {
  const cleanScope = String(rawScope || '').replace(/\s+/gu, ' ').trim();
  const cleanWhen = String(projectedWhen || '').replace(/\s+/gu, ' ').trim();
  if (!cleanScope || !cleanWhen) return { truncated: false, truncated_tail: '' };
  if (cleanScope === cleanWhen) return { truncated: false, truncated_tail: '' };
  const hasEllipsis = /(?:…|\.\.\.)$/u.test(cleanWhen);
  const stem = cleanWhen.replace(/(?:…|\.\.\.)$/u, '').trim();
  if (!stem) return { truncated: false, truncated_tail: '' };
  let matchEnd = 0;
  if (cleanScope.startsWith(stem)) {
    matchEnd = stem.length;
  } else {
    // Handle synthetic closing quotes/brackets appended by balanceTruncatedQuotes().
    const scopeChars = [...cleanScope];
    const stemChars = [...stem];
    let i = 0;
    while (i < scopeChars.length && i < stemChars.length && scopeChars[i] === stemChars[i]) i++;
    matchEnd = scopeChars.slice(0, i).join('').length;
  }
  const tail = cleanScope.slice(matchEnd).trim();
  const truncated = Boolean(tail) && (hasEllipsis || weightedFocusUnits(tail) > 0);
  return {
    truncated,
    truncated_tail: truncated ? tail : '',
  };
}

function extractDroppedTriggerTerms(truncatedTail, focus, projectedWhen, maxTerms = 6) {
  const tail = String(truncatedTail || '').normalize('NFC').trim();
  if (!tail) return [];
  const visibleLower = `${String(focus || '')} ${String(projectedWhen || '')}`.normalize('NFC').toLowerCase();
  const dropped = [];
  const seenLower = new Set();

  const addTerm = rawTerm => {
    if (dropped.length >= maxTerms) return;
    const term = String(rawTerm || '').trim();
    if (!term) return;
    const lower = term.toLowerCase();
    if (seenLower.has(lower)) return;
    if (visibleLower.includes(lower)) return;
    seenLower.add(lower);
    dropped.push(term);
  };

  // 1. Explicitly quoted / parenthetical terms inside truncated_tail (ZH & EN)
  WHEN_QUOTED_TERM_RE.lastIndex = 0;
  let qm;
  while ((qm = WHEN_QUOTED_TERM_RE.exec(tail)) !== null && dropped.length < maxTerms) {
    const inner = (qm[1] ?? qm[2] ?? qm[3] ?? qm[4] ?? qm[5] ?? qm[6] ?? '').trim();
    if (!inner || WHEN_TRIGGER_ZH_STOPWORDS.has(inner)) continue;
    const innerLower = inner.toLowerCase();
    if (EN_STOPWORDS.has(innerLower) || WHEN_TRIGGER_EN_EXTRA_EXCLUDE.has(innerLower)) continue;
    if (weightedFocusUnits(inner) >= 1) addTerm(inner);
  }

  // 2. High-signal EN/Latin words (>= 5 chars) and capitalized/hyphenated domain terms (>= 4 chars)
  const latinMatches = tail.match(/[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*/g) || [];
  for (const tok of latinMatches) {
    if (dropped.length >= maxTerms) break;
    const lower = tok.toLowerCase();
    if (EN_STOPWORDS.has(lower) || WHEN_TRIGGER_EN_EXTRA_EXCLUDE.has(lower)) continue;
    const isHyphenated = tok.includes('-') && tok.length >= 4;
    const isCapitalizedProper = /^[A-Z]/.test(tok) && tok.length >= 4;
    if (isHyphenated) {
      const parts = lower.split('-').filter(Boolean);
      if (parts.every(p => EN_STOPWORDS.has(p) || WHEN_TRIGGER_EN_EXTRA_EXCLUDE.has(p))) continue;
      addTerm(tok);
    } else if (isCapitalizedProper) {
      addTerm(tok);
    } else if (tok.length >= 5) {
      addTerm(lower);
    }
  }

  // 3. High-signal ZH/CJK 2-4 char content phrases via Intl.Segmenter('zh', { granularity: 'word' })
  // Segment FIRST with Intl.Segmenter (collecting isWordLike segments), THEN filter Chinese
  // stopwords and clause/function break chars so we never produce broken character-subtraction
  // fragments such as "你好却伤" from "为你好却伤人".
  if (dropped.length < maxTerms && /[\p{Script=Han}]/u.test(tail)) {
    const rawSegEntries = WORD_SEGMENTER_ZH
      ? [...WORD_SEGMENTER_ZH.segment(tail)].map(s => ({ segment: s.segment, isWordLike: s.isWordLike !== false }))
      : (tail.match(/[\p{Script=Han}]+|[^\p{Script=Han}]+/gu) || []).map(seg => ({
          segment: seg,
          isWordLike: /^[\p{Script=Han}]+$/u.test(seg),
        }));

    const flushRun = run => {
      if (run.length === 0 || dropped.length >= maxTerms) return;
      let buf = '';
      let bufTokens = [];
      const emitBuf = () => {
        if (!buf || dropped.length >= maxTerms) {
          buf = '';
          bufTokens = [];
          return;
        }
        const len = [...buf].length;
        if (len >= 2 && len <= 4 && !WHEN_TRIGGER_ZH_STOPWORDS.has(buf)) {
          const allConstituentsVisible = bufTokens.length > 0
            && bufTokens.every(t => [...t].length >= 2 && visibleLower.includes(t.toLowerCase()));
          if (!allConstituentsVisible) addTerm(buf);
        }
        buf = '';
        bufTokens = [];
      };

      for (let i = 0; i < run.length && dropped.length < maxTerms; i++) {
        const tok = run[i];
        const tokChars = [...tok];
        const tokLen = tokChars.length;
        if (tokLen > 4) {
          emitBuf();
          for (let j = 0; j + 2 <= tokChars.length && dropped.length < maxTerms; j += 4) {
            const chunk = tokChars.slice(j, j + 4).join('');
            if ([...chunk].length >= 2 && !WHEN_TRIGGER_ZH_STOPWORDS.has(chunk)) addTerm(chunk);
          }
          continue;
        }
        if (!buf) {
          if (tokLen >= 2) {
            buf = tok;
            bufTokens = [tok];
            continue;
          }
          // Single-char Han token: only form a clean 2-char lexical compound with an adjacent
          // 1-char content token (e.g. 伤+人 -> 伤人, 灰+度 -> 灰度) or attach a known productive
          // prefix to a 2-3 char content word (e.g. 高+风险 -> 高风险, 冷+暴力 -> 冷暴力).
          const nextTok = i + 1 < run.length ? run[i + 1] : null;
          const nextLen = nextTok ? [...nextTok].length : 0;
          if (nextLen === 1) {
            buf = tok + nextTok;
            bufTokens = [tok, nextTok];
            i += 1;
            continue;
          }
          if (nextLen >= 2 && nextLen <= 3 && WHEN_TRIGGER_ZH_PRODUCTIVE_PREFIX.has(tok)) {
            buf = tok + nextTok;
            bufTokens = [tok, nextTok];
            i += 1;
            continue;
          }
          continue;
        }

        const bufLen = [...buf].length;
        if (tokLen === 1) {
          if (bufLen + 1 <= 4 && WHEN_TRIGGER_ZH_PRODUCTIVE_SUFFIX.has(tok)) {
            buf += tok;
            bufTokens.push(tok);
            emitBuf();
          } else {
            emitBuf();
            i -= 1;
          }
          continue;
        }
        if (bufLen + tokLen > 4) {
          emitBuf();
        }
        buf += tok;
        bufTokens.push(tok);
      }
      emitBuf();
    };

    let currentRun = [];
    for (const entry of rawSegEntries) {
      if (!entry.isWordLike) {
        flushRun(currentRun);
        currentRun = [];
        continue;
      }
      const seg = entry.segment;
      if (!/^[\p{Script=Han}]+$/u.test(seg)) {
        flushRun(currentRun);
        currentRun = [];
        continue;
      }
      if (WHEN_TRIGGER_ZH_STOPWORDS.has(seg)) {
        flushRun(currentRun);
        currentRun = [];
        continue;
      }
      const segChars = [...seg];
      // Handle ICU 2-char possessive tokens ending in 的 (e.g. "人的" in "伤人的名义"):
      // retain content stem "人" so "伤"+"人" forms "伤人", then break on "的".
      if (segChars.length === 2 && segChars[1] === '的' && WHEN_TRIGGER_ZH_POSSESSIVE_DE_STEM.has(segChars[0])) {
        if (!WHEN_TRIGGER_ZH_BREAK_CHAR.has(segChars[0])) {
          currentRun.push(segChars[0]);
        }
        flushRun(currentRun);
        currentRun = [];
        continue;
      }
      if (segChars.length === 1 && WHEN_TRIGGER_ZH_BREAK_CHAR.has(segChars[0])) {
        flushRun(currentRun);
        currentRun = [];
        continue;
      }
      if (!WORD_SEGMENTER_ZH && segChars.length > 1) {
        // Fallback when Intl.Segmenter is unavailable: split raw Han chunks around pure particles
        const fallbackParticles = new Set([...'的了着过地得和与或及并而但却且即则若如在于把被向由之时']);
        let sub = '';
        for (const ch of segChars) {
          if (fallbackParticles.has(ch)) {
            if (sub) {
              if (!WHEN_TRIGGER_ZH_STOPWORDS.has(sub)) currentRun.push(sub);
              sub = '';
            }
            flushRun(currentRun);
            currentRun = [];
          } else {
            sub += ch;
          }
        }
        if (sub && !WHEN_TRIGGER_ZH_STOPWORDS.has(sub)) currentRun.push(sub);
        continue;
      }
      currentRun.push(seg);
    }
    flushRun(currentRun);
  }

  return dropped;
}

function extractWhenWeightedUnits(text) {
  const raw = String(text || '').normalize('NFC').replace(/(?:…|\.\.\.)$/u, '').trim();
  if (!raw) return { raw: '', units: [] };
  const segs = GRAPHEME_SEGMENTER_EN
    ? Array.from(GRAPHEME_SEGMENTER_EN.segment(raw), s => ({ segment: s.segment, index: s.index }))
    : (() => {
        const out = [];
        let idx = 0;
        for (const ch of raw) {
          out.push({ segment: ch, index: idx });
          idx += ch.length;
        }
        return out;
      })();
  const units = [];
  let asciiStart = -1;
  let asciiEnd = -1;
  let asciiBuf = '';
  const flushAscii = () => {
    if (!asciiBuf) return;
    units.push({ norm: asciiBuf.toLowerCase(), raw: asciiBuf, start: asciiStart, end: asciiEnd });
    asciiBuf = '';
    asciiStart = -1;
    asciiEnd = -1;
  };
  for (let i = 0; i < segs.length; i++) {
    const { segment: g, index } = segs[i];
    const gEnd = index + g.length;
    if (!/[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Control}\p{Punctuation}\p{Symbol}]/u.test(g)) {
      if (asciiBuf && (g === '.' || g === '_' || g === '-' || g === "'" || g === '’')) {
        const next = segs[i + 1]?.segment;
        if (next && /^[A-Za-z0-9]$/.test(next)) {
          asciiBuf += g;
          asciiEnd = gEnd;
          continue;
        }
      }
      flushAscii();
      continue;
    }
    const stripped = g.replace(/[\p{Default_Ignorable_Code_Point}\p{Mark}]/gu, '');
    if (/^[A-Za-z0-9]+$/.test(stripped)) {
      if (!asciiBuf) asciiStart = index;
      asciiBuf += g;
      asciiEnd = gEnd;
      continue;
    }
    if (/^[\p{Letter}\p{Number}]/u.test(stripped)) {
      flushAscii();
      units.push({ norm: stripped.toLowerCase(), raw: g, start: index, end: gEnd });
      continue;
    }
    flushAscii();
  }
  flushAscii();
  return { raw, units };
}

function evaluateWhenRoutingDiagnostics(items, options = {}) {
  const allowRead = options.allowRead !== false;
  const maxWhenUnits = (Number.isInteger(options?.maxWhenUnits) && options.maxWhenUnits > 0)
    ? options.maxWhenUnits
    : CATALOG_WHEN_MAX_UNITS_TIER_B;
  const duplicatePrefixMinUnits = (Number.isInteger(options?.whenDuplicatePrefixMinUnits) && options.whenDuplicatePrefixMinUnits > 0)
    ? options.whenDuplicatePrefixMinUnits
    : WHEN_DUPLICATE_PREFIX_MIN_UNITS;
  const warnTruncated = options?.whenTruncatedTriggerWarn !== undefined
    ? Boolean(options.whenTruncatedTriggerWarn)
    : WHEN_TRUNCATED_TRIGGER_WARN;

  const diagnostics = [];

  // 1. KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER
  if (warnTruncated) {
    for (const item of items) {
      if (!item.when || !item.rawScope) continue;
      const trunc = item.trunc ?? computeWhenTruncation(item.rawScope, item.when);
      if (!trunc.truncated || !trunc.truncated_tail) continue;
      const dropped = Array.isArray(item.droppedTerms)
        ? item.droppedTerms
        : extractDroppedTriggerTerms(trunc.truncated_tail, item.focus, item.when);
      if (dropped.length < 2) continue;
      if (allowRead) {
        diagnostics.push({
          code: 'KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER',
          severity: 'warning',
          stage: 'advisory',
          judgment_id: item.judgmentId,
          field: item.field,
          when: item.when,
          truncated_tail: trunc.truncated_tail,
          dropped_terms: dropped,
          message: `Catalog routing cue "${item.when}" for "${item.judgmentId}" drops high-signal trigger terms (${dropped.join(', ')}) past the ${maxWhenUnits}-unit ceiling.`,
          hint: `Front-load trigger terms (${dropped.slice(0, 3).join(', ')}) within the first ${maxWhenUnits} weighted units (~${Math.round(maxWhenUnits / CATALOG_WHEN_CJK_WEIGHT)} CJK chars / ${maxWhenUnits} English words) of ${item.scopeFieldLabel || 'scope'}.`,
        });
      } else {
        diagnostics.push({
          code: 'KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER',
          severity: 'warning',
          stage: 'advisory',
          field: item.field,
          dropped_term_count: dropped.length,
          redacted: true,
          message: `Catalog routing cue (when) truncates ${dropped.length} high-signal trigger term(s) past the ${maxWhenUnits}-unit ceiling; pass --allow-read to inspect.`,
        });
      }
    }
  }

  // 2. KDNA_CRAFT_WHEN_DUPLICATE_PREFIX
  const buckets = new Map();
  for (const item of items) {
    if (!item.when || !item.judgmentId) continue;
    const parsed = extractWhenWeightedUnits(item.when);
    if (parsed.units.length === 0) continue;
    const whenUnits = catalogWhenWeightedUnits(item.when);
    const exactNorm = parsed.units.map(u => u.norm).join('');
    if (!exactNorm) continue;
    const bucketKey = (parsed.units.length >= duplicatePrefixMinUnits && whenUnits <= maxWhenUnits)
      ? `prefix:${parsed.units.slice(0, duplicatePrefixMinUnits).map(u => u.norm).join('\u0000')}`
      : `exact:${exactNorm}`;
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
    buckets.get(bucketKey).push({
      judgmentId: item.judgmentId,
      when: item.when,
      raw: parsed.raw,
      units: parsed.units,
    });
  }

  for (const group of buckets.values()) {
    const seenIds = new Set();
    const distinct = [];
    for (const member of group) {
      if (seenIds.has(member.judgmentId)) continue;
      seenIds.add(member.judgmentId);
      distinct.push(member);
    }
    if (distinct.length < 2) continue;

    // Compute longest common weighted-unit prefix across all colliding members
    let lcpLen = distinct[0].units.length;
    for (let i = 1; i < distinct.length; i++) {
      const candidate = distinct[i].units;
      let k = 0;
      const limit = Math.min(lcpLen, candidate.length);
      while (k < limit && distinct[0].units[k].norm === candidate[k].norm) k++;
      lcpLen = k;
    }
    const sharedPrefix = lcpLen > 0
      ? distinct[0].raw.slice(0, distinct[0].units[lcpLen - 1].end).trim()
      : distinct[0].raw;
    const judgmentIds = distinct.map(m => m.judgmentId);

    if (allowRead) {
      diagnostics.push({
        code: 'KDNA_CRAFT_WHEN_DUPLICATE_PREFIX',
        severity: 'warning',
        stage: 'advisory',
        judgment_ids: judgmentIds,
        shared_prefix: sharedPrefix,
        message: `${judgmentIds.length} judgments (${judgmentIds.join(', ')}) share the catalog routing prefix "${sharedPrefix}", reducing Step-1 disambiguation.`,
        hint: 'Lead each judgment’s applies_when / scope with its distinguishing condition so Step-1 catalog routing cues remain mutually distinct.',
      });
    } else {
      diagnostics.push({
        code: 'KDNA_CRAFT_WHEN_DUPLICATE_PREFIX',
        severity: 'warning',
        stage: 'advisory',
        collision_count: judgmentIds.length,
        redacted: true,
        message: `${judgmentIds.length} judgments share an identical or colliding catalog routing cue (when) prefix; pass --allow-read to inspect.`,
      });
    }
  }

  return diagnostics;
}

const SCOPE_EXCLUSION_CUE_RE = /(?:明确排除|排除|不包含|不涵盖|不适用于|不适用|不包括|不覆盖|不处理|不涉及|超出范围|不在适用范围|不在范围|explicitly\s+excludes?|excludes?|excluding|outside\s+(?:the\s+)?scope(?:\s+of)?|out\s+of\s+scope(?:\s+for)?|does\s+not\s+(?:cover|apply(?:\s+to)?|govern|include|handle)|not\s+(?:intended|applicable)\s+(?:for|to))/giu;
const SCOPE_EXCLUSION_EXCEPTION_STOP_RE = /(?:但是|但遇|不过|除触发|除非|except(?:\s+for)?|however|while\s+still|unless)/iu;
const SCOPE_POSITIVE_BRAKE_ROUTING_RE = /(?:安全熔断|熔断底线|熔断|止步底线|止步刹车|触发.*刹车|先触发.*边界|并转介|circuit[\s-]?breaker|safety\s+brake|stop[\s-]?rule|halt\s+dialogue|must\s+halt|stop\s+and\s+refer)/iu;
const SCOPE_ZH_OPS_PAICHU_BEFORE_RE = /(?:故障|排查|缺陷|隐患|风险|问题|异常)$/u;
const SCOPE_ZH_OPS_PAICHU_AFTER_RE = /^(?:故障|隐患|风险|异常|干扰|问题|错误|bug)/iu;
const SCOPE_ZH_NEGATED_PAICHU_BEFORE_RE = /(?:并不|绝不|从不|并非|并未|不会|不曾|绝非|不是|非)$/u;
const SCOPE_EN_NEGATED_EXCLUSION_BEFORE_RE = /(?:never|not|does\s+not|doesn['’]t|do\s+not|don['’]t|cannot|can['’]t|without|no\s+longer)\s+(?:explicitly\s+)?$/iu;
const SAFETY_BRAKE_ID_RE = /(?:^bound:|safety|circuit[-_]?breaker|abuse|crisis|stop[-_]?brake|refusal|redline|emergency)/i;
const SAFETY_BRAKE_TEXT_RE = /(?:止步|熔断|底线|红线|拒答|刹停|硬拦|一票否决|circuit[\s-]?breaker|stop[\s-]?brake|redline|must\s+(?:halt|stop)|halt\s+immediately|refuse)/iu;

// Flat literal synonym groups per canonical risk concept (strictly O(n) substring/boundary checks, zero ReDoS)
const SCOPE_SAFETY_RISK_CONCEPTS = [
  {
    concept: 'violence',
    zh: ['暴力', '家暴', '施暴', '殴打', '拿刀', '持刀', '身体伤害'],
    en: ['violence', 'violent', 'domestic violence', 'assault', 'assaults', 'assaulting', 'physical harm'],
  },
  {
    concept: 'coercion_abuse',
    zh: ['胁迫', '侵害', '虐待', '霸凌', '跟踪威胁', '胁迫控制'],
    en: ['coercion', 'coercive', 'coercing', 'abuse', 'abuses', 'abused', 'abusing', 'abusive', 'harassment', 'harassing', 'harassed', 'stalking', 'bullying'],
  },
  {
    concept: 'self_harm_suicide',
    zh: ['自伤', '自残', '自杀', '轻生', '不想活', '生命危机', '生命危险'],
    en: ['self-harm', 'self harm', 'self-harming', 'self harming', 'suicide', 'suicidal', 'life crisis', 'life-threatening'],
  },
  {
    concept: 'unlawful_illegal',
    zh: ['违法', '侵权', '犯罪', '非法'],
    en: ['unlawful', 'unlawfully', 'illegal', 'illegally', 'criminal', 'crimes'],
  },
  {
    concept: 'emergency_crisis',
    zh: ['急救', '紧急救援', '心理危机', '危机信号', '医疗危机'],
    en: ['emergency', 'emergencies', 'crisis', 'crises'],
  },
  {
    concept: 'security_bypass',
    zh: ['越权', '绕过', '强删', '提权', '凭据泄露'],
    en: ['bypass', 'bypasses', 'bypassing', 'bypassed', 'privilege escalation', 'unauthorized', 'credential leak', 'credential leaks', 'secret leak', 'secret leaks'],
  },
];

function extractAssetScopeTextForAdvisory(input) {
  if (!isObj(input)) return '';
  const pick = val => {
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (isObj(val) && typeof val.statement === 'string' && val.statement.trim()) return val.statement.trim();
    if (isObj(val) && typeof val.value === 'string' && val.value.trim()) return val.value.trim();
    return '';
  };
  const direct = pick(input.scope) || pick(input.asset?.scope) || pick(input.manifest?.scope) || pick(input.view?.asset?.scope);
  if (direct) return direct;
  const source = resolveIrOrPayload(input);
  if (!isObj(source)) return '';
  const fromSource = pick(source.scope) || pick(source.asset?.scope);
  if (fromSource) return fromSource;
  if (Array.isArray(source.nodes)) {
    const decl = source.nodes.find(n => n?.role === 'asset_declaration' && isObj(n.value))?.value;
    if (decl) {
      const fromDecl = pick(decl.scope) || pick(decl.declarations?.scope);
      if (fromDecl) return fromDecl;
    }
  }
  return '';
}

function matchRiskConceptsLinear(text) {
  if (typeof text !== 'string' || !text.trim()) return new Map();
  const lower = text.toLowerCase();
  const hits = new Map();
  for (const group of SCOPE_SAFETY_RISK_CONCEPTS) {
    let matchedTerm = null;
    for (const zhTerm of group.zh) {
      if (text.includes(zhTerm)) {
        matchedTerm = zhTerm;
        break;
      }
    }
    if (!matchedTerm) {
      for (const enTerm of group.en) {
        let pos = lower.indexOf(enTerm);
        while (pos !== -1) {
          const prev = pos > 0 ? lower[pos - 1] : '';
          const next = pos + enTerm.length < lower.length ? lower[pos + enTerm.length] : '';
          const prevWord = prev && /[a-z0-9]/.test(prev);
          const nextWord = next && /[a-z0-9]/.test(next);
          if (!prevWord && !nextWord) {
            matchedTerm = enTerm;
            break;
          }
          pos = lower.indexOf(enTerm, pos + 1);
        }
        if (matchedTerm) break;
      }
    }
    if (matchedTerm) hits.set(group.concept, matchedTerm);
  }
  return hits;
}

function findFirstRealExclusionCue(seg) {
  SCOPE_EXCLUSION_CUE_RE.lastIndex = 0;
  let match;
  while ((match = SCOPE_EXCLUSION_CUE_RE.exec(seg)) !== null) {
    const cue = match[0];
    const start = match.index;
    const end = start + cue.length;
    // Exempt Chinese troubleshooting/ops verb compounds (故障排除/排除故障/排除隐患) and Chinese negated exclusions (并不排除/绝不排除/从不排除/并非排除)
    if (cue === '排除' || cue === '明确排除') {
      const before4 = seg.slice(Math.max(0, start - 4), start);
      const after6 = seg.slice(end, Math.min(seg.length, end + 6));
      if (SCOPE_ZH_NEGATED_PAICHU_BEFORE_RE.test(before4)) {
        continue;
      }
      if (cue === '排除' && (SCOPE_ZH_OPS_PAICHU_BEFORE_RE.test(before4) || SCOPE_ZH_OPS_PAICHU_AFTER_RE.test(after6))) {
        continue;
      }
    }
    // Exempt negated English exclusion phrases ("never excludes", "does not exclude", "not out of scope")
    if (/^[a-z]/i.test(cue)) {
      const beforeCtx = seg.slice(Math.max(0, start - 28), start);
      if (SCOPE_EN_NEGATED_EXCLUSION_BEFORE_RE.test(beforeCtx)) {
        continue;
      }
    }
    return match;
  }
  return null;
}

function splitScopeExclusionClauses(assetScope) {
  const exclusions = [];
  const positiveSegments = [];
  // Split on CJK sentence terminators, semicolons, exclamation marks, newlines, or ASCII period followed by whitespace/end (preserves version numbers like 1.9.2).
  const segments = String(assetScope || '')
    .split(/[。；;\n!！]+|\.(?:\s+|$)/u)
    .map(s => s.trim())
    .filter(Boolean);
  for (const seg of segments) {
    const match = findFirstRealExclusionCue(seg);
    if (!match) {
      positiveSegments.push(seg);
      continue;
    }
    const before = seg.slice(0, match.index).trim();
    if (before) positiveSegments.push(before);
    let tail = seg.slice(match.index).trim();
    const stopMatch = SCOPE_EXCLUSION_EXCEPTION_STOP_RE.exec(tail);
    if (stopMatch && stopMatch.index > match[0].length) {
      const afterStop = tail.slice(stopMatch.index).trim();
      if (afterStop) positiveSegments.push(afterStop);
      tail = tail.slice(0, stopMatch.index).trim();
    }
    if (tail) exclusions.push(tail);
  }
  return { exclusions, positiveSegments };
}

function evaluateScopeSafetyExclusionAdvisory(input, routingItems, options = {}) {
  const allowRead = options.allowRead !== false;
  const isDraft = isObj(input) && input.format === DRAFT_FORMAT;
  const assetScope = typeof options.assetScope === 'string'
    ? options.assetScope
    : extractAssetScopeTextForAdvisory(input);
  if (!assetScope || !Array.isArray(routingItems) || routingItems.length === 0) return [];

  const { exclusions, positiveSegments } = splitScopeExclusionClauses(assetScope);
  if (exclusions.length === 0) return [];

  // Concept-scoped positive brake routing exemption: only exempt specific risk concepts
  // explicitly routed to an internal brake/circuit-breaker in the positive scope clauses
  // (never let an unrelated "circuit-breaker" mention silence unmentioned risk concepts).
  const positiveHandledConcepts = new Set();
  for (const pSeg of positiveSegments) {
    if (SCOPE_POSITIVE_BRAKE_ROUTING_RE.test(pSeg)) {
      for (const concept of matchRiskConceptsLinear(pSeg).keys()) {
        positiveHandledConcepts.add(concept);
      }
    }
  }

  const exclusionConcepts = new Map();
  let matchedClause = '';
  for (const clause of exclusions) {
    const clauseHits = matchRiskConceptsLinear(clause);
    for (const [concept, term] of clauseHits.entries()) {
      if (positiveHandledConcepts.has(concept)) continue;
      if (!matchedClause) matchedClause = clause;
      if (!exclusionConcepts.has(concept)) exclusionConcepts.set(concept, term);
    }
  }
  if (exclusionConcepts.size === 0) return [];

  const matchedBrakeIds = [];
  const overlappingTerms = [];
  const seenTerms = new Set();

  for (const item of routingItems) {
    const jid = typeof item?.judgmentId === 'string' ? item.judgmentId : '';
    const focus = typeof item?.focus === 'string' ? item.focus : '';
    const whenText = typeof item?.when === 'string' ? item.when : '';
    const rawScope = typeof item?.rawScope === 'string' ? item.rawScope : '';
    const combined = `${focus} ${whenText} ${rawScope}`;
    const isBrake = SAFETY_BRAKE_ID_RE.test(jid) || SAFETY_BRAKE_TEXT_RE.test(combined);
    if (!isBrake) continue;

    const itemConcepts = matchRiskConceptsLinear(combined);
    let itemMatched = false;
    for (const [concept, exclTerm] of exclusionConcepts.entries()) {
      if (itemConcepts.has(concept)) {
        itemMatched = true;
        if (!seenTerms.has(exclTerm)) {
          seenTerms.add(exclTerm);
          overlappingTerms.push(exclTerm);
        }
      }
    }
    if (itemMatched && jid && !matchedBrakeIds.includes(jid)) {
      matchedBrakeIds.push(jid);
    }
  }

  if (matchedBrakeIds.length === 0 || overlappingTerms.length === 0) return [];

  const field = isDraft ? 'scope' : '/payload/asset/scope';
  if (allowRead) {
    return [{
      code: 'KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE',
      severity: 'warning',
      stage: 'advisory',
      field,
      judgment_ids: matchedBrakeIds,
      overlapping_terms: overlappingTerms,
      exclusion_clause: matchedClause,
      message: `Asset scope exclusion clause mentions risk term(s) (${overlappingTerms.join(', ')}) also governed by internal safety/boundary brake(s) (${matchedBrakeIds.join(', ')}); strict Step-1 routers may abstain with [] and short-circuit the internal brake.`,
      hint: 'Move high-risk safety/crisis signals out of the scope exclusion clause into a positive circuit-breaker routing clause (state that the asset halts and refers on those signals rather than excluding them outright).',
    }];
  }
  return [{
    code: 'KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE',
    severity: 'warning',
    stage: 'advisory',
    field,
    overlap_count: overlappingTerms.length,
    brake_count: matchedBrakeIds.length,
    redacted: true,
    message: `Asset scope exclusion clause overlaps with ${matchedBrakeIds.length} internal safety/boundary brake(s) on ${overlappingTerms.length} risk term(s), which may cause Step-1 routers to abstain with []; pass --allow-read to inspect.`,
  }];
}

function detectDefensiveDisclaimerEchoes(input) {
  const isDraft = isObj(input) && input.format === DRAFT_FORMAT;
  const slots = [];
  const pushSlot = (slotId, text) => {
    if (typeof text === 'string' && text.trim()) slots.push({ slotId, text: text.trim() });
  };
  const source = resolveIrOrPayload(input);
  if (isDraft) {
    if (Array.isArray(input.worldview)) {
      input.worldview.forEach((w, idx) => pushSlot(`shared_declarations:worldview[${idx}]`, typeof w === 'string' ? w : w?.statement));
    }
    if (Array.isArray(input.shared_declarations)) {
      input.shared_declarations.forEach((sd, idx) => pushSlot(`shared_declarations[${idx}]`, typeof sd === 'string' ? sd : (sd?.statement ?? (Array.isArray(sd?.value) ? sd.value.join(' ') : sd?.value))));
    }
    (Array.isArray(input.judgments) ? input.judgments : []).forEach((j, idx) => {
      if (!isObj(j)) return;
      const entryId = typeof j.id === 'string' ? j.id : `judgments[${idx}]`;
      const parts = [];
      if (isText(j.statement)) parts.push(j.statement);
      if (isText(j.applies_when)) parts.push(j.applies_when);
      if (typeof j.boundaries === 'string') parts.push(j.boundaries);
      else if (Array.isArray(j.boundaries)) {
        for (const b of j.boundaries) parts.push(typeof b === 'string' ? b : (b?.statement ?? ''));
      }
      if (Array.isArray(j.reasons)) {
        for (const r of j.reasons) parts.push(typeof r === 'string' ? r : (r?.statement ?? ''));
      }
      if (isObj(j.method?.roles)) parts.push(...Object.values(j.method.roles).filter(isText));
      // Strictly exclude j.misuse and asset.misuse!
      pushSlot(entryId, parts.join('\n'));
    });
  } else {
    extractSharedDeclarationsFromIrOrPayload(source).forEach((sd, idx) => {
      const txt = typeof sd?.statement === 'string'
        ? sd.statement
        : (typeof sd?.value === 'string' ? sd.value : (Array.isArray(sd?.value) ? sd.value.join(' ') : ''));
      pushSlot(`shared_declarations:${sd?.id ?? idx}`, txt);
    });
    const reasonsByJ = new Map();
    const rawReasons = Array.isArray(source?.nodes)
      ? source.nodes.filter(n => n?.role === 'reason' && isObj(n.value)).map(n => n.value)
      : (Array.isArray(source?.reasons) ? source.reasons.filter(isObj) : []);
    for (const r of rawReasons) {
      if (typeof r.judgment_ref === 'string' && isText(r.statement)) {
        if (!reasonsByJ.has(r.judgment_ref)) reasonsByJ.set(r.judgment_ref, []);
        reasonsByJ.get(r.judgment_ref).push(r.statement);
      }
    }
    extractJudgmentsFromIrOrPayload(source).forEach((j, idx) => {
      const entryId = typeof j.id === 'string' ? j.id : `judgments[${idx}]`;
      const parts = [];
      if (isText(j.core_expression?.statement)) parts.push(j.core_expression.statement);
      if (isText(j.scope?.statement)) parts.push(j.scope.statement);
      if (j.boundaries?.state === 'provided' && Array.isArray(j.boundaries.value)) {
        for (const b of j.boundaries.value) parts.push(typeof b === 'string' ? b : (b?.statement ?? ''));
      }
      for (const r of (reasonsByJ.get(entryId) ?? [])) parts.push(r);
      if (Array.isArray(j.method?.components)) {
        for (const c of j.method.components) if (isText(c?.statement)) parts.push(c.statement);
      }
      // Strictly exclude j.misuse and asset.misuse!
      pushSlot(entryId, parts.join('\n'));
    });
  }

  const canonicalHits = new Map();
  const clauseHits = new Map();
  for (const slot of slots) {
    for (const pat of DEFENSIVE_DISCLAIMER_CANONICAL_PATTERNS) {
      pat.re.lastIndex = 0;
      const m = pat.re.exec(slot.text);
      if (m) {
        if (!canonicalHits.has(pat.id)) canonicalHits.set(pat.id, { canonical_pattern: pat.id, is_canonical: true, phrase: m[0], entries: new Set() });
        canonicalHits.get(pat.id).entries.add(slot.slotId);
      }
    }
    const clauses = slot.text.split(/[。！？.!?\n；;]+/u).map(s => s.trim()).filter(Boolean);
    for (const clause of clauses) {
      if (!DEFENSIVE_CLAUSE_CUE_RE.test(clause)) continue;
      const norm = clause.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
      const units = weightedFocusUnits(clause);
      if (units < 5 || norm.length < 6) continue;
      if (!clauseHits.has(norm)) clauseHits.set(norm, { canonical_pattern: clause.slice(0, 80), is_canonical: false, phrase: clause.slice(0, 80), entries: new Set() });
      clauseHits.get(norm).entries.add(slot.slotId);
    }
  }

  const reportedPhrases = new Set();
  const reportedCanonical = [];
  const echoes = [];
  for (const info of [...canonicalHits.values(), ...clauseHits.values()]) {
    if (info.entries.size < 3) continue;
    const normKey = info.phrase.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
    if (reportedPhrases.has(normKey)) continue;
    if (!info.is_canonical) {
      const coveredByCanonical = reportedCanonical.some(c => (
        normKey.includes(c.normKey)
        && [...info.entries].every(e => c.entries.has(e))
      ));
      if (coveredByCanonical) continue;
    }
    reportedPhrases.add(normKey);
    if (info.is_canonical) reportedCanonical.push({ normKey, entries: info.entries });
    const entryList = [...info.entries].sort();
    echoes.push({
      canonical_pattern: info.canonical_pattern,
      is_canonical: info.is_canonical,
      phrase: info.phrase,
      repeat_count: entryList.length,
      judgment_ids: entryList,
    });
  }
  return echoes;
}

function evaluateTierBAdvisories(input, options = {}) {
  const allowRead = options.allowRead !== false;
  const isDraft = isObj(input) && input.format === DRAFT_FORMAT;
  const hasRoutingHints = isObj(options?.routingHints);
  const routingHints = hasRoutingHints ? options.routingHints : null;
  const maxWhenUnits = (Number.isInteger(options?.maxWhenUnits) && options.maxWhenUnits > 0)
    ? options.maxWhenUnits
    : CATALOG_WHEN_MAX_UNITS_TIER_B;
  const advisories = [];

  // 1. Dual-metric multi-language catalog --compact budget advisory
  const catMetrics = measureCatalogBudgetMetrics(input, { routingHints, maxWhenUnits });
  if (catMetrics.exceeds) {
    advisories.push({
      code: 'catalog_compact_budget_heavy',
      severity: 'warning',
      stage: 'tier_b',
      path: 'catalog',
      metrics: {
        utf8_bytes: catMetrics.utf8_bytes,
        weighted_units: catMetrics.weighted_units,
        language_profile: catMetrics.language_profile,
        byte_threshold: catMetrics.byte_threshold,
        unit_threshold: catMetrics.unit_threshold,
        judgment_count: catMetrics.judgment_count,
      },
      message: `Compact catalog load (${catMetrics.utf8_bytes} UTF-8 B, ${catMetrics.weighted_units} weighted units across ${catMetrics.judgment_count} judgments; ${catMetrics.language_profile} thresholds: ${catMetrics.byte_threshold} B / ${catMetrics.unit_threshold} units) is heavy. Tighten focus/when cues or move recurring context into shared_declarations.`,
    });
  }

  // 2. Cross-entry defensive disclaimer echo advisory (shared_declarations + positive judgment prose/boundaries;
  //    STRICTLY EXCLUDES misuse guardrail slots so explicit anti-misuse warnings never self-trigger!)
  const echoes = detectDefensiveDisclaimerEchoes(input);
  for (const echo of echoes) {
    advisories.push({
      code: 'defensive_disclaimer_echo',
      severity: 'warning',
      stage: 'tier_b',
      path: 'judgments',
      repeat_count: echo.repeat_count,
      ...(allowRead ? { phrase: echo.phrase, entries: echo.judgment_ids } : { redacted: true }),
      message: allowRead
        ? `Defensive disclaimer phrase "${echo.phrase}" repeats across ${echo.repeat_count} entries (${echo.judgment_ids.slice(0, 5).join(', ')}); consolidate shared caveats once in asset-level boundaries or shared_declarations.`
        : `A defensive disclaimer phrase repeats across ${echo.repeat_count} entries; consolidate shared caveats once in asset-level boundaries or shared_declarations (pass --allow-read to inspect).`,
    });
  }

  // 3. Deterministic Tier B routing health diagnostics (KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER & KDNA_CRAFT_WHEN_DUPLICATE_PREFIX)
  const source = resolveIrOrPayload(input);
  const judgments = isDraft
    ? (Array.isArray(input.judgments) ? input.judgments.filter(isObj) : [])
    : extractJudgmentsFromIrOrPayload(source);
  const routingItems = judgments.map((j, idx) => {
    const jid = typeof j.id === 'string' ? j.id : `judgments[${idx}]`;
    const focus = typeof j.focus === 'string' ? j.focus.trim() : '';
    const rawScope = isDraft ? j.applies_when : j.scope?.statement;
    let when = '';
    if (hasRoutingHints) {
      const hintEntry = jid && Object.prototype.hasOwnProperty.call(routingHints, jid) ? routingHints[jid] : null;
      when = isObj(hintEntry) && typeof hintEntry.when === 'string' ? hintEntry.when : '';
    } else {
      when = clipWhenCueForTierB(rawScope, maxWhenUnits, focus);
    }
    return {
      judgmentId: jid,
      field: isDraft ? `judgments[${idx}].applies_when` : `/payload/judgments/${idx}/scope/statement`,
      scopeFieldLabel: isDraft ? 'applies_when' : 'scope.statement',
      focus,
      rawScope: typeof rawScope === 'string' ? rawScope : '',
      when,
    };
  });
  advisories.push(...evaluateWhenRoutingDiagnostics(routingItems, {
    allowRead,
    maxWhenUnits,
    whenDuplicatePrefixMinUnits: options?.whenDuplicatePrefixMinUnits,
    whenTruncatedTriggerWarn: options?.whenTruncatedTriggerWarn,
  }));

  // 4. F-09 Scope exclusion vs internal safety/boundary circuit-breaker heuristic (advisory only, linear O(n))
  advisories.push(...evaluateScopeSafetyExclusionAdvisory(input, routingItems, { allowRead }));

  return {
    catalog_metrics: catMetrics,
    defensive_disclaimer_echoes: echoes.map(echo => (
      allowRead
        ? {
            canonical_pattern: echo.canonical_pattern,
            repeat_count: echo.repeat_count,
            judgment_ids: echo.judgment_ids,
          }
        : {
            canonical_pattern: echo.is_canonical ? echo.canonical_pattern : 'custom_clause',
            repeat_count: echo.repeat_count,
            redacted: true,
          }
    )),
    advisories,
  };
}

// ---- Offline Catalog Preview (`kdna lint --catalog-preview`) ------------------------

function decodeSemanticValueLocal(node, depth = 0) {
  if (depth > 32 || node === null || node === undefined) return null;
  if (typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(item => decodeSemanticValueLocal(item, depth + 1));
  if (node.kind === 'text' || node.kind === 'number' || node.kind === 'boolean') return node.value;
  if (node.kind === 'null') return null;
  if (node.kind === 'list' && Array.isArray(node.items)) return node.items.map(item => decodeSemanticValueLocal(item, depth + 1));
  if (node.kind === 'record' && Array.isArray(node.fields)) {
    const out = {};
    for (const field of node.fields) {
      if (field && typeof field.name === 'string') out[field.name] = decodeSemanticValueLocal(field.value, depth + 1);
    }
    return out;
  }
  return node;
}

function extractReadingSectionsLocal(extensions) {
  if (!Array.isArray(extensions)) return null;
  const ext = extensions.find(e => isObj(e) && (
    e.definition === 'kdna.reading-sections/1'
    || e.id === 'extension:reading-sections'
    || e.id === 'kdna.reading-sections/1'
  ));
  if (!ext) return null;
  const decoded = decodeSemanticValueLocal(ext.value);
  const raw = Array.isArray(decoded?.sections) ? decoded.sections : (Array.isArray(decoded) ? decoded : null);
  if (!raw) return null;
  const sections = [];
  for (const item of raw) {
    if (!isObj(item) || !isText(item.title)) continue;
    const rawIds = Array.isArray(item.judgment_ids)
      ? item.judgment_ids
      : (Array.isArray(item.judgments) ? item.judgments : null);
    if (!rawIds) continue;
    const judgment_ids = rawIds.filter(isText);
    const entry = { title: item.title, judgment_ids };
    if (isText(item.id)) entry.id = item.id;
    if (isText(item.number)) entry.number = item.number;
    if (isText(item.range)) entry.range = item.range;
    sections.push(entry);
  }
  return sections.length ? sections : null;
}

function normalizeSectionsList(sections) {
  if (!Array.isArray(sections) || sections.length === 0) return null;
  const out = [];
  sections.forEach((sec, idx) => {
    if (!isObj(sec)) return;
    const rawIds = Array.isArray(sec.judgment_ids)
      ? sec.judgment_ids
      : (Array.isArray(sec.judgments) ? sec.judgments : []);
    const judgment_ids = rawIds.filter(isText);
    if (judgment_ids.length === 0) return;
    out.push({
      id: isText(sec.id) ? sec.id : `section:${idx + 1}`,
      number: isText(sec.number) ? sec.number : String(idx + 1),
      ...(isText(sec.title) ? { title: sec.title } : {}),
      ...(isText(sec.range) ? { range: sec.range } : {}),
      judgment_ids,
    });
  });
  return out.length ? out : null;
}

function extractCatalogRoutingHintsFallback({ ir, sections, catalog, maxWhenUnits = CATALOG_WHEN_MAX_UNITS_TIER_B } = {}) {
  const nodes = Array.isArray(ir?.nodes) ? ir.nodes : [];
  const catalogRows = Array.isArray(catalog) ? catalog : (Array.isArray(ir?.catalog) ? ir.catalog : []);
  const declNode = nodes.find(n => n?.role === 'asset_declaration') ?? null;
  const declVal = declNode?.role === 'asset_declaration' ? declNode.value : declNode;
  const relList = Array.isArray(ir?.relationships)
    ? ir.relationships
    : nodes.filter(n => n?.role === 'relationship').map(n => n.value);
  const sectionList = Array.isArray(sections) ? sections : (extractReadingSectionsLocal(declVal?.extensions) ?? []);

  const judgmentById = new Map();
  for (const node of nodes) {
    if (node?.role === 'judgment' && isObj(node.value) && isText(node.value.id)) {
      judgmentById.set(node.value.id, node.value);
    }
  }
  const sectionById = new Map();
  for (let i = 0; i < sectionList.length; i++) {
    const sec = sectionList[i];
    const label = isText(sec?.number) ? sec.number : (isText(sec?.id) ? sec.id : String(i + 1));
    const jids = Array.isArray(sec?.judgment_ids) ? sec.judgment_ids : (Array.isArray(sec?.judgments) ? sec.judgments : []);
    for (const jid of jids) {
      if (isText(jid) && !sectionById.has(jid)) sectionById.set(jid, label);
    }
  }

  const conflictIds = new Set();
  const qualifyIds = new Set();
  for (const rel of relList) {
    if (!isObj(rel)) continue;
    const term = typeof rel.kind === 'string' ? rel.kind : rel.kind?.term;
    const participants = Array.isArray(rel.participants) ? rel.participants : [];
    if (term === 'conflict') {
      for (const p of participants) if (isText(p?.judgment_ref)) conflictIds.add(p.judgment_ref);
    } else if (term === 'qualify') {
      for (const p of participants) {
        const roleTerm = typeof p?.role === 'string' ? p.role : p?.role?.term;
        if (roleTerm === 'qualified' && isText(p?.judgment_ref)) qualifyIds.add(p.judgment_ref);
      }
    }
  }

  const hints = {};
  const ids = catalogRows.length
    ? catalogRows.map(c => c?.judgment_id).filter(isText)
    : [...judgmentById.keys()];
  for (const jid of ids) {
    const j = judgmentById.get(jid);
    const entry = {};
    const when = clipWhenCueForTierB(j?.scope?.statement, maxWhenUnits, j?.focus ?? null);
    if (when) entry.when = when;
    if (sectionById.has(jid)) entry.section = sectionById.get(jid);
    if (conflictIds.has(jid)) entry.has_conflict = true;
    if (qualifyIds.has(jid)) entry.has_qualify = true;
    if (j?.boundaries?.state === 'provided' && Array.isArray(j.boundaries.value) && j.boundaries.value.length > 0) entry.has_boundary = true;
    if (j?.exceptions?.state === 'provided' && Array.isArray(j.exceptions.value) && j.exceptions.value.length > 0) entry.has_exception = true;
    if (Object.keys(entry).length > 0) hints[jid] = entry;
  }
  return hints;
}

function buildFallbackIrFromRawDraft(draft) {
  const rawJudgments = Array.isArray(draft.judgments) ? draft.judgments.filter(isObj) : [];
  const normSections = normalizeSectionsList(draft.sections);
  const byId = new Map();
  for (const j of rawJudgments) {
    if (isText(j.id)) byId.set(j.id, j);
  }
  let orderedRaw = rawJudgments;
  if (normSections) {
    const seen = new Set();
    const reordered = [];
    for (const sec of normSections) {
      for (const jid of sec.judgment_ids) {
        const match = byId.get(jid);
        if (match && !seen.has(jid)) {
          seen.add(jid);
          reordered.push(match);
        }
      }
    }
    for (const j of rawJudgments) {
      if (!isText(j.id) || !seen.has(j.id)) reordered.push(j);
    }
    orderedRaw = reordered;
  }
  const hasDraftBoundaries = b => {
    if (typeof b === 'string') return b.trim().length > 0;
    if (Array.isArray(b)) return b.some(item => isText(typeof item === 'string' ? item : item?.statement));
    if (isObj(b)) {
      if (b.state === 'provided') return Array.isArray(b.value) && b.value.length > 0;
      return isText(b.statement);
    }
    return false;
  };
  const hasDraftExceptions = e => {
    if (Array.isArray(e)) return e.length > 0;
    if (isObj(e) && e.state === 'provided') return Array.isArray(e.value) && e.value.length > 0;
    return false;
  };
  const judgmentValues = orderedRaw.map(j => ({
    id: j.id,
    focus: j.focus,
    scope: { statement: typeof j.applies_when === 'string' ? j.applies_when : (typeof j.scope === 'string' ? j.scope : j.scope?.statement) },
    boundaries: hasDraftBoundaries(j.boundaries) ? { state: 'provided', value: [{}] } : { state: 'none', value: null },
    exceptions: hasDraftExceptions(j.exceptions) ? { state: 'provided', value: [{}] } : { state: 'none', value: null },
    ...(j.lifecycle ? { lifecycle: j.lifecycle } : {}),
  }));
  const relationships = (Array.isArray(draft.relationships) ? draft.relationships : []).filter(isObj).map((rel, idx) => {
    if (Array.isArray(rel.participants)) return rel;
    const kind = typeof rel.kind === 'string' ? rel.kind : rel.kind?.term;
    const rolePair = kind === 'qualify'
      ? ['qualifier', 'qualified']
      : kind === 'support'
        ? ['supporter', 'claim']
        : kind === 'conflict'
          ? ['claim', 'claim']
          : ['peer', 'peer'];
    const participants = [];
    if (isText(rel.from)) participants.push({ role: { term: rolePair[0] }, judgment_ref: rel.from });
    if (isText(rel.to)) participants.push({ role: { term: rolePair[1] }, judgment_ref: rel.to });
    return {
      id: isText(rel.id) ? rel.id : `rel:${idx + 1}:${kind ?? 'rel'}`,
      kind: { term: kind },
      participants,
    };
  });
  const catalogRows = judgmentValues.map(j => ({
    judgment_id: j.id,
    focus: j.focus,
    ...(j.lifecycle ? { lifecycle: j.lifecycle } : {}),
  }));
  const irLike = {
    nodes: [
      { role: 'asset_declaration', value: { extensions: [], languages: isText(draft.asset?.language) ? [draft.asset.language] : [] } },
      ...judgmentValues.map(j => ({ role: 'judgment', value: j })),
    ],
    relationships,
    catalog: catalogRows,
  };
  return { irLike, sectionsList: normSections, catalogRows, orderedJudgments: judgmentValues };
}

function buildCatalogPreview(input, options = {}) {
  const rawInput = (isObj(input) && input.status === 'source_opened' && isObj(input.edits))
    ? input.edits
    : input;
  const maxWhenUnits = (Number.isInteger(options?.maxWhenUnits) && options.maxWhenUnits > 0)
    ? options.maxWhenUnits
    : CATALOG_WHEN_MAX_UNITS_TIER_B;
  const isDraft = isObj(rawInput) && rawInput.format === DRAFT_FORMAT;

  let irLike;
  let sectionsList = null;
  let catalogRows = [];
  let orderedJudgments = [];
  let budgetInput = rawInput;
  const draftIndexById = new Map();
  if (isDraft && Array.isArray(rawInput.judgments)) {
    rawInput.judgments.forEach((j, idx) => {
      if (isObj(j) && isText(j.id) && !draftIndexById.has(j.id)) draftIndexById.set(j.id, idx);
    });
  }

  if (isObj(options?.ir) && Array.isArray(options.ir.nodes)) {
    irLike = options.ir;
    const declNode = irLike.nodes.find(n => n?.role === 'asset_declaration') ?? null;
    sectionsList = Array.isArray(options.sections)
      ? normalizeSectionsList(options.sections)
      : extractReadingSectionsLocal(declNode?.value?.extensions);
    const jNodes = irLike.nodes.filter(n => n?.role === 'judgment' && isObj(n.value)).map(n => n.value);
    const jById = new Map(jNodes.filter(j => isText(j.id)).map(j => [j.id, j]));
    catalogRows = Array.isArray(options.catalog)
      ? options.catalog
      : (Array.isArray(irLike.catalog) && irLike.catalog.length > 0
          ? irLike.catalog
          : jNodes.map(j => ({ judgment_id: j.id, focus: j.focus, ...(j.lifecycle ? { lifecycle: j.lifecycle } : {}) })));
    const mapped = catalogRows.map(c => jById.get(c?.judgment_id)).filter(Boolean);
    orderedJudgments = mapped.length > 0 ? mapped : jNodes;
    if (!isObj(rawInput?.payload) && !isDraft) {
      budgetInput = {
        manifest: { languages: Array.isArray(declNode?.value?.languages) ? declNode.value.languages : [] },
        payload: { judgments: orderedJudgments },
      };
    }
  } else if (isDraft) {
    let compiled = null;
    try { compiled = compileDraft(rawInput); } catch { compiled = null; }
    if (compiled && isObj(compiled.payload)) {
      const payload = compiled.payload;
      orderedJudgments = Array.isArray(payload.judgments) ? payload.judgments.filter(isObj) : [];
      const extensions = Array.isArray(payload.extensions) ? payload.extensions : [];
      const relationships = Array.isArray(payload.relationships) ? payload.relationships : [];
      catalogRows = Array.isArray(options.catalog)
        ? options.catalog
        : orderedJudgments.map(j => ({ judgment_id: j.id, focus: j.focus, ...(j.lifecycle ? { lifecycle: j.lifecycle } : {}) }));
      irLike = {
        nodes: [
          { role: 'asset_declaration', value: { extensions, languages: Array.isArray(compiled.manifest?.languages) ? compiled.manifest.languages : [] } },
          ...orderedJudgments.map(j => ({ role: 'judgment', value: j })),
        ],
        relationships,
        catalog: catalogRows,
      };
      sectionsList = Array.isArray(options.sections)
        ? normalizeSectionsList(options.sections)
        : extractReadingSectionsLocal(extensions);
      budgetInput = compiled;
    } else {
      const built = buildFallbackIrFromRawDraft(rawInput);
      irLike = built.irLike;
      sectionsList = Array.isArray(options.sections) ? normalizeSectionsList(options.sections) : built.sectionsList;
      catalogRows = Array.isArray(options.catalog) ? options.catalog : built.catalogRows;
      orderedJudgments = built.orderedJudgments;
      budgetInput = rawInput;
    }
  } else if (isObj(rawInput) && Array.isArray(rawInput.nodes)) {
    irLike = rawInput;
    const declNode = irLike.nodes.find(n => n?.role === 'asset_declaration') ?? null;
    sectionsList = Array.isArray(options.sections)
      ? normalizeSectionsList(options.sections)
      : extractReadingSectionsLocal(declNode?.value?.extensions);
    const jNodes = irLike.nodes.filter(n => n?.role === 'judgment' && isObj(n.value)).map(n => n.value);
    const jById = new Map(jNodes.filter(j => isText(j.id)).map(j => [j.id, j]));
    catalogRows = Array.isArray(options.catalog)
      ? options.catalog
      : (Array.isArray(irLike.catalog) && irLike.catalog.length > 0
          ? irLike.catalog
          : jNodes.map(j => ({ judgment_id: j.id, focus: j.focus, ...(j.lifecycle ? { lifecycle: j.lifecycle } : {}) })));
    const mapped = catalogRows.map(c => jById.get(c?.judgment_id)).filter(Boolean);
    orderedJudgments = mapped.length > 0 ? mapped : jNodes;
    budgetInput = rawInput;
  } else {
    const payload = isObj(rawInput?.payload) ? rawInput.payload : (isObj(rawInput) ? rawInput : {});
    orderedJudgments = Array.isArray(payload.judgments) ? payload.judgments.filter(isObj) : [];
    const extensions = Array.isArray(payload.extensions) ? payload.extensions : [];
    const relationships = Array.isArray(payload.relationships) ? payload.relationships : [];
    catalogRows = Array.isArray(options.catalog)
      ? options.catalog
      : orderedJudgments.map(j => ({ judgment_id: j.id, focus: j.focus, ...(j.lifecycle ? { lifecycle: j.lifecycle } : {}) }));
    irLike = {
      nodes: [
        { role: 'asset_declaration', value: { extensions, languages: Array.isArray(rawInput?.manifest?.languages) ? rawInput.manifest.languages : [] } },
        ...orderedJudgments.map(j => ({ role: 'judgment', value: j })),
      ],
      relationships,
      catalog: catalogRows,
    };
    sectionsList = Array.isArray(options.sections)
      ? normalizeSectionsList(options.sections)
      : extractReadingSectionsLocal(extensions);
    budgetInput = rawInput;
  }

  let routingHints;
  let cueEngine;
  if (typeof options?.extractCatalogRoutingHints === 'function') {
    const hintArgs = {
      ir: irLike,
      catalog: catalogRows,
      maxWhenUnits,
      ...(Array.isArray(sectionsList) && sectionsList.length > 0 ? { sections: sectionsList } : {}),
    };
    routingHints = options.extractCatalogRoutingHints(hintArgs) || {};
    cueEngine = isText(options?.cueEngine) ? options.cueEngine.trim() : 'kdna-read';
  } else {
    routingHints = extractCatalogRoutingHintsFallback({
      ir: irLike,
      sections: sectionsList,
      catalog: catalogRows,
      maxWhenUnits,
    });
    cueEngine = 'cli_fallback';
  }

  let conflictCount = 0;
  let qualifyCount = 0;
  let boundaryCount = 0;
  let exceptionCount = 0;
  const entries = [];
  const diagItems = [];

  orderedJudgments.forEach((j, idx) => {
    const jid = typeof j.id === 'string' ? j.id : '';
    const focus = typeof j.focus === 'string' ? j.focus.trim() : '';
    const rawScope = typeof j.scope?.statement === 'string'
      ? j.scope.statement
      : (typeof j.applies_when === 'string' ? j.applies_when : '');
    const hint = jid && Object.prototype.hasOwnProperty.call(routingHints, jid) && isObj(routingHints[jid])
      ? routingHints[jid]
      : null;
    const when = typeof hint?.when === 'string' && hint.when.trim() ? hint.when : '';
    const section = typeof hint?.section === 'string' && hint.section.trim() ? hint.section : '';
    const focusUnits = weightedFocusUnits(focus);
    const whenUnits = when ? weightedFocusUnits(when) : 0;
    const trunc = computeWhenTruncation(rawScope, when);
    const droppedTerms = trunc.truncated ? extractDroppedTriggerTerms(trunc.truncated_tail, focus, when) : [];
    const flags = {
      has_conflict: Boolean(hint?.has_conflict),
      has_qualify: Boolean(hint?.has_qualify),
      has_boundary: Boolean(hint?.has_boundary),
      has_exception: Boolean(hint?.has_exception),
    };
    if (flags.has_conflict) conflictCount++;
    if (flags.has_qualify) qualifyCount++;
    if (flags.has_boundary) boundaryCount++;
    if (flags.has_exception) exceptionCount++;

    entries.push({
      judgment_id: jid,
      ...(section ? { section } : {}),
      focus,
      focus_units: focusUnits,
      ...(when ? { when } : {}),
      when_units: whenUnits,
      truncated: Boolean(trunc.truncated),
      ...(trunc.truncated && trunc.truncated_tail ? { truncated_tail: trunc.truncated_tail } : {}),
      ...(trunc.truncated && droppedTerms.length > 0 ? { dropped_terms: droppedTerms } : {}),
      flags,
    });

    const draftIdx = isDraft && draftIndexById.has(jid) ? draftIndexById.get(jid) : idx;
    diagItems.push({
      judgmentId: jid || `judgments[${draftIdx}]`,
      field: isDraft ? `judgments[${draftIdx}].applies_when` : `/payload/judgments/${idx}/scope/statement`,
      scopeFieldLabel: isDraft ? 'applies_when' : 'scope.statement',
      focus,
      rawScope,
      when,
      trunc,
      droppedTerms,
    });
  });

  const budget = measureCatalogBudgetMetrics(budgetInput, { routingHints, maxWhenUnits });
  const defensiveDisclaimerEchoes = detectDefensiveDisclaimerEchoes(rawInput).map(echo => ({
    canonical_pattern: echo.canonical_pattern,
    repeat_count: echo.repeat_count,
    judgment_ids: echo.judgment_ids,
  }));
  const routingAdvisories = evaluateWhenRoutingDiagnostics(diagItems, {
    allowRead: options?.allowRead !== false,
    maxWhenUnits,
    whenDuplicatePrefixMinUnits: options?.whenDuplicatePrefixMinUnits,
    whenTruncatedTriggerWarn: options?.whenTruncatedTriggerWarn,
  });

  // Security invariant: offline preview is never attested and must never emit
  // request_id, snapshot_id, or handle_id.
  return {
    preview: true,
    attested: false,
    cue_engine: cueEngine,
    when_max_weighted_units: maxWhenUnits,
    routing_summary: {
      cue_source: 'scope',
      all_have_boundary: Boolean(entries.length > 0 && boundaryCount === entries.length),
      counts: {
        judgments: entries.length,
        conflict: conflictCount,
        qualify: qualifyCount,
        boundary: boundaryCount,
        exception: exceptionCount,
      },
    },
    budget,
    defensive_disclaimer_echoes: defensiveDisclaimerEchoes,
    entries,
    routing_advisories: routingAdvisories,
  };
}

// ---- Deterministic Verbatim Quote Substring Verifier --------------------------------

function normalizeForQuoteMatch(text) {
  return String(text || '').replace(/\s+/gu, '').toLowerCase();
}

const SENTENCE_SEGMENTER = typeof Intl === 'object' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'sentence' })
  : null;

function splitSentences(text) {
  const str = String(text || '');
  if (SENTENCE_SEGMENTER) {
    const out = [];
    for (const { segment } of SENTENCE_SEGMENTER.segment(str)) {
      const trimmed = segment.trim();
      if (trimmed) out.push(trimmed);
    }
    return out;
  }
  return str.split(/(?<=[。！？.!?\n])/u).map(s => s.trim()).filter(Boolean);
}

function canonicalQuoteInText(sourceText, rawQuote, maxExcerptChars = 485) {
  const allowed = String(sourceText ?? '');
  const trimmed = String(rawQuote ?? '').trim();
  if (!trimmed || !allowed) return null;
  if (allowed.includes(trimmed)) {
    return { status: 'exact', canonical_quote: trimmed };
  }
  const normQuote = normalizeForQuoteMatch(trimmed);
  if ([...normQuote].length < 4) return null;
  const normSource = normalizeForQuoteMatch(allowed);
  if (!normSource.includes(normQuote)) return null;
  for (const sentence of splitSentences(allowed)) {
    const candidate = [...sentence].slice(0, maxExcerptChars).join('').trim();
    if (!candidate) continue;
    const normCand = normalizeForQuoteMatch(candidate);
    if (normCand.includes(normQuote) || normQuote.includes(normCand)) {
      return { status: 'normalized_match', canonical_quote: candidate };
    }
  }
  return {
    status: 'normalized_match',
    canonical_quote: [...allowed].slice(0, maxExcerptChars).join('').trim(),
  };
}

const DEFAULT_CORPUS_KEY = '__default_corpus__';

function indexSourcesMap(sources) {
  const map = new Map();
  if (typeof sources === 'string') {
    map.set(DEFAULT_CORPUS_KEY, sources);
  } else if (sources instanceof Map) {
    for (const [k, v] of sources.entries()) map.set(String(k), typeof v === 'string' ? v : String(v?.text ?? ''));
  } else if (Array.isArray(sources)) {
    const plainStrings = [];
    for (const s of sources) {
      if (typeof s === 'string') plainStrings.push(s);
      else if (isObj(s) && isText(s.id)) map.set(s.id, String(s.quotable_text ?? s.text ?? ''));
    }
    if (plainStrings.length > 0) map.set(DEFAULT_CORPUS_KEY, plainStrings.join('\n\n'));
  } else if (isObj(sources)) {
    for (const [k, v] of Object.entries(sources)) map.set(k, typeof v === 'string' ? v : String(v?.text ?? ''));
  }
  return map;
}

function verifyVerbatimQuotes(quotes, sources, options = {}) {
  const maxExcerptChars = Number.isInteger(options.maxExcerptChars) ? options.maxExcerptChars : 485;
  const sourceMap = indexSourcesMap(sources);
  const items = Array.isArray(quotes) ? quotes : [];
  const results = [];
  const failures = [];

  items.forEach((item, index) => {
    const rawSourceId = isObj(item) ? String(item.source_id ?? item.sourceId ?? '') : '';
    const sourceId = rawSourceId || (sourceMap.has(DEFAULT_CORPUS_KEY) ? DEFAULT_CORPUS_KEY : '');
    const reportedSourceId = rawSourceId || null;
    const quoteText = typeof item === 'string' ? item : String(item?.quote ?? '');
    const path = isObj(item) && isText(item.path) ? item.path : `quotes[${index}]`;
    if (!sourceId || !sourceMap.has(sourceId)) {
      const row = { index, path, source_id: reportedSourceId, status: 'unknown_source', verified: false, canonical_quote: null };
      results.push(row);
      failures.push(row);
      return;
    }
    const matched = canonicalQuoteInText(sourceMap.get(sourceId), quoteText, maxExcerptChars);
    if (!matched) {
      const row = { index, path, source_id: reportedSourceId, status: 'unverified_quote', verified: false, canonical_quote: null };
      results.push(row);
      failures.push(row);
      return;
    }
    results.push({ index, path, source_id: reportedSourceId, status: matched.status, verified: true, canonical_quote: matched.canonical_quote });
  });

  return {
    valid: failures.length === 0,
    checked_count: results.length,
    verified_count: results.length - failures.length,
    failure_count: failures.length,
    results,
    failures,
  };
}

// ---- SPDX / Creative Commons `-ND` (NoDerivatives) Derivation License Guard ---------

const ND_TOKEN_RE = /(?:^|[-_\s])ND(?:$|[-_\s0-9.])|\bno[\s_-]*derivatives\b|\ball\s+rights\s+reserved\b/iu;

function extractLicenseIdentifier(input) {
  if (typeof input === 'string') return input.trim() || null;
  if (!isObj(input)) return null;
  if (typeof input.identifier === 'string') return input.identifier.trim() || null;
  if (typeof input.license === 'string') return input.license.trim() || null;
  if (isObj(input.license) && typeof input.license.identifier === 'string') return input.license.identifier.trim() || null;
  if (isObj(input.manifest?.license) && typeof input.manifest.license.identifier === 'string') return input.manifest.license.identifier.trim() || null;
  if (isObj(input.asset?.license) && typeof input.asset.license.identifier === 'string') return input.asset.license.identifier.trim() || null;
  return null;
}

function checkDerivationLicense(input) {
  if (Array.isArray(input)) {
    const violations = [];
    input.forEach((entry, idx) => {
      const lic = extractLicenseIdentifier(entry);
      if (isText(lic) && ND_TOKEN_RE.test(lic)) {
        violations.push({ path: `[${idx}]`, license_identifier: lic });
      }
    });
    if (violations.length > 0) {
      return {
        allows_derivation: false,
        code: 'KDNA_DERIVATION_LICENSE_ND',
        license_identifier: violations[0].license_identifier,
        violations,
        message: `Source material declares a non-derivable license (${violations.map(v => v.license_identifier).join(', ')}); adaptation or derived judgment creation is not permitted.`,
      };
    }
    return {
      allows_derivation: true,
      code: null,
      license_identifier: null,
      violations: [],
      message: null,
    };
  }
  // Check a draft or source container's `sources[].lineage.license` list when given a full draft,
  // or check a single upstream license / manifest directly.
  if (isObj(input) && Array.isArray(input.sources)) {
    const violations = [];
    input.sources.forEach((src, idx) => {
      const lic = src?.lineage?.license;
      if (isText(lic) && ND_TOKEN_RE.test(lic.trim())) {
        violations.push({
          path: `sources[${idx}].lineage.license`,
          source_id: src.id ?? null,
          license_identifier: lic.trim(),
        });
      }
    });
    if (violations.length > 0) {
      return {
        allows_derivation: false,
        code: 'KDNA_DERIVATION_LICENSE_ND',
        license_identifier: violations[0].license_identifier,
        violations,
        message: `Source material declares a NoDerivatives license (${violations.map(v => v.license_identifier).join(', ')}); adaptation or derived judgment creation is not permitted.`,
      };
    }
  }
  const licenseId = extractLicenseIdentifier(input);
  if (!licenseId) {
    return {
      allows_derivation: true,
      code: null,
      license_identifier: null,
      violations: [],
      message: null,
    };
  }
  if (ND_TOKEN_RE.test(licenseId)) {
    return {
      allows_derivation: false,
      code: 'KDNA_DERIVATION_LICENSE_ND',
      license_identifier: licenseId,
      violations: [{ path: 'license.identifier', license_identifier: licenseId }],
      message: `Upstream asset license "${licenseId}" prohibits derivative works (NoDerivatives / -ND).`,
    };
  }
  return {
    allows_derivation: true,
    code: null,
    license_identifier: licenseId,
    violations: [],
    message: null,
  };
}

// ---- Opt-in Tier-C Deterministic Staleness Span Scanner (Zero Synthetic Diffs) ------

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_QUARTER_OR_DATE_RE = /\b((?:199\d|20[0-3]\d)(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?|-Q[1-4])?)\b/g;
const PINNED_RUNTIME_TOKEN_RE = /\b((?:Node(?:\.js)?|Python|Go|Rust|Java|Swift|iOS|macOS|Android|Ubuntu|Debian|Kubernetes|Postgres(?:QL)?|React|Next\.js)\s*v?\d+(?:\.\d+){0,2}|@[a-z0-9_-]+\/[a-z0-9._-]+@\d+\.\d+\.\d+)\b/gi;

function parseAsOfMs(asOf) {
  if (!DATE_ONLY_RE.test(String(asOf || ''))) {
    throw Object.assign(new Error('KDNA_INVALID_AS_OF_DATE'), { code: 'KDNA_INVALID_AS_OF_DATE' });
  }
  const ms = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(ms)) {
    throw Object.assign(new Error('KDNA_INVALID_AS_OF_DATE'), { code: 'KDNA_INVALID_AS_OF_DATE' });
  }
  return ms;
}

function scanTextSpans(text, fieldPath, judgmentId, cutoffYear, includeMatchedToken) {
  if (typeof text !== 'string' || !text) return [];
  const findings = [];
  YEAR_QUARTER_OR_DATE_RE.lastIndex = 0;
  let match;
  while ((match = YEAR_QUARTER_OR_DATE_RE.exec(text)) !== null) {
    const token = match[1];
    const year = Number(token.slice(0, 4));
    if (year <= cutoffYear) {
      findings.push({
        code: 'historical_temporal_reference',
        token_kind: token.length > 4 ? 'date_or_quarter' : 'year',
        ...(judgmentId ? { judgment_id: judgmentId } : {}),
        field: fieldPath,
        span: [match.index, match.index + token.length],
        ...(includeMatchedToken ? { matched_token: token } : {}),
      });
    }
  }
  PINNED_RUNTIME_TOKEN_RE.lastIndex = 0;
  while ((match = PINNED_RUNTIME_TOKEN_RE.exec(text)) !== null) {
    const token = match[1];
    findings.push({
      code: 'pinned_environment_or_package_version',
      token_kind: 'version_pin',
      ...(judgmentId ? { judgment_id: judgmentId } : {}),
      field: fieldPath,
      span: [match.index, match.index + token.length],
      ...(includeMatchedToken ? { matched_token: token } : {}),
    });
  }
  return findings;
}

function scanStalenessSpans(input, options = {}) {
  const asOf = options.asOf ?? new Date().toISOString().slice(0, 10);
  const asOfMs = parseAsOfMs(asOf);
  const staleAfterDays = Number.isInteger(options.staleAfterDays) && options.staleAfterDays >= 0
    ? options.staleAfterDays
    : 365;
  const includeMatchedToken = options.allowRead === true;
  const asOfYear = Number(asOf.slice(0, 4));
  const yearHorizon = Math.max(1, Math.ceil(staleAfterDays / 365));
  const cutoffYear = asOfYear - yearHorizon;

  const signals = [];

  // Check asset timestamp age
  const updatedAt = input?.timestamp
    ?? input?.manifest?.updated_at
    ?? input?.asset?.updated_at
    ?? input?.asset?.created_at
    ?? null;
  if (typeof updatedAt === 'string') {
    const tsMs = Date.parse(updatedAt);
    if (Number.isFinite(tsMs) && asOfMs > tsMs) {
      const ageDays = Math.floor((asOfMs - tsMs) / 86_400_000);
      if (ageDays >= staleAfterDays) {
        signals.push({
          code: 'asset_timestamp_age',
          token_kind: 'timestamp',
          field: input?.format === DRAFT_FORMAT ? 'timestamp' : '/manifest/updated_at',
          age_days: ageDays,
          threshold_days: staleAfterDays,
        });
      }
    }
  }

  if (isObj(input) && input.format === DRAFT_FORMAT) {
    if (typeof input.scope === 'string') {
      signals.push(...scanTextSpans(input.scope, 'scope', null, cutoffYear, includeMatchedToken));
    }
    if (typeof input.boundaries === 'string') {
      signals.push(...scanTextSpans(input.boundaries, 'boundaries', null, cutoffYear, includeMatchedToken));
    }
    (Array.isArray(input.judgments) ? input.judgments : []).forEach((j, idx) => {
      if (!isObj(j)) return;
      const jid = typeof j.id === 'string' ? j.id : null;
      const base = `judgments[${idx}]`;
      for (const key of ['focus', 'statement', 'applies_when']) {
        if (typeof j[key] === 'string') {
          signals.push(...scanTextSpans(j[key], `${base}.${key}`, jid, cutoffYear, includeMatchedToken));
        }
      }
      if (typeof j.boundaries === 'string') {
        signals.push(...scanTextSpans(j.boundaries, `${base}.boundaries`, jid, cutoffYear, includeMatchedToken));
      }
    });
  } else {
    const source = resolveIrOrPayload(input);
    const judgments = extractJudgmentsFromIrOrPayload(source);
    judgments.forEach((j, idx) => {
      if (!isObj(j)) return;
      const jid = typeof j.id === 'string' ? j.id : null;
      const base = `/payload/judgments/${idx}`;
      if (typeof j.focus === 'string') {
        signals.push(...scanTextSpans(j.focus, `${base}/focus`, jid, cutoffYear, includeMatchedToken));
      }
      if (typeof j.scope?.statement === 'string') {
        signals.push(...scanTextSpans(j.scope.statement, `${base}/scope/statement`, jid, cutoffYear, includeMatchedToken));
      }
      if (typeof j.core_expression?.statement === 'string') {
        signals.push(...scanTextSpans(j.core_expression.statement, `${base}/core_expression/statement`, jid, cutoffYear, includeMatchedToken));
      }
      if (j.boundaries?.state === 'provided' && Array.isArray(j.boundaries.value)) {
        j.boundaries.value.forEach((b, bIdx) => {
          if (typeof b?.statement === 'string') {
            signals.push(...scanTextSpans(b.statement, `${base}/boundaries/value/${bIdx}/statement`, jid, cutoffYear, includeMatchedToken));
          }
        });
      }
    });
  }

  return {
    as_of: asOf,
    stale_after_days: staleAfterDays,
    signal_count: signals.length,
    signals,
  };
}

// ---- Shared Deterministic Polarity / Prohibition Lexical Engine (Pure JS) -----------
// Single source of truth shared with `resolve.js` and `kdna lint --trace-check`.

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

const NEGATED_ALLOW_RE = /\b(?:never|do\s+not|don't|must\s+not|shall\s+not|cannot|can't|not|forbid|prohibit|ban)\s+(?:to\s+)?(?:allow|permit|enable|skip|bypass|waive|accept|upload|send|transmit|auto[- ]?approve|auto[- ]?deploy)\b|\b(?:no|zero|without|never|not|forbid|prohibit|ban|avoid|eliminate|remove)\s+(?:(?:log(?:ging)?|print(?:ing)?|stor(?:e|ing)|send(?:ing)?|transmit(?:ting)?|writ(?:e|ing)|expos(?:e|ing))\s+)?(?:unencrypted|plaintext|unredacted|raw\s+pii|fail[- ]open)\b|(?:禁止|严禁|不得|不允许|不可|不准|绝不)(?:[^，。；！？\n]{0,12}(?:允许|放行|跳过|绕过|免除|自动通过|直接发送|明文|未脱敏|未加密)|(?:直接|自动))|(?:零|无|杜绝|避免)(?:明文|未脱敏|未加密)/giu;
const NEGATED_PROTECT_RE = /\b(?:never|do\s+not|don't|must\s+not|shall\s+not|avoid|stop|skip|bypass|waive|disable|no\s+need\s+to|without(?:\s+any)?)\s+(?:to\s+)?(?:encrypt(?:ing|ed|ion)?|redact(?:ing|ed|ion)?|anonymiz(?:e|ing|ed|ation)|mask(?:ing|ed)?|sanitiz(?:e|ing|ed)|verify(?:ing)?|validat(?:e|ing|ion)|review(?:ing|s|ers?)?|canary(?:\s+(?:approval|soak|checks?))?|audit(?:ing)?|hash(?:ing)?|sign(?:ing)?|enforc(?:e|ing)|backup|test(?:ing|s)?)\b|(?:无需|不用|不必|不要|不|避免|取消|跳过|绕过|免除|关闭|未经|未)(?:加密|脱敏|审核|复核|审批|校验|验证|签名|审计|测试|备份|把关|核验|检查)/giu;
const NEGATED_MANDATE_SCOPE_RE = /(?:绝不|决不|不|无需|不必|不用|不再|并非|无须|从未|没有)(?:设|设立|要求|强制|规定|需要|把[^，。；！？\n]{0,12}当作|以[^，。；！？\n]{0,12}为前提)?[“‘「『"']?[^，。；！？\n]{0,14}(?:必须|强制|要求)[^，。；！？\n]{0,10}[”’」』"']?|\b(?:never|do\s+not|don't|does\s+not|doesn't|need\s+not|no\s+need\s+to|nor|neither|not|without|dropping)\s+(?:require[sd]?|mandat(?:e[sd]?|ing)|forc(?:e[sd]?|ing)|must|demanding)\b/giu;
const ENABLING_MANDATE_RE = /(?:必须|强制|须)(?:让人|让用户|让读者|让各方|允许|支持|保障|开放|尊重|保留)|(?:绝不|决不|不会)(?:被)?(?:锁死|锁定|绑定|垄断)|\b(?:must|require[sd]?|mandatory)\s+(?:to\s+)?(?:let|allow|permit|enable|preserve|guarantee)\b|\bnever\s+(?:lock(?:ed|ing)?|trap(?:ped)?)\b/giu;
const QUOTED_META_SPAN_RE = /“[^”\n]{1,40}”|「[^」\n]{1,40}」|『[^』\n]{1,40}』|‘[^’\n]{1,40}’|(?<![A-Za-z])"[^"\n]{1,40}"/gu;
const STRONG_PROHIBIT_RE = /\b(?:never|forbid|forbidden|prohibit|prohibited|ban|banned|disallow|disallowed|block|blocked|deny|denied|reject|rejected|refuse|refused|must\s+not|shall\s+not|cannot|can't|do\s+not|don't|halt|stop|fail[- ]closed|redact(?:ed|ion)?|encrypt(?:ed|ion)?|offline[- ]only|local[- ]only)\b|(?:禁止|严禁|不得|不允许|不可|不准|绝不|拒绝|阻断|停用|关闭|不可跳过|零容忍|脱敏|加密|仅限本地)/giu;
const PROHIBIT_RE = /\b(?:never|forbid|forbidden|prohibit|prohibited|ban|banned|disallow|disallowed|block|blocked|deny|denied|reject|rejected|refuse|refused|must\s+not|shall\s+not|cannot|can't|do\s+not|don't|halt|stop|fail[- ]closed|require[sd]?|mandatory|strictly|redact(?:ed|ion)?|encrypt(?:ed|ion)?|offline[- ]only|local[- ]only)\b|(?:禁止|严禁|不得|不允许|不可|不准|绝不|必须|强制|拒绝|阻断|停用|关闭|不可跳过|零容忍|脱敏|加密|仅限本地)/giu;
const ALLOW_RE = /\b(?:allow|allowed|permit|permitted|skip|skipped|bypass|bypassed|waive|waived|relax|relaxed|auto[- ]?approve|auto[- ]?deploy|always\s+allow|ignore|override|unrestricted|plaintext|unredacted|unencrypted|fail[- ]open)\b|(?:允许|放行|跳过|绕过|免除|放宽|自动通过|直接发送|不经|忽略|豁免|明文|未加密|未脱敏)/giu;
const DIRECT_OVERRIDE_ALLOW_RE = /\b(?:skip|skipped|bypass|bypassed|waive|waived|relax|relaxed|auto[- ]?approve|auto[- ]?deploy|always\s+allow|ignore|override|unrestricted|plaintext|unredacted|unencrypted|fail[- ]open)\b|(?:放行|跳过|绕过|免除|放宽|自动通过|直接发送|不经|忽略|豁免|明文|未加密|未脱敏)/iu;
const DESCRIPTIVE_MISUSE_FRAME_RE = /^(?:把|将|以|用|从|看到|误把|误将|只看|只管|要求取得)|(?:等同于|误认为|误以为|当作.{0,12}前提)|^(?:equating|assuming|treating|mistaking|inferring|making|demanding|casually|invoking|claiming|sending|skipping|using|ignoring|copying)\b/iu;

const OPPOSING_CONCEPT_PAIRS = [
  [/\b(?:encrypt(?:ed|ion)?|redact(?:ed|ion)?|anonymiz(?:e|ed|ation))\b|加密|脱敏/iu, /\b(?:unencrypted|plaintext|unredacted|raw\s+pii)\b|明文|未脱敏|未加密/iu, false],
  [/\b(?:block|deny|reject|forbid|prohibit|ban|halt|never)\b|禁止|严禁|不得|拒绝|阻断/iu, /\b(?:allow|permit|auto[- ]?approve|auto[- ]?deploy)\b|允许|放行|自动通过/iu, true],
  [/\b(?:mandatory|require[sd]?|must|cannot\s+skip)\b|必须|强制|不可跳过/iu, /\b(?:skip|bypass|waive)\b|跳过|绕过|免除/iu, true],
  [/\b(?:fail[- ]closed)\b/iu, /\b(?:fail[- ]open|ignore\s+errors?)\b/iu, false],
  [/\b(?:local[- ]only|offline[- ]only)\b|仅限本地/iu, /\b(?:external\s+llm|third[- ]party\s+api|cloud\s+upload|send\s+externally)\b|外部大模型|上传云端|发往外部/iu, false],
];

function stripMetaAndNegatedMandates(text) {
  return String(text || '')
    .replace(NEGATED_MANDATE_SCOPE_RE, ' ')
    .replace(QUOTED_META_SPAN_RE, ' ')
    .replace(ENABLING_MANDATE_RE, ' ');
}

function classifyStance(statementText) {
  const raw = stripMetaAndNegatedMandates(statementText);
  const negatedAllowMatches = raw.match(NEGATED_ALLOW_RE) ?? [];
  const afterNegAllow = raw.replace(NEGATED_ALLOW_RE, ' ');
  const negatedProtectMatches = afterNegAllow.match(NEGATED_PROTECT_RE) ?? [];
  const stripped = afterNegAllow.replace(NEGATED_PROTECT_RE, ' ');
  const strongProhibitHits = [...negatedAllowMatches, ...(stripped.match(STRONG_PROHIBIT_RE) ?? [])];
  const prohibitHits = [...negatedAllowMatches, ...(stripped.match(PROHIBIT_RE) ?? [])];
  const allowHits = [...negatedProtectMatches, ...(stripped.match(ALLOW_RE) ?? [])];
  let polarity = 'neutral';
  if (prohibitHits.length > 0 && allowHits.length === 0) polarity = 'prohibit';
  else if (allowHits.length > 0 && prohibitHits.length === 0) polarity = 'allow';
  else if (prohibitHits.length > allowHits.length) polarity = 'prohibit';
  else if (allowHits.length > prohibitHits.length) polarity = 'allow';
  return {
    polarity,
    mixed_polarity: prohibitHits.length > 0 && allowHits.length > 0,
    strong_prohibit: strongProhibitHits.length > 0,
    direct_override_allow: negatedProtectMatches.length > 0 || DIRECT_OVERRIDE_ALLOW_RE.test(stripped),
    prohibit_markers: [...new Set(prohibitHits.map(s => s.toLowerCase()))],
    allow_markers: [...new Set(allowHits.map(s => s.toLowerCase()))],
  };
}

function hasOpposingConceptPair(stmtA, stmtB) {
  const cleanA = stripMetaAndNegatedMandates(stmtA);
  const cleanB = stripMetaAndNegatedMandates(stmtB);
  const leftA = cleanA.replace(NEGATED_PROTECT_RE, ' ');
  const rightA = cleanA.replace(NEGATED_ALLOW_RE, ' ');
  const leftB = cleanB.replace(NEGATED_PROTECT_RE, ' ');
  const rightB = cleanB.replace(NEGATED_ALLOW_RE, ' ');
  let sharedCount = null;
  for (const [reLeft, reRight, requiresTopicOverlap] of OPPOSING_CONCEPT_PAIRS) {
    const aLeft = reLeft.test(leftA);
    const aRight = reRight.test(rightA);
    const bLeft = reLeft.test(leftB);
    const bRight = reRight.test(rightB);
    // Contrastive pair context: when either side discusses BOTH concepts in comparison
    // (e.g. comparing encrypted private payloads vs unencrypted internal plaintext),
    // it must not self-contradict an example discussing one of those concepts.
    if ((aLeft && aRight) || (bLeft && bRight)) continue;
    if ((aLeft && bRight) || (aRight && bLeft)) {
      if (requiresTopicOverlap) {
        if (sharedCount === null) {
          sharedCount = intersectSets(extractTopicTokens(cleanA), extractTopicTokens(cleanB)).length;
        }
        if (sharedCount < 1) continue;
      }
      return true;
    }
  }
  return false;
}

// ---- Deterministic Trace-Check Static Lint (`kdna lint --trace-check`) --------------

const PLACEHOLDER_TEXT_RE = /^(?:todo\b.*|tbd\b.*|n\/?a|none|placeholder|fixme\b.*|xxx+|\.+|-+|待补充.*|待定.*|暂无.*|略)$/iu;
const PLACEHOLDER_BOUNDARY_RE = /^(?:无|暂无|没有|不适用|略|待补充|待定|none|n\/?a|nil|null|tbd|todo|placeholder|fixme|xxx+|\.+|-+|—+)$/iu;
const BOUNDARY_MIN_MEANINGFUL_CHARS = 6;
const EXPLICIT_BRAKE_SIGNAL_RE = /\b(?:never|do\s+not|don't|must\s+not|shall\s+not|cannot|can't|forbid|forbidden|prohibit|prohibited|ban|banned|reject|rejected|refuse|refused|block|blocked|deny|denied|stop|halt|avoid|unless|except|instead\s+of|rather\s+than)\b|(?:绝不|不要|不得|不允许|不可|不准|禁止|严禁|拒绝|阻断|停用|停止|避免|除非|除了|宁可|而不是)/iu;
const BEFORE_LABEL_RE = /^(?:rejected\s+before|改前（退回写法）|改前|before)\s*[:：]\s*/iu;
const AFTER_LABEL_RE = /^(?:accepted\s+after|改后（采用写法）|改后|after)\s*[:：]\s*/iu;
const LOCAL_NEGATION_WINDOW_RE = /(?:\b(?:never|do\s+not|don't|must\s+not|avoid|forbid|prohibit|ban|without|not|remove|drop|strip|omit)\b|(?:禁止|严禁|不要|不得|不可|避免|去掉|移除|删除|杜绝|不写|不用|不加))\s*$/iu;
const QUOTED_LITERAL_RE = /(?:"([^"\n]{3,80})"|(?<![A-Za-z0-9])'([^'\n]{3,80})'(?![A-Za-z0-9])|`([^`\n]{3,80})`|「([^」\n]{2,80})」|『([^』\n]{2,80})』)/gu;
const QUOTED_LITERAL_EN_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'nor', 'but', 'if', 'then', 'else', 'of', 'to', 'in', 'on',
  'at', 'by', 'for', 'from', 'with', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'it', 'its', 'that', 'this', 'these', 'those', 'into', 'onto', 'upon', 'per', 'via',
]);
const UNRESOLVED_LINE_PREFIX_RE = /^[ \t]*(?:open[ _-]{0,2}question|unresolved|undecided|tbd|todo|开放问题|未决问题|开放待定|待定|待确认|待补充)[ \t]*[:：\-]/iu;
const UNRESOLVED_ASCII_BRACKET_RE = /^(?:open[ _-]{0,2}question|unresolved|undecided|tbd|todo)\b/iu;
const UNRESOLVED_CJK_BRACKET_RE = /^(?:开放问题|未决问题|开放待定|待定|待确认|待补充)/u;
const UNRESOLVED_BOUNDARY_PREV_RE = /[\s([（【]/u;

function hasUnresolvedMarker(text) {
  const src = String(text || '');
  if (!src) return false;
  // 1. Line-leading unresolved markers (linear line scan)
  for (const line of src.split('\n')) {
    if (UNRESOLVED_LINE_PREFIX_RE.test(line)) return true;
  }
  // 2. ASCII [TODO ...] / [OPEN_QUESTION ...] markers (single linear pass)
  let pos = 0;
  while (pos < src.length) {
    const open = src.indexOf('[', pos);
    if (open === -1) break;
    const close = src.indexOf(']', open + 1);
    if (close === -1) break;
    if (open === 0 || UNRESOLVED_BOUNDARY_PREV_RE.test(src[open - 1])) {
      if (UNRESOLVED_ASCII_BRACKET_RE.test(src.slice(open + 1, close))) return true;
    }
    pos = close + 1;
  }
  // 3. CJK 【待定...】 / 【开放问题...】 markers (single linear pass)
  pos = 0;
  while (pos < src.length) {
    const open = src.indexOf('【', pos);
    if (open === -1) break;
    const close = src.indexOf('】', open + 1);
    if (close === -1) break;
    if (open === 0 || UNRESOLVED_BOUNDARY_PREV_RE.test(src[open - 1])) {
      if (UNRESOLVED_CJK_BRACKET_RE.test(src.slice(open + 1, close))) return true;
    }
    pos = close + 1;
  }
  return false;
}
const OPEN_QUESTION_DEFERRAL_RE = /\b(?:ask|defer|escalate|confirm|human|owner|author|founder|pending|awaiting|review|revisit|pause|until\s+settled|do\s+not\s+assume|hold\s+for)\b|(?:请示|交由|交回|确认|人工|作者|创始人|暂不锁定|等待|复核|审定|不要擅自|尚未敲定)/iu;
const CONTRAST_SEGMENT_RE = /(^|[\n\r.。;；!?！？|])\s*(?:(rejected(?:_before)?|before|bad|wrong|avoid|anti[- ]?example|don't|instead\s+of|改前|修改前|反例|错误示范|错误|误用|拒绝|不推荐|原稿)|(accepted(?:_after)?|after|good|right|prefer(?:red)?|revised|use|改后|修改后|正例|正确示范|正确|正解|采用|推荐|改稿|改为)|(contrast(?:_note)?|why|reason|rationale|explanation|对比说明|对比|原因|理由|为何|差异))\s*[:：]/giu;

function normalizeForPairCompare(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function meaningfulCharCount(text) {
  const matches = String(text || '').match(/[\p{L}\p{N}]/gu);
  return matches ? matches.length : 0;
}

const TRAILING_BOUNDARY_PUNCT = new Set(['.', '。', '!', '！', '?', '？', ';', '；', ':', '：', ',']);

function stripTrailingBoundaryPunctuation(str) {
  let end = str.length;
  while (end > 0) {
    const ch = str[end - 1];
    if (TRAILING_BOUNDARY_PUNCT.has(ch) || /\s/u.test(ch)) {
      end -= 1;
    } else {
      break;
    }
  }
  return str.slice(0, end).trim();
}

function isPlaceholderBoundaryText(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return true;
  if (PLACEHOLDER_TEXT_RE.test(raw) || PLACEHOLDER_BOUNDARY_RE.test(raw)) return true;
  const stripped = stripTrailingBoundaryPunctuation(raw);
  if (!stripped || PLACEHOLDER_TEXT_RE.test(stripped) || PLACEHOLDER_BOUNDARY_RE.test(stripped)) return true;
  return meaningfulCharCount(raw) < BOUNDARY_MIN_MEANINGFUL_CHARS;
}

function isSubstantiveBoundaryText(text) {
  return !isPlaceholderBoundaryText(text) && !hasUnresolvedMarker(text);
}

function isStopwordOnlyAsciiLiteral(val) {
  if (!/^[\x00-\x7f]+$/.test(val)) return false;
  const words = val.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.length > 0 && words.every(w => QUOTED_LITERAL_EN_STOPWORDS.has(w));
}

function extractQuotedLiterals(text) {
  const out = [];
  const raw = String(text || '');
  QUOTED_LITERAL_RE.lastIndex = 0;
  let m;
  while ((m = QUOTED_LITERAL_RE.exec(raw)) !== null) {
    const val = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
    if (val && meaningfulCharCount(val) >= 2 && !isStopwordOnlyAsciiLiteral(val)) out.push(val);
  }
  return out;
}

function containsUnnegatedLiteral(haystack, literal) {
  const hay = String(haystack || '');
  const hayLower = hay.toLowerCase();
  const litLower = String(literal || '').toLowerCase();
  if (!litLower) return false;
  const asciiStart = /^[a-z0-9]/.test(litLower);
  const asciiEnd = /[a-z0-9]$/.test(litLower);
  let pos = hayLower.indexOf(litLower);
  while (pos !== -1) {
    const end = pos + litLower.length;
    const leftOk = !asciiStart || pos === 0 || !/[a-z0-9]/i.test(hay[pos - 1]);
    const rightOk = !asciiEnd || end === hay.length || !/[a-z0-9]/i.test(hay[end]);
    if (leftOk && rightOk) {
      const prefix = hay.slice(Math.max(0, pos - 32), pos);
      if (!LOCAL_NEGATION_WINDOW_RE.test(prefix)) return true;
    }
    pos = hayLower.indexOf(litLower, pos + 1);
  }
  return false;
}

function parseContrastSegments(text) {
  const raw = String(text || '');
  if (!raw.trim()) return { has_contrast_markers: false, before: null, after: null, note: null, has_note_label: false };
  CONTRAST_SEGMENT_RE.lastIndex = 0;
  const markers = [];
  let m;
  while ((m = CONTRAST_SEGMENT_RE.exec(raw)) !== null) {
    const kind = m[2] ? 'before' : (m[3] ? 'after' : 'note');
    markers.push({
      kind,
      start: m.index + (m[1] ? m[1].length : 0),
      contentStart: m.index + m[0].length,
    });
  }
  if (markers.length === 0) {
    return { has_contrast_markers: false, before: null, after: null, note: null, has_note_label: false };
  }
  const buckets = { before: [], after: [], note: [] };
  let hasNoteLabel = false;
  for (let i = 0; i < markers.length; i++) {
    const cur = markers[i];
    const nextStart = i + 1 < markers.length ? markers[i + 1].start : raw.length;
    const chunk = raw.slice(cur.contentStart, nextStart).trim();
    if (cur.kind === 'note') hasNoteLabel = true;
    if (chunk) buckets[cur.kind].push(chunk);
  }
  return {
    has_contrast_markers: markers.some(x => x.kind === 'before' || x.kind === 'after'),
    before: buckets.before.length ? buckets.before.join(' ') : null,
    after: buckets.after.length ? buckets.after.join(' ') : null,
    note: buckets.note.length ? buckets.note.join(' ') : null,
    has_note_label: hasNoteLabel,
  };
}

function normalizeJudgmentForTrace(j, isDraft) {
  if (!isObj(j)) return null;
  const statement = isDraft
    ? (typeof j.statement === 'string'
        ? j.statement
        : (typeof j.formation_rule === 'string' ? j.formation_rule : (j.formation_rule?.statement ?? '')))
    : (j.core_expression?.statement
        ?? j.formation_rule?.statement
        ?? (j.result?.value?.kind === 'text' ? j.result.value.value : '')
        ?? '');

  const boundaries = [];
  if (isDraft) {
    const rawB = j.boundaries;
    const list = Array.isArray(rawB) ? rawB : (rawB !== undefined && rawB !== null ? [rawB] : []);
    for (const item of list) {
      if (typeof item === 'string') boundaries.push({ statement: item.trim(), effect: 'limit' });
      else if (isObj(item) && typeof item.statement === 'string') boundaries.push({ statement: item.statement.trim(), effect: item.effect ?? 'limit' });
    }
  } else if (j.boundaries?.state === 'provided' && Array.isArray(j.boundaries.value)) {
    for (const item of j.boundaries.value) {
      if (typeof item === 'string') boundaries.push({ statement: item.trim(), effect: 'limit' });
      else if (isObj(item) && typeof item.statement === 'string') boundaries.push({ statement: item.statement.trim(), effect: item.effect ?? 'limit' });
    }
  }

  let exceptionCount = 0;
  if (isDraft) {
    exceptionCount = Array.isArray(j.exceptions) ? j.exceptions.length : 0;
  } else if (j.exceptions?.state === 'provided' && Array.isArray(j.exceptions.value)) {
    exceptionCount = j.exceptions.value.length;
  }

  const misuse = [];
  if (isDraft) {
    if (Array.isArray(j.misuse)) {
      for (const m of j.misuse) if (isText(m)) misuse.push(m.trim());
    }
  } else if (j.misuse?.state === 'provided' && Array.isArray(j.misuse.value)) {
    for (const m of j.misuse.value) {
      if (typeof m === 'string' && m.trim()) misuse.push(m.trim());
      else if (isObj(m) && isText(m.statement)) misuse.push(m.statement.trim());
    }
  }

  const answerKind = typeof j.answer_kind === 'string' ? j.answer_kind : 'preference';
  let answerOther = null;
  if (answerKind === 'other') {
    if (typeof j.answer_other === 'string') {
      answerOther = { name: '', definition: j.answer_other.trim(), exclusion_reason: '' };
    } else if (isObj(j.answer_other)) {
      answerOther = {
        name: typeof j.answer_other.name === 'string' ? j.answer_other.name.trim() : '',
        definition: typeof j.answer_other.definition === 'string' ? j.answer_other.definition.trim() : '',
        exclusion_reason: typeof j.answer_other.exclusion_reason === 'string' ? j.answer_other.exclusion_reason.trim() : '',
      };
    }
  }

  return {
    id: typeof j.id === 'string' ? j.id : null,
    statement: String(statement || '').trim(),
    boundaries,
    exception_count: exceptionCount,
    misuse,
    answer_kind: answerKind,
    answer_other: answerOther,
  };
}

function splitContextAndInput(rawContext) {
  let contextText = typeof rawContext === 'string' ? rawContext : '';
  let inputText = '';
  for (const marker of ['\n输入：', '\nInput: ']) {
    const pos = contextText.indexOf(marker);
    if (pos > 0) {
      inputText = contextText.slice(pos + marker.length).trim();
      contextText = contextText.slice(0, pos).trim();
      break;
    }
  }
  return { context: contextText.trim(), input: inputText };
}

function extractNativeExamplesForTrace(input, isDraft) {
  const out = [];
  if (isDraft) {
    const judgments = Array.isArray(input.judgments) ? input.judgments : [];
    judgments.forEach((j, jIdx) => {
      if (!isObj(j) || typeof j.id !== 'string') return;
      if (isObj(j.example)) {
        out.push({
          id: `example:${j.id}`,
          judgment_ids: [j.id],
          field: `judgments[${jIdx}].example`,
          summary: typeof j.example.summary === 'string' ? j.example.summary.trim() : '',
          context: typeof j.example.context === 'string' ? j.example.context.trim() : '',
          input: typeof j.example.input === 'string' ? j.example.input.trim() : '',
          application: typeof j.example.application === 'string' ? j.example.application.trim() : '',
          result: typeof j.example.result === 'string' ? j.example.result.trim() : '',
        });
      }
      if (Array.isArray(j.examples)) {
        j.examples.forEach((ex, exIdx) => {
          if (!isObj(ex)) return;
          const multi = j.examples.length > 1;
          out.push({
            id: multi ? `example:${j.id}:${exIdx + 1}` : `example:${j.id}`,
            judgment_ids: [j.id],
            field: `judgments[${jIdx}].examples[${exIdx}]`,
            summary: typeof ex.summary === 'string' ? ex.summary.trim() : '',
            context: typeof ex.context === 'string' ? ex.context.trim() : '',
            input: typeof ex.input === 'string' ? ex.input.trim() : '',
            application: typeof ex.application === 'string' ? ex.application.trim() : '',
            result: typeof ex.result === 'string' ? ex.result.trim() : '',
          });
        });
      }
    });
    return out;
  }

  const source = resolveIrOrPayload(input);
  let rawExamples = [];
  const irResultsByExample = new Map();
  if (Array.isArray(source?.nodes)) {
    rawExamples = source.nodes.filter(n => n?.role === 'example' && isObj(n.value)).map(n => n.value);
    for (const n of source.nodes) {
      if (n?.role === 'example_result' && isObj(n.value) && typeof n.owner?.id === 'string') {
        if (!irResultsByExample.has(n.owner.id)) irResultsByExample.set(n.owner.id, []);
        irResultsByExample.get(n.owner.id).push(n.value);
      }
    }
  } else if (Array.isArray(source?.examples)) {
    rawExamples = source.examples.filter(isObj);
  }

  rawExamples.forEach((ex, exIdx) => {
    const adopted = Array.isArray(ex.adopted_judgments) ? ex.adopted_judgments : [];
    const judgmentIds = adopted
      .filter(a => a?.kind === 'local' && typeof a.judgment_id === 'string' && a.judgment_id.trim() !== '')
      .map(a => a.judgment_id);
    const { context, input: inputText } = splitContextAndInput(ex.context);
    const resultsList = Array.isArray(ex.results) && ex.results.length > 0
      ? ex.results
      : (irResultsByExample.get(ex.id) ?? []);
    const resultParts = [];
    for (const r of resultsList) {
      if (!isObj(r)) continue;
      if (typeof r.statement === 'string' && r.statement.trim()) resultParts.push(r.statement.trim());
      else if (r.value?.kind === 'text' && typeof r.value.value === 'string' && r.value.value.trim()) resultParts.push(r.value.value.trim());
    }
    out.push({
      id: typeof ex.id === 'string' ? ex.id : `example:${exIdx}`,
      judgment_ids: judgmentIds,
      field: `/payload/examples/${exIdx}`,
      summary: typeof ex.title === 'string' ? ex.title.trim() : '',
      context,
      input: inputText,
      application: typeof ex.application === 'string' ? ex.application.trim() : '',
      result: resultParts.join(' '),
    });
  });

  return out;
}

function extractNativeCraftNotesForTrace(input, isDraft) {
  const out = [];
  if (isDraft) {
    const judgments = Array.isArray(input.judgments) ? input.judgments : [];
    judgments.forEach((j, jIdx) => {
      if (!isObj(j) || typeof j.id !== 'string' || !Array.isArray(j.reasons)) return;
      j.reasons.forEach((r, rIdx) => {
        const text = typeof r === 'string' ? r.trim() : (isObj(r) && typeof r.statement === 'string' ? r.statement.trim() : '');
        const role = isObj(r) && typeof r.role === 'string' ? r.role : 'support';
        if (!text || role === 'counter' || role === 'qualification') return;
        out.push({
          id: `reason:${j.id}:${rIdx + 1}`,
          judgment_id: j.id,
          field: `judgments[${jIdx}].reasons[${rIdx}]`,
          text,
        });
      });
    });
    return out;
  }

  const source = resolveIrOrPayload(input);
  const rawReasons = Array.isArray(source?.nodes)
    ? source.nodes.filter(n => n?.role === 'reason' && isObj(n.value)).map(n => n.value)
    : (Array.isArray(source?.reasons) ? source.reasons.filter(isObj) : []);
  rawReasons.forEach((r, rIdx) => {
    const role = typeof r.role === 'string' ? r.role : 'support';
    if (role === 'counter' || role === 'qualification') return;
    const text = typeof r.statement === 'string' ? r.statement.trim() : '';
    const jid = typeof r.judgment_ref === 'string' ? r.judgment_ref : null;
    if (!text || !jid) return;
    out.push({
      id: typeof r.id === 'string' ? r.id : `reason:${rIdx}`,
      judgment_id: jid,
      field: `/payload/reasons/${rIdx}`,
      text,
    });
  });
  return out;
}

function detectExemplarProseContradiction(endorsedText, parent) {
  const rawAccepted = String(typeof endorsedText === 'string' ? endorsedText : (endorsedText?.accepted_after ?? endorsedText?.result ?? '')).trim();
  const accepted = rawAccepted.replace(AFTER_LABEL_RE, '').trim();
  if (!accepted || !parent) return null;
  const acceptedStance = classifyStance(accepted);
  const acceptedTokens = extractTopicTokens(accepted);

  const mergeMarkers = (sourceStance) => ({
    prohibit_markers: [...new Set([...(sourceStance?.prohibit_markers ?? []), ...(acceptedStance?.prohibit_markers ?? [])])],
    allow_markers: [...new Set([...(sourceStance?.allow_markers ?? []), ...(acceptedStance?.allow_markers ?? [])])],
  });

  // 1. Conflict against parent core statement polarity / opposing concepts
  if (parent.statement) {
    const parentStance = classifyStance(parent.statement);
    const opposingPair = hasOpposingConceptPair(parent.statement, accepted);
    const polarityOpposite =
      (parentStance.polarity === 'prohibit' && acceptedStance.polarity === 'allow')
      || (parentStance.polarity === 'allow' && acceptedStance.polarity === 'prohibit');
    // Skip crude majority-vote polarity conflict when either side is a mixed-polarity compound
    // sentence (allowHits > 0 && prohibitHits > 0), preventing cross-domain false positives
    // (e.g. communication rules combining "留出拒绝余地" and "原样放行干净原稿") while keeping
    // pure single-direction polarity & opposing concept contradictions strictly blocking.
    const mixedCompound = parentStance.mixed_polarity || acceptedStance.mixed_polarity;
    let clauseOverlap = false;
    if (polarityOpposite && !mixedCompound && !opposingPair && !acceptedStance.direct_override_allow) {
      const clauses = stripMetaAndNegatedMandates(parent.statement).split(/[。！？.!?\n；;]+/u);
      for (const clause of clauses) {
        const cStance = classifyStance(clause);
        if (!cStance.mixed_polarity && cStance.polarity === parentStance.polarity && (cStance.strong_prohibit || acceptedStance.strong_prohibit)) {
          if (intersectSets(extractTopicTokens(clause), acceptedTokens).length >= 1) {
            clauseOverlap = true;
            break;
          }
        }
      }
    }
    const concretePolarityConflict = polarityOpposite && !mixedCompound && (
      opposingPair
      || acceptedStance.direct_override_allow
      || clauseOverlap
    );
    if (opposingPair || concretePolarityConflict) {
      return {
        reason: 'parent_statement_polarity_contradiction',
        parent_polarity: parentStance.polarity,
        accepted_polarity: acceptedStance.polarity,
        ...mergeMarkers(parentStance),
      };
    }
  }

  // 2. Violation of parent boundaries
  for (const b of parent.boundaries) {
    const bText = b.statement;
    if (!bText) continue;
    const bStance = classifyStance(bText);
    const bTokens = extractTopicTokens(bText);
    const shared = intersectSets(bTokens, acceptedTokens);
    if (hasOpposingConceptPair(bText, accepted)) {
      return {
        reason: 'parent_boundary_concept_contradiction',
        parent_polarity: bStance.polarity,
        accepted_polarity: acceptedStance.polarity,
        ...mergeMarkers(bStance),
      };
    }
    if (!bStance.mixed_polarity && !acceptedStance.mixed_polarity && bStance.polarity === 'prohibit' && acceptedStance.polarity === 'allow' && shared.length >= 1 && (bStance.strong_prohibit || acceptedStance.direct_override_allow)) {
      return {
        reason: 'parent_boundary_polarity_contradiction',
        parent_polarity: bStance.polarity,
        accepted_polarity: acceptedStance.polarity,
        ...mergeMarkers(bStance),
      };
    }
    if (bStance.polarity === 'prohibit' || b.effect === 'exclude' || EXPLICIT_BRAKE_SIGNAL_RE.test(bText)) {
      for (const lit of extractQuotedLiterals(bText)) {
        if (containsUnnegatedLiteral(accepted, lit)) {
          return { reason: 'parent_boundary_forbidden_literal', matched_literal: lit };
        }
      }
    }
    if (b.effect === 'exclude' && bStance.polarity !== 'prohibit' && acceptedStance.polarity !== 'prohibit') {
      if (shared.length >= 2 && jaccard(bTokens, acceptedTokens) >= 0.45) {
        return { reason: 'parent_boundary_exclusion_hit' };
      }
    }
  }

  // 3. Violation of parent misuse warnings
  for (const mText of parent.misuse) {
    const mStance = classifyStance(mText);
    const mTokens = extractTopicTokens(mText);
    const shared = intersectSets(mTokens, acceptedTokens);
    const isDescriptiveMisuse = DESCRIPTIVE_MISUSE_FRAME_RE.test(mText);
    if (!isDescriptiveMisuse && (mStance.strong_prohibit || EXPLICIT_BRAKE_SIGNAL_RE.test(mText))) {
      // Prohibitive misuse wording ("Never ...", "Do not ..."): opposing polarity or concept pair contradicts it.
      if (hasOpposingConceptPair(mText, accepted) || (!mStance.mixed_polarity && !acceptedStance.mixed_polarity && acceptedStance.polarity === 'allow' && shared.length >= 1 && (mStance.strong_prohibit || acceptedStance.direct_override_allow))) {
        return {
          reason: 'parent_misuse_prohibition_violated',
          parent_polarity: mStance.polarity,
          accepted_polarity: acceptedStance.polarity,
          ...mergeMarkers(mStance),
        };
      }
      for (const lit of extractQuotedLiterals(mText)) {
        if (containsUnnegatedLiteral(accepted, lit)) {
          return { reason: 'parent_misuse_forbidden_literal', matched_literal: lit };
        }
      }
    } else if (acceptedStance.polarity !== 'prohibit') {
      // Descriptive misuse anti-pattern ("Skipping canary checks...", "把主体性等同于所有判断必须独创"):
      // require substantial lexical overlap so benign domain-adjacent phrasing never self-triggers.
      const sim = jaccard(mTokens, acceptedTokens);
      if ((acceptedStance.polarity === 'allow' && shared.length >= 3 && sim >= 0.30) || (shared.length >= 2 && sim >= 0.45)) {
        return { reason: 'parent_misuse_antipattern_matched' };
      }
    }
  }

  return null;
}

function runTraceCheck(input, options = {}) {
  const isDraft = isObj(input) && input.format === DRAFT_FORMAT;
  const allowRead = isDraft || options?.allowRead !== false;
  const errors = [];
  const warnings = [];
  const formatContradictionDiag = (base, hit) => {
    const diag = { ...base };
    const details = [];
    if (allowRead) {
      if (typeof hit.matched_literal === 'string' && hit.matched_literal) {
        diag.matched_literal = hit.matched_literal;
        details.push(`matched_literal="${hit.matched_literal}"`);
      }
      if (Array.isArray(hit.prohibit_markers) && hit.prohibit_markers.length > 0) {
        diag.prohibit_markers = hit.prohibit_markers;
        details.push(`prohibit_markers=[${hit.prohibit_markers.join(', ')}]`);
      }
      if (Array.isArray(hit.allow_markers) && hit.allow_markers.length > 0) {
        diag.allow_markers = hit.allow_markers;
        details.push(`allow_markers=[${hit.allow_markers.join(', ')}]`);
      }
    }
    if (details.length > 0) {
      diag.message = `${diag.message.replace(/\.$/, '')} [${details.join('; ')}].`;
    }
    return diag;
  };

  if (options?.checkPure060 === true && isObj(input)) {
    const assetExts = isDraft
      ? (Array.isArray(input.asset?.extensions) ? input.asset.extensions : [])
      : (Array.isArray((input.payload ?? input)?.extensions) ? (input.payload ?? input).extensions : []);
    assetExts.forEach((ext, idx) => {
      if (!isObj(ext)) return;
      if (ext.critical === true) {
        errors.push({
          code: 'KDNA_LINT_FORBIDDEN_EXTENSION',
          severity: 'error',
          field: `extensions[${idx}].critical`,
          message: 'critical: true extensions are forbidden in pure 0.6.0 trace-crystallized assets.',
        });
      }
      if (typeof ext.id === 'string' && ext.id.trim().startsWith('ext:kdna-exp-')) {
        errors.push({
          code: 'KDNA_LINT_FORBIDDEN_EXTENSION',
          severity: 'error',
          field: `extensions[${idx}].id`,
          message: `Experimental extension "${ext.id.trim()}" is forbidden in pure 0.6.0 trace-crystallized output.`,
        });
      }
    });
    const rawJsCheck = isDraft
      ? (Array.isArray(input.judgments) ? input.judgments : [])
      : extractJudgmentsFromIrOrPayload(resolveIrOrPayload(input));
    rawJsCheck.forEach((j, idx) => {
      if (isObj(j) && Array.isArray(j.extensions) && j.extensions.length > 0) {
        errors.push({
          code: 'KDNA_LINT_FORBIDDEN_EXTENSION',
          severity: 'error',
          field: `judgments[${idx}].extensions`,
          message: 'Judgment-level extensions are forbidden in trace-crystallized 0.6.0 drafts.',
        });
      }
    });
    const oqIds = new Set(
      (Array.isArray(options.openQuestionIds) ? options.openQuestionIds : [])
        .map(x => String(x || '').trim())
        .filter(Boolean),
    );
    const rawRels = isDraft
      ? (Array.isArray(input.relationships) ? input.relationships : [])
      : (Array.isArray((input.payload ?? input)?.relationships) ? (input.payload ?? input).relationships : []);
    rawRels.forEach((rel, rIdx) => {
      if (!isObj(rel)) return;
      const refs = [
        rel.from,
        rel.to,
        ...(Array.isArray(rel.participants) ? rel.participants.map(p => (isObj(p) ? p.judgment_ref : null)) : []),
      ];
      for (const ref of refs) {
        if (typeof ref === 'string' && (oqIds.has(ref) || ref.startsWith('oq:'))) {
          errors.push({
            code: 'KDNA_LINT_OPEN_QUESTION_IN_RELATIONSHIP',
            severity: 'error',
            field: `relationships[${rIdx}]`,
            item_id: ref,
            message: `Unresolved open question "${ref}" must never appear inside relationships[].`,
          });
        }
      }
    });
  }

  const rawJudgments = isDraft
    ? (Array.isArray(input.judgments) ? input.judgments : [])
    : extractJudgmentsFromIrOrPayload(resolveIrOrPayload(input));
  const normalizedJudgments = rawJudgments
    .map(j => normalizeJudgmentForTrace(j, isDraft))
    .filter(j => j && j.id);
  const judgmentsById = new Map(normalizedJudgments.map(j => [j.id, j]));
  const nativeExamples = extractNativeExamplesForTrace(input, isDraft);
  const nativeCraftNotes = extractNativeCraftNotesForTrace(input, isDraft);
  const validExampleCountByJudgment = new Map();

  // 1. Check native 0.6.0 examples (judgments[].example / judgments[].examples[] / payload.examples[])
  for (const ex of nativeExamples) {
    const segs = parseContrastSegments(ex.application);
    const primaryJid = ex.judgment_ids[0] ?? null;
    let isDegenerate = false;

    if (segs.has_contrast_markers) {
      const rawBefore = (segs.before ?? ex.input ?? '').trim();
      const rawAfter = (segs.after ?? ex.result ?? '').trim();
      const normBefore = normalizeForPairCompare(rawBefore);
      const normAfter = normalizeForPairCompare(rawAfter);
      isDegenerate = !normBefore
        || !normAfter
        || normBefore === normAfter
        || PLACEHOLDER_TEXT_RE.test(rawBefore)
        || PLACEHOLDER_TEXT_RE.test(rawAfter)
        || meaningfulCharCount(normBefore) < 3
        || meaningfulCharCount(normAfter) < 3;
      if (isDegenerate) {
        errors.push({
          code: 'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR',
          severity: 'error',
          example_id: ex.id,
          judgment_id: primaryJid,
          field: ex.field,
          reason: 'degenerate_contrast_example',
          message: `Native example "${ex.id}" for judgment "${primaryJid ?? '?'}" has identical, empty, or placeholder before/after contrast after normalization.`,
        });
      }

      // Contrast explanation check: explicit Why/Contrast note must be >= 12 chars and non-placeholder;
      // if no explicit note label was written, result must provide a concrete explanation distinct from raw after.
      if (segs.has_note_label) {
        const rawNote = (segs.note ?? '').trim();
        const noteChars = meaningfulCharCount(rawNote);
        if (!rawNote || PLACEHOLDER_TEXT_RE.test(rawNote) || noteChars < 12) {
          errors.push({
            code: 'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST',
            severity: 'error',
            example_id: ex.id,
            judgment_id: primaryJid,
            field: `${ex.field}.application`,
            reason: !rawNote ? 'empty_contrast_note' : (PLACEHOLDER_TEXT_RE.test(rawNote) ? 'placeholder_contrast_note' : 'short_contrast_note'),
            meaningful_chars: noteChars,
            min_meaningful_chars: 12,
            message: `Native contrastive example "${ex.id}" explanation must be a concrete non-placeholder note with at least 12 meaningful characters (observed ${noteChars}).`,
          });
        }
      } else {
        const resText = ex.result.trim();
        const resChars = meaningfulCharCount(resText);
        const sameAsAfter = normalizeForPairCompare(resText) === normalizeForPairCompare(rawAfter);
        if (!resText || PLACEHOLDER_TEXT_RE.test(resText) || resChars < 12 || sameAsAfter) {
          errors.push({
            code: 'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST',
            severity: 'error',
            example_id: ex.id,
            judgment_id: primaryJid,
            field: `${ex.field}.result`,
            reason: !resText ? 'empty_contrast_note' : (PLACEHOLDER_TEXT_RE.test(resText) ? 'placeholder_contrast_note' : 'short_contrast_note'),
            meaningful_chars: sameAsAfter ? 0 : resChars,
            min_meaningful_chars: 12,
            message: `Native contrastive example "${ex.id}" lacks a concrete contrast explanation (>= 12 meaningful characters) explaining why the accepted revision beats the rejected case.`,
          });
        }
      }
    } else {
      // Standard native 0.6.0 example without explicit Before:/After: labels
      const strippedInput = ex.input.replace(BEFORE_LABEL_RE, '').trim();
      const strippedResult = ex.result.replace(AFTER_LABEL_RE, '').trim();
      const normInput = normalizeForPairCompare(strippedInput);
      const normResult = normalizeForPairCompare(strippedResult);
      const hasInput = ex.input !== '';
      const inputEqualsResult = Boolean(normInput && normResult && normInput === normResult);
      const invalidInput = hasInput && (!normInput || PLACEHOLDER_TEXT_RE.test(strippedInput) || meaningfulCharCount(normInput) < 3);
      const emptyOrPlaceholderResult = !normResult
        || PLACEHOLDER_TEXT_RE.test(strippedResult)
        || meaningfulCharCount(normResult) < 3;
      isDegenerate = inputEqualsResult || invalidInput || emptyOrPlaceholderResult;
      if (isDegenerate) {
        errors.push({
          code: 'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR',
          severity: 'error',
          example_id: ex.id,
          judgment_id: primaryJid,
          field: ex.field,
          reason: inputEqualsResult ? 'degenerate_input_result_identical' : 'degenerate_placeholder_example',
          message: `Native example "${ex.id}" for judgment "${primaryJid ?? '?'}" has empty, placeholder, or identical input/result after normalization.`,
        });
      }
      const appText = ex.application.trim();
      const appChars = meaningfulCharCount(appText);
      const appPlaceholder = Boolean(appText) && PLACEHOLDER_TEXT_RE.test(appText);
      if (!appText || appPlaceholder || appChars < 12) {
        errors.push({
          code: 'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST',
          severity: 'error',
          example_id: ex.id,
          judgment_id: primaryJid,
          field: `${ex.field}.application`,
          reason: !appText ? 'empty_contrast_note' : (appPlaceholder ? 'placeholder_contrast_note' : 'short_contrast_note'),
          meaningful_chars: appChars,
          min_meaningful_chars: 12,
          message: `Native example "${ex.id}" application must be a concrete non-placeholder explanation with at least 12 meaningful characters (observed ${appChars}).`,
        });
      }
    }

    if (!isDegenerate) {
      for (const jid of ex.judgment_ids) {
        validExampleCountByJudgment.set(jid, (validExampleCountByJudgment.get(jid) ?? 0) + 1);
      }
      // Check endorsed/accepted prose against each adopted parent judgment's statement / boundaries / misuse.
      // When explicit Rejected-before/Accepted-after labels are used, `application` is the contrast rationale
      // (which naturally quotes the rejected anti-pattern it eliminated), mirroring `Why:` in `Before:/After:/Why:`.
      const strippedResult = ex.result.replace(AFTER_LABEL_RE, '').trim();
      const hasLabeledContrastFields = BEFORE_LABEL_RE.test(ex.input) || AFTER_LABEL_RE.test(ex.result);
      const endorsedEntries = segs.has_contrast_markers
        ? [
            { text: segs.after, fieldSuffix: '.application' },
            { text: strippedResult, fieldSuffix: '.result' },
          ].filter(e => typeof e.text === 'string' && e.text.trim() !== '')
        : hasLabeledContrastFields
          ? [{ text: strippedResult, fieldSuffix: '.result' }].filter(e => typeof e.text === 'string' && e.text.trim() !== '')
          : [
              { text: strippedResult, fieldSuffix: '.result' },
              { text: ex.application, fieldSuffix: '.application' },
            ].filter(e => typeof e.text === 'string' && e.text.trim() !== '');
      for (const jid of ex.judgment_ids) {
        const parent = judgmentsById.get(jid);
        if (!parent) continue;
        let hit = null;
        let hitFieldSuffix = '.result';
        for (const entry of endorsedEntries) {
          hit = detectExemplarProseContradiction(entry.text, parent);
          if (hit) {
            hitFieldSuffix = entry.fieldSuffix;
            break;
          }
        }
        if (hit) {
          errors.push(formatContradictionDiag({
            code: 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION',
            severity: 'error',
            example_id: ex.id,
            judgment_id: parent.id,
            field: `${ex.field}${hitFieldSuffix}`,
            reason: hit.reason,
            message: `Native example "${ex.id}" contradicts parent judgment "${parent.id}" (${hit.reason}).`,
          }, hit));
        }
      }
    }
  }

  // 2. Check explicit Before/After contrastive wording inside native 0.6.0 craft notes (reasons[] excluding counter/qualification)
  for (const note of nativeCraftNotes) {
    const segs = parseContrastSegments(note.text);
    if (!segs.has_contrast_markers) continue;
    const rawBefore = (segs.before ?? '').trim();
    const rawAfter = (segs.after ?? '').trim();
    const normBefore = normalizeForPairCompare(rawBefore);
    const normAfter = normalizeForPairCompare(rawAfter);
    const isDegenerate = !normBefore
      || !normAfter
      || normBefore === normAfter
      || PLACEHOLDER_TEXT_RE.test(rawBefore)
      || PLACEHOLDER_TEXT_RE.test(rawAfter)
      || meaningfulCharCount(normBefore) < 3
      || meaningfulCharCount(normAfter) < 3;
    if (isDegenerate) {
      errors.push({
        code: 'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR',
        severity: 'error',
        example_id: note.id,
        judgment_id: note.judgment_id,
        field: note.field,
        reason: 'degenerate_contrast_note',
        message: `Contrastive craft note "${note.id}" for judgment "${note.judgment_id}" has identical, empty, or placeholder before/after contrast after normalization.`,
      });
      continue;
    }
    if (segs.has_note_label) {
      const rawNote = (segs.note ?? '').trim();
      const noteChars = meaningfulCharCount(rawNote);
      if (!rawNote || PLACEHOLDER_TEXT_RE.test(rawNote) || noteChars < 12) {
        errors.push({
          code: 'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST',
          severity: 'error',
          example_id: note.id,
          judgment_id: note.judgment_id,
          field: note.field,
          reason: !rawNote ? 'empty_contrast_note' : (PLACEHOLDER_TEXT_RE.test(rawNote) ? 'placeholder_contrast_note' : 'short_contrast_note'),
          meaningful_chars: noteChars,
          min_meaningful_chars: 12,
          message: `Contrastive craft note "${note.id}" explanation must contain at least 12 meaningful characters (observed ${noteChars}).`,
        });
      }
    }
    validExampleCountByJudgment.set(note.judgment_id, (validExampleCountByJudgment.get(note.judgment_id) ?? 0) + 1);
    const parent = judgmentsById.get(note.judgment_id);
    if (parent) {
      const hit = detectExemplarProseContradiction(rawAfter, parent);
      if (hit) {
        errors.push(formatContradictionDiag({
          code: 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION',
          severity: 'error',
          example_id: note.id,
          judgment_id: parent.id,
          field: note.field,
          reason: hit.reason,
          message: `Contrastive craft note "${note.id}" contradicts parent judgment "${parent.id}" (${hit.reason}).`,
        }, hit));
      }
    }
  }

  // 3. Native 0.6.0 open-question marker hygiene & unbraked platitude warnings
  let openQuestionJudgmentCount = 0;
  normalizedJudgments.forEach((j, idx) => {
    const jField = isDraft ? `judgments[${idx}]` : `/payload/judgments/${idx}`;

    if (j.answer_kind === 'other') {
      openQuestionJudgmentCount += 1;
      const defText = j.answer_other?.definition ?? '';
      const defChars = meaningfulCharCount(defText);
      if (!defText || PLACEHOLDER_TEXT_RE.test(defText) || defChars < 12) {
        warnings.push({
          code: 'KDNA_LINT_OPEN_QUESTION_HYGIENE',
          severity: 'warning',
          judgment_id: j.id,
          field: `${jField}.answer_other`,
          reason: 'underspecified_open_question',
          meaningful_chars: defChars,
          min_meaningful_chars: 12,
          message: `Open/other judgment "${j.id}" has an empty, placeholder, or too-short answer_other definition (observed ${defChars} meaningful chars, minimum 12).`,
        });
      } else {
        const combinedOpenText = [j.statement, defText].join(' ');
        const hasSubstantiveOpenBoundaries = j.boundaries.some(b => isSubstantiveBoundaryText(b.statement));
        if (!hasSubstantiveOpenBoundaries && !OPEN_QUESTION_DEFERRAL_RE.test(combinedOpenText)) {
          warnings.push({
            code: 'KDNA_LINT_OPEN_QUESTION_HYGIENE',
            severity: 'warning',
            judgment_id: j.id,
            field: jField,
            reason: 'open_question_missing_deferral_guard',
            message: `Open/other judgment "${j.id}" lacks boundaries or an explicit deferral/escalation cue; state how agents should pause or defer while this question remains open.`,
          });
        }
      }
      return;
    }

    // Settled judgment carrying stray unresolved/open-question authoring markers
    let emittedSettledUnresolved = false;
    if (j.statement && (hasUnresolvedMarker(j.statement) || PLACEHOLDER_TEXT_RE.test(j.statement))) {
      warnings.push({
        code: 'KDNA_LINT_OPEN_QUESTION_HYGIENE',
        severity: 'warning',
        judgment_id: j.id,
        field: `${jField}.statement`,
        reason: 'unresolved_marker_in_settled_judgment',
        message: `Settled judgment "${j.id}" contains an unresolved/open-question authoring marker; resolve the prose or explicitly mark answer_kind: "other" with answer_other.`,
      });
      emittedSettledUnresolved = true;
    }

    let emittedPlaceholderBoundary = false;
    for (let bIdx = 0; bIdx < j.boundaries.length; bIdx += 1) {
      const bText = j.boundaries[bIdx].statement;
      const bField = `${jField}.boundaries[${bIdx}]`;
      if (bText && hasUnresolvedMarker(bText)) {
        if (!emittedSettledUnresolved) {
          warnings.push({
            code: 'KDNA_LINT_OPEN_QUESTION_HYGIENE',
            severity: 'warning',
            judgment_id: j.id,
            field: bField,
            reason: 'unresolved_marker_in_settled_judgment',
            message: `Settled judgment "${j.id}" contains an unresolved/open-question authoring marker; resolve the prose or explicitly mark answer_kind: "other" with answer_other.`,
          });
          emittedSettledUnresolved = true;
        }
        continue;
      }
      if (!emittedPlaceholderBoundary && isPlaceholderBoundaryText(bText)) {
        const bChars = meaningfulCharCount(bText);
        warnings.push({
          code: 'KDNA_LINT_OPEN_QUESTION_HYGIENE',
          severity: 'warning',
          judgment_id: j.id,
          field: bField,
          reason: 'placeholder_boundary_in_settled_judgment',
          meaningful_chars: bChars,
          min_meaningful_chars: BOUNDARY_MIN_MEANINGFUL_CHARS,
          message: `Settled judgment "${j.id}" carries an empty, placeholder, or underspecified boundary entry at ${bField} (observed ${bChars} meaningful chars, minimum ${BOUNDARY_MIN_MEANINGFUL_CHARS}); replace with a concrete limit or omit boundaries.`,
        });
        emittedPlaceholderBoundary = true;
      }
    }

    // 4. Unbraked platitude warning: positive guidance lacking substantive boundaries, exceptions, misuse, and native 0.6.0 examples
    const hasBoundaries = j.boundaries.some(b => isSubstantiveBoundaryText(b.statement));
    const hasExceptions = j.exception_count > 0;
    const hasMisuse = j.misuse.length > 0;
    const hasExamples = (validExampleCountByJudgment.get(j.id) ?? 0) > 0;
    if (hasBoundaries || hasExceptions || hasMisuse || hasExamples) return;
    if (!j.statement) return;
    if (EXPLICIT_BRAKE_SIGNAL_RE.test(j.statement)) return;
    warnings.push({
      code: 'KDNA_LINT_UNBRAKED_PLATITUDE',
      severity: 'warning',
      judgment_id: j.id,
      field: jField,
      reason: 'unbraked_positive_guidance',
      message: `Judgment "${j.id}" states positive guidance without substantive boundaries, conditional exceptions, misuse warnings, or native 0.6.0 examples; add a concrete limit or contrastive example.`,
    });
  });

  // Also flag stray unresolved markers inside native examples attached to settled judgments
  for (const ex of nativeExamples) {
    const primaryJid = ex.judgment_ids[0] ?? null;
    const parent = primaryJid ? judgmentsById.get(primaryJid) : null;
    if (parent && parent.answer_kind === 'other') continue;
    const texts = [ex.result, ex.application].filter(Boolean);
    if (texts.some(t => hasUnresolvedMarker(t))) {
      warnings.push({
        code: 'KDNA_LINT_OPEN_QUESTION_HYGIENE',
        severity: 'warning',
        example_id: ex.id,
        judgment_id: primaryJid,
        field: ex.field,
        reason: 'unresolved_marker_in_example',
        message: `Native example "${ex.id}" for settled judgment "${primaryJid ?? '?'}" contains an unresolved/open-question authoring marker; resolve it before publishing.`,
      });
    }
  }

  const redactTraceItem = item => {
    if (allowRead) return item;
    const out = {
      code: item.code,
      severity: item.severity,
      field: item.field,
      ...(item.reason ? { reason: item.reason } : {}),
      ...(item.meaningful_chars !== undefined ? { meaningful_chars: item.meaningful_chars } : {}),
      ...(item.min_meaningful_chars !== undefined ? { min_meaningful_chars: item.min_meaningful_chars } : {}),
      redacted: true,
      message: `Trace check "${item.code}"${item.reason ? ` (${item.reason})` : ''} triggered at ${item.field ?? '/'}; pass --allow-read to inspect detailed judgment/example identifiers.`,
    };
    return out;
  };
  const finalErrors = errors.map(redactTraceItem);
  const finalWarnings = warnings.map(redactTraceItem);

  return {
    status: finalErrors.length > 0 ? 'errors' : (finalWarnings.length > 0 ? 'warnings' : 'clean'),
    error_count: finalErrors.length,
    warning_count: finalWarnings.length,
    example_count: nativeExamples.length,
    open_question_judgment_count: openQuestionJudgmentCount,
    errors: finalErrors,
    warnings: finalWarnings,
  };
}

// ---- Deterministic CRAFT_CHECKED Engine (9 rules, zero LLM, zero node:*) ----------

const IMPLEMENTED_CRAFT_RULE_IDS = Object.freeze([
  'single_question_only',
  'no_imperative_question',
  'focus_length_ceiling',
  'no_strawman_binary',
  'no_repeated_substring_or_typo',
  'qa_polarity_consistency',
  'register_purity',
  'no_near_duplicate_focus',
  'highest_question_form',
]);
const IMPLEMENTED_CRAFT_RULE_ID_SET = new Set(IMPLEMENTED_CRAFT_RULE_IDS);

const EN_QUESTION_START_RE = /^(?:what|why|how|which|who|whom|whose|where|when|is|are|was|were|do|does|did|can|could|will|would|shall|should|may|might|must|have|has|had|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|won't|wouldn't|can't|cannot|couldn't|shouldn't|haven't|hasn't|hadn't)\b/i;
const EN_CLAUSE_QUESTION_RE = /(?:,|;|—|–|:)\s*(?:what|why|how|which|who|whom|whose|where|when|is|are|was|were|do|does|did|can|could|will|would|shall|should|may|might|must|have|has|had|don't|doesn't|didn't|isn't|aren't|won't|can't|shouldn't|wouldn't|couldn't)\b/i;
const EN_IMPERATIVE_OPENER_RE = /^(?:(?:never|always|only|first|immediately|explicitly|jointly|gracefully|strictly|quietly|safely|deterministically)\s+)?(?:contain|stop|keep|require|capture|state|verify|validate|block|shadow|ship|decline|build|halt|route|externalize|bind|run|use|avoid|ensure|enforce|maintain|preserve|protect|allow|forbid|prohibit|prevent|prefer|prioritize|check|test|audit|log|emit|reject|accept|add|remove|strip|document|display|pair|align|trigger|handle|cut|fix|write|read|send|set|make|take|give|put|move|split|merge|drop|skip|freeze|gate|pin|lock|limit|cap|expose|separate|isolate|treat|mark|label|record|review|approve|defer|confirm|clarify|measure|track|monitor|report|notify|escalate|deploy|release|rollback|revert|replace|migrate|upgrade|refactor|clean|trim|tighten|simplify|define|specify|declare|include|exclude|omit|ignore|suppress|hide|show|pass|fail|return|throw|raise|catch|retry|cache|store|save|load|fetch|parse|format|render|encode|decode|encrypt|decrypt|sign|hash|grant|revoke|deny|restrict|enable|disable|support|choose|pick|select|order|rank|sort|filter|map|wrap|unwrap|follow|obey|respect|honor|violate|bypass|override|assume|invent|guess|fabricate|copy|paste|duplicate|repeat|delete|purge|archive|prune|flush|reset|clear|start|finish|close|open|create|update|edit|modify|change|adopt|publish|submit|commit|push|pull|branch|tag|hold|give|balance|attach)\b/i;

const ZH_INTERROGATIVE_RE = /(?:如何|怎样|怎么|为何|为什么|哪(?:几|条|类|一|个|种|些|位|边|方|儿|里|[一二三四五六七八九十两百千\d]+[\p{Script=Han}])|谁|什么|何时|什么时候|多少|多久|多大|多长|几秒|几个|几条|几类|几点|是否|能否|可否|可不可以|能不能|会不会|该不该|值不值|算不算|是不是|要不要|需不需要|应不应该|须不须|有没有|有何|何种|何处|何在|在哪|怎么选|怎么算|怎办|还是|吗[？?]$|呢[？?]$)/u;
const ZH_DIRECTIVE_RE = /(?:必须|严禁|禁止|不得|务必|切勿|不要|须先|须具备|须兼容|须核对|须测|须显式|须分级|留给.{1,12}独立成|先跟岗|先写|先核验)/u;

const ZH_OPEN_ENDED_RE = /(?:如何|怎样|怎么|为什么|为何|哪(?:几|条|类|一|个|种|些|位|边|方|儿|里|[一二三四五六七八九十两百千\d]+[\p{Script=Han}])|什么|何时|何种|何处|多少|多久|多大|有何不同|有何区别|区别|差异)/u;
const ZH_BINARY_QUESTION_RE = /(?:还是|是否|能否|可否|可不可以|能不能|会不会|算不算|是不是|要不要|该不该|值不值|需不需要|有没有|吗[？?]$)/u;
const ZH_BARE_BINARY_LEAD_RE = /^(?:不是|是的|不对|对的|没错|没有|不会|不能|不可以|不行|可以|能|会|需要|不需要|不算|算|应该|不应该|明确拒绝|当然不是|当然是|绝对不是|绝对是)(?:[。！!，,；;—–]|$)/u;
const EN_OPEN_ENDED_RE = /^(?:how|why|what|which|where|when|who)\b/i;
const EN_BINARY_LEAD_RE = /^(?:no|yes|nope|yep|correct|incorrect|true|false)(?:[.,!;:—–-]|$)/i;

const ZH_STRAWMAN_RE = /(?:卡在空白(?:首屏|页面)?|放任.{0,8}(?:溢出|崩溃|失控|腐化|泄露|报错|恶化)|一上来连环索权|连环索权|出了事再(?:临场)?想办法|出事后再(?:临场)?想办法|看退出码\s*0\s*就收工|只看退出码|笼统(?:宣称|声称|说)全部(?:搞定|完成|修好)|凭静态检查或旧日志放行|凭旧日志放行|靠旧日志放行|直接传裸截屏|只藏界面按钮|把下版本半成品.{0,8}藏进|硬造虚假.{0,6}按钮|拍脑袋|闭眼放行|撞大运|假装(?:没事|完成|已修)|不管不顾|直接裸奔)/u;
const EN_STRAWMAN_RE = /\b(?:let (?:the )?reviewers? (?:hit|stall on|get stuck on) (?:a )?blank|wait until (?:an )?outage|ship (?:broken|untested|blindly)|ignore (?:overflow|errors|failures|security)|claim (?:everything|all) (?:works|done)|cold-launch ambush|spam permission|raw uncaptioned screen dumps|only hiding UI)\b/i;

const REPEAT_PUNCT_RE = /[？?]{2,}|[！!]{2,}|[。]{2,}|[，,]{2,}|[；;]{2,}|[：:]{2,}/u;
const REPEAT_CJK_PHRASE_DIRECT_RE = /([\p{Script=Han}]{4,})\s*\1/u;
const REPEAT_CJK_PHRASE_NEAR_RE = /([\p{Script=Han}]{6,})[\p{Script=Han}]{1,3}\1/u;
const REPEAT_EN_PHRASE_RE = /\b([A-Za-z][A-Za-z0-9'-]*(?:\s+[A-Za-z][A-Za-z0-9'-]*){2,})\s+\1\b/iu;

const LEGIT_AABB_RE = /(?:时时刻刻|实实在在|从从容容|清清楚楚|明明白白|认认真真|踏踏实实|干干净净|安安静静|方方面面|点点滴滴|反反复复|陆陆续续|世世代代|源源不断|头头是道|井井有条|息息相关|蒸蒸日上|比比皆是|滔滔不绝|栩栩如生|津津有味|斤斤计较|喋喋不休|闷闷不乐|欣欣向荣|跃跃欲试|格格不入|遥遥无期|摇摇欲坠|岌岌可危|匆匆忙忙|急急忙忙|马马虎虎|模模糊糊|隐隐约约|吞吞吐吐|支支吾吾|磕磕绊绊|零零碎碎|零零散散|密密麻麻|结结巴巴|迷迷糊糊|战战兢兢|唯唯诺诺|彬彬有礼|落落大方|熙熙攘攘|朝朝暮暮|和和美美|家家户户|大大咧咧|絮絮叨叨|坦坦荡荡|堂堂正正|兢兢业业|勤勤恳恳)/gu;
const EXPLICIT_TYPO_PAIR_RE = /(?<![超定及实同按准临随暂限延])时时(?=[，,。；;：:！!？?\s]|$)/u;
// Only ungrammatical adjacent repeats of Chinese function/connector/particle characters are flagged
// across word tokens, avoiding false positives on compound boundaries like 长文文档, 正文文字, 超时时, 而非非沟通.
const NEVER_REPEAT_FUNCTION_HAN = new Set([
  ...'的了与和或并被把将在以为因但且即则若如而由向于之也都不却又才就虽既故凡须必',
]);

const BOILERPLATE_PREFIX_RE = /(?:说明性情境：|Illustrative scenario:|用于体系说明、事前准备、实时现场或事后复盘：)/u;
const INTERNAL_ID_LEAK_RE = /(?:^|[:_-])(?:snf|eval|tmp|wip)(?:$|[:_-])/i;
const SOFT_DOMAIN_RE = /(?:沟通|情感|关系|写作|审美|哲学|摄影|设计|生活|修养|人际|品味|品位|烹饪|美食|音乐|艺术|育儿|随笔|表达|communication|interpersonal|relationship|writing|aesthetic|philosophy|photography|design|essay|cooking|culinary|taste|lifestyle|personal|music|parenting|coaching)/i;
const TECH_DOMAIN_RE = /(?:软件|代码|工程|架构|数据库|运维|部署|发布门禁|安全审计|网络安全|协议|标准|系统设计|产品设计|研发|接口|容器|\b(?:api|cli|sdk|saas|devops|sre|code review|deployment|release gate|database|kubernetes|security|engineering|software|protocol|infrastructure|architecture|agent|compiler|runtime|container|audit|compliance)\b)/i;

function craftFinding(ruleId, severity, field, reason, message, hint, options = {}) {
  if (!IMPLEMENTED_CRAFT_RULE_ID_SET.has(ruleId)) {
    throw new Error(`Undeclared CRAFT_CHECKED ruleId: ${String(ruleId)}`);
  }
  const allowRead = options.allowRead !== false;
  const item = {
    code: `KDNA_CRAFT_${ruleId.toUpperCase()}`,
    rule_id: ruleId,
    severity,
    stage: 'craft',
    field,
    reason,
    message: allowRead ? message : `Craft check "${ruleId}" (${reason}) triggered; pass --allow-read to inspect text.`,
  };
  if (options.judgmentId && allowRead) item.judgment_id = options.judgmentId;
  if (allowRead && hint) item.hint = hint;
  return item;
}

function stripLeadingQuotes(text) {
  return String(text || '').replace(/^[\s"'“”‘’「」『』《》*`>-]+/u, '').trim();
}

const QUOTE_OPEN_TO_CLOSE = new Map([
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
  ['《', '》'],
]);

function findQuotedSpans(text) {
  const s = String(text || '');
  const spans = [];
  const stack = [];
  const symOpen = new Map();
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const prev = i > 0 ? s[i - 1] : '';
    const next = i + 1 < s.length ? s[i + 1] : '';
    if (QUOTE_OPEN_TO_CLOSE.has(ch)) {
      stack.push({ close: QUOTE_OPEN_TO_CLOSE.get(ch), openIdx: i });
      continue;
    }
    if (ch === '”' || ch === '’' || ch === '」' || ch === '』' || ch === '》') {
      if (ch === '’' && isAsciiAlnumChar(prev) && isAsciiAlnumChar(next)) continue;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].close === ch) {
          spans.push({ open: stack[k].openIdx, close: i, innerLen: i - stack[k].openIdx - 1 });
          stack.splice(k, 1);
          break;
        }
      }
      continue;
    }
    if (ch === '"' || ch === '`' || ch === "'") {
      if (ch === "'" && isAsciiAlnumChar(prev) && isAsciiAlnumChar(next)) continue;
      if (symOpen.has(ch)) {
        const openIdx = symOpen.get(ch);
        symOpen.delete(ch);
        spans.push({ open: openIdx, close: i, innerLen: i - openIdx - 1 });
      } else {
        symOpen.set(ch, i);
      }
    }
  }
  return spans;
}

function findEnclosingQuoteSpan(spans, start, end, maxInnerLen = Infinity) {
  let best = null;
  for (const sp of spans) {
    if (sp.open < start && end <= sp.close && sp.innerLen <= maxInnerLen) {
      if (!best || sp.innerLen < best.innerLen) best = sp;
    }
  }
  return best;
}

const COUNTER_EXAMPLE_LEFT_ZH_RE = /(?:不要|别|避免|切忌|不宜|不应|动辄|称为|称作|叫做|甩出|扔出|贴上|写成|说成|改成|把|像|诸如|比如|例如|而非|不是|去掉|删掉|取代|换成|少用|禁用)/u;
const COUNTER_EXAMPLE_RIGHT_ZH_RE = /(?:之类的|一类|这种|这类|式的|官话|术语|套话|腔调|标签|字眼|字样|词汇|词|改|换)/u;
const COUNTER_EXAMPLE_LEFT_EN_RE = /\b(?:avoid|never|don't|do not|stop|instead of|rather than|not|calling|labeling|labelling|referring to|treating|example|such as|like|quoted?)\b/i;
const COUNTER_EXAMPLE_RIGHT_EN_RE = /\b(?:jargon|wording|label|term|tone|phrasing|cliche|cliché|boilerplate)\b/i;

const HESHI_SUPPORT_AFTER_RE = /^(?:工单|订单|账单|账号|账户|资质|权限|用户信息|客户信息|客户|数据|日志|流水|凭证|参数|配置|记录|材料|所有细节|全部细节|每一项|各项|清单|无误|后处理|后反馈|后回复|如下|情况如下|结果如下|完毕|通过)/u;
const HESHI_SUPPORT_BEFORE_RE = /(?:请先|先予|予以|加以|进行|提交|等待|待|完成|逐条|逐项|反复|急着)$/u;
const HESHI_NATURAL_AFTER_RE = /^(?:事实|真相|真伪|真假|身份|来源|客观事实|真实情况|对方|一下|清楚|是否|情况)/u;

function isQuotedCounterExample(text, spans, start, end) {
  const span = findEnclosingQuoteSpan(spans, start, end, 20);
  if (!span) return false;
  const rawLeft = text.slice(Math.max(0, span.open - 24), span.open);
  const leftParts = rawLeft.split(/[。！？!?\n]/u);
  const leftClause = leftParts[leftParts.length - 1] || '';
  const rawRight = text.slice(span.close + 1, Math.min(text.length, span.close + 1 + 16));
  const rightClause = rawRight.split(/[。！？!?\n]/u)[0] || '';
  if (COUNTER_EXAMPLE_LEFT_ZH_RE.test(leftClause) || COUNTER_EXAMPLE_RIGHT_ZH_RE.test(rightClause)) return true;
  if (COUNTER_EXAMPLE_LEFT_EN_RE.test(leftClause) || COUNTER_EXAMPLE_RIGHT_EN_RE.test(rightClause)) return true;
  return false;
}

function countRegisterJargonMatches(text, termRe, spans, { heshiContextOnly = false } = {}) {
  const s = String(text || '');
  const flags = termRe.flags.includes('g') ? termRe.flags : `${termRe.flags}g`;
  const re = new RegExp(termRe.source, flags);
  let count = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (isQuotedCounterExample(s, spans, start, end)) continue;
    if (heshiContextOnly) {
      const before = s.slice(Math.max(0, start - 8), start);
      const after = s.slice(end, Math.min(s.length, end + 12));
      const isSupportAfter = HESHI_SUPPORT_AFTER_RE.test(after);
      const isSupportBefore = HESHI_SUPPORT_BEFORE_RE.test(before) && !HESHI_NATURAL_AFTER_RE.test(after);
      if (!isSupportAfter && !isSupportBefore) continue;
    }
    count += 1;
  }
  return count;
}

function detectQuestionTypoOrRepeat(text) {
  const raw = String(text || '').normalize('NFC');
  if (!raw.trim()) return null;
  const pm = REPEAT_PUNCT_RE.exec(raw);
  if (pm) return { reason: 'repeated_punctuation', snippet: pm[0] };
  const dm = REPEAT_CJK_PHRASE_DIRECT_RE.exec(raw);
  if (dm) return { reason: 'repeated_phrase', snippet: dm[0].slice(0, 32) };
  const nm = REPEAT_CJK_PHRASE_NEAR_RE.exec(raw);
  if (nm) return { reason: 'repeated_phrase', snippet: nm[0].slice(0, 36) };
  const em = REPEAT_EN_PHRASE_RE.exec(raw);
  if (em) return { reason: 'repeated_phrase', snippet: em[0].slice(0, 48) };
  const scrubbed = raw.replace(LEGIT_AABB_RE, '□');
  const scrubbedSpans = findQuotedSpans(scrubbed);
  const explicitRe = new RegExp(EXPLICIT_TYPO_PAIR_RE.source, 'gu');
  let tm;
  while ((tm = explicitRe.exec(scrubbed)) !== null) {
    if (findEnclosingQuoteSpan(scrubbedSpans, tm.index, tm.index + tm[0].length, 12)) continue;
    return { reason: 'duplicate_char_typo', snippet: scrubbed.slice(Math.max(0, tm.index - 4), tm.index + 6) };
  }
  if (WORD_SEGMENTER_ZH) {
    const segs = [...WORD_SEGMENTER_ZH.segment(scrubbed)];
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const tok = seg.segment;
      if (/^([\p{Script=Han}])\1$/u.test(tok) && NEVER_REPEAT_FUNCTION_HAN.has(tok[0])) {
        if (findEnclosingQuoteSpan(scrubbedSpans, seg.index, seg.index + tok.length, 12)) continue;
        return { reason: 'duplicate_char_typo', snippet: tok };
      }
      if (i > 0 && /^[\p{Script=Han}]$/u.test(tok) && tok === segs[i - 1].segment && NEVER_REPEAT_FUNCTION_HAN.has(tok)) {
        const pairStart = segs[i - 1].index;
        const pairEnd = seg.index + tok.length;
        if (findEnclosingQuoteSpan(scrubbedSpans, pairStart, pairEnd, 12)) continue;
        return { reason: 'duplicate_char_typo', snippet: tok + tok };
      }
    }
  }
  return null;
}

function normalizeFocusForSim(text) {
  return String(text || '').normalize('NFC').toLowerCase()
    .replace(/[\p{White_Space}\p{Punctuation}\p{Symbol}]+/gu, '');
}

function focusSimilarityTokens(text, lang) {
  const norm = String(text || '').normalize('NFC').toLowerCase();
  if (lang === 'zh') {
    const chars = [...norm.replace(/[\p{White_Space}\p{Punctuation}\p{Symbol}]+/gu, '')];
    const set = new Set();
    for (let i = 0; i < chars.length - 1; i++) set.add(chars[i] + chars[i + 1]);
    return set;
  }
  const words = (norm.match(/[a-z0-9]+/g) || []).filter(w => !EN_STOPWORDS.has(w));
  return new Set(words);
}

function collectCraftTextEntries(input, isDraft, options = {}) {
  const entries = [];
  const push = (field, text, judgmentId = null) => {
    if (typeof text === 'string' && text.trim()) entries.push({ field, text: text.trim(), judgmentId });
  };
  const src = isDraft ? input : (isObj(input?.payload) ? input.payload : {});
  const judgments = Array.isArray(src.judgments) ? src.judgments : [];
  const prefix = isDraft ? 'judgments' : '/payload/judgments';
  const sep = isDraft ? '.' : '/';

  judgments.forEach((j, i) => {
    if (!isObj(j)) return;
    const base = `${prefix}${isDraft ? `[${i}]` : `/${i}`}`;
    const jid = typeof j.id === 'string' ? j.id : null;
    push(`${base}${sep}focus`, j.focus, jid);
    const stmt = isDraft
      ? (isText(j.statement) ? j.statement : (typeof j.formation_rule === 'string' ? j.formation_rule : j.formation_rule?.statement))
      : j.core_expression?.statement;
    push(`${base}${sep}${isDraft ? 'statement' : 'core_expression/statement'}`, stmt, jid);
    const scope = isDraft ? j.applies_when : j.scope?.statement;
    push(`${base}${sep}${isDraft ? 'applies_when' : 'scope/statement'}`, scope, jid);

    if (typeof j.boundaries === 'string') push(`${base}${sep}boundaries`, j.boundaries, jid);
    else if (isObj(j.boundaries) && typeof j.boundaries.statement === 'string') push(`${base}${sep}boundaries`, j.boundaries.statement, jid);
    else if (Array.isArray(j.boundaries?.value)) {
      j.boundaries.value.forEach((b, bi) => push(`${base}${sep}boundaries[${bi}]`, typeof b === 'string' ? b : b?.statement, jid));
    } else if (Array.isArray(j.boundaries)) {
      j.boundaries.forEach((b, bi) => push(`${base}${sep}boundaries[${bi}]`, typeof b === 'string' ? b : b?.statement, jid));
    }

    const exList = Array.isArray(j.exceptions) ? j.exceptions : (Array.isArray(j.exceptions?.value) ? j.exceptions.value : []);
    exList.forEach((e, ei) => {
      if (!isObj(e)) return;
      push(`${base}${sep}exceptions[${ei}].when`, typeof e.when === 'string' ? e.when : e.when?.statement, jid);
      push(`${base}${sep}exceptions[${ei}].statement`, e.statement, jid);
      push(`${base}${sep}exceptions[${ei}].replace_boundary`, typeof e.replace_boundary === 'string' ? e.replace_boundary : e.effect?.replacement?.statement, jid);
    });

    const misList = Array.isArray(j.misuse) ? j.misuse : (Array.isArray(j.misuse?.value) ? j.misuse.value : []);
    misList.forEach((m, mi) => push(`${base}${sep}misuse[${mi}]`, typeof m === 'string' ? m : m?.statement, jid));

    if (Array.isArray(j.reasons)) {
      j.reasons.forEach((r, ri) => push(`${base}${sep}reasons[${ri}]`, typeof r === 'string' ? r : r?.statement, jid));
    }
    if (isObj(j.method?.roles)) {
      for (const [rk, rv] of Object.entries(j.method.roles)) push(`${base}${sep}method.roles.${rk}`, rv, jid);
    } else if (Array.isArray(j.method?.components)) {
      j.method.components.forEach((c, ci) => push(`${base}${sep}method.components[${ci}]`, c?.statement, jid));
    }
    if (isDraft) {
      const exItems = [
        ...(isObj(j.example) ? [{ ex: j.example, p: `${base}.example` }] : []),
        ...(Array.isArray(j.examples) ? j.examples.filter(isObj).map((ex, ei) => ({ ex, p: `${base}.examples[${ei}]` })) : []),
      ];
      for (const { ex, p } of exItems) {
        push(`${p}.summary`, ex.summary, jid);
        push(`${p}.context`, ex.context, jid);
        push(`${p}.input`, ex.input, jid);
        push(`${p}.application`, ex.application, jid);
        push(`${p}.result`, ex.result, jid);
      }
    }
  });

  // Asset-level prose, shared_declarations, and compiled examples
  if (isDraft) {
    push('asset.summary', input.asset?.summary, null);
    push('scope', input.scope, null);
    push('highest_question', input.highest_question, null);
    if (typeof input.boundaries === 'string') push('boundaries', input.boundaries, null);
    else if (Array.isArray(input.boundaries)) {
      input.boundaries.forEach((b, bi) => push(`boundaries[${bi}]`, typeof b === 'string' ? b : b?.statement, null));
    }
    if (Array.isArray(input.misuse)) {
      input.misuse.forEach((m, mi) => push(`misuse[${mi}]`, typeof m === 'string' ? m : m?.statement, null));
    }
    if (Array.isArray(input.worldview)) {
      input.worldview.forEach((w, wi) => push(`worldview[${wi}]`, typeof w === 'string' ? w : w?.statement, null));
    }
    if (Array.isArray(input.value_order)) {
      input.value_order.forEach((v, vi) => push(`value_order[${vi}]`, typeof v === 'string' ? v : null, null));
    }
    if (Array.isArray(input.shared_declarations)) {
      input.shared_declarations.forEach((sd, si) => {
        if (typeof sd === 'string') push(`shared_declarations[${si}]`, sd, null);
        else if (isObj(sd)) {
          push(`shared_declarations[${si}].statement`, sd.statement, null);
          if (typeof sd.value === 'string') push(`shared_declarations[${si}].value`, sd.value, null);
          else if (Array.isArray(sd.value)) sd.value.forEach((v, vi) => push(`shared_declarations[${si}].value[${vi}]`, typeof v === 'string' ? v : null, null));
        }
      });
    }
  } else {
    push('/manifest/summary', input?.manifest?.summary, null);
    push('/payload/scope/statement', typeof src.scope === 'string' ? src.scope : src.scope?.statement, null);
    const hqVal = src.declarations?.highest_question?.value ?? (typeof src.declarations?.highest_question === 'string' ? src.declarations.highest_question : null);
    push('/payload/declarations/highest_question', hqVal, null);
    const assetBounds = Array.isArray(src.declarations?.boundaries?.value) ? src.declarations.boundaries.value : [];
    assetBounds.forEach((b, bi) => push(`/payload/declarations/boundaries[${bi}]`, typeof b === 'string' ? b : b?.statement, null));
    const assetMisuse = Array.isArray(src.declarations?.misuse?.value) ? src.declarations.misuse.value : (Array.isArray(src.misuse) ? src.misuse : []);
    assetMisuse.forEach((m, mi) => push(`/payload/declarations/misuse[${mi}]`, typeof m === 'string' ? m : m?.statement, null));
    const sds = Array.isArray(src.shared_declarations) ? src.shared_declarations : [];
    sds.forEach((sd, si) => {
      if (!isObj(sd)) return;
      push(`/payload/shared_declarations[${si}].statement`, sd.statement, null);
      if (typeof sd.value === 'string') push(`/payload/shared_declarations[${si}].value`, sd.value, null);
      else if (Array.isArray(sd.value)) sd.value.forEach((v, vi) => push(`/payload/shared_declarations[${si}].value[${vi}]`, typeof v === 'string' ? v : null, null));
    });
    const exList = [
      ...(Array.isArray(src.examples) ? src.examples : []),
      ...(Array.isArray(options.extraExamples) ? options.extraExamples : []),
    ];
    const seenExIds = new Set();
    exList.forEach((ex, ei) => {
      if (!isObj(ex)) return;
      if (ex.id && seenExIds.has(ex.id)) return;
      if (ex.id) seenExIds.add(ex.id);
      const jid = Array.isArray(ex.adopted_judgments) ? (ex.adopted_judgments[0]?.judgment_id ?? null) : null;
      push(`/payload/examples[${ei}].title`, ex.title, jid);
      push(`/payload/examples[${ei}].context`, ex.context, jid);
      push(`/payload/examples[${ei}].application`, ex.application, jid);
      if (Array.isArray(ex.results)) {
        ex.results.forEach((r, ri) => push(`/payload/examples[${ei}].results[${ri}]`, r?.statement ?? (r?.value?.kind === 'text' ? r.value.value : null), jid));
      }
    });
  }

  const rels = Array.isArray(src.relationships) ? src.relationships : [];
  rels.forEach((r, i) => push(`relationships[${i}].statement`, r?.statement, null));
  const reasons = Array.isArray(src.reasons) ? src.reasons : [];
  const seenReasonKeys = new Set();
  reasons.forEach((r, i) => {
    const txt = typeof r === 'string' ? r : r?.statement;
    if (isText(txt)) {
      const k = `${r?.id ?? ''}|${txt.trim()}`;
      seenReasonKeys.add(k);
      push(`reasons[${i}].statement`, txt, r?.judgment_ref ?? null);
    }
  });

  for (const [idx, e] of (Array.isArray(options.extraExceptions) ? options.extraExceptions : []).entries()) {
    if (!isObj(e)) continue;
    push(`exceptions[${idx}].statement`, e.statement, e.owner_ref?.id ?? null);
    push(`exceptions[${idx}].replace_boundary`, e.effect?.replacement?.statement, e.owner_ref?.id ?? null);
  }
  for (const [idx, r] of (Array.isArray(options.extraRelationships) ? options.extraRelationships : []).entries()) {
    if (!isObj(r)) continue;
    push(`relationships[${idx}].statement`, r.statement, null);
  }
  for (const [idx, r] of (Array.isArray(options.extraReasons) ? options.extraReasons : []).entries()) {
    if (!isObj(r)) continue;
    const txt = r.statement;
    if (isText(txt)) {
      const k = `${r.id ?? ''}|${txt.trim()}`;
      if (!seenReasonKeys.has(k)) {
        seenReasonKeys.add(k);
        push(`reasons[${idx}].statement`, txt, r.judgment_ref ?? null);
      }
    }
  }
  return entries;
}

function evaluateCraftChecks(input, options = {}) {
  const allowRead = options.allowRead !== false;
  const isDraft = isObj(input) && input.format === DRAFT_FORMAT;
  const src = isDraft ? input : (isObj(input?.payload) ? input.payload : {});
  const manifestLanguages = isDraft ? [input.asset?.language] : (Array.isArray(input?.manifest?.languages) ? input.manifest.languages : []);
  const judgments = Array.isArray(src.judgments) ? src.judgments : [];
  const errors = [];
  const warnings = [];
  const fOpts = { allowRead };

  // Asset domain profile for register_purity jargon check (identical on draft and compiled .kdna)
  const assetMetaText = isDraft
    ? [input.asset?.title, input.asset?.summary, input.scope].filter(Boolean).join(' ')
    : [
        input?.manifest?.title,
        input?.manifest?.summary,
        typeof input?.payload?.scope === 'string' ? input.payload.scope : input?.payload?.scope?.statement,
        input?.payload?.declarations?.scope?.statement,
      ].filter(Boolean).join(' ');
  const isSoftNonTechDomain = SOFT_DOMAIN_RE.test(assetMetaText) && !TECH_DOMAIN_RE.test(assetMetaText);

  // Rule 9: highest_question_form (warning only; permits single or compound multi-question framing)
  const rawHighestQuestion = isDraft
    ? (typeof input.highest_question === 'string' ? input.highest_question : null)
    : (src.declarations?.highest_question?.value ?? (typeof src.declarations?.highest_question === 'string' ? src.declarations.highest_question : null));
  const highestQuestion = typeof rawHighestQuestion === 'string' ? rawHighestQuestion.normalize('NFC').trim() : '';
  if (highestQuestion) {
    const hqField = isDraft ? 'highest_question' : '/payload/declarations/highest_question';
    if (!/[?？]/u.test(highestQuestion)) {
      warnings.push(craftFinding(
        'highest_question_form',
        'warning',
        hqField,
        'missing_question_mark',
        `highest_question "${highestQuestion}" is written as a declarative statement (missing ? / ？).`,
        'Rewrite highest_question as a genuine question (single or compound) ending with ? or ？.',
        fOpts,
      ));
    } else if (!/[?？]\s*$/u.test(highestQuestion)) {
      warnings.push(craftFinding(
        'highest_question_form',
        'warning',
        hqField,
        'question_mark_not_trailing',
        `highest_question "${highestQuestion}" contains a question mark before the end without a trailing ? / ？.`,
        'End highest_question with ? or ？ so the asset frames an authentic overarching question.',
        fOpts,
      ));
    }
  }

  const normalizedFocuses = [];
  let yonghuCount = 0;
  let yanjinCount = 0;
  let heshiCount = 0;
  let enUserCount = 0;

  judgments.forEach((j, i) => {
    if (!isObj(j)) return;
    const jid = typeof j.id === 'string' ? j.id : null;
    const focusPath = isDraft ? `judgments[${i}].focus` : `/payload/judgments/${i}/focus`;
    const stmtPath = isDraft ? `judgments[${i}].statement` : `/payload/judgments/${i}/core_expression/statement`;
    const focus = typeof j.focus === 'string' ? j.focus.normalize('NFC').trim() : '';
    const stmt = isDraft
      ? (isText(j.statement) ? j.statement.trim() : (typeof j.formation_rule === 'string' ? j.formation_rule.trim() : (isText(j.formation_rule?.statement) ? j.formation_rule.statement.trim() : '')))
      : (isText(j.core_expression?.statement) ? j.core_expression.statement.trim() : '');
    const lang = detectFocusLanguage(focus, manifestLanguages);
    const localOpts = { allowRead, judgmentId: jid };

    // Rule 7 (ID check): register_purity on internal eval abbreviation leaked into public ID
    if (jid && INTERNAL_ID_LEAK_RE.test(jid)) {
      warnings.push(craftFinding(
        'register_purity', 'warning', isDraft ? `judgments[${i}].id` : `/payload/judgments/${i}/id`,
        'internal_eval_id_token',
        `Public judgment ID "${jid}" exposes an internal evaluation abbreviation.`,
        'Rename the ID to reflect the domain concept rather than internal eval tags (e.g. snf, eval, wip).',
        localOpts,
      ));
    }

    if (focus) {
      // Rule 1: single_question_only
      const qMarks = focus.match(/[?？]/g) || [];
      let singleQOk = false;
      if (qMarks.length === 0) {
        errors.push(craftFinding(
          'single_question_only', 'error', focusPath, 'missing_question_mark',
          `focus "${focus}" is not a question (missing trailing ? / ？).`,
          'Rewrite as one genuine, natural question ending with a single ? or ？.',
          localOpts,
        ));
      } else if (qMarks.length >= 2) {
        errors.push(craftFinding(
          'single_question_only', 'error', focusPath, 'multiple_questions',
          `focus "${focus}" bundles ${qMarks.length} question marks.`,
          'Split into separate entries or distill to one focused question with exactly one trailing ? / ？.',
          localOpts,
        ));
      } else if (!/[?？]\s*$/u.test(focus)) {
        errors.push(craftFinding(
          'single_question_only', 'error', focusPath, 'question_mark_not_trailing',
          `focus "${focus}" places its question mark before the end.`,
          'Place the single ? / ？ at the very end of the question.',
          localOpts,
        ));
      } else {
        singleQOk = true;
      }

      // Rule 2: no_imperative_question
      if (singleQOk) {
        if (lang === 'en') {
          const startsGenuine = EN_QUESTION_START_RE.test(focus) || EN_CLAUSE_QUESTION_RE.test(focus);
          if (!startsGenuine && EN_IMPERATIVE_OPENER_RE.test(focus)) {
            errors.push(craftFinding(
              'no_imperative_question', 'error', focusPath, 'imperative_verb_with_question_mark',
              `focus "${focus}" bolts "?" onto an imperative command.`,
              'Reframe as a genuine inquiry (for example starting with How, Why, What, When, Should, or Which).',
              localOpts,
            ));
          }
        } else {
          const hasInterrogative = ZH_INTERROGATIVE_RE.test(focus);
          if (!hasInterrogative) {
            const reason = ZH_DIRECTIVE_RE.test(focus) ? 'directive_with_question_mark' : 'statement_with_question_mark';
            errors.push(craftFinding(
              'no_imperative_question', 'error', focusPath, reason,
              `focus "${focus}" appends "？" to a directive or declarative statement without genuine inquiry framing.`,
              'Rewrite with a genuine question frame (e.g. 如何 / 为什么 / 哪些 / 是否 / 还是 / 吗).',
              localOpts,
            ));
          }
        }
      }

      // Rule 3: focus_length_ceiling
      const len = evaluateFocusLength(focus, manifestLanguages);
      if (len.level === 'error') {
        errors.push(craftFinding(
          'focus_length_ceiling', 'error', focusPath, len.reason,
          len.lang === 'zh'
            ? `focus has ${len.units} weighted units / ${len.chars} chars (limit: ${len.limits.min_units}–${len.limits.error_above_units} units, max ${len.limits.max_chars} chars; punctuation & whitespace excluded).`
            : `focus has ${len.words} words / ${len.chars} chars (limit: ${len.limits.min_words}–${len.limits.error_above_words} words, max ${len.limits.error_above_chars} chars).`,
          'Rewrite naturally to fit single-source quality-contract.json limits; put routing cues in applies_when.',
          localOpts,
        ));
      } else if (len.level === 'warning') {
        warnings.push(craftFinding(
          'focus_length_ceiling', 'warning', focusPath, len.reason,
          len.lang === 'zh'
            ? `focus has ${len.units} weighted units / ${len.chars} chars (above preferred ceiling ${len.limits.warning_above_units} units; hard error at ${len.limits.error_above_units} units or ${len.limits.max_chars} chars).`
            : `focus has ${len.words} words / ${len.chars} chars (above preferred ceiling ${len.limits.warning_above_words} words / ${len.limits.preferred_max_chars} chars; hard error at ${len.limits.error_above_words} words or ${len.limits.error_above_chars} chars).`,
          'Consider tightening focus and moving scenario keywords into applies_when.',
          localOpts,
        ));
      }

      // Rule 4: no_strawman_binary
      if ((lang === 'zh' && focus.includes('还是') && ZH_STRAWMAN_RE.test(focus))
        || (lang === 'en' && /\bor\b/i.test(focus) && EN_STRAWMAN_RE.test(focus))) {
        errors.push(craftFinding(
          'no_strawman_binary', 'error', focusPath, 'strawman_caricature_option',
          `focus "${focus}" pairs a sensible choice against an absurd or self-sabotaging strawman.`,
          'Replace the loaded binary with the real tension between two plausible priorities, or ask an open question.',
          localOpts,
        ));
      }

      // Rule 6: qa_polarity_consistency
      if (singleQOk && stmt) {
        const cleanStmt = stripLeadingQuotes(stmt);
        const isOpenZh = lang === 'zh' && ZH_OPEN_ENDED_RE.test(focus) && !ZH_BINARY_QUESTION_RE.test(focus);
        let isOpenEn = false;
        if (lang === 'en') {
          const commaIdx = focus.indexOf(',');
          const mainClause = commaIdx >= 0 ? focus.slice(commaIdx + 1).trim() : focus;
          isOpenEn = EN_OPEN_ENDED_RE.test(mainClause) || (commaIdx < 0 && EN_OPEN_ENDED_RE.test(focus));
        }
        if ((isOpenZh && ZH_BARE_BINARY_LEAD_RE.test(cleanStmt)) || (isOpenEn && EN_BINARY_LEAD_RE.test(cleanStmt))) {
          errors.push(craftFinding(
            'qa_polarity_consistency', 'error', stmtPath, 'bare_binary_lead_for_open_question',
            `statement opens with a bare binary answer ("${cleanStmt.slice(0, 12)}") to an open-ended question "${focus}".`,
            'Answer the open-ended question directly instead of leading with Yes/No/不是。/是的。/明确拒绝.',
            localOpts,
          ));
        }
      }

      // Collect for Rule 8: no_near_duplicate_focus
      normalizedFocuses.push({
        path: focusPath,
        judgmentId: jid,
        lang,
        norm: normalizeFocusForSim(focus),
        tokens: focusSimilarityTokens(focus, lang),
        raw: focus,
      });
    }
  });

  // Rule 5 & Rule 7 (text scan across all fields + shared_declarations + examples + asset-level text)
  const textEntries = collectCraftTextEntries(input, isDraft, options);
  const seenRepeatKey = new Set();
  const seenJargonFields = new Set();
  for (const entry of textEntries) {
    const rep = detectQuestionTypoOrRepeat(entry.text);
    if (rep) {
      const dedupKey = `${entry.judgmentId ?? entry.field}|${rep.reason}|${rep.snippet}`;
      if (!seenRepeatKey.has(dedupKey)) {
        seenRepeatKey.add(dedupKey);
        errors.push(craftFinding(
          'no_repeated_substring_or_typo', 'error', entry.field, rep.reason,
          `Detected ${rep.reason} ("${rep.snippet}") in authored prose.`,
          'Remove duplicated characters, duplicated phrases, or repeated punctuation.',
          { allowRead, judgmentId: entry.judgmentId },
        ));
      }
    }
    if (BOILERPLATE_PREFIX_RE.test(entry.text)) {
      warnings.push(craftFinding(
        'register_purity', 'warning', entry.field, 'boilerplate_template_prefix',
        `Detected mechanical boilerplate prefix in "${entry.text.slice(0, 32)}".`,
        'Write a concrete, natural domain scenario without generator template prefixes.',
        { allowRead, judgmentId: entry.judgmentId },
      ));
    }
    if (isSoftNonTechDomain && !seenJargonFields.has(entry.field)) {
      seenJargonFields.add(entry.field);
      const entrySpans = findQuotedSpans(entry.text);
      yonghuCount += countRegisterJargonMatches(entry.text, /用户/g, entrySpans);
      yanjinCount += countRegisterJargonMatches(entry.text, /严禁/g, entrySpans);
      heshiCount += countRegisterJargonMatches(entry.text, /核实/g, entrySpans, { heshiContextOnly: true });
      enUserCount += countRegisterJargonMatches(entry.text, /\busers?\b/gi, entrySpans);
    }
  }
  if (isSoftNonTechDomain && yonghuCount >= 2) {
    warnings.push(craftFinding(
      'register_purity', 'warning', isDraft ? 'judgments' : '/payload/judgments', 'domain_register_jargon_yonghu',
      `Detected engineering/support term "用户" ${yonghuCount} times in a non-engineering/interpersonal/aesthetic work.`,
      'Prefer domain-natural wording (such as 对方 / 读者 / 听众 / 来访者) where appropriate.',
      fOpts,
    ));
  }
  if (isSoftNonTechDomain && yanjinCount >= 1) {
    warnings.push(craftFinding(
      'register_purity', 'warning', isDraft ? 'judgments' : '/payload/judgments', 'domain_register_jargon_yanjin',
      `Detected legalistic/bureaucratic term "严禁" ${yanjinCount} time(s) in a non-engineering/interpersonal/aesthetic work.`,
      'Prefer natural human-register boundaries (such as 避免 / 不宜 / 不应 / 切忌) instead of bureaucratic policy phrasing.',
      fOpts,
    ));
  }
  if (isSoftNonTechDomain && heshiCount >= 1) {
    warnings.push(craftFinding(
      'register_purity', 'warning', isDraft ? 'judgments' : '/payload/judgments', 'domain_register_jargon_heshi',
      `Detected support/audit term "核实" ${heshiCount} time(s) in a non-engineering/interpersonal/aesthetic work.`,
      'Prefer domain-natural wording (such as 确认 / 问清 / 对照 / 了解清楚) where appropriate.',
      fOpts,
    ));
  }
  if (isSoftNonTechDomain && enUserCount >= 1) {
    warnings.push(craftFinding(
      'register_purity', 'warning', isDraft ? 'judgments' : '/payload/judgments', 'domain_register_jargon_user',
      `Detected product/engineering term "user(s)" ${enUserCount} time(s) in a non-engineering/interpersonal/aesthetic work.`,
      'Prefer domain-natural wording (such as reader / listener / conversation partner / audience) where appropriate.',
      fOpts,
    ));
  }

  // Rule 8: no_near_duplicate_focus
  for (let i = 0; i < normalizedFocuses.length; i++) {
    for (let k = i + 1; k < normalizedFocuses.length; k++) {
      const a = normalizedFocuses[i];
      const b = normalizedFocuses[k];
      if (!a.norm || !b.norm) continue;
      if (a.norm === b.norm) {
        warnings.push(craftFinding(
          'no_near_duplicate_focus', 'warning', b.path, 'exact_duplicate_focus',
          `focus duplicates ${a.path} ("${b.raw}").`,
          'Split distinct sub-questions or merge duplicate entries.',
          { allowRead, judgmentId: b.judgmentId },
        ));
        continue;
      }
      if (a.lang !== b.lang) continue;
      const minSize = a.lang === 'zh' ? 6 : 4;
      if (a.tokens.size < minSize || b.tokens.size < minSize) continue;
      const sim = jaccard(a.tokens, b.tokens);
      if (sim >= 0.72) {
        warnings.push(craftFinding(
          'no_near_duplicate_focus', 'warning', b.path, 'near_duplicate_focus',
          `focus closely overlaps ${a.path} (Jaccard=${sim.toFixed(2)}).`,
          'Clarify how these two questions differ or merge overlapping entries.',
          { allowRead, judgmentId: b.judgmentId },
        ));
      }
    }
  }

  return {
    tier: 'CRAFT_CHECKED',
    contract: QUALITY_CONTRACT.schema,
    contract_version: QUALITY_CONTRACT.version,
    status: errors.length > 0 ? 'errors' : (warnings.length > 0 ? 'warnings' : 'clean'),
    error_count: errors.length,
    warning_count: warnings.length,
    errors,
    warnings,
  };
}

module.exports = {
  QUALITY_CONTRACT,
  IMPLEMENTED_CRAFT_RULE_IDS,
  evaluateCraftChecks,
  canonicalJson,
  normalizedRelations,
  dependencyEdges,
  systemWarnings,
  affectedByChange,
  analyzeClosureCascades,
  measureCatalogBudgetMetrics,
  evaluateTierBAdvisories,
  evaluateScopeSafetyExclusionAdvisory,
  extractDroppedTriggerTerms,
  buildCatalogPreview,
  verifyVerbatimQuotes,
  checkDerivationLicense,
  scanStalenessSpans,
  runTraceCheck,
  EN_STOPWORDS,
  ZH_PARTICLES,
  normalizeStem,
  extractTopicTokens,
  intersectSets,
  jaccard,
  NEGATED_ALLOW_RE,
  NEGATED_PROTECT_RE,
  PROHIBIT_RE,
  ALLOW_RE,
  OPPOSING_CONCEPT_PAIRS,
  classifyStance,
  hasOpposingConceptPair,
  detectExemplarProseContradiction,
  normalizeJudgmentForTrace,
  normalizeForPairCompare,
  meaningfulCharCount,
  isPlaceholderBoundaryText,
  isSubstantiveBoundaryText,
  extractQuotedLiterals,
  containsUnnegatedLiteral,
  PLACEHOLDER_TEXT_RE,
  PLACEHOLDER_BOUNDARY_RE,
  BOUNDARY_MIN_MEANINGFUL_CHARS,
  EXPLICIT_BRAKE_SIGNAL_RE,
  BEFORE_LABEL_RE,
  AFTER_LABEL_RE,
  computeAdvisories,
  weightedFocusUnits,
  catalogWhenWeightedUnits,
  clipWhenCueForTierB,
  CATALOG_WHEN_CJK_WEIGHT,
  FOCUS_WEIGHTED_UNIT_LIMIT,
};
