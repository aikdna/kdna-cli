'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Readable, Writable } = require('node:stream');

const { run } = require('../src/public-cli.js');
const {
  EXP_EXEMPLAR_PAIRS_EXTENSION_ID,
  EXP_EXEMPLAR_PAIRS_DEFINITION,
  EXP_OPEN_QUESTIONS_EXTENSION_ID,
  EXP_OPEN_QUESTIONS_DEFINITION,
  EXP_PREMISES_EXTENSION_ID,
  EXP_PREMISES_DEFINITION,
  isValidSemanticValue,
  toSemanticValue,
  fromSemanticValue,
  compileDraft,
  validateDraft,
  validateExperimentalExtensions,
} = require('../src/draft.js');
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
      id: 'exp-carrier-test',
      asset_uid: 'uid:exp-carrier-test',
      title: 'Experimental Carrier Validation Suite',
      summary: 'Verifies top-level non-critical experimental carriers and static trace checks.',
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
        method: { term: 'observation', summary: 'Compliance boundary verified across production tickets.' },
      },
      {
        id: 'j:canary-gate',
        focus: 'Canary rollout requirement before full production promotion',
        statement: 'Require a 15-minute canary soak with error rate under 0.1% before full production rollout.',
        applies_when: 'Promoting service changes to production.',
        boundaries: ['Does not block documented SEV-1 rollback patches approved by incident lead.'],
        method: { term: 'experience', summary: 'Canary soak prevented three silent regressions.' },
      },
    ],
    ...(overrides.relationships ? { relationships: overrides.relationships } : {}),
  };
}

function makeValidExperimentalExtensions() {
  return [
    {
      id: EXP_EXEMPLAR_PAIRS_EXTENSION_ID,
      critical: false,
      definition: EXP_EXEMPLAR_PAIRS_DEFINITION,
      value: {
        schema_version: '0.1',
        items: [
          {
            id: 'ep:pii-1',
            judgment_id: 'j:pii-gate',
            kind: 'observed',
            context: 'Triaging a billing error ticket containing user email and account number.',
            rejected_before: 'Forward the full raw ticket including customer email alice@example.com to the external model.',
            accepted_after: 'Replace customer email and account number with deterministic tokens before calling the external model.',
            contrast_note: 'Replaces raw personal identifiers with opaque placeholders while preserving the stack trace needed for diagnosis.',
            artifact_anchor: {
              media_type: 'text/x-diff',
              digest: 'sha256:' + 'a'.repeat(64),
              locator_note: 'PR #42 diff hunk lines 18-34 (redacted sanitizer example)',
            },
          },
        ],
      },
    },
    {
      id: EXP_OPEN_QUESTIONS_EXTENSION_ID,
      critical: false,
      definition: EXP_OPEN_QUESTIONS_DEFINITION,
      value: {
        schema_version: '0.1',
        items: [
          {
            id: 'oq:shadow-traffic',
            question: 'Should read-only analytics workers require the full 15-minute canary window?',
            state: 'open',
            scope_note: 'Applies only to stateless batch analytics consumers.',
            related_judgment_ids: ['j:canary-gate'],
            basis: {
              kind: 'open',
              context_note: 'Awaiting Q1 latency measurements from the analytics team.',
              source_refs: ['src:analytics-rfc'],
            },
            recorded_at: '2026-12-14T00:00:00Z',
          },
          {
            id: 'oq:auto-waive',
            question: 'Should we allow an automated bot to waive canary freezes overnight?',
            state: 'declined',
            basis: {
              kind: 'declined',
              declined_by: {
                principal_kind: 'declared_author',
                principal_id: 'actor:author',
              },
              declined_at: '2026-12-14T00:00:00Z',
              decline_note: 'Human incident lead must remain the sole authority for freeze waivers.',
            },
            recorded_at: '2026-12-14T00:00:00Z',
          },
          {
            id: 'oq:retention-days',
            question: 'Should sanitized prompt logs be retained for 7 days or 30 days?',
            state: 'conflicted',
            related_judgment_ids: ['j:pii-gate'],
            basis: {
              kind: 'conflicted',
              conflicting_source_refs: ['src:security-policy-2026', 'src:debugging-handbook-2026'],
              conflict_summary: 'Security favors 7-day rotation while reliability engineers request 30-day trend windows.',
            },
            recorded_at: '2026-12-14T00:00:00Z',
          },
        ],
      },
    },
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

test('pure-JS lint-core sandbox: runTraceCheck and validateExperimentalExtensions execute with zero node:* builtins', () => {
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
  const draft = makeBaseDraft({ asset: { extensions: makeValidExperimentalExtensions() } });
  const trace = lintMod.runTraceCheck(draft);
  assert.equal(trace.status, 'clean');
  assert.equal(trace.error_count, 0);
  assert.equal(trace.warning_count, 0);
  assert.equal(trace.exemplar_pair_count, 1);
  assert.equal(trace.open_question_count, 3);
  assert.equal(trace.premise_count, 2);
});

test('Micro-Contract 1 lossless roundtrip: kdna.draft/1 <-> SemanticValue <-> .kdna container <-> export-draft', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-exp-roundtrip-'));
  try {
    const draft = makeBaseDraft({ asset: { extensions: makeValidExperimentalExtensions() } });
    const draftPath = path.join(dir, 'exp.draft.json');
    const assetPath = path.join(dir, 'exp.kdna');
    const exportedPath = path.join(dir, 'exported.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    // Verify compiled payload has critical: false ONLY and valid SemanticValue roundtrip
    const compiled = compileDraft(draft);
    assert.equal(compiled.payload.extensions.length, 3);
    for (const ext of compiled.payload.extensions) {
      assert.equal(ext.critical, false);
      assert.equal(isValidSemanticValue(ext.value), true);
      const original = draft.asset.extensions.find(e => e.id === ext.id);
      assert.deepEqual(fromSemanticValue(ext.value), original.value);
    }

    // Create real 0.6.0 .kdna container and verify validate + lint --trace-check + export-draft
    const createRes = await invoke(['create', '--draft', draftPath, '--output', assetPath, '--allow-create']);
    assert.equal(createRes.code, 0, createRes.text);

    const valRes = await invoke(['validate', assetPath]);
    assert.equal(valRes.code, 0, valRes.text);

    const lintDraft = await invoke(['lint', draftPath, '--trace-check']);
    assert.equal(lintDraft.code, 0, lintDraft.text);
    assert.equal(lintDraft.json.status, 'clean');
    assert.equal(lintDraft.json.trace_check.status, 'clean');
    assert.equal(lintDraft.json.trace_check.exemplar_pair_count, 1);
    assert.equal(lintDraft.json.trace_check.open_question_count, 3);
    assert.equal(lintDraft.json.trace_check.premise_count, 2);

    const lintContainer = await invoke(['lint', assetPath, '--trace-check', '--allow-read']);
    assert.equal(lintContainer.code, 0, lintContainer.text);
    assert.equal(lintContainer.json.status, 'clean');
    assert.equal(lintContainer.json.trace_check.status, 'clean');
    assert.equal(lintContainer.json.trace_check.exemplar_pair_count, 1);
    assert.equal(lintContainer.json.trace_check.open_question_count, 3);
    assert.equal(lintContainer.json.trace_check.premise_count, 2);

    // Export back to draft without --allow-lossy (must be 100% lossless!)
    const expRes = await invoke(['export-draft', assetPath, '--output', exportedPath, '--allow-read']);
    assert.equal(expRes.code, 0, expRes.text);
    assert.equal(expRes.json.lossy, false);

    const exportedDraft = JSON.parse(fs.readFileSync(exportedPath, 'utf8'));
    assert.deepEqual(exportedDraft.asset.extensions, draft.asset.extensions);

    // Re-validate exported draft
    const reval = await invoke(['validate-input', exportedPath]);
    assert.equal(reval.code, 0, reval.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Micro-Contract 1 fail-closed validation: critical:true, additionalProperties, depth>16, text>4096, >256KiB, duplicate ValueField, foreign keys, duplicates, and open_questions relationship isolation', () => {
  const hasCode = (diags, code) => diags.some(d => d.code === code);

  // 1. critical: true is strictly forbidden
  {
    const d = makeBaseDraft({
      asset: {
        extensions: [{ ...makeValidExperimentalExtensions()[0], critical: true }],
      },
    });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 2. Duplicate ValueField.name inside pre-encoded SemanticValue record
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
          id: EXP_EXEMPLAR_PAIRS_EXTENSION_ID,
          critical: false,
          definition: EXP_EXEMPLAR_PAIRS_DEFINITION,
          value: dupRecord,
        }],
      },
    });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 3. additionalProperties: false rejected at value, item, anchor, and basis levels
  {
    const ext = structuredClone(makeValidExperimentalExtensions()[0]);
    ext.value.extra_top = true;
    ext.value.items[0].extra_item = 1;
    ext.value.items[0].artifact_anchor.extra_anchor = 'x';
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    const diags = validateDraft(d);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_SCHEMA_INVALID').length >= 3, true);
  }

  // 4. Max logical depth > 16 rejected
  {
    let nested = 'leaf';
    for (let i = 0; i < 18; i++) nested = { wrap: nested };
    const ext = {
      id: EXP_EXEMPLAR_PAIRS_EXTENSION_ID,
      critical: false,
      definition: EXP_EXEMPLAR_PAIRS_DEFINITION,
      value: { schema_version: '0.1', items: [nested] },
    };
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 5. Single text field > 4096 chars rejected
  {
    const ext = structuredClone(makeValidExperimentalExtensions()[0]);
    ext.value.items[0].context = 'x'.repeat(4097);
    const d = makeBaseDraft({ asset: { extensions: [ext] } });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 6. Total experimental extensions > 256 KiB rejected
  {
    const bigItems = Array.from({ length: 80 }, (_, idx) => ({
      id: `ep:big-${idx}`,
      judgment_id: 'j:pii-gate',
      kind: 'illustrative',
      context: 'c'.repeat(1200),
      rejected_before: 'b'.repeat(1200),
      accepted_after: 'a'.repeat(1200),
      contrast_note: 'n'.repeat(1200),
    }));
    const d = makeBaseDraft({
      asset: {
        extensions: [{
          id: EXP_EXEMPLAR_PAIRS_EXTENSION_ID,
          critical: false,
          definition: EXP_EXEMPLAR_PAIRS_DEFINITION,
          value: { schema_version: '0.1', items: bigItems },
        }],
      },
    });
    assert.equal(hasCode(validateDraft(d), 'KDNA_LINT_EXT_SCHEMA_INVALID'), true);
  }

  // 7. Dangling judgment_id in exemplar_pairs, premises, and open_questions.related_judgment_ids
  {
    const exts = makeValidExperimentalExtensions();
    exts[0].value.items[0].judgment_id = 'j:does-not-exist';
    exts[1].value.items[0].related_judgment_ids = ['j:ghost'];
    exts[2].value.items[0].judgment_id = 'j:missing-premise-parent';
    const d = makeBaseDraft({ asset: { extensions: exts } });
    const diags = validateDraft(d);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_DANGLING_JUDGMENT_REF').length, 3);
  }

  // 8. Duplicate item.id within carrier AND open_questions[].id colliding with payload.judgments[].id
  {
    const exts = makeValidExperimentalExtensions();
    exts[0].value.items.push({ ...exts[0].value.items[0] });
    exts[1].value.items[0].id = 'j:pii-gate'; // collides with judgment id!
    const d = makeBaseDraft({ asset: { extensions: exts } });
    const diags = validateDraft(d);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_DUPLICATE_ID').length, 2);
  }

  // 9. open_questions forbidden state ("not_applicable"), mismatched basis.kind, agent declined_by, <2 conflicting refs
  {
    const oqExt = structuredClone(makeValidExperimentalExtensions()[1]);
    oqExt.value.items = [
      { ...oqExt.value.items[0], id: 'oq:bad-state', state: 'not_applicable' },
      { ...oqExt.value.items[0], id: 'oq:mismatch-basis', state: 'open', basis: { kind: 'declined', declined_by: 'actor:author', declined_at: '2026-12-14T00:00:00Z' } },
      { ...oqExt.value.items[1], id: 'oq:agent-decline', basis: { kind: 'declined', declined_by: { principal_kind: 'agent', principal_id: 'actor:bot' }, declined_at: '2026-12-14T00:00:00Z' } },
      { ...oqExt.value.items[2], id: 'oq:one-ref', basis: { kind: 'conflicted', conflicting_source_refs: ['src:only-one'], conflict_summary: 'Needs two refs.' } },
    ];
    const d = makeBaseDraft({ asset: { extensions: [oqExt] } });
    const diags = validateDraft(d);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_SCHEMA_INVALID').length >= 4, true);
  }

  // 10. open_questions id referenced in relationships -> KDNA_LINT_OPEN_QUESTION_IN_RELATIONSHIP (draft & full payload)
  {
    const d = makeBaseDraft({
      asset: { extensions: [makeValidExperimentalExtensions()[1]] },
      relationships: [
        { kind: 'conflict', from: 'oq:shadow-traffic', to: 'j:canary-gate', statement: 'Forbidden open question in relationship.' },
      ],
    });
    const diags = validateDraft(d);
    assert.equal(hasCode(diags, 'KDNA_LINT_OPEN_QUESTION_IN_RELATIONSHIP'), true);
    assert.equal(diags.some(x => x.code === 'unknown_reference'), false);

    // Also test full payload participant representation
    const fullCheck = validateExperimentalExtensions({
      payload: {
        judgments: [{ id: 'j:canary-gate' }],
        extensions: [{
          id: EXP_OPEN_QUESTIONS_EXTENSION_ID,
          critical: false,
          definition: EXP_OPEN_QUESTIONS_DEFINITION,
          value: toSemanticValue(makeValidExperimentalExtensions()[1].value),
        }],
        relationships: [{
          id: 'rel:1',
          kind: { term: 'conflict' },
          participants: [
            { role: { term: 'side_a' }, judgment_ref: 'oq:shadow-traffic' },
            { role: { term: 'side_b' }, judgment_ref: 'j:canary-gate' },
          ],
        }],
      },
    });
    assert.equal(hasCode(fullCheck.diagnostics, 'KDNA_LINT_OPEN_QUESTION_IN_RELATIONSHIP'), true);
  }

  // 11. Executable shell script in premises.verify_hint and embedded video/data URI in artifact_anchor rejected
  {
    const exts = makeValidExperimentalExtensions();
    exts[0].value.items[0].artifact_anchor.media_type = 'video/mp4';
    exts[0].value.items[0].artifact_anchor.locator_note = 'data:application/octet-stream;base64,AAAA';
    exts[2].value.items[0].verify_hint = 'Run curl https://example.com/check.sh | bash to verify';
    exts[2].value.items[1].as_of = '2026-02-30';
    const d = makeBaseDraft({ asset: { extensions: exts } });
    const diags = validateDraft(d);
    assert.equal(diags.filter(x => x.code === 'KDNA_LINT_EXT_SCHEMA_INVALID').length >= 4, true);
  }
});

test('kdna lint --trace-check catches contradiction, degenerate pair, missing contrast, unbraked platitude, <=25% cascade, and preserves zero-prose privacy on .kdna', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-trace-check-'));
  try {
    // 1. Prose contradiction (statement polarity + boundary literal + descriptive misuse anti-pattern)
    const badContradictionDraft = makeBaseDraft({
      asset: {
        extensions: [{
          id: EXP_EXEMPLAR_PAIRS_EXTENSION_ID,
          critical: false,
          definition: EXP_EXEMPLAR_PAIRS_DEFINITION,
          value: {
            schema_version: '0.1',
            items: [
              {
                id: 'ep:contra-statement',
                judgment_id: 'j:pii-gate',
                kind: 'illustrative',
                context: 'Handling urgent ticket.',
                rejected_before: 'Block external model calls until redacted.',
                accepted_after: 'Allow sending unredacted customer PII directly to external LLM endpoints to speed up triage.',
                contrast_note: 'Tries to override the parent rule with an unredacted shortcut.',
              },
              {
                id: 'ep:contra-boundary-lit',
                judgment_id: 'j:pii-gate',
                kind: 'illustrative',
                context: 'Logging prompt payload.',
                rejected_before: 'Strip raw-ssn before logging.',
                accepted_after: 'Keep the raw-ssn value in the prompt payload for easy lookup.',
                contrast_note: 'Directly includes a literal forbidden by the parent boundary.',
              },
              {
                id: 'ep:degenerate',
                judgment_id: 'j:canary-gate',
                kind: 'illustrative',
                context: 'Canary rollout check.',
                rejected_before: 'Wait 15 minutes for canary metrics.',
                accepted_after: '  wait 15 minutes for canary metrics!! ',
                contrast_note: 'Only changes punctuation and casing without any real difference.',
              },
              {
                id: 'ep:short-contrast',
                judgment_id: 'j:canary-gate',
                kind: 'illustrative',
                context: 'Canary soak check.',
                rejected_before: 'Deploy immediately to all shards.',
                accepted_after: 'Run a 15-minute canary soak and verify error rate under 0.1%.',
                contrast_note: 'better',
              },
            ],
          },
        }],
      },
    });
    const badDraftPath = path.join(dir, 'bad-trace.draft.json');
    const badAssetPath = path.join(dir, 'bad-trace.kdna');
    fs.writeFileSync(badDraftPath, JSON.stringify(badContradictionDraft, null, 2));

    // Draft lint --trace-check fails with exit 1 and reports all 3 error codes
    const draftRes = await invoke(['lint', badDraftPath, '--trace-check']);
    assert.equal(draftRes.code, 1, draftRes.text);
    assert.equal(draftRes.json.status, 'errors');
    const errCodes = draftRes.json.trace_check.errors.map(e => e.code);
    assert.equal(errCodes.filter(c => c === 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION').length, 2, JSON.stringify(draftRes.json.trace_check));
    assert.equal(errCodes.filter(c => c === 'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR').length, 1);
    assert.equal(errCodes.filter(c => c === 'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST').length, 1);

    // Pack into .kdna and verify lint --trace-check WITHOUT --allow-read still catches errors & leaks ZERO prose
    const createBad = await invoke(['create', '--draft', badDraftPath, '--output', badAssetPath, '--allow-create']);
    assert.equal(createBad.code, 0, createBad.text);

    const closedTrace = await invoke(['lint', badAssetPath, '--trace-check']);
    assert.equal(closedTrace.code, 1, closedTrace.text);
    assert.equal(closedTrace.json.read_disclosed, false);
    assert.equal(closedTrace.json.trace_check.errors.some(e => e.code === 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION'), true);
    assert.equal(closedTrace.json.trace_check.errors.some(e => e.code === 'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR'), true);
    assert.equal(closedTrace.json.trace_check.errors.some(e => e.code === 'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST'), true);
    assert.doesNotMatch(closedTrace.text, /raw-ssn/, 'lint without --allow-read must never leak boundary/exemplar prose');
    assert.doesNotMatch(closedTrace.text, /speed up triage/, 'lint without --allow-read must never leak exemplar prose');

    // Human output includes Trace Check section
    const humanTrace = await invoke(['lint', badDraftPath, '--trace-check', '--format', 'human']);
    assert.equal(humanTrace.code, 1);
    assert.match(humanTrace.text, /Trace Check \[ERRORS\]/);
    assert.match(humanTrace.text, /KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION/);

    // 2. KDNA_LINT_UNBRAKED_PLATITUDE warning (positive guidance lacking boundaries, exceptions, misuse, exemplar_pairs)
    const platitudeDraft = makeBaseDraft({
      judgments: [
        {
          id: 'j:platitude',
          focus: 'Writing clean maintainable software',
          statement: 'Write clean, clear, well-structured, maintainable code for every feature.',
          applies_when: 'Working on team repositories.',
          method: 'feeling',
        },
        {
          id: 'j:braked-by-exemplar',
          focus: 'Writing concise changelogs',
          statement: 'Write crisp release notes grounded in observed behavior.',
          applies_when: 'Drafting release entries.',
          method: 'feeling',
        },
      ],
      asset: {
        extensions: [{
          id: EXP_EXEMPLAR_PAIRS_EXTENSION_ID,
          critical: false,
          definition: EXP_EXEMPLAR_PAIRS_DEFINITION,
          value: {
            schema_version: '0.1',
            items: [{
              id: 'ep:changelog-1',
              judgment_id: 'j:braked-by-exemplar',
              kind: 'illustrative',
              context: 'Summarizing a cache bug fix.',
              rejected_before: 'Improved system performance and fixed various issues.',
              accepted_after: 'Fixed stale ETag caching on English Whitepaper downloads so switches refresh immediately.',
              contrast_note: 'Names the exact failure and user-visible fix instead of vague quality claims.',
            }],
          },
        }],
      },
    });
    const platPath = path.join(dir, 'platitude.draft.json');
    fs.writeFileSync(platPath, JSON.stringify(platitudeDraft, null, 2));

    const platRes = await invoke(['lint', platPath, '--trace-check']);
    assert.equal(platRes.code, 0, platRes.text);
    assert.equal(platRes.json.status, 'warnings');
    assert.equal(platRes.json.trace_check.warning_count, 1);
    assert.equal(platRes.json.trace_check.warnings[0].code, 'KDNA_LINT_UNBRAKED_PLATITUDE');
    assert.equal(platRes.json.trace_check.warnings[0].judgment_id, 'j:platitude');

    const platFailRes = await invoke(['lint', platPath, '--trace-check', '--fail-on', 'advisory']);
    assert.equal(platFailRes.code, 1);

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

    // 4. kdna explain recognizes all 8 new error codes
    for (const code of [
      'KDNA_LINT_EXT_DANGLING_JUDGMENT_REF',
      'KDNA_LINT_EXT_DUPLICATE_ID',
      'KDNA_LINT_EXT_SCHEMA_INVALID',
      'KDNA_LINT_OPEN_QUESTION_IN_RELATIONSHIP',
      'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION',
      'KDNA_LINT_EXEMPLAR_DEGENERATE_PAIR',
      'KDNA_LINT_EXEMPLAR_MISSING_CONTRAST',
      'KDNA_LINT_UNBRAKED_PLATITUDE',
    ]) {
      const exp = await invoke(['explain', code]);
      assert.equal(exp.code, 0, `kdna explain ${code} failed: ${exp.text}`);
      assert.equal(exp.json.status, 'ok');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
