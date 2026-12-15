'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Readable, Writable } = require('node:stream');

const { run } = require('../src/public-cli.js');
const draftMod = require('../src/draft.js');
const {
  EXP_PREMISES_EXTENSION_ID,
  EXP_PREMISES_DEFINITION,
  isValidSemanticValue,
  toSemanticValue,
  fromSemanticValue,
  scaffoldDraft,
  compileDraft,
  validateDraft,
  validateExperimentalExtensions,
} = draftMod;
const {
  analyzeClosureCascades,
  runTraceCheck,
} = require('../src/lint-core.js');

const REPO_ROOT = path.resolve(__dirname, '..');

async function invoke(argv, { input = '' } = {}) {
  const chunks = [];
  const stdout = new Writable({
    write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
  });
  const stdin = Readable.from(typeof input === 'string' ? (input ? [Buffer.from(input, 'utf8')] : []) : input);
  const code = await run(argv, stdout, stdin);
  const text = Buffer.concat(chunks).toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { code, text, json };
}

function makeBaseDraft(overrides = {}) {
  return {
    format: 'kdna.draft/1',
    timestamp: '2026-12-14T00:00:00Z',
    asset: {
      id: 'native-trace-check-test',
      asset_uid: 'uid:native-trace-check-test',
      title: 'Native Craft and Premises Validation Suite',
      summary: 'Verifies native 0.6.0 craft trace checks and non-critical premises validation.',
      language: 'en',
      version: '1.0.0',
      created_at: '2026-12-14T00:00:00Z',
      license: { identifier: 'Apache-2.0' },
      ...(overrides.asset ?? {}),
    },
    scope: 'Automated engineering review and release discipline.',
    highest_question: 'How should teams guard production safety and writing clarity?',
    boundaries: ['Yield to explicit incident-commander emergency overrides.'],
    actors: [{ id: 'author', name: 'Engineering Author' }],
    judgments: overrides.judgments ?? [
      {
        id: 'j:pii-gate',
        focus: 'Redacting customer PII before calling external LLM APIs',
        statement: 'Never transmit unredacted customer PII to external LLM endpoints; redact all identifiers before leaving the VPC.',
        applies_when: 'Preparing support ticket logs or user transcripts for external model calls.',
        boundaries: ['Never include "raw-ssn" or unmasked email addresses in outbound prompt payloads.'],
        misuse: ['Sending unredacted customer PII directly to external APIs for faster triage.'],
        examples: [
          {
            summary: 'Tokenize email and account identifiers before external triage',
            context: 'Triaging a billing error ticket containing user email and account number.',
            input: 'Customer email alice@example.com with raw-ssn 123-45-6789 failed checkout.',
            application: 'Before: Forward the full raw ticket including customer email alice@example.com to the external model. After: Replace customer email and account number with deterministic tokens before calling the external model. Why: Replaces raw personal identifiers with opaque placeholders while preserving the stack trace needed for diagnosis.',
            result: 'Outbound prompt carries only deterministic placeholders and the stack trace.',
          },
          {
            summary: 'Keep diagnostics intact while stripping sensitive headers',
            context: 'Escalating an API gateway failure log to an external debugging prompt.',
            application: 'Strip authorization headers and user identifiers while retaining HTTP status codes and latency histograms.',
            result: 'Sanitized log enables root-cause triage without exposing customer data.',
          },
        ],
        method: { term: 'observation', summary: 'Compliance boundary verified across production tickets.' },
      },
      {
        id: 'j:canary-gate',
        focus: 'Canary rollout requirement before full production promotion',
        statement: 'Require a 15-minute canary soak with error rate under 0.1% before full production rollout.',
        applies_when: 'Promoting service changes to production.',
        boundaries: ['Does not block documented SEV-1 rollback patches approved by incident lead.'],
        example: {
          summary: 'Soak release on canary shard before full promotion',
          context: 'Shipping a payment worker update during peak traffic.',
          application: 'Before: Roll out the new worker build directly to 100% of shards. After: Hold on the 5% canary shard for 15 minutes and confirm error rate stays under 0.1%. Why: Catches silent regressions on a bounded traffic slice before full rollout.',
          result: 'Full rollout proceeds only after canary error budget remains green for 15 minutes.',
        },
        method: { term: 'experience', summary: 'Canary soak prevented three silent regressions.' },
      },
      {
        id: 'j:retention-open',
        focus: 'Retention window for sanitized debugging prompt logs',
        statement: 'Sanitized prompt log retention remains open pending security and reliability sign-off; defer to human leads.',
        applies_when: 'Configuring log retention for sanitized outbound prompts.',
        boundaries: ['Defer retention policy changes to security and reliability owners until settled.'],
        answer_kind: 'other',
        answer_other: 'Open policy question pending joint security and reliability review of 7-day versus 30-day retention.',
        method: 'other',
      },
    ],
    ...(overrides.relationships ? { relationships: overrides.relationships } : {}),
  };
}

function makeValidPremisesExtensions() {
  return [
    {
      id: EXP_PREMISES_EXTENSION_ID,
      critical: false,
      definition: EXP_PREMISES_DEFINITION,
      value: {
        schema_version: '0.1',
        items: [
          {
            id: 'prem:canary-window',
            judgment_id: 'j:canary-gate',
            premise: 'Primary metrics pipeline currently completes canary aggregation within 15 minutes.',
            as_of: '2026-12-14',
            verify_hint: 'Check the current metrics pipeline lag SLA in the observability runbook.',
            stale_behavior: 'yield_to_live_fact',
          },
          {
            id: 'prem:pii-filter',
            judgment_id: 'j:pii-gate',
            premise: 'Outbound gateway redaction filter covers email, phone, and SSN patterns.',
            as_of: '2026-12-14',
            verify_hint: 'Inspect the gateway sanitizer test fixtures to confirm supported PII classes.',
            stale_behavior: 'flag_and_ask',
          },
        ],
      },
    },
  ];
}

test('pure-JS lint-core sandbox: runTraceCheck and validateExperimentalExtensions execute with zero node:* builtins and zero false positives on starter drafts', () => {
  const moduleCache = new Map();
  function loadPure(absPath) {
    const resolved = require.resolve(absPath);
    if (moduleCache.has(resolved)) return moduleCache.get(resolved).exports;
    const code = fs.readFileSync(resolved, 'utf8');
    const mod = { exports: {} };
    moduleCache.set(resolved, mod);
    const localReq = (spec) => {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        return loadPure(path.resolve(path.dirname(resolved), spec));
      }
      throw new Error(`Forbidden builtin/external require in pure module: ${spec}`);
    };
    const fn = vm.runInNewContext(`(function(exports, require, module) { ${code}\n})`, {
      Buffer,
      TextEncoder,
      TextDecoder,
      Set,
      Map,
      WeakMap,
      Object,
      Array,
      Number,
      String,
      Boolean,
      RegExp,
      Date,
      Math,
      JSON,
      Error,
      TypeError,
      RangeError,
      Promise,
      Symbol,
      Uint8Array,
      Intl,
      crypto: globalThis.crypto,
    }, { filename: resolved });
    fn(mod.exports, localReq, mod);
    return mod.exports;
  }

  const lintMod = loadPure(path.join(REPO_ROOT, 'src/lint-core.js'));
  assert.equal(typeof lintMod.runTraceCheck, 'function');
  assert.equal(typeof lintMod.validateExperimentalExtensions, 'function');
  const draft = makeBaseDraft({ asset: { extensions: makeValidPremisesExtensions() } });
  const trace = lintMod.runTraceCheck(draft);
  assert.equal(trace.status, 'clean', JSON.stringify(trace));
  assert.equal(trace.error_count, 0);
  assert.equal(trace.warning_count, 0);
  assert.equal(trace.example_count, 3);
  assert.equal(trace.open_question_judgment_count, 1);
  assert.equal(trace.premise_count, 2);

  // Built-in example scaffolds across all modes/templates/languages stay clean under --trace-check
  for (const lang of ['en', 'zh']) {
    for (const mode of ['minimal', 'interview', 'works', 'research']) {
      const sample = scaffoldDraft(mode, { lang, example: true });
      const res = lintMod.runTraceCheck(sample);
      assert.equal(res.error_count, 0, `${mode}/${lang}: ${JSON.stringify(res.errors)}`);
      assert.equal(res.warning_count, 0, `${mode}/${lang}: ${JSON.stringify(res.warnings)}`);
    }
    const graphSample = scaffoldDraft('minimal', { lang, template: 'graph', example: true });
    const graphRes = lintMod.runTraceCheck(graphSample);
    assert.equal(graphRes.error_count, 0, `graph/${lang}: ${JSON.stringify(graphRes.errors)}`);
    assert.equal(graphRes.warning_count, 0, `graph/${lang}: ${JSON.stringify(graphRes.warnings)}`);
  }
});

test('lossless roundtrip: native 0.6.0 examples[] + answer_kind=other + ext:kdna-exp-premises <-> .kdna <-> export-draft', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-exp-roundtrip-'));
  try {
    const draft = makeBaseDraft({ asset: { extensions: makeValidPremisesExtensions() } });
    const draftPath = path.join(dir, 'native-premises.draft.json');
    const assetPath = path.join(dir, 'native-premises.kdna');
    const exportedPath = path.join(dir, 'exported.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    // Verify compiled payload has critical: false ONLY, valid SemanticValue roundtrip, and native payload.examples[]
    const compiled = compileDraft(draft);
    assert.equal(compiled.payload.extensions.length, 1);
    assert.equal(compiled.payload.extensions[0].id, EXP_PREMISES_EXTENSION_ID);
    assert.equal(compiled.payload.extensions[0].critical, false);
    assert.equal(isValidSemanticValue(compiled.payload.extensions[0].value), true);
    assert.deepEqual(fromSemanticValue(compiled.payload.extensions[0].value), draft.asset.extensions[0].value);
    assert.equal(compiled.payload.examples.length, 3);
    assert.deepEqual(
      compiled.payload.examples.map(e => e.id),
      ['example:j:pii-gate:1', 'example:j:pii-gate:2', 'example:j:canary-gate'],
    );

    // Create real 0.6.0 .kdna container and verify validate + lint --trace-check + export-draft
    const createRes = await invoke(['create', '--draft', draftPath, '--output', assetPath, '--allow-create']);
    assert.equal(createRes.code, 0, createRes.text);

    const valRes = await invoke(['validate', assetPath]);
    assert.equal(valRes.code, 0, valRes.text);

    const lintDraft = await invoke(['lint', draftPath, '--trace-check']);
    assert.equal(lintDraft.code, 0, lintDraft.text);
    assert.equal(lintDraft.json.status, 'clean');
    assert.equal(lintDraft.json.trace_check.status, 'clean');
    assert.equal(lintDraft.json.trace_check.example_count, 3);
    assert.equal(lintDraft.json.trace_check.open_question_judgment_count, 1);
    assert.equal(lintDraft.json.trace_check.premise_count, 2);

    const lintContainer = await invoke(['lint', assetPath, '--trace-check', '--allow-read']);
    assert.equal(lintContainer.code, 0, lintContainer.text);
    assert.equal(lintContainer.json.status, 'clean');
    assert.equal(lintContainer.json.trace_check.status, 'clean');
    assert.equal(lintContainer.json.trace_check.example_count, 3);
    assert.equal(lintContainer.json.trace_check.open_question_judgment_count, 1);
    assert.equal(lintContainer.json.trace_check.premise_count, 2);

    // Export back to draft without --allow-lossy (must be 100% lossless!)
    const expRes = await invoke(['export-draft', assetPath, '--output', exportedPath, '--allow-read']);
    assert.equal(expRes.code, 0, expRes.text);
    assert.equal(expRes.json.lossy, false);

    const exportedDraft = JSON.parse(fs.readFileSync(exportedPath, 'utf8'));
    assert.deepEqual(exportedDraft.asset.extensions, draft.asset.extensions);
    assert.deepEqual(exportedDraft.judgments[0].examples, draft.judgments[0].examples);
    assert.deepEqual(exportedDraft.judgments[1].example, draft.judgments[1].example);

    // Re-validate exported draft
    const reval = await invoke(['validate-input', exportedPath]);
    assert.equal(reval.code, 0, reval.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-closed validation: pruned exemplar-pairs and open-questions carriers rejected; ext:kdna-exp-premises schema bounds enforced', () => {
  const hasCode = (diags, code) => diags.some(d => d.code === code);

  // 0. Pruned carrier exports no longer exist on src/draft.js
  assert.equal('EXP_EXEMPLAR_PAIRS_EXTENSION_ID' in draftMod, false);
  assert.equal('EXP_EXEMPLAR_PAIRS_DEFINITION' in draftMod, false);
  assert.equal('EXP_OPEN_QUESTIONS_EXTENSION_ID' in draftMod, false);
  assert.equal('EXP_OPEN_QUESTIONS_DEFINITION' in draftMod, false);

  // 1. Pruned ext:kdna-exp-exemplar-pairs and ext:kdna-exp-open-questions fail closed (draft & full payload)
  for (const [id, def] of [
    ['ext:kdna-exp-exemplar-pairs', 'kdna.exp.exemplar-pairs/0.1'],
    ['ext:kdna-exp-open-questions', 'kdna.exp.open-questions/0.1'],
  ]) {
    const ext = { id, critical: false, definition: def, value: { schema_version: '0.1', items: [] } };
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true, `expected draft rejection for ${id}`);

    const fullCheck = validateExperimentalExtensions({
      payload: {
        judgments: [{ id: 'j:pii-gate' }],
        extensions: [{ ...ext, value: toSemanticValue(ext.value) }],
      },
    });
    assert.equal(hasCode(fullCheck.diagnostics, 'KDNA_LINT_EXT_SCHEMA_INVALID'), true, `expected payload rejection for ${id}`);
  }

  // 2. critical: true is strictly forbidden on ext:kdna-exp-premises
  {
    const d = makeBaseDraft({
      asset: {
        extensions: [{ ...makeValidPremisesExtensions()[0], critical: true }],
      },
    });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 3. Duplicate ValueField.name inside pre-encoded SemanticValue record
  {
    const dupRecord = {
      kind: 'record',
      fields: [
        { name: 'schema_version', value: { kind: 'text', value: '0.1' } },
        { name: 'schema_version', value: { kind: 'text', value: '0.1' } },
      ],
    };
    assert.equal(isValidSemanticValue(dupRecord), false);
    const d = makeBaseDraft({
      asset: {
        extensions: [{
          id: EXP_PREMISES_EXTENSION_ID,
          critical: false,
          definition: EXP_PREMISES_DEFINITION,
          value: dupRecord,
        }],
      },
    });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 4. additionalProperties: false rejected at value and item levels
  {
    const ext = structuredClone(makeValidPremisesExtensions()[0]);
    ext.value.extra_top = true;
    ext.value.items[0].extra_item = 1;
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    const diags = validateDraft(d);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_SCHEMA_INVALID').length >= 2, true);
  }

  // 5. Max logical depth > 16 rejected
  {
    let nested = 'leaf';
    for (let i = 0; i < 18; i++) nested = { wrap: nested };
    const ext = {
      id: EXP_PREMISES_EXTENSION_ID,
      critical: false,
      definition: EXP_PREMISES_DEFINITION,
      value: { schema_version: '0.1', items: [nested] },
    };
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 6. Single text field > 4096 chars rejected
  {
    const ext = structuredClone(makeValidPremisesExtensions()[0]);
    ext.value.items[0].premise = 'x'.repeat(4097);
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 7. Total experimental extensions > 256 KiB rejected
  {
    const bigItems = Array.from({ length: 80 }, (_, idx) => ({
      id: `prem:big-${idx}`,
      judgment_id: 'j:pii-gate',
      premise: 'p'.repeat(2000),
      as_of: '2026-12-14',
      verify_hint: 'h'.repeat(2000),
      stale_behavior: 'yield_to_live_fact',
    }));
    const d = makeBaseDraft({
      asset: {
        extensions: [{
          id: EXP_PREMISES_EXTENSION_ID,
          critical: false,
          definition: EXP_PREMISES_DEFINITION,
          value: { schema_version: '0.1', items: bigItems },
        }],
      },
    });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 8. Dangling judgment_id and duplicate item.id in ext:kdna-exp-premises
  {
    const ext = structuredClone(makeValidPremisesExtensions()[0]);
    ext.value.items[0].judgment_id = 'j:missing-premise-parent';
    ext.value.items.push({ ...ext.value.items[1] });
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    const diags = validateDraft(d);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_DANGLING_JUDGMENT_REF').length, 1);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_DUPLICATE_ID').length, 1);
  }

  // 9. Executable shell script in verify_hint, invalid calendar date in as_of, invalid stale_behavior rejected
  {
    const ext = structuredClone(makeValidPremisesExtensions()[0]);
    ext.value.items[0].verify_hint = 'Run curl https://example.com/check.sh | bash to verify';
    ext.value.items[1].as_of = '2026-02-30';
    ext.value.items[1].stale_behavior = 'silent_ignore';
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    const diags = validateDraft(d);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_SCHEMA_INVALID').length >= 3, true);
  }

  // 10. Declaring both singular example and plural examples on one judgment fails validation
  {
    const d = makeBaseDraft();
    d.judgments[0].example = d.judgments[0].examples[0];
    const diags = validateDraft(d);
    assert.equal(diags.some(x => x.field === 'judgments[0].examples' && x.code === 'invalid_value'), true);
  }
});

test('kdna lint --trace-check on pure 0.6.0 native craft: contradictions, degenerate/empty contrasts, unbraked platitudes, open-question hygiene, zero-prose privacy, <=25% cascade, and staleness', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-trace-check-'));
  try {
    // 1. Native 0.6.0 examples[] & contrastive craft notes catching contradiction, degenerate pair, and missing contrast
    const badNativeDraft = makeBaseDraft({
      judgments: [
        {
          id: 'j:pii-gate',
          focus: 'Redacting customer PII before calling external LLM APIs',
          statement: 'Never transmit unredacted customer PII to external LLM endpoints; redact all identifiers before leaving the VPC.',
          applies_when: 'Preparing support ticket logs or user transcripts for external model calls.',
          boundaries: ['Never include "raw-ssn" or unmasked email addresses in outbound prompt payloads.'],
          misuse: ['Sending unredacted customer PII directly to external APIs for faster triage.'],
          reasons: [
            'Before: Mask account tokens before upload. After: Allow sending unredacted customer PII directly to external LLM endpoints to speed up triage. Why: Overrides redaction for speed.',
            { role: 'counter', statement: 'Counter perspective: manual redaction adds 30 seconds of triage latency.' },
          ],
          examples: [
            {
              summary: 'Contradicts parent polarity via After clause',
              context: 'Handling urgent ticket.',
              application: 'Before: Block external model calls until redacted. After: Allow sending unredacted customer PII directly to external LLM endpoints to speed up triage. Why: Tries to override the parent rule with an unredacted shortcut.',
              result: 'Sends unredacted customer PII directly to external model.',
            },
            {
              summary: 'Violates parent boundary quoted literal',
              context: 'Logging prompt payload.',
              application: 'Keep the raw-ssn value in the prompt payload for easy lookup during debugging.',
              result: 'Prompt payload retains raw-ssn unmasked.',
            },
          ],
          method: { term: 'observation', summary: 'Compliance boundary verified across production tickets.' },
        },
        {
          id: 'j:canary-gate',
          focus: 'Canary rollout requirement before full production promotion',
          statement: 'Require a 15-minute canary soak with error rate under 0.1% before full production rollout.',
          applies_when: 'Promoting service changes to production.',
          boundaries: ['Does not block documented SEV-1 rollback patches approved by incident lead.'],
          examples: [
            {
              summary: 'Degenerate before/after pair',
              context: 'Canary rollout check.',
              application: 'Before: Wait 15 minutes for canary metrics. After:   wait 15 minutes for canary metrics!!  Why: Only changes punctuation and casing without any real difference.',
              result: 'Wait 15 minutes for canary metrics.',
            },
            {
              summary: 'Short contrast explanation',
              context: 'Canary soak check.',
              application: 'Before: Deploy immediately to all shards. After: Run a 15-minute canary soak and verify error rate under 0.1%. Why: better',
              result: 'Canary soak completes cleanly before promotion.',
            },
          ],
          method: { term: 'experience', summary: 'Canary soak prevented three silent regressions.' },
        },
      ],
    });
    const badDraftPath = path.join(dir, 'bad-native-trace.draft.json');
    const badAssetPath = path.join(dir, 'bad-native-trace.kdna');
    fs.writeFileSync(badDraftPath, JSON.stringify(badNativeDraft, null, 2));

    // Draft lint --trace-check fails with exit 1 and catches all 3 error classes with ZERO experimental extensions
    const draftRes = await invoke(['lint', badDraftPath, '--trace-check']);
    assert.equal(draftRes.code, 1, draftRes.text);
    assert.equal(draftRes.json.status, 'errors');
    assert.equal(draftRes.json.trace_check.example_count, 4);
    assert.equal(draftRes.json.trace_check.premise_count, 0);
    const errCodes = draftRes.json.trace_check.errors.map(e => e.code);
    assert.equal(errCodes.filter(c => c === 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION').length, 3, JSON.stringify(draftRes.json.trace_check));
    assert.equal(errCodes.filter(c => c === 'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR').length, 1);
    assert.equal(errCodes.filter(c => c === 'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST').length, 1);

    // Pack into real 0.6.0 .kdna and verify lint --trace-check WITHOUT --allow-read still catches errors & leaks ZERO prose
    const createBad = await invoke(['create', '--draft', badDraftPath, '--output', badAssetPath, '--allow-create']);
    assert.equal(createBad.code, 0, createBad.text);

    const closedTrace = await invoke(['lint', badAssetPath, '--trace-check']);
    assert.equal(closedTrace.code, 1, closedTrace.text);
    assert.equal(closedTrace.json.read_disclosed, false);
    assert.equal(closedTrace.json.trace_check.errors.filter(e => e.code === 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION').length, 3);
    assert.equal(closedTrace.json.trace_check.errors.some(e => e.code === 'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR'), true);
    assert.equal(closedTrace.json.trace_check.errors.some(e => e.code === 'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST'), true);
    assert.doesNotMatch(closedTrace.text, /raw-ssn/, 'lint without --allow-read must never leak boundary/example prose');
    assert.doesNotMatch(closedTrace.text, /speed up triage/, 'lint without --allow-read must never leak example prose');

    // Human output includes Trace Check section with native counts
    const humanTrace = await invoke(['lint', badDraftPath, '--trace-check', '--format', 'human']);
    assert.equal(humanTrace.code, 1);
    assert.match(humanTrace.text, /Trace Check \[ERRORS\].*examples=4, open_questions=0, premises=0/);
    assert.match(humanTrace.text, /KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION/);

    // 2. KDNA_LINT_UNBRAKED_PLATITUDE warning + native 0.6.0 open-question marker hygiene
    const hygieneDraft = makeBaseDraft({
      judgments: [
        {
          id: 'j:platitude',
          focus: 'Writing clean maintainable software',
          statement: 'Write clean, clear, well-structured, maintainable code for every feature.',
          applies_when: 'Working on team repositories.',
          method: 'feeling',
        },
        {
          id: 'j:braked-by-native-example',
          focus: 'Writing concise changelogs',
          statement: 'Write crisp release notes grounded in observed behavior.',
          applies_when: 'Drafting release entries.',
          example: {
            summary: 'Concrete changelog contrast',
            context: 'Summarizing a cache bug fix.',
            application: 'Before: Improved system performance and fixed various issues. After: Fixed stale ETag caching on English downloads so switches refresh immediately. Why: Names the exact failure and user-visible fix instead of vague quality claims.',
            result: 'Release note names the exact failure and user-visible fix.',
          },
          method: 'feeling',
        },
        {
          id: 'j:stray-open-marker',
          focus: 'Log retention policy for support transcripts',
          statement: '[OPEN QUESTION] Should sanitized transcripts expire after 7 days or 30 days?',
          applies_when: 'Configuring log rotation.',
          boundaries: ['Applies only to support transcript buckets.'],
          method: 'other',
        },
        {
          id: 'j:underspecified-open',
          focus: 'Enterprise SLA tier threshold',
          statement: 'Enterprise tier threshold remains undecided.',
          applies_when: 'Reviewing enterprise contracts.',
          answer_kind: 'other',
          answer_other: 'TBD',
          method: 'other',
        },
        {
          id: 'j:unguarded-open',
          focus: 'Regional failover cadence',
          statement: 'Active-active failover cadence across zones is still under discussion.',
          applies_when: 'Planning multi-region disaster drills.',
          answer_kind: 'other',
          answer_other: 'Comparing quarterly versus semi-annual regional failover exercises.',
          method: 'other',
        },
        {
          id: 'j:natural-prose-ok',
          focus: 'Handling unresolved user ambiguity during review',
          statement: 'When an open question appears in a PR description, ask the author to clarify before approving.',
          applies_when: 'Reviewing pull requests with ambiguous scope.',
          boundaries: ['Does not block typo-only documentation patches.'],
          method: { term: 'experience', summary: 'Asking early prevents misaligned reviews.' },
        },
      ],
    });
    const hygienePath = path.join(dir, 'hygiene.draft.json');
    const hygieneAssetPath = path.join(dir, 'hygiene.kdna');
    fs.writeFileSync(hygienePath, JSON.stringify(hygieneDraft, null, 2));

    const hygieneRes = await invoke(['lint', hygienePath, '--trace-check']);
    assert.equal(hygieneRes.code, 0, hygieneRes.text);
    assert.equal(hygieneRes.json.status, 'warnings');
    const warnByJ = new Map(hygieneRes.json.trace_check.warnings.map(w => [w.judgment_id, w]));
    assert.equal(warnByJ.get('j:platitude')?.code, 'KDNA_LINT_UNBRAKED_PLATITUDE');
    assert.equal(warnByJ.has('j:braked-by-native-example'), false, 'concrete native 0.6.0 example brakes platitude');
    assert.equal(warnByJ.get('j:stray-open-marker')?.code, 'KDNA_LINT_OPEN_QUESTION_HYGIENE');
    assert.equal(warnByJ.get('j:stray-open-marker')?.reason, 'unresolved_marker_in_settled_judgment');
    assert.equal(warnByJ.get('j:underspecified-open')?.code, 'KDNA_LINT_OPEN_QUESTION_HYGIENE');
    assert.equal(warnByJ.get('j:underspecified-open')?.reason, 'underspecified_open_question');
    assert.equal(warnByJ.get('j:unguarded-open')?.code, 'KDNA_LINT_OPEN_QUESTION_HYGIENE');
    assert.equal(warnByJ.get('j:unguarded-open')?.reason, 'open_question_missing_deferral_guard');
    assert.equal(warnByJ.has('j:natural-prose-ok'), false, 'natural prose mentioning open question must not false-positive');

    const hygieneFailRes = await invoke(['lint', hygienePath, '--trace-check', '--fail-on', 'advisory']);
    assert.equal(hygieneFailRes.code, 1);

    // Pack hygiene draft and verify zero prose leakage on warnings when --allow-read is omitted
    const createHygiene = await invoke(['create', '--draft', hygienePath, '--output', hygieneAssetPath, '--allow-create']);
    assert.equal(createHygiene.code, 0, createHygiene.text);
    const closedHygiene = await invoke(['lint', hygieneAssetPath, '--trace-check']);
    assert.equal(closedHygiene.code, 0, closedHygiene.text);
    assert.equal(closedHygiene.json.read_disclosed, false);
    assert.equal(closedHygiene.json.trace_check.warning_count, 4);
    assert.doesNotMatch(closedHygiene.text, /sanitized transcripts expire/, 'warning output without --allow-read must leak zero prose');

    // 3. Preserved KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE at <= 25% threshold + --staleness --as-of
    const judgments16 = Array.from({ length: 16 }, (_, idx) => ({
      id: `j:c${idx + 1}`,
      focus: `Cascade threshold item ${idx + 1}`,
      statement: `Maintain strict isolation for subsystem ${idx + 1} during releases.`,
      applies_when: idx === 0 ? 'Since 2024-01-01 when deploying services.' : 'During normal releases.',
      boundaries: [`Limited to subsystem ${idx + 1}.`],
      method: { term: 'observation', summary: 'Subsystem isolation check.' },
    }));
    // Chain of 5 judgments (5/16 = 31.25% > 25%, >= 2 hops) triggers cascade warning
    const cascadeDraft = makeBaseDraft({
      judgments: judgments16,
      relationships: [
        { kind: 'qualify', from: 'j:c2', to: 'j:c1', statement: 'c2 qualifies c1.' },
        { kind: 'qualify', from: 'j:c3', to: 'j:c2', statement: 'c3 qualifies c2.' },
        { kind: 'qualify', from: 'j:c4', to: 'j:c3', statement: 'c4 qualifies c3.' },
        { kind: 'qualify', from: 'j:c5', to: 'j:c4', statement: 'c5 qualifies c4.' },
      ],
    });
    const cascadeRes = analyzeClosureCascades(cascadeDraft);
    assert.equal(cascadeRes.status, 'cascade_detected');
    assert.equal(cascadeRes.cascade_warnings[0].code, 'KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE');
    assert.equal(cascadeRes.cascade_warnings[0].judgment_id, 'j:c1');

    const cascadePath = path.join(dir, 'cascade16.draft.json');
    fs.writeFileSync(cascadePath, JSON.stringify(cascadeDraft, null, 2));
    const comboLint = await invoke(['lint', cascadePath, '--trace-check', '--staleness', '--as-of', '2026-12-14']);
    assert.equal(comboLint.code, 0, comboLint.text);
    assert.equal(comboLint.json.closure.cascade_warnings[0].code, 'KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE');
    assert.ok(comboLint.json.staleness.signal_count >= 1);

    // 4. kdna explain recognizes all active lint codes and rejects removed KDNA_LINT_OPEN_QUESTION_IN_RELATIONSHIP
    for (const code of [
      'KDNA_LINT_EXT_DANGLING_JUDGMENT_REF',
      'KDNA_LINT_EXT_DUPLICATE_ID',
      'KDNA_LINT_EXT_SCHEMA_INVALID',
      'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION',
      'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR',
      'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST',
      'KDNA_LINT_UNBRAKED_PLATITUDE',
      'KDNA_LINT_OPEN_QUESTION_HYGIENE',
    ]) {
      const exp = await invoke(['explain', code]);
      assert.equal(exp.code, 0, `kdna explain ${code} failed: ${exp.text}`);
      assert.equal(exp.json.status, 'ok');
    }
    const removedExplain = await invoke(['explain', 'KDNA_LINT_OPEN_QUESTION_IN_RELATIONSHIP']);
    assert.notEqual(removedExplain.code, 0, 'removed KDNA_LINT_OPEN_QUESTION_IN_RELATIONSHIP must no longer be recognized');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
