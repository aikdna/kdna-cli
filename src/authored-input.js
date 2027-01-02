'use strict';
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function pathModuleFor(platform = process.platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function isValidPathString(inputPath) {
  return typeof inputPath === 'string' && inputPath.trim() !== '' && !inputPath.includes('\0');
}

function normalizePathForPlatform(inputPath, platform = process.platform) {
  if (!isValidPathString(inputPath)) {
    throw Object.assign(new Error('KDNA_PATH_INVALID'), { code: 'KDNA_PATH_INVALID' });
  }
  const p = pathModuleFor(platform);
  if (platform === 'win32') {
    const slashed = inputPath.replace(/\//g, '\\');
    return p.resolve(slashed);
  }
  return p.resolve(inputPath);
}

function stripTrailingSeparators(resolvedPath, platform = process.platform) {
  if (platform === 'win32') {
    if (/^[a-zA-Z]:\\$/.test(resolvedPath)) return resolvedPath;
    if (/^\\\\\?\\[a-zA-Z]:\\$/.test(resolvedPath)) return resolvedPath;
    if (/^\\\\[^\\]+\\[^\\]+\\?$/.test(resolvedPath)) {
      return resolvedPath.endsWith('\\') ? resolvedPath : `${resolvedPath}\\`;
    }
    return resolvedPath.replace(/\\+$/, '');
  }
  if (resolvedPath === '/') return '/';
  return resolvedPath.replace(/\/+$/, '');
}

function resolveWithExistingAncestor(normalized, { platform = process.platform, realpathSync = fsSync.realpathSync, allowMissing = true } = {}) {
  const p = pathModuleFor(platform);
  try {
    return realpathSync(normalized);
  } catch (err) {
    if (!allowMissing || err?.code !== 'ENOENT') throw err;
  }
  let cursor = normalized;
  const tail = [];
  for (let depth = 0; depth < 256; depth += 1) {
    const parent = p.dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(p.basename(cursor));
    cursor = parent;
    try {
      const realAncestor = realpathSync(cursor);
      return p.join(realAncestor, ...tail);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  return normalized;
}

function canonicalPathKey(inputPath, { platform = process.platform, realpathSync = fsSync.realpathSync, allowMissing = true } = {}) {
  const normalized = normalizePathForPlatform(inputPath, platform);
  const resolved = resolveWithExistingAncestor(normalized, { platform, realpathSync, allowMissing });
  const normalizedResolved = normalizePathForPlatform(resolved, platform);
  const stripped = stripTrailingSeparators(normalizedResolved, platform);
  return platform === 'win32' ? stripped.toLowerCase() : stripped;
}

function isSameCanonicalPath(leftPath, rightPath, opts = {}) {
  return canonicalPathKey(leftPath, opts) === canonicalPathKey(rightPath, opts);
}

function isPathInsideRoot(rootDir, candidatePath, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const p = pathModuleFor(platform);
  const realRoot = canonicalPathKey(rootDir, opts);
  const realCandidate = canonicalPathKey(candidatePath, opts);
  if (opts.allowSelf && realRoot === realCandidate) return true;
  const rel = p.relative(realRoot, realCandidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel);
}

function validateExplicitFilePath(inputPath, {
  platform = process.platform,
  lstatSync = fsSync.lstatSync,
  realpathSync = fsSync.realpathSync,
  allowedRoot = null,
} = {}) {
  if (!isValidPathString(inputPath)) {
    return { ok: false, reason: 'invalid_path' };
  }
  if (inputPath.endsWith('/') || inputPath.endsWith('\\')) {
    return { ok: false, reason: 'directory_path_trailing_separator' };
  }
  let normalized;
  try {
    normalized = normalizePathForPlatform(inputPath, platform);
  } catch {
    return { ok: false, reason: 'invalid_path' };
  }
  let stat;
  try {
    stat = lstatSync(normalized);
  } catch (err) {
    return { ok: false, reason: err?.code === 'ENOENT' ? 'missing_file' : 'unreadable_path' };
  }
  if (stat.isSymbolicLink()) {
    return { ok: false, reason: 'symlink_refused' };
  }
  if (stat.isDirectory()) {
    return { ok: false, reason: 'directory_refused' };
  }
  if (!stat.isFile()) {
    return { ok: false, reason: 'not_regular_file' };
  }
  let canonicalKey;
  try {
    canonicalKey = canonicalPathKey(normalized, { platform, realpathSync, allowMissing: false });
  } catch {
    return { ok: false, reason: 'realpath_failed' };
  }
  if (allowedRoot !== null && allowedRoot !== undefined) {
    try {
      if (!isPathInsideRoot(allowedRoot, normalized, { platform, realpathSync, allowMissing: false })) {
        return { ok: false, reason: 'symlink_escape_refused', canonicalKey };
      }
    } catch {
      return { ok: false, reason: 'symlink_escape_refused' };
    }
  }
  return { ok: true, normalized, canonicalKey };
}

const INPUT_LIMIT = 20 * 1024 * 1024;
const ASSET_LIMIT = 25 * 1024 * 1024;
const MEMBER_LIMIT = 8 * 1024 * 1024;
const TOTAL_LIMIT = 12 * 1024 * 1024;
// Every transport failure carries the same stable code. Where the reader can
// name the exact field and reason without guessing, it attaches a `diagnostic`
// so the CLI can point at the input position instead of only refusing it.
const invalid = (diagnostic) => {
  const error = new Error('KDNA_AUTHORED_INPUT_INVALID');
  if (diagnostic) error.diagnostic = diagnostic;
  throw error;
};

// JSON.parse alone discards duplicate properties before Core can see them.
// This transport reader checks decoded keys, finite numbers and Unicode first.
function parseJsonBytes(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  let i = 0;
  const space = () => { while (/[\x20\t\r\n]/.test(text[i] || '\0')) i++; };
  function string() {
    const start = i++;
    while (i < text.length) {
      if (text[i] === '\\') { i += 2; continue; }
      if (text[i++] !== '"') continue;
      const value = JSON.parse(text.slice(start, i));
      for (let n = 0; n < value.length; n++) {
        const c = value.charCodeAt(n);
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = value.charCodeAt(++n);
          if (!(next >= 0xdc00 && next <= 0xdfff)) invalid();
        } else if (c >= 0xdc00 && c <= 0xdfff) invalid();
      }
      return value;
    }
    invalid();
  }
  function value(depth) {
    if (depth > 128) invalid();
    space();
    if (text[i] === '"') return string();
    if (text[i] === '{') {
      i++; space();
      const result = {}, keys = new Set();
      if (text[i] === '}') { i++; return result; }
      for (;;) {
        space(); if (text[i] !== '"') invalid();
        const key = string(); if (keys.has(key)) invalid(); keys.add(key);
        space(); if (text[i++] !== ':') invalid();
        Object.defineProperty(result, key, { value: value(depth + 1), enumerable: true, writable: true, configurable: true });
        space(); const end = text[i++];
        if (end === '}') return result;
        if (end !== ',') invalid();
      }
    }
    if (text[i] === '[') {
      i++; space(); const result = [];
      if (text[i] === ']') { i++; return result; }
      for (;;) {
        result.push(value(depth + 1)); space(); const end = text[i++];
        if (end === ']') return result;
        if (end !== ',') invalid();
      }
    }
    for (const [literal, parsed] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(literal, i)) { i += literal.length; return parsed; }
    }
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
    if (!match) invalid();
    i += match[0].length; const parsed = Number(match[0]);
    if (!Number.isFinite(parsed)) invalid();
    return parsed;
  }
  const result = value(0); space(); if (i !== text.length) invalid();
  return result;
}

function keys(value, expected, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalid({ field, reason: 'not_an_object', expected: 'object' });
  }
  const missing = expected.filter(key => !Object.hasOwn(value, key));
  const unexpected = Object.keys(value).filter(key => !expected.includes(key));
  if (missing.length || unexpected.length) {
    invalid({ field, reason: 'key_set', missing, unexpected, expected });
  }
}

async function readBoundedFile(file, limit, code, assertActive = () => {}, deps = {}) {
  // Do not wait for a FIFO writer before verifying the opened descriptor.
  assertActive();
  if (!isValidPathString(file)) throw new Error(code);
  const fsPromises = deps.fsPromises ?? fs;
  const openFlags = deps.openFlags ?? (constants.O_RDONLY | (constants.O_NONBLOCK || 0) | (constants.O_NOFOLLOW || 0));
  let handle;
  try {
    // Windows lacks O_NOFOLLOW; verify via lstat before open and compare identity
    // against the opened descriptor to block symlinks/junctions on all platforms.
    const preStat = await fsPromises.lstat(file);
    assertActive();
    if (preStat.isSymbolicLink() || !preStat.isFile() || preStat.size > limit) throw new Error(code);
    handle = await fsPromises.open(file, openFlags);
    assertActive();
    const stat = await handle.stat();
    assertActive();
    if (!stat.isFile() || stat.size > limit) throw new Error(code);
    if (preStat.ino !== 0 && stat.ino !== 0 && (preStat.ino !== stat.ino || preStat.dev !== stat.dev)) {
      throw new Error(code);
    }
    // Bound actual reads too: the file may grow after stat().
    const parts = []; let size = 0;
    for (;;) {
      assertActive();
      const part = Buffer.alloc(Math.min(65536, limit + 1 - size));
      const { bytesRead } = await handle.read(part);
      assertActive();
      if (!bytesRead) break;
      size += bytesRead; if (size > limit) throw new Error(code);
      parts.push(part.subarray(0, bytesRead));
    }
    return Buffer.concat(parts, size);
  } catch { throw new Error(code); }
  finally { if (handle) await handle.close(); }
}

async function readAssetBytes(file, assertActive = () => {}) {
  return readBoundedFile(file, ASSET_LIMIT, 'KDNA_ASSET_INPUT_INVALID', assertActive);
}

async function readAuthoredInput(file) {
  let bytes;
  try {
    bytes = await readBoundedFile(file, INPUT_LIMIT, 'KDNA_AUTHORED_INPUT_INVALID');
  } catch {
    // The reader cannot separate "cannot be opened" from "over the transport
    // limit" here; it reports only what it knows.
    invalid({ field: null, reason: 'unreadable_or_over_limit', limit_bytes: INPUT_LIMIT });
  }
  let authored;
  try {
    authored = parseJsonBytes(bytes);
  } catch (error) {
    invalid(error?.diagnostic ?? { field: '/', reason: 'not_json', expected: 'one UTF-8 JSON object' });
  }
  keys(authored, ['manifest', 'payload', 'members'], '/');
  if (!Array.isArray(authored.members)) {
    invalid({
      field: '/members',
      reason: authored.members === null ? 'null' : 'not_array',
      expected: 'array of attachment descriptors',
    });
  }
  if (authored.members.length > 128) {
    invalid({ field: '/members', reason: 'too_many', limit: 128, actual: authored.members.length });
  }
  let total = 0;
  const members = authored.members.map((member, index) => {
    const at = '/members/' + index;
    keys(member, ['name', 'type', 'mode', 'bytes_base64'], at);
    if (typeof member.name !== 'string') invalid({ field: at + '/name', reason: 'wrong_type', expected: 'string' });
    if (member.type !== 'file') invalid({ field: at + '/type', reason: 'wrong_value', expected: 'file', actual: member.type });
    if (!Number.isInteger(member.mode) || member.mode < 0 || member.mode > 65535) {
      invalid({ field: at + '/mode', reason: 'wrong_value', expected: 'integer 0..65535', actual: member.mode });
    }
    if (typeof member.bytes_base64 !== 'string') {
      invalid({ field: at + '/bytes_base64', reason: 'wrong_type', expected: 'canonical base64 string' });
    }
    const encoded = member.bytes_base64;
    if (encoded.length > 4 * Math.ceil(MEMBER_LIMIT / 3) || encoded.length % 4 !== 0) {
      invalid({ field: at + '/bytes_base64', reason: 'over_limit_or_not_padded', limit_bytes: MEMBER_LIMIT });
    }
    let body;
    try {
      body = Buffer.from(encoded, 'base64');
    } catch {
      invalid({ field: at + '/bytes_base64', reason: 'not_base64' });
    }
    total += body.length;
    if (body.toString('base64') !== encoded) {
      invalid({ field: at + '/bytes_base64', reason: 'not_canonical_base64' });
    }
    if (body.length > MEMBER_LIMIT) {
      invalid({ field: at + '/bytes_base64', reason: 'over_limit', limit_bytes: MEMBER_LIMIT, actual: body.length });
    }
    if (total > TOTAL_LIMIT) {
      invalid({ field: '/members', reason: 'over_limit', limit_bytes: TOTAL_LIMIT, actual: total });
    }
    return { name: member.name, type: member.type, mode: member.mode, bytes: new Uint8Array(body) };
  });
  return { manifest: authored.manifest, payload: authored.payload, members };
}

async function saveNewAsset(file, bytes, assertActive = () => {}, options = {}) {
  if (!isValidPathString(file)) throw new Error('KDNA_SAVE_FAILED');
  const mode = Number.isInteger(options?.mode) ? options.mode : 0o644;
  const stageMode = process.platform === 'win32' ? (mode | 0o200) : mode;
  const temporary = path.join(path.dirname(file), '.kdna-save-' + randomUUID());
  let handle, owned = false, published = false;
  try {
    assertActive();
    handle = await fs.open(temporary, 'wx', stageMode); owned = true;
    await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = null;
    assertActive();
    // link() commits the complete file atomically and never replaces a target.
    try {
      await fs.link(temporary, file); published = true;
    } catch (linkError) {
      // On Windows volumes where hard links are unsupported/denied (FAT32/exFAT -> EINVAL, restricted shares -> EACCES/EPERM),
      // fall back to exclusive O_CREAT|O_EXCL write ('wx') so existing targets are still never replaced.
      if (process.platform === 'win32' && ['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV', 'EINVAL', 'EACCES'].includes(linkError?.code)) {
        const direct = await fs.open(file, 'wx', stageMode);
        try {
          await direct.writeFile(bytes);
          await direct.sync();
          published = true;
        } catch (writeError) {
          await direct.close().catch(() => undefined);
          await fs.unlink(file).catch(() => undefined);
          throw writeError;
        }
        await direct.close().catch(() => undefined);
      } else {
        throw linkError;
      }
    }
    if (process.platform === 'win32' && stageMode !== mode) {
      await fs.chmod(file, mode).catch(() => undefined);
    }
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('KDNA_OUTPUT_EXISTS');
    throw new Error('KDNA_SAVE_FAILED');
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    if (owned) {
      if (process.platform === 'win32') await fs.chmod(temporary, 0o600).catch(() => undefined);
      try { await fs.unlink(temporary); }
      catch { if (published) return { cleanup: 'temporary_retained' }; }
    }
  }
  return { cleanup: 'complete' };
}

const DARWIN_SYSTEM_SYMLINKS = new Map([
  ['/var', 'private/var'],
  ['/tmp', 'private/tmp'],
  ['/etc', 'private/etc'],
]);

async function checkDirectoryChainNoSymlinks(targetDir, { platform = process.platform, fsPromises = fs } = {}) {
  if (!isValidPathString(targetDir)) {
    return { ok: false, reason: 'invalid_path', path: targetDir };
  }
  const p = pathModuleFor(platform);
  const rawInput = platform === 'win32' ? targetDir.replace(/\//g, '\\') : targetDir;
  let parsedRoot;
  let rawSegments;
  if (p.isAbsolute(rawInput)) {
    parsedRoot = p.parse(rawInput).root;
    rawSegments = rawInput.slice(parsedRoot.length).split(p.sep).filter(Boolean);
  } else {
    const cwdRaw = platform === 'win32' ? process.cwd().replace(/\//g, '\\') : process.cwd();
    parsedRoot = p.parse(cwdRaw).root;
    const cwdSegments = cwdRaw.slice(parsedRoot.length).split(p.sep).filter(Boolean);
    const relSegments = rawInput.split(p.sep).filter(Boolean);
    rawSegments = [...cwdSegments, ...relSegments];
  }

  // Walk EVERY raw segment BEFORE collapsing `..` so `sym-to-sub/../sibling`
  // hits `lstat(sym-to-sub)` and fails closed instead of being lexically collapsed.
  const stack = [];
  let seenMissing = false;
  for (const seg of rawSegments) {
    if (seg === '.') continue;
    if (seg === '..') {
      if (seenMissing) {
        return {
          ok: false,
          reason: 'invalid_path',
          path: p.join(parsedRoot, ...stack, '..'),
        };
      }
      if (stack.length > 0) stack.pop();
      continue;
    }
    if (seenMissing) {
      stack.push(seg);
      continue;
    }
    const cursor = p.join(parsedRoot, ...stack, seg);
    let st;
    try {
      st = await fsPromises.lstat(cursor);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        seenMissing = true;
        stack.push(seg);
        continue;
      }
      return { ok: false, reason: 'stat_failed', path: cursor };
    }
    if (st.isSymbolicLink()) {
      if (platform === 'darwin' && DARWIN_SYSTEM_SYMLINKS.has(cursor)) {
        try {
          const linkTarget = await fsPromises.readlink(cursor);
          if (linkTarget === DARWIN_SYSTEM_SYMLINKS.get(cursor)) {
            stack.length = 0;
            for (const targetSeg of linkTarget.split('/').filter(Boolean)) {
              const targetCursor = p.join(parsedRoot, ...stack, targetSeg);
              const targetStat = await fsPromises.lstat(targetCursor);
              if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
                return { ok: false, reason: 'symlink_ancestor', path: cursor };
              }
              stack.push(targetSeg);
            }
            continue;
          }
        } catch { /* fall through to refuse */ }
      }
      return { ok: false, reason: 'symlink_ancestor', path: cursor };
    }
    if (!st.isDirectory()) {
      return { ok: false, reason: 'not_directory', path: cursor };
    }
    stack.push(seg);
  }
  return { ok: true, resolvedPath: p.join(parsedRoot, ...stack) };
}

async function saveInPlaceAtomic(file, bytes, assertActive = () => {}, options = {}) {
  if (!isValidPathString(file) || file.endsWith('/') || file.endsWith('\\')) {
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED' });
  }
  const leafName = path.basename(file);
  if (!leafName || leafName === '.' || leafName === '..') {
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED' });
  }
  assertActive();
  const dirCheck = await checkDirectoryChainNoSymlinks(path.dirname(file));
  if (!dirCheck.ok) {
    throw Object.assign(new Error('KDNA_IN_PLACE_SYMLINK_REFUSED'), { code: 'KDNA_IN_PLACE_SYMLINK_REFUSED', detail: dirCheck });
  }
  const safeFile = path.join(dirCheck.resolvedPath, leafName);
  let preStat;
  try {
    preStat = await fs.lstat(safeFile);
  } catch {
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', reason: 'target_missing_or_unreadable' });
  }
  if (preStat.isSymbolicLink()) {
    throw Object.assign(new Error('KDNA_IN_PLACE_SYMLINK_REFUSED'), { code: 'KDNA_IN_PLACE_SYMLINK_REFUSED', reason: 'target_is_symlink' });
  }
  if (!preStat.isFile()) {
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', reason: 'target_not_regular_file' });
  }
  const mode = Number.isInteger(options?.mode) ? options.mode : 0o600;
  const stageMode = process.platform === 'win32' ? (mode | 0o200) : mode;
  const temporary = path.join(dirCheck.resolvedPath, '.kdna-inplace-' + randomUUID());
  let handle = null;
  let owned = false;
  let replaced = false;
  try {
    assertActive();
    handle = await fs.open(temporary, 'wx', stageMode);
    owned = true;
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    assertActive();
    const recheck = await fs.lstat(safeFile);
    if (recheck.isSymbolicLink() || !recheck.isFile()) {
      throw Object.assign(new Error('KDNA_IN_PLACE_SYMLINK_REFUSED'), { code: 'KDNA_IN_PLACE_SYMLINK_REFUSED', reason: 'target_changed_to_symlink' });
    }
    try {
      await fs.rename(temporary, safeFile);
      replaced = true;
    } catch (renameErr) {
      if (process.platform === 'win32' && ['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(renameErr?.code)) {
        const backup = path.join(dirCheck.resolvedPath, '.kdna-inplace-bak-' + randomUUID());
        await fs.chmod(safeFile, 0o600).catch(() => undefined);
        await fs.rename(safeFile, backup);
        try {
          await fs.rename(temporary, safeFile);
          replaced = true;
          await fs.unlink(backup).catch(() => undefined);
        } catch (swapErr) {
          await fs.rename(backup, safeFile).catch(() => undefined);
          throw swapErr;
        }
      } else {
        throw renameErr;
      }
    }
    if (process.platform === 'win32' && stageMode !== mode) {
      await fs.chmod(safeFile, mode).catch(() => undefined);
    }
  } catch (error) {
    if (error?.code === 'KDNA_IN_PLACE_SYMLINK_REFUSED') throw error;
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', cause: error });
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    if (owned && !replaced) {
      if (process.platform === 'win32') await fs.chmod(temporary, 0o600).catch(() => undefined);
      await fs.unlink(temporary).catch(() => undefined);
    }
  }
  return { cleanup: 'complete', in_place: true };
}

async function appendReceiptLine(filePath, lineUtf8, assertActive = () => {}, deps = {}) {
  assertActive();
  const fsPromises = deps.fsPromises ?? fs;
  const platform = deps.platform ?? process.platform;
  if (!isValidPathString(filePath) || filePath.endsWith('/') || filePath.endsWith('\\')) {
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', reason: 'invalid_receipt_path' });
  }
  const p = pathModuleFor(platform);
  const rawPath = platform === 'win32' ? filePath.replace(/\//g, '\\') : filePath;
  const leafName = p.basename(rawPath);
  if (!leafName || leafName === '.' || leafName === '..') {
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', reason: 'invalid_receipt_path' });
  }
  const preDirCheck = await checkDirectoryChainNoSymlinks(p.dirname(rawPath), { platform, fsPromises });
  if (!preDirCheck.ok) {
    if (preDirCheck.reason === 'symlink_ancestor') {
      throw Object.assign(new Error('KDNA_RECEIPT_SYMLINK_REFUSED'), {
        code: 'KDNA_RECEIPT_SYMLINK_REFUSED',
        reason: 'symlink_ancestor',
        detail: preDirCheck,
      });
    }
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', detail: preDirCheck });
  }
  const parentDir = preDirCheck.resolvedPath;
  const normalized = p.join(parentDir, leafName);
  try {
    await fsPromises.mkdir(parentDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', cause: err });
  }
  const postDirCheck = await checkDirectoryChainNoSymlinks(parentDir, { platform, fsPromises });
  if (!postDirCheck.ok) {
    if (postDirCheck.reason === 'symlink_ancestor') {
      throw Object.assign(new Error('KDNA_RECEIPT_SYMLINK_REFUSED'), {
        code: 'KDNA_RECEIPT_SYMLINK_REFUSED',
        reason: 'symlink_ancestor',
        detail: postDirCheck,
      });
    }
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', detail: postDirCheck });
  }
  let preStat = null;
  try {
    preStat = await fsPromises.lstat(normalized);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', cause: err });
    }
  }
  if (preStat) {
    if (preStat.isSymbolicLink() || !preStat.isFile()) {
      throw Object.assign(new Error('KDNA_RECEIPT_SYMLINK_REFUSED'), {
        code: 'KDNA_RECEIPT_SYMLINK_REFUSED',
        reason: preStat.isSymbolicLink() ? 'target_is_symlink' : 'target_not_regular_file',
      });
    }
  }
  const openFlags = deps.openFlags ?? (
    constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | (constants.O_NOFOLLOW || 0)
  );
  let handle = null;
  try {
    assertActive();
    try {
      handle = await fsPromises.open(normalized, openFlags, 0o600);
    } catch (openErr) {
      if (openErr?.code === 'ELOOP' || openErr?.code === 'EMLINK') {
        throw Object.assign(new Error('KDNA_RECEIPT_SYMLINK_REFUSED'), {
          code: 'KDNA_RECEIPT_SYMLINK_REFUSED',
          reason: 'open_nofollow_refused',
          cause: openErr,
        });
      }
      throw openErr;
    }
    assertActive();
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw Object.assign(new Error('KDNA_RECEIPT_SYMLINK_REFUSED'), {
        code: 'KDNA_RECEIPT_SYMLINK_REFUSED',
        reason: 'opened_not_regular_file',
      });
    }
    if (preStat && preStat.ino !== 0 && stat.ino !== 0 && (preStat.ino !== stat.ino || preStat.dev !== stat.dev)) {
      throw Object.assign(new Error('KDNA_RECEIPT_SYMLINK_REFUSED'), {
        code: 'KDNA_RECEIPT_SYMLINK_REFUSED',
        reason: 'target_identity_changed',
      });
    }
    if (platform !== 'win32') {
      if (typeof handle.chmod !== 'function') {
        throw Object.assign(new Error('KDNA_RECEIPT_PERMISSIONS_FAILED'), {
          code: 'KDNA_SAVE_FAILED',
          reason: 'receipt_chmod_unavailable',
        });
      }
      try {
        await handle.chmod(0o600);
      } catch (chmodErr) {
        const afterErrStat = await handle.stat().catch(() => stat);
        if ((afterErrStat.mode & 0o077) !== 0) {
          throw Object.assign(new Error('KDNA_RECEIPT_PERMISSIONS_FAILED'), {
            code: 'KDNA_SAVE_FAILED',
            reason: 'receipt_permissions_too_permissive',
            cause: chmodErr,
          });
        }
      }
      const postChmodStat = await handle.stat();
      if ((postChmodStat.mode & 0o077) !== 0) {
        throw Object.assign(new Error('KDNA_RECEIPT_PERMISSIONS_FAILED'), {
          code: 'KDNA_SAVE_FAILED',
          reason: 'receipt_permissions_too_permissive',
        });
      }
    }
    const cleanLine = String(lineUtf8 ?? '').replace(/\r?\n$/, '');
    const payload = Buffer.from(cleanLine + '\n', 'utf8');
    let offset = 0;
    while (offset < payload.length) {
      assertActive();
      const { bytesWritten } = await handle.write(payload, offset, payload.length - offset);
      if (!bytesWritten) throw new Error('short_write');
      offset += bytesWritten;
    }
    await handle.sync();
  } catch (error) {
    if (error?.code === 'KDNA_RECEIPT_SYMLINK_REFUSED') throw error;
    throw Object.assign(new Error('KDNA_SAVE_FAILED'), { code: 'KDNA_SAVE_FAILED', cause: error });
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
  return { file: normalized, mode: '0600' };
}

module.exports = {
  parseJsonBytes,
  readAuthoredInput,
  readAssetBytes,
  readBoundedFile,
  saveNewAsset,
  saveInPlaceAtomic,
  appendReceiptLine,
  isValidPathString,
  normalizePathForPlatform,
  canonicalPathKey,
  isSameCanonicalPath,
  isPathInsideRoot,
  validateExplicitFilePath,
  checkDirectoryChainNoSymlinks,
};
