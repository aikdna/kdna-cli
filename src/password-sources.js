'use strict';
// Native lightweight OS keychain & external password-command resolvers.
// Always invokes child processes via execFileSync(..., { shell: false }),
// keeps passphrases strictly in zeroed in-memory Buffers/Uint8Arrays,
// creates zero plaintext temp files on disk, and fails closed without
// leaking secret bytes into errors, stderr, JSON outputs, or receipts.
const { execFileSync } = require('node:child_process');

const MAX_PASSWORD_BYTES = 4096;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_KEYCHAIN_SERVICE = 'kdna';
const MAX_CMD_LENGTH = 4096;
const MAX_KEYCHAIN_PART_LENGTH = 256;

const FORBIDDEN_CMD_CHARS = new Set([';', '|', '&', '`', '>', '<', '\n', '\r', '\0']);

// Static PowerShell script for native Win32 CredMan lookup (advapi32.dll CredReadW).
// Reads target strictly from env var KDNA_CREDMAN_TARGET (zero string interpolation).
// Exit codes: 2 = missing env var, 44 = entry not found, 45 = corrupt/invalid blob,
// 46 = Constrained Language Mode / WDAC / AppLocker / Add-Type unavailable.
const WIN32_CREDMAN_SCRIPT = [
  'if ($ExecutionContext.SessionState.LanguageMode -ne "FullLanguage") { exit 46 }',
  '$t = $env:KDNA_CREDMAN_TARGET',
  'if ([string]::IsNullOrEmpty($t)) { exit 2 }',
  'try {',
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class KdnaCredMan {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
  '  public struct CREDENTIAL {',
  '    public uint Flags; public uint Type; public string TargetName; public string Comment;',
  '    public long LastWritten; public uint CredentialBlobSize; public IntPtr CredentialBlob;',
  '    public uint Persist; public uint AttributeCount; public IntPtr Attributes;',
  '    public string TargetAlias; public string UserName;',
  '  }',
  '  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
  '  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr ptr);',
  '  [DllImport("advapi32.dll")]',
  '  public static extern void CredFree(IntPtr ptr);',
  '  public static byte[] ReadGeneric(string target) {',
  '    IntPtr ptr;',
  '    if (!CredRead(target, 1u, 0u, out ptr) || ptr == IntPtr.Zero) return null;',
  '    try {',
  '      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));',
  '      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return new byte[0];',
  '      byte[] blob = new byte[cred.CredentialBlobSize];',
  '      Marshal.Copy(cred.CredentialBlob, blob, 0, (int)cred.CredentialBlobSize);',
  '      return blob;',
  '    } finally { CredFree(ptr); }',
  '  }',
  '}',
  '"@ -ErrorAction Stop',
  '} catch { exit 46 }',
  '$b = [KdnaCredMan]::ReadGeneric($t)',
  'if ($null -eq $b -or $b.Length -eq 0) { exit 44 }',
  '$utf8Strict = New-Object System.Text.UTF8Encoding($false, $true)',
  '$utf16Strict = New-Object System.Text.UnicodeEncoding($false, $false, $true)',
  '$out = $null',
  'try {',
  '  if ($b.Length -ge 2 -and $b[0] -eq 0xFF -and $b[1] -eq 0xFE) {',
  '    if ($b.Length -eq 2 -or ($b.Length % 2 -ne 0)) { exit 45 }',
  '    $txt = $utf16Strict.GetString($b, 2, $b.Length - 2)',
  '    $out = $utf8Strict.GetBytes($txt)',
  '  } elseif ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF) {',
  '    if ($b.Length -eq 3) { exit 45 }',
  '    $txt = $utf8Strict.GetString($b, 3, $b.Length - 3)',
  '    $out = $utf8Strict.GetBytes($txt)',
  '  } else {',
  '    $hasNull = $false',
  '    for ($i = 0; $i -lt $b.Length; $i++) { if ($b[$i] -eq 0) { $hasNull = $true; break } }',
  '    if ($hasNull) {',
  '      if ($b.Length % 2 -ne 0) { exit 45 }',
  '      $txt = $utf16Strict.GetString($b)',
  '      $out = $utf8Strict.GetBytes($txt)',
  '    } else {',
  '      $utf8Ok = $false',
  '      try { [void]$utf8Strict.GetString($b); $utf8Ok = $true } catch { $utf8Ok = $false }',
  '      if ($utf8Ok) {',
  '        $out = $b',
  '      } elseif ($b.Length % 2 -eq 0) {',
  '        $txt = $utf16Strict.GetString($b)',
  '        $out = $utf8Strict.GetBytes($txt)',
  '      } else {',
  '        exit 45',
  '      }',
  '    }',
  '  }',
  '  if ($null -eq $out -or $out.Length -eq 0) { exit 45 }',
  '  for ($i = 0; $i -lt $out.Length; $i++) { if ($out[$i] -eq 0) { exit 45 } }',
  '  $s = [Console]::OpenStandardOutput(); $s.Write($out, 0, $out.Length); $s.Flush()',
  '} catch {',
  '  exit 45',
  '} finally {',
  '  if ($null -ne $out -and -not [object]::ReferenceEquals($out, $b)) { [Array]::Clear($out, 0, $out.Length) }',
  '  [Array]::Clear($b, 0, $b.Length)',
  '}',
].join('\n');

const WIN32_CREDMAN_ENCODED = Buffer.from(WIN32_CREDMAN_SCRIPT, 'utf16le').toString('base64');

function zeroBytes(bytes) {
  if (bytes instanceof Uint8Array) bytes.fill(0);
}

function makeCodeError(code, reason) {
  const err = new Error(code);
  err.code = code;
  if (reason) err.reason = reason;
  return err;
}

const WIN32_CLM_WDAC_PATTERNS = Object.freeze([
  'constrainedlanguage',
  'constrained language',
  'not supported in this language mode',
  'cannot add type',
  'add-type',
  'applocker',
  'application control',
  'wdac',
  'code integrity',
  'csc.exe',
  'blocked by group policy',
  'restricted by your system administrator',
]);

function classifyWin32CredManFailure(err) {
  if (!err || typeof err !== 'object') return null;
  if (err.status === 46) return 'win32_powershell_clm_or_wdac_blocked';
  if (err.code === 'EACCES' || err.code === 'EPERM') return 'win32_powershell_blocked';
  const rawStderr = Buffer.isBuffer(err.stderr)
    ? err.stderr.toString('utf8', 0, Math.min(err.stderr.length, 4096))
    : (typeof err.stderr === 'string' ? err.stderr.slice(0, 4096) : '');
  const rawMsg = typeof err.message === 'string' ? err.message.slice(0, 4096) : '';
  const combined = `${rawStderr}\n${rawMsg}`.toLowerCase();
  if (WIN32_CLM_WDAC_PATTERNS.some(pat => combined.includes(pat))) {
    return 'win32_powershell_clm_or_wdac_blocked';
  }
  if (Number.isInteger(err.status) && err.status !== 0 && err.status !== 44 && err.status !== 45) {
    return 'win32_credman_unavailable';
  }
  return null;
}

function scrubChildError(err) {
  if (!err || typeof err !== 'object') return;
  zeroBytes(err.stdout);
  zeroBytes(err.stderr);
  if (Array.isArray(err.output)) {
    for (const part of err.output) zeroBytes(part);
  }
}

function decodeWin32CredManBlob(raw) {
  if (!(raw instanceof Uint8Array) || raw.length === 0) {
    throw makeCodeError('KDNA_PASSWORD_INVALID', 'empty_secret');
  }
  const len = raw.length;
  const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const utf16leDecoder = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });
  const hasNul = (bytes) => {
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] === 0x00) return true;
    }
    return false;
  };
  const decodeUtf16Le = (slice) => {
    if (slice.length === 0) {
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'empty_secret');
    }
    if (slice.length % 2 !== 0) {
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'invalid_utf16le_length');
    }
    let text;
    try {
      text = utf16leDecoder.decode(slice);
    } catch {
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'invalid_utf16le_blob');
    }
    const encoded = new Uint8Array(Buffer.from(text, 'utf8'));
    if (encoded.length === 0) {
      zeroBytes(encoded);
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'empty_secret');
    }
    if (hasNul(encoded)) {
      zeroBytes(encoded);
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'secret_contains_nul');
    }
    return encoded;
  };

  // 1. Explicit UTF-16LE BOM (FF FE) -> strict UTF-16LE
  if (len >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return decodeUtf16Le(raw.subarray(2));
  }
  // 2. Explicit UTF-8 BOM (EF BB BF) -> strict UTF-8
  if (len >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    const body = raw.subarray(3);
    if (body.length === 0) {
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'empty_secret');
    }
    try {
      utf8Decoder.decode(body);
    } catch {
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'invalid_utf8_blob');
    }
    if (hasNul(body)) {
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'secret_contains_nul');
    }
    return new Uint8Array(body);
  }
  // 3. Contains 0x00 NUL byte -> UTF-16LE if even length, else fail closed
  if (hasNul(raw)) {
    return decodeUtf16Le(raw);
  }
  // 4. No BOM and no 0x00: try strict UTF-8 first; on failure with even byte
  //    length, decode strict UTF-16LE (handles pure CJK/UTF-16LE blobs without NULs).
  try {
    utf8Decoder.decode(raw);
    return new Uint8Array(raw);
  } catch {
    if (len % 2 === 0) {
      return decodeUtf16Le(raw);
    }
    throw makeCodeError('KDNA_PASSWORD_INVALID', 'invalid_credman_blob');
  }
}

function sanitizeSecretBuffer(raw) {
  const buf = raw instanceof Uint8Array ? raw : Buffer.from(String(raw ?? ''), 'utf8');
  let end = buf.length;
  if (end > 0 && buf[end - 1] === 0x0a) end--;
  if (end > 0 && buf[end - 1] === 0x0d) end--;
  const out = new Uint8Array(buf.subarray(0, end));
  zeroBytes(buf);
  if (out.length === 0 || out.length > MAX_PASSWORD_BYTES) {
    zeroBytes(out);
    throw makeCodeError('KDNA_PASSWORD_INVALID', out.length === 0 ? 'empty_secret' : 'secret_too_long');
  }
  for (let i = 0; i < out.length; i++) {
    if (out[i] === 0x00) {
      zeroBytes(out);
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'secret_contains_nul');
    }
  }
  return out;
}

function hasControlChar(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function parseKeychainSpec(spec) {
  if (typeof spec !== 'string' || spec.trim().length === 0 || spec.length > MAX_KEYCHAIN_PART_LENGTH * 2 + 1) {
    throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_INVALID', 'empty_or_oversized_spec');
  }
  if (hasControlChar(spec)) {
    throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_INVALID', 'control_char_in_spec');
  }
  const sep = spec.indexOf(':');
  const service = sep === -1 ? DEFAULT_KEYCHAIN_SERVICE : spec.slice(0, sep);
  const account = sep === -1 ? spec : spec.slice(sep + 1);
  if (
    service.trim().length === 0
    || account.trim().length === 0
    || service.length > MAX_KEYCHAIN_PART_LENGTH
    || account.length > MAX_KEYCHAIN_PART_LENGTH
  ) {
    throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_INVALID', 'invalid_service_or_account');
  }
  if (service.startsWith('-') || account.startsWith('-')) {
    throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_INVALID', 'leading_dash_refused');
  }
  return { service, account };
}

function parsePasswordCommand(rawCmd, { platform = process.platform } = {}) {
  if (typeof rawCmd !== 'string' || rawCmd.trim().length === 0) {
    throw makeCodeError('KDNA_PASSWORD_CMD_UNSAFE', 'empty_command');
  }
  if (rawCmd.length > MAX_CMD_LENGTH) {
    throw makeCodeError('KDNA_PASSWORD_CMD_UNSAFE', 'command_too_long');
  }
  for (let i = 0; i < rawCmd.length; i++) {
    const ch = rawCmd[i];
    if (FORBIDDEN_CMD_CHARS.has(ch)) {
      throw makeCodeError('KDNA_PASSWORD_CMD_UNSAFE', 'shell_metacharacter_refused');
    }
    if (ch === '$' && rawCmd[i + 1] === '(') {
      throw makeCodeError('KDNA_PASSWORD_CMD_UNSAFE', 'shell_substitution_refused');
    }
  }
  const tokens = [];
  let current = '';
  let inToken = false;
  let quote = null;
  for (let i = 0; i < rawCmd.length; i++) {
    const ch = rawCmd[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < rawCmd.length && (rawCmd[i + 1] === '"' || rawCmd[i + 1] === '\\')) {
        current += rawCmd[++i];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === '\\' && platform !== 'win32') {
      if (i + 1 >= rawCmd.length) {
        throw makeCodeError('KDNA_PASSWORD_CMD_UNSAFE', 'unterminated_escape');
      }
      current += rawCmd[++i];
      inToken = true;
      continue;
    }
    current += ch;
    inToken = true;
  }
  if (quote !== null) {
    throw makeCodeError('KDNA_PASSWORD_CMD_UNSAFE', 'unterminated_quote');
  }
  if (inToken) tokens.push(current);
  if (tokens.length === 0 || tokens[0].length === 0) {
    throw makeCodeError('KDNA_PASSWORD_CMD_UNSAFE', 'empty_command');
  }
  return { bin: tokens[0], args: tokens.slice(1) };
}

function resolvePasswordKeychain(spec, {
  platform = process.platform,
  execFileSync: execSync = execFileSync,
  env = process.env,
  timeout = DEFAULT_TIMEOUT_MS,
} = {}) {
  const { service, account } = parseKeychainSpec(spec);
  let bin;
  let args;
  let childEnv = env;
  if (platform === 'darwin') {
    bin = 'security';
    args = ['find-generic-password', '-w', '-s', service, '-a', account];
  } else if (platform === 'linux') {
    bin = 'secret-tool';
    args = ['lookup', 'service', service, 'account', account];
  } else if (platform === 'win32') {
    bin = 'powershell.exe';
    args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN32_CREDMAN_ENCODED];
    childEnv = { ...env, KDNA_CREDMAN_TARGET: `${service}:${account}` };
  } else {
    throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE', 'unsupported_platform');
  }
  let raw;
  try {
    raw = execSync(bin, args, {
      shell: false,
      timeout,
      maxBuffer: MAX_PASSWORD_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
      windowsHide: true,
    });
  } catch (err) {
    const win32UnavailableReason = platform === 'win32' ? classifyWin32CredManFailure(err) : null;
    scrubChildError(err);
    if (err && err.code === 'ENOENT') {
      throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE', 'keychain_tool_unavailable');
    }
    if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
      throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE', win32UnavailableReason || 'keychain_tool_blocked');
    }
    if (err && (err.code === 'ETIMEDOUT' || err.killed === true)) {
      throw makeCodeError('KDNA_PASSWORD_CMD_TIMEOUT', 'keychain_timeout');
    }
    if (err && (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || err.code === 'ENOBUFS')) {
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'secret_too_long');
    }
    if (platform === 'win32') {
      if (err && err.status === 45) {
        throw makeCodeError('KDNA_PASSWORD_INVALID', 'invalid_credman_blob');
      }
      if (err && err.status === 44) {
        throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_NOT_FOUND', 'keychain_lookup_failed');
      }
      if (win32UnavailableReason) {
        throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE', win32UnavailableReason);
      }
    }
    throw makeCodeError('KDNA_PASSWORD_KEYCHAIN_NOT_FOUND', 'keychain_lookup_failed');
  }
  return sanitizeSecretBuffer(raw);
}

function resolvePasswordCmd(rawCmd, {
  platform = process.platform,
  execFileSync: execSync = execFileSync,
  env = process.env,
  timeout = DEFAULT_TIMEOUT_MS,
} = {}) {
  const { bin, args } = parsePasswordCommand(rawCmd, { platform });
  let raw;
  try {
    raw = execSync(bin, args, {
      shell: false,
      timeout,
      maxBuffer: MAX_PASSWORD_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    });
  } catch (err) {
    scrubChildError(err);
    if (err && (err.code === 'ETIMEDOUT' || err.killed === true)) {
      throw makeCodeError('KDNA_PASSWORD_CMD_TIMEOUT', 'command_timeout');
    }
    if (err && (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || err.code === 'ENOBUFS')) {
      throw makeCodeError('KDNA_PASSWORD_INVALID', 'secret_too_long');
    }
    throw makeCodeError('KDNA_PASSWORD_CMD_FAILED', 'command_execution_failed');
  }
  return sanitizeSecretBuffer(raw);
}

module.exports = {
  MAX_PASSWORD_BYTES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_KEYCHAIN_SERVICE,
  WIN32_CREDMAN_SCRIPT,
  decodeWin32CredManBlob,
  sanitizeSecretBuffer,
  parseKeychainSpec,
  parsePasswordCommand,
  resolvePasswordKeychain,
  resolvePasswordCmd,
};
