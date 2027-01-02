'use strict';
// Human (plain text, no ANSI) renderers for the JSON the CLI emits for `inspect`, `validate [--system]`,
// `validate-input`, `diff` rejections and `read`, plus `compactReadResult` behind `read --compact`.
// Every renderer is total: an unknown shape degrades to status/code plus pretty JSON, never a throw.

const { englishAliasFor, chineseLabelFor } = require('./draft.js');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const WIDTH = 100;
const REALITY_PRECEDENCE_HEADER = 'Reality > File: verified live facts (primary sources, current state, and direct observations) take precedence over stale factual premises in this file; note any stale premise explicitly while keeping human priorities, boundaries, and conflict brakes intact.';

function isEastAsianWide(cp) {
  return (cp >= 0x1100 && cp <= 0x115f)
    || (cp >= 0x2e80 && cp <= 0x303e)
    || (cp >= 0x3040 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe6f)
    || (cp >= 0xff01 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x20000 && cp <= 0x2fffd)
    || (cp >= 0x30000 && cp <= 0x3fffd);
}

function isCjkBreakable(cp) {
  return (cp >= 0x2e80 && cp <= 0x9fff)
    || (cp >= 0x3400 && cp <= 0x4dbf)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0x20000 && cp <= 0x2fffd);
}

const OPEN_CJK_PUNCT = new Set([...'（《【「『“‘〈〔〖']);
const CLOSE_CJK_PUNCT = new Set([...'，。！？；：、）》】」』”’〉〕〗…—']);
const ASCII_OPEN_PUNCT = new Set([...'([{']);
const ASCII_CLOSE_PUNCT = new Set([...'.,;:!?)]}"\'']);

function displayWidth(str) {
  let w = 0;
  for (const ch of String(str)) w += isEastAsianWide(ch.codePointAt(0)) ? 2 : 1;
  return w;
}

// Recognize short CJK field labels such as `触发条件：` or `替代限制：` as atomic
// tokens so hard-wrapping never splits a field label across two lines.
function matchCjkFieldLabel(chars, start) {
  let j = start;
  let count = 0;
  while (j < chars.length && count < 8 && isCjkBreakable(chars[j].codePointAt(0))) {
    j++;
    count++;
  }
  if (count >= 2 && j < chars.length && chars[j] === '：') {
    return j + 1;
  }
  return -1;
}

function tokenizeParagraph(paragraph) {
  const chars = [...String(paragraph)];
  const tokens = [];
  let i = 0;
  let sawSpace = false;
  while (i < chars.length) {
    const ch = chars[i];
    if (/\s/u.test(ch)) {
      sawSpace = true;
      i++;
      continue;
    }
    // Absorb leading opening quotes/brackets before a CJK character or label.
    const nextIsCjk = i + 1 < chars.length && (OPEN_CJK_PUNCT.has(chars[i + 1]) || isCjkBreakable(chars[i + 1].codePointAt(0)));
    if ((ch === '"' || ch === '\'' || ASCII_OPEN_PUNCT.has(ch)) && nextIsCjk) {
      let unit = ch;
      i++;
      while (i < chars.length && OPEN_CJK_PUNCT.has(chars[i])) unit += chars[i++];
      const labelEnd = matchCjkFieldLabel(chars, i);
      if (labelEnd !== -1) {
        while (i < labelEnd) unit += chars[i++];
      } else if (i < chars.length && isCjkBreakable(chars[i].codePointAt(0))) {
        unit += chars[i++];
      }
      while (i < chars.length && (CLOSE_CJK_PUNCT.has(chars[i]) || (ASCII_CLOSE_PUNCT.has(chars[i]) && (i + 1 >= chars.length || !/[A-Za-z0-9]/.test(chars[i + 1]))))) {
        unit += chars[i++];
      }
      tokens.push({ text: unit, spaceBefore: tokens.length > 0 && sawSpace });
      sawSpace = false;
      continue;
    }
    if (OPEN_CJK_PUNCT.has(ch) || isCjkBreakable(ch.codePointAt(0))) {
      let unit = '';
      while (i < chars.length && OPEN_CJK_PUNCT.has(chars[i])) unit += chars[i++];
      const labelEnd = matchCjkFieldLabel(chars, i);
      if (labelEnd !== -1) {
        while (i < labelEnd) unit += chars[i++];
      } else if (i < chars.length && isCjkBreakable(chars[i].codePointAt(0))) {
        unit += chars[i++];
      }
      while (i < chars.length && (CLOSE_CJK_PUNCT.has(chars[i]) || (ASCII_CLOSE_PUNCT.has(chars[i]) && (i + 1 >= chars.length || !/[A-Za-z0-9]/.test(chars[i + 1]))))) {
        unit += chars[i++];
      }
      tokens.push({ text: unit, spaceBefore: tokens.length > 0 && sawSpace });
      sawSpace = false;
      continue;
    }
    // Avoid stranding standalone closing punctuation (e.g. trailing `"`) onto an orphan line.
    if (!sawSpace && tokens.length > 0 && (CLOSE_CJK_PUNCT.has(ch) || ASCII_CLOSE_PUNCT.has(ch))) {
      let punct = '';
      while (i < chars.length && (CLOSE_CJK_PUNCT.has(chars[i]) || (ASCII_CLOSE_PUNCT.has(chars[i]) && (i + 1 >= chars.length || !/[A-Za-z0-9]/.test(chars[i + 1]))))) {
        punct += chars[i++];
      }
      if (punct) {
        tokens[tokens.length - 1].text += punct;
        continue;
      }
    }
    let word = '';
    while (i < chars.length && !/\s/u.test(chars[i]) && !OPEN_CJK_PUNCT.has(chars[i]) && !isCjkBreakable(chars[i].codePointAt(0))) {
      word += chars[i++];
    }
    tokens.push({ text: word, spaceBefore: tokens.length > 0 && sawSpace });
    sawSpace = false;
  }
  return tokens;
}

function wrap(text, indent = '  ', width = WIDTH, options = {}) {
  const noWrap = options === true || options?.noWrap === true || width === Infinity;
  const paragraphs = String(text ?? '').split('\n');
  if (noWrap) {
    return paragraphs.map(p => indent + p).join('\n');
  }
  const indentWidth = displayWidth(indent);
  const out = [];
  for (const paragraph of paragraphs) {
    const tokens = tokenizeParagraph(paragraph);
    if (tokens.length === 0) {
      out.push(indent);
      continue;
    }
    let line = '';
    let lineWidth = 0;
    for (const token of tokens) {
      const sep = line && token.spaceBefore ? ' ' : '';
      const sepWidth = sep ? 1 : 0;
      const tokenWidth = displayWidth(token.text);
      if (line && indentWidth + lineWidth + sepWidth + tokenWidth > width) {
        out.push(indent + line);
        line = token.text;
        lineWidth = tokenWidth;
      } else {
        line += sep + token.text;
        lineWidth += sepWidth + tokenWidth;
      }
    }
    out.push(indent + line);
  }
  return out.join('\n');
}

const shortDigest = value => (typeof value === 'string' ? value.replace(/^(sha256:)([0-9a-f]{12})[0-9a-f]+$/, '$1$2…') : String(value ?? '-'));
const pretty = value => JSON.stringify(value, null, 2);
const fallback = (title, value) => title + '\n' + pretty(value === undefined ? null : value) + '\n';
const safe = (render, value, name) => {
  try { return render(value); }
  catch (error) { return `${name}: could not render (${error?.message ?? 'error'})\n` + pretty(value === undefined ? null : value) + '\n'; }
};

const STATE_EXPLANATIONS = {
  writer: 'who authored it (not evaluated by reading)',
  confirmation: 'whether the author claim is verified',
  read_permission: 'whether this read was permitted',
  action_authorization: 'whether any action is authorised (reading never authorises one)',
  core: 'the asset passes core format checks',
  interpretation: 'whether the asset could be fully interpreted',
};

const SYSTEM_EXPLANATIONS = {
  KDNA_SYSTEM_SUPPORT_CYCLE: 'Judgments support each other in a loop, so none of them is grounded independently.',
  KDNA_SYSTEM_SUPPORT_CONFLICT_PAIR: 'The same pair of judgments is both supporting and conflicting; their standing is ambiguous.',
  KDNA_SYSTEM_WITHDRAWN_UPSTREAM: 'An active judgment depends on one that has been withdrawn.',
  KDNA_SYSTEM_VALUE_ORDER_DUPLICATE: 'The value order ranks the same item more than once.',
  KDNA_SYSTEM_VALUE_ORDER_MISSING_ENTRIES: 'The value order is scoped to more judgments than it ranks.',
};

const ERROR_CODES = Object.freeze({
  READ_BUDGET_INSUFFICIENT: {
    category: 'read',
    exit_code: 1,
    summary: 'The complete read response exceeds the active --budget limit.',
    next: 'Retry with a larger --budget (above the required bytes shown); nothing was truncated.',
  },
  READ_COMPACT_DEGRADED: {
    category: 'read',
    exit_code: 0,
    summary: 'Compact read output was degraded under --budget-strategy degrade while preserving the Tier-0 safety floor (boundaries, exceptions, misuse, conflict/qualify brakes).',
    next: 'Increase --budget to at least truncation_diagnostic.untruncated_bytes or omit --budget-strategy degrade for complete output.',
  },
  READ_RESPONSE_BUDGET_TOO_SMALL: {
    category: 'read',
    exit_code: 1,
    summary: 'The --budget limit is smaller than the rejection envelope itself.',
    next: 'Retry with a larger --budget (default 1000000; 4000000 for whole_asset); no content was delivered.',
  },
  READ_SELECTION_NOT_FOUND: {
    category: 'read',
    exit_code: 1,
    summary: 'One or more requested judgment IDs do not exist in this asset.',
    next: 'Run `kdna read <file> --mode catalog --allow-read` and use a judgment id it lists.',
  },
  KDNA_JUDGMENT_ID_UNKNOWN: {
    category: 'read',
    exit_code: 1,
    summary: 'Requested --judgment-id value was not found in the admitted asset catalog.',
    next: 'Run `kdna read <file> --mode catalog --allow-read` and select only judgment ids listed in the catalog.',
  },
  KDNA_SECTION_UNKNOWN: {
    category: 'read',
    exit_code: 1,
    summary: 'Requested --section identifier did not match any section in kdna.reading-sections/1.',
    next: 'Run `kdna read <file> --mode catalog --allow-read --format human` and use a listed section id, number, or exact title.',
  },
  KDNA_SECTION_UNAVAILABLE: {
    category: 'read',
    exit_code: 1,
    summary: 'The asset does not declare kdna.reading-sections/1 reading sections.',
    next: 'Select judgments with --judgment-id instead, or declare sections[] in the authoring draft.',
  },
  KDNA_SECTION_EMPTY: {
    category: 'read',
    exit_code: 1,
    summary: 'The matched reading section contains zero judgment IDs present in the admitted asset catalog.',
    next: 'Inspect `kdna read <file> --mode catalog --format human` and choose a non-empty section or pass --judgment-id directly.',
  },
  KDNA_RECEIPT_SYMLINK_REFUSED: {
    category: 'security',
    exit_code: 1,
    summary: 'Refused to append a read receipt through a symlink, symlinked ancestor directory, or non-regular file.',
    next: 'Point `--receipt-out <path>` at a regular file inside a real (non-symlink) directory.',
  },
  KDNA_READ_ALL_LIMIT_EXCEEDED: {
    category: 'read',
    exit_code: 1,
    summary: 'The asset contains more than 25 judgments, exceeding the single-step `kdna read --all` soft cap.',
    next: 'Use two-step reading: run `kdna read <file> --mode catalog` first, then select only the relevant judgments with `--mode exact_selection --judgment-id <id1,id2>`.',
  },
  KDNA_READ_ALL_TOO_LARGE: {
    category: 'read',
    exit_code: 1,
    summary: 'The projected output of `kdna read --all` exceeds the single-step byte ceiling (default 32,768 bytes / 32 KiB).',
    next: 'Use two-step reading (`kdna read <file> --mode catalog` then `--mode exact_selection --judgment-id <id1,id2>`), or pass `--max-all-bytes <bytes>` to override intentionally.',
  },
  KDNA_READ_PERMISSION_REQUIRED: {
    category: 'permission',
    exit_code: 1,
    summary: 'Local read permission was not granted for this invocation.',
    next: 'Re-run with --allow-read to grant this one local read.',
  },
  KDNA_CREATE_PERMISSION_REQUIRED: {
    category: 'permission',
    exit_code: 1,
    summary: 'Local asset creation permission was not granted for this invocation.',
    next: 'Re-run with --allow-create to grant creating one new .kdna file.',
  },
  KDNA_SOURCE_PERMISSION_REQUIRED: {
    category: 'permission',
    exit_code: 1,
    summary: 'Local source open/pack/convert permission was not granted for this invocation.',
    next: 'Re-run with --allow-source to grant this source operation.',
  },
  KDNA_ARGUMENT_INVALID: {
    category: 'cli',
    exit_code: 2,
    summary: 'One or more CLI flags or positional arguments are missing, unknown, or malformed for this command.',
    next: 'Inspect the offending flag/value above and compare against `kdna <command> --help`.',
  },
  KDNA_ARGUMENT_CONFLICT: {
    category: 'cli',
    exit_code: 2,
    summary: 'Mutually exclusive CLI flags or arguments were combined in the same invocation.',
    next: 'Remove one of the conflicting flags or arguments shown above and compare against `kdna <command> --help`.',
  },
  KDNA_COMMAND_UNAVAILABLE: {
    category: 'cli',
    exit_code: 2,
    summary: 'The requested subcommand is unknown or retired on this CLI surface.',
    next: 'Run `kdna --help` to see all available commands.',
  },
  KDNA_PLAN_ADMISSION_UNAVAILABLE: {
    category: 'cli',
    exit_code: 2,
    summary: 'Public plan admission is not available on this CLI surface.',
    next: 'Use `kdna read`, `kdna inspect`, or `kdna validate`; reading never authorizes actions.',
  },
  KDNA_PLAN_EXECUTION_UNAVAILABLE: {
    category: 'cli',
    exit_code: 2,
    summary: 'Public plan execution (`load`) is not available on this CLI surface.',
    next: 'Use `kdna read --allow-read` for selective reading; this CLI never executes action plans.',
  },
  KDNA_ASSET_INPUT_INVALID: {
    category: 'io',
    exit_code: 1,
    summary: 'The asset path could not be opened as a bounded regular .kdna file.',
    next: 'Check that the path exists, is a regular file (not a directory/FIFO/symlink), and is within the 25 MiB limit.',
  },
  KDNA_AUTHORED_INPUT_INVALID: {
    category: 'authoring',
    exit_code: 2,
    summary: 'The JSON authoring input could not be read or failed strict transport validation.',
    next: 'Run `kdna validate-input <file> --format human` to pinpoint the exact field and fix hint.',
  },
  KDNA_DRAFT_INVALID: {
    category: 'authoring',
    exit_code: 1,
    summary: 'The kdna.draft/1 input failed schema or TODO placeholder validation.',
    next: 'Run `kdna validate-input <draft.json> --format human` and fix each reported diagnostic.',
  },
  KDNA_INVALID_INIT_MODE: {
    category: 'authoring',
    exit_code: 2,
    summary: 'The --mode passed to `kdna init` is not a supported draft mode.',
    next: 'Use --mode minimal, interview, works, or research.',
  },
  KDNA_INVALID_INIT_LANG: {
    category: 'authoring',
    exit_code: 2,
    summary: 'The --lang passed to `kdna init` is not supported.',
    next: 'Use --lang en or --lang zh.',
  },
  KDNA_INVALID_INIT_TEMPLATE: {
    category: 'authoring',
    exit_code: 2,
    summary: 'The --template passed to `kdna init` is not supported.',
    next: 'Use --template single or --template graph.',
  },
  KDNA_OUTPUT_EXISTS: {
    category: 'io',
    exit_code: 1,
    summary: 'The target output path already exists; KDNA CLI refuses to overwrite existing files by default.',
    next: 'Choose a new output filename (for example bump the version suffix) so earlier artifacts stay preserved, or pass `--force` with `kdna pull` if overwriting is intended.',
  },
  KDNA_SAVE_FAILED: {
    category: 'io',
    exit_code: 1,
    summary: 'Atomic file creation failed while writing the output file.',
    next: 'Verify the parent directory exists and is writable, then retry with a fresh output path.',
  },
  KDNA_MODEL_VIEW_UNAVAILABLE: {
    category: 'read',
    exit_code: 2,
    summary: 'The installed @aikdna/kdna-read package does not provide the requested model-view projection.',
    next: 'Use --view raw, or run `kdna doctor` to verify the installed @aikdna/kdna-read version.',
  },
  READ_MODEL_VIEW_UNAVAILABLE: {
    category: 'read',
    exit_code: 2,
    summary: 'The read envelope shape could not be projected by the installed model-view contract.',
    next: 'Re-run with --view raw to inspect the unprojected library envelope, and run `kdna doctor`.',
  },
  READ_MODEL_VIEW_UNSUPPORTED_VERSION: {
    category: 'read',
    exit_code: 2,
    summary: 'The requested --view-accept contract version is not served by this CLI/Read installation.',
    next: 'Drop --view-accept to use the built-in contract, or upgrade @aikdna/kdna-cli and @aikdna/kdna-read together.',
  },
  READ_HANDLE_UNKNOWN: {
    category: 'read',
    exit_code: 2,
    summary: 'The expansion handle_id does not belong to the active process-local session or has expired.',
    next: 'Request a fresh read in the same `--session` process and pass one of the handle_ids it returned.',
  },
  KDNA_READ_SESSION_REQUIRED: {
    category: 'read',
    exit_code: 2,
    summary: 'Expansion (`--mode expand`) requires a process-local `--session` so handles stay bound to their issuing snapshot.',
    next: 'Use `kdna read <file> --session --allow-read` and send a read followed by an expand request on stdin.',
  },
  KDNA_SESSION_JSON_INVALID: {
    category: 'read',
    exit_code: 2,
    summary: 'A stdin line sent to `read --session` was not valid bounded UTF-8 JSON.',
    next: 'Send one valid JSON ReadRequest object per newline-delimited line on stdin.',
  },
  KDNA_SESSION_INPUT_TOO_LARGE: {
    category: 'read',
    exit_code: 2,
    summary: 'A single stdin line sent to `read --session` exceeded the 1 MiB transport line limit.',
    next: 'Split requests into smaller newline-delimited JSON objects under 1 MiB each.',
  },
  KDNA_MULTI_ASSET_TARGET_REQUIRED: {
    category: 'read',
    exit_code: 1,
    summary: 'A multi-asset `--session` request omitted `asset_id` / `selection.asset_id` so the target asset is ambiguous.',
    next: 'Include `asset_id` (or `selection.asset_id`) matching one of the explicitly provided `--assets` files.',
  },
  KDNA_ASSET_ID_UNKNOWN: {
    category: 'read',
    exit_code: 1,
    summary: 'The requested `asset_id` did not match any asset provided via `--assets`.',
    next: 'Run catalog mode on `--assets` first and use an exact `asset_id` from the allowlisted files.',
  },
  KDNA_ASSET_AMBIGUOUS: {
    category: 'read',
    exit_code: 1,
    summary: 'Multiple allowlisted `--assets` files share the requested `asset_id` so the target version is ambiguous.',
    next: 'Pass `selection.asset_version` (or `asset_version`) to disambiguate, or bind distinct versions/files per session.',
  },
  KDNA_PASSWORD_REQUIRED: {
    category: 'protection',
    exit_code: 1,
    summary: 'The target .kdna container is password-protected and no passphrase source was supplied.',
    next: 'Pass --password-env <var>, --password-keychain <service[:account]>, --password-cmd <cmd>, --password-prompt (TTY), --password-file <path>, or --password-fd <fd> (3 or higher); passwords are never accepted on the command line.',
  },
  PROTECTION_AUTHENTICATION_FAILED: {
    category: 'protection',
    exit_code: 1,
    summary: 'AEAD decryption/authentication of payload.kdnab failed with the supplied passphrase.',
    next: 'Check the password supplied via --password-env, --password-keychain, --password-cmd, --password-prompt, --password-file, or --password-fd; encrypted payload authentication failed.',
  },
  KDNA_PASSWORD_INVALID: {
    category: 'protection',
    exit_code: 1,
    summary: 'The passphrase read from the configured source was empty, over 4096 bytes, contained a NUL byte, or was invalid UTF-8.',
    next: 'Supply a non-empty UTF-8 password (no NUL bytes) via --password-env <var>, --password-keychain <service[:account]>, --password-cmd <cmd>, --password-prompt, --password-file <path>, or --password-fd <fd>.',
  },
  KDNA_PASSWORD_SOURCE_REQUIRED: {
    category: 'protection',
    exit_code: 2,
    summary: 'protect/unprotect requires exactly one explicit passphrase source.',
    next: 'Pass --password-env <var>, --password-keychain <service[:account]>, --password-cmd <cmd>, --password-prompt (TTY), --password-file <path>, or --password-fd <fd> (3 or higher).',
  },
  KDNA_PASSWORD_ENV_UNSET: {
    category: 'protection',
    exit_code: 1,
    summary: 'The environment variable named by --password-env is unset or empty.',
    next: 'Set the named environment variable to a non-empty passphrase before running the command.',
  },
  KDNA_PASSWORD_KEYCHAIN_INVALID: {
    category: 'protection',
    exit_code: 2,
    summary: 'The --password-keychain specification is empty, oversized, starts with a dash, or contains control characters.',
    next: 'Pass --password-keychain <account> (uses default service "kdna") or --password-keychain <service>:<account>.',
  },
  KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE: {
    category: 'protection',
    exit_code: 1,
    summary: 'The native OS keychain tool (macOS security, Linux secret-tool, or Windows CredMan via PowerShell) is unavailable or blocked by system policy (e.g., Windows PowerShell Constrained Language Mode / WDAC / AppLocker); KDNA fails closed and never falls back to plaintext files.',
    next: 'Use --password-cmd <cmd> (e.g. a native credential helper), --password-env <var>, --password-file <path>, or --password-fd <fd>.',
  },
  KDNA_PASSWORD_KEYCHAIN_NOT_FOUND: {
    category: 'protection',
    exit_code: 1,
    summary: 'No matching passphrase entry was returned by the OS keychain (or keychain access was denied/locked).',
    next: 'Verify the service and account in --password-keychain <service[:account]> and ensure your OS keychain is unlocked.',
  },
  KDNA_PASSWORD_CMD_UNSAFE: {
    category: 'protection',
    exit_code: 2,
    summary: 'The --password-cmd value was refused because it is empty, contains unterminated quotes, or includes shell metacharacters (;, |, &, `, $(, >, <, newlines, or NUL); KDNA invokes commands directly without a shell.',
    next: 'Pass a direct executable and arguments without shell operators (e.g. --password-cmd \'op read "op://Vault/KDNA/password"\' or --password-cmd "pass show kdna/my-asset").',
  },
  KDNA_PASSWORD_CMD_FAILED: {
    category: 'protection',
    exit_code: 1,
    summary: 'The command specified via --password-cmd exited non-zero or could not be executed; output was suppressed to prevent secret leakage.',
    next: 'Verify the executable exists on PATH and exits 0 printing only the passphrase to stdout.',
  },
  KDNA_PASSWORD_CMD_TIMEOUT: {
    category: 'protection',
    exit_code: 1,
    summary: 'The external password command or keychain lookup exceeded the 15-second timeout.',
    next: 'Ensure your credential manager is unlocked and returns promptly without interactive prompts.',
  },
  KDNA_PASSWORD_TTY_REQUIRED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Interactive --password-prompt cannot read a hidden passphrase without an attached TTY.',
    next: 'Interactive --password-prompt requires a TTY terminal; in non-interactive shells or Agents, use --password-env <var>, --password-keychain <spec>, --password-cmd <cmd>, --password-file <path>, or --password-fd <fd>.',
  },
  KDNA_PASSWORD_MISMATCH: {
    category: 'protection',
    exit_code: 1,
    summary: 'Passphrase confirmation during `protect --password-prompt` did not match.',
    next: 'The two entered passphrases did not match; re-run and enter the same passphrase twice.',
  },
  KDNA_PASSWORD_PROMPT_CANCELED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Interactive passphrase entry was canceled by the user (Ctrl-C / EOF).',
    next: 'Passphrase entry was canceled before completion.',
  },
  KDNA_PROTECT_FAILED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Password protection failed while encrypting the container.',
    next: 'Run `kdna validate <file>` on the input asset first; protect accepts valid unprotected 0.6.0 containers.',
  },
  KDNA_PROTECT_UNSUPPORTED_KEY_SLOT: {
    category: 'protection',
    exit_code: 1,
    summary: '`kdna source-pack` refused to repack a protected container with a multi-slot key envelope, a hardware/device X25519 or non-passphrase key slot (such as `phone:x25519`, `device:x25519`, `recovery`, or `hardware:*`), or an unsupported protection envelope version/profile so existing key slots are never silently dropped.',
    next: 'Keep the original archive intact; edit the unprotected source or authoring draft and re-protect it with a tool that preserves every required key slot, or use `kdna source-open` for read-only inspection.',
  },
  KDNA_UNPROTECT_FAILED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Offline decryption failed while unprotecting the container.',
    next: 'Verify the container is password-protected (`kdna inspect --metadata <file>`) and that the passphrase is correct.',
  },
  KDNA_SOURCE_EDITS_INVALID: {
    category: 'source',
    exit_code: 2,
    summary: 'The --edits JSON file passed to source-pack failed shape validation.',
    next: 'Run `kdna validate-input <edits.json> --format human` to inspect the exact field diagnostics.',
  },
  KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED: {
    category: 'source',
    exit_code: 1,
    summary: 'Cannot regenerate checksums.json on a cryptographically signed container during source-pack.',
    next: 'Revise from the public authored input with `kdna create`, then re-sign the new asset through your signing authority.',
  },
  KDNA_SOURCE_ORIGINAL_UNVERIFIED: {
    category: 'source',
    exit_code: 1,
    summary: 'The original container failed verification against --expected-a before repacking.',
    next: 'Run `kdna inspect <file>` to confirm Digest A and pass that exact sha256:... value to --expected-a.',
  },
  KDNA_SOURCE_CHECKSUMS_REFRESH_FAILED: {
    category: 'source',
    exit_code: 1,
    summary: 'Regenerating or self-checking checksums.json on the repacked container failed.',
    next: 'Inspect the nested `core` diagnostic and run `kdna doctor` to verify Core installation integrity.',
  },
  READ_SNAPSHOT_UNATTESTED: {
    category: 'core',
    exit_code: 1,
    summary: 'Core returned a snapshot that could not be attested for whole-asset inspection.',
    next: 'Run `kdna validate <file>` to inspect format and verification diagnostics.',
  },
  READ_INPUT_INVALID: {
    category: 'core',
    exit_code: 1,
    summary: 'The input file is not a valid KDNA container or the ReadRequest schema is invalid.',
    next: 'Verify the file is a .kdna archive (and in --session mode use `selection.judgment_ids` array, not singular `judgment_id`).',
  },
  READ_CORE_INVALID: {
    category: 'core',
    exit_code: 1,
    summary: 'Core rejected the container or authored payload during schema or semantic validation.',
    next: 'Inspect the `diagnostic` field pointer (or run `kdna validate-input <file> --format human` / `kdna doctor` if the asset targets a newer Core).',
  },
  READ_UNSUPPORTED_VERSION: {
    category: 'core',
    exit_code: 1,
    summary: 'The container format, tuple version, or asset compatibility.min_loader_version is outside this CLI/Core release line (Read maps Core LOADER_VERSION_UNSUPPORTED here).',
    next: 'Inspect diagnostic.field for required vs installed Core versions, run `kdna doctor`, upgrade `@aikdna/kdna-cli`, or for 0.5 public assets use `kdna convert`.',
  },
  LOADER_VERSION_UNSUPPORTED: {
    category: 'core',
    exit_code: 1,
    summary: 'The asset declares compatibility.min_loader_version newer than the installed @aikdna/kdna-core.',
    next: 'Upgrade `@aikdna/kdna-cli` (and its bundled `@aikdna/kdna-core`) to at least the required min_loader_version; run `kdna doctor` to check your current tuple.',
  },
  COMPATIBILITY_LOADER_VERSION_UNSUPPORTED: {
    category: 'core',
    exit_code: 1,
    summary: 'The asset declares compatibility.min_loader_version newer than the installed @aikdna/kdna-core.',
    next: 'Upgrade `@aikdna/kdna-cli` (and its bundled `@aikdna/kdna-core`) to at least the required min_loader_version; run `kdna doctor` to check your current tuple.',
  },
  SECTION_TYPED_SHAPE: {
    category: 'core',
    exit_code: 1,
    summary: 'A typed section inside the 0.6.0 container failed schema validation (often caused by an older Core reading newer fields or a malformed section).',
    next: 'Run `kdna doctor` to check whether your CLI/Core is older than the asset’s min_loader_version, or run `kdna validate <file>` for section diagnostics.',
  },
  METADATA_MANIFEST_SHAPE: {
    category: 'core',
    exit_code: 1,
    summary: 'The container kdna.json manifest failed 0.6.0 metadata schema validation.',
    next: 'Inspect diagnostic.field and run `kdna validate <file>` or `kdna doctor` to check Core compatibility.',
  },
  METADATA_PROTECTION_SHAPE: {
    category: 'core',
    exit_code: 1,
    summary: 'The password-protected container metadata failed 0.6.0 protection schema validation.',
    next: 'Inspect diagnostic.field and verify the container was created with `kdna protect`.',
  },
  METADATA_PAYLOAD_SHAPE: {
    category: 'core',
    exit_code: 1,
    summary: 'The container payload metadata header failed 0.6.0 schema validation.',
    next: 'Inspect diagnostic.field and run `kdna validate <file>` to inspect container integrity.',
  },
  SOURCE_INPUT_INVALID: {
    category: 'authoring',
    exit_code: 1,
    summary: 'Core creation or source-pack rejected the authored input shape.',
    next: 'Run `kdna validate-input <file> --format human` and compare against docs/authoring-field-reference.md.',
  },
  READ_TARGET_NOT_FOUND: {
    category: 'read',
    exit_code: 1,
    summary: 'The requested expand target (`<kind>:<id>`) does not exist in this asset.',
    next: 'Run `kdna read <file> --mode overview --allow-read` to list available target kinds and IDs.',
  },
  KDNA_ARTIFACT_DIGEST_MISMATCH: {
    category: 'read',
    exit_code: 1,
    summary: 'The admitted asset container SHA-256 digest does not match --artifact-digest.',
    next: 'Run `kdna inspect <file>` (or `kdna read --assets ... --mode catalog --allow-read`) and pass the exact sha256:<64-hex> digest.',
  },
  KDNA_EXPORT_DRAFT_LOSSY: {
    category: 'authoring',
    exit_code: 1,
    summary: 'The 0.6.0 container uses full-IR features outside kdna.draft/1, so exporting a draft would be lossy.',
    next: 'Use `kdna source-open` + `kdna source-pack` for lossless full-IR editing, or pass `--allow-lossy` to export a controlled draft projection.',
  },
  KDNA_DRAFT_PATCH_INVALID: {
    category: 'authoring',
    exit_code: 1,
    summary: 'The patch file passed to `kdna draft-patch` failed schema or reference validation.',
    next: 'Inspect the reported patch diagnostic fields and compare against `kdna draft-patch --help`.',
  },
  KDNA_DRAFT_PATCH_GRAPH_COLLISION: {
    category: 'authoring',
    exit_code: 1,
    summary: 'Withdrawing, removing, or adding a judgment collided with active relationships, reading sections, or value_order.',
    next: 'Supply explicit disposition flags (edge_disposition, section_disposition, value_order_disposition) or update relationships/sections/value_order in the patch.',
  },
  KDNA_DERIVATION_LICENSE_ND: {
    category: 'authoring',
    exit_code: 1,
    summary: 'An upstream asset or cited source declares a NoDerivatives (-ND) license prohibiting adaptation.',
    next: 'Obtain explicit written authorization from the rights holder or remove the NoDerivatives material.',
  },
  KDNA_LINT_THRESHOLD_EXCEEDED: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna lint` detected findings at or above the configured `--fail-on` severity threshold.',
    next: 'Inspect the reported errors, system_warnings, or craft_advisories and resolve them (or adjust --fail-on).',
  },
  KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna lint --trace-check` detected a native 0.6.0 example or contrastive craft note whose accepted disposition contradicts its parent judgment statement, boundaries, or misuse warnings.',
    next: 'Rewrite the example application/result (or update the parent judgment/boundaries) so the native 0.6.0 example aligns with the rule prose.',
  },
  KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna lint --trace-check` detected a native 0.6.0 example or contrastive craft note with empty, placeholder, or identical before/after contrast after normalization.',
    next: 'Supply a genuine native 0.6.0 contrastive example showing a distinct rejected failure and accepted revision.',
  },
  KDNA_LINT_EXEMPLAR_MISSING_CONTRAST: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna lint --trace-check` detected a native 0.6.0 example or contrastive craft note with an empty, placeholder, or too-short (< 12 meaningful chars) application or contrast explanation.',
    next: 'Write a concrete explanation (>= 12 meaningful characters) in the native 0.6.0 example explaining why the accepted revision beats the rejected case.',
  },
  KDNA_LINT_UNBRAKED_PLATITUDE: {
    category: 'authoring',
    exit_code: 0,
    summary: '`kdna lint --trace-check` flagged positive guidance lacking judgment-level boundaries, conditional exceptions, misuse warnings, and native 0.6.0 examples.',
    next: 'Add an explicit boundary, conditional exception, misuse warning, or concrete native 0.6.0 example so the judgment carries an operational brake.',
  },
  KDNA_LINT_OPEN_QUESTION_HYGIENE: {
    category: 'authoring',
    exit_code: 0,
    summary: '`kdna lint --trace-check` detected a stray unresolved/open-question marker or placeholder/underspecified boundary entry in a settled judgment, or an underspecified/unguarded native 0.6.0 `answer_kind: "other"` open question.',
    next: 'Resolve stray markers, replace placeholder/underspecified boundaries (< 6 meaningful chars or tokens like 无 / N/A) with concrete limits, or mark open items with `answer_kind: "other"` plus a concrete `answer_other` definition (>= 12 meaningful chars) and explicit deferral/boundary guard.',
  },
  KDNA_ACTIVATE_EXPECT_MISMATCH: {
    category: 'source',
    exit_code: 1,
    summary: 'Live `--target` SHA-256 (`A`) differed from `--expect-a` before activation.',
    next: 'Re-inspect the live `--target` asset (`kdna inspect <target>`) and retry with the observed `--expect-a` digest.',
  },
  KDNA_ACTIVATE_LOCKED: {
    category: 'source',
    exit_code: 1,
    summary: 'Another `kdna activate` process holds the exclusive `<target>.lock` lockfile.',
    next: 'Wait for the concurrent activation to complete, or remove a stale `<target>.lock` after verifying no process is running.',
  },
  KDNA_ACTIVATE_LINEAGE_MISMATCH: {
    category: 'source',
    exit_code: 1,
    summary: 'Candidate `.kdna` `asset_uid` (or `asset_id`) does not match the existing `--target` asset lineage.',
    next: 'Ensure the candidate work preserves the target `asset_uid` in `kdna.draft/1` (`asset.asset_uid`), or activate to a new target path.',
  },
  KDNA_ACTIVATE_VERSION_NOT_MONOTONIC: {
    category: 'source',
    exit_code: 1,
    summary: 'Candidate version is not strictly greater than the live `--target` version.',
    next: 'Bump `asset.version` above the live target version, pass `--allow-same-version`, or use `kdna activate --restore` for rollbacks.',
  },
  KDNA_ACTIVATE_ARCHIVE_CONFLICT: {
    category: 'source',
    exit_code: 1,
    summary: 'Archive destination already exists with different bytes or as a non-regular file.',
    next: 'Pass a clean `--archive-dir` directory and inspect existing archived `.kdna` backups.',
  },
  KDNA_ACTIVATE_SYMLINK_REFUSED: {
    category: 'source',
    exit_code: 1,
    summary: '`kdna activate` refused a symbolic link on `--target`, its parent directory, or `--archive-dir`.',
    next: 'Pass canonical real file and directory paths without symbolic links.',
  },
  KDNA_ATTRIBUTION_INVALID: {
    category: 'sidecar',
    exit_code: 1,
    summary: '`kdna.attribution/1.0.0` sidecar failed closed-schema, loaded-ID subset, cross-asset digest disambiguation, or `T_read` receipt parity checks.',
    next: 'Ensure every cited `judgment_id` belongs to `binding.loaded_judgment_ids` with unambiguous `artifact_digest` and matching `T_read` receipt.',
  },
  KDNA_PROPOSAL_INVALID: {
    category: 'sidecar',
    exit_code: 1,
    summary: '`kdna.proposal/1.0.0` envelope failed `RFC-0023` Track A governance, provenance (`agent_suggested`), or closed-schema checks.',
    next: 'Ensure `provenance.source_label` is `"agent_suggested"`, `auto_apply_allowed` is `false`, `confirmation_record` is absent, and `1..32` valid operations are supplied.',
  },
  KDNA_PROPOSAL_ASSET_MISMATCH: {
    category: 'sidecar',
    exit_code: 1,
    summary: '`kdna.proposal/1.0.0` `base_asset` does not match the target `kdna.draft/1` asset identity (`asset_id` / `asset_uid`).',
    next: 'Apply the proposal only to a draft matching `base_asset.asset_id` and `base_asset.asset_uid`.',
  },
  KDNA_PROPOSAL_DIGEST_MISMATCH: {
    category: 'sidecar',
    exit_code: 1,
    summary: '`kdna.proposal/1.0.0` `base_asset.artifact_digest` does not match the expected digest (`--expected-digest` or `--base-asset`).',
    next: 'Re-generate the proposal against the current baseline `.kdna` file or verify the supplied `--expected-digest` / `--base-asset`.',
  },
  KDNA_PROPOSAL_HIGH_RISK_BLOCKED: {
    category: 'sidecar',
    exit_code: 1,
    summary: '`kdna proposal-apply --apply` blocked a high-risk proposal (remove/withdraw, multiple operations, or brake field edits: boundaries/exceptions/misuse/conflict/qualify/calibration); no files were modified.',
    next: 'Inspect the dry-run diff preview carefully, then re-run with `--apply --allow-high-risk` (plus `--allow-drop-brake` / `--allow-shrink` if regression guards also trigger).',
  },
  KDNA_PULL_INSECURE_TRANSPORT: {
    category: 'io',
    exit_code: 1,
    summary: '`kdna pull` refused an insecure HTTP, file://, blocked private/metadata/loopback IP, or credential-bearing transport URL.',
    next: 'Use https:// for remote hubs (pass `--allow-private-index` alongside explicit `--index-url` for enterprise RFC-1918/ULA VPC hubs; cloud metadata and loopback addresses remain permanently blocked).',
  },
  KDNA_PULL_INDEX_FAILED: {
    category: 'io',
    exit_code: 1,
    summary: '`kdna pull` could not fetch or read the hub index JSON.',
    next: 'Verify network connectivity or the --index-url path and retry.',
  },
  KDNA_PULL_INVALID_INDEX: {
    category: 'io',
    exit_code: 1,
    summary: 'The hub index failed strict JSON or kdna.hub.index/1 schema validation.',
    next: 'Verify the hub index contains a valid assets[] array and safe .kdna filenames.',
  },
  KDNA_PULL_NOT_FOUND: {
    category: 'io',
    exit_code: 1,
    summary: 'No matching asset, version, or language edition was found in the hub index.',
    next: 'Check the `<owner>/<slug>`, `--version`, and `--lang` values against the hub index.',
  },
  KDNA_PULL_AMBIGUOUS: {
    category: 'io',
    exit_code: 1,
    summary: 'The requested `<slug>` matched multiple owners or duplicate entries in the hub index.',
    next: 'Specify `<owner>/<slug>` explicitly to disambiguate.',
  },
  KDNA_PULL_EDITION_AMBIGUOUS: {
    category: 'io',
    exit_code: 1,
    summary: 'The asset declares multiple editions and no unique default could be selected.',
    next: 'Pass `--lang <lang>` to choose the exact edition to download.',
  },
  KDNA_PULL_DIGEST_MISSING: {
    category: 'security',
    exit_code: 1,
    summary: 'The hub index entry does not provide a valid 64-character SHA-256 digest.',
    next: 'Refuse unverified downloads; fix the hub index entry so it publishes an exact sha256 digest.',
  },
  KDNA_PULL_DIGEST_MISMATCH: {
    category: 'security',
    exit_code: 1,
    summary: 'The downloaded artifact failed byte-for-byte SHA-256 or size verification against the hub index.',
    next: 'Temporary bytes were discarded without modifying the destination; inspect the mirror/CDN and retry.',
  },
  KDNA_PULL_ADMISSION_FAILED: {
    category: 'core',
    exit_code: 1,
    summary: 'The downloaded `.kdna` bytes failed Core 0.6.0 container structural admission.',
    next: 'Temporary bytes were discarded without modifying the destination; verify the published container with `kdna validate`.',
  },
  KDNA_PULL_FETCH_FAILED: {
    category: 'io',
    exit_code: 1,
    summary: 'Downloading the `.kdna` artifact failed due to HTTP error, network failure, or size limit.',
    next: 'Temporary bytes were discarded; retry or verify the artifact URL.',
  },
  KDNA_PULL_SYMLINK_REFUSED: {
    category: 'security',
    exit_code: 1,
    summary: '`kdna pull` refused a symbolic link on the destination file or directory.',
    next: 'Pass a canonical regular file or real directory path without symbolic links.',
  },
  KDNA_HUB_MANIFEST_INVALID: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna hub-manifest` could not generate a valid `kdna.hub.entry/1` submission manifest (invalid URL/flag, prerelease version suffix, protected container, size outside 1 KiB..16 MiB, missing provenance sources for curated-reference, or policy violation).',
    next: 'Fix the reported field, use an immutable HTTPS release URL on github.com/raw.githubusercontent.com/objects.githubusercontent.com/dl.aikdna.com, and retry.',
  },
  KDNA_HUB_MANIFEST_LINT_FAILED: {
    category: 'authoring',
    exit_code: 1,
    summary: 'The `.kdna` container failed KDNA Hub verification gates (`system_warning_count` must be 0, `craft_error_count` must be 0, and `closure_status` must be `"clean"`).',
    next: 'Run `kdna lint <asset.kdna> --closure --allow-read --format human` to resolve craft errors, system warnings, or closure cascades before submitting to KDNA Hub.',
  },
  KDNA_TEST_SUITE_INVALID: {
    category: 'authoring',
    exit_code: 2,
    summary: 'The declarative JSON test suite passed to `kdna test --suite` could not be read or failed schema validation.',
    next: 'Fix the reported JSON or suite schema diagnostics (`asset_id`, `min_version`, `required_judgment_ids`, `closure_assertions`, `content_assertions`).',
  },
  KDNA_TEST_FAILED: {
    category: 'authoring',
    exit_code: 1,
    summary: 'One or more regression, closure, or content assertions in `kdna test` failed.',
    next: 'Inspect the reported `failures[]` diagnostics and fix the asset or closure edges before merging.',
  },
  KDNA_HARD_FLOOR_CONFLICT: {
    category: 'resolution',
    exit_code: 2,
    summary: 'Another layer explicitly overrides, qualifies, supersedes, or declares an explicit conflict against a judgment in a `--hard-floor` layer (enforced regardless of `--layer` order). Lexical stance heuristics alone never trigger this code.',
    next: 'Remove or reconcile the conflicting judgment or edge in the non-hard-floor layer, or pass `--report-only` to inspect without failing closed.',
  },
  KDNA_LOCK_INVALID_SCHEMA: {
    category: 'resolution',
    exit_code: 2,
    summary: '`kdna.lock` declares an unsupported schema version or mixes incompatible `1.0.0` / `1.1.0` (`layers` vs `assets`) fields.',
    next: 'Use omitted/"kdna.lock/1.0.0" (flat/assets[] only) or "kdna.lock/1.1.0" with either layers[] or assets[], never both.',
  },
  KDNA_LOCK_DUPLICATE_ROLE: {
    category: 'resolution',
    exit_code: 2,
    summary: '`kdna.lock` declares the same layer `role` more than once inside `layers[]`.',
    next: 'Assign a unique `role` name to every entry in `layers[]`.',
  },
  KDNA_LOCK_PATH_TRAVERSAL: {
    category: 'security',
    exit_code: 2,
    summary: '`kdna.lock` contains a `..` traversal segment, control character, or overlong path.',
    next: 'Replace traversal segments with clean canonical relative or absolute paths inside the intended workspace.',
  },
  KDNA_LOCK_SYMLINK_REFUSED: {
    category: 'security',
    exit_code: 2,
    summary: '`kdna resolve --lock` refused a symbolic link or TOCTOU-changed file on `kdna.lock` or a referenced layer file.',
    next: 'Point `kdna.lock` only to regular `.kdna` files without symbolic links.',
  },
  KDNA_LOCK_MISSING_DIGEST: {
    category: 'security',
    exit_code: 2,
    summary: '`kdna resolve --lock --strict` found a lock entry omitting `artifact_digest`.',
    next: 'Pin an exact lowercase `sha256:<64-hex>` `artifact_digest` for every locked layer.',
  },
  KDNA_LOCK_DIGEST_MISMATCH: {
    category: 'security',
    exit_code: 2,
    summary: 'A locked `.kdna` layer file failed SHA-256 `artifact_digest` or `ir_digest` verification against `kdna.lock`.',
    next: 'Inspect the modified `.kdna` file with `kdna inspect` and update `kdna.lock` only after explicit human review.',
  },
  KDNA_LOCK_ASSET_MISMATCH: {
    category: 'resolution',
    exit_code: 2,
    summary: 'A locked `.kdna` layer file admitted a different `asset_id` or `asset_version` than declared in `kdna.lock`.',
    next: 'Verify the target `.kdna` file matches the `asset_id` and `asset_version` recorded in `kdna.lock`.',
  },
  KDNA_LOCK_INVALID: {
    category: 'resolution',
    exit_code: 2,
    summary: '`kdna.lock` could not be read or failed JSON/field validation.',
    next: 'Fix the reported `kdna.lock` structure and re-run `kdna resolve --lock`.',
  },
  KDNA_LOCK_EMPTY: {
    category: 'resolution',
    exit_code: 2,
    summary: '`kdna.lock` declares zero locked layers or assets.',
    next: 'Declare at least one entry in `layers[]` or `assets[]`.',
  },
  KDNA_CONTAINER_INVALID: {
    category: 'security',
    exit_code: 1,
    summary: 'The `.kdna` ZIP container failed pre-scan security or structural checks (malformed ZIP, duplicate entry, >128 entries, >24 MiB uncompressed, or >100x DEFLATE ratio).',
    next: 'Inspect or rebuild the `.kdna` file from a clean authored draft using `kdna create`.',
  },
  KDNA_CONTAINER_TOO_LARGE: {
    category: 'security',
    exit_code: 1,
    summary: 'The `.kdna` container exceeds the unified 16 MiB single-file ceiling.',
    next: 'Trim oversized attachments/content or split the asset into smaller domain `.kdna` files <= 16 MiB.',
  },
  KDNA_LOCK_TOO_LARGE: {
    category: 'security',
    exit_code: 2,
    summary: '`kdna.lock` exceeded 1 MiB or a locked layer exceeded 16 MiB.',
    next: 'Keep `kdna.lock` <= 1 MiB and each locked `.kdna` layer <= 16 MiB.',
  },
  KDNA_LOCK_TOO_MANY_ASSETS: {
    category: 'resolution',
    exit_code: 2,
    summary: '`kdna.lock` declares more than the maximum 16 layers/assets.',
    next: 'Keep the lock entry count within 1..16.',
  },
  KDNA_IN_PLACE_SYMLINK_REFUSED: {
    category: 'security',
    exit_code: 1,
    summary: '`kdna draft-patch --in-place` refused to overwrite a symbolic link or a path beneath a symlink directory.',
    next: 'Target a real regular `.json` draft file directly without symbolic links.',
  },
  KDNA_TRACE_NO_PURE_TEXT_TRACES: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna extract-trace` ingested zero valid pure-text traces and refused to emit an empty draft.',
    next: 'Provide at least one pure-text trace via `--git <repo>`, `--input <path|->`, `--pr-comments <path>`, or `--redlines <path>`.',
  },
  KDNA_TRACE_NON_TEXT_REJECTED: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna extract-trace` rejected a non-text binary, media, NUL-byte, or embedded base64 trace payload.',
    next: 'Supply pure-text diffs, PR review comments, redlines, postmortems, or JSON trace records without binary media attachments.',
  },
  KDNA_TRACE_CHECK_FAILED: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna extract-trace --format kdna` refused to emit a `.kdna` container because pre-compile `runTraceCheck` reported errors or unwaived warnings.',
    next: 'Review the reported `trace_check` diagnostics, revise the extracted draft, or pass `--allow-warnings` when only warnings remain.',
  },
  KDNA_TRACE_INPUT_INVALID: {
    category: 'authoring',
    exit_code: 2,
    summary: '`kdna extract-trace` could not read a trace input file or stdin stream (missing, symlink, or exceeding the 20 MiB bound).',
    next: 'Verify the input path points to a readable regular UTF-8 text or JSON file (not a symlink) under 20 MiB.',
  },
  KDNA_HUMAN_CONFIRMATION_REQUIRED: {
    category: 'authoring',
    exit_code: 1,
    summary: 'Explicit human confirmation is required before applying triage decisions or compiling an extracted `.kdna` asset (`auto_apply_allowed: false`).',
    next: 'Review the triage packet and pass `--allow-create` or `--confirm-human` (or `confirmedByHuman: true` in JS API).',
  },
  KDNA_GIT_REPO_NOT_FOUND: {
    category: 'git',
    exit_code: 1,
    summary: 'The directory supplied to `--git` does not exist or is not a readable directory.',
    next: 'Pass an existing local Git repository directory path to `--git <repo>`.',
  },
  KDNA_GIT_DIFF_FAILED: {
    category: 'git',
    exit_code: 1,
    summary: 'Reading read-only Git commit diffs via `git log -p` failed.',
    next: 'Verify the repository is healthy and `--since` names a valid commit ref or date expression.',
  },
  KDNA_GIT_UNAVAILABLE: {
    category: 'git',
    exit_code: 1,
    summary: 'The `git` executable is unavailable on `PATH`.',
    next: 'Install Git and verify `git --version` succeeds before running `--git` trace extraction.',
  },
  KDNA_GIT_NOT_A_REPO: {
    category: 'cli',
    exit_code: 1,
    summary: '`kdna git-setup` could not find a local Git repository in the target directory.',
    next: 'Run `kdna git-setup` inside a Git repository, pass `--dir <repo>`, or pass `--global` explicitly to configure user-global Git diff settings.',
  },
  KDNA_GIT_SETUP_SYMLINK_REFUSED: {
    category: 'security',
    exit_code: 1,
    summary: '`kdna git-setup` refused to modify a symlink `.gitattributes` file.',
    next: 'Replace `.gitattributes` with a regular file or pass `--no-gitattributes`.',
  },
  KDNA_GIT_SETUP_FAILED: {
    category: 'cli',
    exit_code: 1,
    summary: '`kdna git-setup` failed while running `git config` or updating `.gitattributes`.',
    next: 'Ensure `git` is installed and the repository `.git/config` is writable.',
  },
  KDNA_COMPRESSION_UNSUPPORTED: {
    category: 'authoring',
    exit_code: 1,
    summary: 'The installed `@aikdna/kdna-core` writer does not support the requested `--compression` profile.',
    next: 'Pass `--uncompressed` (or `--compression none`) for STORED `0.6.0` output, or upgrade `@aikdna/kdna-core` to a release supporting RFC-0024 compression.',
  },
  KDNA_COMPRESSION_PROTECTED_CONTAINER: {
    category: 'authoring',
    exit_code: 1,
    summary: 'RFC-0024 compression was requested for a password-protected or `access: licensed` container, which the shipped Reader unlock paths cannot read when ZIP entries use method 8.',
    next: 'Omit `--compression` (protected containers default to `none`) or pass `--uncompressed` / `--compression none`; pass `--allow-compressed-protected` only when every consumer supports compressed protected containers.',
  },
  KDNA_CRAFT_SINGLE_QUESTION_ONLY: {
    category: 'craft',
    exit_code: 1,
    summary: 'A judgment focus is not a single genuine question ending with exactly one ? or ？.',
    next: 'Rewrite the focus as one natural question ending with a single trailing ? or ？.',
  },
  KDNA_CRAFT_NO_IMPERATIVE_QUESTION: {
    category: 'craft',
    exit_code: 1,
    summary: 'A judgment focus bolts a question mark onto an imperative command or declarative rule without genuine inquiry framing.',
    next: 'Reframe the focus as an authentic question (e.g. How / Why / When / 如何 / 为什么 / 是否 / 还是).',
  },
  KDNA_CRAFT_FOCUS_LENGTH_CEILING: {
    category: 'craft',
    exit_code: 1,
    summary: 'A judgment focus exceeds the weighted-unit or character length ceiling in schema/quality-contract.json.',
    next: 'Tighten the focus naturally without mechanical truncation and place routing keywords in applies_when.',
  },
  KDNA_CRAFT_NO_STRAWMAN_BINARY: {
    category: 'craft',
    exit_code: 1,
    summary: 'A judgment focus pairs a sensible practice against an absurd strawman caricature.',
    next: 'Replace the loaded binary with the real tension between two plausible priorities, or ask an open question.',
  },
  KDNA_CRAFT_NO_REPEATED_SUBSTRING_OR_TYPO: {
    category: 'craft',
    exit_code: 1,
    summary: 'Authored prose contains duplicated characters, duplicated phrases, or repeated punctuation.',
    next: 'Remove the duplicated character, phrase, or punctuation reported in the diagnostic field.',
  },
  KDNA_CRAFT_QA_POLARITY_CONSISTENCY: {
    category: 'craft',
    exit_code: 1,
    summary: 'An open-ended focus question (How/Why/What/如何/为什么) is answered with a bare binary lead (Yes./No./是的。/不是。).',
    next: 'Answer the open-ended question directly instead of opening with a bare binary lead.',
  },
  KDNA_CRAFT_REGISTER_PURITY: {
    category: 'craft',
    exit_code: 0,
    summary: 'Authored text contains domain-mismatched engineering/legal/support jargon (such as 严禁, 核实, 用户, user), generator boilerplate, or internal eval ID tags in a non-technical work.',
    next: 'Replace mismatched jargon or template prefixes with natural domain-appropriate wording.',
  },
  KDNA_CRAFT_NO_NEAR_DUPLICATE_FOCUS: {
    category: 'craft',
    exit_code: 0,
    summary: 'Two judgment focus questions are exact or near duplicates after normalization.',
    next: 'Clarify how the two questions differ or merge overlapping judgment entries.',
  },
  KDNA_CRAFT_HIGHEST_QUESTION_FORM: {
    category: 'craft',
    exit_code: 0,
    summary: 'Asset-level `highest_question` is written as a declarative statement or does not end with a trailing question mark (`?` or `？`).',
    next: 'Rewrite `highest_question` as a genuine question (single or compound) ending with `?` or `？`.',
  },
  KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER: {
    category: 'craft',
    exit_code: 0,
    summary: 'A judgment applies_when / scope routing cue was truncated at the catalog `when` budget, dropping high-signal trigger terms not repeated in `focus` or `when`.',
    next: 'Front-load high-signal trigger nouns in `applies_when` / `scope` so they survive within the 12-unit catalog routing cue.',
  },
  KDNA_CRAFT_WHEN_DUPLICATE_PREFIX: {
    category: 'craft',
    exit_code: 0,
    summary: 'Two or more judgments share an identical or colliding catalog routing cue (`when`) prefix, making Step-1 catalog selection ambiguous.',
    next: 'Differentiate the opening trigger words of each judgment’s `applies_when` / `scope` so their projected `when` cues diverge early.',
  },
  KDNA_REVIEW_DIFF_JUDGMENT_COUNT_SHRUNK: {
    category: 'review',
    exit_code: 0,
    summary: 'The candidate asset has fewer judgments than the baseline asset in `kdna review --diff-against`.',
    next: 'Confirm every removed judgment was intentionally retired before human Stage B approval.',
  },
  KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED: {
    category: 'review',
    exit_code: 0,
    summary: 'One or more `conflict` brake relationships present in the baseline asset were removed or downgraded in the candidate.',
    next: 'Restore genuine competing-priority conflict brakes or document an explicit human Stage B rationale before approving.',
  },
  KDNA_REVIEW_DIFF_BOUNDARY_DROPPED: {
    category: 'review',
    exit_code: 0,
    summary: 'A retained judgment lost its substantive boundaries or had its boundary text shrunk by more than 40% relative to the baseline.',
    next: 'Inspect the judgment diff in `kdna review --diff-against` and restore concrete stop-conditions before Stage B approval.',
  },
  KDNA_REVIEW_DIFF_BODY_SHRUNK: {
    category: 'review',
    exit_code: 0,
    summary: 'A retained judgment’s combined statement, reasons, and boundaries shrank by more than 40% (from >= 40 baseline meaningful characters).',
    next: 'Verify no load-bearing reasoning or constraints were silently dropped during revision before Stage B approval.',
  },
  KDNA_REVIEW_DIFF_CATALOG_BUDGET_REGRESSED: {
    category: 'review',
    exit_code: 0,
    summary: 'The candidate’s compact catalog budget regressed from within threshold (`exceeds: false`) to over threshold (`exceeds: true`).',
    next: 'Tighten verbose focus/when cues or move shared caveats to `shared_declarations`, then verify with `kdna lint --catalog-preview`.',
  },
  KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH: {
    category: 'review',
    exit_code: 0,
    summary: 'Baseline and candidate carry different `asset_uid` values, indicating the diff may compare two distinct works.',
    next: 'Verify you passed the intended baseline asset and preserved `asset.asset_uid` across revisions.',
  },
  KDNA_PATCH_REGRESSION_GUARD: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna draft-patch` blocked a patch under the anti-shrinkage and brake-preservation guard (G1-G5: judgment count shrink, dropped/downgraded conflict brake, emptied/stubbed boundary, judgment body shrink, or asset prose shrink); no files were modified.',
    next: 'Restore dropped judgments, conflict brakes, boundaries, or prose, or explicitly unlock with `--allow-shrink`, `--allow-drop-brake`, `--max-shrink-pct <0..100>`, or per-operation `allow_shrink: true`.',
  },
  KDNA_SYSTEM_SUPPORT_CYCLE: {
    category: 'system',
    exit_code: 0,
    summary: 'Support relationships form a directed cycle so no judgment in the loop rests independently.',
    next: 'Break the support cycle by removing a redundant support edge or converting a mutual link to complement.',
  },
  KDNA_SYSTEM_SUPPORT_CONFLICT_PAIR: {
    category: 'system',
    exit_code: 0,
    summary: 'The same pair of judgments is connected by both support and conflict relationships.',
    next: 'Clarify whether the two judgments genuinely conflict or support each other and remove the contradictory edge.',
  },
  KDNA_SYSTEM_WITHDRAWN_UPSTREAM: {
    category: 'system',
    exit_code: 0,
    summary: 'An active downstream judgment still depends on an upstream judgment marked withdrawn.',
    next: 'Update the downstream judgment, point it to the replacement judgment, or withdraw it too.',
  },
  KDNA_SYSTEM_VALUE_ORDER_DUPLICATE: {
    category: 'system',
    exit_code: 0,
    summary: 'A shared value_order declaration repeats the same entry more than once.',
    next: 'Remove duplicate entries so value_order expresses a strict priority ranking.',
  },
  KDNA_SYSTEM_VALUE_ORDER_MISSING_ENTRIES: {
    category: 'system',
    exit_code: 0,
    summary: 'A scoped value_order declaration ranks fewer items than its applies_to judgment scope.',
    next: 'Include every scoped item in value_order or narrow applies_to to match the ranked list.',
  },
  KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE: {
    category: 'authoring',
    exit_code: 0,
    summary: 'Selecting one judgment transitively pulls a large slice of the asset through mandatory closure edges.',
    next: 'Convert loose topical qualify/support links to complement while preserving genuine conflict brakes.',
  },
  KDNA_LINT_CLOSURE_HUB_FANOUT: {
    category: 'authoring',
    exit_code: 0,
    summary: 'A single judgment acts as a high-fanout 1-hop hub or exceeds the single-ID compact closure size warning threshold.',
    next: 'Convert non-brake topical qualify/support edges to complement or split the hub into narrower scoped judgments while keeping genuine conflict brakes intact.',
  },
  KDNA_LINT_JOINT_CLOSURE_BLAST_RADIUS: {
    category: 'authoring',
    exit_code: 0,
    summary: 'Selecting 2 or 3 judgments jointly pulls a large fraction or byte volume of the asset into mandatory closure.',
    next: 'Review closure.top_amplifying_edges and closure.fix_hint to decouple loose qualify/support bridges into complement.',
  },
  KDNA_LINT_FORBIDDEN_EXTENSION: {
    category: 'authoring',
    exit_code: 1,
    summary: 'A critical:true extension, experimental ext:kdna-exp-* extension, or judgment-level extension appeared in pure 0.6.0 trace-crystallized output.',
    next: 'Remove forbidden extensions and express examples, open questions, and provenance using native 0.6.0 fields.',
  },
  KDNA_INVALID_AS_OF_DATE: {
    category: 'cli',
    exit_code: 2,
    summary: 'The --as-of date passed to staleness scanning is not a valid YYYY-MM-DD UTC date.',
    next: 'Pass a valid ISO calendar date such as `--as-of 2026-12-26`.',
  },
  KDNA_LINT_FORMAT_ONLY_NOT_CRAFT_CLEAN: {
    category: 'authoring',
    exit_code: 2,
    summary: '`--format-only` skips CRAFT_CHECKED evaluation and cannot be combined with craft-clean gating or used to claim craft-clean status.',
    next: 'Re-run `kdna lint` without `--format-only` (and with `--allow-read` on `.kdna` containers) to evaluate CRAFT_CHECKED.',
  },
  KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM: {
    category: 'permission',
    exit_code: 2,
    summary: 'A craft-clean verification claim on a `.kdna` container requires explicit `--allow-read` disclosure.',
    next: 'Re-run `kdna lint <asset.kdna> --allow-read` to perform a disclosed craft verification.',
  },
  KDNA_LINT_CRAFT_FAILED: {
    category: 'craft',
    exit_code: 1,
    summary: 'One or more blocking CRAFT_CHECKED rules failed during lint verification.',
    next: 'Inspect the reported `craft_check.errors` and resolve every blocking craft error.',
  },
  KDNA_DRAFT_DOUBLE_SERIALIZED: {
    category: 'authoring',
    exit_code: 1,
    summary: 'The input JSON file contains a double-serialized JSON string ("{\\"...\\"}") instead of a top-level JSON object.',
    next: 'Unwrap one JSON.parse() layer so the file stores the raw JSON object directly (not a quoted string) and retry.',
  },
  KDNA_STRUCTURAL_PARITY_MISMATCH: {
    category: 'diff',
    exit_code: 1,
    summary: '`kdna diff --structural-parity` detected structural divergence between the two assets (asset_uid, version, judgment_ids, sections, relationships, boundaries, or example counts).',
    next: 'Inspect the reported `mismatches[]` array and align both editions structurally before release.',
  },
  KDNA_REVISION_LINEAGE_MISSING: {
    category: 'authoring',
    exit_code: 0,
    summary: 'Asset version was incremented without recording prior ancestry in `asset.lineage`.',
    next: 'Use `kdna draft-patch --in-place --auto-lineage` (or populate `asset.lineage`), then promote live containers via `kdna activate` instead of creating ad-hoc shadow copies.',
  },
  KDNA_ALREADY_PROTECTED: {
    category: 'protection',
    exit_code: 1,
    summary: 'The input `.kdna` container is already password-protected.',
    next: 'Use `kdna unprotect` to decrypt, or pass a passphrase to `kdna read` / `kdna source-open` / `kdna source-pack`.',
  },
  KDNA_NOT_PROTECTED: {
    category: 'protection',
    exit_code: 1,
    summary: 'The input `.kdna` container is already unprotected plaintext.',
    next: 'No decryption is needed; read or inspect the public `.kdna` file directly.',
  },
  KDNA_PASSWORD_SOURCE_UNREADABLE: {
    category: 'protection',
    exit_code: 1,
    summary: 'The configured `--password-file` or `--password-fd` could not be opened as a regular non-symlink source.',
    next: 'Verify the file exists, is a regular file (not a symlink or directory), and is readable by the current process.',
  },
  KDNA_PROTECTED_ADMISSION_FAILED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Core failed to admit the password-protected container after unlocking.',
    next: 'Verify the passphrase and container integrity (`kdna inspect --metadata <file>`).',
  },
  KDNA_PROTECTED_INPUT_INVALID: {
    category: 'protection',
    exit_code: 1,
    summary: 'Protected container input bytes or passphrase bytes were empty or invalid.',
    next: 'Supply a valid non-empty protected `.kdna` container and passphrase source.',
  },
  KDNA_PROTECTED_NOT_ADMITTED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Attempted to read from a protected session handle that was not admitted or was already disposed.',
    next: 'Re-open the protected container with a valid passphrase source.',
  },
  KDNA_PROTECTED_READ_FAILED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Reading from the unlocked protected container failed at the Read boundary.',
    next: 'Inspect the returned diagnostic code or re-run with `--view raw` to see the underlying Read error.',
  },
  KDNA_PROTECTED_REQUEST_REJECTED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Core rejected the protected-container open/read operation request.',
    next: 'Run `kdna doctor` to verify CLI/Core/Read tuple alignment and inspect request parameters.',
  },
  KDNA_PROTECTED_REVISION_FAILED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Repacking a revised password-protected container failed during Core protection.',
    next: 'Run `kdna validate-input <edits.json> --format human` to fix edit diagnostics and retry.',
  },
  KDNA_PROTECTED_UNAVAILABLE: {
    category: 'protection',
    exit_code: 1,
    summary: 'The protected-container runtime encountered an unexpected internal error.',
    next: 'Run `kdna doctor` to verify `@aikdna/kdna-core` and `@aikdna/kdna-read` integrity.',
  },
  KDNA_PROTECT_INPUT_INVALID: {
    category: 'protection',
    exit_code: 1,
    summary: 'Input container bytes or passphrase bytes supplied to `kdna protect` were empty or invalid.',
    next: 'Pass a valid unprotected 0.6.0 `.kdna` file and a non-empty passphrase source.',
  },
  KDNA_PROTECT_REQUEST_REJECTED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Core rejected the protection operation request before encrypting.',
    next: 'Run `kdna validate <file>` and `kdna doctor` to confirm container and tuple validity.',
  },
  KDNA_PROTECT_SOURCE_REJECTED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Core refused to open the unprotected input container as a valid 0.6.0 source for protection.',
    next: 'Run `kdna validate <file>` to inspect and fix container structure before encrypting.',
  },
  KDNA_PROTECT_UNAVAILABLE: {
    category: 'protection',
    exit_code: 1,
    summary: 'Local password protection failed due to an unexpected Core/runtime error.',
    next: 'Run `kdna doctor` to verify Node.js >=22 and installed Core/Read packages.',
  },
  KDNA_UNPROTECT_CREATE_REJECTED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Core rejected the creation request while repacking decrypted payload bytes into a public container.',
    next: 'Run `kdna doctor` to verify CLI and Core tuple compatibility.',
  },
  KDNA_UNPROTECT_INPUT_INVALID: {
    category: 'protection',
    exit_code: 1,
    summary: 'Input bytes or passphrase bytes supplied to `kdna unprotect` were empty or invalid.',
    next: 'Pass a valid password-protected 0.6.0 `.kdna` file and a non-empty passphrase source.',
  },
  KDNA_UNPROTECT_PACK_FAILED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Core failed to pack the decrypted payload and attachments into a public 0.6.0 container.',
    next: 'Inspect the source with `kdna source-open` and verify the decrypted manifest/payload structure.',
  },
  KDNA_UNPROTECT_REQUEST_REJECTED: {
    category: 'protection',
    exit_code: 1,
    summary: 'Core rejected the protected-source open request during `kdna unprotect`.',
    next: 'Run `kdna doctor` and verify the container is a valid protected 0.6.0 archive.',
  },
  KDNA_UNPROTECT_UNAVAILABLE: {
    category: 'protection',
    exit_code: 1,
    summary: 'Offline decryption failed due to an unexpected Core/runtime error.',
    next: 'Run `kdna doctor` to verify Node.js >=22 and installed Core/Read packages.',
  },
  KDNA_EXTENSION_FIELD_INVALID: {
    category: 'authoring',
    exit_code: 1,
    summary: 'A custom extension record contains an invalid or empty field name.',
    next: 'Ensure every extension record key is a non-empty valid string without duplicates.',
  },
  KDNA_EXTENSION_VALUE_INVALID: {
    category: 'authoring',
    exit_code: 1,
    summary: 'A custom extension contains a non-finite number or unsupported JavaScript value.',
    next: 'Restrict extension values to finite JSON primitives, arrays, and plain objects.',
  },
  KDNA_EXTENSION_VALUE_TOO_DEEP: {
    category: 'authoring',
    exit_code: 1,
    summary: 'A custom extension value exceeds the maximum allowed nesting depth.',
    next: 'Flatten deeply nested extension structures before compiling.',
  },
  KDNA_PATH_INVALID: {
    category: 'io',
    exit_code: 2,
    summary: 'A file path argument is empty, whitespace-only, or contains a NUL byte.',
    next: 'Pass a valid non-empty filesystem path without NUL bytes.',
  },
  KDNA_PROPOSAL_COMPILE_INVALID: {
    category: 'sidecar',
    exit_code: 1,
    summary: '`kdna proposal-pack` could not compile proposals because the input attribution trace was invalid.',
    next: 'Run `kdna attribution-check <attribution.json>` first and resolve all reported diagnostics.',
  },
  KDNA_LOCK_INVALID_DIGEST: {
    category: 'security',
    exit_code: 2,
    summary: '`kdna.lock` declares a malformed SHA-256 digest.',
    next: 'Use lowercase `sha256:<64-hex-chars>` digests in `kdna.lock`.',
  },
  KDNA_TRACE_EXTRACTION_FAILED: {
    category: 'authoring',
    exit_code: 1,
    summary: '`kdna extract-trace` failed while crystallizing traces into a draft.',
    next: 'Inspect the reported input diagnostics and supply valid pure-text trace records.',
  },
  KDNA_DIFF_REGRESSION_DETECTED: {
    category: 'diff',
    exit_code: 1,
    summary: '`kdna diff --audit-regression --fail-on-regression` detected one or more objective structural or safety regressions between baseline and candidate.',
    next: 'Inspect the reported `regressions[]` (judgment shrinkage, dropped conflict brakes, regressed boundaries, catalog budget bloat, closure fan-out worsening, or asset UID mismatch) before human release review.',
  },
  KDNA_TRIAGE_DECISIONS_INVALID: {
    category: 'authoring',
    exit_code: 2,
    summary: 'The `--decisions <triage.json>` file supplied to `kdna triage-apply` failed fail-closed schema or reference validation (unknown/duplicate judgment_id, invalid decision, or malformed structure).',
    next: 'Provide `{ format?: "kdna.triage-decisions/1", reviewer?, decisions: [{ judgment_id, decision: "adopt"|"revise"|"reject", ... }] }` targeting existing draft judgment IDs with zero duplicates.',
  },
  KDNA_TRIAGE_EMPTY_DRAFT: {
    category: 'authoring',
    exit_code: 1,
    summary: 'Applying the human triage decisions would reject every judgment and leave an empty draft (0 judgments).',
    next: 'Adopt or revise at least one judgment so the resulting draft contains at least one judgment.',
  },
  KDNA_TRIAGE_ACTION_INVALID: {
    category: 'authoring',
    exit_code: 1,
    summary: 'A human triage decision contains an invalid action or references an unknown triage item.',
    next: 'Use supported triage actions against exact item IDs emitted by `extract-trace`.',
  },
  KDNA_TRIAGE_ZERO_JUDGMENTS: {
    category: 'authoring',
    exit_code: 1,
    summary: 'Applying triage decisions left zero judgments in the resulting draft.',
    next: 'Adopt at least one judgment before compiling a `.kdna` container.',
  },
  KDNA_CLI_OUTPUT_CLOSED: {
    category: 'io',
    exit_code: 1,
    summary: 'Standard output closed before the CLI finished writing its response.',
    next: 'Ensure the downstream pipe or reader remains open until the command completes.',
  },
  KDNA_CLI_OUTPUT_UNAVAILABLE: {
    category: 'io',
    exit_code: 1,
    summary: 'Standard output rejected a synchronous write during CLI execution.',
    next: 'Verify stdout is writable and not backpressure-closed.',
  },
  READ_CORE_CAPABILITY_UNAVAILABLE: {
    category: 'core',
    exit_code: 1,
    summary: 'The installed `@aikdna/kdna-core` or `@aikdna/kdna-read` package does not expose the requested read capability.',
    next: 'Run `kdna doctor` and upgrade `@aikdna/kdna-cli` with its pinned Core/Read tuple.',
  },
  READ_FAILED: {
    category: 'read',
    exit_code: 1,
    summary: 'An underlying selective read failed without returning a ready envelope.',
    next: 'Run `kdna read <file> --mode exact_selection --judgment-id <id> --view raw` to inspect the full diagnostic.',
  },
  READ_HANDLE_EXPIRED: {
    category: 'read',
    exit_code: 2,
    summary: 'The session expansion handle has exceeded its process-local validity window.',
    next: 'Request a fresh read in the active `--session` and use the newly issued handle_id.',
  },
  READ_HANDLE_ASSET_MISMATCH: {
    category: 'read',
    exit_code: 1,
    summary: 'An expansion handle was submitted with a different selection or asset identity than the read that issued it.',
    next: 'Pass the exact asset/selection associated with the issued handle_id or issue a fresh read.',
  },
  SOURCE_CAPABILITY_UNAVAILABLE: {
    category: 'core',
    exit_code: 1,
    summary: 'The installed `@aikdna/kdna-core` package does not support the requested source/creation capability.',
    next: 'Run `kdna doctor` and use supported options (e.g. `--compression none`) or upgrade `@aikdna/kdna-core`.',
  },
  KDNA_CLI_UNAVAILABLE: {
    category: 'cli',
    exit_code: 1,
    summary: 'The CLI process encountered an unexpected runtime or stdout transport failure.',
    next: 'Run `kdna doctor` to check Node.js (>=22) and installed package integrity.',
  },
});

const CONFLICT_REASON_NEXT_STEPS = Object.freeze({
  cannot_combine_code_and_list: 'Pass either an error code or --list, not both.',
  cannot_combine_positional_file_and_assets: 'Use either a single positional <asset.kdna> or --assets <a.kdna,b.kdna>, not both.',
  cannot_combine_draft_and_authored_file: 'Pass either `--draft <draft.json>` or a positional `<authored.json>`, not both.',
  cannot_combine_out_and_dir: 'Pass either `--out <file.kdna>` or `--dir <dir>`, not both.',
  cannot_combine_out_and_output: 'Pass either `--out <file.json>` or `--output <file.json>`, not both.',
  multiple_password_sources: 'Provide at most one passphrase source per side.',
  mixed_shared_and_sided_password_sources: 'Use either shared --password-* OR side-specific --left-password-* / --right-password-*, not both.',
  metadata_conflicts_with_password: '`--metadata` reads only the unencrypted outer manifest and takes no password source.',
  compact_conflicts_with_human_format: 'Use `--compact` for lean JSON output, OR `--format human` for human-readable text; do not combine both.',
  cannot_combine_section_and_judgment_id: 'Select either by --section or by --judgment-id, not both.',
  cannot_combine_section_and_assets: 'Pass --asset-id <id> or --artifact-digest <sha256:...> to target one asset in --assets, or use --batch-json / --session with --assets.',
  cannot_combine_expand_target_and_assets: 'Pass --artifact-digest <sha256:...> to target one asset in --assets, or use --session with --assets.',
  conflicting_max_brake_hops: 'Pass either --max-brake-hops or --max-inline-brake-hops, or give them the same value.',
  wire_dedup_conflicts_with_human_format: 'Use `--wire-dedup` for lean JSON output, OR `--format human` for human-readable text; do not combine both.',
  cannot_combine_batch_json_and_session: 'Use either `--batch-json <file|->` for one-shot batch selection OR `--session` for interactive NDJSON, not both.',
  cannot_combine_batch_json_and_selection: 'Put per-asset `judgment_ids` or `section` inside the `--batch-json` payload instead of passing CLI selection flags.',
  batch_json_stdin_conflicts_with_password_prompt: 'Use a file path for `--batch-json <file>` or pass a non-interactive `--password-env` / `--password-file` / `--password-fd` source.',
  cannot_combine_out_dir_and_output: 'Pass either `--out-dir <dir>` or `--output <file.proposal.json>`, not both.',
  cannot_combine_op_and_ops_json: 'Pass either `--op <add|update|withdraw|remove>` or `--ops-json <file|->`, not both.',
  cannot_combine_asset_and_positional: 'Pass either `--asset <file.kdna>` or a positional `<file.kdna>`, not both.',
  section_requires_exact_selection: 'Omit --mode or pass --mode exact_selection when using --section.',
  expand_target_conflicts_with_mode: 'Omit --mode (or pass --mode expand) when using --expand-target.',
  cannot_combine_expand_target_and_selection: 'Use either --expand-target or --judgment-id / --section, not both.',
  cannot_combine_positional_file_and_restore: 'Pass either a positional <candidate.kdna> or --restore <archived.kdna>, not both.',
  incoming_equals_target: 'Candidate/restore path and --target path must name two distinct files.',
  session_owns_stdin: 'Use --password-env, --password-keychain, --password-cmd, --password-file, or --password-fd with --session.',
  cannot_combine_lock_and_layer: 'Pass either `--lock <kdna.lock>` or `--layer <role>:<path.kdna>`, not both.',
  cannot_combine_in_place_and_output: 'Pass either `--in-place` or `--output <next.json>`, not both.',
  cannot_combine_global_and_dir: 'Pass either `--global` or `--dir <repo>`, not both.',
  conflicting_review_modes: 'Pass either `--stage-a` OR `--diff-against <baseline>`, not both.',
  uncompressed_conflicts_with_compression: 'Pass either `--uncompressed` (equivalent to `--compression none`) or `--compression <mode>`, not both.',
  audit_regression_conflicts_with_structural_parity: 'Pass either `--audit-regression` or `--structural-parity`, not both.',
  audit_regression_conflicts_with_compact: 'Pass either `--audit-regression` or `--compact`, not both.',
  audit_regression_conflicts_with_git_external_diff: 'Pass either `--audit-regression` or `--git-external-diff`, not both.',
  cannot_combine_init_target_and_output: 'Pass either a positional `<dir-or-file>` or `--output <path>` with `kdna init --with-suite`, not both.',
});

const CODE_NEXT_STEPS = Object.freeze(
  Object.fromEntries(Object.entries(ERROR_CODES).map(([code, info]) => [code, info.next])),
);

function nextStep(code, command = 'read', diagnostic = null) {
  if (code === 'KDNA_ARGUMENT_CONFLICT') {
    if (isObject(diagnostic)) {
      if (typeof diagnostic.hint === 'string' && diagnostic.hint.trim()) return diagnostic.hint.trim();
      if (typeof diagnostic.reason === 'string' && Object.hasOwn(CONFLICT_REASON_NEXT_STEPS, diagnostic.reason)) {
        return CONFLICT_REASON_NEXT_STEPS[diagnostic.reason];
      }
    }
    const base = CODE_NEXT_STEPS[code];
    return command && command !== 'kdna' ? base.replace('kdna <command> --help', `kdna ${command} --help`) : base;
  }
  if (code && CODE_NEXT_STEPS[code]) {
    const base = CODE_NEXT_STEPS[code];
    return command && command !== 'kdna' && base.includes('kdna <command> --help')
      ? base.replace('kdna <command> --help', `kdna ${command} --help`)
      : base;
  }
  if (command === 'read') return 'See the diagnostic code above; re-run with --view raw for the full library envelope.';
  return 'See the diagnostic code above; re-run without --format human for the full JSON diagnostic.';
}

function pluralJudgments(count) {
  return `${count} ${count === 1 ? 'judgment' : 'judgments'}`;
}

function assetLine(asset, { judgmentCount } = {}) {
  if (!isObject(asset)) return null;
  const display = typeof asset.display_name === 'string' && asset.display_name.trim()
    ? asset.display_name.trim()
    : (typeof asset.title === 'string' && asset.title.trim() ? asset.title.trim() : null);
  const version = asset.asset_version ?? asset.version ?? '?';
  const id = asset.asset_id ?? '?';
  if (display) {
    const countPart = typeof judgmentCount === 'number' ? ` · ${pluralJudgments(judgmentCount)}` : '';
    const jvPart = asset.judgment_version && asset.judgment_version !== version ? ` [judgments ${asset.judgment_version}]` : '';
    return `${display} · v${version}${countPart}${jvPart} (${id})`;
  }
  return `${id} version ${version}` + (asset.judgment_version && asset.judgment_version !== version ? ` (judgments ${asset.judgment_version})` : '');
}

// Parse `kdna.reading-sections/1` either from a Core IR extension array or a pre-parsed sections array.
function extractReadingSections(source) {
  if (!source) return [];
  if (Array.isArray(source)) {
    // Already-parsed sections array (e.g. from enriched catalog or review doc)
    if (source.length > 0 && isObject(source[0]) && Array.isArray(source[0].judgment_ids)) {
      return source
        .filter(s => isObject(s) && Array.isArray(s.judgment_ids))
        .map((s, idx) => ({
          id: typeof s.id === 'string' && s.id ? s.id : `section:${idx + 1}`,
          number: typeof s.number === 'string' && s.number ? s.number : String(idx + 1),
          title: typeof s.title === 'string' && s.title ? s.title : (typeof s.id === 'string' ? s.id : `Section ${idx + 1}`),
          range: typeof s.range === 'string' && s.range ? s.range : null,
          judgment_ids: s.judgment_ids.filter(id => typeof id === 'string' && id),
        }));
    }
    // Core IR `extensions[]` array containing `kdna.reading-sections/1`
    const ext = source.find(e => isObject(e) && (e.definition === 'kdna.reading-sections/1' || e.id === 'extension:reading-sections'));
    if (!ext || !isObject(ext.value) || ext.value.kind !== 'record' || !Array.isArray(ext.value.fields)) return [];
    const sectionsField = ext.value.fields.find(f => f?.name === 'sections' && f?.value?.kind === 'list' && Array.isArray(f.value.items));
    if (!sectionsField) return [];
    const readTextField = (fields, name) => {
      const f = fields.find(x => x?.name === name);
      if (f?.value?.kind === 'text' && typeof f.value.value === 'string' && f.value.value.trim()) return f.value.value.trim();
      return null;
    };
    const out = [];
    sectionsField.value.items.forEach((item, idx) => {
      if (!isObject(item) || item.kind !== 'record' || !Array.isArray(item.fields)) return;
      const jField = item.fields.find(f => f?.name === 'judgment_ids' && f?.value?.kind === 'list' && Array.isArray(f.value.items));
      const judgment_ids = jField
        ? jField.value.items.filter(x => x?.kind === 'text' && typeof x.value === 'string' && x.value).map(x => x.value)
        : [];
      out.push({
        id: readTextField(item.fields, 'id') ?? `section:${idx + 1}`,
        number: readTextField(item.fields, 'number') ?? String(idx + 1),
        title: readTextField(item.fields, 'title') ?? `Section ${idx + 1}`,
        range: readTextField(item.fields, 'range'),
        judgment_ids,
      });
    });
    return out;
  }
  if (isObject(source)) {
    if (Array.isArray(source.sections) && source.sections.length) return extractReadingSections(source.sections);
    if (Array.isArray(source.extensions) && source.extensions.length) return extractReadingSections(source.extensions);
  }
  return [];
}

function summarizeDeferredFromIndex(assetIndex, expansionHandles, deliveredExampleIds = new Set()) {
  const collected = [];
  const seen = new Set();
  const handleByTargetId = new Map();
  if (Array.isArray(expansionHandles)) {
    for (const h of expansionHandles) {
      const tid = h?.target?.id ?? h?.target_id;
      const hid = h?.handle_id ?? h?.id;
      if (typeof tid === 'string' && typeof hid === 'string') handleByTargetId.set(tid, hid);
    }
  }
  if (Array.isArray(assetIndex)) {
    for (const entry of assetIndex) {
      if (!isObject(entry) || !isObject(entry.target)) continue;
      const kind = entry.target.kind;
      if (kind !== 'example' && kind !== 'revision') continue;
      const id = entry.target.id;
      if (!id || seen.has(id) || (kind === 'example' && deliveredExampleIds.has(id))) continue;
      if (entry.body_delivery === 'inline') continue;
      seen.add(id);
      const handleId = typeof entry.handle_id === 'string' ? entry.handle_id : (handleByTargetId.get(id) ?? undefined);
      collected.push({
        id,
        kind,
        display_name: typeof entry.display_name === 'string' && entry.display_name ? entry.display_name : id,
        ...(typeof entry.owner_judgment_id === 'string' && entry.owner_judgment_id ? { owner_judgment_id: entry.owner_judgment_id } : {}),
        ...(handleId ? { handle_id: handleId } : {}),
      });
    }
  }
  if (!collected.length) return null;
  // Match @aikdna/kdna-read deferred_summary contract: prioritize example items first, cap at 64.
  collected.sort((a, b) => (a.kind === 'example' ? 0 : 1) - (b.kind === 'example' ? 0 : 1));
  const counts_by_kind = {};
  for (const item of collected) counts_by_kind[item.kind] = (counts_by_kind[item.kind] ?? 0) + 1;
  return {
    total: collected.length,
    counts_by_kind,
    items: collected.slice(0, 64),
    ...(collected.length > 64 ? { truncated: true } : {}),
  };
}

function statesBlock(states) {
  if (!isObject(states)) return [];
  const lines = ['States'];
  for (const key of Object.keys(states)) lines.push(`  ${key}: ${states[key]}` + (STATE_EXPLANATIONS[key] ? `  - ${STATE_EXPLANATIONS[key]}` : ''));
  return lines;
}

function diagnosticsBlock(diagnostics) {
  if (!Array.isArray(diagnostics)) return [];
  if (diagnostics.length === 0) return ['Diagnostics: none'];
  const lines = ['Diagnostics'];
  for (const entry of diagnostics) lines.push('  ! ' + (isObject(entry) ? [entry.code, entry.stage && `(${entry.stage})`, entry.message].filter(Boolean).join(' ') : String(entry)));
  return lines;
}

function systemBlock(system) {
  if (!isObject(system)) return [];
  const warnings = Array.isArray(system.warnings) ? system.warnings : [];
  if (system.status === 'clean' && warnings.length === 0) return ['System checks: clean (no integrity warnings)'];
  const lines = [`System checks: ${system.status ?? '?'} (${system.warning_count ?? warnings.length} warning${warnings.length === 1 ? '' : 's'}; warnings never change acceptance)`];
  for (const warning of warnings) {
    lines.push('  ! ' + (warning?.code ?? '?'));
    const message = warning?.message ?? SYSTEM_EXPLANATIONS[warning?.code];
    if (message) lines.push(wrap(message, '      '));
    if (warning?.detail !== undefined) lines.push('      detail: ' + JSON.stringify(warning.detail));
  }
  return lines;
}

function renderInspect(result) {
  if (!isObject(result)) return fallback('inspect: unexpected result', result);
  if (result.status === 'metadata_only') {
    const a = isObject(result.asset) ? result.asset : {};
    const out = ['KDNA asset (unencrypted manifest only): ' + (assetLine(a) ?? '(unknown)')];
    if (typeof a.title === 'string' && a.title) out.push('Title: ' + a.title);
    if (typeof a.summary === 'string' && a.summary) out.push(wrap('Summary: ' + a.summary, ''));
    if (isObject(a.creator) && typeof a.creator.name === 'string') {
      out.push(`Creator: ${a.creator.name}${a.creator.kind ? ` (${a.creator.kind})` : ''}`);
    }
    if (Array.isArray(a.languages) && a.languages.length) out.push('Languages: ' + a.languages.join(', '));
    const lic = typeof a.license === 'string' ? a.license : a.license?.identifier;
    if (lic) out.push('License: ' + lic);
    if (Array.isArray(a.keywords) && a.keywords.length) out.push('Keywords: ' + a.keywords.join(', '));
    out.push(`Locked: ${result.locked === true ? 'yes' : 'no'}`);
    if (isObject(result.protection)) {
      const enc = result.protection.encryption;
      const encLabel = enc?.profile ? `, ${enc.profile}` : '';
      const entries = Array.isArray(result.protection.encrypted_entries) && result.protection.encrypted_entries.length
        ? `, encrypted: ${result.protection.encrypted_entries.join(', ')}`
        : '';
      out.push(`Protection: ${result.protection.status ?? 'locked'} (${result.protection.profile ?? 'password'}${encLabel}${entries})`);
    }
    if (typeof result.plaintext_metadata_notice === 'string') out.push(wrap('Note: ' + result.plaintext_metadata_notice, ''));
    out.push(...statesBlock(result.states));
    return out.join('\n') + '\n';
  }
  if (result.status !== 'accepted') return renderRejection('inspect', result);
  const out = ['KDNA asset: ' + (assetLine(result.asset) ?? '(unknown)')];
  out.push(`Format valid: ${result.format_valid === true ? 'yes' : 'no'}`);
  if (typeof result.judgment_count === 'number') out.push(`Judgments: ${result.judgment_count}`);
  if (isObject(result.protection)) out.push(`Protection: ${result.protection.status ?? 'protected'} (${result.protection.profile ?? 'password'})`);
  if (isObject(result.tuple)) {
    out.push('Contract tuple');
    for (const [key, value] of Object.entries(result.tuple)) out.push(`  ${key}: ${value}`);
  }
  if (isObject(result.digests)) {
    out.push('Digests (observed)');
    const names = { A: 'container bytes', C: 'content tree', E: 'runtime entries' };
    for (const [key, value] of Object.entries(result.digests)) {
      const compared = value?.comparison?.state;
      out.push(`  ${key} (${names[key] ?? value?.basis ?? '?'}): ${shortDigest(value?.observed)}` + (compared && compared !== 'not_compared' ? `  [${compared}]` : ''));
    }
  }
  if (result.ir_digest) out.push('  IR: ' + shortDigest(result.ir_digest));
  const verification = result.verification;
  if (isObject(verification)) {
    out.push('Verification');
    if (verification.signature_integrity?.status) out.push('  signature: ' + verification.signature_integrity.status);
    if (verification.checksum_integrity?.status) out.push('  checksums: ' + verification.checksum_integrity.status);
    if (verification.routing_integrity) out.push('  routing: ' + verification.routing_integrity);
    if (verification.semantic_status) out.push('  semantics: ' + verification.semantic_status);
  }
  if (Array.isArray(result.runtime_entry_names)) out.push('Runtime entries: ' + (result.runtime_entry_names.join(', ') || 'none'));
  out.push(...statesBlock(result.states), ...diagnosticsBlock(result.diagnostics));
  return out.join('\n') + '\n';
}

function renderValidate(result) {
  if (!isObject(result)) return fallback('validate: unexpected result', result);
  if (result.status !== 'accepted') return renderRejection('validate', result);
  const out = [
    `Valid: yes (status ${result.status}, format_valid ${result.format_valid === true})`,
    'Tier: FORMAT_VALID (container & digests only — not a craft or human-approval badge)',
  ];
  out.push(...statesBlock(result.states), ...diagnosticsBlock(result.diagnostics));
  if (result.system) out.push(...systemBlock(result.system));
  return out.join('\n') + '\n';
}

function codeOf(result) {
  return result?.code ?? result?.diagnostic?.code ?? result?.reason ?? result?.control?.code
    ?? (Array.isArray(result?.diagnostics) ? result.diagnostics.find(d => d?.code)?.code : undefined)
    ?? result?.envelope?.diagnostics?.find?.(d => d?.code)?.code
    ?? result?.admission_rejection?.code ?? result?.admission_rejection?.diagnostic?.code ?? result?.transport_failure?.code;
}

function formatPatchGuardViolation(v) {
  if (!isObject(v)) return String(v ?? '');
  const guard = v.guard ?? '?';
  const reason = v.reason ?? 'violation';
  const target = v.judgment_id ?? v.relationship ?? 'asset';
  const details = [];
  if (typeof v.before_count === 'number' && typeof v.after_count === 'number') {
    details.push(`${v.before_count} -> ${v.after_count}`);
  } else if (typeof v.before_active === 'number' && typeof v.after_active === 'number') {
    details.push(`active ${v.before_active} -> ${v.after_active}`);
  } else if (typeof v.before_substantive_boundaries === 'number' && typeof v.after_substantive_boundaries === 'number') {
    details.push(`boundaries ${v.before_substantive_boundaries} -> ${v.after_substantive_boundaries}`);
  } else if (typeof v.before_chars === 'number' && typeof v.after_chars === 'number') {
    const pct = typeof v.shrink_pct === 'number' ? ` (-${v.shrink_pct}%` + (typeof v.threshold_pct === 'number' ? `, limit ${v.threshold_pct}%` : '') + ')' : '';
    details.push(`${v.before_chars} -> ${v.after_chars} chars${pct}`);
  }
  const detailPart = details.length ? `: ${details.join(', ')}` : '';
  const unlockPart = typeof v.unlock_flag === 'string' && v.unlock_flag ? ` — unlock with ${v.unlock_flag}` : '';
  return `! [${guard}] ${reason} (${target}${detailPart})${unlockPart}`;
}

function renderRejection(command, result, options = {}) {
  const code = codeOf(result);
  const wrapOpts = options?.noWrap ? { noWrap: true } : {};
  const out = [`${command}: ${result?.status ?? 'unknown status'}${code ? ' ' + code : ''}`];
  if (typeof result?.message === 'string') out.push(wrap(result.message, '  ', WIDTH, wrapOpts));
  else if (typeof result?.reason === 'string' && result.reason !== code) out.push(wrap(result.reason, '  ', WIDTH, wrapOpts));
  const step = typeof result?.next === 'string' ? result.next : (code ? nextStep(code, command, result?.diagnostic) : null);
  if (isObject(result?.diagnostic)) {
    const d = result.diagnostic;
    const parts = [];
    if (typeof d.flag === 'string') parts.push(`flag: ${d.flag}`);
    if (Array.isArray(d.flags) && d.flags.length) parts.push(`flags: ${d.flags.join(', ')}`);
    if (d.value !== undefined) parts.push(`value: ${JSON.stringify(d.value)}`);
    if (typeof d.field === 'string' && d.field) parts.push(`field: ${d.field}`);
    if (typeof d.reason === 'string' && d.reason) parts.push(`reason: ${d.reason}`);
    if (typeof d.required_min_loader_version === 'string') parts.push(`required_min_loader_version: ${d.required_min_loader_version}`);
    if (typeof d.current_core_version === 'string') parts.push(`current_core_version: ${d.current_core_version}`);
    if (parts.length) out.push(wrap('Detail: ' + parts.join(', '), '  ', WIDTH, wrapOpts));
    if (typeof d.hint === 'string' && d.hint.trim() && d.hint.trim() !== step) {
      out.push(wrap('Hint: ' + d.hint, '  ', WIDTH, wrapOpts));
    }
  }
  if (Array.isArray(result?.violations) && result.violations.length) {
    for (const v of result.violations) {
      out.push(wrap(formatPatchGuardViolation(v), '  ', WIDTH, wrapOpts));
    }
  }
  if (Array.isArray(result?.diagnostics) && result.diagnostics.length) {
    for (const d of result.diagnostics) {
      if (isObject(d)) {
        out.push(wrap(`! [${d.field || '/'}] (${d.code ?? '?'}) ${d.message ?? ''}${d.hint ? ` — Hint: ${d.hint}` : ''}`.trimEnd(), '  ', WIDTH, wrapOpts));
      }
    }
  }
  if (isObject(result?.unencrypted_manifest)) {
    const m = result.unencrypted_manifest;
    const label = [m.asset_id, m.version && `v${m.version}`, m.title && `— ${m.title}`].filter(Boolean).join(' ');
    if (label) out.push(wrap('Unencrypted manifest: ' + label, '', WIDTH, wrapOpts));
    if (isObject(m.creator) && typeof m.creator.name === 'string') out.push(`Creator: ${m.creator.name}`);
  }
  if (step) out.push(wrap('Next: ' + step, '', WIDTH, wrapOpts));
  if (!code && typeof result?.next !== 'string') out.push(pretty(result));
  return out.join('\n') + '\n';
}

function renderCreate(result, options = {}) {
  if (!isObject(result)) return fallback('create: unexpected result', result);
  if (result.status !== 'saved') return renderRejection('create', result, options);
  const out = [`Asset created: ${result.output?.file ?? '?'}`];
  if (typeof result.output?.bytes === 'number') out.push(`Bytes: ${result.output.bytes}`);
  if (typeof result.output?.sha256 === 'string') out.push('SHA-256: ' + shortDigest('sha256:' + result.output.sha256));
  if (typeof result.compression === 'string' && result.compression !== 'none') out.push(`Compression: ${result.compression}`);
  if (isObject(result.checksums)) {
    out.push(`Checksums: ${result.checksums.status ?? 'generated'} (${result.checksums.entry ?? 'checksums.json'}, self-check: ${result.checksums.self_check ?? 'accepted'})`);
  }
  if (isObject(result.evidence?.output)) {
    const o = result.evidence.output;
    const parts = ['A', 'C', 'E'].filter(k => typeof o[k] === 'string').map(k => `${k} ${shortDigest(o[k])}`);
    if (parts.length) out.push('Digests: ' + parts.join('  '));
  }
  if (isObject(result.craft_check)) {
    const cc = result.craft_check;
    out.push(`Craft check (CRAFT_CHECKED): ${String(cc.status ?? 'unknown').toUpperCase()} (${cc.error_count ?? 0} error(s), ${cc.warning_count ?? 0} warning(s)) — HUMAN_APPROVED requires named human review outside Runtime.`);
  }
  if (isObject(result.revision_guidance)) {
    const rg = result.revision_guidance;
    out.push(wrap(`Revision guidance [${rg.code ?? 'KDNA_REVISION_LINEAGE_MISSING'}]: ${rg.lineage_hint ?? ''}`, '', WIDTH, { noWrap: options?.noWrap === true }));
    if (rg.path_contract?.live_container_update) {
      out.push(wrap(`Path contract: ${rg.path_contract.live_container_update}`, '  ', WIDTH, { noWrap: options?.noWrap === true }));
    }
  }
  out.push(...statesBlock(result.states));
  return out.join('\n') + '\n';
}

function renderCompile(result, options = {}) {
  if (!isObject(result)) return fallback('compile: unexpected result', result);
  if (result.status === 'saved') {
    const out = [`Compiled authored input saved: ${result.output?.file ?? '?'}`];
    if (typeof result.output?.bytes === 'number') out.push(`Bytes: ${result.output.bytes}`);
    if (typeof result.output?.sha256 === 'string') out.push('SHA-256: ' + shortDigest('sha256:' + result.output.sha256));
    if (typeof result.judgment_count === 'number') out.push(`Judgments: ${result.judgment_count}`);
    return out.join('\n') + '\n';
  }
  if (result.manifest && result.payload) {
    const count = Array.isArray(result.payload.judgments) ? result.payload.judgments.length : 0;
    const out = [
      'Compiled authored input: ' + (assetLine({
        asset_id: result.manifest.asset_id,
        asset_version: result.manifest.version,
        title: result.manifest.title,
      }, { judgmentCount: count }) ?? '(unknown)'),
      `Compatibility min_loader_version: ${result.manifest.compatibility?.min_loader_version ?? '?'}`,
      `Judgments: ${count}`,
    ];
    return out.join('\n') + '\n';
  }
  return renderRejection('compile', result, options);
}

function renderDoctor(report, options = {}) {
  if (!isObject(report)) return fallback('doctor: unexpected result', report);
  const wrapOpts = options?.noWrap ? { noWrap: true } : {};
  const out = [`KDNA doctor: ${report.status ?? 'unknown'}`];
  if (isObject(report.node)) {
    out.push(`Node.js: ${report.node.version ?? '?'} (required ${report.node.required ?? '>=22'}) [${report.node.ok ? 'ok' : 'FAIL'}]`);
  }
  if (isObject(report.packages)) {
    out.push('Packages:');
    for (const key of ['cli', 'core', 'read']) {
      const p = report.packages[key];
      if (!p) continue;
      const expected = p.expected_version && p.expected_version !== p.version ? ` (expected ${p.expected_version})` : '';
      out.push(`  ${p.name ?? key}: ${p.version ?? 'missing'}${expected} [${p.ok ? 'ok' : 'MISMATCH'}]`);
    }
  }
  if (isObject(report.contract)) {
    out.push(`Contract tuple: container ${report.contract.tuple?.container ?? '?'}, core ${report.contract.tuple?.core ?? '?'}, read ${report.contract.tuple?.read ?? '?'}`);
    out.push(`Model-view projection: ${report.contract.model_view ?? 'unavailable'} [${report.contract.model_view_ok ? 'ok' : 'MISSING'}]`);
  }
  if (isObject(report.skills)) {
    out.push(`Local skills check: ${report.skills.status ?? 'not_checked'}`);
    if (Array.isArray(report.skills.warnings)) {
      for (const w of report.skills.warnings) out.push(wrap('! ' + w, '  ', WIDTH, wrapOpts));
    }
  }
  if (Array.isArray(report.issues) && report.issues.length) {
    out.push('Issues:');
    for (const issue of report.issues) out.push(wrap('! ' + issue, '  ', WIDTH, wrapOpts));
  } else {
    out.push('Issues: none');
  }
  if (typeof report.upgrade_command === 'string') {
    out.push(`Upgrade command: ${report.upgrade_command}`);
  }
  return out.join('\n') + '\n';
}

function renderExplain(info, options = {}) {
  if (!isObject(info)) return fallback('explain: unexpected result', info);
  const wrapOpts = options?.noWrap ? { noWrap: true } : {};
  if (Array.isArray(info.codes)) {
    const out = [`KDNA error codes (${info.codes.length}):`];
    for (const entry of info.codes) {
      out.push(`  ${entry.code} [${entry.category}, exit ${entry.exit_code}] — ${entry.summary}`);
    }
    return out.join('\n') + '\n';
  }
  if (info.status === 'unknown_code') {
    const out = [`Unknown error code: ${info.code ?? '?'}`];
    if (Array.isArray(info.suggestions) && info.suggestions.length) {
      out.push('Similar codes: ' + info.suggestions.join(', '));
    }
    out.push('Run `kdna explain --list` to see all documented error codes.');
    return out.join('\n') + '\n';
  }
  const out = [
    `Code: ${info.code}`,
    `Category: ${info.category} (exit ${info.exit_code})`,
    wrap('Summary: ' + info.summary, '', WIDTH, wrapOpts),
    wrap('Next: ' + info.next, '', WIDTH, wrapOpts),
  ];
  return out.join('\n') + '\n';
}

function renderProtect(result) {
  if (!isObject(result)) return fallback('protect: unexpected result', result);
  if (result.status !== 'saved') return renderRejection('protect', result);
  const out = [`Protected asset saved: ${result.output?.file ?? '?'}`];
  if (typeof result.output?.bytes === 'number') out.push(`Bytes: ${result.output.bytes}`);
  if (typeof result.output?.sha256 === 'string') out.push('SHA-256: ' + shortDigest('sha256:' + result.output.sha256));
  if (isObject(result.protection)) {
    const entries = Array.isArray(result.protection.encrypted_entries) ? result.protection.encrypted_entries.join(', ') : 'payload.kdnab';
    out.push(`Protection: ${result.protection.profile ?? 'password'} (offline, encrypted: ${entries})`);
  }
  if (typeof result.plaintext_metadata_notice === 'string') out.push(wrap('Notice: ' + result.plaintext_metadata_notice, ''));
  return out.join('\n') + '\n';
}

function renderUnprotect(result) {
  if (!isObject(result)) return fallback('unprotect: unexpected result', result);
  if (result.status !== 'saved') return renderRejection('unprotect', result);
  const out = [`Unprotected asset saved: ${result.output?.file ?? '?'}`];
  if (typeof result.output?.bytes === 'number') out.push(`Bytes: ${result.output.bytes}`);
  if (typeof result.output?.sha256 === 'string') out.push('SHA-256: ' + shortDigest('sha256:' + result.output.sha256));
  if (typeof result.unprotected_from?.source_A === 'string') out.push('Source A: ' + shortDigest(result.unprotected_from.source_A));
  return out.join('\n') + '\n';
}

// ---- closure & read helpers -------------------------------------------------------------------------

function handleIds(content) {
  const handles = Array.isArray(content?.expansion_handles) ? content.expansion_handles : [];
  return handles.map(h => (typeof h === 'string' ? h : h?.handle_id ?? h?.id)).filter(Boolean);
}

function selectedIds(content) {
  const ids = content?.selected?.judgment_ids;
  return Array.isArray(ids) ? ids : [];
}

function collectClosure(content) {
  const pool = [...(Array.isArray(content?.declarations) ? content.declarations : []), ...(Array.isArray(content?.closure) ? content.closure : [])];
  const ids = selectedIds(content);
  let declarationNode = null;
  const seenJudgments = new Set();
  const selectedJudgments = [];
  const relatedJudgments = [];
  const seenByRole = new Map();
  const addUnique = (role, node) => {
    if (!isObject(node?.value)) return;
    const key = String(node.value.id ?? node.target?.id ?? node.id ?? JSON.stringify(node.value));
    if (!seenByRole.has(role)) seenByRole.set(role, new Map());
    const map = seenByRole.get(role);
    if (!map.has(key)) map.set(key, node);
  };

  for (const node of pool) {
    if (!isObject(node)) continue;
    if (node.role === 'asset_declaration') {
      if (!declarationNode && isObject(node.value)) declarationNode = node;
      continue;
    }
    if (node.role === 'judgment' && isObject(node.value)) {
      const id = node.value.id ?? node.target?.id;
      if (!id || seenJudgments.has(id)) continue;
      seenJudgments.add(id);
      if (!ids.length || ids.includes(id)) selectedJudgments.push({ id, node });
      else relatedJudgments.push({ id, node });
      continue;
    }
    if (['boundary', 'misuse', 'condition', 'exception', 'shared_declaration', 'reason', 'example', 'material', 'source'].includes(node.role)) {
      addUnique(node.role, node);
    }
  }

  // Order selectedJudgments by selectedIds when explicit selection order is present
  if (ids.length > 1) {
    const orderMap = new Map(ids.map((id, idx) => [id, idx]));
    selectedJudgments.sort((a, b) => (orderMap.get(a.id) ?? 999999) - (orderMap.get(b.id) ?? 999999));
  }

  const valuesOf = (role, filterFn = () => true) => {
    const map = seenByRole.get(role);
    if (!map) return [];
    const out = [];
    for (const node of map.values()) if (filterFn(node)) out.push(node.value);
    return out;
  };

  const isAssetOwned = node => node.owner?.kind === 'asset' || (!node.owner_judgment_id && node.owner?.kind !== 'judgment');

  return {
    declaration: declarationNode?.value ?? null,
    selectedJudgments,
    relatedJudgments,
    assetBoundaries: valuesOf('boundary', node => isAssetOwned(node) || node.value?.applies_to?.kind === 'asset'),
    assetMisuse: valuesOf('misuse', isAssetOwned),
    assetConditions: valuesOf('condition'),
    assetExceptions: valuesOf('exception', isAssetOwned),
    sharedDeclarations: valuesOf('shared_declaration'),
    reasons: valuesOf('reason'),
    examples: valuesOf('example'),
    materials: valuesOf('material'),
    sources: valuesOf('source'),
    relationships: Array.isArray(content?.relationships) ? content.relationships : [],
  };
}

// Reduce observable read shapes (overview, compact projection, model view, library envelope, bare/no-body rejection) to one.
function normalizeRead(result) {
  if (typeof result.overview === 'string' && result.overview.startsWith('kdna.read.overview/')) {
    return {
      shape: 'overview',
      mode: 'overview',
      status: result.status,
      asset: result.asset,
      request_id: result.request_id,
      overviewData: result,
      diagnostics: result.diagnostics,
      handles: [],
      attested: result.attested,
    };
  }
  if (typeof result.compact === 'string' && result.compact.startsWith('kdna.read.compact/')) {
    return {
      shape: 'compact',
      view: result.view,
      status: result.status,
      asset: result.asset,
      request_id: result.request_id,
      compactData: result,
      diagnostics: result.diagnostics,
      handles: Array.isArray(result.expansion_handles) ? result.expansion_handles : [],
      attested: result.attested,
    };
  }
  if (result.view_contract || result.fingerprint) {
    const fp = result.fingerprint ?? {};
    return { shape: 'model_view', view: result.view, status: result.status, asset: fp.asset, request_id: fp.request_id, content: result.content, diagnostics: result.diagnostics, handles: handleIds(result.content), omitted: fp.omitted, attested: fp.attested };
  }
  if (isObject(result.envelope)) {
    const e = result.envelope;
    return { shape: 'envelope', status: e.status, mode: e.mode, asset: e.asset, request_id: e.request_id, content: e.content, diagnostics: e.diagnostics, budget: e.budget, states: e.states, handles: handleIds(e.content), omissions: e.omissions, attested: e.digests && Object.fromEntries(Object.entries(e.digests).map(([k, v]) => [k, v?.observed ?? v])) };
  }
  return { shape: 'bare', status: result.status, request_id: result.request_id, diagnostics: result.diagnostic ? [result.diagnostic] : result.diagnostics, control: result.control, content: null };
}

function authoredStatement(value) {
  return value?.core_expression?.statement
    ?? value?.formation_rule?.statement
    ?? (value?.result?.value?.kind === 'text' ? value.result.value.value : undefined);
}

function stateBlockLines(label, entry, indent = '  ', wrapOpts = {}) {
  if (!isObject(entry) || entry.state === 'none' || entry.value === null || entry.value === undefined) return [];
  const items = Array.isArray(entry.value) ? entry.value : [entry.value];
  if (!items.length) return [];
  const lines = [`${indent}${label}:`];
  const itemIndent = indent + '    ';
  for (const item of items) {
    if (typeof item === 'string') lines.push(wrap('- ' + item, itemIndent, WIDTH, wrapOpts));
    else if (isObject(item) && typeof item.statement === 'string') lines.push(wrap(`- ${typeof item.effect === 'string' ? '[' + item.effect + '] ' : ''}${item.statement}`, itemIndent, WIDTH, wrapOpts));
    else lines.push(wrap('- ' + JSON.stringify(item), itemIndent, WIDTH, wrapOpts));
  }
  return lines;
}

function listBlockLines(label, items, indent = '  ', wrapOpts = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const lines = [`${indent}${label}:`];
  const itemIndent = indent + '    ';
  for (const item of items) {
    if (typeof item === 'string') lines.push(wrap('- ' + item, itemIndent, WIDTH, wrapOpts));
    else if (isObject(item) && typeof item.statement === 'string') {
      const prefix = typeof item.effect === 'string' ? `[${item.effect}] ` : '';
      lines.push(wrap(`- ${prefix}${item.statement}`, itemIndent, WIDTH, wrapOpts));
    } else lines.push(wrap('- ' + JSON.stringify(item), itemIndent, WIDTH, wrapOpts));
  }
  return lines;
}

function renderSharedDeclarations(sharedList, wrapOpts = {}) {
  if (!Array.isArray(sharedList) || sharedList.length === 0) return [];
  const lines = ['Shared declarations:'];
  for (const sd of sharedList) {
    if (!isObject(sd)) continue;
    const kind = sd.kind ?? 'declaration';
    const tag = typeof sd.name === 'string' && sd.name.trim() ? `${kind}: ${sd.name.trim()}` : kind;
    const values = Array.isArray(sd.value) ? sd.value : (typeof sd.value === 'string' ? [sd.value] : []);
    if (values.length === 0 && typeof sd.statement === 'string') values.push(sd.statement);
    for (const v of values) lines.push(wrap(`- [${tag}] ${v}`, '  ', WIDTH, wrapOpts));
  }
  return lines.length > 1 ? lines : [];
}

function preferEnglishRoles(languages, value) {
  if (Array.isArray(languages) && languages.length > 0) {
    const hasEn = languages.some(l => typeof l === 'string' && /^en\b/i.test(l));
    const hasZh = languages.some(l => typeof l === 'string' && /^zh\b/i.test(l));
    if (hasEn && !hasZh) return true;
    if (hasZh) return false;
  }
  const sample = [authoredStatement(value), value?.focus, value?.scope?.statement].filter(s => typeof s === 'string').join(' ');
  return /[A-Za-z]/.test(sample) && !/[\u4e00-\u9fff]/.test(sample);
}

function indexConditions(list) {
  const map = new Map();
  if (!Array.isArray(list)) return map;
  for (const item of list) {
    if (isObject(item) && typeof item.id === 'string' && item.id) map.set(item.id, item);
  }
  return map;
}

function conditionStatement(cond, fallbackId = null) {
  if (isObject(cond)) {
    if (typeof cond.expression?.statement === 'string' && cond.expression.statement.trim()) return cond.expression.statement.trim();
    if (typeof cond.statement === 'string' && cond.statement.trim()) return cond.statement.trim();
  }
  return fallbackId;
}

const TRAILING_SENTENCE_PUNCT = new Set([...'。！？；，、.!?;,:']);
function stripTrailingPunct(text) {
  const trimmed = String(text ?? '').trim();
  let end = trimmed.length;
  while (end > 0 && TRAILING_SENTENCE_PUNCT.has(trimmed[end - 1])) end -= 1;
  return trimmed.slice(0, end);
}

function exceptionParts(exc, conditionsById, isZh) {
  if (!isObject(exc)) return { stmt: String(exc ?? ''), when: null, effectText: null };
  const rawRefs = [];
  if (exc.when !== undefined && exc.when !== null) rawRefs.push(exc.when);
  if (Array.isArray(exc.condition_refs)) rawRefs.push(...exc.condition_refs);
  const seenCondIds = new Set();
  const condTexts = [];
  for (const ref of rawRefs) {
    const id = typeof ref === 'string' ? ref : ref?.id;
    if (!id || seenCondIds.has(id)) continue;
    seenCondIds.add(id);
    const cond = conditionsById?.get ? conditionsById.get(id) : null;
    const text = conditionStatement(cond, id);
    if (text) condTexts.push(text);
  }
  const stmt = typeof exc.statement === 'string' && exc.statement.trim() ? exc.statement.trim() : null;
  const whenRedundant = Boolean(
    stmt
    && condTexts.length > 0
    && condTexts.every(ct => {
      const core = stripTrailingPunct(ct);
      return core.length > 0 && stmt.includes(core);
    }),
  );
  const when = condTexts.length && !whenRedundant
    ? (isZh ? `触发条件：${condTexts.join('；')}` : `When: ${condTexts.join('; ')}`)
    : null;
  let effectText = null;
  if (isObject(exc.effect)) {
    if (exc.effect.kind === 'replace_limit' && typeof exc.effect.replacement?.statement === 'string') {
      const repCore = stripTrailingPunct(exc.effect.replacement.statement);
      const repRedundant = Boolean(stmt && repCore.length > 0 && stmt.includes(repCore));
      if (!repRedundant) {
        effectText = isZh
          ? `替代限制：${exc.effect.replacement.statement}`
          : `Replacement limit: ${exc.effect.replacement.statement}`;
      }
    } else if (exc.effect.kind === 'waive') {
      const waiveRedundant = Boolean(
        stmt && (stmt.includes('豁免原边界限制') || stmt.includes('豁免原限制') || /\bwaive the stated boundary\b/i.test(stmt)),
      );
      if (!waiveRedundant) {
        effectText = isZh ? '效果：豁免原限制' : 'Effect: waive';
      }
    } else if (exc.effect.kind === 'suspend' || exc.effect.kind === 'exempt') {
      effectText = isZh ? '效果：暂缓/豁免原限制' : `Effect: ${exc.effect.kind}`;
    } else if (typeof exc.effect.statement === 'string') {
      effectText = exc.effect.statement;
    } else if (typeof exc.effect.kind === 'string') {
      effectText = isZh ? `效果：${exc.effect.kind}` : `Effect: ${exc.effect.kind}`;
    }
  }
  return { stmt, when, effectText };
}

function exceptionBlockLines(label, entryOrItems, conditionsById, isZh, indent = '  ', wrapOpts = {}) {
  let items;
  if (Array.isArray(entryOrItems)) {
    items = entryOrItems;
  } else if (isObject(entryOrItems)) {
    if (entryOrItems.state === 'none' || entryOrItems.value === null || entryOrItems.value === undefined) return [];
    items = Array.isArray(entryOrItems.value) ? entryOrItems.value : [entryOrItems.value];
  } else {
    return [];
  }
  if (!items.length) return [];
  const lines = [`${indent}${label}:`];
  const itemIndent = indent + '    ';
  const subIndent = indent + '      ';
  for (const item of items) {
    if (typeof item === 'string') {
      lines.push(wrap('- ' + item, itemIndent, WIDTH, wrapOpts));
    } else if (isObject(item)) {
      const { stmt, when, effectText } = exceptionParts(item, conditionsById, isZh);
      const parts = [stmt, when, effectText].filter(Boolean);
      if (parts.length === 0) {
        lines.push(wrap('- ' + (item.id ?? 'exception'), itemIndent, WIDTH, wrapOpts));
      } else {
        lines.push(wrap('- ' + parts[0], itemIndent, WIDTH, wrapOpts));
        for (let i = 1; i < parts.length; i++) {
          lines.push(wrap(parts[i], subIndent, WIDTH, wrapOpts));
        }
      }
    } else {
      lines.push(wrap('- ' + JSON.stringify(item), itemIndent, WIDTH, wrapOpts));
    }
  }
  return lines;
}

function indexQualifiers(relationships) {
  const byTarget = new Map();
  if (!Array.isArray(relationships)) return byTarget;
  for (const rel of relationships) {
    if (!isObject(rel)) continue;
    const kind = rel.kind?.term ?? rel.kind;
    if (kind !== 'qualify') continue;
    const parts = Array.isArray(rel.participants) ? rel.participants : [];
    const qualifier = parts.find(p => (p?.role?.term ?? p?.role) === 'qualifier')?.judgment_ref;
    const qualified = parts.find(p => (p?.role?.term ?? p?.role) === 'qualified')?.judgment_ref;
    if (!qualifier || !qualified) continue;
    if (!byTarget.has(qualified)) byTarget.set(qualified, []);
    byTarget.get(qualified).push({
      qualifier_id: qualifier,
      statement: typeof rel.statement === 'string' && rel.statement.trim() ? rel.statement.trim() : null,
    });
  }
  return byTarget;
}

function renderJudgmentEntry(headingPrefix, id, value, reasonsByJudgment, reasonsById, examplesByJudgment, languages, conditionsById = new Map(), extra = {}) {
  const wrapOpts = extra?.wrapOpts ?? {};
  const nodeMeta = extra?.nodeMeta ?? null;
  const qualifiersByTarget = extra?.qualifiersByTarget ?? null;
  const focusById = extra?.focusById ?? null;
  const out = ['', `${headingPrefix} ${id}${value.focus ? ' - ' + value.focus : ''}`];
  const useEnglishRoles = preferEnglishRoles(languages, value);
  const statement = authoredStatement(value);
  if (statement) out.push(wrap(statement, '  ', WIDTH, wrapOpts));
  if (value.form === 'rule') {
    out.push(wrap(`Form: ${useEnglishRoles ? 'rule (result-forming rule)' : 'rule（结果形成规则）'}`, '  ', WIDTH, wrapOpts));
    if (isObject(value.formation_rule)) {
      if (typeof value.formation_rule.statement === 'string' && value.formation_rule.statement.trim()) {
        out.push(wrap('Formation rule: ' + value.formation_rule.statement.trim(), '  ', WIDTH, wrapOpts));
      }
      const ruleConds = (Array.isArray(value.formation_rule.condition_refs) ? value.formation_rule.condition_refs : [])
        .map(ref => {
          const cid = typeof ref === 'string' ? ref : ref?.id;
          return conditionStatement(cid ? conditionsById.get(cid) : null, cid ?? null);
        })
        .filter(Boolean);
      if (ruleConds.length) {
        out.push('  Rule conditions:');
        for (const c of ruleConds) out.push(wrap('- ' + c, '      ', WIDTH, wrapOpts));
      }
    }
  }
  if (value.answer_kind === 'other' && isObject(value.answer_other)) {
    const ao = value.answer_other;
    const name = typeof ao.name === 'string' && ao.name.trim() ? ao.name.trim() : (useEnglishRoles ? 'Undecided' : '待定');
    const def = typeof ao.definition === 'string' && ao.definition.trim() ? ao.definition.trim() : '';
    const excl = typeof ao.exclusion_reason === 'string' && ao.exclusion_reason.trim() ? ao.exclusion_reason.trim() : '';
    const line = useEnglishRoles
      ? `Answer kind: other [open/undecided] - ${name}${def ? ': ' + def : ''}${excl ? ' (exclusion: ' + excl + ')' : ''}`
      : `Answer kind: other（开放/待定）— ${name}${def ? '：' + def : ''}${excl ? '（说明：' + excl + '）' : ''}`;
    out.push(wrap(line, '  ', WIDTH, wrapOpts));
  }
  if (value.scope?.statement) out.push(wrap('Scope: ' + value.scope.statement, '  ', WIDTH, wrapOpts));

  // Method + components
  const methodTerm = value.method?.method?.term;
  const components = Array.isArray(value.method?.components) ? value.method.components : [];
  if (methodTerm || components.length) {
    out.push(`  Method (${methodTerm ?? 'unspecified'}):`);
    for (const comp of components) {
      if (!isObject(comp) || typeof comp.statement !== 'string') continue;
      const rawRole = comp.role ?? 'component';
      const mTerm = comp.method?.term ?? methodTerm;
      const roleLabel = useEnglishRoles
        ? (englishAliasFor(mTerm, rawRole) ?? rawRole)
        : (chineseLabelFor(mTerm, rawRole) ?? rawRole);
      out.push(wrap(`- [${roleLabel}] ${comp.statement}`, '      ', WIDTH, wrapOpts));
    }
  }

  // Reasons (from reason_refs or judgment_ref match)
  const matchedReasons = [];
  const seenReasonIds = new Set();
  if (Array.isArray(value.reason_refs)) {
    for (const ref of value.reason_refs) {
      const r = reasonsById.get(ref);
      if (r && !seenReasonIds.has(r.id)) { seenReasonIds.add(r.id); matchedReasons.push(r); }
    }
  }
  for (const r of (reasonsByJudgment.get(id) ?? [])) {
    const key = r.id ?? r.statement;
    if (!seenReasonIds.has(key)) { seenReasonIds.add(key); matchedReasons.push(r); }
  }
  if (matchedReasons.length) {
    out.push('  Reasons:');
    for (const r of matchedReasons) {
      if (typeof r.statement === 'string') out.push(wrap(`- ${r.statement}`, '      ', WIDTH, wrapOpts));
    }
  }

  out.push(...stateBlockLines('Boundaries', value.boundaries, '  ', wrapOpts));
  out.push(...exceptionBlockLines('Exceptions', value.exceptions, conditionsById, !useEnglishRoles, '  ', wrapOpts));
  out.push(...stateBlockLines('Misuse', value.misuse, '  ', wrapOpts));

  // Explicit disclosure notice when an older model-view reduced a closure judgment and omitted boundaries/exceptions.
  const isReduced = nodeMeta?.state === 'reduced' || nodeMeta?.body_delivery === 'deferred';
  const markers = isObject(value.markers) ? value.markers : null;
  if (isReduced || markers) {
    const missingBoundaries = value.boundaries === undefined && markers?.boundaries && markers.boundaries !== 'none';
    const missingExceptions = value.exceptions === undefined && markers?.exceptions && markers.exceptions !== 'none';
    const cacheStable = extra?.cacheStable === true;
    const targetHint = nodeMeta?.expand_target || (cacheStable && id ? `judgment:${id}` : null);
    const handleHint = (!cacheStable && nodeMeta?.handle_id)
      ? ` or expand handle ${nodeMeta.handle_id}`
      : (targetHint ? ` or --expand-target ${targetHint}` : '');
    if (missingBoundaries || missingExceptions) {
      const omittedList = [
        missingBoundaries ? `boundaries=${markers.boundaries}` : null,
        missingExceptions ? `exceptions=${markers.exceptions}` : null,
      ].filter(Boolean).join(', ');
      out.push(wrap(`[Note: closure boundaries/exceptions reduced (${omittedList}); use --view raw${handleHint}]`, '  ', WIDTH, wrapOpts));
    } else if (isReduced && value.boundaries === undefined && value.exceptions === undefined && value.misuse === undefined) {
      out.push(wrap(`[Note: closure boundaries/exceptions reduced; use --view raw${handleHint}]`, '  ', WIDTH, wrapOpts));
    }
  }

  // Inline `Qualified by:` links from relationships
  const qualifiers = qualifiersByTarget?.get ? (qualifiersByTarget.get(id) ?? []) : [];
  if (qualifiers.length) {
    for (const q of qualifiers) {
      const qFocus = focusById?.get ? focusById.get(q.qualifier_id) : null;
      const focusPart = qFocus ? ` (${qFocus})` : '';
      const stmtPart = q.statement ? ` — ${q.statement}` : '';
      out.push(wrap(`Qualified by: ${q.qualifier_id}${focusPart}${stmtPart}`, '  ', WIDTH, wrapOpts));
    }
  }

  // Examples adopting this judgment
  const exList = examplesByJudgment.get(id) ?? [];
  if (exList.length) {
    out.push('  Examples:');
    for (const ex of exList) {
      const firstRes = Array.isArray(ex.results) ? ex.results[0] : null;
      const resText = firstRes?.statement ?? (firstRes?.value?.kind === 'text' ? firstRes.value.value : null);
      const resultText = resText ? ` => ${resText}` : '';
      const summary = [ex.title && `[${ex.title}]`, ex.context, ex.application && `-> ${ex.application}${resultText}`].filter(Boolean).join(' ');
      if (summary) out.push(wrap('- ' + summary, '      ', WIDTH, wrapOpts));
    }
  }
  return out;
}

function renderRelationshipsBlock(relationships, wrapOpts = {}) {
  if (!Array.isArray(relationships) || relationships.length === 0) return [];
  const lines = ['', `Relationships (${relationships.length}):`];
  for (const rel of relationships) {
    if (!isObject(rel)) continue;
    const kind = rel.kind?.term ?? rel.kind ?? 'relation';
    const parts = Array.isArray(rel.participants)
      ? rel.participants.map(p => `${p?.role?.term ? p.role.term + ':' : ''}${p?.judgment_ref ?? '?'}`).join(' -> ')
      : (rel.id ?? '');
    const stmt = typeof rel.statement === 'string' && rel.statement.trim() ? ` — ${rel.statement}` : '';
    lines.push(wrap(`- [${kind}] ${parts}${stmt}`, '  ', WIDTH, wrapOpts));
  }
  return lines;
}

function indexReasonsAndExamples(reasons, examples) {
  const reasonsById = new Map();
  const reasonsByJudgment = new Map();
  for (const r of (reasons ?? [])) {
    if (!isObject(r)) continue;
    if (r.id) reasonsById.set(r.id, r);
    if (r.judgment_ref) {
      if (!reasonsByJudgment.has(r.judgment_ref)) reasonsByJudgment.set(r.judgment_ref, []);
      reasonsByJudgment.get(r.judgment_ref).push(r);
    }
  }
  const examplesByJudgment = new Map();
  for (const ex of (examples ?? [])) {
    if (!isObject(ex)) continue;
    const adopted = Array.isArray(ex.adopted_judgments) ? ex.adopted_judgments : [];
    for (const a of adopted) {
      const jid = a?.judgment_id;
      if (jid) {
        if (!examplesByJudgment.has(jid)) examplesByJudgment.set(jid, []);
        examplesByJudgment.get(jid).push(ex);
      }
    }
  }
  return { reasonsById, reasonsByJudgment, examplesByJudgment };
}

function formatCatalogEntrySuffix(entry, routingSummary) {
  const parts = [];
  if (typeof entry?.when === 'string' && entry.when.trim()) parts.push(`[when: ${entry.when.trim()}]`);
  const tags = [];
  if (entry?.has_conflict === true) tags.push('[conflict]');
  if (entry?.has_qualify === true) tags.push('[qualify]');
  if (entry?.has_exception === true) tags.push('[exception]');
  if (entry?.has_calibration === true) tags.push('[calibration]');
  if (entry?.has_boundary === true && routingSummary?.all_have_boundary !== true) tags.push('[boundary]');
  if (tags.length) parts.push(tags.join(' '));
  return parts.length ? '  ' + parts.join(' ') : '';
}

function renderCatalogEntries(catalog, sections, wrapOpts = {}, routingSummary = null) {
  const out = [`Catalog (${pluralJudgments(catalog.length)})`];
  if (isObject(routingSummary)) {
    const summaryParts = [];
    if (routingSummary.all_have_boundary === true) summaryParts.push('all judgments declare boundaries');
    if (isObject(routingSummary.counts)) {
      const c = routingSummary.counts;
      const countBits = ['conflict', 'qualify', 'exception', 'calibration', 'boundary']
        .filter(k => Number.isInteger(c[k]) && c[k] > 0 && !(k === 'boundary' && routingSummary.all_have_boundary === true))
        .map(k => `${k}=${c[k]}`);
      if (countBits.length) summaryParts.push(countBits.join(', '));
    }
    if (summaryParts.length) out.push(`  Routing: ${summaryParts.join('; ')}`);
  }
  const formatLine = (indent, entry) => `${indent}- ${entry?.judgment_id ?? '?'}  ${entry?.focus ?? ''}${formatCatalogEntrySuffix(entry, routingSummary)}`.trimEnd();
  if (Array.isArray(sections) && sections.length > 0) {
    const byId = new Map(catalog.map(e => [e?.judgment_id, e]));
    const shown = new Set();
    for (const sec of sections) {
      const members = (sec.judgment_ids ?? []).map(id => byId.get(id)).filter(Boolean);
      if (!members.length) continue;
      const head = `  [${sec.number || sec.id}] ${sec.title}${sec.range ? ` (${sec.range})` : ''}`;
      out.push(wrap(head, '', WIDTH, wrapOpts));
      for (const entry of members) {
        shown.add(entry.judgment_id);
        out.push(formatLine('    ', entry));
      }
    }
    const remaining = catalog.filter(e => !shown.has(e?.judgment_id));
    if (remaining.length) {
      out.push('  [Other]');
      for (const entry of remaining) out.push(formatLine('    ', entry));
    }
    return out;
  }
  for (const entry of catalog) out.push(formatLine('  ', entry));
  return out;
}

function renderDeferredSummaryBlock(deferredSummary, deferredCounts, wrapOpts = {}, renderOpts = {}) {
  const out = [];
  const cacheStable = renderOpts?.cacheStable === true;
  if (isObject(deferredSummary)) {
    const rawItems = Array.isArray(deferredSummary.items)
      ? deferredSummary.items
      : (Array.isArray(deferredSummary.examples) ? deferredSummary.examples : []);
    const countsByKind = isObject(deferredSummary.counts_by_kind)
      ? deferredSummary.counts_by_kind
      : (isObject(deferredSummary.counts) ? deferredSummary.counts : null);
    const exampleItems = rawItems.filter(i => !i?.kind || i.kind === 'example');
    const exampleCount = countsByKind?.example
      ?? deferredSummary.example_count
      ?? exampleItems.length
      ?? 0;
    const totalCount = deferredSummary.total ?? deferredSummary.total_deferred ?? rawItems.length ?? exampleCount;
    const formatItem = item => {
      const label = item?.display_name && item.display_name !== item.id
        ? `${item.id} (${item.display_name})`
        : (item?.id ?? '?');
      if (cacheStable || (!item?.handle_id && item?.expand_target)) {
        const target = typeof item?.expand_target === 'string' && item.expand_target
          ? item.expand_target
          : (item?.kind && item?.id ? `${item.kind}:${item.id}` : null);
        return target ? `${label} [target: ${target}]` : label;
      }
      return item?.handle_id ? `${label} [${item.handle_id}]` : label;
    };
    if (exampleCount > 0) {
      const preview = exampleItems.slice(0, 6).map(formatItem);
      const remaining = Math.max(exampleCount, exampleItems.length) - preview.length;
      const more = remaining > 0 ? `, +${remaining} more` : (deferredSummary.truncated ? ', ...' : '');
      const otherCount = Math.max(0, totalCount - exampleCount);
      const otherNote = otherCount > 0 ? ` (+${otherCount} other deferred item${otherCount === 1 ? '' : 's'})` : '';
      out.push('');
      out.push(wrap(
        `Deferred examples (${exampleCount})${preview.length ? ': ' + preview.join(', ') + more : ''}${otherNote}`,
        '',
        WIDTH,
        wrapOpts,
      ));
      out.push(wrap('Use --session with expand mode (or --view raw for handles) to fetch deferred examples.', '  ', WIDTH, wrapOpts));
      return out;
    }
    if (totalCount > 0) {
      const preview = rawItems.slice(0, 6).map(formatItem);
      const remaining = Math.max(totalCount, rawItems.length) - preview.length;
      const more = remaining > 0 ? `, +${remaining} more` : (deferredSummary.truncated ? ', ...' : '');
      out.push('');
      out.push(wrap(
        `Deferred items (${totalCount})${preview.length ? ': ' + preview.join(', ') + more : ''}`,
        '',
        WIDTH,
        wrapOpts,
      ));
      out.push(wrap('Use --session with expand mode (or --view raw for handles) to fetch deferred content.', '  ', WIDTH, wrapOpts));
      return out;
    }
  }
  if (isObject(deferredCounts)) {
    const exCount = deferredCounts.examples ?? deferredCounts.example ?? 0;
    const revCount = deferredCounts.revisions ?? deferredCounts.revision ?? 0;
    const totalCount = deferredCounts.total ?? (exCount + revCount);
    if (exCount > 0) {
      const otherNote = revCount > 0 ? ` (+${revCount} revision${revCount === 1 ? '' : 's'})` : '';
      out.push('');
      out.push(`Deferred examples (${exCount})${otherNote}: use --session with expand mode (or --view raw for handles) to inspect.`);
    } else if (totalCount > 0) {
      out.push('');
      out.push(`Deferred items (${totalCount}): use --session with expand mode (or --view raw for handles) to inspect.`);
    }
  }
  return out;
}

function renderMultiCatalog(result, options = {}) {
  const wrapOpts = options?.noWrap ? { noWrap: true } : {};
  const cacheStable = options?.cacheStable === true;
  const assets = Array.isArray(result.assets) ? result.assets : [];
  const out = [`Read: ${result.status ?? 'ready'} (multi-asset catalog, ${assets.length} asset${assets.length === 1 ? '' : 's'})`];
  out.push(wrap(REALITY_PRECEDENCE_HEADER, '', WIDTH, wrapOpts));
  const multiGate = result.routing_summary?.routing_guidance?.multi_asset_safety_gate;
  if (typeof multiGate === 'string' && multiGate) {
    out.push(wrap('Multi-asset routing gate: ' + multiGate, '', WIDTH, wrapOpts));
  }
  for (let i = 0; i < assets.length; i++) {
    const item = assets[i];
    out.push('');
    if (item.status !== 'catalog_only' && item.status !== 'ready') {
      out.push(`[${i + 1}] ${item.file ?? '?'}: ${item.status ?? 'rejected'}${item.code ? ' ' + item.code : ''}`);
      continue;
    }
    const label = assetLine(item.asset, { judgmentCount: Array.isArray(item.catalog) ? item.catalog.length : undefined });
    out.push(`[${i + 1}] ${label ?? item.file ?? '?'}`);
    if (item.file) out.push(`  File: ${item.file}`);
    if (typeof item.artifact_digest === 'string' && item.artifact_digest) {
      out.push(`  Artifact digest: ${item.artifact_digest}`);
    }
    if (typeof item.highest_question === 'string' && item.highest_question) {
      out.push(wrap('Highest question: ' + item.highest_question, '  ', WIDTH, wrapOpts));
    }
    if (Array.isArray(item.catalog)) {
      out.push(...renderCatalogEntries(item.catalog, item.sections ?? [], wrapOpts, item.catalog_routing_summary ?? null).map(l => '  ' + l));
    }
    out.push(...renderDeferredSummaryBlock(item.deferred_summary, item.deferred_counts, wrapOpts, { cacheStable }));
  }
  if (typeof result.catalog_digest === 'string' && result.catalog_digest) {
    out.push('', 'Catalog digest: ' + result.catalog_digest);
  }
  return out.join('\n') + '\n';
}

function renderTruncationDiagnosticLine(diag, wrapOpts = {}) {
  if (!isObject(diag)) return [];
  const tiers = Array.isArray(diag.tiers_applied) && diag.tiers_applied.length ? ` [${diag.tiers_applied.join(', ')}]` : '';
  const floorNote = diag.safety_floor_preserved ? '; Tier-0 safety floor preserved' : '';
  return [
    wrap(
      `Truncation: degraded (${diag.policy ?? diag.code ?? 'degraded'}, ${diag.actual_bytes ?? '?'}/${diag.untruncated_bytes ?? '?'} bytes, limit ${diag.budget_bytes ?? '?'}${floorNote})${tiers}`,
      '',
      WIDTH,
      wrapOpts,
    ),
  ];
}

function renderOverview(result, options = {}) {
  const wrapOpts = options?.noWrap ? { noWrap: true } : {};
  const out = [`Read: ${result.status ?? 'ready'} (overview)`];
  const counts = isObject(result.counts) ? result.counts : {};
  const label = assetLine(result.asset, { judgmentCount: counts.judgments ?? (Array.isArray(result.catalog) ? result.catalog.length : undefined) });
  if (label) out.push('Asset: ' + label);
  if (options?.includeRealityHeader !== false) out.push(wrap(REALITY_PRECEDENCE_HEADER, '', WIDTH, wrapOpts));
  if (isObject(result.trust)) {
    const parts = Object.entries(result.trust).map(([k, v]) => `${k}=${v}`);
    if (parts.length) out.push(wrap('Trust: ' + parts.join(', '), '', WIDTH, wrapOpts));
  }
  if (result.asset?.creator?.name) out.push('Creator: ' + result.asset.creator.name);
  if (result.asset?.license?.identifier) out.push('License: ' + result.asset.license.identifier);
  if (typeof result.highest_question === 'string' && result.highest_question) {
    out.push(wrap('Highest question: ' + result.highest_question, '', WIDTH, wrapOpts));
  }
  if (typeof result.asset?.scope === 'string' && result.asset.scope) {
    out.push(wrap('Asset scope: ' + result.asset.scope, '', WIDTH, wrapOpts));
  }
  if (typeof result.asset?.summary === 'string' && result.asset.summary) {
    out.push(wrap('Summary: ' + result.asset.summary, '', WIDTH, wrapOpts));
  }
  if (Array.isArray(result.worldview) && result.worldview.length) {
    out.push('', 'Worldview:');
    for (const w of result.worldview) out.push(wrap('- ' + w, '  ', WIDTH, wrapOpts));
  }
  if (Array.isArray(result.value_order) && result.value_order.length) {
    out.push('', 'Value order:');
    result.value_order.forEach((v, i) => out.push(wrap(`${i + 1}. ${v}`, '  ', WIDTH, wrapOpts)));
  }
  if (Array.isArray(result.boundaries) && result.boundaries.length) {
    out.push('', ...listBlockLines('Asset boundaries', result.boundaries, '', wrapOpts));
  }
  if (Array.isArray(result.misuse) && result.misuse.length) {
    out.push('', ...listBlockLines('Asset anti-misuse', result.misuse, '', wrapOpts));
  }
  if (Array.isArray(result.conflicts) && result.conflicts.length) {
    out.push('', `Conflicts (${result.conflicts.length}):`);
    for (const c of result.conflicts) {
      const pair = Array.isArray(c.participants) ? c.participants.join(' <-> ') : '';
      const line = `- ${c.id ?? 'conflict'}${pair ? ` [${pair}]` : ''}${c.statement ? ': ' + c.statement : ''}`;
      out.push(wrap(line, '  ', WIDTH, wrapOpts));
    }
  }
  if (Array.isArray(result.catalog)) {
    out.push('', ...renderCatalogEntries(result.catalog, result.sections ?? [], wrapOpts, result.catalog_routing_summary ?? null));
  }
  if (Array.isArray(result.revisions) && result.revisions.length) {
    out.push('', `Revisions (${result.revisions.length}):`);
    for (const r of result.revisions) {
      const meta = [r.version, r.at].filter(Boolean).join(' · ');
      out.push(wrap(`- ${r.id ?? '?'}${meta ? ` (${meta})` : ''}${r.summary ? ': ' + r.summary : ''}`, '  ', WIDTH, wrapOpts));
    }
  }
  if (Array.isArray(result.shared_declarations) && result.shared_declarations.length) {
    out.push('', `Shared declarations (${result.shared_declarations.length}):`);
    for (const sd of result.shared_declarations) {
      out.push(wrap(`- ${sd.id ?? '?'} [${sd.kind ?? '?'}]${sd.name ? ' ' + sd.name : ''}`, '  ', WIDTH, wrapOpts));
    }
  }
  if (Array.isArray(result.sources) && result.sources.length) {
    out.push('', `Sources (${result.sources.length}):`);
    for (const s of result.sources) {
      out.push(wrap(`- ${s.id ?? '?'}${s.name ? ': ' + s.name : ''}${s.uri ? ` (${s.uri})` : ''}`, '  ', WIDTH, wrapOpts));
    }
  }
  if (Array.isArray(result.examples) && result.examples.length) {
    out.push('', `Examples (${result.examples.length}):`);
    for (const ex of result.examples.slice(0, 12)) {
      const adopted = Array.isArray(ex.adopted_judgment_ids) && ex.adopted_judgment_ids.length
        ? ` -> [${ex.adopted_judgment_ids.join(', ')}]`
        : '';
      out.push(wrap(`- ${ex.id}${ex.display_name && ex.display_name !== ex.id ? ` (${ex.display_name})` : ''}${adopted}`, '  ', WIDTH, wrapOpts));
    }
    if (result.examples.length > 12) out.push(`  ... +${result.examples.length - 12} more`);
  }
  if (Object.keys(counts).length) {
    out.push('', `Counts: judgments=${counts.judgments ?? 0}, sections=${counts.sections ?? 0}, revisions=${counts.revisions ?? 0}, shared_declarations=${counts.shared_declarations ?? 0}, sources=${counts.sources ?? 0}, examples=${counts.examples ?? 0}, conflicts=${counts.conflicts ?? 0}`);
  }
  if (result.truncation_diagnostic) out.push('', ...renderTruncationDiagnosticLine(result.truncation_diagnostic, wrapOpts));
  if (result.attested) out.push('Attested: ' + Object.entries(result.attested).map(([k, v]) => `${k} ${shortDigest(v)}`).join('  '));
  if (!options?.cacheStable && result.request_id) out.push('Request: ' + result.request_id);
  return out.join('\n') + '\n';
}

function renderMultiOverview(result, options = {}) {
  const wrapOpts = options?.noWrap ? { noWrap: true } : {};
  const assets = Array.isArray(result.assets) ? result.assets : [];
  const out = [`Read: ${result.status ?? 'ready'} (multi-asset overview, ${assets.length} asset${assets.length === 1 ? '' : 's'})`];
  out.push(wrap(REALITY_PRECEDENCE_HEADER, '', WIDTH, wrapOpts));
  for (let i = 0; i < assets.length; i++) {
    const item = assets[i];
    out.push('');
    if (item.overview) {
      out.push(`[${i + 1}] ${item.file ?? item.asset?.asset_id ?? '?'}`);
      if (typeof item.artifact_digest === 'string' && item.artifact_digest) {
        out.push(`  Artifact digest: ${item.artifact_digest}`);
      }
      out.push(renderOverview(item, { ...options, includeRealityHeader: false }).trimEnd().split('\n').map(l => '  ' + l).join('\n'));
    } else {
      out.push(`[${i + 1}] ${item.file ?? '?'}: ${item.status ?? 'rejected'}${item.code ? ' ' + item.code : ''}`);
    }
  }
  return out.join('\n') + '\n';
}

function renderMultiSelection(result, options = {}) {
  const wrapOpts = options?.noWrap ? { noWrap: true } : {};
  const cacheStable = options?.cacheStable === true;
  const assets = Array.isArray(result.assets) ? result.assets : [];
  const out = [`Read: ${result.status ?? 'ready'} (multi-asset selection, ${assets.length} asset${assets.length === 1 ? '' : 's'})`];
  out.push(wrap(REALITY_PRECEDENCE_HEADER, '', WIDTH, wrapOpts));
  if (typeof result.catalog_digest === 'string' && result.catalog_digest) {
    out.push('Catalog digest: ' + result.catalog_digest);
  }
  for (let i = 0; i < assets.length; i++) {
    const item = assets[i];
    out.push('');
    const itemStatus = item?.status ?? 'ready';
    if (itemStatus !== 'ready' && itemStatus !== 'catalog_only') {
      out.push(`[${i + 1}] ${item?.file ?? item?.asset_id ?? '?'}: ${itemStatus}${item?.code ? ' ' + item.code : ''}`);
      if (typeof item?.message === 'string' && item.message) {
        out.push(wrap(item.message, '  ', WIDTH, wrapOpts));
      }
      continue;
    }
    const headerId = item.asset?.asset_id ?? item.asset_id ?? item.file ?? '?';
    const headerVer = item.asset?.asset_version ?? item.asset_version ?? '';
    const headerLabel = headerVer ? `${headerId}@${headerVer}` : headerId;
    out.push(`[${i + 1}] ${headerLabel}${item.file ? ` (${item.file})` : ''}`);
    const digest = item.artifact_digest ?? item.attested?.A;
    if (typeof digest === 'string' && digest) out.push(`  Artifact digest: ${digest}`);
    if (typeof item.trust_badge === 'string' && item.trust_badge) out.push(`  Trust: ${item.trust_badge}`);
    const subCompact = item.compact
      ? item
      : {
          compact: 'kdna.read.compact/1.2.0',
          status: itemStatus,
          asset: item.asset ?? { asset_id: item.asset_id, asset_version: item.asset_version },
          ...item,
        };
    out.push(
      renderRead(subCompact, { ...options, includeRealityHeader: false, cacheStable: true })
        .trimEnd()
        .split('\n')
        .map(l => '  ' + l)
        .join('\n'),
    );
  }
  if (result.truncation_diagnostic) out.push('', ...renderTruncationDiagnosticLine(result.truncation_diagnostic, wrapOpts));
  if (!cacheStable && result.request_id) out.push('Request: ' + result.request_id);
  return out.join('\n') + '\n';
}

function renderRead(result, options = {}) {
  if (!isObject(result)) return fallback('read: unexpected result', result);
  if (result.multi_asset === 'kdna.read.multi-catalog/1') return renderMultiCatalog(result, options);
  if (result.multi_asset === 'kdna.read.multi-overview/1') return renderMultiOverview(result, options);
  if (result.multi_asset === 'kdna.read.multi-selection/1') return renderMultiSelection(result, options);
  const wrapOpts = options?.noWrap ? { noWrap: true } : {};
  const cacheStable = options?.cacheStable === true;
  const ctx = isObject(options?.context) ? options.context : {};
  const n = normalizeRead(result);
  if (n.shape === 'overview') return renderOverview(n.overviewData, options);
  const out = [`Read: ${n.status ?? 'unknown'}${n.mode ? ' (' + n.mode + ')' : ''}${n.view ? ' [view ' + n.view + ']' : ''}`];

  const compactData = n.shape === 'compact' ? n.compactData : null;
  const content = n.shape === 'compact' ? null : (isObject(n.content) ? n.content : null);
  const overview = isObject(content?.catalog_overview) ? content.catalog_overview : null;
  const closure = content ? collectClosure(content) : null;
  const catalogList = compactData?.catalog ?? content?.catalog ?? null;

  const displayName = compactData?.asset?.display_name
    ?? compactData?.asset?.title
    ?? overview?.display_name
    ?? overview?.title
    ?? content?.asset?.display_name
    ?? content?.asset?.title
    ?? closure?.declaration?.title
    ?? n.asset?.display_name
    ?? n.asset?.title
    ?? ctx.displayName
    ?? ctx.title
    ?? null;
  const enrichedAsset = isObject(n.asset)
    ? { ...n.asset, ...(displayName && !n.asset.display_name && !n.asset.title ? { display_name: displayName } : {}) }
    : n.asset;
  const isCatalogView = Boolean(
    Array.isArray(catalogList)
    && (n.status === 'catalog_only' || (n.shape === 'compact' ? !(compactData?.judgments?.length) : (selectedIds(content).length === 0 && !(closure?.selectedJudgments?.length)))),
  );
  const asset = assetLine(enrichedAsset, { judgmentCount: isCatalogView && Array.isArray(catalogList) ? catalogList.length : undefined });
  if (asset) out.push('Asset: ' + asset);
  const code = codeOf(result);
  const failed = !['ready', 'catalog_only', 'accepted', 'complete'].includes(n.status);
  if (options?.includeRealityHeader !== false && !failed && !code) {
    out.push(wrap(REALITY_PRECEDENCE_HEADER, '', WIDTH, wrapOpts));
  }
  const readNextStep = failed
    ? (typeof result?.next === 'string' ? result.next : nextStep(code, 'read', result?.diagnostic))
    : null;
  if (failed || code) {
    out.push('Code: ' + (code ?? '(none given)'));
    if (typeof result.message === 'string') out.push(wrap(result.message, '  ', WIDTH, wrapOpts));
    else if (typeof result.reason === 'string' && result.reason !== code) out.push(wrap(result.reason, '  ', WIDTH, wrapOpts));
    if (isObject(result.diagnostic)) {
      const d = result.diagnostic;
      const parts = [
        typeof d.flag === 'string' ? `flag: ${d.flag}` : null,
        Array.isArray(d.flags) && d.flags.length ? `flags: ${d.flags.join(', ')}` : null,
        d.value !== undefined ? `value: ${JSON.stringify(d.value)}` : null,
        typeof d.field === 'string' && d.field ? `field: ${d.field}` : null,
        typeof d.reason === 'string' && d.reason ? `reason: ${d.reason}` : null,
      ].filter(Boolean);
      if (parts.length) out.push(wrap('Detail: ' + parts.join(', '), '  ', WIDTH, wrapOpts));
      if (typeof d.hint === 'string' && d.hint.trim() && d.hint.trim() !== readNextStep) {
        out.push(wrap('Hint: ' + d.hint, '  ', WIDTH, wrapOpts));
      }
    }
    if (Array.isArray(result.unknown_judgment_ids) && result.unknown_judgment_ids.length) {
      out.push(wrap('Unknown judgment IDs: ' + result.unknown_judgment_ids.join(', '), '  ', WIDTH, wrapOpts));
    }
    if (Array.isArray(result.catalog_judgment_ids) && result.catalog_judgment_ids.length) {
      out.push(wrap('Catalog judgment IDs: ' + result.catalog_judgment_ids.join(', '), '  ', WIDTH, wrapOpts));
    }
    if (Array.isArray(result.available_sections) && result.available_sections.length) {
      out.push(wrap('Available sections: ' + result.available_sections.map(s => `${s.id} (${s.title})`).join(', '), '  ', WIDTH, wrapOpts));
    }
  }
  if (n.budget || isObject(result.budget)) {
    const b = n.budget ?? result.budget;
    const num = v => (typeof v === 'string' && /^[0-9]+$/.test(v) ? String(BigInt(v)) : String(v ?? '?'));
    const floorPart = b.floor_bytes !== undefined ? `, safety floor ${num(b.floor_bytes)} bytes` : '';
    out.push(`Budget: required ${num(b.required_bytes)} bytes${floorPart}, limit ${num(b.limit_bytes)} bytes`);
  }

  const sections = extractReadingSections(
    compactData?.sections
    ?? overview?.sections
    ?? content?.sections
    ?? closure?.declaration?.extensions
    ?? ctx.sections,
  );
  const sectionByJudgment = new Map();
  for (const sec of sections) {
    for (const jid of sec.judgment_ids) sectionByJudgment.set(jid, sec);
  }
  const resolvedHighestQuestion = compactData?.highest_question
    ?? compactData?.declarations?.highest_question?.value
    ?? (typeof compactData?.declarations?.highest_question === 'string' ? compactData.declarations.highest_question : null)
    ?? overview?.highest_question
    ?? content?.highest_question
    ?? closure?.declaration?.declarations?.highest_question?.value
    ?? ctx.highestQuestion
    ?? null;

  let deliveredExampleIds = new Set();

  if (n.shape === 'compact') {
    const c = compactData;
    if (Array.isArray(c.catalog)) {
      if (typeof resolvedHighestQuestion === 'string' && resolvedHighestQuestion) {
        out.push(wrap('Highest question: ' + resolvedHighestQuestion, '', WIDTH, wrapOpts));
      }
      out.push(...renderCatalogEntries(c.catalog, sections, wrapOpts, c.catalog_routing_summary ?? null));
    }
    const judgments = Array.isArray(c.judgments) ? c.judgments : [];
    const related = Array.isArray(c.related_judgments) ? c.related_judgments : [];
    if (judgments.length) {
      if (c.asset?.title) out.push('Title: ' + c.asset.title);
      if (c.asset?.scope) out.push(wrap('Asset scope: ' + c.asset.scope, '', WIDTH, wrapOpts));
      if (typeof resolvedHighestQuestion === 'string' && resolvedHighestQuestion) out.push(wrap('Highest question: ' + resolvedHighestQuestion, '', WIDTH, wrapOpts));
      const compactLangs = c.asset?.languages;
      const conditionsById = indexConditions(c.declarations?.conditions);
      const assetUseEnglish = preferEnglishRoles(compactLangs, judgments[0]?.body);
      out.push(...renderSharedDeclarations(c.declarations?.shared_declarations, wrapOpts));
      out.push(...stateBlockLines('Asset boundaries', c.declarations?.boundaries, '', wrapOpts));
      out.push(...exceptionBlockLines('Asset exceptions', c.declarations?.exceptions, conditionsById, !assetUseEnglish, '', wrapOpts));
      out.push(...stateBlockLines('Asset anti-misuse', c.declarations?.misuse, '', wrapOpts));
      out.push('Selected: ' + judgments.map(j => j.id).join(', '));
      const { reasonsById, reasonsByJudgment, examplesByJudgment } = indexReasonsAndExamples(c.reasons, c.examples);
      deliveredExampleIds = new Set((c.examples ?? []).map(e => e?.id).filter(Boolean));
      const qualifiersByTarget = indexQualifiers(c.relationships);
      const focusById = new Map([...judgments, ...related].map(j => [j.id, j.focus ?? j.body?.focus ?? null]));
      let lastSecId = null;
      for (const j of judgments) {
        const sec = sectionByJudgment.get(j.id);
        if (sec && sec.id !== lastSecId) {
          out.push('', `Section [${sec.number || sec.id}] ${sec.title}${sec.range ? ` (${sec.range})` : ''}`);
          lastSecId = sec.id;
        }
        if (isObject(j?.body)) {
          out.push(...renderJudgmentEntry('Judgment', j.id, j.body, reasonsByJudgment, reasonsById, examplesByJudgment, compactLangs, conditionsById, {
            nodeMeta: { state: j.state, handle_id: cacheStable ? undefined : j.handle_id, expand_target: j.expand_target },
            qualifiersByTarget,
            focusById,
            wrapOpts,
            cacheStable,
          }));
        }
      }
      for (const j of related) {
        if (isObject(j?.body)) {
          out.push(...renderJudgmentEntry('Related judgment (closure)', j.id, j.body, reasonsByJudgment, reasonsById, examplesByJudgment, compactLangs, conditionsById, {
            nodeMeta: { state: j.state, handle_id: cacheStable ? undefined : j.handle_id, expand_target: j.expand_target },
            qualifiersByTarget,
            focusById,
            wrapOpts,
            cacheStable,
          }));
        }
      }
      out.push(...renderRelationshipsBlock(c.relationships, wrapOpts));
      const folded = Array.isArray(c.folded_transitive_judgments) ? c.folded_transitive_judgments : [];
      if (folded.length > 0) {
        const header = assetUseEnglish
          ? `Folded transitive judgments (${folded.length}; expand with --expand-target judgment:<id>):`
          : `已折叠远跳关联判断（${folded.length} 条；可用 --expand-target judgment:<id> 展开）：`;
        out.push('', header);
        for (const fj of folded) {
          const hopPart = Number.isInteger(fj.hop) ? (assetUseEnglish ? `hop ${fj.hop}` : `${fj.hop} 跳`) : '';
          const handlePart = (!cacheStable && fj.handle_id)
            ? ` [handle: ${fj.handle_id}]`
            : (fj.expand_target
              ? ` [target: ${fj.expand_target}]`
              : (cacheStable && fj.id ? ` [target: judgment:${fj.id}]` : ''));
          const focusPart = fj.focus ? ` — ${fj.focus}` : '';
          out.push(wrap(`- [${fj.id}]${hopPart ? ` (${hopPart})` : ''}${focusPart}${handlePart}`, '  ', WIDTH, wrapOpts));
        }
      }
    }
    if (isObject(c.expanded_target)) {
      out.push(`Expanded target: ${c.expanded_target.kind}:${c.expanded_target.id}`);
      for (const ex of c.examples ?? []) {
        out.push('', `Example ${ex.id ?? '?'}${ex.title ? ' — ' + ex.title : ''}`);
        if (ex.context) out.push(wrap('Context: ' + ex.context, '  ', WIDTH, wrapOpts));
        if (ex.application) out.push(wrap('Application: ' + (typeof ex.application === 'string' ? ex.application : JSON.stringify(ex.application)), '  ', WIDTH, wrapOpts));
      }
      for (const rev of c.revisions ?? []) {
        const meta = [rev.version, rev.at].filter(Boolean).join(' · ');
        out.push('', `Revision ${rev.id ?? '?'}${meta ? ` (${meta})` : ''}`);
        if (rev.summary) out.push(wrap('Summary: ' + rev.summary, '  ', WIDTH, wrapOpts));
      }
      for (const mat of c.materials ?? []) {
        out.push('', `Material ${mat.id ?? '?'}${mat.title ? ' — ' + mat.title : ''}`);
        if (typeof mat.content === 'string') out.push(wrap(mat.content, '  ', WIDTH, wrapOpts));
      }
      for (const src of c.sources ?? []) {
        out.push('', `Source ${src.id ?? '?'}${src.name ? ' — ' + src.name : ''}`);
        if (src.identity) out.push(wrap('Identity: ' + src.identity, '  ', WIDTH, wrapOpts));
        if (src.uri) out.push('  URI: ' + src.uri);
      }
      for (const r of c.reasons ?? []) {
        out.push('', `Reason ${r.id ?? '?'}`);
        if (r.statement) out.push(wrap(r.statement, '  ', WIDTH, wrapOpts));
      }
      if (c.declarations?.shared_declarations?.length) {
        out.push('', ...renderSharedDeclarations(c.declarations.shared_declarations, wrapOpts));
      }
      if (isObject(c.expanded_item)) {
        out.push('', pretty(c.expanded_item));
      }
    }
    if (Array.isArray(c.loaded_judgment_ids) && c.loaded_judgment_ids.length) {
      out.push('Loaded judgments: ' + c.loaded_judgment_ids.join(', '));
    }
    if (c.truncation_diagnostic) {
      out.push('', ...renderTruncationDiagnosticLine(c.truncation_diagnostic, wrapOpts));
    }
    if (Array.isArray(c.missing) && c.missing.length) out.push('', `Missing: ${c.missing.length} item(s) referenced but not present`);
  } else if (content) {
    const ids = selectedIds(content);
    if (Array.isArray(content.catalog) && (n.status === 'catalog_only' || (ids.length === 0 && closure.selectedJudgments.length === 0))) {
      if (typeof resolvedHighestQuestion === 'string' && resolvedHighestQuestion) {
        out.push(wrap('Highest question: ' + resolvedHighestQuestion, '', WIDTH, wrapOpts));
      }
      out.push(...renderCatalogEntries(content.catalog, sections, wrapOpts, content.catalog_routing_summary ?? ctx.catalogRoutingSummary ?? null));
    }
    if (closure.selectedJudgments.length || ids.length) {
      if (closure.declaration?.title) out.push('Title: ' + closure.declaration.title);
      if (closure.declaration?.scope?.statement) out.push(wrap('Asset scope: ' + closure.declaration.scope.statement, '', WIDTH, wrapOpts));
      if (typeof resolvedHighestQuestion === 'string' && resolvedHighestQuestion) out.push(wrap('Highest question: ' + resolvedHighestQuestion, '', WIDTH, wrapOpts));
      const declLangs = closure.declaration?.languages ?? n.asset?.languages;
      const conditionsById = indexConditions(closure.assetConditions);
      const assetUseEnglish = preferEnglishRoles(declLangs, closure.selectedJudgments[0]?.node?.value);
      out.push(...renderSharedDeclarations(closure.sharedDeclarations, wrapOpts));
      if (closure.assetBoundaries.length) out.push(...listBlockLines('Asset boundaries', closure.assetBoundaries, '', wrapOpts));
      else out.push(...stateBlockLines('Asset boundaries', closure.declaration?.declarations?.boundaries, '', wrapOpts));
      if (closure.assetExceptions.length) out.push(...exceptionBlockLines('Asset exceptions', closure.assetExceptions, conditionsById, !assetUseEnglish, '', wrapOpts));
      if (closure.assetMisuse.length) out.push(...listBlockLines('Asset anti-misuse', closure.assetMisuse, '', wrapOpts));
      if (ids.length) out.push('Selected: ' + ids.join(', '));
      const { reasonsById, reasonsByJudgment, examplesByJudgment } = indexReasonsAndExamples(closure.reasons, closure.examples);
      deliveredExampleIds = new Set(closure.examples.map(e => e?.id).filter(Boolean));
      const qualifiersByTarget = indexQualifiers(closure.relationships);
      const focusById = new Map([
        ...closure.selectedJudgments.map(({ id, node }) => [id, node.value?.focus ?? null]),
        ...closure.relatedJudgments.map(({ id, node }) => [id, node.value?.focus ?? null]),
      ]);
      let lastSecId = null;
      for (const { id, node } of closure.selectedJudgments) {
        const sec = sectionByJudgment.get(id);
        if (sec && sec.id !== lastSecId) {
          out.push('', `Section [${sec.number || sec.id}] ${sec.title}${sec.range ? ` (${sec.range})` : ''}`);
          lastSecId = sec.id;
        }
        out.push(...renderJudgmentEntry('Judgment', id, node.value, reasonsByJudgment, reasonsById, examplesByJudgment, declLangs, conditionsById, {
          nodeMeta: { state: node.state, body_delivery: node.body_delivery, handle_id: cacheStable ? undefined : node.handle_id, expand_target: node.expand_target },
          qualifiersByTarget,
          focusById,
          wrapOpts,
          cacheStable,
        }));
      }
      for (const { id, node } of closure.relatedJudgments) {
        out.push(...renderJudgmentEntry('Related judgment (closure)', id, node.value, reasonsByJudgment, reasonsById, examplesByJudgment, declLangs, conditionsById, {
          nodeMeta: { state: node.state, body_delivery: node.body_delivery, handle_id: cacheStable ? undefined : node.handle_id, expand_target: node.expand_target },
          qualifiersByTarget,
          focusById,
          wrapOpts,
          cacheStable,
        }));
      }
      out.push(...renderRelationshipsBlock(closure.relationships, wrapOpts));
    }
    if (Array.isArray(content.missing) && content.missing.length) out.push('', `Missing: ${content.missing.length} item(s) referenced but not present`);
  }

  const deferred = [...(n.omissions ?? []), ...(Array.isArray(n.omitted?.content) ? n.omitted.content.map(field => ({ state: 'omitted_in_view', field })) : [])];
  if (!cacheStable && n.handles?.length) out.push('', `Expansion handles (${n.handles.length}): ` + n.handles.join(', '), '  Use --session with expand mode to fetch deferred content.');
  const deferredSummary = compactData?.deferred_summary
    ?? content?.deferred_summary
    ?? ctx.deferredSummary
    ?? summarizeDeferredFromIndex(content?.asset_index ?? ctx.assetIndex, content?.expansion_handles ?? ctx.expansionHandles, deliveredExampleIds);
  const deferredCounts = compactData?.deferred_counts ?? overview?.deferred_counts ?? content?.deferred_counts ?? ctx.deferredCounts ?? null;
  out.push(...renderDeferredSummaryBlock(deferredSummary, deferredCounts, wrapOpts, { cacheStable }));
  const real = deferred.filter(entry => entry?.state === 'explicitly_omitted' && entry.reason);
  for (const entry of real) out.push(`Deferred: ${entry.field ?? '?'} on ${entry.target ?? '?'} (${entry.reason}${entry.expandable ? ', expandable' : ''})`);
  if (n.omitted?.content?.length) out.push('Omitted from this view: ' + n.omitted.content.join(', ') + ' (use --view raw for everything).');
  if (n.attested) out.push('Attested: ' + Object.entries(n.attested).map(([k, v]) => `${k} ${shortDigest(v)}`).join('  '));
  if (n.diagnostics?.length) out.push(...diagnosticsBlock(n.diagnostics));
  if (result.truncation_diagnostic && n.shape !== 'compact') {
    out.push(...renderTruncationDiagnosticLine(result.truncation_diagnostic, wrapOpts));
  }
  if (!cacheStable && n.request_id) out.push('Request: ' + n.request_id);
  if (failed) {
    out.push(wrap('Next: ' + readNextStep, '', WIDTH, wrapOpts));
  }
  if (n.shape === 'bare' && !code && !isObject(n.content)) out.push(pretty(result));
  return out.join('\n') + '\n';
}

// ---- compact ----------------------------------------------------------------------------------------

const EMPTY_STATES = new Set(['none']);
function prune(value) {
  if (Array.isArray(value)) {
    const items = value.map(prune).filter(item => item !== undefined);
    return items.length ? items : undefined;
  }
  if (isObject(value)) {
    if (EMPTY_STATES.has(value.state) && (value.value === null || value.value === undefined)) return undefined;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      const kept = prune(item);
      if (kept !== undefined) out[key] = kept;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value === null ? undefined : value;
}

/**
 * Closure-preserving lean projection of a model-view (`--view body`) read result, for `read --compact`.
 */
function compactReadResult(projected, options = {}) {
  if (!isObject(projected) || !isObject(projected.content) || !(projected.view_contract || projected.fingerprint)) return projected;
  const { content } = projected, fp = projected.fingerprint ?? {};
  const overview = isObject(content.catalog_overview) ? content.catalog_overview : null;
  const ctx = isObject(options?.context) ? options.context : {};
  const closure = collectClosure(content);
  const { declaration } = closure;
  const displayTitle = overview?.display_name ?? overview?.title ?? content.asset?.display_name ?? content.asset?.title ?? declaration?.title ?? ctx.displayName ?? ctx.title;
  const asset = prune({
    ...(fp.asset ?? {}),
    ...(displayTitle ? { title: displayTitle } : {}),
    scope: declaration?.scope?.statement,
    ...(Array.isArray(declaration?.languages) && declaration.languages.length ? { languages: declaration.languages } : {}),
  });
  const mapJudgment = ({ id, node }) => {
    const { result_contract, method_interpretation, ...body } = node.value; // eslint-disable-line no-unused-vars
    return {
      id,
      focus: node.value.focus ?? null,
      ...(typeof node.state === 'string' ? { state: node.state } : {}),
      ...(typeof node.handle_id === 'string' ? { handle_id: node.handle_id } : {}),
      body: prune(body) ?? {},
    };
  };
  const judgments = closure.selectedJudgments.map(mapJudgment);
  const relatedJudgments = closure.relatedJudgments.map(mapJudgment);

  const out = {
    compact: 'kdna.read.compact/1',
    view_contract: projected.view_contract,
    view: projected.view,
    status: projected.status,
    asset,
  };
  if (fp.attested) out.attested = fp.attested;
  const sections = extractReadingSections(overview?.sections ?? content.sections ?? declaration?.extensions ?? ctx.sections);
  const hq = overview?.highest_question ?? content.highest_question ?? ctx.highestQuestion ?? null;
  if (judgments.length) {
    out.judgments = judgments;
  } else if (Array.isArray(content.catalog)) {
    if (typeof hq === 'string' && hq) out.highest_question = hq;
    const hintMap = isObject(options.routingHints) ? options.routingHints : (isObject(ctx.catalogRoutingHints) ? ctx.catalogRoutingHints : null);
    out.catalog = content.catalog.map(entry => {
      const h = hintMap && entry?.judgment_id ? hintMap[entry.judgment_id] : null;
      const row = { judgment_id: entry?.judgment_id, focus: entry?.focus ?? null };
      for (const key of ['when', 'section', 'has_conflict', 'has_qualify', 'has_boundary', 'has_exception']) {
        if (entry?.[key] !== undefined) row[key] = entry[key];
        else if (h?.[key] !== undefined) row[key] = h[key];
      }
      return row;
    });
    const routingSummary = content.catalog_routing_summary ?? ctx.catalogRoutingSummary ?? null;
    if (isObject(routingSummary)) out.catalog_routing_summary = routingSummary;
  }
  if (sections.length) out.sections = sections;
  if (relatedJudgments.length) out.related_judgments = relatedJudgments;

  const declaredBase = isObject(declaration?.declarations) ? { ...declaration.declarations } : {};
  if (closure.assetBoundaries.length) {
    declaredBase.boundaries = { state: 'provided', value: closure.assetBoundaries };
  } else if (isObject(declaredBase.boundaries) && declaredBase.boundaries.state === 'provided' && declaredBase.boundaries.value === undefined) {
    delete declaredBase.boundaries;
  }
  if (closure.assetMisuse.length) declaredBase.misuse = { state: 'provided', value: closure.assetMisuse };
  if (closure.assetConditions.length) declaredBase.conditions = closure.assetConditions;
  if (closure.assetExceptions.length) declaredBase.exceptions = closure.assetExceptions;
  if (closure.sharedDeclarations.length) declaredBase.shared_declarations = closure.sharedDeclarations;

  const declared = prune(declaredBase);
  if (declared) out.declarations = declared;
  const relationships = prune(closure.relationships);
  if (relationships) out.relationships = relationships;
  const reasons = prune(closure.reasons);
  if (reasons) out.reasons = reasons;
  const materials = prune(closure.materials);
  if (materials) out.materials = materials;
  const examples = prune(closure.examples);
  if (examples) out.examples = examples;
  const sources = prune(closure.sources);
  if (sources) out.sources = sources;

  const deliveredExampleIds = new Set(closure.examples.map(e => e?.id).filter(Boolean));
  const deferredSummary = content.deferred_summary
    ?? ctx.deferredSummary
    ?? summarizeDeferredFromIndex(content.asset_index ?? ctx.assetIndex, content.expansion_handles ?? ctx.expansionHandles, deliveredExampleIds);
  if (deferredSummary) out.deferred_summary = deferredSummary;
  const deferredCounts = overview?.deferred_counts ?? content.deferred_counts ?? ctx.deferredCounts ?? null;
  if (deferredCounts) out.deferred_counts = deferredCounts;

  const handles = handleIds(content);
  if (handles.length) out.expansion_handles = handles;
  if (Array.isArray(content.missing) && content.missing.length) out.missing = content.missing;
  if (fp.request_id !== undefined) out.request_id = fp.request_id;
  if (fp.snapshot_id !== undefined) out.snapshot_id = fp.snapshot_id;
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
  return out;
}

function renderInspectHuman(result, options) { return safe(r => renderInspect(r, options), result, 'inspect'); }
function renderValidateHuman(result, options) { return safe(r => renderValidate(r, options), result, 'validate'); }
function renderReadHuman(result, options) { return safe(r => renderRead(r, options), result, 'read'); }
function renderRejectionHuman(command, result, options) { return safe(r => renderRejection(command, r, options), result, command); }
function renderCreateHuman(result, options) { return safe(r => renderCreate(r, options), result, 'create'); }
function renderCompileHuman(result, options) { return safe(r => renderCompile(r, options), result, 'compile'); }
function renderDoctorHuman(report, options) { return safe(r => renderDoctor(r, options), report, 'doctor'); }
function renderExplainHuman(info, options) { return safe(r => renderExplain(info, options), info, 'explain'); }

function renderValidateInput(result) {
  if (!isObject(result)) return fallback('validate-input: unexpected result', result);
  if (result.status === 'valid') {
    const out = [
      `Valid input: yes (kind ${result.input_kind ?? '?'}, judgments ${result.judgment_count ?? '?'})`,
      'Diagnostics: none',
    ];
    const advisories = Array.isArray(result.advisories) ? result.advisories : [];
    if (advisories.length === 0) out.push('Advisories: none');
    else {
      out.push('Advisories (non-blocking):');
      for (const adv of advisories) {
        out.push(`  * [${adv?.code ?? '?'}] ${adv?.path ?? '?'}: ${adv?.message ?? ''}`.trimEnd());
      }
    }
    if (isObject(result.craft_check)) {
      const cc = result.craft_check;
      out.push(`CRAFT_CHECKED: ${String(cc.status ?? 'unknown').toUpperCase()} (${cc.error_count ?? 0} error(s), ${cc.warning_count ?? 0} warning(s)) — HUMAN_APPROVED: not_evaluated`);
      for (const err of cc.errors ?? []) out.push(`  ! [${err.rule_id ?? err.code}] ${err.field ?? '/'}: ${err.message ?? ''}`.trimEnd());
      for (const warn of cc.warnings ?? []) out.push(`  * [${warn.rule_id ?? warn.code}] ${warn.field ?? '/'}: ${warn.message ?? ''}`.trimEnd());
    }
    return out.join('\n') + '\n';
  }
  const diags = Array.isArray(result.diagnostics) ? result.diagnostics : [];
  const out = [`Valid input: no (${diags.length} diagnostic${diags.length === 1 ? '' : 's'})`];
  for (const d of diags) {
    out.push(`  ! [${d?.field || '/'}] (${d?.code ?? '?'}) ${d?.message ?? ''}${d?.hint ? ` — Hint: ${d.hint}` : ''}`.trimEnd());
  }
  return out.join('\n') + '\n';
}

function renderValidateInputHuman(result) { return safe(renderValidateInput, result, 'validate-input'); }

// ---- one-page author review sheet (`kdna review`) ---------------------------------------------------

function formatExceptionText(exc, conditionsById, isZh) {
  if (!isObject(exc)) return String(exc ?? '');
  const { stmt, when, effectText } = exceptionParts(exc, conditionsById, isZh);
  return [stmt, when, effectText].filter(Boolean).join(isZh ? '｜' : ' | ') || (exc.id ?? 'exception');
}

function buildReviewDocument(view) {
  const nodes = Array.isArray(view?.ir?.nodes) ? view.ir.nodes : [];
  const catalog = Array.isArray(view?.ir?.catalog) ? view.ir.catalog : [];
  const relationships = Array.isArray(view?.ir?.relationships) ? view.ir.relationships : [];

  let assetDecl = null;
  const judgmentsById = new Map();
  const actors = [];
  const materialsById = new Map();
  const reasonsById = new Map();
  const reasonsByJudgment = new Map();
  const sourcesById = new Map();
  const conditionsById = new Map();
  const sharedDeclarations = [];
  const examples = [];
  const assetBoundaries = [];
  const assetExceptions = [];
  const assetMisuse = [];
  const revisions = [];

  for (const node of nodes) {
    if (!isObject(node) || !isObject(node.value)) continue;
    const v = node.value;
    const targetId = node.target?.id ?? v.id ?? node.id;
    const isAssetOwned = node.owner?.kind === 'asset' || (!node.owner_judgment_id && node.owner?.kind !== 'judgment');
    switch (node.role) {
      case 'asset_declaration': assetDecl = v; break;
      case 'judgment': judgmentsById.set(String(targetId), v); break;
      case 'actor': actors.push(v); break;
      case 'material': materialsById.set(String(targetId), v); break;
      case 'reason':
        if (v.id) reasonsById.set(v.id, v);
        if (v.judgment_ref) {
          if (!reasonsByJudgment.has(v.judgment_ref)) reasonsByJudgment.set(v.judgment_ref, []);
          reasonsByJudgment.get(v.judgment_ref).push(v);
        }
        break;
      case 'source': sourcesById.set(String(targetId), v); break;
      case 'condition': conditionsById.set(String(targetId), v); break;
      case 'shared_declaration': sharedDeclarations.push(v); break;
      case 'example': examples.push(v); break;
      case 'revision': revisions.push(v); break;
      case 'boundary':
        if (isAssetOwned) assetBoundaries.push(v);
        break;
      case 'exception':
        if (isAssetOwned) assetExceptions.push(v);
        break;
      case 'misuse':
        if (isAssetOwned) assetMisuse.push(v);
        break;
      default: break;
    }
  }

  const examplesByJudgment = new Map();
  for (const ex of examples) {
    for (const a of (Array.isArray(ex.adopted_judgments) ? ex.adopted_judgments : [])) {
      const jid = a?.judgment_id;
      if (!jid) continue;
      if (!examplesByJudgment.has(jid)) examplesByJudgment.set(jid, []);
      examplesByJudgment.get(jid).push(ex);
    }
  }

  const relsByJudgment = new Map();
  const normalizedRels = [];
  for (const rel of relationships) {
    if (!isObject(rel)) continue;
    const kind = rel.kind?.term ?? rel.kind ?? 'relation';
    const parts = Array.isArray(rel.participants)
      ? rel.participants.map(p => ({ role: p?.role?.term ?? null, judgment_ref: p?.judgment_ref ?? null })).filter(p => p.judgment_ref)
      : [];
    const item = { id: rel.id ?? null, kind, participants: parts, statement: typeof rel.statement === 'string' ? rel.statement : null };
    normalizedRels.push(item);
    for (const p of parts) {
      if (!relsByJudgment.has(p.judgment_ref)) relsByJudgment.set(p.judgment_ref, []);
      relsByJudgment.get(p.judgment_ref).push(item);
    }
  }

  const orderedIds = catalog.length
    ? catalog.map(c => c.judgment_id).filter(id => judgmentsById.has(id))
    : [...judgmentsById.keys()];
  for (const id of judgmentsById.keys()) if (!orderedIds.includes(id)) orderedIds.push(id);

  const languages = assetDecl?.languages ?? [];
  const useEnglish = preferEnglishRoles(languages, judgmentsById.get(orderedIds[0]));

  const extractText = v => {
    if (typeof v === 'string') return v.trim() ? v : null;
    if (isObject(v)) {
      if (typeof v.statement === 'string' && v.statement.trim()) return v.statement;
      if (typeof v.value === 'string' && v.value.trim()) return v.value;
    }
    return null;
  };

  const judgments = orderedIds.map((id, index) => {
    const j = judgmentsById.get(id);
    const methodTerm = j.method?.method?.term ?? null;
    const methodComponents = (Array.isArray(j.method?.components) ? j.method.components : [])
      .filter(c => isObject(c) && typeof c.statement === 'string')
      .map(c => {
        const rawRole = c.role ?? 'component';
        const mTerm = c.method?.term ?? methodTerm;
        const roleLabel = useEnglish
          ? (englishAliasFor(mTerm, rawRole) ?? rawRole)
          : (chineseLabelFor(mTerm, rawRole) ?? rawRole);
        return { role: rawRole, role_label: roleLabel, statement: c.statement };
      });

    const reasons = [];
    const seenReasons = new Set();
    for (const ref of (Array.isArray(j.reason_refs) ? j.reason_refs : [])) {
      const r = reasonsById.get(ref);
      if (r && !seenReasons.has(r.id)) { seenReasons.add(r.id); reasons.push({ id: r.id, role: r.role ?? null, statement: r.statement }); }
    }
    for (const r of (reasonsByJudgment.get(id) ?? [])) {
      const key = r.id ?? r.statement;
      if (!seenReasons.has(key)) { seenReasons.add(key); reasons.push({ id: r.id ?? null, role: r.role ?? null, statement: r.statement }); }
    }

    const materialRefs = [];
    const seenMats = new Set();
    for (const u of (Array.isArray(j.content_uses) ? j.content_uses : [])) {
      const tid = u?.target?.id;
      if (u?.target?.kind === 'material' && tid && !seenMats.has(tid)) {
        seenMats.add(tid);
        const mat = materialsById.get(tid);
        if (mat) materialRefs.push({ id: tid, kind: mat.kind ?? null, name: mat.name ?? mat.term ?? null, statement: mat.statement ?? mat.definition ?? mat.content ?? null, use_role: u.role ?? null });
      }
    }

    const extractProvided = entry => (isObject(entry) && entry.state === 'provided' && Array.isArray(entry.value) ? entry.value : []);
    const boundaries = extractProvided(j.boundaries).map(b => ({ id: b.id ?? null, effect: b.effect ?? null, statement: b.statement ?? null }));
    const exceptions = extractProvided(j.exceptions).map(e => ({
      id: e.id ?? null,
      text: formatExceptionText(e, conditionsById, !useEnglish),
      effect_kind: e.effect?.kind ?? null,
    }));
    const misuse = extractProvided(j.misuse).map(m => ({ id: m.id ?? null, statement: m.statement ?? null }));
    const jExamples = (examplesByJudgment.get(id) ?? []).map(ex => ({
      id: ex.id ?? null,
      title: ex.title ?? null,
      context: ex.context ?? null,
      input: ex.input ?? null,
      application: ex.application ?? null,
      result: Array.isArray(ex.results) && ex.results[0]?.statement ? ex.results[0].statement : null,
    }));
    const related = (relsByJudgment.get(id) ?? []).map(rel => {
      const other = rel.participants.find(p => p.judgment_ref !== id);
      const self = rel.participants.find(p => p.judgment_ref === id);
      const otherJ = other ? judgmentsById.get(other.judgment_ref) : null;
      return {
        kind: rel.kind,
        self_role: self?.role ?? null,
        other_id: other?.judgment_ref ?? null,
        other_role: other?.role ?? null,
        other_focus: otherJ?.focus ?? null,
        statement: rel.statement,
      };
    });

    const formationRule = j.form === 'rule' && isObject(j.formation_rule)
      ? {
          statement: extractText(j.formation_rule.statement),
          conditions: (Array.isArray(j.formation_rule.condition_refs) ? j.formation_rule.condition_refs : [])
            .map(ref => {
              const cid = typeof ref === 'string' ? ref : ref?.id;
              return conditionStatement(cid ? conditionsById.get(cid) : null, cid ?? null);
            })
            .filter(Boolean),
        }
      : null;
    const answerOther = j.answer_kind === 'other' && isObject(j.answer_other)
      ? {
          name: extractText(j.answer_other.name),
          definition: extractText(j.answer_other.definition),
          exclusion_reason: extractText(j.answer_other.exclusion_reason),
        }
      : null;

    return {
      index: index + 1,
      id,
      focus: j.focus ?? null,
      form: j.form ?? null,
      answer_kind: j.answer_kind ?? null,
      ...(answerOther ? { answer_other: answerOther } : {}),
      ...(formationRule ? { formation_rule: formationRule } : {}),
      lifecycle: j.lifecycle ?? null,
      statement: authoredStatement(j) ?? null,
      scope: j.scope?.statement ?? null,
      method: methodTerm || methodComponents.length ? { term: methodTerm, components: methodComponents } : null,
      reasons,
      materials: materialRefs,
      boundaries,
      exceptions,
      misuse,
      examples: jExamples,
      relationships: related,
    };
  });

  const digest = letter => view?.digests?.[letter]?.observed ?? null;
  const normalizeTextList = v => {
    if (typeof v === 'string') return v.trim() ? [v] : [];
    if (!Array.isArray(v)) {
      const single = extractText(v);
      return single ? [single] : [];
    }
    return v.map(extractText).filter(Boolean);
  };
  const globalMaterials = [...materialsById.values()]
    .filter(m => ['foundation', 'definition', 'premise'].includes(m.kind))
    .map(m => ({ id: m.id ?? null, kind: m.kind ?? null, name: m.name ?? m.term ?? null, statement: extractText(m.statement ?? m.definition ?? m.content) }));
  const hqRaw = assetDecl?.declarations?.highest_question;
  const highestQuestion = isObject(hqRaw) && hqRaw.state === 'provided' ? extractText(hqRaw.value) : extractText(hqRaw);
  const sections = extractReadingSections(assetDecl?.extensions);

  return {
    format: 'kdna.review/1',
    language: useEnglish ? 'en' : 'zh',
    asset: {
      asset_id: view?.asset?.asset_id ?? assetDecl?.asset_id ?? null,
      asset_version: view?.asset?.asset_version ?? assetDecl?.version ?? null,
      judgment_version: view?.asset?.judgment_version ?? assetDecl?.judgment_version ?? null,
      title: extractText(assetDecl?.title),
      summary: extractText(assetDecl?.summary),
      description: extractText(assetDecl?.description),
      languages: Array.isArray(languages) ? languages.filter(l => typeof l === 'string') : [],
      creator: assetDecl?.creator ?? null,
      license: assetDecl?.license ?? null,
      scope: extractText(assetDecl?.scope),
      highest_question: highestQuestion,
      purpose: extractText(assetDecl?.kernel?.purpose),
    },
    digests: { A: digest('A'), C: digest('C'), E: digest('E'), ir_digest: view?.verification?.ir_digest?.digest ?? view?.ir_digest ?? null },
    actors: actors.map(a => ({ id: a.id ?? null, name: extractText(a.name), kind: a.kind ?? null })),
    shared_declarations: sharedDeclarations.map(sd => ({
      id: sd.id ?? null,
      kind: sd.kind ?? null,
      name: extractText(sd.name),
      statement: extractText(sd.statement),
      values: normalizeTextList(sd.value),
    })),
    foundations: globalMaterials,
    asset_boundaries: assetBoundaries.map(b => ({ id: b.id ?? null, effect: b.effect ?? null, statement: extractText(b.statement) })),
    asset_exceptions: assetExceptions.map(e => ({ id: e.id ?? null, text: formatExceptionText(e, conditionsById, !useEnglish) })),
    asset_misuse: assetMisuse.map(m => ({ id: m.id ?? null, statement: extractText(m.statement) })),
    sections,
    judgment_count: judgments.length,
    judgments,
    relationships: normalizedRels,
    sources: [...sourcesById.values()].map(s => ({
      id: s.id ?? null,
      title: extractText(s.title ?? s.name),
      identity: extractText(s.identity),
      version: extractText(s.version),
      uri: extractText(s.uri ?? s.locator),
      kind: extractText(s.kind),
      citation: extractText(s.citation ?? s.statement),
    })),
    revisions: revisions.map(r => ({
      id: r.id ?? null,
      version: extractText(r.version),
      date: extractText(r.at ?? r.date ?? r.recorded_at),
      summary: extractText(r.summary ?? r.statement),
    })),
  };
}

function escapeTableCell(value) {
  return String(value ?? '').replace(/\r?\n+/g, ' ').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').trim();
}

const ZH_BOUNDARY_EFFECT_LABELS = Object.freeze({
  limit: '限制',
  exclude: '排除',
  out_of_domain: '域外',
});
const ZH_REASON_ROLE_LABELS = Object.freeze({
  support: '支持',
  counter: '反驳',
  qualification: '限定',
  calibration: '校准',
});
const ZH_RELATION_KIND_LABELS = Object.freeze({
  support: '支持',
  qualify: '限定',
  conflict: '冲突',
  complement: '补充',
});
const ZH_RELATION_ROLE_LABELS = Object.freeze({
  supporter: '支撑方',
  claim: '被支撑方',
  qualifier: '限定方',
  qualified: '被限定方',
  side_a: '冲突甲方',
  side_b: '冲突乙方',
  supplement: '补充方',
  base: '基准方',
});
const ZH_SHARED_KIND_LABELS = Object.freeze({
  worldview: '共同认识',
  value_order: '取舍优先序',
  role: '角色声明',
});
const ZH_MATERIAL_KIND_LABELS = Object.freeze({
  foundation: '基础前提',
  definition: '定义',
  premise: '前提',
  material: '材料',
});

function formatMarkdownNestedListItem(text, bulletIndent = '  ', contIndent = '    ') {
  const lines = String(text ?? '').split(/\r?\n/);
  if (lines.length === 1) return `${bulletIndent}- ${lines[0]}`;
  return [`${bulletIndent}- ${lines[0]}`, ...lines.slice(1).map(l => (l.trim() ? `${contIndent}${l}` : ''))].filter((l, i) => i === 0 || l !== '').join('\n');
}

function conciseClaimForTable(statement, zh) {
  const clean = escapeTableCell(statement);
  if (!clean) return '-';
  const softLimit = zh ? 120 : 150;
  if (clean.length <= softLimit) return clean;
  if (zh) {
    // Accumulate full Chinese sentences up to ~120 chars rather than truncating at a short first `。`.
    const sentences = clean.match(/[^。！？!?]+[。！？!?]/g) || [];
    let acc = '';
    for (const s of sentences) {
      if (acc.length + s.length <= 120) acc += s;
      else break;
    }
    if (acc.length >= 45) return acc.length < clean.length ? acc + '…' : acc;
    const cut = clean.slice(0, 118);
    const p = Math.max(cut.lastIndexOf('；'), cut.lastIndexOf('。'), cut.lastIndexOf('，'), cut.lastIndexOf('：'));
    return (p >= 55 ? cut.slice(0, p) : cut) + '…';
  }
  const firstSentence = clean.match(/^[^.!?]+[.!?](?=\s|$)/);
  if (firstSentence && firstSentence[0].length <= 180) return firstSentence[0];
  const firstClause = clean.match(/^[^.!?;]{40,150};/);
  if (firstClause) return firstClause[0].replace(/;$/, '...');
  const cut = clean.slice(0, 145);
  const sp = cut.lastIndexOf(' ');
  return (sp > 90 ? cut.slice(0, sp) : cut) + '...';
}

function formatGuardrailsCell(j, zh) {
  const b = j.boundaries?.length ?? 0;
  const e = j.exceptions?.length ?? 0;
  const r = j.relationships?.length ?? 0;
  if (zh) {
    const parts = [`边界 ${b}`, `例外 ${e}`];
    if (r > 0) parts.push(`关联 ${r}`);
    return parts.join(' / ');
  }
  const parts = [`${b} ${b === 1 ? 'boundary' : 'boundaries'}`, `${e} exc.`];
  if (r > 0) parts.push(`${r} rel.`);
  return parts.join(', ');
}

function renderReviewJudgmentMarkdown(j, zh, headingLevel = '###') {
  const out = [];
  out.push('', `${headingLevel} ${j.index}. \`${j.id}\`${j.focus ? ` — ${j.focus}` : ''}`);
  if (j.lifecycle?.status) out.push(`- **${zh ? '状态' : 'Lifecycle'}**: ${j.lifecycle.status}`);
  if (j.form === 'rule') out.push(`- **${zh ? '判断形态' : 'Form'}**: ${zh ? '结果形成规则 (`rule`)' : 'Result-forming rule (`rule`)'}`);
  if (j.answer_kind === 'other' && isObject(j.answer_other)) {
    const ao = j.answer_other;
    const aoText = zh
      ? `开放 / 待定（\`other\`）— ${ao.name ?? '待定'}${ao.definition ? `：${ao.definition}` : ''}${ao.exclusion_reason ? `（说明：${ao.exclusion_reason}）` : ''}`
      : `Open / Undecided (\`other\`) - ${ao.name ?? 'Undecided'}${ao.definition ? `: ${ao.definition}` : ''}${ao.exclusion_reason ? ` (exclusion: ${ao.exclusion_reason})` : ''}`;
    out.push(`- **${zh ? '回答类型' : 'Answer Kind'}**: ${aoText}`);
  }
  if (j.statement) out.push(`- **${zh ? '核心判断' : 'Core Claim'}**: ${j.statement}`);
  if (j.form === 'rule' && isObject(j.formation_rule)) {
    if (j.formation_rule.statement) out.push(`- **${zh ? '形成规则' : 'Formation Rule'}**: ${j.formation_rule.statement}`);
    if (Array.isArray(j.formation_rule.conditions) && j.formation_rule.conditions.length) {
      out.push(`- **${zh ? '规则条件' : 'Rule Conditions'}**:`);
      for (const c of j.formation_rule.conditions) out.push(`  - ${c}`);
    }
  }
  if (j.scope) out.push(`- **${zh ? '适用条件' : 'Applies When'}**: ${j.scope}`);
  if (j.method) {
    out.push(`- **${zh ? '判断方法' : 'Method'}** (\`${j.method.term ?? 'unspecified'}\`):`);
    for (const c of (j.method.components ?? [])) out.push(`  - [${c.role_label}] ${c.statement}`);
  }
  if (j.reasons?.length) {
    out.push(`- **${zh ? '推理依据' : 'Reasons'}**:`);
    for (const r of j.reasons) {
      const roleLabel = r.role ? (zh ? (ZH_REASON_ROLE_LABELS[r.role] ?? r.role) : r.role) : null;
      out.push(`  - ${roleLabel ? `[${roleLabel}] ` : ''}${r.statement}`);
    }
  }
  if (j.materials?.length) {
    out.push(`- **${zh ? '引用前提 / 材料' : 'Premises & Materials'}**:`);
    for (const m of j.materials) {
      const mk = m.kind ?? m.use_role ?? 'material';
      const mkLabel = zh ? (ZH_MATERIAL_KIND_LABELS[mk] ?? mk) : mk;
      out.push(`  - [${mkLabel}] ${m.name ? `${m.name}: ` : ''}${m.statement ?? m.id}`);
    }
  }
  if (j.boundaries?.length) {
    out.push(`- **${zh ? '停手边界' : 'Boundaries'}**:`);
    for (const b of j.boundaries) {
      const effLabel = b.effect ? (zh ? (ZH_BOUNDARY_EFFECT_LABELS[b.effect] ?? b.effect) : b.effect) : null;
      out.push(`  - ${effLabel ? `[${effLabel}] ` : ''}${b.statement ?? b.id}`);
    }
  }
  if (j.exceptions?.length) {
    out.push(`- **${zh ? '条件例外' : 'Conditional Exceptions'}**:`);
    for (const e of j.exceptions) out.push(`  - ${e.text}`);
  }
  if (j.misuse?.length) {
    out.push(`- **${zh ? '常见误用' : 'Misuse Warnings'}**:`);
    for (const m of j.misuse) out.push(`  - ${m.statement ?? m.id}`);
  }
  if (j.examples?.length) {
    out.push(`- **${zh ? '正反实例' : 'Examples'}**:`);
    for (const ex of j.examples) {
      const normalizedContext = typeof ex.context === 'string' && zh
        ? ex.context.replace(/\nInput:\s*/g, '\n输入：')
        : ex.context;
      const parts = [
        ex.title && `**${ex.title}**`,
        normalizedContext,
        ex.input && `${zh ? '输入：' : 'Input: '}${ex.input}`,
        ex.application && `→ ${ex.application}`,
        ex.result && `=> ${ex.result}`,
      ].filter(Boolean);
      out.push(formatMarkdownNestedListItem(parts.join(' ')));
    }
  }
  if (j.relationships?.length) {
    out.push(`- **${zh ? '关联判断' : 'Related Judgments'}**:`);
    for (const rel of j.relationships) {
      const kindLabel = zh ? (ZH_RELATION_KIND_LABELS[rel.kind] ?? rel.kind) : rel.kind;
      const selfLabel = rel.self_role ? (zh ? (ZH_RELATION_ROLE_LABELS[rel.self_role] ?? rel.self_role) : rel.self_role) : null;
      const otherLabel = rel.other_role ? (zh ? (ZH_RELATION_ROLE_LABELS[rel.other_role] ?? rel.other_role) : rel.other_role) : null;
      const roleTag = selfLabel && otherLabel ? `${selfLabel} → ${otherLabel}` : kindLabel;
      const focusPart = rel.other_focus ? (zh ? `（${rel.other_focus}）` : ` (${rel.other_focus})`) : '';
      const stmtPart = rel.statement ? ` — ${rel.statement}` : '';
      out.push(`  - [${kindLabel} | ${roleTag}] \`${rel.other_id ?? '?'}\`${focusPart}${stmtPart}`);
    }
  }
  return out;
}

function renderReviewMarkdown(review) {
  if (!isObject(review) || review.format !== 'kdna.review/1') return fallback('review: unexpected result', review);
  const zh = review.language === 'zh';
  const a = review.asset ?? {};
  const out = [];
  out.push(`# ${a.title ?? a.asset_id ?? 'KDNA Review Sheet'}`);
  out.push('');
  const metaRows = [
    [zh ? '作品标识' : 'Asset ID', `\`${a.asset_id ?? '?'}\``],
    [zh ? '版本' : 'Version', `\`${a.asset_version ?? '?'}\`${a.judgment_version && a.judgment_version !== a.asset_version ? ` (judgments \`${a.judgment_version}\`)` : ''}`],
    [zh ? '判断条数' : 'Judgments', String(review.judgment_count ?? 0)],
  ];
  if (Array.isArray(a.languages) && a.languages.length) metaRows.push([zh ? '语言' : 'Languages', a.languages.join(', ')]);
  const creatorName = typeof a.creator === 'string' ? a.creator : (a.creator?.name ?? review.actors?.[0]?.name ?? null);
  if (creatorName) metaRows.push([zh ? '作者 / 主体' : 'Author', creatorName]);
  const licenseId = typeof a.license === 'string' ? a.license : (a.license?.identifier ?? a.license?.spdx ?? null);
  if (licenseId) metaRows.push([zh ? '许可协议' : 'License', licenseId]);
  if (review.digests?.A) metaRows.push([zh ? '文件校验 (A)' : 'Digest A', `\`${shortDigest(review.digests.A)}\``]);
  for (const [k, v] of metaRows) out.push(`- **${k}**: ${v}`);
  if (a.summary) out.push('', `> ${a.summary}`);
  if (a.highest_question || a.purpose || a.scope) {
    out.push('');
    if (a.highest_question) out.push(`- **${zh ? '最高问题' : 'Highest Question'}**: ${a.highest_question}`);
    if (a.purpose) out.push(`- **${zh ? '核心目的' : 'Purpose'}**: ${a.purpose}`);
    if (a.scope) out.push(`- **${zh ? '适用范围' : 'Scope'}**: ${a.scope}`);
  }

  let secNo = 0;
  const zhNums = ['一', '二', '三', '四', '五', '六'];
  const secHeading = (zhTitle, enTitle) => {
    secNo += 1;
    return zh ? `## ${zhNums[secNo - 1] ?? secNo}、${zhTitle}` : `## ${secNo}. ${enTitle}`;
  };

  if (Array.isArray(review.judgments) && review.judgments.length > 0) {
    const countLabelEn = `${review.judgment_count} ${review.judgment_count === 1 ? 'Judgment' : 'Judgments'}`;
    out.push('', secHeading(`核心判断一屏拍板速览表（共 ${review.judgment_count} 条）`, `Quick Sign-off Summary (${countLabelEn})`));
    out.push('');
    if (zh) {
      out.push('| # | 判断 ID | 解决的核心问题 | 核心主张 | 边界 / 例外 / 关联 | 审定 |');
    } else {
      out.push('| # | Judgment ID | Core Question | Core Claim | Guardrails | Sign-off |');
    }
    out.push('| --- | --- | --- | --- | --- | --- |');
    for (const j of review.judgments) {
      const q = escapeTableCell(j.focus) || '-';
      const badge = j.answer_kind === 'other'
        ? (zh ? '[待定] ' : '[Open] ')
        : (j.form === 'rule' ? (zh ? '[规则] ' : '[Rule] ') : '');
      const claim = badge + conciseClaimForTable(j.statement, zh);
      const guard = formatGuardrailsCell(j, zh);
      out.push(`| ${j.index} | \`${escapeTableCell(j.id)}\` | ${q} | ${claim} | ${guard} | [ ] |`);
    }
  }

  const hasSharedSection = Boolean(
    review.shared_declarations?.length
    || review.foundations?.length
    || review.asset_boundaries?.length
    || review.asset_exceptions?.length
    || review.asset_misuse?.length
  );
  if (hasSharedSection) {
    out.push('', secHeading('整份作品共享声明与共同前提', 'Shared Declarations, Foundations & Asset Guardrails'));
    if (review.shared_declarations?.length) {
      out.push('', zh ? '### 共同声明' : '### Shared Declarations');
      for (const sd of review.shared_declarations) {
        const kindLabel = sd.kind ? (zh ? (ZH_SHARED_KIND_LABELS[sd.kind] ?? sd.kind) : sd.kind) : null;
        const label = [kindLabel, sd.name && sd.name !== kindLabel ? sd.name : null].filter(Boolean).join(': ');
        const items = sd.values?.length ? sd.values : (sd.statement ? [sd.statement] : []);
        for (const item of items) out.push(`- [${label || (zh ? '声明' : 'declaration')}] ${item}`);
      }
    }
    if (review.foundations?.length) {
      out.push('', zh ? '### 基础前提与定义' : '### Foundations, Premises & Definitions');
      for (const m of review.foundations) {
        const mk = m.kind ? (zh ? (ZH_MATERIAL_KIND_LABELS[m.kind] ?? m.kind) : m.kind) : null;
        const head = [mk, m.name].filter(Boolean).join(' · ');
        out.push(`- **${head || m.id}**: ${m.statement ?? ''}`.trimEnd());
      }
    }
    if (review.asset_boundaries?.length) {
      out.push('', zh ? '### 作品级停手边界' : '### Asset-Level Boundaries');
      for (const b of review.asset_boundaries) {
        const effLabel = b.effect ? (zh ? (ZH_BOUNDARY_EFFECT_LABELS[b.effect] ?? b.effect) : b.effect) : null;
        out.push(`- ${effLabel ? `[${effLabel}] ` : ''}${b.statement ?? b.id}`);
      }
    }
    if (review.asset_exceptions?.length) {
      out.push('', zh ? '### 作品级条件例外' : '### Asset-Level Conditional Exceptions');
      for (const e of review.asset_exceptions) out.push(`- ${e.text}`);
    }
    if (review.asset_misuse?.length) {
      out.push('', zh ? '### 作品级防误用提醒' : '### Asset-Level Anti-Misuse');
      for (const m of review.asset_misuse) out.push(`- ${m.statement ?? m.id}`);
    }
  }

  out.push('', secHeading(`逐条判断完整审稿清样（共 ${review.judgment_count} 条）`, `Full Judgment-by-Judgment Review Sheet (${review.judgment_count})`));
  const reviewSections = Array.isArray(review.sections) ? review.sections : [];
  if (reviewSections.length > 0) {
    const byId = new Map((review.judgments ?? []).map(j => [j.id, j]));
    const renderedIds = new Set();
    for (const sec of reviewSections) {
      const items = (sec.judgment_ids ?? []).map(id => byId.get(id)).filter(Boolean);
      if (!items.length) continue;
      const prefix = sec.number ? `${sec.number}. ` : '';
      const rangePart = sec.range ? ` (${sec.range})` : '';
      out.push('', `### ${prefix}${sec.title}${rangePart}`);
      for (const j of items) {
        renderedIds.add(j.id);
        out.push(...renderReviewJudgmentMarkdown(j, zh, '####'));
      }
    }
    const leftovers = (review.judgments ?? []).filter(j => !renderedIds.has(j.id));
    if (leftovers.length) {
      out.push('', zh ? '### 其他判断' : '### Other Judgments');
      for (const j of leftovers) out.push(...renderReviewJudgmentMarkdown(j, zh, '####'));
    }
  } else {
    for (const j of (review.judgments ?? [])) {
      out.push(...renderReviewJudgmentMarkdown(j, zh, '###'));
    }
  }

  if (review.sources?.length) {
    out.push('', secHeading('来源清单', 'Sources'));
    for (const s of review.sources) {
      const head = [s.title, s.version ? `(${s.version})` : null].filter(Boolean).join(' ');
      const desc = [head || null, s.identity, s.citation, s.uri].filter(Boolean).join(' — ');
      out.push(`- \`${s.id ?? '?'}\`: ${desc || s.kind || 'source'}`);
    }
  }
  if (review.revisions?.length) {
    out.push('', secHeading('修订记录', 'Revision History'));
    for (const r of review.revisions) {
      const head = [r.version, r.date].filter(Boolean).join(' · ');
      out.push(`- ${head ? `**${head}**: ` : ''}${r.summary ?? r.id ?? ''}`.trimEnd());
    }
  }

  return out.join('\n') + '\n';
}

function formatStageASignals(topic) {
  const tags = [];
  if (topic?.has_boundary === false) tags.push('!no-boundary');
  else if (topic?.has_boundary === true) tags.push('boundary');
  if (topic?.has_conflict === true) tags.push('conflict');
  if (topic?.has_qualify === true) tags.push('qualify');
  if (topic?.has_exception === true) tags.push('exception');
  if (Array.isArray(topic?.craft_issue_codes) && topic.craft_issue_codes.length > 0) {
    tags.push(`craft:${topic.craft_issue_codes.join(',')}`);
  }
  return tags.length ? tags.join(', ') : '-';
}

// Stage A bare-topic Markdown renderer (`kdna.review.stage-a/1`).
// Physical bare-topic invariant: renders ONLY metadata, bare questions (`focus`),
// routing cues (`when`), and objective structural signals; NEVER renders persuasive body prose.
function renderReviewStageAMarkdown(report) {
  if (!isObject(report) || report.format !== 'kdna.review.stage-a/1') {
    return fallback('review (stage-a): unexpected result', report);
  }
  const a = isObject(report.asset) ? report.asset : {};
  const s = isObject(report.stage_a_summary) ? report.stage_a_summary : {};
  const topics = Array.isArray(report.topics) ? report.topics : [];
  const out = [];
  out.push(`# Stage A Review — ${a.title ?? a.asset_id ?? 'KDNA Asset'}`);
  out.push('');
  out.push(`- **Asset ID**: \`${a.asset_id ?? '?'}\``);
  out.push(`- **Version**: \`${a.asset_version ?? '?'}\``);
  out.push(`- **Source**: \`${report.source_kind ?? 'unknown'}\``);
  if (Array.isArray(a.languages) && a.languages.length > 0) {
    out.push(`- **Languages**: ${a.languages.join(', ')}`);
  }
  if (a.highest_question) {
    out.push(`- **Highest Question**: ${a.highest_question}`);
  }
  out.push('');
  out.push(
    `**Objective Summary**: ${pluralJudgments(s.judgment_count ?? topics.length)}`
    + ` · sections=${s.sections_count ?? 0}`
    + ` · without_boundary=${s.without_boundary_count ?? 0}`
    + ` · conflict_edges=${s.conflict_edge_count ?? 0}`
    + ` · craft_errors=${s.craft_error_count ?? 0}`
    + ` · craft_warnings=${s.craft_warning_count ?? 0}`
    + ` · when_truncated=${s.when_truncated_count ?? 0}`,
  );
  if (Array.isArray(s.isolated_judgment_ids) && s.isolated_judgment_ids.length > 0) {
    out.push(`- **Isolated judgments**: ${s.isolated_judgment_ids.map(id => `\`${id}\``).join(', ')}`);
  }

  const renderTable = (rows) => {
    out.push('');
    out.push('| # | Judgment ID | Question (focus) | Routing Cue (when) | Signals | Human Decision |');
    out.push('| --- | --- | --- | --- | --- | --- |');
    for (const t of rows) {
      const idx = t?.index ?? '';
      const jid = escapeTableCell(t?.judgment_id ?? '?');
      const focus = escapeTableCell(t?.focus ?? '') || '-';
      const when = escapeTableCell(t?.when ?? '') || '-';
      const signals = escapeTableCell(formatStageASignals(t));
      out.push(`| ${idx} | \`${jid}\` | ${focus} | ${when} | ${signals} | [ ] Adopt / [ ] Revise / [ ] Reject |`);
    }
  };

  const hasAnySection = topics.some(t => typeof t?.section === 'string' && t.section.trim() !== '');
  if (hasAnySection) {
    const groups = new Map();
    const unsectioned = [];
    for (const t of topics) {
      const sec = typeof t?.section === 'string' && t.section.trim() ? t.section.trim() : null;
      if (sec) {
        if (!groups.has(sec)) groups.set(sec, []);
        groups.get(sec).push(t);
      } else {
        unsectioned.push(t);
      }
    }
    for (const [secTitle, rows] of groups.entries()) {
      out.push('', `## ${secTitle}`);
      renderTable(rows);
    }
    if (unsectioned.length > 0) {
      out.push('', '## Unsectioned');
      renderTable(unsectioned);
    }
  } else {
    renderTable(topics);
  }

  out.push('');
  out.push('> Stage A locks scope & questions only. Proceed to Stage B full review / diff before issuing HUMAN_APPROVED.');
  return out.join('\n') + '\n';
}

function formatDiffFieldValue(val) {
  if (val === null || val === undefined) return '(none)';
  if (typeof val === 'string') return val.trim() ? val.replace(/\r?\n/g, ' \\n ') : '(empty)';
  if (Array.isArray(val)) {
    if (val.length === 0) return '(empty)';
    return val.map(item => (typeof item === 'string' ? item : JSON.stringify(item))).join(' ; ');
  }
  return JSON.stringify(val);
}

function formatSignedDelta(delta) {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return '0';
  return delta > 0 ? `+${delta}` : String(delta);
}

function formatReviewDiffRegression(r) {
  if (!isObject(r)) return String(r ?? '');
  const code = r.code ?? 'REGRESSION';
  if (code === 'KDNA_REVIEW_DIFF_JUDGMENT_COUNT_SHRUNK') {
    const ids = Array.isArray(r.removed_judgment_ids) && r.removed_judgment_ids.length
      ? ` (removed: ${r.removed_judgment_ids.map(id => `\`${id}\``).join(', ')})`
      : '';
    return `**\`${code}\`**: judgment count ${r.before_count ?? '?'} -> ${r.after_count ?? '?'} (${formatSignedDelta(r.delta)})${ids}`;
  }
  if (code === 'KDNA_REVIEW_DIFF_CONFLICT_BRAKE_DROPPED') {
    const pair = `\`${r.from ?? '?'}\` <-> \`${r.to ?? '?'}\``;
    const reason = r.reason === 'downgraded' ? `downgraded to \`${r.after_kind ?? '?'}\`` : 'removed';
    return `**\`${code}\`**: conflict brake ${pair}${r.relationship_id ? ` (\`${r.relationship_id}\`)` : ''} ${reason}`;
  }
  if (code === 'KDNA_REVIEW_DIFF_BOUNDARY_DROPPED') {
    return `**\`${code}\`**: \`${r.judgment_id ?? '?'}\` (${r.reason ?? 'dropped'}, ${r.before_chars ?? '?'} -> ${r.after_chars ?? '?'} chars, -${r.shrink_pct ?? '?'}%)`;
  }
  if (code === 'KDNA_REVIEW_DIFF_BODY_SHRUNK') {
    return `**\`${code}\`**: \`${r.judgment_id ?? '?'}\` body ${r.before_chars ?? '?'} -> ${r.after_chars ?? '?'} chars (-${r.shrink_pct ?? '?'}%)`;
  }
  if (code === 'KDNA_REVIEW_DIFF_CATALOG_BUDGET_REGRESSED') {
    return `**\`${code}\`**: catalog budget exceeded (${r.before_utf8_bytes ?? '?'} -> ${r.after_utf8_bytes ?? '?'} B / limit ${r.byte_threshold ?? '?'} B, ${r.before_weighted_units ?? '?'} -> ${r.after_weighted_units ?? '?'} / ${r.unit_threshold ?? '?'} units)`;
  }
  if (code === 'KDNA_REVIEW_DIFF_ASSET_UID_MISMATCH') {
    return `**\`${code}\`**: baseline \`${r.baseline_asset_uid ?? '?'}\` vs candidate \`${r.candidate_asset_uid ?? '?'}\``;
  }
  return `**\`${code}\`**: ${JSON.stringify(r)}`;
}

// 1-page Markdown change-review sheet renderer (`kdna.review.diff/1`).
function renderReviewDiffMarkdown(report) {
  if (!isObject(report) || report.format !== 'kdna.review.diff/1') {
    return fallback('review (diff): unexpected result', report);
  }
  const b = isObject(report.baseline) ? report.baseline : {};
  const c = isObject(report.candidate) ? report.candidate : {};
  const md = isObject(report.metrics_delta) ? report.metrics_delta : {};
  const regs = Array.isArray(report.regressions) ? report.regressions : [];
  const ch = isObject(report.changes) ? report.changes : {};

  const out = [];
  out.push(`# Change Review Sheet — ${c.asset_id ?? b.asset_id ?? 'KDNA Asset'}`);
  out.push('');
  const sideDesc = side => {
    const bits = [
      `\`${side.asset_id ?? '?'}\` @ \`${side.asset_version ?? '?'}\``,
      side.source_kind ? `(${side.source_kind}${side.file ? `, \`${side.file}\`` : ''})` : (side.file ? `(\`${side.file}\`)` : null),
      side.digest_A ? `Digest A \`${shortDigest(side.digest_A)}\`` : null,
      pluralJudgments(side.judgment_count ?? 0),
    ].filter(Boolean);
    return bits.join(' · ');
  };
  out.push(`- **Baseline**: ${sideDesc(b)}`);
  out.push(`- **Candidate**: ${sideDesc(c)}`);
  out.push(`- **Asset UID Match**: ${report.asset_uid_match === true ? 'yes' : 'NO (mismatch)'}`);

  const metricRows = [
    ['judgment_count', 'Judgments'],
    ['conflict_edges', 'Conflict edges'],
    ['qualify_edges', 'Qualify edges'],
    ['support_edges', 'Support edges'],
    ['boundaries_total', 'Boundaries total'],
    ['exceptions_total', 'Exceptions total'],
    ['catalog_utf8_bytes', 'Catalog UTF-8 bytes'],
    ['catalog_weighted_units', 'Catalog weighted units'],
    ['max_closure_fanout', 'Max closure fanout'],
  ];
  out.push('', '## Metrics Delta', '');
  out.push('| Metric | Before | After | Delta |');
  out.push('| --- | ---: | ---: | ---: |');
  for (const [key, label] of metricRows) {
    const m = isObject(md[key]) ? md[key] : { before: '-', after: '-', delta: 0 };
    out.push(`| ${label} | ${m.before} | ${m.after} | ${formatSignedDelta(m.delta)} |`);
  }

  if (regs.length > 0) {
    out.push('', `## Objective Regressions (${regs.length})`, '');
    for (const r of regs) {
      out.push(`- ⚠ ${formatReviewDiffRegression(r)}`);
    }
  }

  const manifestChanges = Array.isArray(ch.manifest) ? ch.manifest : [];
  if (manifestChanges.length > 0) {
    out.push('', `## Manifest Changes (${manifestChanges.length})`, '');
    for (const item of manifestChanges) {
      out.push(`- **\`${item.field}\`**: ${formatDiffFieldValue(item.before)} → ${formatDiffFieldValue(item.after)}`);
    }
  }

  const added = Array.isArray(ch.judgments_added) ? ch.judgments_added : [];
  const removed = Array.isArray(ch.judgments_removed) ? ch.judgments_removed : [];
  const changed = Array.isArray(ch.judgments_changed) ? ch.judgments_changed : [];
  const unchangedCount = Number.isInteger(ch.judgments_unchanged_count) ? ch.judgments_unchanged_count : 0;

  out.push('', `## Judgment Changes (+${added.length} / -${removed.length} / ~${changed.length})`);
  if (added.length > 0) {
    out.push('', '### Added Judgments');
    for (const j of added) {
      out.push(`- + \`${j.judgment_id ?? '?'}\`${j.focus ? ` — ${j.focus}` : ''} (${j.chars ?? 0} chars)`);
    }
  }
  if (removed.length > 0) {
    out.push('', '### Removed Judgments');
    for (const j of removed) {
      out.push(`- - \`${j.judgment_id ?? '?'}\`${j.focus ? ` — ${j.focus}` : ''} (was ${j.before_chars ?? 0} chars)`);
    }
  }
  if (changed.length > 0) {
    out.push('', '### Changed Judgments');
    for (const j of changed) {
      const fieldsList = Array.isArray(j.changed_fields) ? j.changed_fields.join(', ') : '';
      out.push('', `#### ~ \`${j.judgment_id ?? '?'}\` (${j.before_chars ?? 0} -> ${j.after_chars ?? 0} chars${fieldsList ? `; changed: ${fieldsList}` : ''})`);
      for (const fd of (Array.isArray(j.field_diffs) ? j.field_diffs : [])) {
        out.push(`- **${fd.field}**:`);
        out.push(`  - before: ${formatDiffFieldValue(fd.before)}`);
        out.push(`  - after: ${formatDiffFieldValue(fd.after)}`);
      }
      out.push('- **Human Decision**: [ ] Approve / [ ] Revise / [ ] Reject');
    }
  }
  out.push('', `${unchangedCount} unchanged judgments omitted`);

  const relAdded = Array.isArray(ch.relationships_added) ? ch.relationships_added : [];
  const relRemoved = Array.isArray(ch.relationships_removed) ? ch.relationships_removed : [];
  const relChanged = Array.isArray(ch.relationships_changed) ? ch.relationships_changed : [];
  if (relAdded.length > 0 || relRemoved.length > 0 || relChanged.length > 0) {
    out.push('', `## Relationship Changes (+${relAdded.length} / -${relRemoved.length} / ~${relChanged.length})`, '');
    for (const r of relAdded) {
      out.push(`- + [${r.kind ?? 'rel'}] \`${r.from ?? '?'}\` -> \`${r.to ?? '?'}\`${r.statement ? ` — ${r.statement}` : ''}`);
    }
    for (const r of relRemoved) {
      out.push(`- - [${r.kind ?? 'rel'}] \`${r.from ?? '?'}\` -> \`${r.to ?? '?'}\`${r.statement ? ` — ${r.statement}` : ''}`);
    }
    for (const r of relChanged) {
      out.push(`- ~ [${r.kind ?? 'rel'}] \`${r.from ?? '?'}\` -> \`${r.to ?? '?'}\`:`);
      for (const fd of (Array.isArray(r.field_diffs) ? r.field_diffs : [])) {
        out.push(`  - ${fd.field} before: ${formatDiffFieldValue(fd.before)}`);
        out.push(`  - ${fd.field} after: ${formatDiffFieldValue(fd.after)}`);
      }
    }
  }

  out.push('');
  out.push('> Objective change summary only (`stage_b_evaluated: false`, `action_authorized: false`). Explicit human Stage B approval is required before release.');
  return out.join('\n') + '\n';
}

function fmtThousands(n) {
  return typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US') : String(n ?? '?');
}

function renderLint(report, options = {}) {
  if (!isObject(report) || report.format !== 'kdna.lint/1') return renderRejection('lint', report, options).trimEnd();
  const wrapOpts = { noWrap: options?.noWrap === true };
  const lines = [];
  const targetLabel = `${report.target_kind ?? 'asset'}${report.asset?.asset_id ? ` (${report.asset.asset_id}@${report.asset.asset_version ?? '?'})` : ''}`;
  lines.push(`KDNA Lint [${report.status.toUpperCase()}] — ${targetLabel} (${pluralJudgments(report.judgment_count ?? 0)})`);
  if (isObject(report.tiers)) {
    const t = report.tiers;
    lines.push(`  Tiers: FORMAT_VALID=${t.FORMAT_VALID === true ? 'passed' : String(t.FORMAT_VALID)} | CRAFT_CHECKED=${t.CRAFT_CHECKED ?? 'not_evaluated'} | HUMAN_APPROVED=${t.HUMAN_APPROVED ?? 'not_evaluated'} (requires named human review outside Runtime)`);
  }
  if (Array.isArray(report.errors) && report.errors.length > 0) {
    lines.push(`  Blocking Errors (${report.errors.length}):`);
    for (const err of report.errors) {
      lines.push(wrap(`- [${err.code ?? 'error'}] ${err.field || '/'}: ${err.message ?? ''}`, '    ', WIDTH, wrapOpts));
      if (err.hint) lines.push(wrap(`Hint: ${err.hint}`, '      ', WIDTH, wrapOpts));
    }
  }
  if (isObject(report.craft_check) && Array.isArray(report.craft_check.warnings) && report.craft_check.warnings.length > 0) {
    lines.push(`  CRAFT_CHECKED · Warnings (${report.craft_check.warnings.length}):`);
    for (const cw of report.craft_check.warnings) {
      lines.push(wrap(`- [${cw.code ?? cw.rule_id}] ${cw.field || '/'}: ${cw.message ?? ''}`, '    ', WIDTH, wrapOpts));
    }
  }
  const sysList = report.system_warnings?.warnings ?? [];
  lines.push(`  Tier B · System Warnings (${sysList.length}):${sysList.length === 0 ? ' clean' : ''}`);
  for (const w of sysList) {
    lines.push(wrap(`- [${w.code}] ${w.message}`, '    ', WIDTH, wrapOpts));
  }
  const advList = Array.isArray(report.craft_advisories) ? report.craft_advisories : [];
  lines.push(`  Tier B · Craft Advisories (${advList.length}):${advList.length === 0 ? ' clean' : ''}`);
  for (const a of advList) {
    const loc = a.path ?? a.field ?? (Array.isArray(a.judgment_ids) ? a.judgment_ids.join(', ') : null);
    lines.push(wrap(`- [${a.code}]${loc ? ` ${loc}` : ''}: ${a.message ?? 'craft advisory'}`, '    ', WIDTH, wrapOpts));
  }
  if (isObject(report.closure)) {
    const c = report.closure;
    lines.push(`  Tier B · Mandatory Closure: max ${c.max_closure_judgment_count}/${c.total_judgments} judgments (${Math.round((c.max_catalog_ratio ?? 0) * 100)}%), max hops ${c.max_brake_hops}, max compact floor ~${c.max_estimated_floor_bytes} B (${c.status})`);
    if (isObject(c.joint_blast_radius)) {
      const j2 = c.joint_blast_radius.two_id;
      const j3 = c.joint_blast_radius.three_id;
      const jParts = [];
      if (j2) jParts.push(`2-ID max ${j2.closure_judgment_count}/${c.total_judgments} (~${j2.estimated_floor_bytes} B)`);
      if (j3) jParts.push(`3-ID max ${j3.closure_judgment_count}/${c.total_judgments} (~${j3.estimated_floor_bytes} B)`);
      if (jParts.length) lines.push(`    Joint blast radius: ${jParts.join(' | ')}`);
    }
    for (const cw of c.cascade_warnings ?? []) {
      lines.push(wrap(`- [${cw.code}] ${cw.message}`, '    ', WIDTH, wrapOpts));
    }
    for (const jw of c.joint_warnings ?? []) {
      lines.push(wrap(`- [${jw.code}] ${jw.message}`, '    ', WIDTH, wrapOpts));
    }
    if (Array.isArray(c.top_amplifying_edges) && c.top_amplifying_edges.length > 0) {
      lines.push(`    Top amplifying edges (${c.top_amplifying_edges.length}):`);
      for (const e of c.top_amplifying_edges) {
        const edgeDesc = e.redacted
          ? `[${e.kind}] (redacted; pass --allow-read)`
          : `[${e.kind}] ${e.from ?? '?'} -> ${e.to ?? '?'}${e.relationship_id ? ` (${e.relationship_id})` : ''}`;
        lines.push(wrap(`* ${edgeDesc}: +${e.added_judgments} judgment(s), +${e.added_bytes} B`, '      ', WIDTH, wrapOpts));
      }
    }
    if (typeof c.fix_hint === 'string' && c.fix_hint) {
      lines.push(wrap(`    Fix hint: ${c.fix_hint}`, '    ', WIDTH, wrapOpts));
    }
  }
  if (isObject(report.trace_check)) {
    const tc = report.trace_check;
    lines.push(`  Trace Check [${String(tc.status || 'clean').toUpperCase()}]: ${tc.error_count ?? 0} error(s), ${tc.warning_count ?? 0} warning(s) (examples=${tc.example_count ?? 0}, open_questions=${tc.open_question_judgment_count ?? 0})`);
    for (const tw of tc.warnings ?? []) {
      lines.push(wrap(`- [${tw.code}] ${tw.field ?? '/'}: ${tw.message ?? ''}`, '    ', WIDTH, wrapOpts));
    }
  }
  if (isObject(report.staleness)) {
    const st = report.staleness;
    lines.push(`  Tier C · Staleness Spans (as of ${st.as_of}, >=${st.stale_after_days}d): ${st.signal_count} signal(s)`);
    for (const sig of st.signals ?? []) {
      const spanInfo = Array.isArray(sig.span) ? ` [${sig.span[0]}..${sig.span[1]}]` : (sig.age_days !== undefined ? ` (${sig.age_days}d)` : '');
      lines.push(wrap(`- [${sig.code}] ${sig.field}${spanInfo}${sig.matched_token ? ` -> "${sig.matched_token}"` : ''}`, '    ', WIDTH, wrapOpts));
    }
  }
  if (isObject(report.catalog_preview)) {
    const cp = report.catalog_preview;
    const entries = Array.isArray(cp.entries) ? cp.entries : [];
    const rs = isObject(cp.routing_summary) ? cp.routing_summary : null;
    lines.push(`  Catalog Preview (offline, unattested) — engine=${cp.cue_engine ?? 'unknown'}, when_max=${cp.when_max_weighted_units ?? 12} units`);
    if (isObject(cp.budget)) {
      const b = cp.budget;
      lines.push(`    Budget: ${fmtThousands(b.utf8_bytes)} / ${fmtThousands(b.byte_threshold)} B · ${fmtThousands(b.weighted_units)} / ${fmtThousands(b.unit_threshold)} units (${b.language_profile ?? '?'}${b.exceeds ? ', EXCEEDS' : ''})`);
    }
    for (const entry of entries) {
      const flags = isObject(entry?.flags) ? entry.flags : {};
      const flagTags = [];
      if (flags.has_conflict) flagTags.push('[conflict]');
      if (flags.has_qualify) flagTags.push('[qualify]');
      if (flags.has_exception) flagTags.push('[exception]');
      if (flags.has_boundary && rs?.all_have_boundary !== true) flagTags.push('[boundary]');
      const secPart = entry?.section ? ` [${entry.section}]` : '';
      const whenPart = entry?.when ? ` | [when: ${entry.when}]` : '';
      const flagPart = flagTags.length ? ` ${flagTags.join(' ')}` : '';
      lines.push(wrap(`- ${entry?.judgment_id ?? '?'}${secPart} | ${entry?.focus ?? ''}${whenPart}${flagPart}`, '    ', WIDTH, wrapOpts));
      if (entry?.truncated === true) {
        if (Array.isArray(entry.dropped_terms) && entry.dropped_terms.length > 0) {
          lines.push(wrap(`⚠ dropped: ${entry.dropped_terms.join(', ')}${entry.truncated_tail ? ` (tail: "${entry.truncated_tail}")` : ''}`, '      ', WIDTH, wrapOpts));
        } else if (entry.truncated_tail) {
          lines.push(wrap(`⚠ dropped: ${entry.truncated_tail}`, '      ', WIDTH, wrapOpts));
        }
      }
    }
    if (Array.isArray(cp.defensive_disclaimer_echoes) && cp.defensive_disclaimer_echoes.length > 0) {
      lines.push(`    Defensive disclaimer echoes (${cp.defensive_disclaimer_echoes.length}):`);
      for (const echo of cp.defensive_disclaimer_echoes) {
        const ids = Array.isArray(echo.judgment_ids) ? echo.judgment_ids.join(', ') : '';
        lines.push(wrap(`- ${echo.canonical_pattern ?? '?'} (${echo.repeat_count ?? 0}x${ids ? `: ${ids}` : ''})`, '      ', WIDTH, wrapOpts));
      }
    }
  }
  return lines.join('\n');
}

function renderExportDraft(result, options = {}) {
  if (!isObject(result) || result.status !== 'saved') return renderRejection('export-draft', result, options).trimEnd();
  const lines = [
    `Exported kdna.draft/1 (${pluralJudgments(result.judgment_count ?? 0)}, lossy=${Boolean(result.lossy)}, mode=0600) -> ${result.output?.file ?? '?'}`,
  ];
  if (Array.isArray(result.unrepresentable_features) && result.unrepresentable_features.length > 0) {
    lines.push(`  Lossy features omitted/projected (${result.unrepresentable_features.length}):`);
    for (const u of result.unrepresentable_features) {
      lines.push(wrap(`- [${u.feature}] ${u.field}: ${u.detail}`, '    ', WIDTH, { noWrap: options?.noWrap === true }));
    }
  }
  return lines.join('\n');
}

function renderDraftPatch(result, options = {}) {
  const wrapOpts = { noWrap: options?.noWrap === true };
  if (isObject(result) && result.code === 'KDNA_PATCH_REGRESSION_GUARD') {
    const lines = [
      'draft-patch: BLOCKED KDNA_PATCH_REGRESSION_GUARD (no files written)',
    ];
    if (typeof result.message === 'string' && result.message) {
      lines.push(wrap(result.message, '  ', WIDTH, wrapOpts));
    }
    for (const v of (Array.isArray(result.violations) ? result.violations : [])) {
      lines.push(wrap(formatPatchGuardViolation(v), '  ', WIDTH, wrapOpts));
    }
    if (isObject(result.shrink_audit)) {
      const sa = result.shrink_audit;
      lines.push(
        `  Shrink audit: judgments ${sa.judgment_count?.before ?? '?'}->${sa.judgment_count?.after ?? '?'}`
        + `, conflicts ${sa.conflict_edges?.before ?? '?'}->${sa.conflict_edges?.after ?? '?'}`
        + `, body chars ${sa.total_body_chars?.before ?? '?'}->${sa.total_body_chars?.after ?? '?'} (shrink ${sa.total_body_chars?.shrink_pct ?? 0}%, limit ${sa.max_shrink_pct ?? 40}%)`,
      );
    }
    lines.push(wrap('Next: ' + nextStep('KDNA_PATCH_REGRESSION_GUARD', 'draft-patch'), '', WIDTH, wrapOpts));
    return lines.join('\n');
  }
  if (!isObject(result) || (result.status !== 'saved' && result.status !== 'dry_run')) {
    return renderRejection('draft-patch', result, options).trimEnd();
  }
  const changed = Array.isArray(result.changed_judgment_ids) ? result.changed_judgment_ids : [];
  const downstream = Array.isArray(result.affected_by_change?.direct_downstream) ? result.affected_by_change.direct_downstream : [];
  const propTag = result.applied_proposal_id ? `, proposal=${result.applied_proposal_id}` : '';
  const inPlaceTag = result.in_place ? ', in-place' : '';
  const linTag = result.auto_lineage_added
    ? `, auto_lineage=${result.auto_lineage_added.source_asset_id}@${result.auto_lineage_added.source_version}`
    : '';
  const lines = result.status === 'dry_run'
    ? [
        `Dry-run kdna.draft/1 patch (written=false, ${pluralJudgments(result.judgment_count ?? 0)}, changed=${changed.length}, downstream_affected=${downstream.length}${propTag}${linTag})`,
      ]
    : [
        `Patched kdna.draft/1 (${pluralJudgments(result.judgment_count ?? 0)}, changed=${changed.length}, downstream_affected=${downstream.length}${propTag}${inPlaceTag}${linTag}) -> ${result.output?.file ?? '?'}`,
      ];
  if (result.status === 'dry_run' && changed.length > 0) {
    lines.push(wrap(`  Changed judgments: ${changed.join(', ')}`, '  ', WIDTH, wrapOpts));
  }
  if (result.status === 'dry_run' && Array.isArray(result.field_changes) && result.field_changes.length > 0) {
    lines.push(`  Field changes (${result.field_changes.length}):`);
    for (const fc of result.field_changes.slice(0, 20)) {
      const scope = fc.judgment_id ?? fc.target ?? 'draft';
      const countPart = typeof fc.count === 'number' ? ` (${fc.count})` : '';
      lines.push(wrap(`- [${fc.action ?? 'edit'}] ${scope}.${fc.field ?? '?'}${countPart}`, '    ', WIDTH, wrapOpts));
    }
    if (result.field_changes.length > 20) {
      lines.push(`    (+${result.field_changes.length - 20} more field change(s))`);
    }
  }
  if (isObject(result.shrink_audit) && (result.status === 'dry_run' || isObject(result.regression_overrides))) {
    const sa = result.shrink_audit;
    lines.push(
      `  Shrink audit: judgments ${sa.judgment_count?.before ?? '?'}->${sa.judgment_count?.after ?? '?'}`
      + `, conflicts ${sa.conflict_edges?.before ?? '?'}->${sa.conflict_edges?.after ?? '?'}`
      + `, body chars ${sa.total_body_chars?.before ?? '?'}->${sa.total_body_chars?.after ?? '?'} (shrink ${sa.total_body_chars?.shrink_pct ?? 0}%, limit ${sa.max_shrink_pct ?? 40}%)`,
    );
  }
  if (isObject(result.regression_overrides)) {
    const ro = result.regression_overrides;
    const waivedCount = Array.isArray(ro.waived_violations) ? ro.waived_violations.length : 0;
    lines.push(`  Regression overrides: allow_shrink=${Boolean(ro.allow_shrink)}, allow_drop_brake=${Boolean(ro.allow_drop_brake)}, waived=${waivedCount}`);
  }
  for (const d of downstream) {
    lines.push(`  - downstream ${d.judgment_id} via ${(d.via ?? []).map(v => v.kind).join(', ')}`);
  }
  if (isObject(result.revision_guidance)) {
    const rg = result.revision_guidance;
    lines.push(wrap(`  Revision guidance [${rg.code ?? 'KDNA_REVISION_LINEAGE_MISSING'}]: ${rg.lineage_hint ?? ''}`, '  ', WIDTH, wrapOpts));
  }
  if (result.status === 'dry_run') {
    lines.push('  No files were written (--dry-run).');
  }
  return lines.join('\n');
}

function renderGitSetup(result, options = {}) {
  if (!isObject(result) || (result.status !== 'configured' && result.status !== 'dry_run')) {
    return renderRejection('git-setup', result, options).trimEnd();
  }
  const wrapOpts = { noWrap: options?.noWrap === true };
  const prefix = result.status === 'dry_run' ? 'KDNA Git Setup [DRY RUN]' : 'KDNA Git Setup [CONFIGURED]';
  const lines = [
    `${prefix} — scope=${result.scope ?? 'local'}${result.repo_root ? ` (${result.repo_root})` : ''}`,
  ];
  if (isObject(result.git_config)) {
    for (const [k, v] of Object.entries(result.git_config)) {
      lines.push(wrap(`  git config --${result.scope ?? 'local'} ${k} = ${v}`, '', WIDTH, wrapOpts));
    }
  }
  if (isObject(result.gitattributes)) {
    const ga = result.gitattributes;
    const state = ga.skipped ? 'skipped' : (ga.updated ? 'updated' : 'already configured');
    lines.push(wrap(`  .gitattributes (${state})${ga.file ? `: ${ga.file}` : ''}`, '', WIDTH, wrapOpts));
  }
  return lines.join('\n');
}

function renderActivate(result, options = {}) {
  if (!isObject(result) || (result.status !== 'activated' && result.status !== 'restored')) {
    return renderRejection('activate', result, options).trimEnd();
  }
  const verb = result.status === 'restored' ? 'Restored' : 'Activated';
  const t = result.target ?? {};
  const lines = [
    `${verb} ${t.asset_id ?? '?'}@${t.asset_version ?? '?'} (${t.artifact_digest ?? '?'}) -> ${t.file ?? '?'}`,
  ];
  if (result.previous) {
    lines.push(`  Previous: ${result.previous.asset_version ?? '?'} (${result.previous.artifact_digest ?? '?'}) archived (mode ${result.previous.archive_mode ?? '0400'}) -> ${result.previous.archived_to}`);
  }
  if (result.diff_summary) {
    const ds = result.diff_summary;
    lines.push(`  Diff summary: +${ds.added_judgments ?? 0} / -${ds.removed_judgments ?? 0} / ~${ds.modified_judgments ?? 0} judgments`);
  }
  const warnCount = result.system_warnings?.warning_count ?? 0;
  if (warnCount > 0) {
    lines.push(`  System warnings: ${warnCount}`);
  }
  return lines.join('\n');
}

function renderAttributionCheck(result, options = {}) {
  if (!isObject(result)) return renderRejection('attribution-check', result, options).trimEnd();
  const wrapOpts = { noWrap: options?.noWrap === true };
  if (result.status !== 'valid') {
    const lines = [
      `Attribution check: INVALID (${result.schema ?? 'kdna.attribution/1.0.0'}${result.trace_id ? `, trace=${result.trace_id}` : ''})`,
    ];
    for (const d of result.diagnostics ?? []) {
      lines.push(wrap(`- [${d.code}] ${d.field || '/'}: ${d.message}`, '  ', WIDTH, wrapOpts));
    }
    return lines.join('\n');
  }
  return [
    `Attribution check: VALID (${result.schema}, trace=${result.trace_id}, claim_basis=${result.claim_basis}, bindings=${result.binding_count}, events=${result.event_count}, actionable=${result.actionable_event_count}, receipt_verified=${Boolean(result.receipt_verified)})`,
  ].join('\n');
}

function renderProposalCheck(result, options = {}) {
  if (!isObject(result)) return renderRejection('proposal-check', result, options).trimEnd();
  const wrapOpts = { noWrap: options?.noWrap === true };
  if (result.status !== 'valid') {
    const lines = [
      `Proposal check: INVALID (${result.schema ?? 'kdna.proposal/1.0.0'}${result.proposal_id ? `, id=${result.proposal_id}` : ''})`,
    ];
    for (const d of result.diagnostics ?? []) {
      lines.push(wrap(`- [${d.code}] ${d.field || '/'}: ${d.message}`, '  ', WIDTH, wrapOpts));
    }
    return lines.join('\n');
  }
  const ba = result.base_asset ?? {};
  return `Proposal check: VALID (${result.schema}, id=${result.proposal_id}, base=${ba.asset_id ?? '?'}@${ba.asset_version ?? '?'}, operations=${result.operation_count}, source_label=agent_suggested, auto_apply_allowed=false)`;
}

function renderProposalPack(result, options = {}) {
  if (!isObject(result) || (result.status !== 'saved' && result.status !== 'no_actionable_events')) {
    return renderRejection('proposal-pack', result, options).trimEnd();
  }
  if (result.status === 'no_actionable_events') {
    return `Proposal pack: 0 actionable events (overridden_by_live_fact / gap) in trace "${result.trace_id ?? '?'}"; no proposal files written.`;
  }
  const files = Array.isArray(result.outputs) ? result.outputs.map(o => o.file) : (result.output?.file ? [result.output.file] : []);
  return `Packed ${result.proposal_count ?? files.length} kdna.proposal/1.0.0 envelope(s) (mode 0600, agent_suggested) -> ${files.join(', ')}`;
}

const HUMAN_PROPOSAL_CTRL_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]/gu;
function cleanProposalHumanText(val) {
  return String(val ?? '').replace(HUMAN_PROPOSAL_CTRL_RE, '');
}

function renderProposalApply(result, options = {}) {
  const wrapOpts = { noWrap: options?.noWrap === true };
  if (isObject(result) && result.code === 'KDNA_PROPOSAL_HIGH_RISK_BLOCKED') {
    const reasons = Array.isArray(result.high_risk?.reasons) ? result.high_risk.reasons : [];
    const lines = [
      `proposal-apply: BLOCKED KDNA_PROPOSAL_HIGH_RISK_BLOCKED (no files written, proposal=${cleanProposalHumanText(result.proposal_id ?? '?')})`,
    ];
    if (reasons.length > 0) {
      lines.push(wrap(`  High-risk brakes triggered: ${reasons.map(cleanProposalHumanText).join(', ')}`, '  ', WIDTH, wrapOpts));
    }
    if (result.sanitized_control_chars === true) {
      lines.push(wrap('  WARNING: Unicode Bidi/Tag control characters were detected and stripped from proposal preview text.', '  ', WIDTH, wrapOpts));
    }
    lines.push(wrap('Next: ' + nextStep('KDNA_PROPOSAL_HIGH_RISK_BLOCKED', 'proposal-apply'), '', WIDTH, wrapOpts));
    return lines.join('\n');
  }
  if (isObject(result) && result.code === 'KDNA_PATCH_REGRESSION_GUARD') {
    const lines = [
      'proposal-apply: BLOCKED KDNA_PATCH_REGRESSION_GUARD (no files written)',
    ];
    if (typeof result.message === 'string' && result.message) {
      lines.push(wrap(cleanProposalHumanText(result.message), '  ', WIDTH, wrapOpts));
    }
    for (const v of (Array.isArray(result.violations) ? result.violations : [])) {
      lines.push(wrap(formatPatchGuardViolation(v), '  ', WIDTH, wrapOpts));
    }
    lines.push(wrap('Next: ' + nextStep('KDNA_PATCH_REGRESSION_GUARD', 'proposal-apply'), '', WIDTH, wrapOpts));
    return lines.join('\n');
  }
  if (!isObject(result) || (result.status !== 'saved' && result.status !== 'dry_run')) {
    return renderRejection('proposal-apply', result, options).trimEnd();
  }
  const changed = Array.isArray(result.changed_judgment_ids) ? result.changed_judgment_ids.map(cleanProposalHumanText) : [];
  const pid = cleanProposalHumanText(result.proposal_id ?? '?');
  const risk = result.high_risk ?? {};
  const riskTag = risk.is_high_risk ? `, risk=high (${(risk.reasons ?? []).join(', ')})` : ', risk=standard';
  const linTag = result.auto_lineage_added
    ? `, auto_lineage=${cleanProposalHumanText(result.auto_lineage_added.source_asset_id)}@${cleanProposalHumanText(result.auto_lineage_added.source_version)}`
    : '';
  const lines = result.status === 'dry_run'
    ? [
        `Proposal apply [DRY RUN] (${pid}, written=false, ${pluralJudgments(result.judgment_count ?? 0)}, changed=${changed.length}${riskTag}${linTag})`,
      ]
    : [
        `Applied proposal ${pid} (${pluralJudgments(result.judgment_count ?? 0)}, changed=${changed.length}${result.in_place ? ', in-place' : ''}${riskTag}${linTag}) -> ${cleanProposalHumanText(result.output?.file ?? '?')}`,
      ];
  if (result.sanitized_control_chars === true) {
    const fields = Array.isArray(result.sanitized_control_char_fields) ? result.sanitized_control_char_fields.join(', ') : '';
    lines.push(wrap(`  WARNING: Stripped ${result.sanitized_control_char_count ?? 1} hidden Unicode Bidi/Tag character(s)${fields ? ` in [${cleanProposalHumanText(fields)}]` : ''}.`, '  ', WIDTH, wrapOpts));
  }
  if (result.verified_digest) {
    lines.push(`  Digest verified: ${cleanProposalHumanText(result.verified_digest)}`);
  }
  if (Array.isArray(result.diff_preview) && result.diff_preview.length > 0) {
    lines.push(`  Diff preview (${result.diff_preview.length} operation(s)):`);
    for (const opDiff of result.diff_preview) {
      lines.push(`  - [${cleanProposalHumanText(opDiff.op).toUpperCase()}] ${cleanProposalHumanText(opDiff.target_id)}`);
      for (const f of (Array.isArray(opDiff.fields) ? opDiff.fields : [])) {
        lines.push(`      [${cleanProposalHumanText(f.kind)}] ${cleanProposalHumanText(f.field)}`);
        if (f.before !== null && f.before !== undefined) {
          lines.push(wrap(`        - ${cleanProposalHumanText(f.before)}`, '        ', WIDTH, wrapOpts));
        }
        if (f.after !== null && f.after !== undefined) {
          lines.push(wrap(`        + ${cleanProposalHumanText(f.after)}`, '        ', WIDTH, wrapOpts));
        }
      }
    }
  }
  if (result.status === 'dry_run') {
    const applyHint = risk.is_high_risk
      ? 'No files were written (default --dry-run). Re-run with `--apply --allow-high-risk (--output <next.draft.json> | --in-place)` after reviewing.'
      : 'No files were written (default --dry-run). Re-run with `--apply (--output <next.draft.json> | --in-place)` to apply.';
    lines.push(wrap(`  ${applyHint}`, '  ', WIDTH, wrapOpts));
  }
  return lines.join('\n');
}

function renderPropose(result, options = {}) {
  if (!isObject(result) || result.status !== 'saved') {
    return renderRejection('propose', result, options).trimEnd();
  }
  const ba = result.base_asset ?? {};
  const out = result.output ?? {};
  return [
    `Saved proposal ${result.proposal_id ?? '?'} (${result.schema ?? 'kdna.proposal/1.0.0'}, mode ${out.mode ?? '0600'}, auto_apply_allowed=false) -> ${out.file ?? '?'}`,
    `  Base asset: ${ba.asset_id ?? '?'}@${ba.asset_version ?? '?'} (${ba.artifact_digest ?? '?'})${result.protected_asset ? ' [protected, metadata-only]' : ''}`,
    `  Operations: ${result.operation_count ?? 0} | Next: review with \`kdna proposal-check\` and preview with \`kdna draft-patch <draft.json> --patch ${out.file ?? '<proposal.json>'} --dry-run\`.`,
  ].join('\n');
}

function renderPull(result, options = {}) {
  if (!isObject(result) || result.status !== 'pulled') {
    return renderRejection('pull', result, options).trimEnd();
  }
  const a = result.asset ?? {};
  const o = result.output ?? {};
  const v = result.verified ?? {};
  const slugLabel = a.owner ? `${a.owner}/${a.slug}` : (a.slug ?? a.asset_id ?? '?');
  const langPart = a.lang ? ` [${a.lang}]` : '';
  return [
    `Pulled ${slugLabel}@${a.version ?? '?'}${langPart} -> ${o.file ?? '?'}`,
    `  Asset: ${a.asset_id ?? '?'} (${pluralJudgments(v.judgment_count ?? 0)}, ${o.bytes ?? 0} bytes, mode ${o.mode ?? '0644'})`,
    `  Verified: sha256=${o.sha256 ?? '?'} (sha256_match=${Boolean(v.sha256_match)}, container_admitted=${Boolean(v.container_admitted)})`,
  ].join('\n');
}

function renderHubManifest(result, options = {}) {
  if (!isObject(result) || (result.status !== 'generated' && result.status !== 'saved')) {
    return renderRejection('hub-manifest', result, options).trimEnd();
  }
  const wrapOpts = { noWrap: options?.noWrap === true };
  const entry = result.manifest ?? {};
  const m = result.metrics ?? {};
  const ed = Array.isArray(entry.editions) ? (entry.editions[0] ?? {}) : {};
  const target = `${entry.owner ?? '?'}/${entry.slug ?? '?'}`;
  const header = result.status === 'saved' && result.output?.file
    ? `Saved KDNA Hub manifest (${entry.schema_version ?? 'kdna.hub.entry/1'}) for ${target} -> ${result.output.file}`
    : `Generated KDNA Hub manifest (${entry.schema_version ?? 'kdna.hub.entry/1'}) for ${target}`;
  const lines = [
    header,
    `  Asset: ${entry.asset_id ?? '?'}@${entry.version ?? '?'}${m.asset_uid ? ` (${m.asset_uid})` : ''} | category=${entry.category ?? '?'} | license=${entry.license ?? '?'}`,
    `  Edition [${ed.lang ?? '?'}]: ${ed.filename ?? '?'} (${ed.size_bytes ?? 0} bytes, sha256=${ed.sha256 ?? '?'})`,
    wrap(`  URL: ${ed.url ?? '?'}`, '  ', WIDTH, wrapOpts),
    `  Verified metrics: ${pluralJudgments(m.judgment_count ?? 0)}, ${m.relation_count ?? 0} relation(s) (${m.conflict_count ?? 0} conflict), closure=${m.closure_status ?? '?'} (max=${m.max_closure_judgment_count ?? '?'}, ratio=${m.max_catalog_ratio ?? '?'}), system_warnings=${m.system_warning_count ?? 0}, craft_advisories=${m.craft_advisory_count ?? 0}`,
  ];
  if (m.highest_question) {
    lines.push(wrap(`  Highest question: ${m.highest_question}`, '  ', WIDTH, wrapOpts));
  }
  if (result.status !== 'saved') {
    lines.push(`  Next: Pass --out registry/${entry.owner ?? '<owner>'}/${entry.slug ?? '<slug>'}.json (or pipe --json) to save the PR manifest.`);
  }
  return lines.join('\n');
}

function renderTest(result, options = {}) {
  if (!isObject(result) || (result.status !== 'passed' && result.status !== 'failed')) {
    return renderRejection('test', result, options).trimEnd();
  }
  const wrapOpts = { noWrap: options?.noWrap === true };
  const s = result.summary ?? {};
  const a = result.asset ?? {};
  const suiteLabel = result.suite?.name ? `${result.suite.name} (${result.suite.file})` : (result.suite?.file ?? 'suite');
  const lines = [
    `KDNA Test [${result.status.toUpperCase()}] — ${a.asset_id ?? '?'}@${a.asset_version ?? '?'} (${s.passed ?? 0}/${s.total ?? 0} passed, ${result.duration_ms ?? 0}ms)`,
    `  Suite: ${suiteLabel}`,
  ];
  for (const item of result.assertions ?? []) {
    const mark = item.passed ? 'PASS' : 'FAIL';
    lines.push(wrap(`  [${mark}] (${item.kind}) ${item.name}${item.message ? ` — ${item.message}` : ''}`, '', WIDTH, wrapOpts));
  }
  return lines.join('\n');
}

function renderResolve(result, options = {}) {
  if (!isObject(result) || result.format !== 'kdna.resolve/1') {
    return renderRejection('resolve', result, options).trimEnd();
  }
  const wrapOpts = { noWrap: options?.noWrap === true };
  const layers = Array.isArray(result.layers) ? result.layers : [];
  const effective = Array.isArray(result.effective_judgments) ? result.effective_judgments : [];
  const overridden = Array.isArray(result.overridden_judgments) ? result.overridden_judgments : [];
  const tensions = Array.isArray(result.tensions) ? result.tensions : [];
  const hardConflicts = Array.isArray(result.hard_floor_conflicts) ? result.hard_floor_conflicts : [];
  const hardAdvisories = Array.isArray(result.hard_floor_advisories) ? result.hard_floor_advisories : [];
  const closure = isObject(result.mandatory_brake_closure) ? result.mandatory_brake_closure : null;
  const statusTag = hardConflicts.length > 0
    ? (result.report_only ? 'CONFLICT_REPORTED' : 'HARD_FLOOR_CONFLICT')
    : 'RESOLVED';
  const lines = [
    `KDNA Resolve [${statusTag}] — ${layers.length} layer(s), ${effective.length} effective judgment(s)`,
    'Layers (highest priority first):',
  ];
  for (const l of layers) {
    const floorTag = l.hard_floor ? ' [HARD FLOOR]' : '';
    lines.push(wrap(`  ${l.priority + 1}. ${l.role}${floorTag}: ${l.asset_id ?? '?'}@${l.asset_version ?? '?'} (${pluralJudgments(l.judgment_count ?? 0)}) — ${l.file ?? '?'}`, '', WIDTH, wrapOpts));
  }
  if (hardConflicts.length > 0) {
    lines.push('', `Hard-floor conflicts (${hardConflicts.length}):`);
    for (const c of hardConflicts) {
      lines.push(wrap(`  ! [${c.code ?? 'HARD_FLOOR_CONFLICT'}] (${c.reason ?? 'conflict'}) ${c.message ?? ''}`, '', WIDTH, wrapOpts));
    }
  }
  if (hardAdvisories.length > 0) {
    lines.push('', `Hard-floor advisories (${hardAdvisories.length}, non-blocking):`);
    for (const a of hardAdvisories) {
      lines.push(wrap(`  ~ [${a.code ?? 'HARD_FLOOR_ADVISORY'}] (${a.reason ?? 'advisory'}) ${a.message ?? ''}`, '', WIDTH, wrapOpts));
    }
  }
  if (overridden.length > 0) {
    lines.push('', `Overridden judgments (${overridden.length}):`);
    for (const o of overridden) {
      const diffNote = o.differs ? ` [${(o.changed_fields ?? []).join(', ')}]` : ' [identical]';
      lines.push(wrap(`  - ${o.judgment_id}: layer "${o.layer}" overridden_by "${o.overridden_by}"${diffNote}`, '', WIDTH, wrapOpts));
    }
  }
  if (tensions.length > 0) {
    lines.push('', `Cross-asset tensions & brake edges (${tensions.length}):`);
    for (const t of tensions) {
      lines.push(wrap(`  * [${t.kind}] ${t.message ?? ''}`, '', WIDTH, wrapOpts));
    }
  }
  lines.push('', `Effective judgments (${effective.length}):`);
  for (const j of effective) {
    const floorTag = j.hard_floor ? ' [HARD FLOOR]' : '';
    lines.push(wrap(`  - [${j.source_layer}${floorTag}] ${j.judgment_id}${j.focus ? ' — ' + j.focus : ''}`, '', WIDTH, wrapOpts));
    if (j.statement) lines.push(wrap(`      ${j.statement}`, '', WIDTH, wrapOpts));
    if (j.scope) lines.push(wrap(`      Scope: ${j.scope}`, '', WIDTH, wrapOpts));
    for (const b of j.boundaries ?? []) {
      if (b?.statement) lines.push(wrap(`      Boundary${b.effect ? ' [' + b.effect + ']' : ''}: ${b.statement}`, '', WIDTH, wrapOpts));
    }
    for (const e of j.exceptions ?? []) {
      if (e?.statement) lines.push(wrap(`      Exception: ${e.statement}`, '', WIDTH, wrapOpts));
    }
    for (const m of j.misuse ?? []) {
      if (m?.statement) lines.push(wrap(`      Misuse: ${m.statement}`, '', WIDTH, wrapOpts));
    }
  }
  if (closure) {
    const c = closure.counts ?? {};
    lines.push('', `Mandatory brake closure (${c.total_judgments ?? 0} judgment(s), ${c.total_edges ?? 0} edge(s): support=${c.support ?? 0}, qualify=${c.qualify ?? 0}, conflict=${c.conflict ?? 0}):`);
    if (Array.isArray(closure.closure_judgment_ids) && closure.closure_judgment_ids.length) {
      lines.push(wrap(`  Closure IDs: ${closure.closure_judgment_ids.join(', ')}`, '', WIDTH, wrapOpts));
    }
    for (const edge of closure.edges ?? []) {
      const stmtPart = edge.statement ? ` — ${edge.statement}` : '';
      lines.push(wrap(`  - [${edge.kind}] (${edge.source_layer}) ${edge.from} -> ${edge.to}${stmtPart}`, '', WIDTH, wrapOpts));
    }
  }
  if (result.heuristic_tension_note) {
    lines.push('', wrap(`Note: ${result.heuristic_tension_note}`, '', WIDTH, wrapOpts));
  }
  if (hardConflicts.length > 0 && !result.report_only) {
    lines.push('', wrap('Next: ' + nextStep('KDNA_HARD_FLOOR_CONFLICT', 'resolve'), '', WIDTH, wrapOpts));
  }
  return lines.join('\n');
}

function renderDiffRegressionAudit(report, options = {}) {
  if (!isObject(report) || report.format !== 'kdna.diff.regression-audit/1') {
    return renderRejection('diff', report, options).trimEnd();
  }
  const wrapOpts = { noWrap: options?.noWrap === true };
  const s = isObject(report.summary) ? report.summary : {};
  const b = isObject(report.baseline) ? report.baseline : {};
  const c = isObject(report.candidate) ? report.candidate : {};
  const regs = Array.isArray(report.regressions) ? report.regressions : [];
  const sev = isObject(s.severity_counts) ? s.severity_counts : {};
  const tag = report.status === 'failed'
    ? 'FAILED'
    : (regs.length > 0 ? 'REGRESSIONS_DETECTED' : 'CLEAN');
  const lines = [
    `KDNA Diff Regression Audit [${tag}] — ${regs.length} regression(s) (high=${sev.high ?? 0}, medium=${sev.medium ?? 0}, low=${sev.low ?? 0})`,
    `  Baseline:  ${b.asset_id ?? '?'}@${b.asset_version ?? '?'} (${b.source_kind ?? '?'}${b.file ? `, ${b.file}` : ''})`,
    `  Candidate: ${c.asset_id ?? '?'}@${c.asset_version ?? '?'} (${c.source_kind ?? '?'}${c.file ? `, ${c.file}` : ''})`,
    `  Asset UID match: ${report.asset_uid_match === true ? 'yes' : 'NO (mismatch)'}`,
    `  Judgments:       ${s.baseline_judgments ?? '?'} -> ${s.candidate_judgments ?? '?'} (${formatSignedDelta(s.judgment_delta ?? 0)})`,
    `  Conflict brakes: ${s.baseline_conflict_brakes ?? '?'} -> ${s.candidate_conflict_brakes ?? '?'} (${formatSignedDelta(s.conflict_brake_delta ?? 0)})`,
    `  Catalog bytes:   ${s.baseline_catalog_bytes ?? '?'} -> ${s.candidate_catalog_bytes ?? '?'} B (${formatSignedDelta(s.catalog_bytes_delta ?? 0)} B; limit ${s.catalog_budget_bytes_threshold ?? '?'} B)`,
    `  Closure fan-out: ${s.max_closure_fanout_baseline ?? '?'} -> ${s.max_closure_fanout_candidate ?? '?'} (${formatSignedDelta(s.closure_fanout_delta ?? 0)})`,
  ];
  if (regs.length > 0) {
    lines.push('', `Regressions (${regs.length}):`);
    for (const r of regs) {
      lines.push(wrap(`  ! [${String(r.severity ?? 'medium').toUpperCase()}] (${r.kind ?? r.code ?? 'regression'}) ${r.message ?? ''}`, '', WIDTH, wrapOpts));
    }
  }
  lines.push('', 'Human approval required (human_approval_required=true, action_authorized=false).');
  return lines.join('\n');
}

function renderTriageApply(result, options = {}) {
  const wrapOpts = { noWrap: options?.noWrap === true };
  if (isObject(result) && result.code === 'KDNA_PATCH_REGRESSION_GUARD') {
    const lines = [
      'triage-apply: BLOCKED KDNA_PATCH_REGRESSION_GUARD (no files written)',
    ];
    if (typeof result.message === 'string' && result.message) {
      lines.push(wrap(result.message, '  ', WIDTH, wrapOpts));
    }
    for (const v of (Array.isArray(result.violations) ? result.violations : [])) {
      lines.push(wrap(formatPatchGuardViolation(v), '  ', WIDTH, wrapOpts));
    }
    if (isObject(result.triage_summary)) {
      const ts = result.triage_summary;
      lines.push(`  Triage: adopted=${ts.adopted ?? 0}, revised=${ts.revised ?? 0}, rejected=${ts.rejected ?? 0}, untouched=${ts.untouched ?? 0}`);
    }
    lines.push(wrap('Next: ' + nextStep('KDNA_PATCH_REGRESSION_GUARD', 'triage-apply'), '', WIDTH, wrapOpts));
    return lines.join('\n');
  }
  if (!isObject(result) || !['saved', 'dry_run', 'emitted'].includes(result.status)) {
    return renderRejection('triage-apply', result, options).trimEnd();
  }
  const ts = isObject(result.triage_summary) ? result.triage_summary : {};
  const header = result.status === 'dry_run'
    ? `KDNA Triage Apply [DRY RUN] (written=false, mode=${result.mode ?? 'apply'})`
    : (result.mode === 'emit_patch'
      ? `KDNA Triage Apply [PATCH ${result.status === 'saved' ? 'SAVED' : 'EMITTED'}]${result.output?.file ? ` -> ${result.output.file}` : ''}`
      : `KDNA Triage Apply [SAVED] -> ${result.output?.file ?? '?'}`);
  const lines = [
    header,
    `  Triage summary: total=${ts.total_judgments ?? '?'}, adopted=${ts.adopted ?? 0}, revised=${ts.revised ?? 0}, rejected=${ts.rejected ?? 0}, untouched=${ts.untouched ?? 0}${ts.reviewer ? `, reviewer=${ts.reviewer}` : ''}`,
  ];
  if (typeof result.judgment_count === 'number') {
    lines.push(`  Resulting judgments: ${pluralJudgments(result.judgment_count)}`);
  }
  if (Array.isArray(result.changed_judgment_ids) && result.changed_judgment_ids.length > 0) {
    lines.push(wrap(`  Changed judgments: ${result.changed_judgment_ids.join(', ')}`, '  ', WIDTH, wrapOpts));
  }
  if (isObject(result.regression_overrides)) {
    const ro = result.regression_overrides;
    const waivedCount = Array.isArray(ro.waived_violations) ? ro.waived_violations.length : 0;
    lines.push(`  Regression overrides: allow_shrink=${Boolean(ro.allow_shrink)}, allow_drop_brake=${Boolean(ro.allow_drop_brake)}, waived=${waivedCount}`);
  }
  if (result.status === 'dry_run') {
    lines.push('  No files were written (--dry-run).');
  }
  lines.push('  Human approval required (human_approval_required=true, action_authorized=false).');
  return lines.join('\n');
}

function renderInitWithSuite(result, options = {}) {
  if (!isObject(result) || result.status !== 'saved') {
    return renderRejection('init', result, options).trimEnd();
  }
  const wrapOpts = { noWrap: options?.noWrap === true };
  const files = Array.isArray(result.files) ? result.files : [];
  const lines = [
    `Initialized KDNA starter project (${result.asset_id ?? '?'}@${result.version ?? '?'}${result.asset_uid ? `, uid=${result.asset_uid}` : ''}${result.bilingual ? ', bilingual' : ''})`,
  ];
  for (const f of files) {
    lines.push(wrap(`  + [${f.role ?? 'file'}] ${f.file} (${f.bytes ?? 0} bytes)`, '', WIDTH, wrapOpts));
  }
  if (result.next_steps) {
    lines.push('', wrap(`Next: ${result.next_steps}`, '', WIDTH, wrapOpts));
  }
  return lines.join('\n');
}

function renderDiffRegressionAuditHuman(report, options) { return safe(r => renderDiffRegressionAudit(r, options), report, 'diff'); }
function renderTriageApplyHuman(result, options) { return safe(r => renderTriageApply(r, options), result, 'triage-apply'); }
function renderInitWithSuiteHuman(result, options) { return safe(r => renderInitWithSuite(r, options), result, 'init'); }
function renderProtectHuman(result, options) { return safe(r => renderProtect(r, options), result, 'protect'); }
function renderUnprotectHuman(result, options) { return safe(r => renderUnprotect(r, options), result, 'unprotect'); }
function renderReviewHuman(review) { return safe(renderReviewMarkdown, review, 'review'); }
function renderReviewStageAHuman(report) { return safe(renderReviewStageAMarkdown, report, 'review-stage-a'); }
function renderReviewDiffHuman(report) { return safe(renderReviewDiffMarkdown, report, 'review-diff'); }
function renderLintHuman(report, options) { return safe(r => renderLint(r, options), report, 'lint'); }
function renderExportDraftHuman(result, options) { return safe(r => renderExportDraft(r, options), result, 'export-draft'); }
function renderDraftPatchHuman(result, options) { return safe(r => renderDraftPatch(r, options), result, 'draft-patch'); }
function renderActivateHuman(result, options) { return safe(r => renderActivate(r, options), result, 'activate'); }
function renderAttributionCheckHuman(result, options) { return safe(r => renderAttributionCheck(r, options), result, 'attribution-check'); }
function renderProposalCheckHuman(result, options) { return safe(r => renderProposalCheck(r, options), result, 'proposal-check'); }
function renderProposalPackHuman(result, options) { return safe(r => renderProposalPack(r, options), result, 'proposal-pack'); }
function renderProposalApplyHuman(result, options) { return safe(r => renderProposalApply(r, options), result, 'proposal-apply'); }
function renderProposeHuman(result, options) { return safe(r => renderPropose(r, options), result, 'propose'); }
function renderPullHuman(result, options) { return safe(r => renderPull(r, options), result, 'pull'); }
function renderHubManifestHuman(result, options) { return safe(r => renderHubManifest(r, options), result, 'hub-manifest'); }
function renderTestHuman(result, options) { return safe(r => renderTest(r, options), result, 'test'); }
function renderResolveHuman(result, options) { return safe(r => renderResolve(r, options), result, 'resolve'); }
function renderGitSetupHuman(result, options) { return safe(r => renderGitSetup(r, options), result, 'git-setup'); }

module.exports = {
  wrap,
  REALITY_PRECEDENCE_HEADER,
  ERROR_CODES,
  CODE_NEXT_STEPS,
  pluralJudgments,
  extractReadingSections,
  summarizeDeferredFromIndex,
  renderInspectHuman,
  renderValidateHuman,
  renderValidateInputHuman,
  renderReadHuman,
  renderRejectionHuman,
  renderProtectHuman,
  renderUnprotectHuman,
  renderCreateHuman,
  renderCompileHuman,
  renderDoctorHuman,
  renderExplainHuman,
  renderLintHuman,
  renderExportDraftHuman,
  renderDraftPatchHuman,
  renderActivateHuman,
  renderAttributionCheckHuman,
  renderProposalCheckHuman,
  renderProposalPackHuman,
  renderProposalApplyHuman,
  renderProposeHuman,
  renderPullHuman,
  renderHubManifestHuman,
  renderTestHuman,
  renderResolveHuman,
  renderGitSetupHuman,
  compactReadResult,
  buildReviewDocument,
  renderReviewMarkdown,
  renderReviewHuman,
  renderReviewStageAMarkdown,
  renderReviewStageAHuman,
  renderReviewDiffMarkdown,
  renderReviewDiffHuman,
  renderDiffRegressionAuditHuman,
  renderTriageApplyHuman,
  renderInitWithSuiteHuman,
};
