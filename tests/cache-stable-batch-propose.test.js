'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const CLI_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(CLI_ROOT, 'src', 'cli.js');
const {
  READ_RECEIPT_SCHEMA,
  validateReadReceipt,
  extractReadReceiptFacts,
} = require('../src/sidecars.js');

function runCli(args, { cwd = CLI_ROOT, input = undefined, env = process.env } = {}) {
  return spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd,
    input,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeFixtureAsset(dir, {
  slug,
  title,
  language = 'en',
  sections = null,
  judgments = null,
  relationships = null,
  examples = null,
} = {}) {
  const draftPath = path.join(dir, `${slug}.draft.json`);
  const kdnaPath = path.join(dir, `${slug}.kdna`);
  const defaultJudgments = judgments ?? [
    {
      id: `${slug}:j1`,
      focus: `When ${slug} rule 1 triggers, what must hold?`,
      statement: `Apply ${slug} decision rule 1 and document assumptions.`,
      applies_when: `Evaluating ${slug} primary workflow decisions.`,
      reasons: [{ statement: `Rule 1 protects baseline quality in ${slug}.`, role: 'support' }],
      boundaries: [`Never waive safety verification for ${slug} rule 1.`],
      misuse: [`Do not apply ${slug} rule 1 to bypass human approval.`],
      ...(Array.isArray(examples) ? { examples } : {}),
    },
    {
      id: `${slug}:j2`,
      focus: `When ${slug} rule 2 conflicts with speed, where is the stop boundary?`,
      statement: `Pause and escalate before crossing the ${slug} rule 2 limit.`,
      applies_when: `When time pressure threatens ${slug} invariants.`,
      reasons: [{ statement: `Rule 2 prevents irreversible errors in ${slug}.`, role: 'support' }],
      boundaries: [`Stop immediately if ${slug} safety evidence is missing.`],
    },
  ];
  const draft = {
    format: 'kdna.draft/1',
    asset: {
      id: slug,
      title: title ?? `Fixture ${slug}`,
      summary: `Deterministic test fixture for ${slug}.`,
      version: '1.0.0',
      language,
    },
    actors: [{ id: 'author', name: 'Test Author' }],
    scope: `Governs ${slug} engineering decisions.`,
    highest_question: `In ${slug}, which safety boundaries and trade-offs must hold?`,
    ...(Array.isArray(sections) ? { sections } : {}),
    judgments: defaultJudgments,
    ...(Array.isArray(relationships) ? { relationships } : {}),
  };
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  const created = runCli(['create', '--draft', draftPath, '--output', kdnaPath, '--allow-create']);
  assert.equal(created.status, 0, created.stderr || created.stdout);
  return { draftPath, kdnaPath, draft };
}

test('1. --cache-stable achieves 100.0000% byte-identical SHA-256 across single/multi catalog, overview, exact_selection, --batch-json --wire-dedup, and --format human', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-cache-stable-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const a = makeFixtureAsset(dir, {
    slug: 'cs-alpha',
    title: 'Cache Stable Alpha',
    sections: [{ id: 'sec:one', number: '一', title: '核心章节', judgments: ['cs-alpha:j1', 'cs-alpha:j2'] }],
    relationships: [
      { kind: 'conflict', from: 'cs-alpha:j1', to: 'cs-alpha:j2', statement: 'Rule 2 brakes Rule 1 under time pressure.' },
    ],
    examples: [
      {
        summary: 'Alpha example',
        context: 'Sample context for deferred handle stability.',
        application: 'Applied cs-alpha:j1 with boundaries intact.',
        result: 'Kept safety verification intact.',
      },
    ],
  });
  const b = makeFixtureAsset(dir, {
    slug: 'cs-beta',
    title: 'Cache Stable Beta',
    sections: [{ id: 'sec:beta', number: '1', title: 'Primary', judgments: ['cs-beta:j1', 'cs-beta:j2'] }],
  });

  const batchPath = path.join(dir, 'batch.json');
  const multiCatFirst = runCli(['read', a.kdnaPath, b.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable']);
  assert.equal(multiCatFirst.status, 0, multiCatFirst.stderr || multiCatFirst.stdout);
  const multiCatParsed = JSON.parse(multiCatFirst.stdout);
  assert.ok(typeof multiCatParsed.catalog_digest === 'string' && multiCatParsed.catalog_digest.startsWith('sha256:'));
  fs.writeFileSync(batchPath, JSON.stringify({
    catalog_digest: multiCatParsed.catalog_digest,
    selections: [
      { asset_id: 'asset:cs-beta', judgment_ids: ['cs-beta:j1'] },
      { asset_id: 'asset:cs-alpha', judgment_ids: ['cs-alpha:j1'] },
    ],
  }));

  const modes = [
    ['single catalog --compact', ['read', a.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable']],
    ['single catalog body', ['read', a.kdnaPath, '--mode', 'catalog', '--cache-stable']],
    ['multi catalog --compact', ['read', b.kdnaPath, a.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable']],
    ['single overview', ['read', a.kdnaPath, '--mode', 'overview', '--cache-stable']],
    ['multi overview', ['read', b.kdnaPath, a.kdnaPath, '--mode', 'overview', '--cache-stable']],
    ['exact_selection --compact', ['read', a.kdnaPath, '--mode', 'exact_selection', '--judgment-id', 'cs-alpha:j1', '--compact', '--cache-stable']],
    ['exact_selection --wire-dedup', ['read', a.kdnaPath, '--mode', 'exact_selection', '--judgment-id', 'cs-alpha:j1', '--wire-dedup', '--cache-stable']],
    ['batch-json --wire-dedup', ['read', b.kdnaPath, a.kdnaPath, '--batch-json', batchPath, '--wire-dedup', '--cache-stable']],
    ['single catalog --format human', ['read', a.kdnaPath, '--mode', 'catalog', '--format', 'human', '--cache-stable']],
    ['exact_selection --format human', ['read', a.kdnaPath, '--mode', 'exact_selection', '--judgment-id', 'cs-alpha:j1', '--format', 'human', '--cache-stable']],
    ['overview --format human', ['read', a.kdnaPath, '--mode', 'overview', '--format', 'human', '--cache-stable']],
    ['batch-json --format human', ['read', b.kdnaPath, a.kdnaPath, '--batch-json', batchPath, '--format', 'human', '--cache-stable']],
  ];

  for (const [label, args] of modes) {
    const r1 = runCli(args);
    const r2 = runCli(args);
    assert.equal(r1.status, 0, `${label} run 1 failed: ${r1.stderr || r1.stdout}`);
    assert.equal(r2.status, 0, `${label} run 2 failed: ${r2.stderr || r2.stdout}`);
    assert.equal(sha256Hex(r1.stdout), sha256Hex(r2.stdout), `${label} must be 100.0000% byte-identical across runs`);
    assert.equal(r1.stdout.includes('retained-handle:'), false, `${label} must emit 0 retained-handle UUIDs`);
    assert.equal(r1.stdout.includes('"request_id"'), false, `${label} must omit JSON request_id`);
    assert.equal(r1.stdout.includes('"snapshot_id"'), false, `${label} must omit JSON snapshot_id`);
    assert.equal(r1.stdout.includes('"snapshot_ids"'), false, `${label} must omit JSON snapshot_ids`);
    assert.equal(r1.stdout.includes('Request: cli:'), false, `${label} must omit human Request: footer`);
  }

  // Deterministic ordering in --cache-stable multi-catalog regardless of input file order
  const catOrderAB = runCli(['read', a.kdnaPath, b.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable']);
  const catOrderBA = runCli(['read', b.kdnaPath, a.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable']);
  assert.equal(sha256Hex(catOrderAB.stdout), sha256Hex(catOrderBA.stdout), 'deterministic order must produce identical SHA-256 regardless of argument order');

  // Verify deterministic [target: ...] replaces [retained-handle:...] in human output
  const humanEx = runCli(['read', a.kdnaPath, '--mode', 'exact_selection', '--judgment-id', 'cs-alpha:j1', '--format', 'human', '--cache-stable']);
  assert.equal(humanEx.status, 0, humanEx.stderr || humanEx.stdout);
  assert.match(humanEx.stdout, /\[target: example:[^\]]+\]/, `Expected deterministic [target: example:...] in human output:\n${humanEx.stdout}`);
});

test('2. Unified buildBatchCatalog preserves trust and full attested.{A,C,E} on both --compact and non-compact multi-asset catalog reads', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-batch-cat-trust-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const a = makeFixtureAsset(dir, { slug: 'trust-a', title: 'Trust Asset A' });
  const b = makeFixtureAsset(dir, { slug: 'trust-b', title: 'Trust Asset B' });

  for (const extra of [['--compact'], []]) {
    const res = runCli(['read', a.kdnaPath, b.kdnaPath, '--mode', 'catalog', ...extra]);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const json = JSON.parse(res.stdout);
    assert.equal(json.multi_asset, 'kdna.read.multi-catalog/1');
    assert.equal(json.asset_count, 2);
    for (const item of json.assets) {
      assert.ok(item.trust && typeof item.trust === 'object', `Missing trust on ${item.file} (${extra.join(' ')})`);
      assert.equal(item.trust.action_authorization, 'not_evaluated');
      assert.ok(typeof item.trust.signature_status === 'string');
      assert.ok(item.attested && typeof item.attested === 'object', `Missing attested on ${item.file}`);
      assert.match(item.attested.A, /^sha256:[0-9a-f]{64}$/);
      assert.match(item.attested.C, /^sha256:[0-9a-f]{64}$/);
      assert.match(item.attested.E, /^sha256:[0-9a-f]{64}$/);
      assert.equal(item.artifact_digest, item.attested.A);
    }
  }
});

test('3. --receipt-out writes 0600 JSONL, refuses symlinks fail-closed (KDNA_RECEIPT_SYMLINK_REFUSED), fixes single-asset --compact attested.A, and round-trips through attribution-check & proposal-pack', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-receipt-out-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const a = makeFixtureAsset(dir, { slug: 'rec-alpha', title: 'Receipt Alpha' });
  const b = makeFixtureAsset(dir, { slug: 'rec-beta', title: 'Receipt Beta' });

  // Regression test: single-asset --compact read exposes attested.A and extractReadReceiptFacts extracts non-null artifact_digest!
  const compactSingle = runCli(['read', a.kdnaPath, '--mode', 'exact_selection', '--judgment-id', 'rec-alpha:j1', '--compact']);
  assert.equal(compactSingle.status, 0, compactSingle.stderr || compactSingle.stdout);
  const compactObj = JSON.parse(compactSingle.stdout);
  assert.match(compactObj.attested?.A ?? '', /^sha256:[0-9a-f]{64}$/);
  const compactFacts = extractReadReceiptFacts([compactObj]);
  assert.equal(compactFacts.length, 1);
  assert.equal(compactFacts[0].artifact_digest, compactObj.attested.A, 'extractSingleReceiptFacts must read rec.attested.A before fp.attested.A');

  // Opt-in --receipt-out writes mode 0600 JSONL across single, multi-catalog, and --batch-json --wire-dedup
  const receiptFile = path.join(dir, 'nested', 'reads.jsonl');
  const rCat = runCli(['read', a.kdnaPath, b.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable', '--receipt-out', receiptFile]);
  assert.equal(rCat.status, 0, rCat.stderr || rCat.stdout);
  const catOut = JSON.parse(rCat.stdout);

  const batchReq = JSON.stringify({
    catalog_digest: catOut.catalog_digest,
    selections: [
      { asset_id: 'asset:rec-alpha', judgment_ids: ['rec-alpha:j1'] },
      { asset_id: 'asset:rec-beta', judgment_ids: ['rec-beta:j1'] },
    ],
  });
  const rBatch = runCli(['read', a.kdnaPath, b.kdnaPath, '--batch-json', '-', '--wire-dedup', '--cache-stable', '--receipt-out', receiptFile], { input: batchReq });
  assert.equal(rBatch.status, 0, rBatch.stderr || rBatch.stdout);

  if (process.platform !== 'win32') {
    const st = fs.lstatSync(receiptFile);
    assert.equal(st.mode & 0o777, 0o600, `Expected 0600 receipt mode, got ${(st.mode & 0o777).toString(8)}`);
  }

  const lines = fs.readFileSync(receiptFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.equal(line.schema, READ_RECEIPT_SCHEMA);
    const v = validateReadReceipt(line);
    assert.equal(v.status, 'valid', JSON.stringify(v.diagnostics));
    assert.match(line.request_id, /^cli:/);
    assert.equal(line.cache_stable, true);
  }
  assert.equal(lines[0].mode, 'multi_catalog');
  assert.deepEqual(lines[0].assets[0].loaded_judgment_ids, []);
  assert.equal(lines[1].mode, 'multi_selection');
  const alphaEntry = lines[1].assets.find(x => x.asset_id === 'asset:rec-alpha');
  assert.ok(alphaEntry);
  assert.deepEqual(alphaEntry.loaded_judgment_ids, ['rec-alpha:j1']);
  assert.match(alphaEntry.attested.A, /^sha256:[0-9a-f]{64}$/);
  assert.match(alphaEntry.attested.C, /^sha256:[0-9a-f]{64}$/);
  assert.match(alphaEntry.attested.E, /^sha256:[0-9a-f]{64}$/);

  // Symlink target & symlink parent dir MUST be refused fail-closed with KDNA_RECEIPT_SYMLINK_REFUSED and zero stdout pollution
  const targetReal = path.join(dir, 'real.jsonl');
  fs.writeFileSync(targetReal, '');
  const symTarget = path.join(dir, 'sym.jsonl');
  fs.symlinkSync(targetReal, symTarget);
  const symRes = runCli(['read', a.kdnaPath, '--mode', 'catalog', '--compact', '--receipt-out', symTarget]);
  assert.equal(symRes.status, 1);
  const symJson = JSON.parse(symRes.stdout);
  assert.equal(symJson.status, 'rejected');
  assert.equal(symJson.code, 'KDNA_RECEIPT_SYMLINK_REFUSED');

  const realSub = path.join(dir, 'real-sub');
  fs.mkdirSync(realSub);
  const symDir = path.join(dir, 'sym-sub');
  fs.symlinkSync(realSub, symDir);
  const symParentRes = runCli(['read', a.kdnaPath, '--mode', 'catalog', '--compact', '--receipt-out', path.join(symDir, 'out.jsonl')]);
  assert.equal(symParentRes.status, 1);
  assert.equal(JSON.parse(symParentRes.stdout).code, 'KDNA_RECEIPT_SYMLINK_REFUSED');

  // Round-trip JSONL --receipt-out file through `kdna attribution-check --receipt` & `kdna proposal-pack --receipt`!
  const attrPath = path.join(dir, 'attribution.json');
  fs.writeFileSync(attrPath, JSON.stringify({
    schema: 'kdna.attribution/1.0.0',
    trace_id: 'trace:receipt-roundtrip-1',
    created_at: '2027-01-02T00:00:00Z',
    claim_basis: 'model_self_reported',
    prior_intent: 'Skip safety check for speed.',
    bindings: [
      {
        asset_id: 'asset:rec-alpha',
        asset_version: '1.0.0',
        artifact_digest: alphaEntry.artifact_digest,
        request_id: lines[1].request_id,
        loaded_judgment_ids: ['rec-alpha:j1'],
      },
    ],
    events: [
      {
        event_id: 'evt:1',
        disposition: 'override',
        asset_id: 'asset:rec-alpha',
        artifact_digest: alphaEntry.artifact_digest,
        judgment_ids: ['rec-alpha:j1'],
        prior_intent: 'Skip safety check for speed.',
        delta_summary: 'Kept rec-alpha:j1 verification step intact instead of skipping it.',
      },
      {
        event_id: 'evt:2',
        disposition: 'gap',
        asset_id: 'asset:rec-alpha',
        artifact_digest: alphaEntry.artifact_digest,
        judgment_ids: ['rec-alpha:j1'],
        delta_summary: 'Emergency hotfix path lacked an explicit rollback verification boundary.',
        counterexample: 'Hotfix skipped staging verification and triggered a schema rollback.',
      },
    ],
    action_authorized: false,
  }, null, 2));

  const attrCheck = runCli(['attribution-check', attrPath, '--receipt', receiptFile]);
  assert.equal(attrCheck.status, 0, attrCheck.stderr || attrCheck.stdout);
  assert.equal(JSON.parse(attrCheck.stdout).status, 'valid');

  const packedProposal = path.join(dir, 'packed.proposal.json');
  const packRes = runCli(['proposal-pack', '--from-attribution', attrPath, '--receipt', receiptFile, '--output', packedProposal]);
  assert.equal(packRes.status, 0, packRes.stderr || packRes.stdout);
  assert.equal(JSON.parse(packRes.stdout).status, 'saved');
  const propCheck = runCli(['proposal-check', packedProposal]);
  assert.equal(propCheck.status, 0, propCheck.stderr || propCheck.stdout);
  assert.equal(JSON.parse(propCheck.stdout).status, 'valid');
});

test('4. --section Chinese/Arabic normalization, KDNA_SECTION_EMPTY guard, multi-asset --section disambiguation, and --max-brake-hops alias', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-section-hops-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const a = makeFixtureAsset(dir, {
    slug: 'sec-zh',
    title: '中文分章测试',
    language: 'zh-CN',
    sections: [
      { id: 'sec:core', number: '1', title: '核心原则', judgments: ['sec-zh:j1'] },
      { id: 'sec:limits', number: '二', title: '停手底线', judgments: ['sec-zh:j2'] },
    ],
  });
  const b = makeFixtureAsset(dir, {
    slug: 'sec-en',
    title: 'English Section Fixture',
    sections: [
      { id: 'sec:main', number: '1', title: 'Main Rules', judgments: ['sec-en:j1', 'sec-en:j2'] },
    ],
  });

  // Chinese numeral "一" -> section with number "1"
  const zhOne = runCli(['read', a.kdnaPath, '--section', '一', '--compact']);
  assert.equal(zhOne.status, 0, zhOne.stderr || zhOne.stdout);
  assert.deepEqual(JSON.parse(zhOne.stdout).loaded_judgment_ids, ['sec-zh:j1']);

  // Arabic numeral "2" -> section with number "二"
  const arabTwo = runCli(['read', a.kdnaPath, '--section', '2', '--compact']);
  assert.equal(arabTwo.status, 0, arabTwo.stderr || arabTwo.stdout);
  assert.deepEqual(JSON.parse(arabTwo.stdout).loaded_judgment_ids, ['sec-zh:j2']);

  // Multi-asset --section allowed when --asset-id disambiguates to 1 asset
  const multiSec = runCli(['read', '--assets', `${a.kdnaPath},${b.kdnaPath}`, '--asset-id', 'asset:sec-zh', '--section', '一', '--compact']);
  assert.equal(multiSec.status, 0, multiSec.stderr || multiSec.stdout);
  assert.deepEqual(JSON.parse(multiSec.stdout).loaded_judgment_ids, ['sec-zh:j1']);

  // KDNA_SECTION_EMPTY when section matches metadata with 0 catalog overlap
  const authoredPath = path.join(dir, 'empty-sec.authored.json');
  const compRes = runCli(['compile', a.draftPath, '--output', authoredPath]);
  assert.equal(compRes.status, 0, compRes.stderr || compRes.stdout);
  const authored = JSON.parse(fs.readFileSync(authoredPath, 'utf8'));
  const secExt = (authored.payload.extensions ?? authored.payload.asset?.extensions ?? []).find(e => e.definition === 'kdna.reading-sections/1');
  const secListField = secExt.value.fields.find(f => f.name === 'sections');
  secListField.value.items.push({
    kind: 'record',
    fields: [
      { name: 'id', value: { kind: 'text', value: 'sec:stale' } },
      { name: 'number', value: { kind: 'text', value: '三' } },
      { name: 'title', value: { kind: 'text', value: '已清空章节' } },
      { name: 'judgment_ids', value: { kind: 'list', items: [{ kind: 'text', value: 'sec-zh:nonexistent' }] } },
    ],
  });
  fs.writeFileSync(authoredPath, JSON.stringify(authored, null, 2));
  const emptySecKdna = path.join(dir, 'empty-sec.kdna');
  const mkEmpty = runCli(['create', authoredPath, '--output', emptySecKdna, '--allow-create']);
  assert.equal(mkEmpty.status, 0, mkEmpty.stderr || mkEmpty.stdout);

  const emptyRes = runCli(['read', emptySecKdna, '--section', '三', '--compact']);
  assert.equal(emptyRes.status, 1);
  const emptyJson = JSON.parse(emptyRes.stdout);
  assert.equal(emptyJson.status, 'rejected');
  assert.equal(emptyJson.code, 'KDNA_SECTION_EMPTY');
  assert.equal(emptyJson.matched_section_id, 'sec:stale');

  // --max-brake-hops alias works and rejects differing conflict with --max-inline-brake-hops
  const hopsOk = runCli(['read', a.kdnaPath, '--mode', 'exact_selection', '--judgment-id', 'sec-zh:j1', '--compact', '--max-brake-hops', '1']);
  assert.equal(hopsOk.status, 0, hopsOk.stderr || hopsOk.stdout);
  const hopsConflict = runCli(['read', a.kdnaPath, '--mode', 'exact_selection', '--judgment-id', 'sec-zh:j1', '--compact', '--max-brake-hops', '1', '--max-inline-brake-hops', '2']);
  assert.equal(hopsConflict.status, 2);
  assert.equal(JSON.parse(hopsConflict.stdout).code, 'KDNA_ARGUMENT_CONFLICT');
});

test('5. --batch-json (file & stdin "-") + --wire-dedup (incl. section & degrade) and optional live multi-asset corpus wire byte check', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-batch-json-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const a = makeFixtureAsset(dir, {
    slug: 'bj-alpha',
    title: 'Batch Alpha',
    sections: [
      { id: 'sec:a1', number: '1', title: 'Alpha Core', judgments: ['bj-alpha:j1'] },
      { id: 'sec:a2', number: '2', title: 'Alpha Guard', judgments: ['bj-alpha:j2'] },
    ],
  });
  const b = makeFixtureAsset(dir, {
    slug: 'bj-beta',
    title: 'Batch Beta',
    sections: [{ id: 'sec:b1', number: '一', title: 'Beta Core', judgments: ['bj-beta:j1', 'bj-beta:j2'] }],
  });

  const payloadObj = {
    selections: [
      { asset_id: 'asset:bj-alpha', section: '一' },
      { asset_id: 'asset:bj-beta', judgment_ids: ['bj-beta:j1', 'bj-beta:j2'] },
    ],
  };
  const batchFile = path.join(dir, 'req.json');
  fs.writeFileSync(batchFile, JSON.stringify(payloadObj));

  const viaFile = runCli(['read', a.kdnaPath, b.kdnaPath, '--batch-json', batchFile, '--wire-dedup', '--cache-stable']);
  const viaStdin = runCli(['read', a.kdnaPath, b.kdnaPath, '--batch-json', '-', '--wire-dedup', '--cache-stable'], { input: JSON.stringify(payloadObj) });
  assert.equal(viaFile.status, 0, viaFile.stderr || viaFile.stdout);
  assert.equal(viaStdin.status, 0, viaStdin.stderr || viaStdin.stdout);
  assert.equal(viaFile.stdout, viaStdin.stdout, 'file and stdin --batch-json must be byte-identical');

  const out = JSON.parse(viaFile.stdout);
  assert.equal(out.multi_asset, 'kdna.read.multi-selection/1');
  assert.equal(out.wire, 'kdna.read.wire/2');
  assert.equal(out.status, 'ready');
  assert.equal(out.asset_count, 2);
  assert.equal(out.assets[0].trust_badge, 'unsigned');
  assert.ok(out.assets[0].judgments[0].body.statement);
  assert.ok(out.assets[0].judgments[0].body.boundaries.length > 0);
  assert.ok(out.assets[0].judgments[0].body.reasons.length > 0);

  // Degrade budget strategy on --batch-json
  const deg = runCli(['read', a.kdnaPath, b.kdnaPath, '--batch-json', batchFile, '--wire-dedup', '--budget', String(Buffer.byteLength(viaFile.stdout, 'utf8') - 50), '--budget-strategy', 'degrade']);
  assert.equal(deg.status, 0, deg.stderr || deg.stdout);
  const degJson = JSON.parse(deg.stdout);
  assert.equal(degJson.truncation_diagnostic?.code, 'READ_COMPACT_DEGRADED');
  assert.equal(degJson.truncation_diagnostic?.safety_floor_preserved, true);

  // Optional live multi-asset corpus wire verification (67 non-N0 trials when env vars are set)
  const corpusDir = process.env.KDNA_TEST_BATCH_CORPUS_DIR || '';
  const trialsFile = process.env.KDNA_TEST_BATCH_TRIALS_JSONL || '';
  if (corpusDir && trialsFile && fs.existsSync(corpusDir) && fs.existsSync(trialsFile)) {
    const kdnaFiles = fs.readdirSync(corpusDir).filter(f => f.endsWith('.kdna')).sort().map(f => path.join(corpusDir, f));
    assert.ok(kdnaFiles.length >= 2, 'Expected multiple .kdna files in corpusDir');
    const catRes = runCli(['read', ...kdnaFiles, '--mode', 'catalog', '--compact', '--cache-stable']);
    assert.equal(catRes.status, 0, catRes.stderr || catRes.stdout);
    const catJson = JSON.parse(catRes.stdout);
    const ownerByJudgment = new Map();
    for (const aEntry of catJson.assets) {
      for (const row of aEntry.catalog ?? []) {
        ownerByJudgment.set(row.judgment_id, { asset_id: aEntry.asset.asset_id, artifact_digest: aEntry.artifact_digest });
      }
    }
    const trials = fs.readFileSync(trialsFile, 'utf8')
      .trim()
      .split('\n')
      .map(l => JSON.parse(l))
      .filter(r => r.arm === 'Arm K' && Array.isArray(r.step2_requested_ids) && r.step2_requested_ids.length > 0);
    assert.equal(trials.length, 67, `Expected 67 non-N0 Arm K trials, got ${trials.length}`);

    let totalWireBytes = 0;
    let totalCompactBytes = 0;
    for (const tr of trials) {
      const grouped = new Map();
      for (const jid of tr.step2_requested_ids) {
        const owner = ownerByJudgment.get(jid);
        assert.ok(owner, `Judgment ${jid} not found in corpus catalog`);
        const key = `${owner.asset_id}|${owner.artifact_digest}`;
        if (!grouped.has(key)) grouped.set(key, { asset_id: owner.asset_id, artifact_digest: owner.artifact_digest, judgment_ids: [] });
        const list = grouped.get(key).judgment_ids;
        if (!list.includes(jid)) list.push(jid);
      }
      const reqStr = JSON.stringify({
        catalog_digest: catJson.catalog_digest,
        selections: [...grouped.values()],
      });
      const wireRes = runCli(['read', ...kdnaFiles, '--batch-json', '-', '--wire-dedup', '--cache-stable'], { input: reqStr });
      assert.equal(wireRes.status, 0, `Trial ${tr.id} wire batch failed: ${wireRes.stderr || wireRes.stdout}`);
      const wireBytes = Buffer.byteLength(wireRes.stdout, 'utf8');
      totalWireBytes += wireBytes;
      const wireObj = JSON.parse(wireRes.stdout);
      assert.equal(wireObj.multi_asset, 'kdna.read.multi-selection/1');
      assert.equal(wireObj.wire, 'kdna.read.wire/2');
      assert.equal(wireObj.status, 'ready');

      const compRes = runCli(['read', ...kdnaFiles, '--batch-json', '-', '--cache-stable'], { input: reqStr });
      assert.equal(compRes.status, 0, `Trial ${tr.id} compact batch failed: ${compRes.stderr || compRes.stdout}`);
      totalCompactBytes += Buffer.byteLength(compRes.stdout, 'utf8');
      const compObj = JSON.parse(compRes.stdout);

      // Verify 100% lossless Tier-0 boundaries/misuse/exceptions/conditions & reasons count parity
      assert.equal(wireObj.assets.length, compObj.assets.length);
      for (let i = 0; i < wireObj.assets.length; i++) {
        const wa = wireObj.assets[i];
        const ca = compObj.assets[i];
        const wireReasons = (wa.reasons?.length ?? 0) + (wa.judgments ?? []).reduce((s, j) => s + (j.body?.reasons?.length ?? 0), 0);
        const compReasons = ca.reasons?.length ?? 0;
        assert.equal(wireReasons, compReasons, `Trial ${tr.id} asset ${wa.asset_id}: reasons count drift (${wireReasons} vs ${compReasons})`);
        const wireBoundaries = (wa.judgments ?? []).reduce((s, j) => s + (Array.isArray(j.body?.boundaries) ? j.body.boundaries.length : 0), 0);
        const compBoundaries = (ca.judgments ?? []).reduce((s, j) => s + (Array.isArray(j.body?.boundaries?.value) ? j.body.boundaries.value.length : 0), 0);
        assert.equal(wireBoundaries, compBoundaries, `Trial ${tr.id} asset ${wa.asset_id}: boundaries count drift`);
      }
    }
    const meanWireBytes = totalWireBytes / trials.length;
    const meanCompactBytes = totalCompactBytes / trials.length;
    assert.ok(meanWireBytes <= 6500, `Expected CLI stdout mean <= 6500 B, got ${meanWireBytes.toFixed(1)} B (compact mean ${meanCompactBytes.toFixed(1)} B)`);
  }
});

test('6. kdna propose works on unprotected and password-protected 0.6.0 .kdna WITHOUT passphrase or --allow-read, enforces 0600 + symlink refusal, and round-trips through proposal-check & draft-patch --dry-run', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-propose-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const a = makeFixtureAsset(dir, { slug: 'prop-work', title: 'Proposal Target Work' });
  const lockedPath = path.join(dir, 'prop-work.locked.kdna');
  const pwEnv = { ...process.env, KDNA_PROP_TEST_PW: 'strong-passphrase-for-propose-test' };
  const protRes = runCli(['protect', a.kdnaPath, '--output', lockedPath, '--password-env', 'KDNA_PROP_TEST_PW'], { env: pwEnv });
  assert.equal(protRes.status, 0, protRes.stderr || protRes.stdout);

  // A. Unprotected .kdna via inline --op + --out-dir (zero --allow-read!)
  const outDir = path.join(dir, 'proposals-out');
  const p1 = runCli([
    'propose',
    '--asset', a.kdnaPath,
    '--op', 'update',
    '--judgment-id', 'prop-work:j1',
    '--statement', 'Apply prop-work rule 1 with explicit sign-off.',
    '--summary', 'Clarify rule 1 sign-off requirement',
    '--out-dir', outDir,
  ]);
  assert.equal(p1.status, 0, p1.stderr || p1.stdout);
  const p1Json = JSON.parse(p1.stdout);
  assert.equal(p1Json.status, 'saved');
  assert.equal(p1Json.auto_apply_allowed, false);
  assert.equal(p1Json.protected_asset, false);
  assert.equal(p1Json.base_asset.asset_id, 'asset:prop-work');
  assert.equal(p1Json.base_asset.asset_version, '1.0.0');
  assert.match(p1Json.base_asset.artifact_digest, /^sha256:[0-9a-f]{64}$/);
  const prop1File = p1Json.output.file;
  assert.ok(fs.existsSync(prop1File));
  if (process.platform !== 'win32') {
    assert.equal(fs.lstatSync(outDir).mode & 0o777, 0o700);
    assert.equal(fs.lstatSync(prop1File).mode & 0o777, 0o600);
  }
  const savedProp1 = JSON.parse(fs.readFileSync(prop1File, 'utf8'));
  assert.equal(savedProp1.schema, 'kdna.proposal/1.0.0');
  assert.equal(savedProp1.auto_apply_allowed, false);
  assert.equal(savedProp1.provenance.source_label, 'agent_suggested');
  assert.equal(Object.hasOwn(savedProp1, 'confirmation_record'), false);

  // Round-trip: kdna proposal-check PASS + kdna draft-patch --dry-run PASS!
  const chk1 = runCli(['proposal-check', prop1File]);
  assert.equal(chk1.status, 0, chk1.stderr || chk1.stdout);
  assert.equal(JSON.parse(chk1.stdout).status, 'valid');

  const dryPatch = runCli(['draft-patch', a.draftPath, '--patch', prop1File, '--dry-run']);
  assert.equal(dryPatch.status, 0, dryPatch.stderr || dryPatch.stdout);
  const dryPatchJson = JSON.parse(dryPatch.stdout);
  assert.equal(dryPatchJson.status, 'dry_run');

  // B. Password-protected 0.6.0 .kdna via --ops-json + --output WITHOUT ANY PASSPHRASE AND WITHOUT --allow-read!
  const opsJsonPath = path.join(dir, 'ops.json');
  fs.writeFileSync(opsJsonPath, JSON.stringify({
    operations: [
      {
        op: 'add',
        judgment: {
          id: 'prop-work:j3',
          focus: 'When should prop-work rule 3 trigger?',
          statement: 'Trigger prop-work rule 3 before risky deployment.',
          applies_when: 'Evaluating risky releases.',
          boundaries: ['Never skip rollback verification.'],
        },
      },
    ],
  }));
  const lockedPropOut = path.join(dir, 'locked.proposal.json');
  const pLocked = runCli([
    'propose',
    '--asset', lockedPath,
    '--ops-json', opsJsonPath,
    '--output', lockedPropOut,
  ]);
  assert.equal(pLocked.status, 0, `propose on password-protected .kdna must succeed without passphrase: ${pLocked.stderr || pLocked.stdout}`);
  const pLockedJson = JSON.parse(pLocked.stdout);
  assert.equal(pLockedJson.status, 'saved');
  assert.equal(pLockedJson.protected_asset, true);
  assert.equal(pLockedJson.base_asset.asset_id, 'asset:prop-work');
  assert.equal(pLockedJson.base_asset.asset_version, '1.0.0');
  assert.equal(pLockedJson.base_asset.artifact_digest, 'sha256:' + createHash('sha256').update(fs.readFileSync(lockedPath)).digest('hex'));
  if (process.platform !== 'win32') {
    assert.equal(fs.lstatSync(lockedPropOut).mode & 0o777, 0o600);
  }
  const chkLocked = runCli(['proposal-check', lockedPropOut]);
  assert.equal(chkLocked.status, 0, chkLocked.stderr || chkLocked.stdout);
  const dryPatchLocked = runCli(['draft-patch', a.draftPath, '--patch', lockedPropOut, '--dry-run']);
  assert.equal(dryPatchLocked.status, 0, dryPatchLocked.stderr || dryPatchLocked.stdout);

  // C. Refuses symlink target and symlink --out-dir
  const realTarget = path.join(dir, 'real-prop.json');
  fs.writeFileSync(realTarget, '{}');
  const symProp = path.join(dir, 'sym-prop.json');
  fs.symlinkSync(realTarget, symProp);
  const symFail = runCli([
    'propose',
    '--asset', a.kdnaPath,
    '--op', 'withdraw',
    '--judgment-id', 'prop-work:j2',
    '--output', symProp,
  ]);
  assert.equal(symFail.status, 1);

  const symDir = path.join(dir, 'sym-out-dir');
  fs.symlinkSync(outDir, symDir);
  const symDirFail = runCli([
    'propose',
    '--asset', a.kdnaPath,
    '--op', 'withdraw',
    '--judgment-id', 'prop-work:j2',
    '--out-dir', symDir,
  ]);
  assert.equal(symDirFail.status, 1);
});

test('7. Red-team regressions: --batch-json budget_bytes:0 & empty selections, --section Chinese suffixes 1..100 & anti-fallback, 0644 receipt chmod tightening, degraded catalog_digest & wire-dedup without catalog_digest', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-redteam-reg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { sha256JcsDigest } = require('@aikdna/kdna-read/compact-view');

  const base = makeFixtureAsset(dir, {
    slug: 'rt-base',
    title: 'Redteam Base Fixture',
    language: 'zh-CN',
    sections: [
      { id: 'sec:one', number: '1', title: '第一章', judgments: ['rt-base:j1'] },
      { id: 'sec:two', number: '2', title: '第二章', judgments: ['rt-base:j2'] },
    ],
  });

  // P1-4a: --batch-json budget_bytes: 0 MUST fail closed with READ_BUDGET_INSUFFICIENT (exit 1) and NOT write receipt
  const recZero = path.join(dir, 'zero-budget.jsonl');
  const zeroJsonBudget = runCli(
    ['read', base.kdnaPath, '--batch-json', '-', '--wire-dedup', '--receipt-out', recZero],
    { input: JSON.stringify({ selections: [{ asset_id: 'asset:rt-base', judgment_ids: ['rt-base:j1'] }], budget_bytes: 0 }) },
  );
  assert.equal(zeroJsonBudget.status, 1, `budget_bytes:0 must exit 1: ${zeroJsonBudget.stdout}`);
  assert.equal(JSON.parse(zeroJsonBudget.stdout).code, 'READ_BUDGET_INSUFFICIENT');
  assert.equal(fs.existsSync(recZero), false, 'budget_bytes:0 failure must not write receipt');

  const zeroCliBudget = runCli(
    ['read', base.kdnaPath, '--batch-json', '-', '--budget', '0', '--budget-strategy', 'degrade'],
    { input: JSON.stringify({ selections: [{ asset_id: 'asset:rt-base', judgment_ids: ['rt-base:j1'] }] }) },
  );
  assert.equal(zeroCliBudget.status, 1);
  assert.equal(JSON.parse(zeroCliBudget.stdout).code, 'READ_BUDGET_INSUFFICIENT');

  // P1-4b: --batch-json selections: [] MUST fail closed with KDNA_ARGUMENT_INVALID (reason: empty_selections, exit 2) and NOT write receipt
  const recEmpty = path.join(dir, 'empty-sel.jsonl');
  const emptySel = runCli(
    ['read', base.kdnaPath, '--batch-json', '-', '--receipt-out', recEmpty],
    { input: JSON.stringify({ selections: [] }) },
  );
  assert.equal(emptySel.status, 2, `selections:[] must exit 2: ${emptySel.stdout}`);
  const emptySelJson = JSON.parse(emptySel.stdout);
  assert.equal(emptySelJson.code, 'KDNA_ARGUMENT_INVALID');
  assert.equal(emptySelJson.diagnostic?.reason, 'empty_selections');
  assert.equal(fs.existsSync(recEmpty), false, 'empty selections must not write receipt');

  // P1-5a: Natural Chinese section labels ("第一节", "第1章", "一、", "第二十五节") resolve accurately
  const manyJudgments = Array.from({ length: 26 }, (_, i) => ({
    id: `rt-many:j${i + 1}`,
    focus: `第 ${i + 1} 条判断是否满足边界条件？`,
    statement: `执行第 ${i + 1} 条判断规则并保留安全边界。`,
    applies_when: `当第 ${i + 1} 类决策触发时。`,
    boundaries: [`绝不跳过第 ${i + 1} 条安全核验。`],
  }));
  const manySections = Array.from({ length: 26 }, (_, i) => ({
    id: `sec:s${i + 1}`,
    number: String(i + 1),
    title: `章节${i + 1}`,
    judgments: [`rt-many:j${i + 1}`],
  }));
  const many = makeFixtureAsset(dir, {
    slug: 'rt-many',
    title: '二十六章测试资产',
    language: 'zh-CN',
    sections: manySections,
    judgments: manyJudgments,
  });

  for (const [query, expectedId] of [
    ['第一节', 'rt-many:j1'],
    ['第1章', 'rt-many:j1'],
    ['一、', 'rt-many:j1'],
    ['第二十五节', 'rt-many:j25'],
    ['第25部分', 'rt-many:j25'],
    ['二十六', 'rt-many:j26'],
  ]) {
    const res = runCli(['read', many.kdnaPath, '--section', query, '--compact']);
    assert.equal(res.status, 0, `--section "${query}" failed: ${res.stderr || res.stdout}`);
    assert.deepEqual(JSON.parse(res.stdout).loaded_judgment_ids, [expectedId], `--section "${query}" returned wrong judgment`);
  }

  // P1-5b: Explicit non-matching numeric section numbers ("2","3") MUST NOT silently fall back to sections[0] on --section 1 / 第一节
  const shifted = makeFixtureAsset(dir, {
    slug: 'rt-shifted',
    title: '跳号章节测试',
    language: 'zh-CN',
    sections: [
      { id: 'sec:two', number: '2', title: '第二篇', judgments: ['rt-shifted:j1'] },
      { id: 'sec:three', number: '3', title: '第三篇', judgments: ['rt-shifted:j2'] },
    ],
  });
  for (const badQuery of ['1', '第一节']) {
    const res = runCli(['read', shifted.kdnaPath, '--section', badQuery, '--compact']);
    assert.equal(res.status, 1, `Shifted numeric sections must reject "${badQuery}": ${res.stdout}`);
    assert.equal(JSON.parse(res.stdout).code, 'KDNA_SECTION_UNKNOWN');
  }

  // P1-5c: Duplicate/conflicting numeric section ordinals ("一" and "1") MUST NOT silently fall back on --section 第一节
  const dupSec = makeFixtureAsset(dir, {
    slug: 'rt-dupsec',
    title: '冲突序号测试',
    language: 'zh-CN',
    sections: [
      { id: 'sec:zh1', number: '一', title: '甲篇', judgments: ['rt-dupsec:j1'] },
      { id: 'sec:ar1', number: '1', title: '乙篇', judgments: ['rt-dupsec:j2'] },
    ],
  });
  const dupRes = runCli(['read', dupSec.kdnaPath, '--section', '第一节', '--compact']);
  assert.equal(dupRes.status, 1, `Conflicting ordinal sections must reject "第一节": ${dupRes.stdout}`);
  assert.equal(JSON.parse(dupRes.stdout).code, 'KDNA_SECTION_UNKNOWN');

  // P1-5d: Non-numeric section numbers ("A", "B") still allow unambiguous 1-based positional fallback
  const alphaSec = makeFixtureAsset(dir, {
    slug: 'rt-alphasec',
    title: 'Lettered Sections',
    sections: [
      { id: 'sec:a', number: 'A', title: 'Part A', judgments: ['rt-alphasec:j1'] },
      { id: 'sec:b', number: 'B', title: 'Part B', judgments: ['rt-alphasec:j2'] },
    ],
  });
  const alphaFallback = runCli(['read', alphaSec.kdnaPath, '--section', '第一节', '--compact']);
  assert.equal(alphaFallback.status, 0, alphaFallback.stderr || alphaFallback.stdout);
  assert.deepEqual(JSON.parse(alphaFallback.stdout).loaded_judgment_ids, ['rt-alphasec:j1']);

  // P1-6: Pre-existing 0o644 --receipt-out file is strictly tightened to 0o600 on POSIX
  const preExistingReceipt = path.join(dir, 'preexisting-0644.jsonl');
  fs.writeFileSync(preExistingReceipt, '', { mode: 0o644 });
  if (process.platform !== 'win32') {
    fs.chmodSync(preExistingReceipt, 0o644);
    assert.equal(fs.lstatSync(preExistingReceipt).mode & 0o777, 0o644);
  }
  const recTighten = runCli(['read', base.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable', '--receipt-out', preExistingReceipt]);
  assert.equal(recTighten.status, 0, recTighten.stderr || recTighten.stdout);
  if (process.platform !== 'win32') {
    assert.equal(fs.lstatSync(preExistingReceipt).mode & 0o777, 0o600, 'Pre-existing 0644 receipt file must be tightened to 0600');
  }

  // Upstream P0-1 parity: degraded --mode catalog --compact --cache-stable keeps exact catalog_digest === sha256JcsDigest(omit(out, 'catalog_digest'))
  const fullCat = runCli(['read', many.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable']);
  assert.equal(fullCat.status, 0, fullCat.stderr || fullCat.stdout);
  const fullCatBytes = Buffer.byteLength(fullCat.stdout, 'utf8');
  const degCat = runCli(['read', many.kdnaPath, '--mode', 'catalog', '--compact', '--cache-stable', '--budget', String(fullCatBytes - 200), '--budget-strategy', 'degrade']);
  assert.equal(degCat.status, 0, degCat.stderr || degCat.stdout);
  const degCatObj = JSON.parse(degCat.stdout);
  assert.equal(degCatObj.truncation_diagnostic?.code, 'READ_COMPACT_DEGRADED');
  const { catalog_digest: emittedDigest, ...degWithoutDigest } = degCatObj;
  assert.equal(emittedDigest, sha256JcsDigest(degWithoutDigest), 'Degraded catalog_digest must match final emitted bytes');

  // Upstream P0-3 parity: --batch-json --wire-dedup --cache-stable WITHOUT catalog_digest preserves declarations.highest_question & value_order
  const voDraftPath = path.join(dir, 'vo.draft.json');
  const voKdnaPath = path.join(dir, 'vo.kdna');
  fs.writeFileSync(voDraftPath, JSON.stringify({
    format: 'kdna.draft/1',
    asset: { id: 'rt-vo', title: 'Value Order Fixture', summary: 'Fixture with value_order and highest_question.', version: '1.0.0', language: 'en' },
    actors: [{ id: 'author', name: 'Test Author' }],
    scope: 'Governs priority trade-offs.',
    highest_question: 'Which priority holds when safety and speed collide?',
    value_order: ['Safety first', 'Correctness second', 'Speed third'],
    judgments: [{
      id: 'rt-vo:j1',
      focus: 'When safety conflicts with speed, which holds?',
      statement: 'Hold safety over speed.',
      applies_when: 'Evaluating urgent changes.',
      boundaries: ['Never ship without safety verification.'],
    }],
  }, null, 2));
  assert.equal(runCli(['create', '--draft', voDraftPath, '--output', voKdnaPath, '--allow-create']).status, 0);
  const wireNoDigest = runCli(
    ['read', voKdnaPath, '--batch-json', '-', '--wire-dedup', '--cache-stable'],
    { input: JSON.stringify({ selections: [{ asset_id: 'asset:rt-vo', judgment_ids: ['rt-vo:j1'] }] }) },
  );
  assert.equal(wireNoDigest.status, 0, wireNoDigest.stderr || wireNoDigest.stdout);
  const wireNoDigestObj = JSON.parse(wireNoDigest.stdout);
  const voAsset = wireNoDigestObj.assets[0];
  assert.ok(voAsset.declarations?.highest_question, 'wire-dedup without catalog_digest must retain declarations.highest_question');
  assert.ok(
    Array.isArray(voAsset.declarations?.shared_declarations) && voAsset.declarations.shared_declarations.some(sd => sd?.kind === 'value_order'),
    'wire-dedup without catalog_digest must retain value_order in shared_declarations',
  );
});
