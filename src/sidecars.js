'use strict';
/*
 * Pure-JS, zero-Node-fs T_gen Host Delta Attribution (`kdna.attribution/1.0.0`)
 * and RFC-0023 Track A External Revision Proposal (`kdna.proposal/1.0.0`)
 * validation and deterministic compilation sidecar engine.
 *
 * Exported publicly as `@aikdna/kdna-cli/sidecars` and safe to bundle for
 * browser / WebKit / worker targets with zero `node:*` built-in imports.
 */

const ATTRIBUTION_SCHEMA = 'kdna.attribution/1.0.0';
const PROPOSAL_SCHEMA = 'kdna.proposal/1.0.0';
const READ_RECEIPT_SCHEMA = 'kdna.read.receipt/1.0.0';

const READ_RECEIPT_MODES = Object.freeze([
  'catalog',
  'overview',
  'exact_selection',
  'whole_asset',
  'expand',
  'multi_catalog',
  'multi_overview',
  'multi_selection',
]);
const READ_RECEIPT_MODE_SET = new Set(READ_RECEIPT_MODES);

const CLAIM_BASES = Object.freeze(['model_self_reported', 'user_confirmed']);
const CLAIM_BASIS_SET = new Set(CLAIM_BASES);

const DISPOSITIONS = Object.freeze([
  'no_op',
  'override',
  'brake',
  'overridden_by_live_fact',
  'gap',
]);
const DISPOSITION_SET = new Set(DISPOSITIONS);

const PROPOSAL_OPS = Object.freeze(['add', 'update', 'withdraw', 'remove']);
const PROPOSAL_OP_SET = new Set(PROPOSAL_OPS);

const MAX_ID_LENGTH = 256;
const MAX_VERSION_LENGTH = 128;
const MAX_TEXT_LENGTH = 4000;
const MAX_PROPOSAL_OPERATIONS = 32;

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyText = v => typeof v === 'string' && v.trim().length > 0;

function sidecarDiag(field, code, message, hint) {
  return {
    field,
    code,
    message,
    ...(hint ? { hint } : {}),
  };
}

function checkBoundedString(diags, field, value, { required = false, maxLen = MAX_TEXT_LENGTH, allowEmpty = false } = {}) {
  if (value === undefined) {
    if (required) {
      diags.push(sidecarDiag(field, 'missing_field', `${field} is required.`));
    }
    return false;
  }
  if (typeof value !== 'string') {
    diags.push(sidecarDiag(field, 'invalid_type', `${field} must be a string.`));
    return false;
  }
  if (!allowEmpty && value.trim().length === 0) {
    diags.push(sidecarDiag(field, required ? 'missing_field' : 'invalid_value', `${field} must be a non-empty string.`));
    return false;
  }
  if (value.length > maxLen) {
    diags.push(sidecarDiag(field, 'field_too_long', `${field} exceeds maximum length of ${maxLen} characters (${value.length}).`));
    return false;
  }
  return true;
}

function checkClosedKeys(diags, basePath, obj, allowedSet, specialForbidden = null, { skipNormalizedKeys = null } = {}) {
  for (const key of Object.keys(obj)) {
    const cleanKey = stripProposalControlChars(key);
    const lowerKey = cleanKey.toLowerCase();
    const fieldPath = basePath ? `${basePath}.${cleanKey}` : cleanKey;
    if (skipNormalizedKeys && skipNormalizedKeys.has(lowerKey)) {
      continue;
    }
    if (specialForbidden && Object.hasOwn(specialForbidden, lowerKey)) {
      const rule = specialForbidden[lowerKey];
      diags.push(sidecarDiag(fieldPath, rule.code, rule.message, rule.hint));
      continue;
    }
    if (!allowedSet.has(key)) {
      diags.push(sidecarDiag(
        fieldPath,
        'unknown_field',
        `Unknown field "${fieldPath}" in closed schema.`,
        `Allowed fields: ${[...allowedSet].join(', ')}.`,
      ));
    }
  }
}

function normalizeAssetId(rawId) {
  if (!isNonEmptyText(rawId)) return '';
  const trimmed = rawId.trim();
  return trimmed.startsWith('asset:') ? trimmed : `asset:${trimmed}`;
}

function slugFromId(rawId) {
  const lowered = String(rawId ?? '').trim().toLowerCase();
  let out = '';
  let prevDash = false;
  for (let i = 0; i < lowered.length; i += 1) {
    const c = lowered.charCodeAt(i);
    const alnum = (c >= 97 && c <= 122) || (c >= 48 && c <= 57);
    if (alnum) {
      out += lowered[i];
      prevDash = false;
    } else if (!prevDash && out.length > 0) {
      out += '-';
      prevDash = true;
    }
  }
  if (out.endsWith('-')) out = out.slice(0, -1);
  return out.slice(0, 48) || 'item';
}

function bumpPatchSemver(versionText) {
  const parts = String(versionText ?? '').trim().split('.');
  if (parts.length === 3 && parts.every(p => /^\d+$/.test(p))) {
    const major = Number(parts[0]);
    const minor = Number(parts[1]);
    const patch = Number(parts[2]);
    if (Number.isSafeInteger(major) && Number.isSafeInteger(minor) && Number.isSafeInteger(patch + 1)) {
      return `${major}.${minor}.${patch + 1}`;
    }
  }
  return '0.1.1';
}

// ---- Extract Deterministic Facts from T_read Receipts -------------------------------

const ALLOWED_READ_RECEIPT_TOP_KEYS = new Set([
  'schema',
  'ts',
  'request_id',
  'snapshot_id',
  'snapshot_ids',
  'mode',
  'cache_stable',
  'catalog_digest',
  'assets',
]);

const ALLOWED_READ_RECEIPT_ASSET_KEYS = new Set([
  'asset_id',
  'asset_uid',
  'asset_version',
  'artifact_digest',
  'attested',
  'snapshot_id',
  'loaded_judgment_ids',
]);

const ALLOWED_ATTESTED_KEYS = new Set(['A', 'C', 'E']);

function validateReadReceipt(rec) {
  const diags = [];
  if (!isObj(rec)) {
    return {
      status: 'invalid',
      schema: READ_RECEIPT_SCHEMA,
      request_id: null,
      mode: null,
      cache_stable: null,
      asset_count: 0,
      diagnostics: [sidecarDiag('', 'invalid_type', 'Read receipt must be a JSON object.')],
    };
  }

  checkClosedKeys(diags, '', rec, ALLOWED_READ_RECEIPT_TOP_KEYS);

  if (rec.schema !== READ_RECEIPT_SCHEMA) {
    diags.push(sidecarDiag(
      'schema',
      'invalid_schema',
      `schema must equal "${READ_RECEIPT_SCHEMA}" (got ${JSON.stringify(rec.schema ?? null)}).`,
    ));
  }

  if (typeof rec.ts !== 'string' || !ISO_UTC_RE.test(rec.ts)) {
    diags.push(sidecarDiag('ts', 'invalid_timestamp', 'ts must be an ISO-8601 UTC timestamp ending in Z.'));
  }

  checkBoundedString(diags, 'request_id', rec.request_id, { required: true, maxLen: MAX_ID_LENGTH });

  if (rec.snapshot_id !== undefined && rec.snapshot_id !== null) {
    checkBoundedString(diags, 'snapshot_id', rec.snapshot_id, { required: false, maxLen: MAX_ID_LENGTH });
  }

  if (rec.snapshot_ids !== undefined) {
    if (!Array.isArray(rec.snapshot_ids)) {
      diags.push(sidecarDiag('snapshot_ids', 'invalid_type', 'snapshot_ids must be an array of strings or null.'));
    } else {
      rec.snapshot_ids.forEach((sid, idx) => {
        if (sid !== null) {
          checkBoundedString(diags, `snapshot_ids[${idx}]`, sid, { required: true, maxLen: MAX_ID_LENGTH });
        }
      });
    }
  }

  if (typeof rec.mode !== 'string' || !READ_RECEIPT_MODE_SET.has(rec.mode)) {
    diags.push(sidecarDiag(
      'mode',
      'invalid_mode',
      `mode must be one of: ${READ_RECEIPT_MODES.join(', ')}.`,
    ));
  }

  if (typeof rec.cache_stable !== 'boolean') {
    diags.push(sidecarDiag('cache_stable', 'invalid_type', 'cache_stable must be a boolean.'));
  }

  if (rec.catalog_digest !== undefined) {
    if (typeof rec.catalog_digest !== 'string' || !DIGEST_RE.test(rec.catalog_digest)) {
      diags.push(sidecarDiag('catalog_digest', 'invalid_digest', 'catalog_digest must match "sha256:<64-lowercase-hex>".'));
    }
  }

  if (!Array.isArray(rec.assets) || rec.assets.length === 0) {
    diags.push(sidecarDiag('assets', 'missing_field', 'assets must be a non-empty array of per-asset read receipt entries.'));
  } else {
    rec.assets.forEach((asset, idx) => {
      const ap = `assets[${idx}]`;
      if (!isObj(asset)) {
        diags.push(sidecarDiag(ap, 'invalid_type', `${ap} must be an object.`));
        return;
      }
      checkClosedKeys(diags, ap, asset, ALLOWED_READ_RECEIPT_ASSET_KEYS);
      checkBoundedString(diags, `${ap}.asset_id`, asset.asset_id, { required: true, maxLen: MAX_ID_LENGTH });
      checkBoundedString(diags, `${ap}.asset_uid`, asset.asset_uid, { required: false, maxLen: MAX_ID_LENGTH });
      checkBoundedString(diags, `${ap}.asset_version`, asset.asset_version, { required: true, maxLen: MAX_VERSION_LENGTH });
      if (typeof asset.artifact_digest !== 'string' || !DIGEST_RE.test(asset.artifact_digest)) {
        diags.push(sidecarDiag(`${ap}.artifact_digest`, 'invalid_digest', `${ap}.artifact_digest must match "sha256:<64-lowercase-hex>".`));
      }
      if (asset.attested !== undefined) {
        if (!isObj(asset.attested)) {
          diags.push(sidecarDiag(`${ap}.attested`, 'invalid_type', `${ap}.attested must be an object with A/C/E digests.`));
        } else {
          checkClosedKeys(diags, `${ap}.attested`, asset.attested, ALLOWED_ATTESTED_KEYS);
          for (const k of ['A', 'C', 'E']) {
            if (asset.attested[k] !== undefined && (typeof asset.attested[k] !== 'string' || !DIGEST_RE.test(asset.attested[k]))) {
              diags.push(sidecarDiag(`${ap}.attested.${k}`, 'invalid_digest', `${ap}.attested.${k} must match "sha256:<64-lowercase-hex>".`));
            }
          }
        }
      }
      if (asset.snapshot_id !== undefined && asset.snapshot_id !== null) {
        checkBoundedString(diags, `${ap}.snapshot_id`, asset.snapshot_id, { required: false, maxLen: MAX_ID_LENGTH });
      }
      if (!Array.isArray(asset.loaded_judgment_ids)) {
        diags.push(sidecarDiag(`${ap}.loaded_judgment_ids`, 'missing_field', `${ap}.loaded_judgment_ids must be an array of judgment id strings.`));
      } else {
        const seen = new Set();
        asset.loaded_judgment_ids.forEach((jid, jIdx) => {
          if (!checkBoundedString(diags, `${ap}.loaded_judgment_ids[${jIdx}]`, jid, { required: true, maxLen: MAX_ID_LENGTH })) return;
          if (seen.has(jid)) {
            diags.push(sidecarDiag(`${ap}.loaded_judgment_ids[${jIdx}]`, 'duplicate_judgment_id', `Duplicate judgment id "${jid}" in ${ap}.loaded_judgment_ids.`));
          }
          seen.add(jid);
        });
      }
    });
  }

  return {
    status: diags.length === 0 ? 'valid' : 'invalid',
    schema: READ_RECEIPT_SCHEMA,
    request_id: typeof rec.request_id === 'string' ? rec.request_id : null,
    mode: typeof rec.mode === 'string' ? rec.mode : null,
    cache_stable: typeof rec.cache_stable === 'boolean' ? rec.cache_stable : null,
    asset_count: Array.isArray(rec.assets) ? rec.assets.length : 0,
    diagnostics: diags,
  };
}

function extractSingleReceiptFacts(rec, parentContext = null) {
  if (!isObj(rec)) return null;

  // Canonical out-of-band receipt (`kdna.read.receipt/1.0.0`)
  if (rec.schema === READ_RECEIPT_SCHEMA && Array.isArray(rec.assets)) {
    const mode = isNonEmptyText(rec.mode) ? rec.mode.trim() : 'body';
    const isMetadataOnly = mode === 'catalog'
      || mode === 'overview'
      || mode === 'multi_catalog'
      || mode === 'multi_overview';
    const requestId = isNonEmptyText(rec.request_id) ? rec.request_id.trim() : null;
    const topSnap = isNonEmptyText(rec.snapshot_id) ? rec.snapshot_id.trim() : null;
    const topSnaps = Array.isArray(rec.snapshot_ids) ? rec.snapshot_ids : null;
    const out = [];
    for (let idx = 0; idx < rec.assets.length; idx += 1) {
      const a = rec.assets[idx];
      if (!isObj(a)) continue;
      const assetId = isNonEmptyText(a.asset_id) ? a.asset_id.trim() : null;
      const assetVersion = isNonEmptyText(a.asset_version) ? a.asset_version.trim() : null;
      const artifactDigest = isNonEmptyText(a.artifact_digest)
        ? a.artifact_digest.trim()
        : (isNonEmptyText(a.attested?.A) ? a.attested.A.trim() : null);
      const snapId = isNonEmptyText(a.snapshot_id)
        ? a.snapshot_id.trim()
        : (topSnap ?? (topSnaps && isNonEmptyText(topSnaps[idx]) ? topSnaps[idx].trim() : null));
      const loadedSet = new Set();
      if (!isMetadataOnly && Array.isArray(a.loaded_judgment_ids)) {
        for (const id of a.loaded_judgment_ids) {
          if (isNonEmptyText(id)) loadedSet.add(id.trim());
        }
      }
      out.push({
        asset_id: assetId,
        asset_version: assetVersion,
        artifact_digest: artifactDigest,
        request_id: requestId,
        snapshot_id: snapId,
        mode,
        loaded_judgment_ids: [...loadedSet],
      });
    }
    return out;
  }

  // Multi-asset batch wrapper (`kdna.read.multi-catalog/1`, `kdna.read.multi-overview/1`, `kdna.read.multi-selection/1`)
  if (Array.isArray(rec.assets) && typeof rec.multi_asset === 'string') {
    const parentReq = isNonEmptyText(rec.request_id) ? rec.request_id.trim() : null;
    const parentSnaps = Array.isArray(rec.snapshot_ids) ? rec.snapshot_ids : null;
    return rec.assets
      .map((item, idx) => extractSingleReceiptFacts(item, {
        request_id: parentReq,
        snapshot_id: parentSnaps && isNonEmptyText(parentSnaps[idx]) ? parentSnaps[idx].trim() : null,
        multi_asset: rec.multi_asset,
      }))
      .filter(Boolean)
      .flat();
  }

  const env = isObj(rec.envelope) ? rec.envelope : null;
  const fp = isObj(rec.fingerprint) ? rec.fingerprint : null;
  const assetObj = isObj(rec.asset)
    ? rec.asset
    : (isObj(fp?.asset)
      ? fp.asset
      : (isObj(env?.asset)
        ? env.asset
        : (isObj(rec.orientation) ? rec.orientation : null)));

  const assetId = isNonEmptyText(assetObj?.asset_id)
    ? assetObj.asset_id.trim()
    : (isNonEmptyText(rec.asset_id) ? rec.asset_id.trim() : null);
  const assetVersion = isNonEmptyText(assetObj?.asset_version)
    ? assetObj.asset_version.trim()
    : (isNonEmptyText(assetObj?.version)
      ? assetObj.version.trim()
      : (isNonEmptyText(rec.asset_version) ? rec.asset_version.trim() : null));

  const artifactDigest = isNonEmptyText(rec.artifact_digest)
    ? rec.artifact_digest.trim()
    : (isNonEmptyText(rec.attested?.A)
      ? rec.attested.A.trim()
      : (isNonEmptyText(fp?.attested?.A)
        ? fp.attested.A.trim()
        : (isNonEmptyText(env?.digests?.A?.observed)
          ? env.digests.A.observed.trim()
          : (isNonEmptyText(rec.digests?.A?.observed) ? rec.digests.A.observed.trim() : null))));

  const requestId = isNonEmptyText(rec.request_id)
    ? rec.request_id.trim()
    : (isNonEmptyText(fp?.request_id)
      ? fp.request_id.trim()
      : (isNonEmptyText(env?.request_id)
        ? env.request_id.trim()
        : (isNonEmptyText(parentContext?.request_id) ? parentContext.request_id.trim() : null)));

  const snapshotId = isNonEmptyText(rec.snapshot_id)
    ? rec.snapshot_id.trim()
    : (isNonEmptyText(fp?.snapshot_id)
      ? fp.snapshot_id.trim()
      : (isNonEmptyText(env?.snapshot_id)
        ? env.snapshot_id.trim()
        : (isNonEmptyText(parentContext?.snapshot_id) ? parentContext.snapshot_id.trim() : null)));

  const viewContract = typeof rec.view_contract === 'string' ? rec.view_contract : '';
  const parentMulti = typeof parentContext?.multi_asset === 'string' ? parentContext.multi_asset : '';
  const status = typeof (rec.status ?? env?.status) === 'string' ? (rec.status ?? env.status) : '';
  const mode = typeof (rec.mode ?? env?.mode) === 'string'
    ? (rec.mode ?? env.mode)
    : (parentMulti === 'kdna.read.multi-selection/1'
      ? 'exact_selection'
      : (parentMulti === 'kdna.read.multi-overview/1' || viewContract.startsWith('kdna.read.overview/') || typeof rec.overview === 'string'
        ? 'overview'
        : (parentMulti === 'kdna.read.multi-catalog/1' || status === 'catalog_only'
          ? 'catalog'
          : 'body')));

  // Catalog and overview receipts NEVER load full judgment bodies!
  const isMetadataOnly = mode === 'catalog'
    || mode === 'overview'
    || status === 'catalog_only'
    || viewContract.startsWith('kdna.read.overview/')
    || typeof rec.overview === 'string'
    || (Array.isArray(rec.catalog) && !Array.isArray(rec.loaded_judgment_ids) && !Array.isArray(rec.judgments) && !isObj(rec.content) && !env);

  const loadedSet = new Set();
  if (!isMetadataOnly) {
    if (Array.isArray(rec.loaded_judgment_ids)) {
      for (const id of rec.loaded_judgment_ids) {
        if (isNonEmptyText(id)) loadedSet.add(id.trim());
      }
    } else {
      for (const list of [rec.selected_judgments, rec.judgments, rec.related_judgments]) {
        if (Array.isArray(list)) {
          for (const entry of list) {
            if (entry?.deferred === true) continue;
            const jid = entry?.id ?? entry?.judgment_id;
            if (isNonEmptyText(jid)) loadedSet.add(jid.trim());
          }
        }
      }
      if (isObj(rec.expanded_target) && rec.expanded_target.kind === 'judgment' && isNonEmptyText(rec.expanded_target.id)) {
        loadedSet.add(rec.expanded_target.id.trim());
      }
      const content = isObj(rec.content) ? rec.content : (isObj(env?.content) ? env.content : null);
      if (content) {
        for (const list of [content.selected, content.judgments, content.closure]) {
          if (!Array.isArray(list)) continue;
          for (const node of list) {
            if (node?.role && node.role !== 'judgment') continue;
            if (node?.deferred === true || node?.body_delivery === 'deferred') continue;
            const jid = node?.value?.id ?? node?.judgment_id ?? (node?.role === 'judgment' ? node?.id : null);
            if (isNonEmptyText(jid)) loadedSet.add(jid.trim());
          }
        }
      }
    }
  }

  return [{
    asset_id: assetId,
    asset_version: assetVersion,
    artifact_digest: artifactDigest,
    request_id: requestId,
    snapshot_id: snapshotId,
    mode,
    loaded_judgment_ids: [...loadedSet],
  }];
}

function extractReadReceiptFacts(receiptsInput) {
  if (!receiptsInput) return [];
  let rawList;
  if (typeof receiptsInput === 'string') {
    const trimmed = receiptsInput.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      rawList = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      rawList = [];
      for (const line of trimmed.split('\n')) {
        const cleanLine = line.trim();
        if (!cleanLine) continue;
        try {
          rawList.push(JSON.parse(cleanLine));
        } catch {
          return [];
        }
      }
    }
  } else {
    rawList = Array.isArray(receiptsInput) ? receiptsInput : [receiptsInput];
  }
  const out = [];
  for (const item of rawList) {
    const extracted = extractSingleReceiptFacts(item);
    if (Array.isArray(extracted)) out.push(...extracted);
  }
  return out;
}

// ---- Validate `kdna.attribution/1.0.0` Sidecar --------------------------------------

const ALLOWED_ATTRIBUTION_TOP_KEYS = new Set([
  'schema',
  'trace_id',
  'created_at',
  'claim_basis',
  'prior_intent',
  'bindings',
  'events',
  'action_authorized',
]);

const ALLOWED_BINDING_KEYS = new Set([
  'asset_id',
  'asset_uid',
  'asset_version',
  'artifact_digest',
  'request_id',
  'snapshot_id',
  'loaded_judgment_ids',
]);

const ALLOWED_EVENT_KEYS = new Set([
  'event_id',
  'disposition',
  'judgment_ids',
  'asset_id',
  'artifact_digest',
  'prior_intent',
  'delta_summary',
  'live_fact',
  'counterexample',
  'cited_source_ids',
]);

function validateAttributionTrace(trace, receipts = undefined) {
  const diags = [];
  if (!isObj(trace)) {
    return {
      status: 'invalid',
      schema: ATTRIBUTION_SCHEMA,
      diagnostics: [sidecarDiag('', 'invalid_type', 'Attribution sidecar must be a JSON object.')],
    };
  }

  checkClosedKeys(diags, '', trace, ALLOWED_ATTRIBUTION_TOP_KEYS);

  if (trace.schema !== ATTRIBUTION_SCHEMA) {
    diags.push(sidecarDiag(
      'schema',
      'invalid_schema',
      `schema must equal "${ATTRIBUTION_SCHEMA}" (got ${JSON.stringify(trace.schema ?? null)}).`,
    ));
  }

  checkBoundedString(diags, 'trace_id', trace.trace_id, { required: true, maxLen: MAX_ID_LENGTH });

  if (typeof trace.claim_basis !== 'string' || !CLAIM_BASIS_SET.has(trace.claim_basis)) {
    diags.push(sidecarDiag(
      'claim_basis',
      'invalid_claim_basis',
      `claim_basis must be one of: ${CLAIM_BASES.join(', ')}.`,
    ));
  }

  if (trace.created_at !== undefined) {
    if (typeof trace.created_at !== 'string' || !ISO_UTC_RE.test(trace.created_at)) {
      diags.push(sidecarDiag('created_at', 'invalid_timestamp', 'created_at must be an ISO-8601 UTC timestamp ending in Z.'));
    }
  }

  checkBoundedString(diags, 'prior_intent', trace.prior_intent, { required: false, maxLen: MAX_TEXT_LENGTH });

  if (trace.action_authorized !== undefined && trace.action_authorized !== false) {
    diags.push(sidecarDiag('action_authorized', 'invalid_action_authorized', 'action_authorized must be false when present.'));
  }

  const validBindings = [];
  const bindingPairKeys = new Set();

  if (!Array.isArray(trace.bindings)) {
    diags.push(sidecarDiag('bindings', 'missing_field', 'bindings must be an array of per-asset read bindings.'));
  } else {
    trace.bindings.forEach((b, bIdx) => {
      const bp = `bindings[${bIdx}]`;
      if (!isObj(b)) {
        diags.push(sidecarDiag(bp, 'invalid_type', `${bp} must be an object.`));
        return;
      }
      checkClosedKeys(diags, bp, b, ALLOWED_BINDING_KEYS);
      const okAssetId = checkBoundedString(diags, `${bp}.asset_id`, b.asset_id, { required: true, maxLen: MAX_ID_LENGTH });
      checkBoundedString(diags, `${bp}.asset_uid`, b.asset_uid, { required: false, maxLen: MAX_ID_LENGTH });
      const okVer = checkBoundedString(diags, `${bp}.asset_version`, b.asset_version, { required: true, maxLen: MAX_VERSION_LENGTH });
      checkBoundedString(diags, `${bp}.request_id`, b.request_id, { required: false, maxLen: MAX_ID_LENGTH });
      checkBoundedString(diags, `${bp}.snapshot_id`, b.snapshot_id, { required: false, maxLen: MAX_ID_LENGTH });

      let okDigest = false;
      if (typeof b.artifact_digest !== 'string' || !DIGEST_RE.test(b.artifact_digest)) {
        diags.push(sidecarDiag(`${bp}.artifact_digest`, 'invalid_digest', `${bp}.artifact_digest must match "sha256:<64-lowercase-hex>".`));
      } else {
        okDigest = true;
      }

      const loadedSet = new Set();
      if (!Array.isArray(b.loaded_judgment_ids)) {
        diags.push(sidecarDiag(`${bp}.loaded_judgment_ids`, 'missing_field', `${bp}.loaded_judgment_ids must be an array of judgment id strings.`));
      } else {
        b.loaded_judgment_ids.forEach((jid, jIdx) => {
          if (!checkBoundedString(diags, `${bp}.loaded_judgment_ids[${jIdx}]`, jid, { required: true, maxLen: MAX_ID_LENGTH })) return;
          if (loadedSet.has(jid)) {
            diags.push(sidecarDiag(`${bp}.loaded_judgment_ids[${jIdx}]`, 'duplicate_judgment_id', `Duplicate judgment id "${jid}" in ${bp}.loaded_judgment_ids.`));
          }
          loadedSet.add(jid);
        });
      }

      if (okAssetId && okDigest) {
        const pairKey = `${normalizeAssetId(b.asset_id)}\u0000${b.artifact_digest}`;
        if (bindingPairKeys.has(pairKey)) {
          diags.push(sidecarDiag(
            bp,
            'duplicate_asset_binding',
            `Duplicate binding for (${b.asset_id}, ${b.artifact_digest}); merge loaded_judgment_ids into a single binding entry.`,
          ));
        } else {
          bindingPairKeys.add(pairKey);
        }
      }

      if (okAssetId && okVer && okDigest) {
        validBindings.push({
          index: bIdx,
          asset_id: b.asset_id,
          normalized_asset_id: normalizeAssetId(b.asset_id),
          asset_uid: isNonEmptyText(b.asset_uid) ? b.asset_uid : undefined,
          asset_version: b.asset_version,
          artifact_digest: b.artifact_digest,
          request_id: isNonEmptyText(b.request_id) ? b.request_id : undefined,
          snapshot_id: isNonEmptyText(b.snapshot_id) ? b.snapshot_id : undefined,
          loaded_judgment_ids: [...loadedSet],
          loaded_set: loadedSet,
        });
      }
    });
  }

  // Optional T_read receipt cross-verification
  const hasReceipts = receipts !== undefined && receipts !== null && (!Array.isArray(receipts) || receipts.length > 0);
  if (hasReceipts) {
    const facts = extractReadReceiptFacts(receipts);
    if (facts.length === 0) {
      diags.push(sidecarDiag('receipts', 'invalid_receipt', 'Supplied T_read receipt input could not be parsed as a KDNA read envelope or projection.'));
    } else {
      // Index receipts by artifact_digest (and fallback by normalized asset_id when receipt lacks digest)
      const byDigest = new Map();
      const byAssetOnly = new Map();
      for (const f of facts) {
        const normAid = f.asset_id ? normalizeAssetId(f.asset_id) : null;
        if (f.artifact_digest) {
          const prev = byDigest.get(f.artifact_digest) ?? {
            normalized_asset_id: normAid,
            asset_versions: new Set(),
            loaded_set: new Set(),
          };
          if (normAid && !prev.normalized_asset_id) prev.normalized_asset_id = normAid;
          if (f.asset_version) prev.asset_versions.add(f.asset_version);
          for (const jid of f.loaded_judgment_ids) prev.loaded_set.add(jid);
          byDigest.set(f.artifact_digest, prev);
        }
        if (normAid) {
          const prevA = byAssetOnly.get(normAid) ?? {
            digests: new Set(),
            asset_versions: new Set(),
            loaded_set: new Set(),
          };
          if (f.artifact_digest) prevA.digests.add(f.artifact_digest);
          if (f.asset_version) prevA.asset_versions.add(f.asset_version);
          for (const jid of f.loaded_judgment_ids) prevA.loaded_set.add(jid);
          byAssetOnly.set(normAid, prevA);
        }
      }

      for (const b of validBindings) {
        const bp = `bindings[${b.index}]`;
        let matchedReceipt = byDigest.get(b.artifact_digest) ?? null;
        if (!matchedReceipt) {
          const candidateByAsset = byAssetOnly.get(b.normalized_asset_id);
          if (candidateByAsset && candidateByAsset.digests.size === 0) {
            matchedReceipt = candidateByAsset;
          }
        }
        if (!matchedReceipt) {
          diags.push(sidecarDiag(
            `${bp}.artifact_digest`,
            'receipt_binding_mismatch',
            `No supplied T_read receipt matches binding (${b.asset_id}, ${b.artifact_digest}).`,
          ));
          continue;
        }
        if (matchedReceipt.normalized_asset_id && matchedReceipt.normalized_asset_id !== b.normalized_asset_id) {
          diags.push(sidecarDiag(
            `${bp}.asset_id`,
            'receipt_binding_mismatch',
            `Binding asset_id "${b.asset_id}" disagrees with receipt asset_id "${matchedReceipt.normalized_asset_id}" for digest ${b.artifact_digest}.`,
          ));
        }
        if (matchedReceipt.asset_versions.size > 0 && !matchedReceipt.asset_versions.has(b.asset_version)) {
          diags.push(sidecarDiag(
            `${bp}.asset_version`,
            'receipt_binding_mismatch',
            `Binding asset_version "${b.asset_version}" disagrees with receipt version(s): ${[...matchedReceipt.asset_versions].join(', ')}.`,
          ));
        }
        const unloadedInReceipt = b.loaded_judgment_ids.filter(jid => !matchedReceipt.loaded_set.has(jid));
        if (unloadedInReceipt.length > 0) {
          diags.push(sidecarDiag(
            `${bp}.loaded_judgment_ids`,
            'receipt_loaded_ids_mismatch',
            `Binding claims loaded_judgment_ids not delivered as full/compact judgment bodies in T_read receipt(s): ${unloadedInReceipt.join(', ')}. Catalog-only or overview-only IDs cannot be claimed as loaded.`,
          ));
        }
      }
    }
  }

  const dispositionCounts = {
    no_op: 0,
    override: 0,
    brake: 0,
    overridden_by_live_fact: 0,
    gap: 0,
  };
  const resolvedEvents = [];

  if (!Array.isArray(trace.events)) {
    diags.push(sidecarDiag('events', 'missing_field', 'events must be an array of delta attribution events.'));
  } else {
    trace.events.forEach((ev, eIdx) => {
      const ep = `events[${eIdx}]`;
      if (!isObj(ev)) {
        diags.push(sidecarDiag(ep, 'invalid_type', `${ep} must be an object.`));
        return;
      }
      checkClosedKeys(diags, ep, ev, ALLOWED_EVENT_KEYS);
      checkBoundedString(diags, `${ep}.event_id`, ev.event_id, { required: false, maxLen: MAX_ID_LENGTH });
      checkBoundedString(diags, `${ep}.asset_id`, ev.asset_id, { required: false, maxLen: MAX_ID_LENGTH });
      if (ev.artifact_digest !== undefined && (typeof ev.artifact_digest !== 'string' || !DIGEST_RE.test(ev.artifact_digest))) {
        diags.push(sidecarDiag(`${ep}.artifact_digest`, 'invalid_digest', `${ep}.artifact_digest must match "sha256:<64-lowercase-hex>".`));
      }

      const disp = ev.disposition;
      const validDisp = typeof disp === 'string' && DISPOSITION_SET.has(disp);
      if (!validDisp) {
        diags.push(sidecarDiag(
          `${ep}.disposition`,
          'invalid_disposition',
          `${ep}.disposition must be one of: ${DISPOSITIONS.join(', ')}.`,
        ));
      } else {
        dispositionCounts[disp] += 1;
      }

      const jids = [];
      const seenJids = new Set();
      if (!Array.isArray(ev.judgment_ids)) {
        diags.push(sidecarDiag(`${ep}.judgment_ids`, 'missing_field', `${ep}.judgment_ids must be an array of judgment id strings.`));
      } else {
        if (validDisp && disp !== 'gap' && ev.judgment_ids.length === 0) {
          diags.push(sidecarDiag(
            `${ep}.judgment_ids`,
            'empty_judgment_ids',
            `${ep}.judgment_ids must list at least one loaded judgment id for disposition "${disp}".`,
          ));
        }
        ev.judgment_ids.forEach((jid, jIdx) => {
          if (!checkBoundedString(diags, `${ep}.judgment_ids[${jIdx}]`, jid, { required: true, maxLen: MAX_ID_LENGTH })) return;
          if (seenJids.has(jid)) {
            diags.push(sidecarDiag(`${ep}.judgment_ids[${jIdx}]`, 'duplicate_judgment_id', `Duplicate judgment id "${jid}" in ${ep}.judgment_ids.`));
          }
          seenJids.add(jid);
          jids.push(jid);
        });
      }

      checkBoundedString(diags, `${ep}.prior_intent`, ev.prior_intent, { required: false, maxLen: MAX_TEXT_LENGTH });
      checkBoundedString(diags, `${ep}.delta_summary`, ev.delta_summary, {
        required: validDisp && disp !== 'no_op',
        maxLen: MAX_TEXT_LENGTH,
      });
      checkBoundedString(diags, `${ep}.live_fact`, ev.live_fact, { required: false, maxLen: MAX_TEXT_LENGTH });
      checkBoundedString(diags, `${ep}.counterexample`, ev.counterexample, {
        required: validDisp && disp === 'gap',
        maxLen: MAX_TEXT_LENGTH,
      });

      if (ev.cited_source_ids !== undefined) {
        if (!Array.isArray(ev.cited_source_ids)) {
          diags.push(sidecarDiag(`${ep}.cited_source_ids`, 'invalid_type', `${ep}.cited_source_ids must be an array of source id strings.`));
        } else {
          ev.cited_source_ids.forEach((sid, sIdx) => {
            checkBoundedString(diags, `${ep}.cited_source_ids[${sIdx}]`, sid, { required: true, maxLen: MAX_ID_LENGTH });
          });
        }
      }

      // Resolve target binding & enforce cross-asset ambiguity + loaded_judgment_ids subset check
      let candidates = validBindings;
      if (isNonEmptyText(ev.artifact_digest)) {
        candidates = candidates.filter(b => b.artifact_digest === ev.artifact_digest);
      }
      if (isNonEmptyText(ev.asset_id)) {
        const wantNorm = normalizeAssetId(ev.asset_id);
        candidates = candidates.filter(b => b.normalized_asset_id === wantNorm);
      }

      let targetBinding = null;
      if (isNonEmptyText(ev.artifact_digest) || isNonEmptyText(ev.asset_id)) {
        if (candidates.length === 0) {
          diags.push(sidecarDiag(
            ep,
            'unknown_event_binding',
            `${ep} references (${ev.asset_id ?? '*'}, ${ev.artifact_digest ?? '*'}), which does not match any entry in bindings[].`,
          ));
        } else if (candidates.length > 1) {
          diags.push(sidecarDiag(
            `${ep}.artifact_digest`,
            'ambiguous_cross_asset_reference',
            `${ep} matches ${candidates.length} bindings sharing asset_id "${ev.asset_id}"; specify artifact_digest explicitly to disambiguate.`,
          ));
        } else {
          targetBinding = candidates[0];
        }
      } else if (validBindings.length === 0) {
        diags.push(sidecarDiag(ep, 'unknown_event_binding', `${ep} cannot be resolved because bindings[] is empty.`));
      } else if (validBindings.length === 1) {
        targetBinding = validBindings[0];
      } else {
        // Multiple bindings exist and event omitted both asset_id and artifact_digest:
        // check how many bindings contain ANY or ALL of jids.
        if (jids.length === 0) {
          diags.push(sidecarDiag(
            ep,
            'ambiguous_cross_asset_reference',
            `${ep} has empty judgment_ids across ${validBindings.length} bound assets; specify asset_id and artifact_digest.`,
          ));
        } else {
          const partialMatches = validBindings.filter(b => jids.some(jid => b.loaded_set.has(jid)));
          const fullMatches = validBindings.filter(b => jids.every(jid => b.loaded_set.has(jid)));
          if (fullMatches.length > 1 || (fullMatches.length === 0 && partialMatches.length > 1)) {
            diags.push(sidecarDiag(
              `${ep}.artifact_digest`,
              'ambiguous_cross_asset_reference',
              `${ep} cites judgment_ids (${jids.join(', ')}) present across multiple bound assets; specify artifact_digest to disambiguate.`,
            ));
          } else if (fullMatches.length === 1) {
            // Also verify no cited jid exists in ANOTHER binding at the same time!
            const collidingPeers = validBindings.filter(
              b => b !== fullMatches[0] && jids.some(jid => b.loaded_set.has(jid)),
            );
            if (collidingPeers.length > 0) {
              diags.push(sidecarDiag(
                `${ep}.artifact_digest`,
                'ambiguous_cross_asset_reference',
                `${ep} cites judgment_ids (${jids.join(', ')}) shared by multiple bound assets; specify artifact_digest explicitly.`,
              ));
            } else {
              targetBinding = fullMatches[0];
            }
          } else if (partialMatches.length === 1) {
            targetBinding = partialMatches[0];
          } else {
            diags.push(sidecarDiag(
              `${ep}.judgment_ids`,
              'unloaded_judgment_citation',
              `${ep} cites judgment_ids (${jids.join(', ')}) that were not loaded in any bound asset.`,
            ));
          }
        }
      }

      if (targetBinding) {
        const unloaded = jids.filter(jid => !targetBinding.loaded_set.has(jid));
        if (unloaded.length > 0) {
          diags.push(sidecarDiag(
            `${ep}.judgment_ids`,
            'unloaded_judgment_citation',
            `${ep} cites judgment_ids not present in binding (${targetBinding.asset_id}, ${targetBinding.artifact_digest}) loaded_judgment_ids: ${unloaded.join(', ')}.`,
            'Only cite judgment IDs whose bodies were delivered in loaded_judgment_ids (never unread catalog-only IDs).',
          ));
        } else if (validDisp) {
          resolvedEvents.push({
            index: eIdx,
            event_id: isNonEmptyText(ev.event_id) ? ev.event_id : `event:${eIdx + 1}`,
            disposition: disp,
            judgment_ids: jids,
            binding: targetBinding,
            prior_intent: isNonEmptyText(ev.prior_intent) ? ev.prior_intent : (isNonEmptyText(trace.prior_intent) ? trace.prior_intent : undefined),
            delta_summary: isNonEmptyText(ev.delta_summary) ? ev.delta_summary : undefined,
            live_fact: isNonEmptyText(ev.live_fact) ? ev.live_fact : undefined,
            counterexample: isNonEmptyText(ev.counterexample) ? ev.counterexample : undefined,
            cited_source_ids: Array.isArray(ev.cited_source_ids) ? [...ev.cited_source_ids] : undefined,
          });
        }
      }
    });
  }

  const actionableCount = dispositionCounts.overridden_by_live_fact + dispositionCounts.gap;
  return {
    status: diags.length === 0 ? 'valid' : 'invalid',
    schema: ATTRIBUTION_SCHEMA,
    trace_id: typeof trace.trace_id === 'string' ? trace.trace_id : null,
    claim_basis: typeof trace.claim_basis === 'string' ? trace.claim_basis : null,
    binding_count: Array.isArray(trace.bindings) ? trace.bindings.length : 0,
    event_count: Array.isArray(trace.events) ? trace.events.length : 0,
    actionable_event_count: actionableCount,
    disposition_counts: dispositionCounts,
    receipt_verified: Boolean(hasReceipts && diags.length === 0),
    diagnostics: diags,
    resolved_events: diags.length === 0 ? resolvedEvents : [],
  };
}

// ---- Validate `kdna.proposal/1.0.0` (`RFC-0023` Track A External Envelope) ----------

const FORBIDDEN_CONFIRMATION_RULE = Object.freeze({
  confirmation_record: Object.freeze({
    code: 'forbidden_confirmation_record',
    message: 'External kdna.proposal/1.0.0 envelopes must never carry confirmation_record (RFC-0023 Track A human confirmation sovereignty).',
    hint: 'Remove confirmation_record; only human review and explicit author adoption can promote a proposal.',
  }),
});

const ALLOWED_PROPOSAL_TOP_KEYS = new Set([
  'schema',
  'proposal_id',
  'created_at',
  'base_asset',
  'provenance',
  'auto_apply_allowed',
  'target_version',
  'summary',
  'rationale',
  'operations',
]);

const ALLOWED_BASE_ASSET_KEYS = new Set([
  'asset_id',
  'asset_uid',
  'asset_version',
  'artifact_digest',
]);

const ALLOWED_PROVENANCE_KEYS = new Set([
  'source_label',
  'trace_id',
  'event_ids',
  'generator',
]);

const ALLOWED_OPERATION_KEYS = new Set([
  'op',
  'id',
  'section',
  'judgment',
  'changes',
  'append_boundaries',
  'append_reasons',
  'statement',
  'reason',
  'superseded_by',
  'edge_disposition',
  'section_disposition',
  'value_order_disposition',
  'live_fact',
  'counterexample',
]);

const MAX_PROPOSAL_NESTING_DEPTH = 20;
const PROPOSAL_BANNED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'confirmation_record',
]);

// Unicode Bidi override/isolate/mark controls (U+202A..U+202E, U+2066..U+2069,
// U+200E, U+200F, U+061C), Unicode Tag characters (U+E0000..U+E007F), zero-width
// space / BOM (U+200B, U+FEFF), and ASCII C0/DEL/CR controls (preserving \n and \t).
const PROPOSAL_CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0D\x0E-\x1F\x7F\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;

function stripProposalControlChars(text) {
  if (typeof text !== 'string') return '';
  return text.replace(PROPOSAL_CONTROL_CHAR_RE, '');
}

function scanNestedForbiddenConfirmation(diags, basePath, obj, depth = 0) {
  if (obj === null || obj === undefined) return;
  if (depth > MAX_PROPOSAL_NESTING_DEPTH) {
    diags.push(sidecarDiag(
      basePath || '(root)',
      'nesting_depth_exceeded',
      `Proposal JSON nesting depth exceeds maximum of ${MAX_PROPOSAL_NESTING_DEPTH}.`,
    ));
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => {
      scanNestedForbiddenConfirmation(diags, `${basePath}[${idx}]`, item, depth + 1);
    });
    return;
  }
  if (!isObj(obj)) return;
  const seenNormalizedKeys = new Set();
  for (const [rawKey, v] of Object.entries(obj)) {
    const cleanKey = stripProposalControlChars(rawKey);
    const lowerKey = cleanKey.toLowerCase();
    const p = basePath ? `${basePath}.${cleanKey}` : cleanKey;
    if (lowerKey === 'confirmation_record') {
      diags.push(sidecarDiag(
        p,
        'forbidden_confirmation_record',
        FORBIDDEN_CONFIRMATION_RULE.confirmation_record.message,
        FORBIDDEN_CONFIRMATION_RULE.confirmation_record.hint,
      ));
    } else if (lowerKey === '__proto__' || lowerKey === 'constructor' || lowerKey === 'prototype') {
      diags.push(sidecarDiag(
        p,
        'forbidden_proto_key',
        `Prototype-pollution key "${cleanKey}" is forbidden in proposal envelopes.`,
      ));
    }
    if (seenNormalizedKeys.has(cleanKey)) {
      diags.push(sidecarDiag(
        p,
        'duplicate_normalized_key',
        `Duplicate normalized key "${cleanKey}" after stripping invisible Unicode Bidi/Tag characters is forbidden.`,
      ));
    } else {
      seenNormalizedKeys.add(cleanKey);
    }
    if (isObj(v) || Array.isArray(v)) {
      scanNestedForbiddenConfirmation(diags, p, v, depth + 1);
    }
  }
}

function scanAndSanitizeProposalControlChars(value) {
  const affectedFields = [];
  let strippedCount = 0;

  function walk(node, fieldPath, depth) {
    if (node === null || node === undefined) return node;
    if (depth > MAX_PROPOSAL_NESTING_DEPTH) {
      throw Object.assign(
        new Error(`Proposal JSON nesting depth exceeds maximum of ${MAX_PROPOSAL_NESTING_DEPTH}.`),
        { code: 'KDNA_PROPOSAL_DEPTH_EXCEEDED', field: fieldPath || '(root)' },
      );
    }
    if (typeof node === 'string') {
      const matches = node.match(PROPOSAL_CONTROL_CHAR_RE);
      if (matches && matches.length > 0) {
        strippedCount += matches.length;
        if (fieldPath && !affectedFields.includes(fieldPath)) {
          affectedFields.push(fieldPath);
        }
        return node.replace(PROPOSAL_CONTROL_CHAR_RE, '');
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${fieldPath}[${idx}]`, depth + 1));
    }
    if (isObj(node)) {
      const out = Object.create(null);
      const seenKeys = new Set();
      for (const [rawKey, rawVal] of Object.entries(node)) {
        const keyMatches = rawKey.match(PROPOSAL_CONTROL_CHAR_RE);
        let key = rawKey;
        if (keyMatches && keyMatches.length > 0) {
          strippedCount += keyMatches.length;
          key = rawKey.replace(PROPOSAL_CONTROL_CHAR_RE, '');
          const kp = fieldPath ? `${fieldPath}.${key}` : key;
          if (!affectedFields.includes(kp)) affectedFields.push(kp);
        }
        const childPath = fieldPath ? `${fieldPath}.${key}` : key;
        const lowerKey = key.toLowerCase();
        if (PROPOSAL_BANNED_KEYS.has(lowerKey)) {
          throw Object.assign(
            new Error(`Forbidden proposal key "${key}" at "${childPath}".`),
            {
              code: lowerKey === 'confirmation_record'
                ? 'KDNA_PROPOSAL_FORBIDDEN_CONFIRMATION'
                : 'KDNA_PROPOSAL_FORBIDDEN_KEY',
              field: childPath,
              key,
            },
          );
        }
        if (seenKeys.has(key)) {
          throw Object.assign(
            new Error(`Duplicate normalized proposal key "${key}" at "${childPath}" after stripping invisible Unicode Bidi/Tag characters.`),
            {
              code: 'KDNA_PROPOSAL_KEY_COLLISION',
              field: childPath,
              key,
            },
          );
        }
        seenKeys.add(key);
        Object.defineProperty(out, key, {
          value: walk(rawVal, childPath, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    return node;
  }

  const sanitized = walk(value, '', 0);
  return {
    sanitized,
    sanitized_control_chars: strippedCount > 0,
    stripped_count: strippedCount,
    affected_fields: affectedFields,
  };
}

const HIGH_RISK_BRAKE_FIELD_NAMES = new Set([
  'boundaries',
  'boundary',
  'exceptions',
  'exception',
  'misuse',
  'misuses',
  'conflict',
  'conflicts',
  'qualify',
  'qualifies',
  'calibration',
  'lifecycle',
  'relations',
  'relation',
  'relationships',
  'brakes',
  'brake',
  'conflict_edges',
  'qualify_edges',
  'append_boundaries',
  'edge_disposition',
  'value_order_disposition',
]);

function assessProposalHighRisk(proposal) {
  const reasons = [];
  let touchesBrakeField = false;
  const addReason = (code) => {
    if (!reasons.includes(code)) reasons.push(code);
  };

  function scanBrakeFields(node, depth = 0) {
    if (node === null || node === undefined) return;
    if (depth > MAX_PROPOSAL_NESTING_DEPTH) {
      addReason('nesting_depth_exceeded');
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) scanBrakeFields(item, depth + 1);
      return;
    }
    if (!isObj(node)) return;
    for (const [rawK, v] of Object.entries(node)) {
      const lower = stripProposalControlChars(rawK).toLowerCase();
      if (HIGH_RISK_BRAKE_FIELD_NAMES.has(lower)) {
        touchesBrakeField = true;
        addReason(`touches_brake_field:${lower}`);
      }
      if (lower === 'role' && typeof v === 'string' && stripProposalControlChars(v).trim().toLowerCase() === 'calibration') {
        touchesBrakeField = true;
        addReason('touches_brake_field:calibration');
      }
      if (lower === 'kind' && typeof v === 'string') {
        const lk = stripProposalControlChars(v).trim().toLowerCase();
        if (lk === 'conflict' || lk === 'qualify') {
          touchesBrakeField = true;
          addReason(`touches_brake_field:${lk}`);
        }
      }
      if (isObj(v) || Array.isArray(v)) scanBrakeFields(v, depth + 1);
    }
  }

  const ops = Array.isArray(proposal?.operations) ? proposal.operations : [];
  if (ops.length > 1) {
    addReason('multiple_operations');
  }
  for (const opObj of ops) {
    if (!isObj(opObj)) continue;
    if (opObj.op === 'remove') addReason('op_remove');
    if (opObj.op === 'withdraw') addReason('op_withdraw');
    if (Array.isArray(opObj.append_boundaries) && opObj.append_boundaries.length > 0) {
      touchesBrakeField = true;
      addReason('touches_brake_field:boundaries');
    }
    if (opObj.edge_disposition !== undefined) {
      touchesBrakeField = true;
      addReason('touches_brake_field:edge_disposition');
    }
    if (opObj.value_order_disposition !== undefined) {
      touchesBrakeField = true;
      addReason('touches_brake_field:value_order_disposition');
    }
    if (Array.isArray(opObj.append_reasons)) {
      for (const r of opObj.append_reasons) {
        if (isObj(r) && typeof r.role === 'string' && r.role.trim().toLowerCase() === 'calibration') {
          touchesBrakeField = true;
          addReason('touches_brake_field:calibration');
        }
      }
    }
    if (isObj(opObj.changes)) scanBrakeFields(opObj.changes, 0);
    if (isObj(opObj.judgment)) scanBrakeFields(opObj.judgment, 0);
  }

  const isHighRisk = reasons.length > 0;
  return {
    is_high_risk: isHighRisk,
    risk_level: isHighRisk ? 'high' : 'standard',
    touches_brake_field: touchesBrakeField,
    operation_count: ops.length,
    reasons,
  };
}

function formatDiffPreviewValue(val) {
  if (val === undefined) return null;
  if (val === null) return 'null';
  if (typeof val === 'string') return stripProposalControlChars(val);
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return stripProposalControlChars(JSON.stringify(val));
  } catch {
    return stripProposalControlChars(String(val));
  }
}

function buildProposalDraftDiffPreview(beforeDraft, afterDraft, proposal) {
  const beforeMap = new Map();
  for (const j of (Array.isArray(beforeDraft?.judgments) ? beforeDraft.judgments : [])) {
    if (isObj(j) && typeof j.id === 'string') beforeMap.set(j.id, j);
  }
  const afterMap = new Map();
  for (const j of (Array.isArray(afterDraft?.judgments) ? afterDraft.judgments : [])) {
    if (isObj(j) && typeof j.id === 'string') afterMap.set(j.id, j);
  }
  const ops = Array.isArray(proposal?.operations) ? proposal.operations : [];
  const entries = [];
  for (let i = 0; i < ops.length; i++) {
    const opObj = ops[i];
    if (!isObj(opObj)) continue;
    const targetId = stripProposalControlChars(opObj.op === 'add' ? (opObj.judgment?.id ?? '') : (opObj.id ?? ''));
    const beforeJ = beforeMap.get(targetId) ?? null;
    const afterJ = afterMap.get(targetId) ?? null;
    const fields = [];
    if (opObj.op === 'add' && isObj(afterJ)) {
      for (const k of Object.keys(afterJ).sort()) {
        fields.push({ field: stripProposalControlChars(k), kind: 'added', before: null, after: formatDiffPreviewValue(afterJ[k]) });
      }
    } else if (opObj.op === 'remove') {
      fields.push({
        field: 'judgment',
        kind: 'removed',
        before: beforeJ ? formatDiffPreviewValue(beforeJ.statement ?? beforeJ.focus ?? beforeJ) : null,
        after: null,
      });
    } else if (opObj.op === 'withdraw') {
      fields.push({
        field: 'lifecycle.status',
        kind: 'modified',
        before: formatDiffPreviewValue(beforeJ?.lifecycle?.status ?? 'active'),
        after: formatDiffPreviewValue(afterJ?.lifecycle?.status ?? 'withdrawn'),
      });
      if (opObj.reason || opObj.statement) {
        fields.push({
          field: 'reason',
          kind: 'added',
          before: null,
          after: formatDiffPreviewValue(opObj.reason ?? opObj.statement),
        });
      }
    } else if (opObj.op === 'update') {
      const touchedKeys = new Set();
      if (isObj(opObj.changes)) {
        for (const k of Object.keys(opObj.changes)) touchedKeys.add(k);
      }
      if (Array.isArray(opObj.append_boundaries) && opObj.append_boundaries.length > 0) touchedKeys.add('boundaries');
      if (Array.isArray(opObj.append_reasons) && opObj.append_reasons.length > 0) touchedKeys.add('reasons');
      for (const k of [...touchedKeys].sort()) {
        const bVal = beforeJ ? beforeJ[k] : undefined;
        const aVal = afterJ ? afterJ[k] : undefined;
        fields.push({
          field: stripProposalControlChars(k),
          kind: bVal === undefined ? 'added' : 'modified',
          before: formatDiffPreviewValue(bVal),
          after: formatDiffPreviewValue(aVal),
        });
      }
    }
    entries.push({
      index: i,
      op: stripProposalControlChars(opObj.op ?? ''),
      target_id: targetId,
      fields,
    });
  }
  return entries;
}

function validateOperationStringsLength(diags, basePath, value, depth = 0) {
  if (value === null || value === undefined) return;
  if (depth > MAX_PROPOSAL_NESTING_DEPTH) {
    diags.push(sidecarDiag(
      basePath || '(root)',
      'nesting_depth_exceeded',
      `Proposal operation nesting depth exceeds maximum of ${MAX_PROPOSAL_NESTING_DEPTH}.`,
    ));
    return;
  }
  if (typeof value === 'string') {
    if (value.length > MAX_TEXT_LENGTH) {
      diags.push(sidecarDiag(basePath, 'field_too_long', `${basePath} exceeds maximum length of ${MAX_TEXT_LENGTH} characters (${value.length}).`));
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => validateOperationStringsLength(diags, `${basePath}[${idx}]`, item, depth + 1));
    return;
  }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      validateOperationStringsLength(diags, `${basePath}.${k}`, v, depth + 1);
    }
  }
}

function validateProposalEnvelope(proposal) {
  const diags = [];
  if (!isObj(proposal)) {
    return {
      status: 'invalid',
      schema: PROPOSAL_SCHEMA,
      diagnostics: [sidecarDiag('', 'invalid_type', 'Proposal envelope must be a JSON object.')],
    };
  }

  // Whole-tree fail-closed security scan: depth > 20, case/Bidi/Tag-obfuscated
  // confirmation_record & prototype keys, and duplicate normalized keys.
  scanNestedForbiddenConfirmation(diags, '', proposal, 0);
  checkClosedKeys(diags, '', proposal, ALLOWED_PROPOSAL_TOP_KEYS, FORBIDDEN_CONFIRMATION_RULE, {
    skipNormalizedKeys: PROPOSAL_BANNED_KEYS,
  });

  if (proposal.schema !== PROPOSAL_SCHEMA) {
    diags.push(sidecarDiag(
      'schema',
      'invalid_schema',
      `schema must equal "${PROPOSAL_SCHEMA}" (got ${JSON.stringify(proposal.schema ?? null)}).`,
    ));
  }

  checkBoundedString(diags, 'proposal_id', proposal.proposal_id, { required: true, maxLen: MAX_ID_LENGTH });

  if (proposal.created_at !== undefined) {
    if (typeof proposal.created_at !== 'string' || !ISO_UTC_RE.test(proposal.created_at)) {
      diags.push(sidecarDiag('created_at', 'invalid_timestamp', 'created_at must be an ISO-8601 UTC timestamp ending in Z.'));
    }
  }

  if (!isObj(proposal.base_asset)) {
    diags.push(sidecarDiag('base_asset', 'missing_field', 'base_asset is required ({asset_id, asset_uid?, asset_version, artifact_digest}).'));
  } else {
    checkClosedKeys(diags, 'base_asset', proposal.base_asset, ALLOWED_BASE_ASSET_KEYS, FORBIDDEN_CONFIRMATION_RULE, {
      skipNormalizedKeys: PROPOSAL_BANNED_KEYS,
    });
    checkBoundedString(diags, 'base_asset.asset_id', proposal.base_asset.asset_id, { required: true, maxLen: MAX_ID_LENGTH });
    checkBoundedString(diags, 'base_asset.asset_uid', proposal.base_asset.asset_uid, { required: false, maxLen: MAX_ID_LENGTH });
    checkBoundedString(diags, 'base_asset.asset_version', proposal.base_asset.asset_version, { required: true, maxLen: MAX_VERSION_LENGTH });
    if (typeof proposal.base_asset.artifact_digest !== 'string' || !DIGEST_RE.test(proposal.base_asset.artifact_digest)) {
      diags.push(sidecarDiag('base_asset.artifact_digest', 'invalid_digest', 'base_asset.artifact_digest must match "sha256:<64-lowercase-hex>".'));
    }
  }

  if (!isObj(proposal.provenance)) {
    diags.push(sidecarDiag('provenance', 'missing_field', 'provenance is required ({source_label: "agent_suggested", ...}).'));
  } else {
    checkClosedKeys(diags, 'provenance', proposal.provenance, ALLOWED_PROVENANCE_KEYS, FORBIDDEN_CONFIRMATION_RULE, {
      skipNormalizedKeys: PROPOSAL_BANNED_KEYS,
    });
    if (proposal.provenance.source_label !== 'agent_suggested') {
      diags.push(sidecarDiag(
        'provenance.source_label',
        'invalid_proposal_source_label',
        `provenance.source_label must equal "agent_suggested" (got ${JSON.stringify(proposal.provenance.source_label ?? null)}). External proposals cannot self-assert "author_stated" or "agent_inferred".`,
      ));
    }
    checkBoundedString(diags, 'provenance.trace_id', proposal.provenance.trace_id, { required: false, maxLen: MAX_ID_LENGTH });
    checkBoundedString(diags, 'provenance.generator', proposal.provenance.generator, { required: false, maxLen: MAX_ID_LENGTH });
    if (proposal.provenance.event_ids !== undefined) {
      if (!Array.isArray(proposal.provenance.event_ids)) {
        diags.push(sidecarDiag('provenance.event_ids', 'invalid_type', 'provenance.event_ids must be an array of strings.'));
      } else {
        proposal.provenance.event_ids.forEach((eid, idx) => {
          checkBoundedString(diags, `provenance.event_ids[${idx}]`, eid, { required: true, maxLen: MAX_ID_LENGTH });
        });
      }
    }
  }

  if (proposal.auto_apply_allowed !== false) {
    diags.push(sidecarDiag(
      'auto_apply_allowed',
      'invalid_auto_apply_flag',
      'auto_apply_allowed must be strictly false; proposals require human diff review before draft-patch application.',
    ));
  }

  checkBoundedString(diags, 'target_version', proposal.target_version, { required: false, maxLen: MAX_VERSION_LENGTH });
  checkBoundedString(diags, 'summary', proposal.summary, { required: true, maxLen: MAX_TEXT_LENGTH });
  checkBoundedString(diags, 'rationale', proposal.rationale, { required: false, maxLen: MAX_TEXT_LENGTH });

  if (!Array.isArray(proposal.operations)) {
    diags.push(sidecarDiag('operations', 'missing_field', 'operations must be a non-empty array (1..32 operations).'));
  } else if (proposal.operations.length === 0) {
    diags.push(sidecarDiag('operations', 'empty_operations', 'operations must contain at least 1 operation.'));
  } else if (proposal.operations.length > MAX_PROPOSAL_OPERATIONS) {
    diags.push(sidecarDiag(
      'operations',
      'too_many_operations',
      `operations contains ${proposal.operations.length} items, exceeding maximum of ${MAX_PROPOSAL_OPERATIONS}.`,
    ));
  } else {
    proposal.operations.forEach((opObj, idx) => {
      const opPath = `operations[${idx}]`;
      if (!isObj(opObj)) {
        diags.push(sidecarDiag(opPath, 'invalid_type', `${opPath} must be an object.`));
        return;
      }
      checkClosedKeys(diags, opPath, opObj, ALLOWED_OPERATION_KEYS, FORBIDDEN_CONFIRMATION_RULE, {
        skipNormalizedKeys: PROPOSAL_BANNED_KEYS,
      });

      if (typeof opObj.op !== 'string' || !PROPOSAL_OP_SET.has(opObj.op)) {
        diags.push(sidecarDiag(`${opPath}.op`, 'invalid_operation', `${opPath}.op must be one of: ${PROPOSAL_OPS.join(', ')}.`));
      } else if (opObj.op === 'add') {
        if (!isObj(opObj.judgment) || !isNonEmptyText(opObj.judgment.id)) {
          diags.push(sidecarDiag(`${opPath}.judgment`, 'missing_field', `${opPath} ("add") requires a judgment object with a non-empty id.`));
        }
      } else {
        checkBoundedString(diags, `${opPath}.id`, opObj.id, { required: true, maxLen: MAX_ID_LENGTH });
        if (opObj.op === 'update') {
          const hasUpdatePayload = isObj(opObj.changes)
            || (Array.isArray(opObj.append_boundaries) && opObj.append_boundaries.length > 0)
            || (Array.isArray(opObj.append_reasons) && opObj.append_reasons.length > 0);
          if (!hasUpdatePayload) {
            diags.push(sidecarDiag(
              opPath,
              'missing_field',
              `${opPath} ("update") requires changes, append_boundaries, or append_reasons.`,
            ));
          }
        }
      }

      if (opObj.append_boundaries !== undefined) {
        if (!Array.isArray(opObj.append_boundaries) || opObj.append_boundaries.length === 0 || opObj.append_boundaries.some(x => !isNonEmptyText(x))) {
          diags.push(sidecarDiag(`${opPath}.append_boundaries`, 'invalid_value', `${opPath}.append_boundaries must be a non-empty array of non-empty strings.`));
        }
      }
      if (opObj.append_reasons !== undefined) {
        if (!Array.isArray(opObj.append_reasons) || opObj.append_reasons.length === 0 || opObj.append_reasons.some(x => !(isNonEmptyText(x) || (isObj(x) && isNonEmptyText(x.statement))))) {
          diags.push(sidecarDiag(`${opPath}.append_reasons`, 'invalid_value', `${opPath}.append_reasons must be a non-empty array of strings or {statement, role?} objects.`));
        }
      }

      validateOperationStringsLength(diags, opPath, opObj);
    });
  }

  return {
    status: diags.length === 0 ? 'valid' : 'invalid',
    schema: PROPOSAL_SCHEMA,
    proposal_id: typeof proposal.proposal_id === 'string' ? proposal.proposal_id : null,
    base_asset: isObj(proposal.base_asset)
      ? {
          asset_id: proposal.base_asset.asset_id ?? null,
          ...(isNonEmptyText(proposal.base_asset.asset_uid) ? { asset_uid: proposal.base_asset.asset_uid } : {}),
          asset_version: proposal.base_asset.asset_version ?? null,
          artifact_digest: proposal.base_asset.artifact_digest ?? null,
        }
      : null,
    operation_count: Array.isArray(proposal.operations) ? proposal.operations.length : 0,
    diagnostics: diags,
  };
}

// ---- Deterministic Compiler: `kdna.attribution/1.0.0` -> `kdna.proposal/1.0.0` ------

function truncateText(str, max = 3800) {
  const s = String(str ?? '').trim();
  return s.length <= max ? s : s.slice(0, max - 3) + '...';
}

function compileProposalsFromAttribution(trace, options = {}) {
  const checked = validateAttributionTrace(trace, options.receipts);
  if (checked.status !== 'valid') {
    return {
      status: 'rejected',
      code: 'KDNA_ATTRIBUTION_INVALID',
      diagnostics: checked.diagnostics,
      proposals: [],
    };
  }

  const actionable = checked.resolved_events.filter(
    ev => ev.disposition === 'overridden_by_live_fact' || ev.disposition === 'gap',
  );
  if (actionable.length === 0) {
    return {
      status: 'ready',
      trace_id: checked.trace_id,
      proposal_count: 0,
      proposals: [],
    };
  }

  // Group actionable events by target binding `(asset_id, artifact_digest)`
  const byBinding = new Map();
  for (const ev of actionable) {
    const key = `${ev.binding.normalized_asset_id}\u0000${ev.binding.artifact_digest}`;
    if (!byBinding.has(key)) byBinding.set(key, { binding: ev.binding, events: [] });
    byBinding.get(key).events.push(ev);
  }

  const createdAt = isNonEmptyText(options.createdAt)
    ? options.createdAt
    : (isNonEmptyText(trace.created_at) ? trace.created_at : new Date().toISOString().replace(/\.\d+Z$/, 'Z'));
  const generator = isNonEmptyText(options.generator) ? options.generator.trim().slice(0, MAX_ID_LENGTH) : '@aikdna/kdna-cli/sidecars';

  const proposals = [];
  for (const { binding, events } of byBinding.values()) {
    // Chunk into slices of at most MAX_PROPOSAL_OPERATIONS (32)
    const ops = [];
    const eventIds = [];
    const summaryParts = [];
    const rationaleParts = [];

    events.forEach((ev, idx) => {
      eventIds.push(ev.event_id);
      const summaryLine = ev.delta_summary ?? ev.counterexample ?? ev.live_fact ?? `Observed ${ev.disposition} during task execution.`;
      summaryParts.push(`[${ev.disposition}] ${summaryLine}`);
      if (ev.live_fact) rationaleParts.push(`Live fact (${ev.event_id}): ${ev.live_fact}`);
      if (ev.counterexample) rationaleParts.push(`Counterexample (${ev.event_id}): ${ev.counterexample}`);

      if (ev.judgment_ids.length > 0) {
        const targetJid = ev.judgment_ids[0];
        const boundaryNote = ev.disposition === 'overridden_by_live_fact'
          ? truncateText(`Live-fact boundary (${ev.event_id}): ${ev.live_fact ?? summaryLine}`)
          : truncateText(`Uncovered gap boundary (${ev.event_id}): ${ev.counterexample ?? summaryLine}`);
        const reasonStmt = ev.disposition === 'overridden_by_live_fact'
          ? truncateText(`Proposed qualification from live-fact override: ${summaryLine}`)
          : truncateText(`Proposed qualification from uncovered counterexample: ${ev.counterexample} (${summaryLine})`);

        ops.push({
          op: 'update',
          id: targetJid,
          append_boundaries: [boundaryNote],
          append_reasons: [{ statement: reasonStmt, role: 'qualification' }],
          ...(ev.live_fact ? { live_fact: truncateText(ev.live_fact) } : {}),
          ...(ev.counterexample ? { counterexample: truncateText(ev.counterexample) } : {}),
        });
      } else {
        // Pure uncovered gap with zero existing judgment cited -> add candidate judgment
        const newJid = `judgment:gap-${slugFromId(trace.trace_id)}-${idx + 1}`;
        const gapCounter = truncateText(ev.counterexample ?? summaryLine, 1200);
        const gapSummary = truncateText(summaryLine, 1200);
        ops.push({
          op: 'add',
          judgment: {
            id: newJid,
            focus: truncateText(`How should the asset handle uncovered case: ${gapSummary}`, 160),
            applies_when: gapCounter,
            statement: gapSummary,
            reasons: [truncateText(`Observed gap counterexample during trace ${trace.trace_id}: ${gapCounter}`, 1500)],
            boundaries: [truncateText(`Candidate scope awaiting author review for trace ${trace.trace_id}.`, 800)],
            method: {
              term: 'observation',
              summary: gapCounter,
            },
          },
          ...(ev.counterexample ? { counterexample: truncateText(ev.counterexample) } : {}),
        });
      }
    });

    for (let chunkStart = 0; chunkStart < ops.length; chunkStart += MAX_PROPOSAL_OPERATIONS) {
      const chunkOps = ops.slice(chunkStart, chunkStart + MAX_PROPOSAL_OPERATIONS);
      const chunkEvents = eventIds.slice(chunkStart, chunkStart + MAX_PROPOSAL_OPERATIONS);
      const chunkIdx = Math.floor(chunkStart / MAX_PROPOSAL_OPERATIONS) + 1;
      const suffix = ops.length > MAX_PROPOSAL_OPERATIONS ? `-${chunkIdx}` : '';
      const propId = `proposal:${slugFromId(trace.trace_id)}:${slugFromId(binding.asset_id)}${suffix}`;

      const proposal = {
        schema: PROPOSAL_SCHEMA,
        proposal_id: propId,
        created_at: createdAt,
        base_asset: {
          asset_id: binding.asset_id,
          ...(binding.asset_uid ? { asset_uid: binding.asset_uid } : {}),
          asset_version: binding.asset_version,
          artifact_digest: binding.artifact_digest,
        },
        provenance: {
          source_label: 'agent_suggested',
          trace_id: trace.trace_id,
          event_ids: chunkEvents,
          generator,
        },
        auto_apply_allowed: false,
        target_version: isNonEmptyText(options.targetVersion)
          ? options.targetVersion.trim()
          : bumpPatchSemver(binding.asset_version),
        summary: truncateText(summaryParts.join(' | '), 3800),
        ...(rationaleParts.length > 0 ? { rationale: truncateText(rationaleParts.join(' | '), 3800) } : {}),
        operations: chunkOps,
      };

      const v = validateProposalEnvelope(proposal);
      if (v.status !== 'valid') {
        return {
          status: 'rejected',
          code: 'KDNA_PROPOSAL_COMPILE_INVALID',
          diagnostics: v.diagnostics,
          proposals: [],
        };
      }
      proposals.push(proposal);
    }
  }

  return {
    status: 'ready',
    trace_id: checked.trace_id,
    proposal_count: proposals.length,
    proposals,
  };
}

module.exports = {
  ATTRIBUTION_SCHEMA,
  PROPOSAL_SCHEMA,
  READ_RECEIPT_SCHEMA,
  READ_RECEIPT_MODES,
  CLAIM_BASES,
  DISPOSITIONS,
  PROPOSAL_OPS,
  MAX_PROPOSAL_OPERATIONS,
  MAX_TEXT_LENGTH,
  normalizeAssetId,
  bumpPatchSemver,
  validateReadReceipt,
  extractReadReceiptFacts,
  validateAttributionTrace,
  validateProposalEnvelope,
  compileProposalsFromAttribution,
  PROPOSAL_CONTROL_CHAR_RE,
  stripProposalControlChars,
  scanAndSanitizeProposalControlChars,
  assessProposalHighRisk,
  buildProposalDraftDiffPreview,
};
