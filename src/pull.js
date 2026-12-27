'use strict';
const dns = require('node:dns');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const { URL, fileURLToPath } = require('node:url');
const { createHash, randomUUID } = require('node:crypto');
const {
  parseJsonBytes,
  readBoundedFile,
  saveNewAsset,
  isValidPathString,
  isPathInsideRoot,
  validateExplicitFilePath,
  checkDirectoryChainNoSymlinks,
} = require('./authored-input.js');
const {
  parseStrictSemver,
  compareSemver,
  writeAtomicFile,
} = require('./activate.js');
const { isProtectedBytes } = require('./protect.js');
const { SOURCE_PROVENANCE_DEFINITION, fromSemanticValue } = require('./draft.js');
const binding = require('../public-contract-binding.json');

let _sectionsNode = null;
let _sectionsBytesNode = null;
const getSectionsNode = () => _sectionsNode ?? (_sectionsNode = require('@aikdna/kdna-core/sections-node'));
const getSectionsBytesNode = () => _sectionsBytesNode ?? (_sectionsBytesNode = require('@aikdna/kdna-core/sections-bytes-node'));

const DEFAULT_INDEX_URL = 'https://kdnahub.com/index.json';
const INDEX_LIMIT = 5 * 1024 * 1024;
const ASSET_LIMIT = 25 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_URL_LENGTH = 4096;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DEFAULT_HUB_ALLOWED_HOSTS = new Set([
  'kdnahub.com',
  'dl.aikdna.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
]);
const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'metadata',
]);

function checkBlockedIpv4Octets(octets, { allowPrivateIps = false } = {}) {
  if (!Array.isArray(octets) || octets.length !== 4) return 'invalid_ipv4';
  const [a, b] = octets;
  if (a === 0) return 'blocked_unspecified_ip';
  if (a === 127) return 'blocked_loopback_ip';
  if (a === 169 && b === 254) return 'blocked_link_local_metadata_ip';
  if (a === 100 && b >= 64 && b <= 127) return 'blocked_cgnat_metadata_ip';
  if (a >= 224) return 'blocked_reserved_ip';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return allowPrivateIps ? null : 'blocked_private_ip';
  }
  return null;
}

function parseIpv4Octets(host) {
  if (net.isIPv4(host)) {
    return host.split('.').map(n => Number.parseInt(n, 10));
  }
  // Catch obfuscated decimal/hex/octal/shorthand IPv4 forms if any slip past URL canonicalization.
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) {
    const val = host.toLowerCase().startsWith('0x')
      ? Number.parseInt(host.slice(2), 16)
      : host.startsWith('0') && host.length > 1
        ? Number.parseInt(host, 8)
        : Number.parseInt(host, 10);
    if (!Number.isSafeInteger(val) || val < 0 || val > 0xffffffff) return null;
    return [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
  }
  return null;
}

function parseIpv6Groups(rawHost) {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (!host || host.includes('%')) return null;
  let normalized = host;
  // Handle optional dotted-quad IPv4 tail (e.g. ::ffff:169.254.169.254)
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon >= 0 && normalized.slice(lastColon + 1).includes('.')) {
    const tail = normalized.slice(lastColon + 1);
    if (!net.isIPv4(tail)) return null;
    const [a, b, c, d] = tail.split('.').map(n => Number.parseInt(n, 10));
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const full = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function checkBlockedIpv6(rawHost, { allowPrivateIps = false } = {}) {
  const groups = parseIpv6Groups(rawHost);
  if (!groups) return 'invalid_ipv6';
  const allZero = groups.every(g => g === 0);
  if (allZero) return 'blocked_unspecified_ipv6';
  const isLoopback = groups.slice(0, 7).every(g => g === 0) && groups[7] === 1;
  if (isLoopback) return 'blocked_loopback_ipv6';
  // Permanently block AWS EC2 IPv6 IMDS/instance metadata range (fd00:ec2::254 etc.)
  // even when --allow-private-index permits enterprise ULA fc00::/7.
  if (groups[0] === 0xfd00 && groups[1] === 0x0ec2) return 'blocked_cloud_metadata_ipv6';
  if ((groups[0] & 0xfe00) === 0xfc00) {
    return allowPrivateIps ? null : 'blocked_private_ipv6';
  }
  if ((groups[0] & 0xffc0) === 0xfe80) return 'blocked_link_local_ipv6';
  if ((groups[0] & 0xff00) === 0xff00) return 'blocked_multicast_ipv6';
  const isIpv4Mapped = groups.slice(0, 5).every(g => g === 0) && groups[5] === 0xffff;
  const isIpv4Compat = groups.slice(0, 6).every(g => g === 0);
  const isSiit = groups.slice(0, 4).every(g => g === 0) && groups[4] === 0xffff && groups[5] === 0;
  const isNat64 = groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every(g => g === 0);
  if (isIpv4Mapped || isIpv4Compat || isSiit || isNat64) {
    const octets = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    const v4Reason = checkBlockedIpv4Octets(octets, { allowPrivateIps: false });
    if (v4Reason) return v4Reason;
  }
  if (groups[0] === 0x2002) {
    const octets = [groups[1] >> 8, groups[1] & 0xff, groups[2] >> 8, groups[2] & 0xff];
    const v4Reason = checkBlockedIpv4Octets(octets, { allowPrivateIps: false });
    if (v4Reason) return v4Reason;
  }
  return null;
}

function trimTrailingDots(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 46 /* '.' */) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function stripHostnameBrackets(rawHostname) {
  const stripped = trimTrailingDots(String(rawHostname || '').trim().toLowerCase());
  return stripped.startsWith('[') && stripped.endsWith(']') ? stripped.slice(1, -1) : stripped;
}

function hasObfuscatedRawIpv4Host(rawUrl) {
  const schemeEnd = rawUrl.indexOf('://');
  if (schemeEnd === -1) return false;
  const authStart = schemeEnd + 3;
  let authEnd = rawUrl.length;
  for (let i = authStart; i < rawUrl.length; i += 1) {
    const ch = rawUrl[i];
    if (ch === '/' || ch === '?' || ch === '#') { authEnd = i; break; }
  }
  let auth = rawUrl.slice(authStart, authEnd);
  const atIdx = auth.lastIndexOf('@');
  if (atIdx !== -1) auth = auth.slice(atIdx + 1);
  if (!auth || auth.startsWith('[')) return false;
  const colonIdx = auth.indexOf(':');
  const rawHost = trimTrailingDots((colonIdx !== -1 ? auth.slice(0, colonIdx) : auth).trim().toLowerCase());
  if (!rawHost) return false;
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(rawHost)) return true;
  const parts = rawHost.split('.');
  if (parts.length >= 2 && parts.length <= 4 && parts.every(p => /^(?:0x[0-9a-f]+|\d+)$/i.test(p))) {
    if (parts.length !== 4) return true;
    if (parts.some(p => /^0x/i.test(p) || (p.length > 1 && p.startsWith('0')))) return true;
  }
  return false;
}

function classifyRemoteHost(rawHostname, { allowPrivateIps = false } = {}) {
  if (typeof rawHostname !== 'string' || rawHostname.length === 0) {
    return { blocked: true, reason: 'invalid_hostname' };
  }
  const stripped = trimTrailingDots(rawHostname.trim().toLowerCase());
  const unbracketed = stripHostnameBrackets(rawHostname);
  if (!unbracketed || /[\s%\u0000-\u001f\u007f]/.test(unbracketed)) {
    return { blocked: true, reason: 'invalid_hostname' };
  }
  if (unbracketed === 'aikdna.cn' || unbracketed.endsWith('.aikdna.cn')) {
    return { blocked: true, reason: 'blocked_cn_binary_host' };
  }
  if (unbracketed === 'localhost' || unbracketed.endsWith('.localhost') || BLOCKED_METADATA_HOSTS.has(unbracketed)) {
    return { blocked: true, reason: 'blocked_local_or_metadata_host' };
  }
  if (stripped.startsWith('[') || unbracketed.includes(':')) {
    const v6Reason = checkBlockedIpv6(unbracketed, { allowPrivateIps });
    if (v6Reason) return { blocked: true, reason: v6Reason };
    return { blocked: false, host: unbracketed };
  }
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(unbracketed)) {
    return { blocked: true, reason: 'blocked_obfuscated_ip' };
  }
  const octets = parseIpv4Octets(unbracketed);
  if (octets) {
    const v4Reason = checkBlockedIpv4Octets(octets, { allowPrivateIps });
    if (v4Reason) return { blocked: true, reason: v4Reason };
    return { blocked: false, host: unbracketed };
  }
  return { blocked: false, host: unbracketed };
}

function classifyResolvedIpAddress(rawAddress, { allowPrivateIps = false } = {}) {
  if (typeof rawAddress !== 'string' || rawAddress.trim() === '') {
    return { blocked: true, reason: 'invalid_resolved_ip' };
  }
  const cleaned = stripHostnameBrackets(rawAddress);
  if (!cleaned || cleaned.includes('%')) {
    return { blocked: true, reason: 'blocked_link_local_zone_ip' };
  }
  const family = net.isIP(cleaned);
  if (family === 4) {
    const octets = cleaned.split('.').map(n => Number.parseInt(n, 10));
    const reason = checkBlockedIpv4Octets(octets, { allowPrivateIps });
    return reason
      ? { blocked: true, reason, family: 4, address: cleaned }
      : { blocked: false, family: 4, address: cleaned };
  }
  if (family === 6) {
    const reason = checkBlockedIpv6(cleaned, { allowPrivateIps });
    return reason
      ? { blocked: true, reason, family: 6, address: cleaned }
      : { blocked: false, family: 6, address: cleaned };
  }
  return { blocked: true, reason: 'invalid_resolved_ip' };
}

function isLoopbackResolvedIp(addrCheck) {
  return Boolean(
    addrCheck &&
    addrCheck.blocked &&
    (addrCheck.reason === 'blocked_loopback_ip' || addrCheck.reason === 'blocked_loopback_ipv6'),
  );
}

const defaultDnsLookup = (hostname, opts) => dns.promises.lookup(hostname, opts);

async function resolveAndValidateRemoteAddresses(urlString, dnsLookupImpl, { allowPrivateIps = false } = {}) {
  const parsed = new URL(urlString);
  const unbracketed = stripHostnameBrackets(parsed.hostname);
  const literalFamily = net.isIP(unbracketed);
  if (literalFamily !== 0) {
    const ipCheck = classifyResolvedIpAddress(unbracketed, { allowPrivateIps: parsed.protocol === 'https:' && allowPrivateIps });
    if (parsed.protocol === 'http:') {
      if (!isLoopbackResolvedIp(ipCheck)) {
        throw Object.assign(new Error(`Refused non-loopback HTTP address "${unbracketed}" (${ipCheck.reason}).`), {
          pullCode: 'KDNA_PULL_INSECURE_TRANSPORT',
          url: urlString,
          detail: { reason: ipCheck.reason, address: unbracketed },
        });
      }
      return [{ address: ipCheck.address, family: ipCheck.family }];
    }
    if (ipCheck.blocked) {
      throw Object.assign(new Error(`Refused HTTPS address "${unbracketed}" (${ipCheck.reason}).`), {
        pullCode: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: urlString,
        detail: { reason: ipCheck.reason, address: unbracketed },
      });
    }
    return [{ address: ipCheck.address, family: ipCheck.family }];
  }

  if (typeof dnsLookupImpl !== 'function') {
    return null;
  }

  let rawRecords;
  try {
    rawRecords = await dnsLookupImpl(unbracketed, { all: true, verbatim: true });
  } catch (err) {
    throw Object.assign(new Error(`DNS lookup failed for "${unbracketed}": ${err?.message || 'lookup_error'}`), {
      pullCode: 'KDNA_PULL_FETCH_FAILED',
      url: urlString,
      detail: { reason: 'dns_lookup_failed' },
    });
  }

  const records = Array.isArray(rawRecords)
    ? rawRecords
    : (rawRecords && typeof rawRecords === 'object' ? [rawRecords] : []);
  if (records.length === 0) {
    throw Object.assign(new Error(`DNS lookup returned no addresses for "${unbracketed}".`), {
      pullCode: 'KDNA_PULL_FETCH_FAILED',
      url: urlString,
      detail: { reason: 'dns_lookup_empty' },
    });
  }

  const validated = [];
  for (const record of records) {
    const rawAddr = record && typeof record === 'object' ? record.address : record;
    const addrCheck = classifyResolvedIpAddress(rawAddr, { allowPrivateIps: parsed.protocol === 'https:' && allowPrivateIps });
    if (parsed.protocol === 'http:') {
      if (!isLoopbackResolvedIp(addrCheck)) {
        throw Object.assign(
          new Error(`Refused HTTP loopback host "${unbracketed}" resolving to non-loopback address "${String(rawAddr ?? '')}" (${addrCheck.reason}).`),
          {
            pullCode: 'KDNA_PULL_INSECURE_TRANSPORT',
            url: urlString,
            detail: { reason: 'blocked_dns_resolved_ip', blocked_reason: addrCheck.reason, address: addrCheck.address ?? null },
          },
        );
      }
      validated.push({ address: addrCheck.address, family: addrCheck.family });
      continue;
    }
    if (addrCheck.blocked) {
      throw Object.assign(
        new Error(`Refused HTTPS host "${unbracketed}": DNS resolved to blocked address "${String(rawAddr ?? '')}" (${addrCheck.reason}).`),
        {
          pullCode: 'KDNA_PULL_INSECURE_TRANSPORT',
          url: urlString,
          detail: { reason: 'blocked_dns_resolved_ip', blocked_reason: addrCheck.reason, address: addrCheck.address ?? null },
        },
      );
    }
    validated.push({ address: addrCheck.address, family: addrCheck.family });
  }

  return validated;
}

function createPinnedLookup(validatedAddresses) {
  return (hostname, options, callback) => {
    let opts = options;
    let cb = callback;
    if (typeof opts === 'function') {
      cb = opts;
      opts = {};
    }
    const requestedFamily = opts && (opts.family === 4 || opts.family === 6) ? opts.family : 0;
    const candidates = requestedFamily
      ? validatedAddresses.filter(entry => entry.family === requestedFamily)
      : validatedAddresses;
    if (candidates.length === 0) {
      const err = new Error(`No pre-validated IPv${requestedFamily} address available for ${hostname}`);
      err.code = 'ENOTFOUND';
      cb(err);
      return;
    }
    if (opts && opts.all) {
      cb(null, candidates.map(entry => ({ address: entry.address, family: entry.family })));
      return;
    }
    cb(null, candidates[0].address, candidates[0].family);
  };
}

function fetchHttpsWithPinnedAddresses(urlString, validatedAddresses, { signal, headers, requestImpl = https.request }) {
  const parsed = new URL(urlString);
  const unbracketed = stripHostnameBrackets(parsed.hostname);
  const pinnedLookup = createPinnedLookup(validatedAddresses);

  return new Promise((resolve, reject) => {
    let settled = false;
    const reqOpts = {
      method: 'GET',
      lookup: pinnedLookup,
      signal,
      headers,
    };
    if (net.isIP(unbracketed) === 0) {
      reqOpts.servername = unbracketed;
    }
    const req = requestImpl(parsed, reqOpts, (res) => {
      if (settled) return;
      settled = true;
      const status = res.statusCode || 0;
      resolve({
        status,
        ok: status >= 200 && status < 300,
        headers: {
          get(name) {
            const val = res.headers?.[String(name).toLowerCase()];
            if (Array.isArray(val)) return val.join(', ');
            return val === undefined || val === null ? null : String(val);
          },
        },
        body: Object.assign(res, {
          cancel: async () => {
            try { res.destroy(); } catch { /* ignore */ }
          },
        }),
        async arrayBuffer() {
          const chunks = [];
          for await (const chunk of res) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const buf = Buffer.concat(chunks);
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      });
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.end();
  });
}

function rejectPull(code, detail = {}) {
  return {
    status: 'rejected',
    code,
    ...detail,
    action_authorized: false,
  };
}

function normalizeSha256Hex(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const hex = trimmed.startsWith('sha256:') ? trimmed.slice('sha256:'.length) : trimmed;
  if (!SHA256_HEX_RE.test(hex)) return null;
  return hex.toLowerCase();
}

function parsePullTarget(rawTarget) {
  if (typeof rawTarget !== 'string' || rawTarget.length === 0 || /\s|\0|\\/.test(rawTarget)) {
    return null;
  }
  if (rawTarget.includes('..')) return null;
  const parts = rawTarget.split('/');
  if (parts.length === 1) {
    if (!SEGMENT_RE.test(parts[0])) return null;
    return { owner: null, slug: parts[0] };
  }
  if (parts.length === 2) {
    if (!SEGMENT_RE.test(parts[0]) || !SEGMENT_RE.test(parts[1])) return null;
    return { owner: parts[0], slug: parts[1] };
  }
  return null;
}

function isLocalPathCandidate(raw) {
  if (typeof raw !== 'string' || !isValidPathString(raw)) return false;
  if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('\\\\')) return true;
  return !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
}

function validatePullTransportUrl(rawLocation, {
  allowLocalTestSources = false,
  allowLocalFiles = allowLocalTestSources,
  enforceDefaultHostAllowlist = !allowLocalTestSources,
  allowPrivateIps = false,
  baseLocalDir = null,
} = {}) {
  if (typeof rawLocation !== 'string' || !isValidPathString(rawLocation) || rawLocation.length > MAX_URL_LENGTH) {
    return { ok: false, code: 'KDNA_PULL_INSECURE_TRANSPORT', reason: 'invalid_url_or_path' };
  }
  const trimmed = rawLocation.trim();

  if (isLocalPathCandidate(trimmed)) {
    if (!allowLocalFiles) {
      return {
        ok: false,
        code: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: trimmed,
        reason: 'local_path_not_allowed_without_local_index',
        message: 'Local file paths are only permitted when explicitly testing via a local --index-url.',
      };
    }
    const resolved = baseLocalDir ? path.resolve(baseLocalDir, trimmed) : path.resolve(trimmed);
    if (baseLocalDir && !isPathInsideRoot(baseLocalDir, resolved)) {
      return {
        ok: false,
        code: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: trimmed,
        reason: 'relative_path_escapes_index_dir',
        message: 'Relative artifact path inside local index escapes the index directory.',
      };
    }
    return { ok: true, kind: 'file', filePath: resolved, displayUrl: resolved };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, code: 'KDNA_PULL_INSECURE_TRANSPORT', url: trimmed, reason: 'malformed_url' };
  }

  if (parsed.protocol === 'https:') {
    if (parsed.username || parsed.password) {
      return { ok: false, code: 'KDNA_PULL_INSECURE_TRANSPORT', url: parsed.origin + parsed.pathname, reason: 'credentials_in_url_forbidden' };
    }
    if (hasObfuscatedRawIpv4Host(trimmed)) {
      return {
        ok: false,
        code: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: parsed.origin + parsed.pathname,
        reason: 'blocked_obfuscated_ip',
        message: `Refused obfuscated IPv4 HTTPS host "${parsed.hostname}" (blocked_obfuscated_ip).`,
      };
    }
    const effectiveAllowPrivateIps = Boolean(allowPrivateIps && !enforceDefaultHostAllowlist);
    const hostCheck = classifyRemoteHost(parsed.hostname, { allowPrivateIps: effectiveAllowPrivateIps });
    if (hostCheck.blocked) {
      return {
        ok: false,
        code: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: parsed.origin + parsed.pathname,
        reason: hostCheck.reason,
        message: `Refused HTTPS host "${parsed.hostname}" (${hostCheck.reason}).`,
      };
    }
    if (enforceDefaultHostAllowlist && !DEFAULT_HUB_ALLOWED_HOSTS.has(hostCheck.host)) {
      return {
        ok: false,
        code: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: parsed.origin + parsed.pathname,
        reason: 'host_not_allowlisted',
        message: `HTTPS host "${hostCheck.host}" is not in the default KDNA hub allowlist; pass an explicit --index-url for custom enterprise hubs.`,
      };
    }
    return { ok: true, kind: 'http', url: parsed.toString(), displayUrl: parsed.toString() };
  }

  if (parsed.protocol === 'http:') {
    if (!allowLocalTestSources || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return {
        ok: false,
        code: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: parsed.toString(),
        reason: 'insecure_http_forbidden',
        message: 'Remote URLs must use https:// (http:// is permitted only for loopback 127.0.0.1/localhost/[::1] when explicitly testing via --index-url).',
      };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, code: 'KDNA_PULL_INSECURE_TRANSPORT', url: parsed.origin + parsed.pathname, reason: 'credentials_in_url_forbidden' };
    }
    return { ok: true, kind: 'http', url: parsed.toString(), displayUrl: parsed.toString() };
  }

  if (parsed.protocol === 'file:') {
    if (!allowLocalFiles) {
      return {
        ok: false,
        code: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: parsed.toString(),
        reason: 'file_url_not_allowed_with_remote_index',
        message: 'file:// URLs are permitted only when explicitly testing via a local file --index-url.',
      };
    }
    let filePath;
    try {
      filePath = fileURLToPath(parsed);
    } catch {
      return { ok: false, code: 'KDNA_PULL_INSECURE_TRANSPORT', url: parsed.toString(), reason: 'invalid_file_url' };
    }
    if (baseLocalDir && !isPathInsideRoot(baseLocalDir, filePath)) {
      return {
        ok: false,
        code: 'KDNA_PULL_INSECURE_TRANSPORT',
        url: parsed.toString(),
        reason: 'file_url_escapes_index_dir',
      };
    }
    return { ok: true, kind: 'file', filePath, displayUrl: parsed.toString() };
  }

  return {
    ok: false,
    code: 'KDNA_PULL_INSECURE_TRANSPORT',
    url: parsed.toString(),
    reason: 'unsupported_scheme',
    message: `Unsupported URL scheme "${parsed.protocol}"; only https:// is allowed by default.`,
  };
}

async function fetchUrlResponseWithRedirects(
  startUrl,
  transportOpts,
  fetchImpl,
  assertActive,
  { dnsLookupImpl = null, httpsRequestImpl = https.request } = {},
) {
  const effectiveDnsLookup = typeof dnsLookupImpl === 'function'
    ? dnsLookupImpl
    : (fetchImpl === globalThis.fetch ? defaultDnsLookup : null);
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertActive();
    const check = validatePullTransportUrl(currentUrl, transportOpts);
    if (!check.ok || check.kind !== 'http') {
      throw Object.assign(new Error(check.message || check.reason || 'insecure redirect'), {
        pullCode: 'KDNA_PULL_INSECURE_TRANSPORT',
        detail: check,
      });
    }
    const allowPrivateIps = Boolean(transportOpts?.allowPrivateIps && !transportOpts?.enforceDefaultHostAllowlist);
    const resolvedAddresses = await resolveAndValidateRemoteAddresses(check.url, effectiveDnsLookup, { allowPrivateIps });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const requestHeaders = {
      accept: 'application/json, application/octet-stream;q=0.9, */*;q=0.8',
      'user-agent': 'kdna-cli',
    };
    let response;
    try {
      const usePinnedHttps = check.url.startsWith('https://')
        && Array.isArray(resolvedAddresses)
        && resolvedAddresses.length > 0
        && (fetchImpl === globalThis.fetch || typeof httpsRequestImpl === 'function' && httpsRequestImpl !== https.request);
      if (usePinnedHttps) {
        response = await fetchHttpsWithPinnedAddresses(check.url, resolvedAddresses, {
          signal: controller.signal,
          headers: requestHeaders,
          requestImpl: httpsRequestImpl,
        });
      } else {
        response = await fetchImpl(check.url, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: requestHeaders,
        });
      }
    } catch (err) {
      if (err?.pullCode) throw err;
      throw Object.assign(new Error(err?.message || 'network_error'), {
        pullCode: 'KDNA_PULL_FETCH_FAILED',
        url: check.url,
      });
    } finally {
      clearTimeout(timer);
    }
    assertActive();
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      try { await response.body?.cancel?.(); } catch { /* ignore */ }
      const location = response.headers?.get?.('location');
      if (!location) {
        throw Object.assign(new Error(`HTTP ${response.status} redirect without Location header`), {
          pullCode: 'KDNA_PULL_FETCH_FAILED',
          url: check.url,
        });
      }
      currentUrl = new URL(location, check.url).toString();
      continue;
    }
    if (!response.ok) {
      try { await response.body?.cancel?.(); } catch { /* ignore */ }
      throw Object.assign(new Error(`HTTP ${response.status}`), {
        pullCode: 'KDNA_PULL_FETCH_FAILED',
        httpStatus: response.status,
        url: check.url,
      });
    }
    return { response, finalUrl: check.url };
  }
  throw Object.assign(new Error(`Too many redirects (>${MAX_REDIRECTS})`), {
    pullCode: 'KDNA_PULL_FETCH_FAILED',
    url: startUrl,
  });
}

async function readBoundedResponseBuffer(response, maxBytes, assertActive) {
  const lenHeader = response.headers?.get?.('content-length');
  if (lenHeader !== null && lenHeader !== undefined && lenHeader !== '') {
    const declared = Number(lenHeader);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes) {
      try { await response.body?.cancel?.(); } catch { /* ignore */ }
      throw Object.assign(new Error(`Response content-length (${lenHeader}) exceeds limit ${maxBytes}`), {
        pullCode: 'KDNA_PULL_FETCH_FAILED',
      });
    }
  }
  if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw Object.assign(new Error(`Response size ${ab.byteLength} exceeds limit ${maxBytes}`), {
        pullCode: 'KDNA_PULL_FETCH_FAILED',
      });
    }
    return Buffer.from(ab);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    assertActive();
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      try { await response.body?.cancel?.(); } catch { /* ignore */ }
      throw Object.assign(new Error(`Response size exceeds limit ${maxBytes} bytes`), {
        pullCode: 'KDNA_PULL_FETCH_FAILED',
      });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

async function streamResponseToTempFile(response, tmpPath, maxBytes, assertActive) {
  const lenHeader = response.headers?.get?.('content-length');
  if (lenHeader !== null && lenHeader !== undefined && lenHeader !== '') {
    const declared = Number(lenHeader);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes) {
      try { await response.body?.cancel?.(); } catch { /* ignore */ }
      throw Object.assign(new Error(`Artifact content-length (${lenHeader}) exceeds 25 MiB limit`), {
        pullCode: 'KDNA_PULL_FETCH_FAILED',
      });
    }
  }
  const hash = createHash('sha256');
  let total = 0;
  const fh = await fs.promises.open(tmpPath, 'wx', 0o600);
  try {
    if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') {
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length > maxBytes) {
        throw Object.assign(new Error(`Artifact size ${buf.length} exceeds limit ${maxBytes}`), {
          pullCode: 'KDNA_PULL_FETCH_FAILED',
        });
      }
      hash.update(buf);
      await fh.writeFile(buf);
      total = buf.length;
    } else {
      for await (const chunk of response.body) {
        assertActive();
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
          try { await response.body?.cancel?.(); } catch { /* ignore */ }
          throw Object.assign(new Error(`Artifact size exceeds limit ${maxBytes} bytes`), {
            pullCode: 'KDNA_PULL_FETCH_FAILED',
          });
        }
        if (buf.length > 0) {
          hash.update(buf);
          await fh.writeFile(buf);
        }
      }
    }
    await fh.sync();
  } finally {
    await fh.close().catch(() => undefined);
  }
  return { bytesCount: total, sha256Hex: hash.digest('hex') };
}

function sanitizeIndexFilename(rawName, fallbackName) {
  const candidate = (typeof rawName === 'string' && rawName.trim() !== '') ? rawName.trim() : fallbackName;
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.includes('\0')
    || candidate.includes('/') || candidate.includes('\\') || candidate.includes('..')
    || !candidate.endsWith('.kdna') || candidate === '.kdna') {
    return null;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,190}\.kdna$/.test(candidate)) return null;
  return candidate;
}

function resolveHubAsset(indexObj, { target, version = null, lang = null }) {
  if (!indexObj || typeof indexObj !== 'object' || Array.isArray(indexObj) || !Array.isArray(indexObj.assets)) {
    return {
      ok: false,
      code: 'KDNA_PULL_INVALID_INDEX',
      message: 'Hub index must be a JSON object containing an assets[] array.',
    };
  }
  if (indexObj.schema !== undefined && indexObj.schema !== 'kdna.hub.index/1') {
    return {
      ok: false,
      code: 'KDNA_PULL_INVALID_INDEX',
      schema: indexObj.schema,
      message: `Unsupported hub index schema "${String(indexObj.schema)}"; expected "kdna.hub.index/1".`,
    };
  }

  let matches = indexObj.assets.filter((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    if (entry.slug !== target.slug) return false;
    if (target.owner !== null && entry.owner !== target.owner) return false;
    return true;
  });

  if (matches.length === 0) {
    return {
      ok: false,
      code: 'KDNA_PULL_NOT_FOUND',
      requested: target.owner ? `${target.owner}/${target.slug}` : target.slug,
      message: `No asset matching "${target.owner ? `${target.owner}/${target.slug}` : target.slug}" was found in the hub index.`,
    };
  }

  if (target.owner === null) {
    const distinctOwners = [...new Set(matches.map(m => (typeof m.owner === 'string' ? m.owner : '')))];
    if (distinctOwners.length > 1) {
      return {
        ok: false,
        code: 'KDNA_PULL_AMBIGUOUS',
        requested: target.slug,
        candidates: matches.map(m => `${m.owner || '?'}/${m.slug}${m.version ? '@' + m.version : ''}`),
        message: `Slug "${target.slug}" matches multiple owners (${distinctOwners.join(', ')}); specify <owner>/<slug>.`,
      };
    }
  }

  if (version !== null && version !== undefined) {
    matches = matches.filter(m => m.version === version);
    if (matches.length === 0) {
      return {
        ok: false,
        code: 'KDNA_PULL_NOT_FOUND',
        requested: target.owner ? `${target.owner}/${target.slug}@${version}` : `${target.slug}@${version}`,
        message: `Asset "${target.slug}" version "${version}" was not found in the hub index.`,
      };
    }
  }

  // Filter out retired/inactive unless only inactive entries remain, then sort highest SemVer first.
  const activeMatches = matches.filter(m => m.status === undefined || m.status === 'active');
  const pool = activeMatches.length > 0 ? activeMatches : matches;
  pool.sort((a, b) => {
    const cmp = compareSemver(String(b.version || ''), String(a.version || ''));
    return cmp ?? 0;
  });

  if (pool.length > 1) {
    const top = pool[0];
    const sameTop = pool.filter(m => m.version === top.version);
    if (sameTop.length > 1) {
      return {
        ok: false,
        code: 'KDNA_PULL_AMBIGUOUS',
        requested: target.owner ? `${target.owner}/${target.slug}` : target.slug,
        message: `Multiple duplicate entries exist for "${target.slug}@${top.version}".`,
      };
    }
  }

  const asset = pool[0];
  if (typeof asset.slug !== 'string' || typeof asset.version !== 'string' || !parseStrictSemver(asset.version)) {
    return {
      ok: false,
      code: 'KDNA_PULL_INVALID_INDEX',
      message: 'Selected hub asset entry is missing a valid slug or SemVer version.',
    };
  }

  let edition = null;
  let availableLangs = [];
  if (Array.isArray(asset.editions)) {
    if (asset.editions.length === 0) {
      return {
        ok: false,
        code: 'KDNA_PULL_NOT_FOUND',
        message: `Asset "${asset.owner ? asset.owner + '/' : ''}${asset.slug}@${asset.version}" declares zero downloadable editions.`,
      };
    }
    availableLangs = asset.editions.map(e => e?.lang).filter(l => typeof l === 'string' && l);
    if (lang !== null && lang !== undefined) {
      const exact = asset.editions.filter(e => e?.lang === lang);
      const folded = exact.length > 0
        ? exact
        : asset.editions.filter(e => typeof e?.lang === 'string' && e.lang.toLowerCase() === lang.toLowerCase());
      if (folded.length === 0) {
        return {
          ok: false,
          code: 'KDNA_PULL_NOT_FOUND',
          requested_lang: lang,
          available_langs: availableLangs,
          message: `Edition language "${lang}" not found for "${asset.slug}@${asset.version}" (available: ${availableLangs.join(', ') || 'none'}).`,
        };
      }
      if (folded.length > 1) {
        return {
          ok: false,
          code: 'KDNA_PULL_EDITION_AMBIGUOUS',
          requested_lang: lang,
          available_langs: availableLangs,
          message: `Multiple editions match language "${lang}".`,
        };
      }
      edition = folded[0];
    } else if (asset.editions.length === 1) {
      edition = asset.editions[0];
    } else {
      const enEditions = asset.editions.filter(e => typeof e?.lang === 'string' && e.lang.toLowerCase() === 'en');
      if (enEditions.length === 1) {
        edition = enEditions[0];
      } else {
        return {
          ok: false,
          code: 'KDNA_PULL_EDITION_AMBIGUOUS',
          available_langs: availableLangs,
          message: `Asset "${asset.slug}@${asset.version}" has multiple editions (${availableLangs.join(', ')}); pass --lang <lang>.`,
        };
      }
    }
  } else {
    edition = {
      lang: typeof asset.lang === 'string' ? asset.lang : null,
      filename: asset.filename ?? `${asset.slug}-${asset.version}.kdna`,
      url: asset.url,
      ...(asset.github_fallback_url ? { github_fallback_url: asset.github_fallback_url } : {}),
      sha256: asset.sha256,
      ...(asset.size_bytes !== undefined ? { size_bytes: asset.size_bytes } : {}),
    };
  }

  const sha256Hex = normalizeSha256Hex(edition?.sha256);
  if (!sha256Hex) {
    return {
      ok: false,
      code: 'KDNA_PULL_DIGEST_MISSING',
      asset: `${asset.owner ? asset.owner + '/' : ''}${asset.slug}@${asset.version}`,
      message: 'Hub index entry is missing a valid 64-character SHA-256 digest; refusing unverified download.',
    };
  }

  if (typeof edition?.url !== 'string' || edition.url.trim() === '') {
    return {
      ok: false,
      code: 'KDNA_PULL_INVALID_INDEX',
      message: 'Hub index edition is missing a download URL.',
    };
  }

  const defaultName = `${asset.slug}-${asset.version}${edition.lang ? `.${edition.lang}` : ''}.kdna`;
  const safeFilename = sanitizeIndexFilename(edition.filename, defaultName);
  if (!safeFilename) {
    return {
      ok: false,
      code: 'KDNA_PULL_INVALID_INDEX',
      filename: edition.filename ?? null,
      message: 'Hub index edition filename is unsafe or invalid (must be a plain basename ending in .kdna).',
    };
  }

  return {
    ok: true,
    asset,
    edition,
    sha256Hex,
    safeFilename,
    availableLangs,
  };
}

async function resolvePullDestination({ outOption, dirOption, safeFilename }) {
  if (outOption !== undefined) {
    if (!isValidPathString(outOption) || !outOption.endsWith('.kdna')) {
      return {
        ok: false,
        code: 'KDNA_ARGUMENT_INVALID',
        message: '--out must be a valid file path ending in ".kdna".',
      };
    }
    const resolvedDest = path.resolve(outOption);
    const destDir = path.dirname(resolvedDest);
    const chainCheck = await checkDirectoryChainNoSymlinks(destDir);
    if (!chainCheck.ok) {
      return {
        ok: false,
        code: chainCheck.reason === 'symlink_ancestor' ? 'KDNA_PULL_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
        reason: chainCheck.reason,
        message: chainCheck.reason === 'symlink_ancestor'
          ? 'Parent directory chain of --out contains a symbolic link (symlinks refused).'
          : `Cannot traverse parent directory for --out: ${destDir}`,
      };
    }
    let dirStat;
    try {
      dirStat = await fs.promises.lstat(destDir);
    } catch {
      return {
        ok: false,
        code: 'KDNA_SAVE_FAILED',
        reason: 'target_parent_directory_missing',
        message: `Parent directory for --out does not exist: ${destDir}`,
      };
    }
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return {
        ok: false,
        code: 'KDNA_PULL_SYMLINK_REFUSED',
        message: 'Parent directory of --out must be a real directory (symlinks refused).',
      };
    }
    let existingStat = null;
    try {
      existingStat = await fs.promises.lstat(resolvedDest);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        return { ok: false, code: 'KDNA_SAVE_FAILED', message: `Cannot inspect destination path "${resolvedDest}".` };
      }
    }
    if (existingStat) {
      if (existingStat.isSymbolicLink()) {
        return { ok: false, code: 'KDNA_PULL_SYMLINK_REFUSED', message: `Refusing to write to symbolic link destination "${outOption}".` };
      }
      if (!existingStat.isFile()) {
        return { ok: false, code: 'KDNA_ASSET_INPUT_INVALID', message: `Destination "${outOption}" exists and is not a regular file.` };
      }
    }
    return { ok: true, destDir, destPath: resolvedDest, displayPath: outOption };
  }

  const destDir = dirOption !== undefined ? path.resolve(dirOption) : process.cwd();
  const chainCheck = await checkDirectoryChainNoSymlinks(destDir);
  if (!chainCheck.ok) {
    return {
      ok: false,
      code: chainCheck.reason === 'symlink_ancestor' ? 'KDNA_PULL_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
      reason: chainCheck.reason,
      message: chainCheck.reason === 'symlink_ancestor'
        ? 'Destination --dir parent chain contains a symbolic link (symlinks refused).'
        : `Cannot traverse destination directory "${destDir}".`,
    };
  }
  let dirStat = null;
  try {
    dirStat = await fs.promises.lstat(destDir);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      return { ok: false, code: 'KDNA_SAVE_FAILED', message: `Cannot inspect destination directory "${destDir}".` };
    }
  }
  if (dirStat) {
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ok: false, code: 'KDNA_PULL_SYMLINK_REFUSED', message: 'Destination --dir must be a real directory (symlinks refused).' };
    }
  } else {
    await fs.promises.mkdir(destDir, { recursive: true, mode: 0o755 });
    const afterStat = await fs.promises.lstat(destDir);
    if (afterStat.isSymbolicLink() || !afterStat.isDirectory()) {
      return { ok: false, code: 'KDNA_PULL_SYMLINK_REFUSED', message: 'Destination --dir must be a real directory (symlinks refused).' };
    }
  }

  const resolvedDest = path.join(destDir, safeFilename);
  if (!isPathInsideRoot(destDir, resolvedDest)) {
    return { ok: false, code: 'KDNA_PULL_INVALID_INDEX', message: 'Resolved output path escaped destination directory.' };
  }
  let existingStat = null;
  try {
    existingStat = await fs.promises.lstat(resolvedDest);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      return { ok: false, code: 'KDNA_SAVE_FAILED', message: `Cannot inspect destination path "${resolvedDest}".` };
    }
  }
  if (existingStat) {
    if (existingStat.isSymbolicLink()) {
      return { ok: false, code: 'KDNA_PULL_SYMLINK_REFUSED', message: `Refusing to write to symbolic link destination "${resolvedDest}".` };
    }
    if (!existingStat.isFile()) {
      return { ok: false, code: 'KDNA_ASSET_INPUT_INVALID', message: `Destination "${resolvedDest}" exists and is not a regular file.` };
    }
  }
  const displayPath = dirOption !== undefined ? path.join(dirOption, safeFilename) : safeFilename;
  return { ok: true, destDir, destPath: resolvedDest, displayPath };
}

async function admitDownloadedContainer(tempFilePath, bytes, assertActive) {
  if (isProtectedBytes(bytes)) {
    return {
      ok: false,
      code: 'KDNA_PULL_ADMISSION_FAILED',
      reason: 'protected_container_requires_unlock',
      message: 'Downloaded container is password-protected and cannot be structurally admitted without unlocking.',
    };
  }
  const { admitSectionRequest, createSectionReadAuthority, admitSectionNode, inspectWholeSectionSnapshot } = getSectionsNode();
  const { createNativeSectionByteReadAuthority, admitSectionBytesNode } = getSectionsBytesNode();
  const req = admitSectionRequest({
    request_id: 'cli:' + randomUUID(),
    tuple: binding.tuple,
    budget_bytes: 100000000,
    mode: 'whole_asset',
    selection: null,
    handle: null,
  });
  let admission = await admitSectionNode(tempFilePath, req, createSectionReadAuthority(() => { assertActive(); return true; }));
  assertActive();
  if (admission.status !== 'accepted') {
    const req2 = admitSectionRequest({
      request_id: 'cli:' + randomUUID(),
      tuple: binding.tuple,
      budget_bytes: 100000000,
      mode: 'whole_asset',
      selection: null,
      handle: null,
    });
    admission = await admitSectionBytesNode(bytes, req2, createNativeSectionByteReadAuthority(() => { assertActive(); return true; }));
    assertActive();
  }
  if (admission.status !== 'accepted') {
    return {
      ok: false,
      code: 'KDNA_PULL_ADMISSION_FAILED',
      core_status: admission.status,
      reason: admission.reason ?? null,
      diagnostics: admission.core?.diagnostics ?? admission.diagnostics ?? [],
      message: 'Downloaded file failed KDNA 0.6.0 container structural admission.',
    };
  }
  const view = inspectWholeSectionSnapshot(admission.snapshot);
  if (!view) {
    return {
      ok: false,
      code: 'KDNA_PULL_ADMISSION_FAILED',
      reason: 'READ_SNAPSHOT_UNATTESTED',
      message: 'Downloaded container snapshot could not be attested.',
    };
  }
  return { ok: true, view };
}

async function pullAsset({
  targetSpec,
  indexUrl = undefined,
  allowPrivateIndex = false,
  version = undefined,
  lang = undefined,
  outOption = undefined,
  dirOption = undefined,
  force = false,
  fetchImpl = globalThis.fetch,
  dnsLookupImpl = null,
  httpsRequestImpl = https.request,
  assertActive = () => {},
} = {}) {
  const target = parsePullTarget(targetSpec);
  if (!target) {
    return rejectPull('KDNA_ARGUMENT_INVALID', {
      value: targetSpec ?? null,
      reason: 'invalid_pull_target',
      message: 'Specify `<owner>/<slug>` or `<slug>` using ASCII letters, digits, `.`, `_`, or `-`.',
    });
  }
  if (allowPrivateIndex && indexUrl === undefined) {
    return rejectPull('KDNA_ARGUMENT_INVALID', {
      flag: '--allow-private-index',
      reason: 'allow_private_index_requires_index_url',
      message: '--allow-private-index is only valid when an explicit --index-url is provided.',
    });
  }

  const allowLocalTestSources = indexUrl !== undefined;
  const enforceDefaultHostAllowlist = indexUrl === undefined;
  const allowPrivateIps = Boolean(allowPrivateIndex && indexUrl !== undefined);
  const effectiveIndexUrl = indexUrl !== undefined ? indexUrl : DEFAULT_INDEX_URL;
  const indexTransport = validatePullTransportUrl(effectiveIndexUrl, {
    allowLocalTestSources,
    enforceDefaultHostAllowlist,
    allowPrivateIps,
  });
  if (!indexTransport.ok) {
    return rejectPull(indexTransport.code, {
      index_url: effectiveIndexUrl,
      reason: indexTransport.reason,
      message: indexTransport.message || 'Index URL rejected by transport security policy.',
    });
  }

  let indexBytes;
  let baseLocalDir = null;
  const isRemoteHttpsIndex = indexTransport.kind === 'http' && indexTransport.url.startsWith('https://');
  if (indexTransport.kind === 'file') {
    const checked = validateExplicitFilePath(indexTransport.filePath);
    if (!checked.ok) {
      return rejectPull('KDNA_PULL_INDEX_FAILED', {
        index_url: effectiveIndexUrl,
        reason: checked.reason,
        message: `Cannot read local index file "${indexTransport.filePath}": ${checked.reason}.`,
      });
    }
    try {
      indexBytes = await readBoundedFile(indexTransport.filePath, INDEX_LIMIT, 'KDNA_PULL_INDEX_FAILED', assertActive);
      baseLocalDir = path.dirname(path.resolve(indexTransport.filePath));
    } catch {
      assertActive();
      return rejectPull('KDNA_PULL_INDEX_FAILED', {
        index_url: effectiveIndexUrl,
        reason: 'unreadable_or_over_limit',
        message: `Failed to read bounded index file "${indexTransport.filePath}".`,
      });
    }
  } else {
    if (typeof fetchImpl !== 'function') {
      return rejectPull('KDNA_PULL_FETCH_FAILED', { message: 'Global fetch is unavailable in this Node.js runtime.' });
    }
    try {
      const { response } = await fetchUrlResponseWithRedirects(
        indexTransport.url,
        { allowLocalTestSources: allowLocalTestSources && !isRemoteHttpsIndex, enforceDefaultHostAllowlist, allowPrivateIps },
        fetchImpl,
        assertActive,
        { dnsLookupImpl, httpsRequestImpl },
      );
      indexBytes = await readBoundedResponseBuffer(response, INDEX_LIMIT, assertActive);
    } catch (err) {
      assertActive();
      return rejectPull(err?.pullCode || 'KDNA_PULL_INDEX_FAILED', {
        index_url: effectiveIndexUrl,
        ...(err?.detail?.reason ? { reason: err.detail.reason } : {}),
        ...(err?.httpStatus ? { http_status: err.httpStatus } : {}),
        message: `Failed to fetch hub index from "${effectiveIndexUrl}": ${err?.message || 'error'}.`,
      });
    }
  }

  let indexObj;
  try {
    indexObj = parseJsonBytes(indexBytes);
  } catch {
    return rejectPull('KDNA_PULL_INVALID_INDEX', {
      index_url: effectiveIndexUrl,
      message: 'Hub index is not valid strict UTF-8 JSON.',
    });
  }

  const resolved = resolveHubAsset(indexObj, { target, version, lang });
  if (!resolved.ok) {
    return rejectPull(resolved.code, {
      index_url: effectiveIndexUrl,
      ...resolved,
    });
  }

  const { asset, edition, sha256Hex, safeFilename, availableLangs } = resolved;
  const artifactTransportOpts = {
    allowLocalTestSources: allowLocalTestSources && !isRemoteHttpsIndex,
    allowLocalFiles: indexTransport.kind === 'file',
    enforceDefaultHostAllowlist,
    allowPrivateIps,
    baseLocalDir,
  };

  const candidateUrls = [edition.url, ...(edition.github_fallback_url ? [edition.github_fallback_url] : [])];
  const primaryTransport = validatePullTransportUrl(candidateUrls[0], artifactTransportOpts);
  if (!primaryTransport.ok) {
    return rejectPull(primaryTransport.code, {
      url: candidateUrls[0],
      reason: primaryTransport.reason,
      message: primaryTransport.message || 'Artifact download URL rejected by transport security policy.',
    });
  }

  const dest = await resolvePullDestination({ outOption, dirOption, safeFilename });
  if (!dest.ok) {
    return rejectPull(dest.code, dest);
  }

  const tmpPath = path.join(dest.destDir, `.kdna-pull-${process.pid}-${randomUUID()}.tmp`);
  let downloadResult = null;
  let usedUrl = primaryTransport.displayUrl;

  try {
    if (primaryTransport.kind === 'file') {
      const checked = validateExplicitFilePath(primaryTransport.filePath, {
        ...(baseLocalDir ? { allowedRoot: baseLocalDir } : {}),
      });
      if (!checked.ok) {
        return rejectPull(checked.reason === 'symlink_refused' || checked.reason === 'symlink_escape_refused'
          ? 'KDNA_PULL_SYMLINK_REFUSED'
          : 'KDNA_PULL_FETCH_FAILED', {
          url: primaryTransport.displayUrl,
          reason: checked.reason,
          message: `Refused local artifact path: ${checked.reason}.`,
        });
      }
      const localBytes = await readBoundedFile(primaryTransport.filePath, ASSET_LIMIT, 'KDNA_PULL_FETCH_FAILED', assertActive);
      const fh = await fs.promises.open(tmpPath, 'wx', 0o600);
      try {
        await fh.writeFile(localBytes);
        await fh.sync();
      } finally {
        await fh.close().catch(() => undefined);
      }
      downloadResult = {
        bytesCount: localBytes.length,
        sha256Hex: createHash('sha256').update(localBytes).digest('hex'),
      };
    } else {
      let lastFetchError = null;
      for (let i = 0; i < candidateUrls.length; i += 1) {
        const candidateCheck = validatePullTransportUrl(candidateUrls[i], artifactTransportOpts);
        if (!candidateCheck.ok || candidateCheck.kind !== 'http') {
          if (i === 0) {
            return rejectPull(candidateCheck.code || 'KDNA_PULL_INSECURE_TRANSPORT', candidateCheck);
          }
          continue;
        }
        try {
          const { response, finalUrl } = await fetchUrlResponseWithRedirects(
            candidateCheck.url,
            artifactTransportOpts,
            fetchImpl,
            assertActive,
            { dnsLookupImpl, httpsRequestImpl },
          );
          downloadResult = await streamResponseToTempFile(response, tmpPath, ASSET_LIMIT, assertActive);
          usedUrl = finalUrl;
          lastFetchError = null;
          break;
        } catch (err) {
          lastFetchError = err;
          try { await fs.promises.unlink(tmpPath); } catch { /* ignore */ }
          if (err?.pullCode === 'KDNA_PULL_INSECURE_TRANSPORT') {
            return rejectPull('KDNA_PULL_INSECURE_TRANSPORT', {
              url: candidateUrls[i],
              ...(err?.detail?.reason ? { reason: err.detail.reason } : {}),
              message: err.message,
            });
          }
        }
      }
      if (lastFetchError || !downloadResult) {
        return rejectPull('KDNA_PULL_FETCH_FAILED', {
          url: candidateUrls[0],
          ...(lastFetchError?.httpStatus ? { http_status: lastFetchError.httpStatus } : {}),
          message: `Failed to download artifact: ${lastFetchError?.message || 'unknown_error'}.`,
        });
      }
    }

    assertActive();
    if (Number.isSafeInteger(edition.size_bytes) && edition.size_bytes >= 0 && downloadResult.bytesCount !== edition.size_bytes) {
      return rejectPull('KDNA_PULL_DIGEST_MISMATCH', {
        expected_size_bytes: edition.size_bytes,
        observed_size_bytes: downloadResult.bytesCount,
        expected_sha256: `sha256:${sha256Hex}`,
        observed_sha256: `sha256:${downloadResult.sha256Hex}`,
        message: `Downloaded byte count (${downloadResult.bytesCount}) does not match hub index size_bytes (${edition.size_bytes}).`,
      });
    }

    if (downloadResult.sha256Hex !== sha256Hex) {
      return rejectPull('KDNA_PULL_DIGEST_MISMATCH', {
        expected_sha256: `sha256:${sha256Hex}`,
        observed_sha256: `sha256:${downloadResult.sha256Hex}`,
        message: `SHA-256 mismatch: expected sha256:${sha256Hex}, got sha256:${downloadResult.sha256Hex}.`,
      });
    }

    const tempBytes = await readBoundedFile(tmpPath, ASSET_LIMIT, 'KDNA_PULL_FETCH_FAILED', assertActive);
    const actualHex = createHash('sha256').update(tempBytes).digest('hex');
    if (actualHex !== sha256Hex) {
      return rejectPull('KDNA_PULL_DIGEST_MISMATCH', {
        expected_sha256: `sha256:${sha256Hex}`,
        observed_sha256: `sha256:${actualHex}`,
        message: 'Post-download SHA-256 verification failed.',
      });
    }

    const admitted = await admitDownloadedContainer(tmpPath, tempBytes, assertActive);
    if (!admitted.ok) {
      return rejectPull(admitted.code, admitted);
    }

    if (typeof asset.asset_id === 'string' && admitted.view.asset?.asset_id !== asset.asset_id) {
      return rejectPull('KDNA_PULL_ADMISSION_FAILED', {
        reason: 'asset_id_mismatch',
        expected_asset_id: asset.asset_id,
        observed_asset_id: admitted.view.asset?.asset_id ?? null,
        message: `Container asset_id "${admitted.view.asset?.asset_id}" does not match index asset_id "${asset.asset_id}".`,
      });
    }
    if (typeof asset.version === 'string' && admitted.view.asset?.asset_version !== asset.version) {
      return rejectPull('KDNA_PULL_ADMISSION_FAILED', {
        reason: 'asset_version_mismatch',
        expected_asset_version: asset.version,
        observed_asset_version: admitted.view.asset?.asset_version ?? null,
        message: `Container asset_version "${admitted.view.asset?.asset_version}" does not match index version "${asset.version}".`,
      });
    }

    // Re-check destination directory chain & file before placement to guard against symlink/overwrite races
    const postChain = await checkDirectoryChainNoSymlinks(dest.destDir);
    if (!postChain.ok) {
      return rejectPull(postChain.reason === 'symlink_ancestor' ? 'KDNA_PULL_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED', {
        output: dest.displayPath,
        reason: postChain.reason,
        message: postChain.reason === 'symlink_ancestor'
          ? 'Destination parent directory chain contains a symbolic link (symlinks refused).'
          : 'Destination parent directory verification failed.',
      });
    }
    try {
      const preTarget = await fs.promises.lstat(dest.destPath);
      if (preTarget.isSymbolicLink()) {
        return rejectPull('KDNA_PULL_SYMLINK_REFUSED', {
          output: dest.displayPath,
          message: `Refusing to replace symbolic link "${dest.displayPath}".`,
        });
      }
      if (!preTarget.isFile()) {
        return rejectPull('KDNA_ASSET_INPUT_INVALID', {
          output: dest.displayPath,
          message: `Destination "${dest.displayPath}" is not a regular file.`,
        });
      }
      if (!force) {
        return rejectPull('KDNA_OUTPUT_EXISTS', {
          output: dest.displayPath,
          message: `Destination "${dest.displayPath}" already exists; pass --force to overwrite.`,
        });
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        return rejectPull('KDNA_SAVE_FAILED', { output: dest.displayPath, message: 'Destination stat failed.' });
      }
    }

    if (force) {
      await writeAtomicFile(dest.destPath, tempBytes, 0o644, assertActive);
    } else {
      try {
        await saveNewAsset(dest.destPath, tempBytes, assertActive, { mode: 0o644 });
      } catch (err) {
        if (err && err.message === 'KDNA_OUTPUT_EXISTS') {
          return rejectPull('KDNA_OUTPUT_EXISTS', {
            output: dest.displayPath,
            message: `Destination "${dest.displayPath}" already exists; pass --force to overwrite.`,
          });
        }
        return rejectPull('KDNA_SAVE_FAILED', {
          output: dest.displayPath,
          message: `Failed to place pulled asset at "${dest.displayPath}".`,
        });
      }
    }
    const finalBytes = await readBoundedFile(dest.destPath, ASSET_LIMIT, 'KDNA_SAVE_FAILED', assertActive);
    const finalHex = createHash('sha256').update(finalBytes).digest('hex');
    if (finalHex !== sha256Hex) {
      return rejectPull('KDNA_PULL_DIGEST_MISMATCH', {
        expected_sha256: `sha256:${sha256Hex}`,
        observed_sha256: `sha256:${finalHex}`,
        message: 'Post-placement SHA-256 check failed.',
      });
    }

    return {
      status: 'pulled',
      asset: {
        ...(asset.owner ? { owner: asset.owner } : {}),
        slug: asset.slug,
        asset_id: admitted.view.asset?.asset_id ?? asset.asset_id ?? null,
        version: admitted.view.asset?.asset_version ?? asset.version,
        ...(edition.lang ? { lang: edition.lang } : {}),
        ...(availableLangs.length > 1 ? { available_langs: availableLangs } : {}),
      },
      output: {
        file: dest.displayPath,
        bytes: finalBytes.length,
        sha256: `sha256:${finalHex}`,
        mode: '0644',
      },
      verified: {
        sha256_match: true,
        container_admitted: true,
        judgment_count: Array.isArray(admitted.view.ir?.catalog) ? admitted.view.ir.catalog.length : 0,
      },
      source: {
        index_url: effectiveIndexUrl,
        download_url: usedUrl,
      },
      action_authorized: false,
    };
  } finally {
    try { await fs.promises.unlink(tmpPath); } catch { /* already cleaned */ }
  }
}

const HUB_MANIFEST_SCHEMA = 'kdna.hub.entry/1';
const HUB_MANIFEST_MIN_BYTES = 1024;
const HUB_MANIFEST_MAX_BYTES = 16 * 1024 * 1024;
const HUB_CATEGORIES = Object.freeze(new Set(['personal-taste', 'engineering-fde', 'curated-reference']));
const HUB_RELEASE_STATES = Object.freeze(new Set(['live', 'staged']));
const HUB_SUBMITTED_HOSTS = Object.freeze(new Set([
  'github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
  'dl.aikdna.com',
]));
const HUB_OWNER_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const HUB_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HUB_ASSET_ID_RE = /^asset:[a-z0-9][a-z0-9._-]{1,80}$/;
const HUB_SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const HUB_CLI_VER_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const HUB_SPDX_RE = /^[A-Za-z0-9.-]+(?:\s+(?:OR|AND|WITH)\s+[A-Za-z0-9.-]+)*$/;
const HUB_LANG_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const HUB_FILENAME_RE = /^[A-Za-z0-9._-]+\.kdna$/;
const HUB_TAG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const HUB_REPO_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const HUB_RELEASE_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:releases\/tag\/[^/\s]+|commit\/[0-9a-f]{40})$/;
const HUB_GITHUB_SEG_RE = /^[A-Za-z0-9_.-]+$/;
const HUB_COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const HUB_FLOATING_REFS = new Set(['main', 'master', 'head', 'latest']);
const HUB_PROHIBITED_PHRASE_RE = /\bcertified by aikdna\b|\bofficially endorsed\b|\bKDNA ID\b|AIKDNA\s*官方认证/i;
const HUB_ATTRIBUTION_ROLES = new Set(['primary-public-source', 'reference-standard', 'empirical-dataset']);

function clipHubText(raw, maxLen) {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  let cut = collapsed.slice(0, maxLen - 1);
  if (cut.length > 0) {
    const lastCode = cut.charCodeAt(cut.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut = cut.slice(0, -1);
  }
  return `${cut.trimEnd()}…`;
}

function normalizeSpdxLicense(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim().replace(/\s+/g, ' ');
  if (!value) return null;
  const ccMatch = /^CC[\s-]+BY(?:[\s-]+(SA|NC|ND|NC-SA|NC-ND))?[\s-]+(\d+\.\d+)$/i.exec(value);
  if (ccMatch) {
    const variant = ccMatch[1] ? `-${ccMatch[1].toUpperCase()}` : '';
    value = `CC-BY${variant}-${ccMatch[2]}`;
  } else {
    const cc0Match = /^CC[\s-]?0[\s-]+(\d+\.\d+)$/i.exec(value);
    if (cc0Match) {
      value = `CC0-${cc0Match[1]}`;
    } else {
      const apacheMatch = /^Apache[\s-]+(\d+\.\d+)$/i.exec(value);
      if (apacheMatch) value = `Apache-${apacheMatch[1]}`;
    }
  }
  if (value.length < 2 || value.length > 64 || !HUB_SPDX_RE.test(value)) return null;
  return value;
}

function normalizeHubLang(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (HUB_LANG_RE.test(trimmed)) return trimmed;
  const parts = trimmed.split(/[-_]/).filter(Boolean);
  if (parts.length === 0) return null;
  parts[0] = parts[0].toLowerCase();
  const candidate = parts.join('-');
  return HUB_LANG_RE.test(candidate) ? candidate : null;
}

function trimHyphens(str) {
  let start = 0;
  let end = str.length;
  while (start < end && str.charCodeAt(start) === 45) start += 1;
  while (end > start && str.charCodeAt(end - 1) === 45) end -= 1;
  return str.slice(start, end);
}

function normalizeHubTag(raw) {
  if (typeof raw !== 'string') return null;
  const lowered = trimHyphens(
    raw.trim().toLowerCase()
      .replace(/[\s_./]+/g, '-')
      .replace(/[^a-z0-9-]+/g, '')
      .replace(/-+/g, '-'),
  );
  if (!lowered) return null;
  const bounded = trimHyphens(lowered.slice(0, 32));
  return HUB_TAG_RE.test(bounded) ? bounded : null;
}

function validateHubReleaseUrl(rawUrl, fallbackFilename = null) {
  if (typeof rawUrl !== 'string' || rawUrl.length < 12 || rawUrl.length > MAX_URL_LENGTH || /[\x00-\x20\x7f]/.test(rawUrl)) {
    return { ok: false, reason: 'invalid_release_url', message: '--release-url must be a valid immutable HTTPS URL.' };
  }
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'malformed_release_url', message: `Malformed --release-url: ${rawUrl}` };
  }
  if (u.protocol !== 'https:') {
    return { ok: false, reason: 'insecure_protocol', message: `Disallowed protocol (${u.protocol}); HTTPS is required for --release-url.` };
  }
  if (u.username || u.password) {
    return { ok: false, reason: 'credentials_forbidden', message: 'Credentials in --release-url are forbidden.' };
  }
  if (u.port && u.port !== '443') {
    return { ok: false, reason: 'non_standard_port', message: `Non-standard port (${u.port}) is forbidden in --release-url.` };
  }
  if (u.hash) {
    return { ok: false, reason: 'fragment_forbidden', message: 'URL fragment (#...) is not allowed in --release-url.' };
  }
  const host = u.hostname.toLowerCase();
  if (!HUB_SUBMITTED_HOSTS.has(host)) {
    return {
      ok: false,
      reason: 'host_not_allowed',
      message: `Host "${host}" is not in the KDNA Hub allowlist (${[...HUB_SUBMITTED_HOSTS].join(', ')}).`,
    };
  }
  const lowerPath = u.pathname.toLowerCase();
  if (lowerPath.includes('%2e') || lowerPath.includes('%2f') || lowerPath.includes('%5c') || lowerPath.includes('/refs/heads/')) {
    return { ok: false, reason: 'unsafe_url_path', message: 'Path traversal, encoded separators, or floating /refs/heads/ URLs are rejected.' };
  }
  const segs = u.pathname.split('/').slice(1);
  if (segs.length === 0 || segs.some(s => s === '' || s === '.' || s === '..')) {
    return { ok: false, reason: 'unsafe_url_path', message: 'URL path contains empty or traversal segments.' };
  }
  if (segs.some(s => HUB_FLOATING_REFS.has(s.toLowerCase()))) {
    return {
      ok: false,
      reason: 'floating_ref_rejected',
      message: 'Floating ref URL (main/master/HEAD/latest) rejected; pin an immutable release tag, 40-char commit SHA, or versioned dl.aikdna.com path.',
    };
  }
  const validFallback = typeof fallbackFilename === 'string' && HUB_FILENAME_RE.test(fallbackFilename) ? fallbackFilename : null;

  if (host === 'github.com') {
    if (u.search) {
      return { ok: false, reason: 'query_forbidden', message: 'Query parameters are not allowed on github.com release URLs.' };
    }
    if (segs.length < 2 || !HUB_GITHUB_SEG_RE.test(segs[0]) || !HUB_GITHUB_SEG_RE.test(segs[1])) {
      return { ok: false, reason: 'invalid_github_repo', message: 'Invalid GitHub owner/repository segment in --release-url.' };
    }
    const repoUrl = `https://github.com/${segs[0]}/${segs[1]}`;
    if (segs.length === 6 && segs[2] === 'releases' && segs[3] === 'download' && HUB_FILENAME_RE.test(segs[5])) {
      const tag = segs[4];
      const relUrl = `${repoUrl}/releases/tag/${tag}`;
      if (!HUB_RELEASE_URL_RE.test(relUrl)) {
        return { ok: false, reason: 'invalid_release_tag', message: `Invalid GitHub release tag "${tag}" in --release-url.` };
      }
      return {
        ok: true,
        downloadUrl: `${repoUrl}/releases/download/${tag}/${segs[5]}`,
        repositoryUrl: repoUrl,
        releaseUrl: relUrl,
        filename: segs[5],
      };
    }
    if (segs.length === 5 && segs[2] === 'releases' && segs[3] === 'tag') {
      if (!validFallback) {
        return {
          ok: false,
          reason: 'invalid_edition_filename',
          message: `Local filename "${fallbackFilename ?? ''}" must match ^[A-Za-z0-9._-]+\\.kdna$ when passing a GitHub /releases/tag/ URL.`,
        };
      }
      const tag = segs[4];
      const relUrl = `${repoUrl}/releases/tag/${tag}`;
      if (!HUB_RELEASE_URL_RE.test(relUrl)) {
        return { ok: false, reason: 'invalid_release_tag', message: `Invalid GitHub release tag "${tag}" in --release-url.` };
      }
      return {
        ok: true,
        downloadUrl: `${repoUrl}/releases/download/${tag}/${validFallback}`,
        repositoryUrl: repoUrl,
        releaseUrl: relUrl,
        filename: validFallback,
      };
    }
    if (segs.length >= 5 && segs[2] === 'raw' && HUB_COMMIT_SHA_RE.test(segs[3])) {
      const last = segs[segs.length - 1];
      if (!HUB_FILENAME_RE.test(last)) {
        return { ok: false, reason: 'invalid_edition_filename', message: `Artifact filename "${last}" in --release-url must match ^[A-Za-z0-9._-]+\\.kdna$.` };
      }
      return {
        ok: true,
        downloadUrl: u.href,
        repositoryUrl: repoUrl,
        releaseUrl: `${repoUrl}/commit/${segs[3]}`,
        filename: last,
      };
    }
    if (segs.length === 4 && segs[2] === 'commit' && HUB_COMMIT_SHA_RE.test(segs[3])) {
      if (!validFallback) {
        return {
          ok: false,
          reason: 'invalid_edition_filename',
          message: `Local filename "${fallbackFilename ?? ''}" must match ^[A-Za-z0-9._-]+\\.kdna$ when passing a GitHub /commit/ URL.`,
        };
      }
      return {
        ok: true,
        downloadUrl: `${repoUrl}/raw/${segs[3]}/${validFallback}`,
        repositoryUrl: repoUrl,
        releaseUrl: `${repoUrl}/commit/${segs[3]}`,
        filename: validFallback,
      };
    }
    return {
      ok: false,
      reason: 'unsupported_github_url',
      message: 'github.com --release-url must be /releases/download/<tag>/<file>.kdna, /releases/tag/<tag>, /raw/<40-hex-sha>/<path>.kdna, or /commit/<40-hex-sha>.',
    };
  }

  if (host === 'raw.githubusercontent.com') {
    if (u.search) {
      return { ok: false, reason: 'query_forbidden', message: 'Query parameters are not allowed on raw.githubusercontent.com URLs.' };
    }
    if (
      segs.length < 4
      || !HUB_GITHUB_SEG_RE.test(segs[0])
      || !HUB_GITHUB_SEG_RE.test(segs[1])
      || !HUB_COMMIT_SHA_RE.test(segs[2])
      || !HUB_FILENAME_RE.test(segs[segs.length - 1])
    ) {
      return {
        ok: false,
        reason: 'invalid_raw_github_url',
        message: 'raw.githubusercontent.com --release-url must pin a 40-char lowercase commit SHA and end with a valid .kdna filename.',
      };
    }
    const repoUrl = `https://github.com/${segs[0]}/${segs[1]}`;
    return {
      ok: true,
      downloadUrl: u.href,
      repositoryUrl: repoUrl,
      releaseUrl: `${repoUrl}/commit/${segs[2]}`,
      filename: segs[segs.length - 1],
    };
  }

  if (host === 'dl.aikdna.com') {
    if (u.search) {
      return { ok: false, reason: 'query_forbidden', message: 'Query parameters are not allowed on dl.aikdna.com URLs.' };
    }
    const prefixOk = segs[0] === 'whitepaper' || segs[0] === 'exemplars' || segs[0] === 'work';
    const threeSegOk = segs.length === 3 && HUB_CLI_VER_RE.test(segs[1]) && HUB_FILENAME_RE.test(segs[2]);
    const fourSegOk = segs.length === 4 && /^[a-z0-9-]+$/.test(segs[1]) && HUB_CLI_VER_RE.test(segs[2]) && HUB_FILENAME_RE.test(segs[3]);
    if (!prefixOk || (!threeSegOk && !fourSegOk)) {
      return {
        ok: false,
        reason: 'invalid_dl_url',
        message: 'dl.aikdna.com --release-url must be https://dl.aikdna.com/(whitepaper|exemplars|work)/[<slug>/]<x.y.z>/<file>.kdna.',
      };
    }
    return {
      ok: true,
      downloadUrl: u.href,
      repositoryUrl: null,
      releaseUrl: null,
      filename: segs[segs.length - 1],
    };
  }

  // objects.githubusercontent.com
  const last = segs[segs.length - 1];
  if (!u.pathname.endsWith('.kdna') && !u.pathname.includes('/github-production-release-asset-')) {
    return {
      ok: false,
      reason: 'invalid_objects_url',
      message: 'objects.githubusercontent.com --release-url must reference a .kdna release asset.',
    };
  }
  const filename = HUB_FILENAME_RE.test(last) ? last : validFallback;
  if (!filename) {
    return {
      ok: false,
      reason: 'invalid_edition_filename',
      message: 'Unable to derive a valid ^[A-Za-z0-9._-]+\\.kdna$ edition filename from --release-url or local file path.',
    };
  }
  return {
    ok: true,
    downloadUrl: u.href,
    repositoryUrl: null,
    releaseUrl: null,
    filename,
  };
}

function extractHttpsUrlFromText(text) {
  if (typeof text !== 'string') return null;
  const idx = text.indexOf('https://');
  if (idx < 0) return null;
  let end = idx + 8;
  while (end < text.length && !/[\s)<>"'`]/.test(text[end])) end += 1;
  let candidate = text.slice(idx, end);
  while (candidate.length > 8 && /[.,;:!?]$/.test(candidate)) candidate = candidate.slice(0, -1);
  return candidate.length > 8 ? candidate : null;
}

function extractHubProvenanceSources(nodes, decl) {
  const byUrl = new Map();
  const pushSource = (title, url, role) => {
    if (typeof url !== 'string' || !/^https:\/\/\S+$/.test(url.trim())) return;
    const cleanUrl = url.trim();
    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return;
    } catch { return; }
    if (byUrl.has(cleanUrl)) return;
    const cleanTitle = clipHubText(typeof title === 'string' && title.trim() ? title : cleanUrl, 160);
    if (cleanTitle.length < 2) return;
    const normRole = HUB_ATTRIBUTION_ROLES.has(role) ? role : 'primary-public-source';
    byUrl.set(cleanUrl, { title: cleanTitle, url: cleanUrl, attribution_role: normRole });
  };
  const provBySourceId = new Map();
  for (const ext of (Array.isArray(decl?.extensions) ? decl.extensions : [])) {
    if (!ext || typeof ext !== 'object' || ext.definition !== SOURCE_PROVENANCE_DEFINITION) continue;
    const decoded = fromSemanticValue(ext.value);
    if (decoded && typeof decoded === 'object' && Array.isArray(decoded.sources)) {
      for (const row of decoded.sources) {
        if (!row || typeof row !== 'object') continue;
        if (typeof row.source_id === 'string' && row.source_id) provBySourceId.set(row.source_id, row);
        pushSource(
          row.title ?? row.name ?? row.source_id,
          row.url ?? row.uri ?? row.locator ?? row.lineage?.url ?? row.lineage?.uri ?? extractHttpsUrlFromText(row.anchor),
          row.attribution_role,
        );
      }
    }
  }
  for (const node of (Array.isArray(nodes) ? nodes : [])) {
    if (node?.role !== 'source' || !node.value || typeof node.value !== 'object') continue;
    const src = node.value;
    const prov = typeof src.id === 'string' ? provBySourceId.get(src.id) : null;
    const title = src.title ?? src.name ?? prov?.title ?? src.identity ?? src.id;
    const url = src.uri
      ?? src.locator
      ?? prov?.url
      ?? prov?.uri
      ?? prov?.lineage?.url
      ?? prov?.lineage?.uri
      ?? extractHttpsUrlFromText(src.identity);
    const role = prov?.attribution_role ?? (src.kind === 'standard' ? 'reference-standard' : (src.kind === 'dataset' ? 'empirical-dataset' : 'primary-public-source'));
    pushSource(title, url, role);
  }
  return [...byUrl.values()];
}

function buildHubManifest({
  bytes,
  filePath,
  view,
  outerManifest = null,
  sysWarnings = null,
  closure = null,
  craftAdvisories = [],
  craftCheck = null,
  cliVersion,
  owner,
  slug,
  releaseUrl,
  lang = null,
  category = 'personal-taste',
  repoUrl = null,
  license = null,
  author = null,
  tags = null,
  releaseState = 'live',
  nowMs = Date.now(),
  nowIso = null,
}) {
  const fail = (code, reason, message, extra = {}) => ({
    ok: false,
    status: 'rejected',
    code,
    reason,
    message,
    ...extra,
    action_authorized: false,
  });

  if (!Buffer.isBuffer(bytes)) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'missing_bytes', 'Container bytes are required.');
  }
  if (isProtectedBytes(bytes)) {
    return fail(
      'KDNA_HUB_MANIFEST_INVALID',
      'protected_container_refused',
      'KDNA Hub hosts public unprotected 0.6.0 .kdna assets only; unprotect this asset before generating a hub manifest.',
    );
  }
  if (bytes.length < HUB_MANIFEST_MIN_BYTES || bytes.length > HUB_MANIFEST_MAX_BYTES) {
    return fail(
      'KDNA_HUB_MANIFEST_INVALID',
      'size_out_of_bounds',
      `Container size (${bytes.length} bytes) must be within [${HUB_MANIFEST_MIN_BYTES}, ${HUB_MANIFEST_MAX_BYTES}] bytes (16 MiB Hub ceiling).`,
      { size_bytes: bytes.length, min_bytes: HUB_MANIFEST_MIN_BYTES, max_bytes: HUB_MANIFEST_MAX_BYTES },
    );
  }
  if (typeof owner !== 'string' || !HUB_OWNER_RE.test(owner)) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_owner', `Invalid --owner "${owner ?? ''}" (must be lowercase GitHub username matching ^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$).`);
  }
  if (typeof slug !== 'string' || slug.length < 2 || slug.length > 64 || !HUB_SLUG_RE.test(slug)) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_slug', `Invalid --slug "${slug ?? ''}" (must be 2..64 chars kebab-case matching ^[a-z0-9]+(?:-[a-z0-9]+)*$).`);
  }
  if (!HUB_CATEGORIES.has(category)) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_category', `Invalid --category "${category}" (allowed: ${[...HUB_CATEGORIES].join(', ')}).`);
  }
  if (!HUB_RELEASE_STATES.has(releaseState)) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_release_state', `Invalid --release-state "${releaseState}" (allowed: live, staged).`);
  }

  const fallbackFilename = typeof filePath === 'string' && filePath ? path.basename(filePath) : null;
  const urlCheck = validateHubReleaseUrl(releaseUrl, fallbackFilename);
  if (!urlCheck.ok) {
    return fail('KDNA_HUB_MANIFEST_INVALID', urlCheck.reason, urlCheck.message);
  }

  const resolvedRepoUrl = repoUrl ?? urlCheck.repositoryUrl ?? `https://github.com/${owner}/${slug}`;
  if (typeof resolvedRepoUrl !== 'string' || !HUB_REPO_URL_RE.test(resolvedRepoUrl) || resolvedRepoUrl.includes('..') || resolvedRepoUrl.toLowerCase().includes('%2e')) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_repository_url', `Invalid repository_url "${resolvedRepoUrl}" (expected https://github.com/<owner>/<repo>).`);
  }

  if (outerManifest?.container_version && outerManifest.container_version !== '0.6.0') {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'unsupported_container_version', `KDNA Hub requires Container 0.6.0 (observed "${outerManifest.container_version}").`);
  }

  const nodes = Array.isArray(view?.ir?.nodes) ? view.ir.nodes : [];
  const decl = nodes.find(n => n?.role === 'asset_declaration')?.value ?? {};
  const actors = nodes.filter(n => n?.role === 'actor' && n.value).map(n => n.value);
  const relationships = Array.isArray(view?.ir?.relationships) ? view.ir.relationships : [];
  const catalog = Array.isArray(view?.ir?.catalog) ? view.ir.catalog : [];

  const assetId = view?.asset?.asset_id ?? outerManifest?.asset_id ?? decl?.asset_id ?? null;
  if (typeof assetId !== 'string' || !HUB_ASSET_ID_RE.test(assetId)) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_asset_id', `Container asset_id "${assetId ?? ''}" does not satisfy KDNA Hub pattern ^asset:[a-z0-9][a-z0-9._-]{1,80}$.`);
  }
  const version = view?.asset?.asset_version ?? outerManifest?.version ?? decl?.version ?? null;
  if (typeof version !== 'string' || !HUB_SEMVER_RE.test(version)) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_version', `Container version "${version ?? ''}" must be valid SemVer.`);
  }
  if (version.includes('-')) {
    const stableSuggestion = version.slice(0, version.indexOf('-'));
    return fail(
      'KDNA_HUB_MANIFEST_INVALID',
      'prerelease_version_forbidden',
      `Container version "${version}" contains a prerelease suffix and cannot be submitted to the public KDNA Hub catalog. Bump asset.version to a stable MAJOR.MINOR.PATCH release (e.g. "${stableSuggestion}") before running \`kdna hub-manifest\`.`,
      { version },
    );
  }
  const assetUid = outerManifest?.asset_uid ?? decl?.asset_uid ?? null;

  const judgmentCount = catalog.length;
  const relationCount = relationships.length;
  const conflictCount = relationships.filter(r => (r?.kind?.term ?? r?.kind) === 'conflict').length;
  const sysWarnCount = Number.isInteger(sysWarnings?.warning_count) ? sysWarnings.warning_count : 0;
  const craftErrorCount = Number.isInteger(craftCheck?.error_count) ? craftCheck.error_count : 0;
  const closureStatus = closure?.status ?? 'unknown';
  const maxClosure = closure?.max_closure_judgment_count;
  const maxCatalogRatio = closure?.max_catalog_ratio;
  const craftAdvisoryCount = Array.isArray(craftAdvisories) ? craftAdvisories.length : 0;

  if (judgmentCount < 1) {
    return fail('KDNA_HUB_MANIFEST_LINT_FAILED', 'no_judgments', 'Container must contain at least 1 judgment for KDNA Hub.');
  }
  if (sysWarnCount > 0 || closureStatus !== 'clean') {
    return fail(
      'KDNA_HUB_MANIFEST_LINT_FAILED',
      sysWarnCount > 0 ? 'system_warnings_present' : 'closure_not_clean',
      `KDNA Hub requires 0 system warnings and closure_status === "clean" (observed system_warning_count=${sysWarnCount}, closure_status="${closureStatus}"). Run \`kdna lint <asset.kdna> --closure --format human\` to inspect.`,
      {
        system_warning_count: sysWarnCount,
        closure_status: closureStatus,
        system_warnings: sysWarnings?.warnings ?? [],
        cascade_warnings: closure?.cascade_warnings ?? [],
      },
    );
  }
  if (craftErrorCount > 0) {
    return fail(
      'KDNA_HUB_MANIFEST_LINT_FAILED',
      'craft_errors_present',
      `KDNA Hub requires 0 CRAFT_CHECKED blocking errors (observed craft_error_count=${craftErrorCount}). Run \`kdna lint <asset.kdna> --allow-read --format human\` to inspect.`,
      {
        craft_error_count: craftErrorCount,
        craft_errors: Array.isArray(craftCheck?.errors) ? craftCheck.errors : [],
      },
    );
  }
  if (!Number.isInteger(maxClosure) || maxClosure < 1 || maxClosure > judgmentCount || typeof maxCatalogRatio !== 'number' || maxCatalogRatio < 0 || maxCatalogRatio > 1) {
    return fail('KDNA_HUB_MANIFEST_LINT_FAILED', 'invalid_closure_metrics', 'Unable to compute valid closure metrics for this container.');
  }

  const trimmedCliVer = typeof cliVersion === 'string' ? cliVersion.trim() : '';
  const cliVerDash = trimmedCliVer.indexOf('-');
  const rawCliVer = cliVerDash >= 0 ? trimmedCliVer.slice(0, cliVerDash) : trimmedCliVer;
  if (!HUB_CLI_VER_RE.test(rawCliVer)) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_cli_version', `Invalid CLI version "${cliVersion ?? ''}".`);
  }

  let verifiedAt;
  if (nowIso !== null && nowIso !== undefined) {
    if (typeof nowIso !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(nowIso) || !Number.isFinite(Date.parse(nowIso))) {
      return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_now_timestamp', '--now must be a valid ISO-8601 UTC timestamp (e.g. 2026-12-20T00:00:00Z).');
    }
    verifiedAt = `${new Date(Date.parse(nowIso)).toISOString().slice(0, 19)}Z`;
  } else {
    verifiedAt = `${new Date(nowMs).toISOString().slice(0, 19)}Z`;
  }

  const containerLang = (Array.isArray(view?.asset?.languages) && view.asset.languages[0])
    || (Array.isArray(outerManifest?.languages) && outerManifest.languages[0])
    || (Array.isArray(decl?.languages) && decl.languages[0])
    || 'en';
  const editionLang = lang !== null && lang !== undefined
    ? (HUB_LANG_RE.test(lang) ? lang : null)
    : (normalizeHubLang(containerLang) ?? 'en');
  if (!editionLang) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_lang', `Invalid --lang "${lang}" (must match ^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$).`);
  }
  const langKey = editionLang.toLowerCase().startsWith('zh') ? 'zh' : 'en';

  const rawLicense = license
    ?? outerManifest?.license?.identifier
    ?? (typeof outerManifest?.license === 'string' ? outerManifest.license : null)
    ?? decl?.license?.identifier
    ?? (typeof decl?.license === 'string' ? decl.license : null)
    ?? 'CC-BY-4.0';
  const normalizedLicense = normalizeSpdxLicense(rawLicense);
  if (!normalizedLicense) {
    return fail(
      'KDNA_HUB_MANIFEST_INVALID',
      'invalid_license',
      `License "${rawLicense}" is not a valid SPDX identifier/expression; pass --license <SPDX> (e.g. Apache-2.0, MIT, CC-BY-4.0).`,
    );
  }

  const extractPlainText = v => {
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (v && typeof v === 'object') {
      if (typeof v.statement === 'string' && v.statement.trim()) return v.statement.trim();
      if (typeof v.value === 'string' && v.value.trim()) return v.value.trim();
    }
    return null;
  };
  const rawTitle = extractPlainText(outerManifest?.title) ?? extractPlainText(decl?.title);
  const titleText = rawTitle ? clipHubText(rawTitle, 120) : '';
  if (titleText.length < 2) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'missing_or_short_title', 'Container title must be at least 2 characters for KDNA Hub.');
  }
  const rawSummary = extractPlainText(outerManifest?.summary)
    ?? extractPlainText(decl?.summary)
    ?? extractPlainText(outerManifest?.description)
    ?? extractPlainText(decl?.scope);
  const summaryText = rawSummary ? clipHubText(rawSummary, 400) : '';
  if (summaryText.length < 10) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'missing_or_short_summary', 'Container summary must be at least 10 characters for KDNA Hub.');
  }

  const hqRaw = decl?.declarations?.highest_question;
  const rawHq = (hqRaw && typeof hqRaw === 'object' && hqRaw.state === 'provided')
    ? extractPlainText(hqRaw.value)
    : extractPlainText(hqRaw);
  const hqText = rawHq ? clipHubText(rawHq, 500) : null;
  const highestQuestionObj = hqText && hqText.length >= 10 ? { [langKey]: hqText } : null;

  const textBlob = [titleText, summaryText, hqText].filter(Boolean).join(' ');
  if (HUB_PROHIBITED_PHRASE_RE.test(textBlob)) {
    return fail(
      'KDNA_HUB_MANIFEST_INVALID',
      'prohibited_policy_phrasing',
      'Non-endorsement / brand naming policy violation: prohibited endorsement phrase or retired "KDNA ID" brand detected in container metadata.',
    );
  }

  const rawAuthor = author
    ?? (typeof outerManifest?.creator === 'string' ? outerManifest.creator : outerManifest?.creator?.name)
    ?? (typeof decl?.creator === 'string' ? decl.creator : decl?.creator?.name)
    ?? extractPlainText(actors[0]?.name)
    ?? owner;
  const authorName = clipHubText(String(rawAuthor || owner), 100);
  if (authorName.length < 1) {
    return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_author', 'Author name must be non-empty.');
  }

  let resolvedTags = [];
  if (tags !== null && tags !== undefined) {
    const rawList = Array.isArray(tags) ? tags : String(tags).split(',');
    const seen = new Set();
    for (const item of rawList) {
      const trimmed = String(item).trim();
      if (!HUB_TAG_RE.test(trimmed)) {
        return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_tag', `Invalid tag "${trimmed}" (must match ^[a-z0-9][a-z0-9-]{0,31}$).`);
      }
      if (seen.has(trimmed)) {
        return fail('KDNA_HUB_MANIFEST_INVALID', 'duplicate_tag', `Duplicate tag "${trimmed}" in --tags.`);
      }
      seen.add(trimmed);
      resolvedTags.push(trimmed);
    }
    if (resolvedTags.length < 1 || resolvedTags.length > 8) {
      return fail('KDNA_HUB_MANIFEST_INVALID', 'invalid_tag_count', '--tags must contain between 1 and 8 unique tags.');
    }
  } else {
    const seen = new Set();
    const rawKeywords = Array.isArray(outerManifest?.keywords) ? outerManifest.keywords : [];
    for (const kw of rawKeywords) {
      const norm = normalizeHubTag(kw);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        resolvedTags.push(norm);
        if (resolvedTags.length >= 8) break;
      }
    }
    if (resolvedTags.length === 0) {
      const fallbackTag = normalizeHubTag(slug) ?? category;
      resolvedTags.push(fallbackTag);
    }
  }

  const provenanceSources = extractHubProvenanceSources(nodes, decl);
  if (category === 'curated-reference' && provenanceSources.length === 0) {
    return fail(
      'KDNA_HUB_MANIFEST_INVALID',
      'provenance_sources_required',
      'Category "curated-reference" requires at least one public https:// source in the .kdna container (dual-layer provenance).',
    );
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const entry = {
    schema_version: HUB_MANIFEST_SCHEMA,
    owner,
    slug,
    asset_id: assetId,
    version,
    status: 'active',
    release_state: releaseState,
    takedown_note: null,
    license: normalizedLicense,
    category,
    trust_tier: 'structure-verified',
    author: {
      name: authorName,
      github: owner,
    },
    repository_url: resolvedRepoUrl,
    ...(urlCheck.releaseUrl ? { release_url: urlCheck.releaseUrl } : {}),
    title: { [langKey]: titleText },
    summary: { [langKey]: summaryText },
    ...(highestQuestionObj ? { highest_question: highestQuestionObj } : {}),
    tags: resolvedTags,
    ...(provenanceSources.length > 0 ? { provenance_sources: provenanceSources } : {}),
    editions: [
      {
        lang: editionLang,
        filename: urlCheck.filename,
        url: urlCheck.downloadUrl,
        sha256,
        size_bytes: bytes.length,
      },
    ],
    verified_metrics: {
      container_version: '0.6.0',
      judgment_count: judgmentCount,
      max_closure_judgment_count: maxClosure,
      max_catalog_ratio: maxCatalogRatio,
      closure_status: 'clean',
      error_count: 0,
      system_warning_count: 0,
      craft_advisory_count: craftAdvisoryCount,
      cli_version: rawCliVer,
      verified_at: verifiedAt,
    },
  };

  return {
    ok: true,
    entry,
    metrics: {
      asset_id: assetId,
      asset_uid: assetUid,
      version,
      sha256,
      size_bytes: bytes.length,
      judgment_count: judgmentCount,
      relation_count: relationCount,
      conflict_count: conflictCount,
      max_closure_judgment_count: maxClosure,
      max_catalog_ratio: maxCatalogRatio,
      closure_status: 'clean',
      error_count: 0,
      system_warning_count: 0,
      craft_advisory_count: craftAdvisoryCount,
      highest_question: hqText,
    },
  };
}

module.exports = {
  DEFAULT_INDEX_URL,
  DEFAULT_HUB_ALLOWED_HOSTS,
  HUB_MANIFEST_SCHEMA,
  HUB_MANIFEST_MIN_BYTES,
  HUB_MANIFEST_MAX_BYTES,
  HUB_CATEGORIES,
  HUB_RELEASE_STATES,
  HUB_OWNER_RE,
  HUB_SLUG_RE,
  HUB_LANG_RE,
  HUB_REPO_URL_RE,
  parsePullTarget,
  validatePullTransportUrl,
  classifyResolvedIpAddress,
  resolveAndValidateRemoteAddresses,
  createPinnedLookup,
  resolveHubAsset,
  pullAsset,
  normalizeSpdxLicense,
  validateHubReleaseUrl,
  buildHubManifest,
};
