'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const CLI = path.resolve(__dirname, '..', 'src', 'cli.js');
const { protectAsset, unprotectAsset } = require('../src/protect.js');

function runCli(args, { input = undefined } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

function makeCraftCleanJudgment(id, overrides = {}) {
  return {
    id,
    focus: `How should ${id} govern runtime decisions?`,
    statement: `Apply deterministic rules for ${id} before shipping changes.`,
    applies_when: `Evaluating ${id} in production workflow.`,
    reasons: [`Concrete evidence for ${id} prevents silent drift.`],
    boundaries: [`Never waive safety checks for ${id}.`],
    method: { term: 'observation', summary: `Observed failure pattern motivating ${id}.` },
    ...overrides,
  };
}

function makeBaseDraft(overrides = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: 'wave2-lint-demo',
      asset_uid: 'uid:wave2-lint-demo',
      version: '1.0.0',
      language: 'en',
      title: 'Engineering Architecture Rules',
      summary: 'Technical engineering rules for deployment verification.',
      license: { identifier: 'Apache-2.0' },
      ...(overrides.asset ?? {}),
    },
    highest_question: overrides.highest_question ?? 'How should engineering systems verify safety invariants?',
    scope: overrides.scope ?? 'Applies to software engineering release pipelines.',
    boundaries: overrides.boundaries ?? ['Never skip automated digest verification.'],
    misuse: overrides.misuse ?? ['Do not bypass deterministic gates in CI.'],
    actors: overrides.actors ?? [{ id: 'author', name: 'Test Author' }],
    judgments: overrides.judgments ?? [
      makeCraftCleanJudgment('j:one'),
      makeCraftCleanJudgment('j:two'),
    ],
    relationships: overrides.relationships ?? [
      { kind: 'qualify', from: 'j:two', to: 'j:one', statement: 'j:two qualifies j:one.' },
    ],
    ...(overrides.shared_declarations ? { shared_declarations: overrides.shared_declarations } : {}),
  };
}

function packDraft(dir, name, draft) {
  const draftPath = path.join(dir, `${name}.draft.json`);
  const assetPath = path.join(dir, `${name}.kdna`);
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  const res = runCli(['create', '--draft', draftPath, '--output', assetPath]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return { draftPath, assetPath };
}

test('C4 closure byte calibration, 1-hop hub fanout, 2-3 ID joint blast radius, top_amplifying_edges, and fix_hint', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c4-closure-'));
  try {
    const judgments = [
      makeCraftCleanJudgment('j:hub', {
        statement: 'Central architecture hub coordinating downstream rollout safety constraints across services.',
        reasons: ['Prevents uncoordinated service flips.', 'Preserves deterministic observability.'],
      }),
      makeCraftCleanJudgment('j:spoke-1'),
      makeCraftCleanJudgment('j:spoke-2'),
      makeCraftCleanJudgment('j:spoke-3'),
      makeCraftCleanJudgment('j:spoke-4'),
      makeCraftCleanJudgment('j:chain-a'),
      makeCraftCleanJudgment('j:chain-b'),
      makeCraftCleanJudgment('j:brake'),
    ];
    const relationships = [
      { kind: 'qualify', from: 'j:spoke-1', to: 'j:hub', statement: 'spoke-1 qualifies hub.' },
      { kind: 'qualify', from: 'j:spoke-2', to: 'j:hub', statement: 'spoke-2 qualifies hub.' },
      { kind: 'support', from: 'j:spoke-3', to: 'j:hub', statement: 'spoke-3 supports hub.' },
      { kind: 'support', from: 'j:spoke-4', to: 'j:hub', statement: 'spoke-4 supports hub.' },
      { kind: 'qualify', from: 'j:chain-b', to: 'j:chain-a', statement: 'chain-b qualifies chain-a.' },
      { kind: 'qualify', from: 'j:hub', to: 'j:chain-b', statement: 'hub qualifies chain-b.' },
      { kind: 'conflict', from: 'j:brake', to: 'j:hub', statement: 'brake conflicts with hub.' },
    ];
    const { assetPath } = packDraft(dir, 'hub', makeBaseDraft({ judgments, relationships }));

    const lintRes = runCli(['lint', assetPath, '--closure', '--allow-read']);
    assert.equal(lintRes.status, 0, lintRes.stdout + lintRes.stderr);
    const report = JSON.parse(lintRes.stdout);
    const closure = report.closure;

    // 1. Calibration against real exact_selection --compact bytes
    const readHub = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:hub', '--compact', '--allow-read']);
    assert.equal(readHub.status, 0, readHub.stderr);
    const actualHubBytes = Buffer.byteLength(readHub.stdout.trim(), 'utf8');
    const hubRow = closure.per_judgment.find(r => r.judgment_id === 'j:hub');
    assert.ok(hubRow, 'missing j:hub closure row');
    const ratio = hubRow.estimated_floor_bytes / actualHubBytes;
    assert.ok(ratio >= 0.7 && ratio <= 1.35, `expected calibrated ratio in [0.70, 1.35], got ${ratio.toFixed(3)} (est=${hubRow.estimated_floor_bytes}, actual=${actualHubBytes})`);

    // 2. 1-hop star-hub fanout warning detected on j:hub
    const hubWarn = closure.cascade_warnings.find(w => w.code === 'KDNA_LINT_CLOSURE_HUB_FANOUT' && w.judgment_id === 'j:hub');
    assert.ok(hubWarn, `expected KDNA_LINT_CLOSURE_HUB_FANOUT on j:hub, got ${JSON.stringify(closure.cascade_warnings)}`);

    // 3. 2-3 ID joint blast radius & joint_warnings
    assert.ok(closure.joint_blast_radius?.two_id, 'expected two_id joint blast radius');
    assert.ok(closure.joint_blast_radius?.three_id, 'expected three_id joint blast radius');
    assert.ok(closure.joint_blast_radius.two_id.closure_judgment_count >= 6);
    assert.ok(Array.isArray(closure.joint_warnings) && closure.joint_warnings.length > 0);
    assert.equal(closure.joint_warnings[0].code, 'KDNA_LINT_JOINT_CLOSURE_BLAST_RADIUS');

    // 4. Deterministic top_amplifying_edges (<= 3, exact fields) & fix_hint (never advises deleting conflict brakes)
    assert.ok(Array.isArray(closure.top_amplifying_edges) && closure.top_amplifying_edges.length >= 1 && closure.top_amplifying_edges.length <= 3);
    for (const edge of closure.top_amplifying_edges) {
      assert.equal(typeof edge.relationship_id, 'string');
      assert.equal(typeof edge.kind, 'string');
      assert.equal(typeof edge.from, 'string');
      assert.equal(typeof edge.to, 'string');
      assert.equal(typeof edge.added_judgments, 'number');
      assert.equal(typeof edge.added_bytes, 'number');
    }
    assert.equal(typeof closure.fix_hint, 'string');
    assert.match(closure.fix_hint, /complement/);
    assert.match(closure.fix_hint, /Never delete genuine "conflict" brakes/i);

    // 5. isolated_multi_judgment fix_hint (requires >= 6 judgments & 0 relationships)
    const isoDraft = makeBaseDraft({
      asset: { id: 'iso-multi', asset_uid: 'uid:iso-multi' },
      judgments: [
        makeCraftCleanJudgment('j:iso-1'),
        makeCraftCleanJudgment('j:iso-2'),
        makeCraftCleanJudgment('j:iso-3'),
        makeCraftCleanJudgment('j:iso-4'),
        makeCraftCleanJudgment('j:iso-5'),
        makeCraftCleanJudgment('j:iso-6'),
      ],
      relationships: [],
    });
    const { assetPath: isoPath } = packDraft(dir, 'iso', isoDraft);
    const isoLint = runCli(['lint', isoPath, '--closure', '--allow-read']);
    assert.equal(isoLint.status, 0);
    const isoReport = JSON.parse(isoLint.stdout);
    assert.match(isoReport.closure.fix_hint, /relationships\[\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1 Tier B dual-metric multi-language catalog budget advisory and defensive disclaimer echo (excluding misuse)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-f1-'));
  try {
    // 1. Chinese asset with > 8 KiB raw UTF-8 catalog bytes (~9.1 KiB) but normal weighted_units (< 1800) must NOT warn!
    const zhNormalJudgments = [];
    for (let i = 1; i <= 48; i++) {
      zhNormalJudgments.push({
        id: `judgment:architecture-release-scenario-${String(i).padStart(2, '0')}`,
        focus: `面对发布场景${i}时应如何界定核心边界？`,
        statement: `在场景${i}下优先保留清晰的可验证证据链与职责分工。`,
        applies_when: `评审模块${i}上线前置条件时。`,
        reasons: [`模块${i}历史演进证明明确边界可降低返工。`],
        boundaries: [`不可跳过模块${i}的核心校验环节。`],
        method: { term: 'observation', summary: `来自模块${i}实际复盘。` },
      });
    }
    const zhNormal = makeBaseDraft({
      asset: { id: 'zh-normal-cat', asset_uid: 'uid:zh-normal-cat', language: 'zh-CN', title: '工程判断集', summary: '软件工程架构准则。' },
      highest_question: '如何建立清晰的工程发布边界？',
      scope: '适用于软件工程与自动化交付流程。',
      judgments: zhNormalJudgments,
      relationships: [{ kind: 'complement', from: 'judgment:architecture-release-scenario-01', to: 'judgment:architecture-release-scenario-02', statement: '互补。' }],
    });
    const zhNormalPath = path.join(dir, 'zh-normal.draft.json');
    fs.writeFileSync(zhNormalPath, JSON.stringify(zhNormal, null, 2));
    const zhNormalLint = runCli(['lint', zhNormalPath]);
    assert.equal(zhNormalLint.status, 0, zhNormalLint.stdout + zhNormalLint.stderr);
    const zhNormalJson = JSON.parse(zhNormalLint.stdout);
    assert.equal(zhNormalJson.catalog_budget.language_profile, 'zh');
    assert.ok(zhNormalJson.catalog_budget.utf8_bytes > 8192, `expected ZH > 8 KiB, got ${zhNormalJson.catalog_budget.utf8_bytes}`);
    assert.equal(zhNormalJson.catalog_budget.exceeds, false);
    assert.equal(zhNormalJson.craft_advisories.some(a => a.code === 'catalog_compact_budget_heavy'), false);

    // 2. Heavy EN catalog (> 8 KiB AND > 900 weighted units) DOES emit Tier B advisory while keeping exit 0!
    const enHeavyJudgments = [];
    for (let i = 1; i <= 45; i++) {
      enHeavyJudgments.push(makeCraftCleanJudgment(`j:en-h-${i}`, {
        focus: `When evaluating distributed subsystem release gate number ${i} across staging clusters with strict rollback telemetry what criteria apply?`,
        applies_when: `During pre-release audit stage ${i} when validating artifact checksums, schema migrations, and traffic ramp ceilings across regions.`,
      }));
    }
    const enHeavyPath = path.join(dir, 'en-heavy.draft.json');
    fs.writeFileSync(enHeavyPath, JSON.stringify(makeBaseDraft({
      asset: { id: 'en-heavy-cat', asset_uid: 'uid:en-heavy-cat' },
      judgments: enHeavyJudgments,
      relationships: [{ kind: 'complement', from: 'j:en-h-1', to: 'j:en-h-2', statement: 'complements.' }],
    }), null, 2));
    const enHeavyLint = runCli(['lint', enHeavyPath]);
    assert.equal(enHeavyLint.status, 0, enHeavyLint.stdout + enHeavyLint.stderr);
    const enHeavyJson = JSON.parse(enHeavyLint.stdout);
    assert.equal(enHeavyJson.catalog_budget.exceeds, true);
    assert.ok(enHeavyJson.craft_advisories.some(a => a.code === 'catalog_compact_budget_heavy'));

    // 3. Cross-entry defensive disclaimer echo >= 3 times across positive prose/boundaries triggers advisory,
    //    while repeating the SAME disclaimer ONLY in misuse guardrails does NOT trigger!
    const repeatedDisclaimer = 'This guidance is for reference only and does not replace professional advice.';
    const echoInPositive = makeBaseDraft({
      asset: { id: 'echo-pos', asset_uid: 'uid:echo-pos' },
      judgments: [
        makeCraftCleanJudgment('j:e1', { boundaries: [repeatedDisclaimer] }),
        makeCraftCleanJudgment('j:e2', { boundaries: [repeatedDisclaimer] }),
        makeCraftCleanJudgment('j:e3', { boundaries: [repeatedDisclaimer] }),
      ],
      relationships: [{ kind: 'complement', from: 'j:e1', to: 'j:e2', statement: 'complements.' }],
    });
    const echoPosPath = path.join(dir, 'echo-pos.draft.json');
    fs.writeFileSync(echoPosPath, JSON.stringify(echoInPositive, null, 2));
    const echoPosLint = runCli(['lint', echoPosPath]);
    assert.equal(echoPosLint.status, 0);
    const echoPosJson = JSON.parse(echoPosLint.stdout);
    assert.ok(echoPosJson.craft_advisories.some(a => a.code === 'defensive_disclaimer_echo'));

    const echoInMisuseOnly = makeBaseDraft({
      asset: { id: 'echo-misuse', asset_uid: 'uid:echo-misuse' },
      misuse: [repeatedDisclaimer],
      judgments: [
        makeCraftCleanJudgment('j:m1', { misuse: [repeatedDisclaimer] }),
        makeCraftCleanJudgment('j:m2', { misuse: [repeatedDisclaimer] }),
        makeCraftCleanJudgment('j:m3', { misuse: [repeatedDisclaimer] }),
      ],
      relationships: [{ kind: 'complement', from: 'j:m1', to: 'j:m2', statement: 'complements.' }],
    });
    const echoMisusePath = path.join(dir, 'echo-misuse.draft.json');
    fs.writeFileSync(echoMisusePath, JSON.stringify(echoInMisuseOnly, null, 2));
    const echoMisuseLint = runCli(['lint', echoMisusePath]);
    assert.equal(echoMisuseLint.status, 0);
    const echoMisuseJson = JSON.parse(echoMisuseLint.stdout);
    assert.equal(echoMisuseJson.craft_advisories.some(a => a.code === 'defensive_disclaimer_echo'), false, 'misuse guardrail slots must be strictly excluded from defensive_disclaimer_echo');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C5 --trace-check negation/quote/contrastive positive controls vs genuine contradiction negative control', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c5-trace-'));
  try {
    // Positive control: quoted negated mandates and contrastive discussion must exit 0 CLEAN
    const cleanTraceDraft = makeBaseDraft({
      asset: { id: 'trace-clean', asset_uid: 'uid:trace-clean', language: 'en' },
      judgments: [
        makeCraftCleanJudgment('j:neg-meta', {
          statement: 'Never require a "must be grand and novel" threshold before capturing an honest judgment; compare encrypted archives against plaintext inspection carefully.',
          example: {
            summary: 'Simple recurring judgment accepted cleanly',
            context: 'Author wrote a modest everyday decision without grand theory.',
            input: 'Everyday workflow heuristic without novelty claim',
            application: 'Accepted directly without setting a mandatory novelty barrier; kept outer metadata plaintext while encrypting payload bytes.',
            result: 'Captured cleanly and verified without imposing unnecessary gates.',
          },
        }),
        makeCraftCleanJudgment('j:zh-neg', {
          focus: '为什么绝不设“必须宏大新奇”的门槛？',
          statement: '绝不设“必须宏大新奇”的门槛，允许作者从日常真实判断起步。',
          applies_when: '评审首次创作的判断条目时。',
          example: {
            summary: '日常真实判断直接收录',
            context: '作者记录了一条朴素的日常筛选习惯。',
            input: '一条非宏大的日常工作习惯',
            application: '不要求宏大理论，直接保留原始判断结构',
            result: '允许真实朴素的判断顺利入库，无需附加门槛',
          },
        }),
      ],
      relationships: [{ kind: 'complement', from: 'j:neg-meta', to: 'j:zh-neg', statement: 'complements.' }],
    });
    const { assetPath: cleanPath } = packDraft(dir, 'trace-clean', cleanTraceDraft);
    const cleanRes = runCli(['lint', cleanPath, '--trace-check', '--allow-read']);
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    const cleanJson = JSON.parse(cleanRes.stdout);
    assert.equal(cleanJson.trace_check.error_count, 0);

    // Negative control: genuine prose-vs-exemplar contradiction MUST fail RED (exit 1)!
    const badTraceDraft = makeBaseDraft({
      asset: { id: 'trace-bad', asset_uid: 'uid:trace-bad' },
      judgments: [
        makeCraftCleanJudgment('j:contradict', {
          statement: 'Always encrypt all session credentials at rest before writing them to disk.',
          example: {
            summary: 'Contradicting example',
            context: 'Service persisted credentials during login.',
            input: 'Session token payload',
            application: 'Wrote token file directly to disk',
            result: 'Stored credentials in plaintext on disk without encryption.',
          },
        }),
      ],
      relationships: [],
    });
    const { assetPath: badPath } = packDraft(dir, 'trace-bad', badTraceDraft);
    const badRes = runCli(['lint', badPath, '--trace-check', '--allow-read']);
    assert.equal(badRes.status, 1, 'genuine contradiction must fail exit 1');
    const badJson = JSON.parse(badRes.stdout);
    assert.ok(badJson.trace_check.error_count > 0);
    assert.ok(badJson.trace_check.errors.some(e => e.code === 'KDNA_LINT_EXEMPLAR_PROSE_CONTRADICTION'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C5 register_purity .kdna vs draft parity (soft domain flags 严禁/核实/用户/user; tech domain clean)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c5-reg-'));
  try {
    // 1. Soft ZH domain containing 严禁 / 核实 / 用户
    const softZh = {
      format: 'kdna.draft/1',
      asset: {
        id: 'soft-taste-zh',
        asset_uid: 'uid:soft-taste-zh',
        version: '1.0.0',
        language: 'zh-CN',
        title: '日常写作审美笔记',
        summary: '记录个人散文写作与生活表达的温和审美偏好。',
        license: { identifier: 'Apache-2.0' },
      },
      highest_question: '如何写出真诚不端着的生活随笔？',
      scope: '适用于个人生活随笔与日常表达。',
      boundaries: ['保持自然真诚的叙述口吻。'],
      misuse: ['不要套用僵硬公文腔。'],
      actors: [{ id: 'author', name: '写作者' }],
      worldview: ['面对每一位用户都应先核实背景。'],
      judgments: [
        {
          id: 'j:zh-tone',
          focus: '写生活随笔时该如何控制语气？',
          statement: '写作时严禁使用夸张煽情的词汇。',
          applies_when: '打磨个人日常随笔初稿时。',
          reasons: ['克制表达更容易打动读者。'],
          boundaries: ['不堆砌空洞形容词。'],
          method: { term: 'experience', summary: '多年随笔写作复盘所得。' },
        },
      ],
    };
    const { draftPath: zhDraftPath, assetPath: zhKdnaPath } = packDraft(dir, 'soft-zh', softZh);
    const zhDraftLint = JSON.parse(runCli(['lint', zhDraftPath]).stdout);
    const zhKdnaLint = JSON.parse(runCli(['lint', zhKdnaPath, '--allow-read']).stdout);
    const zhDraftReg = (zhDraftLint.craft_check?.warnings ?? []).filter(w => w.code === 'KDNA_CRAFT_REGISTER_PURITY');
    const zhKdnaReg = (zhKdnaLint.craft_check?.warnings ?? []).filter(w => w.code === 'KDNA_CRAFT_REGISTER_PURITY');
    assert.ok(zhDraftReg.length > 0, 'soft ZH draft must trigger KDNA_CRAFT_REGISTER_PURITY');
    assert.ok(zhKdnaReg.length > 0, 'soft ZH .kdna must also trigger KDNA_CRAFT_REGISTER_PURITY (parity with draft)');

    // 2. Soft EN domain containing "user"
    const softEn = {
      format: 'kdna.draft/1',
      asset: {
        id: 'soft-taste-en',
        asset_uid: 'uid:soft-taste-en',
        version: '1.0.0',
        language: 'en',
        title: 'Everyday Cooking Taste Notes',
        summary: 'Personal home cooking reflections and flavor balance preferences.',
        license: { identifier: 'Apache-2.0' },
      },
      highest_question: 'How should home cooks balance acidity and aroma in weeknight meals?',
      scope: 'Applies to everyday personal home cooking and plating.',
      boundaries: ['Cook for the people at the table rather than restaurant spectacle.'],
      misuse: ['Do not treat recipes as rigid lab formulas.'],
      actors: [{ id: 'author', name: 'Cook' }],
      judgments: [
        {
          id: 'j:en-taste',
          focus: 'When should citrus brighten a braised dish?',
          statement: 'Add bright lemon zest right before serving the user at the dinner table.',
          applies_when: 'Finishing a rich weeknight braise.',
          reasons: ['Fresh aroma lifts heavy savory sauces.'],
          boundaries: ['Avoid adding citrus too early in long simmers.'],
          method: { term: 'experience', summary: 'Repeated kitchen trials over years.' },
        },
      ],
    };
    const { draftPath: enDraftPath, assetPath: enKdnaPath } = packDraft(dir, 'soft-en', softEn);
    const enDraftLint = JSON.parse(runCli(['lint', enDraftPath]).stdout);
    const enKdnaLint = JSON.parse(runCli(['lint', enKdnaPath, '--allow-read']).stdout);
    assert.ok((enDraftLint.craft_check?.warnings ?? []).some(w => w.code === 'KDNA_CRAFT_REGISTER_PURITY'));
    assert.ok((enKdnaLint.craft_check?.warnings ?? []).some(w => w.code === 'KDNA_CRAFT_REGISTER_PURITY'));

    // 3. Tech/security domain containing "user" / "严禁" must NOT false-positive!
    const techDraft = makeBaseDraft({
      asset: { id: 'tech-sec', asset_uid: 'uid:tech-sec', title: 'Security & API Auth Policy', summary: 'Engineering security controls for user sessions.' },
      judgments: [
        makeCraftCleanJudgment('j:auth', {
          statement: 'Verify every user token before granting API access; 严禁跳过校验。',
        }),
      ],
      relationships: [],
    });
    const { assetPath: techPath } = packDraft(dir, 'tech', techDraft);
    const techLint = JSON.parse(runCli(['lint', techPath, '--allow-read']).stdout);
    assert.equal((techLint.craft_check?.warnings ?? []).some(w => w.code === 'KDNA_CRAFT_REGISTER_PURITY'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C5 allowRead=false redaction in --trace-check and --closure prevents ID and prose leaks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c5-redact-'));
  try {
    const draft = makeBaseDraft({
      asset: { id: 'secret-redact-asset', asset_uid: 'uid:secret-redact-asset' },
      judgments: [
        makeCraftCleanJudgment('j:secret-alpha-991', {
          statement: 'Always encrypt SECRET_PROSE_TOKEN_42 before persisting any state.',
          example: {
            summary: 'SECRET_EX_SUMMARY_99',
            context: 'Testing redaction',
            input: 'SECRET_INPUT_88',
            application: 'Wrote directly',
            result: 'Stored SECRET_PROSE_TOKEN_42 in plaintext without encryption.',
          },
        }),
        makeCraftCleanJudgment('j:secret-beta-992'),
        makeCraftCleanJudgment('j:secret-gamma-993'),
        makeCraftCleanJudgment('j:secret-delta-994'),
        makeCraftCleanJudgment('j:secret-epsilon-995'),
      ],
      relationships: [
        { id: 'rel:secret-edge-777', kind: 'qualify', from: 'j:secret-beta-992', to: 'j:secret-alpha-991', statement: 'SECRET_REL_TEXT' },
        { kind: 'qualify', from: 'j:secret-gamma-993', to: 'j:secret-alpha-991', statement: 'qualifies.' },
        { kind: 'support', from: 'j:secret-delta-994', to: 'j:secret-alpha-991', statement: 'supports.' },
        { kind: 'support', from: 'j:secret-epsilon-995', to: 'j:secret-alpha-991', statement: 'supports.' },
      ],
    });
    const { assetPath } = packDraft(dir, 'redact', draft);
    const res = runCli(['lint', assetPath, '--trace-check', '--closure']);
    // Trace contradiction fails exit 1, but output MUST NOT leak any secret ID or prose!
    assert.equal(res.status, 1);
    for (const secret of [
      'j:secret-alpha-991',
      'j:secret-beta-992',
      'j:secret-gamma-993',
      'rel:secret-edge-777',
      'SECRET_PROSE_TOKEN_42',
      'SECRET_EX_SUMMARY_99',
      'SECRET_REL_TEXT',
    ]) {
      assert.equal(res.stdout.includes(secret), false, `allowRead=false leaked "${secret}" in lint stdout`);
    }
    const report = JSON.parse(res.stdout);
    assert.equal(report.read_disclosed, false);
    assert.equal(report.craft_clean_claim_allowed, false);
    assert.equal(report.craft_claim_refusal_code, 'KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM');
    assert.ok(report.closure.top_amplifying_edges.every(e => e.redacted === true));
    assert.match(report.closure.fix_hint, /--allow-read/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C5 hub-manifest fails closed on craft errors, explain registry + tokenizer, KF-5 crisp codes, and Wave 1 P2 protect.js', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c5-gates-'));
  try {
    // 1. hub-manifest rejects a craft-failing .kdna (non-question focus -> KDNA_CRAFT_FOCUS_NOT_QUESTION)
    const craftFailingDraft = makeBaseDraft({
      asset: { id: 'craft-bad-hub', asset_uid: 'uid:craft-bad-hub' },
      judgments: [
        makeCraftCleanJudgment('j:bad-focus', {
          focus: 'Enforce deployment verification strictly without question mark',
        }),
      ],
      relationships: [],
    });
    const { assetPath: craftBadPath } = packDraft(dir, 'craft-bad', craftFailingDraft);
    const hubRes = runCli([
      'hub-manifest', craftBadPath,
      '--owner', 'tester', '--slug', 'craft-bad-hub',
      '--release-url', 'https://github.com/tester/craft-bad-hub/releases/download/v1.0.0/craft-bad-hub.kdna',
      '--allow-read',
    ]);
    assert.equal(hubRes.status, 1, 'hub-manifest must fail closed when evaluateCraftChecks reports errors');
    const hubJson = JSON.parse(hubRes.stdout);
    assert.equal(hubJson.code, 'KDNA_HUB_MANIFEST_LINT_FAILED');
    assert.equal(hubJson.reason, 'craft_errors_present');

    // 2. kdna explain covers new codes & fixes "KDNA" prefix tokenizer bug
    for (const code of [
      'KDNA_DRAFT_DOUBLE_SERIALIZED',
      'KDNA_LINT_FORMAT_ONLY_NOT_CRAFT_CLEAN',
      'KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM',
      'KDNA_CRAFT_NO_IMPERATIVE_QUESTION',
      'KDNA_CRAFT_REGISTER_PURITY',
      'KDNA_LINT_CLOSURE_HUB_FANOUT',
      'KDNA_LINT_JOINT_CLOSURE_BLAST_RADIUS',
      'KDNA_STRUCTURAL_PARITY_MISMATCH',
      'KDNA_REVISION_LINEAGE_MISSING',
      'KDNA_SYSTEM_SUPPORT_CONFLICT_PAIR',
    ]) {
      const ex = runCli(['explain', code]);
      assert.equal(ex.status, 0, `kdna explain ${code} failed: ${ex.stdout}`);
      const exJson = JSON.parse(ex.stdout);
      assert.equal(exJson.code, code);
      assert.equal(typeof exJson.summary, 'string');
      assert.equal(typeof exJson.next, 'string');
    }

    const unknownLint = runCli(['explain', 'KDNA_LINT_FOOBAR']);
    assert.equal(unknownLint.status, 1);
    const unkJson = JSON.parse(unknownLint.stdout);
    assert.ok(Array.isArray(unkJson.suggestions) && unkJson.suggestions.length > 0);
    assert.ok(unkJson.suggestions.every(s => s.startsWith('KDNA_LINT_')), `expected KDNA_LINT_* suggestions, got ${JSON.stringify(unkJson.suggestions)}`);

    // 3. KF-5 double-serialized JSON string returns KDNA_DRAFT_DOUBLE_SERIALIZED
    const doublePath = path.join(dir, 'double-serialized.draft.json');
    fs.writeFileSync(doublePath, JSON.stringify(JSON.stringify(makeBaseDraft())));
    for (const argv of [
      ['lint', doublePath],
      ['validate-input', doublePath],
      ['compile', doublePath],
      ['create', '--draft', doublePath, '--output', path.join(dir, 'never.kdna')],
      ['create', doublePath, '--output', path.join(dir, 'never2.kdna')],
    ]) {
      const r = runCli(argv);
      assert.equal(r.status, 1, `expected exit 1 for ${argv.join(' ')}`);
      assert.equal(JSON.parse(r.stdout).code, 'KDNA_DRAFT_DOUBLE_SERIALIZED', `expected KDNA_DRAFT_DOUBLE_SERIALIZED for ${argv.join(' ')}, got ${r.stdout}`);
    }

    // 4. KF-5 invalid craft-clean claims rejected crisply
    const { assetPath: validPath } = packDraft(dir, 'valid-kf5', makeBaseDraft());
    const fmtCraft = runCli(['lint', validPath, '--format-only', '--require-craft-clean', '--allow-read']);
    assert.equal(fmtCraft.status, 2);
    assert.equal(JSON.parse(fmtCraft.stdout).code, 'KDNA_LINT_FORMAT_ONLY_NOT_CRAFT_CLEAN');

    const fmtAdv = runCli(['lint', validPath, '--format-only', '--fail-on', 'advisory', '--allow-read']);
    assert.equal(fmtAdv.status, 2);
    assert.equal(JSON.parse(fmtAdv.stdout).code, 'KDNA_LINT_FORMAT_ONLY_NOT_CRAFT_CLEAN');

    const undisc = runCli(['lint', validPath, '--require-craft-clean']);
    assert.equal(undisc.status, 2);
    assert.equal(JSON.parse(undisc.stdout).code, 'KDNA_LINT_UNDISCLOSED_CRAFT_CLAIM');

    // 5. Wave 1 P2 regression: deflated kdna.json lying about usize returns KDNA_CONTAINER_INVALID (NOT KDNA_ALREADY_PROTECTED!)
    const fakeManifest = Buffer.from(JSON.stringify({ format: 'kdna', asset_id: 'tampered', version: '1.0.0', pad: 'x'.repeat(500) }), 'utf8');
    const deflated = zlib.deflateRawSync(fakeManifest);
    const nameBuf = Buffer.from('kdna.json', 'utf8');
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(8, 8); // deflate
    lfh.writeUInt32LE(deflated.length, 18); // csize
    lfh.writeUInt32LE(10, 22); // LIE: usize = 10 while real inflated size > 500
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cdOffset = lfh.length + deflated.length;
    const cdfh = Buffer.alloc(46 + nameBuf.length);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4);
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(0, 8);
    cdfh.writeUInt16LE(8, 10); // deflate
    cdfh.writeUInt32LE(deflated.length, 20); // csize
    cdfh.writeUInt32LE(10, 24); // LIE: usize = 10
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt32LE(0, 42); // local header offset
    nameBuf.copy(cdfh, 46);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdfh.length, 12);
    eocd.writeUInt32LE(cdOffset, 16);

    const tamperedZip = Buffer.concat([lfh, deflated, cdfh, eocd]);
    const pwBytes = Buffer.from('test-pass-1234', 'utf8');
    const protRes = await protectAsset(tamperedZip, pwBytes);
    assert.equal(protRes.status, 'failed');
    assert.equal(protRes.code, 'KDNA_CONTAINER_INVALID', `expected KDNA_CONTAINER_INVALID, got ${protRes.code}`);
    assert.notEqual(protRes.code, 'KDNA_ALREADY_PROTECTED');

    const unprotRes = await unprotectAsset(tamperedZip, pwBytes);
    assert.equal(unprotRes.status, 'failed');
    assert.equal(unprotRes.code, 'KDNA_CONTAINER_INVALID', `expected KDNA_CONTAINER_INVALID, got ${unprotRes.code}`);
    assert.notEqual(unprotRes.code, 'KDNA_NOT_PROTECTED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
