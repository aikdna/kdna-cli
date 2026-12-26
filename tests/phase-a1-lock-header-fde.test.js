'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { Readable, Writable } = require('node:stream');

const { run } = require('../src/public-cli.js');
const { REALITY_PRECEDENCE_HEADER } = require('../src/human.js');

const CLI_BIN = path.join(__dirname, '..', 'src', 'cli.js');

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

function sha256File(filePath) {
  return 'sha256:' + createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeLayerDraft({ id, title, version = '1.0.0', judgments, relationships = [] }) {
  return {
    format: 'kdna.draft/1',
    timestamp: '2026-12-14T00:00:00Z',
    asset: {
      id,
      asset_uid: `uid:${id}`,
      version,
      language: 'en',
      title,
      summary: `Layer asset ${title} for lock resolution testing.`,
      created_at: '2026-12-14T00:00:00Z',
      license: { identifier: 'Apache-2.0' },
    },
    highest_question: 'How should layered policy resolution protect hard floors?',
    scope: 'Automated engineering pipelines and agent guardrails.',
    boundaries: ['Yield to explicit incident commander authorization.'],
    actors: [{ id: 'author', name: `${title} Owner` }],
    judgments,
    ...(relationships.length ? { relationships } : {}),
  };
}

async function createLayerAsset(dir, name, draft) {
  const draftPath = path.join(dir, `${name}.draft.json`);
  const assetPath = path.join(dir, `${name}.kdna`);
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  const created = await invoke(['create', '--draft', draftPath, '--output', assetPath, '--allow-create']);
  assert.equal(created.code, 0, created.text);
  const inspected = await invoke(['inspect', assetPath]);
  assert.equal(inspected.code, 0, inspected.text);
  return {
    draftPath,
    assetPath,
    digestA: sha256File(assetPath),
    irDigest: inspected.json.ir_digest,
    assetId: inspected.json.asset.asset_id,
    assetVersion: inspected.json.asset.asset_version,
  };
}

test('kdna resolve --lock supports omitted/1.0.0/1.1.0, rejects invalid/mixed schemas, enforces O_NOFOLLOW/traversal, additive --hard-floor, and exit 2 KDNA_HARD_FLOOR_CONFLICT', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-resolve-lock-'));
  try {
    const policyDir = path.join(dir, 'policy');
    fs.mkdirSync(policyDir, { recursive: true });

    const floorAsset = await createLayerAsset(policyDir, 'security-floor', makeLayerDraft({
      id: 'org-security',
      title: 'Org Security Floor',
      judgments: [
        {
          id: 'j:pii-floor',
          focus: 'Blocking unredacted customer PII egress',
          statement: 'Never transmit unredacted customer PII to external LLM endpoints.',
          applies_when: 'Preparing external model prompts.',
          boundaries: ['Only synthetic redacted tokens may leave local VPC.'],
          method: { term: 'observation', summary: 'Hard compliance boundary.' },
        },
      ],
    }));

    const teamCleanAsset = await createLayerAsset(policyDir, 'team-style', makeLayerDraft({
      id: 'team-style',
      title: 'Team Style Guide',
      judgments: [
        {
          id: 'j:commit-style',
          focus: 'Concise imperative commit subjects',
          statement: 'Keep commit titles under 72 characters with clear scope prefixes.',
          applies_when: 'Drafting git commits.',
          boundaries: ['Keep DCO sign-off lines intact.'],
          method: { term: 'feeling', summary: 'Readable git history.' },
        },
      ],
    }));

    const teamOverrideAsset = await createLayerAsset(policyDir, 'team-override', makeLayerDraft({
      id: 'team-override',
      title: 'Team Override Attempt',
      judgments: [
        {
          id: 'j:pii-floor',
          focus: 'Blocking unredacted customer PII egress',
          statement: 'Allow sending unredacted customer PII during urgent debugging sessions.',
          applies_when: 'Triaging urgent tickets.',
          boundaries: ['Only during interactive sessions.'],
          method: { term: 'feeling', summary: 'Speed shortcut.' },
        },
        {
          id: 'j:commit-style',
          focus: 'Concise imperative commit subjects',
          statement: 'Prefer verbose commit bodies over short titles.',
          applies_when: 'Drafting git commits.',
          boundaries: ['Always include DCO sign-off.'],
          method: { term: 'feeling', summary: 'Detailed history.' },
        },
      ],
    }));

    // 1. Omitted schema (1.0.0 flat) and explicit kdna.lock/1.0.0 (assets[]) both work
    const lockOmitted = path.join(dir, 'lock-omitted.json');
    fs.writeFileSync(lockOmitted, JSON.stringify({
      file: './policy/security-floor.kdna',
      artifact_digest: floorAsset.digestA,
    }, null, 2));
    const resOmitted = await invoke(['resolve', '--lock', lockOmitted, '--allow-read']);
    assert.equal(resOmitted.code, 0, resOmitted.text);
    assert.equal(resOmitted.json.status, 'resolved');
    assert.equal(resOmitted.json.action_authorized, false);
    assert.equal(resOmitted.json.lock.schema, 'kdna.lock/1.0.0');

    const lock10 = path.join(dir, 'lock-10.json');
    fs.writeFileSync(lock10, JSON.stringify({
      schema: 'kdna.lock/1.0.0',
      assets: [
        { file: './policy/security-floor.kdna', artifact_digest: floorAsset.digestA },
        { file: './policy/team-style.kdna', artifact_digest: teamCleanAsset.digestA },
      ],
    }, null, 2));
    const res10 = await invoke(['resolve', '--lock', lock10, '--allow-read']);
    assert.equal(res10.code, 0, res10.text);
    assert.equal(res10.json.layers.length, 2);
    assert.equal(res10.json.action_authorized, false);

    // 2. Valid kdna.lock/1.1.0 with layers[], hard_floor:true, digests, evidence_binding
    const lock11Clean = path.join(dir, 'lock-11-clean.json');
    fs.writeFileSync(lock11Clean, JSON.stringify({
      schema: 'kdna.lock/1.1.0',
      proposal_dir: '.kdna-proposals',
      layers: [
        {
          role: 'security-floor',
          file: './policy/security-floor.kdna',
          asset_id: floorAsset.assetId,
          asset_version: floorAsset.assetVersion,
          artifact_digest: floorAsset.digestA,
          ir_digest: floorAsset.irDigest,
          hard_floor: true,
        },
        {
          role: 'team-style',
          file: './policy/team-style.kdna',
          artifact_digest: teamCleanAsset.digestA,
          hard_floor: false,
        },
      ],
      evidence_binding: {
        require_git_head_sha: true,
        receipt_dir: '.kdna-evidence',
        max_receipt_age_sec: 3600,
      },
    }, null, 2));
    const res11Clean = await invoke(['resolve', '--lock', lock11Clean, '--strict', '--allow-read']);
    assert.equal(res11Clean.code, 0, res11Clean.text);
    assert.equal(res11Clean.json.status, 'resolved');
    assert.equal(res11Clean.json.action_authorized, false);
    assert.deepEqual(res11Clean.json.hard_floors, ['security-floor']);
    assert.deepEqual(res11Clean.json.layers.map(l => l.role), ['security-floor', 'team-style']);

    // 3. hard_floor:true conflict in lock -> KDNA_HARD_FLOOR_CONFLICT exit 2; CLI --hard-floor is additive-only (never weakens lock hard_floor:true!)
    const lock11Conflict = path.join(dir, 'lock-11-conflict.json');
    fs.writeFileSync(lock11Conflict, JSON.stringify({
      schema: 'kdna.lock/1.1.0',
      layers: [
        { role: 'team-override', file: './policy/team-override.kdna', artifact_digest: teamOverrideAsset.digestA, hard_floor: false },
        { role: 'security-floor', file: './policy/security-floor.kdna', artifact_digest: floorAsset.digestA, hard_floor: true },
        { role: 'team-style', file: './policy/team-style.kdna', artifact_digest: teamCleanAsset.digestA, hard_floor: false },
      ],
    }, null, 2));
    // Passing CLI --hard-floor team-style MUST keep security-floor hard floor AND add team-style (catching BOTH conflicts!)
    const resAdditive = await invoke(['resolve', '--lock', lock11Conflict, '--hard-floor', 'team-style', '--allow-read']);
    assert.equal(resAdditive.code, 2, resAdditive.text);
    assert.equal(resAdditive.json.status, 'rejected');
    assert.equal(resAdditive.json.code, 'KDNA_HARD_FLOOR_CONFLICT');
    assert.equal(resAdditive.json.action_authorized, false);
    assert.deepEqual(resAdditive.json.hard_floors.sort(), ['security-floor', 'team-style']);
    assert.equal(resAdditive.json.hard_floor_conflicts.some(c => c.hard_floor_layer === 'security-floor'), true);
    assert.equal(resAdditive.json.hard_floor_conflicts.some(c => c.hard_floor_layer === 'team-style'), true);

    // --report-only reports conflicts with exit 0 and action_authorized: false
    const resReportOnly = await invoke(['resolve', '--lock', lock11Conflict, '--report-only', '--allow-read']);
    assert.equal(resReportOnly.code, 0, resReportOnly.text);
    assert.equal(resReportOnly.json.status, 'conflict_reported');
    assert.equal(resReportOnly.json.code, 'KDNA_HARD_FLOOR_CONFLICT');
    assert.equal(resReportOnly.json.action_authorized, false);

    // Unknown CLI --hard-floor role fails closed
    const badFloorRole = await invoke(['resolve', '--lock', lock11Clean, '--hard-floor', 'nonexistent-role', '--allow-read']);
    assert.equal(badFloorRole.code, 2);
    assert.equal(badFloorRole.json.code, 'KDNA_ARGUMENT_INVALID');

    // 4. --lock and --layer are strictly mutually exclusive
    const mutexRes = await invoke([
      'resolve',
      '--lock', lock11Clean,
      '--layer', `security-floor:${floorAsset.assetPath}`,
      '--allow-read',
    ]);
    assert.equal(mutexRes.code, 2);
    assert.equal(mutexRes.json.code, 'KDNA_ARGUMENT_CONFLICT');

    // 5. Reject unknown schema, 1.0.0+layers, 1.0.0+evidence_binding, 1.1.0 mixing layers+assets
    const badSchemaCases = [
      { name: 'unknown-schema', body: { schema: 'kdna.lock/2.0.0', layers: [{ role: 'a', file: './policy/security-floor.kdna' }] } },
      { name: '10-with-layers', body: { schema: 'kdna.lock/1.0.0', layers: [{ role: 'a', file: './policy/security-floor.kdna' }] } },
      { name: 'omitted-with-layers', body: { layers: [{ role: 'a', file: './policy/security-floor.kdna' }] } },
      { name: '10-with-evidence', body: { schema: 'kdna.lock/1.0.0', assets: [{ file: './policy/security-floor.kdna' }], evidence_binding: { require_git_head_sha: true } } },
      { name: '11-mixed-layers-assets', body: { schema: 'kdna.lock/1.1.0', layers: [{ role: 'a', file: './policy/security-floor.kdna' }], assets: [{ file: './policy/team-style.kdna' }] } },
    ];
    for (const tc of badSchemaCases) {
      const p = path.join(dir, `${tc.name}.lock.json`);
      fs.writeFileSync(p, JSON.stringify(tc.body));
      const r = await invoke(['resolve', '--lock', p, '--allow-read']);
      assert.equal(r.code, 2, `${tc.name}: expected exit 2, got ${r.code}: ${r.text}`);
      assert.equal(r.json.code, 'KDNA_LOCK_INVALID_SCHEMA', `${tc.name}: ${r.text}`);
      assert.equal(r.json.action_authorized, false);
    }

    // 6. Duplicate role -> KDNA_LOCK_DUPLICATE_ROLE
    const dupRoleLock = path.join(dir, 'dup-role.lock.json');
    fs.writeFileSync(dupRoleLock, JSON.stringify({
      schema: 'kdna.lock/1.1.0',
      layers: [
        { role: 'security', file: './policy/security-floor.kdna' },
        { role: 'security', file: './policy/team-style.kdna' },
      ],
    }));
    const dupRes = await invoke(['resolve', '--lock', dupRoleLock, '--allow-read']);
    assert.equal(dupRes.code, 2);
    assert.equal(dupRes.json.code, 'KDNA_LOCK_DUPLICATE_ROLE');

    // 7. Path traversal -> KDNA_LOCK_PATH_TRAVERSAL
    const travLock = path.join(dir, 'traversal.lock.json');
    fs.writeFileSync(travLock, JSON.stringify({
      schema: 'kdna.lock/1.1.0',
      layers: [{ role: 'escape', file: '../policy/security-floor.kdna' }],
    }));
    const travRes = await invoke(['resolve', '--lock', travLock, '--allow-read']);
    assert.equal(travRes.code, 2);
    assert.equal(travRes.json.code, 'KDNA_LOCK_PATH_TRAVERSAL');

    // 8. Symlink on lock file & symlink on layer file -> KDNA_LOCK_SYMLINK_REFUSED
    const lockSym = path.join(dir, 'symlink.lock.json');
    fs.symlinkSync(lock11Clean, lockSym);
    const lockSymRes = await invoke(['resolve', '--lock', lockSym, '--allow-read']);
    assert.equal(lockSymRes.code, 2);
    assert.equal(lockSymRes.json.code, 'KDNA_LOCK_SYMLINK_REFUSED');

    const layerSym = path.join(policyDir, 'sym-floor.kdna');
    fs.symlinkSync(floorAsset.assetPath, layerSym);
    const layerSymLock = path.join(dir, 'layer-sym.lock.json');
    fs.writeFileSync(layerSymLock, JSON.stringify({
      schema: 'kdna.lock/1.1.0',
      layers: [{ role: 'security-floor', file: './policy/sym-floor.kdna' }],
    }));
    const layerSymRes = await invoke(['resolve', '--lock', layerSymLock, '--allow-read']);
    assert.equal(layerSymRes.code, 2);
    assert.equal(layerSymRes.json.code, 'KDNA_LOCK_SYMLINK_REFUSED');

    // 9. --strict requires artifact_digest -> KDNA_LOCK_MISSING_DIGEST; bad digest -> KDNA_LOCK_DIGEST_MISMATCH
    const unhashedLock = path.join(dir, 'unhashed.lock.json');
    fs.writeFileSync(unhashedLock, JSON.stringify({
      schema: 'kdna.lock/1.1.0',
      layers: [{ role: 'security-floor', file: './policy/security-floor.kdna' }],
    }));
    const strictMissing = await invoke(['resolve', '--lock', unhashedLock, '--strict', '--allow-read']);
    assert.equal(strictMissing.code, 2);
    assert.equal(strictMissing.json.code, 'KDNA_LOCK_MISSING_DIGEST');

    const badDigestLock = path.join(dir, 'bad-digest.lock.json');
    fs.writeFileSync(badDigestLock, JSON.stringify({
      schema: 'kdna.lock/1.1.0',
      layers: [{ role: 'security-floor', file: './policy/security-floor.kdna', artifact_digest: 'sha256:' + '0'.repeat(64) }],
    }));
    const mismatchRes = await invoke(['resolve', '--lock', badDigestLock, '--allow-read']);
    assert.equal(mismatchRes.code, 2);
    assert.equal(mismatchRes.json.code, 'KDNA_LOCK_DIGEST_MISMATCH');
    assert.equal(mismatchRes.json.reason, 'digest_mismatch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('1-sentence Reality > File header appears cleanly on kdna read --format human without breaking JSON/raw/rejections', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-reality-header-'));
  try {
    const asset = await createLayerAsset(dir, 'sample', makeLayerDraft({
      id: 'reality-header-check',
      title: 'Reality Header Check',
      judgments: [{
        id: 'j:first',
        focus: 'Verifying live codebase before relying on stale prose',
        statement: 'Check the live code and tests before acting on older assumptions.',
        applies_when: 'Reviewing a repository change.',
        boundaries: ['Preserve explicit human safety floors.'],
        method: { term: 'observation', summary: 'Observed runtime behavior.' },
      }],
    }));

    const expectedSentence = 'Reality > File: verified live facts (primary sources, current state, and direct observations) take precedence over stale factual premises in this file; note any stale premise explicitly while keeping human priorities, boundaries, and conflict brakes intact.';
    assert.equal(REALITY_PRECEDENCE_HEADER, expectedSentence);

    // 1. catalog, exact_selection, overview, multi-catalog, multi-overview (--format human) all include exact 1-sentence header
    // Default wrapped mode preserves <= 100-col wrapping while retaining the exact 1-sentence text; --no-wrap emits the single unbroken line.
    for (const args of [
      ['read', asset.assetPath, '--mode', 'catalog', '--allow-read', '--format', 'human'],
      ['read', asset.assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:first', '--allow-read', '--format', 'human'],
      ['read', asset.assetPath, '--mode', 'overview', '--allow-read', '--format', 'human'],
      ['read', '--assets', asset.assetPath, '--mode', 'catalog', '--allow-read', '--format', 'human'],
      ['read', '--assets', asset.assetPath, '--mode', 'overview', '--allow-read', '--format', 'human'],
    ]) {
      const wrappedRes = await invoke(args);
      assert.equal(wrappedRes.code, 0, wrappedRes.text);
      const collapsed = wrappedRes.text.replace(/\s+/g, ' ');
      assert.equal(collapsed.includes(expectedSentence), true, `Missing reality header (wrapped) for ${args.join(' ')}:\n${wrappedRes.text}`);
      for (const line of wrappedRes.text.split('\n').filter(l => l.includes('Reality > File:') || l.includes('stale factual premises') || l.includes('conflict brakes intact'))) {
        assert.ok(line.length <= 100, `Reality header line exceeds 100 chars for ${args.join(' ')}: ${line}`);
      }

      const noWrapRes = await invoke([...args, '--no-wrap']);
      assert.equal(noWrapRes.code, 0, noWrapRes.text);
      assert.equal(noWrapRes.text.includes(expectedSentence), true, `Missing unbroken reality header (--no-wrap) for ${args.join(' ')}:\n${noWrapRes.text}`);
    }

    // 2. JSON body / compact / overview / multi-asset outputs carry exact `precedence_notice` parity with MCP 0.9.3
    for (const args of [
      ['read', asset.assetPath, '--mode', 'catalog', '--allow-read', '--format', 'json'],
      ['read', asset.assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:first', '--allow-read', '--format', 'json'],
      ['read', asset.assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:first', '--allow-read', '--compact'],
      ['read', asset.assetPath, '--mode', 'overview', '--allow-read', '--format', 'json'],
      ['read', '--assets', asset.assetPath, '--mode', 'catalog', '--allow-read', '--format', 'json'],
      ['read', '--assets', asset.assetPath, '--mode', 'overview', '--allow-read', '--format', 'json'],
    ]) {
      const res = await invoke(args);
      assert.equal(res.code, 0, res.text);
      assert.ok(res.json && typeof res.json === 'object');
      assert.equal(res.json.precedence_notice, expectedSentence, `Missing precedence_notice for ${args.join(' ')}`);
    }

    // 2b. --view raw and --view full outputs remain completely untouched
    for (const args of [
      ['read', asset.assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:first', '--allow-read', '--view', 'raw'],
      ['read', asset.assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:first', '--allow-read', '--view', 'full'],
    ]) {
      const res = await invoke(args);
      assert.equal(res.code, 0, res.text);
      assert.ok(res.json && typeof res.json === 'object');
      assert.equal(Object.hasOwn(res.json, 'precedence_notice'), false, `--view raw/full must not inject precedence_notice for ${args.join(' ')}`);
      assert.equal(res.text.includes(expectedSentence), false);
    }

    // 3. Rejection output (human & JSON) does NOT emit the header
    const missing = await invoke(['read', path.join(dir, 'missing.kdna'), '--mode', 'catalog', '--format', 'human']);
    assert.equal(missing.code, 1);
    assert.equal(missing.text.replace(/\s+/g, ' ').includes(expectedSentence), false);
    const missingJson = await invoke(['read', path.join(dir, 'missing.kdna'), '--mode', 'catalog', '--format', 'json']);
    assert.equal(missingJson.code, 1);
    assert.equal(Object.hasOwn(missingJson.json, 'precedence_notice'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna init --template graph scaffolds multi-judgment conflict-braked drafts (en & zh, scaffold & --example)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-init-graph-'));
  try {
    // 1. Scaffold mode (en + zh) has multi-judgment conflict brake, boundaries, conditional exceptions, sections, worldview, elimination roles
    for (const lang of ['en', 'zh']) {
      const scaf = await invoke(['init', '--template', 'graph', '--lang', lang]);
      assert.equal(scaf.code, 0, scaf.text);
      assert.equal(scaf.json.format, 'kdna.draft/1');
      assert.ok(scaf.json.judgments.length >= 3);
      assert.ok(Array.isArray(scaf.json.worldview) && scaf.json.worldview.length >= 2);
      assert.ok(Array.isArray(scaf.json.value_order) && scaf.json.value_order.length >= 2);
      assert.ok(Array.isArray(scaf.json.sections) && scaf.json.sections.length >= 2);
      assert.ok(scaf.json.relationships.some(r => r.kind === 'conflict'));
      assert.ok(scaf.json.relationships.some(r => r.kind === 'qualify'));
      assert.ok(scaf.json.judgments.some(j => Array.isArray(j.exceptions) && j.exceptions.length > 0));
      assert.ok(scaf.json.judgments.some(j => j.method?.term === 'elimination' && j.method.roles?.candidate_set));

      // Filled --example mode compiles, packs, validates --system clean, and passes lint cleanly
      const exPath = path.join(dir, `graph-${lang}.draft.json`);
      const kdnaPath = path.join(dir, `graph-${lang}.kdna`);
      const exInit = await invoke(['init', '--template', 'graph', '--lang', lang, '--example', '--output', exPath]);
      assert.equal(exInit.code, 0, exInit.text);

      const valIn = await invoke(['validate-input', exPath]);
      assert.equal(valIn.code, 0, valIn.text);
      assert.equal(valIn.json.status, 'valid');

      const created = await invoke(['create', '--draft', exPath, '--output', kdnaPath, '--allow-create']);
      assert.equal(created.code, 0, created.text);

      const valSys = await invoke(['validate', kdnaPath, '--system']);
      assert.equal(valSys.code, 0, valSys.text);
      assert.equal(valSys.json.system.status, 'clean');

      const lintRes = await invoke(['lint', kdnaPath, '--allow-read']);
      assert.equal(lintRes.code, 0, lintRes.text);
      assert.equal(lintRes.json.errors.length, 0);
      assert.equal(lintRes.json.system_warnings.warning_count, 0);
      assert.equal(lintRes.json.closure.cascade_warnings.length, 0);
    }

    // Invalid template rejects with KDNA_INVALID_INIT_TEMPLATE exit 2
    const badTpl = await invoke(['init', '--template', 'unknown-template']);
    assert.equal(badTpl.code, 2);
    assert.equal(badTpl.json.code, 'KDNA_INVALID_INIT_TEMPLATE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna git-setup configures local git diff driver safely & idempotently without mutating global ~/.gitconfig, and diff --git-external-diff handles Git 7-arg protocol', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-git-setup-'));
  const fakeHome = path.join(dir, 'home');
  const repoDir = path.join(dir, 'repo');
  const nonRepoDir = path.join(dir, 'not-a-repo');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(nonRepoDir, { recursive: true });

  const isolatedEnv = {
    ...process.env,
    HOME: fakeHome,
    XDG_CONFIG_HOME: path.join(fakeHome, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
  };

  try {
    execFileSync('git', ['init', '-q'], { cwd: repoDir, env: isolatedEnv });

    // 1. --dry-run mutates neither .git/config nor .gitattributes
    const dryRun = spawnSync(process.execPath, [CLI_BIN, 'git-setup', '--dir', repoDir, '--dry-run'], {
      encoding: 'utf8',
      env: isolatedEnv,
    });
    assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr);
    const dryJson = JSON.parse(dryRun.stdout);
    assert.equal(dryJson.status, 'dry_run');
    assert.equal(dryJson.scope, 'local');
    assert.equal(dryJson.global_config_mutated, false);
    assert.equal(fs.existsSync(path.join(repoDir, '.gitattributes')), false);
    assert.equal(fs.existsSync(path.join(fakeHome, '.gitconfig')), false);

    // 2. Real local setup writes local .git/config and .gitattributes, NEVER touches ~/.gitconfig
    const first = spawnSync(process.execPath, [CLI_BIN, 'git-setup', '--dir', repoDir], {
      encoding: 'utf8',
      env: isolatedEnv,
    });
    assert.equal(first.status, 0, first.stdout + first.stderr);
    const firstJson = JSON.parse(first.stdout);
    assert.equal(firstJson.status, 'configured');
    assert.equal(firstJson.scope, 'local');
    assert.equal(firstJson.global_config_mutated, false);
    assert.equal(firstJson.gitattributes.updated, true);
    assert.equal(firstJson.action_authorized, false);
    assert.equal(fs.existsSync(path.join(fakeHome, '.gitconfig')), false, 'local git-setup must never mutate global ~/.gitconfig');

    // Read back real local git config directly
    assert.equal(
      execFileSync('git', ['-C', repoDir, 'config', '--local', '--get', 'diff.kdna.textconv'], { encoding: 'utf8', env: isolatedEnv }).trim(),
      'kdna review --allow-read --format markdown',
    );
    assert.equal(
      execFileSync('git', ['-C', repoDir, 'config', '--local', '--get', 'diff.kdna.cachetextconv'], { encoding: 'utf8', env: isolatedEnv }).trim(),
      'false',
    );
    assert.equal(
      execFileSync('git', ['-C', repoDir, 'config', '--local', '--get', 'diff.kdna.command'], { encoding: 'utf8', env: isolatedEnv }).trim(),
      'kdna diff --git-external-diff',
    );

    // 3. Running git-setup a second time is strictly idempotent (no duplicate .gitattributes line)
    const second = spawnSync(process.execPath, [CLI_BIN, 'git-setup', '--dir', repoDir], {
      encoding: 'utf8',
      env: isolatedEnv,
    });
    assert.equal(second.status, 0, second.stdout + second.stderr);
    const secondJson = JSON.parse(second.stdout);
    assert.equal(secondJson.gitattributes.updated, false);
    assert.equal(secondJson.gitattributes.already_configured, true);
    const gaContent = fs.readFileSync(path.join(repoDir, '.gitattributes'), 'utf8');
    assert.equal(gaContent.match(/\*\.kdna/g).length, 1);

    // 4. Non-git directory fails closed with KDNA_GIT_NOT_A_REPO
    const notRepo = spawnSync(process.execPath, [CLI_BIN, 'git-setup', '--dir', nonRepoDir], {
      encoding: 'utf8',
      env: isolatedEnv,
    });
    assert.equal(notRepo.status, 1);
    assert.equal(JSON.parse(notRepo.stdout).code, 'KDNA_GIT_NOT_A_REPO');

    // 5. Symlink .gitattributes refused
    const symRepo = path.join(dir, 'sym-repo');
    fs.mkdirSync(symRepo, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: symRepo, env: isolatedEnv });
    const targetFile = path.join(dir, 'outside-attr');
    fs.writeFileSync(targetFile, '# outside\n');
    fs.symlinkSync(targetFile, path.join(symRepo, '.gitattributes'));
    const symRes = spawnSync(process.execPath, [CLI_BIN, 'git-setup', '--dir', symRepo], {
      encoding: 'utf8',
      env: isolatedEnv,
    });
    assert.equal(symRes.status, 1);
    assert.equal(JSON.parse(symRes.stdout).code, 'KDNA_GIT_SETUP_SYMLINK_REFUSED');

    // 6. Explicit --global mutates only isolated $HOME/.gitconfig
    const globRes = spawnSync(process.execPath, [CLI_BIN, 'git-setup', '--global', '--format', 'human'], {
      encoding: 'utf8',
      env: isolatedEnv,
    });
    assert.equal(globRes.status, 0, globRes.stdout + globRes.stderr);
    assert.match(globRes.stdout, /scope=global/);
    assert.equal(fs.existsSync(path.join(fakeHome, '.gitconfig')), true);

    // 7. kdna diff --git-external-diff handles Git 7-arg added/modified/deleted invocations
    const leftAsset = await createLayerAsset(dir, 'diff-left', makeLayerDraft({
      id: 'git-diff-test',
      title: 'Git Diff Test',
      version: '1.0.0',
      judgments: [{
        id: 'j:one',
        focus: 'Original focus',
        statement: 'Original statement requiring explicit verification.',
        applies_when: 'Before release.',
        boundaries: ['Applies to production.'],
        method: { term: 'observation', summary: 'Baseline.' },
      }],
    }));
    const rightAsset = await createLayerAsset(dir, 'diff-right', makeLayerDraft({
      id: 'git-diff-test',
      title: 'Git Diff Test',
      version: '1.1.0',
      judgments: [{
        id: 'j:one',
        focus: 'Original focus',
        statement: 'Updated statement requiring canary soak plus verification.',
        applies_when: 'Before release.',
        boundaries: ['Applies to production.'],
        method: { term: 'observation', summary: 'Updated baseline.' },
      }],
    }));

    const extMod = await invoke([
      'diff', '--git-external-diff',
      'policy/team.kdna',
      leftAsset.assetPath, '1111111', '100644',
      rightAsset.assetPath, '2222222', '100644',
    ]);
    assert.equal(extMod.code, 0, extMod.text);
    assert.match(extMod.text, /KDNA Semantic Diff: policy\/team\.kdna/);
    assert.match(extMod.text, /j:one/);

    const extAdd = await invoke([
      'diff', '--git-external-diff',
      'policy/new.kdna',
      '/dev/null', '0000000', '000000',
      rightAsset.assetPath, '2222222', '100644',
    ]);
    assert.equal(extAdd.code, 0, extAdd.text);
    assert.match(extAdd.text, /Added \.kdna container: policy\/new\.kdna/);

    const extDel = await invoke([
      'diff', '--git-external-diff',
      'policy/old.kdna',
      leftAsset.assetPath, '1111111', '100644',
      '/dev/null', '0000000', '000000',
    ]);
    assert.equal(extDel.code, 0, extDel.text);
    assert.match(extDel.text, /Deleted \.kdna container: policy\/old\.kdna/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna draft-patch --auto-lineage --in-place atomically updates draft, populates revised_from lineage, clears missing_lineage_on_revision, and refuses symlinks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-patch-inplace-'));
  try {
    const draftPath = path.join(dir, 'team.draft.json');
    const baseDraft = makeLayerDraft({
      id: 'team-policy',
      title: 'Team Release Policy',
      version: '1.0.0',
      judgments: [{
        id: 'j:release',
        focus: 'Should builds pass a canary verification gate before production promotion?',
        statement: 'Require canary verification before promoting builds to production.',
        applies_when: 'Promoting service releases.',
        boundaries: ['Does not block emergency incident-lead rollbacks.'],
        method: { term: 'experience', summary: 'Canary catches regressions early.' },
      }],
    });
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2) + '\n');

    const patch1Path = path.join(dir, 'patch-1.1.0.json');
    fs.writeFileSync(patch1Path, JSON.stringify({
      format: 'kdna.draft-patch/1',
      version: '1.1.0',
      summary: 'Tighten canary soak duration to 15 minutes.',
      operations: [{
        op: 'update',
        id: 'j:release',
        changes: {
          statement: 'Require a 15-minute canary verification window before promoting builds to production.',
        },
      }],
    }, null, 2));

    // 1. Mutual exclusion between --in-place and --output
    const conflictRes = await invoke([
      'draft-patch', draftPath,
      '--patch', patch1Path,
      '--output', path.join(dir, 'other.json'),
      '--in-place',
    ]);
    assert.equal(conflictRes.code, 2);
    assert.equal(conflictRes.json.code, 'KDNA_ARGUMENT_CONFLICT');

    // 2. Apply --auto-lineage --in-place cleanly
    const patch1Res = await invoke([
      'draft-patch', draftPath,
      '--patch', patch1Path,
      '--auto-lineage',
      '--in-place',
    ]);
    assert.equal(patch1Res.code, 0, patch1Res.text);
    assert.equal(patch1Res.json.status, 'saved');
    assert.equal(patch1Res.json.in_place, true);
    assert.deepEqual(patch1Res.json.auto_lineage_added, {
      source_asset_id: 'asset:team-policy',
      source_version: '1.0.0',
      relationship: 'revised_from',
    });

    // Verify in-place file contents on disk, mode 0600 on POSIX, zero stray temp files, and zero missing_lineage_on_revision advisory
    const updated1 = JSON.parse(fs.readFileSync(draftPath, 'utf8'));
    assert.equal(updated1.asset.version, '1.1.0');
    assert.deepEqual(updated1.asset.lineage, [{
      source_asset_id: 'asset:team-policy',
      source_version: '1.0.0',
      relationship: 'revised_from',
    }]);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(draftPath).mode & 0o777, 0o600);
    }
    assert.equal(fs.readdirSync(dir).some(f => f.startsWith('.kdna-inplace-')), false);

    const lintAdvisory = await invoke(['lint', draftPath, '--fail-on', 'advisory']);
    assert.equal(lintAdvisory.code, 0, lintAdvisory.text);
    assert.equal(lintAdvisory.json.craft_advisories.some(a => a.code === 'missing_lineage_on_revision'), false);

    // 3. Second bump 1.1.0 -> 1.2.0 appends cumulative lineage without duplicating 1.0.0
    const patch2Path = path.join(dir, 'patch-1.2.0.json');
    fs.writeFileSync(patch2Path, JSON.stringify({
      format: 'kdna.draft-patch/1',
      version: '1.2.0',
      summary: 'Document rollback threshold.',
      operations: [{
        op: 'update',
        id: 'j:release',
        append_boundaries: ['Auto-rollback if 5xx exceeds 0.5%.'],
      }],
    }, null, 2));
    const patch2Res = await invoke([
      'draft-patch', draftPath,
      '--patch', patch2Path,
      '--auto-lineage',
      '--in-place',
    ]);
    assert.equal(patch2Res.code, 0, patch2Res.text);
    const updated2 = JSON.parse(fs.readFileSync(draftPath, 'utf8'));
    assert.equal(updated2.asset.version, '1.2.0');
    assert.equal(updated2.asset.lineage.length, 2);
    assert.equal(updated2.asset.lineage[0].source_version, '1.0.0');
    assert.equal(updated2.asset.lineage[1].source_version, '1.1.0');

    // 4. Failed patch with --in-place leaves original file bytes untouched
    const beforeBadBytes = fs.readFileSync(draftPath);
    const badPatchPath = path.join(dir, 'bad-patch.json');
    fs.writeFileSync(badPatchPath, JSON.stringify({
      format: 'kdna.draft-patch/1',
      version: '1.3.0',
      operations: [{ op: 'update', id: 'j:does-not-exist', changes: { statement: 'Nope' } }],
    }));
    const badPatchRes = await invoke(['draft-patch', draftPath, '--patch', badPatchPath, '--auto-lineage', '--in-place']);
    assert.equal(badPatchRes.code, 1);
    assert.deepEqual(fs.readFileSync(draftPath), beforeBadBytes);

    // 5. Symlink target refused by --in-place
    const symDraft = path.join(dir, 'sym.draft.json');
    fs.symlinkSync(draftPath, symDraft);
    const patch3Path = path.join(dir, 'patch-1.3.0.json');
    fs.writeFileSync(patch3Path, JSON.stringify({
      format: 'kdna.draft-patch/1',
      version: '1.3.0',
      summary: 'Should not follow symlink.',
      operations: [],
    }));
    const symPatchRes = await invoke(['draft-patch', symDraft, '--patch', patch3Path, '--auto-lineage', '--in-place']);
    assert.equal(symPatchRes.code, 1, symPatchRes.text);
    assert.equal(symPatchRes.json.code, 'KDNA_IN_PLACE_SYMLINK_REFUSED');
    assert.deepEqual(fs.readFileSync(draftPath), beforeBadBytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna explain documents every lock, template, git-setup, and in-place error code', async () => {
  for (const code of [
    'KDNA_INVALID_INIT_TEMPLATE',
    'KDNA_LOCK_INVALID_SCHEMA',
    'KDNA_LOCK_DUPLICATE_ROLE',
    'KDNA_LOCK_PATH_TRAVERSAL',
    'KDNA_LOCK_SYMLINK_REFUSED',
    'KDNA_LOCK_MISSING_DIGEST',
    'KDNA_LOCK_DIGEST_MISMATCH',
    'KDNA_GIT_NOT_A_REPO',
    'KDNA_GIT_SETUP_FAILED',
    'KDNA_GIT_SETUP_SYMLINK_REFUSED',
    'KDNA_IN_PLACE_SYMLINK_REFUSED',
  ]) {
    const res = await invoke(['explain', code]);
    assert.equal(res.code, 0, `kdna explain ${code} failed: ${res.text}`);
    assert.equal(res.json.code, code);
    assert.ok(typeof res.json.summary === 'string' && res.json.summary.length > 0);
  }
});
