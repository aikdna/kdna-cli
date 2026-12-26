'use strict';
// Pure "Reading" capability: structural diff of two admitted whole-asset views
// (the objects returned by inspectWholeSectionSnapshot) and a plain-text renderer.
// No I/O, no ANSI colour, deterministic ordering (code-point order of ids).

const { wrap: wrapHuman, extractReadingSections } = require('./human.js');
const {
  QUALITY_CONTRACT,
  evaluateCraftChecks,
  analyzeClosureCascades,
  measureCatalogBudgetMetrics,
  meaningfulCharCount,
  isSubstantiveBoundaryText,
  weightedFocusUnits,
} = require('./lint-core.js');
const FORMAT = 'kdna.diff/1';
const STRUCTURAL_PARITY_FORMAT = 'kdna.diff.structural-parity/1';
const DIFF_REGRESSION_AUDIT_FORMAT = 'kdna.diff.regression-audit/1';
const REVIEW_STAGE_A_FORMAT = 'kdna.review.stage-a/1';
const REVIEW_DIFF_FORMAT = 'kdna.review.diff/1';

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value === undefined ? null : value);
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Leaf-level comparison of two JSON values; returns [{path,left,right}] sorted by path.
// A missing side is reported as undefined->null-free: the key is simply absent (left/right = undefined is
// normalised to null with the `absent` marker so JSON output stays honest).
function fieldDiffs(left, right, path = '', out = []) {
  if (left !== undefined && right !== undefined && canonicalJson(left) === canonicalJson(right)) return out;
  if (isObject(left) && isObject(right)) {
    for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
      fieldDiffs(left[key], right[key], path === '' ? key : path + '.' + key, out);
    }
    return out;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index++) fieldDiffs(left[index], right[index], path + '[' + index + ']', out);
    return out;
  }
  out.push({ path: path === '' ? '(value)' : path, left: left === undefined ? null : left, right: right === undefined ? null : right, ...(left === undefined ? { left_absent: true } : {}), ...(right === undefined ? { right_absent: true } : {}) });
  return out;
}

function nodesOf(view) { return Array.isArray(view?.ir?.nodes) ? view.ir.nodes : []; }

const CONDITION_ROLES = new Set(['condition', 'exception', 'boundary', 'misuse']);
const RELATION_ROLES = new Set(['relationship']);
// Core emits `result`, `result_contract`, and `method_component` IR mirror nodes owned by a judgment
// whose full content is already embedded inside `judgment.value`, and also emits judgment-owned
// `boundary`, `exception`, and `misuse` nodes plus exception-owned replacement `boundary` nodes
// that duplicate the embedded bodies inside judgments/exceptions. Exclude these mirror nodes so
// every judgment or exception edit is reported once instead of duplicated 2-3x.
const JUDGMENT_MIRROR_ROLES = new Set(['result', 'result_contract', 'method_component', 'boundary', 'exception', 'misuse']);

// Group nodes by role family, keyed by "<role>|<target id>" (node ids are content hashes, so they
// cannot identify "the same item" across versions; the target id is the stable authored identity).
function indexNodes(view) {
  const judgments = new Map(), conditions = new Map(), declarations = new Map();
  let assetDeclaration = null;
  const allNodes = nodesOf(view);
  for (const node of allNodes) {
    if (node.role === 'judgment') {
      const target = node?.target?.id ?? node?.value?.id ?? node?.id;
      judgments.set(String(target), node.value);
    }
  }
  for (const node of allNodes) {
    if (node.role === 'judgment') continue;
    const target = node?.target?.id ?? node?.value?.id ?? node?.id;
    if (node.role === 'asset_declaration') { assetDeclaration = node.value ?? null; continue; }
    if (RELATION_ROLES.has(node.role)) continue;
    const ownerJudgment = node.owner_judgment_id ?? (node.owner?.kind === 'judgment' ? node.owner.id : null);
    if (JUDGMENT_MIRROR_ROLES.has(node.role) && ownerJudgment && judgments.has(String(ownerJudgment))) continue;
    if (node.role === 'boundary' && node.owner?.kind === 'exception') continue;
    if (CONDITION_ROLES.has(node.role)) conditions.set(node.role + '|' + target, node.value);
    else declarations.set(node.role + '|' + target, node.value);
  }
  return { judgments, conditions, declarations, assetDeclaration };
}

function nodeNames(view) {
  const names = new Map();
  for (const node of nodesOf(view)) names.set(node.id, node.role + ':' + (node?.target?.id ?? node.id));
  return names;
}

// Authored semantic relationships (`ir.relationships`) kept strictly separate from internal IR edges.
function indexRelationships(view) {
  const map = new Map();
  const relationships = Array.isArray(view?.ir?.relationships) ? view.ir.relationships : [];
  for (const row of relationships) {
    const value = isObject(row) && isObject(row.value) ? row.value : row;
    const participants = Array.isArray(value?.participants)
      ? value.participants.map(p => (p?.role?.term ?? '') + '=' + (p?.judgment_ref ?? '')).sort().join(',') : '';
    const key = 'relationship|' + (value?.kind?.term ?? value?.kind ?? '') + '|' + (participants || value?.id || canonicalJson(value));
    map.set(key, value);
  }
  return map;
}

// Mechanical internal IR node-to-node references (`ir.references`), surfaced only in JSON / `--verbose`.
function indexInternalReferences(view) {
  const names = nodeNames(view), map = new Map();
  const references = Array.isArray(view?.ir?.references) ? view.ir.references : [];
  for (const ref of references) {
    if (!isObject(ref)) continue;
    const source = names.get(ref.source_node) ?? ref.source_node, target = names.get(ref.target_node) ?? ref.target_node;
    const key = 'reference|' + source + '->' + target + '|' + (ref.role ?? '');
    const { id, source_node, target_node, ...rest } = ref; // eslint-disable-line no-unused-vars
    map.set(key, { source, target, ...rest });
  }
  return map;
}

function compareMaps(leftMap, rightMap, label) {
  const added = [], removed = [], changed = [];
  let unchanged = 0;
  for (const key of [...new Set([...leftMap.keys(), ...rightMap.keys()])].sort(cmp)) {
    const id = key;
    if (!leftMap.has(key)) added.push(label(id, rightMap.get(key)));
    else if (!rightMap.has(key)) removed.push(label(id, leftMap.get(key)));
    else if (canonicalJson(leftMap.get(key)) === canonicalJson(rightMap.get(key))) unchanged++;
    else changed.push({ id, fields: fieldDiffs(leftMap.get(key), rightMap.get(key)) });
  }
  return { added, removed, changed, unchanged_count: unchanged };
}

function summarize(view) {
  const digest = letter => view?.digests?.[letter]?.observed ?? null;
  return {
    asset: view?.asset ?? null,
    tuple: view?.tuple ?? null,
    digests: { A: digest('A'), C: digest('C'), E: digest('E') },
    ir_digest: view?.verification?.ir_digest?.digest ?? null,
    judgment_count: Array.isArray(view?.ir?.catalog) ? view.ir.catalog.length : 0,
  };
}

function scalarChanges(prefix, left, right) {
  return fieldDiffs(left ?? {}, right ?? {}).map(entry => ({ field: prefix + (entry.path === '(value)' ? '' : '.' + entry.path), left: entry.left, right: entry.right }));
}

function computeAffectedByChange(leftView, rightView, judgmentsDiff, leftJudgments, rightJudgments) {
  const touched = new Set([
    ...(judgmentsDiff.changed ?? []).map(e => e.id),
    ...(judgmentsDiff.removed ?? []).map(e => e.id),
  ]);
  if (touched.size === 0) return [];
  const collectEdges = (view) => {
    const out = [];
    const rels = Array.isArray(view?.ir?.relationships) ? view.ir.relationships : [];
    for (const row of rels) {
      const value = isObject(row) && isObject(row.value) ? row.value : row;
      const kind = value?.kind?.term ?? value?.kind;
      if (!['support', 'qualify', 'conflict', 'complement'].includes(kind)) continue;
      const parts = (value?.participants ?? [])
        .map(p => ({ role: p?.role?.term ?? null, ref: typeof p?.judgment_ref === 'string' ? p.judgment_ref : null }))
        .filter(p => p.ref !== null);
      if (kind === 'support' || kind === 'qualify') {
        const src = parts.find(p => p.role === 'supporter' || p.role === 'qualifier');
        const dst = parts.find(p => p.role === 'claim' || p.role === 'qualified');
        if (src && dst) {
          // Outgoing (supporter/qualifier changed -> claim/qualified affected)
          out.push({ from: src.ref, to: dst.ref, kind, direction: 'outgoing', relation_id: value?.id ?? null });
          // Incoming (claim/qualified changed -> supporter/qualifier needs consistency review)
          out.push({ from: dst.ref, to: src.ref, kind, direction: 'incoming', relation_id: value?.id ?? null });
        }
      } else if ((kind === 'conflict' || kind === 'complement') && parts.length === 2) {
        out.push({ from: parts[0].ref, to: parts[1].ref, kind, direction: 'peer', relation_id: value?.id ?? null });
        out.push({ from: parts[1].ref, to: parts[0].ref, kind, direction: 'peer', relation_id: value?.id ?? null });
      }
    }
    return out;
  };
  const affectedMap = new Map();
  const seenEdges = new Set();
  for (const edge of [...collectEdges(rightView), ...collectEdges(leftView)]) {
    if (!touched.has(edge.from) || touched.has(edge.to)) continue;
    // Only report related judgments that still exist on the right side (if right has any judgments)
    if (rightJudgments.size > 0 && !rightJudgments.has(edge.to)) continue;
    const edgeKey = `${edge.to}|${edge.from}|${edge.kind}|${edge.direction}|${edge.relation_id ?? ''}`;
    if (seenEdges.has(edgeKey)) continue;
    seenEdges.add(edgeKey);
    if (!affectedMap.has(edge.to)) {
      const targetVal = rightJudgments.get(edge.to) ?? leftJudgments.get(edge.to);
      affectedMap.set(edge.to, { judgment_id: edge.to, focus: targetVal?.focus ?? null, affected_by: [] });
    }
    affectedMap.get(edge.to).affected_by.push({
      judgment_id: edge.from,
      kind: edge.kind,
      direction: edge.direction,
      ...(edge.relation_id ? { relation_id: edge.relation_id } : {}),
    });
  }
  return [...affectedMap.values()]
    .sort((a, b) => cmp(a.judgment_id, b.judgment_id))
    .map(entry => ({
      ...entry,
      affected_by: entry.affected_by.sort((a, b) => cmp(a.judgment_id + ':' + a.kind + ':' + a.direction, b.judgment_id + ':' + b.kind + ':' + b.direction)),
    }));
}

/**
 * Compare two admitted whole-asset views.
 * @param {object} leftView  result of inspectWholeSectionSnapshot (the "before" asset)
 * @param {object} rightView result of inspectWholeSectionSnapshot (the "after" asset)
 * @returns {object} kdna.diff/1 JSON. `identical` is a semantic statement (identity, tuple, manifest
 *   declaration, judgments, conditions, relations and other declarations all equal); byte/content
 *   digest differences are reported separately under `digests`, and internal IR reference edges
 *   are reported separately under `internal_references`.
 */
function diffViews(leftView, rightView) {
  const L = indexNodes(leftView), R = indexNodes(rightView);
  const manifestChanged = [
    ...scalarChanges('asset', leftView?.asset, rightView?.asset),
    ...scalarChanges('tuple', leftView?.tuple, rightView?.tuple),
    ...scalarChanges('declaration', L.assetDeclaration, R.assetDeclaration),
  ];
  const labelJudgment = (id, value) => ({ id, focus: value?.focus ?? null });
  const judgments = compareMaps(L.judgments, R.judgments, labelJudgment);
  const conditions = compareMaps(L.conditions, R.conditions, (id, value) => ({ id, summary: value?.statement ?? value?.id ?? null }));
  const relations = compareMaps(indexRelationships(leftView), indexRelationships(rightView), (id, value) => ({ id, value }));
  const internalReferences = compareMaps(indexInternalReferences(leftView), indexInternalReferences(rightView), (id, value) => ({ id, value }));
  const declarations = compareMaps(L.declarations, R.declarations, (id, value) => ({ id, summary: value?.name ?? value?.statement ?? value?.id ?? null }));
  const affectedByChange = computeAffectedByChange(leftView, rightView, judgments, L.judgments, R.judgments);
  const left = summarize(leftView), right = summarize(rightView);
  const digestChanges = ['A', 'C', 'E'].filter(letter => left.digests[letter] !== right.digests[letter])
    .map(letter => ({ field: 'digests.' + letter, left: left.digests[letter], right: right.digests[letter] }));
  if (left.ir_digest !== right.ir_digest) digestChanges.push({ field: 'ir_digest', left: left.ir_digest, right: right.ir_digest });
  const sections = [judgments, conditions, relations, declarations];
  const identical = manifestChanged.length === 0 && sections.every(s => !s.added.length && !s.removed.length && !s.changed.length);
  return {
    format: FORMAT,
    left,
    right,
    identical,
    manifest: { changed: manifestChanged },
    digests: { changed: digestChanges },
    judgments,
    conditions,
    relations,
    internal_references: internalReferences,
    declarations,
    affected_by_change: affectedByChange,
  };
}

function wrap(text, width, indent, noWrap = false) {
  return wrapHuman(text, indent, width, { noWrap });
}

const HUMAN_FULL_LIMIT = 1200;
const DIFF_CONTEXT_WINDOW = 160;

function showFull(value) {
  return typeof value === 'string' ? JSON.stringify(value) : canonicalJson(value);
}

function showSummary(value, verbose = false) {
  const full = showFull(value);
  if (verbose || full.length <= HUMAN_FULL_LIMIT) return full;
  return full.slice(0, HUMAN_FULL_LIMIT - 1) + '…';
}

// Normalize a field value into a clean human-readable representation instead of raw JSON blobs.
function humanizeValue(value) {
  if (value === null || value === undefined) return { kind: 'literal', text: 'none' };
  if (typeof value === 'string') return { kind: 'string', text: value };
  if (isObject(value)) {
    if (typeof value.statement === 'string') {
      const prefix = typeof value.role === 'string' && value.role
        ? `[${value.role}] `
        : typeof value.effect === 'string' && value.effect
          ? `[${value.effect}] `
          : '';
      return { kind: 'string', text: prefix + value.statement };
    }
    if (isObject(value.effect) && value.effect.kind === 'replace_limit' && typeof value.effect.replacement?.statement === 'string') {
      return { kind: 'string', text: `[replace_limit] ${value.effect.replacement.statement}` };
    }
    if (typeof value.name === 'string' && typeof value.kind === 'string') {
      return { kind: 'string', text: `[${value.kind}] ${value.name}` };
    }
  }
  return { kind: 'json', text: canonicalJson(value) };
}

// Focus on the actual changed span with generous surrounding context so tail/middle edits
// in very long texts (> 1200 chars) are never clipped out.
function sliceAroundDiff(leftText, rightText, context = DIFF_CONTEXT_WINDOW) {
  const L = [...leftText], R = [...rightText];
  const minLen = Math.min(L.length, R.length);
  let prefix = 0;
  while (prefix < minLen && L[prefix] === R[prefix]) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && L[L.length - 1 - suffix] === R[R.length - 1 - suffix]) suffix++;
  const windowOf = arr => {
    const start = Math.max(0, prefix - context);
    const end = Math.min(arr.length, arr.length - suffix + context);
    return (start > 0 ? '…' : '') + arr.slice(start, end).join('') + (end < arr.length ? '…' : '');
  };
  return [windowOf(L), windowOf(R)];
}

function highlightInlineSpans(leftText, rightText) {
  const L = [...leftText], R = [...rightText];
  const minLen = Math.min(L.length, R.length);
  let prefix = 0;
  while (prefix < minLen && L[prefix] === R[prefix]) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && L[L.length - 1 - suffix] === R[R.length - 1 - suffix]) suffix++;
  // Only highlight inline spans when there is meaningful unchanged context around the edit.
  if (prefix + suffix < 8) return [leftText, rightText];
  // Avoid slicing an ASCII word in half when snapping prefix/suffix boundaries.
  while (prefix > 0 && /[A-Za-z0-9_]/.test(L[prefix - 1]) && (/[A-Za-z0-9_]/.test(L[prefix] || '') || /[A-Za-z0-9_]/.test(R[prefix] || ''))) {
    prefix--;
  }
  while (suffix > 0 && /[A-Za-z0-9_]/.test(L[L.length - suffix]) && (/[A-Za-z0-9_]/.test(L[L.length - suffix - 1] || '') || /[A-Za-z0-9_]/.test(R[R.length - suffix - 1] || ''))) {
    suffix--;
  }
  // Do not split a tiny trailing punctuation suffix (e.g. "!" or ".") off a changed tail token.
  if (suffix > 0 && suffix <= 2 && /^[^\w\u4e00-\u9fff]+$/u.test(L.slice(L.length - suffix).join(''))) {
    suffix = 0;
  }
  if (prefix + suffix < 6) return [leftText, rightText];
  const lHead = L.slice(0, prefix).join('');
  const lMid = L.slice(prefix, L.length - suffix).join('');
  const lTail = suffix > 0 ? L.slice(L.length - suffix).join('') : '';
  const rHead = R.slice(0, prefix).join('');
  const rMid = R.slice(prefix, R.length - suffix).join('');
  const rTail = suffix > 0 ? R.slice(R.length - suffix).join('') : '';
  return [
    lHead + (lMid ? `[-${lMid}-]` : '[-∅-]') + lTail,
    rHead + (rMid ? `[+${rMid}+]` : '[+∅+]') + rTail,
  ];
}

function formatChangePair(leftVal, rightVal, { verbose = false } = {}) {
  if (verbose) return [showFull(leftVal), showFull(rightVal)];
  const L = humanizeValue(leftVal);
  const R = humanizeValue(rightVal);
  if (L.text.length <= HUMAN_FULL_LIMIT && R.text.length <= HUMAN_FULL_LIMIT) {
    if (L.kind === 'string' && R.kind === 'string' && L.text !== R.text) {
      const [lHi, rHi] = highlightInlineSpans(L.text, R.text);
      return [JSON.stringify(lHi), JSON.stringify(rHi)];
    }
    return [
      L.kind === 'string' ? JSON.stringify(L.text) : L.text,
      R.kind === 'string' ? JSON.stringify(R.text) : R.text,
    ];
  }
  if (L.kind === R.kind && (L.kind === 'string' || L.kind === 'json')) {
    const [lWin, rWin] = sliceAroundDiff(L.text, R.text);
    if (L.kind === 'string') {
      const [lHi, rHi] = highlightInlineSpans(lWin, rWin);
      return [JSON.stringify(lHi), JSON.stringify(rHi)];
    }
    return [lWin, rWin];
  }
  const renderOne = item => {
    if (item.kind === 'string') return JSON.stringify(item.text);
    if (item.kind === 'json' && item.text.length > HUMAN_FULL_LIMIT) {
      return item.text.slice(0, HUMAN_FULL_LIMIT - 42) + '… (truncated; pass --verbose for full JSON)';
    }
    return item.text;
  };
  return [renderOne(L), renderOne(R)];
}

const INTERNAL_JUDGMENT_FIELD_PATTERNS = [
  /(?:^|\.)id$/,
  /\.material_refs(?:\[\d+\])?$/,
  /\.declared_by$/,
  /\.applies_to(?:\.|$)/,
  /\.exception_refs(?:\[\d+\])?$/,
  /^subject\.actor_ids(?:\[\d+\])?$/,
  /^subject\.statement$/,
  /^result_contract\./,
  /^ports(?:\[\d+\])?\./,
  /^result\.contract_ref$/,
];

function isInternalJudgmentField(fieldPath) {
  return INTERNAL_JUDGMENT_FIELD_PATTERNS.some(re => re.test(String(fieldPath ?? '')));
}

function formatRelationHuman(entry) {
  const value = entry?.value;
  if (entry?.id?.startsWith('relationship|') && isObject(value)) {
    const kind = value.kind?.term ?? value.kind ?? 'relation';
    const parts = Array.isArray(value.participants)
      ? value.participants.map(p => `${p?.role?.term ? p.role.term + ':' : ''}${p?.judgment_ref ?? '?'}`).join(' -> ')
      : entry.id;
    const stmt = typeof value.statement === 'string' && value.statement.trim() ? ` — ${value.statement.trim()}` : '';
    return `[${kind}] ${parts}${stmt}`;
  }
  return entry?.id ?? '(relation)';
}

function assetLabel(side) {
  const asset = side?.asset;
  return asset ? `${asset.asset_id ?? '?'} @ ${asset.asset_version ?? '?'}` : '(unknown asset)';
}

function deduplicateHumanJudgmentFields(fields) {
  if (!Array.isArray(fields)) return [];
  const coreField = fields.find(f => f.path === 'core_expression.statement');
  if (!coreField) return fields;
  return fields.filter(f => {
    if (f.path !== 'result.value.value') return true;
    return canonicalJson(f.left) !== canonicalJson(coreField.left) || canonicalJson(f.right) !== canonicalJson(coreField.right);
  });
}

/**
 * Compact semantic JSON projection of a kdna.diff/1 object (opt-in `--compact`).
 * Omits `internal_references` and filters `judgments.changed[].fields` using the same semantic
 * filter as non-verbose human rendering (with safety fallback so all-internal judgment changes
 * are never silently emptied), while preserving 100% of semantic diff fields and attaching
 * `compact: true` plus `omitted_internal_counts`.
 */
function compactDiffResult(diff) {
  if (!isObject(diff) || diff.format !== FORMAT) return diff;
  const internalRefs = diff.internal_references;
  const omittedInternalReferences = internalRefs
    ? ((internalRefs.added?.length ?? 0) + (internalRefs.removed?.length ?? 0) + (internalRefs.changed?.length ?? 0))
    : 0;
  let omittedInternalJudgmentFields = 0;
  const rawJudgments = diff.judgments;
  const compactJudgments = rawJudgments
    ? {
        ...rawJudgments,
        changed: (rawJudgments.changed ?? []).map(entry => {
          const rawFields = Array.isArray(entry.fields) ? entry.fields : [];
          const deduped = deduplicateHumanJudgmentFields(rawFields);
          let visibleFields = deduped.filter(f => !isInternalJudgmentField(f.path));
          if (visibleFields.length === 0 && deduped.length > 0) {
            visibleFields = deduped;
          }
          omittedInternalJudgmentFields += (rawFields.length - visibleFields.length);
          return { ...entry, fields: visibleFields };
        }),
      }
    : rawJudgments;
  const out = {};
  for (const [k, v] of Object.entries(diff)) {
    if (k === 'internal_references') continue;
    out[k] = k === 'judgments' ? compactJudgments : v;
    if (k === 'format') out.compact = true;
  }
  if (!Object.hasOwn(out, 'compact')) out.compact = true;
  out.omitted_internal_counts = {
    internal_references: omittedInternalReferences,
    internal_judgment_fields: omittedInternalJudgmentFields,
  };
  return out;
}

/**
 * Plain-text rendering of a kdna.diff/1 object; never throws on unknown shapes.
 * By default (`verbose: false`), collapses internal IR reference edge noise and mechanical ID/wiring
 * field churn so authors immediately see substantive judgment changes and downstream impact.
 * Pass `{ verbose: true }` to expand every internal field and IR reference edge losslessly.
 */
function renderDiffHuman(diff, options = {}) {
  const verbose = Boolean(options && options.verbose === true);
  const noWrap = Boolean(options && options.noWrap === true);
  try {
    if (!isObject(diff) || diff.format !== FORMAT) return 'Not a kdna.diff/1 result.\n' + JSON.stringify(diff, null, 2) + '\n';
    const out = [];
    out.push('KDNA diff');
    out.push('  - ' + assetLabel(diff.left));
    out.push('  + ' + assetLabel(diff.right));
    out.push('');
    if (diff.identical) out.push('The two assets are semantically identical (same identity, manifest, judgments, conditions, relations).');
    const changes = diff.manifest?.changed ?? [];
    if (changes.length) {
      out.push('Manifest / identity (' + changes.length + ' changed)');
      for (const change of changes) {
        out.push('  ~ ' + change.field);
        const [leftText, rightText] = formatChangePair(change.left, change.right, { verbose });
        out.push(wrap('- ' + leftText, 100, '      ', noWrap));
        out.push(wrap('+ ' + rightText, 100, '      ', noWrap));
      }
      out.push('');
    }
    const sections = [['Judgments', 'judgments'], ['Conditions', 'conditions'], ['Relations', 'relations'], ['Other declarations', 'declarations']];
    const totals = [];
    for (const [title, key] of sections) {
      const s = diff[key];
      if (!s) continue;
      const added = s.added ?? [], removed = s.removed ?? [], changed = s.changed ?? [];
      totals.push(`${title.toLowerCase()}: +${added.length} -${removed.length} ~${changed.length} =${s.unchanged_count ?? 0}`);
      if (!added.length && !removed.length && !changed.length) continue;
      out.push(`${title} (+${added.length} -${removed.length} ~${changed.length}, ${s.unchanged_count ?? 0} unchanged)`);
      if (key === 'relations' && !verbose) {
        for (const entry of removed) out.push(wrap('- ' + formatRelationHuman(entry), 100, '  ', noWrap));
        for (const entry of added) out.push(wrap('+ ' + formatRelationHuman(entry), 100, '  ', noWrap));
        for (const entry of changed) {
          out.push('  ~ ' + entry.id);
          for (const field of (entry.fields ?? [])) {
            out.push('      ' + field.path);
            const [leftText, rightText] = formatChangePair(field.left, field.right, { verbose });
            out.push(wrap('- ' + leftText, 100, '        ', noWrap));
            out.push(wrap('+ ' + rightText, 100, '        ', noWrap));
          }
        }
        out.push('');
        continue;
      }
      for (const entry of removed) out.push('  - ' + entry.id + (entry.focus ? '  ' + entry.focus : entry.summary ? '  ' + showSummary(entry.summary, verbose) : ''));
      for (const entry of added) out.push('  + ' + entry.id + (entry.focus ? '  ' + entry.focus : entry.summary ? '  ' + showSummary(entry.summary, verbose) : ''));
      for (const entry of changed) {
        out.push('  ~ ' + entry.id);
        const deduped = key === 'judgments' ? deduplicateHumanJudgmentFields(entry.fields) : (entry.fields ?? []);
        let visibleFields = deduped;
        let hiddenInternal = 0;
        if (key === 'judgments' && !verbose) {
          visibleFields = deduped.filter(f => !isInternalJudgmentField(f.path));
          hiddenInternal = deduped.length - visibleFields.length;
          // Never hide everything if only internal fields changed.
          if (visibleFields.length === 0 && deduped.length > 0) {
            visibleFields = deduped;
            hiddenInternal = 0;
          }
        }
        for (const field of visibleFields) {
          out.push('      ' + field.path);
          const [leftText, rightText] = formatChangePair(field.left, field.right, { verbose });
          out.push(wrap('- ' + leftText, 100, '        ', noWrap));
          out.push(wrap('+ ' + rightText, 100, '        ', noWrap));
        }
        if (hiddenInternal > 0) {
          out.push(`      (+${hiddenInternal} internal ID/wiring field change${hiddenInternal === 1 ? '' : 's'} hidden; pass --verbose to inspect)`);
        }
      }
      out.push('');
      if (key === 'judgments' && Array.isArray(diff.affected_by_change) && diff.affected_by_change.length > 0) {
        const count = diff.affected_by_change.length;
        out.push(`Affected related judgments (${count} semantic neighbor${count === 1 ? '' : 's'} to review)`);
        for (const item of diff.affected_by_change) {
          const causes = (item.affected_by ?? []).map(c => {
            if (c.direction === 'incoming') return `${c.kind} on ${c.judgment_id}`;
            if (c.direction === 'peer') return `${c.kind} with ${c.judgment_id}`;
            return `${c.kind} from ${c.judgment_id}`;
          }).join(', ');
          const label = `${item.judgment_id}${item.focus ? ' — ' + item.focus : ''} (${causes})`;
          out.push(wrap('! ' + label, 100, '  ', noWrap));
        }
        out.push('');
      }
    }
    const internalRefs = diff.internal_references;
    if (internalRefs) {
      const refAdded = internalRefs.added ?? [], refRemoved = internalRefs.removed ?? [], refChanged = internalRefs.changed ?? [];
      const refChangeCount = refAdded.length + refRemoved.length + refChanged.length;
      if (verbose && refChangeCount > 0) {
        out.push(`Internal references (+${refAdded.length} -${refRemoved.length} ~${refChanged.length}, ${internalRefs.unchanged_count ?? 0} unchanged)`);
        for (const entry of refRemoved) out.push('  - ' + entry.id);
        for (const entry of refAdded) out.push('  + ' + entry.id);
        for (const entry of refChanged) {
          out.push('  ~ ' + entry.id);
          for (const field of (entry.fields ?? [])) {
            out.push('      ' + field.path);
            const [leftText, rightText] = formatChangePair(field.left, field.right, { verbose });
            out.push(wrap('- ' + leftText, 100, '        ', noWrap));
            out.push(wrap('+ ' + rightText, 100, '        ', noWrap));
          }
        }
        out.push('');
      } else if (!verbose && refChangeCount > 0) {
        out.push(`(${refChangeCount} internal IR reference edge change${refChangeCount === 1 ? '' : 's'} hidden; pass --verbose to show)`);
        out.push('');
      }
    }
    const digestChanges = diff.digests?.changed ?? [];
    if (digestChanges.length) {
      out.push('Digests differ: ' + digestChanges.map(c => c.field).join(', '));
      out.push('');
    }
    out.push('Summary: ' + totals.join('; '));
    return out.join('\n') + '\n';
  } catch (error) {
    return 'Could not render diff (' + (error?.message ?? 'error') + ').\n' + JSON.stringify(diff, null, 2) + '\n';
  }
}

function extractBoundaryKindsFromNode(jVal, ownedBoundaryNodes = []) {
  const embedded = jVal?.boundaries?.state === 'provided' && Array.isArray(jVal.boundaries.value)
    ? jVal.boundaries.value
    : [];
  const sourceList = embedded.length > 0 ? embedded : ownedBoundaryNodes;
  return sourceList
    .map(b => (typeof b?.effect === 'string' && b.effect.trim() ? b.effect.trim() : 'limit'))
    .sort(cmp);
}

function extractAssetBoundaryKinds(view, decl) {
  const allNodes = nodesOf(view);
  const assetBoundaryNodes = allNodes
    .filter(n => n?.role === 'boundary' && n.owner?.kind === 'asset' && n.activation?.kind !== 'exception' && isObject(n.value))
    .map(n => n.value);
  if (assetBoundaryNodes.length > 0) {
    return assetBoundaryNodes
      .map(b => (typeof b?.effect === 'string' && b.effect.trim() ? b.effect.trim() : 'limit'))
      .sort(cmp);
  }
  const declBounds = decl?.declarations?.boundaries?.state === 'provided' && Array.isArray(decl.declarations.boundaries.value)
    ? decl.declarations.boundaries.value
    : [];
  return declBounds
    .map(b => (typeof b?.effect === 'string' && b.effect.trim() ? b.effect.trim() : 'limit'))
    .sort(cmp);
}

function extractStructuralSnapshot(view) {
  const allNodes = nodesOf(view);
  const decl = allNodes.find(n => n?.role === 'asset_declaration' && isObject(n.value))?.value ?? {};
  const assetUid = decl?.asset_uid ?? view?.asset?.asset_uid ?? null;
  const version = view?.asset?.asset_version ?? null;

  const judgmentsById = new Map();
  const ownedBoundariesByJudgment = new Map();
  const exampleCountsByJudgment = new Map();
  let totalExamples = 0;

  for (const node of allNodes) {
    if (!isObject(node) || !isObject(node.value)) continue;
    if (node.role === 'judgment') {
      const id = String(node.target?.id ?? node.value.id ?? node.id);
      judgmentsById.set(id, node.value);
    } else if (node.role === 'boundary' && node.activation?.kind !== 'exception') {
      const ownerJ = node.owner_judgment_id ?? (node.owner?.kind === 'judgment' ? node.owner.id : null);
      if (ownerJ) {
        const key = String(ownerJ);
        if (!ownedBoundariesByJudgment.has(key)) ownedBoundariesByJudgment.set(key, []);
        ownedBoundariesByJudgment.get(key).push(node.value);
      }
    } else if (node.role === 'example') {
      totalExamples += 1;
      for (const a of (Array.isArray(node.value.adopted_judgments) ? node.value.adopted_judgments : [])) {
        if (typeof a?.judgment_id === 'string' && a.judgment_id) {
          exampleCountsByJudgment.set(a.judgment_id, (exampleCountsByJudgment.get(a.judgment_id) ?? 0) + 1);
        }
      }
    }
  }

  const catalogIds = Array.isArray(view?.ir?.catalog) && view.ir.catalog.length > 0
    ? view.ir.catalog.map(c => c?.judgment_id).filter(id => typeof id === 'string' && id)
    : [...judgmentsById.keys()].sort(cmp);

  const sections = extractReadingSections(decl?.extensions).map(s => ({
    id: s.id,
    range: s.range ?? null,
    judgment_ids: [...s.judgment_ids],
  }));

  const relCounts = new Map();
  const relMeta = new Map();
  const rawRels = Array.isArray(view?.ir?.relationships) ? view.ir.relationships : [];
  for (const row of rawRels) {
    const val = isObject(row) && isObject(row.value) && !row.kind ? row.value : row;
    if (!isObject(val)) continue;
    const kind = val?.kind?.term ?? val?.kind ?? '';
    const participants = (Array.isArray(val.participants) ? val.participants : [])
      .map(p => ({ role: p?.role?.term ?? p?.role ?? '', judgment_ref: p?.judgment_ref ?? '' }))
      .sort((a, b) => cmp(a.role + '=' + a.judgment_ref, b.role + '=' + b.judgment_ref));
    const norm = { kind, participants };
    const key = canonicalJson(norm);
    relCounts.set(key, (relCounts.get(key) ?? 0) + 1);
    if (!relMeta.has(key)) relMeta.set(key, norm);
  }

  const boundaryKindsByJudgment = new Map();
  for (const [jid, jVal] of judgmentsById.entries()) {
    boundaryKindsByJudgment.set(jid, extractBoundaryKindsFromNode(jVal, ownedBoundariesByJudgment.get(jid) ?? []));
  }

  return {
    asset_uid: assetUid,
    version,
    judgment_ids: catalogIds,
    sections,
    rel_counts: relCounts,
    rel_meta: relMeta,
    rel_total: rawRels.length,
    asset_boundary_kinds: extractAssetBoundaryKinds(view, decl),
    boundary_kinds_by_judgment: boundaryKindsByJudgment,
    example_counts_by_judgment: exampleCountsByJudgment,
    total_examples: totalExamples,
  };
}

/**
 * Pure structural-isomorphism check between two admitted whole-asset views
 * (ignoring natural-language prose differences, localized section numbers/titles, and digests).
 */
function diffStructuralParity(leftView, rightView) {
  const L = extractStructuralSnapshot(leftView);
  const R = extractStructuralSnapshot(rightView);
  const mismatches = [];

  if (L.asset_uid !== R.asset_uid) {
    mismatches.push({
      check: 'asset_uid',
      reason: 'asset_uid_mismatch',
      left: L.asset_uid,
      right: R.asset_uid,
      message: `asset_uid differs: left="${L.asset_uid}" vs right="${R.asset_uid}".`,
    });
  }
  if (L.version !== R.version) {
    mismatches.push({
      check: 'version',
      reason: 'version_mismatch',
      left: L.version,
      right: R.version,
      message: `version differs: left="${L.version}" vs right="${R.version}".`,
    });
  }

  const leftIdSet = new Set(L.judgment_ids);
  const rightIdSet = new Set(R.judgment_ids);
  const missingInRight = L.judgment_ids.filter(id => !rightIdSet.has(id));
  const extraInRight = R.judgment_ids.filter(id => !leftIdSet.has(id));
  if (missingInRight.length > 0) {
    mismatches.push({
      check: 'judgment_ids',
      reason: 'missing_in_target',
      judgment_ids: missingInRight,
      message: `Target is missing ${missingInRight.length} judgment(s): ${missingInRight.join(', ')}.`,
    });
  }
  if (extraInRight.length > 0) {
    mismatches.push({
      check: 'judgment_ids',
      reason: 'extra_in_target',
      judgment_ids: extraInRight,
      message: `Target has ${extraInRight.length} extra judgment(s): ${extraInRight.join(', ')}.`,
    });
  }
  if (missingInRight.length === 0 && extraInRight.length === 0 && canonicalJson(L.judgment_ids) !== canonicalJson(R.judgment_ids)) {
    mismatches.push({
      check: 'judgment_ids',
      reason: 'order_mismatch',
      left: L.judgment_ids,
      right: R.judgment_ids,
      message: 'Judgment IDs match as a set but differ in catalog order.',
    });
  }

  // Sections partitioning (IDs, ranges, member judgment_ids; ignores localized title/number)
  if (L.sections.length !== R.sections.length) {
    mismatches.push({
      check: 'sections',
      reason: 'section_count_mismatch',
      left: L.sections.length,
      right: R.sections.length,
      message: `Section count differs: left=${L.sections.length} vs right=${R.sections.length}.`,
    });
  }
  const secLen = Math.min(L.sections.length, R.sections.length);
  for (let i = 0; i < secLen; i++) {
    const ls = L.sections[i], rs = R.sections[i];
    if (ls.id !== rs.id || ls.range !== rs.range || canonicalJson(ls.judgment_ids) !== canonicalJson(rs.judgment_ids)) {
      mismatches.push({
        check: 'sections',
        reason: 'section_partition_mismatch',
        index: i,
        left: ls,
        right: rs,
        message: `Section[${i}] mismatch: left=${ls.id} (${ls.range ?? '-'}, ${ls.judgment_ids.length} IDs) vs right=${rs.id} (${rs.range ?? '-'}, ${rs.judgment_ids.length} IDs).`,
      });
    }
  }

  // Relationships topology (kind + participant judgment_ref + role)
  for (const key of [...new Set([...L.rel_counts.keys(), ...R.rel_counts.keys()])].sort(cmp)) {
    const lc = L.rel_counts.get(key) ?? 0;
    const rc = R.rel_counts.get(key) ?? 0;
    if (lc !== rc) {
      const edge = L.rel_meta.get(key) ?? R.rel_meta.get(key);
      const label = `${edge.kind} [${edge.participants.map(p => `${p.role}:${p.judgment_ref}`).join(', ')}]`;
      mismatches.push({
        check: 'relationships',
        reason: lc > rc ? 'missing_relationship_in_target' : 'extra_relationship_in_target',
        relationship: edge,
        left_count: lc,
        right_count: rc,
        message: `Relationship topology mismatch for ${label}: left=${lc} vs right=${rc}.`,
      });
    }
  }

  // Asset-level boundaries (counts & kinds)
  if (canonicalJson(L.asset_boundary_kinds) !== canonicalJson(R.asset_boundary_kinds)) {
    mismatches.push({
      check: 'boundaries',
      scope: 'asset',
      reason: 'asset_boundaries_mismatch',
      left: L.asset_boundary_kinds,
      right: R.asset_boundary_kinds,
      message: `Asset-level boundaries mismatch: left=[${L.asset_boundary_kinds.join(', ')}] (${L.asset_boundary_kinds.length}) vs right=[${R.asset_boundary_kinds.join(', ')}] (${R.asset_boundary_kinds.length}).`,
    });
  }

  // Per-judgment boundaries & example counts (on common judgment IDs)
  const commonIds = L.judgment_ids.filter(id => rightIdSet.has(id));
  for (const jid of commonIds) {
    const lb = L.boundary_kinds_by_judgment.get(jid) ?? [];
    const rb = R.boundary_kinds_by_judgment.get(jid) ?? [];
    if (canonicalJson(lb) !== canonicalJson(rb)) {
      mismatches.push({
        check: 'boundaries',
        scope: 'judgment',
        judgment_id: jid,
        reason: 'judgment_boundaries_mismatch',
        left: lb,
        right: rb,
        message: `Boundaries mismatch on "${jid}": left=[${lb.join(', ')}] (${lb.length}) vs right=[${rb.join(', ')}] (${rb.length}).`,
      });
    }
    const le = L.example_counts_by_judgment.get(jid) ?? 0;
    const re = R.example_counts_by_judgment.get(jid) ?? 0;
    if (le !== re) {
      mismatches.push({
        check: 'examples',
        scope: 'judgment',
        judgment_id: jid,
        reason: 'judgment_example_count_mismatch',
        left: le,
        right: re,
        message: `Example count mismatch on "${jid}": left=${le} vs right=${re}.`,
      });
    }
  }
  if (L.total_examples !== R.total_examples) {
    mismatches.push({
      check: 'examples',
      scope: 'asset',
      reason: 'total_example_count_mismatch',
      left: L.total_examples,
      right: R.total_examples,
      message: `Total example count differs: left=${L.total_examples} vs right=${R.total_examples}.`,
    });
  }

  const parity = mismatches.length === 0;
  return {
    format: STRUCTURAL_PARITY_FORMAT,
    parity,
    status: parity ? 'match' : 'mismatch',
    ...(parity ? {} : { code: 'KDNA_STRUCTURAL_PARITY_MISMATCH' }),
    left: summarize(leftView),
    right: summarize(rightView),
    summary: {
      asset_uid_match: L.asset_uid === R.asset_uid,
      version_match: L.version === R.version,
      judgment_count_left: L.judgment_ids.length,
      judgment_count_right: R.judgment_ids.length,
      section_count_left: L.sections.length,
      section_count_right: R.sections.length,
      relationship_count_left: L.rel_total,
      relationship_count_right: R.rel_total,
      example_count_left: L.total_examples,
      example_count_right: R.total_examples,
      mismatch_count: mismatches.length,
    },
    mismatches,
    action_authorized: false,
  };
}

function renderStructuralParityHuman(result, options = {}) {
  const noWrap = Boolean(options && options.noWrap === true);
  if (!isObject(result) || result.format !== STRUCTURAL_PARITY_FORMAT) {
    return 'Not a kdna.diff.structural-parity/1 result.\n' + JSON.stringify(result, null, 2) + '\n';
  }
  const s = result.summary ?? {};
  const out = [
    `KDNA Structural Parity [${result.parity ? 'MATCH' : 'MISMATCH'}]`,
    '  - ' + assetLabel(result.left),
    '  + ' + assetLabel(result.right),
    `  Summary: judgments=${s.judgment_count_left ?? 0}/${s.judgment_count_right ?? 0}, sections=${s.section_count_left ?? 0}/${s.section_count_right ?? 0}, relationships=${s.relationship_count_left ?? 0}/${s.relationship_count_right ?? 0}, examples=${s.example_count_left ?? 0}/${s.example_count_right ?? 0}, mismatches=${s.mismatch_count ?? 0}`,
  ];
  if (result.parity) {
    out.push('  100% structural isomorphism verified (asset_uid, version, judgment_ids, sections, relationships, boundaries, examples).');
  } else {
    out.push('', `Mismatches (${result.mismatches.length}):`);
    for (const m of result.mismatches) {
      out.push(wrap(`! [${m.check}:${m.reason}] ${m.message}`, 100, '  ', noWrap));
    }
  }
  return out.join('\n') + '\n';
}

// ---- Phase 1A R4-3: Review Stage-A Bare-Topic & Diff-Against Engine ---------------------------------

const NORMALIZED_REVIEW_TARGETS = new WeakSet();
const REVIEW_TRAILING_PUNCT = new Set([...'。！？；，、.!?;,:']);
const DEFAULT_WHEN_MAX_UNITS = QUALITY_CONTRACT?.catalog_routing?.when_max_weighted_units ?? 12;
const REVIEW_DIFF_JUDGMENT_FIELDS = Object.freeze([
  'focus',
  'scope',
  'statement',
  'reasons',
  'boundaries',
  'exceptions',
  'misuse',
  'lifecycle',
  'examples_count',
]);

const isNonEmptyText = value => typeof value === 'string' && value.trim() !== '';

function extractNonEmptyText(value) {
  if (isNonEmptyText(value)) return value.trim();
  if (isObject(value)) {
    if (isNonEmptyText(value.statement)) return value.statement.trim();
    if (isNonEmptyText(value.value)) return value.value.trim();
  }
  return null;
}

function extractHighestQuestion(raw) {
  if (isObject(raw) && raw.state === 'provided') return extractNonEmptyText(raw.value);
  return extractNonEmptyText(raw);
}

function stripTrailingReviewPunct(value) {
  const trimmed = String(value ?? '').trim();
  let end = trimmed.length;
  while (end > 0 && REVIEW_TRAILING_PUNCT.has(trimmed[end - 1])) end -= 1;
  return trimmed.slice(0, end).trim();
}

function isChineseLanguages(languages) {
  return Array.isArray(languages) && languages.some(l => typeof l === 'string' && /^zh\b/i.test(l.trim()));
}

function defaultLifecycleStatementLocal(status, targets, isZh) {
  const targetIds = Array.isArray(targets) ? targets.join(', ') : '';
  if (status === 'withdrawn') return isZh ? '作者已撤回本条判断。' : 'Withdrawn by the author.';
  if (status === 'superseded') {
    return isZh
      ? (targetIds ? `本条判断已由 ${targetIds} 替代。` : '本条判断已被后续判断替代。')
      : (targetIds ? `Superseded by ${targetIds}.` : 'Superseded by a newer judgment.');
  }
  if (status === 'deprecated') return isZh ? '本条判断已标记为弃用。' : 'Deprecated by the author.';
  return isZh ? '当前生效判断。' : 'Active judgment.';
}

function normalizeLifecycleEntry(raw, isZh) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    const status = raw.trim();
    if (!status) return null;
    return {
      status,
      superseded_by: [],
      statement: defaultLifecycleStatementLocal(status, [], isZh),
    };
  }
  if (isObject(raw)) {
    const status = isNonEmptyText(raw.status) ? raw.status.trim() : null;
    if (!status) return null;
    const targets = (Array.isArray(raw.superseded_by) ? raw.superseded_by : [])
      .map(t => (typeof t === 'string' ? t.trim() : (isObject(t) && isNonEmptyText(t.judgment_id) ? t.judgment_id.trim() : '')))
      .filter(Boolean);
    const statement = isNonEmptyText(raw.statement)
      ? raw.statement.trim()
      : defaultLifecycleStatementLocal(status, targets, isZh);
    return { status, superseded_by: targets, statement };
  }
  return null;
}

function normalizeTextArrayField(raw) {
  if (typeof raw === 'string') return raw.trim() ? [raw.trim()] : [];
  let list = null;
  if (Array.isArray(raw)) list = raw;
  else if (isObject(raw) && raw.state === 'provided' && Array.isArray(raw.value)) list = raw.value;
  else if (isObject(raw) && isNonEmptyText(raw.statement)) return [raw.statement.trim()];
  if (!list) return [];
  const out = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    } else if (isObject(item) && isNonEmptyText(item.statement)) {
      out.push(item.statement.trim());
    }
  }
  return out;
}

function resolveConditionStatement(cond, fallbackId = null) {
  if (isObject(cond)) {
    if (isNonEmptyText(cond.expression?.statement)) return cond.expression.statement.trim();
    if (isNonEmptyText(cond.statement)) return cond.statement.trim();
  }
  return fallbackId;
}

function normalizeExceptionEntry(exc, conditionsById, isZh) {
  if (typeof exc === 'string') {
    const trimmed = exc.trim();
    return trimmed ? { when: null, effect: 'waive', statement: trimmed } : null;
  }
  if (!isObject(exc)) return null;

  let whenText = null;
  if (isNonEmptyText(exc.when)) {
    whenText = exc.when.trim();
  } else if (isObject(exc.when) && isNonEmptyText(exc.when.id)) {
    const cid = exc.when.id.trim();
    whenText = resolveConditionStatement(conditionsById?.get(cid), cid);
  } else if (Array.isArray(exc.condition_refs) && exc.condition_refs.length > 0) {
    const firstRef = exc.condition_refs[0];
    const cid = typeof firstRef === 'string' ? firstRef : firstRef?.id;
    if (isNonEmptyText(cid)) whenText = resolveConditionStatement(conditionsById?.get(cid.trim()), cid.trim());
  }

  let effectKind = 'waive';
  if (isObject(exc.effect) && isNonEmptyText(exc.effect.kind)) {
    effectKind = exc.effect.kind.trim();
  } else if (exc.then === 'replace_boundary' || isNonEmptyText(exc.replace_boundary)) {
    effectKind = 'replace_limit';
  } else if (isNonEmptyText(exc.then)) {
    effectKind = exc.then.trim();
  }

  const replaceBoundary = isNonEmptyText(exc.replace_boundary)
    ? exc.replace_boundary.trim()
    : (isNonEmptyText(exc.effect?.replacement?.statement) ? exc.effect.replacement.statement.trim() : null);

  let statement = isNonEmptyText(exc.statement) ? exc.statement.trim() : null;
  if (!statement && whenText) {
    const cleanWhen = stripTrailingReviewPunct(whenText);
    statement = effectKind === 'replace_limit' && replaceBoundary
      ? (isZh ? `当${cleanWhen}时，改用替代边界：${replaceBoundary}` : `When ${cleanWhen}, replace the stated boundary with: ${replaceBoundary}`)
      : (isZh ? `当${cleanWhen}时，豁免原边界限制。` : `When ${cleanWhen}, waive the stated boundary.`);
  }

  return {
    when: whenText,
    effect: effectKind,
    ...(replaceBoundary ? { replace_boundary: replaceBoundary } : {}),
    statement: statement ?? '',
  };
}

function normalizeExceptionsField(raw, conditionsById, isZh) {
  let list = null;
  if (Array.isArray(raw)) list = raw;
  else if (isObject(raw) && raw.state === 'provided' && Array.isArray(raw.value)) list = raw.value;
  if (!list) return [];
  return list.map(e => normalizeExceptionEntry(e, conditionsById, isZh)).filter(Boolean);
}

function normalizeSectionsList(rawSource) {
  if (!rawSource) return [];
  const extracted = extractReadingSections(rawSource);
  if (extracted.length > 0) return extracted;
  if (Array.isArray(rawSource)) {
    const out = [];
    rawSource.forEach((sec, idx) => {
      if (!isObject(sec)) return;
      const rawIds = Array.isArray(sec.judgment_ids)
        ? sec.judgment_ids
        : (Array.isArray(sec.judgments) ? sec.judgments : null);
      if (!rawIds) return;
      const judgment_ids = rawIds.filter(id => isNonEmptyText(id)).map(id => id.trim());
      out.push({
        id: isNonEmptyText(sec.id) ? sec.id.trim() : `section:${idx + 1}`,
        number: isNonEmptyText(sec.number) ? sec.number.trim() : String(idx + 1),
        title: isNonEmptyText(sec.title) ? sec.title.trim() : (isNonEmptyText(sec.id) ? sec.id.trim() : `Section ${idx + 1}`),
        range: isNonEmptyText(sec.range) ? sec.range.trim() : null,
        judgment_ids,
      });
    });
    return out;
  }
  return [];
}

function normalizeRelationshipItem(row) {
  const val = isObject(row) && isObject(row.value) && !row.kind ? row.value : row;
  if (!isObject(val)) return null;
  const kind = typeof val.kind === 'string'
    ? val.kind.trim()
    : (isObject(val.kind) && typeof val.kind.term === 'string' ? val.kind.term.trim() : '');
  if (!kind) return null;

  let participants = [];
  let from = null;
  let to = null;
  if (Array.isArray(val.participants) && val.participants.length > 0) {
    participants = val.participants
      .map(p => ({
        role: typeof p?.role === 'string'
          ? p.role.trim()
          : (isObject(p?.role) && typeof p.role.term === 'string' ? p.role.term.trim() : null),
        judgment_ref: isNonEmptyText(p?.judgment_ref) ? p.judgment_ref.trim() : null,
      }))
      .filter(p => p.judgment_ref);
    if (kind === 'support') {
      from = participants.find(p => p.role === 'supporter')?.judgment_ref ?? participants[0]?.judgment_ref ?? null;
      to = participants.find(p => p.role === 'claim')?.judgment_ref ?? participants[1]?.judgment_ref ?? null;
    } else if (kind === 'qualify') {
      from = participants.find(p => p.role === 'qualifier')?.judgment_ref ?? participants[0]?.judgment_ref ?? null;
      to = participants.find(p => p.role === 'qualified')?.judgment_ref ?? participants[1]?.judgment_ref ?? null;
    } else {
      from = participants.find(p => p.role === 'side_a')?.judgment_ref ?? participants[0]?.judgment_ref ?? null;
      to = participants.find(p => p.role === 'side_b')?.judgment_ref ?? participants[1]?.judgment_ref ?? null;
    }
  } else if (isNonEmptyText(val.from) || isNonEmptyText(val.to)) {
    from = isNonEmptyText(val.from) ? val.from.trim() : null;
    to = isNonEmptyText(val.to) ? val.to.trim() : null;
    const rolePair = kind === 'support'
      ? ['supporter', 'claim']
      : (kind === 'qualify' ? ['qualifier', 'qualified'] : ['side_a', 'side_b']);
    if (from) participants.push({ role: rolePair[0], judgment_ref: from });
    if (to) participants.push({ role: rolePair[1], judgment_ref: to });
  }

  return {
    id: isNonEmptyText(val.id) ? val.id.trim() : null,
    kind,
    from,
    to,
    participants,
    statement: isNonEmptyText(val.statement) ? val.statement.trim() : '',
  };
}

function extractAuthoredStatement(j) {
  if (!isObject(j)) return '';
  if (isNonEmptyText(j.core_expression?.statement)) return j.core_expression.statement.trim();
  if (isNonEmptyText(j.statement)) return j.statement.trim();
  if (typeof j.formation_rule === 'string' && j.formation_rule.trim()) return j.formation_rule.trim();
  if (isNonEmptyText(j.formation_rule?.statement)) return j.formation_rule.statement.trim();
  if (j.result?.value?.kind === 'text' && isNonEmptyText(j.result.value.value)) return j.result.value.value.trim();
  return '';
}

function isNormalizedReviewTarget(value) {
  if (!isObject(value)) return false;
  if (NORMALIZED_REVIEW_TARGETS.has(value)) return true;
  return typeof value.source_kind === 'string'
    && Array.isArray(value.judgments)
    && Array.isArray(value.relationships)
    && isObject(value.syntheticInput);
}

/**
 * Normalize a whole-asset container view, a compiled `{ manifest, payload }` object,
 * or a raw `kdna.draft/1` object into a single deterministic `NormalizedReviewTarget`.
 * Pure & offline; zero I/O, zero network calls.
 */
function normalizeReviewTarget(source, options = {}) {
  if (isNormalizedReviewTarget(source)) {
    if (options.file !== undefined && options.file !== source.file) {
      const updated = { ...source, file: options.file };
      NORMALIZED_REVIEW_TARGETS.add(updated);
      return updated;
    }
    return source;
  }

  const raw = isObject(source) && source.status === 'source_opened' && isObject(source.edits)
    ? source.edits
    : (isObject(source) ? source : {});

  // Branch 1: Container whole-asset view (`source.ir && Array.isArray(source.ir.nodes)`)
  if (isObject(raw.ir) && Array.isArray(raw.ir.nodes)) {
    const nodes = raw.ir.nodes;
    let decl = {};
    const judgmentsById = new Map();
    const reasonsById = new Map();
    const reasonsByJudgment = new Map();
    const conditionsById = new Map();
    const ownedBoundariesByJudgment = new Map();
    const ownedExceptionsByJudgment = new Map();
    const ownedMisuseByJudgment = new Map();
    const assetBoundaryNodes = [];
    const assetExceptionNodes = [];
    const exampleCountsByJudgment = new Map();
    const exampleResultsByOwner = new Map();
    const sharedDeclarations = [];
    const rawReasons = [];
    const rawSources = [];
    const rawSourceUses = [];

    for (const node of nodes) {
      if (!isObject(node) || !isObject(node.value)) continue;
      const v = node.value;
      const targetId = String(node.target?.id ?? v.id ?? node.id);
      const ownerJ = node.owner_judgment_id ?? (node.owner?.kind === 'judgment' ? node.owner.id : null);
      const isAssetOwned = node.owner?.kind === 'asset' || (!ownerJ && node.owner?.kind !== 'judgment' && node.owner?.kind !== 'exception');
      switch (node.role) {
        case 'asset_declaration':
          decl = v;
          break;
        case 'judgment':
          judgmentsById.set(targetId, v);
          break;
        case 'reason':
          rawReasons.push(v);
          if (isNonEmptyText(v.id)) reasonsById.set(v.id, v);
          if (isNonEmptyText(v.judgment_ref)) {
            if (!reasonsByJudgment.has(v.judgment_ref)) reasonsByJudgment.set(v.judgment_ref, []);
            reasonsByJudgment.get(v.judgment_ref).push(v);
          }
          break;
        case 'condition':
          conditionsById.set(targetId, v);
          break;
        case 'shared_declaration':
          sharedDeclarations.push(v);
          break;
        case 'source':
          rawSources.push(v);
          break;
        case 'source_use':
          rawSourceUses.push(v);
          break;
        case 'boundary':
          if (node.activation?.kind === 'exception' || node.owner?.kind === 'exception') break;
          if (ownerJ) {
            const key = String(ownerJ);
            if (!ownedBoundariesByJudgment.has(key)) ownedBoundariesByJudgment.set(key, []);
            ownedBoundariesByJudgment.get(key).push(v);
          } else if (isAssetOwned) {
            assetBoundaryNodes.push(v);
          }
          break;
        case 'exception':
          if (ownerJ) {
            const key = String(ownerJ);
            if (!ownedExceptionsByJudgment.has(key)) ownedExceptionsByJudgment.set(key, []);
            ownedExceptionsByJudgment.get(key).push(v);
          } else if (isAssetOwned) {
            assetExceptionNodes.push(v);
          }
          break;
        case 'misuse':
          if (ownerJ) {
            const key = String(ownerJ);
            if (!ownedMisuseByJudgment.has(key)) ownedMisuseByJudgment.set(key, []);
            ownedMisuseByJudgment.get(key).push(v);
          }
          break;
        case 'example': {
          const seenInEx = new Set();
          for (const a of (Array.isArray(v.adopted_judgments) ? v.adopted_judgments : [])) {
            if (isNonEmptyText(a?.judgment_id) && !seenInEx.has(a.judgment_id)) {
              seenInEx.add(a.judgment_id);
              exampleCountsByJudgment.set(a.judgment_id, (exampleCountsByJudgment.get(a.judgment_id) ?? 0) + 1);
            }
          }
          break;
        }
        case 'example_result':
          if (isNonEmptyText(node.owner?.id)) {
            if (!exampleResultsByOwner.has(node.owner.id)) exampleResultsByOwner.set(node.owner.id, []);
            exampleResultsByOwner.get(node.owner.id).push(v);
          }
          break;
        default:
          break;
      }
    }

    const catalog = Array.isArray(raw.ir.catalog) ? raw.ir.catalog : [];
    const orderedIds = catalog.length > 0
      ? catalog.map(c => c?.judgment_id).filter(id => typeof id === 'string' && judgmentsById.has(id))
      : [...judgmentsById.keys()];
    for (const id of judgmentsById.keys()) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }

    const languages = Array.isArray(decl.languages) && decl.languages.length
      ? decl.languages.filter(isNonEmptyText).map(l => l.trim())
      : (Array.isArray(raw.asset?.languages)
          ? raw.asset.languages.filter(isNonEmptyText).map(l => l.trim())
          : (Array.isArray(options.outerSummary?.asset?.languages)
              ? options.outerSummary.asset.languages.filter(isNonEmptyText).map(l => l.trim())
              : (Array.isArray(options.outerManifest?.languages) ? options.outerManifest.languages.filter(isNonEmptyText).map(l => l.trim()) : [])));
    const isZh = isChineseLanguages(languages);

    const judgments = orderedIds.map(id => {
      const j = judgmentsById.get(id);
      const reasons = [];
      const seenReasons = new Set();
      for (const ref of (Array.isArray(j.reason_refs) ? j.reason_refs : [])) {
        const r = reasonsById.get(ref);
        if (r && isNonEmptyText(r.statement)) {
          const key = r.id ?? r.statement.trim();
          if (!seenReasons.has(key)) { seenReasons.add(key); reasons.push(r.statement.trim()); }
        }
      }
      for (const r of (reasonsByJudgment.get(id) ?? [])) {
        if (isNonEmptyText(r.statement)) {
          const key = r.id ?? r.statement.trim();
          if (!seenReasons.has(key)) { seenReasons.add(key); reasons.push(r.statement.trim()); }
        }
      }

      const rawBoundaries = (j.boundaries?.state === 'provided' && Array.isArray(j.boundaries.value) && j.boundaries.value.length > 0)
        ? j.boundaries.value
        : (ownedBoundariesByJudgment.get(id) ?? []);
      const rawExceptions = (j.exceptions?.state === 'provided' && Array.isArray(j.exceptions.value) && j.exceptions.value.length > 0)
        ? j.exceptions.value
        : (ownedExceptionsByJudgment.get(id) ?? []);
      const rawMisuse = (j.misuse?.state === 'provided' && Array.isArray(j.misuse.value) && j.misuse.value.length > 0)
        ? j.misuse.value
        : (ownedMisuseByJudgment.get(id) ?? []);
      const methodComponents = (Array.isArray(j.method?.components) ? j.method.components : [])
        .filter(c => isObject(c) && isNonEmptyText(c.statement))
        .map(c => ({ role: isNonEmptyText(c.role) ? c.role.trim() : null, statement: c.statement.trim() }));

      return {
        id,
        focus: isNonEmptyText(j.focus) ? j.focus.trim() : '',
        scope: isNonEmptyText(j.scope?.statement) ? j.scope.statement.trim() : '',
        statement: extractAuthoredStatement(j),
        reasons,
        boundaries: normalizeTextArrayField(rawBoundaries),
        exceptions: normalizeExceptionsField(rawExceptions, conditionsById, isZh),
        misuse: normalizeTextArrayField(rawMisuse),
        method_components: methodComponents,
        examples_count: exampleCountsByJudgment.get(id) ?? 0,
        lifecycle: normalizeLifecycleEntry(j.lifecycle, isZh),
      };
    });

    const rawRelationships = Array.isArray(raw.ir.relationships)
      ? raw.ir.relationships
      : nodes.filter(n => n?.role === 'relationship' && isObject(n.value)).map(n => n.value);
    const relationships = rawRelationships.map(normalizeRelationshipItem).filter(Boolean);

    const assetBoundaries = assetBoundaryNodes.length > 0
      ? normalizeTextArrayField(assetBoundaryNodes)
      : normalizeTextArrayField(decl.declarations?.boundaries);
    const assetExceptions = assetExceptionNodes.length > 0
      ? normalizeExceptionsField(assetExceptionNodes, conditionsById, isZh)
      : normalizeExceptionsField(decl.exceptions, conditionsById, isZh);

    const boundaries_total = assetBoundaries.length + judgments.reduce((acc, j) => acc + j.boundaries.length, 0);
    const exceptions_total = assetExceptions.length + judgments.reduce((acc, j) => acc + j.exceptions.length, 0);

    const sections = normalizeSectionsList(decl.extensions);
    const asset_id = raw.asset?.asset_id ?? decl.asset_id ?? options.outerSummary?.asset?.asset_id ?? options.outerManifest?.asset_id ?? null;
    const asset_uid = decl.asset_uid ?? raw.asset?.asset_uid ?? options.outerSummary?.asset?.asset_uid ?? options.outerManifest?.asset_uid ?? null;
    const asset_version = raw.asset?.asset_version ?? decl.version ?? options.outerSummary?.asset?.asset_version ?? options.outerManifest?.version ?? null;
    const title = extractNonEmptyText(decl.title) ?? extractNonEmptyText(raw.asset?.title) ?? extractNonEmptyText(options.outerSummary?.asset?.title) ?? extractNonEmptyText(options.outerManifest?.title) ?? null;
    const highest_question = extractHighestQuestion(decl.declarations?.highest_question);

    const rawExamples = nodes
      .filter(n => n?.role === 'example' && isObject(n.value))
      .map(n => {
        const val = n.value;
        if (Array.isArray(val.results) && val.results.length > 0) return val;
        const attached = exampleResultsByOwner.get(val.id);
        return attached ? { ...val, results: attached } : val;
      });
    const orderedRawJudgments = orderedIds.map(id => judgmentsById.get(id)).filter(Boolean);

    const syntheticInput = {
      manifest: {
        asset_id,
        asset_uid,
        version: asset_version,
        title,
        summary: extractNonEmptyText(decl.summary) ?? extractNonEmptyText(options.outerSummary?.asset?.summary) ?? extractNonEmptyText(options.outerManifest?.summary) ?? null,
        languages,
        lineage: Array.isArray(options.outerManifest?.lineage) ? options.outerManifest.lineage : [],
        updated_at: options.outerSummary?.asset?.updated_at ?? options.outerManifest?.updated_at ?? null,
      },
      payload: {
        scope: decl.scope ?? null,
        declarations: decl.declarations ?? {},
        shared_declarations: sharedDeclarations,
        conditions: [...conditionsById.values()],
        exceptions: assetExceptionNodes.length > 0 ? assetExceptionNodes : (Array.isArray(decl.exceptions) ? decl.exceptions : []),
        sources: rawSources,
        source_uses: rawSourceUses,
        relationships: rawRelationships,
        reasons: rawReasons,
        examples: rawExamples,
        extensions: Array.isArray(decl.extensions) ? decl.extensions : [],
        judgments: orderedRawJudgments,
      },
    };

    const result = {
      source_kind: options.sourceKind ?? 'container',
      file: options.file ?? null,
      asset_id,
      asset_uid,
      asset_version,
      title,
      highest_question,
      languages,
      digest_A: raw.digests?.A?.observed ?? null,
      sections,
      judgments,
      relationships,
      boundaries_total,
      exceptions_total,
      syntheticInput,
      ir: raw.ir,
    };
    NORMALIZED_REVIEW_TARGETS.add(result);
    return result;
  }

  // Branch 2: Compiled draft / authored source (`source.payload && Array.isArray(source.payload.judgments)`)
  if (isObject(raw.payload) && Array.isArray(raw.payload.judgments)) {
    const manifest = isObject(raw.manifest) ? raw.manifest : {};
    const payload = raw.payload;
    const draft = isObject(options.draft) ? options.draft : null;

    const rawDraftId = isNonEmptyText(draft?.asset?.id) ? draft.asset.id.trim() : null;
    const asset_id = manifest.asset_id ?? payload.asset?.asset_id ?? (rawDraftId ? (rawDraftId.startsWith('asset:') ? rawDraftId : `asset:${rawDraftId}`) : null);
    const asset_uid = manifest.asset_uid ?? payload.asset_uid ?? draft?.asset?.asset_uid ?? null;
    const asset_version = manifest.version ?? payload.asset?.asset_version ?? draft?.asset?.version ?? null;
    const title = extractNonEmptyText(manifest.title) ?? extractNonEmptyText(draft?.asset?.title) ?? null;
    const highest_question = extractHighestQuestion(payload.declarations?.highest_question) ?? extractHighestQuestion(draft?.highest_question);
    const languages = Array.isArray(manifest.languages) && manifest.languages.length
      ? manifest.languages.filter(isNonEmptyText).map(l => l.trim())
      : (isNonEmptyText(draft?.asset?.language) ? [draft.asset.language.trim()] : []);
    const isZh = isChineseLanguages(languages);

    const conditionsById = new Map();
    for (const c of (Array.isArray(payload.conditions) ? payload.conditions : [])) {
      if (isObject(c) && isNonEmptyText(c.id)) conditionsById.set(c.id.trim(), c);
    }
    const reasonsById = new Map();
    const reasonsByJudgment = new Map();
    for (const r of (Array.isArray(payload.reasons) ? payload.reasons : [])) {
      if (!isObject(r)) continue;
      if (isNonEmptyText(r.id)) reasonsById.set(r.id.trim(), r);
      if (isNonEmptyText(r.judgment_ref)) {
        const jref = r.judgment_ref.trim();
        if (!reasonsByJudgment.has(jref)) reasonsByJudgment.set(jref, []);
        reasonsByJudgment.get(jref).push(r);
      }
    }
    const exampleCountsByJudgment = new Map();
    for (const ex of (Array.isArray(payload.examples) ? payload.examples : [])) {
      if (!isObject(ex)) continue;
      const seenInEx = new Set();
      for (const a of (Array.isArray(ex.adopted_judgments) ? ex.adopted_judgments : [])) {
        if (isNonEmptyText(a?.judgment_id) && !seenInEx.has(a.judgment_id)) {
          seenInEx.add(a.judgment_id);
          exampleCountsByJudgment.set(a.judgment_id, (exampleCountsByJudgment.get(a.judgment_id) ?? 0) + 1);
        }
      }
    }

    const judgments = payload.judgments
      .filter(isObject)
      .map((j, idx) => {
        const id = isNonEmptyText(j.id) ? j.id.trim() : `judgment:${idx + 1}`;
        const reasons = [];
        const seenReasons = new Set();
        for (const ref of (Array.isArray(j.reason_refs) ? j.reason_refs : [])) {
          const r = reasonsById.get(ref);
          if (r && isNonEmptyText(r.statement)) {
            const key = r.id ?? r.statement.trim();
            if (!seenReasons.has(key)) { seenReasons.add(key); reasons.push(r.statement.trim()); }
          }
        }
        for (const r of (reasonsByJudgment.get(id) ?? [])) {
          if (isNonEmptyText(r.statement)) {
            const key = r.id ?? r.statement.trim();
            if (!seenReasons.has(key)) { seenReasons.add(key); reasons.push(r.statement.trim()); }
          }
        }
        const methodComponents = (Array.isArray(j.method?.components) ? j.method.components : [])
          .filter(c => isObject(c) && isNonEmptyText(c.statement))
          .map(c => ({ role: isNonEmptyText(c.role) ? c.role.trim() : null, statement: c.statement.trim() }));
        return {
          id,
          focus: isNonEmptyText(j.focus) ? j.focus.trim() : '',
          scope: isNonEmptyText(j.scope?.statement) ? j.scope.statement.trim() : '',
          statement: extractAuthoredStatement(j),
          reasons,
          boundaries: normalizeTextArrayField(j.boundaries),
          exceptions: normalizeExceptionsField(j.exceptions, conditionsById, isZh),
          misuse: normalizeTextArrayField(j.misuse),
          method_components: methodComponents,
          examples_count: exampleCountsByJudgment.get(id) ?? 0,
          lifecycle: normalizeLifecycleEntry(j.lifecycle, isZh),
        };
      });

    const relationships = (Array.isArray(payload.relationships) ? payload.relationships : [])
      .map(normalizeRelationshipItem)
      .filter(Boolean);

    const extSections = normalizeSectionsList(payload.extensions);
    const sections = extSections.length > 0 ? extSections : normalizeSectionsList(draft?.sections);

    const assetBoundaries = normalizeTextArrayField(payload.declarations?.boundaries);
    const assetExceptions = normalizeExceptionsField(payload.exceptions, conditionsById, isZh);
    const boundaries_total = assetBoundaries.length + judgments.reduce((acc, j) => acc + j.boundaries.length, 0);
    const exceptions_total = assetExceptions.length + judgments.reduce((acc, j) => acc + j.exceptions.length, 0);

    const syntheticInput = {
      manifest: { ...manifest, asset_id, asset_uid, version: asset_version, title, languages },
      payload,
    };

    const result = {
      source_kind: options.sourceKind ?? 'draft',
      file: options.file ?? null,
      asset_id,
      asset_uid,
      asset_version,
      title,
      highest_question,
      languages,
      digest_A: null,
      sections,
      judgments,
      relationships,
      boundaries_total,
      exceptions_total,
      syntheticInput,
      ir: null,
    };
    NORMALIZED_REVIEW_TARGETS.add(result);
    return result;
  }

  // Branch 3: Raw `kdna.draft/1` object (or minimal draft-like object)
  const assetObj = isObject(raw.asset) ? raw.asset : {};
  const rawSlug = isNonEmptyText(assetObj.id) ? assetObj.id.trim() : null;
  const slug = rawSlug && rawSlug.startsWith('asset:') ? rawSlug.slice(6) : rawSlug;
  const asset_id = rawSlug ? (rawSlug.startsWith('asset:') ? rawSlug : `asset:${rawSlug}`) : null;
  const asset_uid = assetObj.asset_uid === null
    ? null
    : (isNonEmptyText(assetObj.asset_uid) ? assetObj.asset_uid.trim() : (slug ? `uid:${slug}` : null));
  const asset_version = isNonEmptyText(assetObj.version) ? assetObj.version.trim() : null;
  const title = extractNonEmptyText(assetObj.title);
  const highest_question = extractHighestQuestion(raw.highest_question);
  const languages = Array.isArray(assetObj.languages) && assetObj.languages.length
    ? assetObj.languages.filter(isNonEmptyText).map(l => l.trim())
    : (isNonEmptyText(assetObj.language) ? [assetObj.language.trim()] : []);
  const isZh = isChineseLanguages(languages);

  const sections = normalizeSectionsList(raw.sections);
  const rawJudgments = Array.isArray(raw.judgments) ? raw.judgments.filter(isObject) : [];

  // Preserve sections reading order when sections cover judgments (matching compileDraft)
  let orderedRawJudgments = rawJudgments;
  if (sections.length > 0 && rawJudgments.length > 0) {
    const byId = new Map(rawJudgments.map((j, idx) => [isNonEmptyText(j.id) ? j.id.trim() : `judgment:${idx + 1}`, j]));
    const picked = [];
    const seen = new Set();
    for (const sec of sections) {
      for (const jid of sec.judgment_ids) {
        if (byId.has(jid) && !seen.has(jid)) {
          seen.add(jid);
          picked.push(byId.get(jid));
        }
      }
    }
    for (const [jid, j] of byId.entries()) {
      if (!seen.has(jid)) picked.push(j);
    }
    orderedRawJudgments = picked;
  }

  const syntheticReasons = [];
  const syntheticExamples = [];
  const syntheticConditions = [];
  const syntheticJudgments = [];

  const judgments = orderedRawJudgments.map((j, idx) => {
    const id = isNonEmptyText(j.id) ? j.id.trim() : `judgment:${idx + 1}`;
    const focus = isNonEmptyText(j.focus) ? j.focus.trim() : '';
    const scope = isNonEmptyText(j.applies_when)
      ? j.applies_when.trim()
      : (isNonEmptyText(j.scope?.statement) ? j.scope.statement.trim() : (isNonEmptyText(j.scope) ? j.scope.trim() : ''));
    const statement = extractAuthoredStatement(j);
    const reasons = normalizeTextArrayField(j.reasons);
    const boundaries = normalizeTextArrayField(j.boundaries);
    const exceptions = normalizeExceptionsField(j.exceptions, null, isZh);
    const misuse = normalizeTextArrayField(j.misuse);
    const lifecycle = normalizeLifecycleEntry(j.lifecycle, isZh);

    const methodComponents = [];
    if (isObject(j.method)) {
      if (isObject(j.method.roles)) {
        for (const [role, stmt] of Object.entries(j.method.roles)) {
          if (isNonEmptyText(stmt)) methodComponents.push({ role, statement: stmt.trim() });
        }
      } else if (isNonEmptyText(j.method.summary)) {
        methodComponents.push({ role: 'summary', statement: j.method.summary.trim() });
      }
    }

    const rawExamplesList = isObject(j.example)
      ? [j.example]
      : (Array.isArray(j.examples) ? j.examples.filter(isObject) : []);
    rawExamplesList.forEach((ex, exIdx) => {
      syntheticExamples.push({
        id: rawExamplesList.length > 1 ? `example:${id}:${exIdx + 1}` : `example:${id}`,
        title: isNonEmptyText(ex.summary) ? ex.summary.trim() : '',
        context: isNonEmptyText(ex.context) ? ex.context.trim() : '',
        application: isNonEmptyText(ex.application) ? ex.application.trim() : '',
        adopted_judgments: [{ kind: 'local', judgment_id: id }],
        results: isNonEmptyText(ex.result) ? [{ statement: ex.result.trim() }] : [],
      });
    });

    const reasonRefs = [];
    reasons.forEach((rStmt, rIdx) => {
      const rid = `reason:${id}:${rIdx + 1}`;
      reasonRefs.push(rid);
      syntheticReasons.push({ id: rid, judgment_ref: id, statement: rStmt });
    });

    const compiledExcs = exceptions.map((exc, eIdx) => {
      const cid = `condition:${id}:exception:${eIdx + 1}`;
      if (exc.when) syntheticConditions.push({ id: cid, expression: { kind: 'interpreted', statement: exc.when } });
      return {
        id: `exception:${id}:${eIdx + 1}`,
        statement: exc.statement,
        ...(exc.when ? { when: { kind: 'condition', id: cid } } : {}),
        effect: exc.effect === 'replace_limit' && exc.replace_boundary
          ? { kind: 'replace_limit', replacement: { statement: exc.replace_boundary } }
          : { kind: exc.effect },
      };
    });

    syntheticJudgments.push({
      id,
      focus,
      scope: { statement: scope },
      core_expression: { kind: 'authored', statement, qualification_refs: [] },
      ...(lifecycle
        ? {
            lifecycle: {
              status: lifecycle.status,
              statement: lifecycle.statement,
              superseded_by: lifecycle.superseded_by.map(tid => ({ judgment_id: tid })),
            },
          }
        : {}),
      method: { components: methodComponents.map((c, ci) => ({ id: `component:${id}:${ci + 1}`, role: c.role, statement: c.statement })) },
      reason_refs: reasonRefs,
      boundaries: boundaries.length > 0
        ? { state: 'provided', value: boundaries.map((b, bi) => ({ id: `boundary:${id}:${bi + 1}`, effect: 'limit', statement: b })) }
        : { state: 'none', value: null },
      exceptions: compiledExcs.length > 0 ? { state: 'provided', value: compiledExcs } : { state: 'none', value: null },
      misuse: misuse.length > 0
        ? { state: 'provided', value: misuse.map((m, mi) => ({ id: `misuse:${id}:${mi + 1}`, statement: m })) }
        : { state: 'none', value: null },
    });

    return {
      id,
      focus,
      scope,
      statement,
      reasons,
      boundaries,
      exceptions,
      misuse,
      method_components: methodComponents,
      examples_count: rawExamplesList.length,
      lifecycle,
    };
  });

  const relationships = (Array.isArray(raw.relationships) ? raw.relationships : [])
    .map(normalizeRelationshipItem)
    .filter(Boolean);

  const syntheticRelationships = relationships.map((rel, idx) => ({
    id: rel.id ?? `rel:${idx + 1}:${rel.kind}`,
    kind: { term: rel.kind },
    participants: rel.participants.map(p => ({ role: { term: p.role }, judgment_ref: p.judgment_ref })),
    statement: rel.statement,
  }));

  const assetBoundaries = normalizeTextArrayField(raw.boundaries);
  const assetExceptions = normalizeExceptionsField(raw.exceptions, null, isZh);
  const assetMisuse = normalizeTextArrayField(raw.misuse);
  const sharedDeclarations = [];
  if (Array.isArray(raw.worldview) && raw.worldview.length > 0) {
    sharedDeclarations.push({ id: 'shared:worldview', kind: 'worldview', value: [...raw.worldview] });
  }
  if (Array.isArray(raw.value_order) && raw.value_order.length > 0) {
    sharedDeclarations.push({ id: 'shared:value-order', kind: 'value_order', value: [...raw.value_order] });
  }

  const boundaries_total = assetBoundaries.length + judgments.reduce((acc, j) => acc + j.boundaries.length, 0);
  const exceptions_total = assetExceptions.length + judgments.reduce((acc, j) => acc + j.exceptions.length, 0);

  const syntheticInput = {
    manifest: {
      asset_id,
      asset_uid,
      version: asset_version,
      title,
      summary: extractNonEmptyText(assetObj.summary),
      languages,
    },
    payload: {
      scope: isNonEmptyText(raw.scope) ? { statement: raw.scope.trim() } : null,
      declarations: {
        highest_question: highest_question ? { state: 'provided', value: highest_question } : { state: 'none', value: null },
        boundaries: assetBoundaries.length > 0
          ? { state: 'provided', value: assetBoundaries.map((b, bi) => ({ id: `boundary:asset:${bi + 1}`, effect: 'limit', statement: b })) }
          : { state: 'none', value: null },
      },
      shared_declarations: sharedDeclarations,
      conditions: syntheticConditions,
      exceptions: assetExceptions.map((exc, ei) => ({ id: `exception:asset:${ei + 1}`, statement: exc.statement, effect: { kind: exc.effect } })),
      misuse: assetMisuse.map((m, mi) => ({ id: `misuse:asset:${mi + 1}`, statement: m })),
      relationships: syntheticRelationships,
      reasons: syntheticReasons,
      examples: syntheticExamples,
      extensions: [],
      judgments: syntheticJudgments,
    },
  };

  const result = {
    source_kind: options.sourceKind ?? 'draft',
    file: options.file ?? null,
    asset_id,
    asset_uid,
    asset_version,
    title,
    highest_question,
    languages,
    digest_A: null,
    sections,
    judgments,
    relationships,
    boundaries_total,
    exceptions_total,
    syntheticInput,
    ir: null,
  };
  NORMALIZED_REVIEW_TARGETS.add(result);
  return result;
}

function clipWhenCueFallback(scopeStatement, maxUnits = DEFAULT_WHEN_MAX_UNITS, focus = null) {
  const clean = String(scopeStatement ?? '').replace(/\s+/gu, ' ').trim();
  if (!clean) return '';
  const cleanFocus = String(focus ?? '').replace(/\s+/gu, ' ').trim();
  if (cleanFocus && clean === cleanFocus) return '';
  if (weightedFocusUnits(clean) <= maxUnits) return clean;

  const clauses = clean.split(/(?<=[；。！？;—–、，])|(?<=[.,:])(?=\s|$)/u);
  let clauseAcc = '';
  for (const clause of clauses) {
    const candidate = stripTrailingReviewPunct(clauseAcc + clause);
    if (weightedFocusUnits(candidate) <= maxUnits) clauseAcc += clause;
    else break;
  }
  const cleanClause = stripTrailingReviewPunct(clauseAcc);
  if (cleanClause && weightedFocusUnits(cleanClause) >= Math.min(7, maxUnits * 0.45)) {
    return `${cleanClause}…`;
  }

  const tokens = clean.match(/[A-Za-z0-9_'-]+|\s+|./gu) || [];
  const budget = Math.max(1, maxUnits - 1);
  let acc = '';
  for (const tok of tokens) {
    const next = acc + tok;
    if (weightedFocusUnits(next.trim()) > budget) {
      if (weightedFocusUnits(acc.trim()) > 0) break;
      let partial = '';
      for (const ch of [...tok]) {
        if (weightedFocusUnits(partial + ch) > budget) break;
        partial += ch;
      }
      if (partial) acc = partial;
      break;
    }
    acc = next;
  }
  const trimmed = stripTrailingReviewPunct(acc);
  return trimmed ? `${trimmed}…` : '';
}

function resolveRoutingHintsForTarget(target, options = {}, maxWhenUnits = DEFAULT_WHEN_MAX_UNITS) {
  if (isObject(options.routingHints)) return options.routingHints;
  if (typeof options.extractCatalogRoutingHints === 'function') {
    if (target.ir) {
      return options.extractCatalogRoutingHints({
        ir: target.ir,
        sections: target.sections,
        catalog: target.ir.catalog,
        maxWhenUnits,
      }) ?? {};
    }
    const payload = target.syntheticInput?.payload ?? {};
    const payloadJudgments = Array.isArray(payload.judgments) ? payload.judgments : [];
    const irLike = {
      nodes: [
        { role: 'asset_declaration', value: { extensions: Array.isArray(payload.extensions) ? payload.extensions : [] } },
        ...payloadJudgments.map(j => ({ role: 'judgment', value: j })),
      ],
      relationships: Array.isArray(payload.relationships) ? payload.relationships : [],
      catalog: target.judgments.map(j => ({ judgment_id: j.id, focus: j.focus })),
    };
    return options.extractCatalogRoutingHints({
      ir: irLike,
      sections: target.sections,
      catalog: irLike.catalog,
      maxWhenUnits,
    }) ?? {};
  }
  return {};
}

/**
 * Build a Stage-A bare-topic review sheet (`kdna.review.stage-a/1`).
 * Physically strips all persuasive body prose (`statement`, `reasons`, `examples`,
 * `method`, `core_expression`, `boundaries`, `misuse`, `worldview`), exposing only
 * bare questions, clipped routing cues, and objective structural signals.
 */
function buildReviewStageA(targetNorm, options = {}) {
  const target = normalizeReviewTarget(targetNorm, options);
  const whenMaxUnits = Number.isFinite(options.whenMaxUnits) && options.whenMaxUnits > 0
    ? options.whenMaxUnits
    : DEFAULT_WHEN_MAX_UNITS;
  const routingHints = resolveRoutingHintsForTarget(target, options, whenMaxUnits);
  const craftCheck = isObject(options.craftCheck)
    ? options.craftCheck
    : evaluateCraftChecks(target.syntheticInput, { allowRead: true });

  const craftCodesByJudgment = new Map();
  const craftItems = [
    ...(Array.isArray(craftCheck?.errors) ? craftCheck.errors : []),
    ...(Array.isArray(craftCheck?.warnings) ? craftCheck.warnings : []),
  ];
  for (const item of craftItems) {
    if (!isObject(item) || !isNonEmptyText(item.judgment_id) || !isNonEmptyText(item.code)) continue;
    const jid = item.judgment_id.trim();
    const code = item.code.trim();
    if (!craftCodesByJudgment.has(jid)) craftCodesByJudgment.set(jid, []);
    const list = craftCodesByJudgment.get(jid);
    if (!list.includes(code)) list.push(code);
  }

  const sectionTitleByJudgment = new Map();
  for (const sec of target.sections) {
    const label = sec.title || sec.number || sec.id || null;
    for (const jid of sec.judgment_ids) {
      if (!sectionTitleByJudgment.has(jid)) sectionTitleByJudgment.set(jid, label);
    }
  }

  const conflictParticipantIds = new Set();
  const qualifiedTargetIds = new Set();
  const connectedIds = new Set();
  let conflictEdgeCount = 0;

  for (const rel of target.relationships) {
    if (rel.kind === 'conflict') conflictEdgeCount += 1;
    const participantRefs = rel.participants.map(p => p.judgment_ref).filter(Boolean);
    if (participantRefs.length === 0) {
      if (rel.from) participantRefs.push(rel.from);
      if (rel.to) participantRefs.push(rel.to);
    }
    for (const ref of participantRefs) connectedIds.add(ref);
    if (rel.kind === 'conflict') {
      for (const ref of participantRefs) conflictParticipantIds.add(ref);
    } else if (rel.kind === 'qualify') {
      const qualifiedPart = rel.participants.find(p => p.role === 'qualified');
      if (qualifiedPart?.judgment_ref) qualifiedTargetIds.add(qualifiedPart.judgment_ref);
      else if (rel.to) qualifiedTargetIds.add(rel.to);
    }
  }

  let withoutBoundaryCount = 0;
  let whenTruncatedCount = 0;

  const topics = target.judgments.map((j, idx) => {
    const hint = isObject(routingHints[j.id]) ? routingHints[j.id] : null;
    const focus = j.focus;
    const cleanScope = String(j.scope ?? '').replace(/\s+/gu, ' ').trim();
    const when = isNonEmptyText(hint?.when)
      ? hint.when.trim()
      : clipWhenCueFallback(cleanScope, whenMaxUnits, focus);
    const whenTruncated = Boolean(
      when
      && when !== cleanScope
      && (when.endsWith('…') || when.endsWith('...') || (cleanScope && when.length < cleanScope.length)),
    );
    if (whenTruncated) whenTruncatedCount += 1;

    const hasBoundary = j.boundaries.some(b => isSubstantiveBoundaryText(b));
    if (!hasBoundary) withoutBoundaryCount += 1;

    const hasConflict = conflictParticipantIds.has(j.id) || hint?.has_conflict === true;
    const hasQualify = qualifiedTargetIds.has(j.id) || hint?.has_qualify === true;
    const hasException = j.exceptions.length > 0 || hint?.has_exception === true;
    const section = sectionTitleByJudgment.has(j.id)
      ? sectionTitleByJudgment.get(j.id)
      : (isNonEmptyText(hint?.section) ? hint.section.trim() : null);

    // Physical bare-topic stripping: strictly ONLY the Spec 3.2 bare-topic keys.
    return {
      index: idx + 1,
      judgment_id: j.id,
      section,
      focus,
      focus_units: weightedFocusUnits(focus),
      when,
      when_units: weightedFocusUnits(when),
      has_boundary: hasBoundary,
      has_conflict: hasConflict,
      has_qualify: hasQualify,
      has_exception: hasException,
      craft_issue_codes: [...(craftCodesByJudgment.get(j.id) ?? [])],
      triage_status: 'pending_human_review',
      allowed_actions: ['adopt', 'revise', 'reject'],
    };
  });

  const isolatedJudgmentIds = target.judgments.length > 1
    ? target.judgments.map(j => j.id).filter(id => !connectedIds.has(id))
    : [];

  return {
    format: REVIEW_STAGE_A_FORMAT,
    source_kind: target.source_kind,
    asset: {
      asset_id: target.asset_id,
      asset_version: target.asset_version,
      title: target.title,
      highest_question: target.highest_question,
      languages: [...target.languages],
    },
    stage_a_summary: {
      judgment_count: target.judgments.length,
      sections_count: target.sections.length,
      without_boundary_count: withoutBoundaryCount,
      conflict_edge_count: conflictEdgeCount,
      isolated_judgment_ids: isolatedJudgmentIds,
      craft_error_count: craftCheck?.error_count ?? (Array.isArray(craftCheck?.errors) ? craftCheck.errors.length : 0),
      craft_warning_count: craftCheck?.warning_count ?? (Array.isArray(craftCheck?.warnings) ? craftCheck.warnings.length : 0),
      when_truncated_count: whenTruncatedCount,
    },
    topics,
    human_approval_required: true,
    stage_b_evaluated: false,
    action_authorized: false,
  };
}

function judgmentBodyChars(j) {
  if (!j) return 0;
  const parts = [
    j.statement || '',
    ...(Array.isArray(j.reasons) ? j.reasons : []),
    ...(Array.isArray(j.boundaries) ? j.boundaries : []),
  ];
  return meaningfulCharCount(parts.join(' '));
}

function countRelationshipsByKind(relationships) {
  const counts = { conflict: 0, qualify: 0, support: 0, complement: 0 };
  for (const rel of relationships) {
    if (Object.hasOwn(counts, rel.kind)) counts[rel.kind] += 1;
  }
  return counts;
}

function canonicalRelationshipKey(rel) {
  const kind = rel.kind || '';
  if (kind === 'conflict' || kind === 'complement') {
    const refs = rel.participants.map(p => p.judgment_ref).filter(Boolean);
    if (refs.length >= 2) return `${kind}|${[...refs].sort(cmp).join('<->')}`;
    if (rel.from && rel.to) return `${kind}|${[rel.from, rel.to].sort(cmp).join('<->')}`;
  }
  if (rel.from && rel.to) return `${kind}|${rel.from}->${rel.to}`;
  if (rel.participants.length > 0) {
    const parts = rel.participants.map(p => `${p.role ?? ''}=${p.judgment_ref}`).sort(cmp).join(',');
    return `${kind}|${parts}`;
  }
  return `${kind}|${rel.id ?? canonicalJson(rel)}`;
}

function canonicalPairKey(rel) {
  const refs = rel.participants.map(p => p.judgment_ref).filter(Boolean);
  if (refs.length >= 2) return [refs[0], refs[1]].sort(cmp).join('<->');
  if (rel.from && rel.to) return [rel.from, rel.to].sort(cmp).join('<->');
  return rel.id ?? canonicalJson(rel);
}

function indexNormalizedRelationships(relationships) {
  const map = new Map();
  const seenCounts = new Map();
  for (const rel of relationships) {
    const base = canonicalRelationshipKey(rel);
    const n = (seenCounts.get(base) ?? 0) + 1;
    seenCounts.set(base, n);
    map.set(n === 1 ? base : `${base}#${n}`, rel);
  }
  return map;
}

function deltaMetric(before, after) {
  return { before, after, delta: after - before };
}

/**
 * Compare a baseline review target against a candidate review target (`kdna.review.diff/1`).
 * Emits exact 9-metric deltas, semantic manifest/judgment/relationship diffs (excluding
 * unchanged judgments), and all 6 deterministic objective regressions (zero subjective scores).
 */
function diffReviewTargets(baselineNorm, candidateNorm, options = {}) {
  const B = normalizeReviewTarget(baselineNorm, {
    ...(options.baselineFile !== undefined ? { file: options.baselineFile } : {}),
  });
  const C = normalizeReviewTarget(candidateNorm, {
    ...(options.candidateFile !== undefined ? { file: options.candidateFile } : {}),
  });

  const baselineFile = options.baselineFile !== undefined ? options.baselineFile : B.file;
  const candidateFile = options.candidateFile !== undefined ? options.candidateFile : C.file;

  let assetUidMatch;
  if (B.asset_uid && C.asset_uid) {
    assetUidMatch = B.asset_uid === C.asset_uid;
  } else if (!B.asset_uid && !C.asset_uid) {
    assetUidMatch = B.asset_id === C.asset_id;
  } else {
    assetUidMatch = false;
  }

  const bEdgeCounts = countRelationshipsByKind(B.relationships);
  const cEdgeCounts = countRelationshipsByKind(C.relationships);

  const bBudget = measureCatalogBudgetMetrics(
    B.syntheticInput,
    options.baselineRoutingHints ? { routingHints: options.baselineRoutingHints } : undefined,
  );
  const cBudget = measureCatalogBudgetMetrics(
    C.syntheticInput,
    options.candidateRoutingHints ? { routingHints: options.candidateRoutingHints } : undefined,
  );

  const bClosure = analyzeClosureCascades(B.ir ?? B.syntheticInput, { allowRead: true });
  const cClosure = analyzeClosureCascades(C.ir ?? C.syntheticInput, { allowRead: true });
  const bClosureFanout = bClosure?.max_closure_judgment_count ?? 0;
  const cClosureFanout = cClosure?.max_closure_judgment_count ?? 0;

  // Manifest changes
  const manifestChanges = [];
  const manifestFields = [
    ['asset_id', B.asset_id, C.asset_id],
    ['asset_uid', B.asset_uid, C.asset_uid],
    ['version', B.asset_version, C.asset_version],
    ['title', B.title, C.title],
    ['highest_question', B.highest_question, C.highest_question],
    ['languages', B.languages, C.languages],
  ];
  for (const [field, before, after] of manifestFields) {
    if (canonicalJson(before) !== canonicalJson(after)) {
      manifestChanges.push({ field, before, after });
    }
  }

  // Judgment diffs
  const bJudgmentsById = new Map(B.judgments.map(j => [j.id, j]));
  const cJudgmentsById = new Map(C.judgments.map(j => [j.id, j]));

  const judgmentsAdded = [];
  const judgmentsRemoved = [];
  const judgmentsChanged = [];
  let judgmentsUnchangedCount = 0;

  for (const jB of B.judgments) {
    if (!cJudgmentsById.has(jB.id)) {
      judgmentsRemoved.push({
        judgment_id: jB.id,
        focus: jB.focus,
        before_chars: judgmentBodyChars(jB),
      });
    }
  }

  for (const jC of C.judgments) {
    if (!bJudgmentsById.has(jC.id)) {
      judgmentsAdded.push({
        judgment_id: jC.id,
        focus: jC.focus,
        chars: judgmentBodyChars(jC),
      });
      continue;
    }
    const jB = bJudgmentsById.get(jC.id);
    const changedFields = [];
    const fieldDiffList = [];
    for (const field of REVIEW_DIFF_JUDGMENT_FIELDS) {
      if (canonicalJson(jB[field]) !== canonicalJson(jC[field])) {
        changedFields.push(field);
        fieldDiffList.push({ field, before: jB[field], after: jC[field] });
      }
    }
    if (fieldDiffList.length === 0) {
      judgmentsUnchangedCount += 1;
    } else {
      judgmentsChanged.push({
        judgment_id: jC.id,
        changed_fields: changedFields,
        before_chars: judgmentBodyChars(jB),
        after_chars: judgmentBodyChars(jC),
        field_diffs: fieldDiffList,
        human_decision: 'pending',
      });
    }
  }

  // Relationship diffs
  const bRelMap = indexNormalizedRelationships(B.relationships);
  const cRelMap = indexNormalizedRelationships(C.relationships);
  const relationshipsAdded = [];
  const relationshipsRemoved = [];
  const relationshipsChanged = [];

  for (const key of [...new Set([...bRelMap.keys(), ...cRelMap.keys()])].sort(cmp)) {
    const inB = bRelMap.has(key);
    const inC = cRelMap.has(key);
    if (!inB && inC) {
      const r = cRelMap.get(key);
      relationshipsAdded.push({ id: r.id, kind: r.kind, from: r.from, to: r.to, statement: r.statement });
    } else if (inB && !inC) {
      const r = bRelMap.get(key);
      relationshipsRemoved.push({ id: r.id, kind: r.kind, from: r.from, to: r.to, statement: r.statement });
    } else {
      const rB = bRelMap.get(key);
      const rC = cRelMap.get(key);
      if (rB.statement !== rC.statement) {
        relationshipsChanged.push({
          id: rC.id ?? rB.id,
          kind: rC.kind,
          from: rC.from,
          to: rC.to,
          changed_fields: ['statement'],
          field_diffs: [{ field: 'statement', before: rB.statement, after: rC.statement }],
        });
      }
    }
  }

  // Deterministic objective regressions (6 checks, zero subjective judgments)
  const regressions = [];

  // 1. KDNA_REVIEW_DIFF_JUDGMENT_COUNT_SHRUNK
  if (C.judgments.length < B.judgments.length) {
    regressions.push({
      code: 'KDNA_REVIEW_DIFF_JUDGMENT_COUNT_SHRUNK',
      severity: 'warning',
      before_count: B.judgments.length,
      after_count: C.judgments.length,
      delta: C.judgments.length - B.judgments.length,
      removed_judgment_ids: judgmentsRemoved.map(j => j.judgment_id),
    });
  }

  // 2. KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED
  const cConflictPairCounts = new Map();
  const cNonConflictKindByPair = new Map();
  for (const rel of C.relationships) {
    const pk = canonicalPairKey(rel);
    if (rel.kind === 'conflict') {
      cConflictPairCounts.set(pk, (cConflictPairCounts.get(pk) ?? 0) + 1);
    } else if (!cNonConflictKindByPair.has(pk)) {
      cNonConflictKindByPair.set(pk, rel.kind);
    }
  }
  const seenBConflictPairs = new Map();
  for (const rel of B.relationships) {
    if (rel.kind !== 'conflict') continue;
    const pk = canonicalPairKey(rel);
    const seen = seenBConflictPairs.get(pk) ?? 0;
    seenBConflictPairs.set(pk, seen + 1);
    if (seen >= (cConflictPairCounts.get(pk) ?? 0)) {
      const downgradedTo = cNonConflictKindByPair.get(pk) ?? null;
      regressions.push({
        code: 'KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED',
        severity: 'warning',
        relationship_id: rel.id,
        from: rel.from,
        to: rel.to,
        reason: downgradedTo ? 'downgraded' : 'removed',
        ...(downgradedTo ? { after_kind: downgradedTo } : {}),
      });
    }
  }

  // 3. KDNA_REVIEW_DIFF_BOUNDARY_DROPPED & 4. KDNA_REVIEW_DIFF_BODY_SHRUNK
  for (const jC of C.judgments) {
    const jB = bJudgmentsById.get(jC.id);
    if (!jB) continue;

    // 3. Boundary dropped or shrunk > 40%
    const bSubstantive = jB.boundaries.filter(isSubstantiveBoundaryText);
    const cSubstantive = jC.boundaries.filter(isSubstantiveBoundaryText);
    if (bSubstantive.length > 0) {
      const bBoundaryChars = meaningfulCharCount(bSubstantive.join(' '));
      const cBoundaryChars = meaningfulCharCount(cSubstantive.join(' '));
      if (cSubstantive.length === 0) {
        regressions.push({
          code: 'KDNA_REVIEW_DIFF_BOUNDARY_DROPPED',
          severity: 'warning',
          judgment_id: jC.id,
          reason: 'boundaries_emptied_or_stubbed',
          before_count: bSubstantive.length,
          after_count: 0,
          before_chars: bBoundaryChars,
          after_chars: 0,
          shrink_pct: 100.0,
        });
      } else if (bBoundaryChars >= 12) {
        const shrinkPct = ((bBoundaryChars - cBoundaryChars) / bBoundaryChars) * 100;
        if (shrinkPct > 40) {
          regressions.push({
            code: 'KDNA_REVIEW_DIFF_BOUNDARY_DROPPED',
            severity: 'warning',
            judgment_id: jC.id,
            reason: 'boundaries_shrunk',
            before_count: bSubstantive.length,
            after_count: cSubstantive.length,
            before_chars: bBoundaryChars,
            after_chars: cBoundaryChars,
            shrink_pct: Number(shrinkPct.toFixed(1)),
          });
        }
      }
    }

    // 4. Body shrunk > 40% (when baseline body >= 40 meaningful chars)
    const beforeChars = judgmentBodyChars(jB);
    const afterChars = judgmentBodyChars(jC);
    if (beforeChars >= 40) {
      const shrinkPct = ((beforeChars - afterChars) / beforeChars) * 100;
      if (shrinkPct > 40) {
        regressions.push({
          code: 'KDNA_REVIEW_DIFF_BODY_SHRUNK',
          severity: 'warning',
          judgment_id: jC.id,
          before_chars: beforeChars,
          after_chars: afterChars,
          shrink_pct: Number(shrinkPct.toFixed(1)),
        });
      }
    }
  }

  // 5. KDNA_REVIEW_DIFF_CATALOG_BUDGET_REGRESSED
  if (bBudget.exceeds === false && cBudget.exceeds === true) {
    regressions.push({
      code: 'KDNA_REVIEW_DIFF_CATALOG_BUDGET_REGRESSED',
      severity: 'warning',
      language_profile: cBudget.language_profile,
      before_utf8_bytes: bBudget.utf8_bytes,
      after_utf8_bytes: cBudget.utf8_bytes,
      byte_threshold: cBudget.byte_threshold,
      before_weighted_units: bBudget.weighted_units,
      after_weighted_units: cBudget.weighted_units,
      unit_threshold: cBudget.unit_threshold,
    });
  }

  // 6. KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH
  if (B.asset_uid && C.asset_uid && B.asset_uid !== C.asset_uid) {
    regressions.push({
      code: 'KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH',
      severity: 'warning',
      baseline_asset_uid: B.asset_uid,
      candidate_asset_uid: C.asset_uid,
    });
  }

  return {
    format: REVIEW_DIFF_FORMAT,
    baseline: {
      file: baselineFile,
      source_kind: B.source_kind,
      asset_id: B.asset_id,
      asset_uid: B.asset_uid,
      asset_version: B.asset_version,
      digest_A: B.digest_A,
      judgment_count: B.judgments.length,
    },
    candidate: {
      file: candidateFile,
      source_kind: C.source_kind,
      asset_id: C.asset_id,
      asset_uid: C.asset_uid,
      asset_version: C.asset_version,
      digest_A: C.digest_A,
      judgment_count: C.judgments.length,
    },
    asset_uid_match: assetUidMatch,
    metrics_delta: {
      judgment_count: deltaMetric(B.judgments.length, C.judgments.length),
      conflict_edges: deltaMetric(bEdgeCounts.conflict, cEdgeCounts.conflict),
      qualify_edges: deltaMetric(bEdgeCounts.qualify, cEdgeCounts.qualify),
      support_edges: deltaMetric(bEdgeCounts.support, cEdgeCounts.support),
      boundaries_total: deltaMetric(B.boundaries_total, C.boundaries_total),
      exceptions_total: deltaMetric(B.exceptions_total, C.exceptions_total),
      catalog_utf8_bytes: deltaMetric(bBudget.utf8_bytes, cBudget.utf8_bytes),
      catalog_weighted_units: deltaMetric(bBudget.weighted_units, cBudget.weighted_units),
      max_closure_fanout: deltaMetric(bClosureFanout, cClosureFanout),
    },
    regressions,
    changes: {
      manifest: manifestChanges,
      judgments_added: judgmentsAdded,
      judgments_removed: judgmentsRemoved,
      judgments_changed: judgmentsChanged,
      judgments_unchanged_count: judgmentsUnchangedCount,
      relationships_added: relationshipsAdded,
      relationships_removed: relationshipsRemoved,
      relationships_changed: relationshipsChanged,
    },
    human_approval_required: true,
    stage_b_evaluated: false,
    action_authorized: false,
  };
}

function extractAssetSubstantiveBoundaries(normTarget) {
  const rawList = normTarget?.syntheticInput?.payload?.declarations?.boundaries?.value;
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map(b => (typeof b === 'string' ? b : (isObject(b) && typeof b.statement === 'string' ? b.statement : '')))
    .map(s => s.trim())
    .filter(isSubstantiveBoundaryText);
}

/**
 * Deterministic offline regression audit comparing baseline vs candidate (`kdna.diff.regression-audit/1`).
 * Supports `.kdna` containers, `kdna.draft/1` JSON, and authored inputs via `normalizeReviewTarget`
 * and `diffReviewTargets`. Zero LLM calls, zero network calls, never fabricates HUMAN_APPROVED.
 */
function auditDiffRegressions(baselineNorm, candidateNorm, options = {}) {
  const B = normalizeReviewTarget(baselineNorm, {
    ...(options.baselineFile !== undefined ? { file: options.baselineFile } : {}),
  });
  const C = normalizeReviewTarget(candidateNorm, {
    ...(options.candidateFile !== undefined ? { file: options.candidateFile } : {}),
  });
  const reviewDiff = diffReviewTargets(B, C, options);

  const bBudget = measureCatalogBudgetMetrics(
    B.syntheticInput,
    options.baselineRoutingHints ? { routingHints: options.baselineRoutingHints } : undefined,
  );
  const cBudget = measureCatalogBudgetMetrics(
    C.syntheticInput,
    options.candidateRoutingHints ? { routingHints: options.candidateRoutingHints } : undefined,
  );
  const bClosure = analyzeClosureCascades(B.ir ?? B.syntheticInput, { allowRead: true });
  const cClosure = analyzeClosureCascades(C.ir ?? C.syntheticInput, { allowRead: true });
  const bClosureFanout = bClosure?.max_closure_judgment_count ?? 0;
  const cClosureFanout = cClosure?.max_closure_judgment_count ?? 0;

  const contractTargetBudgetBytes = Number.isInteger(QUALITY_CONTRACT?.catalog_routing?.catalog_array_target_budget_bytes)
    ? QUALITY_CONTRACT.catalog_routing.catalog_array_target_budget_bytes
    : 8192;

  const regressions = [];

  // 1. Judgment count shrinkage (`judgment_count_shrank`)
  if (C.judgments.length < B.judgments.length) {
    const removedIds = reviewDiff.changes.judgments_removed.map(j => j.judgment_id);
    regressions.push({
      kind: 'judgment_count_shrank',
      code: 'KDNA_DIFF_REGRESSION_JUDGMENT_COUNT_SHRUNK',
      severity: 'high',
      baseline_count: B.judgments.length,
      candidate_count: C.judgments.length,
      delta: C.judgments.length - B.judgments.length,
      removed_judgment_ids: removedIds,
      message: `Judgment count shrank from ${B.judgments.length} to ${C.judgments.length} (removed: ${removedIds.join(', ')}).`,
    });
  }

  // 2. Dropped or downgraded conflict brakes (`conflict_brake_dropped`)
  for (const r of reviewDiff.regressions) {
    if (r.code !== 'KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED') continue;
    regressions.push({
      kind: 'conflict_brake_dropped',
      code: 'KDNA_DIFF_REGRESSION_CONFLICT_BRAKE_DROPPED',
      severity: 'high',
      relationship_id: r.relationship_id ?? null,
      from: r.from ?? null,
      to: r.to ?? null,
      reason: r.reason,
      ...(r.after_kind ? { after_kind: r.after_kind } : {}),
      message: r.reason === 'downgraded'
        ? `Conflict brake ${r.from} <-> ${r.to} was downgraded to "${r.after_kind}".`
        : `Conflict brake ${r.from} <-> ${r.to} was removed.`,
    });
  }

  // 3. Removed, hollowed, or severely shortened boundaries (`boundary_regressed`)
  for (const r of reviewDiff.regressions) {
    if (r.code !== 'KDNA_REVIEW_DIFF_BOUNDARY_DROPPED') continue;
    const isHollowed = r.reason === 'boundaries_emptied_or_stubbed';
    regressions.push({
      kind: 'boundary_regressed',
      code: 'KDNA_DIFF_REGRESSION_BOUNDARY_REGRESSED',
      severity: isHollowed ? 'high' : 'medium',
      scope: 'judgment',
      judgment_id: r.judgment_id,
      reason: isHollowed ? 'removed_or_hollowed' : 'severely_shortened',
      baseline_count: r.before_count,
      candidate_count: r.after_count,
      baseline_chars: r.before_chars,
      candidate_chars: r.after_chars,
      shrink_pct: r.shrink_pct,
      message: isHollowed
        ? `Judgment "${r.judgment_id}" boundaries were removed or hollowed (${r.before_chars} -> 0 chars).`
        : `Judgment "${r.judgment_id}" boundaries shrank by ${r.shrink_pct}% (${r.before_chars} -> ${r.after_chars} chars).`,
    });
  }
  const bAssetBoundaries = extractAssetSubstantiveBoundaries(B);
  const cAssetBoundaries = extractAssetSubstantiveBoundaries(C);
  if (bAssetBoundaries.length > 0) {
    const bAssetChars = meaningfulCharCount(bAssetBoundaries.join(' '));
    const cAssetChars = meaningfulCharCount(cAssetBoundaries.join(' '));
    if (cAssetBoundaries.length === 0) {
      regressions.push({
        kind: 'boundary_regressed',
        code: 'KDNA_DIFF_REGRESSION_BOUNDARY_REGRESSED',
        severity: 'high',
        scope: 'asset',
        reason: 'removed_or_hollowed',
        baseline_count: bAssetBoundaries.length,
        candidate_count: 0,
        baseline_chars: bAssetChars,
        candidate_chars: 0,
        shrink_pct: 100.0,
        message: `Asset-level boundaries were removed or hollowed (${bAssetChars} -> 0 chars).`,
      });
    } else if (bAssetChars >= 12) {
      const shrinkPct = ((bAssetChars - cAssetChars) / bAssetChars) * 100;
      if (shrinkPct > 40) {
        regressions.push({
          kind: 'boundary_regressed',
          code: 'KDNA_DIFF_REGRESSION_BOUNDARY_REGRESSED',
          severity: 'medium',
          scope: 'asset',
          reason: 'severely_shortened',
          baseline_count: bAssetBoundaries.length,
          candidate_count: cAssetBoundaries.length,
          baseline_chars: bAssetChars,
          candidate_chars: cAssetChars,
          shrink_pct: Number(shrinkPct.toFixed(1)),
          message: `Asset-level boundaries shrank by ${shrinkPct.toFixed(1)}% (${bAssetChars} -> ${cAssetChars} chars).`,
        });
      }
    }
  }

  // 4. Catalog budget exceedance / significant bloat (`catalog_budget_regressed`)
  const newlyExceededBudget = bBudget.exceeds === false && cBudget.exceeds === true;
  const worsenedOverBudget = cBudget.exceeds === true && (
    cBudget.utf8_bytes > bBudget.utf8_bytes || cBudget.weighted_units > bBudget.weighted_units
  );
  const significantBloat = !newlyExceededBudget
    && !worsenedOverBudget
    && bBudget.utf8_bytes > 0
    && cBudget.utf8_bytes > Math.floor(contractTargetBudgetBytes * 0.75)
    && cBudget.utf8_bytes >= Math.ceil(bBudget.utf8_bytes * 1.3)
    && (cBudget.utf8_bytes - bBudget.utf8_bytes) >= 1024;
  if (newlyExceededBudget || worsenedOverBudget || significantBloat) {
    const reason = newlyExceededBudget
      ? 'exceeded_catalog_budget'
      : (worsenedOverBudget ? 'worsened_over_catalog_budget' : 'significant_catalog_bloat');
    regressions.push({
      kind: 'catalog_budget_regressed',
      code: 'KDNA_DIFF_REGRESSION_CATALOG_BUDGET_REGRESSED',
      severity: (newlyExceededBudget || worsenedOverBudget) ? 'high' : 'medium',
      reason,
      language_profile: cBudget.language_profile,
      baseline_catalog_bytes: bBudget.utf8_bytes,
      candidate_catalog_bytes: cBudget.utf8_bytes,
      delta_bytes: cBudget.utf8_bytes - bBudget.utf8_bytes,
      byte_threshold: cBudget.byte_threshold,
      contract_target_budget_bytes: contractTargetBudgetBytes,
      baseline_weighted_units: bBudget.weighted_units,
      candidate_weighted_units: cBudget.weighted_units,
      unit_threshold: cBudget.unit_threshold,
      message: `Catalog size regressed (${bBudget.utf8_bytes} -> ${cBudget.utf8_bytes} B; budget ${cBudget.byte_threshold} B / contract target ${contractTargetBudgetBytes} B).`,
    });
  }

  // 5. Closure fan-out worsening (`closure_fanout_worsened`)
  if (cClosureFanout > bClosureFanout && (cClosureFanout >= 3 || (cClosure?.status && cClosure.status !== 'clean'))) {
    regressions.push({
      kind: 'closure_fanout_worsened',
      code: 'KDNA_DIFF_REGRESSION_CLOSURE_FANOUT_WORSENED',
      severity: cClosure?.status === 'error' ? 'high' : 'medium',
      baseline_max_closure_fanout: bClosureFanout,
      candidate_max_closure_fanout: cClosureFanout,
      delta: cClosureFanout - bClosureFanout,
      candidate_closure_status: cClosure?.status ?? 'unknown',
      candidate_max_catalog_ratio: cClosure?.max_catalog_ratio ?? null,
      message: `Max closure fan-out worsened from ${bClosureFanout} to ${cClosureFanout} judgments (status: ${cClosure?.status ?? 'unknown'}).`,
    });
  }

  // 6. Cross-asset UID mismatch (`asset_uid_mismatch`)
  if (reviewDiff.asset_uid_match === false) {
    regressions.push({
      kind: 'asset_uid_mismatch',
      code: 'KDNA_DIFF_REGRESSION_ASSET_UID_MISMATCH',
      severity: 'high',
      baseline_asset_uid: B.asset_uid,
      candidate_asset_uid: C.asset_uid,
      baseline_asset_id: B.asset_id,
      candidate_asset_id: C.asset_id,
      message: `Cross-asset identity mismatch: baseline (${B.asset_uid ?? B.asset_id ?? '?'}) vs candidate (${C.asset_uid ?? C.asset_id ?? '?'}).`,
    });
  }

  const severityCounts = { high: 0, medium: 0, low: 0 };
  for (const reg of regressions) {
    if (Object.hasOwn(severityCounts, reg.severity)) severityCounts[reg.severity] += 1;
  }

  const bEdgeCounts = countRelationshipsByKind(B.relationships);
  const cEdgeCounts = countRelationshipsByKind(C.relationships);
  const failOnRegression = options.failOnRegression === true;
  const failed = failOnRegression && regressions.length > 0;

  return {
    format: DIFF_REGRESSION_AUDIT_FORMAT,
    status: failed ? 'failed' : (regressions.length > 0 ? 'regressions_detected' : 'clean'),
    ...(failed ? { code: 'KDNA_DIFF_REGRESSION_DETECTED' } : {}),
    baseline: reviewDiff.baseline,
    candidate: reviewDiff.candidate,
    asset_uid_match: reviewDiff.asset_uid_match,
    summary: {
      baseline_judgments: B.judgments.length,
      candidate_judgments: C.judgments.length,
      judgment_delta: C.judgments.length - B.judgments.length,
      baseline_conflict_brakes: bEdgeCounts.conflict,
      candidate_conflict_brakes: cEdgeCounts.conflict,
      conflict_brake_delta: cEdgeCounts.conflict - bEdgeCounts.conflict,
      baseline_catalog_bytes: bBudget.utf8_bytes,
      candidate_catalog_bytes: cBudget.utf8_bytes,
      catalog_bytes_delta: cBudget.utf8_bytes - bBudget.utf8_bytes,
      catalog_budget_bytes_threshold: cBudget.byte_threshold,
      catalog_contract_target_bytes: contractTargetBudgetBytes,
      max_closure_fanout_baseline: bClosureFanout,
      max_closure_fanout_candidate: cClosureFanout,
      closure_fanout_delta: cClosureFanout - bClosureFanout,
      regression_count: regressions.length,
      severity_counts: severityCounts,
    },
    regressions,
    metrics_delta: reviewDiff.metrics_delta,
    changes: reviewDiff.changes,
    human_approval_required: true,
    action_authorized: false,
  };
}

module.exports = {
  diffViews,
  compactDiffResult,
  renderDiffHuman,
  diffStructuralParity,
  renderStructuralParityHuman,
  STRUCTURAL_PARITY_FORMAT,
  DIFF_REGRESSION_AUDIT_FORMAT,
  REVIEW_STAGE_A_FORMAT,
  REVIEW_DIFF_FORMAT,
  normalizeReviewTarget,
  buildReviewStageA,
  diffReviewTargets,
  auditDiffRegressions,
  canonicalJson,
};
