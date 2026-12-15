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
  compileDraft,
  computeAdvisories,
  weightedFocusUnits,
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

function estimateJudgmentCompactBytes(j) {
  if (!isObj(j)) return 0;
  const slim = {
    id: j.id,
    focus: j.focus,
    scope: j.scope?.statement ?? null,
    form: j.form,
    statement: j.core_expression?.statement ?? null,
    formation_rule: j.formation_rule?.statement ?? null,
    boundaries: j.boundaries?.state === 'provided' ? j.boundaries.value : null,
    exceptions: j.exceptions?.state === 'provided' ? j.exceptions.value : null,
    misuse: j.misuse?.state === 'provided' ? j.misuse.value : null,
    lifecycle: j.lifecycle ?? null,
  };
  return utf8Bytes(JSON.stringify(slim));
}

function estimateGlobalCompactFloorBytes(source) {
  if (Array.isArray(source?.nodes)) {
    let sum = 256;
    for (const node of source.nodes) {
      if (node.role === 'asset_declaration') {
        const v = node.value ?? {};
        sum += utf8Bytes(JSON.stringify({
          title: v.title,
          scope: v.scope,
          declarations: v.declarations,
          misuse: v.misuse,
          exceptions: v.exceptions,
        }));
      } else if (node.role === 'shared_declaration') {
        sum += utf8Bytes(JSON.stringify(node.value ?? {}));
      }
    }
    return sum;
  }
  return utf8Bytes(JSON.stringify({
    scope: source?.scope ?? null,
    declarations: source?.declarations ?? null,
    shared_declarations: source?.shared_declarations ?? [],
    exceptions: source?.exceptions ?? [],
    misuse: source?.misuse ?? [],
  })) + 256;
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

function analyzeClosureCascades(input, options = {}) {
  const source = resolveIrOrPayload(input);
  const judgments = extractJudgmentsFromIrOrPayload(source);
  const relations = normalizedRelations(source);
  const totalJudgments = judgments.length;
  const maxCatalogRatio = typeof options.maxCatalogRatio === 'number' ? options.maxCatalogRatio : 0.25;
  const minCascadeCount = Number.isInteger(options.minCascadeCount) ? options.minCascadeCount : 4;

  const adj = buildMandatoryPullGraph(judgments, relations);
  const compactBytesByJudgment = new Map(judgments.map(j => [j.id, estimateJudgmentCompactBytes(j)]));
  const globalFloor = estimateGlobalCompactFloorBytes(source);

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
  const cascadeWarnings = [];
  const culpritEdgeCounts = new Map();

  for (const j of judgments) {
    const jid = j.id;
    const bfs = bfsClosureTree(jid, adj);
    let closureJudgmentIds = bfs.reached;
    let rawIrBytes = null;
    if (hasIrClosures && irClosureByJudgment.has(jid)) {
      const nodeIds = irClosureByJudgment.get(jid);
      rawIrBytes = nodeIds.reduce((acc, nid) => acc + (nodeBytesById.get(nid) ?? 0), 0);
      const irJudgments = nodeIds.map(nid => judgmentIdByNodeId.get(nid)).filter(Boolean);
      if (irJudgments.length > 0) closureJudgmentIds = irJudgments;
    }
    const estimatedFloorBytes = globalFloor + closureJudgmentIds.reduce(
      (acc, cid) => acc + (compactBytesByJudgment.get(cid) ?? 0),
      0,
    );
    const count = closureJudgmentIds.length;
    const ratio = totalJudgments > 0 ? Number((count / totalJudgments).toFixed(4)) : 0;
    const isCascade = totalJudgments >= minCascadeCount
      && bfs.maxHops >= 2
      && count >= minCascadeCount
      && ratio > maxCatalogRatio;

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

    const row = {
      judgment_id: jid,
      closure_judgment_count: count,
      catalog_ratio: ratio,
      max_brake_hops: bfs.maxHops,
      estimated_floor_bytes: estimatedFloorBytes,
      ...(rawIrBytes !== null ? { raw_ir_closure_bytes: rawIrBytes } : {}),
      closure_judgment_ids: closureJudgmentIds,
      ...(topCulprits.length ? { culprit_bridge_edges: topCulprits } : {}),
    };
    perJudgment.push(row);

    if (isCascade) {
      const lead = topCulprits[0];
      const leadDesc = lead
        ? ` via ${lead.kind}${lead.relation_id ? ` (${lead.relation_id})` : ''} ${lead.from} -> ${lead.to} (hop ${lead.hop}, pulls ${lead.downstream_judgment_count} judgments)`
        : '';
      cascadeWarnings.push({
        code: 'KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE',
        judgment_id: jid,
        closure_judgment_count: count,
        total_judgments: totalJudgments,
        catalog_ratio: ratio,
        max_brake_hops: bfs.maxHops,
        estimated_floor_bytes: estimatedFloorBytes,
        culprit_bridge_edges: topCulprits,
        message: `Selecting "${jid}" pulls ${count}/${totalJudgments} judgments (${Math.round(ratio * 100)}%, ${bfs.maxHops} mandatory hops, ~${estimatedFloorBytes} B compact floor)${leadDesc}. Use "complement" for non-brake cross-topic links or keep "conflict" pairs disjoint.`,
      });
    }
  }

  const maxClosureCount = perJudgment.reduce((m, r) => Math.max(m, r.closure_judgment_count), 0);
  const maxFloorBytes = perJudgment.reduce((m, r) => Math.max(m, r.estimated_floor_bytes), 0);
  const maxBrakeHops = perJudgment.reduce((m, r) => Math.max(m, r.max_brake_hops), 0);
  const topBridgeEdges = [...culpritEdgeCounts.values()].sort((a, b) => (
    b.cascade_root_count - a.cascade_root_count
    || b.max_downstream_judgment_count - a.max_downstream_judgment_count
    || (a.from < b.from ? -1 : 1)
  ));

  return {
    status: cascadeWarnings.length > 0 ? 'cascade_detected' : 'clean',
    total_judgments: totalJudgments,
    max_closure_judgment_count: maxClosureCount,
    max_catalog_ratio: totalJudgments > 0 ? Number((maxClosureCount / totalJudgments).toFixed(4)) : 0,
    max_brake_hops: maxBrakeHops,
    max_estimated_floor_bytes: maxFloorBytes,
    top_culprit_bridge_edges: topBridgeEdges,
    cascade_warnings: cascadeWarnings,
    per_judgment: perJudgment,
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

const NEGATED_ALLOW_RE = /\b(?:never|do\s+not|don't|must\s+not|shall\s+not|cannot|can't|not|forbid|prohibit|ban)\s+(?:to\s+)?(?:allow|permit|enable|skip|bypass|waive|accept|upload|send|transmit|auto[- ]?approve|auto[- ]?deploy)\b|\b(?:no|zero|without|never|not|forbid|prohibit|ban|avoid|eliminate|remove)\s+(?:(?:log(?:ging)?|print(?:ing)?|stor(?:e|ing)|send(?:ing)?|writ(?:e|ing)|expos(?:e|ing))\s+)?(?:unencrypted|plaintext|unredacted|raw\s+pii|fail[- ]open)\b|(?:禁止|严禁|不得|不允许|不可|不准)(?:允许|放行|跳过|绕过|免除|直接|自动|明文|未脱敏|未加密)|(?:零|无|杜绝|避免)(?:明文|未脱敏|未加密)/giu;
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

// ---- Deterministic Trace-Check Static Lint (`kdna lint --trace-check`) --------------

const PLACEHOLDER_TEXT_RE = /^(?:todo\b.*|tbd\b.*|n\/?a|none|placeholder|fixme\b.*|xxx+|\.+|-+|待补充.*|待定.*|暂无.*|略)$/iu;
const EXPLICIT_BRAKE_SIGNAL_RE = /\b(?:never|do\s+not|don't|must\s+not|shall\s+not|cannot|can't|forbid|forbidden|prohibit|prohibited|ban|banned|reject|rejected|refuse|refused|block|blocked|deny|denied|stop|halt|avoid|unless|except|instead\s+of|rather\s+than)\b|(?:绝不|不要|不得|不允许|不可|不准|禁止|严禁|拒绝|阻断|停用|停止|避免|除非|除了|宁可|而不是)/iu;
const BEFORE_LABEL_RE = /^(?:rejected\s+before|改前（退回写法）|改前|before)\s*[:：]\s*/iu;
const AFTER_LABEL_RE = /^(?:accepted\s+after|改后（采用写法）|改后|after)\s*[:：]\s*/iu;
const LOCAL_NEGATION_WINDOW_RE = /(?:\b(?:never|do\s+not|don't|must\s+not|avoid|forbid|prohibit|ban|without|not|remove|drop|strip|omit)\b|(?:禁止|严禁|不要|不得|不可|避免|去掉|移除|删除|杜绝|不写|不用|不加))\s*$/iu;
const QUOTED_LITERAL_RE = /(?:"([^"\n]{3,80})"|'([^'\n]{3,80})'|`([^`\n]{3,80})`|「([^」\n]{2,80})」|『([^』\n]{2,80})』)/gu;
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

function extractQuotedLiterals(text) {
  const out = [];
  const raw = String(text || '');
  QUOTED_LITERAL_RE.lastIndex = 0;
  let m;
  while ((m = QUOTED_LITERAL_RE.exec(raw)) !== null) {
    const val = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
    if (val && meaningfulCharCount(val) >= 2) out.push(val);
  }
  return out;
}

function containsUnnegatedLiteral(haystack, literal) {
  const hay = String(haystack || '');
  const hayLower = hay.toLowerCase();
  const litLower = literal.toLowerCase();
  let pos = hayLower.indexOf(litLower);
  while (pos !== -1) {
    const prefix = hay.slice(Math.max(0, pos - 32), pos);
    if (!LOCAL_NEGATION_WINDOW_RE.test(prefix)) return true;
    pos = hayLower.indexOf(litLower, pos + litLower.length);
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
      if (typeof item === 'string' && item.trim()) boundaries.push({ statement: item.trim(), effect: 'limit' });
      else if (isObj(item) && isText(item.statement)) boundaries.push({ statement: item.statement.trim(), effect: item.effect ?? 'limit' });
    }
  } else if (j.boundaries?.state === 'provided' && Array.isArray(j.boundaries.value)) {
    for (const item of j.boundaries.value) {
      if (typeof item === 'string' && item.trim()) boundaries.push({ statement: item.trim(), effect: 'limit' });
      else if (isObj(item) && isText(item.statement)) boundaries.push({ statement: item.statement.trim(), effect: item.effect ?? 'limit' });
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

  // 1. Conflict against parent core statement polarity / opposing concepts
  if (parent.statement) {
    const parentStance = classifyStance(parent.statement);
    const polarityOpposite =
      (parentStance.polarity === 'prohibit' && acceptedStance.polarity === 'allow')
      || (parentStance.polarity === 'allow' && acceptedStance.polarity === 'prohibit');
    if (polarityOpposite || hasOpposingConceptPair(parent.statement, accepted)) {
      return {
        reason: 'parent_statement_polarity_contradiction',
        parent_polarity: parentStance.polarity,
        accepted_polarity: acceptedStance.polarity,
      };
    }
  }

  // 2. Violation of parent boundaries
  for (const b of parent.boundaries) {
    const bText = b.statement;
    const bStance = classifyStance(bText);
    const bTokens = extractTopicTokens(bText);
    const shared = intersectSets(bTokens, acceptedTokens);
    if (hasOpposingConceptPair(bText, accepted)) {
      return {
        reason: 'parent_boundary_concept_contradiction',
        parent_polarity: bStance.polarity,
        accepted_polarity: acceptedStance.polarity,
      };
    }
    if (bStance.polarity === 'prohibit' && acceptedStance.polarity === 'allow' && shared.length >= 1) {
      return {
        reason: 'parent_boundary_polarity_contradiction',
        parent_polarity: bStance.polarity,
        accepted_polarity: acceptedStance.polarity,
      };
    }
    if (bStance.polarity === 'prohibit' || b.effect === 'exclude' || EXPLICIT_BRAKE_SIGNAL_RE.test(bText)) {
      for (const lit of extractQuotedLiterals(bText)) {
        if (containsUnnegatedLiteral(accepted, lit)) {
          return { reason: 'parent_boundary_forbidden_literal' };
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
    if (mStance.polarity === 'prohibit' || EXPLICIT_BRAKE_SIGNAL_RE.test(mText)) {
      // Prohibitive misuse wording ("Never ...", "Do not ..."): opposing polarity or concept pair contradicts it.
      if (hasOpposingConceptPair(mText, accepted) || (acceptedStance.polarity === 'allow' && shared.length >= 1)) {
        return {
          reason: 'parent_misuse_prohibition_violated',
          parent_polarity: mStance.polarity,
          accepted_polarity: acceptedStance.polarity,
        };
      }
      for (const lit of extractQuotedLiterals(mText)) {
        if (containsUnnegatedLiteral(accepted, lit)) {
          return { reason: 'parent_misuse_forbidden_literal' };
        }
      }
    } else if (acceptedStance.polarity !== 'prohibit') {
      // Descriptive misuse anti-pattern ("Skipping canary checks...", "在文末贴空洞免责声明"):
      // accepted text endorsing the same anti-pattern without negation violates misuse.
      if ((acceptedStance.polarity === 'allow' && shared.length >= 2) || (shared.length >= 2 && jaccard(mTokens, acceptedTokens) >= 0.45)) {
        return { reason: 'parent_misuse_antipattern_matched' };
      }
    }
  }

  return null;
}

function runTraceCheck(input, options = {}) {
  const isDraft = isObj(input) && input.format === DRAFT_FORMAT;
  const errors = [];
  const warnings = [];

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
      const endorsedTexts = segs.has_contrast_markers
        ? [segs.after, strippedResult].filter(t => typeof t === 'string' && t.trim() !== '')
        : hasLabeledContrastFields
          ? [strippedResult].filter(t => typeof t === 'string' && t.trim() !== '')
          : [strippedResult, ex.application].filter(t => typeof t === 'string' && t.trim() !== '');
      for (const jid of ex.judgment_ids) {
        const parent = judgmentsById.get(jid);
        if (!parent) continue;
        let hit = null;
        for (const text of endorsedTexts) {
          hit = detectExemplarProseContradiction(text, parent);
          if (hit) break;
        }
        if (hit) {
          errors.push({
            code: 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION',
            severity: 'error',
            example_id: ex.id,
            judgment_id: parent.id,
            field: `${ex.field}.result`,
            reason: hit.reason,
            message: `Native example "${ex.id}" contradicts parent judgment "${parent.id}" (${hit.reason}).`,
          });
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
        errors.push({
          code: 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION',
          severity: 'error',
          example_id: note.id,
          judgment_id: parent.id,
          field: note.field,
          reason: hit.reason,
          message: `Contrastive craft note "${note.id}" contradicts parent judgment "${parent.id}" (${hit.reason}).`,
        });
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
        if (j.boundaries.length === 0 && !OPEN_QUESTION_DEFERRAL_RE.test(combinedOpenText)) {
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
    const settledFieldsToCheck = [
      { field: `${jField}.statement`, text: j.statement },
      ...j.boundaries.map((b, bIdx) => ({ field: `${jField}.boundaries[${bIdx}]`, text: b.statement })),
    ];
    for (const entry of settledFieldsToCheck) {
      if (entry.text && (hasUnresolvedMarker(entry.text) || PLACEHOLDER_TEXT_RE.test(entry.text))) {
        warnings.push({
          code: 'KDNA_LINT_OPEN_QUESTION_HYGIENE',
          severity: 'warning',
          judgment_id: j.id,
          field: entry.field,
          reason: 'unresolved_marker_in_settled_judgment',
          message: `Settled judgment "${j.id}" contains an unresolved/open-question authoring marker; resolve the prose or explicitly mark answer_kind: "other" with answer_other.`,
        });
        break;
      }
    }

    // 4. Unbraked platitude warning: positive guidance lacking boundaries, exceptions, misuse, and native 0.6.0 examples
    const hasBoundaries = j.boundaries.length > 0;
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
      message: `Judgment "${j.id}" states positive guidance without boundaries, conditional exceptions, misuse warnings, or native 0.6.0 examples; add a concrete limit or contrastive example.`,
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

  return {
    status: errors.length > 0 ? 'errors' : (warnings.length > 0 ? 'warnings' : 'clean'),
    error_count: errors.length,
    warning_count: warnings.length,
    example_count: nativeExamples.length,
    open_question_judgment_count: openQuestionJudgmentCount,
    errors,
    warnings,
  };
}

module.exports = {
  canonicalJson,
  normalizedRelations,
  dependencyEdges,
  systemWarnings,
  affectedByChange,
  analyzeClosureCascades,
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
  PLACEHOLDER_TEXT_RE,
  EXPLICIT_BRAKE_SIGNAL_RE,
  BEFORE_LABEL_RE,
  AFTER_LABEL_RE,
  computeAdvisories,
  weightedFocusUnits,
  FOCUS_WEIGHTED_UNIT_LIMIT,
};
