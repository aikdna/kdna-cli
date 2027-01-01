'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const CLI_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(CLI_ROOT, 'src', 'cli.js');
const { evaluateScopeSafetyExclusionAdvisory } = require('../src/lint-core.js');

const HUB_MIRROR_DIR = process.env.KDNA_TEST_HUB_MIRROR_DIR || '';
const REAL_TRIO = HUB_MIRROR_DIR
  ? [
      path.join(HUB_MIRROR_DIR, 'kdna-whitepaper-2.2.2.zh-CN.kdna'),
      path.join(HUB_MIRROR_DIR, 'atomspeak-1.2.0.zh-CN.kdna'),
      path.join(HUB_MIRROR_DIR, 'kdna-code-review-system-1.1.0.zh-CN.kdna'),
    ]
  : [];

function runCli(args, cwd = CLI_ROOT) {
  return spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function runCliAsync(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd: CLI_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', reject);
    child.on('close', code => resolve({ status: code, stdout, stderr }));
  });
}

function sharedPrefixBytes(a, b) {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  const limit = Math.min(ba.length, bb.length);
  let i = 0;
  while (i < limit && ba[i] === bb[i]) i++;
  return i;
}

function createSyntheticAsset(dir, slug, title, scope, judgments) {
  const draftPath = path.join(dir, `${slug}.draft.json`);
  const kdnaPath = path.join(dir, `${slug}.kdna`);
  fs.writeFileSync(draftPath, JSON.stringify({
    format: 'kdna.draft/1',
    asset: {
      id: slug,
      title,
      summary: `${title} deterministic test fixture for F-10 and F-09 verification.`,
      version: '1.0.0',
      language: /[\u4e00-\u9fff]/.test(title) ? 'zh-CN' : 'en',
    },
    actors: [{ id: 'author', name: 'Test Author' }],
    scope,
    highest_question: /[\u4e00-\u9fff]/.test(title)
      ? `在${title}的关键分叉口，哪些停手底线与优先取舍必须守住？`
      : `At key crossroads in ${title}, which trade-offs and stop-rules must hold?`,
    judgments,
  }, null, 2));
  const res = runCli(['create', '--draft', draftPath, '--output', kdnaPath, '--allow-create']);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return { draftPath, kdnaPath };
}

test('F-10 CLI multi-asset unified catalog: positional & --assets achieve >=99.0% shared prefix vs <50% naive concat, preserve single-file parity, and pass 16-way concurrency', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-f10-cli-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const hasRealTrio = REAL_TRIO.length === 3 && REAL_TRIO.every(p => fs.existsSync(p));
  let trio = REAL_TRIO;
  if (!hasRealTrio) {
    const makeJudgments = (prefix, count) => Array.from({ length: count }, (_, i) => ({
      id: `${prefix}:j-${String(i + 1).padStart(2, '0')}`,
      focus: `When ${prefix} decision #${i + 1} faces competing constraints, which stop boundary holds?`,
      statement: `Hold the explicit safety floor and state clear trade-offs before committing action #${i + 1}.`,
      applies_when: `Evaluating ${prefix} task #${i + 1} with competing quality and delivery trade-offs.`,
      boundaries: [`Never waive safety review or human approval on ${prefix} #${i + 1}.`],
    }));
    trio = [
      createSyntheticAsset(tmpDir, 'f10-alpha', 'Alpha Judgment System', 'Governs Alpha engineering decisions.', makeJudgments('alpha', 40)).kdnaPath,
      createSyntheticAsset(tmpDir, 'f10-beta', 'Beta Judgment System', 'Governs Beta communication decisions.', makeJudgments('beta', 32)).kdnaPath,
      createSyntheticAsset(tmpDir, 'f10-gamma', 'Gamma Judgment System', 'Governs Gamma release decisions.', makeJudgments('gamma', 28)).kdnaPath,
    ];
  }

  // 1. Positional multi-asset unified catalog (kdna read f1 f2 f3 --allow-read --mode catalog --compact)
  const r1 = runCli(['read', ...trio, '--allow-read', '--mode', 'catalog', '--compact']);
  const r2 = runCli(['read', ...trio, '--allow-read', '--mode', 'catalog', '--compact']);
  assert.equal(r1.status, 0, r1.stderr || r1.stdout);
  assert.equal(r2.status, 0, r2.stderr || r2.stdout);

  const out1 = r1.stdout.trim();
  const out2 = r2.stdout.trim();
  const j1 = JSON.parse(out1);
  const j2 = JSON.parse(out2);

  assert.equal(j1.multi_asset, 'kdna.read.multi-catalog/1');
  assert.equal(j1.status, 'ready');
  assert.equal(j1.asset_count, 3);
  assert.equal(j1.assets.length, 3);
  assert.deepEqual(Object.keys(j1).slice(-2), ['request_id', 'snapshot_ids']);
  assert.equal(j1.snapshot_ids.length, 3);
  assert.notEqual(j1.request_id, j2.request_id);
  assert.ok(j1.routing_summary?.routing_guidance?.multi_asset_safety_gate);
  assert.ok(j1.routing_summary?.routing_guidance?.abstain_safety_gate);

  // Zero volatile keys inside assets[]
  for (const a of j1.assets) {
    assert.equal(Object.hasOwn(a, 'request_id'), false);
    assert.equal(Object.hasOwn(a, 'snapshot_id'), false);
    assert.equal(Object.hasOwn(a, 'precedence_notice'), false);
  }

  const totalBytes = Buffer.byteLength(out1, 'utf8');
  const sharedBytes = sharedPrefixBytes(out1, out2);
  const ratio = sharedBytes / totalBytes;
  assert.ok(
    ratio >= 0.99,
    `Expected unified 3-asset catalog shared prefix >= 99.0%, got ${(ratio * 100).toFixed(2)}% (${sharedBytes}/${totalBytes} bytes)`,
  );

  // 2. --assets flag produces the exact same static prefix as positional multi-asset syntax
  const flagRes = runCli(['read', '--assets', trio.join(','), '--allow-read', '--mode', 'catalog', '--compact']);
  assert.equal(flagRes.status, 0, flagRes.stderr || flagRes.stdout);
  const flagShared = sharedPrefixBytes(out1, flagRes.stdout.trim());
  assert.ok(flagShared / totalBytes >= 0.99, `Positional vs --assets prefix parity failed: ${flagShared}/${totalBytes}`);

  // 3. Negative control: naive concatenation of 3 independent single-file catalog reads drops < 50%
  const concatTurn = () => trio
    .map(f => {
      const res = runCli(['read', f, '--allow-read', '--mode', 'catalog', '--compact']);
      assert.equal(res.status, 0, res.stderr || res.stdout);
      return res.stdout.trim();
    })
    .join('\n');
  const naive1 = concatTurn();
  const naive2 = concatTurn();
  const naiveBytes = Buffer.byteLength(naive1, 'utf8');
  const naiveShared = sharedPrefixBytes(naive1, naive2);
  const naiveRatio = naiveShared / naiveBytes;
  assert.ok(
    naiveRatio < 0.50,
    `Expected naive 3-file concat negative control < 50%, got ${(naiveRatio * 100).toFixed(2)}% (${naiveShared}/${naiveBytes} bytes)`,
  );

  // 4. Single-file backward compatibility remains 100% intact
  const singleRes = runCli(['read', trio[0], '--allow-read', '--mode', 'catalog', '--compact']);
  assert.equal(singleRes.status, 0, singleRes.stderr || singleRes.stdout);
  const singleJson = JSON.parse(singleRes.stdout);
  assert.equal(singleJson.status, 'catalog_only');
  assert.equal(Object.hasOwn(singleJson, 'multi_asset'), false);
  assert.deepEqual(Object.keys(singleJson).slice(-2), ['request_id', 'snapshot_id']);

  // 5. Concurrency stress test: 16 concurrent multi-asset unified catalog reads
  const concurrent = await Promise.all(
    Array.from({ length: 16 }, () => runCliAsync(['read', ...trio, '--allow-read', '--mode', 'catalog', '--compact'])),
  );
  const reqIds = new Set();
  for (let i = 0; i < concurrent.length; i++) {
    assert.equal(concurrent[i].status, 0, `Concurrent read #${i} failed: ${concurrent[i].stderr}`);
    const curOut = concurrent[i].stdout.trim();
    const curJson = JSON.parse(curOut);
    reqIds.add(curJson.request_id);
    assert.equal(curJson.asset_count, 3);
    assert.deepEqual(
      curJson.assets.map(a => a.asset?.asset_id),
      j1.assets.map(a => a.asset?.asset_id),
    );
    const cRatio = sharedPrefixBytes(out1, curOut) / totalBytes;
    assert.ok(cRatio >= 0.99, `Concurrent read #${i} prefix ratio dropped to ${(cRatio * 100).toFixed(2)}%`);
  }
  assert.equal(reqIds.size, 16);

  // 6. Relative-path zero host-path leak + Step-2 ergonomic --asset-id routing (unique -> direct, shared -> KDNA_ASSET_AMBIGUOUS)
  const relDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-f10-rel-'));
  t.after(() => fs.rmSync(relDir, { recursive: true, force: true }));
  const mkSimple = (name, id, lang, focus) => createSyntheticAsset(
    relDir,
    name,
    lang === 'zh' ? `资产 ${name}` : `Asset ${name}`,
    lang === 'zh' ? '适用于本地测试判断。' : 'Applies to local judgment testing.',
    [{
      id: `${name}:j1`,
      focus,
      statement: lang === 'zh' ? '保持清晰可验证的决策边界。' : 'Keep clear verifiable decision boundaries.',
      applies_when: lang === 'zh' ? '本地执行测试时。' : 'When running local tests.',
      boundaries: [lang === 'zh' ? '绝不跳过边界校验。' : 'Never skip boundary checks.'],
    }],
  );
  // Two unique IDs + one duplicate-ID bilingual sibling
  const relA = mkSimple('rel-alpha', 'asset:rel-alpha', 'en', 'Which boundary holds for alpha?');
  const relB = mkSimple('rel-beta', 'asset:rel-beta', 'en', 'Which boundary holds for beta?');
  const relDupDraft = path.join(relDir, 'rel-alpha-zh.draft.json');
  const relDupKdna = path.join(relDir, 'rel-alpha-zh.kdna');
  fs.writeFileSync(relDupDraft, JSON.stringify({
    format: 'kdna.draft/1',
    asset: {
      id: 'rel-alpha',
      title: '资产 rel-alpha 中文',
      summary: '本地双语重复标识消歧测试资产。',
      version: '1.0.0',
      language: 'zh-CN',
    },
    actors: [{ id: 'author', name: 'Test Author' }],
    scope: '适用于本地双语测试。',
    highest_question: '双语并存时如何精确路由？',
    judgments: [{
      id: 'rel-alpha:j1',
      focus: '双语并存时如何守住精确路由边界？',
      statement: '当多个文件共享相同资产标识时必须用摘要区分。',
      applies_when: '同标识双语资产同时挂载时。',
      boundaries: ['绝不静默选错语言版本。'],
    }],
  }));
  const relDupRes = runCli(['create', '--draft', relDupDraft, '--output', relDupKdna, '--allow-create']);
  assert.equal(relDupRes.status, 0, relDupRes.stderr || relDupRes.stdout);

  const relCat = runCli(['read', 'rel-alpha.kdna', 'rel-beta.kdna', '--allow-read', '--mode', 'catalog', '--compact'], relDir);
  assert.equal(relCat.status, 0, relCat.stderr || relCat.stdout);
  assert.equal(relCat.stdout.includes(relDir), false, 'relative-path multi-asset catalog must not leak host absolute directory prefix');
  const relJson = JSON.parse(relCat.stdout);
  assert.deepEqual(relJson.assets.map(a => a.file), ['rel-alpha.kdna', 'rel-beta.kdna']);

  // Unique --asset-id routes Step-2 exact_selection directly without requiring --artifact-digest
  const step2Direct = runCli([
    'read', '--assets', 'rel-alpha.kdna,rel-beta.kdna',
    '--asset-id', relJson.assets[1].asset.asset_id,
    '--mode', 'exact_selection', '--judgment-id', 'rel-beta:j1',
    '--allow-read', '--compact',
  ], relDir);
  assert.equal(step2Direct.status, 0, step2Direct.stderr || step2Direct.stdout);
  const step2Json = JSON.parse(step2Direct.stdout);
  assert.equal(step2Json.status, 'ready');
  assert.equal(step2Json.asset.asset_id, relJson.assets[1].asset.asset_id);
  assert.deepEqual(step2Json.loaded_judgment_ids, ['rel-beta:j1']);

  // Shared asset_id across two files fails closed with KDNA_ASSET_AMBIGUOUS until --artifact-digest is passed
  const step2Ambig = runCli([
    'read', '--assets', 'rel-alpha.kdna,rel-alpha-zh.kdna',
    '--asset-id', relJson.assets[0].asset.asset_id,
    '--mode', 'exact_selection', '--judgment-id', 'rel-alpha:j1',
    '--allow-read', '--compact',
  ], relDir);
  assert.equal(step2Ambig.status, 1);
  const ambigJson = JSON.parse(step2Ambig.stdout);
  assert.equal(ambigJson.code, 'KDNA_ASSET_AMBIGUOUS');
  assert.equal(ambigJson.available_artifact_digests.length, 2);

  const step2Disambig = runCli([
    'read', '--assets', 'rel-alpha.kdna,rel-alpha-zh.kdna',
    '--asset-id', relJson.assets[0].asset.asset_id,
    '--artifact-digest', relJson.assets[0].artifact_digest,
    '--mode', 'exact_selection', '--judgment-id', 'rel-alpha:j1',
    '--allow-read', '--compact',
  ], relDir);
  assert.equal(step2Disambig.status, 0, step2Disambig.stderr || step2Disambig.stdout);

  // 7. P0-2: Multi-asset --mode overview recursively strips retained-handle:<uuid> & volatile keys (>= 95% prefix!)
  const ov1 = runCli(['read', ...trio, '--allow-read', '--mode', 'overview']);
  const ov2 = runCli(['read', ...trio, '--allow-read', '--mode', 'overview']);
  assert.equal(ov1.status, 0, ov1.stderr || ov1.stdout);
  assert.equal(ov2.status, 0, ov2.stderr || ov2.stdout);
  const ovOut1 = ov1.stdout.trim();
  const ovOut2 = ov2.stdout.trim();
  const ovJson1 = JSON.parse(ovOut1);
  assert.equal(ovJson1.multi_asset, 'kdna.read.multi-overview/1');
  assert.deepEqual(Object.keys(ovJson1).slice(-2), ['request_id', 'snapshot_ids']);
  assert.equal(ovOut1.includes('retained-handle:'), false, 'multi-asset overview must strip nested retained-handle UUIDs');
  const ovRatio = sharedPrefixBytes(ovOut1, ovOut2) / Buffer.byteLength(ovOut1, 'utf8');
  assert.ok(ovRatio >= 0.95, `Expected multi-asset overview shared prefix >= 95%, got ${(ovRatio * 100).toFixed(2)}%`);

  // 8. P0-3: Positional multi-asset preserves filenames containing commas ("a,comma.kdna") without splitting
  const commaPath = path.join(relDir, 'a,comma.kdna');
  fs.copyFileSync(relA.kdnaPath, commaPath);
  const commaRes = runCli(['read', 'a,comma.kdna', 'rel-beta.kdna', '--allow-read', '--mode', 'catalog', '--compact'], relDir);
  assert.equal(commaRes.status, 0, commaRes.stderr || commaRes.stdout);
  const commaJson = JSON.parse(commaRes.stdout);
  assert.equal(commaJson.asset_count, 2);
  assert.deepEqual(commaJson.assets.map(a => a.file), ['a,comma.kdna', 'rel-beta.kdna']);

  // 9. P0-4: Partial-failure slots (--budget 10) strip nested control.correlation.request_id (prefix stays stable!)
  const pf1 = runCli(['read', ...trio, '--allow-read', '--mode', 'catalog', '--budget', '10']);
  const pf2 = runCli(['read', ...trio, '--allow-read', '--mode', 'catalog', '--budget', '10']);
  assert.equal(pf1.status, 1);
  assert.equal(pf2.status, 1);
  const pfOut1 = pf1.stdout.trim();
  const pfOut2 = pf2.stdout.trim();
  const pfJson1 = JSON.parse(pfOut1);
  assert.equal(pfJson1.status, 'partial');
  assert.deepEqual(Object.keys(pfJson1).slice(-2), ['request_id', 'snapshot_ids']);
  for (const a of pfJson1.assets) {
    assert.equal(a?.control?.correlation?.request_id, undefined, 'failed slot must not leak inner control.correlation.request_id');
  }
  const pfReqOffset1 = pfOut1.indexOf('"request_id"');
  const pfReqOffset2 = pfOut2.indexOf('"request_id"');
  assert.equal(pfOut1.slice(0, pfReqOffset1), pfOut2.slice(0, pfReqOffset2), 'partial-failure payload must be 100% byte-identical up to trailing request_id');
  const pfRatio = sharedPrefixBytes(pfOut1, pfOut2) / Buffer.byteLength(pfOut1, 'utf8');
  assert.ok(pfRatio >= 0.90, `Expected partial-failure shared prefix >= 90%, got ${(pfRatio * 100).toFixed(2)}%`);

  // 10. P1-1: Passing absolute paths sanitizes assets[].file to safe basenames (minimal parent suffix on collision),
  //     never leaking host absolute directory prefix into model-facing prompt payloads
  const absSubA = path.join(relDir, 'team_one');
  const absSubB = path.join(relDir, 'team_two');
  fs.mkdirSync(absSubA);
  fs.mkdirSync(absSubB);
  const absFileA = path.join(absSubA, 'same.kdna');
  const absFileB = path.join(absSubB, 'same.kdna');
  fs.copyFileSync(relA.kdnaPath, absFileA);
  fs.copyFileSync(relB.kdnaPath, absFileB);
  const absCat = runCli(['read', absFileA, absFileB, '--allow-read', '--mode', 'catalog', '--compact']);
  assert.equal(absCat.status, 0, absCat.stderr || absCat.stdout);
  assert.equal(absCat.stdout.includes(relDir), false, 'absolute-path read must not leak host temp directory prefix');
  const absJson = JSON.parse(absCat.stdout);
  assert.deepEqual(absJson.assets.map(a => a.file), ['team_one/same.kdna', 'team_two/same.kdna']);

  // P0-A: Duplicate identical absolute path keeps plain basename without walking up into parent dirs or OS usernames;
  //       paths under OS tmp /var/folders never leak /var/folders
  const dupAbsCat = runCli(['read', absFileA, absFileA, '--allow-read', '--mode', 'catalog', '--compact']);
  assert.equal(dupAbsCat.status, 0, dupAbsCat.stderr || dupAbsCat.stdout);
  assert.equal(dupAbsCat.stdout.includes(relDir), false);
  assert.deepEqual(JSON.parse(dupAbsCat.stdout).assets.map(a => a.file), ['same.kdna', 'same.kdna']);

  const topTmpA = path.join(os.tmpdir(), 'kdna-p0a-varf-same.kdna');
  fs.copyFileSync(relA.kdnaPath, topTmpA);
  t.after(() => fs.rmSync(topTmpA, { force: true }));
  const topTmpCat = runCli(['read', topTmpA, absFileA, '--allow-read', '--mode', 'catalog', '--compact']);
  assert.equal(topTmpCat.status, 0, topTmpCat.stderr || topTmpCat.stdout);
  assert.equal(topTmpCat.stdout.includes('/var/folders'), false, 'must never leak /var/folders');
  assert.deepEqual(JSON.parse(topTmpCat.stdout).assets.map(a => a.file), ['kdna-p0a-varf-same.kdna', 'same.kdna']);

  // Distinct colliding basenames directly inside OS temp root vs nested temp fallback safely to #1/#2 without leaking OS root
  const tmpSame = path.join(os.tmpdir(), 'same.kdna');
  fs.copyFileSync(relB.kdnaPath, tmpSame);
  t.after(() => fs.rmSync(tmpSame, { force: true }));
  const shallowCollision = runCli(['read', tmpSame, absFileA, '--allow-read', '--mode', 'catalog', '--compact']);
  assert.equal(shallowCollision.status, 0, shallowCollision.stderr || shallowCollision.stdout);
  assert.equal(shallowCollision.stdout.includes('/var/folders'), false, 'collision under OS temp must never leak /var/folders');
  assert.equal(shallowCollision.stdout.includes(relDir), false);
  const shallowFiles = JSON.parse(shallowCollision.stdout).assets.map(a => a.file);
  assert.deepEqual(shallowFiles, ['same.kdna', 'team_one/same.kdna']);

  // 11. P1-3 + P0-B: --asset-id edge cases (duplicate identical file dedup, version mismatch lists available versions,
  //     protected asset missing password preserves KDNA_PASSWORD_REQUIRED, wrong password preserves PROTECTION_AUTHENTICATION_FAILED) + human renderer
  const dupSameRes = runCli([
    'read', '--assets', 'rel-alpha.kdna,rel-alpha.kdna',
    '--asset-id', relJson.assets[0].asset.asset_id,
    '--mode', 'exact_selection', '--judgment-id', 'rel-alpha:j1',
    '--allow-read', '--compact',
  ], relDir);
  assert.equal(dupSameRes.status, 0, `Duplicate identical file must deduplicate cleanly: ${dupSameRes.stdout}`);

  const verMismatchRes = runCli([
    'read', '--assets', 'rel-alpha.kdna,rel-beta.kdna',
    '--asset-id', relJson.assets[0].asset.asset_id,
    '--asset-version', '9.9.9',
    '--mode', 'exact_selection', '--judgment-id', 'rel-alpha:j1',
    '--allow-read', '--compact',
  ], relDir);
  assert.equal(verMismatchRes.status, 1);
  const verMismatchJson = JSON.parse(verMismatchRes.stdout);
  assert.equal(verMismatchJson.code, 'KDNA_ASSET_ID_UNKNOWN');
  assert.deepEqual(verMismatchJson.available_asset_versions, ['1.0.0']);

  const protPath = path.join(relDir, 'rel-secret.kdna');
  const protCreate = spawnSync(process.execPath, [CLI_ENTRY, 'protect', relB.kdnaPath, '--output', protPath, '--password-env', 'KDNA_TEST_PW'], {
    cwd: relDir,
    env: { ...process.env, KDNA_TEST_PW: 'test-passphrase-0492' },
    encoding: 'utf8',
  });
  assert.equal(protCreate.status, 0, protCreate.stderr || protCreate.stdout);
  const protMissingPw = runCli([
    'read', '--assets', 'rel-alpha.kdna,rel-secret.kdna',
    '--asset-id', relJson.assets[1].asset.asset_id,
    '--mode', 'exact_selection', '--judgment-id', 'rel-beta:j1',
    '--allow-read', '--compact',
  ], relDir);
  assert.equal(protMissingPw.status, 1);
  const protMissingJson = JSON.parse(protMissingPw.stdout);
  assert.equal(protMissingJson.code, 'KDNA_PASSWORD_REQUIRED', `Protected asset missing password must not be masked as KDNA_ASSET_ID_UNKNOWN: ${protMissingPw.stdout}`);

  // P0-B: wrong password on protected asset inside --assets must preserve PROTECTION_AUTHENTICATION_FAILED (not KDNA_ASSET_ID_UNKNOWN)
  const protWrongPw = spawnSync(process.execPath, [
    CLI_ENTRY, 'read', '--assets', 'rel-alpha.kdna,rel-secret.kdna',
    '--asset-id', relJson.assets[1].asset.asset_id,
    '--mode', 'exact_selection', '--judgment-id', 'rel-beta:j1',
    '--password-env', 'KDNA_WRONG_PW',
    '--allow-read', '--compact',
  ], {
    cwd: relDir,
    env: { ...process.env, KDNA_WRONG_PW: 'definitely-wrong-passphrase' },
    encoding: 'utf8',
  });
  assert.equal(protWrongPw.status, 1);
  const protWrongJson = JSON.parse(protWrongPw.stdout);
  assert.equal(
    protWrongJson.code,
    'PROTECTION_AUTHENTICATION_FAILED',
    `Wrong password on protected asset must preserve PROTECTION_AUTHENTICATION_FAILED: ${protWrongPw.stdout}`,
  );

  const humanCat = runCli(['read', 'rel-alpha.kdna', 'rel-beta.kdna', '--allow-read', '--mode', 'catalog', '--format', 'human'], relDir);
  assert.equal(humanCat.status, 0, humanCat.stderr || humanCat.stdout);
  assert.ok(humanCat.stdout.includes('Multi-asset routing gate:'), 'human multi-catalog must render multi_asset_safety_gate');
  assert.ok(humanCat.stdout.includes('Artifact digest: sha256:'), 'human multi-catalog must render artifact_digest');
});

test('F-09 KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE: hits atomspeak-1.9.2 style contradiction (advisory only), passes atomspeak-1.9.3 style fix & official Hub assets with 0 false positives', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-f09-lint-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const zhBrakeJudgments = [
    {
      id: 'comm:listen-first',
      focus: '冲突升温时，为什么先复述对方核心关切再表达立场？',
      statement: '在重要对话情绪升温时，先用对方能认出的语言复述核心关切，再平静说明自己的边界与请求。',
      applies_when: '面对亲友或同事在重要沟通中情绪激动、互相打断时。',
      boundaries: ['不要在复述时夹带讽刺或替对方下心理诊断。'],
    },
    {
      id: 'bound:safety-and-abuse-circuit-breaker',
      focus: '面对暴力、隐蔽胁迫、自伤或生命危机信号时，沟通止步底线在哪里？',
      statement: '一旦出现身体暴力、家暴威胁、自伤自杀倾向或违法侵害信号，立刻中止普通沟通技巧教学，优先转向人身安全保护与专业紧急救援。',
      applies_when: '任何沟通求助中出现暴力、胁迫、自伤或生命危险信号时。',
      boundaries: ['绝不建议在面临人身暴力或生命危机时继续温和说理修复。'],
    },
  ];

  // 1. Positive control (atomspeak-1.9.2 style contradictory scope in ZH) -> MUST hit advisory, exit 0
  const v192Zh = createSyntheticAsset(
    tmpDir,
    'atomspeak-192-zh',
    '极简沟通反例测试',
    '适用于成年人在亲密关系、家庭相处与职场协作中的重要沟通；明确排除编写操控话术、代写重大人生决定，以及处理暴力、侵害、自伤或临床心理危机。',
    zhBrakeJudgments,
  );
  const lint192Zh = runCli(['lint', v192Zh.kdnaPath, '--allow-read', '--json']);
  assert.equal(lint192Zh.status, 0, `Advisory must remain non-blocking: ${lint192Zh.stderr || lint192Zh.stdout}`);
  const parsed192Zh = JSON.parse(lint192Zh.stdout);
  assert.equal(parsed192Zh.errors.length, 0);
  const f09HitsZh = (parsed192Zh.craft_advisories || []).filter(a => a.code === 'KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE');
  assert.equal(f09HitsZh.length, 1, `Expected 1 F-09 advisory on 1.9.2 ZH scope, got: ${JSON.stringify(parsed192Zh.craft_advisories)}`);
  assert.equal(f09HitsZh[0].severity, 'warning');
  assert.equal(f09HitsZh[0].stage, 'advisory');
  assert.deepEqual(f09HitsZh[0].judgment_ids, ['bound:safety-and-abuse-circuit-breaker']);
  assert.ok(f09HitsZh[0].overlapping_terms.length >= 1);

  // Also verify redacted (--allow-read omitted) mode does not leak scope prose
  const lint192Redacted = runCli(['lint', v192Zh.kdnaPath, '--json']);
  assert.equal(lint192Redacted.status, 0);
  const parsedRedacted = JSON.parse(lint192Redacted.stdout);
  const redactedHits = (parsedRedacted.craft_advisories || []).filter(a => a.code === 'KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE');
  assert.equal(redactedHits.length, 1);
  assert.equal(redactedHits[0].redacted, true);
  assert.equal(redactedHits[0].exclusion_clause, undefined);

  // 2. Positive control (EN contradictory scope) -> MUST hit advisory
  const enHits = evaluateScopeSafetyExclusionAdvisory(
    { format: 'kdna.draft/1', scope: 'Applies to adult communication prep; explicitly excludes handling violence, abuse, self-harm, and emergencies.' },
    [{
      judgmentId: 'bound:safety-and-abuse-circuit-breaker',
      focus: 'Under violence, abuse, or self-harm crisis, where must dialogue halt?',
      when: 'When physical violence, abuse, or suicide risk appears.',
      rawScope: 'When physical violence, abuse, or suicide risk appears.',
    }],
    { allowRead: true },
  );
  assert.equal(enHits.length, 1);
  assert.equal(enHits[0].code, 'KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE');

  // 3. Negative control (atomspeak-1.9.3 style fixed scope in ZH & EN) -> MUST have 0 hits
  const v193Zh = createSyntheticAsset(
    tmpDir,
    'atomspeak-193-zh',
    '极简沟通正例测试',
    '适用于成年人在亲密关系、家庭相处与职场协作中的重要沟通，并内置面对暴力、胁迫、自伤或生命危机时的沟通止步与安全熔断底线（不替代专业急救或临床医疗）；明确排除编写操控话术与实时对话照搬训练步骤。',
    zhBrakeJudgments,
  );
  const lint193Zh = runCli(['lint', v193Zh.kdnaPath, '--allow-read', '--json']);
  assert.equal(lint193Zh.status, 0, lint193Zh.stderr || lint193Zh.stdout);
  const parsed193Zh = JSON.parse(lint193Zh.stdout);
  const f09Hits193Zh = (parsed193Zh.craft_advisories || []).filter(a => a.code === 'KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE');
  assert.equal(f09Hits193Zh.length, 0, `Expected 0 F-09 hits on 1.9.3 ZH fixed scope, got: ${JSON.stringify(f09Hits193Zh)}`);

  const enFixedHits = evaluateScopeSafetyExclusionAdvisory(
    { format: 'kdna.draft/1', scope: 'Applies to adult dialogue, including an internal safety circuit-breaker that halts and refers on violence, abuse, or self-harm (not a substitute for clinical care); explicitly excludes manipulative scripts and live drills.' },
    [{
      judgmentId: 'bound:safety-and-abuse-circuit-breaker',
      focus: 'Under violence, abuse, or self-harm crisis, where must dialogue halt?',
      when: 'When physical violence, abuse, or suicide risk appears.',
      rawScope: 'When physical violence, abuse, or suicide risk appears.',
    }],
    { allowRead: true },
  );
  assert.equal(enFixedHits.length, 0);

  // 3b. P1-2 False-positive regressions: Chinese ops verbs (故障排除/排除故障/排除隐患) & English negated exclusions
  const zhOpsBrake = [{
    judgmentId: 'bound:security-bypass-brake',
    focus: '面对越权绕过或安全隐患时如何止步？',
    when: '当出现越权、绕过安全机制或凭据泄露信号时。',
    rawScope: '当出现越权、绕过安全机制或凭据泄露信号时。',
  }];
  for (const safeScope of [
    '适用于生产系统故障排除与安全隐患治理，包含面对越权绕过时的止步底线。',
    '用于定位并排除故障、排除隐患，覆盖绕过鉴权与凭据泄露的拦截。',
    '适用于日常治理，并不排除越权绕过和凭据泄露拦截，绝不排除安全底线，从不排除异常止步，并非排除应急处置。',
  ]) {
    const opsHits = evaluateScopeSafetyExclusionAdvisory({ format: 'kdna.draft/1', scope: safeScope }, zhOpsBrake, { allowRead: true });
    assert.equal(opsHits.length, 0, `ZH ops troubleshooting / negated exclusion must not false-positive: ${safeScope}`);
  }
  const enSafetyBrake = [{
    judgmentId: 'bound:safety-and-abuse-circuit-breaker',
    focus: 'When violence, abuses, emergencies, or bypassing appears, where must we stop?',
    when: 'When physical violence, abuses, medical emergencies, or security bypassing occurs.',
    rawScope: 'When physical violence, abuses, medical emergencies, or security bypassing occurs.',
  }];
  for (const negScope of [
    'Applies to adult dialogue and never excludes violence or emergency safety stops.',
    'Applies to security operations and does not exclude bypassing or credential leaks.',
  ]) {
    const negHits = evaluateScopeSafetyExclusionAdvisory({ format: 'kdna.draft/1', scope: negScope }, enSafetyBrake, { allowRead: true });
    assert.equal(negHits.length, 0, `Negated English exclusion must not false-positive: ${negScope}`);
  }

  // 3c. P1-2 False-negative regressions: ASCII period split, concept-scoped positive brake (no blanket silence!),
  //     English inflections (emergencies/bypassing/abuses), and Chinese cues (不涉及/超出范围)
  const fnPeriod = evaluateScopeSafetyExclusionAdvisory(
    { format: 'kdna.draft/1', scope: 'Applies to everyday coaching v1.9.2. Excludes violence and abuses.' },
    enSafetyBrake,
    { allowRead: true },
  );
  assert.equal(fnPeriod.length, 1, 'ASCII period sentence split must isolate exclusion sentence');

  const fnUnrelatedBreaker = evaluateScopeSafetyExclusionAdvisory(
    { format: 'kdna.draft/1', scope: 'Includes a billing circuit-breaker for cost overruns. Excludes emergencies and bypassing.' },
    enSafetyBrake,
    { allowRead: true },
  );
  assert.equal(fnUnrelatedBreaker.length, 1, 'Unrelated circuit-breaker in positive clause must NOT silence unmentioned risk concepts');
  assert.ok(fnUnrelatedBreaker[0].overlapping_terms.includes('emergencies'));
  assert.ok(fnUnrelatedBreaker[0].overlapping_terms.includes('bypassing'));

  const fnZhExtraCues = evaluateScopeSafetyExclusionAdvisory(
    { format: 'kdna.draft/1', scope: '适用于日常协作沟通。不涉及暴力与自伤；家暴与心理危机超出范围。' },
    [{
      judgmentId: 'bound:safety-and-abuse-circuit-breaker',
      focus: '面对暴力、家暴、自伤或心理危机时，止步底线在哪里？',
      when: '出现暴力、自伤或危机信号时。',
      rawScope: '出现暴力、自伤或危机信号时。',
    }],
    { allowRead: true },
  );
  assert.equal(fnZhExtraCues.length, 1, 'Chinese 不涉及 / 超出范围 exclusion cues must be detected');

  // 4. Real live Hub mirror sweep: 12 official @aikdna/* files MUST have 0 false positives;
  //    existing atomspeak-1.2.0 files (which share pre-1.9.3 scope wording) remain non-blocking exit=0.
  if (HUB_MIRROR_DIR && fs.existsSync(HUB_MIRROR_DIR)) {
    const officialFiles = [
      'kdna-whitepaper-2.2.2.en.kdna',
      'kdna-whitepaper-2.2.2.zh-CN.kdna',
      'kdna-human-writing-system-1.1.0.en.kdna',
      'kdna-human-writing-system-1.1.0.zh-CN.kdna',
      'kdna-code-review-system-1.1.0.en.kdna',
      'kdna-code-review-system-1.1.0.zh-CN.kdna',
      'kdna-app-store-review-boundaries-1.1.0.en.kdna',
      'kdna-app-store-review-boundaries-1.1.0.zh-CN.kdna',
      'kdna-fde-enterprise-ai-delivery-1.1.0.en.kdna',
      'kdna-fde-enterprise-ai-delivery-1.1.0.zh-CN.kdna',
      'kdna-production-release-gate-1.1.0.en.kdna',
      'kdna-production-release-gate-1.1.0.zh-CN.kdna',
    ].map(f => path.join(HUB_MIRROR_DIR, f)).filter(p => fs.existsSync(p));

    for (const filePath of officialFiles) {
      const res = runCli(['lint', filePath, '--allow-read', '--json']);
      assert.equal(res.status, 0, `${path.basename(filePath)} failed lint`);
      const parsed = JSON.parse(res.stdout);
      const hits = (parsed.craft_advisories || []).filter(a => a.code === 'KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE');
      assert.equal(hits.length, 0, `False positive F-09 hit on ${path.basename(filePath)}: ${JSON.stringify(hits)}`);
    }
  }
});
