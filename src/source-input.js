'use strict';
const zlib = require('node:zlib');
const { parseJsonBytes, readBoundedFile } = require('./authored-input.js');
const EDIT_LIMIT = 20 * 1024 * 1024;
const invalid = diagnostic => {
  const err = new Error('KDNA_SOURCE_EDITS_INVALID');
  if (diagnostic) err.diagnostic = diagnostic;
  throw err;
};
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// This is an editing transport, not a Source request or a replacement archive.
// Original resources are reopened and retained by the native Source producer.
async function readSourceEdits(file, assertActive = () => {}) {
  let edits;
  try {
    const bytes = await readBoundedFile(file, EDIT_LIMIT, 'KDNA_SOURCE_EDITS_INVALID', assertActive);
    assertActive();
    edits = parseJsonBytes(bytes);
  } catch {
    assertActive();
    invalid();
  }
  if (!record(edits)) invalid();
  if (edits.status === 'source_opened' && record(edits.edits)) {
    edits = edits.edits;
  }
  if (Object.keys(edits).length !== 2
    || !Object.hasOwn(edits, 'manifest') || !Object.hasOwn(edits, 'payload')
    || !record(edits.manifest) || !record(edits.payload)) invalid();
  return edits;
}

// Container-level helpers that let `source-pack` revise a released public asset
// whose container carries an unsigned `checksums.json` manifest.
//
// `checksums.json` pins the byte length and digest of every runtime entry. A
// revision necessarily rewrites `kdna.json` and the section packs, so the old
// manifest can never match the revised entries. When no signature covers the
// container, the checksums carry no authorship claim: they are a derived
// integrity index, and the honest revision is to drop the stale index, pack the
// edits, then derive a fresh index from the new entries with Core's own
// producer. A signed container is never rewritten here; its checksums are part
// of what the signature attests, so the caller must fail closed.
//
// Only Stored ZIP containers (the 0.6.0 container form) are handled. Entries
// are copied verbatim, so the stripped container is byte-identical to the same
// container written without `checksums.json`.

const CHECKSUMS_ENTRY = 'checksums.json';
const SIGNATURE_ENTRY = 'signature.kdsig';
const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
// Core 0.38.0 security-parity limits (`section-container.js`) + unified 16 MiB single-file ceiling:
//   - Physical container file ceiling: 16 MiB
//   - Single ZIP entry uncompressed ceiling: 16 MiB
//   - Cumulative uncompressed bytes ceiling across all entries: 24 MiB
//   - Max ZIP entry count: 128
//   - Max DEFLATE inflation ratio: 100
const MAX_CONTAINER_BYTES = 16 * 1024 * 1024;
const MAX_INFLATE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 24 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 128;
const MAX_DEFLATE_RATIO = 100;

function asBuffer(bytes) {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function findEocd(buf) {
  if (buf.length < 22) return -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG && i + 22 + buf.readUInt16LE(i + 20) === buf.length) return i;
  }
  return -1;
}

function hasZipSignature(buf) {
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b
    && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x01 || buf[2] === 0x07)) {
    return true;
  }
  return findEocd(buf) >= 0;
}

function looksLikeJsonDraft(buf) {
  let i = 0;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) i = 3;
  while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x09 || buf[i] === 0x0a || buf[i] === 0x0d)) i += 1;
  return i < buf.length && buf[i] === 0x7b;
}

function decodeEntryData(method, raw, usize) {
  if (!Buffer.isBuffer(raw) && !(raw instanceof Uint8Array)) return null;
  if (!Number.isSafeInteger(usize) || usize < 0 || usize > MAX_INFLATE_BYTES) return null;
  const rawBuf = asBuffer(raw);
  if (method === 0) {
    return rawBuf.length === usize ? rawBuf : null;
  }
  if (method === 8) {
    const csize = rawBuf.length;
    if (csize === 0) return null;
    if (usize / csize > MAX_DEFLATE_RATIO) return null;
    const cap = Math.min(Math.max(1, usize), MAX_INFLATE_BYTES);
    try {
      const res = zlib.inflateRawSync(rawBuf, { maxOutputLength: cap, info: true });
      const inflated = res && res.buffer ? asBuffer(res.buffer) : null;
      if (!inflated || inflated.length !== usize) return null;
      if (res.engine && Number.isSafeInteger(res.engine.bytesWritten) && res.engine.bytesWritten !== csize) return null;
      if (inflated.length / csize > MAX_DEFLATE_RATIO) return null;
      return inflated;
    } catch {
      return null;
    }
  }
  return null;
}

// Strict ZIP pre-scanner enforcing Core 0.38.0 limits BEFORE decompressing any entry:
//   - Physical size <= 16 MiB
//   - Entry count in [1, 128]
//   - Single entry uncompressed <= 16 MiB
//   - Cumulative uncompressed across all entries <= 24 MiB
//   - DEFLATE ratio <= 100 (header pre-check AND actual inflated verification with bounded maxOutputLength)
//   - Duplicate entry names rejected fail-closed
function inspectZipContainer(bytes, { decodeAll = false, validateDeflate = false } = {}) {
  const fail = (reason, extra = {}) => ({
    ok: false,
    code: reason === 'container_exceeds_limit' ? 'KDNA_CONTAINER_TOO_LARGE' : 'KDNA_CONTAINER_INVALID',
    reason,
    ...extra,
  });
  if (!(bytes instanceof Uint8Array) || bytes.length < 22) {
    return fail('not_a_zip_container');
  }
  const buf = asBuffer(bytes);
  if (buf.length > MAX_CONTAINER_BYTES) {
    return fail('container_exceeds_limit', { limit_bytes: MAX_CONTAINER_BYTES, actual_bytes: buf.length });
  }
  const eocd = findEocd(buf);
  if (eocd < 0) return fail('missing_eocd');
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) {
    return fail('multidisk_unsupported');
  }
  const count = buf.readUInt16LE(eocd + 10);
  if (count === 0 || count !== buf.readUInt16LE(eocd + 8) || count === 0xffff) {
    return fail('invalid_entry_count');
  }
  if (count > MAX_ZIP_ENTRIES) {
    return fail('too_many_entries', { limit: MAX_ZIP_ENTRIES, actual: count });
  }
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || cdOffset + cdSize !== eocd) {
    return fail('invalid_central_directory');
  }
  const comment = buf.subarray(eocd + 22, eocd + 22 + buf.readUInt16LE(eocd + 20));
  const entries = [];
  const seenNames = new Set();
  const duplicates = new Set();
  let totalUncompressed = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CENTRAL_SIG) return fail('corrupt_central_header');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const centralEnd = p + 46 + nlen + xlen + clen;
    if (centralEnd > eocd) return fail('truncated_central_header');
    if ((method !== 0 && method !== 8) || (flags & 0x0008) !== 0 || csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) {
      return fail('unsupported_zip_feature');
    }
    if (usize > MAX_INFLATE_BYTES) {
      return fail('entry_uncompressed_exceeds_limit', { limit_bytes: MAX_INFLATE_BYTES, actual_bytes: usize });
    }
    if (method === 0 && csize !== usize) return fail('stored_size_mismatch');
    if (method === 8 && (csize === 0 || usize / csize > MAX_DEFLATE_RATIO)) {
      return fail('deflate_ratio_exceeded', { limit: MAX_DEFLATE_RATIO });
    }
    totalUncompressed += usize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      return fail('total_uncompressed_exceeds_limit', { limit_bytes: MAX_TOTAL_UNCOMPRESSED_BYTES, actual_bytes: totalUncompressed });
    }
    if (local + 30 > cdOffset || buf.readUInt32LE(local) !== LOCAL_SIG) return fail('corrupt_local_header');
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const localEnd = dataStart + csize;
    if (localEnd > cdOffset) return fail('truncated_local_data');
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    if (seenNames.has(name)) {
      duplicates.add(name);
      return fail('duplicate_entry', { entry: name, duplicates: [...duplicates] });
    }
    seenNames.add(name);
    entries.push({
      name,
      method,
      csize,
      usize,
      central: buf.subarray(p, centralEnd),
      local: buf.subarray(local, localEnd),
      data: buf.subarray(dataStart, localEnd),
    });
    p = centralEnd;
  }
  if (p !== eocd) return fail('central_directory_trailing_bytes');

  const entryMap = decodeAll ? new Map() : null;
  if (decodeAll || validateDeflate) {
    let actualTotal = 0;
    for (const entry of entries) {
      if (decodeAll || entry.method === 8) {
        const decoded = decodeEntryData(entry.method, entry.data, entry.usize);
        if (!decoded) {
          return fail('entry_inflate_failed', { entry: entry.name });
        }
        actualTotal += decoded.length;
        if (actualTotal > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          return fail('total_uncompressed_exceeds_limit', { limit_bytes: MAX_TOTAL_UNCOMPRESSED_BYTES, actual_bytes: actualTotal });
        }
        if (entryMap) {
          entryMap.set(entry.name, { name: entry.name, method: entry.method, csize: entry.csize, usize: entry.usize, decoded });
        }
      } else {
        actualTotal += entry.data.length;
        if (actualTotal > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          return fail('total_uncompressed_exceeds_limit', { limit_bytes: MAX_TOTAL_UNCOMPRESSED_BYTES, actual_bytes: actualTotal });
        }
      }
    }
  }
  return { ok: true, entries, comment, entryMap, totalUncompressed };
}

// Returns the ordered entry table of a Stored or DEFLATE (method 0|8) ZIP container,
// or null when the bytes fail security/format bounds (multi-disk, ZIP64, data descriptors,
// >128 entries, >16 MiB container/entry, >24 MiB total uncompressed, ratio >100, duplicate names).
function readRewritableContainer(bytes) {
  const inspected = inspectZipContainer(bytes, { validateDeflate: true });
  return inspected.ok ? { entries: inspected.entries, comment: inspected.comment } : null;
}

// Returns the ordered entry table of a Stored-only (method 0) ZIP container, or null.
function readStoredContainer(bytes) {
  const container = readRewritableContainer(bytes);
  if (!container || container.entries.some(e => e.method !== 0)) return null;
  return container;
}

// Rebuilds the container without the named entry. Local records and central
// records are copied byte for byte (preserving method=0 and method=8); only
// the central-directory local offsets and the end record are recomputed.
function withoutEntry(container, name) {
  const kept = container.entries.filter(e => e.name !== name);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of kept) {
    const central = Buffer.from(entry.central);
    central.writeUInt32LE(offset, 42);
    locals.push(entry.local);
    centrals.push(central);
    offset += entry.local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(kept.length, 8);
  eocd.writeUInt16LE(kept.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(container.comment.length, 20);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd, container.comment]));
}

function isTier0EligibleEntry(name) {
  return name !== 'mimetype' && name !== 'payload.kdnab' && !name.startsWith('sections/');
}

// Protected containers are read by consumers whose unlock path expects every
// ZIP member to be STORED (method 0). The shipped macOS Reader
// (`unlock-envelope-core.mjs`) and the iOS reader refuse any other method, so
// RFC-0024 outer-entry DEFLATE must never be applied to these containers by
// default. Detection is deliberately about declared protection, not whether the
// bytes happen to look encrypted: a licensed container can legitimately carry a
// plaintext manifest.
const PROTECTED_PAYLOAD_ENTRY = 'payload.kdnab';
function manifestProtectionReasons(manifest) {
  const reasons = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return reasons;
  if (manifest.access === 'licensed') reasons.push('manifest_access_licensed');
  if (manifest.protection && typeof manifest.protection === 'object') reasons.push('manifest_protection');
  if (manifest.encryption && typeof manifest.encryption === 'object') reasons.push('manifest_encryption');
  if (manifest.entitlement && typeof manifest.entitlement === 'object') reasons.push('manifest_entitlement');
  if (manifest.payload && typeof manifest.payload === 'object' && manifest.payload.encrypted === true) {
    reasons.push('payload_encrypted');
  }
  return reasons;
}

function inspectAuthoredProtection(input) {
  const reasons = manifestProtectionReasons(input?.manifest);
  return { protected: reasons.length > 0, reasons };
}

// Decodes only the outer manifest, never every entry, so detection does not
// inflate attachment or section payloads just to answer this question.
function containerProtectionReasons(container) {
  const reasons = [];
  if (container.entries.some(e => e.name === PROTECTED_PAYLOAD_ENTRY)) reasons.push('payload_kdnab_entry');
  const manifestEntry = container.entries.find(e => e.name === 'kdna.json');
  if (manifestEntry) {
    const decoded = decodeEntryData(manifestEntry.method, manifestEntry.data, manifestEntry.usize);
    if (decoded) {
      try {
        reasons.push(...manifestProtectionReasons(JSON.parse(decoded.toString('utf8'))));
      } catch {
        // Invalid manifest JSON is rejected by verifyRfc0024Container.
      }
    }
  }
  return reasons;
}

// Returns `readable: false` for a container this module cannot inspect; the
// RFC-0024 verifier still fails closed on those bytes, so this helper never
// turns an unreadable container into an accepted one.
function inspectContainerProtection(bytes) {
  const container = readRewritableContainer(bytes);
  if (!container) return { protected: false, reasons: [], readable: false };
  const reasons = containerProtectionReasons(container);
  return { protected: reasons.length > 0, reasons, readable: true };
}

// Re-encodes eligible non-section STORED entries using RFC-0024 Tier-0 raw DEFLATE
// when shrinkable under the decompression ratio bound, copying all other entries verbatim.
// Protected containers are refused unless the caller explicitly opts in: their
// consumers currently require method 0 for every member.
function recompressTier0Entries(bytes, options = {}) {
  const container = readRewritableContainer(bytes);
  if (!container) return null;
  if (options.allowProtected !== true && containerProtectionReasons(container).length > 0) return null;
  const locals = [];
  const centrals = [];
  let offset = 0;
  let changed = false;
  for (const entry of container.entries) {
    let localRec = entry.local;
    let centralRec = Buffer.from(entry.central);
    if (entry.method === 0 && isTier0EligibleEntry(entry.name) && entry.data.length > 0) {
      const deflated = zlib.deflateRawSync(entry.data, { level: 6 });
      if (deflated.length > 0 && deflated.length < entry.data.length && entry.data.length / deflated.length <= MAX_DEFLATE_RATIO) {
        const localHdrLen = 30 + entry.local.readUInt16LE(26) + entry.local.readUInt16LE(28);
        const newLocalHdr = Buffer.from(entry.local.subarray(0, localHdrLen));
        newLocalHdr.writeUInt16LE(8, 8);
        newLocalHdr.writeUInt32LE(deflated.length, 18);
        newLocalHdr.writeUInt32LE(entry.data.length, 22);
        localRec = Buffer.concat([newLocalHdr, deflated]);
        centralRec.writeUInt16LE(8, 10);
        centralRec.writeUInt32LE(deflated.length, 20);
        centralRec.writeUInt32LE(entry.data.length, 24);
        changed = true;
      }
    }
    centralRec.writeUInt32LE(offset, 42);
    locals.push(localRec);
    centrals.push(centralRec);
    offset += localRec.length;
  }
  if (!changed) return new Uint8Array(asBuffer(bytes));
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(container.entries.length, 8);
  eocd.writeUInt16LE(container.entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(container.comment.length, 20);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd, container.comment]));
}

function manifestDeclaresSignature(container) {
  const manifestEntry = container.entries.find(e => e.name === 'kdna.json');
  if (!manifestEntry) return false;
  const decoded = decodeEntryData(manifestEntry.method ?? 0, manifestEntry.data, manifestEntry.usize ?? manifestEntry.data.length);
  if (!decoded) return true;
  let manifest;
  try { manifest = JSON.parse(decoded.toString('utf8')); } catch { return true; }
  if (!manifest || typeof manifest !== 'object') return true;
  const declares = value => value && typeof value === 'object'
    && Object.keys(value).some(key => /signature|signing|signed_by/i.test(key));
  return declares(manifest) || declares(manifest.integrity);
}

// Classifies a source container for revision (supports both method=0 and method=8):
//   { kind: 'plain' }                       no checksums.json (or genuine non-ZIP JSON draft), pack as-is
//   { kind: 'refreshable', stripped }       unsigned checksums.json, strip then re-derive
//   { kind: 'signed' }                      a signature covers the container, refuse
//   { kind: 'unsupported' }                 checksums.json present but container shape not rewritable
//   { kind: 'rejected', ok: false, code, reason, ... }  malformed, over-limit, duplicate-entry, or bomb ZIP
function classifySourceContainer(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { kind: 'rejected', ok: false, code: 'KDNA_CONTAINER_INVALID', reason: 'invalid_container_bytes' };
  }
  const buf = asBuffer(bytes);
  // Genuine non-ZIP JSON draft inputs (no ZIP signature or EOCD) remain plain.
  if (!hasZipSignature(buf) && looksLikeJsonDraft(buf)) {
    return { kind: 'plain' };
  }
  const inspected = inspectZipContainer(buf, { validateDeflate: true });
  if (!inspected.ok) {
    return {
      kind: 'rejected',
      ok: false,
      code: inspected.code,
      reason: inspected.reason,
      ...(inspected.entry !== undefined ? { entry: inspected.entry } : {}),
      ...(inspected.limit !== undefined ? { limit: inspected.limit } : {}),
      ...(inspected.limit_bytes !== undefined ? { limit_bytes: inspected.limit_bytes } : {}),
      ...(inspected.actual !== undefined ? { actual: inspected.actual } : {}),
      ...(inspected.actual_bytes !== undefined ? { actual_bytes: inspected.actual_bytes } : {}),
    };
  }
  const container = { entries: inspected.entries, comment: inspected.comment };
  const names = container.entries.map(e => e.name);
  const hasSignature = names.some(n => n === SIGNATURE_ENTRY || n.endsWith('.kdsig')) || manifestDeclaresSignature(container);
  if (!names.includes(CHECKSUMS_ENTRY)) return hasSignature ? { kind: 'signed' } : { kind: 'plain' };
  if (hasSignature) return { kind: 'signed' };
  if (names.filter(n => n === CHECKSUMS_ENTRY).length !== 1) return { kind: 'unsupported' };
  return { kind: 'refreshable', stripped: withoutEntry(container, CHECKSUMS_ENTRY) };
}

function containerHasEntry(bytes, name) {
  const entries = readZipEntryTable(bytes);
  return Boolean(entries && entries.has(name));
}

function readZipEntryTable(bytes) {
  const inspected = inspectZipContainer(bytes, { decodeAll: true });
  return inspected.ok ? inspected.entryMap : null;
}

function verifyRfc0024Container(bytes, compression) {
  if (compression === 'none') return { ok: true };
  if (compression !== 'rfc0024-tier0' && compression !== 'rfc0024-tier1') {
    return { ok: false, reason: 'invalid_compression_mode' };
  }
  const entries = readZipEntryTable(bytes);
  if (!entries || !entries.has('kdna.json')) {
    return { ok: false, reason: 'unreadable_container_entries' };
  }
  const manifestEntry = entries.get('kdna.json');
  if (!manifestEntry.decoded) return { ok: false, reason: 'unreadable_manifest' };
  let manifest;
  try { manifest = JSON.parse(manifestEntry.decoded.toString('utf8')); }
  catch { return { ok: false, reason: 'invalid_manifest_json' }; }

  const deflatedEntries = [...entries.values()].filter(e => e.method === 8).map(e => e.name);
  if (compression === 'rfc0024-tier1') {
    const tables = manifest?.payload?.tables;
    const hasCompressedFrames = manifest?.payload?.encoding === 'strict-cbor-frames-compressed/1'
      && Array.isArray(tables)
      && tables.every(row => row && (row.compression === 'none' || row.compression === 'deflate-raw'));
    if (!hasCompressedFrames) {
      return { ok: false, reason: 'core_rfc0024_tier1_unsupported' };
    }
  }

  // Both rfc0024-tier0 and rfc0024-tier1: eligible non-section entries that shrink under DEFLATE MUST use method 8.
  for (const entry of entries.values()) {
    if (!isTier0EligibleEntry(entry.name) || !entry.decoded || entry.decoded.length === 0) continue;
    if (entry.method !== 8) {
      const deflated = zlib.deflateRawSync(entry.decoded, { level: 6 });
      if (deflated.length > 0 && deflated.length < entry.decoded.length && entry.decoded.length / deflated.length <= MAX_DEFLATE_RATIO) {
        return {
          ok: false,
          reason: compression === 'rfc0024-tier1' ? 'core_rfc0024_tier1_tier0_uncompressed' : 'core_rfc0024_tier0_unsupported',
          uncompressed_entry: entry.name,
        };
      }
    }
  }
  return { ok: true, encoding: manifest?.payload?.encoding ?? null, deflated_entries: deflatedEntries };
}

module.exports = {
  readSourceEdits,
  CHECKSUMS_ENTRY,
  SIGNATURE_ENTRY,
  MAX_CONTAINER_BYTES,
  MAX_INFLATE_BYTES,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_DEFLATE_RATIO,
  decodeEntryData,
  inspectZipContainer,
  readStoredContainer,
  readRewritableContainer,
  readZipEntryTable,
  recompressTier0Entries,
  inspectAuthoredProtection,
  inspectContainerProtection,
  withoutEntry,
  classifySourceContainer,
  containerHasEntry,
  verifyRfc0024Container,
};
