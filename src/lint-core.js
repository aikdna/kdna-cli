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
  const maxCatalogRatio = typeof options.maxCatalogRatio === 'number' ? options.maxCatalogRatio : 0.35;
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
  computeAdvisories,
  weightedFocusUnits,
  FOCUS_WEIGHTED_UNIT_LIMIT,
};
