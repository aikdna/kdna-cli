'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Readable, Writable } = require('node:stream');

const { run } = require('../src/public-cli.js');
const { verifyRfc0024Container } = require('../src/source-input.js');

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
} = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id,
      asset_uid: `uid:${id}`,
      version,
      language,
      title,
      summary: `Layer asset ${title} for multi-layer resolution testing.`,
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

    // 1. Requires --allow-read
    const noConsent = await invoke([
      'resolve',
      '--layer', `compliance:${pComp.assetPath}`,
      '--layer', `team:${pTeam.assetPath}`,
    ]);
    assert.equal(noConsent.code, 1);
    assert.equal(noConsent.json.code, 'KDNA_READ_PERMISSION_REQUIRED');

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
    assert.ok(hardFloorFail.json.hard_floor_conflict_count >= 2);
    assert.ok(hardFloorFail.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT' && d.reason === 'hard_floor_id_override' && d.judgment_id === 'j:deploy-gate'));
    assert.ok(hardFloorFail.json.diagnostics.some(d => d.code === 'HARD_FLOOR_CONFLICT' && d.reason === 'hard_floor_stance_conflict' && d.judgment_id === 'j:pii-egress'));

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
    assert.ok(zhRes.json.diagnostics.some(d => d.reason === 'hard_floor_stance_conflict' && d.judgment_id === 'j:zh-audit' && d.conflicting_judgment_id === 'j:zh-audit-bypass'));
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

test('kdna create --compression: none default parity, invalid value rejection, and fail-closed KDNA_COMPRESSION_UNSUPPORTED on 0.37.16', async () => {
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

    // 2. Explicit --compression none matches default omitted --compression byte-for-byte (with --no-checksums or full)
    const defaultOut = path.join(dir, 'default.kdna');
    const noneOut = path.join(dir, 'none.kdna');
    const rDef = await invoke(['create', '--draft', draftPath, '--output', defaultOut, '--allow-create']);
    const rNone = await invoke(['create', '--draft', draftPath, '--output', noneOut, '--compression', 'none', '--allow-create']);
    assert.equal(rDef.code, 0, rDef.text);
    assert.equal(rNone.code, 0, rNone.text);
    assert.equal(rDef.json.compression, undefined);
    assert.equal(rNone.json.compression, undefined);
    assert.equal(fs.readFileSync(defaultOut).equals(fs.readFileSync(noneOut)), true);

    // 3. On bundled @aikdna/kdna-core@0.37.16 (no RFC-0024 writer), tier0 and tier1 MUST fail closed (never write uncompressed!)
    const tier0Out = path.join(dir, 'tier0-should-not-exist.kdna');
    const tier1Out = path.join(dir, 'tier1-should-not-exist.kdna');
    const rTier0 = await invoke(['create', '--draft', draftPath, '--output', tier0Out, '--compression', 'rfc0024-tier0', '--allow-create']);
    const rTier1 = await invoke(['create', '--draft', draftPath, '--output', tier1Out, '--compression', 'rfc0024-tier1', '--allow-create']);

    const corePkg = require('@aikdna/kdna-core/package.json');
    if (corePkg.version === '0.37.16') {
      assert.equal(rTier0.code, 1, rTier0.text);
      assert.equal(rTier0.json.code, 'KDNA_COMPRESSION_UNSUPPORTED');
      assert.equal(rTier0.json.compression, 'rfc0024-tier0');
      assert.equal(fs.existsSync(tier0Out), false, 'must NOT write uncompressed output when rfc0024-tier0 is unsupported');

      assert.equal(rTier1.code, 1, rTier1.text);
      assert.equal(rTier1.json.code, 'KDNA_COMPRESSION_UNSUPPORTED');
      assert.equal(rTier1.json.compression, 'rfc0024-tier1');
      assert.equal(fs.existsSync(tier1Out), false, 'must NOT write uncompressed output when rfc0024-tier1 is unsupported');
    }

    // 4. explain KDNA_COMPRESSION_UNSUPPORTED
    const explainComp = await invoke(['explain', 'KDNA_COMPRESSION_UNSUPPORTED']);
    assert.equal(explainComp.code, 0);
    assert.equal(explainComp.json.exit_code, 1);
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

    const rNone = runSub(['create', '--draft', draftPath, '--output', outNone, '--allow-create', '--no-checksums']);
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
    assert.ok(tier1Bytes.length < fs.readFileSync(outNone).length, 'tier1 compressed artifact should be smaller than STORED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
