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
const MAX_INFLATE_BYTES = 8 * 1024 * 1024;
const MAX_DEFLATE_RATIO = 100;

function asBuffer(bytes) {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  return -1;
}

function decodeEntryData(method, raw, usize) {
  if (method === 0) {
    return raw.length === usize ? raw : null;
  }
  if (method === 8) {
    if (!Number.isSafeInteger(usize) || usize < 0 || usize > MAX_INFLATE_BYTES) return null;
    try {
      const inflated = zlib.inflateRawSync(raw, { maxOutputLength: Math.min(Math.max(1, usize), MAX_INFLATE_BYTES) });
      return inflated.length === usize ? inflated : null;
    } catch {
      return null;
    }
  }
  return null;
}

// Returns the ordered entry table of a Stored or DEFLATE (method 0|8) ZIP container,
// or null when the bytes are not a container this module can rewrite safely
// (multi-disk, ZIP64, data descriptors, unsupported methods, overlapping or truncated records).
function readRewritableContainer(bytes) {
  const buf = asBuffer(bytes);
  const eocd = findEocd(buf);
  if (eocd < 0) return null;
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  if (count !== buf.readUInt16LE(eocd + 8) || count === 0xffff) return null;
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || cdOffset + cdSize !== eocd) return null;
  const comment = buf.subarray(eocd + 22, eocd + 22 + buf.readUInt16LE(eocd + 20));
  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CENTRAL_SIG) return null;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const centralEnd = p + 46 + nlen + xlen + clen;
    if (centralEnd > eocd) return null;
    if ((method !== 0 && method !== 8) || (flags & 0x0008) !== 0 || csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) return null;
    if (method === 0 && csize !== usize) return null;
    if (local + 30 > cdOffset || buf.readUInt32LE(local) !== LOCAL_SIG) return null;
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const localEnd = dataStart + csize;
    if (localEnd > cdOffset) return null;
    entries.push({
      name: buf.toString('utf8', p + 46, p + 46 + nlen),
      method,
      csize,
      usize,
      central: buf.subarray(p, centralEnd),
      local: buf.subarray(local, localEnd),
      data: buf.subarray(dataStart, localEnd),
    });
    p = centralEnd;
  }
  if (p !== eocd) return null;
  return { entries, comment };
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
//   { kind: 'plain' }                       no checksums.json, pack as-is
//   { kind: 'refreshable', stripped }       unsigned checksums.json, strip then re-derive
//   { kind: 'signed' }                      a signature covers the container, refuse
//   { kind: 'unsupported' }                 checksums.json present but container shape not rewritable
function classifySourceContainer(bytes) {
  const container = readRewritableContainer(bytes);
  if (!container) {
    return { kind: 'plain' };
  }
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
  const buf = asBuffer(bytes);
  const eocd = findEocd(buf);
  if (eocd < 0) return null;
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  if (count !== buf.readUInt16LE(eocd + 8) || count === 0xffff) return null;
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || cdOffset + cdSize !== eocd) return null;
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CENTRAL_SIG) return null;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const centralEnd = p + 46 + nlen + xlen + clen;
    if (centralEnd > eocd || (flags & 0x0008) !== 0 || csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) return null;
    if (method === 0 && csize !== usize) return null;
    if (local + 30 > cdOffset || buf.readUInt32LE(local) !== LOCAL_SIG) return null;
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const localEnd = dataStart + csize;
    if (localEnd > cdOffset) return null;
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const raw = buf.subarray(dataStart, localEnd);
    const decoded = decodeEntryData(method, raw, usize);
    entries.set(name, { name, method, csize, usize, decoded });
    p = centralEnd;
  }
  if (p !== eocd) return null;
  return entries;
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
