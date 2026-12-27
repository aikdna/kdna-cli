'use strict';
/*
 * Pure-text Trace-First Taste Crystallization for KDNA Container 0.6.0.
 *
 * Ingests local read-only engineering and editorial traces (Git diffs & ADRs,
 * PR review comments, document redlines, postmortems, Rank 1 live corrections,
 * and structured JSON trace payloads), enforces pure-text hygiene, clusters and
 * reduces claims under strict Rank 1 > Rank 2 > Rank 3 > Rank 4 authority
 * precedence, distills negative-first guardrails + native 0.6.0 contrastive
 * before/after examples (`judgment.example`), runs `lint-core.js` `runTraceCheck`
 * directly in-process (zero duplicated stance/contradiction regexes), and builds
 * a 100% human-sovereign Stage A/B triage packet plus AGENTS.md and OKF v0.3
 * projections.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { FORMAT: DRAFT_FORMAT } = require('./draft.js');
const {
  runTraceCheck,
  classifyStance,
  hasOpposingConceptPair,
  detectExemplarProseContradiction,
  normalizeJudgmentForTrace,
  normalizeForPairCompare,
  meaningfulCharCount,
  extractTopicTokens,
  jaccard,
  PLACEHOLDER_TEXT_RE,
  EXPLICIT_BRAKE_SIGNAL_RE,
  BEFORE_LABEL_RE,
  AFTER_LABEL_RE,
} = require('./lint-core.js');

const SCHEMA_VERSION = 'kdna.trace-crystallization/1';
const TRIAGE_SCHEMA_VERSION = 'kdna.triage-packet/0.1';
const CODE_NON_TEXT_REJECTED = 'KDNA_TRACE_NON_TEXT_REJECTED';
const CODE_NO_PURE_TEXT_TRACES = 'KDNA_TRACE_NO_PURE_TEXT_TRACES';
const CODE_TRACE_CHECK_FAILED = 'KDNA_TRACE_CHECK_FAILED';
const CODE_HUMAN_CONFIRMATION_REQUIRED = 'KDNA_HUMAN_CONFIRMATION_REQUIRED';
const MAX_TRACE_TEXT_CHARS = 1800;
const MAX_GIT_COMMITS_CAP = 80;
const MAX_ADR_FILES = 30;

const AUTHORITY_RANK_FEEDBACK = 1;
const AUTHORITY_RANK_AUTHOR = 2;
const AUTHORITY_RANK_NOTES_TASKS = 3;
const AUTHORITY_RANK_EXTERNAL = 4;

const AUTHORITY_LABELS_ZH = Object.freeze({
  1: 'Rank 1 · 现场纠偏',
  2: 'Rank 2 · 作者原述/精修',
  3: 'Rank 3 · 笔记/任务/Git记录',
  4: 'Rank 4 · 外部资料',
});
const AUTHORITY_LABELS_EN = Object.freeze({
  1: 'Rank 1 · Live Correction',
  2: 'Rank 2 · Author Voice / Curated',
  3: 'Rank 3 · Notes / Tasks / Git',
  4: 'Rank 4 · External Source',
});

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const FORBIDDEN_MEDIA_TYPE_RE = /^(?:audio|video|image)\//i;
const EMBEDDED_BINARY_RE = /\bdata:[^;\s]+;base64,/i;
const LOCAL_ABS_PATH_RE = /(?:\/[Uu]sers\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\[Uu]sers\\[^\\\s]+)/g;
const EXEC_HINT_DIRECT_RE = /(?:^|\s)#!\/|\$\([^)]+\)|(?:^|\s)(?:bash|sh|zsh|dash|powershell|pwsh|cmd)\s+(?:-c|\/c|-command)\b|\|\s*(?:sh|bash|zsh|dash|python3?|node|perl|pwsh|powershell)\b|(?:&&|\|\|)\s*[a-z0-9_./-]+|;\s*(?:rm|curl|wget|bash|sh|python3?|node|perl|nc|chmod|chown|sudo)\b|<script\b|\b(?:eval|exec|execSync|spawnSync|Function)\s*\(/i;
const EXEC_HINT_INLINE_RE = /\|\s*(?:sh|bash)\b|&&|\|\||;\s*rm\b|\b(?:curl|wget)\s+/i;

function hasExecHint(text) {
  const src = String(text || '');
  if (EXEC_HINT_DIRECT_RE.test(src)) return true;
  let pos = 0;
  while (pos < src.length) {
    const open = src.indexOf('`', pos);
    if (open === -1) break;
    const close = src.indexOf('`', open + 1);
    if (close === -1) break;
    if (EXEC_HINT_INLINE_RE.test(src.slice(open + 1, close))) return true;
    pos = close + 1;
  }
  return false;
}
const OPEN_QUESTION_CUE_RE = /(?:\b(?:open\s+question|unresolved|tbd|to\s+be\s+decided|still\s+debating|not\s+decided\s+yet|needs\s+decision|undecided)\b|(?:未决|待定|存疑|尚未定论|待确认|待讨论))/i;
const DECLINED_CUE_RE = /(?:\b(?:explicitly\s+declined|declined\s+to\s+decide|out\s+of\s+scope\s+for\s+now|deferred\s+by)\b|(?:明确拒答|暂不表态|显式拒绝定论))/i;
const NEGATIVE_GUARDRAIL_CUE_RE = /(?:\b(?:never|do\s+not|don't|must\s+not|avoid|forbid|prohibit|ban|stop|reject|anti-?pattern|misuse|boundary|limit|except|unless|instead\s+of|rather\s+than|fail[- ]closed)\b|(?:严禁|禁止|不得|不要|绝不|避免|切忌|反例|误用|边界|例外|除非|而不是|宁可))/i;
const PR_COMMIT_RE = /(?:Merge pull request #\d+|Reviewed-by:|PR #\d+|\(#\d+\))/i;
const CORRECTION_CUE_RE = /(?:不要|不能|严禁|改为|推翻|相反|而非|不是|不再|\binstead\b|\boverride\b|\bno\s+longer\b|\bdeprecated\b|\bdo\s+not\b|\bdon't\b|\bnever\b)/i;

const BINARY_FILE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.icns', '.tiff', '.heic',
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v',
  '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg',
  '.pdf', '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.dmg', '.pkg',
  '.sqlite', '.db', '.wasm', '.so', '.dylib', '.dll', '.exe', '.bin',
  '.woff', '.woff2', '.ttf', '.otf',
]);

const GIT_NOISE_EXACT_BASENAMES = new Set([
  'package-lock.json',
  'cargo.lock',
  'pnpm-lock.yaml',
  'yarn.lock',
  'npm-shrinkwrap.json',
  'poetry.lock',
  'uv.lock',
]);

const GIT_NOISE_DOC_EXTS = new Set(['', '.md', '.markdown', '.txt', '.rst', '.adoc', '.org', '.old', '.bak']);

const CODE_FILE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs',
  '.java', '.kt', '.swift', '.c', '.h', '.cc', '.cpp', '.rb', '.php', '.cs', '.sh', '.sql',
]);

const VERSION_MANIFEST_BASENAMES = new Set([
  'package.json', 'cargo.toml', 'pyproject.toml', 'setup.cfg', 'composer.json',
  'pubspec.yaml', 'version', 'version.txt', 'public-contract-binding.json',
  'stable-release-profile.json', 'inventory.json', 'npm-file-allowlist.json',
]);

function isGitDiffNoiseFile(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').trim();
  if (!norm) return false;
  const base = path.posix.basename(norm).toLowerCase();
  if (GIT_NOISE_EXACT_BASENAMES.has(base)) return true;
  const ext = path.posix.extname(base);
  if ((base === 'changelog' || base.startsWith('changelog.') || base.startsWith('changelog-') || base.startsWith('changelog_')) && !CODE_FILE_EXTENSIONS.has(ext)) {
    return true;
  }
  if ((base === 'history' || base.startsWith('history.') || base.startsWith('history-') || base.startsWith('history_')) && GIT_NOISE_DOC_EXTS.has(ext)) {
    return true;
  }
  return false;
}

function isReleaseBumpCommitSubject(subject) {
  const s = String(subject || '').trim().toLowerCase();
  if (!s) return false;
  if (s === 'chore(release)' || s.startsWith('chore(release):') || s.startsWith('chore(release)!:') || s.startsWith('chore(release) ')) {
    return true;
  }
  if (s.startsWith('release:') || s.startsWith('release!:')) {
    return true;
  }
  if (s.startsWith('release(')) {
    const close = s.indexOf(')');
    if (close > 8 && close < 48 && (s[close + 1] === ':' || (s[close + 1] === '!' && s[close + 2] === ':'))) {
      return true;
    }
  }
  if (/^(?:bump\s+version|version\s+bump|release\s+v?\d+\.\d+\.\d+|v?\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?)(?:\s|$|:)/.test(s)) {
    return true;
  }
  return false;
}

function isVersionMetadataLine(line) {
  const t = String(line || '').trim();
  if (!t) return true;
  if (/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(t)) return true;
  const colon = t.indexOf(':');
  const eq = t.indexOf('=');
  const sep = colon !== -1 && (eq === -1 || colon < eq) ? colon : eq;
  if (sep <= 0 || sep > 64) return false;
  const rawKey = t.slice(0, sep).trim().replace(/^["']|["']$/g, '').toLowerCase();
  const rawVal = t.slice(sep + 1).trim().replace(/,$/, '').trim().replace(/^["']|["']$/g, '');
  if (!rawVal) return false;
  if (rawKey === 'version' || rawKey === 'app_version' || rawKey === 'asset_version' || rawKey === 'tag_name') {
    return /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(rawVal);
  }
  if (rawKey === 'base_commit' || rawKey === 'sha256' || rawKey === 'commit' || rawKey === 'tar_sha256') {
    return /^(?:sha256:)?[0-9a-f]{40,64}$/.test(rawVal);
  }
  if (rawKey === 'tracked_count' || rawKey === 'bytes') {
    return /^\d+$/.test(rawVal);
  }
  if (/^[~^=<>]{0,2}v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(rawVal)) {
    return true;
  }
  return false;
}

function isVersionOnlyDiffFile(pf) {
  const norm = String(pf?.path || '').replace(/\\/g, '/').trim();
  if (!norm) return false;
  const base = path.posix.basename(norm).toLowerCase();
  if (!VERSION_MANIFEST_BASENAMES.has(base)) return false;
  const lines = [
    ...String(pf?.removed || '').split(/\r?\n/),
    ...String(pf?.added || '').split(/\r?\n/),
  ].map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) return true;
  return lines.every(isVersionMetadataLine);
}

// ---- Shared Pure-Text Primitives ---------------------------------------------------

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const textOf = v => (typeof v === 'string' ? v.trim() : '');
const sha256Text = s => 'sha256:' + createHash('sha256').update(String(s), 'utf8').digest('hex');

function isValidCalendarDate(value) {
  if (typeof value !== 'string' || !DATE_ONLY_RE.test(value)) return false;
  const dt = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === value;
}

function nowUtcIso(override = null) {
  if (typeof override === 'string') {
    const trimmed = override.trim();
    if (ISO_UTC_RE.test(trimmed) && isValidCalendarDate(trimmed.slice(0, 10))) {
      const ms = Date.parse(trimmed);
      if (Number.isFinite(ms)) return trimmed;
    }
  }
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function todayYmd(nowIso = null) {
  return nowUtcIso(nowIso).slice(0, 10);
}

function coerceUtcIso(raw, fallback) {
  const txt = textOf(raw);
  if (!txt) return fallback;
  const ms = Date.parse(txt);
  if (!Number.isFinite(ms)) return fallback;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function isCoreIdentifier(value) {
  if (typeof value !== 'string' || !value.trim() || CONTROL_CHAR_RE.test(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) return false;
  }
  return Buffer.byteLength(value, 'utf8') <= 256;
}

function trimSlugEdges(value) {
  let start = 0;
  let end = value.length;
  while (start < end && (value[start] === '.' || value[start] === '_' || value[start] === '-')) start += 1;
  while (end > start && (value[end - 1] === '.' || value[end - 1] === '_' || value[end - 1] === '-')) end -= 1;
  return value.slice(start, end);
}

function slugifyId(raw, fallback = 'trace-taste') {
  const low = trimSlugEdges(
    textOf(raw)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/-{2,}/g, '-'),
  );
  const chosen = low && SLUG_RE.test(low) ? low : fallback;
  return chosen.slice(0, 64);
}

function sanitizeLocator(raw, fallback = 'local-trace') {
  const cleaned = textOf(raw)
    .replace(LOCAL_ABS_PATH_RE, '<workspace>')
    .replace(/\\/g, '/')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  return cleaned || fallback;
}

function truncateText(text, maxChars = MAX_TRACE_TEXT_CHARS) {
  const cleaned = textOf(text);
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, Math.max(0, maxChars - 3)).trimEnd() + '...';
}

function normalizeWs(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function checkPureTextPayload({ text = '', mediaType = '', pathHint = '' } = {}) {
  const mt = textOf(mediaType).toLowerCase();
  if (mt && FORBIDDEN_MEDIA_TYPE_RE.test(mt)) {
    return `non-text media_type rejected: ${mt}`;
  }
  const ext = pathHint ? path.extname(String(pathHint)).toLowerCase() : '';
  if (ext && BINARY_FILE_EXTENSIONS.has(ext)) {
    return `binary/media file extension rejected: ${ext}`;
  }
  if (String(text || '').includes('\0')) {
    return 'binary NUL byte detected in trace payload';
  }
  if (EMBEDDED_BINARY_RE.test(String(text || ''))) {
    return 'embedded base64 binary data URI rejected';
  }
  return null;
}

function firstQuestionOrLine(text, fallback) {
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    if (line.includes('?') || line.includes('？')) {
      return truncateText(line.trim(), 220);
    }
  }
  return truncateText(lines.length ? textOf(lines[0]) : '', 220) || fallback;
}

function assignAuthorityRank({ origin = null, ownership = null, explicitRank = null } = {}) {
  if (Number.isInteger(explicitRank) && explicitRank >= 1 && explicitRank <= 4) {
    return explicitRank;
  }
  const orig = textOf(origin).toLowerCase();
  const own = textOf(ownership).toLowerCase();
  if (['feedback', 'correction', 'author_override', 'live_correction'].includes(orig)) {
    return AUTHORITY_RANK_FEEDBACK;
  }
  if (own === 'research' || ['url', 'public_search', 'external', 'web'].includes(orig)) {
    return AUTHORITY_RANK_EXTERNAL;
  }
  if (['voice', 'interview', 'git_adr', 'adr', 'curated'].includes(orig)) {
    return AUTHORITY_RANK_AUTHOR;
  }
  if (['record', 'notes', 'note', 'work_session', 'git_commit', 'git_pr', 'git_diff'].includes(orig)) {
    return AUTHORITY_RANK_NOTES_TASKS;
  }
  if (own === 'works' && ['file', 'paste', 'obsidian', 'feishu', 'works'].includes(orig)) {
    return AUTHORITY_RANK_AUTHOR;
  }
  return AUTHORITY_RANK_NOTES_TASKS;
}

function authorityLabel(rank, lang = 'en') {
  const table = textOf(lang).toLowerCase().startsWith('zh') ? AUTHORITY_LABELS_ZH : AUTHORITY_LABELS_EN;
  return table[Number(rank)] ?? table[3];
}

function dedupStrings(list, limit = 32) {
  const seen = new Set();
  const out = [];
  for (const item of list ?? []) {
    const clean = textOf(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function buildOpenQuestionNote({
  rawId,
  question,
  state,
  recordedAt,
  scopeNote = '',
  sourceRefs = null,
  contextNote = '',
  declinedBy = null,
  declinedAt = null,
  declineNote = '',
  conflictingSourceRefs = null,
  conflictSummary = '',
  relatedJudgmentIds = null,
}) {
  const q = truncateText(question, MAX_TRACE_TEXT_CHARS);
  if (!q || !['open', 'declined', 'conflicted'].includes(state)) return null;
  const oqId = String(rawId || '').startsWith('oq:') ? String(rawId) : `oq:${slugifyId(rawId, 'item')}`;
  const recTs = coerceUtcIso(recordedAt, nowUtcIso());

  let basis;
  if (state === 'open') {
    basis = { kind: 'open' };
    if (textOf(contextNote)) basis.context_note = truncateText(contextNote, 600);
    const refs = dedupStrings((sourceRefs ?? []).filter(r => isCoreIdentifier(textOf(r))), 32);
    if (refs.length) basis.source_refs = refs;
  } else if (state === 'declined') {
    const decBy = isCoreIdentifier(declinedBy) ? declinedBy : 'author';
    basis = { kind: 'declined', declined_by: decBy, declined_at: coerceUtcIso(declinedAt, recTs) };
    if (textOf(declineNote)) basis.decline_note = truncateText(declineNote, 600);
  } else {
    const refs = dedupStrings((conflictingSourceRefs ?? []).filter(r => isCoreIdentifier(textOf(r))), 32);
    if (refs.length < 2) {
      return buildOpenQuestionNote({
        rawId: oqId,
        question: q,
        state: 'open',
        recordedAt: recTs,
        scopeNote,
        sourceRefs: refs.length ? refs : sourceRefs,
        contextNote: conflictSummary || contextNote,
        relatedJudgmentIds,
      });
    }
    basis = {
      kind: 'conflicted',
      conflicting_source_refs: refs,
      conflict_summary: truncateText(conflictSummary || 'Conflicting positions across cited traces.', 600),
    };
  }

  const item = {
    id: oqId,
    question: q,
    state,
    basis,
    recorded_at: recTs,
    excluded_from_relationships: true,
  };
  if (textOf(scopeNote)) item.scope_note = truncateText(scopeNote, 400);
  if (Array.isArray(relatedJudgmentIds)) {
    const clean = dedupStrings(relatedJudgmentIds.filter(r => isCoreIdentifier(textOf(r))), 32);
    if (clean.length) item.related_judgment_ids = clean;
  }
  return item;
}

function normalizePremiseNote(raw, { defaultId, defaultAsOf }) {
  if (!isObj(raw)) return null;
  const premise = truncateText(textOf(raw.premise), 600);
  const verifyHint = truncateText(textOf(raw.verify_hint), 600);
  if (!premise || !verifyHint || hasExecHint(verifyHint)) return null;
  const asOf = textOf(raw.as_of);
  const stale = textOf(raw.stale_behavior) || 'yield_to_live_fact';
  const pid = textOf(raw.id) || defaultId;
  const out = {
    id: pid.startsWith('prem:') ? pid : `prem:${slugifyId(pid, 'item')}`,
    premise,
    as_of: isValidCalendarDate(asOf) ? asOf : defaultAsOf,
    verify_hint: verifyHint,
    stale_behavior: ['yield_to_live_fact', 'flag_and_ask'].includes(stale) ? stale : 'yield_to_live_fact',
  };
  if (textOf(raw.judgment_id)) out.judgment_id = textOf(raw.judgment_id);
  return out;
}

// ---- Pure-Text Trace Ingestion -----------------------------------------------------

function makeTraceRecord({
  digestSeed,
  traceKind,
  origin,
  authorityRank,
  title,
  sourceRef,
  sourceIdentity,
  sourceKind = '',
  anchor = '',
  recordedAt,
  context,
  before,
  after,
  rationale,
  rawText,
  mediaType,
  locatorNote,
  traceId = '',
  artifactAnchor = null,
  boundariesHint = '',
  misuseHint = null,
  premiseHint = null,
  focusHint = '',
  statementHint = '',
}) {
  const digest = sha256Text(digestSeed);
  const resolvedAnchor = sanitizeLocator(anchor || locatorNote || sourceIdentity, '');
  const resolvedSourceKind = textOf(sourceKind || traceKind);
  const rec = {
    trace_id: traceId || `trace-${digest.split(':').pop().slice(0, 12)}`,
    trace_kind: traceKind,
    origin,
    authority_rank: authorityRank,
    title,
    source_ref: sourceRef,
    source_identity: sanitizeLocator(sourceIdentity),
    ...(resolvedSourceKind ? { source_kind: resolvedSourceKind } : {}),
    ...(resolvedAnchor ? { anchor: resolvedAnchor } : {}),
    recorded_at: recordedAt,
    context,
    rejected_before: truncateText(before),
    accepted_after: truncateText(after),
    rationale: truncateText(rationale),
    raw_text: rawText,
    artifact_anchor: isObj(artifactAnchor) ? artifactAnchor : {
      media_type: mediaType || 'text/plain',
      digest,
      locator_note: sanitizeLocator(locatorNote),
    },
    boundaries_hint: boundariesHint,
    misuse_hint: Array.isArray(misuseHint) ? misuseHint : [],
  };
  if (isObj(premiseHint)) rec.premise_hint = premiseHint;
  if (focusHint) rec.focus_hint = focusHint;
  if (statementHint) rec.statement_hint = statementHint;
  return rec;
}

function parseUnifiedDiffFiles(diffText, { maxFileChars = Infinity, skipNoiseFiles = false, onSkippedNoise = null } = {}) {
  const files = [];
  let curPath = '';
  let isBinary = false;
  let isNoise = false;
  let removed = [];
  let added = [];
  let hunks = [];
  let fileChars = 0;

  const flush = () => {
    if (curPath && isNoise) {
      if (typeof onSkippedNoise === 'function') onSkippedNoise(curPath);
    } else if (curPath && !isBinary && (removed.length || added.length)) {
      files.push({
        path: curPath,
        hunks: [...hunks],
        removed: removed.join('\n').trim(),
        added: added.join('\n').trim(),
      });
    }
    curPath = '';
    isBinary = false;
    isNoise = false;
    removed = [];
    added = [];
    hunks = [];
    fileChars = 0;
  };

  for (const line of String(diffText || '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      flush();
      curPath = '';
      if (line.startsWith('diff --git a/')) {
        const splitIdx = line.indexOf(' b/', 13);
        if (splitIdx !== -1) curPath = line.slice(splitIdx + 3).trim();
      }
      isBinary = BINARY_FILE_EXTENSIONS.has(path.extname(curPath).toLowerCase());
      isNoise = skipNoiseFiles && isGitDiffNoiseFile(curPath);
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      isBinary = true;
    } else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const cand = line.slice(4).trim().replace(/^[ab]\//, '');
      if (cand !== '/dev/null' && (line.startsWith('+++ ') || !curPath)) {
        curPath = cand;
        isBinary = isBinary || BINARY_FILE_EXTENSIONS.has(path.extname(curPath).toLowerCase());
        isNoise = isNoise || (skipNoiseFiles && isGitDiffNoiseFile(curPath));
      }
    } else if (isBinary || isNoise) {
      continue;
    } else if (line.startsWith('@@ ')) {
      hunks.push(line.trim());
    } else if (line.startsWith('-') && !line.startsWith('--- ')) {
      if (fileChars < maxFileChars) {
        const content = line.slice(1);
        removed.push(content);
        fileChars += content.length + 1;
      }
    } else if (line.startsWith('+') && !line.startsWith('+++ ')) {
      if (fileChars < maxFileChars) {
        const content = line.slice(1);
        added.push(content);
        fileChars += content.length + 1;
      }
    }
  }
  flush();
  return files;
}

function isCodeFenceLine(trimmed) {
  return trimmed.startsWith('```') || trimmed.startsWith('~~~');
}

function parseLeadingYamlFrontmatter(text) {
  const lines = String(text || '').split(/\r?\n/);
  if (lines.length < 3 || lines[0].trim() !== '---') {
    return { meta: null, body: String(text || ''), bodyStartLine: 1 };
  }
  let closeIdx = -1;
  const maxScan = Math.min(lines.length, 60);
  for (let i = 1; i < maxScan; i += 1) {
    const t = lines[i].trim();
    if (t === '---' || t === '...') {
      closeIdx = i;
      break;
    }
  }
  if (closeIdx === -1) {
    return { meta: null, body: String(text || ''), bodyStartLine: 1 };
  }
  const meta = Object.create(null);
  let kvCount = 0;
  for (let i = 1; i < closeIdx; i += 1) {
    const ln = lines[i];
    const trimmed = ln.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = ln.indexOf(':');
    if (colon <= 0) {
      // Allow YAML list items under a key without failing frontmatter detection
      if (trimmed.startsWith('- ')) continue;
      return { meta: null, body: String(text || ''), bodyStartLine: 1 };
    }
    const key = ln.slice(0, colon).trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,40}$/.test(key)) {
      return { meta: null, body: String(text || ''), bodyStartLine: 1 };
    }
    let val = ln.slice(colon + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[key] = val;
    kvCount += 1;
  }
  if (kvCount === 0) {
    return { meta: null, body: String(text || ''), bodyStartLine: 1 };
  }
  return {
    meta,
    body: lines.slice(closeIdx + 1).join('\n'),
    bodyStartLine: closeIdx + 2,
  };
}

function parseAtxHeading(trimmed) {
  if (!trimmed.startsWith('#')) return null;
  let level = 0;
  while (level < trimmed.length && trimmed.charCodeAt(level) === 35 /* '#' */ && level <= 6) {
    level += 1;
  }
  if (level < 1 || level > 6 || level >= trimmed.length || trimmed[level] !== ' ') return null;
  let title = trimmed.slice(level + 1).trim();
  while (title.endsWith('#')) title = title.slice(0, -1).trimEnd();
  if (!title) return null;
  return { level, title };
}

function splitMarkdownSections(text) {
  const { meta, body, bodyStartLine } = parseLeadingYamlFrontmatter(text);
  const lines = String(body || '').split(/\r?\n/);

  // First split by horizontal rules `---` outside code fences (preserves existing redline format).
  const ruleChunks = [];
  let curLines = [];
  let curStart = bodyStartLine;
  let inFence = false;
  let fenceChar = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (isCodeFenceLine(trimmed)) {
      const ch = trimmed[0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      curLines.push(line);
      continue;
    }
    if (!inFence && trimmed.length >= 3 && /^-+$/.test(trimmed)) {
      const joined = curLines.join('\n').trim();
      if (joined) ruleChunks.push({ text: joined, startLine: curStart });
      curLines = [];
      curStart = bodyStartLine + i + 1;
    } else {
      if (curLines.length === 0) curStart = bodyStartLine + i;
      curLines.push(line);
    }
  }
  const tailJoined = curLines.join('\n').trim();
  if (tailJoined) ruleChunks.push({ text: tailJoined, startLine: curStart });

  // Within each chunk, split cleanly on Markdown headings (# / ## / ### / ####) outside code fences
  // so multi-section documents without `---` dividers never drop sections silently.
  const sections = [];
  for (const chunk of ruleChunks) {
    const chunkLines = chunk.text.split(/\r?\n/);
    const headingStack = [];
    let activeHeading = null;
    let activePath = '';
    let activeStart = chunk.startLine;
    let bodyBuf = [];
    let chunkFence = false;
    let chunkFenceChar = '';
    let sawHeading = false;

    const flushSection = () => {
      const sectionBody = bodyBuf.join('\n').trim();
      if (!sectionBody) return;
      sections.push({
        heading: activeHeading,
        headingPath: activePath || activeHeading || '',
        startLine: activeStart,
        body: sectionBody,
        raw: activeHeading ? `${activeHeading}\n${sectionBody}` : sectionBody,
      });
    };

    for (let i = 0; i < chunkLines.length; i += 1) {
      const line = chunkLines[i];
      const trimmed = line.trim();
      if (isCodeFenceLine(trimmed)) {
        const ch = trimmed[0];
        if (!chunkFence) {
          chunkFence = true;
          chunkFenceChar = ch;
        } else if (ch === chunkFenceChar) {
          chunkFence = false;
          chunkFenceChar = '';
        }
        bodyBuf.push(line);
        continue;
      }
      const h = !chunkFence ? parseAtxHeading(trimmed) : null;
      if (h && h.level <= 4) {
        flushSection();
        sawHeading = true;
        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= h.level) {
          headingStack.pop();
        }
        headingStack.push(h);
        activeHeading = h.title;
        activePath = headingStack.map(item => item.title).join(' > ');
        activeStart = chunk.startLine + i;
        bodyBuf = [];
      } else {
        if (bodyBuf.length === 0 && !activeHeading) activeStart = chunk.startLine + i;
        bodyBuf.push(line);
      }
    }
    flushSection();
    if (!sawHeading && sections.length === 0 && chunk.text.trim()) {
      sections.push({
        heading: null,
        headingPath: '',
        startLine: chunk.startLine,
        body: chunk.text.trim(),
        raw: chunk.text.trim(),
      });
    }
  }

  return { meta, sections };
}

function splitMarkdownRuleBlocks(text) {
  return splitMarkdownSections(text).sections.map(s => s.raw);
}

function extractSuggestionBlock(body) {
  const src = String(body || '');
  const lower = src.toLowerCase();
  const start = lower.indexOf('```suggestion');
  if (start === -1) return { suggestion: '', remainder: src };
  const lineEnd = src.indexOf('\n', start + 13);
  if (lineEnd === -1) return { suggestion: '', remainder: src };
  const close = src.indexOf('```', lineEnd + 1);
  if (close === -1) return { suggestion: '', remainder: src };
  const suggestion = src.slice(lineEnd + 1, close).trim();
  // Remove all ```suggestion...``` blocks in a single linear pass
  let out = '';
  let cursor = 0;
  while (cursor < src.length) {
    const idx = lower.indexOf('```suggestion', cursor);
    if (idx === -1) {
      out += src.slice(cursor);
      break;
    }
    const endFence = src.indexOf('```', idx + 13);
    if (endFence === -1) {
      out += src.slice(cursor);
      break;
    }
    out += src.slice(cursor, idx);
    cursor = endFence + 3;
  }
  return { suggestion, remainder: out.trim() };
}

const BEFORE_LINE_LABELS = new Set(['before', 'rejected', 'old', '原稿', '改前']);
const AFTER_LINE_LABELS = new Set(['after', 'accepted', 'new', '定稿', '改后']);
const WHY_LINE_LABELS = new Set(['why', 'reason', 'contrast', 'note', '原因', '说明']);

function matchLabeledLine(line, labels) {
  const trimmed = String(line || '').trimStart();
  const colonAscii = trimmed.indexOf(':');
  const colonFull = trimmed.indexOf('：');
  let sep = -1;
  if (colonAscii !== -1 && colonFull !== -1) sep = Math.min(colonAscii, colonFull);
  else sep = Math.max(colonAscii, colonFull);
  if (sep <= 0 || sep > 24) return null;
  const label = trimmed.slice(0, sep).trimEnd().toLowerCase();
  if (!labels.has(label)) return null;
  return trimmed.slice(sep + 1).trimStart();
}

function extractBeforeAfterFromText(text) {
  const raw = String(text || '');
  // 1. Line-by-line Before / After / Why blocks (zero-regex O(n) scan)
  const lines = raw.split(/\r?\n/);
  let section = null;
  const beforeLines = [];
  const afterLines = [];
  const whyLines = [];
  for (const line of lines) {
    if (section === null) {
      const val = matchLabeledLine(line, BEFORE_LINE_LABELS);
      if (val !== null) {
        section = 'before';
        beforeLines.push(val);
      }
      continue;
    }
    if (section === 'before') {
      const val = matchLabeledLine(line, AFTER_LINE_LABELS);
      if (val !== null) {
        section = 'after';
        afterLines.push(val);
      } else {
        beforeLines.push(line);
      }
      continue;
    }
    if (section === 'after') {
      const val = matchLabeledLine(line, WHY_LINE_LABELS);
      if (val !== null) {
        section = 'why';
        whyLines.push(val);
      } else {
        afterLines.push(line);
      }
      continue;
    }
    whyLines.push(line);
  }
  const labeledBefore = beforeLines.join('\n').trim();
  const labeledAfter = afterLines.join('\n').trim();
  if (labeledBefore && labeledAfter) {
    return { before: labeledBefore, after: labeledAfter, rationale: whyLines.join('\n').trim() };
  }

  // 2. Markdown strikethrough redline: ~~before~~ -> **after** (or rest of line)
  let strikePos = 0;
  while (strikePos < raw.length) {
    const open = raw.indexOf('~~', strikePos);
    if (open === -1) break;
    const close = raw.indexOf('~~', open + 2);
    if (close === -1) break;
    const beforeVal = raw.slice(open + 2, close).trim();
    let p = close + 2;
    while (p < raw.length && /\s/.test(raw[p])) p += 1;
    let arrowLen = 0;
    if (raw.startsWith('->', p) || raw.startsWith('=>', p)) arrowLen = 2;
    else if (raw.startsWith('→', p)) arrowLen = 1;
    if (beforeVal && arrowLen > 0) {
      let q = p + arrowLen;
      while (q < raw.length && /\s/.test(raw[q])) q += 1;
      let afterVal = '';
      let matchEnd = q;
      if (raw.startsWith('**', q)) {
        const boldEnd = raw.indexOf('**', q + 2);
        if (boldEnd !== -1) {
          afterVal = raw.slice(q + 2, boldEnd).trim();
          matchEnd = boldEnd + 2;
        }
      }
      if (!afterVal) {
        const nl = raw.indexOf('\n', q);
        matchEnd = nl === -1 ? raw.length : nl;
        afterVal = raw.slice(q, matchEnd).trim();
      }
      if (afterVal) {
        const rem = (raw.slice(0, open) + '\n' + raw.slice(matchEnd)).trim();
        return { before: beforeVal, after: afterVal, rationale: rem };
      }
    }
    strikePos = close + 2;
  }

  // 3. CriticMarkup redline: [-before-]{+after+}
  let brPos = 0;
  while (brPos < raw.length) {
    const open = raw.indexOf('[-', brPos);
    if (open === -1) break;
    const close = raw.indexOf('-]', open + 2);
    if (close === -1) break;
    let p = close + 2;
    while (p < raw.length && /\s/.test(raw[p])) p += 1;
    if (raw.startsWith('{+', p)) {
      const endPlus = raw.indexOf('+}', p + 2);
      if (endPlus !== -1) {
        const beforeVal = raw.slice(open + 2, close).trim();
        const afterVal = raw.slice(p + 2, endPlus).trim();
        if (beforeVal && afterVal) {
          const rem = (raw.slice(0, open) + '\n' + raw.slice(endPlus + 2)).trim();
          return { before: beforeVal, after: afterVal, rationale: rem };
        }
      }
    }
    brPos = close + 2;
  }

  return { before: '', after: '', rationale: raw.trim() };
}

function runGitSafe(repoRoot, args, timeoutMs = 20000) {
  return execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', repoRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
    timeout: timeoutMs,
  });
}

function extractGitDiffTraces(repoPath, {
  maxCommits = 20,
  since = null,
  maxPatchChars = 8000,
  defaultRecordedAt = null,
  includeAdrs = true,
  includeNoise = false,
} = {}) {
  const root = path.resolve(String(repoPath || ''));
  let stat;
  try {
    stat = fs.statSync(root);
  } catch {
    return { ok: false, code: 'KDNA_GIT_REPO_NOT_FOUND', error: `directory not found: ${sanitizeLocator(String(repoPath || ''))}` };
  }
  if (!stat.isDirectory()) {
    return { ok: false, code: 'KDNA_GIT_REPO_NOT_FOUND', error: `not a directory: ${sanitizeLocator(String(repoPath || ''))}` };
  }

  let inside = '';
  try {
    inside = runGitSafe(root, ['rev-parse', '--is-inside-work-tree'], 10000).trim().toLowerCase();
  } catch (err) {
    const code = err?.code === 'ENOENT' ? 'KDNA_GIT_UNAVAILABLE' : 'KDNA_GIT_NOT_A_REPO';
    return { ok: false, code, error: `not a git repository: ${sanitizeLocator(String(repoPath || ''))}` };
  }
  if (inside !== 'true') {
    return { ok: false, code: 'KDNA_GIT_NOT_A_REPO', error: `not a git repository: ${sanitizeLocator(String(repoPath || ''))}` };
  }

  const limit = Math.max(1, Math.min(Number.isInteger(maxCommits) ? maxCommits : 20, MAX_GIT_COMMITS_CAP));
  const recSep = '\x1e';
  const fieldSep = '\x1f';
  const fmt = `${recSep}%H${fieldSep}%cI${fieldSep}%an${fieldSep}%s${fieldSep}%b${fieldSep}`;
  const logArgs = ['log', `-n${limit}`, '--no-color', '--no-ext-diff', '--no-renames', '-p', '--unified=1', `--format=${fmt}`];

  const sinceText = textOf(since);
  if (sinceText) {
    if (sinceText.startsWith('-')) {
      return { ok: false, code: 'KDNA_ARGUMENT_INVALID', error: '--since value must not start with "-".' };
    }
    // If `--since` resolves as a git revision ref, inspect `<ref>..HEAD`; otherwise treat as git `--since=<date>`.
    let isRef = false;
    try {
      runGitSafe(root, ['rev-parse', '--verify', '--end-of-options', `${sinceText}^{commit}`], 5000);
      isRef = true;
    } catch {
      isRef = false;
    }
    if (isRef) {
      logArgs.push(`${sinceText}..HEAD`);
    } else {
      logArgs.push(`--since=${sinceText}`);
    }
  }

  let stdout = '';
  try {
    stdout = runGitSafe(root, logArgs, 20000);
  } catch (err) {
    // Empty git repo with zero commits returns exit 128 on git log; treat cleanly if no commits
    const stderr = String(err?.stderr || '');
    if (!/does not have any commits yet/i.test(stderr)) {
      return { ok: false, code: 'KDNA_GIT_DIFF_FAILED', error: `git diff log failed: ${stderr.trim() || err.message}` };
    }
  }

  const repoName = path.basename(root) || 'repo';
  const fallbackTs = nowUtcIso(defaultRecordedAt);
  const traces = [];
  const rejected = [];
  const skippedNoise = [];

  if (stdout) {
    for (const rawRec of stdout.split(recSep)) {
      if (!rawRec.trim()) continue;
      const parts = rawRec.split(fieldSep);
      if (parts.length < 6) continue;
      const fullSha = parts[0].trim();
      const shortSha = fullSha.slice(0, 10);
      const recordedAt = coerceUtcIso(parts[1].trim(), fallbackTs);
      const subject = parts[3].trim();
      const body = parts[4].trim();
      const patchRaw = parts.slice(5).join(fieldSep);
      if (!includeNoise && isReleaseBumpCommitSubject(subject)) {
        skippedNoise.push({ locator: `git:${shortSha}`, reason: 'release_bump_commit_subject' });
        continue;
      }
      const rationale = body ? `${subject}\n${body}`.trim() : subject;
      const origin = PR_COMMIT_RE.test(rationale) ? 'git_pr' : 'git_commit';
      const parsedFiles = parseUnifiedDiffFiles(patchRaw, {
        maxFileChars: maxPatchChars,
        skipNoiseFiles: !includeNoise,
        onSkippedNoise: (noisePath) => {
          skippedNoise.push({ locator: `git:${shortSha} ${sanitizeLocator(noisePath, 'diff-file')}`, reason: 'noise_file' });
        },
      });
      const substantiveFiles = includeNoise
        ? parsedFiles
        : parsedFiles.filter((pf) => {
            if (isVersionOnlyDiffFile(pf)) {
              skippedNoise.push({ locator: `git:${shortSha} ${sanitizeLocator(pf.path, 'diff-file')}`, reason: 'version_metadata_only' });
              return false;
            }
            return true;
          });
      if (substantiveFiles.length === 0) continue;
      for (const pf of substantiveFiles) {
        const relPath = sanitizeLocator(pf.path, 'diff-file');
        const before = pf.removed;
        const after = pf.added;
        const err = checkPureTextPayload({ text: `${before}\n${after}\n${rationale}`, mediaType: 'text/x-diff', pathHint: relPath });
        if (err) {
          rejected.push({ code: CODE_NON_TEXT_REJECTED, locator: `git:${shortSha} ${relPath}`, reason: err });
          continue;
        }
        if (!before && !after) continue;
        const rawText = [
          `Commit ${shortSha} (${relPath}): ${subject}`,
          body,
          before ? `Before:\n${before}` : '',
          after ? `After:\n${after}` : '',
        ].filter(Boolean).join('\n');
        traces.push(makeTraceRecord({
          digestSeed: `${fullSha}:${relPath}:${before}\n---\n${after}`,
          traceKind: 'git_diff',
          origin,
          authorityRank: assignAuthorityRank({ origin, ownership: 'works' }),
          title: `Git Diff · ${relPath} (${shortSha})`,
          sourceRef: `src:git-${shortSha}`,
          sourceIdentity: `git:${repoName}:${shortSha}:${relPath}`,
          recordedAt,
          context: `Git revision ${shortSha} touching ${relPath}: ${subject}`,
          before,
          after,
          rationale,
          rawText,
          mediaType: 'text/x-diff',
          locatorNote: `git:${repoName}@${shortSha} ${relPath}`,
        }));
      }
    }
  }

  if (includeAdrs) {
    const adrDirs = [
      path.join(root, 'docs', 'adr'),
      path.join(root, 'docs', 'adrs'),
      path.join(root, 'docs', 'decisions'),
      path.join(root, 'adr'),
      path.join(root, 'ADR'),
      path.join(root, 'decisions'),
    ];
    const foundAdrs = [];
    for (const ad of adrDirs) {
      let adStat;
      try { adStat = fs.lstatSync(ad); } catch { continue; }
      if (adStat.isSymbolicLink() || !adStat.isDirectory()) continue;
      let entries;
      try { entries = fs.readdirSync(ad).sort(); } catch { continue; }
      for (const name of entries) {
        if (!name.toLowerCase().endsWith('.md')) continue;
        if (foundAdrs.length >= MAX_ADR_FILES) break;
        const full = path.join(ad, name);
        let fStat;
        try { fStat = fs.lstatSync(full); } catch { continue; }
        if (fStat.isSymbolicLink() || !fStat.isFile() || fStat.size > 1024 * 1024) continue;
        foundAdrs.push(full);
      }
    }
    for (const mdPath of foundAdrs) {
      let content = '';
      try { content = fs.readFileSync(mdPath, 'utf8').trim(); } catch { continue; }
      if (!content) continue;
      const relName = path.basename(mdPath);
      const stem = path.basename(mdPath, path.extname(mdPath));
      const title = `ADR · ${stem}`;
      const err = checkPureTextPayload({ text: content, mediaType: 'text/markdown', pathHint: relName });
      if (err) {
        rejected.push({ code: CODE_NON_TEXT_REJECTED, locator: title, reason: err });
        continue;
      }
      traces.push(makeTraceRecord({
        digestSeed: `adr:${title}:${content}`,
        traceKind: 'git_adr',
        origin: 'git_adr',
        authorityRank: AUTHORITY_RANK_AUTHOR,
        title,
        sourceRef: `src:adr-${slugifyId(relName, 'adr')}`,
        sourceIdentity: `adr:${repoName}:${relName}`,
        recordedAt: fallbackTs,
        context: `Architecture decision record ${relName}`,
        before: '',
        after: '',
        rationale: content.slice(0, 1600),
        rawText: content,
        mediaType: 'text/markdown',
        locatorNote: `adr:${repoName}/${relName}`,
      }));
    }
  }

  return { ok: true, repo_name: repoName, traces, rejected_non_text: rejected, skipped_noise: skippedNoise };
}

function parsePrReviewComments(comments, { defaultRecordedAt = null } = {}) {
  const fallbackTs = nowUtcIso(defaultRecordedAt);
  let entries = [];
  if (typeof comments === 'string') {
    entries = splitMarkdownRuleBlocks(comments)
      .map((body, idx) => ({ id: `pr-comment-${idx + 1}`, body }));
  } else if (Array.isArray(comments)) {
    entries = comments.filter(isObj);
  }

  const traces = [];
  const rejected = [];
  const openQuestions = [];

  entries.forEach((entry, i) => {
    const idx = i + 1;
    const prId = textOf(entry.pr_id || entry.id || `pr-${idx}`);
    const relPath = sanitizeLocator(String(entry.path || entry.file || `pr/${prId}`));
    const mediaType = textOf(entry.media_type) || 'text/markdown';
    const body = textOf(entry.body || entry.comment || entry.text);
    const diffHunk = textOf(entry.diff_hunk);
    let before = textOf(entry.rejected_before || entry.before);
    let after = textOf(entry.accepted_after || entry.after || entry.suggestion);
    const contrastNote = textOf(entry.contrast_note || entry.reason);
    const combined = [body, diffHunk, before, after, contrastNote].filter(Boolean).join('\n');

    const err = checkPureTextPayload({ text: combined, mediaType, pathHint: relPath });
    if (err) {
      rejected.push({ code: CODE_NON_TEXT_REJECTED, locator: `pr:${prId} ${relPath}`, reason: err });
      return;
    }

    let rationale = contrastNote || body;
    if (!before && !after) {
      const { suggestion, remainder } = extractSuggestionBlock(body);
      const parsed = diffHunk ? parseUnifiedDiffFiles(`--- a/${relPath}\n+++ b/${relPath}\n${diffHunk}`) : [];
      if (suggestion && diffHunk) {
        before = parsed.length
          ? (parsed[0].removed || parsed[0].added)
          : diffHunk.split(/\r?\n/).filter(ln => !ln.startsWith('@@')).map(ln => (ln.startsWith(' ') ? ln.slice(1) : ln)).join('\n').trim();
        after = suggestion;
        rationale = remainder || contrastNote;
      } else if (parsed.length) {
        before = parsed[0].removed;
        after = parsed[0].added;
      } else {
        const extracted = extractBeforeAfterFromText(body);
        if (extracted.before && extracted.after) {
          before = extracted.before;
          after = extracted.after;
          if (extracted.rationale && !contrastNote) rationale = extracted.rationale;
        }
      }
    }

    const recordedAt = coerceUtcIso(entry.created_at || entry.recorded_at, fallbackTs);
    const sourceRef = `src:pr-${slugifyId(prId, `pr-${idx}`)}`;
    const explicitState = textOf(entry.open_question_state || entry.state).toLowerCase();
    const inferred = (!before && !after && (OPEN_QUESTION_CUE_RE.test(body) || DECLINED_CUE_RE.test(body)))
      ? (DECLINED_CUE_RE.test(body) ? 'declined' : 'open')
      : '';
    const oqState = ['open', 'declined', 'conflicted'].includes(explicitState) ? explicitState : inferred;
    if (oqState) {
      const oq = buildOpenQuestionNote({
        rawId: textOf(entry.open_question_id) || `oq:pr-${slugifyId(prId, String(idx))}`,
        question: textOf(entry.question) || firstQuestionOrLine(body, `Unresolved review question in ${prId}`),
        state: oqState,
        recordedAt,
        scopeNote: textOf(entry.scope_note) || `Raised during PR review ${prId} (${relPath})`,
        sourceRefs: [sourceRef],
        contextNote: textOf(entry.context_note) || body.slice(0, 320),
        declinedBy: entry.declined_by || textOf(entry.reviewer || entry.author || 'author'),
        declinedAt: coerceUtcIso(entry.declined_at, recordedAt),
        declineNote: textOf(entry.decline_note) || body.slice(0, 320),
        conflictingSourceRefs: entry.conflicting_source_refs,
        conflictSummary: textOf(entry.conflict_summary) || body.slice(0, 320),
      });
      if (oq) openQuestions.push(oq);
    }
    if (!combined) return;

    const lineNote = Number.isInteger(entry.line) ? `:${entry.line}` : '';
    const rec = makeTraceRecord({
      digestSeed: `pr:${prId}:${relPath}:${before}\n---\n${after}\n---\n${rationale}`,
      traceKind: 'pr_review',
      origin: 'git_pr',
      authorityRank: assignAuthorityRank({
        origin: entry.is_author_override ? 'correction' : 'git_pr',
        ownership: 'works',
        explicitRank: entry.authority_rank,
      }),
      title: textOf(entry.title) || `PR Review · ${prId} (${relPath}${lineNote})`,
      sourceRef,
      sourceIdentity: `pr:${prId}:${relPath}${lineNote}`,
      recordedAt,
      context: textOf(entry.context) || `PR review on ${prId} (${relPath}${lineNote})`,
      before,
      after,
      rationale,
      rawText: combined,
      mediaType,
      locatorNote: `pr:${prId} ${relPath}${lineNote}`,
      boundariesHint: textOf(entry.boundaries),
      misuseHint: entry.misuse,
      premiseHint: entry.premise,
    });
    if (oqState && !before && !after) rec.open_question_only = true;
    traces.push(rec);
  });

  return { ok: true, traces, open_questions: openQuestions, rejected_non_text: rejected };
}

function parseDocumentRedlines(redlines, { defaultRecordedAt = null, sourceHint = '' } = {}) {
  const fallbackTs = nowUtcIso(defaultRecordedAt);
  const fileBase = sourceHint ? path.basename(sanitizeLocator(sourceHint, 'input.md')) : '';
  let entries = [];
  if (typeof redlines === 'string') {
    if (redlines.includes('diff --git ') || (redlines.includes('--- ') && redlines.includes('+++ '))) {
      entries = parseUnifiedDiffFiles(redlines).map((pf, idx) => ({
        id: `redline-diff-${idx + 1}`,
        path: pf.path,
        rejected_before: pf.removed,
        accepted_after: pf.added,
        reason: `Document redline in ${pf.path}`,
      }));
    } else {
      const { meta, sections } = splitMarkdownSections(redlines);
      const fmDate = meta?.date || meta?.created_at || meta?.updated_at || null;
      entries = sections.map((sec, idx) => {
        const ex = extractBeforeAfterFromText(sec.body);
        const hasHeading = Boolean(sec.heading);
        const docLocator = fileBase || `docs/redline-${idx + 1}.md`;
        return {
          id: hasHeading ? `md-${slugifyId(sec.heading, `sec-${idx + 1}`)}-${idx + 1}` : `redline-${idx + 1}`,
          path: docLocator,
          ...(hasHeading ? {
            title: sec.heading,
            context: `Markdown section "${sec.headingPath || sec.heading}" (${docLocator}#L${sec.startLine})`,
            trace_kind: 'markdown_section',
            source_kind: 'markdown_section',
            anchor: `md:${docLocator}#${slugifyId(sec.heading, `sec-${idx + 1}`)}-L${sec.startLine}`,
          } : {}),
          ...(fmDate ? { recorded_at: fmDate } : {}),
          rejected_before: ex.before,
          accepted_after: ex.after,
          reason: ex.rationale || (hasHeading ? sec.body : ''),
          raw_text: sec.body,
        };
      });
    }
  } else if (Array.isArray(redlines)) {
    entries = redlines.filter(isObj);
  }

  const traces = [];
  const rejected = [];

  entries.forEach((entry, i) => {
    const idx = i + 1;
    const rid = textOf(entry.id || `redline-${idx}`);
    const relPath = sanitizeLocator(String(entry.path || entry.document || `docs/${rid}.md`));
    const mediaType = textOf(entry.media_type) || 'text/markdown';
    const before = textOf(entry.rejected_before || entry.before);
    const after = textOf(entry.accepted_after || entry.after);
    const rationale = textOf(entry.contrast_note || entry.reason || entry.comment || entry.note);
    const rawText = textOf(entry.raw_text) || [rationale, before, after].filter(Boolean).join('\n');
    const err = checkPureTextPayload({ text: rawText, mediaType, pathHint: relPath });
    if (err) {
      rejected.push({ code: CODE_NON_TEXT_REJECTED, locator: `redline:${rid} ${relPath}`, reason: err });
      return;
    }
    if (!rawText) return;
    const traceKind = textOf(entry.trace_kind) || 'doc_redline';
    const sourceKind = textOf(entry.source_kind) || traceKind;
    const anchor = textOf(entry.anchor) || `redline:${rid}:${relPath}`;
    traces.push(makeTraceRecord({
      digestSeed: `${traceKind}:${rid}:${relPath}:${before}\n---\n${after}\n---\n${rationale}`,
      traceKind,
      origin: 'curated',
      authorityRank: assignAuthorityRank({
        origin: 'curated',
        ownership: 'works',
        explicitRank: entry.authority_rank || AUTHORITY_RANK_AUTHOR,
      }),
      title: textOf(entry.title) || `Document Redline · ${relPath}`,
      sourceRef: traceKind === 'markdown_section'
        ? `src:md-${slugifyId(rid, `sec-${idx}`)}`
        : `src:redline-${slugifyId(rid, `redline-${idx}`)}`,
      sourceIdentity: traceKind === 'markdown_section'
        ? `markdown:${relPath}:${rid}`
        : `redline:${rid}:${relPath}`,
      sourceKind,
      anchor,
      recordedAt: coerceUtcIso(entry.recorded_at, fallbackTs),
      context: textOf(entry.context) || `Editorial redline in ${relPath}`,
      before,
      after,
      rationale,
      rawText,
      mediaType,
      locatorNote: anchor,
      boundariesHint: textOf(entry.boundaries),
      misuseHint: entry.misuse,
      premiseHint: entry.premise,
    }));
  });

  return { ok: true, traces, rejected_non_text: rejected };
}

function ingestPostmortemTraces(postmortems, { defaultRecordedAt = null } = {}) {
  const fallbackTs = nowUtcIso(defaultRecordedAt);
  let pmList = [];
  if (typeof postmortems === 'string' && postmortems.trim()) {
    pmList = [{ id: 'postmortem-1', summary: postmortems.trim() }];
  } else if (Array.isArray(postmortems)) {
    pmList = postmortems.filter(isObj);
  }

  const traces = [];
  const openQuestions = [];
  const premises = [];
  const rejected = [];

  pmList.forEach((pm, i) => {
    const idx = i + 1;
    const pmid = textOf(pm.id || `pm-${idx}`);
    const mediaType = textOf(pm.media_type) || 'text/markdown';
    const title = textOf(pm.title) || `Postmortem · ${pmid}`;
    const before = textOf(pm.rejected_before || pm.what_went_wrong || pm.before);
    const after = textOf(pm.accepted_after || pm.fix || pm.after);
    const lesson = textOf(pm.lesson || pm.guardrail || pm.contrast_note || pm.summary);
    const rawText = [title, lesson, before, after].filter(Boolean).join('\n');
    const err = checkPureTextPayload({ text: rawText, mediaType });
    if (err) {
      rejected.push({ code: CODE_NON_TEXT_REJECTED, locator: `postmortem:${pmid}`, reason: err });
      return;
    }
    if (!rawText) return;
    const recordedAt = coerceUtcIso(pm.recorded_at, fallbackTs);
    const sourceRef = `src:pm-${slugifyId(pmid, String(idx))}`;
    const origin = pm.is_live_correction ? 'correction' : 'curated';
    traces.push(makeTraceRecord({
      digestSeed: `pm:${pmid}:${rawText}`,
      traceKind: 'postmortem',
      origin,
      authorityRank: assignAuthorityRank({
        origin,
        ownership: 'works',
        explicitRank: pm.authority_rank || AUTHORITY_RANK_AUTHOR,
      }),
      title,
      sourceRef,
      sourceIdentity: `postmortem:${pmid}`,
      recordedAt,
      context: textOf(pm.context) || `Postmortem incident record ${pmid}`,
      before,
      after,
      rationale: lesson,
      rawText,
      mediaType,
      locatorNote: `postmortem:${pmid}`,
      boundariesHint: textOf(pm.boundaries || pm.boundary),
      misuseHint: pm.misuse,
    }));

    (Array.isArray(pm.open_questions) ? pm.open_questions : []).forEach((rawOq, oqIdx) => {
      if (!isObj(rawOq)) return;
      const oq = buildOpenQuestionNote({
        rawId: textOf(rawOq.id) || `oq:${slugifyId(pmid, String(idx))}-${oqIdx + 1}`,
        question: textOf(rawOq.question),
        state: textOf(rawOq.state || 'open').toLowerCase(),
        recordedAt: coerceUtcIso(rawOq.recorded_at, recordedAt),
        scopeNote: textOf(rawOq.scope_note),
        sourceRefs: rawOq.source_refs || [sourceRef],
        contextNote: textOf(rawOq.context_note),
        declinedBy: rawOq.declined_by,
        declinedAt: coerceUtcIso(rawOq.declined_at, recordedAt),
        declineNote: textOf(rawOq.decline_note),
        conflictingSourceRefs: rawOq.conflicting_source_refs,
        conflictSummary: textOf(rawOq.conflict_summary),
        relatedJudgmentIds: rawOq.related_judgment_ids,
      });
      if (oq) openQuestions.push(oq);
    });

    (Array.isArray(pm.premises) ? pm.premises : []).forEach((rawPrem, pIdx) => {
      if (!isObj(rawPrem)) return;
      const prem = normalizePremiseNote(rawPrem, {
        defaultId: `prem:${slugifyId(pmid, String(idx))}-${pIdx + 1}`,
        defaultAsOf: todayYmd(recordedAt),
      });
      if (prem) premises.push(prem);
    });
  });

  return { ok: true, traces, open_questions: openQuestions, premises, rejected_non_text: rejected };
}

function ingestFeedbackTraces(feedbackItems, { defaultRecordedAt = null } = {}) {
  const fallbackTs = nowUtcIso(defaultRecordedAt);
  const traces = [];
  const rejected = [];
  (Array.isArray(feedbackItems) ? feedbackItems : []).forEach((item, i) => {
    if (!isObj(item)) return;
    const idx = i + 1;
    const body = textOf(item.text || item.feedback_text || item.rationale || item.raw_text);
    const err = checkPureTextPayload({ text: body, mediaType: textOf(item.media_type) || 'text/plain' });
    if (err) {
      rejected.push({ code: CODE_NON_TEXT_REJECTED, locator: `feedback:${idx}`, reason: err });
      return;
    }
    if (!body) return;
    const pid = textOf(item.proposal_id || item.id || item.trace_id) || `fb-${idx}`;
    const fbDraft = isObj(item.feedback_draft) ? item.feedback_draft : (isObj(item.draft) ? item.draft : {});
    const extracted = extractBeforeAfterFromText(body);
    const before = textOf(item.rejected_before || item.before) || extracted.before;
    const after = textOf(item.accepted_after || item.after) || extracted.after;
    traces.push(makeTraceRecord({
      digestSeed: `feedback:${pid}:${body}`,
      traceKind: 'feedback',
      origin: 'feedback',
      authorityRank: AUTHORITY_RANK_FEEDBACK,
      title: textOf(item.title) || `Live Correction · ${pid.slice(0, 8)}`,
      sourceRef: textOf(item.source_ref) || `src:feedback-${slugifyId(pid, String(idx))}`,
      sourceIdentity: textOf(item.source_identity) || `feedback:${pid}`,
      recordedAt: coerceUtcIso(item.recorded_at, fallbackTs),
      context: textOf(item.context) || `Live author feedback override (${pid.slice(0, 12)})`,
      before,
      after,
      rationale: body,
      rawText: body,
      mediaType: 'text/plain',
      locatorNote: `feedback:${pid.slice(0, 16)}`,
      boundariesHint: textOf(item.boundaries || fbDraft.boundaries),
      misuseHint: item.misuse || fbDraft.misuse,
      focusHint: textOf(item.focus_hint || fbDraft.focus),
      statementHint: textOf(item.statement_hint || fbDraft.statement),
    }));
  });
  return { ok: true, traces, rejected_non_text: rejected };
}

function ingestExtraTraces(extraTraces, { defaultRecordedAt = null } = {}) {
  const fallbackTs = nowUtcIso(defaultRecordedAt);
  const traces = [];
  const rejected = [];
  const openQuestions = [];
  const premises = [];

  (Array.isArray(extraTraces) ? extraTraces : []).forEach((rawT, i) => {
    if (!isObj(rawT)) return;
    const idx = i + 1;
    // Route PR-shaped or postmortem-shaped records inside generic trace arrays gracefully
    if (rawT.pr_id || rawT.diff_hunk || rawT.open_question_state) {
      const out = parsePrReviewComments([rawT], { defaultRecordedAt: fallbackTs });
      traces.push(...out.traces);
      openQuestions.push(...out.open_questions);
      rejected.push(...out.rejected_non_text);
      return;
    }
    if (rawT.what_went_wrong || rawT.lesson || rawT.guardrail || Array.isArray(rawT.open_questions) || Array.isArray(rawT.premises)) {
      const out = ingestPostmortemTraces([rawT], { defaultRecordedAt: fallbackTs });
      traces.push(...out.traces);
      openQuestions.push(...out.open_questions);
      premises.push(...out.premises);
      rejected.push(...out.rejected_non_text);
      return;
    }

    const body = textOf(rawT.raw_text || rawT.rationale || rawT.why || rawT.reason || rawT.rule || rawT.statement || rawT.accepted_after || rawT.after || rawT.text || rawT.body || rawT.contrast_note);
    const mt = textOf(rawT.media_type) || 'text/plain';
    const before = textOf(rawT.rejected_before || rawT.before);
    const after = textOf(rawT.accepted_after || rawT.after);
    const combined = [body, textOf(rawT.rule || rawT.statement), before, after].filter(Boolean).join('\n');
    const err = checkPureTextPayload({ text: combined, mediaType: mt, pathHint: textOf(rawT.path) });
    if (err) {
      rejected.push({ code: CODE_NON_TEXT_REJECTED, locator: `extra:${idx}`, reason: err });
      return;
    }
    if (!combined) return;
    const rec = makeTraceRecord({
      digestSeed: `extra:${idx}:${body}:${before}:${after}`,
      traceId: textOf(rawT.trace_id),
      traceKind: textOf(rawT.trace_kind || rawT.source_type || rawT.kind) || 'extra_trace',
      origin: textOf(rawT.origin) || 'record',
      authorityRank: assignAuthorityRank({
        origin: rawT.origin,
        ownership: rawT.ownership || 'works',
        explicitRank: rawT.authority_rank,
      }),
      title: textOf(rawT.title) || `Trace ${idx}`,
      sourceRef: textOf(rawT.source_ref) || `src:trace-${idx}`,
      sourceIdentity: textOf(rawT.source_identity) || `trace:${idx}`,
      sourceKind: textOf(rawT.source_kind),
      anchor: textOf(rawT.anchor || rawT.artifact_anchor?.locator_note),
      recordedAt: coerceUtcIso(rawT.recorded_at, fallbackTs),
      context: textOf(rawT.context) || textOf(rawT.title) || `Trace ${idx}`,
      before,
      after,
      rationale: textOf(rawT.rationale || rawT.why || rawT.reason || rawT.contrast_note) || body,
      rawText: body,
      mediaType: mt,
      locatorNote: textOf(rawT.artifact_anchor?.locator_note || rawT.anchor) || `trace:${idx}`,
      artifactAnchor: rawT.artifact_anchor,
      boundariesHint: textOf(rawT.boundaries || rawT.boundaries_hint),
      misuseHint: rawT.misuse || rawT.misuse_hint,
      premiseHint: rawT.premise || rawT.premise_hint,
      focusHint: textOf(rawT.focus_hint),
      statementHint: textOf(rawT.statement_hint || rawT.rule || rawT.statement),
    });
    if (rawT.open_question_only === true) rec.open_question_only = true;
    traces.push(rec);
  });

  return { ok: true, traces, open_questions: openQuestions, premises, rejected_non_text: rejected };
}

// ---- Authority Reduction & Negative-First Distillation -----------------------------

function clusterTokensFor(text) {
  const base = extractTopicTokens(text);
  const cjkRuns = String(text || '').toLowerCase().match(/[\u4e00-\u9fff]{2,4}/g) ?? [];
  for (const run of cjkRuns) base.add(run);
  return base;
}

function reduceClaimsByAuthority(claims, { lang = 'en' } = {}) {
  const zh = textOf(lang).toLowerCase().startsWith('zh');
  const validClaims = (Array.isArray(claims) ? claims : []).filter(c => isObj(c) && textOf(c.stance));
  const ordered = [...validClaims].sort((a, b) => {
    const ra = Number.isInteger(a.authority_rank) ? a.authority_rank : AUTHORITY_RANK_NOTES_TASKS;
    const rb = Number.isInteger(b.authority_rank) ? b.authority_rank : AUTHORITY_RANK_NOTES_TASKS;
    if (ra !== rb) return ra - rb;
    const ca = String(a.claim_id || '');
    const cb = String(b.claim_id || '');
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });

  const clusters = [];
  for (const claim of ordered) {
    const focusTxt = textOf(claim.focus_hint) || textOf(claim.focus);
    const toks = clusterTokensFor(`${focusTxt} ${claim.stance || ''}`);
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < clusters.length; i++) {
      const score = jaccard(toks, clusters[i].tokens);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestScore >= 0.22) {
      clusters[bestIdx].claims.push(claim);
      for (const t of toks) clusters[bestIdx].tokens.add(t);
    } else {
      clusters.push({ tokens: new Set(toks), claims: [claim] });
    }
  }

  const reducedTopics = [];
  let conflictsResolved = 0;

  clusters.forEach((cl, idx0) => {
    const idx = idx0 + 1;
    const items = [...cl.claims].sort((a, b) => (
      (Number.isInteger(a.authority_rank) ? a.authority_rank : 3)
      - (Number.isInteger(b.authority_rank) ? b.authority_rank : 3)
    ));
    const primary = items[0];
    const primaryRank = Number.isInteger(primary.authority_rank) ? primary.authority_rank : 3;
    const primaryStanceText = String(primary.stance || '');
    const primaryStance = classifyStance(primaryStanceText);

    const sourceRefs = [];
    const quotes = [];
    const boundariesParts = [];
    const exceptionsAll = [];
    const misuseAll = [];
    const conflictNotes = [];
    let hasConflict = false;

    for (const item of items) {
      const sref = textOf(item.source_ref);
      if (sref && !sourceRefs.includes(sref)) sourceRefs.push(sref);
      for (const q of (Array.isArray(item.quotes) ? item.quotes : [])) {
        if (typeof q === 'string' && q.trim() && !quotes.includes(q.trim())) quotes.push(q.trim());
      }
      const b = textOf(item.boundaries);
      if (b && !boundariesParts.includes(b)) boundariesParts.push(b);
      for (const exc of (Array.isArray(item.exceptions) ? item.exceptions : [])) {
        if (isObj(exc) && !exceptionsAll.some(e => e.when === exc.when && e.statement === exc.statement)) {
          exceptionsAll.push(exc);
        }
      }
      for (const mu of (Array.isArray(item.misuse) ? item.misuse : [])) {
        if (typeof mu === 'string' && mu.trim() && !misuseAll.includes(mu.trim())) misuseAll.push(mu.trim());
      }

      if (item === primary) continue;
      const itemRank = Number.isInteger(item.authority_rank) ? item.authority_rank : 3;
      const itemStanceText = String(item.stance || '');
      const itemStance = classifyStance(itemStanceText);
      const oppositePol = (
        (primaryStance.polarity === 'prohibit' && itemStance.polarity === 'allow')
        || (primaryStance.polarity === 'allow' && itemStance.polarity === 'prohibit')
        || hasOpposingConceptPair(primaryStanceText, itemStanceText)
      );
      const stanceSim = jaccard(clusterTokensFor(primaryStanceText), clusterTokensFor(itemStanceText));
      const correctionCue = CORRECTION_CUE_RE.test(primaryStanceText);
      const distinctLowerStance = (
        itemRank > primaryRank
        && normalizeWs(itemStanceText) !== normalizeWs(primaryStanceText)
        && (oppositePol || correctionCue || (primaryRank === AUTHORITY_RANK_FEEDBACK && stanceSim < 0.7))
      );
      if (oppositePol || distinctLowerStance) {
        hasConflict = true;
        const excerpt = itemStanceText.slice(0, 80);
        if (itemRank > primaryRank) {
          conflictsResolved += 1;
          conflictNotes.push(
            zh
              ? `已按权威优先（Rank ${primaryRank} > Rank ${itemRank}）采纳高权威立场；低权威冲突原述：「${excerpt}」`
              : `Resolved by authority (Rank ${primaryRank} > Rank ${itemRank}); lower-rank conflicting note: “${excerpt}”`,
          );
        } else {
          conflictNotes.push(
            zh
              ? `同级来源（Rank ${primaryRank}）存在立场分歧：「${excerpt}」`
              : `Peer conflict at Rank ${primaryRank}: “${excerpt}”`,
          );
        }
      }
    }

    const mergedBoundaries = zh ? boundariesParts.join('；') : boundariesParts.join('; ');
    reducedTopics.push({
      topic_id: `topic-${idx}`,
      focus: textOf(primary.focus_hint) || textOf(primary.focus) || (zh ? `议题 ${idx}` : `Topic ${idx}`),
      stance: textOf(primary.stance),
      form: primary.form || 'conclusion',
      applies_when: textOf(primary.applies_when),
      boundaries: mergedBoundaries,
      exceptions: exceptionsAll,
      misuse: misuseAll,
      source_refs: sourceRefs,
      source_count: Math.max(1, sourceRefs.length),
      quotes: quotes.slice(0, 6),
      highest_rank: primaryRank,
      authority_label: authorityLabel(primaryRank, lang),
      has_conflict: hasConflict,
      conflict_notes: conflictNotes,
      conflict_summary: conflictNotes[0] || '',
      missing_brake: !(mergedBoundaries || exceptionsAll.length || misuseAll.length),
      claim_ids: items.map(c => String(c.claim_id || '')).filter(Boolean),
    });
  });

  return {
    topics: reducedTopics,
    total_claims: validClaims.length,
    conflicts_resolved: conflictsResolved,
  };
}

function splitTraceSentences(text) {
  return String(text || '')
    .split(/(?<=[。！？\n])\s*|(?<=[.!?])(?:\s+|$)/u)
    .map(s => s.trim())
    .filter(s => s.length >= 6);
}

function extractNegativeGuardrailsFromTrace(trace, lang) {
  const zh = textOf(lang).toLowerCase().startsWith('zh');
  const rationale = textOf(trace.rationale);
  const before = textOf(trace.rejected_before);
  const after = textOf(trace.accepted_after);
  const raw = textOf(trace.raw_text);
  const sentences = splitTraceSentences(rationale || raw);
  const boundariesParts = textOf(trace.boundaries_hint) ? [textOf(trace.boundaries_hint)] : [];
  const misuseParts = (Array.isArray(trace.misuse_hint) ? trace.misuse_hint : [])
    .filter(m => typeof m === 'string' && m.trim())
    .map(m => m.trim());
  const exceptions = [];
  let primaryStatement = textOf(trace.statement_hint);

  for (const sent of sentences) {
    const low = sent.toLowerCase();
    if (['unless', 'except', '除非', '除了', '例外'].some(k => low.includes(k))) {
      const mExc = /(?:unless|except|除非|除了|例外).*/i.exec(sent);
      if (mExc) {
        const cond = truncateText(mExc[0].trim(), 180);
        if (cond && !exceptions.some(e => e.when === cond)) {
          exceptions.push({ when: cond, statement: cond, then: 'waive' });
        }
      }
    }
    if (['boundary:', 'limit:', 'only when', 'not applicable', '边界', '仅适用于', '不适用'].some(k => low.includes(k))) {
      const cleanedB = sent.replace(/^(?:boundary|limit|边界|适用边界)\s*[:：]\s*/i, '').trim();
      if (cleanedB && !boundariesParts.includes(cleanedB)) {
        boundariesParts.push(truncateText(cleanedB, 220));
      }
    }
    if (NEGATIVE_GUARDRAIL_CUE_RE.test(sent) || EXPLICIT_BRAKE_SIGNAL_RE.test(sent)) {
      if (!primaryStatement) primaryStatement = truncateText(sent, 260);
      if (['misuse', 'anti-pattern', 'never ', 'do not ', 'avoid ', '严禁', '禁止', '不要', '误用', '反例'].some(k => low.includes(k))) {
        if (!misuseParts.includes(sent) && misuseParts.length < 3) {
          misuseParts.push(truncateText(sent, 220));
        }
      }
    }
  }

  if (!primaryStatement) {
    if (rationale) {
      primaryStatement = truncateText(sentences.length ? sentences[0] : rationale, 260);
    } else if (before && after) {
      primaryStatement = zh
        ? `改用「${truncateText(after, 70)}」，避免沿用「${truncateText(before, 70)}」。`
        : `Prefer '${truncateText(after, 70)}' instead of rejected pattern '${truncateText(before, 70)}'.`;
    } else {
      primaryStatement = truncateText(raw, 260);
    }
  }

  if (before && misuseParts.length === 0) {
    const firstBefore = truncateText(before.split(/\r?\n/).slice(0, 2).join(' ').trim(), 140);
    if (firstBefore) {
      misuseParts.push(
        zh ? `禁止保留被退回写法：${firstBefore}` : `Avoid reverting to rejected pattern: ${firstBefore}`,
      );
    }
  }

  if (boundariesParts.length === 0) {
    const ctx = textOf(trace.context) || textOf(trace.title);
    boundariesParts.push(
      zh
        ? `源自观察线索「${ctx}」（需人工补充停手边界）。`
        : `Derived from observed trace '${ctx}' (author to specify stop line).`,
    );
  }

  const titleHead = textOf(trace.title).replace(/^(?:Git Diff|PR Review|Document Redline|Postmortem|Live Correction|ADR|ChatGPT|Claude|Session|Chat Memo|Markdown)\s*[·:-]\s*/i, '');
  let focus = textOf(trace.focus_hint);
  if (!focus) {
    // Keep the raw, unmutilated topic label without mechanical char-slicing or bolted-on
    // pseudo-question templates; `kdna lint` (CRAFT_CHECKED) requires a human question before release.
    focus = titleHead || primaryStatement;
  }

  return {
    focus,
    statement: primaryStatement,
    form: (NEGATIVE_GUARDRAIL_CUE_RE.test(primaryStatement) || EXPLICIT_BRAKE_SIGNAL_RE.test(primaryStatement)) ? 'rule' : 'conclusion',
    boundaries: zh ? boundariesParts.join('；') : boundariesParts.join('; '),
    exceptions,
    misuse: misuseParts.slice(0, 3),
  };
}

function buildContrastNote(trace, lang) {
  const zh = textOf(lang).toLowerCase().startsWith('zh');
  const rationale = textOf(trace.rationale);
  if (rationale && !PLACEHOLDER_TEXT_RE.test(rationale) && meaningfulCharCount(rationale) >= 12) {
    return truncateText(rationale, 600);
  }
  const b = truncateText(textOf(trace.rejected_before), 100);
  const a = truncateText(textOf(trace.accepted_after), 100);
  const ctx = truncateText(textOf(trace.context || trace.title), 100);
  return zh
    ? `在「${ctx}」中淘汰「${b}」，改用「${a}」以守住负向边界并减少误用。`
    : `In ${ctx}, replaced rejected pattern (${b}) with accepted form (${a}) to preserve the guardrail.`;
}

function buildNativeExample(trace, contrastNote, lang) {
  const zh = textOf(lang).toLowerCase().startsWith('zh');
  let ctx = truncateText(textOf(trace.context) || textOf(trace.title) || 'Observed trace', 320);
  const anchor = isObj(trace.artifact_anchor) ? trace.artifact_anchor : {};
  const locator = sanitizeLocator(textOf(anchor.locator_note), '');
  const digest = textOf(anchor.digest);
  if (locator && DIGEST_RE.test(digest) && !FORBIDDEN_MEDIA_TYPE_RE.test(textOf(anchor.media_type) || 'text/plain')) {
    ctx = `${ctx} [trace: ${locator}, ${digest.slice(0, 19)}]`;
  }
  return {
    summary: truncateText(textOf(trace.title) || ctx, 120),
    context: truncateText(ctx, 480),
    input: `${zh ? '改前（退回写法）：' : 'Rejected before: '}${truncateText(textOf(trace.rejected_before), 1200)}`,
    application: truncateText(contrastNote, 600),
    result: `${zh ? '改后（采用写法）：' : 'Accepted after: '}${truncateText(textOf(trace.accepted_after), 1200)}`,
  };
}

function dedupAuthoringNotes(openQs, prems, additionalExamples, validJids, fallbackJid, traceToJid) {
  const dedupOqs = [];
  const seenOqs = new Set();
  for (const oq of openQs) {
    const oqCopy = structuredClone(oq);
    let oid = oqCopy.id;
    while (seenOqs.has(oid) || validJids.has(oid)) {
      oid = `${oid}-${dedupOqs.length + 1}`;
    }
    oqCopy.id = oid;
    seenOqs.add(oid);
    if (Array.isArray(oqCopy.related_judgment_ids)) {
      const rel = oqCopy.related_judgment_ids.filter(r => validJids.has(r));
      if (rel.length) oqCopy.related_judgment_ids = rel;
      else delete oqCopy.related_judgment_ids;
    }
    dedupOqs.push(oqCopy);
  }

  const dedupPrems = [];
  const seenPrems = new Set();
  for (const prem of prems) {
    const pCopy = {};
    for (const [k, v] of Object.entries(prem)) {
      if (!k.startsWith('_')) pCopy[k] = v;
    }
    const targetJid = textOf(pCopy.judgment_id);
    const mappedJid = validJids.has(targetJid)
      ? targetJid
      : (validJids.has(traceToJid.get(prem._source_trace_id)) ? traceToJid.get(prem._source_trace_id) : fallbackJid);
    pCopy.judgment_id = mappedJid;
    let pid = pCopy.id;
    while (seenPrems.has(pid)) {
      pid = `${pid}-${dedupPrems.length + 1}`;
    }
    pCopy.id = pid;
    seenPrems.add(pid);
    dedupPrems.push(pCopy);
  }

  const keptExtraEx = (additionalExamples ?? []).filter(ex => isObj(ex) && validJids.has(ex.judgment_id));
  return {
    open_questions: dedupOqs,
    additional_examples: keptExtraEx,
    premise_notes: dedupPrems,
  };
}

// ---- Human-Sovereign Stage A/B Triage Packet ---------------------------------------

function buildTriagePacket({
  draftDoc,
  topics,
  traceCheck,
  authoringNotes,
  filteredContradictions,
  conflictCandidates,
  ingestionSummary,
  lang,
}) {
  const judgments = Array.isArray(draftDoc?.judgments) ? draftDoc.judgments : [];
  const openQuestions = Array.isArray(authoringNotes?.open_questions) ? authoringNotes.open_questions : [];
  const additionalExamples = Array.isArray(authoringNotes?.additional_examples) ? authoringNotes.additional_examples : [];
  const premiseNotes = Array.isArray(authoringNotes?.premise_notes) ? authoringNotes.premise_notes : [];

  const topicByJid = new Map();
  for (const t of (topics ?? [])) {
    if (t?.judgment_id) topicByJid.set(t.judgment_id, t);
  }
  const flaggedJids = new Set(
    [...(traceCheck?.errors ?? []), ...(traceCheck?.warnings ?? [])]
      .map(item => item?.judgment_id)
      .filter(Boolean),
  );

  const stageA = [];
  const needsDecision = [];
  const readyToReview = [];
  let exampleCount = 0;

  for (const j of judgments) {
    const jid = j.id;
    const meta = topicByJid.get(jid) ?? {};
    const hasExample = isObj(j.example);
    if (hasExample) exampleCount += 1;
    const hasConflict = Boolean(meta.has_conflict);
    const isFlagged = flaggedJids.has(jid) || hasConflict;
    const card = {
      item_kind: 'judgment',
      judgment_id: jid,
      focus: j.focus,
      statement: j.statement,
      highest_rank: meta.highest_rank ?? AUTHORITY_RANK_NOTES_TASKS,
      authority_label: meta.authority_label || authorityLabel(AUTHORITY_RANK_NOTES_TASKS, lang),
      boundaries: j.boundaries || '',
      misuse: j.misuse || [],
      has_contrastive_example: hasExample,
      has_conflict: hasConflict,
      conflict_summary: meta.conflict_summary || '',
      triage_status: 'pending_human_review',
      allowed_actions: ['adopt', 'revise', 'reject'],
    };
    stageA.push({
      judgment_id: jid,
      focus: j.focus,
      highest_rank: card.highest_rank,
      authority_label: card.authority_label,
      negative_guardrail_present: Boolean(j.boundaries || (Array.isArray(j.misuse) && j.misuse.length) || (Array.isArray(j.exceptions) && j.exceptions.length)),
      has_contrastive_example: hasExample,
      has_conflict: hasConflict,
      triage_status: 'pending_human_review',
      allowed_actions: ['adopt', 'revise', 'reject'],
    });
    if (isFlagged) {
      const reasons = [];
      if (hasConflict) reasons.push('authority_conflict_note');
      if (flaggedJids.has(jid)) reasons.push('trace_check_diagnostic');
      needsDecision.push({ ...card, attention_reasons: reasons });
    } else {
      readyToReview.push(card);
    }
  }

  for (const fc of (filteredContradictions ?? [])) {
    needsDecision.push({
      item_kind: 'filtered_example_candidate',
      candidate_id: fc.id,
      judgment_id: fc.judgment_id,
      reason: fc.contradiction_reason,
      rejected_before: fc.rejected_before,
      accepted_after: fc.accepted_after,
      contrast_note: fc.contrast_note,
      triage_status: 'pending_human_review',
      allowed_actions: ['adopt', 'revise', 'reject'],
    });
  }

  const oqCards = [];
  for (const oq of openQuestions) {
    const oqCard = {
      item_kind: 'open_question',
      open_question_id: oq.id,
      question: oq.question,
      state: oq.state,
      basis_kind: oq.basis?.kind ?? oq.state,
      related_judgment_ids: oq.related_judgment_ids || [],
      excluded_from_relationships: true,
      triage_status: 'pending_human_review',
      allowed_actions: ['adopt', 'revise', 'reject'],
    };
    oqCards.push(oqCard);
    needsDecision.push({ ...oqCard, attention_reasons: [`open_question_${oq.state}`] });
  }

  const premiseCards = premiseNotes.map(p => ({
    item_kind: 'premise_note',
    premise_id: p.id,
    judgment_id: p.judgment_id,
    premise: p.premise,
    as_of: p.as_of,
    verify_hint: p.verify_hint,
    stale_behavior: p.stale_behavior,
    triage_status: 'pending_human_review',
    allowed_actions: ['adopt', 'revise', 'reject'],
  }));

  const conflictCandidateList = Array.isArray(conflictCandidates) ? conflictCandidates : [];
  return {
    schema: TRIAGE_SCHEMA_VERSION,
    sovereignty: 'human_only',
    auto_apply_allowed: false,
    auto_sign_allowed: false,
    action_authorized: false,
    requires_explicit_human_confirmation: true,
    decision_options: ['adopt', 'revise', 'reject'],
    stage_a: stageA,
    conflict_candidates: conflictCandidateList,
    stage_b: {
      needs_decision: needsDecision,
      ready_to_review: readyToReview,
      open_questions: oqCards,
      additional_examples: additionalExamples,
      premise_notes: premiseCards,
      conflict_candidates: conflictCandidateList,
      summary: {
        total_traces: ingestionSummary.accepted_count + ingestionSummary.rejected_non_text_count,
        pure_text_traces: ingestionSummary.accepted_count,
        rejected_non_text_traces: ingestionSummary.rejected_non_text_count,
        judgment_count: judgments.length,
        example_count: exampleCount,
        additional_example_count: additionalExamples.length,
        open_question_count: openQuestions.length,
        premise_note_count: premiseNotes.length,
        conflict_candidate_count: conflictCandidateList.length,
        needs_decision_count: needsDecision.length,
        ready_to_review_count: readyToReview.length,
        trace_check_status: traceCheck.status,
      },
    },
  };
}

function applyHumanTriageDecisions(crystallized, decisions = {}, { confirmedByHuman = false } = {}) {
  if (confirmedByHuman !== true) {
    return {
      ok: false,
      code: CODE_HUMAN_CONFIRMATION_REQUIRED,
      error: 'Explicit human confirmation (`confirmedByHuman: true`) is required; auto-apply is forbidden.',
      sovereignty: 'human_only',
      auto_apply_allowed: false,
      action_authorized: false,
    };
  }
  const draft = isObj(crystallized) ? crystallized.draft : null;
  if (!isObj(draft) || draft.format !== DRAFT_FORMAT) {
    return { ok: false, code: 'KDNA_DRAFT_INVALID', error: 'Missing valid kdna.draft/1 document.' };
  }

  const updated = structuredClone(draft);
  const notes = structuredClone(crystallized.authoring_notes ?? {});
  const keptJudgments = [];
  const decisionLog = [];

  for (const j of (updated.judgments ?? [])) {
    const jid = j.id;
    const dec = isObj(decisions) && isObj(decisions[jid]) ? decisions[jid] : null;
    const action = dec ? textOf(dec.action).toLowerCase() : 'adopt';
    if (!['adopt', 'revise', 'reject'].includes(action)) {
      return {
        ok: false,
        code: 'KDNA_TRIAGE_ACTION_INVALID',
        error: `Invalid triage action "${action}" for ${jid}; allowed: adopt, revise, reject.`,
      };
    }
    decisionLog.push({ id: jid, action });
    if (action === 'reject') continue;
    if (action === 'revise' && dec) {
      for (const field of ['focus', 'statement', 'applies_when', 'boundaries']) {
        if (textOf(dec[field])) {
          j[field] = textOf(dec[field]);
          if (field === 'statement' && j.form === 'rule') j.formation_rule = j[field];
        }
      }
      if (Array.isArray(dec.misuse)) {
        j.misuse = dec.misuse.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim());
      }
      if (dec.drop_example === true) {
        delete j.example;
      } else if (isObj(dec.example)) {
        j.example = { ...(j.example ?? {}), ...dec.example };
      }
    }
    keptJudgments.push(j);
  }

  if (keptJudgments.length === 0) {
    return {
      ok: false,
      code: 'KDNA_TRIAGE_ZERO_JUDGMENTS',
      error: 'At least one judgment must be adopted or revised; KDNA assets cannot have zero judgments.',
      decisions: decisionLog,
    };
  }

  updated.judgments = keptJudgments;
  const keptJids = new Set(keptJudgments.map(j => j.id));
  if (!keptJudgments.some(j => j.focus === updated.highest_question)) {
    updated.highest_question = keptJudgments[0].focus;
  }

  const keptOqs = [];
  for (const oq of (notes.open_questions ?? [])) {
    if (!isObj(oq)) continue;
    const oid = oq.id;
    const dec = isObj(decisions) && typeof oid === 'string' && isObj(decisions[oid]) ? decisions[oid] : null;
    const action = dec ? textOf(dec.action).toLowerCase() : 'adopt';
    if (action === 'reject') {
      decisionLog.push({ id: oid, action: 'reject' });
      continue;
    }
    if (action === 'revise' && dec && isObj(dec.patch)) {
      Object.assign(oq, dec.patch);
    }
    if (dec) decisionLog.push({ id: oid, action });
    if (Array.isArray(oq.related_judgment_ids)) {
      const rel = oq.related_judgment_ids.filter(r => keptJids.has(r));
      if (rel.length) oq.related_judgment_ids = rel;
      else delete oq.related_judgment_ids;
    }
    keptOqs.push(oq);
  }

  const keptPrems = (notes.premise_notes ?? []).filter(p => (
    isObj(p)
    && keptJids.has(p.judgment_id)
    && textOf((isObj(decisions) && isObj(decisions[p.id]) ? decisions[p.id].action : '')).toLowerCase() !== 'reject'
  ));
  const keptExtraEx = (notes.additional_examples ?? []).filter(ex => isObj(ex) && keptJids.has(ex.judgment_id));
  const updatedNotes = {
    open_questions: keptOqs,
    additional_examples: keptExtraEx,
    premise_notes: keptPrems,
  };

  const rawTc = runTraceCheck(updated, {
    checkPure060: true,
    openQuestionIds: keptOqs.map(o => o.id).filter(Boolean),
  });
  const traceCheck = { ...rawTc, ok: rawTc.error_count === 0, action_authorized: false };
  return {
    ok: traceCheck.ok,
    sovereignty: 'human_only',
    auto_apply_allowed: false,
    auto_sign_allowed: false,
    action_authorized: false,
    draft: updated,
    authoring_notes: updatedNotes,
    trace_check: traceCheck,
    decisions: decisionLog,
  };
}

// ---- Main Crystallization Orchestrator ---------------------------------------------

function crystallizeTracesToDraft(options = {}) {
  const timestamp = nowUtcIso(options.now ?? null);
  const rawLang = textOf(options.language || options.lang || 'en') || 'en';
  const zh = rawLang.toLowerCase().startsWith('zh');
  const langTag = zh ? (rawLang.toLowerCase() === 'zh-cn' ? 'zh-CN' : 'zh') : rawLang;

  const traces = [];
  const rejectedNonText = [];
  const openQuestionPool = [];
  const premisePool = [];
  const gitErrors = [];

  const maxCommitsPerRepo = Number.isInteger(options.max_commits_per_repo)
    ? options.max_commits_per_repo
    : (Number.isInteger(options.max_commits) ? options.max_commits : 20);
  const maxExemplarsPerJudgment = Number.isInteger(options.max_exemplars_per_judgment) && options.max_exemplars_per_judgment > 0
    ? options.max_exemplars_per_judgment
    : 3;
  const maxJudgments = Number.isInteger(options.max_judgments) && options.max_judgments > 0
    ? options.max_judgments
    : null;

  for (const rp of (Array.isArray(options.repo_paths) ? options.repo_paths : [])) {
    const out = extractGitDiffTraces(rp, {
      maxCommits: maxCommitsPerRepo,
      since: options.since ?? null,
      defaultRecordedAt: timestamp,
      includeAdrs: options.include_adrs !== false,
    });
    if (out.ok) {
      traces.push(...(out.traces ?? []));
      rejectedNonText.push(...(out.rejected_non_text ?? []));
    } else {
      gitErrors.push(out);
    }
  }

  if (options.pr_review_comments !== undefined && options.pr_review_comments !== null) {
    const out = parsePrReviewComments(options.pr_review_comments, { defaultRecordedAt: timestamp });
    traces.push(...out.traces);
    openQuestionPool.push(...out.open_questions);
    rejectedNonText.push(...out.rejected_non_text);
  }
  if (options.document_redlines !== undefined && options.document_redlines !== null) {
    const out = parseDocumentRedlines(options.document_redlines, { defaultRecordedAt: timestamp });
    traces.push(...out.traces);
    rejectedNonText.push(...out.rejected_non_text);
  }
  if (options.feedback_traces !== undefined && options.feedback_traces !== null) {
    const out = ingestFeedbackTraces(options.feedback_traces, { defaultRecordedAt: timestamp });
    traces.push(...out.traces);
    rejectedNonText.push(...out.rejected_non_text);
  }
  if (options.postmortems !== undefined && options.postmortems !== null) {
    const out = ingestPostmortemTraces(options.postmortems, { defaultRecordedAt: timestamp });
    traces.push(...out.traces);
    openQuestionPool.push(...out.open_questions);
    premisePool.push(...out.premises);
    rejectedNonText.push(...out.rejected_non_text);
  }
  const combinedExtra = [
    ...(Array.isArray(options.traces) ? options.traces : []),
    ...(Array.isArray(options.extra_traces) ? options.extra_traces : []),
  ];
  if (combinedExtra.length > 0) {
    const out = ingestExtraTraces(combinedExtra, { defaultRecordedAt: timestamp });
    traces.push(...out.traces);
    openQuestionPool.push(...out.open_questions);
    premisePool.push(...out.premises);
    rejectedNonText.push(...out.rejected_non_text);
  }

  const rawExplicitOqs = [
    ...(Array.isArray(options.explicit_open_questions) ? options.explicit_open_questions : []),
    ...(Array.isArray(options.open_questions) ? options.open_questions : []),
  ];
  rawExplicitOqs.forEach((rawOq, i) => {
    if (!isObj(rawOq)) return;
    const bi = isObj(rawOq.basis) ? rawOq.basis : {};
    const oq = buildOpenQuestionNote({
      rawId: textOf(rawOq.id) || `oq:explicit-${i + 1}`,
      question: textOf(rawOq.question),
      state: textOf(rawOq.state || bi.kind || 'open').toLowerCase(),
      recordedAt: coerceUtcIso(rawOq.recorded_at, timestamp),
      scopeNote: textOf(rawOq.scope_note),
      sourceRefs: bi.source_refs || rawOq.source_refs,
      contextNote: textOf(bi.context_note || rawOq.context_note),
      declinedBy: bi.declined_by || rawOq.declined_by,
      declinedAt: bi.declined_at || rawOq.declined_at,
      declineNote: textOf(bi.decline_note || rawOq.decline_note),
      conflictingSourceRefs: bi.conflicting_source_refs || rawOq.conflicting_source_refs,
      conflictSummary: textOf(bi.conflict_summary || rawOq.conflict_summary),
      relatedJudgmentIds: rawOq.related_judgment_ids,
    });
    if (oq) openQuestionPool.push(oq);
  });

  const rawExplicitPrems = [
    ...(Array.isArray(options.explicit_premises) ? options.explicit_premises : []),
    ...(Array.isArray(options.premises) ? options.premises : []),
  ];
  rawExplicitPrems.forEach((rawPrem, i) => {
    if (!isObj(rawPrem)) return;
    const p = normalizePremiseNote(rawPrem, {
      defaultId: `prem:explicit-${i + 1}`,
      defaultAsOf: todayYmd(timestamp),
    });
    if (p) premisePool.push(p);
  });

  if (traces.length === 0) {
    if (gitErrors.length > 0 && rejectedNonText.length === 0) {
      return {
        status: 'rejected',
        ok: false,
        schema: SCHEMA_VERSION,
        code: gitErrors[0].code,
        error: gitErrors[0].error,
        sovereignty: 'human_only',
        auto_apply_allowed: false,
        auto_sign_allowed: false,
        action_authorized: false,
        rejected_non_text: rejectedNonText,
      };
    }
    return {
      status: 'rejected',
      ok: false,
      schema: SCHEMA_VERSION,
      code: CODE_NO_PURE_TEXT_TRACES,
      error: 'No valid pure-text traces were ingested; cannot emit a zero-judgment KDNA draft.',
      sovereignty: 'human_only',
      auto_apply_allowed: false,
      auto_sign_allowed: false,
      action_authorized: false,
      rejected_non_text: rejectedNonText,
    };
  }

  const traceByClaimId = new Map();
  const claims = [];
  const sourcesMap = new Map();

  for (const tr of traces) {
    const sref = textOf(tr.source_ref);
    if (sref && !sourcesMap.has(sref)) {
      const srcEntry = {
        id: sref,
        identity: sanitizeLocator(textOf(tr.source_identity) || sref),
        title: truncateText(textOf(tr.title) || sref, 120),
      };
      const sk = textOf(tr.source_kind || tr.trace_kind);
      if (sk && isCoreIdentifier(sk) && !/^TODO\b/.test(sk)) {
        srcEntry.source_kind = sk;
      }
      const rawAnchor = sanitizeLocator(textOf(tr.anchor || tr.artifact_anchor?.locator_note), '');
      if (rawAnchor && !/^TODO\b/.test(rawAnchor)) {
        srcEntry.anchor = truncateText(rawAnchor, 240);
      }
      sourcesMap.set(sref, srcEntry);
    }
    if (tr.open_question_only === true) continue;
    const neg = extractNegativeGuardrailsFromTrace(tr, langTag);
    const cid = `claim-${tr.trace_id}`;
    traceByClaimId.set(cid, tr);
    claims.push({
      claim_id: cid,
      unit_id: tr.trace_id,
      source_ref: sref,
      source_title: tr.title,
      authority_rank: Number.isInteger(tr.authority_rank) ? tr.authority_rank : AUTHORITY_RANK_NOTES_TASKS,
      focus_hint: neg.focus,
      stance: neg.statement,
      form: neg.form,
      applies_when: truncateText(textOf(tr.context) || tr.title, 240),
      boundaries: neg.boundaries,
      exceptions: neg.exceptions,
      misuse: neg.misuse,
      quotes: (tr.rationale || tr.raw_text) ? [truncateText(tr.rationale || tr.raw_text, 220)] : [],
    });
    if (isObj(tr.premise_hint)) {
      const prem = normalizePremiseNote(tr.premise_hint, {
        defaultId: `prem:${tr.trace_id}`,
        defaultAsOf: todayYmd(tr.recorded_at),
      });
      if (prem) {
        prem._source_trace_id = tr.trace_id;
        premisePool.push(prem);
      }
    }
  }

  const reduced = reduceClaimsByAuthority(claims, { lang: langTag });
  const selectedTopics = maxJudgments ? reduced.topics.slice(0, maxJudgments) : reduced.topics;

  const title = textOf(options.title) || 'Trace-Crystallized Taste Standards';
  const summaryInput = textOf(options.summary);
  const scopeInput = textOf(options.scope);
  const domain = textOf(options.domain) || 'engineering-taste';
  const authorName = textOf(options.author_name || options.author) || 'Author';
  const version = SEMVER_RE.test(textOf(options.version)) ? textOf(options.version) : '0.1.0';

  const draftJudgments = [];
  const additionalExamples = [];
  const filteredContradictions = [];
  const conflictCandidates = [];
  const topicRecords = [];
  const traceToJid = new Map();
  const usedJids = new Set();

  selectedTopics.forEach((topic, idx0) => {
    const idx = idx0 + 1;
    const stmt = truncateText(textOf(topic.stance), 1200);
    if (!stmt) return;
    let jid = `j:${idx}-${slugifyId(topic.focus || `rule-${idx}`, `rule-${idx}`).slice(0, 32)}`;
    while (usedJids.has(jid)) jid = `${jid}-${idx}`;
    usedJids.add(jid);

    const form = topic.form === 'rule' ? 'rule' : 'conclusion';
    const boundaries = textOf(topic.boundaries);
    const exceptions = (topic.exceptions ?? []).filter(e => isObj(e) && textOf(e.when));
    const misuse = (topic.misuse ?? []).filter(m => typeof m === 'string' && m.trim());
    const srefs = (topic.source_refs ?? []).filter(r => sourcesMap.has(r));
    const obsBasis = truncateText(
      srefs.length
        ? (zh ? `从轨迹来源（${srefs.slice(0, 4).join(', ')}）直接观测提炼` : `Directly observed from local pure-text traces (${srefs.slice(0, 4).join(', ')}).`)
        : (zh ? '从本地纯文本轨迹直接观测提炼' : 'Directly observed from supplied pure-text traces.'),
      240,
    );
    const jdoc = {
      id: jid,
      focus: truncateText(textOf(topic.focus) || `Judgment ${idx}`, 140),
      form,
      statement: stmt,
      applies_when: truncateText(textOf(topic.applies_when) || (summaryInput || title), 260),
      answer_kind: form === 'rule' ? 'guidance' : 'preference',
      method: { term: 'observation', roles: { observed_basis: obsBasis } },
    };
    if (form === 'rule') jdoc.formation_rule = stmt;
    if (boundaries) {
      jdoc.boundaries = truncateText(boundaries, 800);
    } else if (exceptions.length) {
      jdoc.boundaries = zh
        ? '仅适用于所述范围，例外情形按例外条款处理。'
        : 'Applies within stated scope subject to declared conditional exceptions.';
    }
    if (exceptions.length) jdoc.exceptions = exceptions.slice(0, 4);
    if (misuse.length) jdoc.misuse = misuse.slice(0, 4).map(m => truncateText(m, 300));
    if (srefs.length) jdoc.source_refs = srefs.slice(0, 16);
    const reasons = (topic.quotes ?? []).filter(q => typeof q === 'string' && q.trim()).slice(0, 2);
    if (reasons.length) jdoc.reasons = reasons.map(r => truncateText(r, 320));

    if (topic.has_conflict) {
      const topRank = Number.isInteger(topic.highest_rank) ? topic.highest_rank : AUTHORITY_RANK_NOTES_TASKS;
      const peerRefs = dedupStrings(
        (topic.claim_ids ?? [])
          .map(cid => traceByClaimId.get(cid))
          .filter(tr => tr && (Number.isInteger(tr.authority_rank) ? tr.authority_rank : 3) === topRank && tr.source_ref)
          .map(tr => tr.source_ref),
      );
      let linkedOqId = null;
      if (peerRefs.length >= 2) {
        const oq = buildOpenQuestionNote({
          rawId: `oq:conflict-${idx}`,
          question: zh
            ? `同级来源在「${jdoc.focus}」上存在分歧，最终以哪条为准？`
            : `Peer traces disagree on '${jdoc.focus}'; which standard should govern?`,
          state: 'conflicted',
          recordedAt: timestamp,
          scopeNote: `Detected across equal-authority traces (Rank ${topRank})`,
          conflictingSourceRefs: peerRefs,
          conflictSummary: textOf(topic.conflict_summary) || 'Equal-rank traces hold opposing stances.',
          relatedJudgmentIds: [jid],
        });
        if (oq) {
          openQuestionPool.push(oq);
          linkedOqId = oq.id;
        }
      }
      // Emit structured conflict_candidates[] strictly held at pending_human_review
      // (never auto-compiled into draft.relationships without explicit human adoption).
      conflictCandidates.push({
        candidate_id: `conflict-cand:${idx}`,
        judgment_id: jid,
        focus: jdoc.focus,
        conflict_kind: peerRefs.length >= 2 ? 'peer_stance_conflict' : 'authority_override_conflict',
        highest_rank: topRank,
        authority_label: topic.authority_label || authorityLabel(topRank, langTag),
        source_refs: dedupStrings(topic.source_refs ?? []),
        ...(peerRefs.length >= 2 ? { conflicting_source_refs: peerRefs } : {}),
        ...(linkedOqId ? { open_question_id: linkedOqId } : {}),
        conflict_summary: textOf(topic.conflict_summary) || 'Conflicting trace stances detected; human decision required.',
        conflict_notes: Array.isArray(topic.conflict_notes) ? [...topic.conflict_notes] : [],
        status: 'pending_human_review',
        auto_compile_allowed: false,
        action_authorized: false,
      });
    }

    const normParent = normalizeJudgmentForTrace(jdoc, true);
    let perJ = 0;
    for (const cid of (topic.claim_ids ?? [])) {
      const tr = traceByClaimId.get(cid);
      if (!tr) continue;
      traceToJid.set(tr.trace_id, jid);
      if (perJ >= maxExemplarsPerJudgment) continue;
      const before = textOf(tr.rejected_before);
      const after = textOf(tr.accepted_after);
      const nb = normalizeForPairCompare(before);
      const na = normalizeForPairCompare(after);
      if (!nb || !na || nb === na || meaningfulCharCount(nb) < 3 || meaningfulCharCount(na) < 3 || PLACEHOLDER_TEXT_RE.test(before) || PLACEHOLDER_TEXT_RE.test(after)) {
        continue;
      }
      const contrastNote = buildContrastNote(tr, langTag);
      const contra = normParent ? detectExemplarProseContradiction({ accepted_after: after }, normParent) : null;
      if (contra) {
        filteredContradictions.push({
          id: `cand:${tr.trace_id.slice(-6)}`,
          judgment_id: jid,
          rejected_before: before,
          accepted_after: after,
          contrast_note: contrastNote,
          contradiction_reason: contra.reason,
        });
        continue;
      }
      const nativeEx = buildNativeExample(tr, contrastNote, langTag);
      if (!jdoc.example) {
        jdoc.example = nativeEx;
      } else {
        additionalExamples.push({
          id: `ex-alt:${tr.trace_id.slice(-6)}`,
          judgment_id: jid,
          example: nativeEx,
        });
      }
      perJ += 1;
    }

    draftJudgments.push(jdoc);
    topicRecords.push({ ...topic, judgment_id: jid });
  });

  if (draftJudgments.length === 0) {
    return {
      status: 'rejected',
      ok: false,
      schema: SCHEMA_VERSION,
      code: CODE_NO_PURE_TEXT_TRACES,
      error: 'No valid judgments could be distilled from supplied traces.',
      sovereignty: 'human_only',
      auto_apply_allowed: false,
      auto_sign_allowed: false,
      action_authorized: false,
      rejected_non_text: rejectedNonText,
    };
  }

  const validJids = new Set(draftJudgments.map(j => j.id));
  const authoringNotes = dedupAuthoringNotes(
    openQuestionPool,
    premisePool,
    additionalExamples,
    validJids,
    draftJudgments[0].id,
    traceToJid,
  );

  const summaryText = summaryInput || (
    zh
      ? `从 ${traces.length} 条纯文本工程与审稿轨迹中提炼的负向护栏与对比品味草稿。`
      : `Trace-crystallized negative guardrails and contrastive taste standards distilled from ${traces.length} pure-text traces.`
  );
  const scopeText = scopeInput || summaryText;

  // Keep only sources referenced by surviving judgments (or all if none capped)
  const keptSources = maxJudgments
    ? [...sourcesMap.values()].filter(s => draftJudgments.some(j => (j.source_refs ?? []).includes(s.id)))
    : [...sourcesMap.values()];

  const draftDoc = {
    format: DRAFT_FORMAT,
    asset: {
      id: slugifyId(options.asset_id || title, 'trace-crystallized-taste'),
      type: 'domain',
      title,
      summary: truncateText(summaryText, 400),
      language: langTag,
      version,
      provenance_mode: 'works',
      keywords: dedupStrings([domain, 'trace-first'], 16),
    },
    scope: truncateText(scopeText, 400),
    actors: [{ id: 'author', name: authorName, kind: 'person' }],
    creator: 'author',
    highest_question: draftJudgments[0].focus,
    boundaries: zh
      ? '本草稿仅基于已导入的纯文本轨迹提炼，须经人工审阅签收后才可编译发布。'
      : 'Distilled strictly from supplied pure-text traces; requires explicit human triage before compiling or publishing.',
    judgments: draftJudgments,
    sources: keptSources.length ? keptSources : [...sourcesMap.values()],
    timestamp,
  };

  // Call lint-core.js `runTraceCheck` directly in-process (single source of truth).
  const rawTraceCheck = runTraceCheck(draftDoc, {
    checkPure060: true,
    openQuestionIds: authoringNotes.open_questions.map(o => o.id),
  });
  const traceCheck = {
    ...rawTraceCheck,
    ok: rawTraceCheck.error_count === 0,
    action_authorized: false,
  };

  const countsByKind = {};
  for (const tr of traces) {
    const k = String(tr.trace_kind || 'unknown');
    countsByKind[k] = (countsByKind[k] ?? 0) + 1;
  }
  const ingestionSummary = {
    accepted_count: traces.length,
    rejected_non_text_count: rejectedNonText.length,
    counts_by_kind: countsByKind,
    accepted_traces: traces,
    rejected_non_text: rejectedNonText,
  };

  const triage = buildTriagePacket({
    draftDoc,
    topics: topicRecords,
    traceCheck,
    authoringNotes,
    filteredContradictions,
    conflictCandidates,
    ingestionSummary,
    lang: langTag,
  });

  const exampleCount = draftJudgments.filter(j => isObj(j.example)).length;
  const summary = {
    total_traces: traces.length + rejectedNonText.length,
    accepted_traces: traces.length,
    rejected_non_text_traces: rejectedNonText.length,
    judgment_count: draftJudgments.length,
    example_count: exampleCount,
    additional_example_count: authoringNotes.additional_examples.length,
    open_question_count: authoringNotes.open_questions.length,
    premise_note_count: authoringNotes.premise_notes.length,
    conflict_candidate_count: conflictCandidates.length,
    filtered_contradiction_count: filteredContradictions.length,
    needs_decision_count: triage.stage_b.needs_decision.length,
    ready_to_review_count: triage.stage_b.ready_to_review.length,
    conflicts_resolved: reduced.conflicts_resolved,
    trace_check_status: traceCheck.status,
    sovereignty: 'human_only',
    auto_apply_allowed: false,
  };

  return {
    status: 'extracted',
    ok: true,
    schema: SCHEMA_VERSION,
    format: 'json',
    sovereignty: 'human_only',
    auto_apply_allowed: false,
    auto_sign_allowed: false,
    action_authorized: false,
    draft: draftDoc,
    authoring_notes: authoringNotes,
    conflict_candidates: conflictCandidates,
    triage,
    trace_check: traceCheck,
    traces,
    rejected_non_text: rejectedNonText,
    filtered_contradictory_pairs: filteredContradictions,
    ingestion: {
      accepted_count: traces.length,
      rejected_non_text_count: rejectedNonText.length,
      counts_by_kind: countsByKind,
    },
    summary,
  };
}

// ---- Exporters: AGENTS.md, OKF v0.3 Markdown, and Human Summary --------------------

function stripContrastPrefix(text, isAfter) {
  return String(text || '').replace(isAfter ? AFTER_LABEL_RE : BEFORE_LABEL_RE, '').trim();
}

function yamlScalar(value) {
  const s = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  return JSON.stringify(s);
}

function collectConflictReferences(packet) {
  const refs = [];
  const draft = packet?.draft ?? {};
  const triage = packet?.triage ?? {};
  const notes = packet?.authoring_notes ?? {};

  for (const rel of (Array.isArray(draft.relationships) ? draft.relationships : [])) {
    if (!isObj(rel) || rel.kind !== 'conflict') continue;
    const related = [rel.from, rel.to].filter(Boolean);
    refs.push({
      id: rel.id || `conflict:${related.join(':')}`,
      kind: 'relationship_conflict',
      related_judgment_ids: related,
      summary: textOf(rel.statement) || 'Declared conflict brake.',
    });
  }

  const stageA = Array.isArray(triage.stage_a) ? triage.stage_a : [];
  const needs = Array.isArray(triage.stage_b?.needs_decision) ? triage.stage_b.needs_decision : [];
  const cardByJid = new Map(needs.filter(c => c.item_kind === 'judgment').map(c => [c.judgment_id, c]));
  for (const row of stageA) {
    if (!row?.has_conflict) continue;
    const card = cardByJid.get(row.judgment_id);
    refs.push({
      id: `authority-conflict:${row.judgment_id}`,
      kind: 'authority_conflict',
      related_judgment_ids: [row.judgment_id],
      summary: textOf(card?.conflict_summary) || `Conflicting trace stances detected for ${row.judgment_id}.`,
    });
  }

  for (const oq of (Array.isArray(notes.open_questions) ? notes.open_questions : [])) {
    if (!isObj(oq)) continue;
    refs.push({
      id: oq.id,
      kind: oq.state === 'conflicted' ? 'open_conflict_tension' : `open_tension_${oq.state}`,
      related_judgment_ids: Array.isArray(oq.related_judgment_ids) ? oq.related_judgment_ids : [],
      summary: textOf(oq.basis?.conflict_summary || oq.question),
    });
  }

  for (const fc of (Array.isArray(packet?.filtered_contradictory_pairs) ? packet.filtered_contradictory_pairs : [])) {
    if (!isObj(fc)) continue;
    refs.push({
      id: fc.id,
      kind: 'held_contradictory_example',
      related_judgment_ids: fc.judgment_id ? [fc.judgment_id] : [],
      summary: `Held back from draft (${fc.contradiction_reason}): ${truncateText(fc.accepted_after, 120)}`,
    });
  }

  return refs;
}

function renderAgentsMd(packet) {
  const draft = packet?.draft ?? {};
  const asset = draft.asset ?? {};
  const notes = packet?.authoring_notes ?? {};
  const triage = packet?.triage ?? {};
  const traceCheck = packet?.trace_check ?? {};
  const summary = packet?.summary ?? {};
  const judgments = Array.isArray(draft.judgments) ? draft.judgments : [];
  const stageAByJid = new Map((triage.stage_a ?? []).map(r => [r.judgment_id, r]));
  const conflictRefs = collectConflictReferences(packet);

  const lines = [];
  lines.push(`# ${asset.title || 'Trace-Crystallized Guardrails'} — AGENTS.md`);
  lines.push('');
  lines.push(`- **Asset ID**: \`${asset.id || 'trace-crystallized-taste'}\` (\`v${asset.version || '0.1.0'}\`, \`${asset.language || 'en'}\`)`);
  lines.push(`- **Sovereignty**: \`human_only\` (\`auto_apply_allowed: false\`; generated \`${draft.timestamp || ''}\`)`);
  lines.push(`- **Trace Check**: \`${traceCheck.status || 'unknown'}\` (errors: ${traceCheck.error_count ?? 0}, warnings: ${traceCheck.warning_count ?? 0}, examples: ${summary.example_count ?? 0})`);
  lines.push(`- **Precedence**: Reality > File — verified live codebase facts, tests, and logs take precedence over stale factual premises while keeping human boundaries and conflict brakes intact.`);
  lines.push('');

  lines.push('## Guardrails');
  lines.push('');
  for (const j of judgments) {
    const meta = stageAByJid.get(j.id);
    const linkedConflicts = conflictRefs.filter(c => c.related_judgment_ids.includes(j.id));
    lines.push(`### [\`${j.id}\`] ${j.focus}`);
    lines.push('');
    if (meta) lines.push(`- **Authority**: ${meta.authority_label}`);
    lines.push(`- **Rule**: ${j.statement}`);
    if (j.applies_when) lines.push(`- **Applies When**: ${j.applies_when}`);
    if (j.boundaries) lines.push(`- **Boundaries**: ${Array.isArray(j.boundaries) ? j.boundaries.join('; ') : j.boundaries}`);
    if (Array.isArray(j.exceptions) && j.exceptions.length) {
      lines.push('- **Conditional Exceptions**:');
      for (const ex of j.exceptions) {
        lines.push(`  - When ${ex.when}: ${ex.statement || ex.then || 'waive'}`);
      }
    }
    if (Array.isArray(j.misuse) && j.misuse.length) {
      lines.push('- **Misuse / Anti-Patterns**:');
      for (const mu of j.misuse) lines.push(`  - ${mu}`);
    }
    if (linkedConflicts.length) {
      lines.push(`- **Conflict-Brake Links**: ${linkedConflicts.map(c => `[\`${c.id}\`](#conflict-brake-links) (${c.kind})`).join(', ')}`);
    } else {
      lines.push('- **Conflict-Brake Links**: None declared');
    }
    if (Array.isArray(j.source_refs) && j.source_refs.length) {
      lines.push(`- **Sources**: ${j.source_refs.map(s => `\`${s}\``).join(', ')}`);
    }
    lines.push('');
  }

  lines.push('## Contrastive Before/After Examples');
  lines.push('');
  const withExamples = judgments.filter(j => isObj(j.example));
  if (withExamples.length === 0) {
    lines.push('_No contrastive before/after examples attached yet._');
    lines.push('');
  } else {
    for (const j of withExamples) {
      const ex = j.example;
      lines.push(`### \`${j.id}\` — ${ex.summary || j.focus}`);
      lines.push('');
      if (ex.context) lines.push(`- **Context**: ${ex.context}`);
      lines.push(`- **Before (Rejected)**: ${stripContrastPrefix(ex.input, false)}`);
      lines.push(`- **After (Accepted)**: ${stripContrastPrefix(ex.result, true)}`);
      lines.push(`- **Why (Contrast Rationale)**: ${ex.application}`);
      lines.push('');
    }
  }
  const extraExamples = Array.isArray(notes.additional_examples) ? notes.additional_examples : [];
  if (extraExamples.length > 0) {
    lines.push('### Additional Review Candidates (Not Yet Adopted)');
    lines.push('');
    for (const alt of extraExamples) {
      const ex = alt.example ?? {};
      lines.push(`- \`${alt.id}\` (for \`${alt.judgment_id}\`): Before: ${stripContrastPrefix(ex.input, false)} -> After: ${stripContrastPrefix(ex.result, true)} (${ex.application || ''})`);
    }
    lines.push('');
  }

  lines.push('## Conflict-Brake Links');
  lines.push('');
  if (conflictRefs.length === 0) {
    lines.push('- No cross-trace authority conflicts or conflict-brake edges detected.');
  } else {
    for (const ref of conflictRefs) {
      const targets = ref.related_judgment_ids.length ? ` -> ${ref.related_judgment_ids.map(id => `\`${id}\``).join(', ')}` : '';
      lines.push(`- **\`${ref.id}\`** (${ref.kind}${targets}): ${ref.summary}`);
    }
  }
  lines.push('');

  lines.push('## Open Tensions Requiring Human Review');
  lines.push('');
  const oqs = Array.isArray(notes.open_questions) ? notes.open_questions : [];
  const filtered = Array.isArray(packet?.filtered_contradictory_pairs) ? packet.filtered_contradictory_pairs : [];
  const prems = Array.isArray(notes.premise_notes) ? notes.premise_notes : [];
  if (oqs.length === 0 && filtered.length === 0 && prems.length === 0) {
    lines.push('- None. All ingested pure-text traces distilled without held open tensions.');
  } else {
    for (const oq of oqs) {
      const relStr = Array.isArray(oq.related_judgment_ids) && oq.related_judgment_ids.length
        ? ` (related: ${oq.related_judgment_ids.map(id => `\`${id}\``).join(', ')})`
        : '';
      lines.push(`- **[${String(oq.state || 'open').toUpperCase()}] \`${oq.id}\`**${relStr}: ${oq.question}`);
      if (oq.basis?.conflict_summary) lines.push(`  - Conflict: ${oq.basis.conflict_summary}`);
      else if (oq.basis?.decline_note) lines.push(`  - Declined by \`${oq.basis.declined_by}\`: ${oq.basis.decline_note}`);
      else if (oq.basis?.context_note) lines.push(`  - Context: ${oq.basis.context_note}`);
      lines.push('  - Status: `pending_human_review` · `excluded_from_relationships: true`');
    }
    for (const fc of filtered) {
      lines.push(`- **[HELD CONTRADICTION] \`${fc.id}\`** (for \`${fc.judgment_id}\`, reason: \`${fc.contradiction_reason}\`):`);
      lines.push(`  - Rejected before: ${fc.rejected_before}`);
      lines.push(`  - Contradictory candidate after: ${fc.accepted_after}`);
      lines.push('  - Status: held in human triage (`auto_apply_allowed: false`)');
    }
    for (const p of prems) {
      lines.push(`- **[PREMISE NOTE] \`${p.id}\`** (for \`${p.judgment_id}\`, as_of: \`${p.as_of}\`, stale_behavior: \`${p.stale_behavior}\`): ${p.premise} — Verify: ${p.verify_hint}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function renderOkfMarkdown(packet) {
  const draft = packet?.draft ?? {};
  const asset = draft.asset ?? {};
  const sources = Array.isArray(draft.sources) ? draft.sources : [];
  const conflictRefs = collectConflictReferences(packet);
  const judgments = Array.isArray(draft.judgments) ? draft.judgments : [];
  const notes = packet?.authoring_notes ?? {};
  const filtered = Array.isArray(packet?.filtered_contradictory_pairs) ? packet.filtered_contradictory_pairs : [];

  const fm = [];
  fm.push('---');
  fm.push('okf_version: "0.3"');
  fm.push('trust: "unverified"');
  fm.push('human_review_required: true');
  fm.push('sovereignty: "human_only"');
  fm.push('auto_apply_allowed: false');
  fm.push(`asset_id: ${yamlScalar(asset.id || 'trace-crystallized-taste')}`);
  fm.push(`title: ${yamlScalar(asset.title || 'Trace-Crystallized Taste Standards')}`);
  fm.push(`version: ${yamlScalar(asset.version || '0.1.0')}`);
  fm.push(`language: ${yamlScalar(asset.language || 'en')}`);
  fm.push(`generated_at: ${yamlScalar(draft.timestamp || nowUtcIso())}`);
  if (sources.length === 0) {
    fm.push('sources: []');
  } else {
    fm.push('sources:');
    for (const src of sources) {
      fm.push(`  - id: ${yamlScalar(src.id)}`);
      fm.push(`    identity: ${yamlScalar(src.identity || src.id)}`);
      fm.push(`    title: ${yamlScalar(src.title || src.id)}`);
    }
  }
  if (conflictRefs.length === 0) {
    fm.push('conflict_references: []');
  } else {
    fm.push('conflict_references:');
    for (const ref of conflictRefs) {
      fm.push(`  - id: ${yamlScalar(ref.id)}`);
      fm.push(`    kind: ${yamlScalar(ref.kind)}`);
      fm.push(`    related_judgment_ids: [${ref.related_judgment_ids.map(yamlScalar).join(', ')}]`);
      fm.push(`    summary: ${yamlScalar(ref.summary)}`);
    }
  }
  fm.push('---');
  fm.push('');
  fm.push(`# ${asset.title || 'Trace-Crystallized Taste Standards'}`);
  fm.push('');
  if (draft.scope) {
    fm.push(`> ${draft.scope}`);
    fm.push('');
  }
  fm.push('## Judgments & Negative Guardrails');
  fm.push('');
  for (const j of judgments) {
    fm.push(`### ${j.id}: ${j.focus}`);
    fm.push('');
    fm.push(`- **Statement**: ${j.statement}`);
    if (j.applies_when) fm.push(`- **Applies When**: ${j.applies_when}`);
    if (j.boundaries) fm.push(`- **Boundaries**: ${Array.isArray(j.boundaries) ? j.boundaries.join('; ') : j.boundaries}`);
    if (Array.isArray(j.misuse) && j.misuse.length) {
      fm.push(`- **Misuse**: ${j.misuse.join('; ')}`);
    }
    if (isObj(j.example)) {
      fm.push(`- **Contrastive Example**: Before: ${stripContrastPrefix(j.example.input, false)} | After: ${stripContrastPrefix(j.example.result, true)} | Why: ${j.example.application}`);
    }
    fm.push('');
  }

  fm.push('## Conflict References & Open Tensions');
  fm.push('');
  const oqs = Array.isArray(notes.open_questions) ? notes.open_questions : [];
  if (conflictRefs.length === 0 && oqs.length === 0 && filtered.length === 0) {
    fm.push('- None declared.');
  } else {
    for (const ref of conflictRefs) {
      fm.push(`- \`${ref.id}\` (${ref.kind}): ${ref.summary}`);
    }
  }
  fm.push('');
  return fm.join('\n');
}

function renderExtractTraceHuman(packet) {
  if (!packet || packet.ok === false || packet.status === 'rejected') {
    const lines = [
      `Extract Trace [REJECTED]: ${packet?.code || 'KDNA_TRACE_EXTRACTION_FAILED'}`,
      `  ${packet?.error || packet?.reason || 'Trace extraction failed.'}`,
    ];
    if (Array.isArray(packet?.rejected_non_text) && packet.rejected_non_text.length > 0) {
      lines.push(`  Rejected non-text inputs: ${packet.rejected_non_text.length}`);
    }
    return lines.join('\n') + '\n';
  }
  const draft = packet.draft ?? {};
  const asset = draft.asset ?? {};
  const summary = packet.summary ?? {};
  const tc = packet.trace_check ?? {};
  const notes = packet.authoring_notes ?? {};
  const triage = packet.triage ?? {};
  const stageA = Array.isArray(triage.stage_a) ? triage.stage_a : [];
  const needs = Array.isArray(triage.stage_b?.needs_decision) ? triage.stage_b.needs_decision : [];

  const lines = [];
  lines.push(`Extract Trace: ${asset.title || 'Trace-Crystallized Taste Standards'} (${asset.id || 'trace-crystallized-taste'} · v${asset.version || '0.1.0'} · ${asset.language || 'en'})`);
  lines.push(`Sovereignty: human_only (auto_apply_allowed=false; explicit human triage required)`);
  lines.push(`Traces: ${summary.accepted_traces ?? 0} accepted, ${summary.rejected_non_text_traces ?? 0} non-text rejected | Judgments: ${summary.judgment_count ?? 0} | Contrastive examples: ${summary.example_count ?? 0}`);
  lines.push('');

  lines.push(`Guardrails (${(draft.judgments ?? []).length}):`);
  for (const j of (draft.judgments ?? [])) {
    const meta = stageA.find(r => r.judgment_id === j.id);
    const rankTag = meta ? `[${meta.authority_label}]` : '';
    const exTag = isObj(j.example) ? ' [example]' : '';
    const conflictTag = meta?.has_conflict ? ' [CONFLICT]' : '';
    lines.push(`  - ${j.id} ${rankTag}${exTag}${conflictTag}: ${j.focus}`);
    lines.push(`    Rule: ${j.statement}`);
    if (j.boundaries) lines.push(`    Boundary: ${Array.isArray(j.boundaries) ? j.boundaries.join('; ') : j.boundaries}`);
    if (Array.isArray(j.misuse) && j.misuse.length) lines.push(`    Misuse: ${j.misuse[0]}`);
  }
  lines.push('');

  lines.push(`Triage Queue: ${needs.length} needs_decision, ${triage.stage_b?.ready_to_review?.length ?? 0} ready_to_review, ${notes.open_questions?.length ?? 0} open_questions, ${packet.filtered_contradictory_pairs?.length ?? 0} held_contradictions`);
  for (const item of needs) {
    if (item.item_kind === 'open_question') {
      lines.push(`  ! [open_question/${item.state}] ${item.open_question_id}: ${item.question}`);
    } else if (item.item_kind === 'filtered_example_candidate') {
      lines.push(`  ! [held_contradiction] ${item.candidate_id} (${item.judgment_id}): ${item.reason}`);
    } else {
      lines.push(`  ! [${item.item_kind}] ${item.judgment_id}: ${(item.attention_reasons ?? []).join(', ')}${item.conflict_summary ? ` — ${item.conflict_summary}` : ''}`);
    }
  }
  lines.push('');

  const tcStatus = String(tc.status || 'clean').toUpperCase();
  lines.push(`Trace Check [${tcStatus}] (errors=${tc.error_count ?? 0}, warnings=${tc.warning_count ?? 0}, examples=${tc.example_count ?? 0})`);
  for (const err of (tc.errors ?? [])) {
    lines.push(`  ERR ${err.code}: ${err.message}`);
  }
  for (const warn of (tc.warnings ?? [])) {
    lines.push(`  WARN ${warn.code}: ${warn.message}`);
  }
  return lines.join('\n') + '\n';
}

// ---- Raw-Ore Conversation & Session Adapters (Pure JS, Zero AI Prose) --------------

const CHAT_USER_ROLES = new Set([
  'user', 'human', 'me', 'you', 'prompt', '我', '用户', '提问',
]);
const CHAT_NON_USER_ROLES = new Set([
  'assistant', 'model', 'ai', 'bot', 'system', 'developer', 'tool', 'function',
  'claude', 'chatgpt', 'gpt', 'gemini', 'deepseek', 'kimi', 'doubao', 'yuanbao',
  'qwen', 'perplexity', 'grok', 'copilot', 'response', '助手', '模型', '回答', 'ai回复', 'ai 回复',
]);
const TRIVIAL_CHAT_TURNS = new Set([
  'ok', 'okay', 'yes', 'no', 'thanks', 'thank you', 'thx', 'sure', 'continue', 'go on', 'got it', 'lgtm',
  '好的', '好', '谢谢', '继续', '嗯', '是的', '明白', '收到',
]);
const USER_CORRECTION_PREFIX_RE = /^(?:no[,.\s!]|don['’]?t\b|do not\b|stop\b|never\b|wrong[,.\s!]|instead[,.\s]|actually[,.\s]|不对|不要|别|禁止|严禁|不行|改一下)/iu;
const SESSION_BOILERPLATE_PREFIXES = [
  '<environment_context>',
  '<instructions>',
  '<command-name>',
  '<local-command-stdout>',
  '<local-command-caveat>',
  '<system-reminder>',
  '# agents.md instructions',
];
const CHAT_MEMO_PLATFORM_HINTS = new Set([
  'chat memo', 'chat-memo', 'chatmemo', 'chatgpt', 'openai', 'claude', 'anthropic',
  'gemini', 'deepseek', 'kimi', 'doubao', 'yuanbao', 'qwen', 'perplexity', 'grok', 'poe',
]);

function coerceTraceTimestamp(value, fallbackTs) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? Math.round(value * 1000) : Math.round(value);
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return coerceUtcIso(value, fallbackTs);
}

function normalizeChatRole(raw) {
  let clean = textOf(raw).toLowerCase();
  if (!clean) return 'unknown';
  // Strip leading emoji/punctuation/bullets linearly (zero regex backtracking)
  let start = 0;
  while (start < clean.length) {
    const code = clean.charCodeAt(start);
    const isAsciiAlphaNum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    const isCjk = code >= 0x4e00 && code <= 0x9fff;
    if (isAsciiAlphaNum || isCjk) break;
    start += 1;
  }
  clean = clean.slice(start).trim();
  // Strip optional parenthesized timestamp or trailing colon, e.g. "user (2026-12-10):"
  const parenIdx = clean.indexOf('(');
  if (parenIdx > 0) clean = clean.slice(0, parenIdx).trim();
  const cjkParenIdx = clean.indexOf('（');
  if (cjkParenIdx > 0) clean = clean.slice(0, cjkParenIdx).trim();
  while (clean.endsWith(':') || clean.endsWith('：') || clean.endsWith('*')) {
    clean = clean.slice(0, -1).trim();
  }
  if (CHAT_USER_ROLES.has(clean)) return 'user';
  if (CHAT_NON_USER_ROLES.has(clean)) return 'non_user';
  // Handle prefix forms like "assistant · claude" or "chatgpt 4o"
  const firstToken = clean.split(/[\s·|/\-—]+/)[0] || '';
  if (CHAT_USER_ROLES.has(firstToken) && clean.length <= 24) return 'user';
  if (CHAT_NON_USER_ROLES.has(firstToken) && clean.length <= 36) return 'non_user';
  return 'unknown';
}

function extractTextFromMessageContent(content, { allowToolResult = false } = {}) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === 'string') {
        if (part.trim()) parts.push(part.trim());
      } else if (isObj(part)) {
        const pType = textOf(part.type).toLowerCase();
        if (!allowToolResult && (pType === 'tool_result' || pType === 'tool_use' || pType === 'function_call' || pType === 'function_call_output' || pType === 'image' || pType === 'image_url' || pType === 'reasoning')) {
          continue;
        }
        if (pType === '' || pType === 'text' || pType === 'input_text' || pType === 'output_text') {
          const t = textOf(part.text ?? part.value ?? part.content);
          if (t) parts.push(t);
        }
      }
    }
    return parts.join('\n').trim();
  }
  if (isObj(content)) {
    if (Array.isArray(content.parts)) {
      const parts = content.parts.filter(p => typeof p === 'string' && p.trim()).map(p => p.trim());
      if (parts.length) return parts.join('\n').trim();
    }
    const direct = textOf(content.text ?? content.value);
    if (direct) return direct;
  }
  return '';
}

function isSessionBoilerplate(text) {
  const low = String(text || '').trim().toLowerCase();
  if (!low) return true;
  return SESSION_BOILERPLATE_PREFIXES.some(prefix => low.startsWith(prefix));
}

function stripTrailingTurnPunctuation(text) {
  const s = String(text || '').trim().toLowerCase();
  let end = s.length;
  while (end > 0 && '.!?。！？'.includes(s[end - 1])) {
    end -= 1;
  }
  return s.slice(0, end);
}

function filterTrivialUserTurns(turns) {
  const nonEmpty = turns.filter(t => meaningfulCharCount(t.text) >= 2);
  if (nonEmpty.length <= 1) return nonEmpty;
  const substantive = nonEmpty.filter(t => !TRIVIAL_CHAT_TURNS.has(stripTrailingTurnPunctuation(t.text)));
  return substantive.length > 0 ? substantive : nonEmpty;
}

function buildUserTurnTraces(rawTurns, {
  traceKind,
  sourceKind,
  sourcePrefix,
  sourceHint = 'input',
  defaultRecordedAt = null,
}) {
  const fallbackTs = nowUtcIso(defaultRecordedAt);
  const traces = [];
  const openQuestions = [];
  const rejected = [];
  const turns = filterTrivialUserTurns(rawTurns);

  turns.forEach((turn, idx0) => {
    const idx = idx0 + 1;
    const text = textOf(turn.text);
    const locator = sanitizeLocator(turn.anchor || `${sourcePrefix}:${idx}`);
    const err = checkPureTextPayload({ text, mediaType: 'text/plain', pathHint: sourceHint });
    if (err) {
      rejected.push({ code: CODE_NON_TEXT_REJECTED, locator, reason: err });
      return;
    }
    if (!text) return;

    const ex = extractBeforeAfterFromText(text);
    const recordedAt = coerceTraceTimestamp(turn.recordedAt, fallbackTs);
    const convLabel = truncateText(textOf(turn.conversationTitle) || textOf(turn.conversationId) || path.basename(sanitizeLocator(sourceHint)), 72);
    const isCorrection = USER_CORRECTION_PREFIX_RE.test(text);
    const origin = isCorrection ? 'correction' : 'curated';
    const authorityRank = isCorrection ? AUTHORITY_RANK_FEEDBACK : AUTHORITY_RANK_AUTHOR;
    const srcSlug = slugifyId(`${turn.conversationId || sourcePrefix}-m${idx}`, `${sourcePrefix}-${idx}`).slice(0, 56);
    const sourceRef = `src:${sourcePrefix}-${srcSlug}`;
    const anchor = sanitizeLocator(turn.anchor || `${sourcePrefix}:${srcSlug}`);
    const sourceIdentity = sanitizeLocator(turn.sourceIdentity || `${sourcePrefix}:${turn.conversationId || convLabel}`);

    const hasGuardrailCue = NEGATIVE_GUARDRAIL_CUE_RE.test(text) || EXPLICIT_BRAKE_SIGNAL_RE.test(text);
    const isOq = !ex.before && !ex.after && !hasGuardrailCue && (OPEN_QUESTION_CUE_RE.test(text) || DECLINED_CUE_RE.test(text));
    if (isOq) {
      const oq = buildOpenQuestionNote({
        rawId: `oq:${sourcePrefix}-${srcSlug}`,
        question: firstQuestionOrLine(text, `Unresolved question in ${convLabel}`),
        state: DECLINED_CUE_RE.test(text) ? 'declined' : 'open',
        recordedAt,
        scopeNote: `User-authored turn in ${convLabel} (${anchor})`,
        sourceRefs: [sourceRef],
        contextNote: text.slice(0, 320),
      });
      if (oq) openQuestions.push(oq);
    }

    const firstLine = text.split(/\r?\n/).map(s => s.trim()).find(Boolean) || convLabel;
    const turnTitle = turn.title
      ? truncateText(turn.title, 100)
      : (turns.length === 1 && turn.conversationTitle
        ? truncateText(turn.conversationTitle, 100)
        : truncateText(firstLine, 80));
    const rec = makeTraceRecord({
      digestSeed: `${traceKind}:${anchor}:${text}`,
      traceKind,
      origin,
      authorityRank,
      title: turnTitle,
      sourceRef,
      sourceIdentity,
      sourceKind,
      anchor,
      recordedAt,
      context: textOf(turn.context) || `User-authored turn in "${convLabel}" (${anchor})`,
      before: ex.before,
      after: ex.after,
      rationale: ex.rationale || text,
      rawText: text,
      mediaType: 'text/plain',
      locatorNote: anchor,
    });
    if (isOq) rec.open_question_only = true;
    traces.push(rec);
  });

  return { ok: true, traces, open_questions: openQuestions, rejected_non_text: rejected };
}

function isChatGptConversationObject(obj) {
  if (!isObj(obj) || !isObj(obj.mapping)) return false;
  const vals = Object.values(obj.mapping);
  if (vals.length === 0) return true;
  return vals.some(node => isObj(node) && (Object.hasOwn(node, 'message') || Array.isArray(node.children) || Object.hasOwn(node, 'parent')));
}

function parseChatGptExport(parsed, { sourceHint = 'conversations.json', defaultRecordedAt = null } = {}) {
  const convs = Array.isArray(parsed) ? parsed.filter(isChatGptConversationObject) : (isChatGptConversationObject(parsed) ? [parsed] : []);
  const rawTurns = [];
  convs.forEach((conv, cIdx) => {
    const convId = textOf(conv.id || conv.conversation_id) || `conv-${cIdx + 1}`;
    const convTitle = textOf(conv.title) || `ChatGPT Conversation ${cIdx + 1}`;
    const entries = Object.entries(conv.mapping || {});
    const collected = [];
    entries.forEach(([nodeKey, node], orderIdx) => {
      if (!isObj(node) || !isObj(node.message)) return;
      const msg = node.message;
      if (msg.metadata?.is_visually_hidden_from_conversation === true) return;
      const role = textOf(msg.author?.role).toLowerCase();
      if (role !== 'user') return;
      const text = extractTextFromMessageContent(msg.content);
      if (!text) return;
      const msgId = textOf(msg.id || node.id || nodeKey) || `m${orderIdx + 1}`;
      collected.push({
        orderIdx,
        sortTime: typeof msg.create_time === 'number' && Number.isFinite(msg.create_time) ? msg.create_time : Number.MAX_SAFE_INTEGER,
        conversationId: convId,
        conversationTitle: convTitle,
        recordedAt: msg.create_time ?? conv.create_time ?? conv.update_time ?? null,
        sourceIdentity: `chatgpt:${convId}`,
        anchor: `conv:${convId}#msg:${msgId}`,
        context: `ChatGPT user turn in "${convTitle}" (conv:${convId}#msg:${msgId})`,
        text,
      });
    });
    collected.sort((a, b) => (a.sortTime !== b.sortTime ? a.sortTime - b.sortTime : a.orderIdx - b.orderIdx));
    rawTurns.push(...collected);
  });
  return buildUserTurnTraces(rawTurns, {
    traceKind: 'chatgpt_export',
    sourceKind: 'chatgpt_export',
    sourcePrefix: 'chatgpt',
    sourceHint,
    defaultRecordedAt,
  });
}

function isClaudeConversationObject(obj) {
  return isObj(obj) && Array.isArray(obj.chat_messages);
}

function parseClaudeExport(parsed, { sourceHint = 'conversations.json', defaultRecordedAt = null } = {}) {
  const convs = Array.isArray(parsed) ? parsed.filter(isClaudeConversationObject) : (isClaudeConversationObject(parsed) ? [parsed] : []);
  const rawTurns = [];
  convs.forEach((conv, cIdx) => {
    const convId = textOf(conv.uuid || conv.id) || `conv-${cIdx + 1}`;
    const convTitle = textOf(conv.name || conv.title) || `Claude Conversation ${cIdx + 1}`;
    (Array.isArray(conv.chat_messages) ? conv.chat_messages : []).forEach((msg, mIdx) => {
      if (!isObj(msg)) return;
      const role = normalizeChatRole(msg.sender ?? msg.role);
      if (role !== 'user') return;
      const text = textOf(msg.text) || extractTextFromMessageContent(msg.content);
      if (!text) return;
      const msgId = textOf(msg.uuid || msg.id) || `turn-${mIdx + 1}`;
      rawTurns.push({
        conversationId: convId,
        conversationTitle: convTitle,
        recordedAt: msg.created_at ?? conv.created_at ?? conv.updated_at ?? null,
        sourceIdentity: `claude:${convId}`,
        anchor: `conv:${convId}#msg:${msgId}`,
        context: `Claude user turn in "${convTitle}" (conv:${convId}#msg:${msgId})`,
        text,
      });
    });
  });
  return buildUserTurnTraces(rawTurns, {
    traceKind: 'claude_export',
    sourceKind: 'claude_export',
    sourcePrefix: 'claude',
    sourceHint,
    defaultRecordedAt,
  });
}

function isChatMessageObject(obj) {
  if (!isObj(obj)) return false;
  // Never misclassify explicit KDNA trace/PR/postmortem records as generic chat messages
  if (obj.rationale || obj.rejected_before || obj.accepted_after || obj.pr_id || obj.diff_hunk || obj.what_went_wrong || obj.trace_id) {
    return false;
  }
  const rawRole = obj.role ?? obj.sender ?? obj.author?.role ?? obj.speaker;
  if (typeof rawRole !== 'string' || !rawRole.trim()) return false;
  const norm = normalizeChatRole(rawRole);
  if (norm === 'unknown') return false;
  return obj.content !== undefined || obj.text !== undefined || obj.message !== undefined;
}

function isChatMemoConversationObject(obj) {
  return isObj(obj) && Array.isArray(obj.messages) && obj.messages.some(isChatMessageObject);
}

function detectChatMemoJson(parsed) {
  if (Array.isArray(parsed)) {
    if (parsed.some(isChatMemoConversationObject)) return { kind: 'conv_array', convs: parsed.filter(isChatMemoConversationObject), meta: {} };
    if (parsed.length > 0 && parsed.every(isChatMessageObject)) {
      return { kind: 'msg_array', convs: [{ messages: parsed }], meta: {} };
    }
    return null;
  }
  if (!isObj(parsed)) return null;
  if (isChatMemoConversationObject(parsed)) {
    return { kind: 'single_conv', convs: [parsed], meta: parsed };
  }
  for (const wrapperKey of ['conversations', 'chats', 'sessions', 'data']) {
    const inner = parsed[wrapperKey];
    if (Array.isArray(inner) && inner.length > 0) {
      if (inner.some(isChatGptConversationObject)) return { kind: 'chatgpt_wrapped', convs: inner, meta: parsed };
      if (inner.some(isClaudeConversationObject)) return { kind: 'claude_wrapped', convs: inner, meta: parsed };
      if (inner.some(isChatMemoConversationObject)) return { kind: 'conv_array', convs: inner.filter(isChatMemoConversationObject), meta: parsed };
    }
  }
  return null;
}

function parseChatMemoJson(parsed, { sourceHint = 'chat-memo.json', defaultRecordedAt = null } = {}) {
  const detected = detectChatMemoJson(parsed);
  if (!detected) return null;
  if (detected.kind === 'chatgpt_wrapped') {
    return parseChatGptExport(detected.convs, { sourceHint, defaultRecordedAt });
  }
  if (detected.kind === 'claude_wrapped') {
    return parseClaudeExport(detected.convs, { sourceHint, defaultRecordedAt });
  }
  const topPlatform = textOf(detected.meta?.platform || detected.meta?.source || detected.meta?.exported_by);
  const rawTurns = [];
  detected.convs.forEach((conv, cIdx) => {
    const platform = slugifyId(textOf(conv.platform || conv.source || topPlatform), 'chat');
    const convId = textOf(conv.id || conv.uuid || conv.conversation_id) || `conv-${cIdx + 1}`;
    const convTitle = textOf(conv.title || conv.name) || `Chat Memo ${cIdx + 1}`;
    (Array.isArray(conv.messages) ? conv.messages : []).forEach((msg, mIdx) => {
      if (!isObj(msg)) return;
      const role = normalizeChatRole(msg.role ?? msg.sender ?? msg.author?.role ?? msg.speaker);
      if (role !== 'user') return;
      const text = extractTextFromMessageContent(msg.content ?? msg.text ?? msg.message);
      if (!text) return;
      const msgId = textOf(msg.id || msg.uuid) || String(mIdx + 1);
      rawTurns.push({
        conversationId: convId,
        conversationTitle: convTitle,
        recordedAt: msg.timestamp ?? msg.created_at ?? msg.create_time ?? conv.created_at ?? conv.updated_at ?? null,
        sourceIdentity: `chat-memo:${platform}:${convId}`,
        anchor: `chat-memo:${platform}:${convId}#msg:${msgId}`,
        context: `Chat Memo (${platform}) user turn in "${convTitle}" (#msg:${msgId})`,
        text,
      });
    });
  });
  return buildUserTurnTraces(rawTurns, {
    traceKind: 'chat_memo',
    sourceKind: 'chat_memo',
    sourcePrefix: 'chatmemo',
    sourceHint,
    defaultRecordedAt,
  });
}

function matchMarkdownSpeakerHeader(line, { allowPlainColon = false } = {}) {
  const trimmed = String(line || '').trim();
  if (!trimmed) return null;
  // 1. Heading speaker marker: ## User / ### Assistant / ## 👤 User (timestamp)
  const heading = parseAtxHeading(trimmed);
  if (heading && heading.level >= 2 && heading.level <= 4) {
    const role = normalizeChatRole(heading.title);
    if (role !== 'unknown') return { role, inlineText: '' };
  }
  // 2. Bold speaker marker: **User**: text  |  **User:** text  |  > **Assistant**: text
  let work = trimmed;
  if (work.startsWith('>')) work = work.slice(1).trimStart();
  if (work.startsWith('**')) {
    const closeBold = work.indexOf('**', 2);
    if (closeBold > 2 && closeBold <= 48) {
      let label = work.slice(2, closeBold).trim();
      let rest = work.slice(closeBold + 2).trimStart();
      const labelHadColon = label.endsWith(':') || label.endsWith('：');
      const restHasColon = rest.startsWith(':') || rest.startsWith('：');
      if (labelHadColon || restHasColon || rest === '') {
        if (restHasColon) rest = rest.slice(1).trimStart();
        const role = normalizeChatRole(label);
        if (role !== 'unknown') return { role, inlineText: rest };
      }
    }
  }
  // 3. Plain label marker: User: text  |  Assistant: text  |  我：text
  if (allowPlainColon) {
    const cAscii = work.indexOf(':');
    const cFull = work.indexOf('：');
    const sep = cAscii !== -1 && cFull !== -1 ? Math.min(cAscii, cFull) : Math.max(cAscii, cFull);
    if (sep > 0 && sep <= 28) {
      const label = work.slice(0, sep).trim();
      const rest = work.slice(sep + 1).trimStart();
      const role = normalizeChatRole(label);
      if (role !== 'unknown') return { role, inlineText: rest };
    }
  }
  return null;
}

function parseChatMemoMarkdown(rawText, { sourceHint = 'chat-memo.md', defaultRecordedAt = null } = {}) {
  const { meta, body, bodyStartLine } = parseLeadingYamlFrontmatter(rawText);
  const lines = String(body || '').split(/\r?\n/);
  const fmPlatformRaw = textOf(meta?.platform || meta?.source || meta?.exported_by || meta?.app);
  const fmLooksLikeChatMemo = Boolean(
    fmPlatformRaw && [...CHAT_MEMO_PLATFORM_HINTS].some(h => fmPlatformRaw.toLowerCase().includes(h)),
  );

  // First pass: detect whether speaker headers exist outside code fences
  const scanTurns = (allowPlainColon) => {
    const found = [];
    let inFence = false;
    let fenceChar = '';
    let curRole = null;
    let curStart = bodyStartLine;
    let curLines = [];
    const flush = () => {
      if (!curRole) return;
      const content = curLines.join('\n').trim();
      if (content) found.push({ role: curRole, startLine: curStart, text: content });
    };
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (isCodeFenceLine(trimmed)) {
        const ch = trimmed[0];
        if (!inFence) { inFence = true; fenceChar = ch; }
        else if (ch === fenceChar) { inFence = false; fenceChar = ''; }
        if (curRole) curLines.push(line);
        continue;
      }
      if (!inFence) {
        const sp = matchMarkdownSpeakerHeader(line, { allowPlainColon });
        if (sp) {
          flush();
          curRole = sp.role;
          curStart = bodyStartLine + i;
          curLines = sp.inlineText ? [sp.inlineText] : [];
          continue;
        }
      }
      if (curRole) curLines.push(line);
    }
    flush();
    return found;
  };

  let turns = scanTurns(false);
  let hasUser = turns.some(t => t.role === 'user');
  let hasNonUser = turns.some(t => t.role === 'non_user');
  if (!hasUser || (!hasNonUser && !fmLooksLikeChatMemo)) {
    const plainTurns = scanTurns(true);
    const pUser = plainTurns.some(t => t.role === 'user');
    const pNonUser = plainTurns.some(t => t.role === 'non_user');
    if (pUser && (pNonUser || fmLooksLikeChatMemo)) {
      turns = plainTurns;
      hasUser = pUser;
      hasNonUser = pNonUser;
    }
  }
  if (!hasUser || (!hasNonUser && !fmLooksLikeChatMemo)) return null;

  const fileBase = path.basename(sanitizeLocator(sourceHint, 'chat-memo.md'));
  const platform = slugifyId(fmPlatformRaw, 'chat-memo');
  const convId = textOf(meta?.id || meta?.conversation_id) || slugifyId(path.basename(fileBase, path.extname(fileBase)), 'memo');
  const convTitle = textOf(meta?.title) || path.basename(fileBase, path.extname(fileBase)) || 'Chat Memo Export';
  const recordedAt = meta?.created_at || meta?.date || meta?.updated_at || null;

  const userOnly = turns
    .filter(t => t.role === 'user')
    .map((t, idx) => ({
      conversationId: convId,
      conversationTitle: convTitle,
      recordedAt,
      sourceIdentity: `chat-memo:${platform}:${fileBase}`,
      anchor: `chat-memo:${platform}:${fileBase}#turn-${idx + 1}-L${t.startLine}`,
      context: `Chat Memo (${platform}) user turn #${idx + 1} in "${convTitle}" (${fileBase}#L${t.startLine})`,
      text: t.text,
    }));

  return buildUserTurnTraces(userOnly, {
    traceKind: 'chat_memo',
    sourceKind: 'chat_memo',
    sourcePrefix: 'chatmemo',
    sourceHint,
    defaultRecordedAt,
  });
}

function parseSessionJsonl(rawText, { sourceHint = 'session.jsonl', defaultRecordedAt = null } = {}) {
  const lines = String(rawText || '').split(/\r?\n/);
  const parsedRows = [];
  let nonEmptyLines = 0;
  let malformedLines = 0;
  let nonJsonLines = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    nonEmptyLines += 1;
    if (!trimmed.startsWith('{')) {
      nonJsonLines += 1;
      continue;
    }
    try {
      const obj = JSON.parse(trimmed);
      if (!isObj(obj)) {
        malformedLines += 1;
        continue;
      }
      parsedRows.push({ lineNo: i + 1, obj });
    } catch {
      malformedLines += 1;
    }
  }
  if (nonEmptyLines === 0) return null;
  const lowerHint = String(sourceHint || '').toLowerCase();
  const isJsonlHint = lowerHint.endsWith('.jsonl') || lowerHint.endsWith('.ndjson');
  if (parsedRows.length === 0) {
    if (isJsonlHint && nonJsonLines === 0 && malformedLines > 0) {
      return { ok: true, traces: [], open_questions: [], rejected_non_text: [] };
    }
    return null;
  }
  if (nonJsonLines > 0 && parsedRows.length < nonJsonLines) return null;

  // Detect whether this JSONL contains chat/session transcript events vs KDNA trace objects
  let detectedKind = null;
  let sessionId = '';
  const rawTurns = [];
  const seenTurnKeys = new Set();
  const fileBase = path.basename(sanitizeLocator(sourceHint, 'session.jsonl'));

  for (const { lineNo, obj } of parsedRows) {
    const objType = textOf(obj.type).toLowerCase();
    if (obj.sessionId && !sessionId) sessionId = textOf(obj.sessionId);
    if (objType === 'session_meta' && isObj(obj.payload) && obj.payload.id && !sessionId) {
      sessionId = textOf(obj.payload.id);
      detectedKind = 'codex_session';
      continue;
    }

    // 1. OpenAI Codex JSONL (`event_msg` / `response_item` / `turn_context`)
    if (objType === 'event_msg' || objType === 'response_item' || objType === 'turn_context') {
      detectedKind = 'codex_session';
      const payload = isObj(obj.payload) ? obj.payload : null;
      if (!payload) continue;
      let userText = '';
      if (objType === 'event_msg' && textOf(payload.type).toLowerCase() === 'user_message') {
        userText = extractTextFromMessageContent(payload.message ?? payload.text);
      } else if (objType === 'response_item' && textOf(payload.type).toLowerCase() === 'message' && normalizeChatRole(payload.role) === 'user') {
        userText = extractTextFromMessageContent(payload.content);
      }
      if (!userText || isSessionBoilerplate(userText)) continue;
      const dedupKey = normalizeWs(userText);
      if (seenTurnKeys.has(dedupKey)) continue;
      seenTurnKeys.add(dedupKey);
      rawTurns.push({
        conversationId: sessionId || slugifyId(fileBase, 'codex'),
        conversationTitle: `Codex Session ${sessionId || fileBase}`,
        recordedAt: obj.timestamp ?? payload.timestamp ?? null,
        sourceIdentity: `codex:${fileBase}:L${lineNo}`,
        anchor: `${fileBase}#L${lineNo}`,
        context: `Codex user turn (${fileBase}#L${lineNo})`,
        text: userText,
      });
      continue;
    }

    // 2. Claude Code JSONL (`type: "user"|"assistant"|"system"|"summary"|"progress"`, `message: {role, content}`)
    if (['user', 'assistant', 'system', 'summary', 'progress', 'file-history-snapshot', 'queue-operation'].includes(objType)
      || (isObj(obj.message) && typeof obj.message.role === 'string')) {
      if (!detectedKind) detectedKind = 'claude_code_session';
      if (obj.isMeta === true) continue;
      const msgRole = normalizeChatRole(obj.message?.role ?? objType);
      if (msgRole !== 'user') continue;
      const userText = extractTextFromMessageContent(obj.message?.content ?? obj.content ?? obj.text);
      if (!userText || isSessionBoilerplate(userText)) continue;
      const msgUuid = textOf(obj.uuid || obj.id);
      const dedupKey = normalizeWs(userText);
      if (seenTurnKeys.has(dedupKey)) continue;
      seenTurnKeys.add(dedupKey);
      rawTurns.push({
        conversationId: sessionId || slugifyId(fileBase, 'claude-code'),
        conversationTitle: `Claude Code Session ${sessionId || fileBase}`,
        recordedAt: obj.timestamp ?? obj.created_at ?? null,
        sourceIdentity: `claude-code:${fileBase}:L${lineNo}`,
        anchor: `${fileBase}#L${lineNo}${msgUuid ? `:${msgUuid}` : ''}`,
        context: `Claude Code user turn (${fileBase}#L${lineNo})`,
        text: userText,
      });
      continue;
    }

    // 3. Generic chat JSONL (`{role: "user"|"assistant", content: ...}` or `{sender: "human", text: ...}`)
    if (isChatMessageObject(obj)) {
      if (!detectedKind) detectedKind = 'session_jsonl';
      const role = normalizeChatRole(obj.role ?? obj.sender ?? obj.author?.role ?? obj.speaker);
      if (role !== 'user') continue;
      const userText = extractTextFromMessageContent(obj.content ?? obj.text ?? obj.message);
      if (!userText || isSessionBoilerplate(userText)) continue;
      const msgId = textOf(obj.id || obj.uuid);
      rawTurns.push({
        conversationId: sessionId || slugifyId(fileBase, 'session'),
        conversationTitle: `Session Transcript ${fileBase}`,
        recordedAt: obj.timestamp ?? obj.created_at ?? null,
        sourceIdentity: `session:${fileBase}:L${lineNo}`,
        anchor: `${fileBase}#L${lineNo}${msgId ? `:${msgId}` : ''}`,
        context: `Session user turn (${fileBase}#L${lineNo})`,
        text: userText,
      });
    }
  }

  if (detectedKind) {
    const prefix = detectedKind === 'codex_session' ? 'codex' : (detectedKind === 'claude_code_session' ? 'cc' : 'session');
    return buildUserTurnTraces(rawTurns, {
      traceKind: detectedKind,
      sourceKind: detectedKind,
      sourcePrefix: prefix,
      sourceHint,
      defaultRecordedAt,
    });
  }

  // Otherwise, treat multi-line JSONL of KDNA trace records as extra_traces (when all lines are JSON objects)
  if (nonJsonLines > 0) return null;
  return { ok: true, extra_traces: parsedRows.map(r => r.obj) };
}

// ---- Input Payload Loader (JSON request / JSON array / Exports / JSONL / Markdown) -

function ingestStructuredInputContent(rawText, { sourceHint = 'input', defaultRecordedAt = null } = {}) {
  const err = checkPureTextPayload({ text: rawText, pathHint: sourceHint });
  if (err) {
    return {
      ok: true,
      rejected_non_text: [{ code: CODE_NON_TEXT_REJECTED, locator: sanitizeLocator(sourceHint), reason: err }],
    };
  }
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return { ok: true };

  // 1. Try single JSON object or array first (ChatGPT / Claude / Chat Memo / KDNA request / trace array)
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsedJson = null;
    let parsedOk = false;
    try {
      parsedJson = JSON.parse(trimmed);
      parsedOk = true;
    } catch {
      parsedOk = false;
    }
    if (parsedOk) {
      if (Array.isArray(parsedJson)) {
        if (parsedJson.some(isChatGptConversationObject)) {
          return parseChatGptExport(parsedJson, { sourceHint, defaultRecordedAt });
        }
        if (parsedJson.some(isClaudeConversationObject)) {
          return parseClaudeExport(parsedJson, { sourceHint, defaultRecordedAt });
        }
        const memoOut = parseChatMemoJson(parsedJson, { sourceHint, defaultRecordedAt });
        if (memoOut) return memoOut;
        return { ok: true, extra_traces: parsedJson };
      }
      if (isObj(parsedJson)) {
        // Distinguish a full KDNA crystallization request payload first
        const isRequestEnvelope = [
          'traces', 'extra_traces', 'repo_paths', 'pr_review_comments', 'document_redlines',
          'postmortems', 'feedback_traces', 'explicit_open_questions', 'open_questions',
          'explicit_premises', 'premises', 'asset_id', 'language', 'max_judgments',
        ].some(k => Object.hasOwn(parsedJson, k));
        if (isRequestEnvelope) {
          return { ok: true, request: parsedJson };
        }
        if (isChatGptConversationObject(parsedJson)) {
          return parseChatGptExport(parsedJson, { sourceHint, defaultRecordedAt });
        }
        if (isClaudeConversationObject(parsedJson)) {
          return parseClaudeExport(parsedJson, { sourceHint, defaultRecordedAt });
        }
        const memoOut = parseChatMemoJson(parsedJson, { sourceHint, defaultRecordedAt });
        if (memoOut) return memoOut;
        // Single-line Claude Code / Codex / chat JSONL record
        const singleJsonl = parseSessionJsonl(trimmed, { sourceHint, defaultRecordedAt });
        if (singleJsonl && Array.isArray(singleJsonl.traces)) return singleJsonl;
        return { ok: true, extra_traces: [parsedJson] };
      }
    } else if (trimmed.startsWith('{')) {
      // Multi-line NDJSON / JSONL (Claude Code, Codex, generic chat or trace JSONL)
      const jsonlOut = parseSessionJsonl(trimmed, { sourceHint, defaultRecordedAt });
      if (jsonlOut) return jsonlOut;
    }
  }

  // 2. Chat Memo / AI conversation Markdown export (strictly user-authored turns, zero AI prose)
  if (!trimmed.includes('diff --git ') && !(trimmed.includes('--- ') && trimmed.includes('+++ '))) {
    const memoMd = parseChatMemoMarkdown(trimmed, { sourceHint, defaultRecordedAt });
    if (memoMd) return memoMd;
  }

  // 3. Plain-text / heading-split Markdown / unified-diff fallback
  const redlineOut = parseDocumentRedlines(trimmed, { defaultRecordedAt, sourceHint });
  // Also scan plain-text blocks for standalone open-question cues when no before/after was extracted
  const openQuestions = [];
  if (!trimmed.includes('diff --git ') && !(trimmed.includes('--- ') && trimmed.includes('+++ '))) {
    const { sections } = splitMarkdownSections(trimmed);
    sections.forEach((sec, i) => {
      const blk = sec.body;
      const ex = extractBeforeAfterFromText(blk);
      if (!ex.before && !ex.after && (OPEN_QUESTION_CUE_RE.test(blk) || DECLINED_CUE_RE.test(blk))) {
        const oq = buildOpenQuestionNote({
          rawId: `oq:input-${i + 1}`,
          question: firstQuestionOrLine(blk, `Unresolved tension from ${path.basename(sourceHint)}`),
          state: DECLINED_CUE_RE.test(blk) ? 'declined' : 'open',
          recordedAt: nowUtcIso(defaultRecordedAt),
          scopeNote: `Extracted from ${sanitizeLocator(sourceHint)}`,
          contextNote: blk.slice(0, 320),
        });
        if (oq) openQuestions.push(oq);
      }
    });
  }
  return {
    ok: true,
    traces: redlineOut.traces,
    open_questions: openQuestions,
    rejected_non_text: redlineOut.rejected_non_text,
  };
}

module.exports = {
  SCHEMA_VERSION,
  TRIAGE_SCHEMA_VERSION,
  DRAFT_FORMAT,
  CODE_NON_TEXT_REJECTED,
  CODE_NO_PURE_TEXT_TRACES,
  CODE_TRACE_CHECK_FAILED,
  CODE_HUMAN_CONFIRMATION_REQUIRED,
  AUTHORITY_RANK_FEEDBACK,
  AUTHORITY_RANK_AUTHOR,
  AUTHORITY_RANK_NOTES_TASKS,
  AUTHORITY_RANK_EXTERNAL,
  assignAuthorityRank,
  authorityLabel,
  checkPureTextPayload,
  sanitizeLocator,
  parseUnifiedDiffFiles,
  isGitDiffNoiseFile,
  isReleaseBumpCommitSubject,
  isVersionOnlyDiffFile,
  extractGitDiffTraces,
  parsePrReviewComments,
  parseDocumentRedlines,
  splitMarkdownSections,
  parseChatGptExport,
  parseClaudeExport,
  parseSessionJsonl,
  parseChatMemoJson,
  parseChatMemoMarkdown,
  ingestPostmortemTraces,
  ingestFeedbackTraces,
  ingestExtraTraces,
  ingestStructuredInputContent,
  reduceClaimsByAuthority,
  extractNegativeGuardrailsFromTrace,
  crystallizeTracesToDraft,
  buildTriagePacket,
  applyHumanTriageDecisions,
  renderAgentsMd,
  renderOkfMarkdown,
  renderExtractTraceHuman,
};
