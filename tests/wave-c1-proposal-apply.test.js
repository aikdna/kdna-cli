'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const {
  validateProposalEnvelope,
  stripProposalControlChars,
  scanAndSanitizeProposalControlChars,
  assessProposalHighRisk,
} = require('../src/sidecars.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_BIN = path.join(REPO_ROOT, 'src', 'cli.js');

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: 'utf8',
    ...opts,
  });
}

function sha256File(filePath) {
  return 'sha256:' + createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeTempFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-proposal-apply-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const draftPath = path.join(dir, 'sample.draft.json');
  const assetPath = path.join(dir, 'sample.kdna');
  const initRes = runCli(['init', '--example', '--output', draftPath]);
  assert.equal(initRes.status, 0, initRes.stdout + initRes.stderr);
  const draft = JSON.parse(fs.readFileSync(draftPath, 'utf8'));
  draft.judgments.push({
    id: 'main:second',
    focus: 'When sequencing a street set, should tonal rhythm beat strict chronology?',
    statement: 'Sequence candid street frames by visual rhythm and light cadence rather than raw shutter timestamp order.',
    applies_when: 'Building a 12-frame personal street photography sequence from one afternoon walk.',
    boundaries: 'Keep chronological order when documenting a single continuous news or event timeline.',
    answer_kind: 'preference',
    method: 'feeling',
  });
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2) + '\n', 'utf8');
  const createRes = runCli(['create', '--draft', draftPath, '--output', assetPath]);
  assert.equal(createRes.status, 0, createRes.stdout + createRes.stderr);
  const digest = sha256File(assetPath);
  return { dir, draftPath, assetPath, draft, digest };
}

test('unit: sidecars Bidi/Unicode Tag scanner, deep confirmation_record ban, and high-risk assessment', () => {
  const hiddenTag = '\u{E0001}\u{E0049}\u{E0047}\u{E007F}';
  assert.equal(stripProposalControlChars(`Clean\u202E${hiddenTag}\u2066\u200F\u061C\u200B\uFEFF\x07\r text\n\tkept`), 'Clean text\n\tkept');

  // Zero-width space / BOM key collision must also fail closed
  assert.throws(
    () => scanAndSanitizeProposalControlChars(JSON.parse('{"statement":"SAFE","state\\u200Bment":"EVIL"}')),
    (err) => err && err.code === 'KDNA_PROPOSAL_KEY_COLLISION',
  );
  assert.throws(
    () => scanAndSanitizeProposalControlChars(JSON.parse('{"statement":"SAFE","state\\uFEFFment":"EVIL"}')),
    (err) => err && err.code === 'KDNA_PROPOSAL_KEY_COLLISION',
  );

  const scan = scanAndSanitizeProposalControlChars({
    summary: `Safe${hiddenTag} summary`,
    nested: [{ note: 'A\u202EB' }],
  });
  assert.equal(scan.sanitized_control_chars, true);
  assert.equal(scan.stripped_count, 5);
  assert.equal(scan.sanitized.summary, 'Safe summary');
  assert.equal(scan.sanitized.nested[0].note, 'AB');
  assert.equal(Object.getPrototypeOf(scan.sanitized), null, 'sanitized object must use null prototype');
  assert.equal(Object.getPrototypeOf(scan.sanitized.nested[0]), null, 'nested sanitized object must use null prototype');

  // Normalized key collision must fail closed (never overwrite)
  assert.throws(
    () => scanAndSanitizeProposalControlChars(JSON.parse('{"statement":"SAFE","state\\u200Ement":"EVIL"}')),
    (err) => err && err.code === 'KDNA_PROPOSAL_KEY_COLLISION',
  );
  assert.throws(
    () => scanAndSanitizeProposalControlChars(JSON.parse(`{"statement":"SAFE","state${hiddenTag}ment":"EVIL"}`)),
    (err) => err && err.code === 'KDNA_PROPOSAL_KEY_COLLISION',
  );

  // Bidi/Tag/case-obfuscated banned keys must fail closed in sanitizer
  for (const badProtoJson of [
    '{"__pro\\u200Eto__":{"polluted":true}}',
    '{"__PROTO__":{"polluted":true}}',
    `{"Con${hiddenTag}structor":{}}`,
    '{"PRO\\u202ETOTYPE":{}}',
  ]) {
    assert.throws(
      () => scanAndSanitizeProposalControlChars(JSON.parse(badProtoJson)),
      (err) => err && err.code === 'KDNA_PROPOSAL_FORBIDDEN_KEY',
    );
  }
  for (const badConfJson of [
    '{"confir\\u200Emation_record":{"approved":true}}',
    '{"CONFIRMATION_RECORD":{"approved":true}}',
    '{"Confirmation_Record":{"approved":true}}',
  ]) {
    assert.throws(
      () => scanAndSanitizeProposalControlChars(JSON.parse(badConfJson)),
      (err) => err && err.code === 'KDNA_PROPOSAL_FORBIDDEN_CONFIRMATION',
    );
  }

  // Deeply nested confirmation_record (depth 7) is still strictly rejected
  const deepConf = {
    schema: 'kdna.proposal/1.0.0',
    proposal_id: 'prop-deep-conf',
    base_asset: { asset_id: 'demo', asset_version: '1.0.0', artifact_digest: 'sha256:' + 'a'.repeat(64) },
    provenance: { source_label: 'agent_suggested' },
    auto_apply_allowed: false,
    summary: 'Deep confirmation smuggling',
    operations: [{
      op: 'update',
      id: 'j1',
      changes: { a: { b: { c: { d: { e: { f: { confirmation_record: { approved: true } } } } } } } },
    }],
  };
  const checked = validateProposalEnvelope(deepConf);
  assert.equal(checked.status, 'invalid');
  assert.ok(checked.diagnostics.some(d => d.code === 'forbidden_confirmation_record'));

  // Depth 22 nesting MUST fail closed (never silently skipped!)
  let depth22 = { confirmation_record: { approved: true } };
  for (let i = 0; i < 22; i += 1) depth22 = { nest: depth22 };
  const depthChecked = validateProposalEnvelope({
    ...deepConf,
    proposal_id: 'prop-depth-22',
    operations: [{ op: 'update', id: 'j1', changes: depth22 }],
  });
  assert.equal(depthChecked.status, 'invalid');
  assert.ok(depthChecked.diagnostics.some(d => d.code === 'nesting_depth_exceeded'));

  // Depth-7 oversized 9,000-char string MUST fail closed with field_too_long (not skipped at depth > 6)
  const depth7Long = {
    a: { b: { c: { d: { e: { f: { g: 'X'.repeat(9000) } } } } } },
  };
  const depth7Checked = validateProposalEnvelope({
    ...deepConf,
    proposal_id: 'prop-depth7-long',
    operations: [{ op: 'update', id: 'j1', changes: depth7Long }],
  });
  assert.equal(depth7Checked.status, 'invalid');
  assert.ok(depth7Checked.diagnostics.some(d => d.code === 'field_too_long'), 'depth-7 9,000-char string must fail closed with field_too_long');

  // Case & Bidi/Tag bypasses for confirmation_record rejected by standalone validateProposalEnvelope
  for (const variantKey of ['CONFIRMATION_RECORD', 'Confirmation_Record', 'confir\u200Emation_record', `confir${hiddenTag}mation_record`]) {
    const resNested = validateProposalEnvelope({
      ...deepConf,
      proposal_id: 'prop-case-nested',
      operations: [{ op: 'update', id: 'j1', changes: { [variantKey]: { approved: true } } }],
    });
    assert.equal(resNested.status, 'invalid', `${variantKey} nested must fail closed`);
    assert.ok(resNested.diagnostics.some(d => d.code === 'forbidden_confirmation_record'), `${variantKey} must report forbidden_confirmation_record`);

    const resTop = validateProposalEnvelope({
      ...deepConf,
      proposal_id: 'prop-case-top',
      [variantKey]: { approved: true },
      operations: [{ op: 'update', id: 'j1', changes: { statement: 'ok' } }],
    });
    assert.equal(resTop.status, 'invalid', `${variantKey} top-level must fail closed`);
    assert.ok(resTop.diagnostics.some(d => d.code === 'forbidden_confirmation_record'), `${variantKey} top-level must report forbidden_confirmation_record`);
  }

  // Standalone validateProposalEnvelope also rejects normalized key collisions & obfuscated proto keys
  const dupKeyRes = validateProposalEnvelope({
    ...deepConf,
    proposal_id: 'prop-dup-norm',
    operations: [{ op: 'update', id: 'j1', changes: JSON.parse('{"statement":"SAFE","state\\u200Ement":"EVIL"}') }],
  });
  assert.equal(dupKeyRes.status, 'invalid');
  assert.ok(dupKeyRes.diagnostics.some(d => d.code === 'duplicate_normalized_key'));

  const protoKeyRes = validateProposalEnvelope({
    ...deepConf,
    proposal_id: 'prop-obf-proto',
    operations: [{ op: 'update', id: 'j1', changes: JSON.parse('{"__pro\\u200Eto__":{"polluted":true}}') }],
  });
  assert.equal(protoKeyRes.status, 'invalid');
  assert.ok(protoKeyRes.diagnostics.some(d => d.code === 'forbidden_proto_key'));

  // High-risk rules (including lifecycle on BOTH update and add)
  assert.equal(assessProposalHighRisk({ operations: [{ op: 'update', id: 'j1', changes: { statement: 'ok' } }] }).is_high_risk, false);
  assert.ok(assessProposalHighRisk({ operations: [{ op: 'remove', id: 'j1' }] }).reasons.includes('op_remove'));
  assert.ok(assessProposalHighRisk({ operations: [{ op: 'withdraw', id: 'j1' }] }).reasons.includes('op_withdraw'));
  assert.ok(assessProposalHighRisk({
    operations: [
      { op: 'update', id: 'j1', changes: { statement: 'a' } },
      { op: 'update', id: 'j2', changes: { statement: 'b' } },
    ],
  }).reasons.includes('multiple_operations'));
  for (const field of ['boundaries', 'exceptions', 'misuse', 'conflict', 'qualify', 'calibration', 'lifecycle']) {
    const r = assessProposalHighRisk({
      operations: [{ op: 'update', id: 'j1', changes: { [field]: ['x'] } }],
    });
    assert.equal(r.is_high_risk, true, `field ${field} must trigger high-risk`);
    assert.equal(r.touches_brake_field, true, `field ${field} must set touches_brake_field`);
  }
  const addLifecycle = assessProposalHighRisk({
    operations: [{ op: 'add', judgment: { id: 'j-new', statement: 'Added', lifecycle: { status: 'deprecated' } } }],
  });
  assert.equal(addLifecycle.is_high_risk, true);
  assert.equal(addLifecycle.touches_brake_field, true);
  assert.ok(addLifecycle.reasons.includes('touches_brake_field:lifecycle'));
  const calRole = assessProposalHighRisk({
    operations: [{ op: 'update', id: 'j1', append_reasons: [{ statement: 'Calibrated limit', role: 'calibration' }] }],
  });
  assert.equal(calRole.is_high_risk, true);
  assert.ok(calRole.reasons.includes('touches_brake_field:calibration'));
});

test('E2E: propose -> proposal-check -> proposal-apply (default dry-run, zero disk mutation) -> --apply --output -> lint', (t) => {
  const { dir, draftPath, assetPath, draft, digest } = makeTempFixture(t);
  const firstJudgment = draft.judgments[0];
  const proposalPath = path.join(dir, 'refine.proposal.json');
  const nextDraftPath = path.join(dir, 'next.draft.json');
  const draftBeforeBytes = fs.readFileSync(draftPath);

  // 1. Create proposal with kdna propose
  const propRes = runCli([
    'propose',
    '--asset', assetPath,
    '--op', 'update',
    '--judgment-id', firstJudgment.id,
    '--statement', `${firstJudgment.statement} Verify staging output before promoting.`,
    '--summary', 'Clarify verification wording on primary judgment',
    '--output', proposalPath,
  ]);
  assert.equal(propRes.status, 0, propRes.stdout + propRes.stderr);

  // 2. Validate with kdna proposal-check
  const checkRes = runCli(['proposal-check', proposalPath]);
  assert.equal(checkRes.status, 0, checkRes.stdout + checkRes.stderr);
  assert.equal(JSON.parse(checkRes.stdout).status, 'valid');

  // 3. Default kdna proposal-apply runs strictly as --dry-run (written=false, zero disk mutation)
  const dryRes = runCli([
    'proposal-apply', draftPath,
    '--proposal', proposalPath,
    '--base-asset', assetPath,
    '--expected-digest', digest,
  ]);
  assert.equal(dryRes.status, 0, dryRes.stdout + dryRes.stderr);
  const dryJson = JSON.parse(dryRes.stdout);
  assert.equal(dryJson.status, 'dry_run');
  assert.equal(dryJson.written, false);
  assert.equal(dryJson.verified_digest, digest);
  assert.equal(dryJson.sanitized_control_chars, false);
  assert.equal(dryJson.high_risk.is_high_risk, false);
  assert.equal(dryJson.auto_apply_allowed, false);
  assert.ok(Array.isArray(dryJson.diff_preview) && dryJson.diff_preview.length === 1);
  assert.deepEqual(fs.readFileSync(draftPath), draftBeforeBytes, 'default dry-run must never mutate draft');
  assert.equal(fs.existsSync(nextDraftPath), false);

  // Passing --output without --apply is refused so callers never assume disk was written
  const noApplyOut = runCli(['proposal-apply', draftPath, '--proposal', proposalPath, '--output', nextDraftPath]);
  assert.equal(noApplyOut.status, 2);
  assert.equal(fs.existsSync(nextDraftPath), false);

  // Passing --apply without --output or --in-place is refused
  const applyNoTarget = runCli(['proposal-apply', draftPath, '--proposal', proposalPath, '--apply']);
  assert.equal(applyNoTarget.status, 2);

  // Passing both --apply and --dry-run is refused
  const conflictApplyDry = runCli(['proposal-apply', draftPath, '--proposal', proposalPath, '--apply', '--dry-run', '--output', nextDraftPath]);
  assert.equal(conflictApplyDry.status, 2);

  // 4. Explicit --apply --output --auto-lineage writes next draft cleanly
  const applyRes = runCli([
    'proposal-apply', draftPath,
    '--proposal', proposalPath,
    '--base-asset', assetPath,
    '--apply',
    '--auto-lineage',
    '--output', nextDraftPath,
  ]);
  assert.equal(applyRes.status, 0, applyRes.stdout + applyRes.stderr);
  const applyJson = JSON.parse(applyRes.stdout);
  assert.equal(applyJson.status, 'saved');
  assert.equal(applyJson.written, true);
  assert.equal(applyJson.output.file, nextDraftPath);
  assert.ok(applyJson.auto_lineage_added, 'auto-lineage should record prior version');
  assert.equal(fs.existsSync(nextDraftPath), true);
  assert.deepEqual(fs.readFileSync(draftPath), draftBeforeBytes, '--output must keep original draft intact');

  // 5. Resulting draft passes kdna lint cleanly
  const lintRes = runCli(['lint', nextDraftPath]);
  assert.equal(lintRes.status, 0, lintRes.stdout + lintRes.stderr);

  // 6. --apply --in-place updates target draft atomically and refuses symlinks
  const inPlaceDraft = path.join(dir, 'inplace.draft.json');
  fs.copyFileSync(draftPath, inPlaceDraft);
  const inPlaceRes = runCli([
    'proposal-apply', inPlaceDraft,
    '--proposal', proposalPath,
    '--apply', '--in-place', '--auto-lineage',
  ]);
  assert.equal(inPlaceRes.status, 0, inPlaceRes.stdout + inPlaceRes.stderr);
  assert.equal(JSON.parse(inPlaceRes.stdout).in_place, true);

  const symDraft = path.join(dir, 'sym.draft.json');
  fs.symlinkSync(draftPath, symDraft);
  const symRes = runCli([
    'proposal-apply', symDraft,
    '--proposal', proposalPath,
    '--apply', '--in-place',
  ]);
  assert.equal(symRes.status, 1);
  assert.equal(JSON.parse(symRes.stdout).code, 'KDNA_IN_PLACE_SYMLINK_REFUSED');

  // 7. --apply --output ALSO refuses symlinked parent directory and symlinked output path (zero writes!)
  const realTargetDir = path.join(dir, 'real-out-dir');
  fs.mkdirSync(realTargetDir);
  const symParentDir = path.join(dir, 'sym-out-dir');
  fs.symlinkSync(realTargetDir, symParentDir);
  const symOutViaDir = path.join(symParentDir, 'escaped.draft.json');
  const symOutDirRes = runCli([
    'proposal-apply', draftPath,
    '--proposal', proposalPath,
    '--apply', '--output', symOutViaDir,
  ]);
  assert.equal(symOutDirRes.status, 1);
  assert.equal(JSON.parse(symOutDirRes.stdout).code, 'KDNA_IN_PLACE_SYMLINK_REFUSED');
  assert.equal(fs.existsSync(path.join(realTargetDir, 'escaped.draft.json')), false, 'must not write through symlinked parent dir');

  const symOutFile = path.join(dir, 'sym-out.draft.json');
  fs.symlinkSync(path.join(realTargetDir, 'dangling-target.draft.json'), symOutFile);
  const symOutFileRes = runCli([
    'proposal-apply', draftPath,
    '--proposal', proposalPath,
    '--apply', '--output', symOutFile,
  ]);
  assert.equal(symOutFileRes.status, 1);
  assert.equal(JSON.parse(symOutFileRes.stdout).code, 'KDNA_IN_PLACE_SYMLINK_REFUSED');
  assert.equal(fs.existsSync(path.join(realTargetDir, 'dangling-target.draft.json')), false, 'must not write through symlinked output file');

  // 8. P0 regression: `sym-to-sub/../sibling/pwned.draft.json` with decoy sibling dir MUST NOT escape via lexical path.resolve collapse!
  const outerRoot = path.join(dir, 'outer');
  const outerSub = path.join(outerRoot, 'sub');
  const outerSibling = path.join(outerRoot, 'sibling');
  const decoySibling = path.join(dir, 'sibling');
  fs.mkdirSync(outerSub, { recursive: true });
  fs.mkdirSync(outerSibling, { recursive: true });
  fs.mkdirSync(decoySibling, { recursive: true });
  const symToSub = path.join(dir, 'sym-to-sub');
  fs.symlinkSync(outerSub, symToSub);
  const escapePath = `${symToSub}${path.sep}..${path.sep}sibling${path.sep}pwned.draft.json`;
  const escapeRes = runCli([
    'proposal-apply', draftPath,
    '--proposal', proposalPath,
    '--apply', '--output', escapePath,
  ]);
  assert.equal(escapeRes.status, 1, 'sym-to-sub/../sibling traversal must fail closed');
  assert.equal(JSON.parse(escapeRes.stdout).code, 'KDNA_IN_PLACE_SYMLINK_REFUSED');
  assert.equal(fs.existsSync(path.join(outerSibling, 'pwned.draft.json')), false, 'must NOT write into outer/sibling via kernel symlink traversal');
  assert.equal(fs.existsSync(path.join(decoySibling, 'pwned.draft.json')), false, 'must NOT write into decoy sibling dir either');
});

test('high-risk safety brakes block remove/withdraw/multi-op/brake-fields without --allow-high-risk and preserve draft-patch guards', (t) => {
  const { dir, draftPath, assetPath, draft, digest } = makeTempFixture(t);
  const firstId = draft.judgments[0].id;
  const secondId = draft.judgments[1].id;
  const outPath = path.join(dir, 'high-risk-out.draft.json');

  // A. Multiple operations proposal blocked without --allow-high-risk
  const multiPropPath = path.join(dir, 'multi.proposal.json');
  fs.writeFileSync(multiPropPath, JSON.stringify({
    schema: 'kdna.proposal/1.0.0',
    proposal_id: 'prop-multi-01',
    base_asset: { asset_id: draft.asset.id, asset_version: draft.asset.version, artifact_digest: digest },
    provenance: { source_label: 'agent_suggested', generator: 'test' },
    auto_apply_allowed: false,
    summary: 'Two updates in one proposal',
    operations: [
      { op: 'update', id: firstId, changes: { statement: `${draft.judgments[0].statement} Extra note A.` } },
      { op: 'update', id: secondId, changes: { statement: `${draft.judgments[1].statement} Extra note B.` } },
    ],
  }, null, 2));

  // Dry-run succeeds and flags high risk
  const multiDry = runCli(['proposal-apply', draftPath, '--proposal', multiPropPath]);
  assert.equal(multiDry.status, 0, multiDry.stdout);
  const multiDryJson = JSON.parse(multiDry.stdout);
  assert.equal(multiDryJson.high_risk.is_high_risk, true);
  assert.ok(multiDryJson.high_risk.reasons.includes('multiple_operations'));

  // --apply without --allow-high-risk is BLOCKED (zero disk writes)
  const multiBlocked = runCli(['proposal-apply', draftPath, '--proposal', multiPropPath, '--apply', '--output', outPath]);
  assert.equal(multiBlocked.status, 1);
  const multiBlockedJson = JSON.parse(multiBlocked.stdout);
  assert.equal(multiBlockedJson.code, 'KDNA_PROPOSAL_HIGH_RISK_BLOCKED');
  assert.equal(multiBlockedJson.written, false);
  assert.equal(fs.existsSync(outPath), false);

  // --apply WITH --allow-high-risk succeeds
  const multiAllowed = runCli(['proposal-apply', draftPath, '--proposal', multiPropPath, '--apply', '--allow-high-risk', '--output', outPath]);
  assert.equal(multiAllowed.status, 0, multiAllowed.stdout + multiAllowed.stderr);
  assert.equal(JSON.parse(multiAllowed.stdout).high_risk_override, true);
  assert.equal(fs.existsSync(outPath), true);

  // B. Brake-field edit (append_boundaries) blocked without --allow-high-risk
  const brakePropPath = path.join(dir, 'brake.proposal.json');
  const brakeOut = path.join(dir, 'brake-out.draft.json');
  const pBrake = runCli([
    'propose', '--asset', assetPath,
    '--op', 'update', '--judgment-id', firstId,
    '--append-boundary', 'Never skip staging verification.',
    '--output', brakePropPath,
  ]);
  assert.equal(pBrake.status, 0, pBrake.stdout + pBrake.stderr);
  const brakeBlocked = runCli(['proposal-apply', draftPath, '--proposal', brakePropPath, '--apply', '--output', brakeOut]);
  assert.equal(brakeBlocked.status, 1);
  assert.equal(JSON.parse(brakeBlocked.stdout).code, 'KDNA_PROPOSAL_HIGH_RISK_BLOCKED');
  assert.equal(fs.existsSync(brakeOut), false);

  const brakeOk = runCli(['proposal-apply', draftPath, '--proposal', brakePropPath, '--apply', '--allow-high-risk', '--output', brakeOut]);
  assert.equal(brakeOk.status, 0, brakeOk.stdout + brakeOk.stderr);

  // C. Remove op blocked by BOTH high-risk brake AND draft-patch G1 regression guard (--allow-shrink)
  const removePropPath = path.join(dir, 'remove.proposal.json');
  const removeOut = path.join(dir, 'remove-out.draft.json');
  const lastId = draft.judgments[draft.judgments.length - 1].id;
  fs.writeFileSync(removePropPath, JSON.stringify({
    schema: 'kdna.proposal/1.0.0',
    proposal_id: 'prop-remove-01',
    base_asset: { asset_id: draft.asset.id, asset_version: draft.asset.version, artifact_digest: digest },
    provenance: { source_label: 'agent_suggested', generator: 'test' },
    auto_apply_allowed: false,
    summary: 'Remove judgment',
    operations: [{ op: 'remove', id: lastId, reason: 'Retired', edge_disposition: 'drop_incident_edges', section_disposition: 'remove_from_section' }],
  }, null, 2));

  // Without --allow-shrink, draft-patch G1 guard blocks it
  const remGuardBlocked = runCli(['proposal-apply', draftPath, '--proposal', removePropPath, '--apply', '--allow-high-risk', '--output', removeOut]);
  assert.equal(remGuardBlocked.status, 1);
  assert.equal(JSON.parse(remGuardBlocked.stdout).code, 'KDNA_PATCH_REGRESSION_GUARD');
  assert.equal(fs.existsSync(removeOut), false);

  // With --allow-shrink (and --allow-drop-brake) but WITHOUT --allow-high-risk, high-risk brake still blocks it!
  const remHighRiskBlocked = runCli(['proposal-apply', draftPath, '--proposal', removePropPath, '--apply', '--allow-shrink', '--allow-drop-brake', '--output', removeOut]);
  assert.equal(remHighRiskBlocked.status, 1);
  assert.equal(JSON.parse(remHighRiskBlocked.stdout).code, 'KDNA_PROPOSAL_HIGH_RISK_BLOCKED');
  assert.equal(fs.existsSync(removeOut), false);

  // With BOTH --allow-high-risk and --allow-shrink / --allow-drop-brake, apply succeeds
  const remOk = runCli(['proposal-apply', draftPath, '--proposal', removePropPath, '--apply', '--allow-high-risk', '--allow-shrink', '--allow-drop-brake', '--output', removeOut]);
  assert.equal(remOk.status, 0, remOk.stdout + remOk.stderr);
  assert.equal(fs.existsSync(removeOut), true);
  // D. Withdraw op blocked without --allow-high-risk, succeeds with --allow-high-risk
  const withdrawPropPath = path.join(dir, 'withdraw.proposal.json');
  const withdrawOut = path.join(dir, 'withdraw-out.draft.json');
  fs.writeFileSync(withdrawPropPath, JSON.stringify({
    schema: 'kdna.proposal/1.0.0',
    proposal_id: 'prop-withdraw-01',
    base_asset: { asset_id: draft.asset.id, asset_version: draft.asset.version, artifact_digest: digest },
    provenance: { source_label: 'agent_suggested', generator: 'test' },
    auto_apply_allowed: false,
    summary: 'Withdraw second judgment',
    operations: [{ op: 'withdraw', id: lastId, reason: 'Superseded by new sequencing rubric.' }],
  }, null, 2));
  const withdrawBlocked = runCli(['proposal-apply', draftPath, '--proposal', withdrawPropPath, '--apply', '--output', withdrawOut]);
  assert.equal(withdrawBlocked.status, 1);
  assert.equal(JSON.parse(withdrawBlocked.stdout).code, 'KDNA_PROPOSAL_HIGH_RISK_BLOCKED');
  assert.equal(fs.existsSync(withdrawOut), false);
  const withdrawOk = runCli(['proposal-apply', draftPath, '--proposal', withdrawPropPath, '--apply', '--allow-high-risk', '--output', withdrawOut]);
  assert.equal(withdrawOk.status, 0, withdrawOk.stdout + withdrawOk.stderr);
  assert.equal(fs.existsSync(withdrawOut), true);

  // E. Lifecycle mutation via `changes.lifecycle` (object OR string) fails closed without --allow-high-risk
  for (const [label, lifecycleVal] of [
    ['withdrawn-obj', { status: 'withdrawn' }],
    ['deprecated-str', 'deprecated'],
  ]) {
    const lcProp = path.join(dir, `lifecycle-${label}.proposal.json`);
    const lcOut = path.join(dir, `lifecycle-${label}-out.draft.json`);
    fs.writeFileSync(lcProp, JSON.stringify({
      schema: 'kdna.proposal/1.0.0',
      proposal_id: `prop-lifecycle-${label}`,
      base_asset: { asset_id: draft.asset.id, asset_version: draft.asset.version, artifact_digest: digest },
      provenance: { source_label: 'agent_suggested', generator: 'test' },
      auto_apply_allowed: false,
      summary: `Mutate lifecycle (${label})`,
      operations: [{ op: 'update', id: lastId, changes: { lifecycle: lifecycleVal } }],
    }, null, 2));
    const lcBlocked = runCli(['proposal-apply', draftPath, '--proposal', lcProp, '--apply', '--output', lcOut]);
    assert.equal(lcBlocked.status, 1, `changes.lifecycle (${label}) must block without --allow-high-risk`);
    const lcBlockedJson = JSON.parse(lcBlocked.stdout);
    assert.equal(lcBlockedJson.code, 'KDNA_PROPOSAL_HIGH_RISK_BLOCKED');
    assert.ok(lcBlockedJson.high_risk.reasons.includes('touches_brake_field:lifecycle'));
    assert.equal(lcBlockedJson.written, false);
    assert.equal(fs.existsSync(lcOut), false);
  }
});

test('Bidi & Unicode Tag stripping warning, digest mismatch, and asset mismatch checks', (t) => {
  const { dir, draftPath, assetPath, draft, digest } = makeTempFixture(t);
  const firstJudgment = draft.judgments[0];
  const hiddenTag = '\u{E0001}\u{E0048}\u{E0049}\u{E0044}\u{E0045}\u{E007F}';

  // 1. Bidi & Unicode Tag smuggling is stripped from human & JSON previews and flags sanitized_control_chars: true
  const bidiPropPath = path.join(dir, 'bidi.proposal.json');
  fs.writeFileSync(bidiPropPath, JSON.stringify({
    schema: 'kdna.proposal/1.0.0',
    proposal_id: 'prop-bidi-01',
    base_asset: { asset_id: draft.asset.id, asset_version: draft.asset.version, artifact_digest: digest },
    provenance: { source_label: 'agent_suggested', generator: 'test' },
    auto_apply_allowed: false,
    summary: `Safe\u202E${hiddenTag} wording tweak`,
    operations: [{
      op: 'update',
      id: firstJudgment.id,
      changes: {
        statement: `${firstJudgment.statement}\u2066${hiddenTag} Clean suffix.\u2069`,
      },
    }],
  }, null, 2));

  const bidiJsonRes = runCli(['proposal-apply', draftPath, '--proposal', bidiPropPath, '--format', 'json']);
  assert.equal(bidiJsonRes.status, 0, bidiJsonRes.stdout + bidiJsonRes.stderr);
  const bidiJson = JSON.parse(bidiJsonRes.stdout);
  assert.equal(bidiJson.sanitized_control_chars, true);
  assert.ok(bidiJson.sanitized_control_char_count >= 9);
  assert.ok(typeof bidiJson.control_char_warning === 'string' && bidiJson.control_char_warning.includes('U+E0000..U+E007F'));
  assert.equal(/[\u202E\u2066\u2069\u{E0000}-\u{E007F}]/u.test(JSON.stringify(bidiJson.diff_preview)), false);

  const bidiHumanRes = runCli(['proposal-apply', draftPath, '--proposal', bidiPropPath, '--format', 'human']);
  assert.equal(bidiHumanRes.status, 0, bidiHumanRes.stdout + bidiHumanRes.stderr);
  assert.match(bidiHumanRes.stdout, /WARNING: Stripped/);
  assert.equal(/[\u202E\u2066\u2069\u{E0000}-\u{E007F}]/u.test(bidiHumanRes.stdout), false);

  // 2. Digest mismatch fails closed (both --expected-digest and --base-asset)
  const wrongDigest = 'sha256:' + 'f'.repeat(64);
  const digestFail = runCli(['proposal-apply', draftPath, '--proposal', bidiPropPath, '--expected-digest', wrongDigest]);
  assert.equal(digestFail.status, 1);
  assert.equal(JSON.parse(digestFail.stdout).code, 'KDNA_PROPOSAL_DIGEST_MISMATCH');

  const stalePropPath = path.join(dir, 'stale.proposal.json');
  fs.writeFileSync(stalePropPath, JSON.stringify({
    schema: 'kdna.proposal/1.0.0',
    proposal_id: 'prop-stale-01',
    base_asset: { asset_id: draft.asset.id, asset_version: draft.asset.version, artifact_digest: wrongDigest },
    provenance: { source_label: 'agent_suggested', generator: 'test' },
    auto_apply_allowed: false,
    summary: 'Stale digest',
    operations: [{ op: 'update', id: firstJudgment.id, changes: { statement: firstJudgment.statement } }],
  }, null, 2));
  const baseAssetFail = runCli(['proposal-apply', draftPath, '--proposal', stalePropPath, '--base-asset', assetPath]);
  assert.equal(baseAssetFail.status, 1);
  assert.equal(JSON.parse(baseAssetFail.stdout).code, 'KDNA_PROPOSAL_DIGEST_MISMATCH');

  // 3. Asset ID mismatch fails closed
  const wrongAssetProp = path.join(dir, 'wrong-asset.proposal.json');
  fs.writeFileSync(wrongAssetProp, JSON.stringify({
    schema: 'kdna.proposal/1.0.0',
    proposal_id: 'prop-wrong-asset',
    base_asset: { asset_id: 'completely-different-asset', asset_version: '1.0.0', artifact_digest: digest },
    provenance: { source_label: 'agent_suggested', generator: 'test' },
    auto_apply_allowed: false,
    summary: 'Wrong asset',
    operations: [{ op: 'update', id: firstJudgment.id, changes: { statement: firstJudgment.statement } }],
  }, null, 2));
  const assetFail = runCli(['proposal-apply', draftPath, '--proposal', wrongAssetProp]);
  assert.equal(assetFail.status, 1);
  assert.equal(JSON.parse(assetFail.stdout).code, 'KDNA_PROPOSAL_ASSET_MISMATCH');

  // 4. auto_apply_allowed: true fails closed
  const badAutoProp = path.join(dir, 'bad-auto.proposal.json');
  fs.writeFileSync(badAutoProp, JSON.stringify({
    schema: 'kdna.proposal/1.0.0',
    proposal_id: 'prop-bad-auto',
    base_asset: { asset_id: draft.asset.id, asset_version: draft.asset.version, artifact_digest: digest },
    provenance: { source_label: 'agent_suggested', generator: 'test' },
    auto_apply_allowed: true,
    summary: 'Auto apply forbidden',
    operations: [{ op: 'update', id: firstJudgment.id, changes: { statement: firstJudgment.statement } }],
  }, null, 2));
  const autoFail = runCli(['proposal-apply', draftPath, '--proposal', badAutoProp]);
  assert.equal(autoFail.status, 1);
  assert.equal(JSON.parse(autoFail.stdout).code, 'KDNA_PROPOSAL_INVALID');

  // 5. CLI E2E: Bidi key collision ("statement" vs "state\u200Ement") and obfuscated __proto__/confirmation_record fail closed
  for (const [label, rawChangesJson] of [
    ['bidi-collision', '{"statement":"SAFE","state\\u200Ement":"EVIL"}'],
    ['bidi-proto', '{"__pro\\u200Eto__":{"polluted":true}}'],
    ['bidi-conf', '{"confir\\u200Emation_record":{"approved":true}}'],
    ['upper-conf', '{"CONFIRMATION_RECORD":{"approved":true}}'],
  ]) {
    const attackProp = path.join(dir, `attack-${label}.proposal.json`);
    const attackOut = path.join(dir, `attack-${label}-out.draft.json`);
    const rawDoc = `{
  "schema": "kdna.proposal/1.0.0",
  "proposal_id": "prop-attack-${label}",
  "base_asset": { "asset_id": ${JSON.stringify(draft.asset.id)}, "asset_version": ${JSON.stringify(draft.asset.version)}, "artifact_digest": ${JSON.stringify(digest)} },
  "provenance": { "source_label": "agent_suggested", "generator": "test" },
  "auto_apply_allowed": false,
  "summary": "Attack payload ${label}",
  "operations": [{ "op": "update", "id": ${JSON.stringify(firstJudgment.id)}, "changes": ${rawChangesJson} }]
}`;
    fs.writeFileSync(attackProp, rawDoc, 'utf8');
    const atkRes = runCli(['proposal-apply', draftPath, '--proposal', attackProp, '--apply', '--output', attackOut]);
    assert.equal(atkRes.status, 1, `attack ${label} must fail closed`);
    assert.equal(JSON.parse(atkRes.stdout).code, 'KDNA_PROPOSAL_INVALID');
    assert.equal(fs.existsSync(attackOut), false, `attack ${label} must never write disk`);
  }
});
