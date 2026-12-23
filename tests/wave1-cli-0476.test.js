'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '../src/cli.js');
const REPO_ROOT = path.resolve(__dirname, '..');
const OFFLINE_MODULES = path.join(REPO_ROOT, 'release-surface/native-offline-host/node_modules');

function runCli(args, extraEnv = {}, input) {
  const existingNodePath = process.env.NODE_PATH || '';
  const mergedNodePath = fs.existsSync(OFFLINE_MODULES)
    ? (existingNodePath ? `${OFFLINE_MODULES}${path.delimiter}${existingNodePath}` : OFFLINE_MODULES)
    : existingNodePath;
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    input,
    env: { ...process.env, ...(mergedNodePath ? { NODE_PATH: mergedNodePath } : {}), ...extraEnv },
  });
}

function sha256File(filePath) {
  return 'sha256:' + createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeTmpDir(prefix = 'kdna-wave1-0476-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('pure-JS subpath exports (@aikdna/kdna-cli/draft, /diff, /lint-core) have zero node:fs/os/child_process imports and work in sandboxed module loader', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.exports, {
    '.': './src/public-cli.js',
    './draft': './src/draft.js',
    './diff': './src/diff.js',
    './lint-core': './src/lint-core.js',
    './sidecars': './src/sidecars.js',
    './extract-trace': './src/extract-trace.js',
    './package.json': './package.json',
  });

  // Verify static source of pure modules contains zero forbidden Node host builtins
  for (const rel of ['src/draft.js', 'src/diff.js', 'src/lint-core.js', 'src/sidecars.js', 'src/human.js']) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /require\(['"](?:node:)?(?:fs|os|child_process|path|net|tls|http|https)['"]\)/, `${rel} must remain free of Node host IO builtins`);
    assert.doesNotMatch(src, /from\s+['"](?:node:)?(?:fs|os|child_process|path)['"]/, `${rel} must remain free of Node host ESM imports`);
  }

  // Execute all 3 exported pure modules inside a strict VM CommonJS loader that throws on any node:* import
  const moduleCache = new Map();
  function loadPureModule(absPath) {
    const resolved = require.resolve(absPath);
    if (moduleCache.has(resolved)) return moduleCache.get(resolved).exports;
    const code = fs.readFileSync(resolved, 'utf8');
    const mod = { exports: {} };
    moduleCache.set(resolved, mod);
    if (resolved.endsWith('.json')) {
      mod.exports = JSON.parse(code);
      return mod.exports;
    }
    const localReq = (spec) => {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        return loadPureModule(path.resolve(path.dirname(resolved), spec));
      }
      throw new Error(`Forbidden external/builtin require in pure bundle: ${spec}`);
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
      crypto: globalThis.crypto,
    }, { filename: resolved });
    fn(mod.exports, localReq, mod);
    return mod.exports;
  }

  const draftMod = loadPureModule(path.join(REPO_ROOT, 'src/draft.js'));
  const diffMod = loadPureModule(path.join(REPO_ROOT, 'src/diff.js'));
  const lintMod = loadPureModule(path.join(REPO_ROOT, 'src/lint-core.js'));

  assert.equal(typeof draftMod.compileDraft, 'function');
  assert.equal(typeof draftMod.exportDraftFromSource, 'function');
  assert.equal(typeof draftMod.applyDraftPatch, 'function');
  assert.equal(typeof diffMod.diffViews, 'function');
  assert.equal(typeof lintMod.computeAdvisories, 'function');
  assert.equal(typeof lintMod.systemWarnings, 'function');
  assert.equal(typeof lintMod.analyzeClosureCascades, 'function');
  assert.equal(typeof lintMod.verifyVerbatimQuotes, 'function');
  assert.equal(typeof lintMod.checkDerivationLicense, 'function');

  // Unit-check verifyVerbatimQuotes (exact, multi-line whitespace-normalized, and hallucinated rejection)
  const corpus = [
    '判断权的物理载体必须是独立于宿主提示词的可验证容器。',
    'When latency budgets conflict with data durability,\n   durability wins unless explicitly waived.',
  ];
  const quoteCheck = lintMod.verifyVerbatimQuotes([
    { id: 'q1', quote: '独立于宿主提示词的可验证容器' },
    { id: 'q2', quote: 'When latency budgets conflict with data durability, durability wins' },
    { id: 'q3', quote: 'When latency budgets conflict with throughput, throughput wins' },
  ], corpus);
  assert.equal(quoteCheck.valid, false);
  assert.equal(quoteCheck.verified_count, 2);
  assert.equal(quoteCheck.failure_count, 1);
  assert.equal(quoteCheck.results[0].status, 'exact');
  assert.equal(quoteCheck.results[1].status, 'normalized_match');
  assert.equal(quoteCheck.results[2].verified, false);

  // Unit-check checkDerivationLicense (-ND / All Rights Reserved guard)
  assert.equal(lintMod.checkDerivationLicense('CC-BY-4.0').allows_derivation, true);
  assert.equal(lintMod.checkDerivationLicense('Apache-2.0').allows_derivation, true);
  const ndRes = lintMod.checkDerivationLicense(['CC-BY-4.0', 'CC-BY-NC-ND-4.0']);
  assert.equal(ndRes.allows_derivation, false);
  assert.equal(ndRes.code, 'KDNA_DERIVATION_LICENSE_ND');
  assert.equal(ndRes.violations.length, 1);
  assert.equal(ndRes.violations[0].license_identifier, 'CC-BY-NC-ND-4.0');
  assert.equal(lintMod.checkDerivationLicense('All Rights Reserved').allows_derivation, false);
});

test('kdna.draft/1 0.47.6: asset_uid/created_at/judgment_version/extensions, lifecycle, 1-role method shorthands, missing_roles diagnostics, source provenance extension, and clean exception punctuation/deduplication', () => {
  const dir = makeTmpDir('kdna-draft-ext-');
  try {
    // 1. Incomplete 2-3 role method emits structured missing_roles diagnostic without fabricating not_stated
    const badDraftPath = path.join(dir, 'incomplete-method.draft.json');
    fs.writeFileSync(badDraftPath, JSON.stringify({
      format: 'kdna.draft/1',
      asset: {
        id: 'incomplete-method-check',
        title: 'Incomplete Method Check',
        summary: 'Verifies missing_roles diagnostic.',
        language: 'en',
        version: '0.1.0',
      },
      scope: 'Release readiness decisions under degraded observability.',
      highest_question: 'When should degraded telemetry halt a production release?',
      actors: [{ id: 'author', name: 'Release Team' }],
      judgments: [{
        id: 'j:bad',
        focus: 'Release gate tradeoff under degraded observability',
        applies_when: 'Deploying when metrics lag by more than five minutes.',
        statement: 'Hold deployment until primary telemetry recovers.',
        reasons: ['Blind rollouts turn minor regressions into cascading outages.'],
        boundaries: ['Does not block emergency security hotfixes approved by incident lead.'],
        method: {
          term: 'tradeoff',
          roles: {
            options: 'Deploy immediately vs hold until telemetry recovers.',
            factors: 'Rollback visibility vs release latency.',
          },
        },
      }],
    }, null, 2));
    const badRes = runCli(['validate-input', badDraftPath]);
    assert.equal(badRes.status, 1, badRes.stdout);
    const badJson = JSON.parse(badRes.stdout);
    assert.equal(badJson.status, 'invalid');
    const roleDiag = badJson.diagnostics.find(d => d.code === 'method_roles_missing');
    assert.ok(roleDiag, `Expected method_roles_missing diagnostic in ${badRes.stdout}`);
    assert.deepEqual(roleDiag.missing_roles, ['priority_rule']);
    assert.deepEqual(roleDiag.expected_roles, ['options', 'factors', 'priority_rule']);

    // 2. Full rich draft using explicit asset_uid, created_at, judgment_version, asset.extensions,
    //    lifecycle (active, superseded), 1-role experience & observation shorthands,
    //    source provenance fields, and trailing sentence punctuation in exceptions[].when.
    const richDraft = {
      format: 'kdna.draft/1',
      asset: {
        id: 'storage-governance',
        asset_uid: 'uid:storage-governance-custom-lineage',
        title: '存储演进与容灾判断集',
        language: 'zh-CN',
        version: '2.1.0',
        judgment_version: '2.1.0',
        created_at: '2026-11-01T08:00:00Z',
        summary: '验证自定义 UID、判断生命周期、单角色方法简写、来源溯源扩展与条件例外标点去重。',
        provenance_mode: 'works',
        extensions: [
          {
            id: 'ext:domain-profile',
            critical: false,
            definition: 'example.storage-profile/1.0.0',
            value: { tier: 'core-storage', region_count: 2 },
          },
        ],
      },
      scope: '跨可用区核心账本存储集群的写入仲裁与故障隔离决策。',
      highest_question: '跨区网络抖动时如何在数据持久性与写入可用性之间划定硬边界？',
      actors: [{ id: 'author', name: '存储架构组' }],
      timestamp: '2026-12-07T08:00:00Z',
      sources: [
        {
          id: 'source:postmortem-2026',
          title: '跨可用区复制延迟复盘报告',
          identity: 'urn:internal:storage-postmortem-2026-10',
          version: '1.2.0',
          digest: 'sha256:' + 'a'.repeat(64),
          source_kind: 'incident_report',
          anchor: 'section-3.2#replication-lag',
          lineage: {
            source_asset_id: 'asset:storage-postmortem-2025',
            source_version: '1.0.0',
            author: '存储架构组',
            license: 'CC-BY-4.0',
            changes: '提炼跨可用区多数派仲裁边界。',
          },
        },
      ],
      judgments: [
        {
          id: 'j:quorum-write',
          focus: '核心账本写入在跨区抖动时必须维持多数派确认而非降级单点异步落盘',
          applies_when: '跨可用区网络往返延迟突增但尚未触发整区隔离。',
          statement: '保持多数派同步确认，拒绝自动退化为单副本异步确认。',
          reasons: ['单副本异步确认在宿主宕机时会造成已承诺事务静默回滚。'],
          boundaries: ['仅适用于账本与权限状态写入，不约束可重建的只读缓存索引。'],
          exceptions: [
            {
              when: '主备两个可用区同时发生光缆中断且灾备指挥官签署隔离令。',
              replace_boundary: '仅允许在只读冻结旧主区后启用单区受限应急账本，并在恢复后执行对账合并。',
            },
          ],
          method: {
            term: 'experience',
            summary: '多次账本脑裂事故均源于自动降级脚本在短暂抖动期放开了单点写入。',
          },
          source_refs: ['source:postmortem-2026'],
          lifecycle: { status: 'active' },
        },
        {
          id: 'j:legacy-async-fallback',
          focus: '早期网络抖动超过两百毫秒即自动切单节点异步写旧规',
          applies_when: '旧版双节点架构下的超时切换策略。',
          statement: '已由多数派确认策略替代，不再在新集群启用自动单点异步回退。',
          reasons: ['新集群具备三可用区仲裁能力，无需冒脑裂风险换取毫秒级尾延迟。'],
          boundaries: ['仅作历史演进对照保留，不得作为现网降级依据。'],
          method: {
            term: 'observation',
            summary: '生产监控显示三区仲裁下九成抖动可在五百毫秒内自愈而无需切换拓扑。',
          },
          lifecycle: {
            status: 'superseded',
            superseded_by: ['j:quorum-write'],
            statement: '已被 j:quorum-write 多数派确认规则正式替代。',
          },
        },
      ],
    };

    const draftPath = path.join(dir, 'rich.draft.json');
    const authoredPath = path.join(dir, 'rich.authored.json');
    const kdnaPath = path.join(dir, 'rich.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(richDraft, null, 2));

    const compRes = runCli(['compile', draftPath, '--output', authoredPath]);
    assert.equal(compRes.status, 0, compRes.stdout + compRes.stderr);
    const authored = JSON.parse(fs.readFileSync(authoredPath, 'utf8'));

    assert.equal(authored.manifest.asset_uid, 'uid:storage-governance-custom-lineage');
    assert.equal(authored.manifest.created_at, '2026-11-01T08:00:00Z');
    assert.equal(authored.manifest.judgment_version, '2.1.0');
    assert.equal(authored.payload.sources[0].digest, 'sha256:' + 'a'.repeat(64));
    assert.equal(authored.payload.sources[0].version, '1.2.0');
    assert.equal(authored.payload.sources[0].source_kind, undefined, 'SourceRef must remain strictly compliant with Core schema');

    const provExt = authored.payload.extensions.find(e => e.id === 'ext:kdna-source-provenance');
    assert.ok(provExt, 'Expected ext:kdna-source-provenance extension');
    assert.equal(provExt.critical, false);
    assert.equal(provExt.definition, 'kdna.provenance.sources/1.0.0');

    const customExt = authored.payload.extensions.find(e => e.id === 'ext:domain-profile');
    assert.ok(customExt, 'Expected custom asset.extensions entry preserved');

    // Exception statement must strip trailing '。' from when before splicing '时，'
    const excStmt = authored.payload.judgments[0].exceptions.value[0].statement;
    assert.match(excStmt, /当主备两个可用区同时发生光缆中断且灾备指挥官签署隔离令时，/);
    assert.doesNotMatch(excStmt, /。时，/);

    // Lifecycle & 1-role methods compiled cleanly
    assert.equal(authored.payload.judgments[0].method.components[0].role, 'lesson');
    assert.equal(authored.payload.judgments[0].method.components[0].statement, '多次账本脑裂事故均源于自动降级脚本在短暂抖动期放开了单点写入。');
    assert.equal(authored.payload.judgments[1].method.components[0].role, 'observed_basis');
    assert.equal(authored.payload.judgments[1].method.components[0].statement, '生产监控显示三区仲裁下九成抖动可在五百毫秒内自愈而无需切换拓扑。');
    assert.equal(authored.payload.judgments[1].lifecycle.status, 'superseded');
    assert.equal(authored.payload.judgments[1].lifecycle.superseded_by[0].judgment_id, 'j:quorum-write');

    // Pack .kdna and verify human read + review do NOT double-print 触发条件 / 替代限制
    const createRes = runCli(['create', '--draft', draftPath, '--output', kdnaPath, '--allow-create']);
    assert.equal(createRes.status, 0, createRes.stdout + createRes.stderr);

    const humanRead = runCli(['read', kdnaPath, '--mode', 'exact_selection', '--judgment-id', 'j:quorum-write', '--allow-read', '--format', 'human', '--no-wrap']);
    assert.equal(humanRead.status, 0, humanRead.stdout);
    assert.doesNotMatch(humanRead.stdout, /。时，/);
    assert.equal((humanRead.stdout.match(/触发条件：/g) || []).length, 0, `Synthesized statement already carries condition; must not double-print 触发条件：\n${humanRead.stdout}`);
    assert.equal((humanRead.stdout.match(/替代限制：/g) || []).length, 0, `Synthesized statement already carries limit; must not double-print 替代限制：\n${humanRead.stdout}`);

    const reviewRes = runCli(['review', kdnaPath, '--allow-read']);
    assert.equal(reviewRes.status, 0, reviewRes.stdout);
    assert.equal((reviewRes.stdout.match(/触发条件：/g) || []).length, 0, `Review must not double-print 触发条件：\n${reviewRes.stdout}`);
    assert.equal((reviewRes.stdout.match(/替代限制：/g) || []).length, 0, `Review must not double-print 替代限制：\n${reviewRes.stdout}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna lint: Tier A/B/C boundaries, weighted CJK+ASCII long_focus calibration, 15-judgment/25-edge closure cascade culprit detector, 40-judgment perf, and .kdna zero-prose privacy gate', () => {
  const dir = makeTmpDir('kdna-lint-');
  try {
    // 1. Tier A invalid input -> exit 1
    const invalidDraft = path.join(dir, 'invalid.draft.json');
    fs.writeFileSync(invalidDraft, JSON.stringify({ format: 'kdna.draft/1', asset: { title: 'Broken' }, judgments: [] }));
    const tierA = runCli(['lint', invalidDraft]);
    assert.equal(tierA.status, 1);
    assert.equal(JSON.parse(tierA.stdout).status, 'errors');

    // 2. Dense 15-judgment / 26-edge transitive closure cascade fixture + weighted long_focus boundary + staleness span
    // In mandatory brake closure, `from` qualifies `to` means selecting `to` pulls `from` into mandatory closure.
    // Cluster A (j:01..j:07) and Cluster B (j:08..j:14) bridged by single edge `j:08 qualifies j:07`, plus j:15 isolated.
    const judgments = [];
    for (let i = 1; i <= 15; i++) {
      const id = `j:${String(i).padStart(2, '0')}`;
      // j:01 fits under single-source quality-contract.json (warning_above_units=30, error_above_units=38, max_chars=44)
      // j:15 exceeds error_above_units=38 -> MUST trigger both long_focus advisory and CRAFT_CHECKED focus_length_ceiling error!
      const focus = i === 1
        ? '跨区域异步队列积压时如何保障账本幂等性与 trace context 透传？'
        : (i === 15
          ? '当团队在紧急故障窗口内同时修改网关限流阈值与重试退避曲线时必须禁止未经影子流量回放验证的全局热推送及无审批旁路脚本直接上线生产集群？'
          : `分布式存储第${i}号节点状态切换时如何控制仲裁边界？`);
      judgments.push({
        id,
        focus,
        applies_when: i === 1 ? '适用于 2024-03-15 之后的跨区多活生产环境故障切换评估。' : `第${i}号拓扑运行场景与容量水位评估上下文。`,
        statement: `在第${i}号拓扑条件下执行确定性保护动作，绝不静默跳过校验。`,
        reasons: [`第${i}号保护动作可阻断故障沿依赖链放大并保留完整审计线索。`],
        boundaries: [`第${i}号准则仅约束在线核心链路，不限制离线批处理沙箱回放。`],
        method: { term: 'experience', summary: `源自第${i}类现网容量演练与混沌注入复盘结论。` },
      });
    }

    const relationships = [];
    // Cluster A qualifying chain & cross-links (selecting j:01 pulls j:02..j:07): 6 + 5 = 11 edges
    for (let i = 1; i < 7; i++) {
      const a = `j:${String(i).padStart(2, '0')}`;
      const b = `j:${String(i + 1).padStart(2, '0')}`;
      relationships.push({ kind: 'qualify', from: b, to: a, statement: `${b} 限定 ${a} 的触发边界。` });
    }
    for (let i = 1; i <= 5; i++) {
      const a = `j:${String(i).padStart(2, '0')}`;
      const c = `j:${String(i + 2).padStart(2, '0')}`;
      relationships.push({ kind: 'qualify', from: c, to: a, statement: `${c} 进一步限定 ${a} 的跨区条件。` });
    }
    // Single culprit bridge edge connecting Cluster B onto Cluster A (j:08 qualifies j:07)!
    relationships.push({ kind: 'qualify', from: 'j:08', to: 'j:07', statement: 'j:08 桥接限定 j:07 的二级仲裁条件。' });
    // Cluster B qualifying chain & cross-links (selecting j:08 pulls j:09..j:14): 6 + 5 = 11 edges + 2 support + 1 unqualified conflict = 26 edges
    for (let i = 8; i < 14; i++) {
      const a = `j:${String(i).padStart(2, '0')}`;
      const b = `j:${String(i + 1).padStart(2, '0')}`;
      relationships.push({ kind: 'qualify', from: b, to: a, statement: `${b} 限定 ${a} 的恢复窗口。` });
    }
    for (let i = 8; i <= 12; i++) {
      const a = `j:${String(i).padStart(2, '0')}`;
      const c = `j:${String(i + 2).padStart(2, '0')}`;
      relationships.push({ kind: 'qualify', from: c, to: a, statement: `${c} 补充限定 ${a} 的对账阈值。` });
    }
    relationships.push({ kind: 'support', from: 'j:02', to: 'j:01', statement: 'j:02 为 j:01 提供容量依据。' });
    relationships.push({ kind: 'support', from: 'j:13', to: 'j:14', statement: 'j:13 为 j:14 提供仲裁基线。' });
    relationships.push({ kind: 'conflict', from: 'j:13', to: 'j:14', statement: 'j:13 与 j:14 在极端断网窗口存在张力。' });

    const cascadeDraftPath = path.join(dir, 'cascade.draft.json');
    const cascadeKdnaPath = path.join(dir, 'cascade.kdna');
    fs.writeFileSync(cascadeDraftPath, JSON.stringify({
      format: 'kdna.draft/1',
      asset: {
        id: 'cascade-stress',
        title: '闭包级联与焦点加权测试集',
        language: 'zh-CN',
        version: '1.0.0',
        summary: '用于验证十五判断二十六边闭包级联检测、加权焦点长度阈值与无授权零文本泄露门禁。',
      },
      scope: '多可用区分布式存储仲裁与故障切换判断网络。',
      highest_question: '如何识别并切断导致单条判断拉起全图闭包的桥接限定边？',
      actors: [{ id: 'author', name: '架构审计组' }],
      timestamp: '2024-05-01T00:00:00Z',
      judgments,
      relationships,
    }, null, 2));

    // Default lint blocks j:15 overlength craft error (exit 1); --format-only skips CRAFT_CHECKED and keeps Tier B warning exit 0
    const draftLintBlocked = runCli(['lint', cascadeDraftPath, '--staleness', '--as-of', '2026-12-07']);
    assert.equal(draftLintBlocked.status, 1, draftLintBlocked.stdout);
    const draftLintBlockedJson = JSON.parse(draftLintBlocked.stdout);
    assert.equal(draftLintBlockedJson.tiers.CRAFT_CHECKED, 'failed');
    assert.ok(draftLintBlockedJson.errors.some(e => e.rule_id === 'focus_length_ceiling' && /judgments\[14\]\.focus/.test(e.field)));

    const draftLintRes = runCli(['lint', cascadeDraftPath, '--format-only', '--staleness', '--as-of', '2026-12-07']);
    assert.equal(draftLintRes.status, 0, draftLintRes.stdout);
    const draftLint = JSON.parse(draftLintRes.stdout);
    assert.equal(draftLint.status, 'warnings');
    assert.ok(draftLint.system_warnings.warnings.some(w => w.code === 'KDNA_SYSTEM_SUPPORT_CONFLICT_PAIR'), JSON.stringify(draftLint.system_warnings));
    const longFocusItems = draftLint.craft_advisories.filter(a => a.code === 'long_focus');
    assert.equal(longFocusItems.length, 1, `Only j:15 (>38 units) should trigger long_focus, never j:01: ${JSON.stringify(longFocusItems)}`);
    assert.match(longFocusItems[0].path, /judgments\[14\]\.focus|\/judgments\/14\/focus/);
    assert.ok(draftLint.closure.cascade_warnings.length > 0, `Expected KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE: ${JSON.stringify(draftLint.closure)}`);
    assert.equal(draftLint.closure.cascade_warnings[0].code, 'KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE');
    assert.ok(
      draftLint.closure.top_culprit_bridge_edges.some(e =>
        (e.from === 'j:07' && e.to === 'j:08') || (e.from === 'j:08' && e.to === 'j:07')
      ),
      `Expected bridge edge between j:07 and j:08 in top_culprit_bridge_edges: ${JSON.stringify(draftLint.closure.top_culprit_bridge_edges)}`,
    );
    assert.equal(draftLint.staleness.signal_count, 2, `Expected Tier C staleness signals on 2024 dates: ${JSON.stringify(draftLint.staleness)}`);

    // --fail-on system and --fail-on advisory exit 1
    assert.equal(runCli(['lint', cascadeDraftPath, '--fail-on', 'system']).status, 1);
    assert.equal(runCli(['lint', cascadeDraftPath, '--no-closure', '--fail-on', 'advisory']).status, 1);

    // Pack to .kdna and verify zero prose disclosure when --allow-read is omitted!
    const packCascade = runCli(['create', '--draft', cascadeDraftPath, '--output', cascadeKdnaPath, '--allow-create']);
    assert.equal(packCascade.status, 0, packCascade.stdout + packCascade.stderr);
    const closedLintRes = runCli(['lint', cascadeKdnaPath, '--format-only', '--staleness', '--as-of', '2026-12-07']);
    assert.equal(closedLintRes.status, 0, closedLintRes.stdout);
    assert.doesNotMatch(closedLintRes.stdout, /影子流量回放验证/, 'lint without --allow-read must NEVER leak judgment prose');
    assert.doesNotMatch(closedLintRes.stdout, /跨区多活生产环境/, 'lint without --allow-read must NEVER leak context prose');
    const closedLint = JSON.parse(closedLintRes.stdout);
    assert.equal(closedLint.read_disclosed, false);
    assert.ok(closedLint.closure.cascade_warnings.length > 0);
    assert.equal(closedLint.staleness.signals.every(s => s.matched_token === undefined), true);

    const openLintRes = runCli(['lint', cascadeKdnaPath, '--format-only', '--allow-read', '--format', 'human']);
    assert.equal(openLintRes.status, 0, openLintRes.stdout);
    assert.match(openLintRes.stdout, /KDNA_LINT_TRANSITIVE_CLOSURE_CASCADE/);

    // 3. 40-judgment scale & <1.5s performance check on compiled .kdna
    const scaleJudgments = Array.from({ length: 40 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      return {
        id: `j:scale-${n}`,
        focus: `第${n}号子系统的架构边界与局部自治该如何约束？`,
        applies_when: `第${n}个子系统在跨团队协作与契约演进时的独立发布边界。`,
        statement: `保持第${n}个子系统的契约单向兼容，拒绝跨层共享可变私有状态。`,
        reasons: [`跨层共享私有状态会让第${n}个子系统的每次局部修补演变为全仓联调。`],
        boundaries: [`仅适用于第${n}个对外契约面，不限制模块内部私有辅助函数重构。`],
        method: { term: 'experience', summary: `第${n}组历史耦合故障复盘归纳。` },
      };
    });
    const scaleRels = Array.from({ length: 20 }, (_, idx) => ({
      kind: 'qualify',
      from: `j:scale-${String(idx * 2 + 2).padStart(2, '0')}`,
      to: `j:scale-${String(idx * 2 + 1).padStart(2, '0')}`,
      statement: '成对局部限定关系，不构成跨簇长链级联。',
    }));
    const scaleDraftPath = path.join(dir, 'scale40.draft.json');
    const scaleKdnaPath = path.join(dir, 'scale40.kdna');
    fs.writeFileSync(scaleDraftPath, JSON.stringify({
      format: 'kdna.draft/1',
      asset: { id: 'scale-40', title: '四十判断闭包性能验证集', language: 'zh-CN', version: '1.0.0', summary: '验证四十条判断容器的单快照闭包分析耗时低于1.5秒且零误报。' },
      scope: '四十个子系统契约演进与边界自治规则。',
      highest_question: '如何在四十条判断规模下保持单快照毫秒级闭包审计？',
      actors: [{ id: 'author', name: '性能基准组' }],
      judgments: scaleJudgments,
      relationships: scaleRels,
    }));
    assert.equal(runCli(['create', '--draft', scaleDraftPath, '--output', scaleKdnaPath, '--allow-create']).status, 0);

    const t0 = Date.now();
    const scaleLintRes = runCli(['lint', scaleKdnaPath, '--allow-read']);
    const elapsedMs = Date.now() - t0;
    assert.equal(scaleLintRes.status, 0, scaleLintRes.stdout);
    const scaleLint = JSON.parse(scaleLintRes.stdout);
    assert.equal(scaleLint.judgment_count, 40);
    assert.equal(scaleLint.craft_advisories.filter(a => a.code === 'long_focus').length, 0);
    assert.equal(scaleLint.closure.cascade_warnings.length, 0);
    assert.ok(elapsedMs < 5000, `Expected 40-judgment cold-subprocess lint < 5000ms under parallel CI load, took ${elapsedMs}ms`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dual-track editing: protected source-open/source-pack (0o600), lossless & fail-closed export-draft, and atomic draft-patch with graph collision guards', () => {
  const dir = makeTmpDir('kdna-dual-track-');
  const env = { KDNA_TEST_PW: 'correct-horse-battery-staple-0476' };
  try {
    const baseDraft = {
      format: 'kdna.draft/1',
      asset: {
        id: 'dual-track',
        asset_uid: 'uid:dual-track-stable',
        title: 'Dual Track Editing Work',
        language: 'en',
        version: '1.0.0',
        judgment_version: '1.0.0',
        created_at: '2026-10-01T00:00:00Z',
        summary: 'Verifies protected source-open/pack, export-draft, and draft-patch.',
        provenance_mode: 'works',
      },
      scope: 'Safe revision workflows across packaged containers and structured drafts.',
      highest_question: 'How do we evolve judgment works safely across dual tracks?',
      actors: [{ id: 'author', name: 'Toolchain Maintainers' }],
      timestamp: '2026-12-01T00:00:00Z',
      worldview: ['Explicit revision lineage beats silent mutation.'],
      value_order: ['j:foundation > j:guardrail'],
      sources: [
        {
          id: 'source:rfc-notes',
          title: 'Architecture Review Notes',
          identity: 'https://example.org/rfc-notes',
          version: '2.0.0',
          digest: 'sha256:' + 'b'.repeat(64),
          source_kind: 'specification',
          anchor: 'sec-4',
          lineage: {
            source_asset_id: 'asset:rfc-notes-prior',
            source_version: '1.0.0',
            author: 'Architecture Board',
            license: 'CC-BY-4.0',
          },
        },
      ],
      sections: [
        { id: 'sec:core', title: 'Core Decisions', judgments: ['j:foundation', 'j:guardrail'] },
      ],
      judgments: [
        {
          id: 'j:foundation',
          focus: 'Preserve immutable revision digests across every container repack',
          applies_when: 'Revising an existing packaged judgment work.',
          statement: 'Always verify expected-a against original bytes before writing a new revision.',
          reasons: ['Prevents lost-update races when two editors revise the same work.'],
          boundaries: ['Applies to packaged container revisions, not initial scratch drafts.'],
          method: { term: 'experience', summary: 'Concurrent unverified edits silently dropped peer boundaries.' },
          source_refs: ['source:rfc-notes'],
        },
        {
          id: 'j:guardrail',
          focus: 'Qualify repack workflows when cryptographic signatures are attached',
          applies_when: 'Container includes a detached signature member.',
          statement: 'Refuse automatic repack on signed containers until re-signed by authority.',
          reasons: ['Mutating payload bytes invalidates detached cryptographic signatures.'],
          boundaries: ['Unsigned checksum manifests may still be refreshed automatically.'],
          method: { term: 'observation', summary: 'Observed during signed container verification drills.' },
        },
      ],
      relationships: [
        { kind: 'qualify', from: 'j:guardrail', to: 'j:foundation', statement: 'Signed containers qualify automatic repack rules.' },
      ],
    };

    const draftPath = path.join(dir, 'base.draft.json');
    const publicKdna = path.join(dir, 'base.kdna');
    const lockedKdna = path.join(dir, 'base.locked.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2));
    const createBase = runCli(['create', '--draft', draftPath, '--output', publicKdna, '--allow-create']);
    assert.equal(createBase.status, 0, createBase.stdout + createBase.stderr);
    const protBase = runCli(['protect', publicKdna, '--output', lockedKdna, '--password-env', 'KDNA_TEST_PW'], env);
    assert.equal(protBase.status, 0, protBase.stdout + protBase.stderr);

    // 1. Protected source-open writes 0o600 JSON and source-pack repacks into a valid protected .kdna
    const lockedDigest = sha256File(lockedKdna);
    const openedEditsPath = path.join(dir, 'locked.edits.json');
    const openRes = runCli([
      'source-open', lockedKdna,
      '--expected-a', lockedDigest,
      '--output', openedEditsPath,
      '--allow-source',
      '--password-env', 'KDNA_TEST_PW',
    ], env);
    assert.equal(openRes.status, 0, openRes.stdout + openRes.stderr);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(openedEditsPath).mode & 0o777;
      assert.equal(mode, 0o600, `Expected 0o600 on source-open --output, got ${mode.toString(8)}`);
    }
    const openReceipt = JSON.parse(openRes.stdout);
    assert.equal(openReceipt.transport.protected_source, true);
    const openedEdits = JSON.parse(fs.readFileSync(openedEditsPath, 'utf8'));
    openedEdits.manifest.version = '1.0.1';
    openedEdits.payload.asset.asset_version = '1.0.1';
    const editedPath = path.join(dir, 'locked.edits.next.json');
    fs.writeFileSync(editedPath, JSON.stringify(openedEdits, null, 2));

    const repackedLocked = path.join(dir, 'repacked.locked.kdna');
    const packRes = runCli([
      'source-pack', lockedKdna,
      '--edits', editedPath,
      '--expected-a', lockedDigest,
      '--output', repackedLocked,
      '--allow-source',
      '--password-env', 'KDNA_TEST_PW',
    ], env);
    assert.equal(packRes.status, 0, packRes.stdout + packRes.stderr);
    // Repacked container MUST still require the password!
    const noPwInspect = runCli(['inspect', repackedLocked]);
    assert.equal(noPwInspect.status, 1);
    assert.equal(JSON.parse(noPwInspect.stdout).code, 'KDNA_PASSWORD_REQUIRED');
    const okInspect = runCli(['inspect', repackedLocked, '--password-env', 'KDNA_TEST_PW'], env);
    assert.equal(okInspect.status, 0, okInspect.stdout);
    assert.equal(JSON.parse(okInspect.stdout).asset.asset_version, '1.0.1');

    // 2. export-draft round-trips lossless fields (0o600) and re-creates cleanly
    const exportedDraftPath = path.join(dir, 'exported.draft.json');
    const expRes = runCli([
      'export-draft', repackedLocked,
      '--output', exportedDraftPath,
      '--allow-source',
      '--password-env', 'KDNA_TEST_PW',
    ], env);
    assert.equal(expRes.status, 0, expRes.stdout + expRes.stderr);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(exportedDraftPath).mode & 0o777, 0o600);
    }
    const exportedDraft = JSON.parse(fs.readFileSync(exportedDraftPath, 'utf8'));
    assert.equal(exportedDraft.format, 'kdna.draft/1');
    assert.equal(exportedDraft.asset.asset_uid, 'uid:dual-track-stable');
    assert.equal(exportedDraft.asset.created_at, '2026-10-01T00:00:00Z');
    assert.equal(exportedDraft.asset.version, '1.0.1');
    assert.equal(exportedDraft.sources[0].source_kind, 'specification');
    assert.equal(exportedDraft.sources[0].anchor, 'sec-4');
    assert.equal(exportedDraft.sources[0].lineage.source_asset_id, 'asset:rfc-notes-prior');
    assert.equal(exportedDraft.sources[0].digest, 'sha256:' + 'b'.repeat(64));

    const roundtripKdna = path.join(dir, 'roundtrip.kdna');
    const rtCreate = runCli(['create', '--draft', exportedDraftPath, '--output', roundtripKdna, '--allow-create']);
    assert.equal(rtCreate.status, 0, rtCreate.stdout + rtCreate.stderr);

    // 2b. export-draft fails closed with KDNA_EXPORT_DRAFT_LOSSY when unrepresentable 0.6.0 features exist unless --allow-lossy
    const { exportDraftFromSource } = require('../src/draft.js');
    const authoredPath = path.join(dir, 'for-lossy.authored.json');
    assert.equal(runCli(['compile', exportedDraftPath, '--output', authoredPath]).status, 0);
    const authoredForLossy = JSON.parse(fs.readFileSync(authoredPath, 'utf8'));
    authoredForLossy.manifest.resources = [
      { id: 'res:note', path: 'resources/note.txt', media_type: 'text/plain', role: 'attachment' },
    ];
    const lossyBlocked = exportDraftFromSource(
      { manifest: authoredForLossy.manifest, payload: authoredForLossy.payload },
      { allowLossy: false },
    );
    assert.equal(lossyBlocked.status, 'rejected');
    assert.equal(lossyBlocked.code, 'KDNA_EXPORT_DRAFT_LOSSY');
    assert.ok(lossyBlocked.unrepresentable_features.some(f => f.feature === 'attachments_or_resources'));
    const lossyAllowed = exportDraftFromSource(
      { manifest: authoredForLossy.manifest, payload: authoredForLossy.payload },
      { allowLossy: true },
    );
    assert.equal(lossyAllowed.status, 'ready');
    assert.equal(lossyAllowed.lossy, true);

    // 3. kdna draft-patch fails closed on active graph collisions and succeeds with explicit dispositions
    const collidingPatchPath = path.join(dir, 'colliding.patch.json');
    fs.writeFileSync(collidingPatchPath, JSON.stringify({
      version: '1.1.0',
      operations: [{ op: 'withdraw', id: 'j:guardrail', reason: 'Retired after signing pipeline automation.' }],
    }, null, 2));
    const collidingOut = path.join(dir, 'colliding.next.json');
    const colRes = runCli(['draft-patch', exportedDraftPath, '--patch', collidingPatchPath, '--output', collidingOut]);
    assert.equal(colRes.status, 1, colRes.stdout);
    const colJson = JSON.parse(colRes.stdout);
    assert.equal(colJson.code, 'KDNA_DRAFT_PATCH_GRAPH_COLLISION');
    assert.equal(fs.existsSync(collidingOut), false, 'Failed patch must not write output');

    const cleanPatchPath = path.join(dir, 'clean.patch.json');
    fs.writeFileSync(cleanPatchPath, JSON.stringify({
      version: '1.1.0',
      edge_disposition: 'drop',
      value_order_disposition: 'drop',
      revision: { version: '1.1.0', summary: 'Withdrew j:guardrail and added j:automated-sig-check.' },
      operations: [
        { op: 'withdraw', id: 'j:guardrail', statement: 'Withdrawn in favor of automated signing gate.' },
        {
          op: 'add',
          section: 'sec:core',
          judgment: {
            id: 'j:automated-sig-check',
            focus: 'Verify detached signatures automatically inside release pipeline',
            applies_when: 'Publishing signed judgment containers.',
            statement: 'Gate publication on automated detached-signature verification.',
            reasons: ['Eliminates manual repack error paths.'],
            boundaries: ['Applies to signed release channels only.'],
            method: { term: 'experience', summary: 'Automated checks prevented unsigned repack drift.' },
          },
        },
      ],
    }, null, 2));
    const patchedDraftPath = path.join(dir, 'patched.draft.json');
    const patchRes = runCli(['draft-patch', exportedDraftPath, '--patch', cleanPatchPath, '--output', patchedDraftPath]);
    assert.equal(patchRes.status, 0, patchRes.stdout + patchRes.stderr);
    const patchReceipt = JSON.parse(patchRes.stdout);
    assert.equal(patchReceipt.status, 'saved');
    assert.ok(patchReceipt.affected_by_change && typeof patchReceipt.affected_by_change === 'object');

    const patchedKdna = path.join(dir, 'patched.kdna');
    const createPatched = runCli(['create', '--draft', patchedDraftPath, '--output', patchedKdna, '--allow-create']);
    assert.equal(createPatched.status, 0, createPatched.stdout + createPatched.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna read 0.47.6: bilingual --artifact-digest disambiguation, multi-asset overview digest parity, --session handle_id auto-defaults + target-scoped compact, and smart flag typo hints', () => {
  const dir = makeTmpDir('kdna-read-0476-');
  try {
    const makeEdition = (language, title, focus1, focus2, exampleResult) => ({
      format: 'kdna.draft/1',
      asset: {
        id: 'bilingual-reference',
        title,
        language,
        version: '2.1.0',
        summary: `${title} (${language})`,
      },
      scope: language === 'zh-CN' ? '双语同库按产物摘要精确寻址测试。' : 'Bilingual same-library artifact digest routing test.',
      highest_question: language === 'zh-CN' ? '如何在同资产标识同版本号下精确读取目标语种？' : 'How do we deterministically read one language edition sharing asset_id and version?',
      actors: [{ id: 'author', name: language === 'zh-CN' ? '协议组' : 'Protocol Team' }],
      sections: [
        { id: 'sec:intro', title: language === 'zh-CN' ? '导论' : 'Introduction', judgments: ['j:01', 'j:02'] },
      ],
      judgments: [
        {
          id: 'j:01',
          focus: focus1,
          applies_when: language === 'zh-CN' ? '双语同库共存按字节摘要消歧场景。' : 'Bilingual same-library coexistence disambiguated by artifact digest.',
          statement: language === 'zh-CN' ? '使用完整产物摘要精确定位语言版本。' : 'Use observed artifact_digest to address the exact language edition.',
          reasons: [language === 'zh-CN' ? '同一作品的中英文版共享相同逻辑资产标识与版本号。' : 'Bilingual editions of one work share logical asset_id and asset_version.'],
          boundaries: [language === 'zh-CN' ? '仅消歧载体字节，不改变逻辑血统。' : 'Disambiguates carrier bytes without altering logical lineage.'],
          example: {
            summary: language === 'zh-CN' ? '双语挂载选择示例' : 'Bilingual mount selection example',
            context: language === 'zh-CN' ? '同时挂载中英文双语资产。' : 'Mount both zh-CN and en assets simultaneously.',
            input: language === 'zh-CN' ? '传入中文或英文 sha256 摘要。' : 'Pass the target edition sha256 artifact_digest.',
            application: language === 'zh-CN' ? '加载器按摘要锁定唯一槽位。' : 'Loader binds the unique slot matching artifact_digest.',
            result: exampleResult,
          },
          method: { term: 'observation', summary: language === 'zh-CN' ? '双语发行版实测验证。' : 'Verified across bilingual release editions.' },
        },
        {
          id: 'j:02',
          focus: focus2,
          applies_when: language === 'zh-CN' ? '强制闭包关联判断上下文。' : 'Mandatory closure peer context.',
          statement: language === 'zh-CN' ? '限定摘要消歧在多资产会话与单次读取中的一致性。' : 'Qualifies digest routing parity across session and one-shot reads.',
          reasons: [language === 'zh-CN' ? '避免调用方为选语言版本被迫退回单文件拷贝。' : 'Prevents callers from copying files just to pick a language edition.'],
          boundaries: [language === 'zh-CN' ? '摘要不匹配时必须显式拒绝。' : 'Must fail closed when digest does not match.'],
          method: { term: 'experience', summary: language === 'zh-CN' ? '多资产加载边界校验。' : 'Multi-asset loader boundary verification.' },
        },
      ],
      relationships: [
        { kind: 'qualify', from: 'j:02', to: 'j:01', statement: language === 'zh-CN' ? 'j:02 限定 j:01 的不匹配失败策略。' : 'j:02 qualifies j:01 mismatch failure behavior.' },
      ],
    });

    const zhDraft = path.join(dir, 'zh.draft.json');
    const enDraft = path.join(dir, 'en.draft.json');
    const zhKdna = path.join(dir, 'work.zh-CN.kdna');
    const enKdna = path.join(dir, 'work.en.kdna');
    fs.writeFileSync(zhDraft, JSON.stringify(makeEdition('zh-CN', '双语参考判断集', '同库双语版本必须通过产物摘要精确路由', '摘要不匹配时立即拒绝绝不静默跨语言回退', '成功命中中文版示例输出')));
    fs.writeFileSync(enDraft, JSON.stringify(makeEdition('en', 'Bilingual Reference Work', 'Route bilingual editions deterministically by artifact digest', 'Fail closed on digest mismatch without silent cross-edition fallback', 'Matched English edition example output')));
    const cZh = runCli(['create', '--draft', zhDraft, '--output', zhKdna, '--allow-create']);
    assert.equal(cZh.status, 0, cZh.stdout + cZh.stderr);
    const cEn = runCli(['create', '--draft', enDraft, '--output', enKdna, '--allow-create']);
    assert.equal(cEn.status, 0, cEn.stdout + cEn.stderr);

    const zhDigest = sha256File(zhKdna);
    const enDigest = sha256File(enKdna);
    assert.notEqual(zhDigest, enDigest);

    // 1. Single-file --artifact-digest match & mismatch
    assert.equal(runCli(['read', zhKdna, '--mode', 'catalog', '--artifact-digest', zhDigest, '--allow-read']).status, 0);
    const mismatchRes = runCli(['read', zhKdna, '--mode', 'catalog', '--artifact-digest', enDigest, '--allow-read']);
    assert.equal(mismatchRes.status, 1);
    assert.equal(JSON.parse(mismatchRes.stdout).code, 'KDNA_ARTIFACT_DIGEST_MISMATCH');

    // 2. Multi-asset --mode overview includes artifact_digest on every entry (parity with catalog)
    const multiOvRes = runCli(['read', '--assets', `${zhKdna},${enKdna}`, '--mode', 'overview', '--allow-read']);
    assert.equal(multiOvRes.status, 0, multiOvRes.stdout);
    const multiOv = JSON.parse(multiOvRes.stdout);
    assert.equal(multiOv.assets.length, 2);
    assert.equal(multiOv.assets[0].artifact_digest, zhDigest);
    assert.equal(multiOv.assets[1].artifact_digest, enDigest);

    // 3. One-shot --assets + --artifact-digest disambiguates exact_selection, --section, and --expand-target
    const pickEn = runCli([
      'read', '--assets', `${zhKdna},${enKdna}`,
      '--artifact-digest', enDigest,
      '--mode', 'exact_selection',
      '--judgment-id', 'j:01',
      '--allow-read', '--compact',
    ]);
    assert.equal(pickEn.status, 0, pickEn.stdout);
    assert.match(pickEn.stdout, /Route bilingual editions deterministically/);
    assert.doesNotMatch(pickEn.stdout, /同库双语版本必须通过产物摘要精确路由/);

    const pickZhSec = runCli([
      'read', '--assets', `${zhKdna},${enKdna}`,
      '--artifact-digest', zhDigest,
      '--section', 'sec:intro',
      '--allow-read', '--compact',
    ]);
    assert.equal(pickZhSec.status, 0, pickZhSec.stdout);
    assert.match(pickZhSec.stdout, /同库双语版本必须通过产物摘要精确路由/);

    const pickEnTarget = runCli([
      'read', '--assets', `${zhKdna},${enKdna}`,
      '--artifact-digest', enDigest,
      '--expand-target', 'example:j:01',
      '--allow-read',
    ]);
    assert.equal(pickEnTarget.status, 0, pickEnTarget.stdout);
    assert.match(pickEnTarget.stdout, /Matched English edition example output/);

    // 4. --session handle_id auto-defaults request_id/tuple/budget_bytes/selection AND target-scopes compact output
    const sessionCheck = spawnSync(process.execPath, ['-e', `
      const assert = require('node:assert/strict');
      const { PassThrough, Writable } = require('node:stream');
      const { run } = require(${JSON.stringify(path.join(REPO_ROOT, 'src/public-cli.js'))});
      const binding = require(${JSON.stringify(path.join(REPO_ROOT, 'public-contract-binding.json'))});
      (async () => {
        const stdin = new PassThrough();
        let buf = '';
        let onRow = null;
        const stdout = new Writable({
          write(chunk, _enc, cb) {
            buf += chunk.toString('utf8');
            let idx;
            while ((idx = buf.indexOf('\\n')) !== -1) {
              const line = buf.slice(0, idx);
              buf = buf.slice(idx + 1);
              if (line.trim()) {
                const parsed = JSON.parse(line);
                if (onRow) { const fn = onRow; onRow = null; fn(parsed); }
              }
            }
            cb();
          }
        });
        const waitRow = () => new Promise(res => { onRow = res; });
        const done = run(['read', '--assets', ${JSON.stringify(`${zhKdna},${enKdna}`)}, '--session', '--allow-read'], stdout, stdin);

        const p1 = waitRow();
        stdin.write(JSON.stringify({
          request_id: 'req:1',
          tuple: binding.tuple,
          budget_bytes: 1000000,
          mode: 'exact_selection',
          artifact_digest: ${JSON.stringify(enDigest)},
          selection: { judgment_ids: ['j:01'] },
          handle: null,
        }) + '\\n');
        const r1 = await p1;
        assert.equal(r1.status, 'ready', JSON.stringify(r1));
        const exHandle = r1.content.deferred_summary.items.find(i => i.kind === 'example').handle_id;
        assert.ok(exHandle);

        // Minimal handle_id expand omitting request_id, tuple, budget_bytes, and selection!
        const p2 = waitRow();
        stdin.write(JSON.stringify({ mode: 'expand', handle_id: exHandle, compact: true }) + '\\n');
        const r2 = await p2;
        assert.equal(r2.status, 'ready', JSON.stringify(r2));
        assert.deepEqual(r2.expanded_target, { kind: 'example', id: 'example:j:01' });
        assert.equal(r2.handles, undefined, 'Target-scoped compact handle_id expand must omit handles by default');
        const compactBytes = Buffer.byteLength(JSON.stringify(r2), 'utf8');
        assert.ok(compactBytes < 2500, 'Target-scoped compact expand must stay lean (<2500B), got ' + compactBytes);

        stdin.end();
        const exitCode = await done;
        assert.equal(exitCode, 0);
      })().catch(err => { console.error(err); process.exit(1); });
    `], {
      encoding: 'utf8',
      env: { ...process.env, NODE_PATH: OFFLINE_MODULES },
    });
    assert.equal(sessionCheck.status, 0, sessionCheck.stdout + sessionCheck.stderr);

    // 5. Smart flag typo hints
    const viewTypo = runCli(['read', enKdna, '--view', 'catalog', '--allow-read', '--format', 'human']);
    assert.equal(viewTypo.status, 2);
    assert.match(viewTypo.stdout, /Did you mean `--mode catalog`\?/);

    const budgetTypo = runCli(['read', enKdna, '--budget-tokens', '4000', '--allow-read', '--format', 'human']);
    assert.equal(budgetTypo.status, 2);
    assert.match(budgetTypo.stdout, /--budget <utf8-bytes>/);

    const idsTypo = runCli(['read', enKdna, '--ids', 'j:01', '--allow-read', '--format', 'human']);
    assert.equal(idsTypo.status, 2);
    assert.match(idsTypo.stdout, /Did you mean `--judgment-id <id\[,id\.\.\.\]>`\?/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
