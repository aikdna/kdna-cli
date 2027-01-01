'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'src', 'cli.js');

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  });
}

function collectForbiddenKeys(value, forbiddenSet, prefix = '', hits = []) {
  if (value === null || value === undefined || typeof value !== 'object') return hits;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => collectForbiddenKeys(item, forbiddenSet, `${prefix}[${idx}]`, hits));
    return hits;
  }
  for (const [k, v] of Object.entries(value)) {
    const nextPath = prefix ? `${prefix}.${k}` : k;
    if (forbiddenSet.has(k)) hits.push(nextPath);
    collectForbiddenKeys(v, forbiddenSet, nextPath, hits);
  }
  return hits;
}

function makeDraft(overrides = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: overrides.assetId ?? 'catalog-preview-suite',
      asset_uid: overrides.assetUid ?? 'uid:catalog-preview-suite',
      type: 'domain',
      title: overrides.title ?? 'Catalog Preview Parity Suite',
      summary: overrides.summary ?? 'Verifies offline catalog routing preview and diagnostics.',
      language: overrides.language ?? 'zh-CN',
      version: overrides.version ?? '1.0.0',
    },
    scope: overrides.scope ?? '用于测试离线目录线索投影与预算检查。',
    actors: [{ id: 'author', name: 'Tester', kind: 'person' }],
    highest_question: overrides.highest_question ?? '在离线草稿阶段如何准确预检目录路由线索？',
    boundaries: overrides.boundaries ?? ['仅用于本地自动化测试与离线路由校验。'],
    ...(overrides.sections ? { sections: overrides.sections } : {}),
    judgments: overrides.judgments ?? [
      {
        id: 'j:alpha',
        focus: '如何确认核心迁移具备可验证回滚路径？',
        statement: '在生产表结构迁移合并前必须验证可执行的回滚路径与恢复演练结果。',
        applies_when: '生产数据库迁移变更合并前的发布评审环节。',
        boundaries: ['不适用于本地临时测试库结构调试。'],
        exceptions: [{ when: '只读分析视图且无数据写入影响', then: 'waive' }],
        method: { term: 'observation', summary: '结合真实演练记录核对回滚步骤。' },
      },
      {
        id: 'j:beta',
        focus: '应急止血时如何避免跳过核心风险校验？',
        statement: '紧急止血可以缩小范围，但必须保留权限与数据完整性校验。',
        applies_when: '线上高危故障需要快速热修复并发布时。',
        boundaries: ['仅适用于生产服务中断或数据损坏止血场景。'],
        method: { term: 'experience', summary: '历史故障复盘证明跳校验常引发二次事故。' },
      },
    ],
    relationships: overrides.relationships ?? [
      {
        kind: 'conflict',
        from: 'j:alpha',
        to: 'j:beta',
        statement: '严格回滚演练要求与应急快速止血节奏存在张力，需先隔离影响面。',
      },
    ],
  };
}

test('Spec 2.5 Test 1: draft lint --catalog-preview matches create + read --mode catalog --compact 100% string-for-string on when cues and catalog order', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-catprev-t1-'));
  try {
    // Sections intentionally order j:sec2-first before j:sec1-second, differing from raw draft order
    const draft = makeDraft({
      assetId: 'cat-preview-parity',
      sections: [
        { id: 'sec:brake', number: '1', title: '边界与刹车', judgments: ['j:brake-long', 'j:en-clause'] },
        { id: 'sec:core', number: '2', title: '核心路由', judgments: ['j:short-exact', 'j:qualify-target'] },
      ],
      judgments: [
        {
          id: 'j:short-exact',
          focus: '短条件命中时该如何快速响应？',
          statement: '命中明确短条件时直接采用标准处理路径。',
          applies_when: '线上告警升级时',
          boundaries: ['仅适用于已定义告警分级目录的场景。'],
        },
        {
          id: 'j:qualify-target',
          focus: '高并发读写冲突时该如何安排锁粒度？',
          statement: '先按热点键分片缩小锁粒度，再评估异步队列化。',
          applies_when: '热点账户并发写入导致锁等待超过阈值且影响核心成交链路时',
          boundaries: ['不适用于离线批处理报表任务。'],
        },
        {
          id: 'j:brake-long',
          focus: '对方情绪激动要求立即代发公开声明时该如何停手？',
          statement: '先稳住现场并说明不可逆风险，不直接代写带法律后果的公开表态。',
          applies_when: '当对方提出高风险不可逆决定如辞职或离婚代写请求或涉及法律后果的公开表态时',
          boundaries: ['不适用于低风险日常事务通知代拟。'],
          exceptions: [{ when: '当事人已完成专业法律顾问审核并明确签署授权', then: 'waive' }],
        },
        {
          id: 'j:en-clause',
          focus: 'When should a schema migration require a verified rollback script?',
          statement: 'Require a tested rollback or forward-fix recovery plan before approving stateful migrations.',
          applies_when: 'When reviewing production database schema migrations, backfill scripts, or storage format changes',
          boundaries: ['Does not apply to disposable local test fixtures.'],
        },
      ],
      relationships: [
        {
          kind: 'conflict',
          from: 'j:brake-long',
          to: 'j:short-exact',
          statement: '高风险不可逆决定必须优先停手核验，压过常规快速响应节奏。',
        },
        {
          kind: 'qualify',
          from: 'j:en-clause',
          to: 'j:qualify-target',
          statement: '涉及表结构变更时须同步验证锁粒度与回滚方案。',
        },
      ],
    });

    const draftPath = path.join(dir, 'parity.draft.json');
    const kdnaPath = path.join(dir, 'parity.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    // Step 1: Run lint --catalog-preview BEFORE any `kdna create` exists
    const previewRun = runCli(['lint', draftPath, '--catalog-preview', '--json']);
    assert.equal(previewRun.status, 0, previewRun.stdout + previewRun.stderr);
    const previewJson = JSON.parse(previewRun.stdout);
    const cp = previewJson.catalog_preview;
    assert.ok(cp && typeof cp === 'object', 'catalog_preview must be emitted');
    assert.equal(cp.preview, true);
    assert.equal(cp.attested, false);
    assert.equal(cp.when_max_weighted_units, 12);
    assert.equal(cp.routing_summary.cue_source, 'scope');
    assert.equal(cp.routing_summary.all_have_boundary, true);
    assert.equal(cp.routing_summary.counts.judgments, 4);
    assert.equal(cp.routing_summary.counts.conflict, 2);
    assert.equal(cp.routing_summary.counts.qualify, 1);
    assert.equal(cp.routing_summary.counts.boundary, 4);
    assert.equal(cp.routing_summary.counts.exception, 1);

    // Step 2: Compile to .kdna and read real catalog --compact
    const createRun = runCli(['create', '--draft', draftPath, '--output', kdnaPath, '--allow-create']);
    assert.equal(createRun.status, 0, createRun.stdout + createRun.stderr);

    const readRun = runCli(['read', kdnaPath, '--mode', 'catalog', '--compact', '--allow-read']);
    assert.equal(readRun.status, 0, readRun.stdout + readRun.stderr);
    const readJson = JSON.parse(readRun.stdout);
    const readCatalog = readJson.catalog;
    assert.equal(cp.entries.length, readCatalog.length);

    // Assert 100% string-for-string parity on catalog order, judgment_id, focus, when, and sparse flags
    for (let i = 0; i < readCatalog.length; i++) {
      const prevEntry = cp.entries[i];
      const realEntry = readCatalog[i];
      assert.equal(prevEntry.judgment_id, realEntry.judgment_id, `catalog order mismatch at index ${i}`);
      assert.equal(prevEntry.focus, realEntry.focus, `focus mismatch for ${realEntry.judgment_id}`);
      assert.equal(
        prevEntry.when ?? '',
        realEntry.when ?? '',
        `when cue mismatch for ${realEntry.judgment_id}: preview=${JSON.stringify(prevEntry.when)} vs read=${JSON.stringify(realEntry.when)}`,
      );
      assert.equal(prevEntry.flags.has_conflict, Boolean(realEntry.has_conflict), `has_conflict mismatch for ${realEntry.judgment_id}`);
      assert.equal(prevEntry.flags.has_qualify, Boolean(realEntry.has_qualify), `has_qualify mismatch for ${realEntry.judgment_id}`);
      assert.equal(prevEntry.flags.has_exception, Boolean(realEntry.has_exception), `has_exception mismatch for ${realEntry.judgment_id}`);
    }

    // Confirm catalog order followed sections order (j:brake-long first, NOT raw draft order j:short-exact)
    assert.deepEqual(
      cp.entries.map(e => e.judgment_id),
      ['j:brake-long', 'j:en-clause', 'j:short-exact', 'j:qualify-target'],
    );
    assert.deepEqual(cp.budget, previewJson.catalog_budget);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 2.5 Test 2: EN & ZH truncated scopes fire KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER and extract high-signal dropped_terms', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-catprev-t2-'));
  try {
    const enDraft = makeDraft({
      assetId: 'trunc-en-test',
      language: 'en',
      title: 'Interpersonal Counseling Guidance',
      summary: 'High-stakes communication boundaries.',
      scope: 'Everyday interpersonal conversations.',
      highest_question: 'When should you pause before drafting an irreversible personal message?',
      boundaries: ['Does not replace licensed legal or therapeutic counsel.'],
      judgments: [
        {
          id: 'j:en-trunc',
          focus: 'Where should you stop before acting on an urgent drafting request?',
          statement: 'Pause and clarify consequences before writing an irreversible letter for someone under acute stress.',
          applies_when: 'Asking why firsthand before jumping to conclusions when someone asks to draft a resignation or divorce letter',
          boundaries: ['Applies only when the message carries irreversible career or family consequences.'],
        },
        {
          id: 'j:en-clean',
          focus: 'How should routine scheduling replies be handled?',
          statement: 'Confirm timezones and keep replies concise.',
          applies_when: 'Routine calendar scheduling requests',
          boundaries: ['Applies only to low-stakes calendar coordination.'],
        },
      ],
      relationships: [],
    });
    const enPath = path.join(dir, 'en-trunc.draft.json');
    fs.writeFileSync(enPath, JSON.stringify(enDraft, null, 2));

    const enRun = runCli(['lint', enPath, '--catalog-preview', '--json']);
    assert.equal(enRun.status, 0, enRun.stdout + enRun.stderr);
    const enJson = JSON.parse(enRun.stdout);

    const enAdv = enJson.craft_advisories.find(
      a => a.code === 'KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER' && a.judgment_id === 'j:en-trunc',
    );
    assert.ok(enAdv, `expected KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER in craft_advisories: ${JSON.stringify(enJson.craft_advisories)}`);
    assert.equal(enAdv.severity, 'warning');
    assert.equal(enAdv.stage, 'advisory');
    assert.ok(enAdv.dropped_terms.includes('resignation'), `expected "resignation" in dropped_terms: ${JSON.stringify(enAdv.dropped_terms)}`);
    assert.ok(enAdv.dropped_terms.includes('divorce'), `expected "divorce" in dropped_terms: ${JSON.stringify(enAdv.dropped_terms)}`);

    const enEntry = enJson.catalog_preview.entries.find(e => e.judgment_id === 'j:en-trunc');
    assert.equal(enEntry.truncated, true);
    assert.ok(typeof enEntry.truncated_tail === 'string' && enEntry.truncated_tail.length > 0);
    assert.ok(enEntry.dropped_terms.includes('resignation'));
    assert.ok(enEntry.dropped_terms.includes('divorce'));

    // Clean short entry should not trigger truncation warning
    const cleanEntry = enJson.catalog_preview.entries.find(e => e.judgment_id === 'j:en-clean');
    assert.equal(cleanEntry.truncated, false);
    assert.equal(
      enJson.craft_advisories.some(a => a.code === 'KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER' && a.judgment_id === 'j:en-clean'),
      false,
    );

    // ZH truncated scope extracting 法律后果 and 公开表态
    const zhDraft = makeDraft({
      assetId: 'trunc-zh-test',
      language: 'zh-CN',
      judgments: [
        {
          id: 'j:zh-trunc',
          focus: '对方情绪崩溃要求代写高风险文书时该停在哪一步？',
          statement: '先核实当事人状态与后果，不直接代写不可逆文书。',
          applies_when: '当对方提出高风险不可逆决定如辞职或离婚代写请求或涉及法律后果的公开表态时',
          boundaries: ['不适用于普通事务性通知代拟。'],
        },
      ],
      relationships: [],
    });
    const zhPath = path.join(dir, 'zh-trunc.draft.json');
    fs.writeFileSync(zhPath, JSON.stringify(zhDraft, null, 2));

    const zhRun = runCli(['lint', zhPath, '--catalog-preview', '--json']);
    assert.equal(zhRun.status, 0, zhRun.stdout + zhRun.stderr);
    const zhJson = JSON.parse(zhRun.stdout);

    const zhAdv = zhJson.craft_advisories.find(
      a => a.code === 'KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER' && a.judgment_id === 'j:zh-trunc',
    );
    assert.ok(zhAdv, `expected ZH KDNA_CRAFT_WHEN_TRUNCATED_TRIGGER: ${JSON.stringify(zhJson.craft_advisories)}`);
    assert.ok(zhAdv.dropped_terms.includes('法律后果'), `expected "法律后果" in dropped_terms: ${JSON.stringify(zhAdv.dropped_terms)}`);
    assert.ok(zhAdv.dropped_terms.includes('公开表态'), `expected "公开表态" in dropped_terms: ${JSON.stringify(zhAdv.dropped_terms)}`);

    const zhEntry = zhJson.catalog_preview.entries.find(e => e.judgment_id === 'j:zh-trunc');
    assert.equal(zhEntry.truncated, true);
    assert.ok(zhEntry.dropped_terms.includes('法律后果'));
    assert.ok(zhEntry.dropped_terms.includes('公开表态'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 2.5 Test 3: two judgments sharing an 8-weighted-unit leading when prefix fire KDNA_CRAFT_WHEN_DUPLICATE_PREFIX', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-catprev-t3-'));
  try {
    // 8 shared weighted units leading prefix + distinct tail within 12 units total:
    // "When reviewing production database schema migration pull requests for billing" (10 units)
    // "When reviewing production database schema migration pull requests for auth"    (10 units)
    const draft = makeDraft({
      assetId: 'dup-prefix-test',
      language: 'en',
      title: 'Migration Routing Test',
      summary: 'Tests duplicate when prefix detection.',
      scope: 'Database migration reviews.',
      highest_question: 'How should database migrations be routed cleanly?',
      boundaries: ['Only applies to production schema migrations.'],
      judgments: [
        {
          id: 'j:billing-mig',
          focus: 'How must billing schema migrations verify ledger invariants?',
          statement: 'Verify double-entry ledger balance before and after migration.',
          applies_when: 'When reviewing production database schema migration pull requests for billing',
          boundaries: ['Applies to billing ledger tables only.'],
        },
        {
          id: 'j:auth-mig',
          focus: 'How must authentication schema migrations preserve active sessions?',
          statement: 'Ensure dual-read compatibility for active session tokens during rollout.',
          applies_when: 'When reviewing production database schema migration pull requests for auth',
          boundaries: ['Applies to identity and session tables only.'],
        },
        {
          id: 'j:distinct-cue',
          focus: 'When should cache TTL changes be rolled out gradually?',
          statement: 'Stage cache TTL reductions by percentage bucket to avoid thundering herds.',
          applies_when: 'Modifying edge CDN cache expiration policy',
          boundaries: ['Applies to edge caching layers only.'],
        },
      ],
      relationships: [],
    });
    const draftPath = path.join(dir, 'dup-prefix.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    const res = runCli(['lint', draftPath, '--catalog-preview', '--json']);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const json = JSON.parse(res.stdout);

    const dupAdv = json.craft_advisories.find(a => a.code === 'KDNA_CRAFT_WHEN_DUPLICATE_PREFIX');
    assert.ok(dupAdv, `expected KDNA_CRAFT_WHEN_DUPLICATE_PREFIX advisory: ${JSON.stringify(json.craft_advisories)}`);
    assert.equal(dupAdv.severity, 'warning');
    assert.equal(dupAdv.stage, 'advisory');
    assert.deepEqual([...dupAdv.judgment_ids].sort(), ['j:auth-mig', 'j:billing-mig']);
    assert.ok(typeof dupAdv.shared_prefix === 'string' && dupAdv.shared_prefix.length > 0);
    assert.ok(dupAdv.shared_prefix.toLowerCase().includes('when reviewing production database schema migration'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 2.5 Test 4: 3+ judgments repeating defensive disclaimers populate defensive_disclaimer_echoes while misuse slots do NOT false-positive', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-catprev-t4-'));
  try {
    const echoDraft = makeDraft({
      assetId: 'disclaimer-echo-positive',
      language: 'en',
      title: 'Engineering Review Notes',
      summary: 'Checks repeated defensive disclaimers.',
      scope: 'Engineering review guidance.',
      highest_question: 'How should caveats be placed without repeating disclaimers?',
      boundaries: ['Only applies to internal engineering reviews.'],
      judgments: [
        {
          id: 'j:echo-1',
          focus: 'How should latency budgets be checked on critical paths?',
          statement: 'Measure p99 latency under load; this is not a universal law across every service.',
          applies_when: 'Benchmarking RPC latency budgets',
          boundaries: ['Applies to latency-sensitive APIs only.'],
        },
        {
          id: 'j:echo-2',
          focus: 'How should retry backoff be configured for queue workers?',
          statement: 'Use jittered exponential backoff; this is not a universal law for synchronous calls.',
          applies_when: 'Configuring asynchronous queue retries',
          boundaries: ['Applies to idempotent queue consumers only.'],
        },
        {
          id: 'j:echo-3',
          focus: 'How should connection pools be sized for read replicas?',
          statement: 'Bound pool size to replica CPU cores; this is not a universal law in serverless setups.',
          applies_when: 'Sizing database connection pools',
          boundaries: ['Applies to persistent worker pools only.'],
        },
      ],
      relationships: [],
    });
    const echoPath = path.join(dir, 'echo-pos.draft.json');
    fs.writeFileSync(echoPath, JSON.stringify(echoDraft, null, 2));

    const posRun = runCli(['lint', echoPath, '--catalog-preview', '--json']);
    assert.equal(posRun.status, 0, posRun.stdout + posRun.stderr);
    const posJson = JSON.parse(posRun.stdout);
    const echoes = posJson.catalog_preview.defensive_disclaimer_echoes;
    assert.ok(Array.isArray(echoes) && echoes.length >= 1, `expected defensive_disclaimer_echoes: ${JSON.stringify(echoes)}`);
    const hit = echoes.find(e => e.canonical_pattern === 'not_universal_law');
    assert.ok(hit, `expected not_universal_law echo: ${JSON.stringify(echoes)}`);
    assert.equal(hit.repeat_count, 3);
    assert.deepEqual(hit.judgment_ids, ['j:echo-1', 'j:echo-2', 'j:echo-3']);

    // Negative control: same disclaimer prose ONLY inside `misuse` must NOT false-positive
    const misuseDraft = makeDraft({
      assetId: 'disclaimer-echo-misuse-control',
      language: 'en',
      title: 'Engineering Review Notes',
      summary: 'Checks misuse slots are excluded from disclaimer echo detection.',
      scope: 'Engineering review guidance.',
      highest_question: 'How should misuse guardrails avoid false positives?',
      boundaries: ['Only applies to internal engineering reviews.'],
      judgments: [
        {
          id: 'j:mis-1',
          focus: 'How should latency budgets be checked on critical paths?',
          statement: 'Measure p99 latency under realistic production load before releasing.',
          applies_when: 'Benchmarking RPC latency budgets',
          boundaries: ['Applies to latency-sensitive APIs only.'],
          misuse: ['Do not treat this benchmark as a universal law or for reference only without profiling.'],
        },
        {
          id: 'j:mis-2',
          focus: 'How should retry backoff be configured for queue workers?',
          statement: 'Use jittered exponential backoff with an explicit retry ceiling.',
          applies_when: 'Configuring asynchronous queue retries',
          boundaries: ['Applies to idempotent queue consumers only.'],
          misuse: ['Do not treat retry defaults as a universal law or for reference only in non-idempotent flows.'],
        },
        {
          id: 'j:mis-3',
          focus: 'How should connection pools be sized for read replicas?',
          statement: 'Bound pool size to replica CPU cores and observe queue depth.',
          applies_when: 'Sizing database connection pools',
          boundaries: ['Applies to persistent worker pools only.'],
          misuse: ['Do not treat pool sizing rules as a universal law or for reference only in serverless setups.'],
        },
      ],
      relationships: [],
    });
    const misusePath = path.join(dir, 'echo-misuse.draft.json');
    fs.writeFileSync(misusePath, JSON.stringify(misuseDraft, null, 2));

    const negRun = runCli(['lint', misusePath, '--catalog-preview', '--json']);
    assert.equal(negRun.status, 0, negRun.stdout + negRun.stderr);
    const negJson = JSON.parse(negRun.stdout);
    assert.deepEqual(
      negJson.catalog_preview.defensive_disclaimer_echoes,
      [],
      `misuse prose must not false-positive defensive_disclaimer_echoes: ${JSON.stringify(negJson.catalog_preview.defensive_disclaimer_echoes)}`,
    );
    assert.equal(
      negJson.craft_advisories.some(a => a.code === 'defensive_disclaimer_echo'),
      false,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 2.5 Test 5: .kdna container with --catalog-preview fails closed (exit 2, KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM) without --allow-read, succeeds with --allow-read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-catprev-t5-'));
  try {
    const draft = makeDraft({
      assetId: 'cat-preview-container-gate',
      judgments: [
        {
          id: 'j:secret-focus',
          focus: '涉及机密代号 SECRET_FOCUS_MARKER_881 时如何处理？',
          statement: '严格保密处理机密代号 SECRET_STMT_MARKER_882。',
          applies_when: '触发 SECRET_WHEN_MARKER_883 路由条件时',
          boundaries: ['仅用于安全门禁测试。'],
        },
      ],
      relationships: [],
    });
    const draftPath = path.join(dir, 'gate.draft.json');
    const kdnaPath = path.join(dir, 'gate.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
    const created = runCli(['create', '--draft', draftPath, '--output', kdnaPath, '--allow-create']);
    assert.equal(created.status, 0, created.stdout + created.stderr);

    // Without --allow-read: MUST fail closed with exit 2 and KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM
    const blocked = runCli(['lint', kdnaPath, '--catalog-preview', '--json']);
    assert.equal(blocked.status, 2, `expected exit 2 without --allow-read, got ${blocked.status}:\n${blocked.stdout}\n${blocked.stderr}`);
    const blockedJson = JSON.parse(blocked.stdout);
    assert.equal(blockedJson.code, 'KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM');
    assert.equal(blockedJson.action_authorized, false);
    assert.doesNotMatch(blocked.stdout, /SECRET_FOCUS_MARKER_881|SECRET_STMT_MARKER_882|SECRET_WHEN_MARKER_883/);

    // With --allow-read: succeeds and returns catalog_preview
    const allowed = runCli(['lint', kdnaPath, '--catalog-preview', '--allow-read', '--json']);
    assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
    const allowedJson = JSON.parse(allowed.stdout);
    assert.equal(allowedJson.catalog_preview.preview, true);
    assert.equal(allowedJson.catalog_preview.attested, false);
    assert.equal(allowedJson.catalog_preview.entries.length, 1);
    assert.equal(allowedJson.catalog_preview.entries[0].judgment_id, 'j:secret-focus');
    assert.match(allowedJson.catalog_preview.entries[0].when, /SECRET_WHEN_MARKER_883/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 2.5 Test 6: zero-forged-credential negative — JSON output recursively contains ZERO request_id, snapshot_id, or handle_id keys', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-catprev-t6-'));
  try {
    const draft = makeDraft({ assetId: 'cat-preview-no-creds' });
    const draftPath = path.join(dir, 'nocreds.draft.json');
    const kdnaPath = path.join(dir, 'nocreds.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    const draftLint = runCli(['lint', draftPath, '--catalog-preview', '--json']);
    assert.equal(draftLint.status, 0, draftLint.stdout + draftLint.stderr);
    const draftJson = JSON.parse(draftLint.stdout);
    const forbidden = new Set(['request_id', 'snapshot_id', 'handle_id']);
    assert.deepEqual(
      collectForbiddenKeys(draftJson, forbidden),
      [],
      'draft lint --catalog-preview must never emit request_id, snapshot_id, or handle_id',
    );
    assert.equal(draftJson.catalog_preview.preview, true);
    assert.equal(draftJson.catalog_preview.attested, false);

    const createRun = runCli(['create', '--draft', draftPath, '--output', kdnaPath, '--allow-create']);
    assert.equal(createRun.status, 0, createRun.stdout + createRun.stderr);

    const kdnaLint = runCli(['lint', kdnaPath, '--catalog-preview', '--allow-read', '--json']);
    assert.equal(kdnaLint.status, 0, kdnaLint.stdout + kdnaLint.stderr);
    const kdnaJson = JSON.parse(kdnaLint.stdout);
    assert.deepEqual(
      collectForbiddenKeys(kdnaJson, forbidden),
      [],
      'container lint --catalog-preview must never emit request_id, snapshot_id, or handle_id',
    );
    assert.equal(kdnaJson.catalog_preview.preview, true);
    assert.equal(kdnaJson.catalog_preview.attested, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 2.5 Test 7: --format-only --catalog-preview keeps CRAFT_CHECKED skipped while emitting catalog_preview; --format human renders header, Budget:, and ⚠ dropped:', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-catprev-t7-'));
  try {
    // Include a blocking craft error (missing question mark on focus) AND a truncated applies_when
    const draft = makeDraft({
      assetId: 'cat-preview-format-only-and-human',
      language: 'en',
      title: 'Format Only & Human Render Test',
      summary: 'Checks format-only compatibility and human catalog preview rendering.',
      scope: 'Communication guidance.',
      highest_question: 'When should irreversible requests be paused?',
      boundaries: ['Only for automated test verification.'],
      judgments: [
        {
          id: 'j:bad-focus-trunc',
          focus: 'Declarative focus without question mark',
          statement: 'Pause before drafting irreversible personal letters.',
          applies_when: 'Asking why firsthand before jumping to conclusions when someone asks to draft a resignation or divorce letter',
          boundaries: ['Applies to irreversible legal or personal statements.'],
        },
      ],
      relationships: [],
    });
    const draftPath = path.join(dir, 'fmt-human.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    // --format-only --catalog-preview --json exits 0, skips CRAFT_CHECKED, and still emits catalog_preview
    const fmtRun = runCli(['lint', draftPath, '--format-only', '--catalog-preview', '--json']);
    assert.equal(fmtRun.status, 0, fmtRun.stdout + fmtRun.stderr);
    const fmtJson = JSON.parse(fmtRun.stdout);
    assert.equal(fmtJson.tiers.FORMAT_VALID, true);
    assert.equal(fmtJson.tiers.CRAFT_CHECKED, 'skipped');
    assert.equal(fmtJson.tiers.HUMAN_APPROVED, 'not_evaluated');
    assert.ok(fmtJson.catalog_preview, 'catalog_preview must still be emitted under --format-only');
    assert.equal(fmtJson.catalog_preview.entries.length, 1);
    assert.equal(fmtJson.catalog_preview.entries[0].truncated, true);
    assert.ok(fmtJson.catalog_preview.entries[0].dropped_terms.includes('resignation'));

    // --format human renders Catalog Preview (offline, unattested), Budget:, and ⚠ dropped:
    const humanRun = runCli(['lint', draftPath, '--format-only', '--catalog-preview', '--format', 'human', '--no-wrap']);
    assert.equal(humanRun.status, 0, humanRun.stdout + humanRun.stderr);
    assert.match(humanRun.stdout, /Catalog Preview \(offline, unattested\)/);
    assert.match(humanRun.stdout, /Budget:/);
    assert.match(humanRun.stdout, /⚠ dropped:/);
    assert.match(humanRun.stdout, /resignation/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
