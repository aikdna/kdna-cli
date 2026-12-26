'use strict';
// Local password protection of 0.6.0 .kdna assets. No account, no network.
// Everything cryptographic is delegated to the pinned Core/Read public subpaths;
// this module only wires requests, authorities and host callbacks.
const fs = require('node:fs');
const zlib = require('node:zlib');
const { randomUUID, createHash } = require('node:crypto');
const binding = require('../public-contract-binding.json');
const {
  sanitizeSecretBuffer,
  parseKeychainSpec,
  parsePasswordCommand,
  resolvePasswordKeychain,
  resolvePasswordCmd,
} = require('./password-sources.js');
let _source = null, _sections = null, _read = null, _creation = null;
const getSource = () => _source ?? (_source = require('@aikdna/kdna-core/source-sections-node'));
const getSections = () => _sections ?? (_sections = require('@aikdna/kdna-core/protected-sections-node'));
const getRead = () => _read ?? (_read = require('@aikdna/kdna-read/protected-sections-node'));
const getCreation = () => _creation ?? (_creation = require('@aikdna/kdna-core/creation-sections-node'));

const POLICY_ID = 'kdna-cli:explicit-local-read-consent';
const NO_SIGNATURE = Object.freeze({ requireSignature: false, expectedPublicKeyHex: null });
const MAX_PASSWORD_BYTES = 4096;

function digestOf(bytes) { return 'sha256:' + createHash('sha256').update(bytes).digest('hex'); }
function failure(code, extra) { return { status: 'failed', code, ...extra }; }
function zero(bytes) { if (bytes instanceof Uint8Array) bytes.fill(0); }

// Reduce any Core failure to a stable {status:'failed', code} without echoing
// secrets. Core diagnostics carry codes, never the password.
function coreFailure(result, fallback) {
  const d = result && (result.diagnostic || (result.core && result.core.diagnostics && result.core.diagnostics[0]) || result.diagnostic_code);
  const code = (d && (d.code || d.reason)) || (result && (result.code || result.reason)) || fallback;
  return failure(String(code), { core_status: result && result.status });
}

// ---- protected container detection -------------------------------------------------
const UNSUPPORTED_KEY_SLOT_CODE = 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT';
const UNSUPPORTED_KEY_SLOT_NEXT = 'Keep the original archive intact; edit the unprotected source or authoring draft and re-protect it with a tool that preserves every required key slot, or use `kdna source-open` for read-only inspection.';
const PASSPHRASE_KDFS = new Set(['scrypt-sha256', 'argon2id']);
const PASSPHRASE_SLOT_TYPES = new Set(['passphrase', 'password']);
const UNSUPPORTED_SLOT_NAME_RE = /(?:^|[:_.-])x25519(?:$|[:_.-])|^(?:phone|device|hardware|recovery|external-grant|passkey|security-key|biometric|enclave|tee|hsm|tpm|fido2|piv|smartcard)(?:$|[:_.-])/i;
const HARDWARE_OR_ASYMMETRIC_SLOT_FIELDS = [
  'ephemeral_public_key',
  'recipient_key_fingerprint',
  'public_key',
  'recipient_public_key',
  'key_agreement',
  'wrap_iv',
  'wrap_tag',
  'hardware_id',
  'device_id',
  'phone_id',
];
// Core 0.38.0 security-parity limits (`section-container.js`) + unified 16 MiB single-file ceiling.
const MAX_CONTAINER_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 24 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 128;
const MAX_DEFLATE_RATIO = 100;
const MAX_ENVELOPE_DECODE_BYTES = 16 * 1024 * 1024;

function zipEntries(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 22) return null;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hasPkHeader = buf[0] === 0x50 && buf[1] === 0x4b
    && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x01 || buf[2] === 0x07);
  const min = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0 && !hasPkHeader) return null;
  const invalid = (reason) => ({ buf, entries: new Map(), duplicates: new Set(), invalid: true, reason });
  if (buf.length > MAX_CONTAINER_BYTES) return invalid('container_too_large');
  if (eocd < 0) return invalid('missing_eocd');
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) return invalid('multidisk_unsupported');
  const count = buf.readUInt16LE(eocd + 10);
  if (count === 0 || count !== buf.readUInt16LE(eocd + 8) || count === 0xffff) return invalid('invalid_entry_count');
  if (count > MAX_ZIP_ENTRIES) return invalid('too_many_entries');
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || cdOffset + cdSize !== eocd) return invalid('invalid_central_directory');
  let p = cdOffset;
  let totalUncompressed = 0;
  const out = new Map();
  const duplicates = new Set();
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== 0x02014b50) return invalid('corrupt_central_header');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const centralEnd = p + 46 + nlen + xlen + clen;
    if (centralEnd > eocd) return invalid('truncated_central_header');
    if ((flags & 0x0008) !== 0 || csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) return invalid('unsupported_zip_feature');
    if (usize > MAX_ENTRY_BYTES) return invalid('entry_too_large');
    if (method === 0 && csize !== usize) return invalid('stored_size_mismatch');
    if (method === 8 && (csize === 0 || usize / csize > MAX_DEFLATE_RATIO)) return invalid('deflate_ratio_exceeded');
    totalUncompressed += usize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) return invalid('total_uncompressed_exceeded');
    if (local + 30 > cdOffset || buf.readUInt32LE(local) !== 0x04034b50) return invalid('corrupt_local_header');
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (dataStart + csize > cdOffset) return invalid('truncated_local_data');
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    if (out.has(name)) duplicates.add(name);
    out.set(name, { method, csize, usize, local });
    p = centralEnd;
  }
  if (p !== eocd) return invalid('central_directory_trailing_bytes');
  return { buf, entries: out, duplicates, invalid: false, reason: null };
}
function entryBytes(zip, name) {
  if (!zip || zip.invalid) return null;
  const e = zip.entries.get(name);
  if (!e || e.local + 30 > zip.buf.length || zip.buf.readUInt32LE(e.local) !== 0x04034b50) return null;
  const start = e.local + 30 + zip.buf.readUInt16LE(e.local + 26) + zip.buf.readUInt16LE(e.local + 28);
  if (start + e.csize > zip.buf.length) return null;
  if (!Number.isSafeInteger(e.usize) || e.usize < 0 || e.usize > MAX_ENTRY_BYTES) return null;
  const raw = zip.buf.subarray(start, start + e.csize);
  if (e.method === 0) return raw.length === e.usize ? raw : null;
  if (e.method === 8) {
    if (raw.length === 0 || e.usize / raw.length > MAX_DEFLATE_RATIO) return null;
    const cap = Math.min(Math.max(1, e.usize), MAX_ENTRY_BYTES);
    try {
      const res = zlib.inflateRawSync(raw, { maxOutputLength: cap, info: true });
      const inflated = res && res.buffer ? Buffer.from(res.buffer.buffer, res.buffer.byteOffset, res.buffer.byteLength) : null;
      if (!inflated || inflated.length !== e.usize) return null;
      if (res.engine && Number.isSafeInteger(res.engine.bytesWritten) && res.engine.bytesWritten !== raw.length) return null;
      if (inflated.length / raw.length > MAX_DEFLATE_RATIO) return null;
      return inflated;
    } catch {
      return null;
    }
  }
  return null;
}
// Cheap, non-authoritative protection probe. Fails closed (protected: true) on
// unreadable, corrupt, or duplicated kdna.json entries and on encrypted
// payload.kdnab envelopes so write/repack paths never bypass protection guards.
function isEncryptedEnvelope(env) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return false;
  if (typeof env.profile === 'string' && env.profile.startsWith('kdna.envelope.')) return true;
  if (Array.isArray(env.key_slots) || Array.isArray(env.slots)) return true;
  if (env.ciphertext !== undefined && env.iv !== undefined) return true;
  return false;
}

function inspectProtectionProbe(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { protected: false, reason: 'not_zip' };
  }
  const zip = zipEntries(bytes);
  if (!zip) {
    return { protected: false, reason: 'no_manifest' };
  }
  if (zip.invalid) {
    return { protected: true, reason: 'unreadable_manifest', invalid_reason: zip.reason };
  }
  if (!zip.entries.has('kdna.json')) {
    return { protected: false, reason: 'no_manifest' };
  }
  if (zip.entries.has('protection.json')) {
    return { protected: true, reason: 'protection_json' };
  }
  if (zip.duplicates.has('kdna.json') || zip.duplicates.has('protection.json') || zip.duplicates.size > 0) {
    return { protected: true, reason: 'duplicate_manifest' };
  }
  if (zip.entries.has('payload.kdnab')) {
    try {
      const rawPayload = entryBytes(zip, 'payload.kdnab');
      const env = rawPayload ? decodeEnvelopeBytes(rawPayload) : null;
      if (isEncryptedEnvelope(env)) {
        return { protected: true, reason: 'encrypted_envelope' };
      }
    } catch {
      // Defer to manifest check below
    }
  }
  let raw;
  try {
    raw = entryBytes(zip, 'kdna.json');
  } catch {
    return { protected: true, reason: 'unreadable_manifest', invalid_reason: 'unreadable_manifest' };
  }
  if (!raw) {
    return { protected: true, reason: 'unreadable_manifest', invalid_reason: 'unreadable_manifest' };
  }
  let manifest;
  try {
    manifest = JSON.parse(raw.toString('utf8'));
  } catch {
    return { protected: true, reason: 'corrupt_manifest', invalid_reason: 'corrupt_manifest' };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { protected: true, reason: 'corrupt_manifest', invalid_reason: 'corrupt_manifest' };
  }
  if (
    manifest.protection
    || manifest.encryption
    || manifest.entitlement
    || (manifest.payload && manifest.payload.encrypted === true)
  ) {
    return { protected: true, reason: 'manifest_declared' };
  }
  const payloadEntry = nonEmptyString(manifest.payload?.path) ?? nonEmptyString(manifest.payload?.entry);
  if (payloadEntry && payloadEntry !== 'payload.kdnab' && zip.entries.has(payloadEntry)) {
    try {
      const rawAlt = entryBytes(zip, payloadEntry);
      const envAlt = rawAlt ? decodeEnvelopeBytes(rawAlt) : null;
      if (isEncryptedEnvelope(envAlt)) {
        return { protected: true, reason: 'encrypted_envelope' };
      }
    } catch {
      return { protected: true, reason: 'unreadable_payload', invalid_reason: 'unreadable_payload' };
    }
  }
  return { protected: false, reason: 'plain' };
}

function isProtectedBytes(bytes) {
  return inspectProtectionProbe(bytes).protected;
}

// Non-authoritative pre-unlock manifest reader: reads ONLY unencrypted outer
// kdna.json metadata and container entry names without touching payload.kdnab.
// Fails closed (returns null) on invalid, over-limit, bomb, or duplicate-entry ZIPs.
function readUnencryptedManifestSummary(bytes) {
  try {
    const zip = zipEntries(bytes);
    if (!zip || zip.invalid || !zip.entries.has('kdna.json')) return null;
    if (zip.duplicates.has('kdna.json') || zip.duplicates.has('protection.json') || zip.duplicates.size > 0) return null;
    const raw = entryBytes(zip, 'kdna.json');
    if (!raw) return null;
    const manifest = JSON.parse(raw.toString('utf8'));
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
    const locked = Boolean(manifest.protection || manifest.encryption || (manifest.payload && manifest.payload.encrypted === true));
    const asset = {
      asset_id: manifest.asset_id ?? null,
      asset_uid: manifest.asset_uid ?? null,
      asset_type: manifest.asset_type ?? null,
      asset_version: manifest.version ?? null,
      judgment_version: manifest.judgment_version ?? null,
      title: manifest.title ?? null,
      summary: manifest.summary ?? null,
      languages: Array.isArray(manifest.languages) ? manifest.languages : [],
      ...(manifest.creator ? { creator: manifest.creator } : {}),
      ...(manifest.license ? { license: manifest.license } : {}),
      ...(Array.isArray(manifest.keywords) && manifest.keywords.length ? { keywords: manifest.keywords } : {}),
      ...(manifest.created_at ? { created_at: manifest.created_at } : {}),
      ...(manifest.updated_at ? { updated_at: manifest.updated_at } : {}),
      ...(manifest.format_version ? { format_version: manifest.format_version } : {}),
    };
    const protection = locked ? {
      status: 'locked',
      profile: manifest.entitlement?.profile ?? manifest.protection?.profile ?? 'password',
      offline: manifest.entitlement?.offline ?? true,
      encrypted_entries: Array.isArray(manifest.encryption?.encrypted_entries)
        ? manifest.encryption.encrypted_entries
        : ['payload.kdnab'],
      ...(manifest.encryption?.profile ? {
        encryption: {
          profile: manifest.encryption.profile,
          ...(manifest.encryption.profile_version ? { profile_version: manifest.encryption.profile_version } : {}),
        },
      } : {}),
    } : null;
    return {
      locked,
      asset,
      protection,
      entries: [...zip.entries.keys()],
    };
  } catch { return null; }
}

// ---- password sources --------------------------------------------------------------
function normalizePasswordBytes(raw) {
  return sanitizeSecretBuffer(raw);
}

function readPasswordSource({ fd, file, env, keychain, cmd } = {}) {
  const present = [
    fd !== undefined && fd !== null,
    file !== undefined && file !== null,
    env !== undefined && env !== null,
    keychain !== undefined && keychain !== null,
    cmd !== undefined && cmd !== null,
  ].filter(Boolean).length;
  if (present !== 1) throw Object.assign(new Error('KDNA_PASSWORD_SOURCE_REQUIRED'), { code: 'KDNA_PASSWORD_SOURCE_REQUIRED' });
  if (keychain !== undefined && keychain !== null) {
    return resolvePasswordKeychain(keychain);
  }
  if (cmd !== undefined && cmd !== null) {
    return resolvePasswordCmd(cmd);
  }
  if (env !== undefined && env !== null) {
    if (typeof env !== 'string' || env.length === 0) throw Object.assign(new Error('KDNA_PASSWORD_SOURCE_REQUIRED'), { code: 'KDNA_PASSWORD_SOURCE_REQUIRED' });
    if (!Object.hasOwn(process.env, env) || process.env[env] === undefined) {
      throw Object.assign(new Error('KDNA_PASSWORD_ENV_UNSET'), { code: 'KDNA_PASSWORD_ENV_UNSET' });
    }
    const raw = Buffer.from(String(process.env[env]), 'utf8');
    return normalizePasswordBytes(raw);
  }
  const rawLimit = MAX_PASSWORD_BYTES + 2;
  let raw;
  try {
    if (fd !== undefined && fd !== null) {
      const numFd = Number(fd);
      const buf = Buffer.alloc(rawLimit + 1);
      let total = 0;
      for (;;) {
        const n = fs.readSync(numFd, buf, total, rawLimit + 1 - total, null);
        if (n === 0) break;
        total += n;
        if (total > rawLimit) {
          zero(buf);
          throw Object.assign(new Error('KDNA_PASSWORD_INVALID'), { code: 'KDNA_PASSWORD_INVALID' });
        }
      }
      raw = Buffer.from(buf.subarray(0, total));
      zero(buf);
    } else {
      if (typeof file !== 'string' || file.trim() === '' || file.includes('\0')) {
        throw Object.assign(new Error('KDNA_PASSWORD_SOURCE_UNREADABLE'), { code: 'KDNA_PASSWORD_SOURCE_UNREADABLE' });
      }
      const preStat = fs.lstatSync(file);
      if (preStat.isSymbolicLink() || !preStat.isFile()) {
        throw Object.assign(new Error('KDNA_PASSWORD_SOURCE_UNREADABLE'), { code: 'KDNA_PASSWORD_SOURCE_UNREADABLE' });
      }
      if (preStat.size > rawLimit) {
        throw Object.assign(new Error('KDNA_PASSWORD_INVALID'), { code: 'KDNA_PASSWORD_INVALID' });
      }
      const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0);
      const handle = fs.openSync(file, openFlags);
      const buf = Buffer.alloc(rawLimit + 1);
      try {
        const fstat = fs.fstatSync(handle);
        if (!fstat.isFile()) {
          throw Object.assign(new Error('KDNA_PASSWORD_SOURCE_UNREADABLE'), { code: 'KDNA_PASSWORD_SOURCE_UNREADABLE' });
        }
        if (preStat.ino !== 0 && fstat.ino !== 0 && (preStat.ino !== fstat.ino || preStat.dev !== fstat.dev)) {
          throw Object.assign(new Error('KDNA_PASSWORD_SOURCE_UNREADABLE'), { code: 'KDNA_PASSWORD_SOURCE_UNREADABLE' });
        }
        if (fstat.size > rawLimit) {
          throw Object.assign(new Error('KDNA_PASSWORD_INVALID'), { code: 'KDNA_PASSWORD_INVALID' });
        }
        let total = 0;
        for (;;) {
          const n = fs.readSync(handle, buf, total, rawLimit + 1 - total, null);
          if (n === 0) break;
          total += n;
          if (total > rawLimit) {
            throw Object.assign(new Error('KDNA_PASSWORD_INVALID'), { code: 'KDNA_PASSWORD_INVALID' });
          }
        }
        raw = Buffer.from(buf.subarray(0, total));
      } finally {
        zero(buf);
        try { fs.closeSync(handle); } catch { /* ignore */ }
      }
    }
  } catch (err) {
    if (err && err.code === 'KDNA_PASSWORD_INVALID') throw err;
    throw Object.assign(new Error('KDNA_PASSWORD_SOURCE_UNREADABLE'), { code: 'KDNA_PASSWORD_SOURCE_UNREADABLE' });
  }
  return normalizePasswordBytes(raw);
}

function readHiddenLine(stdin, stderr, label) {
  return new Promise((resolve, reject) => {
    if (!stdin || stdin.isTTY !== true || typeof stdin.setRawMode !== 'function') {
      reject(Object.assign(new Error('KDNA_PASSWORD_TTY_REQUIRED'), { code: 'KDNA_PASSWORD_TTY_REQUIRED' }));
      return;
    }
    const wasRaw = Boolean(stdin.isRaw);
    const chars = [];
    let settled = false;
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      stdin.removeListener('error', onError);
      try { stdin.setRawMode(wasRaw); } catch { /* ignore */ }
      try { stdin.pause(); } catch { /* ignore */ }
    };
    const finishError = (code) => {
      if (settled) return;
      settled = true;
      chars.length = 0;
      cleanup();
      try { stderr?.write?.('\n'); } catch { /* ignore */ }
      reject(Object.assign(new Error(code), { code }));
    };
    const finishOk = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try { stderr?.write?.('\n'); } catch { /* ignore */ }
      const raw = Buffer.from(chars.join(''), 'utf8');
      chars.length = 0;
      try {
        resolve(normalizePasswordBytes(raw));
      } catch (error) {
        reject(error);
      }
    };
    const onData = (chunk) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      for (const ch of text) {
        if (ch === '\r' || ch === '\n') { finishOk(); return; }
        if (ch === '\u0003' || ch === '\u0004') { finishError('KDNA_PASSWORD_PROMPT_CANCELED'); return; }
        if (ch === '\u007f' || ch === '\b') { if (chars.length > 0) chars.pop(); continue; }
        const code = ch.codePointAt(0);
        if (code >= 0x20 || ch === '\t') chars.push(ch);
      }
    };
    const onEnd = () => finishError('KDNA_PASSWORD_PROMPT_CANCELED');
    const onError = () => finishError('KDNA_PASSWORD_SOURCE_UNREADABLE');
    try {
      stderr?.write?.(label);
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on('data', onData);
      stdin.on('end', onEnd);
      stdin.on('error', onError);
    } catch {
      finishError('KDNA_PASSWORD_TTY_REQUIRED');
    }
  });
}

async function readPasswordPrompt({
  stdin = process.stdin,
  stderr = process.stderr,
  confirm = false,
  promptText = 'Enter KDNA passphrase: ',
  confirmPromptText = 'Confirm KDNA passphrase: ',
} = {}) {
  if (!stdin || stdin.isTTY !== true || typeof stdin.setRawMode !== 'function') {
    throw Object.assign(new Error('KDNA_PASSWORD_TTY_REQUIRED'), { code: 'KDNA_PASSWORD_TTY_REQUIRED' });
  }
  const first = await readHiddenLine(stdin, stderr, promptText);
  if (!confirm) return first;
  let second;
  try {
    second = await readHiddenLine(stdin, stderr, confirmPromptText);
  } catch (error) {
    zero(first);
    throw error;
  }
  let diff = first.length ^ second.length;
  const len = Math.min(first.length, second.length);
  for (let i = 0; i < len; i++) diff |= first[i] ^ second[i];
  zero(second);
  if (diff !== 0) {
    zero(first);
    throw Object.assign(new Error('KDNA_PASSWORD_MISMATCH'), { code: 'KDNA_PASSWORD_MISMATCH' });
  }
  return first;
}

// ---- protect / unprotect -----------------------------------------------------------
async function protectAsset(plainBytes, passwordBytes, { expectedA, now } = {}) {
  try {
    if (!(plainBytes instanceof Uint8Array) || plainBytes.length === 0 || !(passwordBytes instanceof Uint8Array) || passwordBytes.length === 0) return failure('KDNA_PROTECT_INPUT_INVALID');
    if (plainBytes.length > MAX_CONTAINER_BYTES) return failure('KDNA_CONTAINER_TOO_LARGE', { limit_bytes: MAX_CONTAINER_BYTES, actual_bytes: plainBytes.length });
    const probe = inspectProtectionProbe(plainBytes);
    if (probe.invalid_reason) return failure('KDNA_CONTAINER_INVALID', { reason: probe.invalid_reason });
    if (probe.reason === 'duplicate_manifest' || probe.reason === 'unreadable_manifest' || probe.reason === 'corrupt_manifest' || probe.reason === 'unreadable_payload') {
      return failure('KDNA_CONTAINER_INVALID', { reason: probe.reason });
    }
    if (probe.protected) return failure('KDNA_ALREADY_PROTECTED');
    const source = getSource();
    const A = expectedA || digestOf(plainBytes);
    const authority = source.createNativeSourceOperationAuthority(() => true);
    const open = source.admitSourceOperationRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, operation: 'open_source', expected_A: A, timeout_ms: 60000, signature_policy: NO_SIGNATURE });
    if (open.status !== 'admitted_request') return coreFailure(open, 'KDNA_PROTECT_REQUEST_REJECTED');
    const opened = await source.openSectionSourceNode(plainBytes, open.request, authority);
    if (opened.status !== 'source_opened') return coreFailure(opened, 'KDNA_PROTECT_SOURCE_REJECTED');
    const assetUid = opened.source.manifest.asset_uid;
    const prot = source.admitSourceOperationRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, operation: 'protect_source', expected_A: A, timeout_ms: 60000, signature_policy: NO_SIGNATURE });
    if (prot.status !== 'admitted_request') return coreFailure(prot, 'KDNA_PROTECT_REQUEST_REJECTED');
    const options = { kind: 'password', asset_uid: assetUid, entitlement: { profile: 'password', offline: true },
      slots: [{ slot: 'primary', kdf_profile: 'scrypt-sha256' }], checksums: true, signature: 'none' };
    const result = await source.protectSectionSourceNode(plainBytes, prot.request, authority, options,
      () => ({ passwords: [{ slot: 'primary', password: new Uint8Array(passwordBytes) }] }));
    if (result.status !== 'produced') return coreFailure(result, 'KDNA_PROTECT_FAILED');
    return result;
  } catch { return failure('KDNA_PROTECT_UNAVAILABLE'); }
}

async function unprotectAsset(protectedBytes, passwordBytes, { expectedA, now, slotIndex = 0 } = {}) {
  const clock = now || Date.now;
  try {
    if (!(protectedBytes instanceof Uint8Array) || protectedBytes.length === 0 || !(passwordBytes instanceof Uint8Array) || passwordBytes.length === 0) return failure('KDNA_UNPROTECT_INPUT_INVALID');
    if (protectedBytes.length > MAX_CONTAINER_BYTES) return failure('KDNA_CONTAINER_TOO_LARGE', { limit_bytes: MAX_CONTAINER_BYTES, actual_bytes: protectedBytes.length });
    const probe = inspectProtectionProbe(protectedBytes);
    if (probe.invalid_reason) return failure('KDNA_CONTAINER_INVALID', { reason: probe.invalid_reason });
    if (probe.reason === 'duplicate_manifest' || probe.reason === 'unreadable_manifest' || probe.reason === 'corrupt_manifest' || probe.reason === 'unreadable_payload') {
      return failure('KDNA_CONTAINER_INVALID', { reason: probe.reason });
    }
    if (!probe.protected) return failure('KDNA_NOT_PROTECTED');
    const source = getSource(), creation = getCreation();
    const A = expectedA || digestOf(protectedBytes);
    const authority = source.createNativeSourceOperationAuthority(() => true);
    const openReq = source.admitSourceOperationRequest({
      request_id: 'cli:' + randomUUID(),
      tuple: binding.tuple,
      operation: 'open_protected_source',
      expected_A: A,
      timeout_ms: 60000,
      signature_policy: NO_SIGNATURE,
    });
    if (openReq.status !== 'admitted_request') return coreFailure(openReq, 'KDNA_UNPROTECT_REQUEST_REJECTED');
    const contextId = 'ctx:' + randomUUID(), epoch = 'process:' + process.pid;
    let unlocked = null, expiresAt = null, lastMs = 0;
    const host = source.createTrustedProtectedSectionSourceHost({
      observe() {
        const at = Math.max(clock(), lastMs);
        lastMs = at;
        if (expiresAt === null) expiresAt = at + 60000;
        return {
          context_id: contextId,
          epoch,
          asset_digest: A,
          permission: 'allowed',
          scope: 'complete_source',
          current_ms: at,
          expires_at_ms: expiresAt,
          revoked: false,
        };
      },
      async deliver(bundle) {
        unlocked = bundle;
        return true;
      },
    });
    const opened = await source.withProtectedSectionSourceNode(
      protectedBytes,
      openReq.request,
      authority,
      { credential: { kind: 'password', password: new Uint8Array(passwordBytes), slotIndex }, signaturePolicy: NO_SIGNATURE },
      { kind: 'local', clock },
      host,
    );
    if (opened.status !== 'source_delivered' || !unlocked) return coreFailure(opened, 'KDNA_UNPROTECT_FAILED');
    const cleanManifest = structuredClone(unlocked.manifest);
    for (const k of ['format_version', 'payload', 'representation_profile', 'representation_metadata', 'representation_origin', 'encryption', 'entitlement']) {
      delete cleanManifest[k];
    }
    if (cleanManifest.access === 'licensed') delete cleanManifest.access;
    if (cleanManifest.runtime && Array.isArray(cleanManifest.runtime.mandatory_entries)) {
      cleanManifest.runtime = {
        ...cleanManifest.runtime,
        mandatory_entries: cleanManifest.runtime.mandatory_entries.filter(n => n !== 'payload.kdnab' && !n.startsWith('sections/')),
      };
    }
    const members = (unlocked.original_members ?? [])
      .filter(m => typeof m?.name === 'string' && m.name.startsWith('attachments/'))
      .map(m => ({ name: m.name, type: m.type, mode: m.mode, bytes: new Uint8Array(m.bytes) }));
    const createReq = creation.admitNativeCreationRequest({
      request_id: 'cli:' + randomUUID(),
      tuple: binding.tuple,
      operation: 'create_public_asset',
      timeout_ms: 60000,
    });
    if (createReq.status !== 'admitted_request') return coreFailure(createReq, 'KDNA_UNPROTECT_CREATE_REJECTED');
    const produced = await creation.createSectionAssetNode(
      { manifest: cleanManifest, payload: structuredClone(unlocked.payload), members },
      createReq.request,
      creation.createNativeCreationAuthority(() => true),
    );
    if (produced.status !== 'produced') return coreFailure(produced, 'KDNA_UNPROTECT_PACK_FAILED');
    return { status: 'produced', bytes: produced.bytes, evidence: produced.evidence, source_A: A };
  } catch { return failure('KDNA_UNPROTECT_UNAVAILABLE'); }
}

function decodeEnvelopeBytes(raw) {
  if (!(raw instanceof Uint8Array) || raw.length === 0 || raw.length > MAX_ENVELOPE_DECODE_BYTES) return null;
  // Accept JSON presentation envelopes as well as canonical CBOR envelopes.
  let firstNonWs = 0;
  while (firstNonWs < raw.length && (raw[firstNonWs] === 0x20 || raw[firstNonWs] === 0x09 || raw[firstNonWs] === 0x0a || raw[firstNonWs] === 0x0d)) {
    firstNonWs++;
  }
  if (firstNonWs < raw.length && raw[firstNonWs] === 0x7b) {
    try {
      const parsed = JSON.parse(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* fall through to CBOR */ }
  }
  try {
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0, count = 0;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const readUint = (add) => {
      if (add < 24) return add;
      if (add > 27) throw new Error('cbor');
      const w = 2 ** (add - 24);
      if (offset + w > bytes.length) throw new Error('cbor');
      const n = w === 8 ? Number(view.getBigUint64(offset, false)) : w === 4 ? view.getUint32(offset, false) : w === 2 ? view.getUint16(offset, false) : bytes[offset];
      offset += w;
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('cbor');
      return n;
    };
    const decode = (depth) => {
      if (++count > 100000 || depth > 16 || offset >= bytes.length) throw new Error('cbor');
      const first = bytes[offset++], major = first >> 5, add = first & 31;
      if (major === 7) {
        if (add === 20) return false;
        if (add === 21) return true;
        if (add === 22) return null;
        if (add === 23) return undefined;
        if (add === 24) { if (offset + 1 > bytes.length) throw new Error('cbor'); return bytes[offset++]; }
        if (add === 25) { if (offset + 2 > bytes.length) throw new Error('cbor'); offset += 2; return 0; }
        if (add === 26) { if (offset + 4 > bytes.length) throw new Error('cbor'); const v = view.getFloat32(offset, false); offset += 4; return v; }
        if (add === 27) { if (offset + 8 > bytes.length) throw new Error('cbor'); const v = view.getFloat64(offset, false); offset += 8; return v; }
        throw new Error('cbor');
      }
      const n = readUint(add);
      if (major === 0) return n;
      if (major === 1) return -1 - n;
      if (major === 2) {
        if (offset + n > bytes.length) throw new Error('cbor');
        const slice = bytes.subarray(offset, offset + n);
        offset += n;
        return slice;
      }
      if (major === 3) {
        if (offset + n > bytes.length) throw new Error('cbor');
        const s = decoder.decode(bytes.subarray(offset, offset + n));
        offset += n;
        return s;
      }
      if (major === 4) {
        if (n > 100000) throw new Error('cbor');
        return Array.from({ length: n }, () => decode(depth + 1));
      }
      if (major === 5) {
        if (n > 100000) throw new Error('cbor');
        const obj = {};
        for (let i = 0; i < n; i++) {
          const k = decode(depth + 1);
          const v = decode(depth + 1);
          if (typeof k === 'string' || typeof k === 'number') {
            Object.defineProperty(obj, String(k), { value: v, enumerable: true, writable: true, configurable: true });
          }
        }
        return obj;
      }
      if (major === 6) return decode(depth + 1);
      throw new Error('cbor');
    };
    const env = decode(0);
    if (offset !== bytes.length || !env || typeof env !== 'object' || Array.isArray(env)) return null;
    return env;
  } catch {
    return null;
  }
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function classifyKeySlot(slot) {
  if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
    return { supported: false, label: 'malformed' };
  }
  const rawSlotType = nonEmptyString(slot.slot_type) ?? nonEmptyString(slot.type) ?? nonEmptyString(slot.kind);
  const rawSlotName = nonEmptyString(slot.slot) ?? nonEmptyString(slot.slot_id) ?? nonEmptyString(slot.id) ?? nonEmptyString(slot.name);
  const kdf = nonEmptyString(slot.kdf_profile) ?? nonEmptyString(slot.kdf);
  const wrap = nonEmptyString(slot.wrap);
  const label = rawSlotType ?? rawSlotName ?? kdf ?? 'unknown';

  if (rawSlotType && !PASSPHRASE_SLOT_TYPES.has(rawSlotType.toLowerCase())) {
    return { supported: false, label };
  }
  if (rawSlotName && UNSUPPORTED_SLOT_NAME_RE.test(rawSlotName)) {
    return { supported: false, label: rawSlotName };
  }
  for (const field of HARDWARE_OR_ASYMMETRIC_SLOT_FIELDS) {
    if (Object.hasOwn(slot, field) && slot[field] !== null && slot[field] !== undefined) {
      return { supported: false, label };
    }
  }
  if (!kdf || !PASSPHRASE_KDFS.has(kdf)) {
    return { supported: false, label: rawSlotType ?? rawSlotName ?? (kdf ? `kdf:${kdf}` : 'unknown') };
  }
  if (wrap && wrap !== 'AES-256-KW') {
    return { supported: false, label };
  }
  if (!rawSlotName) {
    return { supported: false, label };
  }
  return { supported: true, slot: rawSlotName, kdf_profile: kdf, label };
}

function inspectSlotCollection(slots) {
  if (!Array.isArray(slots)) return null;
  const classified = slots.map(classifyKeySlot);
  return {
    count: slots.length,
    classified,
    slot_types: [...new Set(classified.map(s => s.label))],
    unsupported_slots: [...new Set(classified.filter(s => !s.supported).map(s => s.label))],
  };
}

// Fail-closed write guard for `kdna source-pack` / `packProtectedSource`.
// Inspects kdna.json, optional protection.json, and payload.kdnab BEFORE any
// unlock or output write. Only single-slot passphrase-protected kdna.envelope.aead
// 0.1.0 containers are eligible for repacking; multi-slot key envelopes, hardware/
// device X25519 slots (phone:x25519, device:x25519, hardware:*, *:x25519), recovery
// slots, 0.2.0 or non-AEAD envelopes, and unreadable envelopes fail closed.
function inspectProtectedSourcePackCompatibility(protectedBytes) {
  const refuse = (reasonCode, reason, meta = {}) => ({
    ok: false,
    code: UNSUPPORTED_KEY_SLOT_CODE,
    reason,
    protection_envelope: {
      reason_code: reasonCode,
      profile: meta.profile ?? null,
      profile_version: meta.profile_version ?? null,
      entitlement_profile: meta.entitlement_profile ?? null,
      slot_count: meta.slot_count ?? null,
      slot_types: meta.slot_types ?? [],
      unsupported_slots: meta.unsupported_slots ?? [],
    },
    next: UNSUPPORTED_KEY_SLOT_NEXT,
  });

  if (!(protectedBytes instanceof Uint8Array) || protectedBytes.length === 0) {
    return refuse('unreadable_protection_envelope', 'could not inspect protected container bytes before repacking');
  }
  const zip = zipEntries(protectedBytes);
  if (!zip || zip.invalid || !zip.entries.has('kdna.json')) {
    return refuse('unreadable_protection_envelope', 'could not read protected container ZIP entries before repacking');
  }
  if (zip.duplicates.has('kdna.json') || zip.duplicates.has('protection.json') || zip.duplicates.size > 0) {
    return refuse('unsupported_protected_container_layout', 'protected container declares duplicate metadata entries; refusing fail-closed before repacking');
  }

  let manifest;
  try {
    const rawManifest = entryBytes(zip, 'kdna.json');
    if (!rawManifest) return refuse('unreadable_protection_envelope', 'could not read outer kdna.json manifest before repacking');
    manifest = JSON.parse(rawManifest.toString('utf8'));
  } catch {
    return refuse('unreadable_protection_envelope', 'could not parse outer kdna.json manifest before repacking');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return refuse('unreadable_protection_envelope', 'outer kdna.json manifest is not a valid object; refusing fail-closed before repacking');
  }

  const payloadEntry = nonEmptyString(manifest.payload?.path) ?? nonEmptyString(manifest.payload?.entry) ?? 'payload.kdnab';
  if (zip.duplicates.has(payloadEntry)) {
    return refuse('unsupported_protected_container_layout', `protected container declares duplicate "${payloadEntry}" entries; refusing fail-closed before repacking`);
  }

  const hasProtectionJson = zip.entries.has('protection.json');
  let protectionDoc = null;
  let protectionJsonMalformed = false;
  if (hasProtectionJson) {
    try {
      const rawProt = entryBytes(zip, 'protection.json');
      if (!rawProt) protectionJsonMalformed = true;
      else {
        const parsed = JSON.parse(rawProt.toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) protectionDoc = parsed;
        else protectionJsonMalformed = true;
      }
    } catch {
      protectionJsonMalformed = true;
    }
  }

  const rawPayload = zip.entries.has(payloadEntry) ? entryBytes(zip, payloadEntry) : null;
  const env = rawPayload ? decodeEnvelopeBytes(rawPayload) : null;

  const manifestEncProfile = nonEmptyString(manifest.encryption?.profile) ?? nonEmptyString(manifest.protection?.profile) ?? nonEmptyString(protectionDoc?.profile);
  const manifestEncVersion = nonEmptyString(manifest.encryption?.profile_version) ?? nonEmptyString(manifest.protection?.profile_version) ?? nonEmptyString(protectionDoc?.profile_version);
  const manifestProtProfile = nonEmptyString(manifest.protection?.profile);
  const manifestProtVersion = nonEmptyString(manifest.protection?.profile_version);
  const envProfile = nonEmptyString(env?.profile);
  const envVersion = nonEmptyString(env?.profile_version) ?? nonEmptyString(env?.contract_version);
  const entitlementProfile = nonEmptyString(manifest.entitlement?.profile);
  const effectiveProfile = envProfile ?? manifestEncProfile;
  const effectiveVersion = envVersion ?? manifestEncVersion;

  const slotCollections = [];
  for (const candidate of [
    env?.key_slots,
    env?.slots,
    protectionDoc?.key_slots,
    protectionDoc?.slots,
    manifest.encryption?.key_slots,
    manifest.encryption?.slots,
    manifest.protection?.key_slots,
    manifest.protection?.slots,
  ]) {
    const inspected = inspectSlotCollection(candidate);
    if (inspected) slotCollections.push(inspected);
  }

  // Also check top-level slot_type declarations on protection.json or manifest.protection.
  const declaredSingleSlotTypes = [
    nonEmptyString(protectionDoc?.slot_type),
    nonEmptyString(manifest.protection?.slot_type),
    nonEmptyString(manifest.encryption?.slot_type),
  ].filter(Boolean);

  let maxSlotCount = slotCollections.length > 0 ? Math.max(...slotCollections.map(c => c.count)) : null;
  const allSlotTypes = [...new Set([
    ...slotCollections.flatMap(c => c.slot_types),
    ...declaredSingleSlotTypes,
  ])];
  const unsupportedSlots = [...new Set([
    ...slotCollections.flatMap(c => c.unsupported_slots),
    ...declaredSingleSlotTypes.filter(t => !PASSPHRASE_SLOT_TYPES.has(t.toLowerCase())),
  ])];
  if (maxSlotCount === null && declaredSingleSlotTypes.length > 0) maxSlotCount = 1;

  const meta = {
    profile: effectiveProfile,
    profile_version: effectiveVersion,
    entitlement_profile: entitlementProfile,
    slot_count: maxSlotCount,
    slot_types: allSlotTypes,
    unsupported_slots: unsupportedSlots,
  };

  if (maxSlotCount !== null && maxSlotCount > 1) {
    const unsupportedDetail = unsupportedSlots.length > 0 ? `, including ${unsupportedSlots.join(', ')}` : '';
    return refuse(
      'multi_slot_key_envelope',
      `protected container uses a multi-slot key envelope (${maxSlotCount} key slots${unsupportedDetail}); kdna source-pack only supports single-slot passphrase-protected 0.6.0 containers and refuses to repack multi-slot archives so existing key slots are never dropped`,
      meta,
    );
  }

  if (unsupportedSlots.length > 0) {
    return refuse(
      'unsupported_key_slot',
      `protected container uses an unsupported hardware or non-passphrase key slot (${unsupportedSlots.join(', ')}); kdna source-pack only supports single-slot passphrase-protected 0.6.0 containers and refuses to repack archives with hardware/X25519/recovery key slots`,
      meta,
    );
  }

  if (
    effectiveProfile !== 'kdna.envelope.aead'
    || (manifestEncProfile && manifestEncProfile !== 'kdna.envelope.aead')
    || (manifestProtProfile && !['kdna.envelope.aead', 'password', 'passphrase'].includes(manifestProtProfile))
    || (envProfile && envProfile !== 'kdna.envelope.aead')
  ) {
    const reportedProfile = (manifestProtProfile && !['kdna.envelope.aead', 'password', 'passphrase'].includes(manifestProtProfile))
      ? manifestProtProfile
      : (effectiveProfile ?? 'unknown');
    return refuse(
      'unsupported_envelope_profile',
      `protected container uses envelope profile "${reportedProfile}"; kdna source-pack only supports single-slot passphrase kdna.envelope.aead 0.1.0 containers`,
      { ...meta, profile: reportedProfile },
    );
  }

  if (
    effectiveVersion !== '0.1.0'
    || (manifestEncVersion && manifestEncVersion !== '0.1.0')
    || (manifestProtVersion && manifestProtVersion !== '0.1.0')
    || (envVersion && envVersion !== '0.1.0')
  ) {
    const reportedVersion = (manifestProtVersion && manifestProtVersion !== '0.1.0')
      ? manifestProtVersion
      : (effectiveVersion ?? 'unknown');
    return refuse(
      'unsupported_envelope_version',
      `protected container uses envelope profile_version "${reportedVersion}"; kdna source-pack only supports single-slot passphrase kdna.envelope.aead 0.1.0 containers and refuses to downgrade newer envelope versions`,
      { ...meta, profile_version: reportedVersion },
    );
  }

  const signatureEntries = [...zip.entries.keys()].filter(n => n === 'signature.kdsig' || n.toLowerCase().endsWith('.kdsig'));
  const manifestHasSignatureKey = (obj) => Boolean(
    obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).some(k => /signature|signing|signed_by/i.test(k)),
  );
  if (signatureEntries.length > 0 || manifestHasSignatureKey(manifest) || manifestHasSignatureKey(manifest.integrity)) {
    return {
      ok: false,
      code: 'KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED',
      reason: `protected container carries cryptographic signature metadata (${signatureEntries.length > 0 ? signatureEntries.join(', ') : 'manifest signature fields'}) that kdna source-pack cannot preserve; refusing fail-closed before repacking`,
      protection_envelope: {
        reason_code: 'signed_protected_container',
        profile: effectiveProfile,
        profile_version: effectiveVersion,
        entitlement_profile: entitlementProfile,
        slot_count: maxSlotCount,
        slot_types: allSlotTypes,
        unsupported_slots: unsupportedSlots,
      },
      next: 'Revise from the public authored input with `kdna create`, then re-sign and re-protect the new asset through your signing authority.',
    };
  }

  const entitlementObj = manifest.entitlement;
  if (!entitlementObj || typeof entitlementObj !== 'object' || Array.isArray(entitlementObj) || entitlementProfile !== 'password') {
    return refuse(
      'unsupported_entitlement_profile',
      `protected container declares entitlement profile "${entitlementProfile ?? 'unknown'}"; kdna source-pack only supports single-slot password-protected 0.6.0 containers`,
      meta,
    );
  }
  const nonDefaultEntitlementKeys = Object.keys(entitlementObj).filter(k => k !== 'profile' && k !== 'offline').sort();
  if (nonDefaultEntitlementKeys.length > 0 || entitlementObj.offline !== true) {
    const details = [
      ...(entitlementObj.offline !== true ? [`offline=${JSON.stringify(entitlementObj.offline)}`] : []),
      ...nonDefaultEntitlementKeys,
    ];
    return refuse(
      'unsupported_entitlement_fields',
      `protected container declares non-default entitlement fields (${details.join(', ')}); kdna source-pack only preserves default {profile:"password", offline:true} and refuses fail-closed so entitlement metadata is never silently stripped on repack`,
      meta,
    );
  }

  if (hasProtectionJson || protectionJsonMalformed) {
    return refuse(
      'unsupported_protection_metadata',
      'protected container includes protection.json metadata that kdna source-pack cannot re-wrap safely; refusing fail-closed before repacking',
      meta,
    );
  }

  if (payloadEntry !== 'payload.kdnab') {
    return refuse(
      'unsupported_protected_container_layout',
      `protected container stores encrypted payload at "${payloadEntry}"; kdna source-pack only supports standard payload.kdnab containers`,
      meta,
    );
  }

  if (manifest.encryption?.encrypted_entries !== undefined) {
    const entries = manifest.encryption.encrypted_entries;
    if (!Array.isArray(entries) || entries.length !== 1 || entries[0] !== 'payload.kdnab') {
      return refuse(
        'unsupported_protected_container_layout',
        'protected container declares non-standard encrypted_entries; refusing fail-closed before repacking',
        meta,
      );
    }
  }

  const envSlots = inspectSlotCollection(env?.key_slots);
  if (!env || !envSlots) {
    return refuse(
      'unreadable_protection_envelope',
      'could not decode a valid kdna.envelope.aead key_slots table from payload.kdnab; refusing fail-closed before repacking',
      meta,
    );
  }
  if (envSlots.count === 0) {
    return refuse(
      'empty_key_slots',
      'protected envelope declares zero key slots; refusing fail-closed before repacking',
      { ...meta, slot_count: 0 },
    );
  }
  if (envSlots.count !== 1 || !envSlots.classified[0]?.supported) {
    return refuse(
      'unsupported_key_slot',
      'protected envelope did not verify as a single passphrase key slot; refusing fail-closed before repacking',
      meta,
    );
  }

  const slot = envSlots.classified[0];
  return {
    ok: true,
    slotDesc: { slot: slot.slot, kdf_profile: slot.kdf_profile },
    envelope_profile: 'kdna.envelope.aead',
    envelope_profile_version: '0.1.0',
    slot_count: 1,
  };
}

async function openProtectedSource(protectedBytes, passwordBytes, { expectedA, now, slotIndex = 0 } = {}) {
  const clock = now || Date.now;
  try {
    if (!(protectedBytes instanceof Uint8Array) || protectedBytes.length === 0 || !(passwordBytes instanceof Uint8Array) || passwordBytes.length === 0) {
      return failure('KDNA_PROTECTED_INPUT_INVALID');
    }
    if (protectedBytes.length > MAX_CONTAINER_BYTES) return failure('KDNA_CONTAINER_TOO_LARGE', { limit_bytes: MAX_CONTAINER_BYTES, actual_bytes: protectedBytes.length });
    const probe = inspectProtectionProbe(protectedBytes);
    if (probe.invalid_reason) return failure('KDNA_CONTAINER_INVALID', { reason: probe.invalid_reason });
    if (probe.reason === 'duplicate_manifest' || probe.reason === 'unreadable_manifest' || probe.reason === 'corrupt_manifest' || probe.reason === 'unreadable_payload') {
      return failure('KDNA_CONTAINER_INVALID', { reason: probe.reason });
    }
    if (!probe.protected) return failure('KDNA_NOT_PROTECTED');
    const source = getSource();
    const A = expectedA || digestOf(protectedBytes);
    const authority = source.createNativeSourceOperationAuthority(() => true);
    const openReq = source.admitSourceOperationRequest({
      request_id: 'cli:' + randomUUID(),
      tuple: binding.tuple,
      operation: 'open_protected_source',
      expected_A: A,
      timeout_ms: 60000,
      signature_policy: NO_SIGNATURE,
    });
    if (openReq.status !== 'admitted_request') return openReq;
    const contextId = 'ctx:' + randomUUID(), epoch = 'process:' + process.pid;
    let unlocked = null, expiresAt = null, lastMs = 0;
    const host = source.createTrustedProtectedSectionSourceHost({
      observe() {
        const at = Math.max(clock(), lastMs);
        lastMs = at;
        if (expiresAt === null) expiresAt = at + 60000;
        return {
          context_id: contextId,
          epoch,
          asset_digest: A,
          permission: 'allowed',
          scope: 'complete_source',
          current_ms: at,
          expires_at_ms: expiresAt,
          revoked: false,
        };
      },
      async deliver(bundle) {
        unlocked = bundle;
        return true;
      },
    });
    const opened = await source.withProtectedSectionSourceNode(
      protectedBytes,
      openReq.request,
      authority,
      { credential: { kind: 'password', password: new Uint8Array(passwordBytes), slotIndex }, signaturePolicy: NO_SIGNATURE },
      { kind: 'local', clock },
      host,
    );
    if (opened.status !== 'source_delivered' || !unlocked) return opened;
    return { status: 'source_opened', source: unlocked, receipt: opened.receipt, source_identity: opened.source_identity };
  } catch {
    return failure('KDNA_PROTECTED_UNAVAILABLE');
  }
}

async function packProtectedSource(protectedBytes, passwordBytes, editsInput, { expectedA, now, slotIndex = 0, prepareEdits = null } = {}) {
  const clock = now || Date.now;
  try {
    if (!(protectedBytes instanceof Uint8Array) || protectedBytes.length === 0 || !(passwordBytes instanceof Uint8Array) || passwordBytes.length === 0) {
      return failure('KDNA_PROTECTED_INPUT_INVALID');
    }
    if (protectedBytes.length > MAX_CONTAINER_BYTES) return failure('KDNA_CONTAINER_TOO_LARGE', { limit_bytes: MAX_CONTAINER_BYTES, actual_bytes: protectedBytes.length });
    if (!isProtectedBytes(protectedBytes)) return failure('KDNA_NOT_PROTECTED');
    const compatibility = inspectProtectedSourcePackCompatibility(protectedBytes);
    if (!compatibility.ok) {
      return failure(compatibility.code, {
        reason: compatibility.reason,
        protection_envelope: compatibility.protection_envelope,
        next: compatibility.next,
      });
    }
    const source = getSource();
    const A = expectedA || digestOf(protectedBytes);
    const authority = source.createNativeSourceOperationAuthority(() => true);
    const openReq = source.admitSourceOperationRequest({
      request_id: 'cli:' + randomUUID(),
      tuple: binding.tuple,
      operation: 'open_protected_source',
      expected_A: A,
      timeout_ms: 60000,
      signature_policy: NO_SIGNATURE,
    });
    if (openReq.status !== 'admitted_request') return openReq;
    const slotDesc = compatibility.slotDesc;
    const contextId = 'ctx:' + randomUUID(), epoch = 'process:' + process.pid;
    let expiresAt = null, lastMs = 0, revisionOutcome = null, originalPayload = null, preparedMeta = null;
    const host = source.createTrustedProtectedSectionSourceHost({
      observe() {
        const at = Math.max(clock(), lastMs);
        lastMs = at;
        if (expiresAt === null) expiresAt = at + 60000;
        return {
          context_id: contextId,
          epoch,
          asset_digest: A,
          permission: 'allowed',
          scope: 'complete_source',
          current_ms: at,
          expires_at_ms: expiresAt,
          revoked: false,
        };
      },
      async deliver(bundle, _token, revisionContext) {
        originalPayload = structuredClone(bundle.payload);
        let effectiveEdits = structuredClone(editsInput);
        // Preserve protected manifest wrapper keys if the caller edited a subset or left them intact.
        if (effectiveEdits?.manifest && bundle?.manifest) {
          for (const k of ['format_version', 'payload', 'representation_profile', 'encryption', 'entitlement', 'access', 'runtime']) {
            if (!Object.hasOwn(effectiveEdits.manifest, k) && Object.hasOwn(bundle.manifest, k)) {
              effectiveEdits.manifest[k] = structuredClone(bundle.manifest[k]);
            }
          }
        }
        if (typeof prepareEdits === 'function') {
          preparedMeta = prepareEdits(originalPayload, effectiveEdits, bundle);
          if (preparedMeta?.edits) effectiveEdits = preparedMeta.edits;
        }
        const hasChecksums = Boolean(
          (Array.isArray(bundle.original_inventory) && bundle.original_inventory.some(r => r?.name === 'checksums.json'))
          || (Array.isArray(bundle.original_members) && bundle.original_members.some(r => r?.name === 'checksums.json')),
        );
        const policy = {
          kind: 'password',
          asset_uid: (effectiveEdits?.manifest ?? bundle.manifest).asset_uid,
          entitlement: { profile: 'password', offline: true },
          slots: [slotDesc],
          checksums: hasChecksums,
          signature: 'none',
        };
        revisionOutcome = await source.produceProtectedSectionSourceRevision(
          revisionContext,
          effectiveEdits,
          policy,
          () => ({ passwords: [{ slot: slotDesc.slot, password: new Uint8Array(passwordBytes) }] }),
        );
        return true;
      },
    });
    const opened = await source.withProtectedSectionSourceNode(
      protectedBytes,
      openReq.request,
      authority,
      { credential: { kind: 'password', password: new Uint8Array(passwordBytes), slotIndex }, signaturePolicy: NO_SIGNATURE },
      { kind: 'local', clock },
      host,
    );
    if (opened.status !== 'source_delivered') return opened;
    if (!revisionOutcome || revisionOutcome.status !== 'revision_produced') {
      return revisionOutcome ?? failure('KDNA_PROTECTED_REVISION_FAILED');
    }
    return {
      status: 'produced',
      bytes: revisionOutcome.bytes,
      evidence: revisionOutcome.evidence,
      original_payload: originalPayload,
      prepared_meta: preparedMeta,
    };
  } catch {
    return failure('KDNA_PROTECTED_UNAVAILABLE');
  }
}

// ---- admit + read ------------------------------------------------------------------
function wholeRequest() {
  return getSections().admitProtectedPayloadRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: 1048576, mode: 'whole_asset', selection: null, handle: null });
}
async function admitProtectedWithPassword(bytes, passwordBytes, { now, slotIndex = 0 } = {}) {
  const clock = now || Date.now;
  const sections = getSections(), read = getRead();
  let operation = null;
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || !(passwordBytes instanceof Uint8Array) || passwordBytes.length === 0) return failure('KDNA_PROTECTED_INPUT_INVALID');
    if (bytes.length > MAX_CONTAINER_BYTES) return failure('KDNA_CONTAINER_TOO_LARGE', { limit_bytes: MAX_CONTAINER_BYTES, actual_bytes: bytes.length });
    const probe = inspectProtectionProbe(bytes);
    if (probe.invalid_reason) return failure('KDNA_CONTAINER_INVALID', { reason: probe.invalid_reason });
    if (probe.reason === 'duplicate_manifest') return failure('KDNA_CONTAINER_INVALID', { reason: 'duplicate_manifest' });
    const request = wholeRequest();
    if (request.channel !== 'admitted_request') return failure('KDNA_PROTECTED_REQUEST_REJECTED');
    const authority = sections.createProtectedPayloadReadAuthority(() => true);
    const admission = await sections.admitProtectedSectionNode(bytes, request.request, authority,
      { credential: { kind: 'password', password: new Uint8Array(passwordBytes), slotIndex }, signaturePolicy: NO_SIGNATURE }, { kind: 'local', clock });
    if (admission.status !== 'accepted') return coreFailure(admission, 'KDNA_PROTECTED_ADMISSION_FAILED');
    operation = admission.operation;
    const view = sections.inspectProtectedPayloadSnapshot(admission.snapshot);
    if (!view) { sections.disposeProtectedSectionOperation(operation); return failure('READ_SNAPSHOT_UNATTESTED'); }
    // One trusted host per admitted protected operation preserves issued expansion handles
    // across whole_asset/exact_selection -> expand calls within the same session while
    // keeping cross-operation / cross-process isolation intact.
    const observe = context => {
      const at = clock(), b = context.binding;
      return { host_id: 'kdna-cli:local', host_epoch: 'process:' + process.pid, decision_id: 'decision:' + context.request.request_id,
        request_id: context.request.request_id, snapshot_id: b.snapshot_id, A: b.A, C: b.C, E: b.E, scope: context.projection_scope.slice(),
        issued_at: at, expires_at: at + 60000, decision: 'allow', policy_id: POLICY_ID, operation_id: b.operation_id,
        capture_id: b.capture_id, request_digest: b.request_digest, read_intent_digest: b.read_intent_digest, tuple: b.tuple, asset: b.asset, current_ms: at };
    };
    let activeDeliver = null;
    const trustedHost = read.createTrustedProtectedPayloadHost({
      observe,
      async deliver(result, prepared) {
        const commit = await read.commitProtectedSectionTransport(operation, prepared, { observeScope: observe, commit: () => true });
        if (activeDeliver) activeDeliver({ result, commit });
        return commit.status === 'committed';
      },
    });
    let disposed = false;
    return { status: 'accepted', view, snapshot: admission.snapshot, operation, receipt: admission.receipt, clock,
      trustedHost, setActiveDeliver(fn) { activeDeliver = fn; },
      dispose() { if (!disposed) { disposed = true; activeDeliver = null; try { sections.disposeProtectedSectionOperation(operation); } catch { /* already released */ } } } };
  } catch {
    if (operation) { try { sections.disposeProtectedSectionOperation(operation); } catch { /* ignore */ } }
    return failure('KDNA_PROTECTED_UNAVAILABLE');
  }
}

// request: {mode, budget_bytes?, selection?: {asset_id, asset_version, judgment_ids}, handle?}
async function readProtected(admitted, request = {}) {
  if (!admitted || admitted.status !== 'accepted') return failure('KDNA_PROTECTED_NOT_ADMITTED');
  const sections = getSections(), read = getRead();
  const authority = sections.createProtectedPayloadReadAuthority(() => true);
  let delivered = null;
  try {
    const bound = sections.bindProtectedPayloadRequest(admitted.operation, {
      request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: request.budget_bytes ?? 1048576,
      mode: request.mode || 'whole_asset', selection: ['whole_asset', 'catalog'].includes(request.mode || 'whole_asset') ? null : request.selection,
      handle: request.handle || null });
    if (bound.channel !== 'admitted_request') return bound;
    admitted.setActiveDeliver(entry => { delivered = entry; });
    let outcome;
    try {
      outcome = await read.readProtectedSectionNode(admitted.operation, bound.request, authority, admitted.trustedHost);
    } finally {
      admitted.setActiveDeliver(null);
    }
    if (outcome.status === 'request_failed') return outcome.result;
    if (outcome.status !== 'read_result' || !delivered) return coreFailure(outcome, 'KDNA_PROTECTED_READ_FAILED');
    return delivered.result;
  } catch { return failure('KDNA_PROTECTED_UNAVAILABLE'); }
}

module.exports = {
  protectAsset,
  unprotectAsset,
  openProtectedSource,
  packProtectedSource,
  inspectProtectedSourcePackCompatibility,
  admitProtectedWithPassword,
  readProtected,
  inspectProtectionProbe,
  isProtectedBytes,
  readUnencryptedManifestSummary,
  readPasswordSource,
  readPasswordPrompt,
  parseKeychainSpec,
  parsePasswordCommand,
  resolvePasswordKeychain,
  resolvePasswordCmd,
  POLICY_ID,
  UNSUPPORTED_KEY_SLOT_CODE,
  MAX_CONTAINER_BYTES,
  MAX_ENTRY_BYTES,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_DEFLATE_RATIO,
  MAX_ENVELOPE_DECODE_BYTES,
};
