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

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isValidPathString, validateExplicitFilePath, parseJsonBytes } = require('./authored-input.js');
const {
  canonicalJson,
  normalizedRelations,
  extractTopicTokens,
  intersectSets,
  jaccard,
  classifyStance,
  hasOpposingConceptPair,
} = require('./lint-core.js');

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const ROLE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_LOCK_BYTES = 1024 * 1024;
const MAX_LOCK_LAYERS = 16;
// Unified 16 MiB single-file `.kdna` ceiling (`RL-01`).
const MAX_ASSET_BYTES = 16 * 1024 * 1024;
const LOCK_SCHEMA_1_0 = 'kdna.lock/1.0.0';
const LOCK_SCHEMA_1_1 = 'kdna.lock/1.1.0';
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;
const LOCK_DIGEST_RE = /^sha256:[0-9a-f]{64}$/i;
const LOCK_RAW_HEX_RE = /^[0-9a-f]{64}$/i;

function hasTraversalSegment(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > 4096 || CONTROL_CHAR_RE.test(rawPath)) {
    return true;
  }
  return rawPath.split(/[\\/]/u).includes('..');
}

function normalizeLockDigest(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (LOCK_DIGEST_RE.test(trimmed)) return trimmed.toLowerCase();
  if (LOCK_RAW_HEX_RE.test(trimmed)) return 'sha256:' + trimmed.toLowerCase();
  return null;
}

function readRegularFileNoFollow(filePath, maxBytes, deps = {}) {
  const fsMod = deps.fs ?? fs;
  let stat;
  try {
    stat = fsMod.lstatSync(filePath);
  } catch (err) {
    return { ok: false, reason: err?.code === 'ENOENT' ? 'missing_file' : 'unreadable_path', errCode: err?.code ?? null };
  }
  if (stat.isSymbolicLink()) return { ok: false, reason: 'symlink_refused' };
  if (stat.isDirectory()) return { ok: false, reason: 'directory_refused' };
  if (!stat.isFile()) return { ok: false, reason: 'not_regular_file' };
  if (stat.size > maxBytes) return { ok: false, reason: 'file_too_large' };
  const flags = fsMod.constants.O_RDONLY | (fsMod.constants.O_NONBLOCK || 0) | (fsMod.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fsMod.openSync(filePath, flags);
    const opened = fsMod.fstatSync(fd);
    if (!opened.isFile()) {
      return { ok: false, reason: 'not_regular_file' };
    }
    if (opened.size > maxBytes) {
      return { ok: false, reason: 'file_too_large' };
    }
    if ((stat.ino !== 0 && opened.ino !== 0 && (opened.dev !== stat.dev || opened.ino !== stat.ino)) || opened.size !== stat.size) {
      return { ok: false, reason: 'file_changed_during_read' };
    }
    // Bounded chunked read: never read more than maxBytes + 1 even if the file grows after fstat().
    const parts = [];
    let total = 0;
    for (;;) {
      const remaining = maxBytes + 1 - total;
      const chunkSize = Math.min(65536, remaining);
      const chunk = Buffer.allocUnsafe(chunkSize);
      const n = fsMod.readSync(fd, chunk, 0, chunkSize, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) return { ok: false, reason: 'file_too_large' };
      parts.push(chunk.subarray(0, n));
    }
    if (total !== opened.size) {
      return { ok: false, reason: 'file_changed_during_read' };
    }
    const bytes = Buffer.concat(parts, total);
    return {
      ok: true,
      bytes,
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (err) {
    if (err?.code === 'ELOOP') return { ok: false, reason: 'symlink_refused' };
    return { ok: false, reason: 'unreadable_path', errCode: err?.code ?? null };
  } finally {
    if (fd !== undefined) {
      try { fsMod.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function deriveRoleForLock10(item, idx, usedRoles) {
  const candidates = [];
  if (typeof item.asset_id === 'string' && item.asset_id.trim()) {
    const bare = item.asset_id.trim().replace(/^asset:/, '');
    const cleaned = bare.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[^a-zA-Z0-9]+/, '').slice(0, 60);
    if (cleaned) candidates.push(cleaned);
  }
  const rawFile = item.file ?? item.path ?? item.asset;
  if (typeof rawFile === 'string' && rawFile.trim()) {
    const base = path.basename(rawFile.trim(), '.kdna').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[^a-zA-Z0-9]+/, '').slice(0, 60);
    if (base) candidates.push(base);
  }
  candidates.push(`layer-${idx + 1}`);
  for (const cand of candidates) {
    if (ROLE_RE.test(cand) && !usedRoles.has(cand)) return cand;
  }
  let suffix = idx + 1;
  while (usedRoles.has(`layer-${suffix}`)) suffix += 1;
  return `layer-${suffix}`;
}

function loadResolveLockFile(lockPath, { cwd = process.cwd(), strict = false } = {}) {
  const fail = (code, message, extra = {}) => ({
    ok: false,
    code,
    message,
    lock_file: lockPath,
    ...extra,
  });

  if (!isValidPathString(lockPath) || CONTROL_CHAR_RE.test(lockPath) || lockPath.length > 4096) {
    return fail('KDNA_LOCK_INVALID', 'Lock file path must be a valid non-empty path without control characters.');
  }
  const resolvedLockPath = path.resolve(cwd, lockPath);
  const lockRead = readRegularFileNoFollow(resolvedLockPath, MAX_LOCK_BYTES);
  if (!lockRead.ok) {
    if (lockRead.reason === 'symlink_refused' || lockRead.reason === 'file_changed_during_read') {
      return fail('KDNA_LOCK_SYMLINK_REFUSED', `Refusing symlink or changed lock file: ${lockPath}`, { reason: lockRead.reason });
    }
    if (lockRead.reason === 'file_too_large') {
      return fail('KDNA_LOCK_TOO_LARGE', `Lock file exceeds ${MAX_LOCK_BYTES} bytes (1 MiB).`, { reason: lockRead.reason });
    }
    if (lockRead.reason === 'missing_file') {
      return fail('KDNA_LOCK_INVALID', `Lock file not found: ${lockPath}`, { reason: 'missing_file' });
    }
    return fail('KDNA_LOCK_INVALID', `Cannot read lock file (${lockRead.reason}): ${lockPath}`, { reason: lockRead.reason });
  }

  let parsed;
  try {
    parsed = parseJsonBytes(lockRead.bytes);
  } catch {
    return fail('KDNA_LOCK_INVALID', 'Lock file must contain valid UTF-8 JSON without duplicate keys.', { reason: 'invalid_json' });
  }
  if (!isObj(parsed)) {
    return fail('KDNA_LOCK_INVALID', 'Lock file root must be a JSON object.', { reason: 'not_an_object' });
  }

  const hasSchema = Object.hasOwn(parsed, 'schema');
  const schema = hasSchema ? parsed.schema : LOCK_SCHEMA_1_0;
  if (schema !== LOCK_SCHEMA_1_0 && schema !== LOCK_SCHEMA_1_1) {
    return fail('KDNA_LOCK_INVALID_SCHEMA', `Unsupported kdna.lock schema: ${JSON.stringify(parsed.schema)} (expected "${LOCK_SCHEMA_1_0}" or "${LOCK_SCHEMA_1_1}").`, { reason: 'unsupported_schema' });
  }

  const hasLayers = Object.hasOwn(parsed, 'layers');
  const hasAssets = Object.hasOwn(parsed, 'assets');
  const hasFlatFile = Object.hasOwn(parsed, 'file') || Object.hasOwn(parsed, 'path') || Object.hasOwn(parsed, 'asset');
  const hasEvidenceBinding = Object.hasOwn(parsed, 'evidence_binding');

  if (schema === LOCK_SCHEMA_1_0) {
    if (hasLayers || hasEvidenceBinding) {
      return fail('KDNA_LOCK_INVALID_SCHEMA', `kdna.lock/1.0.0 does not allow "layers" or "evidence_binding"; declare "schema": "${LOCK_SCHEMA_1_1}" to enable layered resolution or evidence binding.`, { reason: 'lock_1_0_forbids_1_1_fields' });
    }
    if (hasAssets && hasFlatFile) {
      return fail('KDNA_LOCK_INVALID_SCHEMA', 'kdna.lock cannot mix top-level file/path/asset with assets[].', { reason: 'mixed_flat_and_assets' });
    }
  } else {
    // kdna.lock/1.1.0
    if (hasLayers && hasAssets) {
      return fail('KDNA_LOCK_INVALID_SCHEMA', 'kdna.lock/1.1.0 cannot declare both "layers" and "assets"; choose one single source of truth.', { reason: 'mixed_layers_and_assets' });
    }
    if (hasFlatFile) {
      return fail('KDNA_LOCK_INVALID_SCHEMA', 'kdna.lock/1.1.0 requires either "layers[]" or "assets[]" instead of top-level flat file fields.', { reason: 'flat_file_not_allowed_in_1_1' });
    }
  }

  if (Object.hasOwn(parsed, 'proposal_dir') && parsed.proposal_dir !== null) {
    if (typeof parsed.proposal_dir !== 'string' || parsed.proposal_dir.trim() === '') {
      return fail('KDNA_LOCK_INVALID', 'kdna.lock proposal_dir must be a non-empty string when provided.', { reason: 'invalid_proposal_dir' });
    }
    if (hasTraversalSegment(parsed.proposal_dir)) {
      return fail('KDNA_LOCK_PATH_TRAVERSAL', 'kdna.lock proposal_dir contains an invalid path or ".." traversal segment.', { reason: 'path_traversal' });
    }
  }

  if (hasEvidenceBinding && parsed.evidence_binding !== null) {
    const eb = parsed.evidence_binding;
    if (!isObj(eb)) {
      return fail('KDNA_LOCK_INVALID', 'kdna.lock evidence_binding must be an object.', { reason: 'invalid_evidence_binding' });
    }
    const allowedEb = new Set(['require_git_head_sha', 'receipt_dir', 'max_receipt_age_sec']);
    for (const k of Object.keys(eb)) {
      if (!allowedEb.has(k)) {
        return fail('KDNA_LOCK_INVALID', `Unknown evidence_binding field "${k}".`, { reason: 'unknown_evidence_binding_field' });
      }
    }
    if (eb.require_git_head_sha !== undefined && typeof eb.require_git_head_sha !== 'boolean') {
      return fail('KDNA_LOCK_INVALID', 'evidence_binding.require_git_head_sha must be a boolean.', { reason: 'invalid_evidence_binding' });
    }
    if (eb.receipt_dir !== undefined) {
      if (typeof eb.receipt_dir !== 'string' || eb.receipt_dir.trim() === '') {
        return fail('KDNA_LOCK_INVALID', 'evidence_binding.receipt_dir must be a non-empty string.', { reason: 'invalid_evidence_binding' });
      }
      if (hasTraversalSegment(eb.receipt_dir)) {
        return fail('KDNA_LOCK_PATH_TRAVERSAL', 'evidence_binding.receipt_dir contains a ".." traversal segment or control character.', { reason: 'path_traversal' });
      }
    }
    if (eb.max_receipt_age_sec !== undefined && (!Number.isInteger(eb.max_receipt_age_sec) || eb.max_receipt_age_sec <= 0)) {
      return fail('KDNA_LOCK_INVALID', 'evidence_binding.max_receipt_age_sec must be a positive integer.', { reason: 'invalid_evidence_binding' });
    }
  }

  const lockDir = path.dirname(resolvedLockPath);
  const usingLayers = hasLayers;
  const rawList = usingLayers
    ? parsed.layers
    : (hasAssets ? parsed.assets : (hasFlatFile ? [parsed] : []));

  if (!Array.isArray(rawList)) {
    return fail('KDNA_LOCK_INVALID', `kdna.lock "${usingLayers ? 'layers' : 'assets'}" must be an array.`, { reason: 'entries_not_array' });
  }
  if (rawList.length === 0) {
    return fail('KDNA_LOCK_EMPTY', 'kdna.lock declares no locked layers or assets.', { reason: 'empty_lock' });
  }
  if (rawList.length > MAX_LOCK_LAYERS) {
    return fail('KDNA_LOCK_TOO_MANY_ASSETS', `kdna.lock declares ${rawList.length} entries (maximum ${MAX_LOCK_LAYERS}).`, { reason: 'too_many_entries' });
  }

  const seenRoles = new Set();
  const layers = [];
  const lockHardFloors = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!isObj(item)) {
      return fail('KDNA_LOCK_INVALID', `kdna.lock entry [${i}] must be an object.`, { reason: 'entry_not_object', index: i });
    }
    let role;
    let hardFloor = false;
    if (usingLayers) {
      if (typeof item.role !== 'string' || !ROLE_RE.test(item.role.trim())) {
        return fail('KDNA_LOCK_INVALID', `kdna.lock layers[${i}].role must match ${ROLE_RE} (1..64 chars).`, { reason: 'invalid_layer_role', index: i });
      }
      role = item.role.trim();
      if (seenRoles.has(role)) {
        return fail('KDNA_LOCK_DUPLICATE_ROLE', `Duplicate layer role "${role}" in kdna.lock layers[].`, { reason: 'duplicate_role', role, index: i });
      }
      if (item.hard_floor !== undefined && typeof item.hard_floor !== 'boolean') {
        return fail('KDNA_LOCK_INVALID', `kdna.lock layers[${i}].hard_floor must be a boolean when provided.`, { reason: 'invalid_hard_floor', role, index: i });
      }
      hardFloor = item.hard_floor === true;
    } else {
      role = deriveRoleForLock10(item, i, seenRoles);
    }
    seenRoles.add(role);
    if (hardFloor) lockHardFloors.push(role);

    const rawFile = usingLayers ? item.file : (item.file ?? item.path ?? item.asset);
    if (typeof rawFile !== 'string' || rawFile.trim() === '') {
      return fail('KDNA_LOCK_INVALID', `kdna.lock entry "${role}" is missing a non-empty file path.`, { reason: 'missing_file_path', role, index: i });
    }
    const trimmedFile = rawFile.trim();
    if (hasTraversalSegment(trimmedFile)) {
      return fail('KDNA_LOCK_PATH_TRAVERSAL', `kdna.lock entry "${role}" file "${trimmedFile}" contains a ".." traversal segment, control character, or exceeds 4096 chars.`, { reason: 'path_traversal', role, file: trimmedFile });
    }

    const declaredDigestRaw = item.artifact_digest ?? (!usingLayers ? item.sha256 : null) ?? null;
    let declaredDigest = null;
    if (declaredDigestRaw !== null) {
      declaredDigest = normalizeLockDigest(declaredDigestRaw);
      if (!declaredDigest) {
        return fail('KDNA_LOCK_INVALID_DIGEST', `kdna.lock entry "${role}" declares an invalid SHA-256 artifact_digest.`, { reason: 'invalid_digest', role, file: trimmedFile });
      }
    } else if (strict) {
      return fail('KDNA_LOCK_MISSING_DIGEST', `kdna.lock entry "${role}" (${trimmedFile}) omits artifact_digest, which is required under --strict.`, { reason: 'missing_digest', role, file: trimmedFile });
    }

    const declaredIrDigestRaw = item.ir_digest ?? null;
    let declaredIrDigest = null;
    if (declaredIrDigestRaw !== null) {
      declaredIrDigest = normalizeLockDigest(declaredIrDigestRaw);
      if (!declaredIrDigest) {
        return fail('KDNA_LOCK_INVALID_DIGEST', `kdna.lock entry "${role}" declares an invalid SHA-256 ir_digest.`, { reason: 'invalid_ir_digest', role, file: trimmedFile });
      }
    }

    const resolvedFile = path.isAbsolute(trimmedFile)
      ? path.normalize(trimmedFile)
      : path.resolve(lockDir, trimmedFile);

    const fileRead = readRegularFileNoFollow(resolvedFile, MAX_ASSET_BYTES);
    if (!fileRead.ok) {
      if (fileRead.reason === 'symlink_refused' || fileRead.reason === 'file_changed_during_read') {
        return fail('KDNA_LOCK_SYMLINK_REFUSED', `Refusing symlink or changed layer file for "${role}": ${trimmedFile}`, { reason: fileRead.reason, role, file: trimmedFile });
      }
      if (fileRead.reason === 'file_too_large') {
        return fail('KDNA_LOCK_TOO_LARGE', `Layer file for "${role}" exceeds 16 MiB limit: ${trimmedFile}`, { reason: fileRead.reason, role, file: trimmedFile });
      }
      return fail('KDNA_LOCK_INVALID', `Layer file for "${role}" could not be read (${fileRead.reason}): ${trimmedFile}`, { reason: fileRead.reason, role, file: trimmedFile });
    }

    if (declaredDigest && fileRead.digest !== declaredDigest) {
      return fail('KDNA_LOCK_DIGEST_MISMATCH', `Layer "${role}" (${trimmedFile}) SHA-256 mismatch: expected ${declaredDigest}, observed ${fileRead.digest}.`, {
        reason: 'digest_mismatch',
        role,
        file: trimmedFile,
        expected_digest: declaredDigest,
        observed_digest: fileRead.digest,
      });
    }

    layers.push({
      role,
      file: trimmedFile,
      normalizedFile: resolvedFile,
      hard_floor: hardFloor,
      declared_asset_id: typeof item.asset_id === 'string' && item.asset_id.trim() ? item.asset_id.trim() : null,
      declared_asset_version: typeof item.asset_version === 'string' && item.asset_version.trim() ? item.asset_version.trim() : null,
      declared_digest: declaredDigest,
      declared_ir_digest: declaredIrDigest,
      observed_digest: fileRead.digest,
    });
  }

  return {
    ok: true,
    lock_file: lockPath,
    resolved_lock_path: resolvedLockPath,
    lock_digest: lockRead.digest,
    schema,
    layers,
    hard_floors: lockHardFloors,
  };
}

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

const HEURISTIC_TENSION_NOTE = 'Natural-language topic/stance tension checks are advisory lexical heuristics and do not guarantee semantic conflict completeness across paraphrases or languages. Opposing-stance heuristic hits involving a --hard-floor layer are reported as HARD_FLOOR_ADVISORY and never block resolution; only explicit same-ID overrides, conflict/qualify edges, and superseded_by against a hard-floor judgment fail closed.';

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
  MAX_LOCK_BYTES,
  MAX_LOCK_LAYERS,
  MAX_ASSET_BYTES,
  LOCK_SCHEMA_1_0,
  LOCK_SCHEMA_1_1,
  hasTraversalSegment,
  readRegularFileNoFollow,
  parseLayerSpec,
  validateLayerPaths,
  loadResolveLockFile,
  extractLayerData,
  diffNormalizedJudgment,
  detectTopicStanceTension,
  classifyStance,
  resolveLayers,
};
