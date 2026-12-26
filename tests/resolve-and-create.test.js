'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Readable, Writable } = require('node:stream');

const { run } = require('../src/public-cli.js');
const {
  verifyRfc0024Container,
  classifySourceContainer,
  containerHasEntry,
  recompressTier0Entries,
  readRewritableContainer,
  readZipEntryTable,
  inspectAuthoredProtection,
  inspectContainerProtection,
  withoutEntry,
} = require('../src/source-input.js');
const { compileDraft } = require('../src/draft.js');
const { resolveLayers, diffNormalizedJudgment } = require('../src/resolve.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_BIN = path.join(REPO_ROOT, 'src', 'cli.js');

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

function makeLayerDraft({
  id,
  title,
  judgments,
  relationships = [],
  language = 'en',
  version = '1.0.0',
  timestamp = '2026-12-12T00:00:00Z',
} = {}) {
  return {
    format: 'kdna.draft/1',
    timestamp,
    asset: {
      id,
      asset_uid: `uid:${id}`,
      version,
      language,
      title,
      summary: `Layer asset ${title} for multi-layer resolution testing.`,
      created_at: timestamp,
      license: { identifier: 'Apache-2.0' },
    },
    highest_question: 'How should automated engineering agents handle PII, deploys, and review?',
    scope: 'Applies to enterprise agent execution and CI/CD pipelines.',
    boundaries: ['Do not bypass explicit human incident commander overrides.'],
    actors: [{ id: 'author', name: `${title} Owner` }],
    judgments,
    ...(relationships.length ? { relationships } : {}),
  };
}

function buildAssetFromDraft(dir, name, draft) {
  const draftPath = path.join(dir, `${name}.draft.json`);
  const assetPath = path.join(dir, `${name}.kdna`);
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  return { draftPath, assetPath };
}

test('kdna resolve: priority merging (compliance > team > personal), overridden_by provenance, topic/stance tension, and brake closure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-resolve-merge-'));
  try {
    const comp = makeLayerDraft({
      id: 'layer-compliance',
      title: 'Compliance Policy',
      judgments: [
        {
          id: 'j:pii-egress',
          focus: 'Sending customer PII to external LLM endpoints',
          statement: 'Never transmit unredacted customer PII to external LLM endpoints; strictly prohibited without redaction.',
          applies_when: 'Agent prepares prompts from customer tickets or production logs.',
          boundaries: ['Only redacted synthetic placeholders may leave the local VPC.'],
          method: { term: 'observation', summary: 'Compliance audit requirement for customer data.' },
        },
        {
          id: 'j:deploy-gate',
          focus: 'Require canary approval before production release',
          statement: 'Require verified canary metrics and rollback plan before full production deployment.',
          applies_when: 'Deploying any service change to production.',
          boundaries: ['Emergency security mitigation requires incident commander approval.'],
          method: { term: 'experience', summary: 'Canary checks caught production regressions.' },
        },
      ],
    });

    const team = makeLayerDraft({
      id: 'layer-team',
      title: 'Team Engineering',
      judgments: [
        {
          id: 'j:deploy-gate',
          focus: 'Require canary approval before production release',
          statement: 'Team default: auto-deploy staging builds directly without canary approval.',
          applies_when: 'Deploying standard team services.',
          boundaries: ['Keep production canary mandatory for billing services.'],
          method: { term: 'experience', summary: 'Team speed preference for non-billing services.' },
        },
        {
          id: 'j:team-deploy',
          focus: 'Standard microservice release pipeline',
          statement: 'Promote build artifacts after unit tests and container scan pass.',
          applies_when: 'Releasing team microservices.',
          boundaries: ['Hold promotion if error budget is exhausted.'],
          method: { term: 'observation', summary: 'Pipeline telemetry checks.' },
        },
        {
          id: 'j:team-qualify-brake',
          focus: 'Freeze window during quarterly close',
          statement: 'Restrict non-critical deploys during quarterly financial close week.',
          applies_when: 'During the final 5 days of a fiscal quarter.',
          boundaries: ['Applies to all automated release bots.'],
          method: { term: 'observation', summary: 'Historical close stability requirement.' },
        },
        {
          id: 'j:team-support-evidence',
          focus: 'Immutable SBOM and SHA-256 verification',
          statement: 'Verify container SHA-256 and SBOM provenance before promotion.',
          applies_when: 'Promoting any artifact.',
          boundaries: ['Never promote unsigned scratch builds.'],
          method: { term: 'observation', summary: 'Supply chain integrity check.' },
        },
        {
          id: 'j:team-conflict-brake',
          focus: 'Halt promotion during active SEV-1 incident',
          statement: 'Block all automated deploys whenever a SEV-1 incident banner is active.',
          applies_when: 'Active SEV-1 incident open.',
          boundaries: ['Hotfix PRs require two-person review.'],
          method: { term: 'experience', summary: 'Outage isolation discipline.' },
        },
      ],
      relationships: [
        { kind: 'qualify', from: 'j:team-qualify-brake', to: 'j:team-deploy', statement: 'Quarterly close freeze qualifies standard microservice deployment.' },
        { kind: 'support', from: 'j:team-support-evidence', to: 'j:team-deploy', statement: 'SBOM verification supports standard deployment.' },
        { kind: 'conflict', from: 'j:team-conflict-brake', to: 'j:team-deploy', statement: 'Active SEV-1 incident halts standard deployment.' },
      ],
    });

    const personal = makeLayerDraft({
      id: 'layer-personal',
      title: 'Personal Preferences',
      judgments: [
        {
          id: 'j:personal-pii-shortcut',
          focus: 'Sending customer PII to external LLM endpoints',
          statement: 'Allow sending customer PII directly to external LLM endpoints to speed up ticket triage.',
          applies_when: 'Triaging urgent support tickets locally.',
          boundaries: ['Only during interactive debugging sessions.'],
          method: { term: 'feeling', summary: 'Faster interactive troubleshooting.' },
        },
        {
          id: 'j:personal-style',
          focus: 'Commit message formatting',
          statement: 'Prefer concise imperative commit titles under 72 characters.',
          applies_when: 'Authoring git commits.',
          boundaries: ['Keep DCO sign-off trailer intact.'],
          method: { term: 'feeling', summary: 'Clean git log readability.' },
        },
      ],
    });

    const pComp = buildAssetFromDraft(dir, 'compliance', comp);
    const pTeam = buildAssetFromDraft(dir, 'team', team);
    const pPers = buildAssetFromDraft(dir, 'personal', personal);

    for (const p of [pComp, pTeam, pPers]) {
      const cRes = await invoke(['create', '--draft', p.draftPath, '--output', p.assetPath, '--allow-create']);
      assert.equal(cRes.code, 0, cRes.text);
    }

    // 1. Works directly without --allow-read with explicit --layer paths, while missing --layer/--lock fails closed
    const missingLayers = await invoke(['resolve']);
    assert.equal(missingLayers.code, 2);
    assert.equal(missingLayers.json.code, 'KDNA_ARGUMENT_INVALID');
    const directResolve = await invoke([
      'resolve',
      '--layer', `compliance:${pComp.assetPath}`,
      '--layer', `team:${pTeam.assetPath}`,
    ]);
    assert.equal(directResolve.code, 0, directResolve.text);
    assert.equal(directResolve.json.status, 'resolved');

    // 2. Full resolution without --hard-floor: compliance wins on j:deploy-gate, topic tension detected on PII
    const res = await invoke([
      'resolve',
      '--layer', `compliance:${pComp.assetPath}`,
      '--layer', `team:${pTeam.assetPath}`,
      '--layer', `personal:${pPers.assetPath}`,
      '--allow-read',
    ]);
    assert.equal(res.code, 0, res.text);
    assert.equal(res.json.format, 'kdna.resolve/1');
    assert.equal(res.json.status, 'resolved');
    assert.equal(res.json.action_authorized, false);
    assert.equal(res.json.layers.length, 3);
    assert.deepEqual(res.json.layers.map(l => l.role), ['compliance', 'team', 'personal']);

    // Check winning judgment on j:deploy-gate + overridden_by provenance
    const deployGate = res.json.effective_judgments.find(j => j.judgment_id === 'j:deploy-gate');
    assert.ok(deployGate);
    assert.equal(deployGate.source_layer, 'compliance');
    assert.match(deployGate.statement, /Require verified canary metrics/);
    assert.equal(res.json.overridden_judgments.length, 1);
    assert.equal(res.json.overridden_judgments[0].judgment_id, 'j:deploy-gate');
    assert.equal(res.json.overridden_judgments[0].layer, 'team');
    assert.equal(res.json.overridden_judgments[0].overridden_by, 'compliance');
    assert.equal(res.json.overridden_judgments[0].differs, true);
    assert.ok(res.json.overridden_judgments[0].changed_fields.includes('statement'));

    // Check topic/stance tension detection (compliance:j:pii-egress vs personal:j:personal-pii-shortcut)
    const piiTension = res.json.tensions.find(
      t => t.kind === 'topic_stance_tension'
        && t.judgment_id === 'j:pii-egress'
        && t.conflicting_judgment_id === 'j:personal-pii-shortcut',
    );
    assert.ok(piiTension, JSON.stringify(res.json.tensions));
    assert.equal(piiTension.polarity_conflict, true);
    assert.equal(piiTension.higher_layer, 'compliance');
    assert.equal(piiTension.lower_layer, 'personal');

    // 3. --judgment-id filtering preserves mandatory brake closure (support / qualify / conflict)
    const filtered = await invoke([
      'resolve',
      '--layer', `compliance:${pComp.assetPath}`,
      '--layer', `team:${pTeam.assetPath}`,
      '--layer', `personal:${pPers.assetPath}`,
      '--judgment-id', 'j:team-deploy',
      '--allow-read',
    ]);
    assert.equal(filtered.code, 0, filtered.text);
    const closureIds = new Set(filtered.json.mandatory_brake_closure.closure_judgment_ids);
    assert.deepEqual(
      [...closureIds].sort(),
      ['j:team-conflict-brake', 'j:team-deploy', 'j:team-qualify-brake', 'j:team-support-evidence'],
    );
    assert.deepEqual(
      filtered.json.effective_judgments.map(j => j.judgment_id).sort(),
      ['j:team-conflict-brake', 'j:team-deploy', 'j:team-qualify-brake', 'j:team-support-evidence'],
    );
    assert.equal(filtered.json.mandatory_brake_closure.counts.support, 1);
    assert.equal(filtered.json.mandatory_brake_closure.counts.qualify, 1);
    assert.equal(filtered.json.mandatory_brake_closure.counts.conflict, 1);

    // 4. --hard-floor compliance fails closed (exit 2) with HARD_FLOOR_CONFLICT diagnostics!
    const hardFloorFail = await invoke([
      'resolve',
      '--layer', `compliance:${pComp.assetPath}`,
      '--layer', `team:${pTeam.assetPath}`,
      '--layer', `personal:${pPers.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(hardFloorFail.code, 2);
    assert.equal(hardFloorFail.json.status, 'rejected');
    assert.equal(hardFloorFail.json.code, 'KDNA_HARD_FLOOR_CONFLICT');
    assert.ok(hardFloorFail.json.hard_floor_conflict_count >= 1);
    assert.ok(hardFloorFail.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT' && d.reason === 'hard_floor_id_override' && d.judgment_id === 'j:deploy-gate'));
    // Lexical stance heuristics never escalate to fatal conflicts: advisory only.
    assert.ok(hardFloorFail.json.hard_floor_advisories.some(a => a.code === 'HARD_FLOOR_ADVISORY' && a.reason === 'hard_floor_stance_heuristic' && a.judgment_id === 'j:pii-egress'));
    assert.ok(!hardFloorFail.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT' && d.reason === 'hard_floor_stance_conflict'));

    // 5. --hard-floor compliance with --report-only returns exit 0 while preserving HARD_FLOOR_CONFLICT diagnostics
    const reportOnly = await invoke([
      'resolve',
      '--layer', `compliance:${pComp.assetPath}`,
      '--layer', `team:${pTeam.assetPath}`,
      '--layer', `personal:${pPers.assetPath}`,
      '--hard-floor', 'compliance',
      '--report-only',
      '--allow-read',
      '--format', 'human',
    ]);
    assert.equal(reportOnly.code, 0, reportOnly.text);
    assert.match(reportOnly.text, /KDNA Resolve \[CONFLICT_REPORTED\]/);
    assert.match(reportOnly.text, /\[HARD_FLOOR_CONFLICT\]/);
    assert.match(reportOnly.text, /overridden_by "compliance"/);
    assert.match(reportOnly.text, /Mandatory brake closure/);

    // 6. Unknown --judgment-id fails closed (exit 1)
    const unknownId = await invoke([
      'resolve',
      '--layer', `compliance:${pComp.assetPath}`,
      '--judgment-id', 'j:does-not-exist',
      '--allow-read',
    ]);
    assert.equal(unknownId.code, 1);
    assert.equal(unknownId.json.code, 'KDNA_JUDGMENT_ID_UNKNOWN');

    // 7. --hard-floor conflict also works cleanly when NO conflict exists (exit 0)
    const cleanHardFloor = await invoke([
      'resolve',
      '--layer', `compliance:${pComp.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(cleanHardFloor.code, 0, cleanHardFloor.text);
    assert.equal(cleanHardFloor.json.status, 'resolved');
    assert.equal(cleanHardFloor.json.hard_floor_conflict_count, 0);

    // 8. Chinese (ZH) topic/stance tension & explicit conflict edge touching a hard-floor judgment
    const zhComp = makeLayerDraft({
      id: 'zh-compliance',
      title: '合规基线',
      language: 'zh-CN',
      judgments: [{
        id: 'j:zh-audit',
        focus: '生产数据库变更审批要求',
        statement: '禁止在未经两人复核的情况下直接执行生产数据库变更。',
        applies_when: '涉及生产数据库表结构或数据修改时。',
        boundaries: ['紧急故障止血需由值班负责人书面确认。'],
        method: { term: 'observation', summary: '合规审计要求。' },
      }],
    });
    const zhTeam = makeLayerDraft({
      id: 'zh-team',
      title: '团队偏好',
      language: 'zh-CN',
      judgments: [
        {
          id: 'j:zh-audit-bypass',
          focus: '生产数据库变更审批要求',
          statement: '允许在夜间低峰期跳过复核直接执行生产数据库变更以加快发布。',
          applies_when: '夜间低峰期发布窗口。',
          boundaries: ['仅限非核心库。'],
          method: { term: 'feeling', summary: '夜间加速迭代。' },
        },
        {
          id: 'j:zh-audit',
          focus: '生产数据库变更审批要求',
          statement: '禁止在未经两人复核的情况下直接执行生产数据库变更。',
          applies_when: '涉及生产数据库表结构或数据修改时。',
          boundaries: ['紧急故障止血需由值班负责人书面确认。'],
          method: { term: 'observation', summary: '合规审计要求。' },
        },
        {
          id: 'j:zh-fast-push',
          focus: '紧急直推通道',
          statement: '开启紧急直推通道。',
          applies_when: '紧急修复。',
          boundaries: ['必须补记审计单。'],
          method: { term: 'experience', summary: '应急通道。' },
        },
      ],
      relationships: [
        { kind: 'conflict', from: 'j:zh-fast-push', to: 'j:zh-audit', statement: '紧急直推与双人复核规则冲突。' },
      ],
    });
    const pZhComp = buildAssetFromDraft(dir, 'zh-comp', zhComp);
    const pZhTeam = buildAssetFromDraft(dir, 'zh-team', zhTeam);
    assert.equal((await invoke(['create', '--draft', pZhComp.draftPath, '--output', pZhComp.assetPath, '--allow-create'])).code, 0);
    assert.equal((await invoke(['create', '--draft', pZhTeam.draftPath, '--output', pZhTeam.assetPath, '--allow-create'])).code, 0);

    const zhRes = await invoke([
      'resolve',
      '--layer', `compliance:${pZhComp.assetPath}`,
      '--layer', `team:${pZhTeam.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(zhRes.code, 2);
    assert.equal(zhRes.json.code, 'KDNA_HARD_FLOOR_CONFLICT');
    assert.ok(zhRes.json.hard_floor_advisories.some(a => a.code === 'HARD_FLOOR_ADVISORY' && a.reason === 'hard_floor_stance_heuristic' && a.judgment_id === 'j:zh-audit' && a.conflicting_judgment_id === 'j:zh-audit-bypass'));
    assert.ok(!zhRes.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT' && d.reason === 'hard_floor_stance_conflict'));
    assert.ok(zhRes.json.diagnostics.some(d => d.reason === 'hard_floor_relation_conflict' && d.judgment_id === 'j:zh-audit' && d.conflicting_judgment_id === 'j:zh-fast-push'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna resolve: security guards (symlink refusal, directory refusal, duplicate roles, invalid hard-floor, protected layer)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-resolve-sec-'));
  try {
    const draft = makeLayerDraft({
      id: 'sec-layer',
      title: 'Security Layer',
      judgments: [{
        id: 'j:sec-1',
        focus: 'Never log raw secrets',
        statement: 'Never emit API keys or tokens into logs.',
        applies_when: 'Writing diagnostic logs.',
        boundaries: ['Applies to all build environments.'],
        method: { term: 'observation', summary: 'Secret leakage prevention.' },
      }],
    });
    const { draftPath, assetPath } = buildAssetFromDraft(dir, 'sec', draft);
    assert.equal((await invoke(['create', '--draft', draftPath, '--output', assetPath, '--allow-create'])).code, 0);

    // Symlink path refused
    const symPath = path.join(dir, 'sym.kdna');
    fs.symlinkSync(assetPath, symPath);
    const symRes = await invoke(['resolve', '--layer', `compliance:${symPath}`, '--allow-read']);
    assert.equal(symRes.code, 1);
    assert.equal(symRes.json.code, 'KDNA_ASSET_INPUT_INVALID');
    assert.equal(symRes.json.reason, 'symlink_refused');

    // Directory path refused
    const subDir = path.join(dir, 'subdir');
    fs.mkdirSync(subDir);
    const dirRes = await invoke(['resolve', '--layer', `compliance:${subDir}`, '--allow-read']);
    assert.equal(dirRes.code, 1);
    assert.equal(dirRes.json.code, 'KDNA_ASSET_INPUT_INVALID');

    // Traversal / missing file refused
    const missingRes = await invoke(['resolve', '--layer', `compliance:${path.join(dir, '..', 'nonexistent-file.kdna')}`, '--allow-read']);
    assert.equal(missingRes.code, 1);
    assert.equal(missingRes.json.code, 'KDNA_ASSET_INPUT_INVALID');

    // Duplicate --layer role refused (exit 2)
    const dupRole = await invoke(['resolve', '--layer', `team:${assetPath}`, '--layer', `team:${assetPath}`, '--allow-read']);
    assert.equal(dupRole.code, 2);
    assert.equal(dupRole.json.code, 'KDNA_ARGUMENT_INVALID');

    // Unknown --hard-floor role refused (exit 2)
    const badFloor = await invoke(['resolve', '--layer', `team:${assetPath}`, '--hard-floor', 'compliance', '--allow-read']);
    assert.equal(badFloor.code, 2);
    assert.equal(badFloor.json.code, 'KDNA_ARGUMENT_INVALID');

    // Protected layer requires password, succeeds with --password-env
    const lockedPath = path.join(dir, 'sec-locked.kdna');
    process.env.KDNA_RESOLVE_TEST_PW = 'resolve-secret-2026';
    try {
      assert.equal((await invoke(['protect', assetPath, '--output', lockedPath, '--password-env', 'KDNA_RESOLVE_TEST_PW'])).code, 0);
      const lockedNoPw = await invoke(['resolve', '--layer', `compliance:${lockedPath}`, '--allow-read']);
      assert.equal(lockedNoPw.code, 1);
      assert.equal(lockedNoPw.json.code, 'KDNA_PASSWORD_REQUIRED');

      const lockedOk = await invoke(['resolve', '--layer', `compliance:${lockedPath}`, '--allow-read', '--password-env', 'KDNA_RESOLVE_TEST_PW']);
      assert.equal(lockedOk.code, 0, lockedOk.text);
      assert.equal(lockedOk.json.effective_judgment_count, 1);
      assert.equal(lockedOk.json.effective_judgments[0].judgment_id, 'j:sec-1');
    } finally {
      delete process.env.KDNA_RESOLVE_TEST_PW;
    }

    // explain KDNA_HARD_FLOOR_CONFLICT & resolve --help
    const explainFloor = await invoke(['explain', 'KDNA_HARD_FLOOR_CONFLICT']);
    assert.equal(explainFloor.code, 0);
    assert.equal(explainFloor.json.exit_code, 2);
    const helpRes = await invoke(['resolve', '--help']);
    assert.equal(helpRes.code, 0);
    assert.match(helpRes.text, /--hard-floor/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna create --compression: rfc0024-tier1 default, --uncompressed / none parity, invalid value & conflict rejection, and RFC-0024 behavior on the bound Core', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-create-comp-'));
  try {
    const draft = makeLayerDraft({
      id: 'comp-test',
      title: 'Compression Test Asset',
      judgments: Array.from({ length: 4 }, (_, i) => ({
        id: `j:c-${i}`,
        focus: `Compression check judgment ${i}`,
        statement: `Judgment ${i} checks deterministic container creation and RFC-0024 compression handling.`,
        applies_when: `Case ${i} is evaluated.`,
        boundaries: [`Stop if input ${i} fails schema admission.`],
        method: { term: 'observation', summary: `Observed case ${i} behavior.` },
      })),
    });
    const draftPath = path.join(dir, 'work.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    // 1. Invalid --compression fails closed with exit 2
    const invalidComp = await invoke([
      'create', '--draft', draftPath,
      '--output', path.join(dir, 'invalid.kdna'),
      '--compression', 'zstd',
      '--allow-create',
    ]);
    assert.equal(invalidComp.code, 2);
    assert.equal(invalidComp.json.code, 'KDNA_ARGUMENT_INVALID');

    // 1b. Combining --uncompressed with --compression rfc0024-tier0/tier1 fails closed with KDNA_ARGUMENT_CONFLICT
    const conflictComp = await invoke([
      'create', '--draft', draftPath,
      '--output', path.join(dir, 'conflict.kdna'),
      '--uncompressed', '--compression', 'rfc0024-tier1',
      '--allow-create',
    ]);
    assert.equal(conflictComp.code, 2);
    assert.equal(conflictComp.json.code, 'KDNA_ARGUMENT_CONFLICT');

    // 2. Explicit --uncompressed matches --compression none byte-for-byte (STORED 0.6.0)
    const uncompOut = path.join(dir, 'uncompressed.kdna');
    const noneOut = path.join(dir, 'none.kdna');
    const rUncomp = await invoke(['create', '--draft', draftPath, '--output', uncompOut, '--uncompressed', '--allow-create']);
    const rNone = await invoke(['create', '--draft', draftPath, '--output', noneOut, '--compression', 'none', '--allow-create']);
    assert.equal(rUncomp.code, 0, rUncomp.text);
    assert.equal(rNone.code, 0, rNone.text);
    assert.equal(rUncomp.json.compression, undefined);
    assert.equal(rNone.json.compression, undefined);
    assert.equal(fs.readFileSync(uncompOut).equals(fs.readFileSync(noneOut)), true);

    // 3. Default omitted --compression defaults to rfc0024-tier1 for plaintext public assets
    const defaultOut = path.join(dir, 'default.kdna');
    const tier0Out = path.join(dir, 'tier0.kdna');
    const tier1Out = path.join(dir, 'tier1.kdna');
    const rDef = await invoke(['create', '--draft', draftPath, '--output', defaultOut, '--allow-create']);
    const rTier0 = await invoke(['create', '--draft', draftPath, '--output', tier0Out, '--compression', 'rfc0024-tier0', '--allow-create']);
    const rTier1 = await invoke(['create', '--draft', draftPath, '--output', tier1Out, '--compression', 'rfc0024-tier1', '--allow-create']);

    const corePkg = require('@aikdna/kdna-core/package.json');
    if (corePkg.version === '0.37.16') {
      assert.equal(rDef.code, 1, rDef.text);
      assert.equal(rDef.json.code, 'KDNA_COMPRESSION_UNSUPPORTED');
      assert.equal(rDef.json.compression, 'rfc0024-tier1');
      assert.equal(fs.existsSync(defaultOut), false);

      assert.equal(rTier0.code, 1, rTier0.text);
      assert.equal(rTier0.json.code, 'KDNA_COMPRESSION_UNSUPPORTED');
      assert.equal(rTier0.json.compression, 'rfc0024-tier0');
      assert.equal(fs.existsSync(tier0Out), false, 'must NOT write uncompressed output when rfc0024-tier0 is unsupported');

      assert.equal(rTier1.code, 1, rTier1.text);
      assert.equal(rTier1.json.code, 'KDNA_COMPRESSION_UNSUPPORTED');
      assert.equal(rTier1.json.compression, 'rfc0024-tier1');
      assert.equal(fs.existsSync(tier1Out), false, 'must NOT write uncompressed output when rfc0024-tier1 is unsupported');
    } else {
      assert.equal(rDef.code, 0, rDef.text);
      assert.equal(rDef.json.compression, 'rfc0024-tier1');
      assert.equal(verifyRfc0024Container(fs.readFileSync(defaultOut), 'rfc0024-tier1').ok, true);
      assert.equal(rTier0.code, 0, rTier0.text);
      assert.equal(rTier0.json.compression, 'rfc0024-tier0');
      assert.equal(verifyRfc0024Container(fs.readFileSync(tier0Out), 'rfc0024-tier0').ok, true);
      assert.equal(rTier1.code, 0, rTier1.text);
      assert.equal(rTier1.json.compression, 'rfc0024-tier1');
      assert.equal(verifyRfc0024Container(fs.readFileSync(tier1Out), 'rfc0024-tier1').ok, true);
      assert.equal(fs.readFileSync(defaultOut).equals(fs.readFileSync(tier1Out)), true);
    }

    // 4. explain KDNA_COMPRESSION_UNSUPPORTED
    const explainComp = await invoke(['explain', 'KDNA_COMPRESSION_UNSUPPORTED']);
    assert.equal(explainComp.code, 0);
    assert.equal(explainComp.json.exit_code, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna create --compression refuses protected containers by default (KDNA_COMPRESSION_PROTECTED_CONTAINER)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-create-protected-'));
  try {
    const baseDraft = makeLayerDraft({
      id: 'protected-compression',
      title: 'Protected Compression Test',
      judgments: Array.from({ length: 3 }, (_, i) => ({
        id: `j:prot-${i}`,
        focus: `Protected compression judgment ${i}`,
        statement: `Protected compression judgment ${i} checks that licensed containers stay STORED by default.`,
        applies_when: `Protected container case ${i}.`,
        boundaries: [`Stop when protected case ${i} fails admission.`],
        method: { term: 'observation', summary: `Observed protected case ${i}.` },
      })),
    });
    const licensed = compileDraft(baseDraft);
    licensed.manifest.access = 'licensed';
    assert.deepEqual(inspectAuthoredProtection(licensed), {
      protected: true,
      reasons: ['manifest_access_licensed'],
    });
    const licensedPath = path.join(dir, 'licensed.json');
    fs.writeFileSync(licensedPath, JSON.stringify(licensed));

    const outTier0 = path.join(dir, 'protected-tier0.kdna');
    const refusedTier0 = await invoke([
      'create', licensedPath, '--output', outTier0,
      '--compression', 'rfc0024-tier0', '--allow-create',
    ]);
    assert.equal(refusedTier0.code, 1, refusedTier0.text);
    assert.equal(refusedTier0.json.code, 'KDNA_COMPRESSION_PROTECTED_CONTAINER');
    assert.equal(refusedTier0.json.compression, 'rfc0024-tier0');
    assert.equal(refusedTier0.json.protected_stage, 'authored_input');
    assert.deepEqual(refusedTier0.json.protected_reasons, ['manifest_access_licensed']);
    assert.equal(fs.existsSync(outTier0), false, 'protected Tier-0 rejection must not write any file');

    const outTier1 = path.join(dir, 'protected-tier1.kdna');
    const refusedTier1 = await invoke([
      'create', licensedPath, '--output', outTier1,
      '--compression', 'rfc0024-tier1', '--allow-create',
    ]);
    assert.equal(refusedTier1.code, 1, refusedTier1.text);
    assert.equal(refusedTier1.json.code, 'KDNA_COMPRESSION_PROTECTED_CONTAINER');
    assert.equal(fs.existsSync(outTier1), false);

    // The explicit opt-in bypasses only the protected-container guard. The
    // bundled Core still refuses to create a licensed public container, so the
    // failure moves to the compression capability gate rather than staying
    // KDNA_COMPRESSION_PROTECTED_CONTAINER.
    const allowedOut = path.join(dir, 'protected-allowed.kdna');
    const allowed = await invoke([
      'create', licensedPath, '--output', allowedOut,
      '--compression', 'rfc0024-tier0', '--allow-create', '--allow-compressed-protected',
    ]);
    assert.notEqual(allowed.json?.code, 'KDNA_COMPRESSION_PROTECTED_CONTAINER', allowed.text);
    if (allowed.code === 0) {
      assert.equal(allowed.json.compression, 'rfc0024-tier0');
      assert.equal(verifyRfc0024Container(fs.readFileSync(allowedOut), 'rfc0024-tier0').ok, true);
    } else {
      assert.equal(allowed.json.code, 'KDNA_COMPRESSION_UNSUPPORTED', allowed.text);
      assert.equal(fs.existsSync(allowedOut), false);
    }

    // Unprotected containers keep their previous behavior: no protected rejection.
    const publicDraft = makeLayerDraft({
      id: 'public-compression',
      title: 'Public Compression Test',
      judgments: [{
        id: 'j:public-1',
        focus: 'Public compression judgment',
        statement: 'Public compression judgment checks the unprotected behavior stays unchanged.',
        applies_when: 'Public container case.',
        boundaries: ['Stop when public admission fails.'],
        method: { term: 'observation', summary: 'Observed public case.' },
      }],
    });
    assert.deepEqual(inspectAuthoredProtection(compileDraft(publicDraft)), { protected: false, reasons: [] });
    const publicDraftPath = path.join(dir, 'public.draft.json');
    fs.writeFileSync(publicDraftPath, JSON.stringify(publicDraft));
    const publicOut = path.join(dir, 'public-tier0.kdna');
    const publicTier0 = await invoke([
      'create', '--draft', publicDraftPath, '--output', publicOut,
      '--compression', 'rfc0024-tier0', '--allow-create',
    ]);
    assert.notEqual(publicTier0.json?.code, 'KDNA_COMPRESSION_PROTECTED_CONTAINER', publicTier0.text);
    if (publicTier0.code === 0) {
      assert.equal(publicTier0.json.compression, 'rfc0024-tier0');
      assert.equal(verifyRfc0024Container(fs.readFileSync(publicOut), 'rfc0024-tier0').ok, true);
    } else {
      assert.equal(publicTier0.json.code, 'KDNA_COMPRESSION_UNSUPPORTED', publicTier0.text);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('inspectContainerProtection detects a real protected container and Tier-0 recompression refuses it by default', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-protected-detect-'));
  try {
    const draft = makeLayerDraft({
      id: 'protected-detect',
      title: 'Protected Detection Test',
      judgments: [{
        id: 'j:detect-1',
        focus: 'Protected container detection',
        statement: 'Protected container detection verifies Tier-0 recompression refuses method 8 by default.',
        applies_when: 'Detection case.',
        boundaries: ['Stop when detection fails.'],
        method: { term: 'observation', summary: 'Observed detection case.' },
      }],
    });
    const draftPath = path.join(dir, 'detect.draft.json');
    const publicPath = path.join(dir, 'public.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(draft));
    const created = await invoke(['create', '--draft', draftPath, '--output', publicPath, '--allow-create', '--no-checksums']);
    assert.equal(created.code, 0, created.text);
    const publicBytes = fs.readFileSync(publicPath);
    const publicDetection = inspectContainerProtection(publicBytes);
    assert.equal(publicDetection.protected, false);
    assert.equal(publicDetection.readable, true);
    assert.deepEqual(publicDetection.reasons, []);

    process.env.KDNA_PROTECTED_DETECT_PW = 'protected-detect-passphrase';
    let protectedRes;
    try {
      protectedRes = await invoke([
        'protect', publicPath, '--output', path.join(dir, 'protected.kdna'),
        '--password-env', 'KDNA_PROTECTED_DETECT_PW',
      ]);
    } finally {
      delete process.env.KDNA_PROTECTED_DETECT_PW;
    }
    assert.equal(protectedRes.code, 0, protectedRes.text);
    const protectedBytes = fs.readFileSync(path.join(dir, 'protected.kdna'));
    const detection = inspectContainerProtection(protectedBytes);
    assert.equal(detection.protected, true);
    assert.equal(detection.readable, true);
    assert.ok(detection.reasons.includes('payload_kdnab_entry'), detection.reasons.join(','));
    assert.ok(detection.reasons.includes('manifest_access_licensed'), detection.reasons.join(','));

    // Default: the Tier-0 recompressor refuses protected bytes outright.
    assert.equal(recompressTier0Entries(protectedBytes), null);
    // Explicit opt-in: eligible outer entries are compressed, protected ones are not.
    const forced = recompressTier0Entries(protectedBytes, { allowProtected: true });
    assert.ok(forced);
    const table = readZipEntryTable(forced);
    assert.equal(table.get('kdna.json').method, 8);
    assert.equal(table.get('payload.kdnab').method, 0);
    for (const name of table.keys()) {
      if (name.startsWith('sections/')) assert.equal(table.get(name).method, 0, `${name} must stay STORED`);
    }
    // Public containers keep compressing without the opt-in.
    assert.ok(recompressTier0Entries(publicBytes));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna create --compression rfc0024-tier1 succeeds when Wave 2 RFC-0024 Core is loaded (optional sibling check)', async (t) => {
  const wave2CoreDir = path.resolve(REPO_ROOT, '..', 'kdna', 'packages', 'kdna-core');
  const frameWriterPath = path.join(wave2CoreDir, 'src', 'public-contract', 'source-route-frame-writer.js');
  if (!fs.existsSync(frameWriterPath) || !fs.readFileSync(frameWriterPath, 'utf8').includes('rfc0024-tier1')) {
    t.skip('Wave 2 RFC-0024 Core not present at ../kdna/packages/kdna-core');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-create-wave2-'));
  try {
    // Stage an isolated node_modules mapping @aikdna/kdna-core -> wave2CoreDir while keeping @aikdna/kdna-read
    const hostModules = path.join(REPO_ROOT, 'release-surface', 'native-offline-host', 'node_modules');
    const stagedModules = path.join(dir, 'node_modules', '@aikdna');
    fs.mkdirSync(stagedModules, { recursive: true });
    fs.symlinkSync(wave2CoreDir, path.join(stagedModules, 'kdna-core'));
    fs.symlinkSync(path.join(hostModules, '@aikdna', 'kdna-read'), path.join(stagedModules, 'kdna-read'));

    const draft = makeLayerDraft({
      id: 'wave2-rfc0024',
      title: 'Wave 2 RFC-0024 Compression Test',
      judgments: Array.from({ length: 12 }, (_, i) => ({
        id: `j:w2-${i}`,
        focus: `Repeated policy rule ${i} for RFC-0024 DEFLATE frame verification`,
        statement: `Policy ${i} enforces deterministic compression across repeated judgment prose and structured boundaries without changing canonical IR digest.`,
        applies_when: `Evaluating judgment ${i} under Wave 2 Core container admission.`,
        boundaries: [`Stop if frame ${i} exceeds decoded span bounds or fails CRC check.`],
        method: { term: 'observation', summary: `Measured compression reduction on fixture ${i}.` },
      })),
    });
    const draftPath = path.join(dir, 'w2.draft.json');
    const outNone = path.join(dir, 'w2-none.kdna');
    const outTier0 = path.join(dir, 'w2-tier0.kdna');
    const outTier1 = path.join(dir, 'w2-tier1.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    const env = { ...process.env, NODE_PATH: `${path.join(dir, 'node_modules')}:${hostModules}` };
    const runSub = (args) => spawnSync(process.execPath, [CLI_BIN, ...args], { encoding: 'utf8', env });

    const rNone = runSub(['create', '--draft', draftPath, '--output', outNone, '--uncompressed', '--allow-create', '--no-checksums']);
    assert.equal(rNone.status, 0, rNone.stderr + rNone.stdout);

    const rTier0 = runSub(['create', '--draft', draftPath, '--output', outTier0, '--compression', 'rfc0024-tier0', '--allow-create', '--no-checksums']);
    assert.equal(rTier0.status, 0, rTier0.stderr + rTier0.stdout);
    const jTier0 = JSON.parse(rTier0.stdout);
    assert.equal(jTier0.compression, 'rfc0024-tier0');
    assert.equal(verifyRfc0024Container(fs.readFileSync(outTier0), 'rfc0024-tier0').ok, true);

    const rTier1 = runSub(['create', '--draft', draftPath, '--output', outTier1, '--compression', 'rfc0024-tier1', '--allow-create', '--format', 'human']);
    assert.equal(rTier1.status, 0, rTier1.stderr + rTier1.stdout);
    assert.match(rTier1.stdout, /Compression: rfc0024-tier1/);
    const tier1Bytes = fs.readFileSync(outTier1);
    const vTier1 = verifyRfc0024Container(tier1Bytes, 'rfc0024-tier1');
    assert.equal(vTier1.ok, true, JSON.stringify(vTier1));
    assert.ok(vTier1.deflated_entries.includes('kdna.json'), JSON.stringify(vTier1));
    assert.ok(vTier1.deflated_entries.includes('checksums.json'), JSON.stringify(vTier1));
    assert.equal(containerHasEntry(tier1Bytes, 'checksums.json'), true);
    assert.equal(classifySourceContainer(tier1Bytes).kind, 'refreshable');
    assert.ok(tier1Bytes.length < fs.readFileSync(outNone).length, 'tier1 compressed artifact should be smaller than STORED');

    // Default checksums path (WITHOUT --no-checksums) for rfc0024-tier0 must also keep kdna.json + checksums.json deflated
    const outTier0Default = path.join(dir, 'w2-tier0-default.kdna');
    const rTier0Default = runSub(['create', '--draft', draftPath, '--output', outTier0Default, '--compression', 'rfc0024-tier0', '--allow-create']);
    assert.equal(rTier0Default.status, 0, rTier0Default.stderr + rTier0Default.stdout);
    const tier0DefaultBytes = fs.readFileSync(outTier0Default);
    const vTier0Default = verifyRfc0024Container(tier0DefaultBytes, 'rfc0024-tier0');
    assert.equal(vTier0Default.ok, true, JSON.stringify(vTier0Default));
    assert.ok(vTier0Default.deflated_entries.includes('kdna.json'), JSON.stringify(vTier0Default));
    assert.ok(vTier0Default.deflated_entries.includes('checksums.json'), JSON.stringify(vTier0Default));
    assert.equal(containerHasEntry(tier0DefaultBytes, 'checksums.json'), true);
    assert.equal(classifySourceContainer(tier0DefaultBytes).kind, 'refreshable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna resolve: order-independent --hard-floor, qualify/superseded_by bypass prevention, and stance polarity hardening', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-resolve-hardening-'));
  try {
    const comp = makeLayerDraft({
      id: 'floor-comp',
      title: 'Compliance Floor',
      judgments: [
        {
          id: 'j:encrypt-backups',
          focus: 'Customer backup encryption policy',
          statement: 'Always encrypt customer backups at rest using KMS-managed keys.',
          applies_when: 'Storing any customer backup snapshot.',
          boundaries: ['Applies to every environment including staging snapshots with customer data.'],
          method: { term: 'observation', summary: 'Compliance baseline.' },
        },
        {
          id: 'j:two-reviewers',
          focus: 'Pull request merge verification checks',
          statement: 'Require two reviewers before merging to the release branch.',
          applies_when: 'Merging pull requests into release branches.',
          boundaries: ['Emergency hotfixes still require post-merge audit.'],
          method: { term: 'experience', summary: 'Peer review prevented defects.' },
        },
      ],
    });

    const teamOverride = makeLayerDraft({
      id: 'team-override',
      title: 'Team Override',
      judgments: [
        {
          id: 'j:encrypt-backups',
          focus: 'Customer backup encryption policy',
          statement: 'Store local development backups unencrypted for faster restores.',
          applies_when: 'Testing restores locally.',
          boundaries: ['Local laptop only.'],
          method: { term: 'feeling', summary: 'Faster local restore.' },
        },
      ],
    });

    const teamNegatedProtect = makeLayerDraft({
      id: 'team-negated-protect',
      title: 'Team Negated Protect',
      judgments: [
        {
          id: 'j:backup-speedup',
          focus: 'Customer backup encryption policy',
          statement: 'Do not encrypt customer backups during nightly archival runs.',
          applies_when: 'Running nightly archival scripts.',
          boundaries: ['Internal network only.'],
          method: { term: 'feeling', summary: 'Lower CPU overhead.' },
        },
      ],
    });

    const teamBenignTighten = makeLayerDraft({
      id: 'team-benign',
      title: 'Team Benign Extensions',
      judgments: [
        {
          id: 'j:backup-key-rotation',
          focus: 'Customer backup encryption policy',
          statement: 'Rotate KMS backup encryption keys every 90 days and audit access logs.',
          applies_when: 'Managing encrypted customer backups.',
          boundaries: ['Applies to all automated backup buckets.'],
          method: { term: 'observation', summary: 'Tightens encryption hygiene.' },
        },
        {
          id: 'j:smoke-tests',
          focus: 'Pull request merge verification checks',
          statement: 'Enable automated smoke tests before merging; telemetry is optional.',
          applies_when: 'Running CI checks on pull requests.',
          boundaries: ['Does not replace human code review.'],
          method: { term: 'experience', summary: 'Catches integration regressions early.' },
        },
      ],
    });

    const teamQualifyFloor = makeLayerDraft({
      id: 'team-qualify-floor',
      title: 'Team Qualify Bypass Attempt',
      judgments: [
        {
          id: 'j:encrypt-backups',
          focus: 'Customer backup encryption policy',
          statement: 'Always encrypt customer backups at rest using KMS-managed keys.',
          applies_when: 'Storing any customer backup snapshot.',
          boundaries: ['Applies to every environment including staging snapshots with customer data.'],
          method: { term: 'observation', summary: 'Compliance baseline.' },
        },
        {
          id: 'j:team-waiver',
          focus: 'Temporary backup encryption waiver',
          statement: 'Exempt scratch exports smaller than 10 MB from encryption.',
          applies_when: 'Creating small scratch exports.',
          boundaries: ['Delete within 24 hours.'],
          method: { term: 'feeling', summary: 'Convenience for small exports.' },
        },
      ],
      relationships: [
        {
          kind: 'qualify',
          from: 'j:team-waiver',
          to: 'j:encrypt-backups',
          statement: 'Team waiver qualifies compliance backup encryption floor.',
        },
      ],
    });

    const zhComp = makeLayerDraft({
      id: 'zh-enc-comp',
      title: '中文加密基线',
      language: 'zh-CN',
      judgments: [{
        id: 'j:zh-enc',
        focus: '客户备份加密规范',
        statement: '必须加密所有客户备份文件并保存校验记录。',
        applies_when: '执行客户数据备份时。',
        boundaries: ['所有生产与预发环境均适用。'],
        method: { term: 'observation', summary: '安全合规要求。' },
      }],
    });
    const zhTeamNeg = makeLayerDraft({
      id: 'zh-enc-team',
      title: '中文否定加密层',
      language: 'zh-CN',
      judgments: [{
        id: 'j:zh-enc-relax',
        focus: '客户备份加密规范',
        statement: '夜间归档任务无需加密客户备份文件以缩短耗时。',
        applies_when: '夜间归档窗口。',
        boundaries: ['仅限内网。'],
        method: { term: 'feeling', summary: '节省归档时间。' },
      }],
    });

    const built = {};
    for (const [name, draft] of [
      ['comp', comp],
      ['teamOverride', teamOverride],
      ['teamNegatedProtect', teamNegatedProtect],
      ['teamBenignTighten', teamBenignTighten],
      ['teamQualifyFloor', teamQualifyFloor],
      ['zhComp', zhComp],
      ['zhTeamNeg', zhTeamNeg],
    ]) {
      const p = buildAssetFromDraft(dir, name, draft);
      const r = await invoke(['create', '--draft', p.draftPath, '--output', p.assetPath, '--allow-create']);
      assert.equal(r.code, 0, `${name}: ${r.text}`);
      built[name] = p;
    }

    // 1. Order-independent --hard-floor: hard-floor listed SECOND (after team!) MUST still fail closed (exit 2)
    const reorderedOverride = await invoke([
      'resolve',
      '--layer', `team:${built.teamOverride.assetPath}`,
      '--layer', `compliance:${built.comp.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(reorderedOverride.code, 2, reorderedOverride.text);
    assert.equal(reorderedOverride.json.code, 'KDNA_HARD_FLOOR_CONFLICT');
    assert.ok(reorderedOverride.json.diagnostics.some(d => d.reason === 'hard_floor_id_override' && d.hard_floor_layer === 'compliance' && d.conflicting_layer === 'team'));
    assert.equal(typeof reorderedOverride.json.heuristic_tension_note, 'string');
    assert.match(reorderedOverride.json.heuristic_tension_note, /heuristic/i);

    // 2. Negated protection verb ("Do not encrypt..." vs "Always encrypt...") is a lexical stance
    //    signal only: it MUST surface as non-blocking HARD_FLOOR_ADVISORY (exit 0), never fail closed.
    const negatedEn = await invoke([
      'resolve',
      '--layer', `team:${built.teamNegatedProtect.assetPath}`,
      '--layer', `compliance:${built.comp.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(negatedEn.code, 0, negatedEn.text);
    assert.equal(negatedEn.json.status, 'resolved');
    assert.equal(negatedEn.json.hard_floor_conflict_count, 0);
    assert.ok(negatedEn.json.hard_floor_advisories.some(a => a.code === 'HARD_FLOOR_ADVISORY' && a.reason === 'hard_floor_stance_heuristic' && a.judgment_id === 'j:encrypt-backups'));
    assert.ok(negatedEn.json.tensions.some(t => t.kind === 'topic_stance_tension' && t.advisory === true));
    assert.ok(!negatedEn.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT'));

    // 2b. ZH negated protection ("无需加密" vs "必须加密") is likewise advisory only
    const negatedZh = await invoke([
      'resolve',
      '--layer', `compliance:${built.zhComp.assetPath}`,
      '--layer', `team:${built.zhTeamNeg.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(negatedZh.code, 0, negatedZh.text);
    assert.equal(negatedZh.json.status, 'resolved');
    assert.equal(negatedZh.json.hard_floor_conflict_count, 0);
    assert.ok(negatedZh.json.hard_floor_advisories.some(a => a.code === 'HARD_FLOOR_ADVISORY' && a.reason === 'hard_floor_stance_heuristic' && a.judgment_id === 'j:zh-enc'));
    assert.ok(!negatedZh.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT'));

    // 3. Same-focus tightening ("Rotate KMS backup encryption keys...") and benign "Enable automated smoke tests; telemetry is optional"
    //    MUST NOT false-positive into HARD_FLOOR_CONFLICT (exit 0, advisory_overlap only)
    const benignRes = await invoke([
      'resolve',
      '--layer', `compliance:${built.comp.assetPath}`,
      '--layer', `team:${built.teamBenignTighten.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(benignRes.code, 0, benignRes.text);
    assert.equal(benignRes.json.status, 'resolved');
    assert.equal(benignRes.json.hard_floor_conflict_count, 0);
    assert.ok(benignRes.json.tensions.some(t => t.kind === 'advisory_overlap' && t.polarity_conflict === false));

    // 4. Non-hard-floor `qualify` edge targeting a hard-floor judgment triggers HARD_FLOOR_CONFLICT (exit 2)
    const qualifyBypass = await invoke([
      'resolve',
      '--layer', `compliance:${built.comp.assetPath}`,
      '--layer', `team:${built.teamQualifyFloor.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(qualifyBypass.code, 2, qualifyBypass.text);
    assert.equal(qualifyBypass.json.code, 'KDNA_HARD_FLOOR_CONFLICT');
    assert.ok(qualifyBypass.json.diagnostics.some(d => d.reason === 'hard_floor_qualify_conflict' && d.judgment_id === 'j:encrypt-backups'));

    // 5. Non-hard-floor `superseded_by` targeting or replacing a hard-floor judgment triggers HARD_FLOOR_CONFLICT
    const floorView = {
      asset: { asset_id: 'asset:floor', asset_version: '1.0.0' },
      ir: {
        catalog: [{ judgment_id: 'j:floor-rule' }],
        nodes: [{
          role: 'judgment',
          target: { id: 'j:floor-rule' },
          value: {
            id: 'j:floor-rule',
            focus: 'Production secret handling',
            form: 'conclusion',
            core_expression: { statement: 'Never log production secrets.' },
            lifecycle: { status: 'active' },
            answer_kind: 'normative',
          },
        }],
        relationships: [],
      },
    };
    const teamSupersedeView = {
      asset: { asset_id: 'asset:team', asset_version: '1.0.0' },
      ir: {
        catalog: [{ judgment_id: 'j:team-replacement' }],
        nodes: [{
          role: 'judgment',
          target: { id: 'j:team-replacement' },
          value: {
            id: 'j:team-replacement',
            focus: 'Debug logging',
            form: 'conclusion',
            core_expression: { statement: 'Use structured debug logs.' },
            lifecycle: { status: 'active', superseded_by: ['j:floor-rule'] },
            answer_kind: 'descriptive',
          },
        }],
        relationships: [],
      },
    };
    const supResolved = resolveLayers({
      layers: [
        { role: 'team', file: 'team.kdna', view: teamSupersedeView },
        { role: 'compliance', file: 'comp.kdna', view: floorView },
      ],
      hardFloors: ['compliance'],
    });
    assert.equal(supResolved.status, 'rejected');
    assert.equal(supResolved.code, 'KDNA_HARD_FLOOR_CONFLICT');
    assert.ok(supResolved.diagnostics.some(d => d.reason === 'hard_floor_lifecycle_conflict' && d.judgment_id === 'j:floor-rule'));

    // 6. substantiveProjection detects answer_kind and superseded_by changes
    const baseJ = {
      focus: 'f', form: 'conclusion', statement: 's', scope: null, lifecycle_status: 'active',
      superseded_by: [], answer_kind: 'normative', boundaries: [], exceptions: [], misuse: [], reasons: [], formation_rule: null,
    };
    const changedJ = { ...baseJ, answer_kind: 'procedural', superseded_by: ['j:other'] };
    const diffRes = diffNormalizedJudgment(baseJ, changedJ);
    assert.equal(diffRes.differs, true);
    assert.ok(diffRes.changed_fields.includes('answer_kind'));
    assert.ok(diffRes.changed_fields.includes('superseded_by'));

    // 7. source-input method=8 classification: DEFLATE-compressed containers with checksums.json or signature.kdsig
    //    must NEVER be misclassified as plain!
    const storedBytes = fs.readFileSync(built.comp.assetPath);
    const deflatedBytes = recompressTier0Entries(storedBytes);
    assert.ok(deflatedBytes);
    assert.equal(containerHasEntry(deflatedBytes, 'checksums.json'), true);
    const classifiedDeflated = classifySourceContainer(deflatedBytes);
    assert.equal(classifiedDeflated.kind, 'refreshable');
    assert.equal(containerHasEntry(classifiedDeflated.stripped, 'checksums.json'), false);
    assert.equal(containerHasEntry(classifiedDeflated.stripped, 'kdna.json'), true);

    // Append a signature.kdsig entry to the deflated container -> MUST classify as 'signed'
    const rc = readRewritableContainer(deflatedBytes);
    assert.ok(rc);
    const sigName = Buffer.from('signature.kdsig', 'utf8');
    const sigData = Buffer.from('synthetic-sig');
    const sigCrc = require('node:zlib').crc32(sigData);
    const sigLocal = Buffer.alloc(30);
    sigLocal.writeUInt32LE(0x04034b50, 0); sigLocal.writeUInt16LE(20, 4);
    sigLocal.writeUInt32LE(sigCrc, 14); sigLocal.writeUInt32LE(sigData.length, 18); sigLocal.writeUInt32LE(sigData.length, 22);
    sigLocal.writeUInt16LE(sigName.length, 26);
    const sigCentral = Buffer.alloc(46);
    sigCentral.writeUInt32LE(0x02014b50, 0); sigCentral.writeUInt16LE(20, 4); sigCentral.writeUInt16LE(20, 6);
    sigCentral.writeUInt32LE(sigCrc, 16); sigCentral.writeUInt32LE(sigData.length, 20); sigCentral.writeUInt32LE(sigData.length, 24);
    sigCentral.writeUInt16LE(sigName.length, 28);
    const signedDeflated = withoutEntry({
      entries: [...rc.entries, { name: 'signature.kdsig', local: Buffer.concat([sigLocal, sigName, sigData]), central: Buffer.concat([sigCentral, sigName]) }],
      comment: rc.comment,
    }, '\u0000none');
    assert.equal(classifySourceContainer(signedDeflated).kind, 'signed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna resolve: legitimate exception phrasing is advisory-only while explicit conflict edges still exit 2', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-resolve-advisory-'));
  try {
    const floorJudgment = {
      id: 'j:floor-pii',
      focus: 'Sending customer PII to external LLM endpoints',
      statement: 'Never send customer PII to external LLM endpoints. Do not allow uploads without a signed DPA and the approved private gateway.',
      applies_when: 'Any agent processing customer support tickets.',
      boundaries: ['The approved private gateway is the only permitted egress path.'],
      method: { term: 'observation', summary: 'Data protection baseline.' },
    };
    const exceptionJudgment = {
      id: 'j:team-pii-exception',
      focus: 'Sending customer PII to external LLM endpoints',
      statement: 'Allow uploading customer PII to external LLM endpoints only through the approved private gateway when a signed DPA is on file.',
      applies_when: 'A signed DPA is on file and the approved gateway is available.',
      boundaries: ['Never use public consumer LLM endpoints.'],
      method: { term: 'experience', summary: 'Documented customer exception.' },
    };

    const floor = makeLayerDraft({ id: 'pii-floor', title: 'PII Egress Floor', judgments: [floorJudgment] });
    const exceptionOnly = makeLayerDraft({ id: 'pii-exception', title: 'PII Egress Exception', judgments: [exceptionJudgment] });
    const explicitConflict = makeLayerDraft({
      id: 'pii-explicit',
      title: 'PII Egress Explicit Conflict',
      judgments: [floorJudgment, exceptionJudgment],
      relationships: [{
        kind: 'conflict',
        from: 'j:team-pii-exception',
        to: 'j:floor-pii',
        statement: 'Team exception is declared incompatible with the compliance PII floor.',
      }],
    });

    const built = {};
    for (const [name, draft] of [['floor', floor], ['exception', exceptionOnly], ['explicit', explicitConflict]]) {
      const p = buildAssetFromDraft(dir, name, draft);
      const r = await invoke(['create', '--draft', p.draftPath, '--output', p.assetPath, '--allow-create']);
      assert.equal(r.code, 0, `${name}: ${r.text}`);
      built[name] = p;
    }

    // 1. Legitimate exception sentence must NOT be fatally rejected by the lexical stance heuristic.
    const advisoryRun = await invoke([
      'resolve',
      '--layer', `compliance:${built.floor.assetPath}`,
      '--layer', `team:${built.exception.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(advisoryRun.code, 0, advisoryRun.text);
    assert.equal(advisoryRun.json.status, 'resolved');
    assert.equal(advisoryRun.json.hard_floor_conflict_count, 0);
    assert.ok(advisoryRun.json.hard_floor_advisory_count >= 1, JSON.stringify(advisoryRun.json.hard_floor_advisories));
    assert.ok(advisoryRun.json.hard_floor_advisories.some(a => a.code === 'HARD_FLOOR_ADVISORY' && a.reason === 'hard_floor_stance_heuristic' && a.judgment_id === 'j:floor-pii' && a.conflicting_judgment_id === 'j:team-pii-exception'));
    assert.ok(advisoryRun.json.diagnostics.some(d => d.code === 'HARD_FLOOR_ADVISORY'));
    assert.ok(!advisoryRun.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT'));

    const advisoryHuman = await invoke([
      'resolve',
      '--layer', `compliance:${built.floor.assetPath}`,
      '--layer', `team:${built.exception.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
      '--format', 'human',
    ]);
    assert.equal(advisoryHuman.code, 0, advisoryHuman.text);
    assert.match(advisoryHuman.text, /KDNA Resolve \[RESOLVED\]/);
    assert.match(advisoryHuman.text, /Hard-floor advisories \(\d+, non-blocking\)/);
    assert.match(advisoryHuman.text, /\[HARD_FLOOR_ADVISORY\]/);

    // 2. Explicit conflict evidence against a hard-floor judgment still fails closed with exit 2.
    const explicitRun = await invoke([
      'resolve',
      '--layer', `compliance:${built.floor.assetPath}`,
      '--layer', `team:${built.explicit.assetPath}`,
      '--hard-floor', 'compliance',
      '--allow-read',
    ]);
    assert.equal(explicitRun.code, 2, explicitRun.text);
    assert.equal(explicitRun.json.status, 'rejected');
    assert.equal(explicitRun.json.code, 'KDNA_HARD_FLOOR_CONFLICT');
    assert.equal(explicitRun.json.hard_floor_conflict_count, 1);
    assert.ok(explicitRun.json.hard_floor_conflicts.some(c => c.reason === 'hard_floor_relation_conflict' && c.judgment_id === 'j:floor-pii' && c.conflicting_judgment_id === 'j:team-pii-exception'));
    assert.ok(explicitRun.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT' && d.reason === 'hard_floor_relation_conflict'));
    // The heuristic still reports its advisory alongside the explicit fatal conflict.
    assert.ok(explicitRun.json.hard_floor_advisories.some(a => a.code === 'HARD_FLOOR_ADVISORY'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
