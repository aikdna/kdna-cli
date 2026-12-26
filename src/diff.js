'use strict';
// Pure "Reading" capability: structural diff of two admitted whole-asset views
// (the objects returned by inspectWholeSectionSnapshot) and a plain-text renderer.
// No I/O, no ANSI colour, deterministic ordering (code-point order of ids).

const { wrap: wrapHuman, extractReadingSections } = require('./human.js');
const FORMAT = 'kdna.diff/1';
const STRUCTURAL_PARITY_FORMAT = 'kdna.diff.structural-parity/1';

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

module.exports = {
  diffViews,
  compactDiffResult,
  renderDiffHuman,
  diffStructuralParity,
  renderStructuralParityHuman,
  STRUCTURAL_PARITY_FORMAT,
  canonicalJson,
};
