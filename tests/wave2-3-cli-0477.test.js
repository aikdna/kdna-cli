'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { Readable, Writable } = require('node:stream');

const { run } = require('../src/public-cli.js');
const sidecars = require('../src/sidecars.js');

async function invoke(argv, { input = '' } = {}) {
  const chunks = [];
  const stdout = new Writable({
    write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
  });
  const stdin = Readable.from(typeof input === 'string' ? (input ? [Buffer.from(input, 'utf8')] : []) : input);
  const code = await run(argv, stdout, stdin);
  const text = Buffer.concat(chunks).toString('utf8');
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  let json = null;
  if (lines.length === 1) {
    try { json = JSON.parse(lines[0]); } catch { json = null; }
  } else if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try { json = JSON.parse(text); } catch { json = null; }
  }
  return {
    code,
    text,
    lines,
    json,
  };
}

function sha256Prefixed(filePath) {
  const bytes = fs.readFileSync(filePath);
  return 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
}

function makeBaseDraft({
  slug = 'release-governance-demo',
  assetUid = '11111111-2222-4333-8444-555555555555',
  version = '1.0.0',
} = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: slug,
      asset_uid: assetUid,
      version,
      language: 'en',
      title: 'Release Governance Judgments',
      summary: 'Operational release gate judgments for synthetic CI pipelines.',
      license: { identifier: 'Apache-2.0' },
    },
    highest_question: 'When may an automated release proceed without manual escalation?',
    scope: 'Applies to automated package release pipelines in CI.',
    boundaries: ['Does not govern offline local sandbox builds.'],
    misuse: ['Do not treat automated preflight checks as human sign-off.'],
    actors: [{ id: 'author', name: 'Synthetic Ops Team' }],
    judgments: [
      {
        id: 'j:pin-runtime-floor',
        focus: 'Pin CI release jobs to the audited LTS runtime floor',
        statement: 'Run release packaging jobs only on the audited Node LTS runtime floor.',
        applies_when: 'When building or verifying deterministic release tarballs in CI.',
        reasons: ['Gzip byte reproducibility depends on the bundled runtime zlib implementation.'],
        boundaries: ['Unless an active critical runtime CVE forces an emergency patched runtime floor.'],
        method: {
          term: 'experience',
          summary: 'Observed cross-machine tarball SHA drift when mixing system dynamic zlib with bundled runtime zlib.',
        },
      },
      {
        id: 'j:require-immutable-backup',
        focus: 'Archive the prior live asset read-only before atomic swap',
        statement: 'Retain an immutable read-only backup of the displaced live asset before atomic rename.',
        applies_when: 'When activating a new compiled judgment asset at a live path.',
        reasons: ['Operators need single-command deterministic rollback if post-switch verification fails.'],
        boundaries: ['Initial bootstrap into a non-existent target path has no prior file to archive.'],
        method: {
          term: 'observation',
          summary: 'Atomic rename overwrites the target directory entry, so archiving the displaced bytes read-only preserves instant rollback.',
        },
      },
    ],
    relationships: [
      {
        kind: 'qualify',
        from: 'j:require-immutable-backup',
        to: 'j:pin-runtime-floor',
        statement: 'Even on an audited runtime floor, live activation must archive the displaced asset read-only before swapping.',
      },
    ],
  };
}

test('pure-JS ./sidecars export loads with zero node:* builtins and validates attribution/proposal invariants', () => {
  const packageJson = require('../package.json');
  assert.equal(packageJson.exports['./sidecars'], './src/sidecars.js');

  const sidecarsSource = fs.readFileSync(path.join(__dirname, '../src/sidecars.js'), 'utf8');
  const sandboxModule = { exports: {} };
  const forbiddenRequire = (specifier) => {
    throw new Error(`Pure-JS sidecars module must not require("${specifier}")`);
  };
  vm.runInNewContext(
    `(function (exports, require, module) {\n${sidecarsSource}\n})`,
    Object.create(null),
  )(sandboxModule.exports, forbiddenRequire, sandboxModule);
  assert.equal(typeof sandboxModule.exports.validateAttributionTrace, 'function');
  assert.equal(typeof sandboxModule.exports.validateProposalEnvelope, 'function');
  assert.equal(typeof sandboxModule.exports.compileProposalsFromAttribution, 'function');

  const digestEn = 'sha256:' + 'a'.repeat(64);
  const digestZh = 'sha256:' + 'b'.repeat(64);

  const validTrace = {
    schema: 'kdna.attribution/1.0.0',
    trace_id: 'trace-001',
    claim_basis: 'model_self_reported',
    created_at: '2026-12-07T14:00:00Z',
    bindings: [
      {
        asset_id: 'kdna-whitepaper',
        asset_version: '2.1.0',
        artifact_digest: digestEn,
        request_id: 'cli:req-en',
        loaded_judgment_ids: ['j:01', 'j:02'],
      },
      {
        asset_id: 'kdna-whitepaper',
        asset_version: '2.1.0',
        artifact_digest: digestZh,
        request_id: 'cli:req-zh',
        loaded_judgment_ids: ['j:01'],
      },
    ],
    events: [
      {
        event_id: 'ev-1',
        disposition: 'override',
        asset_id: 'kdna-whitepaper',
        artifact_digest: digestEn,
        judgment_ids: ['j:01'],
        delta_summary: 'Changed planned implementation after reading j:01.',
      },
      {
        event_id: 'ev-2',
        disposition: 'overridden_by_live_fact',
        asset_id: 'kdna-whitepaper',
        artifact_digest: digestEn,
        judgment_ids: ['j:02'],
        delta_summary: 'Overrode pinned runtime version due to security advisory.',
        live_fact: 'CVE-2026-99999 invalidated the older minor release.',
      },
      {
        event_id: 'ev-3',
        disposition: 'gap',
        asset_id: 'kdna-whitepaper',
        artifact_digest: digestZh,
        judgment_ids: ['j:01'],
        delta_summary: 'Encountered uncovered multi-slot rotation edge case.',
        counterexample: 'Dual-passphrase key rotation across left/right slots lacked an explicit boundary.',
      },
    ],
  };

  const receipts = [
    {
      format: 'kdna.read.compact/1.3.0',
      status: 'ready',
      request_id: 'cli:req-en',
      asset: { asset_id: 'kdna-whitepaper', asset_version: '2.1.0' },
      artifact_digest: digestEn,
      loaded_judgment_ids: ['j:01', 'j:02'],
    },
    {
      format: 'kdna.read.compact/1.3.0',
      status: 'ready',
      request_id: 'cli:req-zh',
      asset: { asset_id: 'kdna-whitepaper', asset_version: '2.1.0' },
      artifact_digest: digestZh,
      loaded_judgment_ids: ['j:01'],
    },
  ];

  const validRes = sidecars.validateAttributionTrace(validTrace, receipts);
  assert.equal(validRes.status, 'valid', JSON.stringify(validRes.diagnostics));
  assert.equal(validRes.actionable_event_count, 2);
  assert.equal(validRes.receipt_verified, true);

  // Ambiguous cross-asset bilingual ID without artifact_digest -> ambiguous_cross_asset_reference
  const ambiguousTrace = structuredClone(validTrace);
  delete ambiguousTrace.events[0].artifact_digest;
  const ambRes = sidecars.validateAttributionTrace(ambiguousTrace, receipts);
  assert.equal(ambRes.status, 'invalid');
  assert.ok(ambRes.diagnostics.some(d => d.code === 'ambiguous_cross_asset_reference'));

  // Unread catalog-only judgment citation -> unloaded_judgment_citation
  const unreadTrace = structuredClone(validTrace);
  unreadTrace.events[0].judgment_ids = ['j:unread-catalog-only'];
  const unreadRes = sidecars.validateAttributionTrace(unreadTrace, receipts);
  assert.equal(unreadRes.status, 'invalid');
  assert.ok(unreadRes.diagnostics.some(d => d.code === 'unloaded_judgment_citation'));

  // Inflated binding.loaded_judgment_ids not backed by T_read receipt -> receipt_loaded_ids_mismatch
  const inflatedBindingTrace = structuredClone(validTrace);
  inflatedBindingTrace.bindings[1].loaded_judgment_ids.push('j:02');
  const inflatedRes = sidecars.validateAttributionTrace(inflatedBindingTrace, receipts);
  assert.equal(inflatedRes.status, 'invalid');
  assert.ok(inflatedRes.diagnostics.some(d => d.code === 'receipt_loaded_ids_mismatch'));

  // RFC-0023 Track A spoofed proposal rejection
  const compiled = sidecars.compileProposalsFromAttribution(validTrace, { receipts });
  assert.equal(compiled.status, 'ready');
  assert.equal(compiled.proposal_count, 2);
  for (const prop of compiled.proposals) {
    assert.equal(sidecars.validateProposalEnvelope(prop).status, 'valid');
    assert.equal(prop.provenance.source_label, 'agent_suggested');
    assert.equal(prop.auto_apply_allowed, false);
  }

  const spoofed = structuredClone(compiled.proposals[0]);
  spoofed.provenance.source_label = 'author_stated';
  spoofed.confirmation_record = { confirmed_by: 'agent' };
  spoofed.auto_apply_allowed = true;
  const spoofRes = sidecars.validateProposalEnvelope(spoofed);
  assert.equal(spoofRes.status, 'invalid');
  assert.ok(spoofRes.diagnostics.some(d => d.code === 'forbidden_confirmation_record'));
});

test('end-to-end Wave 2+3 CLI loop: read -> attribution-check -> proposal-pack -> proposal-check -> draft-patch -> create -> activate -> restore', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-wave2-3-e2e-'));
  try {
    const draft1Path = path.join(dir, 'v1.draft.json');
    const built1Path = path.join(dir, 'built-1.0.0.kdna');
    const livePath = path.join(dir, 'live.kdna');
    fs.writeFileSync(draft1Path, JSON.stringify(makeBaseDraft({ version: '1.0.0' }), null, 2) + '\n');

    // 1. Build 1.0.0 and bootstrap-activate into live.kdna
    const c1 = await invoke(['create', '--draft', draft1Path, '--output', built1Path, '--allow-create']);
    assert.equal(c1.code, 0, c1.text);
    const bootAct = await invoke(['activate', built1Path, '--target', livePath]);
    assert.equal(bootAct.code, 0, bootAct.text);
    assert.equal(bootAct.json.status, 'activated');
    assert.equal(bootAct.json.previous, null);
    const digest1 = sha256Prefixed(livePath);
    assert.equal(bootAct.json.target.artifact_digest, digest1);

    // 2. Read exact_selection --compact to obtain T_read receipt
    const read1 = await invoke([
      'read', livePath,
      '--mode', 'exact_selection',
      '--judgment-id', 'j:pin-runtime-floor',
      '--compact',
      '--allow-read',
    ]);
    assert.equal(read1.code, 0, read1.text);
    const receiptPath = path.join(dir, 'receipt.json');
    fs.writeFileSync(receiptPath, read1.text);
    assert.ok(Array.isArray(read1.json.loaded_judgment_ids));
    assert.ok(read1.json.loaded_judgment_ids.includes('j:pin-runtime-floor'));

    // 3. Validate attribution trace against receipt (and verify unread ID fails closed)
    const traceObj = {
      schema: 'kdna.attribution/1.0.0',
      trace_id: 'trace-e2e-01',
      claim_basis: 'model_self_reported',
      created_at: '2026-12-07T14:10:00Z',
      bindings: [
        {
          asset_id: 'asset:release-governance-demo',
          asset_version: '1.0.0',
          artifact_digest: digest1,
          request_id: read1.json.request_id,
          loaded_judgment_ids: read1.json.loaded_judgment_ids,
        },
      ],
      events: [
        {
          event_id: 'ev-override-1',
          disposition: 'overridden_by_live_fact',
          asset_id: 'asset:release-governance-demo',
          artifact_digest: digest1,
          judgment_ids: ['j:pin-runtime-floor'],
          delta_summary: 'Used Node 22 bundled Chromium zlib 1.3.1 instead of Homebrew dynamic zlib 1.2.12.',
          live_fact: 'Homebrew Node links system zlib 1.2.12, diverging from CI actions/setup-node zlib 1.3.1.',
        },
        {
          event_id: 'ev-gap-2',
          disposition: 'gap',
          asset_id: 'asset:release-governance-demo',
          artifact_digest: digest1,
          judgment_ids: [],
          delta_summary: 'Verify bundled runtime zlib parity before signing release candidate digests.',
          counterexample: 'Candidate tarball SHA computed under Homebrew Node 26 failed exact-artifact check in CI Node 22.',
        },
      ],
    };
    const tracePath = path.join(dir, 'attribution.json');
    fs.writeFileSync(tracePath, JSON.stringify(traceObj, null, 2) + '\n');

    const attrOk = await invoke(['attribution-check', tracePath, '--receipt', receiptPath]);
    assert.equal(attrOk.code, 0, attrOk.text);
    assert.equal(attrOk.json.status, 'valid');
    assert.equal(attrOk.json.receipt_verified, true);
    assert.equal(attrOk.json.actionable_event_count, 2);

    const attrHuman = await invoke(['attribution-check', tracePath, '--receipt', receiptPath, '--format', 'human']);
    assert.equal(attrHuman.code, 0);
    assert.match(attrHuman.text, /Attribution check: VALID/);

    // Negative check: citing an unread judgment ID fails closed
    const badTracePath = path.join(dir, 'bad-attribution.json');
    const badTrace = structuredClone(traceObj);
    badTrace.events[0].judgment_ids = ['j:unread-ghost'];
    fs.writeFileSync(badTracePath, JSON.stringify(badTrace, null, 2) + '\n');
    const attrBad = await invoke(['attribution-check', badTracePath, '--receipt', receiptPath]);
    assert.equal(attrBad.code, 1);
    assert.equal(attrBad.json.status, 'invalid');

    // 4. Pack proposal sidecar (0o600) and run proposal-check
    const proposalPath = path.join(dir, 'proposal.json');
    const packRes = await invoke([
      'proposal-pack',
      '--from-attribution', tracePath,
      '--receipt', receiptPath,
      '--output', proposalPath,
    ]);
    assert.equal(packRes.code, 0, packRes.text);
    assert.equal(packRes.json.status, 'saved');
    assert.equal(packRes.json.proposal_count, 1);
    assert.equal(fs.statSync(proposalPath).mode & 0o777, 0o600);

    const propCheck = await invoke(['proposal-check', proposalPath]);
    assert.equal(propCheck.code, 0, propCheck.text);
    assert.equal(propCheck.json.status, 'valid');
    assert.equal(propCheck.json.operation_count, 2);

    const propHuman = await invoke(['proposal-check', proposalPath, '--format', 'human']);
    assert.equal(propHuman.code, 0);
    assert.match(propHuman.text, /Proposal check: VALID/);

    // 4b. Multi-asset directory output & zero-actionable-events exit 0 behavior
    const noopTracePath = path.join(dir, 'noop-attribution.json');
    const noopTrace = {
      ...traceObj,
      trace_id: 'trace-noop-01',
      events: [
        {
          event_id: 'ev-noop-1',
          disposition: 'no_op',
          asset_id: 'asset:release-governance-demo',
          artifact_digest: digest1,
          judgment_ids: ['j:pin-runtime-floor'],
        },
      ],
    };
    fs.writeFileSync(noopTracePath, JSON.stringify(noopTrace, null, 2) + '\n');
    const noopPack = await invoke([
      'proposal-pack',
      '--from-attribution', noopTracePath,
      '--receipt', receiptPath,
      '--output', path.join(dir, 'noop-proposal.json'),
    ]);
    assert.equal(noopPack.code, 0, noopPack.text);
    assert.equal(noopPack.json.status, 'no_actionable_events');
    assert.equal(noopPack.json.proposal_count, 0);
    assert.equal(fs.existsSync(path.join(dir, 'noop-proposal.json')), false);

    const multiDir = path.join(dir, 'proposals-out');
    const dirPack = await invoke([
      'proposal-pack',
      '--from-attribution', tracePath,
      '--receipt', receiptPath,
      '--output', multiDir,
    ]);
    assert.equal(dirPack.code, 0, dirPack.text);
    assert.equal(dirPack.json.status, 'saved');
    assert.equal(dirPack.json.outputs.length, 1);
    assert.equal(fs.statSync(dirPack.json.outputs[0].file).mode & 0o777, 0o600);

    // 5. Apply proposal directly via `kdna draft-patch` (plus asset mismatch refusal check)
    const mismatchedDraftPath = path.join(dir, 'other.draft.json');
    fs.writeFileSync(mismatchedDraftPath, JSON.stringify(makeBaseDraft({ slug: 'wrong-target' }), null, 2) + '\n');
    const mismatchPatch = await invoke([
      'draft-patch', mismatchedDraftPath,
      '--patch', proposalPath,
      '--output', path.join(dir, 'should-not-exist.json'),
    ]);
    assert.equal(mismatchPatch.code, 1);
    assert.equal(mismatchPatch.json.code, 'KDNA_PROPOSAL_ASSET_MISMATCH');

    const exportedDraftPath = path.join(dir, 'exported.draft.json');
    const expRes = await invoke(['export-draft', livePath, '--output', exportedDraftPath, '--allow-source']);
    assert.equal(expRes.code, 0, expRes.text);

    const patchedDraftPath = path.join(dir, 'v1.1.0.draft.json');
    const patchRes = await invoke([
      'draft-patch', exportedDraftPath,
      '--patch', proposalPath,
      '--output', patchedDraftPath,
    ]);
    assert.equal(patchRes.code, 0, patchRes.text);
    assert.equal(patchRes.json.status, 'saved');
    assert.ok(typeof patchRes.json.applied_proposal_id === 'string' && patchRes.json.applied_proposal_id.length > 0);
    assert.equal(patchRes.json.judgment_count, 3);

    // Bump version to 1.1.0 and compile candidate .kdna
    const nextDraft = JSON.parse(fs.readFileSync(patchedDraftPath, 'utf8'));
    assert.ok(nextDraft.judgments.find(j => j.id === 'j:pin-runtime-floor').boundaries.some(b => b.includes('Live-fact boundary')));
    const addedJ = nextDraft.judgments.find(j => j.id !== 'j:pin-runtime-floor' && j.id !== 'j:require-immutable-backup');
    assert.ok(addedJ);
    nextDraft.asset.version = '1.1.0';
    fs.writeFileSync(patchedDraftPath, JSON.stringify(nextDraft, null, 2) + '\n');

    const candidate2Path = path.join(dir, 'candidate-1.1.0.kdna');
    const c2 = await invoke(['create', '--draft', patchedDraftPath, '--output', candidate2Path, '--allow-create']);
    assert.equal(c2.code, 0, c2.text);
    const digest2 = sha256Prefixed(candidate2Path);

    // 6. Test negative activation gates BEFORE switching live.kdna
    // 6a. Wrong --expect-a -> KDNA_ACTIVATE_EXPECT_MISMATCH
    const wrongExpect = await invoke([
      'activate', candidate2Path,
      '--target', livePath,
      '--expect-a', 'sha256:' + '0'.repeat(64),
    ]);
    assert.equal(wrongExpect.code, 1);
    assert.equal(wrongExpect.json.code, 'KDNA_ACTIVATE_EXPECT_MISMATCH');
    assert.equal(sha256Prefixed(livePath), digest1);

    // 6b. Lock contention -> KDNA_ACTIVATE_LOCKED (and existing lockfile preserved)
    const lockPath = `${livePath}.lock`;
    fs.writeFileSync(lockPath, '{"pid":99999}\n', { mode: 0o600 });
    const lockedRes = await invoke(['activate', candidate2Path, '--target', livePath]);
    assert.equal(lockedRes.code, 1);
    assert.equal(lockedRes.json.code, 'KDNA_ACTIVATE_LOCKED');
    assert.equal(fs.existsSync(lockPath), true);
    fs.unlinkSync(lockPath);

    // 6c. Lineage mismatch -> KDNA_ACTIVATE_LINEAGE_MISMATCH
    const alienDraftPath = path.join(dir, 'alien.draft.json');
    const alienKdnaPath = path.join(dir, 'alien.kdna');
    fs.writeFileSync(alienDraftPath, JSON.stringify(makeBaseDraft({
      assetUid: '99999999-8888-4777-8666-555555555555',
      version: '2.0.0',
    }), null, 2) + '\n');
    assert.equal((await invoke(['create', '--draft', alienDraftPath, '--output', alienKdnaPath, '--allow-create'])).code, 0);
    const lineageFail = await invoke(['activate', alienKdnaPath, '--target', livePath]);
    assert.equal(lineageFail.code, 1);
    assert.equal(lineageFail.json.code, 'KDNA_ACTIVATE_LINEAGE_MISMATCH');

    // 6d. Same-version without --allow-same-version -> KDNA_ACTIVATE_VERSION_NOT_MONOTONIC
    const nonMonotonic = await invoke(['activate', built1Path, '--target', livePath]);
    assert.equal(nonMonotonic.code, 1);
    assert.equal(nonMonotonic.json.code, 'KDNA_ACTIVATE_VERSION_NOT_MONOTONIC');

    // 7. Activate candidate 1.1.0 with --expect-a <digest1>
    const act2 = await invoke([
      'activate', candidate2Path,
      '--target', livePath,
      '--expect-a', digest1,
    ]);
    assert.equal(act2.code, 0, act2.text);
    assert.equal(act2.json.status, 'activated');
    assert.equal(act2.json.target.artifact_digest, digest2);
    assert.equal(act2.json.target.asset_version, '1.1.0');
    assert.equal(sha256Prefixed(livePath), digest2);
    assert.equal(fs.existsSync(lockPath), false);

    // Verify immutable 0o400 backup in .kdna-archive
    const archived1Path = act2.json.previous.archived_to;
    assert.ok(archived1Path.includes('.kdna-archive'));
    assert.equal(fs.existsSync(archived1Path), true);
    assert.equal(fs.statSync(archived1Path).mode & 0o777, 0o400);
    assert.equal(sha256Prefixed(archived1Path), digest1);
    assert.equal(act2.json.diff_summary.added_judgments, 1);
    assert.equal(act2.json.diff_summary.modified_judgments, 1);

    // 8. Rollback via `kdna activate --restore <archived1Path> --target live.kdna --expect-a <digest2>`
    const restored = await invoke([
      'activate',
      '--restore', archived1Path,
      '--target', livePath,
      '--expect-a', digest2,
      '--format', 'human',
    ]);
    assert.equal(restored.code, 0, restored.text);
    assert.match(restored.text, /Restored asset:release-governance-demo@1\.0\.0/);
    assert.equal(sha256Prefixed(livePath), digest1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna activate supports password-protected assets including passphrase rotation across sided flags', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-activate-prot-'));
  try {
    const d1 = path.join(dir, 'd1.json');
    const d2 = path.join(dir, 'd2.json');
    const plain1 = path.join(dir, 'p1.kdna');
    const plain2 = path.join(dir, 'p2.kdna');
    const prot1 = path.join(dir, 'prot1.kdna');
    const prot2 = path.join(dir, 'prot2.kdna');
    const live = path.join(dir, 'live-protected.kdna');

    fs.writeFileSync(d1, JSON.stringify(makeBaseDraft({ version: '1.0.0' }), null, 2) + '\n');
    fs.writeFileSync(d2, JSON.stringify(makeBaseDraft({ version: '1.1.0' }), null, 2) + '\n');
    assert.equal((await invoke(['create', '--draft', d1, '--output', plain1, '--allow-create'])).code, 0);
    assert.equal((await invoke(['create', '--draft', d2, '--output', plain2, '--allow-create'])).code, 0);

    process.env.KDNA_PW_OLD = 'old-secret-pass-01';
    process.env.KDNA_PW_NEW = 'new-secret-pass-02';
    try {
      assert.equal((await invoke(['protect', plain1, '--output', prot1, '--password-env', 'KDNA_PW_OLD'])).code, 0);
      assert.equal((await invoke(['protect', plain2, '--output', prot2, '--password-env', 'KDNA_PW_NEW'])).code, 0);

      const boot = await invoke(['activate', prot1, '--target', live, '--password-env', 'KDNA_PW_OLD']);
      assert.equal(boot.code, 0, boot.text);

      // Rotate passphrase on live swap: --left-password-env unlocks existing target, --right-password-env unlocks incoming candidate
      const swap = await invoke([
        'activate', prot2,
        '--target', live,
        '--left-password-env', 'KDNA_PW_OLD',
        '--right-password-env', 'KDNA_PW_NEW',
      ]);
      assert.equal(swap.code, 0, swap.text);
      assert.equal(swap.json.status, 'activated');
      assert.equal(swap.json.target.asset_version, '1.1.0');
    } finally {
      delete process.env.KDNA_PW_OLD;
      delete process.env.KDNA_PW_NEW;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna read --max-inline-brake-hops folds >=2-hop transitive brakes on dense 15-judgment cascade while keeping 1-hop inline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-hop-fold-'));
  try {
    // 15 judgments, 26 mandatory closure edges:
    // hop 0: j01
    // hop 1 (2 judgments, 2 edges -> j01): j02, j03
    // hop 2 (6 judgments, 12 edges -> j02 & j03): j04..j09
    // hop 3 (6 judgments, 12 edges -> j04 & j05): j10..j15
    const judgments = [];
    const relationships = [];
    for (let i = 1; i <= 15; i++) {
      const id = `j${String(i).padStart(2, '0')}`;
      const j = {
        id,
        focus: `Judgment ${id} operational brake rule`,
        statement: `Enforce operational invariant ${id} before proceeding with deployment.`,
        applies_when: `When evaluating stage ${id} in the deployment pipeline.`,
        reasons: [`Operational reason for ${id}.`],
        boundaries: [`Does not apply outside stage ${id}.`],
        method: {
          term: 'observation',
          summary: `Stage ${id} requires explicit verification before downstream stages run.`,
        },
      };
      if (i === 2 || i === 3) {
        relationships.push({ kind: 'qualify', from: id, to: 'j01', statement: `${id} directly qualifies j01 at hop 1.` });
      } else if (i >= 4 && i <= 9) {
        relationships.push(
          { kind: 'qualify', from: id, to: 'j02', statement: `${id} qualifies j02 at hop 2.` },
          { kind: 'qualify', from: id, to: 'j03', statement: `${id} qualifies j03 at hop 2.` },
        );
      } else if (i >= 10 && i <= 15) {
        relationships.push(
          { kind: 'qualify', from: id, to: 'j04', statement: `${id} qualifies j04 at hop 3.` },
          { kind: 'qualify', from: id, to: 'j05', statement: `${id} qualifies j05 at hop 3.` },
        );
      }
      judgments.push(j);
    }
    const draft = {
      format: 'kdna.draft/1',
      asset: {
        id: 'dense-cascade-15',
        version: '1.0.0',
        language: 'en',
        title: 'Dense 15-Judgment 26-Edge Cascade Fixture',
        summary: 'Synthetic 3-hop mandatory brake closure fixture.',
        license: { identifier: 'Apache-2.0' },
      },
      highest_question: 'How does hop folding bound multi-hop brake cascades without hiding existence?',
      scope: 'Synthetic hop-folding test scope.',
      boundaries: ['Synthetic test fixture only.'],
      misuse: ['Do not use outside automated tests.'],
      actors: [{ id: 'author', name: 'Synthetic Test' }],
      judgments,
      relationships,
    };
    const draftPath = path.join(dir, 'cascade.draft.json');
    const kdnaPath = path.join(dir, 'cascade.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2) + '\n');
    const created = await invoke(['create', '--draft', draftPath, '--output', kdnaPath, '--allow-create']);
    assert.equal(created.code, 0, created.text);

    // Default read --compact preserves 100% full mandatory closure (1 selected + 14 related = 15 loaded)
    const fullRead = await invoke([
      'read', kdnaPath,
      '--mode', 'exact_selection',
      '--judgment-id', 'j01',
      '--compact',
      '--allow-read',
    ]);
    assert.equal(fullRead.code, 0, fullRead.text);
    assert.equal(fullRead.json.judgments.length, 1);
    assert.equal(fullRead.json.related_judgments.length, 14);
    assert.equal(fullRead.json.loaded_judgment_ids.length, 15);
    assert.equal(fullRead.json.folded_transitive_judgments, undefined);

    // Check argument validation on invalid hop count
    const badHops = await invoke([
      'read', kdnaPath,
      '--mode', 'exact_selection',
      '--judgment-id', 'j01',
      '--max-inline-brake-hops', '0',
      '--allow-read',
    ]);
    assert.equal(badHops.code, 2);

    const readPkg = require('@aikdna/kdna-read/package.json');
    assert.equal(readPkg.version, '0.13.10');

    // One-shot --compact --max-inline-brake-hops 1 (Read 0.13.10)
    const folded = await invoke([
      'read', kdnaPath,
      '--mode', 'exact_selection',
      '--judgment-id', 'j01',
      '--compact',
      '--max-inline-brake-hops', '1',
      '--allow-read',
    ]);
    assert.equal(folded.code, 0, folded.text);
    assert.deepEqual(folded.json.judgments.map(j => j.id), ['j01']);
    assert.deepEqual(folded.json.related_judgments.map(j => j.id), ['j02', 'j03']);
    assert.deepEqual(folded.json.loaded_judgment_ids, ['j01', 'j02', 'j03']);
    assert.equal(Array.isArray(folded.json.folded_transitive_judgments), true);
    assert.equal(folded.json.folded_transitive_judgments.length, 12);
    for (const stub of folded.json.folded_transitive_judgments) {
      assert.ok(typeof stub.id === 'string' && stub.id.length > 0);
      assert.ok(stub.hop >= 2);
    }

    // Byte reduction check (>40% smaller than full inline 15-judgment closure)
    assert.ok(
      Buffer.byteLength(folded.text, 'utf8') < Buffer.byteLength(fullRead.text, 'utf8') * 0.60,
      `Expected folded compact bytes (${Buffer.byteLength(folded.text)}) < 60% of full (${Buffer.byteLength(fullRead.text)})`,
    );

    // Human format renders Folded transitive judgments stub list
    const foldedHuman = await invoke([
      'read', kdnaPath,
      '--mode', 'exact_selection',
      '--judgment-id', 'j01',
      '--max-inline-brake-hops', '1',
      '--format', 'human',
      '--allow-read',
    ]);
    assert.equal(foldedHuman.code, 0, foldedHuman.text);
    assert.match(foldedHuman.text, /Folded transitive judgments \(12/);

    // Session directive `max_inline_brake_hops: 1`
    const sessReq = JSON.stringify({
      request_id: 'sess-hop-1',
      tuple: require('../public-contract-binding.json').tuple,
      budget_bytes: 1000000,
      mode: 'exact_selection',
      selection: { asset_id: 'asset:dense-cascade-15', asset_version: '1.0.0', judgment_ids: ['j01'] },
      handle: null,
      compact: true,
      max_inline_brake_hops: 1,
    }) + '\n';
    const sessRes = await invoke(['read', kdnaPath, '--session', '--allow-read'], { input: sessReq });
    assert.equal(sessRes.code, 0, sessRes.text);
    assert.deepEqual(sessRes.json.loaded_judgment_ids, ['j01', 'j02', 'j03']);
    assert.equal(sessRes.json.folded_transitive_judgments.length, 12);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
