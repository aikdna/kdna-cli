'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { parseJsonBytes, readAuthoredInput, readAssetBytes, readBoundedFile, saveNewAsset, saveInPlaceAtomic, appendReceiptLine, checkDirectoryChainNoSymlinks, isValidPathString } = require('./authored-input.js');
const {
  FORMAT: DRAFT_FORMAT, DRAFT_PATCH_FORMAT_11, INIT_MODES, INIT_TEMPLATES, INIT_LANGS, DUPLICATE_ROLE_FIX_HINT,
  inspectMethodComponents, checkVersionPairAlignment, scaffoldDraft, buildStarterTestSuite, compileDraft,
  computeAdvisories, validateInput, validateWithCore, exportDraftFromSource, applyDraftPatch,
  applyTriageDecisionsToDraft,
} = require('./draft.js');
const {
  systemWarnings, affectedByChange, analyzeClosureCascades, scanStalenessSpans,
  runTraceCheck, evaluateCraftChecks, evaluateTierBAdvisories, buildCatalogPreview,
  measureCatalogBudgetMetrics, QUALITY_CONTRACT,
} = require('./lint-core.js');
const {
  PROPOSAL_SCHEMA, READ_RECEIPT_SCHEMA, normalizeAssetId, bumpPatchSemver,
  validateReadReceipt, extractReadReceiptFacts,
  validateAttributionTrace, validateProposalEnvelope, compileProposalsFromAttribution,
  scanAndSanitizeProposalControlChars, assessProposalHighRisk, buildProposalDraftDiffPreview,
} = require('./sidecars.js');
const { activateAsset, parseStrictSemver } = require('./activate.js');
const {
  renderInspectHuman, renderValidateHuman, renderValidateInputHuman, renderReadHuman,
  renderRejectionHuman, renderProtectHuman, renderUnprotectHuman, renderCreateHuman,
  renderCompileHuman, renderDoctorHuman, renderExplainHuman, renderLintHuman,
  renderExportDraftHuman, renderDraftPatchHuman, renderActivateHuman,
  renderAttributionCheckHuman, renderProposalCheckHuman, renderProposalPackHuman, renderProposalApplyHuman, renderProposeHuman,
  renderPullHuman, renderHubManifestHuman, renderTestHuman, renderResolveHuman, renderGitSetupHuman,
  compactReadResult, buildReviewDocument,
  renderReviewHuman, renderReviewStageAMarkdown, renderReviewStageAHuman,
  renderReviewDiffMarkdown, renderReviewDiffHuman,
  renderDiffRegressionAuditHuman, renderTriageApplyHuman, renderInitWithSuiteHuman,
  ERROR_CODES, pluralJudgments, extractReadingSections, summarizeDeferredFromIndex,
  REALITY_PRECEDENCE_HEADER,
} = require('./human.js');
const {
  readSourceEdits, CHECKSUMS_ENTRY, classifySourceContainer, containerHasEntry,
  readZipEntryTable, recompressTier0Entries, verifyRfc0024Container,
  inspectAuthoredProtection, inspectContainerProtection,
} = require('./source-input.js');
const { parseKeychainSpec, parsePasswordCommand } = require('./password-sources.js');
const { Readable, Writable } = require('node:stream');
const binding = require('../public-contract-binding.json');
let _protect = null, _diff = null, _pull = null, _testSuite = null, _resolve = null, _extractTrace = null, _sectionsNode = null, _sectionsBytesNode = null, _retainedCore = null, _retainedRead = null, _creationNode = null, _sourceNode = null, _migrationNode = null;
const getProtect = () => _protect ?? (_protect = require('./protect.js'));
const getDiff = () => _diff ?? (_diff = require('./diff.js'));
const getPull = () => _pull ?? (_pull = require('./pull.js'));
const getTestSuite = () => _testSuite ?? (_testSuite = require('./test-suite.js'));
const getResolve = () => _resolve ?? (_resolve = require('./resolve.js'));
const getExtractTrace = () => _extractTrace ?? (_extractTrace = require('./extract-trace.js'));
const getSectionsNode = () => _sectionsNode ?? (_sectionsNode = require('@aikdna/kdna-core/sections-node'));
const getSectionsBytesNode = () => _sectionsBytesNode ?? (_sectionsBytesNode = require('@aikdna/kdna-core/sections-bytes-node'));
const getRetainedCore = () => _retainedCore ?? (_retainedCore = require('@aikdna/kdna-core/retained-sections-node'));
const getRetainedRead = () => _retainedRead ?? (_retainedRead = require('@aikdna/kdna-read/retained-sections-node'));
const getCreationNode = () => _creationNode ?? (_creationNode = require('@aikdna/kdna-core/creation-sections-node'));
const getSourceNode = () => _sourceNode ?? (_sourceNode = require('@aikdna/kdna-core/source-sections-node'));
const getMigrationNode = () => _migrationNode ?? (_migrationNode = require('@aikdna/kdna-core/source-migration-node'));
// The model-view contract this CLI is built against. It is the one-way gate for
// the projection: a caller may accept this contract or nothing, and a Read
// artifact that serves only an older projection is refused rather than
// silently used.
const REQUIRED_MODEL_VIEW = 'kdna.read.model-view/0.2.0';
// The body projection is a capability of the installed Read package, not of this
// CLI. It is detected once per process: an artifact that does not provide it must
// leave every byte of this CLI's output exactly as it was, and an artifact that
// does provide it becomes the default surface.
function loadModelView(){
  try{
    const module=require('@aikdna/kdna-read');
    return typeof module.projectModelView==='function'?module:null;
  }catch{return null;}
}
function loadCompactView(){
  try{
    const module=require('@aikdna/kdna-read/compact-view');
    return typeof module.compactReadResult==='function'?module:null;
  }catch{return null;}
}
function loadCatalogRoutingHintsEngine(){
  const cv=loadCompactView();
  if(cv&&typeof cv.extractCatalogRoutingHints==='function'){
    let ver=null;
    try{ ver=require('@aikdna/kdna-read/package.json')?.version??null; }catch{ ver=null; }
    return {
      extractCatalogRoutingHints: cv.extractCatalogRoutingHints,
      cueEngine: ver?`kdna-read@${ver}`:'kdna-read',
    };
  }
  return { extractCatalogRoutingHints: null, cueEngine: 'cli_fallback' };
}
function parseExpandTargetSpec(raw){
  if(raw&&typeof raw==='object'&&!Array.isArray(raw)){
    if(typeof raw.kind==='string'&&/^[a-z][a-z0-9_]*$/.test(raw.kind)&&typeof raw.id==='string'&&raw.id.length>0){
      return {kind:raw.kind,id:raw.id};
    }
    return null;
  }
  if(typeof raw!=='string')return null;
  const idx=raw.indexOf(':');
  if(idx<=0||idx>=raw.length-1)return null;
  const kind=raw.slice(0,idx),id=raw.slice(idx+1);
  if(!/^[a-z][a-z0-9_]*$/.test(kind)||id.length===0)return null;
  return {kind,id};
}
// The per-term method-role vocabulary is a capability of the installed Core
// package, detected once per process. When it is available, a method-role
// rejection can carry a guidance sibling that quotes the required roles and
// names which of them the authored input does not contain. The guidance is a
// presentation aid: it decides nothing and never replaces the Core diagnostic.
function loadMethodRoleTable(){
  try{
    const module=require('@aikdna/kdna-core/components');
    return typeof module.getMethodRoleTable==='function'?module.getMethodRoleTable():null;
  }catch{return null;}
}
const METHOD_COMPONENTS_FIELD=/^\/payload\/judgments\/(\d+)\/method\/components$/;
const METHOD_FIELD=/^\/payload\/judgments\/(\d+)\/method$/;
function authoringGuidance(input,rejected){
  if(rejected?.status!=='core_rejected')return null;
  const diagnostics=rejected?.core?.diagnostics;
  if(!Array.isArray(diagnostics))return null;
  const table=loadMethodRoleTable();
  const judgments=Array.isArray(input?.payload?.judgments)?input.payload.judgments:[];
  const guidance=[];
  for(const diagnostic of diagnostics){
    const field=typeof diagnostic?.field==='string'?diagnostic.field:'';
    const componentsMatch=METHOD_COMPONENTS_FIELD.exec(field);
    if(componentsMatch){
      const judgment=judgments[Number(componentsMatch[1])];
      const compCheck=inspectMethodComponents(judgment,table);
      if(!compCheck)continue;
      guidance.push({
        field,
        reason:'method_component_roles',
        term:compCheck.term,
        missing:compCheck.missing_required_roles,
        expected:compCheck.expected,
        optional:compCheck.optional,
        ...(compCheck.duplicate_roles.length?{duplicate_roles:compCheck.duplicate_roles,fix_hint:DUPLICATE_ROLE_FIX_HINT}:{}),
        ...(compCheck.invalid_roles.length?{invalid_roles:compCheck.invalid_roles}:{}),
      });
      continue;
    }
    const methodMatch=METHOD_FIELD.exec(field);
    if(methodMatch){
      guidance.push({field,reason:'method_missing',expected:'a method declaration; when the author has stated none, the documented other encoding keeps that absence explicit (authoring field reference, method components)'});
    }
  }
  return guidance.length?guidance:null;
}
const commands = new Set([
  'init', 'compile', 'validate-input', 'lint', 'create', 'export-draft', 'draft-patch', 'triage-apply',
  'activate', 'attribution-check', 'proposal-check', 'proposal-pack', 'proposal-apply', 'propose',
  'pull', 'hub-manifest', 'test', 'resolve', 'git-setup', 'extract-trace',
  'protect', 'unprotect', 'diff', 'review', 'source-open', 'source-pack', 'convert',
  'inspect', 'validate', 'read', 'doctor', 'explain', 'plan', 'load',
]);
const RAW_PROJECTED_CEILING = 32_000_000;
const READ_MODES = Object.freeze(['catalog', 'overview', 'whole_asset', 'exact_selection', 'expand']);
const READ_ALL_MAX_JUDGMENTS = 25;
const READ_ALL_MAX_BYTES = 32768;
const PRECEDENCE_NOTICE = (() => {
  const cv = loadCompactView();
  const candidate = cv?.REALITY_FIRST_PREAMBLE;
  if (typeof candidate === 'string' && candidate.startsWith('Reality > File:') && !candidate.includes('current codebase')) {
    return candidate;
  }
  return REALITY_PRECEDENCE_HEADER;
})();
const PRECEDENCE_NOTICE_FIELD_BYTES = Buffer.byteLength(
  `"precedence_notice":${JSON.stringify(PRECEDENCE_NOTICE)},`,
  'utf8',
);

function utf8JsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function withPrecedenceNotice(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  if (Object.hasOwn(obj, 'precedence_notice')) return obj;
  return { precedence_notice: PRECEDENCE_NOTICE, ...obj };
}

const VOLATILE_TAIL_KEYS = new Set(['request_id', 'snapshot_id']);

// Keep volatile per-call identifiers (`request_id`, `snapshot_id`, and body-view
// `fingerprint` objects carrying them) at the very end of emitted JSON objects so
// repeated reads of the same asset preserve a maximal byte-identical prefix for
// prompt caching. Pure key reordering preserves exact UTF-8 byte length (0 B drift).
function moveVolatileIdsToTail(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const keys = Object.keys(obj);
  const hasTopVolatile = keys.some(k => VOLATILE_TAIL_KEYS.has(k));
  const hasVolatileFingerprint = Boolean(
    obj.fingerprint
    && typeof obj.fingerprint === 'object'
    && !Array.isArray(obj.fingerprint)
    && (Object.hasOwn(obj.fingerprint, 'request_id') || Object.hasOwn(obj.fingerprint, 'snapshot_id')),
  );
  if (!hasTopVolatile && !hasVolatileFingerprint) return obj;
  const out = {};
  for (const key of keys) {
    if (VOLATILE_TAIL_KEYS.has(key)) continue;
    if (hasVolatileFingerprint && key === 'fingerprint') continue;
    out[key] = obj[key];
  }
  if (hasVolatileFingerprint) {
    out.fingerprint = moveVolatileIdsToTail(obj.fingerprint);
  }
  if (Object.hasOwn(obj, 'request_id')) out.request_id = obj.request_id;
  if (Object.hasOwn(obj, 'snapshot_id')) out.snapshot_id = obj.snapshot_id;
  return out;
}

const ZH_SECTION_DIGITS = Object.freeze({
  '一': 1, '二': 2, '三': 3, '四': 4, '五': 5,
  '六': 6, '七': 7, '八': 8, '九': 9,
});
const SECTION_SUFFIX_TOKENS = Object.freeze(['部分', '章', '节', '篇', '回', '条', '、', '.', '．', ':']);

function parseChineseOrdinal1To100(text) {
  if (!text) return null;
  if (text === '一百') return 100;
  if (text.length === 1) {
    if (text === '十') return 10;
    return Object.hasOwn(ZH_SECTION_DIGITS, text) ? ZH_SECTION_DIGITS[text] : null;
  }
  const tenIdx = text.indexOf('十');
  if (tenIdx === -1 || text.indexOf('十', tenIdx + 1) !== -1) return null;
  const tensPart = text.slice(0, tenIdx);
  const onesPart = text.slice(tenIdx + 1);
  let tens = 1;
  if (tensPart.length > 0) {
    if (tensPart.length !== 1 || !Object.hasOwn(ZH_SECTION_DIGITS, tensPart)) return null;
    tens = ZH_SECTION_DIGITS[tensPart];
  }
  let ones = 0;
  if (onesPart.length > 0) {
    if (onesPart.length !== 1 || !Object.hasOwn(ZH_SECTION_DIGITS, onesPart)) return null;
    ones = ZH_SECTION_DIGITS[onesPart];
  }
  const value = tens * 10 + ones;
  return value >= 1 && value <= 99 ? value : null;
}

function parseSectionOrdinal(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  if (text.startsWith('第') && text.length > 1) text = text.slice(1).trim();
  let changed = true;
  while (changed && text.length > 0) {
    changed = false;
    for (const suffix of SECTION_SUFFIX_TOKENS) {
      if (text.endsWith(suffix) && text.length > suffix.length) {
        text = text.slice(0, text.length - suffix.length).trim();
        changed = true;
        break;
      }
    }
  }
  if (!text) return null;
  if (/^[0-9]+$/.test(text)) {
    const n = Number(text);
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  return parseChineseOrdinal1To100(text);
}

function resolveSectionTarget(sections, rawTarget) {
  if (!Array.isArray(sections) || sections.length === 0) return null;
  const target = String(rawTarget ?? '').trim();
  if (!target) return null;
  const exactId = sections.find(s => s?.id === target);
  if (exactId) return exactId;
  const exactNum = sections.filter(s => s?.number === target);
  if (exactNum.length === 1) return exactNum[0];
  if (exactNum.length > 1) return null;
  const exactTitle = sections.filter(s => s?.title === target);
  if (exactTitle.length === 1) return exactTitle[0];
  if (exactTitle.length > 1) return null;
  const targetOrdinal = parseSectionOrdinal(target);
  if (targetOrdinal !== null) {
    const byNumOrdinal = sections.filter(s => parseSectionOrdinal(s?.number) === targetOrdinal);
    if (byNumOrdinal.length === 1) return byNumOrdinal[0];
    if (byNumOrdinal.length > 1) return null;
    const hasExplicitNumericSections = sections.some(s => parseSectionOrdinal(s?.number) !== null);
    if (!hasExplicitNumericSections && targetOrdinal >= 1 && targetOrdinal <= sections.length) {
      return sections[targetOrdinal - 1];
    }
  }
  return null;
}

function stripCacheStableBody(value) {
  if (Array.isArray(value)) return value.map(stripCacheStableBody);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  let hadHandleId = false;
  for (const [k, v] of Object.entries(value)) {
    if (k === 'request_id' || k === 'snapshot_id' || k === 'snapshot_ids') continue;
    if (k === 'handle_id') {
      hadHandleId = true;
      continue;
    }
    out[k] = stripCacheStableBody(v);
  }
  if (hadHandleId && typeof out.expand_target !== 'string') {
    const targetKind = typeof out.kind === 'string' && out.kind
      ? out.kind
      : (typeof out.target?.kind === 'string' && out.target.kind ? out.target.kind : null);
    const targetId = typeof out.id === 'string' && out.id
      ? out.id
      : (typeof out.target?.id === 'string' && out.target.id ? out.target.id : null);
    if (targetKind && targetId) out.expand_target = `${targetKind}:${targetId}`;
  }
  return out;
}

async function readBoundedStdin(input, limitBytes = 2 * 1024 * 1024, code = 'KDNA_AUTHORED_INPUT_INVALID', assertActive = () => {}) {
  const parts = [];
  let total = 0;
  for await (const chunk of input) {
    assertActive();
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limitBytes) {
      throw Object.assign(new Error(code), { code, reason: 'stdin_over_limit', limit_bytes: limitBytes });
    }
    parts.push(buf);
  }
  return Buffer.concat(parts, total);
}

function isDoubleSerializedJsonString(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  try {
    const inner = JSON.parse(trimmed);
    return inner !== null && typeof inner === 'object';
  } catch {
    return false;
  }
}

function buildDoubleSerializedRejection(filePath) {
  return {
    status: 'rejected',
    code: 'KDNA_DRAFT_DOUBLE_SERIALIZED',
    ...(filePath ? { file: filePath } : {}),
    diagnostic: {
      field: '/',
      reason: 'double_serialized_json_string',
      hint: 'The JSON file contains a JSON-encoded string ("{\\"...\\"}") instead of a raw JSON object. Unwrap one JSON.parse() layer (write the JSON object directly without double-stringifying) and retry.',
    },
    action_authorized: false,
    creation_accepted: false,
  };
}

function isIncrementedVersionWithoutLineage(version, { previousVersion = null, historyCount = 0 } = {}) {
  const v = typeof version === 'string' ? version.trim() : '';
  if (!v) return false;
  if (previousVersion && v !== previousVersion) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) return false;
  const major = Number(m[1]), minor = Number(m[2]), patch = Number(m[3]);
  if (major > 1 || (major === 1 && (minor > 0 || patch > 0))) return true;
  if (historyCount > 0 && v !== '0.1.0' && v !== '1.0.0') return true;
  return false;
}

function buildRevisionGuidance({ version, previousVersion = null, lineage = [], command = 'create', historyCount = 0 } = {}) {
  if (Array.isArray(lineage) && lineage.length > 0) return null;
  if (!isIncrementedVersionWithoutLineage(version, { previousVersion, historyCount })) return null;
  return {
    code: 'KDNA_REVISION_LINEAGE_MISSING',
    missing_lineage: true,
    version,
    ...(previousVersion ? { previous_version: previousVersion } : {}),
    path_contract: {
      draft_revision: 'Revise drafts in place with `kdna draft-patch <draft.json> --patch <patch.json> --in-place --auto-lineage` (preserving asset_uid/created_at) instead of creating ad-hoc `-r2`/`-v0.2.0` shadow copies.',
      live_container_update: 'Pack a candidate `.kdna` and promote atomically onto the canonical live path with `kdna activate <candidate.kdna> --target <live.kdna>` (which archives the prior version read-only) rather than leaving stray shadow files beside the live asset.',
      archival_save_as: 'Use versioned save-as filenames only for intentional immutable release archives (for example `<slug>-<semver>.kdna`), never ad-hoc `-r2` scratch duplicates.',
    },
    lineage_hint: command === 'draft-patch'
      ? 'Pass `--auto-lineage` to `kdna draft-patch` (or set `patch.asset.lineage`) when incrementing `asset.version` so version ancestry is recorded.'
      : 'Record prior version ancestry in `asset.lineage` (e.g. `[{ source_asset_id, source_version, relationship: "revised_from" }]`) before packing incremented versions (or use `kdna draft-patch --auto-lineage`).',
  };
}

function buildSyntheticInputFromView(view, outerSummary = null, outerManifest = null) {
  const nodes = Array.isArray(view?.ir?.nodes) ? view.ir.nodes : [];
  const decl = nodes.find(n => n?.role === 'asset_declaration')?.value ?? {};
  const exampleResultsByOwner = new Map();
  for (const n of nodes) {
    if (n?.role === 'example_result' && n.value && typeof n.owner?.id === 'string') {
      if (!exampleResultsByOwner.has(n.owner.id)) exampleResultsByOwner.set(n.owner.id, []);
      exampleResultsByOwner.get(n.owner.id).push(n.value);
    }
  }
  const examples = nodes
    .filter(n => n?.role === 'example' && n.value)
    .map(n => {
      const val = n.value;
      if (Array.isArray(val.results) && val.results.length > 0) return val;
      const attached = exampleResultsByOwner.get(val.id);
      return attached ? { ...val, results: attached } : val;
    });
  const sharedDeclarations = nodes.filter(n => n?.role === 'shared_declaration' && n.value).map(n => n.value);
  const reasons = nodes.filter(n => n?.role === 'reason' && n.value).map(n => n.value);
  const extraExceptions = nodes.filter(n => n?.role === 'exception' && n.value).map(n => n.value);
  const extraRelationships = nodes.filter(n => n?.role === 'relationship' && n.value).map(n => n.value);
  const syntheticInput = {
    manifest: {
      asset_id: view?.asset?.asset_id ?? outerSummary?.asset?.asset_id ?? outerManifest?.asset_id ?? null,
      version: view?.asset?.asset_version ?? outerSummary?.asset?.asset_version ?? outerManifest?.version ?? null,
      title: outerSummary?.asset?.title ?? outerManifest?.title ?? decl.title ?? null,
      summary: outerSummary?.asset?.summary ?? outerManifest?.summary ?? decl.summary ?? null,
      languages: view?.asset?.languages ?? outerSummary?.asset?.languages ?? outerManifest?.languages ?? [],
      lineage: Array.isArray(outerManifest?.lineage) ? outerManifest.lineage : [],
      updated_at: outerSummary?.asset?.updated_at ?? outerManifest?.updated_at ?? null,
    },
    payload: {
      scope: decl.scope ?? null,
      declarations: decl.declarations ?? {},
      shared_declarations: sharedDeclarations,
      conditions: nodes.filter(n => n?.role === 'condition' && n.value).map(n => n.value),
      exceptions: Array.isArray(decl.exceptions) ? decl.exceptions : [],
      sources: nodes.filter(n => n?.role === 'source' && n.value).map(n => n.value),
      source_uses: nodes.filter(n => n?.role === 'source_use' && n.value).map(n => n.value),
      relationships: Array.isArray(view?.ir?.relationships) ? view.ir.relationships : [],
      reasons,
      examples,
      extensions: Array.isArray(decl.extensions) ? decl.extensions : [],
      judgments: nodes.filter(n => n?.role === 'judgment' && n.value).map(n => n.value),
    },
  };
  return { syntheticInput, extraExceptions, extraRelationships, extraReasons: reasons, extraExamples: examples };
}

function collectSelectedExamplesFromView(viewObj, selectedIds) {
  if (!viewObj || !Array.isArray(viewObj?.ir?.nodes) || !Array.isArray(selectedIds) || selectedIds.length === 0) return [];
  const selectedSet = new Set(selectedIds);
  const resultsByExample = new Map();
  for (const n of viewObj.ir.nodes) {
    if (n?.role === 'example_result' && n.value && typeof n.owner?.id === 'string') {
      if (!resultsByExample.has(n.owner.id)) resultsByExample.set(n.owner.id, []);
      resultsByExample.get(n.owner.id).push(n.value);
    }
  }
  const out = [];
  const seen = new Set();
  for (const n of viewObj.ir.nodes) {
    if (n?.role !== 'example' || !n.value || typeof n.value !== 'object') continue;
    const ex = n.value;
    const exId = ex.id ?? n.target?.id ?? n.id;
    if (!exId || seen.has(exId)) continue;
    const adopted = Array.isArray(ex.adopted_judgments) ? ex.adopted_judgments : [];
    if (!adopted.some(a => typeof a?.judgment_id === 'string' && selectedSet.has(a.judgment_id))) continue;
    seen.add(exId);
    const copy = structuredClone(ex);
    if ((!Array.isArray(copy.results) || copy.results.length === 0) && resultsByExample.has(exId)) {
      copy.results = structuredClone(resultsByExample.get(exId));
    }
    out.push(copy);
  }
  return out;
}

function pruneInlinedExamplesFromDeferredSummary(deferredSummary, inlinedIds) {
  if (!deferredSummary || typeof deferredSummary !== 'object' || !(inlinedIds instanceof Set) || inlinedIds.size === 0) {
    return deferredSummary;
  }
  const rawItems = Array.isArray(deferredSummary.items) ? deferredSummary.items : [];
  const kept = rawItems.filter(item => !(item?.kind === 'example' && inlinedIds.has(item.id)));
  const removedCount = rawItems.length - kept.length;
  if (removedCount === 0) return deferredSummary;
  const counts = deferredSummary.counts_by_kind && typeof deferredSummary.counts_by_kind === 'object'
    ? { ...deferredSummary.counts_by_kind }
    : {};
  if (typeof counts.example === 'number') {
    counts.example = Math.max(0, counts.example - removedCount);
    if (counts.example === 0) delete counts.example;
  }
  const nextTotal = Math.max(0, (deferredSummary.total ?? rawItems.length) - removedCount);
  if (nextTotal === 0 && !(deferredSummary.revisions_omitted > 0)) return undefined;
  return {
    ...deferredSummary,
    total: nextTotal,
    counts_by_kind: counts,
    items: kept,
  };
}

function injectSelectedExamplesIntoCompact(compactObj, selectedExamples) {
  if (!compactObj || typeof compactObj !== 'object' || !Array.isArray(selectedExamples) || selectedExamples.length === 0) {
    return compactObj;
  }
  const existing = Array.isArray(compactObj.examples) ? compactObj.examples : [];
  const existingIds = new Set(existing.map(e => e?.id).filter(Boolean));
  const merged = [...existing];
  for (const ex of selectedExamples) {
    if (!existingIds.has(ex.id)) {
      existingIds.add(ex.id);
      merged.push(ex);
    }
  }
  const next = { ...compactObj, examples: merged };
  if (next.deferred_summary) {
    const pruned = pruneInlinedExamplesFromDeferredSummary(next.deferred_summary, existingIds);
    if (pruned === undefined) delete next.deferred_summary;
    else next.deferred_summary = pruned;
  }
  return next;
}

function injectSelectedExamplesIntoBody(bodyObj, selectedExamples) {
  if (!bodyObj || typeof bodyObj !== 'object' || !bodyObj.content || !Array.isArray(selectedExamples) || selectedExamples.length === 0) {
    return bodyObj;
  }
  const closure = Array.isArray(bodyObj.content.closure) ? [...bodyObj.content.closure] : [];
  const existingIds = new Set(
    closure.filter(n => n?.role === 'example').map(n => n?.value?.id ?? n?.target?.id).filter(Boolean),
  );
  for (const ex of selectedExamples) {
    if (!existingIds.has(ex.id)) {
      existingIds.add(ex.id);
      closure.push({ role: 'example', target: { kind: 'example', id: ex.id }, value: ex });
    }
  }
  const nextContent = { ...bodyObj.content, closure };
  if (nextContent.deferred_summary) {
    const pruned = pruneInlinedExamplesFromDeferredSummary(nextContent.deferred_summary, existingIds);
    if (pruned === undefined) delete nextContent.deferred_summary;
    else nextContent.deferred_summary = pruned;
  }
  return { ...bodyObj, content: nextContent };
}

function buildFullReadHint({ mode, omittedFields, obj }) {
  const hasExamples = omittedFields.includes('examples');
  const hasDegrade = Boolean(obj?.truncation_diagnostic);
  const hasFolded = omittedFields.includes('folded_transitive_judgments');
  const parts = [];
  if (hasDegrade) {
    const needed = obj.truncation_diagnostic.untruncated_bytes;
    parts.push(`Increase --budget${needed ? ` (untruncated requires ${needed} bytes)` : ''} or omit --budget-strategy degrade for complete output.`);
  }
  if (mode === 'catalog' && !hasDegrade) {
    parts.push('Use --mode exact_selection --judgment-id <id> (add --include-examples for examples) or --mode whole_asset for full judgment bodies.');
  } else if (mode === 'overview' && !hasDegrade) {
    parts.push('Use --mode exact_selection --judgment-id <id> or --mode whole_asset to read full judgment statements.');
  } else {
    if (hasExamples && mode === 'exact_selection') {
      parts.push('Pass --include-examples with --mode exact_selection (or --expand-target example:<id>) to inline linked examples.');
    }
    if (hasFolded) {
      parts.push('Omit --max-inline-brake-hops or use --expand-target judgment:<id> to inspect folded closure peers.');
    }
    if (mode === 'whole_asset' && !hasDegrade) {
      parts.push('Use --mode exact_selection --judgment-id <id>, --expand-target <kind>:<id>, or --view raw to inspect deferred entries.');
    }
  }
  if (parts.length === 0) {
    parts.push(`Use --expand-target <kind>:<id> or --view raw to inspect omitted fields (${omittedFields.join(', ')}).`);
  }
  return parts.join(' ');
}

function attachTruncationMetadata(obj, { mode, rawResult = null, viewObj = null, isOverview = false } = {}) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const effectiveMode = isOverview ? 'overview' : (mode ?? rawResult?.envelope?.mode ?? (Array.isArray(obj.catalog) && !obj.judgments ? 'catalog' : (obj.expanded_target ? 'expand' : 'exact_selection')));
  const hasUpstreamC1 = typeof obj.truncated === 'boolean' && Array.isArray(obj.omitted_fields);
  const omittedSet = new Set(Array.isArray(obj.omitted_fields) ? obj.omitted_fields.filter(s => typeof s === 'string' && s) : []);

  const rawOmissions = Array.isArray(rawResult?.envelope?.content?.omissions) ? rawResult.envelope.content.omissions : [];

  if (!hasUpstreamC1) {
    // Collect RFC-0005 degrade omissions (Wave 2 kdna-read already records these in omitted_fields before metering)
    if (Array.isArray(obj.truncation_diagnostic?.omitted)) {
      for (const tierEntry of obj.truncation_diagnostic.omitted) {
        for (const f of (Array.isArray(tierEntry?.fields) ? tierEntry.fields : [])) {
          if (typeof f === 'string' && f) omittedSet.add(f);
        }
      }
    }
    // Collect folded transitive peers
    if (Array.isArray(obj.folded_transitive_judgments) && obj.folded_transitive_judgments.length > 0) {
      omittedSet.add('folded_transitive_judgments');
    }
    if (effectiveMode === 'catalog') {
      const catRows = Array.isArray(obj.catalog) ? obj.catalog : (Array.isArray(obj.content?.catalog) ? obj.content.catalog : []);
      if (catRows.length > 0) omittedSet.add('judgments');
      const exCount = obj.deferred_counts?.examples ?? obj.content?.catalog_overview?.deferred_counts?.examples ?? obj.deferred_summary?.counts_by_kind?.example ?? 0;
      const revCount = obj.deferred_counts?.revisions ?? obj.content?.catalog_overview?.deferred_counts?.revisions ?? obj.deferred_summary?.counts_by_kind?.revision ?? 0;
      if (exCount > 0) omittedSet.add('examples');
      if (revCount > 0) omittedSet.add('revisions');
      if (obj.deferred_summary?.truncated === true) omittedSet.add('deferred_summary.items');
    } else if (effectiveMode === 'overview') {
      const catRows = Array.isArray(obj.catalog) ? obj.catalog : [];
      if (catRows.length > 0) omittedSet.add('judgments');
      const exCount = obj.counts?.examples ?? obj.deferred_counts?.examples ?? 0;
      if (exCount > 0) omittedSet.add('examples');
    } else if (effectiveMode === 'exact_selection') {
      const selectedIds = Array.isArray(obj.judgments)
        ? obj.judgments.map(j => j?.id).filter(Boolean)
        : (Array.isArray(obj.content?.selected?.judgment_ids)
          ? obj.content.selected.judgment_ids
          : (obj.content?.selected?.judgment_id ? [obj.content.selected.judgment_id] : []));
      const linkedExamples = collectSelectedExamplesFromView(viewObj, selectedIds);
      const inlineExampleIds = new Set(
        Array.isArray(obj.examples)
          ? obj.examples.map(e => e?.id).filter(Boolean)
          : (Array.isArray(obj.content?.closure)
            ? obj.content.closure.filter(n => n?.role === 'example').map(n => n?.value?.id ?? n?.target?.id).filter(Boolean)
            : []),
      );
      if (linkedExamples.some(ex => !inlineExampleIds.has(ex.id))) {
        omittedSet.add('examples');
      }
      if (Array.isArray(obj.declarations?.shared_declarations) && obj.declarations.shared_declarations.some(sd => sd?.deferred === true)) {
        omittedSet.add('worldview');
      }
      if (Array.isArray(obj.materials) && obj.materials.some(m => m?.deferred === true)) {
        omittedSet.add('materials');
      }
      if (Array.isArray(obj.sources) && obj.sources.some(s => s?.deferred === true)) {
        omittedSet.add('sources');
      }
      if (obj.deferred_summary?.revisions_omitted > 0) {
        omittedSet.add('revisions');
      }
      if (Array.isArray(obj.related_judgments) && obj.related_judgments.some(rj => rj?.deferred === true)) {
        omittedSet.add('support_peers');
      }
    } else if (effectiveMode === 'whole_asset') {
      const closureNodes = Array.isArray(obj.content?.closure) ? obj.content.closure : [];
      const declNodes = Array.isArray(obj.content?.declarations) ? obj.content.declarations : [];
      const assetIdx = Array.isArray(rawResult?.envelope?.content?.asset_index) ? rawResult.envelope.content.asset_index : [];
      if (
        closureNodes.some(n => n?.body_delivery === 'deferred' || n?.state === 'reduced')
        || declNodes.some(n => n?.body_delivery === 'deferred' || n?.state === 'reduced')
        || assetIdx.some(e => e?.target?.kind === 'judgment' && e?.body_delivery === 'deferred')
      ) {
        omittedSet.add('judgments');
      }
      if (assetIdx.some(e => e?.target?.kind === 'example' && e?.body_delivery === 'deferred') || (obj.deferred_summary?.counts_by_kind?.example > 0)) {
        omittedSet.add('examples');
      }
      if (assetIdx.some(e => e?.target?.kind === 'revision' && e?.body_delivery === 'deferred') || (obj.deferred_summary?.counts_by_kind?.revision > 0)) {
        omittedSet.add('revisions');
      }
      for (const om of rawOmissions) {
        if (om?.state === 'explicitly_omitted' && typeof om.field === 'string' && om.field) omittedSet.add(om.field);
      }
    } else if (effectiveMode === 'expand') {
      if (Array.isArray(obj.missing) && obj.missing.length > 0) omittedSet.add('missing_target');
      for (const om of rawOmissions) {
        if (om?.state === 'explicitly_omitted' && typeof om.field === 'string' && om.field) omittedSet.add(om.field);
      }
    }
  } else if (effectiveMode === 'exact_selection') {
    // When upstream Wave 2 kdna-read already emitted C1 fields, only reconcile if CLI inlined selected examples afterwards.
    if (Array.isArray(obj.examples) && obj.examples.length > 0 && omittedSet.has('examples')) {
      const selectedIds = Array.isArray(obj.judgments) ? obj.judgments.map(j => j?.id).filter(Boolean) : [];
      const linkedExamples = collectSelectedExamplesFromView(viewObj, selectedIds);
      const inlineExampleIds = new Set(obj.examples.map(e => e?.id).filter(Boolean));
      if (linkedExamples.every(ex => inlineExampleIds.has(ex.id))) {
        omittedSet.delete('examples');
      }
    }
  }

  const omitted_fields = [...omittedSet].sort();
  const truncated = omitted_fields.length > 0;
  if (!truncated) {
    const out = { ...obj, truncated: false, omitted_fields: [] };
    delete out.full_read_hint;
    return moveVolatileIdsToTail(out);
  }
  const upstreamHint = typeof obj.full_read_hint === 'string' && obj.full_read_hint.trim() ? obj.full_read_hint.trim() : null;
  let full_read_hint = (upstreamHint && (!upstreamHint.includes('--include-examples') || omitted_fields.includes('examples') || effectiveMode === 'catalog'))
    ? upstreamHint
    : buildFullReadHint({ mode: effectiveMode, omittedFields: omitted_fields, obj });
  if (obj.wire !== 'kdna.read.wire/2' && upstreamHint && omitted_fields.includes('examples') && effectiveMode === 'exact_selection' && !full_read_hint.includes('--include-examples')) {
    full_read_hint = `${full_read_hint} Pass --include-examples with --mode exact_selection to inline linked examples.`;
  }
  return moveVolatileIdsToTail({
    ...obj,
    truncated: true,
    omitted_fields,
    full_read_hint,
  });
}

function convergeDiagnosticBytes(obj, { budgetBytes = undefined, untruncatedBytes = undefined } = {}) {
  if (!obj || typeof obj !== 'object' || !obj.truncation_diagnostic) {
    return utf8JsonBytes(obj);
  }
  const diag = { ...obj.truncation_diagnostic };
  if (budgetBytes !== undefined) diag.budget_bytes = budgetBytes;
  if (untruncatedBytes !== undefined) diag.untruncated_bytes = untruncatedBytes;
  obj.truncation_diagnostic = diag;
  let bytes = utf8JsonBytes(obj);
  for (let i = 0; i < 6; i++) {
    obj.truncation_diagnostic.actual_bytes = bytes;
    const next = utf8JsonBytes(obj);
    if (next === bytes) break;
    bytes = next;
  }
  if (typeof obj.catalog_digest === 'string') {
    const cv = loadCompactView();
    if (cv && typeof cv.sha256JcsDigest === 'function') {
      const { catalog_digest: _prevDigest, ...withoutDigest } = obj;
      obj.catalog_digest = cv.sha256JcsDigest(withoutDigest);
    }
  }
  return bytes;
}

function convergeFloorBytes(floorObj, untruncatedBytes) {
  const probe = structuredClone(floorObj);
  if (!probe.truncation_diagnostic) return utf8JsonBytes(probe);
  probe.truncation_diagnostic.untruncated_bytes = untruncatedBytes;
  let est = utf8JsonBytes(probe);
  for (let i = 0; i < 6; i++) {
    probe.truncation_diagnostic.budget_bytes = est;
    probe.truncation_diagnostic.actual_bytes = est;
    const next = utf8JsonBytes(probe);
    if (next === est) break;
    est = next;
  }
  return est;
}

// Fixed-point budget wrapper around upstream @aikdna/kdna-read compact/overview projections.
// Works seamlessly against both 0.14.0 (CLI injects precedence_notice & C1 fields) and
// Wave 2 kdna-read (upstream embeds them), guaranteeing zero double-charging and exact
// agreement between budget.floor_bytes, truncation_diagnostic.actual_bytes, and true UTF-8 length.
function runUpstreamWithBudget({ invoke, decorate, limit, budgetStrategy, hasExamples = false, attachExamples = null }) {
  const fullInnerRaw = invoke(undefined, 'reject', hasExamples);
  const fullInner = (hasExamples && typeof attachExamples === 'function')
    ? attachExamples(fullInnerRaw)
    : fullInnerRaw;
  const fullDecorated = decorate(fullInner);
  const fullBytes = utf8JsonBytes(fullDecorated);
  if (limit === null || limit === undefined || fullBytes <= limit) {
    return { ok: true, payload: fullDecorated };
  }
  if (budgetStrategy !== 'degrade') {
    return {
      ok: false,
      err: { code: 'READ_BUDGET_INSUFFICIENT', requiredBytes: fullBytes },
    };
  }

  const baseNoExInner = hasExamples ? invoke(undefined, 'reject', false) : fullInnerRaw;
  // If caller attached --include-examples (Tier 4 extra), drop examples FIRST under degrade!
  if (hasExamples) {
    const baseProbe = structuredClone(baseNoExInner);
    baseProbe.truncation_diagnostic = {
      code: 'READ_COMPACT_DEGRADED',
      policy: 'rfc-0005-safety-first',
      budget_bytes: limit,
      untruncated_bytes: fullBytes,
      actual_bytes: 0,
      tiers_applied: ['tier4_examples_and_background_materials'],
      omitted: [{ tier: 4, fields: ['examples'] }],
      safety_floor_preserved: true,
    };
    const reDecorated = decorate(baseProbe);
    const bytesAfterExampleDrop = convergeDiagnosticBytes(reDecorated, { budgetBytes: limit, untruncatedBytes: fullBytes });
    if (bytesAfterExampleDrop <= limit) {
      return { ok: true, payload: reDecorated };
    }
  }

  const mergeDroppedExampleTier = (obj) => {
    if (!hasExamples || !obj || typeof obj !== 'object') return obj;
    if (!obj.truncation_diagnostic) {
      obj.truncation_diagnostic = {
        code: 'READ_COMPACT_DEGRADED',
        policy: 'rfc-0005-safety-first',
        budget_bytes: limit,
        untruncated_bytes: fullBytes,
        actual_bytes: 0,
        tiers_applied: ['tier4_examples_and_background_materials'],
        omitted: [{ tier: 4, fields: ['examples'] }],
        safety_floor_preserved: true,
      };
      return obj;
    }
    const diag = { ...obj.truncation_diagnostic };
    const tiers = Array.isArray(diag.tiers_applied) ? [...diag.tiers_applied] : [];
    const omitted = Array.isArray(diag.omitted) ? diag.omitted.map(o => ({ ...o, fields: [...(o.fields ?? [])] })) : [];
    if (!tiers.includes('tier4_examples_and_background_materials')) {
      tiers.push('tier4_examples_and_background_materials');
    }
    const t4 = omitted.find(o => o.tier === 4);
    if (t4) {
      if (!t4.fields.includes('examples')) t4.fields.unshift('examples');
    } else {
      omitted.push({ tier: 4, fields: ['examples'] });
    }
    obj.truncation_diagnostic = { ...diag, tiers_applied: tiers, omitted };
    return obj;
  };

  const prepareDecoratedDegraded = (degInner) => {
    mergeDroppedExampleTier(degInner);
    if (degInner?.truncation_diagnostic) {
      degInner.truncation_diagnostic = {
        ...degInner.truncation_diagnostic,
        budget_bytes: limit,
        untruncated_bytes: fullBytes,
      };
    }
    return decorate(degInner);
  };

  const innerBaseBytes = utf8JsonBytes(baseNoExInner);
  const decoratedBase = decorate(baseNoExInner);
  const decoratedBaseBytes = utf8JsonBytes(decoratedBase);
  let overhead = Math.max(0, decoratedBaseBytes - innerBaseBytes);
  if (decoratedBase?.truncated !== true) overhead += 120;

  let lastFloorErr = null;
  let lastAttemptInnerLimit = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const innerLimit = Math.max(0, limit - overhead);
    lastAttemptInnerLimit = innerLimit;
    try {
      const degInner = invoke(innerLimit, 'degrade', false);
      const degFinal = prepareDecoratedDegraded(degInner);
      const actual = convergeDiagnosticBytes(degFinal, { budgetBytes: limit, untruncatedBytes: fullBytes });
      if (actual <= limit) {
        return { ok: true, payload: degFinal };
      }
      overhead += (actual - limit) + 16;
    } catch (err) {
      if (err?.code !== 'READ_BUDGET_INSUFFICIENT') throw err;
      lastFloorErr = err;
      break;
    }
  }

  // Reached Tier-0 safety floor: obtain exact degraded floor object from upstream at err.floorBytes
  // so budget.floor_bytes === truncation_diagnostic.actual_bytes === true serialized byte length!
  let floorInner = null;
  let floorFinal = null;
  if (Number.isSafeInteger(lastFloorErr?.floorBytes)) {
    try {
      floorInner = invoke(lastFloorErr.floorBytes, 'degrade', false);
      floorFinal = prepareDecoratedDegraded(floorInner);
    } catch {
      floorInner = null;
      floorFinal = null;
    }
  }
  if (floorFinal && floorInner) {
    // If initial overhead guess was slightly too conservative, check once with exact measured overhead
    // so we don't jump past a higher tier that actually fits within limit.
    const realOverhead = Math.max(0, utf8JsonBytes(floorFinal) - utf8JsonBytes(floorInner));
    const relaxedInnerLimit = Math.max(0, limit - realOverhead);
    if (lastAttemptInnerLimit !== null && relaxedInnerLimit > lastAttemptInnerLimit) {
      try {
        const retryInner = invoke(relaxedInnerLimit, 'degrade', false);
        const retryFinal = prepareDecoratedDegraded(retryInner);
        const retryActual = convergeDiagnosticBytes(retryFinal, { budgetBytes: limit, untruncatedBytes: fullBytes });
        if (retryActual <= limit) {
          return { ok: true, payload: retryFinal };
        }
      } catch (err) {
        if (err?.code !== 'READ_BUDGET_INSUFFICIENT') throw err;
      }
    }
    const exactFloorBytes = convergeFloorBytes(floorFinal, fullBytes);
    if (exactFloorBytes <= limit) {
      const actualAtLimit = convergeDiagnosticBytes(floorFinal, { budgetBytes: limit, untruncatedBytes: fullBytes });
      if (actualAtLimit <= limit) {
        return { ok: true, payload: floorFinal };
      }
    }
    const diag = {
      ...(floorFinal.truncation_diagnostic ?? {}),
      budget_bytes: limit,
      untruncated_bytes: fullBytes,
      actual_bytes: exactFloorBytes,
    };
    return {
      ok: false,
      err: {
        code: 'READ_BUDGET_INSUFFICIENT',
        requiredBytes: fullBytes,
        floorBytes: exactFloorBytes,
        truncation_diagnostic: diag,
      },
    };
  }

  // Fallback when upstream did not provide floorBytes
  const fallbackFloor = Number.isSafeInteger(lastFloorErr?.floorBytes)
    ? lastFloorErr.floorBytes + Math.max(0, decoratedBaseBytes - innerBaseBytes)
    : fullBytes;
  const fallbackDiag = lastFloorErr?.truncation_diagnostic
    ? {
        ...lastFloorErr.truncation_diagnostic,
        budget_bytes: limit,
        untruncated_bytes: fullBytes,
        actual_bytes: fallbackFloor,
      }
    : undefined;
  return {
    ok: false,
    err: {
      code: 'READ_BUDGET_INSUFFICIENT',
      requiredBytes: fullBytes,
      floorBytes: fallbackFloor,
      ...(fallbackDiag ? { truncation_diagnostic: fallbackDiag } : {}),
    },
  };
}
const independentStates = () => ({ writer: 'not_evaluated', confirmation: 'not_evaluated', read_permission: 'not_evaluated', action_authorization: 'not_evaluated' });
const COMMAND_HELP = {
  help: [
    'kdna help [<command> | --all]',
    '  Shows the 8-command everyday summary by default, full help for all 32 commands with --all,',
    '  or detailed usage for a specific command.',
  ],
  init: [
    'kdna init [--mode minimal|interview|works|research] [--template single|graph] [--lang en|zh] [--example] [--output <draft.json>]',
    'kdna init <dir-or-file> --with-suite [--bilingual] [--mode ...] [--template single|graph] [--lang en|zh] [--format json|human]',
    '  Scaffolds a 0.6.0 draft (kdna.draft/1) with canonical ASCII role keys (--lang en default; --lang zh',
    '  emits Chinese prompt text); --template graph emits a multi-judgment conflict-braked starter graph',
    '  with boundaries, conditional exceptions, sections[], worldview/value_order, and elimination roles;',
    '  --example emits a filled, ready-to-compile starter draft.',
    '  --with-suite scaffolds a ready-to-compile starter draft alongside a kdna.test-suite/1.1 regression',
    '  suite (<dir>/draft.json + <dir>/suite.test.json, or <file.json> + <file.test.json>; adding --bilingual',
    '  also creates draft.zh-CN.json sharing the exact same asset_uid and judgment IDs). Refuses to overwrite',
    '  any existing target file before writing (all-or-nothing KDNA_OUTPUT_EXISTS).',
  ],
  compile: [
    'kdna compile <draft.json> [--output <authored.json>] [--format json|human] [--no-wrap]',
    '  Expands a completed draft (all TODO: placeholders replaced) into the full authored input that',
    '  create accepts, filling every optional empty collection; prints it, or saves a new file with --output.',
  ],
  'validate-input': [
    'kdna validate-input <draft-or-authored-or-edits.json> [--format json|human] [--no-wrap]',
    '  Checks a draft, full authored input or source-open edits JSON, names each missing or invalid',
    '  field with a hint, and reports non-blocking structural craft advisories when valid.',
  ],
  lint: [
    'kdna lint <file.kdna | draft.json | authored.json> [--closure|--no-closure] [--trace-check]',
    '  [--catalog-preview] [--staleness [--as-of <YYYY-MM-DD>] [--stale-after-days <N>]]',
    '  [--format-only] [--require-craft-clean] [--fail-on error|system|advisory] [--allow-read]',
    '  [--format json|human] [--no-wrap]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>] [--slot-index <0-15>]',
    '  Three-tier read-only check: FORMAT_VALID (container/digests/schema), CRAFT_CHECKED (9 deterministic',
    '  prose/semantic rules, exit 1 on blocking errors unless --format-only), and HUMAN_APPROVED (always',
    '  not_evaluated — requires named human review outside Runtime). Also runs Tier B 5-class system-integrity',
    '  graph warnings, calibrated closure cascade & 2-3 ID blast-radius analysis with top_amplifying_edges/fix_hint,',
    '  dual-metric multi-language catalog budget, routing-cue & disclaimer-echo advisories, opt-in --catalog-preview',
    '  (offline unattested catalog cue/budget preview; requires --allow-read on .kdna containers), opt-in --trace-check,',
    '  and opt-in Tier C --staleness span locators. Never leaks .kdna prose or IDs without --allow-read.',
  ],
  create: [
    'kdna create --draft <draft.json> --output <new-asset.kdna> [--compression none|rfc0024-tier0|rfc0024-tier1 | --uncompressed] [--allow-compressed-protected] [--format json|human] [--no-checksums]',
    '  Same as compile then create in one step, embedding checksums.json by default.',
    'kdna create <authored.json> --output <new-asset.kdna> [--compression none|rfc0024-tier0|rfc0024-tier1 | --uncompressed] [--allow-compressed-protected] [--format json|human] [--no-checksums]',
    '  Input: {manifest,payload,members:[{name,type:"file",mode,bytes_base64}]}; never replaces a file.',
    '  Revision path contract: revise drafts in place via `kdna draft-patch --in-place --auto-lineage` and',
    '  promote live `.kdna` containers via `kdna activate <candidate.kdna> --target <live.kdna>` instead of',
    '  creating ad-hoc `-r2`/`-v0.2.0` shadow copies; reserve versioned save-as filenames (`<slug>-<semver>.kdna`)',
    '  for intentional immutable release archives, and record prior ancestry in `asset.lineage`.',
    '  --compression defaults to "rfc0024-tier1" (RFC-0024 Tier-1 strict-cbor-frames-compressed/1 + outer DEFLATE)',
    '  for plaintext public containers; pass --uncompressed (equivalent to --compression none) to emit uncompressed',
    '  0.6.0 STORED output. Combining --uncompressed with --compression rfc0024-tier0|rfc0024-tier1 fails closed (KDNA_ARGUMENT_CONFLICT).',
    '  Protected containers (payload.kdnab / manifest.encryption / manifest.protection / access: licensed) default to "none"',
    '  and refuse RFC-0024 compression by default (KDNA_COMPRESSION_PROTECTED_CONTAINER) because shipped Reader unlock paths',
    '  reject method != 0; --allow-compressed-protected is the explicit opt-in.',
  ],
  'export-draft': [
    'kdna export-draft <asset.kdna> --output <draft.json> [--allow-lossy]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>] [--slot-index <0-15>]',
    '  [--format json|human] [--no-wrap]',
    '  Exports a controlled kdna.draft/1 JSON projection (mode 0600), round-tripping asset_uid, created_at,',
    '  judgment_version, lifecycle, sections, and kdna.provenance.sources/1.0.0. Fails closed by default',
    '  (KDNA_EXPORT_DRAFT_LOSSY) if unrepresentable 0.6.0 full-IR features exist unless --allow-lossy is set.',
  ],
  'draft-patch': [
    'kdna draft-patch <draft.json> --patch <patch-or-proposal.json> (--output <next.draft.json> | --in-place | --dry-run)',
    '  [--auto-lineage] [--allow-shrink] [--allow-drop-brake] [--max-shrink-pct <0-100>] [--format json|human] [--no-wrap]',
    '  Applies atomic judgment add/update/withdraw/remove and surgical kdna.draft-patch/1.1 operations (fine-grained',
    '  boundaries/reasons/misuse/exceptions/examples/method-role edits, update_relationship, patch_array, or a validated',
    '  kdna.proposal/1.0.0 envelope) to a kdna.draft/1 file while preserving asset_uid/created_at.',
    '  --dry-run validates, runs G1-G5 anti-shrinkage / brake-preservation guards, and reports shrink_audit & field_changes',
    '  without touching disk. Anti-shrinkage guards block silent judgment/prose shrinkage or dropped conflict brakes/boundaries',
    '  (KDNA_PATCH_REGRESSION_GUARD, exit 1) unless unlocked via --allow-shrink, --allow-drop-brake, or --max-shrink-pct.',
    '  --auto-lineage appends {source_asset_id, source_version, relationship:"revised_from"} when version changes',
    '  and patch.asset.lineage is omitted; --in-place atomically replaces <draft.json> (refusing symlinks).',
    '  Prefer --in-place --auto-lineage for canonical draft revisions (avoiding ad-hoc `-r2`/`-v0.2.0` shadow copies);',
    '  use --output only for planned immutable release snapshots.',
    '  Fails closed on active relationship, section, or value_order collisions unless explicit disposition is supplied.',
  ],
  'triage-apply': [
    'kdna triage-apply <draft.json> --decisions <triage.json> [--output <out.json>] [--emit-patch] [--dry-run]',
    '  [--allow-shrink] [--allow-drop-brake] [--format json|human] [--no-wrap]',
    '  Translates human Stage A/B triage decisions ({ format?: "kdna.triage-decisions/1", reviewer?, decisions: [...] })',
    '  into an auditable kdna.draft-patch/1.1 patch (adopt -> audited keep, revise -> surgical update / patch_ops,',
    '  reject -> remove) and enforces the full G1-G5 anti-shrinkage & brake-preservation guard (KDNA_PATCH_REGRESSION_GUARD)',
    '  unless explicit --allow-shrink / --allow-drop-brake flags are supplied.',
    '  Fails closed with exit 2 (KDNA_TRIAGE_DECISIONS_INVALID) on unknown/duplicate judgment_id, invalid decision,',
    '  or malformed file, and with exit 1 (KDNA_TRIAGE_EMPTY_DRAFT) if rejecting leaves 0 judgments.',
    '  --emit-patch outputs the kdna.draft-patch/1.1 JSON (to --output or stdout) instead of mutating the draft;',
    '  --dry-run performs full validation & G1-G5 guard audit with written=false and zero disk writes.',
    '  Never fabricates HUMAN_APPROVED or action_authorized: true and always preserves asset_uid/lineage provenance.',
  ],
  activate: [
    'kdna activate <candidate.kdna> --target <live.kdna> [--expect-a <sha256:...>] [--archive-dir <dir>]',
    '  [--allow-same-version] [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>]',
    '  [--slot-index <0-15>] [--format json|human] [--no-wrap]',
    'kdna activate --restore <archived.kdna> --target <live.kdna> [--expect-a <sha256:...>] [--archive-dir <dir>]',
    '  Atomic live asset switch & rollback: acquires exclusive <target>.lock, verifies pre-switch --expect-a,',
    '  enforces asset_uid lineage and SemVer monotonicity (unless --restore or --allow-same-version), runs',
    '  validate --system + semantic diff, saves an immutable 0400 backup in --archive-dir, and swaps atomically.',
  ],
  'attribution-check': [
    'kdna attribution-check <attribution.json> [--receipt <read1.json,read2.json>] [--format json|human] [--no-wrap]',
    '  Validates a T_gen kdna.attribution/1.0.0 sidecar (closed schema, per-asset bindings, 5-state dispositions,',
    '  cross-asset artifact_digest disambiguation, mechanical judgment_ids <= loaded_judgment_ids subset check,',
    '  and exact parity against T_read receipts when --receipt is supplied).',
  ],
  'proposal-check': [
    'kdna proposal-check <proposal.json> [--format json|human] [--no-wrap]',
    '  Validates a kdna.proposal/1.0.0 envelope against RFC-0023 Track A (source_label == "agent_suggested",',
    '  confirmation_record forbidden, auto_apply_allowed == false, 1..32 operations, length caps).',
  ],
  'proposal-pack': [
    'kdna proposal-pack --from-attribution <attribution.json> [--receipt <read1.json,read2.json>]',
    '  --output <proposal.json | dir> [--format json|human] [--no-wrap]',
    '  Deterministically compiles overridden_by_live_fact and gap events from a validated kdna.attribution/1.0.0',
    '  trace into unapplied RFC-0023 Track A kdna.proposal/1.0.0 envelopes (mode 0600).',
  ],
  'proposal-apply': [
    'kdna proposal-apply <draft.json> --proposal <file.proposal.json> [--apply (--output <next.draft.json> | --in-place)]',
    '  [--dry-run] [--auto-lineage] [--allow-high-risk] [--allow-shrink] [--allow-drop-brake] [--max-shrink-pct <0-100>]',
    '  [--expected-digest <sha256:...>] [--base-asset <file.kdna>] [--format human|json] [--json] [--no-wrap]',
    '  Explicit human-reviewed application of a validated kdna.proposal/1.0.0 envelope onto a kdna.draft/1 file.',
    '  Defaults to fail-safe read-only --dry-run preview (ZERO disk writes unless explicit --apply is passed).',
    '  Validates base_asset.asset_id (and artifact_digest when --expected-digest or --base-asset is given), strips',
    '  hidden Unicode Bidi and Unicode Tag (U+E0000..U+E007F) control characters with an explicit warning, and enforces',
    '  high-risk safety brakes (remove/withdraw, multiple operations, or brake fields: boundaries/exceptions/misuse/',
    '  conflict/qualify/calibration require --allow-high-risk alongside draft-patch G1-G5 regression guards).',
  ],
  propose: [
    'kdna propose --asset <file.kdna> (--op add|update|withdraw|remove ... | --ops-json <ops.json|->)',
    '  (--out-dir <dir> | --output <file.proposal.json>) [--summary <text>] [--rationale <text>]',
    '  [--target-version <ver>] [--trace-id <id>] [--format json|human] [--json] [--no-wrap]',
    '  Creates a validated, cloud-neutral kdna.proposal/1.0.0 revision sidecar (auto_apply_allowed: false,',
    '  source_label: "agent_suggested", mode 0600, symlink-refused) from outer manifest metadata alone — works',
    '  on both public and password-protected 0.6.0 .kdna files without a passphrase.',
    '  For --op add: pass --judgment-json <file|json> OR --judgment-id/--id + --focus + --statement [--boundary ...].',
    '  For --op update: pass --judgment-id/--id + (--changes-json <file|json> | --statement/--focus/--applies-when | --append-boundary | --append-reason).',
    '  For --op withdraw|remove: pass --judgment-id/--id [--reason <text>] [--statement <text>] [--superseded-by <id>].',
  ],
  'source-open': [
    'kdna source-open <asset.kdna> --expected-a <sha256:...> [--output <edits.json>]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>] [--slot-index <0-15>]',
    '  Emits an observation and edits:{manifest,payload} (or writes edits:{manifest,payload} with mode 0600 to --output);',
    '  supports both public and password-protected 0.6.0 containers; original resource bytes stay in the asset.',
  ],
  'source-pack': [
    'kdna source-pack <asset.kdna> --edits <edits.json> --expected-a <sha256:...> --output <new-asset.kdna>',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>] [--slot-index <0-15>]',
    '  Edit transport: {manifest,payload} (from source-open --output or raw source-open JSON); supports public and',
    '  single-slot passphrase-protected 0.6.0 containers (refuses multi-slot key envelopes and hardware/X25519/recovery',
    '  key slots fail-closed with KDNA_PROTECT_UNSUPPORTED_KEY_SLOT); old files are never replaced. Keep',
    '  manifest.version == payload.asset.asset_version and manifest.judgment_version == payload.asset.judgment_version.',
    '  On conclusion judgments whose core_expression.statement and result.value.value matched before editing, updating',
    '  core_expression.statement syncs result.value.value automatically.',
    '  A saved pack reports affected_by_change: the direct downstream (support, qualify, conflict)',
    '  of the judgments this revision changed; complement carries no dependence and is excluded.',
  ],
  convert: [
    'kdna convert <asset.kdna> --expected-a <sha256:...> --output <new-asset.kdna>',
    '  Explicit 0.5 -> 0.6 migration of a current-generation public source: reads exactly the',
    '  container 0.5.0 / kdna.payload.judgment generation, writes an admitted 0.6 container with',
    '  a confirmed representation_origin, and saves a new file; old files are never replaced.',
    '  Historical tuples, protected sources and extension members are refused by name without',
    '  conversion; the read and source routes are unchanged.',
  ],
  protect: [
    'kdna protect <asset.kdna> --output <protected.kdna> (--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>) [--format json|human]',
    '  Local password protection, no account and no network: writes a new 0.6.0 container whose',
    '  payload.kdnab is an AEAD envelope (scrypt-sha256 + AES-256-KW + AES-256-GCM, offline). The password is read once',
    '  from an environment variable, OS keychain, direct command (shell: false), hidden TTY prompt (confirmed twice), inherited descriptor (3 or higher), or file,',
    '  one trailing newline stripped; it is never accepted on the command line. Outer manifest fields (title, summary,',
    '  creator, keywords, version) remain unencrypted in kdna.json so readers can identify the file; only payload.kdnab',
    '  is AEAD-encrypted. Retain the unencrypted public .kdna or authoring draft (or pass your passphrase to',
    '  kdna unprotect, kdna source-open, or kdna source-pack) for future revisions.',
  ],
  unprotect: [
    'kdna unprotect <protected.kdna> --output <plain.kdna> (--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>) [--format json|human]',
    '  [--slot-index <0-15>] Selects the password slot (default 0).',
    '  Offline decryption of a password-protected 0.6.0 container back to an unprotected 0.6.0 section',
    '  container, preserving manifest, payload and attachment members; never replaces an existing file.',
  ],
  diff: [
    'kdna diff <left.kdna> <right.kdna> [--structural-parity] [--compact] [--format json|human] [--verbose] [--no-wrap]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>]',
    '  [--left-password-env <var> | --left-password-keychain <spec> | --left-password-cmd <cmd> | --left-password-prompt | --left-password-fd <fd> | --left-password-file <path>]',
    '  [--right-password-env <var> | --right-password-keychain <spec> | --right-password-cmd <cmd> | --right-password-prompt | --right-password-fd <fd> | --right-password-file <path>]',
    'kdna diff <old.kdna|draft.json> <new.kdna|draft.json> --audit-regression [--fail-on-regression] [--format json|human]',
    'kdna diff --git-external-diff <path> <old-file> <old-hex> <old-mode> <new-file> <new-hex> <new-mode>',
    '  Compares two assets: identity, digests, judgments added/removed/changed, conditions,',
    '  relations and downstream affected judgments. --audit-regression (conflicts with --structural-parity,',
    '  --compact, and --git-external-diff) emits a deterministic offline regression audit (kdna.diff.regression-audit/1)',
    '  for .kdna containers or draft.json inputs checking judgment shrinkage, dropped/downgraded conflict brakes,',
    '  regressed boundaries, catalog budget exceedance/bloat, closure fan-out worsening, and asset UID mismatch;',
    '  pass --fail-on-regression to exit 1 (KDNA_DIFF_REGRESSION_DETECTED) when any regression is detected.',
    '  --structural-parity ignores natural-language prose and checks 100% structural isomorphism (asset_uid, version,',
    '  judgment_ids, sections, relationships, boundaries, example counts), exiting 0 on match and 1 on any mismatch.',
    '  --compact (JSON only; conflicts with --format human, --verbose, --git-external-diff, and --structural-parity)',
    '  omits internal_references and internal judgment ID/wiring fields while preserving all semantic changes',
    '  plus omitted_internal_counts. --format human suppresses internal IR edge and ID wiring noise by',
    '  default; pass --verbose (or --format json) for complete details.',
    '  --git-external-diff adapts Git’s 7-argument diff.<driver>.command protocol directly.',
    '  Shared --password-* serves every protected side; use --left-password-* / --right-password-* for rotated passphrases.',
    '  Use --slot-index <0-15> with a shared password, or --left-slot-index and --right-slot-index with side-specific passwords.',
  ],
  review: [
    'kdna review <asset.kdna | draft.json> [--stage-a | --diff-against <baseline.kdna | draft.json>]',
    '  [--format markdown|human|json] [--output <review.md | review.json>]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>]',
    '  [--slot-index <0-15>] [--baseline-password-env <var> | --baseline-password-file <path> | --baseline-password-prompt] [--baseline-slot-index <0-15>]',
    '  Renders a complete one-page author review sheet (asset scope, shared declarations, every judgment with method,',
    '  reasons, boundaries, conditional exceptions, misuse warnings, examples and relationships) without truncation.',
    '  --stage-a emits a bare-topic Stage A sheet (questions + routing cues + objective structural signals only; zero body prose).',
    '  --diff-against <baseline> emits a one-page change-review sheet with 9-metric deltas, semantic diffs, and objective regressions.',
    '  Accepts both .kdna containers and kdna.draft/1 JSON; --output never overwrites an existing file.',
  ],
  inspect: [
    'kdna inspect <asset.kdna> [--metadata] [--json] [--format json|human] [--no-wrap]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>]',
    '  [--slot-index <0-15>] Selects the password slot (default 0).',
    '  --metadata reads only the unencrypted outer kdna.json manifest (useful before unlocking a protected asset).',
  ],
  validate: [
    'kdna validate <asset.kdna> [--json] [--system] [--format json|human] [--no-wrap]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>]',
    '  [--slot-index <0-15>] Selects the password slot (default 0).',
    '  --system adds warnings-only system-integrity checks: support cycles, a pair that is',
    '  both supported and in conflict, a withdrawn judgment with an active downstream, and',
    '  ordered declarations that repeat an entry or rank fewer items than their scope. A',
    '  warning never refuses a structurally valid asset; the exit status stays 0.',
  ],
  read: [
    'kdna read <asset.kdna> [--mode catalog|overview|whole_asset|exact_selection] [--budget <bytes>]',
    '  [--budget-strategy strict|degrade] [--max-brake-hops <int> | --max-inline-brake-hops <int>] [--expand-target <kind>:<id>] [--artifact-digest <sha256:...>]',
    '  [--asset-id <id> --asset-version <version>] [--judgment-id <id[,id...]>] [--section <id>] [--all] [--max-all-bytes <bytes>] [--include-examples]',
    '  [--view body|full|raw] [--view-accept <model-view-contract>] [--compact] [--wire-dedup] [--cache-stable] [--receipt-out <path>] [--format json|human] [--json] [--no-wrap]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>]',
    '  [--slot-index <0-15>] Selects the password slot (default 0), including in a session.',
    '  --mode defaults to catalog; overview returns a single-call bounded asset overview (orientation, trust,',
    '  sections/catalog, worldview, value_order, boundaries/misuse, conflicts, and lightweight headers for',
    '  revisions, shared declarations, sources, and examples including adopted_judgment_ids). --budget defaults',
    '  to 1000000 bytes for catalog, overview, and exact_selection, or 4000000 bytes for whole_asset.',
    '  --budget-strategy defaults to strict (over-budget fails closed); degrade delegates to @aikdna/kdna-read/compact-view',
    '  RFC-0005 safety-first degradation, preserving Tier-0 safety constraints and emitting truncation_diagnostic.',
    '  --expand-target <kind>:<id> opens the asset once, expands that target, and returns a target-scoped compact',
    '  projection (without repeating full closure handles).',
    '  --judgment-id may repeat or carry a comma-separated list: with exact_selection and no --session the',
    '  asset id/version default to the admitted asset (also for a single id) and several ids are sent as one',
    '  catalog-ordered selection. --section <id> selects all judgments in a kdna.reading-sections/1 section',
    '  (matching section id, localized/Arabic number, title, or 1-based ordinal).',
    '  --cache-stable emits byte-identical body/compact/overview/human output without volatile request_id,',
    '  snapshot_id, or random handle IDs (substituting deterministic expand_target pointers and catalog_digest).',
    '  --receipt-out <path> appends a machine-verifiable kdna.read.receipt/1.0.0 JSONL line (mode 0600, O_NOFOLLOW).',
    '  --wire-dedup applies lossless kdna.read.wire/2 structural flattening on compact and --batch-json selections',
    '  while preserving all Tier-0 boundaries, exceptions, misuse, calibration reasons, and decision rules.',
    '  --all reads every judgment in catalog order in one step when the asset has <= 25 judgments AND projected',
    '  output fits within 32 KiB (32,768 bytes default; override with --max-all-bytes <bytes>). Larger assets fail',
    '  closed with KDNA_READ_ALL_LIMIT_EXCEEDED or KDNA_READ_ALL_TOO_LARGE; use catalog then exact_selection instead.',
    '  --compact (body view JSON only; conflicts with --format human) delegates to @aikdna/kdna-read/compact-view',
    '  (kdna.read.compact/1.2.0), emitting deterministic loaded_judgment_ids and preserving mandatory safety closure.',
    '  --budget counts the complete final JCS read envelope (metadata, receipt, content and',
    '  the budget fields themselves), not the printed body, the full model view, model',
    '  input bytes or model tokens; --view raw or a rejection reports the envelope',
    '  budget.required_bytes/actual_bytes. Keep this disclosure budget separate from the',
    '  model context budget; measure projected input bytes and tokens separately.',
    '  --view body answers with the author body and one fingerprint when the installed',
    '  Read package provides that projection; --view full is what this CLI printed before it.',
    '  The body view also omits the asset index and expansion handles; --view raw carries the',
    '  library handles unchanged, and the session route can resolve them.',
    '  --view raw prints the library envelope unchanged, reduction machinery and issued',
    '  handles included, for adapters that apply their own projection; it is not a model',
    '  view and never pairs with --view-accept.',
    '  --view-accept pins the model-view contract this run accepts; the default is the',
    '  contract this CLI is built against, and no value ever selects an older service.',
    '  catalog lists judgment ids without bodies; exact_selection returns the selected',
    '  judgment with its mandatory closure; whole_asset returns the Core asset closure and',
    '  may defer judgment bodies behind handles. whole_asset is not "every judgment body',
    '  inline": the default body view can list the catalog with zero judgment bodies and',
    '  omits the asset index/handles. Use catalog then exact_selection for each judgment,',
    '  or one session request with multiple judgment_ids, when the task needs the bodies.',
    '  --view full shows what is inline and deferred.',
    'kdna read <a.kdna> <b.kdna> [...] --mode catalog [--compact] [--cache-stable] [--receipt-out <path>]',
    'kdna read --assets <a.kdna,b.kdna> [--mode catalog|overview|exact_selection | --batch-json <file|-> | --session]',
    '  [--artifact-digest <sha256:...>] [--judgment-id <id[,id...]>] [--section <id>] [--all] [--expand-target <kind>:<id>]',
    '  [--budget-strategy strict|degrade] [--format json|human] [--compact] [--wire-dedup] [--cache-stable] [--receipt-out <path>]',
    '  Reads multiple explicitly listed .kdna files in a single process (no directory scanning); pass',
    '  --batch-json <file|-> for multi-asset exact_selection (kdna.read.multi-selection/1), or pass',
    '  --asset-id <id> / --artifact-digest <sha256:...> to disambiguate one-shot selection or expansion.',
    'kdna read <asset.kdna> --session [--compact] [--wire-dedup] [--cache-stable] [--receipt-out <path>] [--budget-strategy strict|degrade]',
    '  [--view body|full|raw] [--view-accept <model-view-contract>] [--format json|human] [--no-wrap]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-fd <fd> | --password-file <path>]',
    '  Persistent NDJSON session: one JSON request per input line, one result per output line.',
    '  Supports standard ReadRequest lines plus overview (`mode:"overview"`), target-scoped expand',
    '  (`expand_target:{kind,id}` or `"<kind>:<id>"`), and per-request `compact`, `wire_dedup`, `cache_stable`, `budget_strategy`, `include_handles`.',
  ],
  doctor: [
    'kdna doctor [--format json|human] [--json] [--no-wrap]',
    '  Checks Node.js version, installed CLI/Core/Read tuple, contract binding, model-view availability,',
    '  and local skill installation health offline without network calls.',
  ],
  explain: [
    'kdna explain [<code> | --list] [--format json|human] [--json] [--no-wrap]',
    '  Explains a public CLI, Read, or Core error code (category, exit code, summary, and next step),',
    '  or lists all documented codes with --list.',
  ],
  pull: [
    'kdna pull <owner/slug | slug> [--version <semver>] [--lang <lang>] [--out <file.kdna> | --dir <dir>]',
    '  [--force] [--index-url <https-url | local-test-url-or-file>] [--allow-private-index] [--format json|human] [--no-wrap] [--json]',
    '  Account-free retrieval from https://kdnahub.com/index.json (or an explicit --index-url): resolves',
    '  <owner>/<slug> (or unambiguous <slug>), downloads to a temporary file in the destination directory,',
    '  verifies exact byte-for-byte SHA-256, asset_id/asset_version parity, and full 0.6.0 container admission',
    '  BEFORE placing the output file. Refuses to overwrite existing files unless --force is passed, enforces',
    '  HTTPS host allowlist & private/loopback/metadata IP blocking on every redirect hop, and refuses symlinks.',
    '  --allow-private-index (valid ONLY with explicit --index-url) allows enterprise RFC-1918 & IPv6 ULA hubs',
    '  over HTTPS across redirects while keeping cloud metadata (169.254/16, fd00:ec2::254, fe80::/10) and loopback blocked.',
  ],
  'hub-manifest': [
    'kdna hub-manifest <asset.kdna> --owner <gh-owner> --slug <slug> --release-url <url>',
    '  [--lang <lang>] [--category personal-taste|engineering-fde|curated-reference]',
    '  [--repo-url <https://github.com/owner/repo>] [--license <spdx>] [--author <name>]',
    '  [--tags <t1,t2,...>] [--release-state live|staged] [--out <file.json> | --output <file.json>]',
    '  [--now <YYYY-MM-DDTHH:MM:SSZ>] [--format json|human] [--no-wrap] [--json]',
    '  Generates a KDNA Hub v1 submission manifest (kdna.hub.entry/1) directly from a verified local',
    '  public 0.6.0 .kdna file: computes exact SHA-256, size_bytes (<= 16 MiB), asset_id/asset_uid,',
    '  version, judgment/relation/conflict counts, highest_question, and lint/closure verified_metrics',
    '  without manual transcription. Fails closed on protected containers, floating refs, disallowed',
    '  URL hosts, missing curated-reference provenance sources, or non-clean lint/closure checks.',
  ],
  test: [
    'kdna test <asset.kdna> --suite <suite.json> [--format json|human] [--no-wrap] [--json]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>] [--slot-index <0-15>]',
    '  Deterministic, offline CI regression & brake-closure gate (zero LLM calls): checks asset_id,',
    '  min_version, optional artifact_digest/ir_digest, required_judgment_ids, Step-2 selective-read',
    '  closure_assertions (must_include / must_not_include / relationship_types), and content_assertions.',
  ],
  resolve: [
    'kdna resolve (--layer <role>:<path.kdna> [...] | --lock <kdna.lock> [--strict])',
    '  [--hard-floor <role> ...] [--judgment-id <id[,id...]>] [--report-only] [--format json|human] [--no-wrap] [--json]',
    '  [--password-env <var> | --password-keychain <spec> | --password-cmd <cmd> | --password-prompt | --password-fd <fd> | --password-file <path>] [--slot-index <0-15>]',
    '  Deterministic offline multi-asset layer resolution (layers ordered highest priority first; explicit file paths only).',
    '  --lock <path> loads kdna.lock/1.0.0 or kdna.lock/1.1.0 (mutually exclusive with --layer; O_NOFOLLOW & traversal checked).',
    '  CLI --hard-floor is strictly additive and never weakens hard_floor:true locked in kdna.lock.',
    '  Merges effective judgment catalog with overridden_by provenance, enforces order-independent --hard-floor protection',
    '  against explicit same-ID overrides, cross-layer conflict/qualify edges, and superseded_by edges',
    '  (exit 2 KDNA_HARD_FLOOR_CONFLICT unless --report-only), and emits effective judgments + mandatory brake closure.',
    '  Natural-language topic/stance tension checks are advisory lexical heuristics; when a hard floor is involved they',
    '  surface as non-blocking HARD_FLOOR_ADVISORY diagnostics and never fail closed on their own.',
  ],
  'git-setup': [
    'kdna git-setup [--dir <repo>] [--global] [--no-gitattributes] [--dry-run] [--format json|human] [--no-wrap] [--json]',
    '  Configures a local Git semantic diff driver for .kdna containers (diff.kdna.textconv, diff.kdna.cachetextconv,',
    '  and diff.kdna.command) plus idempotent *.kdna binary diff=kdna in .gitattributes.',
    '  Never mutates global ~/.gitconfig unless --global is passed explicitly.',
  ],
  'extract-trace': [
    'kdna extract-trace [--git <repo> [--max-commits <n>] [--since <ref>]] [--input <path|->]',
    '  [--pr-comments <path|->] [--redlines <path|->] [--asset-id <id>] [--title <title>]',
    '  [--language <en|zh-CN>] [--max-judgments <n>] [--author <name>] [--domain <domain>]',
    '  [--version <semver>] [--summary <text>] [--now <iso-utc>]',
    '  [--format json|human|kdna|agents-md|okf] [--output <path> | --out <path>]',
    '  [--allow-create | --confirm-human] [--allow-warnings] [--no-wrap] [--json]',
    '  Offline, zero-dependency pure-text Trace-First Taste Crystallization into pure Container 0.6.0.',
    '  Ingests local Git diffs/ADRs (`-c core.fsmonitor=false`), PR comments, redlines, or JSON trace',
    '  payloads; distills negative-first guardrails and native 0.6.0 contrastive before/after examples;',
    '  runs in-process `runTraceCheck`; holds unresolved contradictions and open tensions in human-only',
    '  triage (`auto_apply_allowed: false`); and exports JSON, human summary, pure 0.6.0 `.kdna`,',
    '  Git-diffable `AGENTS.md`, or OKF v0.3 Markdown (`--allow-create` / `--confirm-human` accepted as aliases).',
  ],
  plan: ['plan/load are unavailable until public Plan admission and execution exist.'],
  load: ['plan/load are unavailable until public Plan admission and execution exist.'],
};
const slimHelp = () => [
  `kdna ${require('../package.json').version} — Offline CLI for Container 0.6.0 .kdna judgment assets (no account required)`,
  '',
  'Usage: kdna <command> [options]',
  '',
  'Core commands:',
  '  init            Scaffold a kdna.draft/1 authoring draft (--template single|graph)',
  '  extract-trace   Crystallize judgments from Git diffs, PR comments, or redlines',
  '  create          Pack a draft (--draft) or authored JSON into a 0.6.0 .kdna file',
  '  lint            Check structure, graph integrity, closures, and trace craft rules',
  '  read            Read catalog, overview, or selected judgments with safety closure',
  '  diff            Compare two .kdna versions semantically (judgments & impact)',
  '  protect         Encrypt a .kdna container offline with AEAD passphrase protection',
  '  pull            Fetch and SHA-256 verify a public .kdna asset from a hub index',
  '',
  'Password sources (never passed on argv):',
  '  --password-env <VAR> | --password-keychain <service[:account]> | --password-cmd <cmd>',
  '  --password-file <path> | --password-fd <fd> | --password-prompt',
  '',
  'Output:',
  '  Human-readable on interactive TTY; JSON when piped or with --json / --format json.',
  '',
  'Help:',
  '  kdna <command> --help | kdna help <command>   Detailed usage for any command',
  '  kdna --version | -v                           Print CLI version',
  '',
  'Run "kdna help --all" to see all 33 commands.',
].join('\n') + '\n';
const fullHelp = [
  ...COMMAND_HELP.init,
  ...COMMAND_HELP.compile,
  ...COMMAND_HELP['validate-input'],
  ...COMMAND_HELP.lint,
  ...COMMAND_HELP.create,
  ...COMMAND_HELP['export-draft'],
  ...COMMAND_HELP['draft-patch'],
  ...COMMAND_HELP['triage-apply'],
  ...COMMAND_HELP.activate,
  ...COMMAND_HELP['attribution-check'],
  ...COMMAND_HELP['proposal-check'],
  ...COMMAND_HELP['proposal-pack'],
  ...COMMAND_HELP['proposal-apply'],
  ...COMMAND_HELP.propose,
  ...COMMAND_HELP.pull,
  ...COMMAND_HELP['hub-manifest'],
  ...COMMAND_HELP.test,
  ...COMMAND_HELP.resolve,
  ...COMMAND_HELP['git-setup'],
  ...COMMAND_HELP['extract-trace'],
  ...COMMAND_HELP['source-open'],
  ...COMMAND_HELP['source-pack'],
  ...COMMAND_HELP.convert,
  ...COMMAND_HELP.protect,
  ...COMMAND_HELP.unprotect,
  ...COMMAND_HELP.diff,
  ...COMMAND_HELP.review,
  ...COMMAND_HELP.inspect,
  ...COMMAND_HELP.validate,
  ...COMMAND_HELP.read,
  ...COMMAND_HELP.doctor,
  ...COMMAND_HELP.explain,
  ...COMMAND_HELP.help,
  'kdna [<command>] --help | -h',
  'kdna help --all | kdna --help --all',
  'kdna --version | -v',
  'plan/load are unavailable until public Plan admission and execution exist.',
].join('\n') + '\n';
const helpForCommand = cmd => (Object.hasOwn(COMMAND_HELP, cmd) ? COMMAND_HELP[cmd].join('\n') + '\n' : slimHelp());

function budgetNote(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.channel === 'read_envelope' && result.envelope?.status === 'rejected') {
    const diagnostics = Array.isArray(result.envelope.diagnostics) ? result.envelope.diagnostics : [];
    if (!diagnostics.some((entry) => entry?.code === 'READ_BUDGET_INSUFFICIENT')) return null;
    const budget = result.envelope.budget;
    const required = typeof budget?.required_bytes === 'string' && /^[0-9]+$/.test(budget.required_bytes)
      ? BigInt(budget.required_bytes).toString()
      : null;
    const limit = Number.isSafeInteger(budget?.limit_bytes) ? budget.limit_bytes : null;
    if (required === null || limit === null) return 'kdna: READ_BUDGET_INSUFFICIENT: the complete final JCS envelope exceeds --budget; retry with a larger budget or --view raw to see required_bytes. No content was delivered.';
    return `kdna: READ_BUDGET_INSUFFICIENT: the complete final JCS envelope requires ${required} bytes at this limit; --budget was ${limit}. The printed body is usually smaller; --budget does not count it, and the limit field itself is counted, so retry above the reported size. Content was not truncated.`;
  }
  if (result.channel === 'no_body_control' && result.control?.semantic_cause === 'READ_BUDGET_INSUFFICIENT') {
    return 'kdna: READ_RESPONSE_BUDGET_TOO_SMALL: the budget is below the size of the rejection envelope; retry with a larger budget (the default is 1000000, or 4000000 for whole_asset) to see required_bytes. No content was delivered.';
  }
  return null;
}

// System-integrity warnings and change propagation are implemented in pure-JS
// `./lint-core.js` so CLI, embedded runtimes, and `kdna lint` share one authority.
const UNKNOWN_FLAG_HINTS = Object.freeze({
  '--budget-tokens': 'Did you mean `--budget <utf8-bytes>`? KDNA budgets count UTF-8 bytes (default 1000000; omit --budget unless enforcing a strict byte ceiling).',
  '--max-tokens': 'Did you mean `--budget <utf8-bytes>`? KDNA budgets count UTF-8 bytes, not tokens.',
  '--tokens': 'Did you mean `--budget <utf8-bytes>`? KDNA budgets count UTF-8 bytes, not tokens.',
  '--id': 'Did you mean `--judgment-id <id[,id...]>`?',
  '--ids': 'Did you mean `--judgment-id <id[,id...]>`?',
  '--judgment-ids': 'Did you mean `--judgment-id <id[,id...]>`?',
  '--judgments': 'Did you mean `--judgment-id <id[,id...]>`?',
  '--digest': 'Did you mean `--artifact-digest <sha256:...>` (for `kdna read`) or `--expected-a <sha256:...>` (for `kdna source-open` / `source-pack`)?',
  '--password': 'Passwords are never accepted on the command line; use `--password-env <VAR>`, `--password-keychain <service[:account]>`, `--password-cmd <cmd>`, `--password-file <path>`, `--password-fd <fd>`, or `--password-prompt`.',
  '--passphrase': 'Passwords are never accepted on the command line; use `--password-env <VAR>`, `--password-keychain <service[:account]>`, `--password-cmd <cmd>`, `--password-file <path>`, `--password-fd <fd>`, or `--password-prompt`.',
});

function detectExplicitFormat(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--format' && i + 1 < argv.length) return argv[i + 1];
  }
  return null;
}

function detectHumanRequested(argv, stdoutIsTTY = false) {
  if (argv.includes('--json')) return false;
  const explicit = detectExplicitFormat(argv);
  if (explicit !== null) return explicit === 'human';
  return stdoutIsTTY === true;
}

function resolveHumanDefault(options, stdoutIsTTY = false, { allowTtyDefault = true } = {}) {
  if (options['--json'] === true) return false;
  if (options['--format'] !== undefined) return options['--format'] === 'human';
  return allowTtyDefault && stdoutIsTTY === true;
}

class CliParseFailure {
  constructor(payload) {
    this.payload = payload;
  }
}

function parse(argv, stdoutIsTTY = false) {
  const [command, ...rest] = argv;
  const humanRequested = detectHumanRequested(rest, stdoutIsTTY);
  const noWrapRequested = rest.includes('--no-wrap');
  const fail = (error, diagnostic) => {
    return new CliParseFailure({ error, command, diagnostic, humanRequested, noWrapRequested });
  };
  const badArg = (flag, value, reason, hint) => fail('KDNA_ARGUMENT_INVALID', {
    ...(flag !== undefined && flag !== null ? { flag } : {}),
    ...(value !== undefined ? { value } : {}),
    reason,
    ...(hint ? { hint } : {}),
  });
  const conflict = (flags, reason, hint) => fail('KDNA_ARGUMENT_CONFLICT', { flags, reason, ...(hint ? { hint } : {}) });

  if (!commands.has(command)) {
    throw fail('KDNA_COMMAND_UNAVAILABLE', {
      command: command ?? null,
      reason: 'unknown_or_retired_command',
      hint: 'Run `kdna help --all` to see all available commands.',
    });
  }
  const options = Object.create(null);
  const valued = new Set([
    '--mode', '--template', '--lang', '--asset-id', '--asset-version', '--judgment-id', '--section', '--assets', '--budget',
    '--budget-strategy', '--max-inline-brake-hops', '--max-brake-hops', '--max-all-bytes', '--expand-target', '--artifact-digest',
    '--receipt-out', '--batch-json',
    '--asset', '--op', '--ops-json', '--out-dir', '--rationale', '--target-version', '--trace-id',
    '--id', '--focus', '--statement', '--applies-when', '--method', '--judgment-json', '--changes-json',
    '--boundary', '--append-boundary', '--append-reason', '--reason', '--superseded-by',
    '--edge-disposition', '--section-disposition', '--value-order-disposition', '--live-fact', '--counterexample',
    '--output', '--expected-a', '--expect-a', '--target', '--archive-dir', '--restore',
    '--receipt', '--from-attribution',
    '--index-url', '--version', '--out', '--dir', '--suite',
    '--owner', '--slug', '--release-url', '--category', '--repo-url', '--license', '--tags', '--release-state',
    '--layer', '--lock', '--hard-floor', '--compression',
    '--git', '--max-commits', '--since', '--input', '--pr-comments', '--redlines',
    '--title', '--language', '--max-judgments', '--author', '--domain', '--summary', '--now',
    '--edits', '--patch', '--proposal', '--expected-digest', '--base-asset', '--decisions', '--view', '--view-accept', '--draft',
    '--as-of', '--stale-after-days', '--fail-on', '--max-shrink-pct',
    '--diff-against', '--baseline-slot-index', '--baseline-password-env', '--baseline-password-file',
    '--password-fd', '--password-file', '--password-env', '--password-keychain', '--password-cmd',
    '--left-password-fd', '--left-password-file', '--left-password-env', '--left-password-keychain', '--left-password-cmd',
    '--right-password-fd', '--right-password-file', '--right-password-env', '--right-password-keychain', '--right-password-cmd',
    '--slot-index', '--left-slot-index', '--right-slot-index',
    '--format',
  ]);
  const booleanFlags = new Set([
    '--allow-create', '--allow-read', '--allow-source', '--allow-lossy', '--allow-same-version',
    '--allow-compressed-protected', '--allow-private-index', '--confirm-human', '--allow-warnings',
    '--allow-shrink', '--allow-drop-brake', '--allow-high-risk', '--apply', '--uncompressed',
    '--report-only', '--force', '--strict',
    '--auto-lineage', '--in-place', '--emit-patch', '--with-suite', '--bilingual',
    '--global', '--no-gitattributes', '--dry-run', '--git-external-diff', '--structural-parity',
    '--audit-regression', '--fail-on-regression',
    '--json', '--session', '--all', '--include-examples',
    '--system', '--compact', '--cache-stable', '--wire-dedup', '--example', '--verbose', '--metadata',
    '--closure', '--no-closure', '--staleness', '--trace-check', '--catalog-preview', '--format-only', '--require-craft-clean',
    '--stage-a',
    '--no-wrap', '--no-checksums', '--list',
    '--password-prompt', '--left-password-prompt', '--right-password-prompt', '--baseline-password-prompt',
  ]);
  const arrayValued = new Set(['--layer', '--hard-floor', '--git', '--input', '--pr-comments', '--redlines', '--boundary', '--append-boundary', '--append-reason']);
  const gitExtDiffRequested = command === 'diff' && rest.includes('--git-external-diff');
  const gitExtPositionals = [];
  const extraReadFiles = [];
  let file, second;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (booleanFlags.has(arg)) {
      if (options[arg] !== undefined) throw badArg(arg, undefined, 'duplicate_flag', `Pass ${arg} at most once.`);
      options[arg] = true;
    } else if (valued.has(arg)) {
      // --judgment-id, --assets, and --receipt repeat as comma-joined strings;
      // --layer and --hard-floor collect as arrays; every other option stays single-valued.
      const isArrayFlag = arrayValued.has(arg);
      const repeatable = (arg === '--judgment-id' || arg === '--assets' || arg === '--receipt') && options[arg] !== undefined;
      if (!isArrayFlag && options[arg] !== undefined && !repeatable) {
        throw badArg(arg, rest[i + 1], 'duplicate_flag', `Pass ${arg} at most once.`);
      }
      if (i + 1 >= rest.length || rest[i + 1].startsWith('--')) {
        throw badArg(arg, rest[i + 1], 'missing_flag_value', `${arg} requires a value immediately after it.`);
      }
      if (isArrayFlag) {
        if (!Array.isArray(options[arg])) options[arg] = [];
        options[arg].push(rest[++i]);
      } else {
        options[arg] = repeatable ? options[arg] + ',' + rest[++i] : rest[++i];
      }
    } else if (arg.startsWith('-')) {
      const eqKey = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
      const typoHint = Object.hasOwn(UNKNOWN_FLAG_HINTS, eqKey) ? UNKNOWN_FLAG_HINTS[eqKey] : null;
      throw badArg(arg, undefined, 'unknown_flag', typoHint ? `${typoHint} Run \`kdna ${command} --help\`.` : `Flag "${arg}" is not recognized. Run \`kdna ${command} --help\`.`);
    } else if (gitExtDiffRequested) {
      gitExtPositionals.push(arg);
    } else if (command === 'read' && file !== undefined) {
      extraReadFiles.push(arg);
    } else if (file !== undefined && !(command === 'diff' && second === undefined)) {
      throw badArg(null, arg, 'unexpected_positional_argument', `Command "${command}" does not accept extra positional argument "${arg}".`);
    } else if (file === undefined) {
      file = arg;
    } else {
      second = arg;
    }
  }
  if (gitExtDiffRequested) {
    if (gitExtPositionals.length !== 7) {
      throw badArg('--git-external-diff', String(gitExtPositionals.length), 'invalid_git_external_diff_args', '`kdna diff --git-external-diff` expects Git’s 7 positional arguments: <path> <old-file> <old-hex> <old-mode> <new-file> <new-hex> <new-mode>.');
    }
    file = gitExtPositionals[1];
    second = gitExtPositionals[4];
  }
  let multiAssetFiles = null;
  if (command === 'read' && extraReadFiles.length > 0) {
    if (options['--assets'] !== undefined) {
      throw conflict(['--assets', file], 'cannot_combine_positional_file_and_assets', 'Use either positional <asset.kdna> files or --assets <a.kdna,b.kdna>, not both.');
    }
    multiAssetFiles = [file, ...extraReadFiles];
    file = undefined;
  } else if (command === 'read' && options['--assets'] !== undefined) {
    multiAssetFiles = options['--assets'].split(',').map(p => p.trim());
  }
  const draftCreate = command === 'create' && options['--draft'] !== undefined;
  const multiAssetRead = command === 'read' && Array.isArray(multiAssetFiles);
  const restoreActivate = command === 'activate' && options['--restore'] !== undefined;
  const fromAttrPack = command === 'proposal-pack' && options['--from-attribution'] !== undefined;
  if (command === 'doctor') {
    if (file !== undefined) throw badArg(null, file, 'unexpected_positional_argument', '`kdna doctor` takes no positional arguments.');
  } else if (command === 'git-setup') {
    if (file !== undefined) throw badArg(null, file, 'unexpected_positional_argument', '`kdna git-setup` takes no positional arguments; use --dir <repo> to target another directory.');
    if (options['--global'] === true && options['--dir'] !== undefined) {
      throw conflict(['--global', '--dir'], 'cannot_combine_global_and_dir', 'Pass either `--global` or `--dir <repo>`, not both.');
    }
  } else if (command === 'extract-trace') {
    const hasAnyInput = Boolean(
      file !== undefined
      || (Array.isArray(options['--git']) && options['--git'].length > 0)
      || (Array.isArray(options['--input']) && options['--input'].length > 0)
      || (Array.isArray(options['--pr-comments']) && options['--pr-comments'].length > 0)
      || (Array.isArray(options['--redlines']) && options['--redlines'].length > 0),
    );
    if (!hasAnyInput) {
      throw badArg('--input', undefined, 'missing_required_input', '`kdna extract-trace` requires at least one trace input (`--git <repo>`, `--input <path|->`, `--pr-comments <path>`, `--redlines <path>`, or a positional file).');
    }
    if (options['--output'] !== undefined && options['--out'] !== undefined) {
      throw conflict(['--output', '--out'], 'cannot_combine_output_and_out', 'Pass either `--output <path>` or `--out <path>`, not both.');
    }
    if (options['--language'] !== undefined && options['--lang'] !== undefined) {
      throw conflict(['--language', '--lang'], 'cannot_combine_language_and_lang', 'Pass either `--language <tag>` or `--lang <tag>`, not both.');
    }
  } else if (command === 'resolve') {
    if (file !== undefined) throw badArg(null, file, 'unexpected_positional_argument', '`kdna resolve` takes `--layer <role>:<path.kdna>` or `--lock <kdna.lock>` flags, not positional file arguments.');
    const hasLayerFlag = Array.isArray(options['--layer']) && options['--layer'].length > 0;
    const hasLockFlag = options['--lock'] !== undefined;
    if (hasLockFlag && hasLayerFlag) {
      throw conflict(['--lock', '--layer'], 'cannot_combine_lock_and_layer', 'Pass either `--lock <kdna.lock>` or `--layer <role>:<path.kdna>`, not both.');
    }
    if (!hasLockFlag && !hasLayerFlag) {
      throw badArg('--layer', undefined, 'missing_required_flag', '`kdna resolve` requires either `--lock <kdna.lock>` or at least one `--layer <role>:<path.kdna>`.');
    }
    if (options['--strict'] === true && !hasLockFlag) {
      throw badArg('--strict', undefined, 'strict_requires_lock', 'Pass `--strict` together with `--lock <kdna.lock>`.');
    }
  } else if (command === 'explain') {
    if (file !== undefined && options['--list'] === true) {
      throw conflict(['--list', file], 'cannot_combine_code_and_list', 'Pass either an error code or --list, not both.');
    }
    if (file === undefined && options['--list'] !== true) {
      throw badArg(null, undefined, 'missing_error_code', 'Pass an error code (e.g. `kdna explain READ_BUDGET_INSUFFICIENT`) or `--list`.');
    }
  } else if (command === 'proposal-pack') {
    if (file !== undefined && fromAttrPack) {
      throw conflict(['--from-attribution', file], 'cannot_combine_from_attribution_and_positional', 'Pass `--from-attribution <attribution.json>` without an extra positional file.');
    }
    if (file === undefined && !fromAttrPack) {
      throw badArg('--from-attribution', undefined, 'missing_required_flag', '`kdna proposal-pack` requires `--from-attribution <attribution.json>`.');
    }
  } else if (command === 'propose') {
    if (file !== undefined && options['--asset'] !== undefined) {
      throw conflict(['--asset', file], 'cannot_combine_asset_and_positional', 'Pass either `--asset <file.kdna>` or a positional `<file.kdna>`, not both.');
    }
    if (file === undefined && options['--asset'] === undefined) {
      throw badArg('--asset', undefined, 'missing_required_flag', '`kdna propose` requires `--asset <file.kdna>` (or a positional `<file.kdna>`).');
    }
    if (options['--op'] !== undefined && options['--ops-json'] !== undefined) {
      throw conflict(['--op', '--ops-json'], 'cannot_combine_op_and_ops_json', 'Pass either `--op <add|update|withdraw|remove>` or `--ops-json <file|->`, not both.');
    }
    if (options['--op'] === undefined && options['--ops-json'] === undefined) {
      throw badArg('--op', undefined, 'missing_required_flag', '`kdna propose` requires either `--op <add|update|withdraw|remove>` or `--ops-json <ops.json|->`.');
    }
    if (options['--op'] !== undefined && !['add', 'update', 'withdraw', 'remove'].includes(options['--op'])) {
      throw badArg('--op', options['--op'], 'invalid_proposal_op', 'Allowed --op values: add, update, withdraw, remove.');
    }
    if (options['--out-dir'] !== undefined && options['--output'] !== undefined) {
      throw conflict(['--out-dir', '--output'], 'cannot_combine_out_dir_and_output', 'Pass either `--out-dir <dir>` or `--output <file.proposal.json>`, not both.');
    }
    if (options['--out-dir'] === undefined && options['--output'] === undefined) {
      throw badArg('--out-dir', undefined, 'missing_required_flag', '`kdna propose` requires `--out-dir <dir>` or `--output <file.proposal.json>`.');
    }
    if (options['--output'] !== undefined && !options['--output'].endsWith('.json')) {
      throw badArg('--output', options['--output'], 'invalid_output_extension', '`kdna propose --output` requires a path ending in ".json".');
    }
    if (options['--id'] !== undefined && options['--judgment-id'] !== undefined && options['--id'] !== options['--judgment-id']) {
      throw conflict(['--id', '--judgment-id'], 'conflicting_judgment_id', 'Pass either `--id` or `--judgment-id`, or pass the same value.');
    }
  } else {
    if (multiAssetRead && file !== undefined) {
      throw conflict(['--assets', file], 'cannot_combine_positional_file_and_assets', 'Use either a single positional <asset.kdna> or --assets <a.kdna,b.kdna>, not both.');
    }
    if (restoreActivate && file !== undefined) {
      throw conflict(['--restore', file], 'cannot_combine_positional_file_and_restore', 'Pass either a positional <candidate.kdna> or --restore <archived.kdna>, not both.');
    }
    if (!file && !['plan', 'load', 'init'].includes(command) && !draftCreate && !multiAssetRead && !restoreActivate) {
      throw badArg(null, undefined, 'missing_required_file', `Command "${command}" requires a target file path. Run \`kdna ${command} --help\`.`);
    }
    if (file && command === 'init' && options['--with-suite'] !== true) {
      throw badArg(null, file, 'unexpected_positional_argument', '`kdna init` takes no positional input file unless `--with-suite` is passed; use --output <draft.json> to save.');
    }
    if (command === 'init' && options['--with-suite'] === true) {
      if (file !== undefined && options['--output'] !== undefined) {
        throw conflict(['--output', file], 'cannot_combine_init_target_and_output', 'Pass either a positional `<dir-or-file>` or `--output <path>` with `kdna init --with-suite`, not both.');
      }
      if (file === undefined && options['--output'] === undefined) {
        throw badArg('--with-suite', undefined, 'missing_required_target', '`kdna init --with-suite` requires a target directory or .json file path (e.g. `kdna init ./my-asset --with-suite`).');
      }
    }
    if (command === 'init' && options['--bilingual'] === true && options['--with-suite'] !== true) {
      throw badArg('--bilingual', undefined, 'bilingual_requires_with_suite', 'Pass `--with-suite` together with `--bilingual` (e.g. `kdna init <dir> --with-suite --bilingual`).');
    }
    if (file && draftCreate) {
      throw conflict(['--draft', file], 'cannot_combine_draft_and_authored_file', 'Pass either `--draft <draft.json>` or a positional `<authored.json>`, not both.');
    }
    if (command === 'diff' && second === undefined) {
      throw badArg(null, undefined, 'missing_second_file', '`kdna diff` requires two asset paths: `kdna diff <left.kdna> <right.kdna>`.');
    }
  }
  const sharedPw = ['--password-fd', '--password-file', '--password-env', '--password-prompt', '--password-keychain', '--password-cmd'];
  const leftPw = ['--left-password-fd', '--left-password-file', '--left-password-env', '--left-password-prompt', '--left-password-keychain', '--left-password-cmd'];
  const rightPw = ['--right-password-fd', '--right-password-file', '--right-password-env', '--right-password-prompt', '--right-password-keychain', '--right-password-cmd'];
  const legacyAllowFlags = ['--allow-read', '--allow-create', '--allow-source'];
  const allowed = command === 'init' ? ['--output', '--mode', '--template', '--lang', '--example', '--with-suite', '--bilingual', '--format', '--no-wrap', '--json']
    : command === 'compile' ? ['--output', '--format', '--no-wrap', '--json']
    : command === 'validate-input' ? ['--format', '--no-wrap', '--json']
    : command === 'lint' ? ['--closure', '--no-closure', '--trace-check', '--catalog-preview', '--staleness', '--as-of', '--stale-after-days', '--fail-on', '--format-only', '--require-craft-clean', '--allow-read', '--format', '--no-wrap', '--json', '--slot-index', ...sharedPw]
    : command === 'create' ? ['--output', '--allow-create', '--allow-compressed-protected', '--uncompressed', '--json', '--draft', '--compression', '--format', '--no-wrap', '--no-checksums']
    : command === 'export-draft' ? ['--output', '--allow-lossy', '--allow-source', '--allow-read', '--format', '--no-wrap', '--json', '--slot-index', ...sharedPw]
    : command === 'draft-patch' ? ['--patch', '--output', '--auto-lineage', '--in-place', '--dry-run', '--allow-shrink', '--allow-drop-brake', '--max-shrink-pct', '--format', '--no-wrap', '--json']
    : command === 'triage-apply' ? ['--decisions', '--output', '--emit-patch', '--dry-run', '--allow-shrink', '--allow-drop-brake', '--format', '--no-wrap', '--json']
    : command === 'activate' ? ['--target', '--expect-a', '--archive-dir', '--restore', '--allow-same-version', '--format', '--no-wrap', '--json', '--slot-index', '--left-slot-index', '--right-slot-index', ...sharedPw, ...leftPw, ...rightPw]
    : command === 'attribution-check' ? ['--receipt', '--format', '--no-wrap', '--json']
    : command === 'proposal-check' ? ['--format', '--no-wrap', '--json']
    : command === 'proposal-pack' ? ['--from-attribution', '--receipt', '--output', '--format', '--no-wrap', '--json']
    : command === 'proposal-apply' ? [
      '--proposal', '--dry-run', '--apply', '--output', '--in-place', '--auto-lineage',
      '--allow-high-risk', '--allow-shrink', '--allow-drop-brake', '--max-shrink-pct',
      '--expected-digest', '--base-asset', '--format', '--no-wrap', '--json',
    ]
    : command === 'propose' ? [
      '--asset', '--op', '--ops-json', '--out-dir', '--output',
      '--summary', '--rationale', '--target-version', '--trace-id',
      '--id', '--judgment-id', '--section', '--focus', '--statement', '--applies-when', '--method',
      '--judgment-json', '--changes-json', '--boundary', '--append-boundary', '--append-reason',
      '--reason', '--superseded-by', '--edge-disposition', '--section-disposition', '--value-order-disposition',
      '--live-fact', '--counterexample', '--format', '--no-wrap', '--json',
    ]
    : command === 'pull' ? ['--index-url', '--allow-private-index', '--version', '--lang', '--out', '--dir', '--force', '--format', '--no-wrap', '--json']
    : command === 'hub-manifest' ? ['--owner', '--slug', '--release-url', '--lang', '--category', '--repo-url', '--license', '--author', '--tags', '--release-state', '--out', '--output', '--now', '--format', '--no-wrap', '--json']
    : command === 'test' ? ['--suite', '--allow-read', '--format', '--no-wrap', '--json', '--slot-index', ...sharedPw]
    : command === 'resolve' ? ['--layer', '--lock', '--strict', '--hard-floor', '--judgment-id', '--allow-read', '--report-only', '--format', '--no-wrap', '--json', '--slot-index', ...sharedPw]
    : command === 'git-setup' ? ['--dir', '--global', '--no-gitattributes', '--dry-run', '--format', '--no-wrap', '--json']
    : command === 'extract-trace' ? [
      '--git', '--max-commits', '--since', '--input', '--pr-comments', '--redlines',
      '--asset-id', '--title', '--language', '--lang', '--max-judgments', '--author',
      '--domain', '--version', '--summary', '--now', '--format', '--output', '--out',
      '--allow-create', '--confirm-human', '--allow-warnings', '--no-wrap', '--json',
    ]
    : command === 'protect' ? ['--output', '--format', '--no-wrap', '--json', ...sharedPw]
    : command === 'unprotect' ? ['--output', '--format', '--no-wrap', '--json', '--slot-index', ...sharedPw]
    : command === 'diff' ? ['--git-external-diff', '--structural-parity', '--audit-regression', '--fail-on-regression', '--compact', '--format', '--verbose', '--no-wrap', '--json', '--slot-index', '--left-slot-index', '--right-slot-index', ...sharedPw, ...leftPw, ...rightPw]
    : command === 'review' ? ['--stage-a', '--diff-against', '--baseline-slot-index', '--baseline-password-env', '--baseline-password-file', '--baseline-password-prompt', '--allow-read', '--format', '--output', '--json', '--slot-index', ...sharedPw]
    : command === 'source-open' ? ['--expected-a', '--output', '--allow-source', '--json', '--slot-index', ...sharedPw]
    : command === 'source-pack' ? ['--expected-a', '--edits', '--output', '--allow-source', '--json', '--slot-index', ...sharedPw]
    : command === 'convert' ? ['--expected-a', '--output', '--allow-source', '--json']
    : command === 'read' ? ['--mode', '--asset-id', '--asset-version', '--judgment-id', '--section', '--all', '--max-all-bytes', '--include-examples', '--assets', '--artifact-digest', '--budget', '--budget-strategy', '--max-inline-brake-hops', '--max-brake-hops', '--expand-target', '--batch-json', '--receipt-out', '--cache-stable', '--wire-dedup', '--allow-read', '--json', '--session', '--view', '--view-accept', '--compact', '--format', '--no-wrap', '--slot-index', ...sharedPw]
    : command === 'validate' ? ['--json', '--system', '--format', '--no-wrap', '--slot-index', ...sharedPw]
    : command === 'doctor' ? ['--json', '--format', '--no-wrap']
    : command === 'explain' ? ['--list', '--json', '--format', '--no-wrap']
    : ['--json', '--format', '--no-wrap', '--metadata', '--slot-index', ...sharedPw];
  const disallowedFlag = Object.keys(options).find(k => !allowed.includes(k) && !legacyAllowFlags.includes(k));
  if (disallowedFlag) {
    throw badArg(disallowedFlag, options[disallowedFlag] === true ? undefined : options[disallowedFlag], 'flag_not_allowed_for_command', `Allowed flags for \`kdna ${command}\`: ${allowed.join(', ')}.`);
  }
  if (gitExtDiffRequested) {
    options._gitExtDiffArgs = gitExtPositionals;
  }
  if (Array.isArray(multiAssetFiles)) {
    for (const p of multiAssetFiles) {
      if (typeof p === 'string' && p.includes('\0')) {
        throw badArg('--assets', p, 'invalid_file_path', 'File path argument must not contain null bytes.');
      }
    }
    options._assetFiles = multiAssetFiles;
  }
  const pathOptions = [
    '--output', '--target', '--restore', '--archive-dir', '--draft', '--patch', '--decisions', '--edits',
    '--from-attribution', '--out', '--dir', '--suite', '--lock', '--diff-against',
    '--receipt-out', '--batch-json', '--asset', '--ops-json', '--out-dir',
    '--password-file', '--left-password-file', '--right-password-file', '--baseline-password-file',
  ];
  for (const pathFlag of pathOptions) {
    if (options[pathFlag] !== undefined && !isValidPathString(options[pathFlag])) {
      throw badArg(pathFlag, options[pathFlag], 'invalid_file_path', `${pathFlag} must be a non-empty file path without null bytes.`);
    }
  }
  if (command !== 'explain') {
    if (file !== undefined && !isValidPathString(file)) {
      throw badArg(null, file, 'invalid_file_path', 'File path argument must be non-empty and contain no null bytes.');
    }
    if (second !== undefined && !isValidPathString(second)) {
      throw badArg(null, second, 'invalid_file_path', 'Second file path argument must be non-empty and contain no null bytes.');
    }
  }
  if ((command === 'create' || command === 'protect' || command === 'unprotect') && (!options['--output'] || !options['--output'].endsWith('.kdna'))) {
    throw badArg('--output', options['--output'], 'invalid_output_extension', `\`kdna ${command}\` requires --output <path.kdna> ending in ".kdna".`);
  }
  const countFlags = flags => flags.filter(k => options[k] !== undefined).length;
  const sharedPwCount = countFlags(sharedPw);
  const leftPwCount = countFlags(leftPw);
  const rightPwCount = countFlags(rightPw);
  const baselinePw = ['--baseline-password-env', '--baseline-password-file', '--baseline-password-prompt'];
  const baselinePwCount = countFlags(baselinePw);
  if (sharedPwCount > 1 || leftPwCount > 1 || rightPwCount > 1 || baselinePwCount > 1) {
    throw conflict(Object.keys(options).filter(k => k.includes('password')), 'multiple_password_sources', 'Provide at most one passphrase source per side.');
  }
  if (sharedPwCount > 0 && (leftPwCount > 0 || rightPwCount > 0)) {
    throw conflict(Object.keys(options).filter(k => k.includes('password')), 'mixed_shared_and_sided_password_sources', 'Use either shared --password-* OR side-specific --left-password-* / --right-password-*, not both.');
  }
  for (const [flag, sources, count] of [['--slot-index', sharedPw, sharedPwCount], ['--left-slot-index', leftPw, leftPwCount], ['--right-slot-index', rightPw, rightPwCount]]) {
    if (options[flag] === undefined) continue;
    if (!/^(?:[0-9]|1[0-5])$/.test(options[flag])) {
      throw badArg(flag, options[flag], 'invalid_slot_index', `${flag} must be an integer from 0 through 15.`);
    }
    if (count === 0) throw badArg(flag, options[flag], 'slot_requires_password_source', `${flag} requires one of ${sources.join(', ')}.`);
  }
  if (options['--baseline-slot-index'] !== undefined) {
    if (!/^(?:[0-9]|1[0-5])$/.test(options['--baseline-slot-index'])) {
      throw badArg('--baseline-slot-index', options['--baseline-slot-index'], 'invalid_slot_index', '--baseline-slot-index must be an integer from 0 through 15.');
    }
    if (baselinePwCount === 0 && sharedPwCount === 0) {
      throw badArg('--baseline-slot-index', options['--baseline-slot-index'], 'slot_requires_password_source', '--baseline-slot-index requires --baseline-password-env, --baseline-password-file, --baseline-password-prompt, or a shared --password-* source.');
    }
  }
  for (const fdKey of ['--password-fd', '--left-password-fd', '--right-password-fd']) {
    if (options[fdKey] !== undefined && !/^(?:[3-9]|[1-9][0-9]+)$/.test(options[fdKey])) {
      throw badArg(fdKey, options[fdKey], 'invalid_fd', `${fdKey} must be an integer file descriptor >= 3.`);
    }
  }
  for (const envKey of ['--password-env', '--left-password-env', '--right-password-env', '--baseline-password-env']) {
    if (options[envKey] !== undefined && options[envKey].trim() === '') {
      throw badArg(envKey, options[envKey], 'empty_env_var_name', `${envKey} must name a non-empty environment variable.`);
    }
  }
  for (const kcKey of ['--password-keychain', '--left-password-keychain', '--right-password-keychain']) {
    if (options[kcKey] !== undefined) {
      try { parseKeychainSpec(options[kcKey]); }
      catch (err) {
        throw fail('KDNA_PASSWORD_KEYCHAIN_INVALID', {
          flag: kcKey,
          reason: err?.reason || 'invalid_keychain_spec',
          hint: `Pass ${kcKey} <account> or ${kcKey} <service>:<account> without control characters or leading dashes.`,
        });
      }
    }
  }
  for (const cmdKey of ['--password-cmd', '--left-password-cmd', '--right-password-cmd']) {
    if (options[cmdKey] !== undefined) {
      try { parsePasswordCommand(options[cmdKey]); }
      catch (err) {
        throw fail('KDNA_PASSWORD_CMD_UNSAFE', {
          flag: cmdKey,
          reason: err?.reason || 'unsafe_password_command',
          hint: `${cmdKey} runs an executable directly without a shell; omit shell metacharacters (;, |, &, \`, $(, >, <, newlines, NUL) and close all quotes.`,
        });
      }
    }
  }
  if ((command === 'protect' || command === 'unprotect') && sharedPwCount === 0) throw fail('KDNA_PASSWORD_SOURCE_REQUIRED', { reason: 'missing_password_source' });
  if (command === 'inspect' && options['--metadata'] === true && sharedPwCount > 0) {
    throw conflict(['--metadata', ...sharedPw.filter(k => options[k] !== undefined)], 'metadata_conflicts_with_password', '`--metadata` reads only the unencrypted outer manifest and takes no password source.');
  }
  const allowedFormats = command === 'review'
    ? ['markdown', 'human', 'json']
    : command === 'extract-trace'
      ? ['json', 'human', 'kdna', 'agents-md', 'okf']
      : ['json', 'human'];
  if (options['--format'] !== undefined && !allowedFormats.includes(options['--format'])) {
    throw badArg('--format', options['--format'], 'invalid_format', `Allowed --format values for \`kdna ${command}\`: ${allowedFormats.join(', ')}.`);
  }
  if (options['--compact'] === true && options['--format'] === 'human') {
    throw conflict(['--compact', '--format human'], 'compact_conflicts_with_human_format', 'Use `--compact` for lean JSON output, OR `--format human` for human-readable text; do not combine both.');
  }
  if (options['--wire-dedup'] === true && options['--format'] === 'human') {
    throw conflict(['--wire-dedup', '--format human'], 'wire_dedup_conflicts_with_human_format', 'Use `--wire-dedup` for lean JSON output, OR `--format human` for human-readable text; do not combine both.');
  }
  if (command === 'review') {
    if (options['--stage-a'] === true && options['--diff-against'] !== undefined) {
      throw conflict(['--stage-a', '--diff-against'], 'conflicting_review_modes', 'Pass either `--stage-a` OR `--diff-against <baseline>`, not both.');
    }
    if (options['--diff-against'] === undefined) {
      const strayBaseline = ['--baseline-slot-index', '--baseline-password-env', '--baseline-password-file', '--baseline-password-prompt'].find(k => options[k] !== undefined);
      if (strayBaseline) {
        throw badArg(strayBaseline, options[strayBaseline], 'baseline_flag_requires_diff_against', `Pass \`--diff-against <baseline>\` when specifying ${strayBaseline}.`);
      }
    }
  }
  if (command === 'review' && options['--output'] !== undefined) {
    const outPath = options['--output'];
    const isJsonExt = outPath.endsWith('.json');
    const isTextExt = outPath.endsWith('.md') || outPath.endsWith('.txt');
    if (!isJsonExt && !isTextExt) {
      throw badArg('--output', outPath, 'invalid_output_extension', '`kdna review --output` requires a .md, .txt, or .json filename.');
    }
    if (isJsonExt && options['--format'] !== undefined && options['--format'] !== 'json') {
      throw badArg('--format', options['--format'], 'output_format_mismatch', 'Use --format json (or omit --format) when saving review output to a .json file.');
    }
    if (isTextExt && (options['--json'] === true || options['--format'] === 'json')) {
      throw badArg('--output', outPath, 'output_format_mismatch', 'Use a .json output filename when requesting JSON format.');
    }
  }
  if (options['--compact'] && options['--view'] !== undefined && options['--view'] !== 'body') {
    throw badArg('--compact', options['--view'], 'compact_requires_body_view', '`--compact` only applies to `--view body`.');
  }
  if (options['--wire-dedup'] && options['--view'] !== undefined && options['--view'] !== 'body') {
    throw badArg('--wire-dedup', options['--view'], 'wire_dedup_requires_body_view', '`--wire-dedup` only applies to `--view body`.');
  }
  if (options['--cache-stable'] && options['--view'] !== undefined && options['--view'] !== 'body') {
    throw badArg('--cache-stable', options['--view'], 'cache_stable_requires_body_view', '`--cache-stable` only applies to `--view body`.');
  }
  if (options['--receipt-out'] === '-') {
    throw badArg('--receipt-out', '-', 'invalid_receipt_out_path', '`--receipt-out` requires a local file path, not "-".');
  }
  if (options['--budget-strategy'] !== undefined && !['strict', 'degrade'].includes(options['--budget-strategy'])) {
    throw badArg('--budget-strategy', options['--budget-strategy'], 'invalid_budget_strategy', 'Allowed --budget-strategy values: strict, degrade.');
  }
  if (options['--budget-strategy'] === 'degrade' && options['--view'] !== undefined && options['--view'] !== 'body') {
    throw badArg('--budget-strategy', options['--budget-strategy'], 'budget_strategy_degrade_requires_body_view', '`--budget-strategy degrade` only applies to `--view body`.');
  }
  for (const hopFlag of ['--max-inline-brake-hops', '--max-brake-hops']) {
    if (options[hopFlag] !== undefined) {
      if (!/^[1-9][0-9]*$/.test(options[hopFlag]) || !Number.isSafeInteger(Number(options[hopFlag]))) {
        throw badArg(hopFlag, options[hopFlag], 'invalid_max_inline_brake_hops', `${hopFlag} must be a positive integer (>= 1).`);
      }
      if (options['--view'] !== undefined && options['--view'] !== 'body') {
        throw badArg(hopFlag, options[hopFlag], 'max_inline_brake_hops_requires_body_view', `\`${hopFlag}\` only applies to \`--view body\`.`);
      }
    }
  }
  if (
    options['--max-inline-brake-hops'] !== undefined
    && options['--max-brake-hops'] !== undefined
    && Number(options['--max-inline-brake-hops']) !== Number(options['--max-brake-hops'])
  ) {
    throw conflict(['--max-brake-hops', '--max-inline-brake-hops'], 'conflicting_max_brake_hops', 'Pass either --max-brake-hops or --max-inline-brake-hops, or give them the same value.');
  }
  if (command === 'activate') {
    if (!options['--target'] || !options['--target'].endsWith('.kdna')) {
      throw badArg('--target', options['--target'], options['--target'] ? 'invalid_target_extension' : 'missing_required_flag', '`kdna activate` requires `--target <live.kdna>` ending in ".kdna".');
    }
    if (options['--restore'] !== undefined && !options['--restore'].endsWith('.kdna')) {
      throw badArg('--restore', options['--restore'], 'invalid_restore_extension', '`--restore` must name an archived `.kdna` file.');
    }
    if (options['--restore'] !== undefined && options['--allow-same-version'] === true) {
      throw conflict(['--restore', '--allow-same-version'], 'restore_conflicts_with_allow_same_version', '`--restore` already permits rolling back versions; drop `--allow-same-version`.');
    }
    if (options['--expect-a'] !== undefined && !/^sha256:[0-9a-f]{64}$/.test(options['--expect-a'])) {
      throw badArg('--expect-a', options['--expect-a'], 'invalid_expect_a', '--expect-a must be a lowercase sha256:<64-hex-chars> digest.');
    }
  }
  if (command === 'proposal-pack' && (!options['--output'] || options['--output'].trim() === '')) {
    throw badArg('--output', options['--output'], 'missing_required_flag', '`kdna proposal-pack` requires `--output <proposal.json | dir>`.');
  }
  if (command === 'pull') {
    if (options['--out'] !== undefined && options['--dir'] !== undefined) {
      throw conflict(['--out', '--dir'], 'cannot_combine_out_and_dir', 'Pass either `--out <file.kdna>` or `--dir <dir>`, not both.');
    }
    if (options['--out'] !== undefined && !options['--out'].endsWith('.kdna')) {
      throw badArg('--out', options['--out'], 'invalid_output_extension', '`kdna pull --out` requires a path ending in ".kdna".');
    }
    if (options['--version'] !== undefined && !parseStrictSemver(options['--version'])) {
      throw badArg('--version', options['--version'], 'invalid_semver', '--version must be a valid SemVer string (e.g. 1.0.2).');
    }
    if (options['--lang'] !== undefined && options['--lang'].trim() === '') {
      throw badArg('--lang', options['--lang'], 'empty_lang', '--lang must be a non-empty language tag (e.g. en, zh-CN).');
    }
    if (options['--index-url'] !== undefined && !isValidPathString(options['--index-url'])) {
      throw badArg('--index-url', options['--index-url'], 'invalid_index_url', '--index-url must be a non-empty URL or file path without null bytes.');
    }
    if (options['--allow-private-index'] === true && options['--index-url'] === undefined) {
      throw badArg('--allow-private-index', undefined, 'allow_private_index_requires_index_url', 'Pass --index-url <https://...> when using --allow-private-index; default public hubs never permit private RFC-1918/ULA addresses.');
    }
  }
  if (command === 'hub-manifest') {
    if (options['--out'] !== undefined && options['--output'] !== undefined) {
      throw conflict(['--out', '--output'], 'cannot_combine_out_and_output', 'Pass either `--out <file.json>` or `--output <file.json>`, not both.');
    }
    const hubOut = options['--out'] ?? options['--output'];
    if (hubOut !== undefined && !hubOut.endsWith('.json')) {
      const flag = options['--out'] !== undefined ? '--out' : '--output';
      throw badArg(flag, hubOut, 'invalid_output_extension', `\`kdna hub-manifest ${flag}\` requires a path ending in ".json".`);
    }
    if (!options['--owner']) {
      throw badArg('--owner', undefined, 'missing_required_flag', '`kdna hub-manifest` requires `--owner <gh-owner>` (lowercase GitHub username).');
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(options['--owner'])) {
      throw badArg('--owner', options['--owner'], 'invalid_owner', '--owner must be a lowercase GitHub username matching ^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$.');
    }
    if (!options['--slug']) {
      throw badArg('--slug', undefined, 'missing_required_flag', '`kdna hub-manifest` requires `--slug <slug>` (2..64 chars kebab-case).');
    }
    if (options['--slug'].length < 2 || options['--slug'].length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(options['--slug'])) {
      throw badArg('--slug', options['--slug'], 'invalid_slug', '--slug must be 2..64 lowercase kebab-case characters matching ^[a-z0-9]+(?:-[a-z0-9]+)*$.');
    }
    if (!options['--release-url']) {
      throw badArg('--release-url', undefined, 'missing_required_flag', '`kdna hub-manifest` requires `--release-url <https-url>`.');
    }
    if (options['--category'] !== undefined && !['personal-taste', 'engineering-fde', 'curated-reference'].includes(options['--category'])) {
      throw badArg('--category', options['--category'], 'invalid_category', 'Allowed --category values: personal-taste, engineering-fde, curated-reference.');
    }
    if (options['--release-state'] !== undefined && !['live', 'staged'].includes(options['--release-state'])) {
      throw badArg('--release-state', options['--release-state'], 'invalid_release_state', 'Allowed --release-state values: live, staged.');
    }
    if (options['--lang'] !== undefined && !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(options['--lang'])) {
      throw badArg('--lang', options['--lang'], 'invalid_lang', '--lang must be a BCP-47 tag matching ^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$ (e.g. en, zh, zh-CN).');
    }
    if (
      options['--repo-url'] !== undefined
      && (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options['--repo-url'])
        || options['--repo-url'].includes('..')
        || options['--repo-url'].toLowerCase().includes('%2e'))
    ) {
      throw badArg('--repo-url', options['--repo-url'], 'invalid_repository_url', '--repo-url must be https://github.com/<owner>/<repo>.');
    }
    if (
      options['--now'] !== undefined
      && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(options['--now']) || !Number.isFinite(Date.parse(options['--now'])))
    ) {
      throw badArg('--now', options['--now'], 'invalid_now_timestamp', '--now must be a valid ISO-8601 UTC timestamp (e.g. 2026-12-20T00:00:00Z).');
    }
  }
  if (command === 'extract-trace') {
    for (const arrFlag of ['--git', '--input', '--pr-comments', '--redlines']) {
      for (const val of (options[arrFlag] ?? [])) {
        if (!isValidPathString(val)) {
          throw badArg(arrFlag, val, 'invalid_file_path', `${arrFlag} must be a non-empty path without null bytes.`);
        }
        if (arrFlag === '--git' && val === '-') {
          throw badArg(arrFlag, val, 'invalid_git_repo_path', '`--git` requires a local directory path, not `-`.');
        }
      }
    }
    const stdinCount = [
      ...(file === '-' ? ['-'] : []),
      ...(options['--input'] ?? []).filter(v => v === '-'),
      ...(options['--pr-comments'] ?? []).filter(v => v === '-'),
      ...(options['--redlines'] ?? []).filter(v => v === '-'),
    ].length;
    if (stdinCount > 1) {
      throw conflict(['-'], 'multiple_stdin_inputs', 'Standard input (`-`) may be specified at most once across trace input flags.');
    }
    if (options['--max-commits'] !== undefined) {
      const n = Number(options['--max-commits']);
      if (!/^[1-9][0-9]*$/.test(options['--max-commits']) || !Number.isSafeInteger(n) || n > 80) {
        throw badArg('--max-commits', options['--max-commits'], 'invalid_max_commits', '--max-commits must be an integer from 1 through 80.');
      }
    }
    if (options['--max-judgments'] !== undefined) {
      const n = Number(options['--max-judgments']);
      if (!/^[1-9][0-9]*$/.test(options['--max-judgments']) || !Number.isSafeInteger(n) || n > 500) {
        throw badArg('--max-judgments', options['--max-judgments'], 'invalid_max_judgments', '--max-judgments must be an integer from 1 through 500.');
      }
    }
    if (options['--since'] !== undefined && (options['--since'].trim() === '' || options['--since'].trim().startsWith('-'))) {
      throw badArg('--since', options['--since'], 'invalid_since', '--since must be a non-empty Git ref or date expression without a leading "-".');
    }
    const effOut = options['--output'] ?? options['--out'];
    const effFmt = options['--format'] ?? 'json';
    if (effFmt === 'kdna' && (!effOut || !effOut.endsWith('.kdna'))) {
      throw badArg('--output', effOut, 'invalid_output_extension', '`kdna extract-trace --format kdna` requires `--output <path.kdna>` (or `--out <path.kdna>`) ending in ".kdna".');
    }
    if (options['--version'] !== undefined && !parseStrictSemver(options['--version'])) {
      throw badArg('--version', options['--version'], 'invalid_semver', '--version must be a valid SemVer string (e.g. 0.1.0).');
    }
  }
  if (command === 'test') {
    if (!options['--suite'] || options['--suite'].trim() === '') {
      throw badArg('--suite', options['--suite'], 'missing_required_flag', '`kdna test` requires `--suite <suite.json>`.');
    }
  }
  if (command === 'create') {
    if (options['--compression'] !== undefined && !['none', 'rfc0024-tier0', 'rfc0024-tier1'].includes(options['--compression'])) {
      throw badArg('--compression', options['--compression'], 'invalid_compression', 'Allowed --compression values: none, rfc0024-tier0, rfc0024-tier1.');
    }
    if (options['--uncompressed'] === true && options['--compression'] !== undefined && options['--compression'] !== 'none') {
      throw conflict(['--uncompressed', '--compression'], 'uncompressed_conflicts_with_compression', 'Pass either `--uncompressed` (equivalent to `--compression none`) or `--compression <mode>`, not both.');
    }
  }
  if (command === 'resolve') {
    const { parseLayerSpec } = getResolve();
    const seenRoles = new Set();
    const parsedLayers = [];
    for (const rawSpec of options['--layer'] ?? []) {
      const parsedLayer = parseLayerSpec(rawSpec);
      if (!parsedLayer.ok) {
        throw badArg('--layer', rawSpec, parsedLayer.reason, parsedLayer.hint);
      }
      if (seenRoles.has(parsedLayer.role)) {
        throw badArg('--layer', rawSpec, 'duplicate_layer_role', `Layer role "${parsedLayer.role}" was supplied more than once; each --layer must have a distinct role.`);
      }
      seenRoles.add(parsedLayer.role);
      parsedLayers.push(parsedLayer);
    }
    options._parsedLayers = parsedLayers;
    const hardFloors = [];
    const seenFloors = new Set();
    const usingLock = options['--lock'] !== undefined;
    for (const rawFloor of options['--hard-floor'] ?? []) {
      const roles = String(rawFloor).split(',').map(s => s.trim()).filter(Boolean);
      if (roles.length === 0) {
        throw badArg('--hard-floor', rawFloor, 'empty_hard_floor_role', '--hard-floor requires a non-empty layer role name.');
      }
      for (const r of roles) {
        if (!usingLock && !seenRoles.has(r)) {
          throw badArg('--hard-floor', r, 'unknown_hard_floor_role', `--hard-floor role "${r}" does not match any declared --layer role (${[...seenRoles].join(', ')}).`);
        }
        if (!seenFloors.has(r)) {
          seenFloors.add(r);
          hardFloors.push(r);
        }
      }
    }
    options._hardFloors = hardFloors;
  }
  if (command === 'read' && !options['--session']) {
    if (options['--mode'] !== undefined && !READ_MODES.includes(options['--mode'])) {
      throw badArg(
        '--mode',
        options['--mode'],
        'invalid_read_mode',
        `Allowed --mode values for \`kdna read\`: ${READ_MODES.join(', ')}. Use --all for a single-step full read (<= ${READ_ALL_MAX_JUDGMENTS} judgments).`,
      );
    }
    if (options['--max-all-bytes'] !== undefined) {
      if (options['--all'] !== true) {
        throw badArg('--max-all-bytes', options['--max-all-bytes'], 'max_all_bytes_requires_all', 'Pass --all when specifying --max-all-bytes <bytes>.');
      }
      if (!/^[1-9][0-9]*$/.test(options['--max-all-bytes']) || !Number.isSafeInteger(Number(options['--max-all-bytes']))) {
        throw badArg('--max-all-bytes', options['--max-all-bytes'], 'invalid_max_all_bytes', '--max-all-bytes must be a positive integer byte count (>= 1).');
      }
    }
    if (options['--all'] === true) {
      if (options['--judgment-id'] !== undefined) {
        throw badArg('--all', undefined, 'all_conflicts_with_judgment_id', `Use either \`--all\` (all judgments, <= ${READ_ALL_MAX_JUDGMENTS}) or \`--judgment-id <id[,id...]>\`, not both.`);
      }
      if (options['--section'] !== undefined) {
        throw badArg('--all', undefined, 'all_conflicts_with_section', 'Use either `--all` or `--section <id>`, not both.');
      }
      if (options['--expand-target'] !== undefined) {
        throw badArg('--all', undefined, 'all_conflicts_with_expand_target', 'Use either `--all` or `--expand-target <kind>:<id>`, not both.');
      }
      if (options['--mode'] !== undefined && options['--mode'] !== 'exact_selection') {
        throw badArg('--all', options['--mode'], 'all_conflicts_with_mode', 'Omit --mode (or pass --mode exact_selection) when using --all.');
      }
      if (Array.isArray(options._assetFiles) && options['--artifact-digest'] === undefined && options['--asset-id'] === undefined) {
        throw badArg('--all', undefined, 'all_requires_artifact_digest_with_assets', 'Pass --artifact-digest <sha256:...> to target one asset in --assets, or run `kdna read <file.kdna> --all`.');
      }
    }
  }
  if (options['--expand-target'] !== undefined) {
    if (!parseExpandTargetSpec(options['--expand-target'])) {
      throw badArg('--expand-target', options['--expand-target'], 'invalid_expand_target', 'Pass `--expand-target <kind>:<id>` (e.g. `example:example:j:01` or `revision:rev-1`).');
    }
    if (options['--judgment-id'] !== undefined || options['--section'] !== undefined) {
      throw conflict(['--expand-target', options['--judgment-id'] !== undefined ? '--judgment-id' : '--section'], 'cannot_combine_expand_target_and_selection', 'Use either --expand-target or --judgment-id / --section, not both.');
    }
    if (Array.isArray(options._assetFiles) && options['--artifact-digest'] === undefined && options['--asset-id'] === undefined) {
      throw conflict(['--expand-target', '--assets'], 'cannot_combine_expand_target_and_assets', 'Pass --artifact-digest <sha256:...> to target one asset in --assets, or use --session with --assets.');
    }
    if (options['--mode'] !== undefined && options['--mode'] !== 'expand') {
      throw conflict(['--expand-target', `--mode ${options['--mode']}`], 'expand_target_conflicts_with_mode', 'Omit --mode (or pass --mode expand) when using --expand-target.');
    }
  }
  if (options['--artifact-digest'] !== undefined && !/^sha256:[0-9a-f]{64}$/.test(options['--artifact-digest'])) {
    throw badArg('--artifact-digest', options['--artifact-digest'], 'invalid_artifact_digest', '--artifact-digest must be a lowercase sha256:<64-hex-chars> digest.');
  }
  if (((command === 'init' && options['--with-suite'] !== true) || command === 'compile' || command === 'source-open') && options['--output'] !== undefined && !options['--output'].endsWith('.json')) {
    throw badArg('--output', options['--output'], 'invalid_output_extension', `\`kdna ${command} --output\` requires a path ending in ".json".`);
  }
  if (command === 'export-draft' && (!options['--output'] || !options['--output'].endsWith('.json'))) {
    throw badArg('--output', options['--output'], 'invalid_output_extension', '`kdna export-draft` requires --output <path.json> ending in ".json".');
  }
  if (command === 'draft-patch') {
    if (options['--in-place'] === true && options['--output'] !== undefined) {
      throw conflict(['--in-place', '--output'], 'cannot_combine_in_place_and_output', 'Pass either `--in-place` or `--output <next.json>`, not both.');
    }
    const isDryRun = options['--dry-run'] === true;
    if (!isDryRun) {
      if (options['--in-place'] !== true) {
        if (!options['--output'] || !options['--output'].endsWith('.json')) {
          throw badArg('--output', options['--output'], 'invalid_output_extension', '`kdna draft-patch` requires `--output <path.json>` (ending in ".json"), `--in-place`, or `--dry-run`.');
        }
      } else if (!file || !file.endsWith('.json')) {
        throw badArg(null, file, 'invalid_output_extension', '`kdna draft-patch --in-place` requires a target draft path ending in ".json".');
      }
    } else {
      if (options['--output'] !== undefined && !options['--output'].endsWith('.json')) {
        throw badArg('--output', options['--output'], 'invalid_output_extension', '`kdna draft-patch --output` requires a path ending in ".json".');
      }
      if (options['--in-place'] === true && (!file || !file.endsWith('.json'))) {
        throw badArg(null, file, 'invalid_output_extension', '`kdna draft-patch --in-place` requires a target draft path ending in ".json".');
      }
    }
    if (!options['--patch'] || !options['--patch'].endsWith('.json')) {
      throw badArg('--patch', options['--patch'], options['--patch'] ? 'invalid_patch_extension' : 'missing_required_flag', '`kdna draft-patch` requires `--patch <patch.json>` ending in ".json".');
    }
    if (options['--max-shrink-pct'] !== undefined) {
      const rawPct = String(options['--max-shrink-pct']).trim();
      const numPct = Number(rawPct);
      if (rawPct === '' || !Number.isFinite(numPct) || numPct < 0 || numPct > 100) {
        throw badArg('--max-shrink-pct', options['--max-shrink-pct'], 'invalid_max_shrink_pct', '--max-shrink-pct must be a finite number from 0 through 100.');
      }
    }
  }
  if (command === 'proposal-apply') {
    if (!options['--proposal'] || !options['--proposal'].endsWith('.json')) {
      throw badArg('--proposal', options['--proposal'], options['--proposal'] ? 'invalid_proposal_extension' : 'missing_required_flag', '`kdna proposal-apply` requires `--proposal <file.proposal.json>` ending in ".json".');
    }
    if (options['--apply'] === true && options['--dry-run'] === true) {
      throw conflict(['--apply', '--dry-run'], 'cannot_combine_apply_and_dry_run', 'Pass either `--apply` (write changes) or `--dry-run` (default read-only preview), not both.');
    }
    if (options['--in-place'] === true && options['--output'] !== undefined) {
      throw conflict(['--in-place', '--output'], 'cannot_combine_in_place_and_output', 'Pass either `--in-place` or `--output <next.draft.json>`, not both.');
    }
    if (options['--apply'] === true) {
      if (options['--in-place'] !== true) {
        if (!options['--output'] || !options['--output'].endsWith('.json')) {
          throw badArg('--output', options['--output'], 'invalid_output_extension', '`kdna proposal-apply --apply` requires `--output <next.draft.json>` (ending in ".json") or `--in-place`.');
        }
      } else if (!file || !file.endsWith('.json')) {
        throw badArg(null, file, 'invalid_output_extension', '`kdna proposal-apply --apply --in-place` requires a target draft path ending in ".json".');
      }
    } else if (options['--output'] !== undefined || options['--in-place'] === true) {
      const targetFlag = options['--in-place'] === true ? '--in-place' : '--output';
      throw badArg(targetFlag, options['--output'], 'write_target_requires_apply', '`kdna proposal-apply` defaults to read-only --dry-run; pass `--apply` alongside `--output` or `--in-place` to write to disk.');
    }
    if (options['--expected-digest'] !== undefined && !/^sha256:[0-9a-f]{64}$/.test(options['--expected-digest'])) {
      throw badArg('--expected-digest', options['--expected-digest'], 'invalid_expected_digest', '--expected-digest must be a lowercase sha256:<64-hex-chars> digest.');
    }
    if (options['--max-shrink-pct'] !== undefined) {
      const rawPct = String(options['--max-shrink-pct']).trim();
      const numPct = Number(rawPct);
      if (rawPct === '' || !Number.isFinite(numPct) || numPct < 0 || numPct > 100) {
        throw badArg('--max-shrink-pct', options['--max-shrink-pct'], 'invalid_max_shrink_pct', '--max-shrink-pct must be a finite number from 0 through 100.');
      }
    }
  }
  if (command === 'triage-apply') {
    if (!options['--decisions']) {
      throw badArg('--decisions', undefined, 'missing_required_flag', '`kdna triage-apply` requires `--decisions <triage.json>`.');
    }
    if (options['--output'] !== undefined && !options['--output'].endsWith('.json')) {
      throw badArg('--output', options['--output'], 'invalid_output_extension', '`kdna triage-apply --output` requires a path ending in ".json".');
    }
    if (options['--emit-patch'] !== true && options['--dry-run'] !== true && !options['--output']) {
      throw badArg('--output', undefined, 'missing_required_flag', '`kdna triage-apply` requires `--output <out.json>` (or pass `--emit-patch` / `--dry-run`).');
    }
  }
  if (command === 'diff') {
    if (options['--structural-parity'] === true && options['--git-external-diff'] === true) {
      throw conflict(['--structural-parity', '--git-external-diff'], 'cannot_combine_structural_parity_and_git_external_diff', 'Pass either `--structural-parity` or `--git-external-diff`, not both.');
    }
    if (options['--audit-regression'] === true && options['--structural-parity'] === true) {
      throw conflict(['--audit-regression', '--structural-parity'], 'audit_regression_conflicts_with_structural_parity', 'Pass either `--audit-regression` or `--structural-parity`, not both.');
    }
    if (options['--audit-regression'] === true && options['--compact'] === true) {
      throw conflict(['--audit-regression', '--compact'], 'audit_regression_conflicts_with_compact', 'Pass either `--audit-regression` or `--compact`, not both.');
    }
    if (options['--audit-regression'] === true && options['--git-external-diff'] === true) {
      throw conflict(['--audit-regression', '--git-external-diff'], 'audit_regression_conflicts_with_git_external_diff', 'Pass either `--audit-regression` or `--git-external-diff`, not both.');
    }
    if (options['--fail-on-regression'] === true && options['--audit-regression'] !== true) {
      throw badArg('--fail-on-regression', undefined, 'fail_on_regression_requires_audit_regression', 'Pass `--audit-regression` together with `--fail-on-regression`.');
    }
    if (options['--compact'] === true && options['--verbose'] === true) {
      throw conflict(['--compact', '--verbose'], 'compact_conflicts_with_verbose', 'Use `--compact` for lean semantic JSON output, OR `--verbose` for full verbose output; do not combine both.');
    }
    if (options['--compact'] === true && options['--git-external-diff'] === true) {
      throw conflict(['--compact', '--git-external-diff'], 'compact_conflicts_with_git_external_diff', '`--compact` only applies to JSON `kdna diff`, not `--git-external-diff`.');
    }
    if (options['--compact'] === true && options['--structural-parity'] === true) {
      throw conflict(['--compact', '--structural-parity'], 'compact_conflicts_with_structural_parity', 'Pass either `--compact` or `--structural-parity`, not both.');
    }
  }
  if (command === 'lint') {
    if (options['--closure'] && options['--no-closure']) {
      throw conflict(['--closure', '--no-closure'], 'conflicting_closure_flags', 'Pass either --closure or --no-closure, not both.');
    }
    if (options['--fail-on'] !== undefined && !['error', 'system', 'advisory'].includes(options['--fail-on'])) {
      throw badArg('--fail-on', options['--fail-on'], 'invalid_fail_on', 'Allowed --fail-on values: error, system, advisory.');
    }
    if (options['--format-only'] === true && options['--require-craft-clean'] === true) {
      throw fail('KDNA_LINT_FORMAT_ONLY_NOT_CRAFT_CLEAN', {
        flags: ['--format-only', '--require-craft-clean'],
        reason: 'format_only_skips_craft_checked',
        hint: '`--format-only` skips CRAFT_CHECKED; omit `--format-only` to require craft-clean verification.',
      });
    }
    if (options['--format-only'] === true && options['--fail-on'] === 'advisory') {
      throw fail('KDNA_LINT_FORMAT_ONLY_NOT_CRAFT_CLEAN', {
        flags: ['--format-only', '--fail-on advisory'],
        reason: 'format_only_skips_craft_checked',
        hint: '`--format-only` skips CRAFT_CHECKED; omit `--format-only` when gating on craft/advisory quality.',
      });
    }
    if ((options['--as-of'] !== undefined || options['--stale-after-days'] !== undefined) && options['--staleness'] !== true) {
      const f = options['--as-of'] !== undefined ? '--as-of' : '--stale-after-days';
      throw badArg(f, options[f], 'staleness_flag_requires_staleness', `Pass --staleness when specifying ${f}.`);
    }
    if (options['--as-of'] !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(options['--as-of']) || !Number.isFinite(Date.parse(`${options['--as-of']}T00:00:00Z`)))) {
      throw badArg('--as-of', options['--as-of'], 'invalid_as_of_date', '--as-of must be a valid YYYY-MM-DD UTC date.');
    }
    if (options['--stale-after-days'] !== undefined && (!/^(0|[1-9][0-9]*)$/.test(options['--stale-after-days']) || !Number.isSafeInteger(Number(options['--stale-after-days'])))) {
      throw badArg('--stale-after-days', options['--stale-after-days'], 'invalid_stale_after_days', '--stale-after-days must be a non-negative integer.');
    }
  }
  if ((command.startsWith('source-') || command === 'convert') && !/^sha256:[0-9a-f]{64}$/.test(options['--expected-a'] || '')) {
    throw badArg('--expected-a', options['--expected-a'], 'invalid_expected_a', '--expected-a must be a lowercase sha256:<64-hex-chars> digest.');
  }
  if (command === 'source-pack' && !options['--edits']) {
    throw badArg('--edits', undefined, 'missing_required_flag', '`kdna source-pack` requires `--edits <edits.json>`.');
  }
  if ((command === 'source-pack' || command === 'convert') && (!options['--output'] || !options['--output'].endsWith('.kdna'))) {
    throw badArg('--output', options['--output'], 'invalid_output_extension', `\`kdna ${command}\` requires --output <path.kdna> ending in ".kdna".`);
  }
  if (command === 'read' && options['--section'] !== undefined) {
    if (options['--section'].trim() === '') {
      throw badArg('--section', options['--section'], 'empty_section_id', '--section must be a non-empty section id, number, or title.');
    }
    if (options['--judgment-id'] !== undefined) {
      throw conflict(['--section', '--judgment-id'], 'cannot_combine_section_and_judgment_id', 'Select either by --section or by --judgment-id, not both.');
    }
    if (Array.isArray(options._assetFiles) && options['--artifact-digest'] === undefined && options['--asset-id'] === undefined) {
      throw conflict(['--section', '--assets'], 'cannot_combine_section_and_assets', 'Pass --asset-id <id> or --artifact-digest <sha256:...> to target one asset in --assets, or use --batch-json / --session with --assets.');
    }
    if (options['--mode'] !== undefined && options['--mode'] !== 'exact_selection') {
      throw conflict(['--section', `--mode ${options['--mode']}`], 'section_requires_exact_selection', 'Omit --mode or pass --mode exact_selection when using --section.');
    }
  }
  if (command === 'read' && options['--batch-json'] !== undefined) {
    if (options['--session'] === true) {
      throw conflict(['--batch-json', '--session'], 'cannot_combine_batch_json_and_session', 'Use either `--batch-json <file|->` or `--session`, not both.');
    }
    if (options['--batch-json'] === '-' && options['--password-prompt'] === true) {
      throw conflict(['--batch-json', '--password-prompt'], 'batch_json_stdin_conflicts_with_password_prompt', 'Use a file path for `--batch-json <file>` or pass a non-interactive `--password-*` source.');
    }
    if (options['--view'] !== undefined && options['--view'] !== 'body') {
      throw badArg('--batch-json', options['--view'], 'batch_json_requires_body_view', '`--batch-json` only applies to `--view body`.');
    }
    if (options['--mode'] !== undefined && options['--mode'] !== 'exact_selection') {
      throw conflict(['--batch-json', `--mode ${options['--mode']}`], 'batch_json_requires_exact_selection', 'Omit --mode or pass --mode exact_selection when using --batch-json.');
    }
    const badBatchSel = ['--judgment-id', '--section', '--all', '--expand-target'].find(k => options[k] !== undefined);
    if (badBatchSel) {
      throw conflict(['--batch-json', badBatchSel], 'cannot_combine_batch_json_and_selection', 'Put per-asset `judgment_ids` or `section` inside the `--batch-json` payload instead of passing CLI selection flags.');
    }
  }
  // A session carries one ReadRequest per line, so a CLI-level request option may
  // not accompany it. --view names the output surface, not the request, so it may.
  // --password-prompt is refused with --session because --session owns stdin.
  if (options['--session']) {
    if (options['--password-prompt'] === true) {
      throw conflict(['--session', '--password-prompt'], 'session_owns_stdin', 'Use --password-env, --password-keychain, --password-cmd, --password-file, or --password-fd with --session.');
    }
    if (options['--all'] === true) {
      throw badArg('--all', undefined, 'flag_not_allowed_with_session', '--all cannot be combined with --session; send per-request fields on stdin instead.');
    }
    if (options['--include-examples'] === true) {
      throw badArg('--include-examples', undefined, 'flag_not_allowed_with_session', '--include-examples cannot be combined with --session; pass `"include_examples": true` in per-request JSON or use one-shot `--mode exact_selection --include-examples`.');
    }
    const disallowedInSession = Object.keys(options).find(k => !['--view', '--view-accept', '--format', '--assets', '--budget-strategy', '--max-inline-brake-hops', '--max-brake-hops', '--receipt-out', '--password-fd', '--password-file', '--password-env', '--password-keychain', '--password-cmd', '--slot-index'].includes(k) && valued.has(k));
    if (disallowedInSession) {
      throw badArg(disallowedInSession, options[disallowedInSession], 'flag_not_allowed_with_session', `${disallowedInSession} cannot be combined with --session; send per-request fields on stdin instead.`);
    }
  } else if (command === 'read') {
    if (options['--budget'] !== undefined) {
      if (!/^(0|[1-9][0-9]*)$/.test(options['--budget']) || !Number.isSafeInteger(Number(options['--budget']))) {
        throw badArg('--budget', options['--budget'], 'invalid_budget', '--budget must be a non-negative integer byte count.');
      }
    }
    const hasExpandTarget = options['--expand-target'] !== undefined;
    const hasSection = options['--section'] !== undefined;
    const hasAll = options['--all'] === true;
    const hasBatchJson = options['--batch-json'] !== undefined;
    const effectiveMode = options['--mode'] ?? (hasExpandTarget ? 'expand' : ((hasSection || hasAll || hasBatchJson) ? 'exact_selection' : 'catalog'));
    if (options['--include-examples'] === true) {
      if (effectiveMode !== 'exact_selection') {
        throw badArg('--include-examples', options['--mode'] ?? effectiveMode, 'include_examples_requires_exact_selection', '`--include-examples` is only allowed with `--mode exact_selection` (or `--section` / `--all` / `--batch-json`).');
      }
      if (options['--view'] !== undefined && options['--view'] !== 'body') {
        throw badArg('--include-examples', options['--view'], 'include_examples_requires_body_view', '`--include-examples` only applies to `--view body`.');
      }
    }
    if (['whole_asset', 'catalog', 'overview'].includes(effectiveMode)) {
      const badSelFlag = ['--asset-id', '--asset-version', '--judgment-id'].find(k => options[k] !== undefined);
      if (badSelFlag) {
        throw badArg(badSelFlag, options[badSelFlag], 'selection_flag_not_allowed_for_mode', `${badSelFlag} only applies to --mode exact_selection.`);
      }
    }
    if (effectiveMode === 'exact_selection' && !hasBatchJson) {
      if (options['--judgment-id'] === undefined && !hasSection && !hasAll) {
        throw badArg(
          '--judgment-id',
          undefined,
          'exact_selection_requires_judgment_id',
          `--mode exact_selection requires --judgment-id <id[,id...]>, --section <id>, or --all (<= ${READ_ALL_MAX_JUDGMENTS} judgments). Valid --mode values: ${READ_MODES.join(', ')}.`,
        );
      }
      if (options['--judgment-id'] !== undefined) {
        const jids = options['--judgment-id'].split(',');
        if (jids.some(id => id === '')) {
          throw badArg('--judgment-id', options['--judgment-id'], 'empty_judgment_id', 'Provide one or more non-empty judgment IDs from `kdna read <file> --mode catalog`.');
        }
        if (new Set(jids).size !== jids.length) {
          throw badArg('--judgment-id', options['--judgment-id'], 'duplicate_judgment_id', 'List each judgment ID at most once.');
        }
      }
    }
    if (effectiveMode === 'expand' && !hasExpandTarget) {
      throw badArg(
        '--mode',
        'expand',
        'expand_requires_target_or_session',
        `--mode expand requires --expand-target <kind>:<id> for one-shot reads, or --session for handle-based expansion. Valid --mode values: ${READ_MODES.join(', ')}.`,
      );
    }
  }
  return { command, file, second, options };
}

async function* requestLines(input) {
  let pending = Buffer.alloc(0);
  for await (const part of input) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    let start = 0;
    for (let end = 0; end <= chunk.length; end++) {
      if (end !== chunk.length && chunk[end] !== 10) continue;
      if (pending.length + end - start > 1048576) throw new Error('KDNA_SESSION_INPUT_TOO_LARGE');
      pending = Buffer.concat([pending, chunk.subarray(start, end)]);
      if (end < chunk.length) { yield pending; pending = Buffer.alloc(0); }
      start = end + 1;
    }
  }
  if (pending.length) yield pending;
}

function sessionInput(input) {
  let iterator, closing;
  let stopped = false, finished = false, canceled = false;
  const done = () => ({ done: true });
  const close = () => {
    if (!iterator || finished) return Promise.resolve(done());
    stopped = true;
    if (!closing) {
      closing = Promise.resolve().then(() => typeof iterator.return === 'function' ? iterator.return() : done());
      // A failed run may finish first; retain observation of late cleanup rejection.
      closing.catch(() => undefined);
    }
    return closing;
  };
  return {
    cancel() {
      if (canceled) return;
      canceled = true;
      stopped = true;
      // Node input can be destroyed; arbitrary external iterator work cannot.
      Promise.resolve().then(() => {
        if (iterator && input instanceof Readable) input.destroy();
      }).catch(() => undefined);
      close();
    },
    iterable: {
      [Symbol.asyncIterator]() {
        iterator = input[Symbol.asyncIterator]();
        if (stopped) close();
        return {
          async next() {
            if (stopped) return done();
            const item = await iterator.next();
            if (stopped) return done();
            if (item.done) finished = true;
            return item;
          },
          return: close,
        };
      },
    },
  };
}

function outputWriter(stdout) {
  const stream = stdout instanceof Writable;
  const pending = new Set();
  let failure, failed = false, cancelInput = () => {}, rejectStopped;
  const stopped = new Promise((resolve, reject) => { rejectStopped = reject; });
  stopped.catch(() => undefined);
  const fail = error => {
    if (failed) return;
    failed = true;
    failure = error;
    for (const reject of pending) reject(failure);
    pending.clear();
    rejectStopped(failure);
    cancelInput();
  };
  const closed = () => fail(new Error('KDNA_CLI_OUTPUT_CLOSED'));
  if (stream) {
    stdout.on('error', fail); stdout.on('close', closed);
    if (stdout.destroyed || stdout.writableEnded) fail(stdout.errored || new Error('KDNA_CLI_OUTPUT_CLOSED'));
  }
  return {
    onFailure(cancel) { cancelInput = cancel; if (failed) cancelInput(); },
    check() { if (failed) throw failure; },
    settle(operation) {
      // The entire operation, including already-pending cleanup, stays observed.
      return Promise.race([operation, stopped]);
    },
    async write(text) {
      if (failed) throw failure;
      if (!stream) {
        try {
          if (stdout.write(text) === false) throw new Error('KDNA_CLI_OUTPUT_UNAVAILABLE');
        } catch (error) { fail(error); throw error; }
        return;
      }
      if (stdout.destroyed || stdout.writableEnded) {
        const error = stdout.errored || new Error('KDNA_CLI_OUTPUT_CLOSED');
        fail(error); throw error;
      }
      await new Promise((resolve, reject) => {
        pending.add(reject);
        try {
          stdout.write(text, error => {
            pending.delete(reject);
            if (error) fail(error);
            if (failed) reject(failure); else resolve();
          });
        } catch (error) { pending.delete(reject); fail(error); reject(error); }
      });
    },
    async release() {
      // Node may emit its write error after invoking the write callback.
      if (stream) {
        await new Promise(resolve => setImmediate(resolve));
        stdout.removeListener('error', fail);
        stdout.removeListener('close', closed);
      }
    },
  };
}

async function run(argv, stdout = process.stdout, stdin = process.stdin, { now = () => Date.now(), isTTY } = {}) {
  const stdoutIsTTY = typeof isTTY === 'boolean' ? isTTY : stdout?.isTTY === true;
  const output = outputWriter(stdout);
  const input = sessionInput(stdin);
  output.onFailure(input.cancel);
  let code, failure, rejected = false;
  try { code = await output.settle(runWithOutput(argv, text => output.write(text), input.iterable, () => output.check(), now, stdin, stdoutIsTTY)); }
  catch (error) { rejected = true; failure = error; input.cancel(); }
  finally { await output.release(); }
  output.check();
  if (rejected) throw failure;
  return code;
}

async function runWithOutput(argv, write, stdin, assertActive, now = () => Date.now(), rawStdin = process.stdin, stdoutIsTTY = false) {
  // Whatever a run unlocked or read for a password is released when it ends.
  const cleanups = [];
  try { return await runCommand(argv, write, stdin, assertActive, now, cleanups, rawStdin, stdoutIsTTY); }
  finally { for (const cleanup of cleanups) { try { cleanup(); } catch { /* already released */ } } }
}

function reconcileConclusionResults(sourcePayload, editedPayload) {
  const beforeById = new Map((sourcePayload?.judgments ?? []).filter(j => typeof j?.id === 'string').map(j => [j.id, j]));
  const judgments = Array.isArray(editedPayload?.judgments) ? editedPayload.judgments : [];
  const synced = [];
  for (let i = 0; i < judgments.length; i++) {
    const j = judgments[i];
    const form = typeof j?.form === 'string' ? j.form : j?.form?.term;
    if (form !== 'conclusion') continue;
    if (typeof j?.core_expression?.statement !== 'string') continue;
    if (j?.result?.value?.kind !== 'text' || typeof j.result.value.value !== 'string') continue;
    const orig = beforeById.get(j.id);
    const origForm = typeof orig?.form === 'string' ? orig.form : orig?.form?.term;
    if (!orig || origForm !== 'conclusion' || orig?.result?.value?.kind !== 'text') continue;
    if (orig?.core_expression?.statement === orig?.result?.value?.value
      && j.core_expression.statement !== orig.core_expression.statement
      && j.result.value.value === orig.result.value.value) {
      j.result.value.value = j.core_expression.statement;
      synced.push({
        judgment_id: j.id,
        field: `/payload/judgments/${i}/result/value/value`,
        synced_from: `/payload/judgments/${i}/core_expression/statement`,
      });
    }
  }
  return synced;
}

// Derives a fresh checksums.json for freshly packed public bytes with Core's own
// producer, then re-admits the result as a whole public asset before anything is
// saved. Core's producer reads from a path, so the packed bytes pass through a
// private temporary directory that is always removed.
async function refreshContainerChecksums(packedBytes, assertActive, { compression = 'none', allowCompressedProtected = false } = {}) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { admitSectionRequest, createSectionReadAuthority, createSectionChecksumsNode } = getSectionsNode();
  const { createNativeSectionByteReadAuthority, admitSectionBytesNode } = getSectionsBytesNode();
  const packed_A = 'sha256:' + createHash('sha256').update(packedBytes).digest('hex');
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-source-pack-'));
    const target = path.join(dir, 'packed.kdna');
    fs.writeFileSync(target, packedBytes, { mode: 0o600 });
    assertActive();
    const produceRequest = admitSectionRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: 100000000, mode: 'whole_asset', selection: null, handle: null });
    const authority = createSectionReadAuthority(() => { assertActive(); return true; });
    const produced = compression && compression !== 'none'
      ? await createSectionChecksumsNode(target, produceRequest, authority, { compression })
      : await createSectionChecksumsNode(target, produceRequest, authority);
    assertActive();
    if (produced.status !== 'produced' || !produced.bytes) return { status: 'failed', stage: 'checksums_produce', core: { status: produced.status, reason: produced.reason ?? null, diagnostic: produced.diagnostic ?? null }, packed_A };
    let bytes = new Uint8Array(produced.bytes);
    let recompressed = false;
    if ((compression === 'rfc0024-tier0' || compression === 'rfc0024-tier1') && !verifyRfc0024Container(bytes, compression).ok) {
      const candidate = recompressTier0Entries(bytes, { allowProtected: allowCompressedProtected });
      if (candidate) {
        bytes = candidate;
        recompressed = true;
      }
    }
    const checkRequest = admitSectionRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: 100000000, mode: 'whole_asset', selection: null, handle: null });
    const checked = await admitSectionBytesNode(bytes, checkRequest, createNativeSectionByteReadAuthority(() => { assertActive(); return true; }));
    assertActive();
    if (checked.status !== 'accepted') return { status: 'failed', stage: 'checksums_self_check', core: { status: checked.status, reason: checked.reason ?? null, diagnostic: checked.diagnostic ?? null }, packed_A };
    if (!containerHasEntry(bytes, CHECKSUMS_ENTRY)) return { status: 'failed', stage: 'checksums_missing', packed_A };
    const refreshed_A = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const outDigests = produced.evidence?.output ?? {};
    return {
      status: 'produced',
      bytes,
      packed_A,
      output_digests: {
        A: recompressed ? refreshed_A : (outDigests.A ?? refreshed_A),
        ...(outDigests.C ? { C: outDigests.C } : {}),
        ...(outDigests.E ? { E: outDigests.E } : {}),
      },
    };
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
}

function sourcePackGuidance(edits, rejected) {
  const guidance = [...(authoringGuidance(edits, rejected) ?? [])];
  const versionProblems = checkVersionPairAlignment(edits?.manifest, edits?.payload);
  if (versionProblems.length) {
    guidance.push({
      field: '/manifest/version',
      reason: 'version_fields_misaligned',
      version_fields: {
        '/manifest/version': edits?.manifest?.version ?? null,
        '/payload/asset/asset_version': edits?.payload?.asset?.asset_version ?? null,
        '/manifest/judgment_version': edits?.manifest?.judgment_version ?? null,
        '/payload/asset/judgment_version': edits?.payload?.asset?.judgment_version ?? null,
      },
      hint: 'Keep /manifest/version equal to /payload/asset/asset_version, and keep /manifest/judgment_version equal to /payload/asset/judgment_version.',
    });
  }
  return guidance.length ? guidance : null;
}

function collectDoctorReport() {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const pkg = require('../package.json');
  const nodeVersion = process.version;
  const nodeMajor = Number((/^v(\d+)/.exec(nodeVersion) || [])[1] || 0);
  const nodeOk = nodeMajor >= 22;

  const inspectPackage = (name, expectedVersion) => {
    try {
      const p = require(`${name}/package.json`);
      const version = p.version ?? null;
      return {
        name,
        version,
        expected_version: expectedVersion ?? null,
        ok: expectedVersion ? version === expectedVersion : Boolean(version),
      };
    } catch {
      return { name, version: null, expected_version: expectedVersion ?? null, ok: false };
    }
  };

  const corePkg = inspectPackage('@aikdna/kdna-core', binding.accepted_core?.version);
  const readPkg = inspectPackage('@aikdna/kdna-read', binding.accepted_read?.version);
  const modelView = loadModelView();
  const modelViewContract = modelView?.MODEL_VIEW_CONTRACT ?? null;
  const modelViewOk = modelViewContract === REQUIRED_MODEL_VIEW;

  // Read-only local skill drift check (never emits absolute host paths).
  const skillWarnings = [];
  let skillsStatus = 'not_installed';
  const skillRoot = process.env.KDNA_SKILLS_DIR || path.join(os.homedir(), '.agents', 'skills');
  const loaderDir = path.join(skillRoot, 'kdna-loader');
  const creatorDir = path.join(skillRoot, 'kdna-creator');
  const legacyOrphans = [
    ['kdna-loader', 'scripts/verify-cli-installation.mjs'],
    ['kdna-loader', 'references/current-cli-binding.json'],
    ['kdna-creator', 'scripts/verify-studio-installation.mjs'],
    ['kdna-creator', 'references/current-studio-binding.json'],
  ];
  if (fs.existsSync(loaderDir) || fs.existsSync(creatorDir)) {
    skillsStatus = 'ok';
    for (const [skill, rel] of legacyOrphans) {
      if (fs.existsSync(path.join(skillRoot, skill, rel))) {
        skillsStatus = 'drift_detected';
        skillWarnings.push(`Legacy orphaned skill file detected: ${skill}/${rel} (re-run the official kdna-skills installer with --upgrade).`);
      }
    }
  }

  const issues = [];
  if (!nodeOk) issues.push(`Node.js ${nodeVersion} is below required >=22.`);
  if (!corePkg.ok) issues.push(`@aikdna/kdna-core is ${corePkg.version ?? 'missing'} (binding expects ${corePkg.expected_version}).`);
  if (!readPkg.ok) issues.push(`@aikdna/kdna-read is ${readPkg.version ?? 'missing'} (binding expects ${readPkg.expected_version}).`);
  if (!modelViewOk) issues.push(`model-view contract is ${modelViewContract ?? 'missing'} (CLI requires ${REQUIRED_MODEL_VIEW}).`);

  const ok = issues.length === 0;
  return {
    format: 'kdna.doctor/1',
    status: ok ? 'ok' : 'degraded',
    node: { version: nodeVersion, required: pkg.engines?.node ?? '>=22', ok: nodeOk },
    packages: {
      cli: { name: pkg.name, version: pkg.version, ok: true },
      core: corePkg,
      read: readPkg,
    },
    contract: {
      tuple: binding.tuple,
      model_view: modelViewContract,
      required_model_view: REQUIRED_MODEL_VIEW,
      model_view_ok: modelViewOk,
    },
    skills: {
      status: skillsStatus,
      warnings: skillWarnings,
    },
    issues,
    upgrade_command: 'npm install -g @aikdna/kdna-cli',
    action_authorized: false,
  };
}

const EXPLAIN_GENERIC_PREFIX_TOKENS = new Set(['KDNA', 'READ', 'ERROR', 'ERR', 'CODE']);

function buildExplainResult(codeArg, listAll) {
  const allCodes = Object.keys(ERROR_CODES).sort();
  if (listAll) {
    return {
      format: 'kdna.explain/1',
      status: 'ok',
      count: allCodes.length,
      codes: allCodes.map(code => ({ code, ...ERROR_CODES[code] })),
      action_authorized: false,
    };
  }
  const normalized = String(codeArg || '').trim().toUpperCase();
  if (Object.hasOwn(ERROR_CODES, normalized)) {
    return {
      format: 'kdna.explain/1',
      status: 'ok',
      code: normalized,
      ...ERROR_CODES[normalized],
      action_authorized: false,
    };
  }
  const rawTokens = normalized.split(/[^A-Z0-9]+/).filter(Boolean);
  const domainTokens = rawTokens.filter(t => t.length >= 2 && !EXPLAIN_GENERIC_PREFIX_TOKENS.has(t));
  const queryPrefix2 = rawTokens.length >= 2 ? `${rawTokens[0]}_${rawTokens[1]}_` : null;
  const scored = [];
  if (domainTokens.length > 0) {
    for (const candidate of allCodes) {
      const cTokens = candidate.split('_').filter(Boolean);
      const cDomainTokens = cTokens.filter(t => !EXPLAIN_GENERIC_PREFIX_TOKENS.has(t));
      let score = 0;
      if (queryPrefix2 && candidate.startsWith(queryPrefix2)) score += 20;
      for (const qt of domainTokens) {
        if (cDomainTokens.includes(qt)) score += 10;
        else if (qt.length >= 3 && cDomainTokens.some(ct => ct.includes(qt) || (ct.length >= 3 && qt.includes(ct)))) score += 4;
      }
      if (score > 0) scored.push({ code: candidate, score });
    }
    scored.sort((a, b) => b.score - a.score || (a.code < b.code ? -1 : 1));
  }
  const suggestions = scored.slice(0, 6).map(x => x.code);
  return {
    format: 'kdna.explain/1',
    status: 'unknown_code',
    code: normalized || String(codeArg ?? ''),
    suggestions,
    action_authorized: false,
  };
}

async function runCommand(argv, write, stdin, assertActive, now, cleanups, rawStdin = process.stdin, stdoutIsTTY = false) {
  const emit = value => write(JSON.stringify(value) + '\n');
  const unavailable = async (code, diagnostic, opts = {}) => {
    const result = { status: 'unavailable', code, action_authorized: false };
    if (diagnostic) result.diagnostic = diagnostic;
    if (opts.human) {
      await write(renderRejectionHuman(opts.commandName || 'kdna', result, { noWrap: opts.noWrap }));
    } else {
      await emit(result);
    }
    return 2;
  };
  if (!argv.length || (argv.length === 1 && ['--help', '-h'].includes(argv[0]))) { await write(slimHelp()); return 0; }
  if (argv.length === 2 && ((['--help', '-h'].includes(argv[0]) && argv[1] === '--all') || (argv[0] === '--all' && ['--help', '-h'].includes(argv[1])))) {
    await write(fullHelp);
    return 0;
  }
  if (argv[0] === 'help') {
    if (argv.length === 1) { await write(slimHelp()); return 0; }
    if (argv.length === 2 && argv[1] === '--all') { await write(fullHelp); return 0; }
    if (argv.length === 2 && ['--help', '-h'].includes(argv[1])) { await write(helpForCommand('help')); return 0; }
    if (argv.length === 2 && Object.hasOwn(COMMAND_HELP, argv[1])) { await write(helpForCommand(argv[1])); return 0; }
    return unavailable('KDNA_COMMAND_UNAVAILABLE', {
      command: argv[1] ?? null,
      reason: 'unknown_or_retired_command',
      hint: 'Run `kdna help --all` to see all available commands.',
    }, { human: detectHumanRequested(argv.slice(1), stdoutIsTTY), commandName: 'help', noWrap: argv.includes('--no-wrap') });
  }
  if (argv.length === 1 && ['--version', '-v'].includes(argv[0])) { await write(require('../package.json').version + '\n'); return 0; }
  if (commands.has(argv[0]) && argv.slice(1).some(arg => arg === '--help' || arg === '-h')) { await write(helpForCommand(argv[0])); return 0; }
  let parsed;
  try {
    parsed = parse(argv, stdoutIsTTY);
  } catch (err) {
    if (err instanceof CliParseFailure) {
      return unavailable(err.payload.error, err.payload.diagnostic ?? null, {
        human: err.payload.humanRequested,
        commandName: err.payload.command,
        noWrap: err.payload.noWrapRequested,
      });
    }
    throw err;
  }
  const { command, file, second, options } = parsed;
  const noWrap = options['--no-wrap'] === true;
  if (command === 'doctor') {
    const report = collectDoctorReport();
    if (resolveHumanDefault(options, stdoutIsTTY)) await write(renderDoctorHuman(report, { noWrap }));
    else await emit(report);
    return report.status === 'ok' ? 0 : 1;
  }
  if (command === 'explain') {
    const info = buildExplainResult(file, options['--list'] === true);
    if (resolveHumanDefault(options, stdoutIsTTY)) await write(renderExplainHuman(info, { noWrap }));
    else await emit(info);
    return info.status === 'ok' ? 0 : 1;
  }
  if (command === 'plan' || command === 'load') {
    await emit({ status: 'unavailable', code: command === 'plan' ? 'KDNA_PLAN_ADMISSION_UNAVAILABLE' : 'KDNA_PLAN_EXECUTION_UNAVAILABLE', action_authorized: false, creation_accepted: false });
    return 2;
  }
  if (command === 'pull') {
    const { pullAsset } = getPull();
    const pullRes = await pullAsset({
      targetSpec: file,
      indexUrl: options['--index-url'],
      allowPrivateIndex: options['--allow-private-index'] === true,
      version: options['--version'],
      lang: options['--lang'],
      outOption: options['--out'],
      dirOption: options['--dir'],
      force: options['--force'] === true,
      assertActive,
    });
    if (resolveHumanDefault(options, stdoutIsTTY)) await write(renderPullHuman(pullRes, { noWrap }) + '\n');
    else await emit(pullRes);
    return pullRes.status === 'pulled' ? 0 : 1;
  }
  if (command === 'extract-trace') {
    const {
      SCHEMA_VERSION: EXTRACT_SCHEMA,
      CODE_TRACE_CHECK_FAILED,
      crystallizeTracesToDraft,
      ingestStructuredInputContent,
      renderAgentsMd,
      renderOkfMarkdown,
      renderExtractTraceHuman,
    } = getExtractTrace();
    const effOutput = options['--output'] ?? options['--out'];
    const effFormat = options['--format'] ?? (
      options['--json'] === true || (typeof effOutput === 'string' && effOutput.endsWith('.json'))
        ? 'json'
        : (stdoutIsTTY ? 'human' : 'json')
    );
    const isHumanFmt = effFormat === 'human';
    const TRACE_INPUT_LIMIT = 20 * 1024 * 1024;

    const readUtf8Source = async (srcPath, flagName) => {
      if (srcPath === '-') {
        const chunks = [];
        let total = 0;
        try {
          for await (const part of rawStdin) {
            assertActive();
            const buf = Buffer.isBuffer(part) ? part : Buffer.from(part);
            total += buf.length;
            if (total > TRACE_INPUT_LIMIT) {
              return { error: unavailable('KDNA_TRACE_INPUT_INVALID', { flag: flagName, reason: 'stdin_over_limit', limit_bytes: TRACE_INPUT_LIMIT }, { human: isHumanFmt, commandName: 'extract-trace', noWrap }) };
            }
            chunks.push(buf);
          }
          return { text: Buffer.concat(chunks, total).toString('utf8'), hint: 'stdin' };
        } catch {
          assertActive();
          return { error: unavailable('KDNA_TRACE_INPUT_INVALID', { flag: flagName, reason: 'stdin_unreadable' }, { human: isHumanFmt, commandName: 'extract-trace', noWrap }) };
        }
      }
      let bytes;
      try {
        bytes = await readBoundedFile(srcPath, TRACE_INPUT_LIMIT, 'KDNA_TRACE_INPUT_INVALID', assertActive);
      } catch {
        assertActive();
        return { error: unavailable('KDNA_TRACE_INPUT_INVALID', { flag: flagName, value: srcPath, reason: 'unreadable_or_symlink_or_over_limit' }, { human: isHumanFmt, commandName: 'extract-trace', noWrap }) };
      }
      assertActive();
      return { text: bytes.toString('utf8'), hint: srcPath };
    };

    const req = {
      repo_paths: [],
      traces: [],
      extra_traces: [],
      pr_review_comments: [],
      document_redlines: [],
      postmortems: [],
      feedback_traces: [],
      explicit_open_questions: [],
      explicit_premises: [],
    };
    const preRejectedNonText = [];

    const mergeRequestObject = (obj) => {
      if (Array.isArray(obj.repo_paths)) req.repo_paths.push(...obj.repo_paths);
      if (Array.isArray(obj.traces)) req.traces.push(...obj.traces);
      if (Array.isArray(obj.extra_traces)) req.extra_traces.push(...obj.extra_traces);
      if (Array.isArray(obj.feedback_traces)) req.feedback_traces.push(...obj.feedback_traces);
      if (Array.isArray(obj.explicit_open_questions)) req.explicit_open_questions.push(...obj.explicit_open_questions);
      if (Array.isArray(obj.open_questions)) req.explicit_open_questions.push(...obj.open_questions);
      if (Array.isArray(obj.explicit_premises)) req.explicit_premises.push(...obj.explicit_premises);
      if (Array.isArray(obj.premises)) req.explicit_premises.push(...obj.premises);
      if (typeof obj.pr_review_comments === 'string') req.pr_review_comments.push({ body: obj.pr_review_comments });
      else if (Array.isArray(obj.pr_review_comments)) req.pr_review_comments.push(...obj.pr_review_comments);
      if (typeof obj.document_redlines === 'string') req.document_redlines_text = (req.document_redlines_text ? req.document_redlines_text + '\n---\n' : '') + obj.document_redlines;
      else if (Array.isArray(obj.document_redlines)) req.document_redlines.push(...obj.document_redlines);
      if (typeof obj.postmortems === 'string') req.postmortems.push({ id: `pm-req-${req.postmortems.length + 1}`, summary: obj.postmortems });
      else if (Array.isArray(obj.postmortems)) req.postmortems.push(...obj.postmortems);
      for (const k of ['asset_id', 'title', 'summary', 'scope', 'domain', 'language', 'lang', 'version', 'author', 'author_name', 'max_commits', 'max_commits_per_repo', 'max_judgments', 'max_exemplars_per_judgment', 'since', 'now', 'include_adrs']) {
        if (obj[k] !== undefined && obj[k] !== null && req[k] === undefined) req[k] = obj[k];
      }
    };

    const inputPaths = [...(file !== undefined ? [file] : []), ...(options['--input'] ?? [])];
    for (const inp of inputPaths) {
      const loaded = await readUtf8Source(inp, '--input');
      if (loaded.error) return loaded.error;
      const parsedInp = ingestStructuredInputContent(loaded.text, { sourceHint: loaded.hint, defaultRecordedAt: options['--now'] ?? req.now ?? null });
      if (parsedInp.request) mergeRequestObject(parsedInp.request);
      if (Array.isArray(parsedInp.extra_traces)) req.extra_traces.push(...parsedInp.extra_traces);
      if (Array.isArray(parsedInp.traces)) req.traces.push(...parsedInp.traces);
      if (Array.isArray(parsedInp.open_questions)) req.explicit_open_questions.push(...parsedInp.open_questions);
      if (Array.isArray(parsedInp.rejected_non_text)) preRejectedNonText.push(...parsedInp.rejected_non_text);
    }

    let prTextBlocks = [];
    for (const prPath of (options['--pr-comments'] ?? [])) {
      const loaded = await readUtf8Source(prPath, '--pr-comments');
      if (loaded.error) return loaded.error;
      const trimmed = loaded.text.trim();
      let parsedJson = null;
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try { parsedJson = JSON.parse(trimmed); } catch { parsedJson = null; }
      }
      if (Array.isArray(parsedJson)) req.pr_review_comments.push(...parsedJson);
      else if (parsedJson && typeof parsedJson === 'object') req.pr_review_comments.push(parsedJson);
      else if (trimmed) prTextBlocks.push(trimmed);
    }

    for (const rlPath of (options['--redlines'] ?? [])) {
      const loaded = await readUtf8Source(rlPath, '--redlines');
      if (loaded.error) return loaded.error;
      const trimmed = loaded.text.trim();
      let parsedJson = null;
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try { parsedJson = JSON.parse(trimmed); } catch { parsedJson = null; }
      }
      if (Array.isArray(parsedJson)) req.document_redlines.push(...parsedJson);
      else if (parsedJson && typeof parsedJson === 'object') req.document_redlines.push(parsedJson);
      else if (trimmed) req.document_redlines_text = (req.document_redlines_text ? req.document_redlines_text + '\n---\n' : '') + trimmed;
    }

    if (Array.isArray(options['--git'])) req.repo_paths.push(...options['--git']);
    if (options['--max-commits'] !== undefined) req.max_commits = Number(options['--max-commits']);
    if (options['--since'] !== undefined) req.since = options['--since'];
    if (options['--asset-id'] !== undefined) req.asset_id = options['--asset-id'];
    if (options['--title'] !== undefined) req.title = options['--title'];
    if (options['--language'] !== undefined) req.language = options['--language'];
    if (options['--lang'] !== undefined) req.language = options['--lang'];
    if (options['--max-judgments'] !== undefined) req.max_judgments = Number(options['--max-judgments']);
    if (options['--author'] !== undefined) req.author_name = options['--author'];
    if (options['--domain'] !== undefined) req.domain = options['--domain'];
    if (options['--version'] !== undefined) req.version = options['--version'];
    if (options['--summary'] !== undefined) req.summary = options['--summary'];
    if (options['--now'] !== undefined) req.now = options['--now'];

    // Parse any plain-text PR comment or document redline files before main crystallization
    if (prTextBlocks.length > 0) {
      const { parsePrReviewComments } = getExtractTrace();
      for (const blk of prTextBlocks) {
        const parsedPr = parsePrReviewComments(blk, { defaultRecordedAt: req.now ?? null });
        req.traces.push(...parsedPr.traces);
        req.explicit_open_questions.push(...parsedPr.open_questions);
        preRejectedNonText.push(...parsedPr.rejected_non_text);
      }
    }
    if (req.document_redlines_text) {
      const { parseDocumentRedlines } = getExtractTrace();
      const parsedRl = parseDocumentRedlines(req.document_redlines_text, { defaultRecordedAt: req.now ?? null });
      req.traces.push(...parsedRl.traces);
      preRejectedNonText.push(...parsedRl.rejected_non_text);
      delete req.document_redlines_text;
    }

    const packet = crystallizeTracesToDraft({
      ...req,
      pr_review_comments: req.pr_review_comments.length ? req.pr_review_comments : null,
      document_redlines: req.document_redlines.length ? req.document_redlines : null,
      postmortems: req.postmortems.length ? req.postmortems : null,
      feedback_traces: req.feedback_traces.length ? req.feedback_traces : null,
    });
    if (preRejectedNonText.length > 0) {
      packet.rejected_non_text = [...preRejectedNonText, ...(packet.rejected_non_text ?? [])];
      if (packet.ingestion) {
        packet.ingestion.rejected_non_text_count = packet.rejected_non_text.length;
      }
      if (packet.summary) {
        packet.summary.rejected_non_text_traces = packet.rejected_non_text.length;
        packet.summary.total_traces = (packet.summary.accepted_traces ?? 0) + packet.rejected_non_text.length;
      }
    }

    if (!packet.ok) {
      if (isHumanFmt) await write(renderExtractTraceHuman(packet));
      else await emit(packet);
      return 1;
    }

    if (effFormat === 'kdna') {
      const tc = packet.trace_check;
      if (tc.error_count > 0 || (tc.warning_count > 0 && options['--allow-warnings'] !== true)) {
        await emit({
          status: 'rejected',
          ok: false,
          schema: EXTRACT_SCHEMA,
          format: 'kdna',
          code: CODE_TRACE_CHECK_FAILED,
          sovereignty: 'human_only',
          auto_apply_allowed: false,
          auto_sign_allowed: false,
          action_authorized: false,
          creation_accepted: false,
          trace_check: tc,
          summary: packet.summary,
          hint: tc.error_count > 0
            ? 'Resolve every trace-check error before emitting a .kdna container.'
            : 'Resolve trace-check warnings or pass --allow-warnings to proceed.',
        });
        return 1;
      }
      const checkedDraft = validateInput(packet.draft);
      if (checkedDraft.status !== 'valid') {
        await emit({
          status: 'rejected',
          ok: false,
          schema: EXTRACT_SCHEMA,
          format: 'kdna',
          code: 'KDNA_DRAFT_INVALID',
          diagnostics: checkedDraft.diagnostics,
          sovereignty: 'human_only',
          auto_apply_allowed: false,
          action_authorized: false,
          creation_accepted: false,
        });
        return 1;
      }
      let compiledInput;
      try { compiledInput = compileDraft(packet.draft); }
      catch (err) {
        await emit({
          status: 'rejected',
          ok: false,
          schema: EXTRACT_SCHEMA,
          format: 'kdna',
          code: 'KDNA_DRAFT_INVALID',
          diagnostics: err?.diagnostics ?? [],
          sovereignty: 'human_only',
          auto_apply_allowed: false,
          action_authorized: false,
          creation_accepted: false,
        });
        return 1;
      }
      const { admitNativeCreationRequest, createNativeCreationAuthority, createSectionAssetNode } = getCreationNode();
      const createReq = admitNativeCreationRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, operation: 'create_public_asset', timeout_ms: 60000 });
      if (createReq.status !== 'admitted_request') { await emit(createReq); return 1; }
      let produced = await createSectionAssetNode(compiledInput, createReq.request, createNativeCreationAuthority(() => true));
      assertActive();
      if (produced.status !== 'produced') {
        await emit({ ...produced, ok: false, schema: EXTRACT_SCHEMA, format: 'kdna', action_authorized: false, creation_accepted: false });
        return 1;
      }
      const refreshed = await refreshContainerChecksums(produced.bytes, assertActive);
      assertActive();
      if (refreshed.status !== 'produced') {
        await emit({ status: 'rejected', ok: false, schema: EXTRACT_SCHEMA, format: 'kdna', code: 'KDNA_SOURCE_CHECKSUMS_REFRESH_FAILED', stage: refreshed.stage, action_authorized: false, creation_accepted: false });
        return 1;
      }
      produced = { ...produced, bytes: refreshed.bytes };
      // Self-validate produced container bytes with Core BEFORE saving to disk
      const { admitSectionRequest, inspectWholeSectionSnapshot } = getSectionsNode();
      const { createNativeSectionByteReadAuthority, admitSectionBytesNode } = getSectionsBytesNode();
      const valReq = admitSectionRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: 100000000, mode: 'whole_asset', selection: null, handle: null });
      const valAdm = await admitSectionBytesNode(produced.bytes, valReq, createNativeSectionByteReadAuthority(() => { assertActive(); return true; }));
      assertActive();
      if (valAdm.status !== 'accepted') {
        await emit({ status: 'rejected', ok: false, schema: EXTRACT_SCHEMA, format: 'kdna', code: 'READ_CORE_INVALID', validation: valAdm, action_authorized: false, creation_accepted: false });
        return 1;
      }
      const valView = inspectWholeSectionSnapshot(valAdm.snapshot);
      const sysWarnings = valView?.ir ? systemWarnings(valView.ir) : { status: 'clean', warning_count: 0, warnings: [] };
      let saved;
      try { saved = await saveNewAsset(effOutput, produced.bytes, assertActive); }
      catch (error) {
        await emit({ status: 'save_failed', ok: false, schema: EXTRACT_SCHEMA, format: 'kdna', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false });
        return 1;
      }
      await emit({
        status: 'saved',
        ok: true,
        schema: EXTRACT_SCHEMA,
        format: 'kdna',
        sovereignty: 'human_only',
        auto_apply_allowed: false,
        auto_sign_allowed: false,
        action_authorized: false,
        creation_accepted: false,
        output: { file: effOutput, bytes: produced.bytes.length, sha256: createHash('sha256').update(produced.bytes).digest('hex'), cleanup: saved.cleanup },
        validation: { status: 'accepted', system_warnings: sysWarnings },
        trace_check: tc,
        authoring_notes: packet.authoring_notes,
        triage: packet.triage,
        summary: packet.summary,
      });
      return 0;
    }

    if (effFormat === 'agents-md' || effFormat === 'okf' || effFormat === 'human') {
      const rendered = effFormat === 'agents-md'
        ? renderAgentsMd(packet)
        : effFormat === 'okf'
          ? renderOkfMarkdown(packet)
          : renderExtractTraceHuman(packet);
      if (effOutput) {
        const bytes = Buffer.from(rendered, 'utf8');
        let saved;
        try { saved = await saveNewAsset(effOutput, bytes, assertActive); }
        catch (error) {
          await emit({ status: 'save_failed', ok: false, schema: EXTRACT_SCHEMA, format: effFormat, code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false });
          return 1;
        }
        await emit({
          status: 'saved',
          ok: true,
          schema: EXTRACT_SCHEMA,
          format: effFormat,
          sovereignty: 'human_only',
          auto_apply_allowed: false,
          action_authorized: false,
          output: { file: effOutput, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), cleanup: saved.cleanup },
          summary: packet.summary,
        });
        return 0;
      }
      await write(rendered);
      return 0;
    }

    // Default `json` format
    if (effOutput) {
      const bytes = Buffer.from(JSON.stringify(packet, null, 2) + '\n', 'utf8');
      let saved;
      try { saved = await saveNewAsset(effOutput, bytes, assertActive); }
      catch (error) {
        await emit({ status: 'save_failed', ok: false, schema: EXTRACT_SCHEMA, format: 'json', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false });
        return 1;
      }
      await emit({
        ...packet,
        output: { file: effOutput, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), cleanup: saved.cleanup },
      });
      return 0;
    }
    await emit(packet);
    return 0;
  }
  if (command === 'git-setup') {
    const gitHuman = resolveHumanDefault(options, stdoutIsTTY);
    const emitGitSetup = async obj => (
      gitHuman ? write(renderGitSetupHuman(obj, { noWrap }) + '\n') : emit(obj)
    );
    const isGlobal = options['--global'] === true;
    const dryRun = options['--dry-run'] === true;
    const skipGitattributes = options['--no-gitattributes'] === true || isGlobal;
    const targetDir = path.resolve(options['--dir'] ?? process.cwd());
    const runGit = (args, cwd = targetDir) => execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    }).trim();

    let repoRoot = null;
    if (!isGlobal) {
      try {
        repoRoot = runGit(['-C', targetDir, 'rev-parse', '--show-toplevel']);
      } catch {
        await emitGitSetup({
          status: 'rejected',
          code: 'KDNA_GIT_NOT_A_REPO',
          dir: targetDir,
          message: `Directory "${targetDir}" is not inside a Git repository.`,
          action_authorized: false,
        });
        return 1;
      }
      if (!repoRoot) {
        await emitGitSetup({
          status: 'rejected',
          code: 'KDNA_GIT_NOT_A_REPO',
          dir: targetDir,
          message: `Directory "${targetDir}" is not inside a Git repository.`,
          action_authorized: false,
        });
        return 1;
      }
    }

    const desiredConfig = {
      'diff.kdna.textconv': 'kdna review --allow-read --format markdown',
      'diff.kdna.cachetextconv': 'false',
      'diff.kdna.command': 'kdna diff --git-external-diff',
    };
    const scopeFlag = isGlobal ? '--global' : '--local';
    const gitBaseArgs = isGlobal ? ['config', scopeFlag] : ['-C', repoRoot, 'config', scopeFlag];
    const verifiedConfig = {};

    if (!dryRun) {
      try {
        for (const [key, val] of Object.entries(desiredConfig)) {
          runGit([...gitBaseArgs, key, val], repoRoot ?? process.cwd());
          verifiedConfig[key] = runGit([...gitBaseArgs, '--get', key], repoRoot ?? process.cwd());
        }
      } catch (err) {
        await emitGitSetup({
          status: 'rejected',
          code: 'KDNA_GIT_SETUP_FAILED',
          scope: isGlobal ? 'global' : 'local',
          ...(repoRoot ? { repo_root: repoRoot } : {}),
          message: `Failed to write Git config (${err?.message ?? 'git error'}).`,
          action_authorized: false,
        });
        return 1;
      }
    } else {
      Object.assign(verifiedConfig, desiredConfig);
    }

    const attrRule = '*.kdna binary diff=kdna';
    const attrMatcher = /^\s*\*\.kdna\b[^\r\n]*\bdiff=kdna\b/m;
    let gitattributesInfo = { skipped: true, file: null, updated: false, rule: attrRule };

    if (!skipGitattributes && repoRoot) {
      const gaPath = path.join(repoRoot, '.gitattributes');
      const dirCheck = await checkDirectoryChainNoSymlinks(repoRoot);
      if (!dirCheck.ok) {
        await emitGitSetup({
          status: 'rejected',
          code: 'KDNA_GIT_SETUP_SYMLINK_REFUSED',
          file: gaPath,
          message: 'Refusing to update .gitattributes beneath a symbolic link directory.',
          action_authorized: false,
        });
        return 1;
      }
      let existingText = null;
      let exists = false;
      try {
        const st = fs.lstatSync(gaPath);
        if (st.isSymbolicLink() || !st.isFile()) {
          await emitGitSetup({
            status: 'rejected',
            code: 'KDNA_GIT_SETUP_SYMLINK_REFUSED',
            file: gaPath,
            message: 'Refusing to modify symlink or non-regular .gitattributes file.',
            action_authorized: false,
          });
          return 1;
        }
        exists = true;
        existingText = (await readBoundedFile(gaPath, 2 * 1024 * 1024, 'KDNA_GIT_SETUP_FAILED', assertActive)).toString('utf8');
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          await emitGitSetup({
            status: 'rejected',
            code: 'KDNA_GIT_SETUP_FAILED',
            file: gaPath,
            message: `Cannot inspect .gitattributes: ${err?.message ?? 'error'}`,
            action_authorized: false,
          });
          return 1;
        }
      }
      const alreadyPresent = existingText !== null && attrMatcher.test(existingText);
      if (!alreadyPresent && !dryRun) {
        const nextText = existingText === null || existingText.length === 0
          ? `${attrRule}\n`
          : `${existingText.endsWith('\n') ? existingText : `${existingText}\n`}${attrRule}\n`;
        const nextBytes = Buffer.from(nextText, 'utf8');
        try {
          if (exists) {
            await saveInPlaceAtomic(gaPath, nextBytes, assertActive, { mode: 0o644 });
          } else {
            await saveNewAsset(gaPath, nextBytes, assertActive, { mode: 0o644 });
          }
        } catch (err) {
          await emitGitSetup({
            status: 'rejected',
            code: err?.code === 'KDNA_IN_PLACE_SYMLINK_REFUSED' ? 'KDNA_GIT_SETUP_SYMLINK_REFUSED' : 'KDNA_GIT_SETUP_FAILED',
            file: gaPath,
            message: `Failed to update .gitattributes: ${err?.message ?? 'error'}`,
            action_authorized: false,
          });
          return 1;
        }
      }
      gitattributesInfo = {
        skipped: false,
        file: gaPath,
        updated: !alreadyPresent && !dryRun,
        already_configured: alreadyPresent,
        rule: attrRule,
      };
    }

    await emitGitSetup({
      status: dryRun ? 'dry_run' : 'configured',
      scope: isGlobal ? 'global' : 'local',
      ...(repoRoot ? { repo_root: repoRoot } : {}),
      git_config: verifiedConfig,
      gitattributes: gitattributesInfo,
      global_config_mutated: isGlobal && !dryRun,
      idempotent: true,
      action_authorized: false,
    });
    return 0;
  }
  const {
    protectAsset, unprotectAsset, openProtectedSource, packProtectedSource,
    inspectProtectedSourcePackCompatibility,
    admitProtectedWithPassword, readProtected, inspectProtectionProbe, isProtectedBytes, readUnencryptedManifestSummary,
    readPasswordSource, readPasswordPrompt,
  } = getProtect();
  // A password comes from an env var, OS keychain, direct command (shell: false),
  // hidden TTY prompt, inherited descriptor, or file — never from argv — is read
  // once per side per run and is zeroed when the run ends.
  const passwordCache = new Map();
  const slotFor = side => Number(options[side === 'shared' ? '--slot-index' : `--${side}-slot-index`] ?? options['--slot-index'] ?? 0);
  const passwordBytes = async (side = 'shared', { confirm = false, promptText } = {}) => {
    const prefix = side === 'left' ? '--left-password-' : side === 'right' ? '--right-password-' : side === 'baseline' ? '--baseline-password-' : '--password-';
    const hasSideSpecific = (side === 'left' || side === 'right' || side === 'baseline')
      && ['fd', 'file', 'env', 'prompt', 'keychain', 'cmd'].some(k => options[prefix + k] !== undefined);
    const effectiveSide = hasSideSpecific ? side : 'shared';
    if (passwordCache.has(effectiveSide)) return passwordCache.get(effectiveSide);
    const p = effectiveSide === 'left' ? '--left-password-' : effectiveSide === 'right' ? '--right-password-' : effectiveSide === 'baseline' ? '--baseline-password-' : '--password-';
    const fd = options[p + 'fd'], passwordFile = options[p + 'file'], env = options[p + 'env'],
      keychain = options[p + 'keychain'], cmd = options[p + 'cmd'], prompt = options[p + 'prompt'] === true;
    if (fd === undefined && passwordFile === undefined && env === undefined && keychain === undefined && cmd === undefined && !prompt) {
      passwordCache.set(effectiveSide, null);
      return null;
    }
    let value;
    if (prompt) {
      const defaultPrompt = effectiveSide === 'left'
        ? 'Enter KDNA passphrase (left): '
        : effectiveSide === 'right'
          ? 'Enter KDNA passphrase (right): '
          : effectiveSide === 'baseline'
            ? 'Enter KDNA passphrase (baseline): '
            : 'Enter KDNA passphrase: ';
      value = await readPasswordPrompt({ stdin: rawStdin, stderr: process.stderr, confirm, promptText: promptText ?? defaultPrompt });
    } else {
      value = readPasswordSource({ fd: fd === undefined ? undefined : Number(fd), file: passwordFile, env, keychain, cmd });
    }
    passwordCache.set(effectiveSide, value);
    cleanups.push(() => value?.fill(0));
    return value;
  };
  const passwordRefusal = error => {
    const code = typeof error?.code === 'string' ? error.code : 'KDNA_PASSWORD_INVALID';
    const base = { status: 'rejected', code, action_authorized: false };
    if (code === 'KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE') {
      if (typeof error?.reason === 'string' && error.reason) base.reason = error.reason;
      base.next = 'Use --password-cmd <cmd> (e.g. 1Password `op`, `pass`, or a native credential helper), --password-env <var>, --password-file <path>, or --password-fd <fd>.';
    }
    return base;
  };
  const buildPasswordRequiredRefusal = bytes => {
    const meta = readUnencryptedManifestSummary(bytes);
    const manifestHint = meta ? {
      unencrypted_manifest: {
        asset_id: meta.asset.asset_id,
        version: meta.asset.asset_version,
        title: meta.asset.title,
        ...(meta.asset.creator ? { creator: meta.asset.creator } : {}),
        ...(meta.protection ? { protection: meta.protection } : {}),
      },
    } : {};
    return {
      status: 'rejected',
      code: 'KDNA_PASSWORD_REQUIRED',
      reason: 'the asset is password-protected',
      ...manifestHint,
      next: 'pass --password-env <var>, --password-keychain <service[:account]>, --password-cmd <cmd>, --password-prompt (TTY), --password-file <path>, or --password-fd <fd> (or run `kdna inspect --metadata` for unencrypted manifest summary); passwords are never accepted on the command line',
      action_authorized: false,
    };
  };

  if (command === 'source-open' || command === 'source-pack') {
    assertActive();
    let edits, bytes;
    if (command === 'source-pack') {
      try { edits = await readSourceEdits(options['--edits'], assertActive); }
      catch (err) { assertActive(); return unavailable('KDNA_SOURCE_EDITS_INVALID', err?.diagnostic ?? null); }
      assertActive();
    }
    try { bytes = await readAssetBytes(file, assertActive); }
    catch { assertActive(); return unavailable('KDNA_ASSET_INPUT_INVALID'); }
    assertActive();
    if (isProtectedBytes(bytes)) {
      if (command === 'source-pack') {
        const packCompat = inspectProtectedSourcePackCompatibility(bytes);
        if (!packCompat.ok) {
          await emit({
            status: 'rejected',
            code: packCompat.code,
            reason: packCompat.reason,
            protection_envelope: packCompat.protection_envelope,
            next: packCompat.next,
            action_authorized: false,
            creation_accepted: false,
          });
          return 1;
        }
        const classified = classifySourceContainer(bytes);
        if (classified.kind === 'rejected' || classified.kind === 'unsupported') {
          await emit({
            status: 'rejected',
            code: classified.code ?? 'KDNA_CONTAINER_INVALID',
            reason: classified.reason ?? 'unsupported_container',
            action_authorized: false,
            creation_accepted: false,
          });
          return 1;
        }
        if (classified.kind === 'signed') {
          await emit({
            status: 'rejected',
            code: 'KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED',
            reason: 'the original container is signed; its checksums.json is covered by the signature and cannot be regenerated',
            next: 'revise from the public authored input with `kdna create`, then re-sign the new asset through your signing authority',
            action_authorized: false,
            creation_accepted: false,
          });
          return 1;
        }
      }
      let password;
      try { password = await passwordBytes('shared'); }
      catch (error) { await emit(passwordRefusal(error)); return 1; }
      if (!password) { await emit(buildPasswordRequiredRefusal(bytes)); return 1; }
      if (command === 'source-open') {
        const opened = await openProtectedSource(bytes, password, { expectedA: options['--expected-a'], now, slotIndex: slotFor('shared') });
        assertActive();
        if (opened.status !== 'source_opened') { await emit(opened); return 1; }
        const innerEdits = { manifest: opened.source.manifest, payload: opened.source.payload };
        if (options['--output'] !== undefined) {
          const editsBytes = Buffer.from(JSON.stringify(innerEdits, null, 2) + '\n');
          let savedEdits;
          try { savedEdits = await saveNewAsset(options['--output'], editsBytes, assertActive, { mode: 0o600 }); }
          catch (error) { assertActive(); await emit({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }); return 1; }
          assertActive();
          await emit({
            status: 'source_opened',
            observation: opened.source.observation,
            output: { file: options['--output'], bytes: editsBytes.length, sha256: createHash('sha256').update(editsBytes).digest('hex'), mode: '0600', cleanup: savedEdits.cleanup },
            transport: { format: 'kdna.source-edits-json/1', original_asset_required: true, protected_source: true, original_members: 'retained_by_native_source', logical_payload: 'original_decrypted_cbor' },
            states: independentStates(),
            action_authorized: false,
            adoption: 'not_observed',
          });
          return 0;
        }
        await emit({
          status: 'source_opened',
          observation: opened.source.observation,
          edits: innerEdits,
          transport: { format: 'kdna.source-edits-json/1', original_asset_required: true, protected_source: true, original_members: 'retained_by_native_source', logical_payload: 'original_decrypted_cbor' },
          states: independentStates(),
          action_authorized: false,
          adoption: 'not_observed',
        });
        return 0;
      }
      const packed = await packProtectedSource(bytes, password, edits, {
        expectedA: options['--expected-a'],
        now,
        slotIndex: slotFor('shared'),
        prepareEdits(origPayload, effEdits) {
          const synced = reconcileConclusionResults(origPayload, effEdits.payload);
          return { synced, edits: effEdits };
        },
      });
      assertActive();
      if (packed.status !== 'produced') {
        const guidance = sourcePackGuidance(edits, packed);
        let inputDiagnostics = null;
        try { const checked = validateInput(edits, { sourceEdits: true }); if (checked.status === 'invalid') inputDiagnostics = checked.diagnostics; } catch { inputDiagnostics = null; }
        await emit({ ...packed, ...(guidance ? { guidance } : {}), ...(inputDiagnostics ? { input_diagnostics: inputDiagnostics } : {}) });
        return 1;
      }
      let savedProt;
      try { savedProt = await saveNewAsset(options['--output'], packed.bytes, assertActive, { mode: 0o600 }); }
      catch (error) { assertActive(); await emit({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }); return 1; }
      assertActive();
      const protSynced = packed.prepared_meta?.synced ?? [];
      await emit({
        status: 'saved',
        output: { file: options['--output'], bytes: packed.bytes.length, sha256: createHash('sha256').update(packed.bytes).digest('hex'), cleanup: savedProt.cleanup },
        ...(packed.original_payload ? { affected_by_change: affectedByChange(packed.original_payload, (packed.prepared_meta?.edits ?? edits).payload) } : {}),
        ...(protSynced.length ? { synced_fields: protSynced } : {}),
        protection: { kind: 'password', profile: 'password', encrypted_entries: ['payload.kdnab'], offline: true },
        evidence: packed.evidence,
        states: independentStates(),
        action_authorized: false,
        creation_accepted: false,
        adoption: 'not_observed',
      });
      return 0;
    }
    const { admitSourceOperationRequest, createNativeSourceOperationAuthority, openSectionSourceNode, packSectionSourceNode } = getSourceNode();
    const request = admitSourceOperationRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple,
      operation: command === 'source-open' ? 'open_source' : 'pack_source', expected_A: options['--expected-a'], timeout_ms: 60000,
      signature_policy: { requireSignature: false, expectedPublicKeyHex: null } });
    if (request.status !== 'admitted_request') { await emit(request); return 1; }
    assertActive();
    const authority = createNativeSourceOperationAuthority(() => { assertActive(); return true; });
    // Change propagation is computed from what this run actually discloses: the
    // same original bytes reopened through the same authority, then diffed
    // against the edit payload the pack itself consumes.
    let sourcePayload = null;
    let syncedFields = [];
    let originalOpened = null;
    if (command === 'source-pack') {
      const disclosure = admitSourceOperationRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple,
        operation: 'open_source', expected_A: options['--expected-a'], timeout_ms: 60000,
        signature_policy: { requireSignature: false, expectedPublicKeyHex: null } });
      if (disclosure.status === 'admitted_request') {
        originalOpened = await openSectionSourceNode(bytes, disclosure.request, authority);
        if (originalOpened.status === 'source_opened') {
          sourcePayload = originalOpened.source.payload;
          if (edits.manifest
            && !Object.hasOwn(edits.manifest, 'representation_metadata')
            && originalOpened.source?.manifest
            && Object.hasOwn(originalOpened.source.manifest, 'representation_metadata')) {
            edits.manifest.representation_metadata = structuredClone(originalOpened.source.manifest.representation_metadata);
          }
          syncedFields = reconcileConclusionResults(sourcePayload, edits.payload);
        }
      }
      assertActive();
    }
    // A released asset may carry a checksums.json integrity index. It pins the
    // old entry bytes, so it can never describe a revision. When the original
    // was verified against --expected-a and no signature covers the container,
    // drop the stale index, pack, then derive a fresh index from the new
    // entries. A signed container is refused: its checksums are attested.
    let checksumsRefresh = null;
    let packInput = bytes, packRequest = request;
    if (command === 'source-pack') {
      const classified = classifySourceContainer(bytes);
      if (classified.kind === 'rejected' || classified.kind === 'unsupported') {
        await emit({
          status: 'rejected',
          code: classified.code ?? 'KDNA_CONTAINER_INVALID',
          reason: classified.reason ?? 'unsupported_container',
          action_authorized: false,
          creation_accepted: false,
        });
        return 1;
      }
      if (classified.kind === 'signed' && containerHasEntry(bytes, CHECKSUMS_ENTRY)) {
        await emit({ status: 'rejected', code: 'KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED',
          reason: 'the original container is signed; its checksums.json is covered by the signature and cannot be regenerated',
          next: 'revise from the public authored input with `kdna create`, then re-sign the new asset through your signing authority',
          action_authorized: false, creation_accepted: false });
        return 1;
      }
      if (classified.kind === 'refreshable') {
        if (!originalOpened || originalOpened.status !== 'source_opened') {
          await emit(originalOpened ?? { status: 'rejected', code: 'KDNA_SOURCE_ORIGINAL_UNVERIFIED', action_authorized: false });
          return 1;
        }
        const strippedA = 'sha256:' + createHash('sha256').update(classified.stripped).digest('hex');
        const strippedRequest = admitSourceOperationRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple,
          operation: 'pack_source', expected_A: strippedA, timeout_ms: 60000,
          signature_policy: { requireSignature: false, expectedPublicKeyHex: null } });
        if (strippedRequest.status !== 'admitted_request') { await emit(strippedRequest); return 1; }
        packInput = classified.stripped;
        packRequest = strippedRequest;
        checksumsRefresh = { original_A: options['--expected-a'], stripped_A: strippedA };
      }
      assertActive();
    }
    let result = command === 'source-open'
      ? await openSectionSourceNode(bytes, request.request, authority)
      : await packSectionSourceNode(packInput, packRequest.request, authority, edits);
    assertActive();
    if (command === 'source-pack' && checksumsRefresh && result.status === 'produced') {
      const refreshed = await refreshContainerChecksums(result.bytes, assertActive);
      assertActive();
      if (refreshed.status !== 'produced') {
        await emit({ status: 'rejected', code: 'KDNA_SOURCE_CHECKSUMS_REFRESH_FAILED', stage: refreshed.stage, core: refreshed.core ?? null, action_authorized: false, creation_accepted: false });
        return 1;
      }
      const updatedEvidence = result.evidence ? {
        ...result.evidence,
        source_A: checksumsRefresh.original_A,
        output: {
          ...(result.evidence.output ?? {}),
          ...refreshed.output_digests,
        },
        ...(Array.isArray(result.evidence.member_actions) ? {
          member_actions: [
            ...result.evidence.member_actions.filter(m => m?.name !== CHECKSUMS_ENTRY),
            { name: CHECKSUMS_ENTRY, action: 'replaced' },
          ],
        } : {}),
      } : result.evidence;
      result = { ...result, bytes: refreshed.bytes, evidence: updatedEvidence };
      checksumsRefresh = { status: 'regenerated', entry: CHECKSUMS_ENTRY, signed: false, ...checksumsRefresh,
        packed_without_checksums_A: refreshed.packed_A, refreshed_A: refreshed.output_digests.A, self_check: 'accepted' };
    }
    if (command === 'source-open' && result.status === 'source_opened') {
      const innerEdits = { manifest: result.source.manifest, payload: result.source.payload };
      if (options['--output'] !== undefined) {
        const editsBytes = Buffer.from(JSON.stringify(innerEdits, null, 2) + '\n');
        let savedEdits;
        try { savedEdits = await saveNewAsset(options['--output'], editsBytes, assertActive, { mode: 0o600 }); }
        catch (error) { assertActive(); await emit({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }); return 1; }
        assertActive();
        await emit({ status: 'source_opened', observation: result.source.observation,
          output: { file: options['--output'], bytes: editsBytes.length, sha256: createHash('sha256').update(editsBytes).digest('hex'), cleanup: savedEdits.cleanup },
          transport: { format: 'kdna.source-edits-json/1', original_asset_required: true,
            original_members: 'retained_by_native_source', logical_payload: 'derived_by_core' },
          states: independentStates(), action_authorized: false, adoption: 'not_observed' });
        return 0;
      }
      await emit({ status: 'source_opened', observation: result.source.observation,
        edits: innerEdits,
        transport: { format: 'kdna.source-edits-json/1', original_asset_required: true,
          original_members: 'retained_by_native_source', logical_payload: 'derived_by_core' },
        states: independentStates(), action_authorized: false, adoption: 'not_observed' });
      return 0;
    }
    if (command === 'source-open') { await emit(result); return 1; }
    if (result.status !== 'produced') {
      const guidance = sourcePackGuidance(edits, result);
      let inputDiagnostics = null;
      try { const checked = validateInput(edits, { sourceEdits: true }); if (checked.status === 'invalid') inputDiagnostics = checked.diagnostics; } catch { inputDiagnostics = null; }
      await emit({ ...result, ...(guidance ? { guidance } : {}), ...(inputDiagnostics ? { input_diagnostics: inputDiagnostics } : {}) });
      return 1;
    }
    let saved;
    try { saved = await saveNewAsset(options['--output'], result.bytes, assertActive); }
    catch (error) { assertActive(); await emit({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }); return 1; }
    assertActive();
    await emit({ status: 'saved', output: { file: options['--output'], bytes: result.bytes.length,
      sha256: createHash('sha256').update(result.bytes).digest('hex'), cleanup: saved.cleanup },
      ...(command === 'source-pack' && sourcePayload ? { affected_by_change: affectedByChange(sourcePayload, edits.payload) } : {}),
      ...(syncedFields.length ? { synced_fields: syncedFields } : {}),
      ...(checksumsRefresh ? { checksums: checksumsRefresh } : {}),
      evidence: result.evidence, states: independentStates(), action_authorized: false, creation_accepted: false, adoption: 'not_observed' });
    return 0;
  }
  if (command === 'convert') {
    assertActive();
    let bytes;
    try { bytes = await readAssetBytes(file, assertActive); }
    catch { assertActive(); return unavailable('KDNA_ASSET_INPUT_INVALID'); }
    assertActive();
    const { admitSourceMigrationRequest, createNativeSourceMigrationAuthority, migratePublicSourceNode } = getMigrationNode();
    const request = admitSourceMigrationRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple,
      operation: 'migrate_public_source', source_expected_A: options['--expected-a'], timeout_ms: 60000,
      signature_policy: { requireSignature: false, expectedPublicKeyHex: null } });
    if (request.status !== 'admitted_request') { await emit(request); return 1; }
    assertActive();
    const authority = createNativeSourceMigrationAuthority(() => { assertActive(); return true; });
    const result = await migratePublicSourceNode(bytes, request.request, authority);
    assertActive();
    if (result.status !== 'migrated') { await emit(result); return 1; }
    let saved;
    try { saved = await saveNewAsset(options['--output'], result.bytes, assertActive); }
    catch (error) { assertActive(); await emit({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }); return 1; }
    assertActive();
    await emit({ status: 'saved', output: { file: options['--output'], bytes: result.bytes.length,
      sha256: createHash('sha256').update(result.bytes).digest('hex'), cleanup: saved.cleanup },
      observation: result.observation, states: independentStates(), action_authorized: false, creation_accepted: false, adoption: 'not_observed' });
    return 0;
  }
  const rejectDoubleSerialized = async (targetPath, { human = resolveHumanDefault(options, stdoutIsTTY), commandName = command } = {}) => {
    const rej = buildDoubleSerializedRejection(targetPath);
    if (human) await write(renderRejectionHuman(commandName, rej, { noWrap }));
    else await emit(rej);
    return 1;
  };
  const readJson = async (filePath, { human = resolveHumanDefault(options, stdoutIsTTY), commandName = command } = {}) => {
    let bytes;
    try { bytes = await readBoundedFile(filePath, 20 * 1024 * 1024, 'KDNA_AUTHORED_INPUT_INVALID', assertActive); }
    catch { assertActive(); return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', { field: null, reason: 'unreadable_or_over_limit' }) }; }
    try {
      const parsed = parseJsonBytes(bytes);
      if (isDoubleSerializedJsonString(parsed)) {
        return { error: rejectDoubleSerialized(filePath, { human, commandName }) };
      }
      return { value: parsed };
    }
    catch (error) { return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', error?.diagnostic ?? { field: '/', reason: 'not_json', expected: 'one UTF-8 JSON object' }) }; }
  };
  const saveJson = async (outputPath, value) => {
    const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
    try { await saveNewAsset(outputPath, bytes, assertActive); }
    catch (error) { assertActive(); await emit({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }); return 1; }
    await emit({ status: 'saved', output: { file: outputPath, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, action_authorized: false, creation_accepted: false });
    return 0;
  };
  if (command === 'init') {
    const initMode = options['--mode'] ?? 'minimal';
    if (!INIT_MODES.has(initMode)) return unavailable('KDNA_INVALID_INIT_MODE');
    const initTemplate = options['--template'] ?? 'single';
    if (!INIT_TEMPLATES.has(initTemplate)) return unavailable('KDNA_INVALID_INIT_TEMPLATE');
    const initLang = options['--lang'] ?? 'en';
    if (!INIT_LANGS.has(initLang)) return unavailable('KDNA_INVALID_INIT_LANG');
    if (options['--with-suite'] === true) {
      const initHuman = resolveHumanDefault(options, stdoutIsTTY);
      const emitInit = async (obj) => {
        if (initHuman) await write(renderInitWithSuiteHuman(obj, { noWrap }) + '\n');
        else await emit(obj);
      };
      const rawTarget = file ?? options['--output'];
      const bilingual = options['--bilingual'] === true;
      const isFileMode = rawTarget.toLowerCase().endsWith('.json');
      let targetDir;
      let draftPath;
      let suitePath;
      let bilingualPath = null;
      if (isFileMode) {
        draftPath = rawTarget;
        suitePath = rawTarget.replace(/\.json$/i, '.test.json');
        if (bilingual) bilingualPath = rawTarget.replace(/\.json$/i, '.zh-CN.json');
        targetDir = path.dirname(draftPath);
      } else {
        let dirStat = null;
        try { dirStat = await fs.promises.lstat(rawTarget); } catch { /* does not exist yet */ }
        if (dirStat && !dirStat.isDirectory()) {
          await emitInit({
            status: 'save_failed',
            code: 'KDNA_OUTPUT_EXISTS',
            existing_files: [rawTarget],
            action_authorized: false,
            creation_accepted: false,
          });
          return 1;
        }
        targetDir = rawTarget;
        draftPath = path.join(targetDir, 'draft.json');
        suitePath = path.join(targetDir, 'suite.test.json');
        if (bilingual) bilingualPath = path.join(targetDir, 'draft.zh-CN.json');
      }

      const plannedPaths = [draftPath, suitePath, ...(bilingualPath ? [bilingualPath] : [])];
      const existingFiles = [];
      for (const p of plannedPaths) {
        try {
          await fs.promises.lstat(p);
          existingFiles.push(p);
        } catch { /* absent */ }
      }
      if (existingFiles.length > 0) {
        await emitInit({
          status: 'save_failed',
          code: 'KDNA_OUTPUT_EXISTS',
          existing_files: existingFiles,
          action_authorized: false,
          creation_accepted: false,
        });
        return 1;
      }

      const primaryLang = bilingual ? 'en' : initLang;
      const primaryDraft = scaffoldDraft(initMode, { lang: primaryLang, example: true, template: initTemplate });
      const sharedUid = primaryDraft.asset?.asset_uid || `uid:${primaryDraft.asset.id}`;
      primaryDraft.asset.asset_uid = sharedUid;

      let zhDraft = null;
      if (bilingual) {
        zhDraft = scaffoldDraft(initMode, { lang: 'zh', example: true, template: initTemplate });
        zhDraft.asset.asset_uid = sharedUid;
      }

      const suiteDoc = buildStarterTestSuite(primaryDraft);
      const { validateTestSuite } = getTestSuite();
      const suiteCheck = validateTestSuite(suiteDoc);
      if (!suiteCheck.ok) {
        await emitInit({
          status: 'rejected',
          code: 'KDNA_TEST_SUITE_INVALID',
          diagnostics: suiteCheck.diagnostics,
          action_authorized: false,
          creation_accepted: false,
        });
        return 1;
      }

      try {
        await fs.promises.mkdir(targetDir, { recursive: true });
      } catch {
        await emitInit({ status: 'save_failed', code: 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false });
        return 1;
      }

      const toWrite = [
        { role: 'draft', file: draftPath, value: primaryDraft },
        ...(bilingualPath && zhDraft ? [{ role: 'draft_zh_cn', file: bilingualPath, value: zhDraft }] : []),
        { role: 'test_suite', file: suitePath, value: suiteDoc },
      ];
      const writtenFiles = [];
      try {
        for (const item of toWrite) {
          const bytes = Buffer.from(JSON.stringify(item.value, null, 2) + '\n', 'utf8');
          await saveNewAsset(item.file, bytes, assertActive);
          writtenFiles.push({
            role: item.role,
            file: item.file,
            bytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          });
        }
      } catch (error) {
        assertActive();
        await emitInit({
          status: 'save_failed',
          code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED',
          action_authorized: false,
          creation_accepted: false,
        });
        return 1;
      }

      const sampleOutKdna = path.join(targetDir, `${primaryDraft.asset.id}.kdna`);
      const payload = {
        status: 'saved',
        mode: isFileMode ? 'file' : 'directory',
        asset_id: primaryDraft.asset.id.startsWith('asset:') ? primaryDraft.asset.id : `asset:${primaryDraft.asset.id}`,
        asset_uid: sharedUid,
        version: primaryDraft.asset.version,
        bilingual,
        suite_schema: suiteDoc.schema,
        judgment_ids: primaryDraft.judgments.map(j => j.id),
        files: writtenFiles,
        next_steps: `kdna create --draft ${draftPath} --output ${sampleOutKdna} && kdna test ${sampleOutKdna} --suite ${suitePath}`,
        action_authorized: false,
        creation_accepted: false,
      };
      await emitInit(payload);
      return 0;
    }
    const draft = scaffoldDraft(initMode, { lang: initLang, example: options['--example'] === true, template: initTemplate });
    if (options['--output'] !== undefined) return saveJson(options['--output'], draft);
    await write(JSON.stringify(draft, null, 2) + '\n');
    return 0;
  }
  if (command === 'compile') {
    const compileHuman = resolveHumanDefault(options, stdoutIsTTY);
    const loaded = await readJson(file);
    if (loaded.error) return loaded.error;
    let authored;
    try { authored = compileDraft(loaded.value); }
    catch (error) {
      if (error?.message !== 'KDNA_DRAFT_INVALID') throw error;
      const rej = { status: 'rejected', code: 'KDNA_DRAFT_INVALID', diagnostics: error.diagnostics ?? [], action_authorized: false, creation_accepted: false };
      if (compileHuman) await write(renderRejectionHuman('compile', rej, { noWrap }));
      else await emit(rej);
      return 1;
    }
    if (options['--output'] !== undefined) {
      const bytes = Buffer.from(JSON.stringify(authored, null, 2) + '\n');
      try { await saveNewAsset(options['--output'], bytes, assertActive); }
      catch (error) {
        assertActive();
        const failObj = { status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false };
        if (compileHuman) await write(renderRejectionHuman('compile', failObj, { noWrap }));
        else await emit(failObj);
        return 1;
      }
      const savedObj = { status: 'saved', output: { file: options['--output'], bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, judgment_count: authored.payload?.judgments?.length ?? 0, action_authorized: false, creation_accepted: false };
      if (compileHuman) await write(renderCompileHuman(savedObj, { noWrap }));
      else await emit(savedObj);
      return 0;
    }
    if (compileHuman) await write(renderCompileHuman(authored, { noWrap }));
    else await write(JSON.stringify(authored, null, 2) + '\n');
    return 0;
  }
  if (command === 'validate-input') {
    const loaded = await readJson(file);
    if (loaded.error) return loaded.error;
    const checked = await validateWithCore(loaded.value);
    const unwrapped = loaded.value?.status === 'source_opened' && loaded.value?.edits ? loaded.value.edits : loaded.value;
    const craftCheck = checked.status === 'valid' ? evaluateCraftChecks(unwrapped, { allowRead: true }) : null;
    const tiers = checked.status === 'valid'
      ? {
          FORMAT_VALID: true,
          CRAFT_CHECKED: craftCheck.error_count === 0 ? 'passed' : 'failed',
          HUMAN_APPROVED: 'not_evaluated',
        }
      : { FORMAT_VALID: false, CRAFT_CHECKED: 'not_evaluated', HUMAN_APPROVED: 'not_evaluated' };
    const payload = {
      ...checked,
      tiers,
      ...(craftCheck ? { craft_check: craftCheck } : {}),
      action_authorized: false,
      creation_accepted: false,
    };
    if (resolveHumanDefault(options, stdoutIsTTY)) await write(renderValidateInputHuman(payload));
    else await emit(payload);
    return checked.status === 'valid' ? 0 : 1;
  }
  if (command === 'create') {
    const createHuman = resolveHumanDefault(options, stdoutIsTTY);
    const emitCreate = async obj => {
      if (createHuman) await write(renderCreateHuman(obj, { noWrap }));
      else await emit(obj);
    };
    let input;
    let draftCraftCheck = null;
    if (options['--draft'] !== undefined) {
      const loaded = await readJson(options['--draft']);
      if (loaded.error) return loaded.error;
      // A scaffold that still carries its placeholder text is flagged here so it
      // cannot become an asset by accident; compile alone tolerates it.
      const checked = validateInput(loaded.value);
      if (checked.status !== 'valid') {
        await emitCreate({ status: 'rejected', code: 'KDNA_DRAFT_INVALID', diagnostics: checked.diagnostics, action_authorized: false, creation_accepted: false });
        return 1;
      }
      draftCraftCheck = evaluateCraftChecks(loaded.value, { allowRead: true });
      try { input = compileDraft(loaded.value); }
      catch (error) {
        if (error?.message !== 'KDNA_DRAFT_INVALID') throw error;
        await emitCreate({ status: 'rejected', code: 'KDNA_DRAFT_INVALID', diagnostics: error.diagnostics ?? [], action_authorized: false, creation_accepted: false });
        return 1;
      }
    } else {
      try { input = await readAuthoredInput(file); }
      catch (error) {
        try {
          const rawProbe = await readBoundedFile(file, 20 * 1024 * 1024, 'KDNA_AUTHORED_INPUT_INVALID', assertActive);
          const parsedProbe = parseJsonBytes(rawProbe);
          if (isDoubleSerializedJsonString(parsedProbe)) {
            return rejectDoubleSerialized(file, { human: createHuman, commandName: 'create' });
          }
        } catch { /* fall through to standard authored input error */ }
        return unavailable('KDNA_AUTHORED_INPUT_INVALID', error?.diagnostic ?? null, { human: createHuman, commandName: 'create', noWrap });
      }
    }
    const authoredProtection = inspectAuthoredProtection(input);
    const explicitCompression = options['--uncompressed'] === true ? 'none' : options['--compression'];
    const compression = explicitCompression !== undefined
      ? explicitCompression
      : (authoredProtection.protected ? 'none' : 'rfc0024-tier1');
    const allowCompressedProtected = options['--allow-compressed-protected'] === true;
    const protectedCompressionRejection = (reasons, stage) => ({
      status: 'rejected',
      code: 'KDNA_COMPRESSION_PROTECTED_CONTAINER',
      compression,
      protected_reasons: reasons,
      protected_stage: stage,
      diagnostic: {
        field: '--compression',
        value: compression,
        reason: 'protected_container_compression_refused',
        protected_reasons: reasons,
        hint: 'RFC-0024 Tier-0/Tier-1 compression is not supported by the shipped macOS Reader and iOS unlock paths for protected containers (they reject ZIP member method != 0). Omit --compression (protected containers default to none) or pass --uncompressed / --compression none; pass --allow-compressed-protected only when every consumer supports compressed protected containers.',
      },
      action_authorized: false,
      creation_accepted: false,
    });
    if (compression !== 'none' && !allowCompressedProtected) {
      if (authoredProtection.protected) {
        await emitCreate(protectedCompressionRejection(authoredProtection.reasons, 'authored_input'));
        return 1;
      }
    }
    const { admitNativeCreationRequest, createNativeCreationAuthority, createSectionAssetNode } = getCreationNode();
    const request = admitNativeCreationRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, operation: 'create_public_asset', timeout_ms: 60000 });
    if (request.status !== 'admitted_request') { await emitCreate(request); return 1; }
    const authority = createNativeCreationAuthority(() => true);
    assertActive();
    let produced = await createSectionAssetNode(input, request.request, authority, { compression });
    const compressionUnsupportedRejection = (reasonDetail) => {
      let coreVersion = null;
      try { coreVersion = require('@aikdna/kdna-core/package.json').version ?? null; } catch { coreVersion = null; }
      return {
        status: 'rejected',
        code: 'KDNA_COMPRESSION_UNSUPPORTED',
        compression,
        ...(coreVersion ? { core_version: coreVersion } : {}),
        diagnostic: {
          field: '--compression',
          value: compression,
          reason: reasonDetail,
          ...(coreVersion ? { current_core_version: coreVersion } : {}),
          required_capability: compression === 'rfc0024-tier1'
            ? 'RFC-0024 Tier-1 frame compression (strict-cbor-frames-compressed/1)'
            : 'RFC-0024 Tier-0 outer-entry DEFLATE (method 8)',
          hint: `The bound @aikdna/kdna-core${coreVersion ? '@' + coreVersion : ''} writer does not support RFC-0024 "${compression}". Pass --uncompressed (or --compression none) or upgrade @aikdna/kdna-core to a release supporting RFC-0024 compression.`,
        },
        action_authorized: false,
        creation_accepted: false,
      };
    };
    if (produced.status !== 'produced') {
      if (compression !== 'none' && (produced.diagnostic?.code === 'SOURCE_CAPABILITY_UNAVAILABLE' || produced.core?.code === 'READ_CORE_CAPABILITY_UNAVAILABLE')) {
        await emitCreate(compressionUnsupportedRejection('core_rfc0024_capability_unavailable'));
        return 1;
      }
      const guidance = authoringGuidance(input, produced);
      // Field-level hints are a presentation aid beside the Core diagnostic,
      // never a replacement for it.
      let inputDiagnostics = null;
      try { const checked = validateInput(input); if (checked.status === 'invalid') inputDiagnostics = checked.diagnostics; } catch { inputDiagnostics = null; }
      await emitCreate({ ...produced, ...(guidance ? { guidance } : {}), ...(inputDiagnostics ? { input_diagnostics: inputDiagnostics } : {}) });
      return 1;
    }
    if (compression !== 'none' && !allowCompressedProtected) {
      const containerProtection = inspectContainerProtection(produced.bytes);
      if (containerProtection.protected) {
        await emitCreate(protectedCompressionRejection(containerProtection.reasons, 'produced_container'));
        return 1;
      }
    }
    if (compression !== 'none') {
      const verified = verifyRfc0024Container(produced.bytes, compression);
      if (!verified.ok) {
        await emitCreate(compressionUnsupportedRejection(verified.reason));
        return 1;
      }
    }
    let checksumsInfo = null;
    if (options['--no-checksums'] !== true) {
      const refreshed = await refreshContainerChecksums(produced.bytes, assertActive, { compression, allowCompressedProtected });
      assertActive();
      if (refreshed.status !== 'produced') {
        await emitCreate({ status: 'rejected', code: 'KDNA_SOURCE_CHECKSUMS_REFRESH_FAILED', stage: refreshed.stage, core: refreshed.core ?? null, action_authorized: false, creation_accepted: false });
        return 1;
      }
      const updatedEvidence = produced.evidence ? {
        ...produced.evidence,
        output: {
          ...(produced.evidence.output ?? {}),
          ...refreshed.output_digests,
        },
      } : produced.evidence;
      produced = { ...produced, bytes: refreshed.bytes, evidence: updatedEvidence };
      checksumsInfo = { status: 'generated', entry: CHECKSUMS_ENTRY, signed: false, self_check: 'accepted' };
    }
    if (compression !== 'none') {
      const verifiedFinal = verifyRfc0024Container(produced.bytes, compression);
      if (!verifiedFinal.ok) {
        await emitCreate(compressionUnsupportedRejection(verifiedFinal.reason));
        return 1;
      }
    }
    let saved;
    try { saved = await saveNewAsset(options['--output'], produced.bytes, assertActive); }
    catch (error) { await emitCreate({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }); return 1; }
    const revisionGuidance = buildRevisionGuidance({
      version: input?.manifest?.version,
      lineage: input?.manifest?.lineage,
      command: 'create',
      historyCount: Array.isArray(input?.payload?.revisions) ? input.payload.revisions.length : 0,
    });
    await emitCreate({
      status: 'saved',
      output: { file: options['--output'], bytes: produced.bytes.length, sha256: createHash('sha256').update(produced.bytes).digest('hex'), cleanup: saved.cleanup },
      ...(compression !== 'none' ? { compression } : {}),
      ...(checksumsInfo ? { checksums: checksumsInfo } : {}),
      evidence: produced.evidence,
      states: independentStates(),
      ...(revisionGuidance ? { revision_guidance: revisionGuidance } : {}),
      ...(draftCraftCheck ? {
        tiers: {
          FORMAT_VALID: true,
          CRAFT_CHECKED: draftCraftCheck.error_count === 0 ? 'passed' : 'failed',
          HUMAN_APPROVED: 'not_evaluated',
        },
        craft_check: {
          tier: draftCraftCheck.tier,
          contract: draftCraftCheck.contract,
          contract_version: draftCraftCheck.contract_version,
          status: draftCraftCheck.status,
          error_count: draftCraftCheck.error_count,
          warning_count: draftCraftCheck.warning_count,
          errors: draftCraftCheck.errors.slice(0, 20),
          warnings: draftCraftCheck.warnings.slice(0, 20),
        },
      } : {}),
      action_authorized: false,
      creation_accepted: false,
      adoption: 'not_observed',
    });
    return 0;
  }
  if (command === 'draft-patch') {
    const patchHuman = resolveHumanDefault(options, stdoutIsTTY);
    const emitPatch = async (obj, renderer = renderDraftPatchHuman) => (
      patchHuman ? write(renderer(obj, { noWrap }) + '\n') : emit(obj)
    );
    const inPlace = options['--in-place'] === true;
    const dryRun = options['--dry-run'] === true;
    const autoLineage = options['--auto-lineage'] === true;
    const allowShrink = options['--allow-shrink'] === true;
    const allowDropBrake = options['--allow-drop-brake'] === true;
    const maxShrinkPct = options['--max-shrink-pct'] !== undefined ? Number(options['--max-shrink-pct']) : undefined;
    const targetPath = inPlace ? file : options['--output'];
    if (inPlace && !dryRun) {
      const dirCheck = await checkDirectoryChainNoSymlinks(path.dirname(file));
      if (!dirCheck.ok && dirCheck.reason === 'symlink_ancestor') {
        const failObj = { status: 'save_failed', code: 'KDNA_IN_PLACE_SYMLINK_REFUSED', action_authorized: false, creation_accepted: false };
        await emitPatch(failObj, r => renderRejectionHuman('draft-patch', r, { noWrap }).trimEnd());
        return 1;
      }
      let preStat = null;
      try { preStat = await fs.promises.lstat(file); } catch { /* handled by readJson below */ }
      if (preStat && preStat.isSymbolicLink()) {
        const failObj = { status: 'save_failed', code: 'KDNA_IN_PLACE_SYMLINK_REFUSED', action_authorized: false, creation_accepted: false };
        await emitPatch(failObj, r => renderRejectionHuman('draft-patch', r, { noWrap }).trimEnd());
        return 1;
      }
    }
    const loadedDraft = await readJson(file);
    if (loadedDraft.error) return loadedDraft.error;
    const loadedPatch = await readJson(options['--patch']);
    if (loadedPatch.error) return loadedPatch.error;
    const patched = applyDraftPatch(loadedDraft.value, loadedPatch.value, {
      autoLineage,
      dryRun,
      allowShrink,
      allowDropBrake,
      ...(maxShrinkPct !== undefined ? { maxShrinkPct } : {}),
    });
    if (patched.status !== 'ready') {
      if (patched.code === 'KDNA_PATCH_REGRESSION_GUARD') {
        const guardObj = {
          status: 'error',
          code: 'KDNA_PATCH_REGRESSION_GUARD',
          message: patched.message,
          violations: patched.violations,
          ...(patched.shrink_audit ? { shrink_audit: patched.shrink_audit } : {}),
          ...(patched.regression_overrides ? { regression_overrides: patched.regression_overrides } : {}),
          action_authorized: false,
        };
        await emitPatch(guardObj, renderDraftPatchHuman);
        return 1;
      }
      const rej = { ...patched, action_authorized: false, creation_accepted: false };
      await emitPatch(rej, r => renderRejectionHuman('draft-patch', r, { noWrap }).trimEnd());
      return 1;
    }
    const revisionGuidance = buildRevisionGuidance({
      version: patched.draft?.asset?.version,
      previousVersion: loadedDraft.value?.asset?.version ?? null,
      lineage: patched.draft?.asset?.lineage,
      command: 'draft-patch',
    });
    if (dryRun) {
      const rawId = patched.draft?.asset?.id;
      const assetSummary = {
        asset_id: typeof rawId === 'string' && rawId.trim()
          ? (rawId.startsWith('asset:') ? rawId : `asset:${rawId}`)
          : null,
        ...(patched.draft?.asset?.asset_uid ? { asset_uid: patched.draft.asset.asset_uid } : {}),
        version: patched.draft?.asset?.version ?? null,
      };
      const dryRunObj = {
        status: 'dry_run',
        written: false,
        format: DRAFT_FORMAT,
        asset: assetSummary,
        ...(patched.applied_proposal_id ? { applied_proposal_id: patched.applied_proposal_id } : {}),
        ...(patched.auto_lineage_added ? { auto_lineage_added: patched.auto_lineage_added } : {}),
        ...(revisionGuidance ? { revision_guidance: revisionGuidance } : {}),
        judgment_count: patched.draft.judgments.length,
        changed_judgment_ids: patched.changed_judgment_ids,
        affected_by_change: patched.affected_by_change,
        shrink_audit: patched.shrink_audit,
        field_changes: patched.field_changes ?? [],
        ...(patched.regression_overrides ? { regression_overrides: patched.regression_overrides } : {}),
        advisories: patched.advisories ?? [],
        action_authorized: false,
      };
      await emitPatch(dryRunObj);
      return 0;
    }
    const outBytes = Buffer.from(JSON.stringify(patched.draft, null, 2) + '\n');
    let saved;
    try {
      saved = inPlace
        ? await saveInPlaceAtomic(targetPath, outBytes, assertActive, { mode: 0o600 })
        : await saveNewAsset(targetPath, outBytes, assertActive, { mode: 0o600 });
    } catch (error) {
      assertActive();
      const errCode = error?.code === 'KDNA_IN_PLACE_SYMLINK_REFUSED'
        ? 'KDNA_IN_PLACE_SYMLINK_REFUSED'
        : (error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED');
      const failObj = { status: 'save_failed', code: errCode, action_authorized: false, creation_accepted: false };
      await emitPatch(failObj, r => renderRejectionHuman('draft-patch', r, { noWrap }).trimEnd());
      return 1;
    }
    const resultObj = {
      status: 'saved',
      format: DRAFT_FORMAT,
      ...(inPlace ? { in_place: true } : {}),
      ...(patched.applied_proposal_id ? { applied_proposal_id: patched.applied_proposal_id } : {}),
      ...(patched.auto_lineage_added ? { auto_lineage_added: patched.auto_lineage_added } : {}),
      ...(revisionGuidance ? { revision_guidance: revisionGuidance } : {}),
      output: { file: targetPath, bytes: outBytes.length, sha256: createHash('sha256').update(outBytes).digest('hex'), cleanup: saved.cleanup },
      judgment_count: patched.draft.judgments.length,
      changed_judgment_ids: patched.changed_judgment_ids,
      affected_by_change: patched.affected_by_change,
      shrink_audit: patched.shrink_audit,
      field_changes: patched.field_changes ?? [],
      ...(patched.regression_overrides ? { regression_overrides: patched.regression_overrides } : {}),
      advisories: patched.advisories,
      action_authorized: false,
      creation_accepted: false,
    };
    await emitPatch(resultObj);
    return 0;
  }
  if (command === 'triage-apply') {
    const triageHuman = resolveHumanDefault(options, stdoutIsTTY);
    const emitTriage = async (obj, renderer = renderTriageApplyHuman) => (
      triageHuman ? write(renderer(obj, { noWrap }) + '\n') : emit(obj)
    );
    const emitPatchMode = options['--emit-patch'] === true;
    const dryRun = options['--dry-run'] === true;
    const allowShrink = options['--allow-shrink'] === true;
    const allowDropBrake = options['--allow-drop-brake'] === true;

    const loadedDraft = await readJson(file);
    if (loadedDraft.error) return loadedDraft.error;

    let decisionsRaw;
    try {
      const decBytes = await readBoundedFile(options['--decisions'], 20 * 1024 * 1024, 'KDNA_TRIAGE_DECISIONS_INVALID', assertActive);
      assertActive();
      decisionsRaw = parseJsonBytes(decBytes);
      if (isDoubleSerializedJsonString(decisionsRaw)) {
        const rej = {
          status: 'rejected',
          ok: false,
          code: 'KDNA_TRIAGE_DECISIONS_INVALID',
          file: options['--decisions'],
          reason: 'double_serialized_json_string',
          human_approval_required: true,
          action_authorized: false,
        };
        await emitTriage(rej, r => renderRejectionHuman('triage-apply', r, { noWrap }).trimEnd());
        return 2;
      }
    } catch (error) {
      assertActive();
      const rej = {
        status: 'rejected',
        ok: false,
        code: 'KDNA_TRIAGE_DECISIONS_INVALID',
        file: options['--decisions'],
        reason: error?.diagnostic?.reason ?? 'unreadable_or_invalid_json',
        ...(error?.diagnostic ? { diagnostic: error.diagnostic } : {}),
        human_approval_required: true,
        action_authorized: false,
      };
      await emitTriage(rej, r => renderRejectionHuman('triage-apply', r, { noWrap }).trimEnd());
      return 2;
    }

    const applied = applyTriageDecisionsToDraft(loadedDraft.value, decisionsRaw, {
      allowShrink,
      allowDropBrake,
      dryRun: true,
    });

    if (applied.status !== 'ready') {
      if (applied.code === 'KDNA_TRIAGE_DECISIONS_INVALID') {
        await emitTriage(applied, r => renderRejectionHuman('triage-apply', r, { noWrap }).trimEnd());
        return 2;
      }
      if (applied.code === 'KDNA_PATCH_REGRESSION_GUARD') {
        const guardObj = {
          status: 'error',
          code: 'KDNA_PATCH_REGRESSION_GUARD',
          message: applied.message,
          violations: applied.violations,
          ...(applied.shrink_audit ? { shrink_audit: applied.shrink_audit } : {}),
          ...(applied.regression_overrides ? { regression_overrides: applied.regression_overrides } : {}),
          triage_summary: applied.triage_summary,
          triage_audit: applied.triage_audit,
          human_approval_required: true,
          action_authorized: false,
        };
        await emitTriage(guardObj, renderTriageApplyHuman);
        return 1;
      }
      const rej = { ...applied, human_approval_required: true, action_authorized: false };
      await emitTriage(rej, r => renderRejectionHuman('triage-apply', r, { noWrap }).trimEnd());
      return 1;
    }

    if (dryRun) {
      const dryObj = {
        status: 'dry_run',
        written: false,
        mode: emitPatchMode ? 'emit_patch' : 'apply',
        format: emitPatchMode ? DRAFT_PATCH_FORMAT_11 : DRAFT_FORMAT,
        judgment_count: applied.draft.judgments.length,
        changed_judgment_ids: applied.changed_judgment_ids,
        affected_by_change: applied.affected_by_change,
        triage_summary: applied.triage_summary,
        triage_audit: applied.triage_audit,
        shrink_audit: applied.shrink_audit,
        field_changes: applied.field_changes ?? [],
        ...(applied.regression_overrides ? { regression_overrides: applied.regression_overrides } : {}),
        ...(emitPatchMode ? { patch: applied.patch } : {}),
        human_approval_required: true,
        action_authorized: false,
      };
      await emitTriage(dryObj);
      return 0;
    }

    if (emitPatchMode) {
      if (options['--output'] === undefined) {
        if (triageHuman) {
          await write(renderTriageApplyHuman({
            status: 'emitted',
            mode: 'emit_patch',
            format: DRAFT_PATCH_FORMAT_11,
            judgment_count: applied.draft.judgments.length,
            changed_judgment_ids: applied.changed_judgment_ids,
            triage_summary: applied.triage_summary,
            triage_audit: applied.triage_audit,
            ...(applied.regression_overrides ? { regression_overrides: applied.regression_overrides } : {}),
            human_approval_required: true,
            action_authorized: false,
          }, { noWrap }) + '\n');
        } else {
          await emit(applied.patch);
        }
        return 0;
      }
      const patchBytes = Buffer.from(JSON.stringify(applied.patch, null, 2) + '\n', 'utf8');
      let saved;
      try {
        saved = await saveNewAsset(options['--output'], patchBytes, assertActive, { mode: 0o600 });
      } catch (error) {
        assertActive();
        const failObj = { status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', human_approval_required: true, action_authorized: false };
        await emitTriage(failObj, r => renderRejectionHuman('triage-apply', r, { noWrap }).trimEnd());
        return 1;
      }
      await emitTriage({
        status: 'saved',
        mode: 'emit_patch',
        format: DRAFT_PATCH_FORMAT_11,
        output: { file: options['--output'], bytes: patchBytes.length, sha256: createHash('sha256').update(patchBytes).digest('hex'), cleanup: saved.cleanup },
        judgment_count: applied.draft.judgments.length,
        changed_judgment_ids: applied.changed_judgment_ids,
        triage_summary: applied.triage_summary,
        triage_audit: applied.triage_audit,
        shrink_audit: applied.shrink_audit,
        ...(applied.regression_overrides ? { regression_overrides: applied.regression_overrides } : {}),
        human_approval_required: true,
        action_authorized: false,
      });
      return 0;
    }

    const outBytes = Buffer.from(JSON.stringify(applied.draft, null, 2) + '\n', 'utf8');
    let saved;
    try {
      saved = await saveNewAsset(options['--output'], outBytes, assertActive, { mode: 0o600 });
    } catch (error) {
      assertActive();
      const failObj = { status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', human_approval_required: true, action_authorized: false };
      await emitTriage(failObj, r => renderRejectionHuman('triage-apply', r, { noWrap }).trimEnd());
      return 1;
    }
    await emitTriage({
      status: 'saved',
      mode: 'apply',
      format: DRAFT_FORMAT,
      output: { file: options['--output'], bytes: outBytes.length, sha256: createHash('sha256').update(outBytes).digest('hex'), cleanup: saved.cleanup },
      judgment_count: applied.draft.judgments.length,
      changed_judgment_ids: applied.changed_judgment_ids,
      affected_by_change: applied.affected_by_change,
      triage_summary: applied.triage_summary,
      triage_audit: applied.triage_audit,
      shrink_audit: applied.shrink_audit,
      field_changes: applied.field_changes ?? [],
      ...(applied.regression_overrides ? { regression_overrides: applied.regression_overrides } : {}),
      advisories: applied.advisories,
      human_approval_required: true,
      action_authorized: false,
    });
    return 0;
  }
  if (command === 'attribution-check' || command === 'proposal-check' || command === 'proposal-pack') {
    const sidecarHuman = resolveHumanDefault(options, stdoutIsTTY);
    const readSidecarJson = async (targetPath) => {
      let bytes;
      try {
        bytes = await readBoundedFile(targetPath, 20 * 1024 * 1024, 'KDNA_AUTHORED_INPUT_INVALID', assertActive);
      } catch {
        assertActive();
        return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', { file: targetPath, reason: 'unreadable_or_over_limit' }, { human: sidecarHuman, commandName: command, noWrap }) };
      }
      try {
        return { value: parseJsonBytes(bytes) };
      } catch (error) {
        return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', error?.diagnostic ?? { file: targetPath, reason: 'not_json' }, { human: sidecarHuman, commandName: command, noWrap }) };
      }
    };
    const loadReceiptFiles = async (rawReceiptOpt) => {
      if (rawReceiptOpt === undefined) return { receipts: undefined };
      const receiptPaths = rawReceiptOpt.split(',').map(p => p.trim());
      if (receiptPaths.length === 0 || receiptPaths.some(p => p === '')) {
        return {
          error: unavailable('KDNA_ARGUMENT_INVALID', {
            flag: '--receipt',
            value: rawReceiptOpt,
            reason: 'empty_receipt_path',
            hint: 'Provide comma-separated or repeated JSON/JSONL read receipt file paths.',
          }, { human: sidecarHuman, commandName: command, noWrap }),
        };
      }
      const receipts = [];
      for (const rp of receiptPaths) {
        let bytes;
        try {
          bytes = await readBoundedFile(rp, 20 * 1024 * 1024, 'KDNA_AUTHORED_INPUT_INVALID', assertActive);
        } catch {
          assertActive();
          return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', { file: rp, reason: 'unreadable_or_over_limit' }, { human: sidecarHuman, commandName: command, noWrap }) };
        }
        try {
          const single = parseJsonBytes(bytes);
          if (Array.isArray(single)) receipts.push(...single);
          else receipts.push(single);
        } catch {
          const lines = bytes.toString('utf8').split('\n').map(l => l.trim()).filter(Boolean);
          if (lines.length === 0) {
            return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', { file: rp, reason: 'not_json' }, { human: sidecarHuman, commandName: command, noWrap }) };
          }
          for (const line of lines) {
            try {
              const parsedLine = parseJsonBytes(Buffer.from(line, 'utf8'));
              receipts.push(parsedLine);
            } catch {
              return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', { file: rp, reason: 'not_json' }, { human: sidecarHuman, commandName: command, noWrap }) };
            }
          }
        }
      }
      return { receipts };
    };

    if (command === 'attribution-check') {
      const loaded = await readSidecarJson(file);
      if (loaded.error) return loaded.error;
      const loadedReceipts = await loadReceiptFiles(options['--receipt']);
      if (loadedReceipts.error) return loadedReceipts.error;
      const checked = validateAttributionTrace(loaded.value, loadedReceipts.receipts);
      const { resolved_events: _omitted, ...publicRes } = checked;
      if (sidecarHuman) await write(renderAttributionCheckHuman(publicRes, { noWrap }) + '\n');
      else await emit(publicRes);
      return publicRes.status === 'valid' ? 0 : 1;
    }

    if (command === 'proposal-check') {
      const loaded = await readSidecarJson(file);
      if (loaded.error) return loaded.error;
      const checked = validateProposalEnvelope(loaded.value);
      if (sidecarHuman) await write(renderProposalCheckHuman(checked, { noWrap }) + '\n');
      else await emit(checked);
      return checked.status === 'valid' ? 0 : 1;
    }

    const emitPack = async (obj, renderer = renderProposalPackHuman) => (
      sidecarHuman ? write(renderer(obj, { noWrap }) + '\n') : emit(obj)
    );
    const loadedTrace = await readSidecarJson(options['--from-attribution']);
    if (loadedTrace.error) return loadedTrace.error;
    const loadedReceipts = await loadReceiptFiles(options['--receipt']);
    if (loadedReceipts.error) return loadedReceipts.error;
    const compiled = compileProposalsFromAttribution(loadedTrace.value, { receipts: loadedReceipts.receipts });
    if (compiled.status !== 'ready') {
      await emitPack(compiled);
      return 1;
    }
    if (compiled.proposal_count === 0) {
      await emitPack({
        status: 'no_actionable_events',
        trace_id: compiled.trace_id,
        proposal_count: 0,
        outputs: [],
        auto_apply_allowed: false,
        action_authorized: false,
        creation_accepted: false,
      });
      return 0;
    }
    const outTarget = options['--output'];
    const outputs = [];
    if (outTarget.endsWith('.json')) {
      if (compiled.proposals.length > 1) {
        return unavailable('KDNA_ARGUMENT_INVALID', {
          flag: '--output',
          value: outTarget,
          reason: 'multiple_proposals_require_output_directory',
          proposal_count: compiled.proposals.length,
          hint: 'This attribution trace compiles proposals for multiple base assets; pass an output directory instead of a single .json file.',
        }, { human: sidecarHuman, commandName: 'proposal-pack', noWrap });
      }
      const proposal = compiled.proposals[0];
      const bytes = Buffer.from(JSON.stringify(proposal, null, 2) + '\n', 'utf8');
      let saved;
      try {
        saved = await saveNewAsset(outTarget, bytes, assertActive, { mode: 0o600 });
      } catch (error) {
        assertActive();
        await emitPack({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false });
        return 1;
      }
      outputs.push({
        file: outTarget,
        proposal_id: proposal.proposal_id,
        asset_id: proposal.base_asset.asset_id,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        mode: '0600',
        cleanup: saved.cleanup,
      });
    } else {
      let existingDirStat = null;
      try { existingDirStat = await fs.promises.lstat(outTarget); }
      catch (err) {
        if (err?.code !== 'ENOENT') {
          await emitPack({ status: 'save_failed', code: 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false });
          return 1;
        }
      }
      if (existingDirStat && (existingDirStat.isSymbolicLink() || !existingDirStat.isDirectory())) {
        await emitPack({ status: 'save_failed', code: 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false });
        return 1;
      }
      try {
        await fs.promises.mkdir(outTarget, { recursive: true, mode: 0o700 });
        const afterStat = await fs.promises.lstat(outTarget);
        if (afterStat.isSymbolicLink() || !afterStat.isDirectory()) throw new Error('KDNA_SAVE_FAILED');
      } catch {
        assertActive();
        await emitPack({ status: 'save_failed', code: 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false });
        return 1;
      }
      for (const proposal of compiled.proposals) {
        const rawSlug = String(proposal.proposal_id || 'proposal').replace(/[^A-Za-z0-9._-]+/g, '-');
        let sStart = 0;
        while (sStart < rawSlug.length && (rawSlug[sStart] === '.' || rawSlug[sStart] === '-')) sStart++;
        let sEnd = rawSlug.length;
        while (sEnd > sStart && (rawSlug[sEnd - 1] === '.' || rawSlug[sEnd - 1] === '-')) sEnd--;
        const safeId = sEnd > sStart ? rawSlug.slice(sStart, sEnd) : 'proposal';
        const propPath = path.join(outTarget, `${safeId}.proposal.json`);
        const bytes = Buffer.from(JSON.stringify(proposal, null, 2) + '\n', 'utf8');
        let saved;
        try {
          saved = await saveNewAsset(propPath, bytes, assertActive, { mode: 0o600 });
        } catch (error) {
          assertActive();
          await emitPack({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false });
          return 1;
        }
        outputs.push({
          file: propPath,
          proposal_id: proposal.proposal_id,
          asset_id: proposal.base_asset.asset_id,
          bytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          mode: '0600',
          cleanup: saved.cleanup,
        });
      }
    }
    await emitPack({
      status: 'saved',
      trace_id: compiled.trace_id,
      proposal_count: outputs.length,
      outputs,
      auto_apply_allowed: false,
      action_authorized: false,
      creation_accepted: false,
    });
    return 0;
  }
  if (command === 'propose') {
    const proposeHuman = resolveHumanDefault(options, stdoutIsTTY);
    const emitPropose = async (obj, renderer = renderProposeHuman) => (
      proposeHuman ? write(renderer(obj, { noWrap }) + '\n') : emit(obj)
    );
    const assetPath = options['--asset'] ?? file;
    let assetBytes;
    try {
      assetBytes = await readAssetBytes(assetPath, assertActive);
    } catch {
      assertActive();
      return unavailable('KDNA_ASSET_INPUT_INVALID', {
        value: assetPath,
        reason: 'unreadable_or_not_regular_file',
        hint: 'Pass an explicit regular Container 0.6.0 .kdna file path (symlinks are refused).',
      }, { human: proposeHuman, commandName: 'propose', noWrap });
    }
    assertActive();
    const artifactDigest = 'sha256:' + createHash('sha256').update(assetBytes).digest('hex');
    const outerSummary = getProtect().readUnencryptedManifestSummary(assetBytes);
    if (
      !outerSummary
      || !outerSummary.asset
      || typeof outerSummary.asset.asset_id !== 'string'
      || outerSummary.asset.asset_id.trim() === ''
      || typeof outerSummary.asset.asset_version !== 'string'
      || outerSummary.asset.asset_version.trim() === ''
    ) {
      return unavailable('KDNA_ASSET_INPUT_INVALID', {
        value: assetPath,
        reason: 'missing_or_corrupt_outer_manifest',
        hint: 'Pass a valid Container 0.6.0 .kdna file whose outer kdna.json manifest declares asset_id and version.',
      }, { human: proposeHuman, commandName: 'propose', noWrap });
    }
    const baseAssetId = outerSummary.asset.asset_id.trim();
    const baseAssetUid = typeof outerSummary.asset.asset_uid === 'string' && outerSummary.asset.asset_uid.trim()
      ? outerSummary.asset.asset_uid.trim()
      : undefined;
    const baseAssetVersion = outerSummary.asset.asset_version.trim();
    const isProtectedAsset = Boolean(outerSummary.locked || outerSummary.protection?.locked);

    const parseJsonFlagOrFile = async (flagName, rawVal) => {
      const trimmed = String(rawVal ?? '').trim();
      if (!trimmed) {
        return { error: unavailable('KDNA_ARGUMENT_INVALID', { flag: flagName, value: rawVal, reason: 'empty_json_input' }, { human: proposeHuman, commandName: 'propose', noWrap }) };
      }
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          return { value: parseJsonBytes(Buffer.from(trimmed, 'utf8')) };
        } catch (err) {
          return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', err?.diagnostic ?? { flag: flagName, reason: 'not_json' }, { human: proposeHuman, commandName: 'propose', noWrap }) };
        }
      }
      let rawBytes;
      try {
        rawBytes = trimmed === '-'
          ? await readBoundedStdin(stdin, 2 * 1024 * 1024, 'KDNA_AUTHORED_INPUT_INVALID', assertActive)
          : await readBoundedFile(trimmed, 2 * 1024 * 1024, 'KDNA_AUTHORED_INPUT_INVALID', assertActive);
      } catch {
        assertActive();
        return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', { flag: flagName, file: trimmed, reason: 'unreadable_or_over_limit' }, { human: proposeHuman, commandName: 'propose', noWrap }) };
      }
      try {
        return { value: parseJsonBytes(rawBytes) };
      } catch (err) {
        return { error: unavailable('KDNA_AUTHORED_INPUT_INVALID', err?.diagnostic ?? { flag: flagName, file: trimmed, reason: 'not_json' }, { human: proposeHuman, commandName: 'propose', noWrap }) };
      }
    };

    let operations = null;
    let opsEnvelopeMeta = {};
    if (options['--ops-json'] !== undefined) {
      const loadedOps = await parseJsonFlagOrFile('--ops-json', options['--ops-json']);
      if (loadedOps.error) return loadedOps.error;
      if (Array.isArray(loadedOps.value)) {
        operations = loadedOps.value;
      } else if (loadedOps.value && typeof loadedOps.value === 'object' && Array.isArray(loadedOps.value.operations)) {
        operations = loadedOps.value.operations;
        opsEnvelopeMeta = loadedOps.value;
      } else {
        return unavailable('KDNA_ARGUMENT_INVALID', {
          flag: '--ops-json',
          reason: 'invalid_ops_json_shape',
          hint: '`--ops-json` must be a JSON array of kdna.proposal/1.0.0 operations or an object containing an `operations` array.',
        }, { human: proposeHuman, commandName: 'propose', noWrap });
      }
    } else {
      const opKind = options['--op'];
      const targetId = (options['--judgment-id'] ?? options['--id'])?.trim();
      const opObj = { op: opKind };
      if (options['--section'] !== undefined) opObj.section = options['--section'].trim();
      if (options['--live-fact'] !== undefined) opObj.live_fact = options['--live-fact'];
      if (options['--counterexample'] !== undefined) opObj.counterexample = options['--counterexample'];

      if (opKind === 'add') {
        let judgmentObj = null;
        if (options['--judgment-json'] !== undefined) {
          const loadedJ = await parseJsonFlagOrFile('--judgment-json', options['--judgment-json']);
          if (loadedJ.error) return loadedJ.error;
          if (!loadedJ.value || typeof loadedJ.value !== 'object' || Array.isArray(loadedJ.value)) {
            return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--judgment-json', reason: 'not_an_object', hint: '`--judgment-json` must decode to a JSON judgment object.' }, { human: proposeHuman, commandName: 'propose', noWrap });
          }
          judgmentObj = { ...loadedJ.value };
          if (targetId && !judgmentObj.id) judgmentObj.id = targetId;
        } else {
          if (!targetId) {
            return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--judgment-id', reason: 'missing_required_flag', hint: '`kdna propose --op add` requires `--judgment-json <file|json>` or `--judgment-id <id>` (plus `--focus` / `--statement`).' }, { human: proposeHuman, commandName: 'propose', noWrap });
          }
          judgmentObj = { id: targetId };
          if (options['--focus'] !== undefined) judgmentObj.focus = options['--focus'];
          if (options['--statement'] !== undefined) judgmentObj.statement = options['--statement'];
          if (options['--applies-when'] !== undefined) judgmentObj.applies_when = options['--applies-when'];
          const boundaries = [...(options['--boundary'] ?? []), ...(options['--append-boundary'] ?? [])];
          if (boundaries.length) judgmentObj.boundaries = boundaries;
          const reasons = [
            ...(options['--reason'] !== undefined ? [options['--reason']] : []),
            ...(options['--append-reason'] ?? []),
          ];
          if (reasons.length) judgmentObj.reasons = reasons;
          if (options['--method'] !== undefined) judgmentObj.method = options['--method'];
        }
        opObj.judgment = judgmentObj;
      } else {
        if (!targetId) {
          return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--judgment-id', reason: 'missing_required_flag', hint: `\`kdna propose --op ${opKind}\` requires \`--judgment-id <id>\` (or \`--id <id>\`).` }, { human: proposeHuman, commandName: 'propose', noWrap });
        }
        opObj.id = targetId;
        if (opKind === 'update') {
          let changes = null;
          if (options['--changes-json'] !== undefined) {
            const loadedC = await parseJsonFlagOrFile('--changes-json', options['--changes-json']);
            if (loadedC.error) return loadedC.error;
            if (!loadedC.value || typeof loadedC.value !== 'object' || Array.isArray(loadedC.value)) {
              return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--changes-json', reason: 'not_an_object', hint: '`--changes-json` must decode to a JSON object.' }, { human: proposeHuman, commandName: 'propose', noWrap });
            }
            changes = { ...loadedC.value };
          }
          if (options['--focus'] !== undefined || options['--statement'] !== undefined || options['--applies-when'] !== undefined) {
            changes = { ...(changes ?? {}) };
            if (options['--focus'] !== undefined) changes.focus = options['--focus'];
            if (options['--statement'] !== undefined) changes.statement = options['--statement'];
            if (options['--applies-when'] !== undefined) changes.applies_when = options['--applies-when'];
          }
          if (changes && Object.keys(changes).length > 0) opObj.changes = changes;
          const appBounds = [...(options['--append-boundary'] ?? []), ...(options['--boundary'] ?? [])];
          if (appBounds.length > 0) opObj.append_boundaries = appBounds;
          const appReasons = [
            ...(options['--append-reason'] ?? []),
            ...(options['--reason'] !== undefined ? [options['--reason']] : []),
          ];
          if (appReasons.length > 0) opObj.append_reasons = appReasons;
        } else {
          if (options['--statement'] !== undefined) opObj.statement = options['--statement'];
          if (options['--reason'] !== undefined) opObj.reason = options['--reason'];
          if (options['--superseded-by'] !== undefined) {
            const sup = options['--superseded-by'].split(',').map(s => s.trim()).filter(Boolean);
            opObj.superseded_by = sup.length === 1 ? sup[0] : sup;
          }
          if (options['--edge-disposition'] !== undefined) opObj.edge_disposition = options['--edge-disposition'];
          if (options['--section-disposition'] !== undefined) opObj.section_disposition = options['--section-disposition'];
          if (options['--value-order-disposition'] !== undefined) opObj.value_order_disposition = options['--value-order-disposition'];
        }
      }
      operations = [opObj];
    }

    const proposalId = `proposal:${randomUUID()}`;
    const createdAt = new Date(now()).toISOString().replace(/\.\d+Z$/, 'Z');
    const pkgVersion = require('../package.json').version;
    const defaultSummary = operations
      .map(o => `${o?.op ?? 'op'} ${o?.id ?? o?.judgment?.id ?? ''}`.trim())
      .join(', ');
    const resolvedSummary = (
      typeof options['--summary'] === 'string' && options['--summary'].trim()
        ? options['--summary'].trim()
        : (typeof opsEnvelopeMeta.summary === 'string' && opsEnvelopeMeta.summary.trim()
          ? opsEnvelopeMeta.summary.trim()
          : `Proposed ${defaultSummary || 'revision'} for ${baseAssetId}`)
    );
    const resolvedRationale = (
      typeof options['--rationale'] === 'string' && options['--rationale'].trim()
        ? options['--rationale'].trim()
        : (typeof opsEnvelopeMeta.rationale === 'string' && opsEnvelopeMeta.rationale.trim()
          ? opsEnvelopeMeta.rationale.trim()
          : undefined)
    );
    const resolvedTargetVersion = (
      typeof options['--target-version'] === 'string' && options['--target-version'].trim()
        ? options['--target-version'].trim()
        : (typeof opsEnvelopeMeta.target_version === 'string' && opsEnvelopeMeta.target_version.trim()
          ? opsEnvelopeMeta.target_version.trim()
          : bumpPatchSemver(baseAssetVersion))
    );
    const resolvedTraceId = (
      typeof options['--trace-id'] === 'string' && options['--trace-id'].trim()
        ? options['--trace-id'].trim()
        : (typeof opsEnvelopeMeta.trace_id === 'string' && opsEnvelopeMeta.trace_id.trim()
          ? opsEnvelopeMeta.trace_id.trim()
          : undefined)
    );

    const proposal = {
      schema: PROPOSAL_SCHEMA,
      proposal_id: proposalId,
      created_at: createdAt,
      base_asset: {
        asset_id: baseAssetId,
        ...(baseAssetUid ? { asset_uid: baseAssetUid } : {}),
        asset_version: baseAssetVersion,
        artifact_digest: artifactDigest,
      },
      provenance: {
        source_label: 'agent_suggested',
        ...(resolvedTraceId ? { trace_id: resolvedTraceId } : {}),
        generator: `@aikdna/kdna-cli@${pkgVersion}`,
      },
      auto_apply_allowed: false,
      target_version: resolvedTargetVersion,
      summary: resolvedSummary,
      ...(resolvedRationale ? { rationale: resolvedRationale } : {}),
      operations,
    };

    const validation = validateProposalEnvelope(proposal);
    if (validation.status !== 'valid') {
      await emitPropose({
        status: 'rejected',
        code: 'KDNA_PROPOSAL_INVALID',
        schema: PROPOSAL_SCHEMA,
        diagnostics: validation.diagnostics,
        auto_apply_allowed: false,
        action_authorized: false,
        creation_accepted: false,
      }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
      return 1;
    }

    let finalPath;
    if (options['--out-dir'] !== undefined) {
      const outDir = options['--out-dir'];
      const preDirCheck = await checkDirectoryChainNoSymlinks(outDir);
      if (!preDirCheck.ok) {
        await emitPropose({
          status: 'save_failed',
          code: preDirCheck.reason === 'symlink_ancestor' ? 'KDNA_IN_PLACE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
          detail: preDirCheck,
          auto_apply_allowed: false,
          action_authorized: false,
          creation_accepted: false,
        }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
        return 1;
      }
      let existingDirStat = null;
      try { existingDirStat = await fs.promises.lstat(outDir); }
      catch (err) {
        if (err?.code !== 'ENOENT') {
          await emitPropose({ status: 'save_failed', code: 'KDNA_SAVE_FAILED', auto_apply_allowed: false, action_authorized: false, creation_accepted: false }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
          return 1;
        }
      }
      if (existingDirStat && (existingDirStat.isSymbolicLink() || !existingDirStat.isDirectory())) {
        await emitPropose({
          status: 'save_failed',
          code: existingDirStat.isSymbolicLink() ? 'KDNA_IN_PLACE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
          auto_apply_allowed: false,
          action_authorized: false,
          creation_accepted: false,
        }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
        return 1;
      }
      try {
        await fs.promises.mkdir(outDir, { recursive: true, mode: 0o700 });
        const postDirCheck = await checkDirectoryChainNoSymlinks(outDir);
        const afterStat = await fs.promises.lstat(outDir);
        if (!postDirCheck.ok || afterStat.isSymbolicLink() || !afterStat.isDirectory()) {
          throw Object.assign(new Error('KDNA_IN_PLACE_SYMLINK_REFUSED'), { code: 'KDNA_IN_PLACE_SYMLINK_REFUSED' });
        }
      } catch (err) {
        assertActive();
        await emitPropose({
          status: 'save_failed',
          code: err?.code === 'KDNA_IN_PLACE_SYMLINK_REFUSED' ? 'KDNA_IN_PLACE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
          auto_apply_allowed: false,
          action_authorized: false,
          creation_accepted: false,
        }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
        return 1;
      }
      const safeSlug = baseAssetId.replace(/^asset:/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 48) || 'asset';
      const safeStamp = createdAt.replace(/[:.]/g, '-');
      const shortUuid = proposalId.slice('proposal:'.length).replace(/[^A-Za-z0-9-]+/g, '').slice(0, 12);
      finalPath = path.join(outDir, `${safeStamp}-${safeSlug}-${shortUuid}.proposal.json`);
    } else {
      finalPath = options['--output'];
      const rawLeaf = path.basename(finalPath);
      if (!rawLeaf || rawLeaf === '.' || rawLeaf === '..' || finalPath.endsWith('/') || finalPath.endsWith('\\')) {
        await emitPropose({ status: 'save_failed', code: 'KDNA_SAVE_FAILED', auto_apply_allowed: false, action_authorized: false, creation_accepted: false }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
        return 1;
      }
      const parentCheck = await checkDirectoryChainNoSymlinks(path.dirname(finalPath));
      if (!parentCheck.ok) {
        await emitPropose({
          status: 'save_failed',
          code: parentCheck.reason === 'symlink_ancestor' ? 'KDNA_IN_PLACE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
          detail: parentCheck,
          auto_apply_allowed: false,
          action_authorized: false,
          creation_accepted: false,
        }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
        return 1;
      }
      finalPath = path.join(parentCheck.resolvedPath, rawLeaf);
      let existingOut = null;
      try { existingOut = await fs.promises.lstat(finalPath); }
      catch (err) {
        if (err?.code !== 'ENOENT') {
          await emitPropose({ status: 'save_failed', code: 'KDNA_SAVE_FAILED', auto_apply_allowed: false, action_authorized: false, creation_accepted: false }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
          return 1;
        }
      }
      if (existingOut?.isSymbolicLink()) {
        await emitPropose({ status: 'save_failed', code: 'KDNA_IN_PLACE_SYMLINK_REFUSED', auto_apply_allowed: false, action_authorized: false, creation_accepted: false }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
        return 1;
      }
    }

    const bytes = Buffer.from(JSON.stringify(proposal, null, 2) + '\n', 'utf8');
    let saved;
    try {
      saved = await saveNewAsset(finalPath, bytes, assertActive, { mode: 0o600 });
    } catch (error) {
      assertActive();
      await emitPropose({
        status: 'save_failed',
        code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED',
        auto_apply_allowed: false,
        action_authorized: false,
        creation_accepted: false,
      }, r => renderRejectionHuman('propose', r, { noWrap }).trimEnd());
      return 1;
    }

    await emitPropose({
      status: 'saved',
      schema: PROPOSAL_SCHEMA,
      proposal_id: proposal.proposal_id,
      base_asset: proposal.base_asset,
      protected_asset: isProtectedAsset,
      operation_count: proposal.operations.length,
      output: {
        file: finalPath,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        mode: '0600',
        cleanup: saved.cleanup,
      },
      auto_apply_allowed: false,
      action_authorized: false,
      creation_accepted: false,
    });
    return 0;
  }
  if (command === 'proposal-apply') {
    const propApplyHuman = resolveHumanDefault(options, stdoutIsTTY);
    const emitPropApply = async (obj, renderer = renderProposalApplyHuman) => (
      propApplyHuman ? write(renderer(obj, { noWrap }) + '\n') : emit(obj)
    );
    const applyMode = options['--apply'] === true;
    const dryRun = !applyMode;
    const inPlace = options['--in-place'] === true;
    const autoLineage = options['--auto-lineage'] === true;
    const allowHighRisk = options['--allow-high-risk'] === true;
    const allowShrink = options['--allow-shrink'] === true;
    const allowDropBrake = options['--allow-drop-brake'] === true;
    const maxShrinkPct = options['--max-shrink-pct'] !== undefined ? Number(options['--max-shrink-pct']) : undefined;
    const targetPath = inPlace ? file : options['--output'];
    let safeTargetPath = null;

    if (applyMode) {
      const targetLeaf = typeof targetPath === 'string' ? path.basename(targetPath) : '';
      if (!isValidPathString(targetPath) || targetPath.endsWith('/') || targetPath.endsWith('\\') || !targetLeaf || targetLeaf === '.' || targetLeaf === '..') {
        const failObj = {
          status: 'save_failed',
          code: 'KDNA_SAVE_FAILED',
          written: false,
          auto_apply_allowed: false,
          human_approval_required: true,
          action_authorized: false,
          creation_accepted: false,
        };
        await emitPropApply(failObj, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
        return 1;
      }
      const dirCheck = await checkDirectoryChainNoSymlinks(path.dirname(targetPath));
      if (!dirCheck.ok) {
        const failObj = {
          status: 'save_failed',
          code: dirCheck.reason === 'symlink_ancestor' ? 'KDNA_IN_PLACE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
          detail: dirCheck,
          written: false,
          auto_apply_allowed: false,
          human_approval_required: true,
          action_authorized: false,
          creation_accepted: false,
        };
        await emitPropApply(failObj, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
        return 1;
      }
      safeTargetPath = path.join(dirCheck.resolvedPath, targetLeaf);
      let preStat = null;
      try {
        preStat = await fs.promises.lstat(safeTargetPath);
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          const failObj = {
            status: 'save_failed',
            code: 'KDNA_SAVE_FAILED',
            written: false,
            auto_apply_allowed: false,
            human_approval_required: true,
            action_authorized: false,
            creation_accepted: false,
          };
          await emitPropApply(failObj, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
          return 1;
        }
      }
      if (preStat && preStat.isSymbolicLink()) {
        const failObj = {
          status: 'save_failed',
          code: 'KDNA_IN_PLACE_SYMLINK_REFUSED',
          written: false,
          auto_apply_allowed: false,
          human_approval_required: true,
          action_authorized: false,
          creation_accepted: false,
        };
        await emitPropApply(failObj, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
        return 1;
      }
    }

    const loadedDraft = await readJson(file);
    if (loadedDraft.error) return loadedDraft.error;
    const loadedProposal = await readJson(options['--proposal']);
    if (loadedProposal.error) return loadedProposal.error;

    const rawProposal = loadedProposal.value;
    const checked = validateProposalEnvelope(rawProposal);
    if (checked.status !== 'valid') {
      await emitPropApply({
        status: 'rejected',
        ok: false,
        written: false,
        code: 'KDNA_PROPOSAL_INVALID',
        diagnostics: checked.diagnostics,
        auto_apply_allowed: false,
        human_approval_required: true,
        action_authorized: false,
      }, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
      return 1;
    }

    const draftAssetId = loadedDraft.value?.asset?.id;
    const draftNormId = normalizeAssetId(draftAssetId);
    const propNormId = normalizeAssetId(rawProposal.base_asset.asset_id);
    if (draftNormId !== propNormId) {
      await emitPropApply({
        status: 'rejected',
        ok: false,
        written: false,
        code: 'KDNA_PROPOSAL_ASSET_MISMATCH',
        diagnostics: [{
          field: 'base_asset.asset_id',
          code: 'proposal_asset_mismatch',
          message: `Proposal base_asset.asset_id "${rawProposal.base_asset.asset_id}" (${propNormId}) does not match draft asset.id "${draftAssetId}" (${draftNormId}).`,
        }],
        auto_apply_allowed: false,
        human_approval_required: true,
        action_authorized: false,
      }, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
      return 1;
    }

    let verifiedDigest = null;
    if (options['--expected-digest'] !== undefined) {
      if (rawProposal.base_asset.artifact_digest !== options['--expected-digest']) {
        await emitPropApply({
          status: 'rejected',
          ok: false,
          written: false,
          code: 'KDNA_PROPOSAL_DIGEST_MISMATCH',
          diagnostics: [{
            field: 'base_asset.artifact_digest',
            code: 'proposal_digest_mismatch',
            message: `Proposal base_asset.artifact_digest "${rawProposal.base_asset.artifact_digest}" does not match --expected-digest "${options['--expected-digest']}".`,
          }],
          auto_apply_allowed: false,
          human_approval_required: true,
          action_authorized: false,
        }, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
        return 1;
      }
      verifiedDigest = options['--expected-digest'];
    }

    if (options['--base-asset'] !== undefined) {
      let baseBytes;
      try {
        baseBytes = await readAssetBytes(options['--base-asset'], assertActive);
      } catch {
        assertActive();
        return unavailable('KDNA_ASSET_INPUT_INVALID', {
          flag: '--base-asset',
          value: options['--base-asset'],
          reason: 'unreadable_or_not_regular_file',
          hint: 'Pass a regular Container 0.6.0 .kdna file path to --base-asset (symlinks are refused).',
        }, { human: propApplyHuman, commandName: 'proposal-apply', noWrap });
      }
      assertActive();
      const actualDigest = 'sha256:' + createHash('sha256').update(baseBytes).digest('hex');
      if (rawProposal.base_asset.artifact_digest !== actualDigest) {
        await emitPropApply({
          status: 'rejected',
          ok: false,
          written: false,
          code: 'KDNA_PROPOSAL_DIGEST_MISMATCH',
          diagnostics: [{
            field: 'base_asset.artifact_digest',
            code: 'proposal_base_asset_digest_mismatch',
            message: `Proposal base_asset.artifact_digest "${rawProposal.base_asset.artifact_digest}" does not match --base-asset digest "${actualDigest}".`,
          }],
          auto_apply_allowed: false,
          human_approval_required: true,
          action_authorized: false,
        }, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
        return 1;
      }
      const outerSummary = getProtect().readUnencryptedManifestSummary(baseBytes);
      if (outerSummary?.asset?.asset_id && normalizeAssetId(outerSummary.asset.asset_id) !== propNormId) {
        await emitPropApply({
          status: 'rejected',
          ok: false,
          written: false,
          code: 'KDNA_PROPOSAL_ASSET_MISMATCH',
          diagnostics: [{
            field: 'base_asset.asset_id',
            code: 'proposal_base_asset_id_mismatch',
            message: `Proposal base_asset.asset_id "${rawProposal.base_asset.asset_id}" does not match --base-asset asset_id "${outerSummary.asset.asset_id}".`,
          }],
          auto_apply_allowed: false,
          human_approval_required: true,
          action_authorized: false,
        }, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
        return 1;
      }
      verifiedDigest = actualDigest;
    }

    let ctrlScan;
    try {
      ctrlScan = scanAndSanitizeProposalControlChars(rawProposal);
    } catch (err) {
      await emitPropApply({
        status: 'rejected',
        ok: false,
        written: false,
        code: 'KDNA_PROPOSAL_INVALID',
        diagnostics: [{
          field: err?.field || '',
          code: err?.code || 'proposal_key_invalid',
          message: err?.message || 'Proposal contains forbidden or colliding normalized keys.',
        }],
        auto_apply_allowed: false,
        human_approval_required: true,
        action_authorized: false,
      }, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
      return 1;
    }
    const sanitizedProposal = ctrlScan.sanitized;
    const highRisk = assessProposalHighRisk(sanitizedProposal);

    const patched = applyDraftPatch(loadedDraft.value, sanitizedProposal, {
      autoLineage,
      dryRun,
      allowShrink,
      allowDropBrake,
      ...(maxShrinkPct !== undefined ? { maxShrinkPct } : {}),
    });

    if (patched.status !== 'ready') {
      if (patched.code === 'KDNA_PATCH_REGRESSION_GUARD') {
        await emitPropApply({
          status: 'error',
          code: 'KDNA_PATCH_REGRESSION_GUARD',
          written: false,
          proposal_id: sanitizedProposal.proposal_id,
          message: patched.message,
          violations: patched.violations,
          high_risk: highRisk,
          sanitized_control_chars: ctrlScan.sanitized_control_chars,
          ...(ctrlScan.sanitized_control_chars ? {
            sanitized_control_char_count: ctrlScan.stripped_count,
            sanitized_control_char_fields: ctrlScan.affected_fields,
          } : {}),
          ...(patched.shrink_audit ? { shrink_audit: patched.shrink_audit } : {}),
          ...(patched.regression_overrides ? { regression_overrides: patched.regression_overrides } : {}),
          auto_apply_allowed: false,
          human_approval_required: true,
          action_authorized: false,
        });
        return 1;
      }
      const rej = {
        ...patched,
        written: false,
        proposal_id: sanitizedProposal.proposal_id,
        sanitized_control_chars: ctrlScan.sanitized_control_chars,
        auto_apply_allowed: false,
        human_approval_required: true,
        action_authorized: false,
      };
      await emitPropApply(rej, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
      return 1;
    }

    const diffPreview = buildProposalDraftDiffPreview(loadedDraft.value, patched.draft, sanitizedProposal);
    const revisionGuidance = buildRevisionGuidance({
      version: patched.draft?.asset?.version,
      previousVersion: loadedDraft.value?.asset?.version ?? null,
      lineage: patched.draft?.asset?.lineage,
      command: 'draft-patch',
    });

    if (dryRun) {
      await emitPropApply({
        status: 'dry_run',
        written: false,
        format: DRAFT_FORMAT,
        schema: PROPOSAL_SCHEMA,
        proposal_id: sanitizedProposal.proposal_id,
        base_asset: sanitizedProposal.base_asset,
        ...(verifiedDigest ? { verified_digest: verifiedDigest } : {}),
        sanitized_control_chars: ctrlScan.sanitized_control_chars,
        ...(ctrlScan.sanitized_control_chars ? {
          sanitized_control_char_count: ctrlScan.stripped_count,
          sanitized_control_char_fields: ctrlScan.affected_fields,
          control_char_warning: 'Hidden Unicode Bidi or Unicode Tag (U+E0000..U+E007F) characters were detected and stripped from proposal text.',
        } : {}),
        high_risk: highRisk,
        diff_preview: diffPreview,
        ...(patched.auto_lineage_added ? { auto_lineage_added: patched.auto_lineage_added } : {}),
        ...(revisionGuidance ? { revision_guidance: revisionGuidance } : {}),
        judgment_count: patched.draft.judgments.length,
        changed_judgment_ids: patched.changed_judgment_ids,
        affected_by_change: patched.affected_by_change,
        shrink_audit: patched.shrink_audit,
        field_changes: patched.field_changes ?? [],
        ...(patched.regression_overrides ? { regression_overrides: patched.regression_overrides } : {}),
        advisories: patched.advisories ?? [],
        auto_apply_allowed: false,
        human_approval_required: true,
        action_authorized: false,
      });
      return 0;
    }

    if (highRisk.is_high_risk && !allowHighRisk) {
      await emitPropApply({
        status: 'error',
        code: 'KDNA_PROPOSAL_HIGH_RISK_BLOCKED',
        written: false,
        schema: PROPOSAL_SCHEMA,
        proposal_id: sanitizedProposal.proposal_id,
        base_asset: sanitizedProposal.base_asset,
        ...(verifiedDigest ? { verified_digest: verifiedDigest } : {}),
        sanitized_control_chars: ctrlScan.sanitized_control_chars,
        ...(ctrlScan.sanitized_control_chars ? {
          sanitized_control_char_count: ctrlScan.stripped_count,
          sanitized_control_char_fields: ctrlScan.affected_fields,
          control_char_warning: 'Hidden Unicode Bidi or Unicode Tag (U+E0000..U+E007F) characters were detected and stripped from proposal text.',
        } : {}),
        high_risk: highRisk,
        diff_preview: diffPreview,
        message: `Refusing to apply high-risk proposal "${sanitizedProposal.proposal_id}" without --allow-high-risk (${highRisk.reasons.join(', ')}).`,
        auto_apply_allowed: false,
        human_approval_required: true,
        action_authorized: false,
      });
      return 1;
    }

    const outBytes = Buffer.from(JSON.stringify(patched.draft, null, 2) + '\n', 'utf8');
    let saved;
    try {
      const postDirCheck = await checkDirectoryChainNoSymlinks(path.dirname(targetPath));
      if (!postDirCheck.ok) {
        throw Object.assign(
          new Error(postDirCheck.reason === 'symlink_ancestor' ? 'KDNA_IN_PLACE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED'),
          { code: postDirCheck.reason === 'symlink_ancestor' ? 'KDNA_IN_PLACE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED' },
        );
      }
      const verifiedWritePath = path.join(postDirCheck.resolvedPath, path.basename(targetPath));
      if (safeTargetPath && verifiedWritePath !== safeTargetPath) {
        throw Object.assign(new Error('KDNA_IN_PLACE_SYMLINK_REFUSED'), { code: 'KDNA_IN_PLACE_SYMLINK_REFUSED' });
      }
      saved = inPlace
        ? await saveInPlaceAtomic(verifiedWritePath, outBytes, assertActive, { mode: 0o600 })
        : await saveNewAsset(verifiedWritePath, outBytes, assertActive, { mode: 0o600 });
    } catch (error) {
      assertActive();
      const errCode = error?.code === 'KDNA_IN_PLACE_SYMLINK_REFUSED'
        ? 'KDNA_IN_PLACE_SYMLINK_REFUSED'
        : (error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED');
      await emitPropApply({
        status: 'save_failed',
        code: errCode,
        written: false,
        auto_apply_allowed: false,
        human_approval_required: true,
        action_authorized: false,
        creation_accepted: false,
      }, r => renderRejectionHuman('proposal-apply', r, { noWrap }).trimEnd());
      return 1;
    }

    await emitPropApply({
      status: 'saved',
      written: true,
      format: DRAFT_FORMAT,
      schema: PROPOSAL_SCHEMA,
      proposal_id: sanitizedProposal.proposal_id,
      base_asset: sanitizedProposal.base_asset,
      ...(verifiedDigest ? { verified_digest: verifiedDigest } : {}),
      ...(inPlace ? { in_place: true } : {}),
      ...(patched.auto_lineage_added ? { auto_lineage_added: patched.auto_lineage_added } : {}),
      ...(revisionGuidance ? { revision_guidance: revisionGuidance } : {}),
      sanitized_control_chars: ctrlScan.sanitized_control_chars,
      ...(ctrlScan.sanitized_control_chars ? {
        sanitized_control_char_count: ctrlScan.stripped_count,
        sanitized_control_char_fields: ctrlScan.affected_fields,
        control_char_warning: 'Hidden Unicode Bidi or Unicode Tag (U+E0000..U+E007F) characters were detected and stripped from proposal text.',
      } : {}),
      high_risk: highRisk,
      high_risk_override: highRisk.is_high_risk && allowHighRisk,
      diff_preview: diffPreview,
      output: { file: targetPath, bytes: outBytes.length, sha256: createHash('sha256').update(outBytes).digest('hex'), cleanup: saved.cleanup },
      judgment_count: patched.draft.judgments.length,
      changed_judgment_ids: patched.changed_judgment_ids,
      affected_by_change: patched.affected_by_change,
      shrink_audit: patched.shrink_audit,
      field_changes: patched.field_changes ?? [],
      ...(patched.regression_overrides ? { regression_overrides: patched.regression_overrides } : {}),
      advisories: patched.advisories,
      auto_apply_allowed: false,
      human_approval_required: true,
      action_authorized: false,
      creation_accepted: false,
    });
    return 0;
  }
  if (command === 'export-draft') {
    const expHuman = resolveHumanDefault(options, stdoutIsTTY);
    const emitExport = async (obj, renderer = renderExportDraftHuman) => (
      expHuman ? write(renderer(obj, { noWrap }) + '\n') : emit(obj)
    );
    let bytes;
    try { bytes = await readAssetBytes(file, assertActive); }
    catch { assertActive(); return unavailable('KDNA_ASSET_INPUT_INVALID', { value: file, reason: 'unreadable_or_not_regular_file' }, { human: expHuman, commandName: 'export-draft', noWrap }); }
    assertActive();
    const classified = classifySourceContainer(bytes);
    if (classified.kind === 'rejected' || classified.kind === 'unsupported') {
      await emitExport({
        status: 'rejected',
        code: classified.code ?? 'KDNA_CONTAINER_INVALID',
        reason: classified.reason ?? 'unsupported_container',
        action_authorized: false,
      }, r => renderRejectionHuman('export-draft', r, { noWrap }).trimEnd());
      return 1;
    }
    let sourceBundle = null;
    if (isProtectedBytes(bytes)) {
      let password;
      try { password = await passwordBytes('shared'); }
      catch (error) { await emitExport(passwordRefusal(error), r => renderRejectionHuman('export-draft', r, { noWrap }).trimEnd()); return 1; }
      if (!password) { await emitExport(buildPasswordRequiredRefusal(bytes), r => renderRejectionHuman('export-draft', r, { noWrap }).trimEnd()); return 1; }
      const opened = await openProtectedSource(bytes, password, { now, slotIndex: slotFor('shared') });
      assertActive();
      if (opened.status !== 'source_opened') {
        await emitExport({ status: 'rejected', code: opened.diagnostic?.code ?? opened.code ?? 'KDNA_PROTECTED_ADMISSION_FAILED', ...opened, action_authorized: false }, r => renderRejectionHuman('export-draft', r, { noWrap }).trimEnd());
        return 1;
      }
      sourceBundle = { ...opened.source, has_signature: classified.kind === 'signed' };
    } else {
      const { admitSourceOperationRequest, createNativeSourceOperationAuthority, openSectionSourceNode } = getSourceNode();
      const expectedA = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      const req = admitSourceOperationRequest({
        request_id: 'cli:' + randomUUID(),
        tuple: binding.tuple,
        operation: 'open_source',
        expected_A: expectedA,
        timeout_ms: 60000,
        signature_policy: { requireSignature: false, expectedPublicKeyHex: null },
      });
      if (req.status !== 'admitted_request') { await emitExport(req, r => renderRejectionHuman('export-draft', r, { noWrap }).trimEnd()); return 1; }
      const opened = await openSectionSourceNode(bytes, req.request, createNativeSourceOperationAuthority(() => { assertActive(); return true; }));
      assertActive();
      if (opened.status !== 'source_opened') {
        await emitExport({ ...opened, action_authorized: false }, r => renderRejectionHuman('export-draft', r, { noWrap }).trimEnd());
        return 1;
      }
      sourceBundle = { ...opened.source, has_signature: classified.kind === 'signed' };
    }
    const projectedDraft = exportDraftFromSource(sourceBundle, { allowLossy: options['--allow-lossy'] === true });
    if (projectedDraft.status !== 'ready') {
      const rej = {
        ...projectedDraft,
        hint: 'Use `kdna source-open` + `kdna source-pack` for 100% lossless full-IR editing, or pass `--allow-lossy` to export a controlled kdna.draft/1 projection.',
        action_authorized: false,
      };
      await emitExport(rej, r => renderRejectionHuman('export-draft', r, { noWrap }).trimEnd());
      return 1;
    }
    const draftBytes = Buffer.from(JSON.stringify(projectedDraft.draft, null, 2) + '\n');
    let saved;
    try { saved = await saveNewAsset(options['--output'], draftBytes, assertActive, { mode: 0o600 }); }
    catch (error) {
      assertActive();
      const failObj = { status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false };
      await emitExport(failObj, r => renderRejectionHuman('export-draft', r, { noWrap }).trimEnd());
      return 1;
    }
    const outObj = {
      status: 'saved',
      format: DRAFT_FORMAT,
      lossy: projectedDraft.lossy,
      unrepresentable_features: projectedDraft.unrepresentable_features,
      output: { file: options['--output'], bytes: draftBytes.length, sha256: createHash('sha256').update(draftBytes).digest('hex'), mode: '0600', cleanup: saved.cleanup },
      judgment_count: projectedDraft.draft.judgments.length,
      action_authorized: false,
      creation_accepted: false,
    };
    await emitExport(outObj);
    return 0;
  }
  const { admitSectionRequest, createSectionReadAuthority, admitSectionNode, inspectWholeSectionSnapshot, inspectSectionSnapshot } = getSectionsNode();
  const { createNativeSectionByteReadAuthority, admitSectionBytesNode } = getSectionsBytesNode();
  // The asset is admitted either as a public asset or, for a password-protected
  // one, through the protected route with the password the caller supplied.
  async function whole(target = file, sectionMode = 'whole_asset', side = 'shared') {
    let bytes;
    try { bytes = await readAssetBytes(target, assertActive); }
    catch { assertActive(); return { status: 'rejected', code: 'KDNA_ASSET_INPUT_INVALID', action_authorized: false }; }
    assertActive();
    const protectionProbe = inspectProtectionProbe(bytes);
    if (protectionProbe.invalid_reason === 'container_too_large') {
      return {
        status: 'rejected',
        code: 'KDNA_CONTAINER_TOO_LARGE',
        reason: 'container_too_large',
        action_authorized: false,
      };
    }
    if (
      protectionProbe.protected
      && protectionProbe.reason !== 'corrupt_manifest'
      && protectionProbe.reason !== 'unreadable_manifest'
      && protectionProbe.reason !== 'duplicate_manifest'
    ) {
      let password;
      try { password = await passwordBytes(side); } catch (error) { return passwordRefusal(error); }
      if (!password) return buildPasswordRequiredRefusal(bytes);
      const admitted = await admitProtectedWithPassword(bytes, password, { now, slotIndex: slotFor(side) });
      assertActive();
      if (admitted.status !== 'accepted') return { status: 'rejected', code: admitted.code, stage: 'protected_admission', action_authorized: false };
      cleanups.push(() => admitted.dispose());
      return { status: 'accepted', protectedAdmission: admitted };
    }
    const fastRequest = admitSectionRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: 100000000, mode: sectionMode, selection: null, handle: null });
    const fast = await admitSectionNode(target, fastRequest, createSectionReadAuthority(() => { assertActive(); return true; }));
    assertActive();
    if (fast.status === 'accepted') return fast;
    const wholeRequest = sectionMode === 'whole_asset' ? fastRequest : admitSectionRequest({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: 100000000, mode: 'whole_asset', selection: null, handle: null });
    return admitSectionBytesNode(bytes, wholeRequest, createNativeSectionByteReadAuthority(() => { assertActive(); return true; }));
  }
  const viewOf = admission => admission.protectedAdmission ? admission.protectedAdmission.view : inspectWholeSectionSnapshot(admission.snapshot);
  const ttyHumanAllowed = options['--compact'] !== true
    && (command !== 'read' || (options['--session'] !== true && options['--view'] !== 'raw'));
  const humanOutput = resolveHumanDefault(options, stdoutIsTTY, { allowTtyDefault: ttyHumanAllowed });
  const emitResult = async (result, render) => humanOutput ? write(render(result, { noWrap }) + '\n') : emit(result);
  if (command === 'hub-manifest') {
    const {
      HUB_MANIFEST_MIN_BYTES,
      HUB_MANIFEST_MAX_BYTES,
      validateHubReleaseUrl,
      buildHubManifest,
    } = getPull();
    const preUrlCheck = validateHubReleaseUrl(options['--release-url'], path.basename(file));
    if (!preUrlCheck.ok) {
      await emitResult({
        status: 'rejected',
        code: 'KDNA_HUB_MANIFEST_INVALID',
        reason: preUrlCheck.reason,
        message: preUrlCheck.message,
        action_authorized: false,
      }, r => renderRejectionHuman('hub-manifest', r, { noWrap }));
      return 1;
    }
    let bytes;
    try { bytes = await readAssetBytes(file, assertActive); }
    catch {
      assertActive();
      await emitResult({
        status: 'rejected',
        code: 'KDNA_ASSET_INPUT_INVALID',
        file,
        reason: 'unreadable_or_symlink_or_over_limit',
        action_authorized: false,
      }, r => renderRejectionHuman('hub-manifest', r, { noWrap }));
      return 1;
    }
    assertActive();
    const protectionProbe = inspectProtectionProbe(bytes);
    if (isProtectedBytes(bytes) || (protectionProbe.protected && protectionProbe.reason !== 'corrupt_manifest' && protectionProbe.reason !== 'unreadable_manifest')) {
      await emitResult({
        status: 'rejected',
        code: 'KDNA_HUB_MANIFEST_INVALID',
        reason: 'protected_container_refused',
        message: 'KDNA Hub hosts public unprotected 0.6.0 .kdna assets only; unprotect this asset before generating a hub manifest.',
        action_authorized: false,
      }, r => renderRejectionHuman('hub-manifest', r, { noWrap }));
      return 1;
    }
    if (bytes.length < HUB_MANIFEST_MIN_BYTES || bytes.length > HUB_MANIFEST_MAX_BYTES) {
      await emitResult({
        status: 'rejected',
        code: 'KDNA_HUB_MANIFEST_INVALID',
        reason: 'size_out_of_bounds',
        message: `Container size (${bytes.length} bytes) must be within [${HUB_MANIFEST_MIN_BYTES}, ${HUB_MANIFEST_MAX_BYTES}] bytes (16 MiB Hub ceiling).`,
        size_bytes: bytes.length,
        min_bytes: HUB_MANIFEST_MIN_BYTES,
        max_bytes: HUB_MANIFEST_MAX_BYTES,
        action_authorized: false,
      }, r => renderRejectionHuman('hub-manifest', r, { noWrap }));
      return 1;
    }
    // Admit the exact in-memory bytes buffer already hashed/checked above (zero TOCTOU).
    const wholeReq = admitSectionRequest({
      request_id: 'cli:' + randomUUID(),
      tuple: binding.tuple,
      budget_bytes: 100000000,
      mode: 'whole_asset',
      selection: null,
      handle: null,
    });
    const admission = await admitSectionBytesNode(
      bytes,
      wholeReq,
      createNativeSectionByteReadAuthority(() => { assertActive(); return true; }),
    );
    assertActive();
    if (admission.status !== 'accepted') {
      await emitResult({
        ...admission,
        status: 'rejected',
        code: admission.code ?? 'KDNA_HUB_MANIFEST_LINT_FAILED',
        action_authorized: false,
      }, r => renderRejectionHuman('hub-manifest', r, { noWrap }));
      return 1;
    }
    const view = inspectWholeSectionSnapshot(admission.snapshot);
    if (!view) {
      await emitResult({
        status: 'rejected',
        reason: 'READ_SNAPSHOT_UNATTESTED',
        action_authorized: false,
      }, r => renderRejectionHuman('hub-manifest', r, { noWrap }));
      return 1;
    }
    let outerManifest = null;
    try {
      const entries = readZipEntryTable(bytes);
      const mEntry = entries?.get('kdna.json');
      if (mEntry?.decoded) outerManifest = JSON.parse(mEntry.decoded.toString('utf8'));
    } catch { outerManifest = null; }
    const {
      syntheticInput,
      extraExceptions,
      extraRelationships,
      extraReasons,
      extraExamples,
    } = buildSyntheticInputFromView(view, null, outerManifest);
    const sys = systemWarnings(view.ir);
    const rawAdvisories = computeAdvisories(syntheticInput, false);
    const craftCheck = evaluateCraftChecks(syntheticInput, {
      allowRead: true,
      extraExceptions,
      extraRelationships,
      extraReasons,
      extraExamples,
    });
    const closure = analyzeClosureCascades(view.ir, { allowRead: true });
    const built = buildHubManifest({
      bytes,
      filePath: file,
      view,
      outerManifest,
      sysWarnings: sys,
      closure,
      craftCheck,
      craftAdvisories: rawAdvisories,
      cliVersion: require('../package.json').version,
      owner: options['--owner'],
      slug: options['--slug'],
      releaseUrl: options['--release-url'],
      lang: options['--lang'] ?? null,
      category: options['--category'] ?? 'personal-taste',
      repoUrl: options['--repo-url'] ?? null,
      license: options['--license'] ?? null,
      author: options['--author'] ?? null,
      tags: options['--tags'] ?? null,
      releaseState: options['--release-state'] ?? 'live',
      nowMs: now(),
      nowIso: options['--now'] ?? null,
    });
    if (!built.ok) {
      await emitResult(built, r => renderRejectionHuman('hub-manifest', r, { noWrap }));
      return 1;
    }
    const effOut = options['--out'] ?? options['--output'];
    if (effOut !== undefined) {
      const manifestBytes = Buffer.from(JSON.stringify(built.entry, null, 2) + '\n', 'utf8');
      try {
        await saveNewAsset(effOut, manifestBytes, assertActive, { mode: 0o644 });
      } catch (error) {
        assertActive();
        await emitResult({
          status: 'save_failed',
          code: error?.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED',
          output: effOut,
          action_authorized: false,
        }, r => renderRejectionHuman('hub-manifest', r, { noWrap }));
        return 1;
      }
      assertActive();
      const savedObj = {
        status: 'saved',
        schema_version: built.entry.schema_version,
        output: {
          file: effOut,
          bytes: manifestBytes.length,
          sha256: createHash('sha256').update(manifestBytes).digest('hex'),
          mode: '0644',
        },
        asset: {
          owner: built.entry.owner,
          slug: built.entry.slug,
          asset_id: built.metrics.asset_id,
          ...(built.metrics.asset_uid ? { asset_uid: built.metrics.asset_uid } : {}),
          version: built.metrics.version,
          sha256: built.metrics.sha256,
          size_bytes: built.metrics.size_bytes,
        },
        metrics: built.metrics,
        manifest: built.entry,
        action_authorized: false,
      };
      await emitResult(savedObj, renderHubManifestHuman);
      return 0;
    }
    if (humanOutput) {
      await write(renderHubManifestHuman({ status: 'generated', metrics: built.metrics, manifest: built.entry }, { noWrap }) + '\n');
    } else {
      await write(JSON.stringify(built.entry, null, 2) + '\n');
    }
    return 0;
  }
  if (command === 'activate') {
    const isRestore = options['--restore'] !== undefined;
    const incomingFile = isRestore ? options['--restore'] : file;
    const hasSidedPasswords = Object.keys(options).some(k => k.startsWith('--left-password-') || k.startsWith('--right-password-'));
    const actRes = await activateAsset({
      incomingFile,
      targetFile: options['--target'],
      isRestore,
      expectA: options['--expect-a'],
      archiveDirOption: options['--archive-dir'],
      allowSameVersion: options['--allow-same-version'] === true,
      hasSidedPasswords,
      readAssetBytes,
      admitWhole: whole,
      viewOf,
      assertActive,
    });
    await emitResult(actRes, renderActivateHuman);
    return (actRes.status === 'activated' || actRes.status === 'restored') ? 0 : 1;
  }
  if (command === 'test') {
    const { validateTestSuite, runTestSuite } = getTestSuite();
    let suiteBytes;
    try {
      suiteBytes = await readBoundedFile(options['--suite'], 5 * 1024 * 1024, 'KDNA_TEST_SUITE_INVALID', assertActive);
    } catch {
      assertActive();
      return unavailable('KDNA_TEST_SUITE_INVALID', { file: options['--suite'], reason: 'unreadable_or_over_limit' }, { human: humanOutput, commandName: 'test', noWrap });
    }
    let suiteObj;
    try {
      suiteObj = parseJsonBytes(suiteBytes);
    } catch (error) {
      return unavailable('KDNA_TEST_SUITE_INVALID', error?.diagnostic ?? { file: options['--suite'], reason: 'not_json' }, { human: humanOutput, commandName: 'test', noWrap });
    }
    const suiteCheck = validateTestSuite(suiteObj);
    if (!suiteCheck.ok) {
      return unavailable('KDNA_TEST_SUITE_INVALID', { file: options['--suite'], diagnostics: suiteCheck.diagnostics }, { human: humanOutput, commandName: 'test', noWrap });
    }

    const admission = await whole(file, 'whole_asset');
    if (admission.status !== 'accepted') {
      await emitResult(admission, r => renderRejectionHuman('test', r, { noWrap }));
      return 1;
    }
    const view = viewOf(admission);
    if (!view) {
      await emitResult({ status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED', action_authorized: false }, r => renderRejectionHuman('test', r, { noWrap }));
      return 1;
    }

    const { admitRetainedSectionRequest, createRetainedSectionReadAuthority, prepareRetainedSectionRead } = getRetainedCore();
    const { createTrustedHostReadProvider, readRetainedSection } = getRetainedRead();
    const modelView = loadModelView();
    const compactView = loadCompactView();
    const catalogIds = (view.ir?.catalog ?? []).map(c => c.judgment_id).filter(Boolean);
    const catalogSet = new Set(catalogIds);

    let retainedHost = null;
    let retainedDeliveredRaw = null;
    const retainedAuthority = createRetainedSectionReadAuthority(() => true);
    if (!admission.protectedAdmission) {
      retainedHost = createTrustedHostReadProvider({
        observe({ request, preparation }) {
          const observedAt = now();
          return {
            host_id: 'kdna-cli:local',
            host_epoch: 'process:' + process.pid,
            decision_id: 'decision:' + request.request_id,
            operation_id: preparation.intent.operation_id,
            request_id: request.request_id,
            request_digest: preparation.request_digest,
            origin: preparation.origin,
            intent_digest: preparation.intent_digest,
            asset: preparation.asset,
            tuple: preparation.tuple,
            scope: view.ir ? view.ir.nodes.map(node => node.id) : [...new Set([...preparation.intent.projection_node_ids, ...preparation.intent.descriptor_node_ids])],
            issued_at: observedAt,
            expires_at: observedAt + 60000,
            decision: 'allow',
            policy_id: 'kdna-cli:explicit-local-read-consent',
            current_ms: observedAt,
          };
        },
        async deliver(result) {
          retainedDeliveredRaw = result;
          return true;
        },
      });
    }

    const runExactSelection = async (selectIds) => {
      const unknown = selectIds.filter(id => !catalogSet.has(id));
      if (unknown.length > 0) {
        return {
          ok: false,
          code: 'KDNA_JUDGMENT_ID_UNKNOWN',
          message: `Selection judgment ID(s) not in catalog: ${unknown.join(', ')}.`,
        };
      }
      const orderedIds = catalogIds.filter(id => selectIds.includes(id));
      const selection = {
        asset_id: view.asset.asset_id,
        asset_version: view.asset.asset_version,
        judgment_ids: orderedIds,
      };
      let rawResult;
      if (admission.protectedAdmission) {
        rawResult = await readProtected(admission.protectedAdmission, {
          mode: 'exact_selection',
          budget_bytes: RAW_PROJECTED_CEILING,
          selection,
          handle: null,
        });
      } else {
        const reqObj = {
          request_id: 'cli:' + randomUUID(),
          tuple: binding.tuple,
          budget_bytes: RAW_PROJECTED_CEILING,
          mode: 'exact_selection',
          selection,
          handle: null,
        };
        const admitted = admitRetainedSectionRequest(reqObj);
        if (admitted.status !== 'admitted_request') {
          return { ok: false, code: admitted.code ?? 'READ_INPUT_INVALID', message: admitted.reason ?? 'request rejected' };
        }
        const preparation = await prepareRetainedSectionRead(admission.snapshot, admitted.request, retainedAuthority);
        if (preparation.status !== 'prepared') {
          return { ok: false, code: preparation.code ?? 'READ_CORE_INVALID', message: preparation.reason ?? 'preparation rejected' };
        }
        retainedDeliveredRaw = null;
        rawResult = await readRetainedSection(preparation.prepared, retainedHost);
        if (retainedDeliveredRaw) rawResult = retainedDeliveredRaw;
      }

      if (rawResult?.channel !== 'read_envelope' || rawResult.envelope?.status !== 'ready') {
        const diagCode = rawResult?.envelope?.diagnostics?.[0]?.code ?? rawResult?.diagnostic?.code ?? rawResult?.code ?? 'READ_FAILED';
        return { ok: false, code: diagCode, message: rawResult?.message ?? diagCode };
      }

      if (modelView && compactView) {
        const proj = modelView.projectModelView(rawResult, {
          view: 'body',
          mode: 'exact_selection',
          accept: REQUIRED_MODEL_VIEW,
        });
        const compact = compactView.compactReadResult(proj, {
          includeHandles: false,
          envelope: rawResult.envelope,
        });
        const decorated = attachTruncationMetadata(withPrecedenceNotice(compact), {
          mode: 'exact_selection',
          rawResult,
          viewObj: view,
        });
        const closurePeerIds = (Array.isArray(compact?.related_judgments) ? compact.related_judgments : [])
          .map(j => j?.id)
          .filter(Boolean);
        const baseLoadedIds = Array.isArray(compact?.loaded_judgment_ids)
          ? compact.loaded_judgment_ids
          : [...(compact?.judgments ?? []).map(j => j.id), ...closurePeerIds].filter(Boolean);
        // Include deferred support peers from the closure graph when verifying test-suite closure reachability.
        const loadedIds = [...new Set([...baseLoadedIds, ...closurePeerIds])];
        const relTypes = (Array.isArray(compact?.relationships) ? compact.relationships : [])
          .map(r => r?.kind?.term ?? r?.kind)
          .filter(Boolean);
        return {
          ok: true,
          loaded_judgment_ids: loadedIds,
          relationship_types: relTypes,
          compact_bytes: utf8JsonBytes(decorated),
        };
      }

      const closure = Array.isArray(rawResult.envelope?.content?.closure) ? rawResult.envelope.content.closure : [];
      const loadedIds = closure
        .filter(n => n?.role === 'judgment')
        .map(n => n.target?.id ?? n.value?.id)
        .filter(Boolean);
      const relTypes = closure
        .filter(n => n?.role === 'relationship')
        .map(n => n.value?.kind?.term ?? n.value?.kind)
        .filter(Boolean);
      return {
        ok: true,
        loaded_judgment_ids: loadedIds,
        relationship_types: relTypes,
        compact_bytes: utf8JsonBytes(rawResult),
      };
    };

    const measureBudget = async (kind) => {
      if (kind === 'catalog') {
        let catRaw;
        if (admission.protectedAdmission) {
          catRaw = await readProtected(admission.protectedAdmission, {
            mode: 'catalog',
            budget_bytes: RAW_PROJECTED_CEILING,
            selection: null,
            handle: null,
          });
        } else {
          const catReq = admitRetainedSectionRequest({
            request_id: 'cli:' + randomUUID(),
            tuple: binding.tuple,
            budget_bytes: RAW_PROJECTED_CEILING,
            mode: 'catalog',
            selection: null,
            handle: null,
          });
          if (catReq.status !== 'admitted_request') {
            return { ok: false, code: catReq.code ?? 'READ_INPUT_INVALID', message: catReq.reason ?? 'catalog request rejected' };
          }
          const prep = await prepareRetainedSectionRead(admission.snapshot, catReq.request, retainedAuthority);
          if (prep.status !== 'prepared') {
            return { ok: false, code: prep.code ?? 'READ_CORE_INVALID', message: prep.reason ?? 'catalog preparation rejected' };
          }
          retainedDeliveredRaw = null;
          catRaw = await readRetainedSection(prep.prepared, retainedHost);
          if (retainedDeliveredRaw) catRaw = retainedDeliveredRaw;
        }
        if (catRaw?.channel !== 'read_envelope' || !['ready', 'catalog_only'].includes(catRaw.envelope?.status)) {
          return { ok: false, code: catRaw?.code ?? 'READ_FAILED', message: 'catalog read failed' };
        }
        if (modelView && compactView) {
          const proj = modelView.projectModelView(catRaw, { view: 'body', mode: 'catalog', accept: REQUIRED_MODEL_VIEW });
          const compact = compactView.compactReadResult(proj, { includeHandles: false, envelope: catRaw.envelope });
          const decorated = attachTruncationMetadata(withPrecedenceNotice(compact), { mode: 'catalog', rawResult: catRaw, viewObj: view });
          return { ok: true, bytes: utf8JsonBytes(decorated) };
        }
        return { ok: true, bytes: utf8JsonBytes(catRaw) };
      }
      if (kind === 'closure') {
        if (catalogIds.length === 0) return { ok: true, bytes: 0, judgment_id: null };
        let candidates = catalogIds;
        if (catalogIds.length > 5) {
          const closureEst = analyzeClosureCascades(view.ir, { allowRead: true });
          const ranked = (closureEst?.per_judgment ?? [])
            .filter(r => r?.judgment_id && catalogSet.has(r.judgment_id))
            .sort((a, b) => (b.estimated_floor_bytes ?? 0) - (a.estimated_floor_bytes ?? 0))
            .slice(0, 3)
            .map(r => r.judgment_id);
          if (ranked.length > 0) candidates = ranked;
        }
        let maxBytes = 0;
        let worstId = candidates[0];
        for (const jid of candidates) {
          const res = await runExactSelection([jid]);
          if (!res.ok) return { ok: false, code: res.code, message: res.message };
          const b = Number.isFinite(res.compact_bytes) ? res.compact_bytes : 0;
          if (b >= maxBytes) {
            maxBytes = b;
            worstId = jid;
          }
        }
        return { ok: true, bytes: maxBytes, judgment_id: worstId };
      }
      return { ok: false, code: 'KDNA_TEST_SUITE_INVALID', message: `Unknown budget kind: ${kind}` };
    };

    const testRes = await runTestSuite({
      suite: suiteObj,
      suiteFile: options['--suite'],
      view,
      runExactSelection,
      measureBudget,
    });
    await emitResult(testRes, renderTestHuman);
    return testRes.status === 'passed' ? 0 : 1;
  }
  if (command === 'resolve') {
    let selectedJudgmentIds = null;
    if (options['--judgment-id'] !== undefined) {
      const parts = String(options['--judgment-id']).split(',').map(s => s.trim());
      if (parts.length === 0 || parts.some(p => p === '')) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--judgment-id', value: options['--judgment-id'], reason: 'empty_judgment_id', hint: 'Pass non-empty judgment IDs separated by commas or repeated --judgment-id flags.' }, { human: humanOutput, commandName: 'resolve', noWrap });
      }
      selectedJudgmentIds = [...new Set(parts)];
    }
    const { validateLayerPaths, loadResolveLockFile, resolveLayers } = getResolve();
    const cliHardFloors = options._hardFloors ?? [];
    let layersToAdmit = [];
    let effectiveHardFloors = [...cliHardFloors];
    let lockMeta = null;

    if (options['--lock'] !== undefined) {
      const lockRes = loadResolveLockFile(options['--lock'], {
        cwd: process.cwd(),
        strict: options['--strict'] === true,
      });
      if (!lockRes.ok) {
        await emitResult({
          status: 'rejected',
          code: lockRes.code,
          message: lockRes.message,
          ...(lockRes.reason ? { reason: lockRes.reason } : {}),
          ...(lockRes.role ? { layer: lockRes.role } : {}),
          ...(lockRes.file ? { file: lockRes.file } : {}),
          ...(lockRes.expected_digest ? { expected_digest: lockRes.expected_digest, observed_digest: lockRes.observed_digest } : {}),
          lock_file: lockRes.lock_file,
          action_authorized: false,
        }, r => renderRejectionHuman('resolve', r, { noWrap }));
        return 2;
      }
      const lockRoles = new Set(lockRes.layers.map(l => l.role));
      for (const r of cliHardFloors) {
        if (!lockRoles.has(r)) {
          return unavailable('KDNA_ARGUMENT_INVALID', {
            flag: '--hard-floor',
            value: r,
            reason: 'unknown_hard_floor_role',
            hint: `--hard-floor role "${r}" does not match any role declared in "${options['--lock']}" (${[...lockRoles].join(', ')}).`,
          }, { human: humanOutput, commandName: 'resolve', noWrap });
        }
      }
      // CLI --hard-floor is strictly additive and can never weaken hard_floor:true locked in kdna.lock.
      effectiveHardFloors = [...new Set([...lockRes.hard_floors, ...cliHardFloors])];
      layersToAdmit = lockRes.layers;
      lockMeta = {
        file: lockRes.lock_file,
        schema: lockRes.schema,
        lock_digest: lockRes.lock_digest,
        hard_floors_from_lock: lockRes.hard_floors,
        hard_floors_from_cli: cliHardFloors,
      };
    } else {
      const pathValidation = validateLayerPaths(options._parsedLayers ?? []);
      if (!pathValidation.ok) {
        await emitResult({
          status: 'rejected',
          code: 'KDNA_ASSET_INPUT_INVALID',
          layer: pathValidation.failedLayer.role,
          file: pathValidation.failedLayer.file,
          reason: pathValidation.reason,
          action_authorized: false,
        }, r => renderRejectionHuman('resolve', r, { noWrap }));
        return 1;
      }
      layersToAdmit = pathValidation.layers;
    }

    const admittedLayers = [];
    for (const layer of layersToAdmit) {
      const admission = await whole(layer.normalizedFile, 'whole_asset');
      if (admission.status !== 'accepted') {
        await emitResult({
          ...admission,
          layer: layer.role,
          file: layer.file,
          action_authorized: false,
        }, r => renderRejectionHuman('resolve', r, { noWrap }));
        return 1;
      }
      const view = viewOf(admission);
      if (!view) {
        await emitResult({
          status: 'rejected',
          reason: 'READ_SNAPSHOT_UNATTESTED',
          layer: layer.role,
          file: layer.file,
          action_authorized: false,
        }, r => renderRejectionHuman('resolve', r, { noWrap }));
        return 1;
      }
      if (layer.declared_ir_digest) {
        const observedIr = view?.verification?.ir_digest?.digest ?? view?.ir_digest ?? null;
        if (observedIr !== layer.declared_ir_digest) {
          await emitResult({
            status: 'rejected',
            code: 'KDNA_LOCK_DIGEST_MISMATCH',
            reason: 'ir_digest_mismatch',
            layer: layer.role,
            file: layer.file,
            expected_ir_digest: layer.declared_ir_digest,
            observed_ir_digest: observedIr,
            message: `Layer "${layer.role}" (${layer.file}) IR digest mismatch: expected ${layer.declared_ir_digest}, observed ${observedIr}.`,
            action_authorized: false,
          }, r => renderRejectionHuman('resolve', r, { noWrap }));
          return 2;
        }
      }
      if (layer.declared_asset_id && view?.asset?.asset_id !== layer.declared_asset_id) {
        await emitResult({
          status: 'rejected',
          code: 'KDNA_LOCK_ASSET_MISMATCH',
          reason: 'asset_id_mismatch',
          layer: layer.role,
          file: layer.file,
          expected_asset_id: layer.declared_asset_id,
          observed_asset_id: view?.asset?.asset_id ?? null,
          message: `Layer "${layer.role}" (${layer.file}) asset_id mismatch: expected ${layer.declared_asset_id}, observed ${view?.asset?.asset_id ?? 'null'}.`,
          action_authorized: false,
        }, r => renderRejectionHuman('resolve', r, { noWrap }));
        return 2;
      }
      if (layer.declared_asset_version && view?.asset?.asset_version !== layer.declared_asset_version) {
        await emitResult({
          status: 'rejected',
          code: 'KDNA_LOCK_ASSET_MISMATCH',
          reason: 'asset_version_mismatch',
          layer: layer.role,
          file: layer.file,
          expected_asset_version: layer.declared_asset_version,
          observed_asset_version: view?.asset?.asset_version ?? null,
          message: `Layer "${layer.role}" (${layer.file}) asset_version mismatch: expected ${layer.declared_asset_version}, observed ${view?.asset?.asset_version ?? 'null'}.`,
          action_authorized: false,
        }, r => renderRejectionHuman('resolve', r, { noWrap }));
        return 2;
      }
      admittedLayers.push({ role: layer.role, file: layer.file, view });
    }
    const reportOnly = options['--report-only'] === true;
    const resolved = resolveLayers({
      layers: admittedLayers,
      hardFloors: effectiveHardFloors,
      selectedJudgmentIds,
      reportOnly,
    });
    const finalResult = lockMeta
      ? { ...resolved, lock: lockMeta, action_authorized: false }
      : resolved;
    await emitResult(finalResult, renderResolveHuman);
    if (finalResult.status === 'rejected' && finalResult.code === 'KDNA_JUDGMENT_ID_UNKNOWN') return 1;
    if ((finalResult.hard_floor_conflicts?.length ?? 0) > 0 && !reportOnly) return 2;
    return 0;
  }
  if (command === 'protect') {
    let bytes, password;
    try { password = await passwordBytes('shared', { confirm: true }); }
    catch (error) { await emitResult(passwordRefusal(error), r => renderRejectionHuman('protect', r, { noWrap })); return 1; }
    try { bytes = await readAssetBytes(file, assertActive); }
    catch { assertActive(); return unavailable('KDNA_ASSET_INPUT_INVALID', { value: file, reason: 'unreadable_or_not_regular_file' }, { human: humanOutput, commandName: 'protect', noWrap }); }
    assertActive();
    const result = await protectAsset(bytes, password, { now });
    assertActive();
    if (result.status !== 'produced') {
      await emitResult({ status: 'rejected', code: result.code ?? 'KDNA_PROTECT_FAILED', stage: 'protect', action_authorized: false, creation_accepted: false }, r => renderRejectionHuman('protect', r, { noWrap }));
      return 1;
    }
    let saved;
    try { saved = await saveNewAsset(options['--output'], result.bytes, assertActive, { mode: 0o600 }); }
    catch (error) {
      assertActive();
      await emitResult({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }, r => renderRejectionHuman('protect', r, { noWrap }));
      return 1;
    }
    assertActive();
    const protectOut = {
      status: 'saved',
      output: { file: options['--output'], bytes: result.bytes.length, sha256: createHash('sha256').update(result.bytes).digest('hex'), cleanup: saved.cleanup },
      protection: { kind: 'password', profile: 'password', encrypted_entries: ['payload.kdnab'], plaintext_metadata: ['kdna.json'], offline: true },
      plaintext_metadata_notice: 'Outer manifest fields (title, summary, creator, keywords, version) remain unencrypted in kdna.json so readers can identify the file; only payload.kdnab is AEAD-encrypted.',
      evidence: result.evidence,
      states: independentStates(),
      action_authorized: false,
      creation_accepted: false,
      adoption: 'not_observed',
    };
    await emitResult(protectOut, renderProtectHuman);
    return 0;
  }
  if (command === 'unprotect') {
    let bytes, password;
    try { password = await passwordBytes('shared'); }
    catch (error) { await emitResult(passwordRefusal(error), r => renderRejectionHuman('unprotect', r, { noWrap })); return 1; }
    try { bytes = await readAssetBytes(file, assertActive); }
    catch { assertActive(); return unavailable('KDNA_ASSET_INPUT_INVALID', { value: file, reason: 'unreadable_or_not_regular_file' }, { human: humanOutput, commandName: 'unprotect', noWrap }); }
    assertActive();
    const result = await unprotectAsset(bytes, password, { now, slotIndex: slotFor('shared') });
    assertActive();
    if (result.status !== 'produced') {
      await emitResult({ status: 'rejected', code: result.code ?? 'KDNA_UNPROTECT_FAILED', stage: 'unprotect', action_authorized: false, creation_accepted: false }, r => renderRejectionHuman('unprotect', r, { noWrap }));
      return 1;
    }
    let saved;
    try { saved = await saveNewAsset(options['--output'], result.bytes, assertActive); }
    catch (error) {
      assertActive();
      await emitResult({ status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false, creation_accepted: false }, r => renderRejectionHuman('unprotect', r, { noWrap }));
      return 1;
    }
    assertActive();
    const unprotectOut = {
      status: 'saved',
      output: { file: options['--output'], bytes: result.bytes.length, sha256: createHash('sha256').update(result.bytes).digest('hex'), cleanup: saved.cleanup },
      unprotected_from: { source_A: result.source_A },
      evidence: result.evidence,
      states: independentStates(),
      action_authorized: false,
      creation_accepted: false,
      adoption: 'not_observed',
    };
    await emitResult(unprotectOut, renderUnprotectHuman);
    return 0;
  }
  if (command === 'diff') {
    const {
      diffViews, compactDiffResult, renderDiffHuman,
      diffStructuralParity, renderStructuralParityHuman,
      normalizeReviewTarget, auditDiffRegressions,
    } = getDiff();
    if (options['--audit-regression'] === true) {
      const { extractCatalogRoutingHints } = loadCatalogRoutingHintsEngine();
      const loadAuditTarget = async (targetPath, side) => {
        let probeBytes;
        try { probeBytes = await readBoundedFile(targetPath, 25 * 1024 * 1024, 'KDNA_ASSET_INPUT_INVALID', assertActive); }
        catch {
          assertActive();
          return { ok: false, error: { status: 'rejected', code: 'KDNA_ASSET_INPUT_INVALID', file: targetPath, reason: 'unreadable_or_over_limit', action_authorized: false } };
        }
        assertActive();
        const isKdnaContainer = targetPath.toLowerCase().endsWith('.kdna')
          || (probeBytes.length >= 4 && probeBytes[0] === 0x50 && probeBytes[1] === 0x4b);
        if (isKdnaContainer) {
          const admission = await whole(targetPath, 'whole_asset', side);
          if (admission.status !== 'accepted') return { ok: false, error: admission };
          const view = viewOf(admission);
          if (!view) return { ok: false, error: { status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED', action_authorized: false } };
          const outerSummary = readUnencryptedManifestSummary(probeBytes);
          let outerManifest = null;
          try {
            const entries = readZipEntryTable(probeBytes);
            const mEntry = entries?.get('kdna.json');
            if (mEntry?.decoded) outerManifest = JSON.parse(mEntry.decoded.toString('utf8'));
          } catch { outerManifest = null; }
          const normalized = normalizeReviewTarget(view, {
            file: targetPath,
            sourceKind: 'container',
            outerSummary,
            outerManifest,
          });
          return { ok: true, kind: 'container', view, normalized };
        }
        let parsedInput;
        try { parsedInput = parseJsonBytes(probeBytes); }
        catch {
          return { ok: false, error: { status: 'rejected', code: 'KDNA_ASSET_INPUT_INVALID', file: targetPath, reason: 'not_valid_container_or_draft_json', action_authorized: false } };
        }
        if (isDoubleSerializedJsonString(parsedInput)) {
          return { ok: false, error: buildDoubleSerializedRejection(targetPath) };
        }
        const checked = await validateWithCore(parsedInput);
        if (checked.status !== 'valid') {
          return {
            ok: false,
            error: {
              status: 'rejected',
              code: checked.input_kind === 'draft' ? 'KDNA_DRAFT_INVALID' : 'KDNA_ASSET_INPUT_INVALID',
              file: targetPath,
              reason: 'invalid_diff_input',
              diagnostics: checked.diagnostics ?? [],
              action_authorized: false,
            },
          };
        }
        const unwrapped = parsedInput?.status === 'source_opened' && parsedInput?.edits ? parsedInput.edits : parsedInput;
        const isDraftInput = unwrapped?.format === DRAFT_FORMAT;
        const compiled = isDraftInput ? compileDraft(unwrapped) : unwrapped;
        const normalized = normalizeReviewTarget(compiled, {
          file: targetPath,
          sourceKind: isDraftInput ? 'draft' : 'authored',
          ...(isDraftInput ? { draft: unwrapped } : {}),
        });
        return { ok: true, kind: isDraftInput ? 'draft' : 'authored', view: null, normalized };
      };
      const computeAuditHints = (loaded) => {
        if (typeof extractCatalogRoutingHints !== 'function') return undefined;
        const norm = loaded.normalized;
        if (loaded.kind === 'container' && loaded.view?.ir) {
          return extractCatalogRoutingHints({
            ir: loaded.view.ir,
            sections: norm.sections.length ? norm.sections : undefined,
            catalog: loaded.view.ir.catalog,
          });
        }
        const payload = norm.syntheticInput?.payload ?? {};
        const payloadJudgments = Array.isArray(payload.judgments) ? payload.judgments : [];
        const irLike = {
          nodes: [
            {
              role: 'asset_declaration',
              value: {
                extensions: Array.isArray(payload.extensions) ? payload.extensions : [],
                languages: Array.isArray(norm.languages) ? norm.languages : [],
              },
            },
            ...payloadJudgments.map(j => ({ role: 'judgment', value: j })),
          ],
          relationships: Array.isArray(payload.relationships) ? payload.relationships : [],
          catalog: norm.judgments.map(j => ({ judgment_id: j.id, focus: j.focus })),
        };
        return extractCatalogRoutingHints({
          ir: irLike,
          sections: norm.sections.length ? norm.sections : undefined,
          catalog: irLike.catalog,
        });
      };
      const leftLoaded = await loadAuditTarget(file, 'left');
      if (!leftLoaded.ok) { await emitResult(leftLoaded.error, r => renderRejectionHuman('diff', r, { noWrap })); return 1; }
      const rightLoaded = await loadAuditTarget(second, 'right');
      if (!rightLoaded.ok) { await emitResult(rightLoaded.error, r => renderRejectionHuman('diff', r, { noWrap })); return 1; }
      const baselineRoutingHints = computeAuditHints(leftLoaded);
      const candidateRoutingHints = computeAuditHints(rightLoaded);
      const failOnRegression = options['--fail-on-regression'] === true;
      const report = auditDiffRegressions(leftLoaded.normalized, rightLoaded.normalized, {
        baselineFile: file,
        candidateFile: second,
        ...(baselineRoutingHints ? { baselineRoutingHints } : {}),
        ...(candidateRoutingHints ? { candidateRoutingHints } : {}),
        failOnRegression,
      });
      await emitResult(report, r => renderDiffRegressionAuditHuman(r, { noWrap }));
      return (failOnRegression && report.regressions.length > 0) ? 1 : 0;
    }
    if (Array.isArray(options._gitExtDiffArgs)) {
      const [gitPath, oldFile, oldHex, _oldMode, newFile, newHex] = options._gitExtDiffArgs;
      const isNullSide = (f, hex) => f === '/dev/null' || /^0+$/.test(String(hex || '')) || (f.toLowerCase() === 'nul');
      const oldMissing = isNullSide(oldFile, oldHex);
      const newMissing = isNullSide(newFile, newHex);
      const renderSingleSideSummary = async (label, sideFile, sideTag) => {
        const adm = await whole(sideFile, 'whole_asset', sideTag);
        if (adm.status !== 'accepted') {
          await write(`${label}: ${gitPath} (${adm.code ?? adm.status ?? 'unreadable'})\n`);
          return 0;
        }
        const v = viewOf(adm);
        const cat = Array.isArray(v?.ir?.catalog) ? v.ir.catalog : [];
        const lines = [
          `=== ${label} .kdna container: ${gitPath} ===`,
          `Asset: ${v?.asset?.asset_id ?? '?'}@${v?.asset?.asset_version ?? '?'} (${pluralJudgments(cat.length)})`,
        ];
        for (const item of cat) {
          lines.push(`  ${label === 'Added' ? '+' : '-'} ${item.judgment_id}${item.focus ? ` — ${item.focus}` : ''}`);
        }
        await write(lines.join('\n') + '\n');
        return 0;
      };
      if (oldMissing && !newMissing) return renderSingleSideSummary('Added', newFile, 'right');
      if (newMissing && !oldMissing) return renderSingleSideSummary('Deleted', oldFile, 'left');
      if (oldMissing && newMissing) return 0;
      const left = await whole(oldFile, 'whole_asset', 'left');
      if (left.status !== 'accepted') { await write(renderRejectionHuman('diff', left, { noWrap }) + '\n'); return 1; }
      const right = await whole(newFile, 'whole_asset', 'right');
      if (right.status !== 'accepted') { await write(renderRejectionHuman('diff', right, { noWrap }) + '\n'); return 1; }
      const leftView = viewOf(left), rightView = viewOf(right);
      if (!leftView || !rightView) { await write(renderRejectionHuman('diff', { status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED' }, { noWrap }) + '\n'); return 1; }
      const result = diffViews(leftView, rightView);
      const verbose = options['--verbose'] === true;
      await write(`=== KDNA Semantic Diff: ${gitPath} ===\n` + renderDiffHuman(result, { verbose, noWrap }) + '\n');
      return 0;
    }
    const left = await whole(file, 'whole_asset', 'left');
    if (left.status !== 'accepted') { await emitResult(left, result => renderRejectionHuman('diff', result, { noWrap })); return 1; }
    const right = await whole(second, 'whole_asset', 'right');
    if (right.status !== 'accepted') { await emitResult(right, result => renderRejectionHuman('diff', result, { noWrap })); return 1; }
    const leftView = viewOf(left), rightView = viewOf(right);
    if (!leftView || !rightView) { await emitResult({ status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED' }, result => renderRejectionHuman('diff', result, { noWrap })); return 1; }
    if (options['--structural-parity'] === true) {
      const parityRes = diffStructuralParity(leftView, rightView);
      await emitResult(parityRes, r => renderStructuralParityHuman(r, { noWrap }));
      return parityRes.parity ? 0 : 1;
    }
    const result = diffViews(leftView, rightView);
    const output = options['--compact'] === true ? compactDiffResult(result) : result;
    const verbose = options['--verbose'] === true;
    await emitResult(output, r => renderDiffHuman(r, { verbose, noWrap }));
    return 0;
  }
  if (command === 'review') {
    const inferredJson = typeof options['--output'] === 'string' && options['--output'].endsWith('.json');
    const reviewFormat = options['--json'] === true ? 'json' : (options['--format'] ?? (inferredJson ? 'json' : 'markdown'));
    const reviewHuman = reviewFormat !== 'json';
    const emitReview = async (result, render) => reviewHuman ? write(render(result)) : emit(result);
    const { extractCatalogRoutingHints } = loadCatalogRoutingHintsEngine();
    const { normalizeReviewTarget, buildReviewStageA, diffReviewTargets } = getDiff();

    const buildSyntheticViewFromCompiled = (compiled) => {
      const m = compiled?.manifest ?? {};
      const p = compiled?.payload ?? {};
      const judgments = Array.isArray(p.judgments) ? p.judgments : [];
      const nodes = [
        {
          role: 'asset_declaration',
          value: {
            asset_id: m.asset_id ?? p.asset?.asset_id ?? null,
            asset_uid: m.asset_uid ?? p.asset_uid ?? null,
            version: m.version ?? p.asset?.asset_version ?? null,
            judgment_version: m.judgment_version ?? p.asset?.judgment_version ?? null,
            title: m.title ?? null,
            summary: m.summary ?? null,
            description: m.description ?? null,
            languages: Array.isArray(m.languages) ? m.languages : [],
            creator: m.creator ?? null,
            license: m.license ?? null,
            scope: p.scope ?? null,
            declarations: p.declarations ?? {},
            kernel: p.kernel ?? null,
            extensions: Array.isArray(p.extensions) ? p.extensions : [],
          },
        },
        ...judgments.map(j => ({ role: 'judgment', target: { id: j.id }, value: j })),
        ...(Array.isArray(p.actors) ? p.actors.map(a => ({ role: 'actor', target: { id: a.id }, value: a })) : []),
        ...(Array.isArray(p.materials) ? p.materials.map(mat => ({ role: 'material', target: { id: mat.id }, value: mat })) : []),
        ...(Array.isArray(p.reasons) ? p.reasons.map(r => ({ role: 'reason', target: { id: r.id }, value: r })) : []),
        ...(Array.isArray(p.sources) ? p.sources.map(s => ({ role: 'source', target: { id: s.id }, value: s })) : []),
        ...(Array.isArray(p.conditions) ? p.conditions.map(c => ({ role: 'condition', target: { id: c.id }, value: c })) : []),
        ...(Array.isArray(p.shared_declarations) ? p.shared_declarations.map(sd => ({ role: 'shared_declaration', target: { id: sd.id }, value: sd })) : []),
        ...(Array.isArray(p.examples) ? p.examples.map(ex => ({ role: 'example', target: { id: ex.id }, value: ex })) : []),
        ...(Array.isArray(p.revisions) ? p.revisions.map(rev => ({ role: 'revision', value: rev })) : []),
        ...(Array.isArray(p.declarations?.boundaries?.value)
          ? p.declarations.boundaries.value.map(b => ({ role: 'boundary', owner: { kind: 'asset' }, value: b }))
          : []),
        ...(Array.isArray(p.exceptions) ? p.exceptions.map(e => ({ role: 'exception', owner: { kind: 'asset' }, value: e })) : []),
        ...(Array.isArray(p.misuse) ? p.misuse.map(mi => ({ role: 'misuse', owner: { kind: 'asset' }, value: mi })) : []),
      ];
      return {
        asset: {
          asset_id: m.asset_id ?? p.asset?.asset_id ?? null,
          asset_uid: m.asset_uid ?? p.asset_uid ?? null,
          asset_version: m.version ?? p.asset?.asset_version ?? null,
          judgment_version: m.judgment_version ?? p.asset?.judgment_version ?? null,
          languages: Array.isArray(m.languages) ? m.languages : [],
        },
        digests: { A: { observed: null }, C: { observed: null }, E: { observed: null } },
        ir: {
          nodes,
          catalog: judgments.map(j => ({ judgment_id: j.id, focus: j.focus, ...(j.lifecycle ? { lifecycle: j.lifecycle } : {}) })),
          relationships: Array.isArray(p.relationships) ? p.relationships : [],
        },
      };
    };

    const loadReviewTarget = async (targetPath, side = 'shared') => {
      let probeBytes;
      try { probeBytes = await readBoundedFile(targetPath, 25 * 1024 * 1024, 'KDNA_ASSET_INPUT_INVALID', assertActive); }
      catch {
        assertActive();
        return { ok: false, error: { status: 'rejected', code: 'KDNA_ASSET_INPUT_INVALID', file: targetPath, reason: 'unreadable_or_over_limit', action_authorized: false } };
      }
      assertActive();
      const isKdnaContainer = targetPath.toLowerCase().endsWith('.kdna')
        || (probeBytes.length >= 4 && probeBytes[0] === 0x50 && probeBytes[1] === 0x4b);
      if (isKdnaContainer) {
        const admission = await whole(targetPath, 'whole_asset', side);
        if (admission.status !== 'accepted') return { ok: false, error: admission };
        const view = viewOf(admission);
        if (!view) return { ok: false, error: { status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED', action_authorized: false } };
        const outerSummary = readUnencryptedManifestSummary(probeBytes);
        let outerManifest = null;
        try {
          const entries = readZipEntryTable(probeBytes);
          const mEntry = entries?.get('kdna.json');
          if (mEntry?.decoded) outerManifest = JSON.parse(mEntry.decoded.toString('utf8'));
        } catch { outerManifest = null; }
        const normalized = normalizeReviewTarget(view, {
          file: targetPath,
          sourceKind: 'container',
          outerSummary,
          outerManifest,
        });
        return { ok: true, kind: 'container', view, normalized };
      }
      let parsedInput;
      try { parsedInput = parseJsonBytes(probeBytes); }
      catch {
        return { ok: false, error: { status: 'rejected', code: 'KDNA_ASSET_INPUT_INVALID', file: targetPath, reason: 'not_valid_container_or_draft_json', action_authorized: false } };
      }
      if (isDoubleSerializedJsonString(parsedInput)) {
        return { ok: false, error: buildDoubleSerializedRejection(targetPath) };
      }
      const checked = await validateWithCore(parsedInput);
      if (checked.status !== 'valid') {
        const errCode = side === 'baseline'
          ? 'KDNA_ASSET_INPUT_INVALID'
          : (checked.input_kind === 'draft' ? 'KDNA_DRAFT_INVALID' : 'KDNA_ASSET_INPUT_INVALID');
        return {
          ok: false,
          error: {
            status: 'rejected',
            code: errCode,
            file: targetPath,
            reason: side === 'baseline' ? 'invalid_baseline_input' : 'invalid_review_input',
            diagnostics: checked.diagnostics ?? [],
            action_authorized: false,
          },
        };
      }
      const unwrapped = parsedInput?.status === 'source_opened' && parsedInput?.edits ? parsedInput.edits : parsedInput;
      const isDraftInput = unwrapped?.format === DRAFT_FORMAT;
      const compiled = isDraftInput ? compileDraft(unwrapped) : unwrapped;
      const normalized = normalizeReviewTarget(compiled, {
        file: targetPath,
        sourceKind: isDraftInput ? 'draft' : 'authored',
        ...(isDraftInput ? { draft: unwrapped } : {}),
      });
      const syntheticView = buildSyntheticViewFromCompiled(compiled);
      return { ok: true, kind: isDraftInput ? 'draft' : 'authored', view: syntheticView, normalized };
    };

    const computeRoutingHintsForLoaded = (loaded) => {
      if (typeof extractCatalogRoutingHints !== 'function') return undefined;
      const norm = loaded.normalized;
      if (loaded.kind === 'container' && loaded.view?.ir) {
        return extractCatalogRoutingHints({
          ir: loaded.view.ir,
          sections: norm.sections.length ? norm.sections : undefined,
          catalog: loaded.view.ir.catalog,
        });
      }
      const payload = norm.syntheticInput?.payload ?? {};
      const payloadJudgments = Array.isArray(payload.judgments) ? payload.judgments : [];
      const irLike = {
        nodes: [
          {
            role: 'asset_declaration',
            value: {
              extensions: Array.isArray(payload.extensions) ? payload.extensions : [],
              languages: Array.isArray(norm.languages) ? norm.languages : [],
            },
          },
          ...payloadJudgments.map(j => ({ role: 'judgment', value: j })),
        ],
        relationships: Array.isArray(payload.relationships) ? payload.relationships : [],
        catalog: norm.judgments.map(j => ({ judgment_id: j.id, focus: j.focus })),
      };
      return extractCatalogRoutingHints({
        ir: irLike,
        sections: norm.sections.length ? norm.sections : undefined,
        catalog: irLike.catalog,
      });
    };

    if (options['--stage-a'] === true) {
      const loaded = await loadReviewTarget(file, 'shared');
      if (!loaded.ok) { await emitReview(loaded.error, r => renderRejectionHuman('review', r, { noWrap })); return 1; }
      const report = buildReviewStageA(loaded.normalized, { extractCatalogRoutingHints });
      const rendered = reviewFormat === 'json' ? JSON.stringify(report, null, 2) + '\n' : renderReviewStageAHuman(report);
      if (options['--output']) {
        try {
          await saveNewAsset(options['--output'], Buffer.from(rendered, 'utf8'), assertActive);
        } catch (error) {
          const failObj = { status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false };
          await emitReview(failObj, r => renderRejectionHuman('review', r, { noWrap }));
          return 1;
        }
        if (reviewFormat === 'json') {
          await emit({
            status: 'saved',
            format: report.format,
            output: { file: options['--output'], bytes: Buffer.byteLength(rendered, 'utf8') },
            judgment_count: report.stage_a_summary.judgment_count,
            human_approval_required: true,
            stage_b_evaluated: false,
            action_authorized: false,
          });
        } else {
          await write(`Saved Stage A review sheet (${pluralJudgments(report.stage_a_summary.judgment_count)}) to ${options['--output']}\n`);
        }
        return 0;
      }
      if (reviewFormat === 'json') await emit(report);
      else await write(rendered);
      return 0;
    }

    if (options['--diff-against'] !== undefined) {
      const baselinePath = options['--diff-against'];
      const candidateLoaded = await loadReviewTarget(file, 'shared');
      if (!candidateLoaded.ok) { await emitReview(candidateLoaded.error, r => renderRejectionHuman('review', r, { noWrap })); return 1; }
      const baselineLoaded = await loadReviewTarget(baselinePath, 'baseline');
      if (!baselineLoaded.ok) { await emitReview(baselineLoaded.error, r => renderRejectionHuman('review', r, { noWrap })); return 1; }
      const baselineRoutingHints = computeRoutingHintsForLoaded(baselineLoaded);
      const candidateRoutingHints = computeRoutingHintsForLoaded(candidateLoaded);
      const report = diffReviewTargets(baselineLoaded.normalized, candidateLoaded.normalized, {
        baselineFile: baselinePath,
        candidateFile: file,
        ...(baselineRoutingHints ? { baselineRoutingHints } : {}),
        ...(candidateRoutingHints ? { candidateRoutingHints } : {}),
      });
      const rendered = reviewFormat === 'json' ? JSON.stringify(report, null, 2) + '\n' : renderReviewDiffHuman(report);
      if (options['--output']) {
        try {
          await saveNewAsset(options['--output'], Buffer.from(rendered, 'utf8'), assertActive);
        } catch (error) {
          const failObj = { status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false };
          await emitReview(failObj, r => renderRejectionHuman('review', r, { noWrap }));
          return 1;
        }
        if (reviewFormat === 'json') {
          await emit({
            status: 'saved',
            format: report.format,
            output: { file: options['--output'], bytes: Buffer.byteLength(rendered, 'utf8') },
            judgment_count: report.candidate.judgment_count,
            regression_count: report.regressions.length,
            human_approval_required: true,
            stage_b_evaluated: false,
            action_authorized: false,
          });
        } else {
          await write(`Saved review diff sheet (${pluralJudgments(report.candidate.judgment_count)}, ${report.regressions.length} regression(s)) to ${options['--output']}\n`);
        }
        return 0;
      }
      if (reviewFormat === 'json') await emit(report);
      else await write(rendered);
      return 0;
    }

    const loaded = await loadReviewTarget(file, 'shared');
    if (!loaded.ok) { await emitReview(loaded.error, r => renderRejectionHuman('review', r)); return 1; }
    const doc = buildReviewDocument(loaded.view);
    const rendered = reviewFormat === 'json' ? JSON.stringify(doc, null, 2) + '\n' : renderReviewHuman(doc);
    if (options['--output']) {
      try {
        await saveNewAsset(options['--output'], Buffer.from(rendered, 'utf8'), assertActive);
      } catch (error) {
        const fail = { status: 'save_failed', code: error.message === 'KDNA_OUTPUT_EXISTS' ? error.message : 'KDNA_SAVE_FAILED', action_authorized: false };
        await emitReview(fail, r => renderRejectionHuman('review', r));
        return 1;
      }
      if (reviewFormat === 'json') {
        await emit({ status: 'saved', format: doc.format, output: { file: options['--output'], bytes: Buffer.byteLength(rendered, 'utf8') }, judgment_count: doc.judgment_count, action_authorized: false });
      } else {
        await write(`Saved author review sheet (${pluralJudgments(doc.judgment_count)}) to ${options['--output']}\n`);
      }
      return 0;
    }
    if (reviewFormat === 'json') await emit(doc);
    else await write(rendered);
    return 0;
  }
  if (command === 'inspect' && options['--metadata'] === true) {
    let bytes;
    try { bytes = await readAssetBytes(file, assertActive); }
    catch {
      assertActive();
      await emitResult({ status: 'rejected', code: 'KDNA_ASSET_INPUT_INVALID', action_authorized: false }, result => renderRejectionHuman('inspect', result, { noWrap }));
      return 1;
    }
    assertActive();
    const summary = readUnencryptedManifestSummary(bytes);
    if (!summary) {
      await emitResult({ status: 'rejected', code: 'KDNA_ASSET_INPUT_INVALID', reason: 'not a readable KDNA container manifest', action_authorized: false }, result => renderRejectionHuman('inspect', result, { noWrap }));
      return 1;
    }
    const result = {
      status: 'metadata_only',
      locked: summary.locked,
      asset: summary.asset,
      ...(summary.protection ? { protection: summary.protection } : {}),
      entries: summary.entries,
      plaintext_metadata_notice: 'Outer manifest read without decrypting payload.kdnab; payload integrity and judgments were not admitted or verified.',
      states: { ...independentStates(), core: 'not_evaluated', interpretation: 'not_evaluated' },
      action_authorized: false,
    };
    await emitResult(result, renderInspectHuman);
    return 0;
  }
  if (command === 'lint') {
    const runClosure = options['--no-closure'] !== true;
    const runStaleness = options['--staleness'] === true;
    const runTrace = options['--trace-check'] === true;
    const runCatalogPreview = options['--catalog-preview'] === true;
    const formatOnly = options['--format-only'] === true;
    const requireCraftClean = options['--require-craft-clean'] === true;
    const failOn = options['--fail-on'] ?? 'error';
    const allowReadLint = options['--allow-read'] === true;
    const staleAfterDays = options['--stale-after-days'] !== undefined ? Number(options['--stale-after-days']) : 365;
    const asOf = options['--as-of'] ?? new Date(now()).toISOString().slice(0, 10);
    const { extractCatalogRoutingHints, cueEngine } = loadCatalogRoutingHintsEngine();

    let probeBytes;
    try { probeBytes = await readBoundedFile(file, 25 * 1024 * 1024, 'KDNA_ASSET_INPUT_INVALID', assertActive); }
    catch {
      assertActive();
      return unavailable('KDNA_ASSET_INPUT_INVALID', { value: file, reason: 'unreadable_or_over_limit' }, { human: humanOutput, commandName: 'lint', noWrap });
    }
    assertActive();
    const isKdnaContainer = file.toLowerCase().endsWith('.kdna') || (probeBytes.length >= 4 && probeBytes[0] === 0x50 && probeBytes[1] === 0x4b);

    const decideLintExit = (errors, sysWarns, closureInfo, craftAdvisories, traceInfo = null) => {
      if (errors.length > 0 || (traceInfo?.error_count ?? 0) > 0) return 1;
      const hasSystem = (sysWarns?.warning_count ?? 0) > 0
        || ((closureInfo?.cascade_warnings?.length ?? 0) > 0)
        || ((closureInfo?.joint_warnings?.length ?? 0) > 0);
      const hasAdvisory = craftAdvisories.length > 0 || ((traceInfo?.warning_count ?? 0) > 0);
      if (failOn === 'system' && hasSystem) return 1;
      if (failOn === 'advisory' && (hasSystem || hasAdvisory)) return 1;
      return 0;
    };

    if (isKdnaContainer) {
      if ((requireCraftClean || runCatalogPreview) && !allowReadLint) {
        const triggerFlags = [
          ...(requireCraftClean ? ['--require-craft-clean'] : []),
          ...(runCatalogPreview ? ['--catalog-preview'] : []),
        ];
        await emitResult({
          status: 'rejected',
          code: 'KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM',
          diagnostic: {
            flags: triggerFlags,
            reason: runCatalogPreview && !requireCraftClean
              ? 'allow_read_required_for_catalog_preview'
              : 'allow_read_required_for_craft_clean_claim',
            hint: runCatalogPreview && !requireCraftClean
              ? 'Pass --allow-read alongside --catalog-preview when previewing catalog routing cues from a .kdna container.'
              : 'Pass --allow-read alongside --require-craft-clean when asserting a .kdna container is craft-clean.',
          },
          action_authorized: false,
        }, r => renderRejectionHuman('lint', r, { noWrap }));
        return 2;
      }
      const admission = await whole(file, 'whole_asset');
      if (admission.status !== 'accepted') {
        if (admission.code === 'KDNA_PASSWORD_REQUIRED' || String(admission.code || '').startsWith('KDNA_PASSWORD_')) {
          await emitResult(admission, r => renderRejectionHuman('lint', r, { noWrap }));
          return 1;
        }
        const rawDiags = Array.isArray(admission.core?.diagnostics) && admission.core.diagnostics.length
          ? admission.core.diagnostics.map(d => ({ field: d.field ?? '/', code: d.code ?? d.reason ?? 'core_rejected', message: `Container failed Core admission (${d.code ?? d.reason ?? admission.status}).` }))
          : [{ field: '/', code: admission.code ?? admission.reason ?? 'core_rejected', message: 'Container failed Core admission.' }];
        const errReport = {
          format: 'kdna.lint/1',
          status: 'errors',
          target_kind: 'container',
          judgment_count: 0,
          fail_on: failOn,
          read_disclosed: false,
          errors: rawDiags,
          system_warnings: { status: 'clean', warning_count: 0, warnings: [] },
          craft_advisories: [],
          ...(runClosure ? { closure: null } : {}),
          ...(runTrace ? { trace_check: null } : {}),
          ...(runStaleness ? { staleness: null } : {}),
          action_authorized: false,
        };
        await emitResult(errReport, renderLintHuman);
        return 1;
      }
      const view = viewOf(admission);
      if (!view) {
        await emitResult({ status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED', action_authorized: false }, r => renderRejectionHuman('lint', r, { noWrap }));
        return 1;
      }
      // Reconstruct lightweight {manifest, payload} from already-admitted view.ir in memory
      // so craft advisories run in < 5 ms without a second decryption pass or prose leak.
      const outerSummary = readUnencryptedManifestSummary(probeBytes);
      let outerManifest = null;
      try {
        const entries = readZipEntryTable(probeBytes);
        const mEntry = entries?.get('kdna.json');
        if (mEntry?.decoded) outerManifest = JSON.parse(mEntry.decoded.toString('utf8'));
      } catch { outerManifest = null; }
      const {
        syntheticInput,
        extraExceptions,
        extraRelationships,
        extraReasons,
        extraExamples,
      } = buildSyntheticInputFromView(view, outerSummary, outerManifest);
      const containerSections = extractReadingSections(syntheticInput.payload.extensions);
      const containerRoutingHints = typeof extractCatalogRoutingHints === 'function'
        ? extractCatalogRoutingHints({
            ir: view.ir,
            sections: containerSections.length ? containerSections : undefined,
            catalog: view.ir.catalog,
          })
        : undefined;
      const sys = systemWarnings(view.ir);
      const rawAdvisories = computeAdvisories(syntheticInput, false);
      const tierB = evaluateTierBAdvisories(syntheticInput, {
        allowRead: allowReadLint,
        ...(containerRoutingHints ? { routingHints: containerRoutingHints } : {}),
      });
      let catalogPreview = null;
      if (runCatalogPreview) {
        const rawPreview = buildCatalogPreview(syntheticInput, {
          ir: view.ir,
          sections: containerSections.length ? containerSections : undefined,
          catalog: view.ir.catalog,
          extractCatalogRoutingHints,
          cueEngine,
          allowRead: allowReadLint,
        });
        const { routing_advisories: _ra, ...previewPublic } = rawPreview;
        catalogPreview = previewPublic;
      }
      // Enforce zero prose disclosure on .kdna when --allow-read is omitted:
      // keep only structural codes, JSON pointer paths, and non-prose structural metrics.
      const baseSafeAdvisories = allowReadLint
        ? rawAdvisories
        : rawAdvisories.map(a => ({ code: a.code, path: a.path }));
      const safeAdvisories = [...baseSafeAdvisories, ...tierB.advisories];
      const craftCheck = formatOnly ? null : evaluateCraftChecks(syntheticInput, {
        allowRead: allowReadLint,
        extraExceptions,
        extraRelationships,
        extraReasons,
        extraExamples,
      });
      const closure = runClosure ? analyzeClosureCascades(view.ir, { allowRead: allowReadLint }) : null;
      const traceCheck = runTrace ? runTraceCheck(view.ir, { allowRead: allowReadLint }) : null;
      const containerErrors = [
        ...(traceCheck ? traceCheck.errors : []),
        ...(craftCheck ? craftCheck.errors : []),
      ];
      const allCraftAdvisories = craftCheck ? [...safeAdvisories, ...craftCheck.warnings] : safeAdvisories;
      const staleness = runStaleness
        ? scanStalenessSpans(
            { manifest: syntheticInput.manifest, ir: view.ir },
            { asOf, staleAfterDays, allowRead: allowReadLint },
          )
        : null;
      const exitCode = decideLintExit(containerErrors, sys, closure, allCraftAdvisories, traceCheck);
      const hasWarnings = sys.warning_count > 0
        || allCraftAdvisories.length > 0
        || (closure?.cascade_warnings?.length ?? 0) > 0
        || (closure?.joint_warnings?.length ?? 0) > 0
        || (traceCheck?.warning_count ?? 0) > 0;
      const craftCleanClaimAllowed = !formatOnly && allowReadLint && (craftCheck?.error_count ?? 1) === 0;
      const craftClaimRefusalCode = formatOnly
        ? 'KDNA_LINT_FORMAT_ONLY_NOT_CRAFT_CLEAN'
        : (!allowReadLint
          ? 'KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM'
          : ((craftCheck?.error_count ?? 0) > 0 ? 'KDNA_LINT_CRAFT_FAILED' : null));
      const report = {
        format: 'kdna.lint/1',
        status: containerErrors.length > 0 ? 'errors' : (hasWarnings ? 'warnings' : 'clean'),
        tiers: {
          FORMAT_VALID: true,
          CRAFT_CHECKED: formatOnly ? 'skipped' : (craftCheck.error_count === 0 ? 'passed' : 'failed'),
          HUMAN_APPROVED: 'not_evaluated',
        },
        craft_clean_claim_allowed: craftCleanClaimAllowed,
        ...(craftClaimRefusalCode ? { craft_claim_refusal_code: craftClaimRefusalCode } : {}),
        target_kind: 'container',
        asset: {
          asset_id: view.asset?.asset_id ?? null,
          asset_version: view.asset?.asset_version ?? null,
          ...(view.digests?.A?.observed ? { artifact_digest: view.digests.A.observed } : {}),
        },
        judgment_count: Array.isArray(view.ir?.catalog) ? view.ir.catalog.length : 0,
        fail_on: failOn,
        format_only: formatOnly,
        threshold_exceeded: exitCode !== 0,
        read_disclosed: allowReadLint,
        errors: containerErrors,
        ...(craftCheck ? { craft_check: craftCheck } : {}),
        system_warnings: sys,
        craft_advisories: safeAdvisories,
        catalog_budget: tierB.catalog_metrics,
        ...(catalogPreview ? { catalog_preview: catalogPreview } : {}),
        ...(runClosure ? { closure } : {}),
        ...(runTrace ? { trace_check: traceCheck } : {}),
        ...(runStaleness ? { staleness } : {}),
        action_authorized: false,
      };
      await emitResult(report, renderLintHuman);
      return exitCode;
    }

    let parsedInput;
    try { parsedInput = parseJsonBytes(probeBytes); }
    catch (error) {
      return unavailable('KDNA_AUTHORED_INPUT_INVALID', error?.diagnostic ?? { field: '/', reason: 'not_json', expected: 'one UTF-8 JSON object' }, { human: humanOutput, commandName: 'lint', noWrap });
    }
    if (isDoubleSerializedJsonString(parsedInput)) {
      return rejectDoubleSerialized(file, { human: humanOutput, commandName: 'lint' });
    }
    const checked = await validateWithCore(parsedInput);
    if (checked.status !== 'valid') {
      const errReport = {
        format: 'kdna.lint/1',
        status: 'errors',
        target_kind: parsedInput?.format === DRAFT_FORMAT ? 'draft' : 'authored',
        judgment_count: 0,
        fail_on: failOn,
        threshold_exceeded: true,
        errors: checked.diagnostics ?? [],
        system_warnings: { status: 'clean', warning_count: 0, warnings: [] },
        craft_advisories: [],
        ...(runClosure ? { closure: null } : {}),
        ...(runTrace ? { trace_check: null } : {}),
        ...(runStaleness ? { staleness: null } : {}),
        action_authorized: false,
      };
      await emitResult(errReport, renderLintHuman);
      return 1;
    }
    const unwrapped = parsedInput?.status === 'source_opened' && parsedInput?.edits ? parsedInput.edits : parsedInput;
    const compiled = unwrapped?.format === DRAFT_FORMAT ? compileDraft(unwrapped) : unwrapped;
    const compiledJudgments = Array.isArray(compiled?.payload?.judgments) ? compiled.payload.judgments : [];
    const compiledExtensions = Array.isArray(compiled?.payload?.extensions) ? compiled.payload.extensions : [];
    const compiledRelationships = Array.isArray(compiled?.payload?.relationships) ? compiled.payload.relationships : [];
    const draftCatalog = compiledJudgments.map(j => ({
      judgment_id: j.id,
      focus: j.focus,
      ...(j.lifecycle ? { lifecycle: j.lifecycle } : {}),
    }));
    const draftSections = extractReadingSections(compiledExtensions.length ? compiledExtensions : unwrapped?.sections);
    const draftIrLike = {
      nodes: [
        {
          role: 'asset_declaration',
          value: {
            extensions: compiledExtensions,
            languages: Array.isArray(compiled?.manifest?.languages) ? compiled.manifest.languages : [],
          },
        },
        ...compiledJudgments.map(j => ({ role: 'judgment', value: j })),
      ],
      relationships: compiledRelationships,
      catalog: draftCatalog,
    };
    const draftRoutingHints = typeof extractCatalogRoutingHints === 'function'
      ? extractCatalogRoutingHints({
          ir: draftIrLike,
          sections: draftSections.length ? draftSections : undefined,
          catalog: draftCatalog,
        })
      : undefined;
    const sys = systemWarnings(compiled.payload);
    const tierB = evaluateTierBAdvisories(unwrapped, {
      allowRead: true,
      ...(draftRoutingHints ? { routingHints: draftRoutingHints } : {}),
    });
    let catalogPreview = null;
    if (runCatalogPreview) {
      const rawPreview = buildCatalogPreview(unwrapped, {
        ir: draftIrLike,
        sections: draftSections.length ? draftSections : undefined,
        catalog: draftCatalog,
        extractCatalogRoutingHints,
        cueEngine,
        allowRead: true,
      });
      const { routing_advisories: _ra, ...previewPublic } = rawPreview;
      catalogPreview = previewPublic;
    }
    const advisories = [...(checked.advisories ?? []), ...tierB.advisories];
    const craftCheck = formatOnly ? null : evaluateCraftChecks(unwrapped, { allowRead: true });
    const closure = runClosure ? analyzeClosureCascades(compiled.payload, { allowRead: true }) : null;
    const traceCheck = runTrace ? runTraceCheck(unwrapped, { allowRead: true }) : null;
    const draftErrors = [
      ...(traceCheck ? traceCheck.errors : []),
      ...(craftCheck ? craftCheck.errors : []),
    ];
    const allDraftAdvisories = craftCheck ? [...advisories, ...craftCheck.warnings] : advisories;
    const staleness = runStaleness
      ? scanStalenessSpans(unwrapped, { asOf, staleAfterDays, allowRead: true })
      : null;
    const exitCode = decideLintExit(draftErrors, sys, closure, allDraftAdvisories, traceCheck);
    const hasWarnings = sys.warning_count > 0
      || allDraftAdvisories.length > 0
      || (closure?.cascade_warnings?.length ?? 0) > 0
      || (closure?.joint_warnings?.length ?? 0) > 0
      || (traceCheck?.warning_count ?? 0) > 0;
    const craftCleanClaimAllowed = !formatOnly && (craftCheck?.error_count ?? 1) === 0;
    const craftClaimRefusalCode = formatOnly
      ? 'KDNA_LINT_FORMAT_ONLY_NOT_CRAFT_CLEAN'
      : ((craftCheck?.error_count ?? 0) > 0 ? 'KDNA_LINT_CRAFT_FAILED' : null);
    const report = {
      format: 'kdna.lint/1',
      status: draftErrors.length > 0 ? 'errors' : (hasWarnings ? 'warnings' : 'clean'),
      tiers: {
        FORMAT_VALID: true,
        CRAFT_CHECKED: formatOnly ? 'skipped' : (craftCheck.error_count === 0 ? 'passed' : 'failed'),
        HUMAN_APPROVED: 'not_evaluated',
      },
      craft_clean_claim_allowed: craftCleanClaimAllowed,
      ...(craftClaimRefusalCode ? { craft_claim_refusal_code: craftClaimRefusalCode } : {}),
      target_kind: checked.input_kind ?? 'draft',
      asset: {
        asset_id: compiled.manifest?.asset_id ?? null,
        asset_version: compiled.manifest?.version ?? null,
      },
      judgment_count: checked.judgment_count ?? 0,
      fail_on: failOn,
      format_only: formatOnly,
      threshold_exceeded: exitCode !== 0,
      errors: draftErrors,
      ...(craftCheck ? { craft_check: craftCheck } : {}),
      system_warnings: sys,
      craft_advisories: advisories,
      catalog_budget: tierB.catalog_metrics,
      ...(catalogPreview ? { catalog_preview: catalogPreview } : {}),
      ...(runClosure ? { closure } : {}),
      ...(runTrace ? { trace_check: traceCheck } : {}),
      ...(runStaleness ? { staleness } : {}),
      action_authorized: false,
    };
    await emitResult(report, renderLintHuman);
    return exitCode;
  }

  if (command === 'inspect' || command === 'validate') {
    const admission = await whole();
    if (admission.status !== 'accepted') { await emitResult(admission, result => renderRejectionHuman(command, result, { noWrap })); return 1; }
    const view = viewOf(admission);
    if (!view) { await emitResult({ status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED' }, result => renderRejectionHuman(command, result, { noWrap })); return 1; }
    const result = {
      status: 'accepted',
      format_valid: true,
      ...(command === 'validate' ? {
        tier: 'FORMAT_VALID',
        tiers: { FORMAT_VALID: true, CRAFT_CHECKED: 'not_evaluated', HUMAN_APPROVED: 'not_evaluated' },
      } : {}),
      states: { ...independentStates(), core: 'valid', interpretation: 'complete' },
      diagnostics: [],
    };
    if (command === 'inspect' && admission.protectedAdmission) {
      Object.assign(result, { tuple: view.tuple, asset: view.asset, digests: view.digests, ir_digest: view.ir_digest, judgment_count: view.ir.catalog.length, runtime_entry_names: view.runtime_entry_names,
        protection: { status: 'unlocked', profile: 'password', encrypted_entries: ['payload.kdnab'] } });
    } else if (command === 'inspect') {
      Object.assign(result, { tuple: view.tuple, asset: view.asset, digests: view.digests, ir_digest: view.verification.ir_digest.digest, verification: view.verification, judgment_count: view.ir.catalog.length, runtime_entry_names: view.runtime_entry_names });
    }
    // --system adds warnings-only integrity findings; they never change the
    // acceptance, the exit status or any field of the unchanged output shape.
    if (command === 'validate' && options['--system'] === true) result.system = systemWarnings(view.ir);
    await emitResult(result, command === 'inspect' ? renderInspectHuman : renderValidateHuman);
    return 0;
  }
  const { admitRetainedSectionRequest, createRetainedSectionReadAuthority, prepareRetainedSectionRead } = getRetainedCore();
  const { createTrustedHostReadProvider, readRetainedSection } = getRetainedRead();
  let retainedSnapshot = null, retainedView = null, retainedProtected = null, delivered = false;
  const allow = true;
  const authority = createRetainedSectionReadAuthority(() => allow);
  const viewOption = options['--view'];
  if (viewOption !== undefined && !['body', 'full', 'raw'].includes(viewOption)) {
    const modeLike = ['catalog', 'overview', 'exact_selection', 'whole_asset', 'expand'].includes(viewOption);
    const hint = modeLike
      ? `Did you mean \`--mode ${viewOption}\`? Allowed --view values are: body, full, raw.`
      : 'Allowed --view values: body, full, raw.';
    return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--view', value: viewOption, reason: 'invalid_view', hint }, { human: humanOutput, commandName: 'read', noWrap });
  }
  const modelView = loadModelView();
  const view = viewOption ?? 'body';
  // Raw is the library envelope itself, not a model view: the acceptance pin has
  // nothing to accept there, so the combination is refused instead of ignored.
  if (viewOption === 'raw' && options['--view-accept'] !== undefined) {
    return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--view-accept', value: options['--view-accept'], reason: 'view_accept_not_allowed_with_raw', hint: 'Drop --view-accept when using --view raw.' }, { human: humanOutput, commandName: 'read', noWrap });
  }
  // Without the capability the default path prints exactly what this CLI printed
  // before the flag existed; an explicit body request that cannot be honoured is
  // refused rather than quietly answered with the full surface.
  if (viewOption === 'body' && !modelView) return unavailable('KDNA_MODEL_VIEW_UNAVAILABLE', null, { human: humanOutput, commandName: 'read', noWrap });
  const viewAccept = options['--view-accept'] ?? REQUIRED_MODEL_VIEW;
  // An explicit acceptance without an installed projection has nothing to accept.
  if (options['--view-accept'] !== undefined && !modelView) return unavailable('KDNA_MODEL_VIEW_UNAVAILABLE', null, { human: humanOutput, commandName: 'read', noWrap });
  let projectionFailure = null;
  const projected = result => {
    if (view === 'raw') return result;
    if (!modelView) return result;
    try { return modelView.projectModelView(result, { view, mode: result?.envelope?.mode, accept: viewAccept }); }
    catch (error) {
      projectionFailure = error;
      const refusal = { status: 'unavailable', code: typeof error?.code === 'string' ? error.code : 'KDNA_MODEL_VIEW_UNAVAILABLE' };
      if (typeof error?.message === 'string') refusal.message = error.message;
      if (error?.guidance !== undefined) refusal.guidance = error.guidance;
      return refusal;
    }
  };

  function buildReadRenderContext(rawResult, viewObj) {
    const ctx = {};
    const rawContent = rawResult?.envelope?.content;
    const overview = rawContent?.catalog_overview && typeof rawContent.catalog_overview === 'object' ? rawContent.catalog_overview : null;
    if (overview) {
      if (typeof overview.display_name === 'string' && overview.display_name) ctx.displayName = overview.display_name;
      else if (typeof overview.title === 'string' && overview.title) ctx.displayName = overview.title;
      if (typeof overview.highest_question === 'string' && overview.highest_question) ctx.highestQuestion = overview.highest_question;
      if (Array.isArray(overview.sections) && overview.sections.length) ctx.sections = extractReadingSections(overview.sections);
      if (overview.deferred_counts && typeof overview.deferred_counts === 'object') ctx.deferredCounts = overview.deferred_counts;
    }
    const assetIndex = Array.isArray(rawContent?.asset_index)
      ? rawContent.asset_index
      : (Array.isArray(viewObj?.asset_index) ? viewObj.asset_index : (Array.isArray(viewObj?.ir?.asset_index) ? viewObj.ir.asset_index : null));
    const expansionHandles = Array.isArray(rawContent?.expansion_handles) ? rawContent.expansion_handles : null;
    if (assetIndex) ctx.assetIndex = assetIndex;
    if (expansionHandles) ctx.expansionHandles = expansionHandles;

    const nodes = Array.isArray(viewObj?.ir?.nodes) ? viewObj.ir.nodes : [];
    const declNode = nodes.find(n => n?.role === 'asset_declaration' && n.value && typeof n.value === 'object');
    const decl = declNode?.value ?? null;
    if (decl) {
      if (!ctx.displayName && typeof decl.title === 'string' && decl.title) ctx.displayName = decl.title;
      const hq = decl.declarations?.highest_question?.value;
      if (!ctx.highestQuestion && typeof hq === 'string' && hq) ctx.highestQuestion = hq;
      if (!ctx.sections) {
        const secs = extractReadingSections(decl.extensions);
        if (secs.length) ctx.sections = secs;
      }
    }
    if (!ctx.displayName && Array.isArray(assetIndex)) {
      const assetEntry = assetIndex.find(e => e?.target?.kind === 'asset' && typeof e.display_name === 'string' && e.display_name);
      if (assetEntry) ctx.displayName = assetEntry.display_name;
    }
    // Compute deferred example summary from raw asset_index / expansion_handles so
    // human/compact reads always surface expandable examples even before Read adds deferred_summary.
    const deliveredExamples = new Set();
    const rawPool = [...(Array.isArray(rawContent?.declarations) ? rawContent.declarations : []), ...(Array.isArray(rawContent?.closure) ? rawContent.closure : [])];
    for (const n of rawPool) {
      if (n?.role === 'example' && typeof n?.value?.id === 'string') deliveredExamples.add(n.value.id);
    }
    const defSum = summarizeDeferredFromIndex(assetIndex, expansionHandles, deliveredExamples);
    if (defSum) ctx.deferredSummary = defSum;
    if (rawContent?.catalog_routing_summary && typeof rawContent.catalog_routing_summary === 'object') {
      ctx.catalogRoutingSummary = rawContent.catalog_routing_summary;
    }
    if (compactView && typeof compactView.getCatalogRoutingHints === 'function') {
      const rHints = compactView.getCatalogRoutingHints(rawResult);
      if (rHints && typeof rHints === 'object') ctx.catalogRoutingHints = rHints;
    }
    return ctx;
  }

  const compactView = loadCompactView();
  const defaultBudgetStrategy = options['--budget-strategy'] ?? 'strict';
  const defaultMaxInlineBrakeHops = options['--max-inline-brake-hops'] !== undefined
    ? Number(options['--max-inline-brake-hops'])
    : (options['--max-brake-hops'] !== undefined ? Number(options['--max-brake-hops']) : undefined);
  const defaultCacheStable = options['--cache-stable'] === true;
  const defaultWireDedup = options['--wire-dedup'] === true;
  const receiptOutPath = options['--receipt-out'];
  let activeRenderContext = null;
  let projectedOutputBudgetLimit = null;
  let projectedBudgetExceeded = false;
  let suppressPresent = false;
  let activePresentOpts = {};

  const artifactDigestOf = (viewObj, rawResult = null) => {
    const fromView = viewObj?.digests?.A?.observed;
    if (typeof fromView === 'string' && fromView.length > 0) return fromView;
    const fromEnv = rawResult?.envelope?.digests?.A?.observed;
    if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv;
    return null;
  };

  const extractObservedAttested = (viewObj = null, rawResult = null, shownObj = null) => {
    const out = {};
    const pull = (src) => {
      if (!src || typeof src !== 'object') return;
      for (const k of ['A', 'C', 'E']) {
        if (out[k]) continue;
        const v = src[k];
        if (typeof v === 'string' && v.length > 0) out[k] = v;
        else if (v && typeof v === 'object' && typeof v.observed === 'string' && v.observed.length > 0) out[k] = v.observed;
      }
    };
    pull(viewObj?.digests);
    pull(rawResult?.envelope?.digests);
    pull(shownObj?.attested);
    pull(shownObj?.fingerprint?.attested);
    pull(rawResult?.fingerprint?.attested);
    return Object.keys(out).length > 0 ? out : null;
  };

  const extractLoadedJudgmentIdsForReceipt = (rawResult, shownObj, mode) => {
    if (['catalog', 'overview', 'multi_catalog', 'multi_overview'].includes(mode)) return [];
    const seen = new Set();
    const out = [];
    const add = (id) => {
      if (typeof id === 'string' && id.length > 0 && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    };
    if (Array.isArray(shownObj?.loaded_judgment_ids)) {
      for (const id of shownObj.loaded_judgment_ids) add(id);
      return out;
    }
    if (Array.isArray(shownObj?.judgments)) {
      for (const j of shownObj.judgments) add(j?.id);
    }
    if (Array.isArray(shownObj?.related_judgments)) {
      for (const rj of shownObj.related_judgments) {
        if (rj?.deferred !== true) add(rj?.id);
      }
    }
    if (out.length > 0) return out;
    const rawContent = rawResult?.envelope?.content ?? shownObj?.content ?? null;
    if (rawContent) {
      const sel = rawContent.selected;
      if (Array.isArray(sel?.judgment_ids)) {
        for (const id of sel.judgment_ids) add(id);
      } else if (typeof sel?.judgment_id === 'string') {
        add(sel.judgment_id);
      }
      for (const n of [...(Array.isArray(rawContent.declarations) ? rawContent.declarations : []), ...(Array.isArray(rawContent.closure) ? rawContent.closure : [])]) {
        if (n?.role === 'judgment' && n?.body_delivery !== 'deferred') {
          add(n?.value?.id ?? n?.target?.id);
        }
      }
    }
    return out;
  };

  const buildSingleAssetReceipt = ({ requestId, snapshotId, mode, cacheStable, catalogDigest, viewObj, rawResult, shownObj }) => {
    const asset = viewObj?.asset ?? rawResult?.envelope?.asset ?? shownObj?.asset ?? shownObj?.fingerprint?.asset ?? {};
    const attested = extractObservedAttested(viewObj, rawResult, shownObj);
    const artifactDigest = attested?.A ?? shownObj?.artifact_digest ?? artifactDigestOf(viewObj, rawResult);
    const loadedJudgmentIds = extractLoadedJudgmentIdsForReceipt(rawResult, shownObj, mode);
    const entry = {
      ...(typeof asset.asset_id === 'string' && asset.asset_id ? { asset_id: asset.asset_id } : (typeof shownObj?.asset_id === 'string' && shownObj.asset_id ? { asset_id: shownObj.asset_id } : {})),
      ...(typeof asset.asset_uid === 'string' && asset.asset_uid ? { asset_uid: asset.asset_uid } : {}),
      ...(typeof asset.asset_version === 'string' && asset.asset_version ? { asset_version: asset.asset_version } : (typeof shownObj?.asset_version === 'string' && shownObj.asset_version ? { asset_version: shownObj.asset_version } : {})),
      ...(typeof artifactDigest === 'string' && artifactDigest ? { artifact_digest: artifactDigest } : {}),
      ...(attested ? { attested } : {}),
      ...(typeof snapshotId === 'string' && snapshotId ? { snapshot_id: snapshotId } : {}),
      loaded_judgment_ids: loadedJudgmentIds,
    };
    return {
      schema: READ_RECEIPT_SCHEMA,
      ts: new Date(now()).toISOString(),
      request_id: requestId,
      ...(typeof snapshotId === 'string' && snapshotId ? { snapshot_id: snapshotId } : {}),
      mode,
      cache_stable: Boolean(cacheStable),
      ...(typeof catalogDigest === 'string' && catalogDigest ? { catalog_digest: catalogDigest } : {}),
      assets: [entry],
    };
  };

  const writeReadReceiptIfEnabled = async (receiptObj) => {
    if (!receiptOutPath) return { ok: true };
    const check = validateReadReceipt(receiptObj);
    if (check.status !== 'valid') {
      return {
        ok: false,
        rejection: {
          status: 'rejected',
          code: 'KDNA_RECEIPT_INVALID',
          diagnostics: check.diagnostics,
          action_authorized: false,
        },
      };
    }
    try {
      await appendReceiptLine(receiptOutPath, JSON.stringify(receiptObj), assertActive);
      return { ok: true };
    } catch (error) {
      if (error?.code === 'KDNA_RECEIPT_SYMLINK_REFUSED') {
        return {
          ok: false,
          rejection: {
            status: 'rejected',
            code: 'KDNA_RECEIPT_SYMLINK_REFUSED',
            path: receiptOutPath,
            reason: error.reason ?? 'symlink_refused',
            message: error.message,
            action_authorized: false,
          },
        };
      }
      return {
        ok: false,
        rejection: {
          status: 'rejected',
          code: typeof error?.code === 'string' ? error.code : 'KDNA_SAVE_FAILED',
          path: receiptOutPath,
          message: error?.message ?? 'Failed to append read receipt line.',
          action_authorized: false,
        },
      };
    }
  };

  const buildProjectedBudgetRejection = (err, limitBytes, strategy, kindLabel = 'compact') => {
    const reqBytes = Number.isSafeInteger(err?.requiredBytes) ? err.requiredBytes : null;
    const floorBytes = Number.isSafeInteger(err?.floorBytes) ? err.floorBytes : null;
    const needed = floorBytes ?? reqBytes;
    const budget = {
      basis: 'projected_output',
      ...(reqBytes !== null ? { required_bytes: String(reqBytes) } : {}),
      ...(floorBytes !== null ? { floor_bytes: String(floorBytes) } : {}),
      limit_bytes: limitBytes,
      ...(strategy === 'degrade' ? { strategy: 'degrade' } : {}),
    };
    const msg = floorBytes !== null
      ? `Projected ${kindLabel} safety floor requires ${floorBytes} bytes (untruncated ${reqBytes ?? '?'} bytes), exceeding --budget ${limitBytes}.`
      : `Projected ${kindLabel} output requires ${reqBytes ?? '?'} bytes, exceeding --budget ${limitBytes}.`;
    const next = needed !== null
      ? `Retry with --budget at least ${needed} bytes${strategy === 'strict' ? ' (or pass --budget-strategy degrade)' : ''}.`
      : 'Retry with a larger --budget.';
    return {
      status: 'rejected',
      code: 'READ_BUDGET_INSUFFICIENT',
      budget,
      ...(err?.truncation_diagnostic ? { truncation_diagnostic: err.truncation_diagnostic } : {}),
      message: msg,
      next,
      action_authorized: false,
    };
  };

  const resolveTargetMatch = (handlesIterable, assetIndex, reqTarget) => {
    const { kind, id } = reqTarget;
    const handles = handlesIterable ? [...handlesIterable] : [];
    const pickLatestHandle = (list) => {
      if (!list.length) return null;
      let best = list[list.length - 1];
      for (const h of list) {
        if ((h?.issued_at ?? 0) >= (best?.issued_at ?? 0)) best = h;
      }
      return best;
    };
    const exactHandles = handles.filter(h => h?.target?.kind === kind && h?.target?.id === id);
    if (exactHandles.length > 0) {
      const h = pickLatestHandle(exactHandles);
      return { status: 'handle', handle: h, target: h.target };
    }
    if (!id.startsWith(kind + ':')) {
      const prefixed = `${kind}:${id}`;
      const prefHandles = handles.filter(h => h?.target?.kind === kind && h?.target?.id === prefixed);
      if (prefHandles.length > 0) {
        const h = pickLatestHandle(prefHandles);
        return { status: 'handle', handle: h, target: h.target };
      }
    }
    const indexRows = Array.isArray(assetIndex) ? assetIndex : [];
    const exactIdx = indexRows.find(row => row?.target?.kind === kind && row?.target?.id === id);
    if (exactIdx && exactIdx.body_delivery === 'inline') return { status: 'inline', target: exactIdx.target };
    if (!id.startsWith(kind + ':')) {
      const prefixed = `${kind}:${id}`;
      const prefIdx = indexRows.find(row => row?.target?.kind === kind && row?.target?.id === prefixed);
      if (prefIdx && prefIdx.body_delivery === 'inline') return { status: 'inline', target: prefIdx.target };
    }
    return { status: 'not_found' };
  };

  const summarizeAvailableTargetCounts = (assetIndex, handlesIterable) => {
    const counts = {};
    const seen = new Set();
    for (const row of assetIndex ?? []) {
      if (row?.target?.kind && row?.target?.id) {
        const key = `${row.target.kind}:${row.target.id}`;
        if (!seen.has(key)) { seen.add(key); counts[row.target.kind] = (counts[row.target.kind] ?? 0) + 1; }
      }
    }
    for (const h of handlesIterable ?? []) {
      if (h?.target?.kind && h?.target?.id) {
        const key = `${h.target.kind}:${h.target.id}`;
        if (!seen.has(key)) { seen.add(key); counts[h.target.kind] = (counts[h.target.kind] ?? 0) + 1; }
      }
    }
    return counts;
  };

  const extractSessionDirectives = (rawReq) => {
    const clean = { ...rawReq };
    let reqCompact = options['--compact'] === true;
    if (clean.compact !== undefined) {
      if (typeof clean.compact !== 'boolean') return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'compact', value: clean.compact, reason: 'invalid_compact_flag' }, action_authorized: false } };
      reqCompact = clean.compact;
      delete clean.compact;
    }
    let reqBudgetStrategy = defaultBudgetStrategy;
    if (clean.budget_strategy !== undefined) {
      if (!['strict', 'degrade'].includes(clean.budget_strategy)) return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'budget_strategy', value: clean.budget_strategy, reason: 'invalid_budget_strategy' }, action_authorized: false } };
      reqBudgetStrategy = clean.budget_strategy;
      delete clean.budget_strategy;
    }
    let reqIncludeHandles;
    if (clean.include_handles !== undefined) {
      if (typeof clean.include_handles !== 'boolean') return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'include_handles', value: clean.include_handles, reason: 'invalid_include_handles' }, action_authorized: false } };
      reqIncludeHandles = clean.include_handles;
      delete clean.include_handles;
    }
    let reqExpandTarget = null;
    if (clean.expand_target !== undefined) {
      reqExpandTarget = parseExpandTargetSpec(clean.expand_target);
      if (!reqExpandTarget) return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'expand_target', value: clean.expand_target, reason: 'invalid_expand_target' }, action_authorized: false } };
      delete clean.expand_target;
    }
    let reqTarget = null;
    if (clean.target !== undefined) {
      reqTarget = parseExpandTargetSpec(clean.target);
      if (!reqTarget) return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'target', value: clean.target, reason: 'invalid_target' }, action_authorized: false } };
      delete clean.target;
    }
    let reqMaxInlineBrakeHops = defaultMaxInlineBrakeHops;
    const hasInlineHops = clean.max_inline_brake_hops !== undefined;
    const hasShortHops = clean.max_brake_hops !== undefined;
    if (hasInlineHops) {
      if (!Number.isSafeInteger(clean.max_inline_brake_hops) || clean.max_inline_brake_hops < 1) {
        return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'max_inline_brake_hops', value: clean.max_inline_brake_hops, reason: 'invalid_max_inline_brake_hops' }, action_authorized: false } };
      }
    }
    if (hasShortHops) {
      if (!Number.isSafeInteger(clean.max_brake_hops) || clean.max_brake_hops < 1) {
        return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'max_brake_hops', value: clean.max_brake_hops, reason: 'invalid_max_brake_hops' }, action_authorized: false } };
      }
    }
    if (hasInlineHops && hasShortHops && clean.max_inline_brake_hops !== clean.max_brake_hops) {
      return { error: { status: 'rejected', code: 'KDNA_FLAG_CONFLICT', diagnostic: { flags: ['max_inline_brake_hops', 'max_brake_hops'], reason: 'conflicting_max_brake_hops' }, action_authorized: false } };
    }
    if (hasInlineHops) {
      reqMaxInlineBrakeHops = clean.max_inline_brake_hops;
      delete clean.max_inline_brake_hops;
    }
    if (hasShortHops) {
      reqMaxInlineBrakeHops = clean.max_brake_hops;
      delete clean.max_brake_hops;
    }
    let reqIncludeExamples = false;
    if (clean.include_examples !== undefined) {
      if (typeof clean.include_examples !== 'boolean') {
        return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'include_examples', value: clean.include_examples, reason: 'invalid_include_examples' }, action_authorized: false } };
      }
      reqIncludeExamples = clean.include_examples;
      delete clean.include_examples;
    }
    let reqCacheStable = defaultCacheStable;
    if (clean.cache_stable !== undefined) {
      if (typeof clean.cache_stable !== 'boolean') {
        return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'cache_stable', value: clean.cache_stable, reason: 'invalid_cache_stable' }, action_authorized: false } };
      }
      reqCacheStable = clean.cache_stable;
      delete clean.cache_stable;
    }
    let reqWireDedup = defaultWireDedup;
    if (clean.wire_dedup !== undefined) {
      if (typeof clean.wire_dedup !== 'boolean') {
        return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'wire_dedup', value: clean.wire_dedup, reason: 'invalid_wire_dedup' }, action_authorized: false } };
      }
      reqWireDedup = clean.wire_dedup;
      delete clean.wire_dedup;
    }
    let reqSection = null;
    if (clean.section !== undefined) {
      if (typeof clean.section !== 'string' || clean.section.trim() === '') {
        return { error: { status: 'rejected', code: 'KDNA_ARGUMENT_INVALID', diagnostic: { flag: 'section', value: clean.section, reason: 'invalid_section' }, action_authorized: false } };
      }
      reqSection = clean.section.trim();
      delete clean.section;
    }
    return {
      clean,
      directives: {
        compact: reqCompact,
        budgetStrategy: reqBudgetStrategy,
        includeHandles: reqIncludeHandles,
        expandTarget: reqExpandTarget,
        target: reqTarget,
        maxInlineBrakeHops: reqMaxInlineBrakeHops,
        includeExamples: reqIncludeExamples,
        cacheStable: reqCacheStable,
        wireDedup: reqWireDedup,
        section: reqSection,
      },
    };
  };

  // --compact / --mode overview / --budget-strategy degrade delegate to upstream
  // @aikdna/kdna-read/compact-view; --format human renders the same facts as text.
  const present = async (result, rawResult = null, viewObj = retainedView, presentOpts = activePresentOpts) => {
    const opts = presentOpts ?? {};
    const ctx = buildReadRenderContext(rawResult, viewObj);
    activeRenderContext = ctx;
    const isOverview = opts.overview === true;
    const useCompact = opts.compact !== undefined ? opts.compact : (options['--compact'] === true);
    const cacheStable = opts.cacheStable !== undefined ? opts.cacheStable : defaultCacheStable;
    const wireDedup = opts.wireDedup !== undefined ? opts.wireDedup : defaultWireDedup;
    const budgetStrategy = opts.budgetStrategy ?? defaultBudgetStrategy;
    const limit = opts.outputBudgetLimit !== undefined ? opts.outputBudgetLimit : projectedOutputBudgetLimit;
    const target = opts.target ?? undefined;
    const maxInlineBrakeHops = opts.maxInlineBrakeHops !== undefined ? opts.maxInlineBrakeHops : defaultMaxInlineBrakeHops;
    const includeHandles = cacheStable ? false : (opts.includeHandles !== undefined ? opts.includeHandles : (target ? false : true));
    const includeExamples = opts.includeExamples !== undefined ? opts.includeExamples : (options['--include-examples'] === true);
    const rawMode = rawResult?.envelope?.mode ?? (Array.isArray(result?.content?.catalog) ? 'catalog' : undefined);
    const realRequestId = rawResult?.envelope?.request_id ?? result?.fingerprint?.request_id ?? result?.request_id ?? ('cli:' + randomUUID());
    const realSnapshotId = rawResult?.envelope?.snapshot_id ?? result?.fingerprint?.snapshot_id ?? result?.snapshot_id ?? viewObj?.snapshot_id ?? null;
    const emitReadPayload = async (serializedText, receiptMeta = null) => {
      if (receiptOutPath && receiptMeta) {
        const recObj = buildSingleAssetReceipt({
          requestId: realRequestId,
          snapshotId: realSnapshotId,
          mode: receiptMeta.mode,
          cacheStable,
          catalogDigest: receiptMeta.catalogDigest,
          viewObj,
          rawResult,
          shownObj: receiptMeta.shownObj,
        });
        const recWrite = await writeReadReceiptIfEnabled(recObj);
        if (!recWrite.ok) {
          projectedBudgetExceeded = true;
          await emitResult(recWrite.rejection, renderReadHuman);
          return false;
        }
      }
      await write(serializedText);
      return true;
    };
    const getSelectedIds = () => {
      const sel = rawResult?.envelope?.content?.selected ?? result?.content?.selected;
      if (Array.isArray(sel?.judgment_ids)) return sel.judgment_ids.filter(id => typeof id === 'string');
      if (typeof sel?.judgment_id === 'string') return [sel.judgment_id];
      if (Array.isArray(result?.judgments)) return result.judgments.map(j => j?.id).filter(Boolean);
      return [];
    };
    const decorateJson = (obj, { overview = false, modeOverride = undefined } = {}) => attachTruncationMetadata(
      withPrecedenceNotice(obj),
      { mode: modeOverride ?? rawMode, rawResult, viewObj, isOverview: overview },
    );

    if (isOverview) {
      const okRaw = rawResult?.channel === 'read_envelope' && ['ready', 'catalog_only'].includes(rawResult?.envelope?.status);
      if (!okRaw) {
        await emitResult(result, renderReadHuman);
        return;
      }
      if (!compactView || typeof compactView.projectAssetOverview !== 'function') {
        await emitResult({ status: 'unavailable', code: 'KDNA_MODEL_VIEW_UNAVAILABLE', message: 'Installed @aikdna/kdna-read/compact-view does not provide projectAssetOverview.', action_authorized: false }, renderReadHuman);
        return;
      }
      if (humanOutput) {
        let ovObj;
        try {
          ovObj = compactView.projectAssetOverview(rawResult, { includeHandles, cacheStable });
        } catch (err) {
          projectedBudgetExceeded = true;
          await write(renderReadHuman(buildProjectedBudgetRejection(err, limit, budgetStrategy, 'overview'), { noWrap }) + '\n');
          return;
        }
        let rendered = renderReadHuman(ovObj, { noWrap, context: ctx, cacheStable }) + '\n';
        if (limit !== null && Buffer.byteLength(rendered, 'utf8') > limit) {
          if (budgetStrategy === 'degrade') {
            let probe = limit;
            let fitted = null;
            let fittedObj = null;
            let lastErr = null;
            for (let step = 0; step < 4; step++) {
              try {
                const degOv = compactView.projectAssetOverview(rawResult, { maxBytes: probe, budgetStrategy: 'degrade', includeHandles: false, cacheStable });
                const cand = renderReadHuman(degOv, { noWrap, context: ctx, cacheStable }) + '\n';
                if (Buffer.byteLength(cand, 'utf8') <= limit) { fitted = cand; fittedObj = degOv; break; }
                probe = Math.max(0, Math.floor(probe * (limit / Buffer.byteLength(cand, 'utf8')) * 0.92));
              } catch (err) {
                lastErr = err;
                break;
              }
            }
            if (fitted !== null) {
              await emitReadPayload(fitted, { mode: 'overview', shownObj: fittedObj });
              return;
            }
            projectedBudgetExceeded = true;
            const outBytes = Buffer.byteLength(rendered, 'utf8');
            const rej = lastErr?.code === 'READ_BUDGET_INSUFFICIENT'
              ? buildProjectedBudgetRejection(lastErr, limit, 'degrade', 'overview')
              : buildProjectedBudgetRejection({ requiredBytes: outBytes }, limit, 'degrade', 'overview');
            await write(renderReadHuman(rej, { noWrap }) + '\n');
            return;
          }
          projectedBudgetExceeded = true;
          const outBytes = Buffer.byteLength(rendered, 'utf8');
          await write(renderReadHuman(buildProjectedBudgetRejection({ requiredBytes: outBytes }, limit, 'strict', 'overview'), { noWrap }) + '\n');
          return;
        }
        await emitReadPayload(rendered, { mode: 'overview', shownObj: ovObj });
        return;
      }
      const run = runUpstreamWithBudget({
        invoke: (innerMax, innerStrat) => compactView.projectAssetOverview(rawResult, {
          ...(innerMax !== undefined ? { maxBytes: innerMax } : {}),
          budgetStrategy: innerStrat,
          includeHandles,
          cacheStable,
        }),
        decorate: obj => decorateJson(obj, { overview: true, modeOverride: 'overview' }),
        limit,
        budgetStrategy,
      });
      if (!run.ok) {
        projectedBudgetExceeded = true;
        await emit(buildProjectedBudgetRejection(run.err, limit, budgetStrategy, 'overview'));
        return;
      }
      await emitReadPayload(JSON.stringify(run.payload) + '\n', { mode: 'overview', shownObj: run.payload });
      return;
    }

    const isExactSelection = rawMode === 'exact_selection' && !target;
    const selectedExamples = (includeExamples && isExactSelection)
      ? collectSelectedExamplesFromView(viewObj, getSelectedIds())
      : [];
    const isSuccessfulRead = ['ready', 'catalog_only'].includes(result?.status ?? result?.envelope?.status);
    const receiptMode = target ? 'expand' : (rawMode ?? (Array.isArray(result?.content?.catalog) ? 'catalog' : 'exact_selection'));

    if (humanOutput) {
      let baseRenderSource = result;
      if ((target || maxInlineBrakeHops !== undefined || wireDedup) && view === 'body' && result?.view === 'body' && compactView) {
        try {
          baseRenderSource = compactView.compactReadResult(result, {
            ...(target ? { target } : {}),
            includeHandles: false,
            cacheStable,
            ...(wireDedup && !target ? { wireDedup: true } : {}),
            ...(maxInlineBrakeHops !== undefined ? { maxInlineBrakeHops } : {}),
            ...(limit !== null && budgetStrategy === 'degrade' && selectedExamples.length === 0 ? { maxBytes: limit, budgetStrategy: 'degrade' } : {}),
            envelope: rawResult?.envelope,
          });
        } catch (err) {
          if (err?.code === 'READ_BUDGET_INSUFFICIENT') {
            projectedBudgetExceeded = true;
            await write(renderReadHuman(buildProjectedBudgetRejection(err, limit, budgetStrategy, 'human'), { noWrap }) + '\n');
            return;
          }
        }
      }
      let renderSource = baseRenderSource;
      let renderCtx = ctx;
      if (selectedExamples.length > 0 && view === 'body' && result?.view === 'body') {
        const inlinedIds = new Set(selectedExamples.map(e => e.id).filter(Boolean));
        renderSource = (baseRenderSource?.compact || baseRenderSource?.wire)
          ? injectSelectedExamplesIntoCompact(baseRenderSource, selectedExamples)
          : injectSelectedExamplesIntoBody(baseRenderSource, selectedExamples);
        if (ctx.deferredSummary) {
          const pruned = pruneInlinedExamplesFromDeferredSummary(ctx.deferredSummary, inlinedIds);
          renderCtx = { ...ctx };
          if (pruned === undefined) delete renderCtx.deferredSummary;
          else renderCtx.deferredSummary = pruned;
        }
      }
      const rendered = renderReadHuman(renderSource, { noWrap, context: renderCtx, cacheStable }) + '\n';
      if (limit !== null && isSuccessfulRead) {
        const outBytes = Buffer.byteLength(rendered, 'utf8');
        if (outBytes > limit) {
          if (budgetStrategy === 'degrade' && view === 'body' && result?.view === 'body') {
            // Drop --include-examples FIRST before degrading judgment bodies!
            if (selectedExamples.length > 0) {
              const noExRendered = renderReadHuman(baseRenderSource, { noWrap, context: ctx, cacheStable }) + '\n';
              if (Buffer.byteLength(noExRendered, 'utf8') <= limit) {
                await emitReadPayload(noExRendered, { mode: receiptMode, catalogDigest: baseRenderSource?.catalog_digest, shownObj: baseRenderSource });
                return;
              }
            }
            if (compactView) {
              let probe = limit;
              let fitted = null;
              let fittedObj = null;
              let lastErr = null;
              for (let step = 0; step < 4; step++) {
                try {
                  const deg = compactView.compactReadResult(result, {
                    maxBytes: probe,
                    budgetStrategy: 'degrade',
                    includeHandles: false,
                    cacheStable,
                    ...(wireDedup && !target ? { wireDedup: true } : {}),
                    ...(target ? { target } : {}),
                    ...(maxInlineBrakeHops !== undefined ? { maxInlineBrakeHops } : {}),
                    envelope: rawResult?.envelope,
                  });
                  const cand = renderReadHuman(deg, { noWrap, context: ctx, cacheStable }) + '\n';
                  if (Buffer.byteLength(cand, 'utf8') <= limit) { fitted = cand; fittedObj = deg; break; }
                  probe = Math.max(0, Math.floor(probe * (limit / Buffer.byteLength(cand, 'utf8')) * 0.92));
                } catch (err) {
                  lastErr = err;
                  break;
                }
              }
              if (fitted !== null) {
                await emitReadPayload(fitted, { mode: receiptMode, catalogDigest: fittedObj?.catalog_digest, shownObj: fittedObj });
                return;
              }
              projectedBudgetExceeded = true;
              const rej = lastErr?.code === 'READ_BUDGET_INSUFFICIENT'
                ? buildProjectedBudgetRejection(lastErr, limit, 'degrade', 'human')
                : buildProjectedBudgetRejection({ requiredBytes: outBytes }, limit, 'degrade', 'human');
              await write(renderReadHuman(rej, { noWrap }) + '\n');
              return;
            }
          }
          projectedBudgetExceeded = true;
          const rej = {
            status: 'rejected',
            code: 'READ_BUDGET_INSUFFICIENT',
            budget: { basis: 'projected_output', required_bytes: String(outBytes), limit_bytes: limit },
            message: `Projected human output requires ${outBytes} bytes, exceeding --budget ${limit}.`,
            next: `Retry with --budget above ${outBytes} bytes.`,
            action_authorized: false,
          };
          await write(renderReadHuman(rej, { noWrap }) + '\n');
          return;
        }
      }
      await emitReadPayload(rendered, isSuccessfulRead ? { mode: receiptMode, catalogDigest: renderSource?.catalog_digest, shownObj: renderSource } : null);
      return;
    }

    let shown = result;
    const isProjectableBody = view === 'body' && result?.view === 'body' && ['ready', 'catalog_only'].includes(result.status);
    if ((useCompact || wireDedup || target !== undefined || maxInlineBrakeHops !== undefined) && isProjectableBody) {
      if (compactView) {
        const run = runUpstreamWithBudget({
          invoke: (innerMax, innerStrat, useEx) => compactView.compactReadResult(result, {
            ...(innerMax !== undefined ? { maxBytes: innerMax } : {}),
            budgetStrategy: innerStrat,
            includeHandles,
            cacheStable,
            ...(wireDedup && !target ? { wireDedup: true } : {}),
            ...(useEx ? { includeExamples: true } : {}),
            ...(target ? { target } : {}),
            ...(maxInlineBrakeHops !== undefined ? { maxInlineBrakeHops } : {}),
            envelope: rawResult?.envelope,
          }),
          decorate: obj => decorateJson(obj, { modeOverride: target ? 'expand' : rawMode }),
          limit,
          budgetStrategy,
          hasExamples: includeExamples && isExactSelection && selectedExamples.length > 0,
          attachExamples: inner => injectSelectedExamplesIntoCompact(inner, selectedExamples),
        });
        if (!run.ok) {
          projectedBudgetExceeded = true;
          await emit(buildProjectedBudgetRejection(run.err, limit, budgetStrategy, target ? 'expand' : 'compact'));
          return;
        }
        await emitReadPayload(JSON.stringify(run.payload) + '\n', { mode: receiptMode, catalogDigest: run.payload?.catalog_digest, shownObj: run.payload });
        return;
      }
      try { shown = compactReadResult(result, { context: ctx }); } catch { shown = result; }
      if (selectedExamples.length > 0) shown = injectSelectedExamplesIntoCompact(shown, selectedExamples);
    } else if (isProjectableBody) {
      const bodyWithEx = selectedExamples.length > 0
        ? injectSelectedExamplesIntoBody(result, selectedExamples)
        : result;
      shown = decorateJson(bodyWithEx, { modeOverride: rawMode });
      if (cacheStable) {
        shown = stripCacheStableBody(shown);
        if (rawMode === 'catalog' && compactView && typeof compactView.sha256JcsDigest === 'function') {
          shown.catalog_digest = compactView.sha256JcsDigest(shown);
        }
      }
      const bodyBytes = utf8JsonBytes(shown);
      if (limit !== null && bodyBytes > limit) {
        if (budgetStrategy === 'degrade') {
          if (selectedExamples.length > 0) {
            const noExProbe = structuredClone(result);
            noExProbe.truncation_diagnostic = {
              code: 'READ_COMPACT_DEGRADED',
              policy: 'rfc-0005-safety-first',
              budget_bytes: limit,
              untruncated_bytes: bodyBytes,
              actual_bytes: 0,
              tiers_applied: ['tier4_examples_and_background_materials'],
              omitted: [{ tier: 4, fields: ['examples'] }],
              safety_floor_preserved: true,
            };
            let noExDecorated = decorateJson(noExProbe, { modeOverride: rawMode });
            if (cacheStable) noExDecorated = stripCacheStableBody(noExDecorated);
            const noExBytes = convergeDiagnosticBytes(noExDecorated, { budgetBytes: limit, untruncatedBytes: bodyBytes });
            if (noExBytes <= limit) {
              await emitReadPayload(JSON.stringify(noExDecorated) + '\n', { mode: receiptMode, catalogDigest: noExDecorated?.catalog_digest, shownObj: noExDecorated });
              return;
            }
          }
          if (compactView) {
            const run = runUpstreamWithBudget({
              invoke: (innerMax, innerStrat, useEx) => compactView.compactReadResult(result, {
                ...(innerMax !== undefined ? { maxBytes: innerMax } : {}),
                budgetStrategy: innerStrat,
                includeHandles,
                cacheStable,
                ...(wireDedup ? { wireDedup: true } : {}),
                ...(useEx ? { includeExamples: true } : {}),
                ...(maxInlineBrakeHops !== undefined ? { maxInlineBrakeHops } : {}),
                envelope: rawResult?.envelope,
              }),
              decorate: obj => decorateJson(obj, { modeOverride: rawMode }),
              limit,
              budgetStrategy: 'degrade',
              hasExamples: includeExamples && isExactSelection && selectedExamples.length > 0,
              attachExamples: inner => injectSelectedExamplesIntoCompact(inner, selectedExamples),
            });
            if (!run.ok) {
              projectedBudgetExceeded = true;
              await emit(buildProjectedBudgetRejection(run.err, limit, 'degrade', 'compact'));
              return;
            }
            await emitReadPayload(JSON.stringify(run.payload) + '\n', { mode: receiptMode, catalogDigest: run.payload?.catalog_digest, shownObj: run.payload });
            return;
          }
        }
        if (includeExamples) {
          projectedBudgetExceeded = true;
          await emit(buildProjectedBudgetRejection({ requiredBytes: bodyBytes }, limit, budgetStrategy, 'body'));
          return;
        }
      }
      await emitReadPayload(JSON.stringify(shown) + '\n', { mode: receiptMode, catalogDigest: shown?.catalog_digest, shownObj: shown });
      return;
    }

    if (isProjectableBody) {
      shown = decorateJson(shown, { modeOverride: rawMode });
    }
    if (cacheStable && isSuccessfulRead) {
      shown = stripCacheStableBody(shown);
    }
    const serialized = JSON.stringify(shown) + '\n';
    if (limit !== null && useCompact && ['ready', 'catalog_only'].includes(shown?.status)) {
      const outBytes = Buffer.byteLength(serialized, 'utf8');
      if (outBytes > limit) {
        projectedBudgetExceeded = true;
        await emit({
          status: 'rejected',
          code: 'READ_BUDGET_INSUFFICIENT',
          budget: { basis: 'projected_output', required_bytes: String(outBytes), limit_bytes: limit },
          message: `Projected compact output requires ${outBytes} bytes, exceeding --budget ${limit}.`,
          next: `Retry with --budget above ${outBytes} bytes.`,
          action_authorized: false,
        });
        return;
      }
    }
    await emitReadPayload(serialized, isSuccessfulRead ? { mode: receiptMode, catalogDigest: shown?.catalog_digest, shownObj: shown } : null);
  };

  // ---- Multi-asset `--assets a.kdna,b.kdna` / `--batch-json` (explicit operator paths only, zero directory scanning) ----
  const computeSafeFileLabels = (rawPaths) => {
    const SENSITIVE_SINGLE_ROOTS = new Set([
      'tmp', 'var', 'root', 'etc', 'opt', 'usr', 'system', 'library', 'volumes', 'mnt', 'proc', 'sys', 'dev',
    ]);
    const isAbsOrHost = (raw) => {
      if (typeof raw !== 'string' || raw.length === 0) return false;
      return path.isAbsolute(raw) || raw.startsWith('/') || raw.startsWith('\\') || raw.startsWith('~') || /^[A-Za-z]:[\\/]/.test(raw);
    };
    const extractParts = (raw) => {
      const slashed = raw.replaceAll('\\', '/');
      let end = slashed.length;
      while (end > 0 && slashed.charCodeAt(end - 1) === 47) end -= 1;
      const norm = slashed.slice(0, end);
      const rawParts = norm.split('/').filter(Boolean);
      const parts = rawParts.filter((p, idx) => !(idx === 0 && /^[A-Za-z]:$/u.test(p)));
      if (parts.length === 0) return { norm, basename: raw, safeDirs: [] };
      const basename = parts[parts.length - 1];
      let start = 0;
      if (parts[0].startsWith('~')) {
        start = 1;
      } else {
        if (parts[start]?.toLowerCase() === 'private' && parts.length - start > 1) start += 1;
        const head = parts[start]?.toLowerCase();
        if (head === 'users' || head === 'home' || head === 'documents and settings') {
          start += 2;
        } else if (head === 'var' && parts[start + 1]?.toLowerCase() === 'folders') {
          start += 2;
          let skipped = 0;
          while (start < parts.length - 1 && skipped < 3) {
            const cur = parts[start];
            start += 1;
            skipped += 1;
            if (cur === 'T' || cur === 'C' || cur === '0') break;
          }
        } else if (head === 'var' && parts[start + 1]?.toLowerCase() === 'tmp') {
          start += 2;
        } else if (SENSITIVE_SINGLE_ROOTS.has(head)) {
          start += 1;
        }
      }
      const dirEnd = parts.length - 1;
      return { norm, basename, safeDirs: start < dirEnd ? parts.slice(start, dirEnd) : [] };
    };
    const labels = [];
    const absEntries = [];
    for (let i = 0; i < rawPaths.length; i++) {
      const raw = rawPaths[i];
      if (!isAbsOrHost(raw)) {
        labels.push(raw);
        continue;
      }
      const { norm, basename, safeDirs } = extractParts(raw);
      labels.push(basename);
      absEntries.push({ idx: i, norm, basename, safeDirs });
    }
    if (absEntries.length === 0) return labels;
    for (let step = 1; step <= 4; step++) {
      const byLabel = new Map();
      for (const e of absEntries) {
        const lbl = labels[e.idx];
        if (!byLabel.has(lbl)) byLabel.set(lbl, []);
        byLabel.get(lbl).push(e);
      }
      let progressed = false;
      for (const group of byLabel.values()) {
        if (new Set(group.map(e => e.norm)).size <= 1) continue;
        for (const e of group) {
          if (e.safeDirs.length >= step) {
            labels[e.idx] = [...e.safeDirs.slice(-step), e.basename].join('/');
            progressed = true;
          }
        }
      }
      if (!progressed) break;
    }
    const finalByLabel = new Map();
    for (const e of absEntries) {
      const lbl = labels[e.idx];
      if (!finalByLabel.has(lbl)) finalByLabel.set(lbl, []);
      finalByLabel.get(lbl).push(e);
    }
    for (const [lbl, group] of finalByLabel.entries()) {
      const distinctNorms = [];
      for (const e of group) {
        if (!distinctNorms.includes(e.norm)) distinctNorms.push(e.norm);
      }
      if (distinctNorms.length <= 1) continue;
      for (const e of group) {
        labels[e.idx] = `${lbl}#${distinctNorms.indexOf(e.norm) + 1}`;
      }
    }
    return labels;
  };

  if (Array.isArray(options._assetFiles) || options['--batch-json'] !== undefined) {
    const assetFiles = Array.isArray(options._assetFiles) ? options._assetFiles : [file];
    if (assetFiles.length === 0 || assetFiles.some(p => typeof p !== 'string' || p.trim() === '')) {
      return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--assets', value: options['--assets'] ?? '', reason: 'empty_asset_path', hint: 'Provide comma-separated or repeated regular .kdna file paths.' }, { human: humanOutput, commandName: 'read', noWrap });
    }
    const safeFileLabels = computeSafeFileLabels(assetFiles);
    // Load helper for one explicit file path (strictly regular file via whole()).
    const loadAssetSlot = async (assetPath, displayFile) => {
      const adm = await whole(assetPath, 'whole_asset');
      if (adm.status !== 'accepted') return { file: assetPath, displayFile, error: adm };
      const slotView = adm.protectedAdmission ? adm.protectedAdmission.view : inspectWholeSectionSnapshot(adm.snapshot);
      if (!slotView) return { file: assetPath, displayFile, error: { status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED' } };
      const slot = {
        file: assetPath,
        displayFile,
        snapshot: adm.protectedAdmission ? null : adm.snapshot,
        protectedAdmission: adm.protectedAdmission ?? null,
        view: slotView,
        artifactDigest: artifactDigestOf(slotView),
        handles: options['--session'] && modelView && typeof modelView.collectExpansionHandles === 'function' ? new Map() : null,
        wholeRawCache: null,
        deliveredRaw: null,
        host: null,
      };
      if (!slot.protectedAdmission) {
        slot.host = createTrustedHostReadProvider({
          observe({ request: r, preparation: prep }) {
            const observedAt = now();
            return {
              host_id: 'kdna-cli:local', host_epoch: 'process:' + process.pid, decision_id: 'decision:' + r.request_id,
              operation_id: prep.intent.operation_id, request_id: r.request_id, request_digest: prep.request_digest,
              origin: prep.origin, intent_digest: prep.intent_digest, asset: prep.asset, tuple: prep.tuple,
              scope: slot.view.ir ? slot.view.ir.nodes.map(node => node.id) : [...new Set([...prep.intent.projection_node_ids, ...prep.intent.descriptor_node_ids])],
              issued_at: observedAt, expires_at: observedAt + 60000,
              decision: allow ? 'allow' : 'deny', policy_id: 'kdna-cli:explicit-local-read-consent', current_ms: observedAt,
            };
          },
          async deliver(r) { slot.deliveredRaw = r; return true; },
        });
      }
      return slot;
    };

    const runSlotRead = async (slot, req) => {
      let rawResult;
      if (slot.protectedAdmission) {
        if (!req || typeof req !== 'object' || Array.isArray(req)) {
          const rejected = admitRetainedSectionRequest(req);
          return { code: 1, result: rejected, raw: null };
        }
        rawResult = await readProtected(slot.protectedAdmission, { mode: req.mode, budget_bytes: req.budget_bytes, selection: req.selection, handle: req.handle });
      } else {
        const admitted = admitRetainedSectionRequest(req);
        if (admitted.status !== 'admitted_request') return { code: 1, result: admitted, raw: null };
        const preparation = await prepareRetainedSectionRead(slot.snapshot, admitted.request, authority);
        if (preparation.status !== 'prepared') return { code: 1, result: preparation, raw: null };
        slot.deliveredRaw = null;
        rawResult = await readRetainedSection(preparation.prepared, slot.host);
        if (slot.deliveredRaw) rawResult = slot.deliveredRaw;
      }
      if (slot.handles) modelView.collectExpansionHandles(rawResult, slot.handles);
      if (req.mode === 'whole_asset' && rawResult?.channel === 'read_envelope' && rawResult.envelope?.status === 'ready') {
        slot.wholeRawCache = rawResult;
      }
      projectionFailure = null;
      const proj = projected(rawResult);
      const ok = !projectionFailure && rawResult.channel === 'read_envelope' && ['ready', 'catalog_only'].includes(rawResult.envelope.status);
      return { code: projectionFailure ? 2 : (ok ? 0 : 1), result: proj, raw: rawResult };
    };

    const VOLATILE_KEYS_BASE = new Set(['request_id', 'snapshot_id', 'snapshot_ids', 'precedence_notice', 'decision_id', 'operation_id', 'host_epoch']);
    const stripVolatileDeep = (value, { stripHandles = false } = {}, extracted = { snapshotId: null }) => {
      if (Array.isArray(value)) {
        return {
          cleaned: value.map(item => stripVolatileDeep(item, { stripHandles }, extracted).cleaned),
          snapshotId: extracted.snapshotId,
        };
      }
      if (!value || typeof value !== 'object') return { cleaned: value, snapshotId: extracted.snapshotId };
      if (!extracted.snapshotId && typeof value.snapshot_id === 'string' && value.snapshot_id) {
        extracted.snapshotId = value.snapshot_id;
      }
      const cleaned = {};
      for (const [k, v] of Object.entries(value)) {
        if (VOLATILE_KEYS_BASE.has(k) || (stripHandles && k === 'handle_id')) continue;
        cleaned[k] = stripVolatileDeep(v, { stripHandles }, extracted).cleaned;
      }
      return { cleaned, snapshotId: extracted.snapshotId };
    };

    const buildBatchOverview = async (slots, budgetBytes, budgetStrategy, includeHandles, { cacheStable = false } = {}) => {
      const records = [];
      let anyFailed = false;
      const rawBudget = budgetBytes > 0 ? Math.max(budgetBytes, RAW_PROJECTED_CEILING) : 0;
      for (let idx = 0; idx < slots.length; idx++) {
        const slot = slots[idx];
        if (slot.error) {
          anyFailed = true;
          const cleanErr = stripVolatileDeep(slot.error, { stripHandles: true }).cleaned;
          records.push({
            origIndex: idx,
            sortKey: ['', '', '', String(slot.displayFile ?? '')],
            item: { file: slot.displayFile, ...cleanErr },
            snapshotId: null,
            receiptEntry: null,
          });
          continue;
        }
        const res = await runSlotRead(slot, { request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: rawBudget, mode: 'whole_asset', selection: null, handle: null });
        if (res.code !== 0) {
          anyFailed = true;
          const cleanRes = stripVolatileDeep(res.result, { stripHandles: true }).cleaned;
          records.push({
            origIndex: idx,
            sortKey: [String(slot.view?.asset?.asset_id ?? ''), String(slot.view?.asset?.asset_version ?? ''), String(slot.artifactDigest ?? ''), String(slot.displayFile ?? '')],
            item: { file: slot.displayFile, status: 'rejected', ...cleanRes },
            snapshotId: null,
            receiptEntry: null,
          });
          continue;
        }
        try {
          const ov = compactView.projectAssetOverview(res.raw, {
            ...(budgetBytes > 0 ? { maxBytes: budgetBytes } : {}),
            budgetStrategy: budgetStrategy === 'degrade' ? 'degrade' : 'reject',
            includeHandles: false,
            cacheStable: Boolean(cacheStable),
          });
          const observedDigest = slot.artifactDigest ?? artifactDigestOf(slot.view, res.raw);
          if (observedDigest && !slot.artifactDigest) slot.artifactDigest = observedDigest;
          const ovDecorated = view === 'body'
            ? attachTruncationMetadata(ov, { mode: 'overview', rawResult: res.raw, viewObj: slot.view, isOverview: true })
            : ov;
          const { cleaned: ovStatic, snapshotId: ovSnap } = stripVolatileDeep(ovDecorated, { stripHandles: true });
          const resolvedSnap = ovSnap ?? res.raw?.envelope?.snapshot_id ?? slot.view?.snapshot_id ?? null;
          const attested = extractObservedAttested(slot.view, res.raw, ov);
          const item = { file: slot.displayFile, ...(observedDigest ? { artifact_digest: observedDigest } : {}), ...ovStatic };
          const assetMeta = slot.view?.asset ?? ov?.asset ?? {};
          records.push({
            origIndex: idx,
            sortKey: [String(assetMeta.asset_id ?? ''), String(assetMeta.asset_version ?? ''), String(observedDigest ?? ''), String(slot.displayFile ?? '')],
            item,
            snapshotId: resolvedSnap,
            receiptEntry: {
              ...(assetMeta.asset_id ? { asset_id: assetMeta.asset_id } : {}),
              ...(assetMeta.asset_uid ? { asset_uid: assetMeta.asset_uid } : {}),
              ...(assetMeta.asset_version ? { asset_version: assetMeta.asset_version } : {}),
              ...(observedDigest ? { artifact_digest: observedDigest } : {}),
              ...(attested ? { attested } : {}),
              ...(resolvedSnap ? { snapshot_id: resolvedSnap } : {}),
              loaded_judgment_ids: [],
            },
          });
        } catch (err) {
          anyFailed = true;
          const cleanErr = stripVolatileDeep(buildProjectedBudgetRejection(err, budgetBytes, budgetStrategy, 'overview'), { stripHandles: true }).cleaned;
          records.push({
            origIndex: idx,
            sortKey: [String(slot.view?.asset?.asset_id ?? ''), String(slot.view?.asset?.asset_version ?? ''), String(slot.artifactDigest ?? ''), String(slot.displayFile ?? '')],
            item: { file: slot.displayFile, ...cleanErr },
            snapshotId: null,
            receiptEntry: null,
          });
        }
      }
      if (cacheStable) {
        records.sort((a, b) => {
          for (let i = 0; i < a.sortKey.length; i++) {
            if (a.sortKey[i] < b.sortKey[i]) return -1;
            if (a.sortKey[i] > b.sortKey[i]) return 1;
          }
          return a.origIndex - b.origIndex;
        });
      }
      const items = records.map(r => r.item);
      const snapshotIds = records.map(r => r.snapshotId);
      const receiptAssets = records.map(r => r.receiptEntry).filter(Boolean);
      const realRequestId = 'cli:' + randomUUID();
      const batchOmitted = [...new Set(items.flatMap(it => Array.isArray(it?.omitted_fields) ? it.omitted_fields : []))].sort();
      const batchTruncated = items.some(it => it?.truncated === true) || batchOmitted.length > 0;
      const payload = {
        ...(view === 'body' ? { precedence_notice: PRECEDENCE_NOTICE } : {}),
        multi_asset: 'kdna.read.multi-overview/1',
        status: anyFailed ? 'partial' : 'ready',
        asset_count: items.length,
        assets: items,
        ...(view === 'body' ? {
          truncated: batchTruncated,
          omitted_fields: batchOmitted,
          ...(batchTruncated ? { full_read_hint: 'Increase --budget or inspect individual assets with --mode exact_selection / --expand-target.' } : {}),
        } : {}),
        action_authorized: false,
        ...(!cacheStable ? { request_id: realRequestId, snapshot_ids: snapshotIds } : {}),
      };
      const receiptObj = {
        schema: READ_RECEIPT_SCHEMA,
        ts: new Date(now()).toISOString(),
        request_id: realRequestId,
        snapshot_ids: snapshotIds,
        mode: 'multi_overview',
        cache_stable: Boolean(cacheStable),
        assets: receiptAssets,
      };
      return {
        code: anyFailed ? 1 : 0,
        payload,
        receiptObj,
      };
    };

    const runSlotExpandTarget = async (slot, requestedTarget, reqBudget, directives) => {
      const targetBudget = Number.isSafeInteger(reqBudget) ? reqBudget : 1000000;
      const effectiveRaw = targetBudget > 0 ? Math.max(targetBudget, RAW_PROJECTED_CEILING) : 0;
      let match = resolveTargetMatch(slot.handles?.values(), slot.wholeRawCache?.envelope?.content?.asset_index, requestedTarget);
      if (match.status === 'not_found' && !slot.wholeRawCache) {
        const prime = await runSlotRead(slot, {
          request_id: 'cli:' + randomUUID(),
          tuple: binding.tuple,
          budget_bytes: RAW_PROJECTED_CEILING,
          mode: 'whole_asset',
          selection: null,
          handle: null,
        });
        if (prime.code !== 0) {
          await present(prime.result, prime.raw, slot.view, { compact: false, outputBudgetLimit: null });
          return prime.code;
        }
        match = resolveTargetMatch(slot.handles?.values(), prime.raw?.envelope?.content?.asset_index, requestedTarget);
      }
      if (match.status === 'not_found') {
        await emitResult({
          status: 'rejected',
          code: 'READ_TARGET_NOT_FOUND',
          requested_target: requestedTarget,
          available_target_counts: summarizeAvailableTargetCounts(slot.wholeRawCache?.envelope?.content?.asset_index, slot.handles?.values()),
          action_authorized: false,
        }, renderReadHuman);
        return 1;
      }
      const pOpts = {
        compact: view === 'body',
        target: match.target,
        includeHandles: directives.cacheStable ? false : (directives.includeHandles ?? false),
        budgetStrategy: directives.budgetStrategy,
        cacheStable: directives.cacheStable,
        wireDedup: false,
        outputBudgetLimit: targetBudget > 0 ? targetBudget : null,
      };
      projectedBudgetExceeded = false;
      if (match.status === 'inline' && slot.wholeRawCache) {
        await present(projected(slot.wholeRawCache), slot.wholeRawCache, slot.view, pOpts);
        return projectedBudgetExceeded ? 1 : 0;
      }
      const expRes = await runSlotRead(slot, {
        request_id: 'cli:' + randomUUID(),
        tuple: binding.tuple,
        budget_bytes: effectiveRaw,
        mode: 'expand',
        selection: match.handle?.anchor?.selection ?? null,
        handle: match.handle,
      });
      await present(expRes.result, expRes.raw, slot.view, pOpts);
      return projectedBudgetExceeded ? Math.max(expRes.code, 1) : expRes.code;
    };

    const buildBatchCatalog = async (slots, budgetBytes, { compact = false, cacheStable = false } = {}) => {
      const entries = [];
      const receiptLookup = new Map();
      for (const slot of slots) {
        if (slot.error) {
          const cleanErr = stripVolatileDeep(slot.error, { stripHandles: true }).cleaned;
          entries.push({ file: slot.file, status: 'rejected', ...cleanErr });
          continue;
        }
        const res = await runSlotRead(slot, { request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: budgetBytes, mode: 'catalog', selection: null, handle: null });
        if (res.code !== 0) {
          const cleanRes = stripVolatileDeep(res.result, { stripHandles: true }).cleaned;
          entries.push({ file: slot.file, status: 'rejected', ...cleanRes });
          continue;
        }
        const observedDigest = slot.artifactDigest ?? artifactDigestOf(slot.view, res.raw);
        if (observedDigest && !slot.artifactDigest) slot.artifactDigest = observedDigest;
        const resolvedSnap = res.result?.snapshot_id ?? res.result?.fingerprint?.snapshot_id ?? res.raw?.envelope?.snapshot_id ?? slot.view?.snapshot_id ?? null;
        const attested = extractObservedAttested(slot.view, res.raw, null);
        const assetMeta = slot.view?.asset ?? {};
        const key = `${assetMeta.asset_id ?? ''}|${assetMeta.asset_version ?? ''}|${observedDigest ?? ''}`;
        if (!receiptLookup.has(key)) {
          receiptLookup.set(key, {
            snapshotId: resolvedSnap,
            receiptEntry: {
              ...(assetMeta.asset_id ? { asset_id: assetMeta.asset_id } : {}),
              ...(assetMeta.asset_uid ? { asset_uid: assetMeta.asset_uid } : {}),
              ...(assetMeta.asset_version ? { asset_version: assetMeta.asset_version } : {}),
              ...(observedDigest ? { artifact_digest: observedDigest } : {}),
              ...(attested ? { attested } : {}),
              ...(resolvedSnap ? { snapshot_id: resolvedSnap } : {}),
              loaded_judgment_ids: [],
            },
          });
        }
        if (compact) {
          entries.push({
            file: slot.file,
            view: res.result,
            envelope: res.raw?.envelope,
            ...(observedDigest ? { artifact_digest: observedDigest } : {}),
            ...(resolvedSnap ? { snapshot_id: resolvedSnap } : {}),
          });
        } else {
          const compactCat = compactView && typeof compactView.compactReadResult === 'function'
            ? compactView.compactReadResult(res.result, { includeHandles: false, envelope: res.raw?.envelope, cacheStable: Boolean(cacheStable) })
            : res.result;
          const nonCompactEntry = compactCat && typeof compactCat === 'object' ? { ...compactCat } : compactCat;
          if (nonCompactEntry && typeof nonCompactEntry === 'object') delete nonCompactEntry.compact;
          entries.push({
            file: slot.file,
            compact: nonCompactEntry,
            ...(observedDigest ? { artifact_digest: observedDigest } : {}),
            ...(resolvedSnap ? { snapshot_id: resolvedSnap } : {}),
          });
        }
      }
      const realRequestId = 'cli:' + randomUUID();
      const payload = compactView.composeMultiAssetCatalog(entries, {
        requestId: realRequestId,
        compact: Boolean(compact),
        cacheStable: Boolean(cacheStable),
        order: cacheStable ? 'deterministic' : 'preserve',
        includeHandles: false,
        includePrecedenceNotice: view === 'body',
      });
      const snapshotIds = [];
      const receiptAssets = [];
      for (const item of payload.assets ?? []) {
        const status = item?.status;
        if (status === 'rejected' || status === 'unavailable' || status === 'error') {
          snapshotIds.push(null);
          continue;
        }
        const aid = item?.asset?.asset_id ?? item?.asset_id ?? '';
        const ver = item?.asset?.asset_version ?? item?.asset_version ?? '';
        const dig = item?.artifact_digest ?? item?.attested?.A ?? '';
        const match = receiptLookup.get(`${aid}|${ver}|${dig}`);
        snapshotIds.push(match?.snapshotId ?? null);
        if (match?.receiptEntry) receiptAssets.push(match.receiptEntry);
      }
      const receiptObj = {
        schema: READ_RECEIPT_SCHEMA,
        ts: new Date(now()).toISOString(),
        request_id: realRequestId,
        snapshot_ids: snapshotIds,
        mode: 'multi_catalog',
        cache_stable: Boolean(cacheStable),
        ...(typeof payload.catalog_digest === 'string' && payload.catalog_digest ? { catalog_digest: payload.catalog_digest } : {}),
        assets: receiptAssets,
      };
      return {
        code: payload.status === 'ready' ? 0 : 1,
        payload,
        receiptObj,
      };
    };

    const resolveSlotSection = (slot, rawSection) => {
      const declNode = (slot.view?.ir?.nodes ?? []).find(n => n?.role === 'asset_declaration' && n.value);
      const sections = extractReadingSections(declNode?.value?.extensions);
      if (!sections.length) {
        return {
          error: {
            status: 'rejected',
            code: 'KDNA_SECTION_UNAVAILABLE',
            reason: 'this asset declares no kdna.reading-sections/1 reading sections',
            action_authorized: false,
          },
        };
      }
      const targetSec = String(rawSection ?? '').trim();
      const matched = resolveSectionTarget(sections, targetSec);
      if (!matched) {
        return {
          error: {
            status: 'rejected',
            code: 'KDNA_SECTION_UNKNOWN',
            requested_section: targetSec,
            available_sections: sections.map(s => ({ id: s.id, number: s.number, title: s.title, judgment_count: s.judgment_ids.length })),
            action_authorized: false,
          },
        };
      }
      const known = (slot.view?.ir?.catalog ?? []).map(entry => entry.judgment_id);
      const ordered = known.filter(id => matched.judgment_ids.includes(id));
      if (ordered.length === 0) {
        return {
          error: {
            status: 'rejected',
            code: 'KDNA_SECTION_EMPTY',
            requested_section: targetSec,
            matched_section_id: matched.id,
            action_authorized: false,
          },
        };
      }
      return { judgmentIds: ordered, matched };
    };

    if (options['--batch-json'] !== undefined) {
      const batchSpecPath = options['--batch-json'];
      let rawBatchBytes;
      try {
        if (batchSpecPath === '-') {
          rawBatchBytes = await readBoundedStdin(stdin, 2 * 1024 * 1024, 'KDNA_AUTHORED_INPUT_INVALID', assertActive);
        } else {
          if (!isValidPathString(batchSpecPath)) {
            return unavailable('KDNA_PATH_INVALID', { flag: '--batch-json', value: batchSpecPath }, { human: humanOutput, commandName: 'read', noWrap });
          }
          rawBatchBytes = await readBoundedFile(batchSpecPath, 2 * 1024 * 1024, 'KDNA_AUTHORED_INPUT_INVALID', assertActive);
        }
      } catch (error) {
        return unavailable(error?.code ?? 'KDNA_AUTHORED_INPUT_INVALID', { flag: '--batch-json', value: batchSpecPath, reason: error?.reason ?? error?.message ?? 'unreadable_batch_json' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      let batchReq;
      try { batchReq = parseJsonBytes(rawBatchBytes); }
      catch {
        return unavailable('KDNA_AUTHORED_INPUT_INVALID', { flag: '--batch-json', value: batchSpecPath, reason: 'malformed_json', hint: 'Pass a valid JSON object `{ "selections": [ ... ] }` to `--batch-json`.' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (!batchReq || typeof batchReq !== 'object' || Array.isArray(batchReq) || !Array.isArray(batchReq.selections)) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--batch-json', reason: 'invalid_batch_json', hint: '`--batch-json` expects `{ "selections": [{ "asset_id"?, "artifact_digest"?, "judgment_ids" | "section" }], ... }`.' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (batchReq.selections.length === 0) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--batch-json', reason: 'empty_selections', hint: '`--batch-json` requires a non-empty `selections` array with at least one selection entry.' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (batchReq.catalog_digest !== undefined && (typeof batchReq.catalog_digest !== 'string' || batchReq.catalog_digest.trim() === '')) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: 'catalog_digest', value: batchReq.catalog_digest, reason: 'invalid_catalog_digest' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (batchReq.wire_dedup !== undefined && typeof batchReq.wire_dedup !== 'boolean') {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: 'wire_dedup', value: batchReq.wire_dedup, reason: 'invalid_wire_dedup' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (batchReq.cache_stable !== undefined && typeof batchReq.cache_stable !== 'boolean') {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: 'cache_stable', value: batchReq.cache_stable, reason: 'invalid_cache_stable' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (batchReq.include_examples !== undefined && typeof batchReq.include_examples !== 'boolean') {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: 'include_examples', value: batchReq.include_examples, reason: 'invalid_include_examples' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (batchReq.budget_bytes !== undefined && (!Number.isSafeInteger(batchReq.budget_bytes) || batchReq.budget_bytes < 0)) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: 'budget_bytes', value: batchReq.budget_bytes, reason: 'invalid_budget' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (batchReq.budget_strategy !== undefined && !['strict', 'degrade'].includes(batchReq.budget_strategy)) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: 'budget_strategy', value: batchReq.budget_strategy, reason: 'invalid_budget_strategy' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      const hasJsonInlineHops = batchReq.max_inline_brake_hops !== undefined;
      const hasJsonShortHops = batchReq.max_brake_hops !== undefined;
      if (hasJsonInlineHops && (!Number.isSafeInteger(batchReq.max_inline_brake_hops) || batchReq.max_inline_brake_hops < 1)) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: 'max_inline_brake_hops', value: batchReq.max_inline_brake_hops, reason: 'invalid_max_inline_brake_hops' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (hasJsonShortHops && (!Number.isSafeInteger(batchReq.max_brake_hops) || batchReq.max_brake_hops < 1)) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: 'max_brake_hops', value: batchReq.max_brake_hops, reason: 'invalid_max_brake_hops' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      if (hasJsonInlineHops && hasJsonShortHops && batchReq.max_inline_brake_hops !== batchReq.max_brake_hops) {
        return unavailable('KDNA_FLAG_CONFLICT', { flags: ['max_inline_brake_hops', 'max_brake_hops'], reason: 'conflicting_max_brake_hops' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      const batchWireDedup = options['--wire-dedup'] === true ? true : (batchReq.wire_dedup === true);
      const batchCacheStable = options['--cache-stable'] === true ? true : (batchReq.cache_stable === true);
      const batchIncludeExamples = options['--include-examples'] === true ? true : (batchReq.include_examples === true);
      const batchMaxBrakeHops = defaultMaxInlineBrakeHops ?? batchReq.max_inline_brake_hops ?? batchReq.max_brake_hops;
      const batchBudgetBytes = options['--budget'] !== undefined ? Number(options['--budget']) : batchReq.budget_bytes;
      const batchBudgetStrategy = options['--budget-strategy'] !== undefined ? options['--budget-strategy'] : (batchReq.budget_strategy ?? 'strict');
      const batchCatalogDigest = typeof batchReq.catalog_digest === 'string' && batchReq.catalog_digest.trim() ? batchReq.catalog_digest.trim() : undefined;

      if (!compactView || typeof compactView.composeMultiAssetSelection !== 'function') {
        return unavailable('KDNA_MODEL_VIEW_UNAVAILABLE', { reason: 'missing_compose_multi_asset_selection' }, { human: humanOutput, commandName: 'read', noWrap });
      }

      const slots = [];
      const slotsByAssetId = new Map();
      let firstProtectedErr = null;
      let firstLoadErr = null;
      for (let i = 0; i < assetFiles.length; i++) {
        const slot = await loadAssetSlot(assetFiles[i], safeFileLabels[i]);
        slots.push(slot);
        if (slot.error) {
          if (!firstLoadErr) firstLoadErr = slot.error;
          const isProtErr = (typeof slot.error.code === 'string' && (slot.error.code.startsWith('KDNA_PASSWORD_') || slot.error.code.startsWith('PROTECTION_')))
            || slot.error.stage === 'protected_admission';
          if (!firstProtectedErr && isProtErr) firstProtectedErr = { file: slot.displayFile, ...slot.error };
          continue;
        }
        const aid = slot.view?.asset?.asset_id;
        if (aid) {
          if (!slotsByAssetId.has(aid)) slotsByAssetId.set(aid, []);
          slotsByAssetId.get(aid).push(slot);
        }
      }
      const dedupeSlots = (list) => {
        const seen = new Set();
        const out = [];
        for (const s of list) {
          const k = s.artifactDigest || s.file;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push(s);
        }
        return out;
      };
      const admittedSlots = slots.filter(s => !s.error);
      const selectionEntries = [];
      const receiptMetaLookup = new Map();

      for (let idx = 0; idx < batchReq.selections.length; idx++) {
        const sel = batchReq.selections[idx];
        if (!sel || typeof sel !== 'object' || Array.isArray(sel)) {
          return unavailable('KDNA_ARGUMENT_INVALID', { flag: `selections[${idx}]`, reason: 'selection_must_be_object' }, { human: humanOutput, commandName: 'read', noWrap });
        }
        const hasJids = sel.judgment_ids !== undefined;
        const hasSec = sel.section !== undefined;
        if (hasJids && hasSec) {
          return unavailable('KDNA_FLAG_CONFLICT', { flags: [`selections[${idx}].judgment_ids`, `selections[${idx}].section`], reason: 'cannot_combine_section_and_judgment_id' }, { human: humanOutput, commandName: 'read', noWrap });
        }
        if (!hasJids && !hasSec) {
          return unavailable('KDNA_ARGUMENT_INVALID', { flag: `selections[${idx}]`, reason: 'selection_requires_judgment_ids_or_section' }, { human: humanOutput, commandName: 'read', noWrap });
        }
        if (hasJids) {
          if (!Array.isArray(sel.judgment_ids) || sel.judgment_ids.length === 0 || sel.judgment_ids.some(id => typeof id !== 'string' || id.trim() === '')) {
            return unavailable('KDNA_ARGUMENT_INVALID', { flag: `selections[${idx}].judgment_ids`, reason: 'invalid_judgment_ids' }, { human: humanOutput, commandName: 'read', noWrap });
          }
          if (new Set(sel.judgment_ids).size !== sel.judgment_ids.length) {
            return unavailable('KDNA_ARGUMENT_INVALID', { flag: `selections[${idx}].judgment_ids`, reason: 'duplicate_judgment_id' }, { human: humanOutput, commandName: 'read', noWrap });
          }
        }
        if (hasSec && (typeof sel.section !== 'string' || sel.section.trim() === '')) {
          return unavailable('KDNA_ARGUMENT_INVALID', { flag: `selections[${idx}].section`, reason: 'empty_section_id' }, { human: humanOutput, commandName: 'read', noWrap });
        }
        if (sel.asset_id !== undefined && (typeof sel.asset_id !== 'string' || sel.asset_id.trim() === '')) {
          return unavailable('KDNA_ARGUMENT_INVALID', { flag: `selections[${idx}].asset_id`, reason: 'invalid_asset_id' }, { human: humanOutput, commandName: 'read', noWrap });
        }
        if (sel.asset_version !== undefined && (typeof sel.asset_version !== 'string' || sel.asset_version.trim() === '')) {
          return unavailable('KDNA_ARGUMENT_INVALID', { flag: `selections[${idx}].asset_version`, reason: 'invalid_asset_version' }, { human: humanOutput, commandName: 'read', noWrap });
        }
        if (sel.artifact_digest !== undefined && (typeof sel.artifact_digest !== 'string' || sel.artifact_digest.trim() === '')) {
          return unavailable('KDNA_ARGUMENT_INVALID', { flag: `selections[${idx}].artifact_digest`, reason: 'invalid_artifact_digest' }, { human: humanOutput, commandName: 'read', noWrap });
        }

        const targetAid = sel.asset_id ?? null;
        const targetVer = sel.asset_version ?? null;
        const targetDig = sel.artifact_digest ?? null;
        let matchedSlot = null;
        if (!targetAid && !targetDig) {
          if (slots.length === 1) {
            if (slots[0].error) {
              selectionEntries.push({ file: slots[0].file, status: 'rejected', ...stripVolatileDeep(slots[0].error, { stripHandles: true }).cleaned });
              continue;
            }
            matchedSlot = slots[0];
          } else {
            selectionEntries.push({
              status: 'rejected',
              code: 'KDNA_MULTI_ASSET_TARGET_REQUIRED',
              available_asset_ids: [...slotsByAssetId.keys()],
              action_authorized: false,
            });
            continue;
          }
        } else {
          let candidates = targetAid ? (slotsByAssetId.get(targetAid) ?? []) : admittedSlots;
          candidates = dedupeSlots(candidates);
          if (targetVer) candidates = candidates.filter(s => s.view?.asset?.asset_version === targetVer);
          if (targetDig) candidates = candidates.filter(s => (s.artifactDigest ?? artifactDigestOf(s.view)) === targetDig);
          if (candidates.length === 0) {
            if (firstProtectedErr) {
              selectionEntries.push({ status: 'rejected', ...stripVolatileDeep(firstProtectedErr, { stripHandles: true }).cleaned });
            } else if (admittedSlots.length === 0 && firstLoadErr) {
              selectionEntries.push({ status: 'rejected', ...stripVolatileDeep(firstLoadErr, { stripHandles: true }).cleaned });
            } else {
              selectionEntries.push({
                status: 'rejected',
                code: 'KDNA_ASSET_ID_UNKNOWN',
                ...(targetAid ? { requested_asset_id: targetAid } : {}),
                ...(targetVer ? { requested_asset_version: targetVer } : {}),
                ...(targetDig ? { requested_artifact_digest: targetDig } : {}),
                available_asset_ids: [...slotsByAssetId.keys()],
                available_artifact_digests: [...new Set(admittedSlots.map(s => s.artifactDigest ?? artifactDigestOf(s.view)).filter(Boolean))],
                action_authorized: false,
              });
            }
            continue;
          }
          if (candidates.length > 1) {
            selectionEntries.push({
              status: 'rejected',
              code: 'KDNA_ASSET_AMBIGUOUS',
              ...(targetAid ? { requested_asset_id: targetAid } : {}),
              ...(targetVer ? { requested_asset_version: targetVer } : {}),
              matching_count: candidates.length,
              available_artifact_digests: [...new Set(candidates.map(s => s.artifactDigest ?? artifactDigestOf(s.view)).filter(Boolean))],
              action_authorized: false,
            });
            continue;
          }
          matchedSlot = candidates[0];
        }

        let orderedIds;
        if (hasSec) {
          const secRes = resolveSlotSection(matchedSlot, sel.section);
          if (secRes.error) {
            selectionEntries.push({ file: matchedSlot.file, ...secRes.error });
            continue;
          }
          orderedIds = secRes.judgmentIds;
        } else {
          const known = (matchedSlot.view?.ir?.catalog ?? []).map(e => e.judgment_id);
          const missing = sel.judgment_ids.filter(id => !known.includes(id));
          if (missing.length > 0) {
            selectionEntries.push({
              file: matchedSlot.file,
              status: 'rejected',
              code: 'KDNA_JUDGMENT_ID_UNKNOWN',
              unknown_judgment_ids: missing,
              catalog_judgment_ids: known,
              action_authorized: false,
            });
            continue;
          }
          orderedIds = known.filter(id => sel.judgment_ids.includes(id));
        }

        const res = await runSlotRead(matchedSlot, {
          request_id: 'cli:' + randomUUID(),
          tuple: binding.tuple,
          budget_bytes: RAW_PROJECTED_CEILING,
          mode: 'exact_selection',
          selection: {
            asset_id: matchedSlot.view.asset.asset_id,
            asset_version: matchedSlot.view.asset.asset_version,
            judgment_ids: orderedIds,
          },
          handle: null,
        });
        if (res.code !== 0) {
          selectionEntries.push({ file: matchedSlot.file, status: 'rejected', ...stripVolatileDeep(res.result, { stripHandles: true }).cleaned });
          continue;
        }
        const observedDigest = matchedSlot.artifactDigest ?? artifactDigestOf(matchedSlot.view, res.raw);
        if (observedDigest && !matchedSlot.artifactDigest) matchedSlot.artifactDigest = observedDigest;
        const resolvedSnap = res.result?.snapshot_id ?? res.result?.fingerprint?.snapshot_id ?? res.raw?.envelope?.snapshot_id ?? matchedSlot.view?.snapshot_id ?? null;
        const attested = extractObservedAttested(matchedSlot.view, res.raw, null);
        const aid = matchedSlot.view.asset.asset_id;
        const ver = matchedSlot.view.asset.asset_version;
        const uid = matchedSlot.view.asset.asset_uid;
        const lookupKey = `${aid ?? ''}|${ver ?? ''}|${observedDigest ?? ''}`;
        if (!receiptMetaLookup.has(lookupKey)) {
          receiptMetaLookup.set(lookupKey, { snapshotId: resolvedSnap, attested, asset_uid: uid });
        }

        if (batchIncludeExamples) {
          const selEx = collectSelectedExamplesFromView(matchedSlot.view, orderedIds);
          if (selEx.length > 0) {
            const compBase = compactView.compactReadResult(res.result, {
              includeHandles: batchCacheStable ? false : true,
              includeExamples: true,
              ...(batchMaxBrakeHops !== undefined ? { maxInlineBrakeHops: batchMaxBrakeHops } : {}),
              envelope: res.raw?.envelope,
              cacheStable: batchCacheStable,
            });
            const compWithEx = injectSelectedExamplesIntoCompact(compBase, selEx);
            selectionEntries.push({
              file: matchedSlot.file,
              compact: compWithEx,
              envelope: res.raw?.envelope,
              ...(observedDigest ? { artifact_digest: observedDigest } : {}),
              ...(resolvedSnap ? { snapshot_id: resolvedSnap } : {}),
            });
            continue;
          }
        }
        selectionEntries.push({
          file: matchedSlot.file,
          view: res.result,
          envelope: res.raw?.envelope,
          ...(observedDigest ? { artifact_digest: observedDigest } : {}),
          ...(resolvedSnap ? { snapshot_id: resolvedSnap } : {}),
        });
      }

      const realRequestId = 'cli:' + randomUUID();
      let payload;
      try {
        payload = compactView.composeMultiAssetSelection(selectionEntries, {
          requestId: realRequestId,
          order: batchCacheStable ? 'deterministic' : 'preserve',
          includePrecedenceNotice: view === 'body',
          wireDedup: batchWireDedup,
          cacheStable: batchCacheStable,
          ...(batchCatalogDigest ? { catalogDigest: batchCatalogDigest } : {}),
          includeHandles: batchCacheStable ? false : true,
          includeExamples: batchIncludeExamples,
          ...(batchMaxBrakeHops !== undefined ? { maxInlineBrakeHops: batchMaxBrakeHops } : {}),
          ...(batchBudgetBytes !== undefined ? { maxBytes: batchBudgetBytes } : {}),
          budgetStrategy: batchBudgetStrategy === 'degrade' ? 'degrade' : 'reject',
        });
      } catch (err) {
        if (err?.code === 'READ_BUDGET_INSUFFICIENT') {
          await emitResult(buildProjectedBudgetRejection(err, batchBudgetBytes, batchBudgetStrategy, 'batch_selection'), renderReadHuman);
          return 1;
        }
        throw err;
      }

      const receiptSnapshotIds = [];
      const receiptAssets = [];
      for (const item of payload.assets ?? []) {
        const st = item?.status;
        if (st === 'rejected' || st === 'unavailable' || st === 'error') {
          receiptSnapshotIds.push(null);
          continue;
        }
        const aid = item?.asset_id ?? item?.asset?.asset_id ?? '';
        const ver = item?.asset_version ?? item?.asset?.asset_version ?? '';
        const dig = item?.artifact_digest ?? item?.attested?.A ?? '';
        const meta = receiptMetaLookup.get(`${aid}|${ver}|${dig}`);
        receiptSnapshotIds.push(meta?.snapshotId ?? null);
        const loadedIds = extractLoadedJudgmentIdsForReceipt(null, item, 'multi_selection');
        receiptAssets.push({
          ...(aid ? { asset_id: aid } : {}),
          ...(meta?.asset_uid ? { asset_uid: meta.asset_uid } : {}),
          ...(ver ? { asset_version: ver } : {}),
          ...(dig ? { artifact_digest: dig } : {}),
          ...(meta?.attested ? { attested: meta.attested } : {}),
          ...(meta?.snapshotId ? { snapshot_id: meta.snapshotId } : {}),
          loaded_judgment_ids: loadedIds,
        });
      }

      if (payload.status === 'ready' && receiptOutPath) {
        const receiptObj = {
          schema: READ_RECEIPT_SCHEMA,
          ts: new Date(now()).toISOString(),
          request_id: realRequestId,
          snapshot_ids: receiptSnapshotIds,
          mode: 'multi_selection',
          cache_stable: batchCacheStable,
          ...(batchCatalogDigest ? { catalog_digest: batchCatalogDigest } : {}),
          assets: receiptAssets,
        };
        const recWrite = await writeReadReceiptIfEnabled(receiptObj);
        if (!recWrite.ok) {
          await emitResult(recWrite.rejection, renderReadHuman);
          return 1;
        }
      }

      if (humanOutput) await write(renderReadHuman(payload, { noWrap, cacheStable: batchCacheStable }) + '\n');
      else await write(JSON.stringify(payload) + '\n');
      return payload.status === 'ready' ? 0 : 1;
    }

    if (options['--session']) {
      const slots = [];
      const slotsByAssetId = new Map();
      for (let i = 0; i < assetFiles.length; i++) {
        const slot = await loadAssetSlot(assetFiles[i], safeFileLabels[i]);
        slots.push(slot);
        const aid = !slot.error ? slot.view?.asset?.asset_id : null;
        if (aid) {
          if (!slotsByAssetId.has(aid)) slotsByAssetId.set(aid, []);
          slotsByAssetId.get(aid).push(slot);
        }
      }
      let code = 0;
      try {
        for await (const lineBytes of requestLines(stdin)) {
          let req;
          try { req = parseJsonBytes(lineBytes); }
          catch { return await unavailable('KDNA_SESSION_JSON_INVALID', { reason: 'malformed_json_line' }, { human: humanOutput, commandName: 'read', noWrap }); }
          if (!req || typeof req !== 'object' || Array.isArray(req)) {
            await emitResult({ status: 'rejected', code: 'READ_INPUT_INVALID', reason: 'session line must be a JSON object', action_authorized: false }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          const extracted = extractSessionDirectives(req);
          if (extracted.error) {
            await emitResult(extracted.error, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          const directives = extracted.directives;
          req = extracted.clean;
          const userReqBudget = Number.isSafeInteger(req.budget_bytes) ? req.budget_bytes : null;
          const useReqProjBudget = (humanOutput || directives.compact || directives.wireDedup || directives.budgetStrategy === 'degrade' || directives.includeExamples === true || directives.target !== null || directives.maxInlineBrakeHops !== undefined || req.mode === 'overview') && view === 'body' && userReqBudget !== null && userReqBudget > 0;
          // Expand by handle_id across whichever allowlisted slot issued it.
          if (req.handle_id !== undefined) {
            if (req.mode !== 'expand' || (req.handle !== undefined && req.handle !== null)) {
              return await unavailable('KDNA_ARGUMENT_INVALID', { flag: 'handle_id', reason: 'invalid_expand_request' }, { human: humanOutput, commandName: 'read', noWrap });
            }
            if (req.artifact_digest !== undefined && (typeof req.artifact_digest !== 'string' || req.artifact_digest.length === 0)) {
              return await unavailable('KDNA_ARGUMENT_INVALID', { flag: 'artifact_digest', reason: 'invalid_artifact_digest' }, { human: humanOutput, commandName: 'read', noWrap });
            }
            const reqArtifactDigest = typeof req.artifact_digest === 'string' ? req.artifact_digest : null;
            const resolve = modelView && typeof modelView.resolveExpansionHandle === 'function' ? modelView.resolveExpansionHandle : null;
            let matchedSlot = null, resolution = null, mismatchFailure = null;
            for (const slot of slots) {
              if (!slot.handles || !resolve) continue;
              const slotDigest = slot.artifactDigest ?? artifactDigestOf(slot.view);
              const candidate = resolve(slot.handles, req.handle_id, {
                current_ms: now(),
                snapshot_id: slot.view?.snapshot_id,
                asset_id: slot.view?.asset?.asset_id,
                asset_version: slot.view?.asset?.asset_version,
                ...(reqArtifactDigest ? { artifact_digest: reqArtifactDigest } : (slotDigest ? { artifact_digest: slotDigest } : {})),
              });
              if (candidate.status === 'ready') { matchedSlot = slot; resolution = candidate; break; }
              if (candidate.code && candidate.code !== 'READ_HANDLE_UNKNOWN' && !mismatchFailure) {
                mismatchFailure = candidate;
              }
            }
            if (!matchedSlot || !resolution) {
              await emitResult(mismatchFailure ?? { status: 'unavailable', code: 'READ_HANDLE_UNKNOWN', message: 'the id does not name an expansion handle this session was issued', action_authorized: false }, renderReadHuman);
              code = Math.max(code, 2);
              continue;
            }
            const cleanReq = {
              ...req,
              request_id: typeof req.request_id === 'string' && req.request_id ? req.request_id : ('cli:' + randomUUID()),
              tuple: req.tuple ?? binding.tuple,
              budget_bytes: useReqProjBudget
                ? Math.max(userReqBudget, RAW_PROJECTED_CEILING)
                : (Number.isSafeInteger(req.budget_bytes) ? req.budget_bytes : (directives.compact && view === 'body' ? RAW_PROJECTED_CEILING : 1000000)),
              selection: req.selection !== undefined ? req.selection : (resolution.handle?.anchor?.selection ?? null),
              handle: resolution.handle,
            };
            delete cleanReq.handle_id;
            delete cleanReq.asset_id;
            delete cleanReq.asset_version;
            delete cleanReq.artifact_digest;
            const res = await runSlotRead(matchedSlot, cleanReq);
            const effectiveTarget = directives.target ?? (directives.compact ? (resolution.handle?.target ?? undefined) : undefined);
            projectedBudgetExceeded = false;
            await present(res.result, res.raw, matchedSlot.view, {
              compact: directives.compact,
              budgetStrategy: directives.budgetStrategy,
              includeHandles: directives.cacheStable ? false : (directives.includeHandles ?? (effectiveTarget ? false : undefined)),
              target: effectiveTarget,
              maxInlineBrakeHops: directives.maxInlineBrakeHops,
              cacheStable: directives.cacheStable,
              wireDedup: directives.wireDedup,
              outputBudgetLimit: useReqProjBudget ? userReqBudget : null,
            });
            code = Math.max(code, projectedBudgetExceeded ? Math.max(res.code, 1) : res.code);
            continue;
          }
          if (req.artifact_digest !== undefined && (typeof req.artifact_digest !== 'string' || req.artifact_digest.length === 0)) {
            return await unavailable('KDNA_ARGUMENT_INVALID', { flag: 'artifact_digest', reason: 'invalid_artifact_digest' }, { human: humanOutput, commandName: 'read', noWrap });
          }
          if (req.selection && typeof req.selection === 'object' && req.selection.artifact_digest !== undefined && (typeof req.selection.artifact_digest !== 'string' || req.selection.artifact_digest.length === 0)) {
            return await unavailable('KDNA_ARGUMENT_INVALID', { flag: 'selection.artifact_digest', reason: 'invalid_artifact_digest' }, { human: humanOutput, commandName: 'read', noWrap });
          }
          const targetArtifactDigest = typeof req.selection?.artifact_digest === 'string' && req.selection.artifact_digest
            ? req.selection.artifact_digest
            : (typeof req.artifact_digest === 'string' && req.artifact_digest ? req.artifact_digest : null);
          const targetAssetId = typeof req.asset_id === 'string' ? req.asset_id : (typeof req.selection?.asset_id === 'string' ? req.selection.asset_id : null);
          if (!targetAssetId && !targetArtifactDigest) {
            if (req.mode === 'catalog') {
              const batch = await buildBatchCatalog(slots, Number.isSafeInteger(req.budget_bytes) ? req.budget_bytes : 1000000, { compact: Boolean(directives.compact), cacheStable: directives.cacheStable });
              if (batch.code === 0 && receiptOutPath) {
                const recWrite = await writeReadReceiptIfEnabled(batch.receiptObj);
                if (!recWrite.ok) {
                  await emitResult(recWrite.rejection, renderReadHuman);
                  code = Math.max(code, 1);
                  continue;
                }
              }
              if (humanOutput) await write(renderReadHuman(batch.payload, { noWrap, cacheStable: directives.cacheStable }) + '\n');
              else await emit(batch.payload);
              code = Math.max(code, batch.code);
              continue;
            }
            if (req.mode === 'overview') {
              const batch = await buildBatchOverview(
                slots,
                Number.isSafeInteger(req.budget_bytes) ? req.budget_bytes : 1000000,
                directives.budgetStrategy,
                directives.cacheStable ? false : (directives.includeHandles ?? true),
                { cacheStable: directives.cacheStable },
              );
              if (batch.code === 0 && receiptOutPath) {
                const recWrite = await writeReadReceiptIfEnabled(batch.receiptObj);
                if (!recWrite.ok) {
                  await emitResult(recWrite.rejection, renderReadHuman);
                  code = Math.max(code, 1);
                  continue;
                }
              }
              if (humanOutput) await write(renderReadHuman(batch.payload, { noWrap, cacheStable: directives.cacheStable }) + '\n');
              else await emit(batch.payload);
              code = Math.max(code, batch.code);
              continue;
            }
            await emitResult({
              status: 'rejected',
              code: 'KDNA_MULTI_ASSET_TARGET_REQUIRED',
              available_asset_ids: [...slotsByAssetId.keys()],
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          const candidates = targetAssetId
            ? (slotsByAssetId.get(targetAssetId) ?? [])
            : slots.filter(s => !s.error);
          if (candidates.length === 0) {
            await emitResult({
              status: 'rejected',
              code: 'KDNA_ASSET_ID_UNKNOWN',
              requested_asset_id: targetAssetId,
              available_asset_ids: [...slotsByAssetId.keys()],
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          const targetVersion = typeof req.selection?.asset_version === 'string' && req.selection.asset_version
            ? req.selection.asset_version
            : (typeof req.asset_version === 'string' && req.asset_version ? req.asset_version : null);
          let slot = null;
          let matched = candidates;
          if (targetVersion) matched = matched.filter(s => s.view?.asset?.asset_version === targetVersion);
          if (targetArtifactDigest) matched = matched.filter(s => (s.artifactDigest ?? artifactDigestOf(s.view)) === targetArtifactDigest);
          if (matched.length === 1) {
            slot = matched[0];
          } else if (matched.length === 0) {
            await emitResult({
              status: 'rejected',
              code: 'KDNA_ASSET_ID_UNKNOWN',
              ...(targetAssetId ? { requested_asset_id: targetAssetId } : {}),
              ...(targetVersion ? { requested_asset_version: targetVersion } : {}),
              ...(targetArtifactDigest ? { requested_artifact_digest: targetArtifactDigest } : {}),
              available_versions: [...new Set(candidates.map(s => s.view?.asset?.asset_version).filter(Boolean))],
              available_artifact_digests: [...new Set(candidates.map(s => s.artifactDigest ?? artifactDigestOf(s.view)).filter(Boolean))],
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          } else {
            await emitResult({
              status: 'rejected',
              code: 'KDNA_ASSET_AMBIGUOUS',
              ...(targetAssetId ? { requested_asset_id: targetAssetId } : {}),
              ...(targetVersion ? { requested_asset_version: targetVersion } : {}),
              matching_count: matched.length,
              available_versions: [...new Set(matched.map(s => s.view?.asset?.asset_version).filter(Boolean))],
              available_artifact_digests: [...new Set(matched.map(s => s.artifactDigest ?? artifactDigestOf(s.view)).filter(Boolean))],
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          const cleanReq = { ...req };
          delete cleanReq.asset_id;
          delete cleanReq.asset_version;
          delete cleanReq.artifact_digest;
          if (directives.expandTarget) {
            const expCode = await runSlotExpandTarget(slot, directives.expandTarget, cleanReq.budget_bytes, directives);
            code = Math.max(code, expCode);
            continue;
          }
          if (cleanReq.mode === 'overview') {
            const ovBudget = Number.isSafeInteger(cleanReq.budget_bytes) ? cleanReq.budget_bytes : 1000000;
            const rawBudget = ovBudget > 0 ? Math.max(ovBudget, RAW_PROJECTED_CEILING) : 0;
            const ovRes = await runSlotRead(slot, {
              request_id: typeof cleanReq.request_id === 'string' && cleanReq.request_id ? cleanReq.request_id : ('cli:' + randomUUID()),
              tuple: cleanReq.tuple ?? binding.tuple,
              budget_bytes: rawBudget,
              mode: 'whole_asset',
              selection: null,
              handle: null,
            });
            projectedBudgetExceeded = false;
            await present(ovRes.result, ovRes.raw, slot.view, {
              overview: true,
              budgetStrategy: directives.budgetStrategy,
              outputBudgetLimit: ovBudget > 0 ? ovBudget : null,
              includeHandles: directives.cacheStable ? false : (directives.includeHandles ?? true),
              cacheStable: directives.cacheStable,
            });
            code = Math.max(code, projectedBudgetExceeded ? Math.max(ovRes.code, 1) : ovRes.code);
            continue;
          }
          if (directives.section) {
            const secRes = resolveSlotSection(slot, directives.section);
            if (secRes.error) {
              await emitResult(secRes.error, renderReadHuman);
              code = Math.max(code, 1);
              continue;
            }
            cleanReq.mode = 'exact_selection';
            cleanReq.selection = {
              asset_id: slot.view.asset.asset_id,
              asset_version: targetVersion ?? slot.view.asset.asset_version,
              judgment_ids: secRes.judgmentIds,
            };
          }
          if (cleanReq.request_id === undefined) cleanReq.request_id = 'cli-session:' + randomUUID();
          if (cleanReq.tuple === undefined) cleanReq.tuple = binding.tuple;
          if (cleanReq.budget_bytes === undefined) cleanReq.budget_bytes = cleanReq.mode === 'whole_asset' ? 4000000 : 1000000;
          if (cleanReq.selection === undefined) cleanReq.selection = null;
          if (cleanReq.handle === undefined) cleanReq.handle = null;
          if (directives.includeExamples === true && cleanReq.mode !== 'exact_selection') {
            await emitResult({
              status: 'rejected',
              code: 'KDNA_ARGUMENT_INVALID',
              diagnostic: { flag: 'include_examples', value: true, reason: 'include_examples_requires_exact_selection', hint: 'Pass include_examples: true only with mode "exact_selection".' },
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          if (cleanReq.selection && typeof cleanReq.selection === 'object' && !Array.isArray(cleanReq.selection)) {
            cleanReq.selection = { ...cleanReq.selection };
            delete cleanReq.selection.artifact_digest;
            if (!cleanReq.selection.asset_id && slot.view?.asset?.asset_id) {
              cleanReq.selection.asset_id = slot.view.asset.asset_id;
            }
            if (!cleanReq.selection.asset_version) {
              const effectiveVersion = targetVersion ?? slot.view?.asset?.asset_version;
              if (effectiveVersion) cleanReq.selection.asset_version = effectiveVersion;
            }
          }
          const effSlotBudget = Number.isSafeInteger(cleanReq.budget_bytes) ? cleanReq.budget_bytes : null;
          const slotUseProj = (humanOutput || directives.compact || directives.wireDedup || directives.budgetStrategy === 'degrade' || directives.includeExamples === true || directives.target !== null || directives.maxInlineBrakeHops !== undefined) && view === 'body' && effSlotBudget !== null && effSlotBudget > 0;
          if (slotUseProj) cleanReq.budget_bytes = Math.max(effSlotBudget, RAW_PROJECTED_CEILING);
          const res = await runSlotRead(slot, cleanReq);
          projectedBudgetExceeded = false;
          await present(res.result, res.raw, slot.view, {
            compact: directives.compact,
            budgetStrategy: directives.budgetStrategy,
            includeHandles: directives.cacheStable ? false : directives.includeHandles,
            includeExamples: directives.includeExamples,
            target: directives.target ?? undefined,
            maxInlineBrakeHops: directives.maxInlineBrakeHops,
            cacheStable: directives.cacheStable,
            wireDedup: directives.wireDedup,
            outputBudgetLimit: slotUseProj ? effSlotBudget : null,
          });
          code = Math.max(code, projectedBudgetExceeded ? Math.max(res.code, 1) : res.code);
        }
      } catch (error) {
        if (error?.message === 'KDNA_SESSION_INPUT_TOO_LARGE') return unavailable(error.message, null, { human: humanOutput, commandName: 'read', noWrap });
        throw error;
      }
      return code;
    }

    if (options['--artifact-digest'] === undefined && options['--asset-id'] === undefined) {
      if (options['--judgment-id'] !== undefined) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--judgment-id', value: options['--judgment-id'], reason: 'multi_asset_selection_requires_artifact_digest', hint: 'Pass --asset-id <id> (or --artifact-digest <sha256:...> when multiple assets share an asset_id) to select from one asset in --assets, pass the individual file path directly, or use --session.' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      const multiMode = options['--mode'] ?? 'catalog';
      if (!['catalog', 'overview'].includes(multiMode)) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--mode', value: multiMode, reason: 'multi_asset_oneshot_supports_catalog_only', hint: 'Use `--mode catalog` or `--mode overview` for one-shot multi-asset reads, or pass `--asset-id <id>` / `--artifact-digest <sha256:...>` / `--session` for selection and expansion.' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      const multiBudgetText = options['--budget'] ?? '1000000';
      if (!/^(0|[1-9][0-9]*)$/.test(multiBudgetText) || !Number.isSafeInteger(Number(multiBudgetText))) {
        return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--budget', value: multiBudgetText, reason: 'invalid_budget', hint: '--budget must be a non-negative integer byte count.' }, { human: humanOutput, commandName: 'read', noWrap });
      }
      const slots = [];
      for (let i = 0; i < assetFiles.length; i++) slots.push(await loadAssetSlot(assetFiles[i], safeFileLabels[i]));
      const batch = multiMode === 'overview'
        ? await buildBatchOverview(slots, Number(multiBudgetText), defaultBudgetStrategy, false, { cacheStable: defaultCacheStable })
        : await buildBatchCatalog(slots, Number(multiBudgetText), { compact: Boolean(options['--compact']), cacheStable: defaultCacheStable });
      if (batch.code === 0 && receiptOutPath) {
        const recWrite = await writeReadReceiptIfEnabled(batch.receiptObj);
        if (!recWrite.ok) {
          await emitResult(recWrite.rejection, renderReadHuman);
          return 1;
        }
      }
      if (humanOutput) await write(renderReadHuman(batch.payload, { noWrap, cacheStable: defaultCacheStable }) + '\n');
      else await emit(batch.payload);
      return batch.code;
    }
  }

  let activeReadFile = file;
  if (Array.isArray(options._assetFiles) && (options['--artifact-digest'] !== undefined || options['--asset-id'] !== undefined)) {
    const assetFiles = options._assetFiles;
    const safeLabels = computeSafeFileLabels(assetFiles);
    const admittedCandidates = [];
    let firstLoadError = null;
    let firstProtectedError = null;
    for (let idx = 0; idx < assetFiles.length; idx++) {
      const candidatePath = assetFiles[idx];
      const adm = await whole(candidatePath, 'whole_asset');
      if (adm.status !== 'accepted') {
        if (!firstLoadError) firstLoadError = adm;
        const isProtectedAdmErr =
          (typeof adm.code === 'string' && (adm.code.startsWith('KDNA_PASSWORD_') || adm.code.startsWith('PROTECTION_')))
          || adm.stage === 'protected_admission';
        if (!firstProtectedError && isProtectedAdmErr) {
          firstProtectedError = { file: safeLabels[idx], ...adm };
        }
        continue;
      }
      const cView = adm.protectedAdmission ? adm.protectedAdmission.view : inspectWholeSectionSnapshot(adm.snapshot);
      if (!cView) continue;
      admittedCandidates.push({
        file: candidatePath,
        displayFile: safeLabels[idx],
        admission: adm,
        view: cView,
        artifactDigest: artifactDigestOf(cView),
      });
    }
    const dedupeByDigest = (list) => {
      const seen = new Set();
      const out = [];
      for (const c of list) {
        const key = c.artifactDigest || c.file;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(c);
      }
      return out;
    };
    let matching = admittedCandidates;
    let sameIdCandidates = [];
    if (options['--artifact-digest'] !== undefined) {
      matching = dedupeByDigest(matching.filter(c => c.artifactDigest === options['--artifact-digest']));
      if (matching.length === 0) {
        if (firstProtectedError) {
          await emitResult(firstProtectedError, renderReadHuman);
          return 1;
        }
        if (admittedCandidates.length === 0 && firstLoadError) {
          await emitResult(firstLoadError, renderReadHuman);
          return 1;
        }
        await emitResult({
          status: 'rejected',
          code: 'KDNA_ASSET_ID_UNKNOWN',
          requested_artifact_digest: options['--artifact-digest'],
          available_artifact_digests: [...new Set(admittedCandidates.map(c => c.artifactDigest).filter(Boolean))],
          action_authorized: false,
        }, renderReadHuman);
        return 1;
      }
    } else if (options['--asset-id'] !== undefined) {
      sameIdCandidates = dedupeByDigest(matching.filter(c => c.view?.asset?.asset_id === options['--asset-id']));
      matching = sameIdCandidates;
      if (options['--asset-version'] !== undefined && matching.length > 0) {
        matching = matching.filter(c => c.view?.asset?.asset_version === options['--asset-version']);
      }
      if (matching.length === 0) {
        if (sameIdCandidates.length > 0 && options['--asset-version'] !== undefined) {
          await emitResult({
            status: 'rejected',
            code: 'KDNA_ASSET_ID_UNKNOWN',
            requested_asset_id: options['--asset-id'],
            requested_asset_version: options['--asset-version'],
            available_asset_versions: [...new Set(sameIdCandidates.map(c => c.view?.asset?.asset_version).filter(Boolean))],
            action_authorized: false,
          }, renderReadHuman);
          return 1;
        }
        if (firstProtectedError) {
          await emitResult(firstProtectedError, renderReadHuman);
          return 1;
        }
        if (admittedCandidates.length === 0 && firstLoadError) {
          await emitResult(firstLoadError, renderReadHuman);
          return 1;
        }
        await emitResult({
          status: 'rejected',
          code: 'KDNA_ASSET_ID_UNKNOWN',
          requested_asset_id: options['--asset-id'],
          available_asset_ids: [...new Set(admittedCandidates.map(c => c.view?.asset?.asset_id).filter(Boolean))],
          action_authorized: false,
        }, renderReadHuman);
        return 1;
      }
      if (matching.length > 1) {
        await emitResult({
          status: 'rejected',
          code: 'KDNA_ASSET_AMBIGUOUS',
          requested_asset_id: options['--asset-id'],
          available_artifact_digests: [...new Set(matching.map(c => c.artifactDigest).filter(Boolean))],
          hint: 'Multiple bound assets share this asset_id; pass --artifact-digest <sha256:...> to disambiguate.',
          action_authorized: false,
        }, renderReadHuman);
        return 1;
      }
    }
    const chosen = matching[0];
    if (options['--asset-id'] !== undefined && chosen.view?.asset?.asset_id !== options['--asset-id']) {
      await emitResult({
        status: 'rejected',
        code: 'KDNA_ASSET_ID_UNKNOWN',
        requested_asset_id: options['--asset-id'],
        ...(options['--artifact-digest'] ? { requested_artifact_digest: options['--artifact-digest'] } : {}),
        observed_asset_id: chosen.view?.asset?.asset_id ?? null,
        action_authorized: false,
      }, renderReadHuman);
      return 1;
    }
    if (options['--asset-version'] !== undefined && chosen.view?.asset?.asset_version !== options['--asset-version']) {
      const availVersions = [...new Set(
        (sameIdCandidates.length ? sameIdCandidates : [chosen]).map(c => c.view?.asset?.asset_version).filter(Boolean),
      )];
      await emitResult({
        status: 'rejected',
        code: 'KDNA_ASSET_ID_UNKNOWN',
        requested_asset_version: options['--asset-version'],
        ...(options['--artifact-digest'] ? { requested_artifact_digest: options['--artifact-digest'] } : {}),
        observed_asset_version: chosen.view?.asset?.asset_version ?? null,
        available_asset_versions: availVersions,
        action_authorized: false,
      }, renderReadHuman);
      return 1;
    }
    activeReadFile = chosen.file;
    if (chosen.admission.protectedAdmission) {
      retainedProtected = chosen.admission.protectedAdmission;
      retainedView = chosen.view;
    } else {
      retainedSnapshot = chosen.admission.snapshot;
      retainedView = chosen.view;
    }
  }

  const needSessionHandles = (options['--session'] === true || options['--expand-target'] !== undefined) && modelView && typeof modelView.collectExpansionHandles === 'function';
  const sessionHandles = needSessionHandles ? new Map() : null;
  let singleWholeRawCache = null;
  let singleDeliveredRaw = null;
  const host = createTrustedHostReadProvider({
    observe({ request, preparation }) {
      const observedAt = now();
      return { host_id: 'kdna-cli:local', host_epoch: 'process:' + process.pid, decision_id: 'decision:' + request.request_id,
        operation_id: preparation.intent.operation_id, request_id: request.request_id, request_digest: preparation.request_digest,
        origin: preparation.origin, intent_digest: preparation.intent_digest, asset: preparation.asset, tuple: preparation.tuple,
        scope: retainedView.ir ? retainedView.ir.nodes.map(node => node.id) : [...new Set([...preparation.intent.projection_node_ids, ...preparation.intent.descriptor_node_ids])], issued_at: observedAt, expires_at: observedAt + 60000,
        decision: allow ? 'allow' : 'deny', policy_id: 'kdna-cli:explicit-local-read-consent', current_ms: observedAt };
    },
    async deliver(result) {
      singleDeliveredRaw = result;
      if (!suppressPresent) await present(projected(result), result, retainedView, activePresentOpts);
      delivered = true;
      return true;
    },
  });
  // Loads and retains the admitted snapshot once; null means it is available,
  // anything else is the exit code of an already-emitted refusal.
  async function ensureRetained(sectionMode = 'whole_asset') {
    if (!retainedSnapshot && !retainedProtected) {
      const admission = await whole(activeReadFile, sectionMode);
      if (admission.status !== 'accepted') { await emitResult(admission, renderReadHuman); return 1; }
      if (admission.protectedAdmission) {
        retainedProtected = admission.protectedAdmission;
        retainedView = admission.protectedAdmission.view;
      } else {
        retainedSnapshot = admission.snapshot;
        retainedView = inspectWholeSectionSnapshot(retainedSnapshot) ?? (sectionMode === 'catalog' ? inspectSectionSnapshot(retainedSnapshot) : null);
        if (!retainedView) { await emitResult({ status: 'rejected', reason: 'READ_SNAPSHOT_UNATTESTED' }, renderReadHuman); return 1; }
      }
    }
    if (options['--artifact-digest'] !== undefined) {
      const observedDigest = artifactDigestOf(retainedView);
      if (observedDigest !== options['--artifact-digest']) {
        await emitResult({
          status: 'rejected',
          code: 'KDNA_ARTIFACT_DIGEST_MISMATCH',
          expected_artifact_digest: options['--artifact-digest'],
          observed_artifact_digest: observedDigest,
          action_authorized: false,
        }, renderReadHuman);
        return 1;
      }
    }
    return null;
  }
  async function read(request, { outputBudgetLimit = null, presentOpts = null, silent = false } = {}) {
    projectedOutputBudgetLimit = outputBudgetLimit;
    projectedBudgetExceeded = false;
    suppressPresent = silent;
    activePresentOpts = { ...(presentOpts ?? {}), outputBudgetLimit };
    // Explicit CLI consent and native request admission precede asset reads.
    // Protected expand handles carry protected-handle:/protected-snapshot: ids
    // validated by Core's bindProtectedPayloadRequest inside readProtected.
    const isProtectedExpand = Boolean(
      retainedProtected && request && typeof request === 'object' && !Array.isArray(request) && request.mode === 'expand',
    );
    let admitted = null;
    if (!isProtectedExpand) {
      admitted = admitRetainedSectionRequest(request);
      if (admitted.status !== 'admitted_request') {
        if (!silent) await emitResult(admitted, renderReadHuman);
        return 1;
      }
    }
    // Retain whole_asset snapshot so Read catalog_overview and overview metadata receive
    // full asset_declaration / IR context in one authorized pass.
    const loadFailure = await ensureRetained('whole_asset');
    if (loadFailure !== null) return loadFailure;
    let result;
    delivered = false;
    singleDeliveredRaw = null;
    projectionFailure = null;
    if (retainedProtected) {
      // The password-protected route: Core decrypted and admitted the payload at
      // load time; this request is bound to that one operation.
      result = await readProtected(retainedProtected, { mode: request.mode, budget_bytes: request.budget_bytes, selection: request.selection, handle: request.handle });
      singleDeliveredRaw = result;
      if (!silent) await present(projected(result), result, retainedView, activePresentOpts);
      delivered = true;
    } else {
      const preparation = await prepareRetainedSectionRead(retainedSnapshot, admitted.request, authority);
      if (preparation.status !== 'prepared') {
        if (!silent) await emitResult(preparation, renderReadHuman);
        return 1;
      }
      result = await readRetainedSection(preparation.prepared, host);
      if (singleDeliveredRaw) result = singleDeliveredRaw;
    }
    if (!delivered && !silent) await present(result, result, retainedView, activePresentOpts);
    if (!options['--session'] && !projectedBudgetExceeded && !silent) {
      const note = budgetNote(result);
      if (note) process.stderr.write(note + '\n');
    }
    if (projectionFailure) return 2;
    if (projectedBudgetExceeded) return 1;
    // The delivered answer's handles are kept for this session so a later
    // expand request can name one by its compact id or target selector.
    if (sessionHandles) modelView.collectExpansionHandles(result, sessionHandles);
    if (request.mode === 'whole_asset' && result?.channel === 'read_envelope' && result.envelope?.status === 'ready') {
      singleWholeRawCache = result;
    }
    return result.channel === 'read_envelope' && ['ready', 'catalog_only'].includes(result.envelope.status) ? 0 : 1;
  }

  async function runSingleOverview(reqBudget, directives, requestId = 'cli:' + randomUUID()) {
    const budget = Number.isSafeInteger(reqBudget) ? reqBudget : 1000000;
    const effectiveRaw = budget > 0 ? Math.max(budget, RAW_PROJECTED_CEILING) : 0;
    const ovCacheStable = directives.cacheStable !== undefined ? directives.cacheStable : defaultCacheStable;
    return read(
      { request_id: requestId, tuple: binding.tuple, budget_bytes: effectiveRaw, mode: 'whole_asset', selection: null, handle: null },
      {
        outputBudgetLimit: budget > 0 ? budget : null,
        presentOpts: {
          overview: true,
          budgetStrategy: directives.budgetStrategy,
          includeHandles: ovCacheStable ? false : (directives.includeHandles ?? true),
          cacheStable: ovCacheStable,
        },
      },
    );
  }

  async function runSingleExpandTarget(requestedTarget, reqBudget, directives, requestId = 'cli:' + randomUUID()) {
    const budget = Number.isSafeInteger(reqBudget) ? reqBudget : 1000000;
    const effectiveRaw = budget > 0 ? Math.max(budget, RAW_PROJECTED_CEILING) : 0;
    const loadFailure = await ensureRetained('whole_asset');
    if (loadFailure !== null) return loadFailure;
    let match = resolveTargetMatch(sessionHandles?.values(), singleWholeRawCache?.envelope?.content?.asset_index, requestedTarget);
    if (match.status === 'not_found' && !singleWholeRawCache) {
      const primeCode = await read(
        { request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: RAW_PROJECTED_CEILING, mode: 'whole_asset', selection: null, handle: null },
        { silent: true },
      );
      if (primeCode !== 0 || !singleWholeRawCache) {
        if (singleDeliveredRaw) await present(projected(singleDeliveredRaw), singleDeliveredRaw, retainedView, { compact: false, outputBudgetLimit: null });
        else await emitResult({ status: 'rejected', code: 'READ_CORE_CAPABILITY_UNAVAILABLE', action_authorized: false }, renderReadHuman);
        return primeCode || 1;
      }
      match = resolveTargetMatch(sessionHandles?.values(), singleWholeRawCache.envelope?.content?.asset_index, requestedTarget);
    }
    if (match.status === 'not_found') {
      await emitResult({
        status: 'rejected',
        code: 'READ_TARGET_NOT_FOUND',
        requested_target: requestedTarget,
        available_target_counts: summarizeAvailableTargetCounts(singleWholeRawCache?.envelope?.content?.asset_index, sessionHandles?.values()),
        action_authorized: false,
      }, renderReadHuman);
      return 1;
    }
    const expCacheStable = directives.cacheStable !== undefined ? directives.cacheStable : defaultCacheStable;
    const pOpts = {
      compact: view === 'body',
      target: match.target,
      includeHandles: expCacheStable ? false : (directives.includeHandles ?? false),
      budgetStrategy: directives.budgetStrategy,
      cacheStable: expCacheStable,
      wireDedup: false,
    };
    if (match.status === 'inline' && singleWholeRawCache) {
      projectedBudgetExceeded = false;
      await present(projected(singleWholeRawCache), singleWholeRawCache, retainedView, {
        ...pOpts,
        outputBudgetLimit: budget > 0 ? budget : null,
      });
      return projectedBudgetExceeded ? 1 : 0;
    }
    return read(
      {
        request_id: requestId,
        tuple: binding.tuple,
        budget_bytes: effectiveRaw,
        mode: 'expand',
        selection: match.handle?.anchor?.selection ?? null,
        handle: match.handle,
      },
      {
        outputBudgetLimit: budget > 0 ? budget : null,
        presentOpts: pOpts,
      },
    );
  }

  if (options['--session']) {
    let code = 0;
    try {
      for await (const bytes of requestLines(stdin)) {
        let request;
        try { request = parseJsonBytes(bytes); }
        catch { return await unavailable('KDNA_SESSION_JSON_INVALID', { reason: 'malformed_json_line' }, { human: humanOutput, commandName: 'read', noWrap }); }
        if (!request || typeof request !== 'object' || Array.isArray(request)) {
          code = Math.max(code, await read(request));
          continue;
        }
        const extracted = extractSessionDirectives(request);
        if (extracted.error) {
          await emitResult(extracted.error, renderReadHuman);
          code = Math.max(code, 1);
          continue;
        }
        const directives = extracted.directives;
        request = extracted.clean;
        if (directives.expandTarget) {
          const rid = typeof request.request_id === 'string' && request.request_id ? request.request_id : ('cli:' + randomUUID());
          code = Math.max(code, await runSingleExpandTarget(directives.expandTarget, request.budget_bytes, directives, rid));
          continue;
        }
        if (request.mode === 'overview') {
          const rid = typeof request.request_id === 'string' && request.request_id ? request.request_id : ('cli:' + randomUUID());
          code = Math.max(code, await runSingleOverview(request.budget_bytes, directives, rid));
          continue;
        }
        if (directives.section) {
          const loadFail = await ensureRetained('whole_asset');
          if (loadFail !== null) {
            code = Math.max(code, loadFail);
            continue;
          }
          const declNode = (retainedView?.ir?.nodes ?? []).find(n => n?.role === 'asset_declaration' && n.value);
          const sections = extractReadingSections(declNode?.value?.extensions);
          if (!sections.length) {
            await emitResult({
              status: 'rejected',
              code: 'KDNA_SECTION_UNAVAILABLE',
              reason: 'this asset declares no kdna.reading-sections/1 reading sections',
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          const matched = resolveSectionTarget(sections, directives.section);
          if (!matched) {
            await emitResult({
              status: 'rejected',
              code: 'KDNA_SECTION_UNKNOWN',
              requested_section: directives.section,
              available_sections: sections.map(s => ({ id: s.id, number: s.number, title: s.title, judgment_count: s.judgment_ids.length })),
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          const known = retainedView.ir.catalog.map(entry => entry.judgment_id);
          const ordered = known.filter(id => matched.judgment_ids.includes(id));
          if (ordered.length === 0) {
            await emitResult({
              status: 'rejected',
              code: 'KDNA_SECTION_EMPTY',
              requested_section: directives.section,
              matched_section_id: matched.id,
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          request.mode = 'exact_selection';
          request.selection = {
            asset_id: retainedView.asset.asset_id,
            asset_version: retainedView.asset.asset_version,
            judgment_ids: ordered,
          };
        }
        let expandedByHandleId = false;
        let resolvedHandleTarget = null;
        if (request.handle_id !== undefined) {
          // A compact id from a reduced body entry resolves to the exact handle
          // this session was issued. The resolution refuses what it cannot prove
          // and grants nothing: the resolved handle still passes the complete
          // read admission below.
          if (request.mode !== 'expand' || (request.handle !== undefined && request.handle !== null)) {
            return await unavailable('KDNA_ARGUMENT_INVALID', { flag: 'handle_id', reason: 'handle_id_requires_expand_without_handle' }, { human: humanOutput, commandName: 'read', noWrap });
          }
          if (request.artifact_digest !== undefined && (typeof request.artifact_digest !== 'string' || request.artifact_digest.length === 0)) {
            return await unavailable('KDNA_ARGUMENT_INVALID', { flag: 'artifact_digest', reason: 'invalid_artifact_digest' }, { human: humanOutput, commandName: 'read', noWrap });
          }
          const requestedDigest = typeof request.artifact_digest === 'string' ? request.artifact_digest : null;
          const observedDigest = artifactDigestOf(retainedView);
          const resolve = modelView && typeof modelView.resolveExpansionHandle === 'function' ? modelView.resolveExpansionHandle : null;
          const resolution = resolve && sessionHandles
            ? resolve(sessionHandles, request.handle_id, {
                current_ms: now(),
                snapshot_id: retainedView?.snapshot_id,
                asset_id: retainedView?.asset?.asset_id,
                asset_version: retainedView?.asset?.asset_version,
                ...(requestedDigest ? { artifact_digest: requestedDigest } : (observedDigest ? { artifact_digest: observedDigest } : {})),
              })
            : { status: 'unavailable', code: 'READ_HANDLE_UNKNOWN', message: 'the id does not name an expansion handle this session was issued', guidance: { action: 'request a fresh read and use one of the handle ids that answer returned' } };
          if (resolution.status !== 'ready') { await emitResult(resolution, renderReadHuman); code = Math.max(code, 2); continue; }
          expandedByHandleId = true;
          resolvedHandleTarget = resolution.handle?.target ?? null;
          request = {
            ...request,
            request_id: typeof request.request_id === 'string' && request.request_id ? request.request_id : ('cli:' + randomUUID()),
            tuple: request.tuple ?? binding.tuple,
            budget_bytes: Number.isSafeInteger(request.budget_bytes) ? request.budget_bytes : 1000000,
            selection: request.selection !== undefined ? request.selection : (resolution.handle?.anchor?.selection ?? null),
            handle: resolution.handle,
          };
          delete request.handle_id;
          delete request.artifact_digest;
        } else {
          // Single-asset --session ergonomics (C3): auto-populate omitted envelope defaults
          // on minimal requests such as {"mode":"catalog"} while leaving explicit malformed
          // fields untouched so Core admission still rejects invalid inputs cleanly.
          if (directives.includeExamples === true && request.mode !== 'exact_selection') {
            await emitResult({
              status: 'rejected',
              code: 'KDNA_ARGUMENT_INVALID',
              diagnostic: { flag: 'include_examples', value: true, reason: 'include_examples_requires_exact_selection', hint: 'Pass include_examples: true only with mode "exact_selection".' },
              action_authorized: false,
            }, renderReadHuman);
            code = Math.max(code, 1);
            continue;
          }
          if (request.request_id === undefined) request.request_id = 'cli-session:' + randomUUID();
          if (request.tuple === undefined) request.tuple = binding.tuple;
          if (request.budget_bytes === undefined) request.budget_bytes = request.mode === 'whole_asset' ? 4000000 : 1000000;
          if (request.selection === undefined) request.selection = null;
          if (request.handle === undefined) request.handle = null;
          if (request.mode === 'exact_selection' && request.selection && typeof request.selection === 'object' && !Array.isArray(request.selection)) {
            if (request.selection.asset_id === undefined || request.selection.asset_version === undefined) {
              const loadFail = await ensureRetained('whole_asset');
              if (loadFail !== null) {
                code = Math.max(code, loadFail);
                continue;
              }
              request.selection = {
                ...request.selection,
                ...(request.selection.asset_id === undefined && retainedView?.asset?.asset_id ? { asset_id: retainedView.asset.asset_id } : {}),
                ...(request.selection.asset_version === undefined && retainedView?.asset?.asset_version ? { asset_version: retainedView.asset.asset_version } : {}),
              };
            }
          }
        }
        const effectiveTarget = directives.target ?? ((expandedByHandleId && directives.compact) ? (resolvedHandleTarget ?? undefined) : undefined);
        const userReqBudget = Number.isSafeInteger(request.budget_bytes) ? request.budget_bytes : null;
        const useReqProjBudget = (humanOutput || directives.compact || directives.wireDedup || directives.budgetStrategy === 'degrade' || directives.includeExamples === true || effectiveTarget !== undefined || directives.maxInlineBrakeHops !== undefined) && view === 'body' && userReqBudget !== null && userReqBudget > 0;
        const effectiveReq = useReqProjBudget ? { ...request, budget_bytes: Math.max(userReqBudget, RAW_PROJECTED_CEILING) } : request;
        code = Math.max(code, await read(effectiveReq, {
          outputBudgetLimit: useReqProjBudget ? userReqBudget : null,
          presentOpts: {
            compact: directives.compact,
            budgetStrategy: directives.budgetStrategy,
            includeHandles: directives.cacheStable ? false : (directives.includeHandles ?? (effectiveTarget ? false : undefined)),
            includeExamples: directives.includeExamples,
            target: effectiveTarget,
            maxInlineBrakeHops: directives.maxInlineBrakeHops,
            cacheStable: directives.cacheStable,
            wireDedup: directives.wireDedup,
          },
        }));
      }
    } catch (error) {
      if (error?.message === 'KDNA_SESSION_INPUT_TOO_LARGE') return unavailable(error.message, null, { human: humanOutput, commandName: 'read', noWrap });
      throw error;
    }
    return code;
  }
  const expandTargetSpec = options['--expand-target'] !== undefined ? parseExpandTargetSpec(options['--expand-target']) : null;
  const mode = options['--mode'] ?? (expandTargetSpec ? 'expand' : ((options['--section'] !== undefined || options['--all'] === true) ? 'exact_selection' : 'catalog'));
  if (!READ_MODES.includes(mode)) {
    return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--mode', value: mode, reason: 'invalid_read_mode', hint: `Allowed --mode values for \`kdna read\`: ${READ_MODES.join(', ')}.` }, { human: humanOutput, commandName: 'read', noWrap });
  }
  const maxAllBytes = options['--max-all-bytes'] !== undefined
    ? Number(options['--max-all-bytes'])
    : READ_ALL_MAX_BYTES;
  const budgetText = options['--budget'] ?? (
    options['--all'] === true
      ? String(Math.max(4000000, maxAllBytes))
      : (mode === 'whole_asset' ? '4000000' : '1000000')
  );
  if (!/^(0|[1-9][0-9]*)$/.test(budgetText) || !Number.isSafeInteger(Number(budgetText))) {
    return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--budget', value: budgetText, reason: 'invalid_budget', hint: '--budget must be a non-negative integer byte count.' }, { human: humanOutput, commandName: 'read', noWrap });
  }
  const userBudget = Number(budgetText);
  // For projected human/compact/degrade/overview/expand-target/include-examples body reads, fetch
  // from Core under a strict DoS raw ceiling while bounding actual projected output to caller's budget.
  const includeExamplesFlag = options['--include-examples'] === true;
  const useProjectedBudget = (humanOutput || options['--compact'] === true || defaultWireDedup || defaultBudgetStrategy === 'degrade' || includeExamplesFlag || defaultMaxInlineBrakeHops !== undefined || mode === 'overview' || expandTargetSpec !== null) && view === 'body' && userBudget > 0;
  const effectiveRawBudget = useProjectedBudget ? Math.max(userBudget, RAW_PROJECTED_CEILING) : userBudget;
  const readBudgetOpts = useProjectedBudget
    ? { outputBudgetLimit: userBudget, presentOpts: { budgetStrategy: defaultBudgetStrategy, maxInlineBrakeHops: defaultMaxInlineBrakeHops, includeExamples: includeExamplesFlag, cacheStable: defaultCacheStable, wireDedup: defaultWireDedup } }
    : { presentOpts: { budgetStrategy: defaultBudgetStrategy, maxInlineBrakeHops: defaultMaxInlineBrakeHops, includeExamples: includeExamplesFlag, cacheStable: defaultCacheStable, wireDedup: defaultWireDedup } };

  if (expandTargetSpec) {
    return runSingleExpandTarget(expandTargetSpec, userBudget, { budgetStrategy: defaultBudgetStrategy, includeHandles: false, cacheStable: defaultCacheStable });
  }
  if (mode === 'expand') {
    return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--mode', value: 'expand', reason: 'expand_requires_target_or_session', hint: `--mode expand requires --expand-target <kind>:<id> for one-shot reads, or --session for handle-based expansion. Valid --mode values: ${READ_MODES.join(', ')}.` }, { human: humanOutput, commandName: 'read', noWrap });
  }
  const selectionFlags = ['--asset-id', '--asset-version', '--judgment-id'];
  const badSelFlag = ['whole_asset', 'catalog', 'overview'].includes(mode) ? selectionFlags.find(k => options[k] !== undefined) : null;
  if (badSelFlag) {
    return unavailable('KDNA_ARGUMENT_INVALID', { flag: badSelFlag, value: options[badSelFlag], reason: 'selection_flag_not_allowed_for_mode', hint: `${badSelFlag} only applies to --mode exact_selection.` }, { human: humanOutput, commandName: 'read', noWrap });
  }
  if (mode === 'overview') {
    return runSingleOverview(userBudget, { budgetStrategy: defaultBudgetStrategy, includeHandles: defaultCacheStable ? false : true, cacheStable: defaultCacheStable });
  }

  // Single-step full read (`--all`): read catalog first via @aikdna/kdna-read, enforce
  // the <= 25 judgment soft cap, then run one deterministic catalog-ordered exact_selection.
  if (options['--all'] === true) {
    const catalogCode = await read(
      {
        request_id: 'cli:' + randomUUID(),
        tuple: binding.tuple,
        budget_bytes: RAW_PROJECTED_CEILING,
        mode: 'catalog',
        selection: null,
        handle: null,
      },
      { silent: true },
    );
    if (catalogCode !== 0) {
      if (singleDeliveredRaw) {
        await present(projected(singleDeliveredRaw), singleDeliveredRaw, retainedView, { compact: false, outputBudgetLimit: null });
      }
      return catalogCode;
    }
    const catalogEntries = Array.isArray(singleDeliveredRaw?.envelope?.content?.catalog)
      ? singleDeliveredRaw.envelope.content.catalog
      : (Array.isArray(retainedView?.ir?.catalog) ? retainedView.ir.catalog : []);
    const allJudgmentIds = catalogEntries
      .map(entry => entry?.judgment_id)
      .filter(id => typeof id === 'string' && id.length > 0);
    if (allJudgmentIds.length > READ_ALL_MAX_JUDGMENTS) {
      await emitResult({
        status: 'rejected',
        code: 'KDNA_READ_ALL_LIMIT_EXCEEDED',
        judgment_count: allJudgmentIds.length,
        max_judgments: READ_ALL_MAX_JUDGMENTS,
        asset: retainedView?.asset ?? null,
        message: `Asset contains ${allJudgmentIds.length} judgments, exceeding the single-step --all ceiling of ${READ_ALL_MAX_JUDGMENTS}. Use two-step \`kdna read <file> --mode catalog\` then \`kdna read <file> --mode exact_selection --judgment-id <id1,id2>\`.`,
        next: 'Run `kdna read <file> --mode catalog` to inspect judgment IDs, then read only the judgments relevant to your task with `--mode exact_selection --judgment-id <id1,id2>`.',
        action_authorized: false,
      }, renderReadHuman);
      return 1;
    }
    if (allJudgmentIds.length === 0) {
      return read({
        request_id: 'cli:' + randomUUID(),
        tuple: binding.tuple,
        budget_bytes: effectiveRawBudget,
        mode: 'catalog',
        selection: null,
        handle: null,
      }, readBudgetOpts);
    }
    const selCode = await read({
      request_id: 'cli:' + randomUUID(),
      tuple: binding.tuple,
      budget_bytes: Math.max(effectiveRawBudget, RAW_PROJECTED_CEILING),
      mode: 'exact_selection',
      selection: {
        asset_id: options['--asset-id'] ?? retainedView.asset.asset_id,
        asset_version: options['--asset-version'] ?? retainedView.asset.asset_version,
        judgment_ids: allJudgmentIds,
      },
      handle: null,
    }, { silent: true });
    if (selCode !== 0 || !singleDeliveredRaw) {
      if (singleDeliveredRaw) {
        await present(projected(singleDeliveredRaw), singleDeliveredRaw, retainedView, { ...(readBudgetOpts.presentOpts ?? {}), outputBudgetLimit: readBudgetOpts.outputBudgetLimit ?? null });
      }
      return selCode || 1;
    }
    const selProjected = projected(singleDeliveredRaw);
    const useCompactAll = options['--compact'] === true;
    const isProjectableBodyAll = view === 'body' && selProjected?.view === 'body' && ['ready', 'catalog_only'].includes(selProjected.status);
    const allSelectedExamples = includeExamplesFlag ? collectSelectedExamplesFromView(retainedView, allJudgmentIds) : [];
    let projectedBytes = 0;
    let basis = view;
    if (humanOutput) {
      let humanSource = selProjected;
      if ((defaultMaxInlineBrakeHops !== undefined || defaultWireDedup) && isProjectableBodyAll && compactView) {
        try {
          humanSource = compactView.compactReadResult(selProjected, {
            includeHandles: false,
            cacheStable: defaultCacheStable,
            ...(defaultWireDedup ? { wireDedup: true } : {}),
            ...(defaultMaxInlineBrakeHops !== undefined ? { maxInlineBrakeHops: defaultMaxInlineBrakeHops } : {}),
            envelope: singleDeliveredRaw?.envelope,
          });
        } catch {
          humanSource = selProjected;
        }
      }
      const renderCtx = buildReadRenderContext(singleDeliveredRaw, retainedView);
      if (allSelectedExamples.length > 0 && isProjectableBodyAll) {
        humanSource = (humanSource?.compact || humanSource?.wire)
          ? injectSelectedExamplesIntoCompact(humanSource, allSelectedExamples)
          : injectSelectedExamplesIntoBody(humanSource, allSelectedExamples);
      }
      const renderedHuman = renderReadHuman(humanSource, { noWrap, context: renderCtx, cacheStable: defaultCacheStable }) + '\n';
      projectedBytes = Buffer.byteLength(renderedHuman, 'utf8');
      basis = 'human';
    } else if ((useCompactAll || defaultWireDedup || defaultMaxInlineBrakeHops !== undefined) && isProjectableBodyAll) {
      if (compactView) {
        let compBase = compactView.compactReadResult(selProjected, {
          includeHandles: defaultCacheStable ? false : true,
          cacheStable: defaultCacheStable,
          ...(defaultWireDedup ? { wireDedup: true } : {}),
          ...(includeExamplesFlag ? { includeExamples: true } : {}),
          ...(defaultMaxInlineBrakeHops !== undefined ? { maxInlineBrakeHops: defaultMaxInlineBrakeHops } : {}),
          envelope: singleDeliveredRaw?.envelope,
        });
        if (allSelectedExamples.length > 0) compBase = injectSelectedExamplesIntoCompact(compBase, allSelectedExamples);
        const compForMeasure = attachTruncationMetadata(withPrecedenceNotice(compBase), {
          mode: 'exact_selection',
          rawResult: singleDeliveredRaw,
          viewObj: retainedView,
        });
        projectedBytes = Buffer.byteLength(JSON.stringify(compForMeasure) + '\n', 'utf8');
        basis = defaultWireDedup ? 'wire' : 'compact';
      } else {
        const renderCtx = buildReadRenderContext(singleDeliveredRaw, retainedView);
        let fallbackCompact = selProjected;
        try { fallbackCompact = compactReadResult(selProjected, { context: renderCtx }); } catch { fallbackCompact = selProjected; }
        if (allSelectedExamples.length > 0) fallbackCompact = injectSelectedExamplesIntoCompact(fallbackCompact, allSelectedExamples);
        const decorated = attachTruncationMetadata(withPrecedenceNotice(fallbackCompact), {
          mode: 'exact_selection',
          rawResult: singleDeliveredRaw,
          viewObj: retainedView,
        });
        projectedBytes = Buffer.byteLength(JSON.stringify(decorated) + '\n', 'utf8');
        basis = 'compact';
      }
    } else if (isProjectableBodyAll) {
      const bodyWithEx = allSelectedExamples.length > 0
        ? injectSelectedExamplesIntoBody(selProjected, allSelectedExamples)
        : selProjected;
      let bodyDecorated = attachTruncationMetadata(withPrecedenceNotice(bodyWithEx), {
        mode: 'exact_selection',
        rawResult: singleDeliveredRaw,
        viewObj: retainedView,
      });
      if (defaultCacheStable) bodyDecorated = stripCacheStableBody(bodyDecorated);
      let bodySerialized = JSON.stringify(bodyDecorated) + '\n';
      basis = 'body';
      if (
        defaultBudgetStrategy === 'degrade'
        && readBudgetOpts.outputBudgetLimit !== null
        && readBudgetOpts.outputBudgetLimit !== undefined
        && compactView
        && Buffer.byteLength(bodySerialized, 'utf8') > readBudgetOpts.outputBudgetLimit
      ) {
        const runAll = runUpstreamWithBudget({
          invoke: (innerMax, innerStrat, useEx) => compactView.compactReadResult(selProjected, {
            ...(innerMax !== undefined ? { maxBytes: innerMax } : {}),
            budgetStrategy: innerStrat,
            includeHandles: defaultCacheStable ? false : true,
            cacheStable: defaultCacheStable,
            ...(defaultWireDedup ? { wireDedup: true } : {}),
            ...(useEx ? { includeExamples: true } : {}),
            envelope: singleDeliveredRaw?.envelope,
          }),
          decorate: obj => attachTruncationMetadata(withPrecedenceNotice(obj), {
            mode: 'exact_selection',
            rawResult: singleDeliveredRaw,
            viewObj: retainedView,
          }),
          limit: readBudgetOpts.outputBudgetLimit,
          budgetStrategy: 'degrade',
          hasExamples: allSelectedExamples.length > 0,
          attachExamples: inner => injectSelectedExamplesIntoCompact(inner, allSelectedExamples),
        });
        if (runAll.ok) {
          bodySerialized = JSON.stringify(runAll.payload) + '\n';
          basis = 'compact';
        }
      }
      projectedBytes = Buffer.byteLength(bodySerialized, 'utf8');
    } else {
      projectedBytes = Buffer.byteLength(JSON.stringify(selProjected) + '\n', 'utf8');
      basis = view;
    }
    if (projectedBytes > maxAllBytes) {
      const compactTip = (!humanOutput && !useCompactAll && view === 'body') ? ' Try `--compact`, or use' : ' Use';
      await emitResult({
        status: 'rejected',
        code: 'KDNA_READ_ALL_TOO_LARGE',
        projected_bytes: projectedBytes,
        max_all_bytes: maxAllBytes,
        basis,
        judgment_count: allJudgmentIds.length,
        asset: retainedView?.asset ?? null,
        message: `Projected --all output (${basis}) is ${projectedBytes} bytes (${allJudgmentIds.length} judgments), exceeding the single-step --all ceiling of ${maxAllBytes} bytes.${compactTip} two-step \`kdna read <file> --mode catalog\` then \`kdna read <file> --mode exact_selection --judgment-id <id1,id2>\`, or pass \`--max-all-bytes ${projectedBytes}\` if you intentionally want a larger single-step read.`,
        next: `Run \`kdna read <file> --mode catalog\` to inspect judgment IDs, then read only the judgments relevant to your task with \`--mode exact_selection --judgment-id <id1,id2>\`${(!humanOutput && !useCompactAll && view === 'body') ? ', pass `--compact` for lean JSON,' : ''} (or pass \`--max-all-bytes ${projectedBytes}\` to override).`,
        action_authorized: false,
      }, renderReadHuman);
      return 1;
    }
    projectedBudgetExceeded = false;
    await present(selProjected, singleDeliveredRaw, retainedView, {
      ...(readBudgetOpts.presentOpts ?? {}),
      outputBudgetLimit: readBudgetOpts.outputBudgetLimit ?? null,
    });
    if (!projectedBudgetExceeded) {
      const note = budgetNote(singleDeliveredRaw);
      if (note) process.stderr.write(note + '\n');
    }
    return projectedBudgetExceeded ? 1 : 0;
  }

  // Stateless `--section <id>` resolves `kdna.reading-sections/1` into a catalog-ordered exact_selection.
  if (options['--section'] !== undefined) {
    const failure = await ensureRetained('whole_asset');
    if (failure !== null) return failure;
    const declNode = (retainedView?.ir?.nodes ?? []).find(n => n?.role === 'asset_declaration' && n.value);
    const sections = extractReadingSections(declNode?.value?.extensions);
    if (!sections.length) {
      await emitResult({
        status: 'rejected',
        code: 'KDNA_SECTION_UNAVAILABLE',
        reason: 'this asset declares no kdna.reading-sections/1 reading sections',
        action_authorized: false,
      }, renderReadHuman);
      return 1;
    }
    const targetSec = options['--section'].trim();
    const matched = resolveSectionTarget(sections, targetSec);
    if (!matched) {
      await emitResult({
        status: 'rejected',
        code: 'KDNA_SECTION_UNKNOWN',
        requested_section: targetSec,
        available_sections: sections.map(s => ({ id: s.id, number: s.number, title: s.title, judgment_count: s.judgment_ids.length })),
        action_authorized: false,
      }, renderReadHuman);
      return 1;
    }
    const known = retainedView.ir.catalog.map(entry => entry.judgment_id);
    const ordered = known.filter(id => matched.judgment_ids.includes(id));
    if (ordered.length === 0) {
      await emitResult({
        status: 'rejected',
        code: 'KDNA_SECTION_EMPTY',
        requested_section: targetSec,
        matched_section_id: matched.id,
        action_authorized: false,
      }, renderReadHuman);
      return 1;
    }
    return read({
      request_id: 'cli:' + randomUUID(),
      tuple: binding.tuple,
      budget_bytes: effectiveRawBudget,
      mode: 'exact_selection',
      selection: {
        asset_id: options['--asset-id'] ?? retainedView.asset.asset_id,
        asset_version: options['--asset-version'] ?? retainedView.asset.asset_version,
        judgment_ids: ordered,
      },
      handle: null,
    }, readBudgetOpts);
  }

  // Several judgment ids without --session: the catalog order is read from the
  // admitted asset itself, so the one exact_selection request this builds is
  // the same request a two-line session would have sent.
  const judgmentIds = options['--judgment-id'] === undefined ? undefined : options['--judgment-id'].split(',');
  if (judgmentIds && judgmentIds.some(id => id === '')) {
    return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--judgment-id', value: options['--judgment-id'], reason: 'empty_judgment_id', hint: 'Provide one or more non-empty judgment IDs from `kdna read <file> --mode catalog`.' }, { human: humanOutput, commandName: 'read', noWrap });
  }
  if (judgmentIds && new Set(judgmentIds).size !== judgmentIds.length) {
    return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--judgment-id', value: options['--judgment-id'], reason: 'duplicate_judgment_id', hint: 'List each judgment ID at most once.' }, { human: humanOutput, commandName: 'read', noWrap });
  }
  if (judgmentIds && judgmentIds.length > 1) {
    if (mode !== 'exact_selection') {
      return unavailable('KDNA_ARGUMENT_INVALID', { flag: '--mode', value: mode, reason: 'multiple_judgment_ids_require_exact_selection', hint: 'Pass --mode exact_selection when specifying --judgment-id.' }, { human: humanOutput, commandName: 'read', noWrap });
    }
    const failure = await ensureRetained();
    if (failure !== null) return failure;
    const known = retainedView.ir.catalog.map(entry => entry.judgment_id);
    const missing = judgmentIds.filter(id => !known.includes(id));
    if (missing.length) {
      await emitResult({ status: 'rejected', code: 'KDNA_JUDGMENT_ID_UNKNOWN', unknown_judgment_ids: missing, catalog_judgment_ids: known, action_authorized: false }, renderReadHuman);
      return 1;
    }
    const ordered = known.filter(id => judgmentIds.includes(id));
    return read({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: effectiveRawBudget, mode, selection: { asset_id: options['--asset-id'] ?? retainedView.asset.asset_id, asset_version: options['--asset-version'] ?? retainedView.asset.asset_version, judgment_ids: ordered }, handle: null }, readBudgetOpts);
  }
  // One id with the asset id/version left out: they default to the admitted asset, as for several ids.
  const singleDefault = mode === 'exact_selection' && judgmentIds && judgmentIds.length === 1 && (options['--asset-id'] === undefined || options['--asset-version'] === undefined);
  if (singleDefault) {
    const failure = await ensureRetained();
    if (failure !== null) return failure;
    if (options['--asset-id'] === undefined) options['--asset-id'] = retainedView.asset.asset_id;
    if (options['--asset-version'] === undefined) options['--asset-version'] = retainedView.asset.asset_version;
  }
  return read({ request_id: 'cli:' + randomUUID(), tuple: binding.tuple, budget_bytes: effectiveRawBudget, mode, selection: ['whole_asset', 'catalog'].includes(mode) ? null : { asset_id: options['--asset-id'], asset_version: options['--asset-version'], judgment_ids: options['--judgment-id'] === undefined ? undefined : [options['--judgment-id']] }, handle: null }, readBudgetOpts);
}
module.exports = { run };
