'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn, spawnSync } = require('node:child_process');
const { createNativeSectionByteReadAuthority, admitSectionBytesNode } = require('@aikdna/kdna-core/sections-bytes-node');
const { admitSectionRequest, inspectWholeSectionSnapshot } = require('@aikdna/kdna-core/sections-node');

const binding = require('../public-contract-binding.json');
const { compileDraft, validateInput } = require('../src/draft.js');
const { diffViews, renderDiffHuman } = require('../src/diff.js');
const { wrap, renderReadHuman, renderRejectionHuman, compactReadResult, buildReviewDocument, renderReviewMarkdown, ERROR_CODES } = require('../src/human.js');
const { readStoredContainer } = require('../src/source-input.js');
const { checkChangelog, checkSemverBaseMonotonicity } = require('../scripts/check-changelog.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.js');
const runCli = (args, opts = {}) => spawnSync(process.execPath, [CLI, ...args], {
  encoding: 'utf8',
  maxBuffer: 1 << 26,
  ...opts,
});

async function wholeViewOf(filePath) {
  const req = admitSectionRequest({ request_id: 'test:view', tuple: binding.tuple, budget_bytes: 100000000, mode: 'whole_asset', selection: null, handle: null });
  const adm = await admitSectionBytesNode(fs.readFileSync(filePath), req, createNativeSectionByteReadAuthority(() => true));
  assert.equal(adm.status, 'accepted', JSON.stringify(adm));
  return inspectWholeSectionSnapshot(adm.snapshot);
}

function makeRichZhDraft(overrides = {}) {
  const { asset: assetOverrides, ...restOverrides } = overrides;
  return {
    format: 'kdna.draft/1',
    asset: {
      id: 'craft-zh-suite',
      type: 'domain',
      title: '中文判断渲染与验证套件',
      summary: '用于端到端验证中文换行、边界、例外、章节与多资产读取。',
      language: 'zh-CN',
      version: '1.1.0',
      provenance_mode: 'works',
      lineage: [{ source_asset_id: 'asset:craft-zh-suite', source_version: '1.0.0', relationship: 'revised_from' }],
      history: {
        coverage: 'complete',
        statement: '记录 1.1.0 结构修订。',
        entries: [{ version: '1.1.0', summary: '补充章节导航与条件例外。' }],
      },
      ...(assetOverrides || {}),
    },
    scope: '适用于复杂中文判断资产的读取、审稿与对比测试。',
    actors: [{ id: 'author', name: '示例作者', kind: 'person' }],
    creator: 'author',
    rights_holder: { id: 'studio', name: '示例出版方', kind: 'organization' },
    highest_question: '如何在多判断资产中完整保留边界、例外与章节结构？',
    boundaries: [
      { statement: '不适用于未完成核对的临时草稿。', effect: 'exclude' },
      { statement: '紧急安全止血期间需按例外条款降级执行。', effect: 'limit' },
    ],
    exceptions: [{
      when: '核心生产系统发生 P0 级不可用故障且常规审批会扩大损失',
      statement: 'P0 事故窗口期内改用应急替代边界。',
      then: 'replace_boundary',
      replace_boundary: '允许最小范围止血并在二十四小时内补齐复盘与变更确认记录。',
    }],
    misuse: ['禁止把局部章节读取当作整份资产的完整结论。'],
    sources: [{ id: 'src:book1', name: '作者既有专著', identity: '示例作者《系统判断方法论》2025年版' }],
    sections: [
      { id: 'sec:core', number: '一', title: '核心原则篇', judgments: ['j:01', 'j:02'] },
      { id: 'sec:guard', number: '二', title: '边界制衡篇', judgments: ['j:03', 'j:04'] },
    ],
    relationships: [
      { id: 'rel:qual', kind: 'qualify', from: 'j:03', to: 'j:01', statement: '止损边界限定主原则不得无条件推进。' },
      { id: 'rel:sup', kind: 'support', from: 'j:02', to: 'j:01', statement: '前提拆解支撑主原则的可执行性。' },
      { id: 'rel:comp', kind: 'complement', from: 'j:04', to: 'j:01', statement: '补充复盘视角以防止长期漂移。' },
    ],
    judgments: [
      {
        id: 'j:01',
        focus: '复杂任务交付顺序与用户授权边界的协同原则',
        statement: '先保核心正确性。再谈局部速度与便利。最后在征得明确确认后调整既定关键交付目标，并确保全过程可核查可回溯且不越过安全与责任底线。',
        applies_when: '规划和执行多步骤交付任务时。',
        boundaries: { statement: '涉及已承诺关键结果或安全红线时不得擅自变更。', effect: 'limit' },
        exceptions: [{
          when: '继续按原计划执行将导致更严重的不可逆故障或资金损失，且必须立刻止血时',
          statement: '当原计划将造成更大不可逆损失时，暂停原步骤并改用应急替代限制。',
          then: 'replace_boundary',
          replace_boundary: '仅执行最小止血动作，完整保留回滚日志并在恢复后立即向责任人汇报“完整事实与影响”。',
        }],
        reasons: [
          { statement: '缺乏授权确认的目标篡改会直接破坏协作信任。', role: 'support' },
          { statement: '纯粹为了追求流程完美而拖延紧急止血也会带来更高代价。', role: 'qualification' },
        ],
        example: {
          summary: '紧急止血与承诺边界权衡',
          context: '团队在上线前发现支付回调幂等缺陷。',
          input: '业务方催促跳过回归直接发版。',
          application: '坚持先补幂等键，同时记录风险评估。',
          result: '避免重复扣款事故并获书面确认。',
        },
      },
      {
        id: 'j:02',
        focus: '拆解问题前置条件以支撑主判断落地',
        statement: '在执行前先列出可验证的前置条件与回滚路径。',
        applies_when: '准备高风险系统变更前。',
        boundaries: '低风险只读查询无需重型变更单。',
      },
      {
        id: 'j:03',
        focus: '止损阈值与强制复核制衡刹车',
        statement: '一旦触发预设止损阈值必须立即停手并切换人工复核。',
        applies_when: '执行自动化策略或持续投入资源时。',
        boundaries: '若立刻停手会造成更大不可逆损害，须先计算安全停点再退出。',
        misuse: ['不得把止损规则曲解为在无证据情况下随意放弃核心承诺。'],
      },
      {
        id: 'j:04',
        focus: '事后复盘记录与长期策略校准',
        statement: '每次触发例外条款后都必须补写复盘条目并回写规则库。',
        applies_when: '例外处置结束后的四十八小时内。',
        boundaries: '演练沙箱中的模拟故障不计入正式事故指标。',
      },
    ],
    timestamp: '2026-11-30T00:00:00Z',
    ...restOverrides,
  };
}

test('draft authoring: compiles min_loader_version 0.37.11, lineage/history, rights_holder, boundary effects, reason roles, ZH Input:, default checksums.json, and drift advisories', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-craft-draft-'));
  try {
    const draft = makeRichZhDraft();
    const checked = validateInput(draft);
    assert.equal(checked.status, 'valid', JSON.stringify(checked));
    // works provenance mode spares original works author from false research_provenance_mismatch
    assert.ok(!checked.advisories.some(a => a.code === 'research_provenance_mismatch'), JSON.stringify(checked.advisories));
    // lineage is present on v1.1.0 so missing_lineage_on_revision does NOT fire
    assert.ok(!checked.advisories.some(a => a.code === 'missing_lineage_on_revision'));

    const compiled = compileDraft(draft);
    assert.equal(compiled.manifest.compatibility.min_loader_version, '0.37.11');
    assert.equal(compiled.manifest.lineage.length, 1);
    assert.equal(compiled.manifest.lineage[0].source_asset_id, 'asset:craft-zh-suite');
    assert.equal(compiled.manifest.lineage[0].relationship.term, 'revised_from');
    assert.equal(compiled.manifest.history.entries.length, 1);
    assert.equal(compiled.manifest.history.entries[0].version, '1.1.0');
    assert.ok(compiled.payload.attributions.value.some(a => a.role === 'rights_holder'));
    assert.equal(compiled.payload.declarations.boundaries.value.length, 2);
    assert.equal(compiled.payload.declarations.boundaries.value[0].effect, 'exclude');
    assert.equal(compiled.payload.reasons[1].role, 'qualification');
    // ZH example uses localized `输入：` rather than English `Input: `
    assert.match(compiled.payload.examples[0].context, /\n输入：业务方催促跳过回归直接发版。/);
    assert.doesNotMatch(compiled.payload.examples[0].context, /Input:/);

    const draftPath = path.join(dir, 'rich.draft.json');
    const assetPath = path.join(dir, 'rich.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));

    // create --draft --uncompressed embeds checksums.json by default -> verified_document_2 & E [matched] with STORED min_loader_version 0.37.11
    const created = runCli(['create', '--draft', draftPath, '--output', assetPath, '--uncompressed', '--allow-create']);
    assert.equal(created.status, 0, created.stdout + created.stderr);
    const createdJson = JSON.parse(created.stdout);
    assert.equal(createdJson.status, 'saved');
    assert.equal(createdJson.checksums.status, 'generated');

    // Verify kdna.json inside container has min_loader_version 0.37.11
    const container = readStoredContainer(fs.readFileSync(assetPath));
    const manifestEntry = container.entries.find(e => e.name === 'kdna.json');
    assert.ok(manifestEntry);
    const manifestBytes = manifestEntry.local.subarray(30 + Buffer.byteLength('kdna.json'));
    const manifestInArchive = JSON.parse(manifestBytes.toString('utf8'));
    assert.equal(manifestInArchive.compatibility.min_loader_version, '0.37.11');
    assert.equal(manifestInArchive.lineage.length, 1);

    const inspected = JSON.parse(runCli(['inspect', assetPath, '--json']).stdout);
    assert.equal(inspected.verification.checksum_integrity.status, 'verified_document_2');
    assert.equal(inspected.digests.E.comparison.state, 'matched');

    // Advisories: version > 1.0.0 with empty lineage + ID count drift (`*-eight-*` with 4 judgments)
    const driftDraft = makeRichZhDraft({
      asset: { id: 'sample-eight-judgments', version: '1.1.0', lineage: [] },
    });
    const driftCheck = validateInput(driftDraft);
    assert.equal(driftCheck.status, 'valid');
    const driftCodes = new Set(driftCheck.advisories.map(a => a.code));
    assert.ok(driftCodes.has('missing_lineage_on_revision'), JSON.stringify(driftCheck.advisories));
    assert.ok(driftCodes.has('asset_id_judgment_count_drift'), JSON.stringify(driftCheck.advisories));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('human rendering & review: CJK wrap, --no-wrap, closure notes & Qualified by:, deferred examples, sections in catalog/read/review, and ZH review craft', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-craft-render-'));
  try {
    const draftPath = path.join(dir, 'zh.draft.json');
    const assetPath = path.join(dir, 'zh.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(makeRichZhDraft(), null, 2));
    assert.equal(runCli(['create', '--draft', draftPath, '--output', assetPath, '--allow-create']).status, 0);

    // 1. CJK wrapping: zero split field tags and zero orphan punctuation lines
    const wrapped = wrap(
      '这是一段包含字段标签的中文测试文本：触发条件：当且仅当关键核心系统出现重大故障需要立即采取应急措施时，替代限制：仅执行最小化止血并记录“完整审计追踪”。',
      '    ',
      60,
    );
    assert.doesNotMatch(wrapped, /触发条\n|触发\n条件|替代限\n|替代\n限制/, 'CJK field tags must never split across lines:\n' + wrapped);
    for (const line of wrapped.split('\n')) {
      assert.doesNotMatch(line, /^\s*["'”’）)\]}.,;:!?。，！？]+$/, 'No orphan punctuation line:\n' + wrapped);
    }
    const unwrapped = wrap('a '.repeat(80), '  ', 40, { noWrap: true });
    assert.equal(unwrapped.split('\n').length, 1);

    // 2. catalog --format human shows title · v1.1.0 · 4 judgments (asset_id), Highest question, sections, deferred examples
    const catRun = runCli(['read', assetPath, '--mode', 'catalog', '--allow-read', '--format', 'human']);
    assert.equal(catRun.status, 0, catRun.stdout + catRun.stderr);
    assert.match(catRun.stdout, /Asset: 中文判断渲染与验证套件 · v1\.1\.0 · 4 judgments \(asset:craft-zh-suite\)/);
    assert.match(catRun.stdout, /Highest question: 如何在多判断资产中完整保留边界、例外与章节结构？/);
    assert.match(catRun.stdout, /\[一\] 核心原则篇/);
    assert.match(catRun.stdout, /\[二\] 边界制衡篇/);
    assert.match(catRun.stdout, /Deferred examples \(1\)/);

    // 3. exact_selection --format human: dedicated indented exception lines, Qualified by:, closure reduced note, sections, deferred hint, --no-wrap
    const selRun = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read', '--format', 'human']);
    assert.equal(selRun.status, 0, selRun.stdout + selRun.stderr);
    assert.match(selRun.stdout, /Section \[一\] 核心原则篇/);
    assert.match(selRun.stdout, /^\s+触发条件：/m);
    assert.match(selRun.stdout, /^\s+替代限制：/m);
    assert.doesNotMatch(selRun.stdout, /触发条\n|替代限\n/);
    assert.match(selRun.stdout, /Qualified by: j:03/);
    assert.match(selRun.stdout, /Related judgment \(closure\) j:03/);
    // On bundled read@0.13.7, reduced closure peers j:02 & j:03 preserve Scope/Boundaries/Misuse directly!
    assert.match(selRun.stdout, /若立刻停手会造成更大不可逆损害，须先计算安全停点再退出。/);
    assert.match(selRun.stdout, /不得把止损规则曲解为在无证据情况下随意放弃核心承诺。/);
    assert.doesNotMatch(selRun.stdout, /\[Note: closure boundaries\/exceptions reduced/);
    // Backward-compat fallback: when an older reduced model-view omits boundaries/exceptions, CLI emits explicit disclosure note
    const strippedReducedHuman = renderReadHuman({
      view_contract: 'kdna.read.model-view/0.2.0',
      view: 'body',
      status: 'ready',
      fingerprint: { asset: { asset_id: 'asset:legacy', asset_version: '1.0.0' }, request_id: 'r:legacy' },
      content: {
        selected: { judgment_ids: ['j:1'] },
        closure: [
          { id: 'n1', role: 'judgment', value: { id: 'j:1', focus: 'Main', core_expression: { statement: 'Main claim.' } } },
          { id: 'n2', role: 'judgment', state: 'reduced', handle_id: 'h:legacy', value: { id: 'j:2', focus: 'Peer', core_expression: { statement: 'Peer claim.' }, markers: { boundaries: 'provided' } } },
        ],
      },
    });
    assert.match(strippedReducedHuman, /\[Note: closure boundaries\/exceptions reduced \(boundaries=provided\); use --view raw or expand\s+handle h:legacy\]/);
    // Deferred example on j:01 is surfaced with expand hint in --format human
    assert.match(selRun.stdout, /Deferred examples \(1\): example:j:01/);
    assert.match(selRun.stdout, /--session with expand mode/);

    const noWrapRun = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read', '--format', 'human', '--no-wrap']);
    assert.equal(noWrapRun.status, 0, noWrapRun.stdout);
    assert.ok(noWrapRun.stdout.split('\n').some(l => l.includes('仅执行最小止血动作，完整保留回滚日志并在恢复后立即向责任人汇报“完整事实与影响”。')));

    // 4. --compact preserves reduced state & handle_id on closure judgments and surfaces canonical deferred_summary
    const compactSel1Run = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read', '--compact']);
    assert.equal(compactSel1Run.status, 0, compactSel1Run.stdout + compactSel1Run.stderr);
    const compactSel1 = JSON.parse(compactSel1Run.stdout);
    assert.ok(compactSel1.deferred_summary, 'compact read should surface deferred_summary when examples exist');
    assert.equal(compactSel1.deferred_summary.total, 1);
    assert.equal(compactSel1.deferred_summary.counts_by_kind.example, 1);
    assert.equal(compactSel1.deferred_summary.items[0].id, 'example:j:01');
    assert.equal(compactSel1.deferred_summary.items[0].kind, 'example');
    assert.equal(typeof compactSel1.deferred_summary.items[0].handle_id, 'string');
    const closurePeer = compactSel1.related_judgments?.find(j => j.id === 'j:03');
    assert.ok(closurePeer, 'j:03 must be in related_judgments');
    assert.equal(closurePeer.state, 'reduced');
    assert.equal(typeof closurePeer.handle_id, 'string');

    // Forward-compat check: read@0.13.7 deferred_summary, catalog_overview, & preserved closure boundaries render cleanly
    const futureBody = {
      view_contract: 'kdna.read.model-view/0.2.0',
      view: 'body',
      status: 'ready',
      fingerprint: { asset: { asset_id: 'asset:future', asset_version: '1.0.0', display_name: 'Future Asset' }, request_id: 'r:1' },
      content: {
        selected: { judgment_ids: ['j:a'] },
        closure: [
          { id: 'n1', role: 'judgment', value: { id: 'j:a', focus: 'Main', core_expression: { statement: 'Do A.' } } },
          {
            id: 'n2', role: 'judgment', state: 'reduced', handle_id: 'h:2',
            value: {
              id: 'j:b', focus: 'Brake', core_expression: { statement: 'Stop when X.' },
              scope: { statement: 'Always check X.' },
              boundaries: { state: 'provided', value: [{ id: 'b:2', effect: 'limit', statement: 'Never cross red line X.' }] },
              misuse: { state: 'provided', value: [{ id: 'm:2', statement: 'Do not bypass X.' }] },
            },
          },
        ],
        relationships: [{ id: 'r:1', kind: { term: 'qualify' }, participants: [{ role: { term: 'qualifier' }, judgment_ref: 'j:b' }, { role: { term: 'qualified' }, judgment_ref: 'j:a' }], statement: 'B brakes A.' }],
        deferred_summary: {
          total: 3,
          counts_by_kind: { example: 2, revision: 1 },
          items: [
            { id: 'example:j:a', kind: 'example', display_name: 'Case 1', owner_judgment_id: 'j:a', handle_id: 'h:ex1' },
            { id: 'rev:1', kind: 'revision', display_name: 'v1.0.0', handle_id: 'h:rev1' },
          ],
        },
      },
    };
    const futureHuman = renderReadHuman(futureBody);
    assert.match(futureHuman, /Never cross red line X\./);
    assert.match(futureHuman, /Do not bypass X\./);
    assert.match(futureHuman, /Qualified by: j:b \(Brake\)/);
    assert.match(futureHuman, /Deferred examples \(2\): example:j:a \(Case 1\) \[h:ex1\], \+1 more \(\+1 other deferred item\)/);
    assert.doesNotMatch(futureHuman, /closure boundaries\/exceptions reduced/);

    const futureCatalog = {
      view_contract: 'kdna.read.model-view/0.2.0',
      view: 'body',
      status: 'catalog_only',
      fingerprint: { asset: { asset_id: 'asset:future-cat', asset_version: '2.0.0' }, request_id: 'r:cat' },
      content: {
        catalog: [
          { judgment_id: 'j:a', focus: 'Main focus' },
          { judgment_id: 'j:b', focus: 'Brake focus' },
        ],
        catalog_overview: {
          title: 'Future Catalog Title',
          display_name: 'Future Catalog Display',
          version: '2.0.0',
          highest_question: 'How should future catalogs orient readers?',
          sections: [{ id: 'sec:1', number: 'I', title: 'Foundations', range: 'j:a..j:b', judgment_ids: ['j:a', 'j:b'] }],
          deferred_counts: { total: 4, examples: 3, revisions: 1 },
        },
      },
    };
    const futureCatHuman = renderReadHuman(futureCatalog);
    assert.match(futureCatHuman, /Asset: Future Catalog Display · v2\.0\.0 · 2 judgments \(asset:future-cat\)/);
    assert.match(futureCatHuman, /Highest question: How should future catalogs orient readers\?/);
    assert.match(futureCatHuman, /\[I\] Foundations \(j:a\.\.j:b\)/);
    assert.match(futureCatHuman, /Deferred examples \(3\) \(\+1 revision\)/);
    const futureCatCompact = compactReadResult(futureCatalog);
    assert.equal(futureCatCompact.asset.title, 'Future Catalog Display');
    assert.equal(futureCatCompact.highest_question, 'How should future catalogs orient readers?');
    assert.equal(futureCatCompact.sections.length, 1);
    assert.deepEqual(futureCatCompact.deferred_counts, { total: 4, examples: 3, revisions: 1 });

    // 5. kdna review renders exact reading-sections headings, ZH localized tags, indented multiline example, smart ~120-char summary
    const revOut = runCli(['review', assetPath, '--allow-read']);
    assert.equal(revOut.status, 0, revOut.stdout + revOut.stderr);
    const md = revOut.stdout;
    assert.match(md, /### 一\. 核心原则篇/);
    assert.match(md, /### 二\. 边界制衡篇/);
    assert.match(md, /- \[排除\] 不适用于未完成核对的临时草稿。/);
    assert.match(md, /  - \[支持\] 缺乏授权确认的目标篡改会直接破坏协作信任。/);
    assert.match(md, /  - \[限定\] 纯粹为了追求流程完美而拖延紧急止血也会带来更高代价。/);
    assert.doesNotMatch(md, /  - \[support\] |  - \[limit\] /);
    // Multiline example has clean nested indentation (no flush-left `Input:` or `输入：` breaking list)
    assert.match(md, /  - \*\*紧急止血与承诺边界权衡\*\* 团队在上线前发现支付回调幂等缺陷。\n    输入：业务方催促跳过回归直接发版。/);
    assert.doesNotMatch(md, /^Input:/m);
    assert.doesNotMatch(md, /^输入：/m);
    // Smart ZH table summary keeps multiple short sentences within ~120 chars instead of stopping at `先保核心正确性。`
    assert.match(md, /先保核心正确性。再谈局部速度与便利。/);

    // 6. Singular `1 judgment` grammar check
    const singleDraft = makeRichZhDraft({
      asset: { id: 'single-en', title: 'Single Judgment', summary: 'One judgment asset.', language: 'en', version: '1.0.0', lineage: [], history: { coverage: 'complete', statement: 'Init', entries: [] } },
      sections: undefined,
      relationships: [],
      judgments: [{ id: 'j:only', focus: 'One single judgment focus question', statement: 'Keep singular grammar clean.', applies_when: 'Testing singular counts.', boundaries: 'Applies to count 1.' }],
    });
    const singleDraftPath = path.join(dir, 'single.draft.json');
    const singleAssetPath = path.join(dir, 'single.kdna');
    const singleRevPath = path.join(dir, 'SINGLE_REVIEW.md');
    fs.writeFileSync(singleDraftPath, JSON.stringify(singleDraft, null, 2));
    assert.equal(runCli(['create', '--draft', singleDraftPath, '--output', singleAssetPath, '--allow-create']).status, 0);
    const singleRevSave = runCli(['review', singleAssetPath, '--allow-read', '--output', singleRevPath]);
    assert.equal(singleRevSave.status, 0, singleRevSave.stdout);
    assert.match(singleRevSave.stdout, /\(1 judgment\)/);
    assert.doesNotMatch(singleRevSave.stdout, /1 judgments/i);
    const singleMd = fs.readFileSync(singleRevPath, 'utf8');
    assert.match(singleMd, /Quick Sign-off Summary \(1 Judgment\)/);
    assert.doesNotMatch(singleMd, /1 Judgments/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI diagnostics & permissions: actionable errors, KDNA_ARGUMENT_CONFLICT, create/compile --format human, kdna doctor, kdna explain, and 0644/0600 modes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-craft-cli-'));
  try {
    const draftPath = path.join(dir, 'd.json');
    const compiledPath = path.join(dir, 'authored.json');
    const assetPath = path.join(dir, 'pub.kdna');
    const protPath = path.join(dir, 'prot.kdna');
    const unprotPath = path.join(dir, 'unprot.kdna');
    const revPath = path.join(dir, 'REVIEW.md');
    const pwFile = path.join(dir, 'pw.txt');
    fs.writeFileSync(pwFile, 'cli-passphrase-test\n');
    assert.equal(runCli(['init', '--example', '--output', draftPath]).status, 0);

    // compile --format human (stdout & --output)
    const compHuman = runCli(['compile', draftPath, '--format', 'human']);
    assert.equal(compHuman.status, 0, compHuman.stdout);
    assert.match(compHuman.stdout, /Compiled authored input:/);
    assert.match(compHuman.stdout, /min_loader_version: 0\.37\.11/);

    const compSave = runCli(['compile', draftPath, '--output', compiledPath, '--format', 'human']);
    assert.equal(compSave.status, 0, compSave.stdout);
    assert.match(compSave.stdout, /Compiled authored input saved:/);

    // create --format human
    const createHuman = runCli(['create', '--draft', draftPath, '--output', assetPath, '--allow-create', '--format', 'human']);
    assert.equal(createHuman.status, 0, createHuman.stdout + createHuman.stderr);
    assert.match(createHuman.stdout, /Asset created:/);
    assert.match(createHuman.stdout, /Checksums: generated/);

    // File permissions: public artifacts get umask-respecting 0644; protect keeps 0600
    assert.equal(runCli(['protect', assetPath, '--output', protPath, '--password-file', pwFile]).status, 0);
    assert.equal(runCli(['unprotect', protPath, '--output', unprotPath, '--password-file', pwFile]).status, 0);
    assert.equal(runCli(['review', assetPath, '--allow-read', '--output', revPath]).status, 0);
    if (process.platform !== 'win32') {
      const um = process.umask();
      process.umask(um);
      const expectedPub = 0o644 & ~um;
      assert.equal(fs.statSync(assetPath).mode & 0o777, expectedPub, 'create output must be umask-respecting 0644');
      assert.equal(fs.statSync(compiledPath).mode & 0o777, expectedPub, 'compile output must be umask-respecting 0644');
      assert.equal(fs.statSync(unprotPath).mode & 0o777, expectedPub, 'unprotect output must be umask-respecting 0644');
      assert.equal(fs.statSync(revPath).mode & 0o777, expectedPub, 'review --output must be umask-respecting 0644');
      assert.equal(fs.statSync(protPath).mode & 0o777, 0o600, 'protect output must remain 0600');
    }

    // --compact --format human -> KDNA_ARGUMENT_CONFLICT honoring --format human
    const conflictRun = runCli(['read', assetPath, '--mode', 'catalog', '--allow-read', '--compact', '--format', 'human']);
    assert.equal(conflictRun.status, 2);
    assert.match(conflictRun.stdout, /KDNA_ARGUMENT_CONFLICT/);
    assert.ok(!conflictRun.stdout.trimStart().startsWith('{'), 'must honor --format human on conflict');

    // validate --system --allow-read accepts --allow-read as a silent no-op alias (Stage 2 compat),
    // while an invalid flag like --mode still names the offending flag
    const valAlias = runCli(['validate', assetPath, '--system', '--allow-read']);
    assert.equal(valAlias.status, 0, valAlias.stdout + valAlias.stderr);
    const valBad = runCli(['validate', assetPath, '--system', '--mode', 'catalog']);
    assert.equal(valBad.status, 2);
    const valBadJson = JSON.parse(valBad.stdout);
    assert.equal(valBadJson.code, 'KDNA_ARGUMENT_INVALID');
    assert.equal(valBadJson.diagnostic.flag, '--mode');
    assert.match(valBadJson.diagnostic.hint, /validate/);

    // empty --judgment-id "" with --format human names offending flag/value and renders human text
    const emptyJid = runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', '', '--allow-read', '--format', 'human']);
    assert.equal(emptyJid.status, 2);
    assert.match(emptyJid.stdout, /KDNA_ARGUMENT_INVALID/);
    assert.match(emptyJid.stdout, /--judgment-id/);
    assert.ok(!emptyJid.stdout.trimStart().startsWith('{'));

    // ERROR_CODES covers Core admission/version/schema codes
    for (const coreCode of ['LOADER_VERSION_UNSUPPORTED', 'COMPATIBILITY_LOADER_VERSION_UNSUPPORTED', 'READ_CORE_INVALID', 'SECTION_TYPED_SHAPE']) {
      assert.ok(ERROR_CODES[coreCode], `ERROR_CODES must document ${coreCode}`);
    }

    // kdna doctor (JSON & human, plus skill drift detection via KDNA_SKILLS_DIR)
    const fakeSkills = path.join(dir, 'skills');
    fs.mkdirSync(path.join(fakeSkills, 'kdna-loader', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(fakeSkills, 'kdna-loader', 'scripts', 'verify-cli-installation.mjs'), '// legacy');
    const docJsonRun = runCli(['doctor'], { env: { ...process.env, KDNA_SKILLS_DIR: fakeSkills } });
    assert.equal(docJsonRun.status, 0, docJsonRun.stdout);
    const doc = JSON.parse(docJsonRun.stdout);
    assert.equal(doc.status, 'ok');
    assert.equal(doc.packages.core.ok, true);
    assert.equal(doc.packages.read.ok, true);
    assert.equal(doc.contract.model_view_ok, true);
    assert.equal(doc.skills.status, 'drift_detected');
    const docHumanRun = runCli(['doctor', '--format', 'human'], { env: { ...process.env, KDNA_SKILLS_DIR: fakeSkills } });
    assert.equal(docHumanRun.status, 0);
    assert.match(docHumanRun.stdout, /KDNA doctor: ok/);
    assert.match(docHumanRun.stdout, /@aikdna\/kdna-core:/);
    assert.match(docHumanRun.stdout, /Upgrade command:/);

    // kdna explain <code> and --list
    const expOne = runCli(['explain', 'LOADER_VERSION_UNSUPPORTED', '--format', 'human']);
    assert.equal(expOne.status, 0);
    assert.match(expOne.stdout, /Code: LOADER_VERSION_UNSUPPORTED/);
    assert.match(expOne.stdout, /min_loader_version/);
    const expList = JSON.parse(runCli(['explain', '--list']).stdout);
    assert.equal(expList.status, 'ok');
    assert.ok(expList.count >= 40);
    const expUnknown = runCli(['explain', 'READ_BUDGET_BOGUS']);
    assert.equal(expUnknown.status, 1);
    const expUnknownJson = JSON.parse(expUnknown.stdout);
    assert.equal(expUnknownJson.status, 'unknown_code');
    assert.ok(expUnknownJson.suggestions.includes('READ_BUDGET_INSUFFICIENT'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('semantic diff: separates relationships from internal_references, dedupes exception edits, completes affected_by_change, and highlights inline spans', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-craft-diff-'));
  try {
    const leftDraft = makeRichZhDraft();
    const rightDraft = makeRichZhDraft({ asset: { version: '1.2.0' } });
    // Edit 1 judgment statement, 1 judgment exception replacement boundary, and add 1 reason on j:01
    // (adding a reason creates an internal IR reference edge while authored relationships stay unchanged)
    rightDraft.judgments[0].statement = '先保核心正确性。再谈局部速度与效率。最后在征得明确确认后调整既定关键交付目标，并确保全过程可核查可回溯且不越过安全与责任底线。';
    rightDraft.judgments[0].exceptions[0].replace_boundary = '仅执行最小止血动作，完整保留回滚日志并在恢复后两小时内向责任人汇报“完整事实与影响”。';
    rightDraft.judgments[0].reasons.push('新增独立复核路径可防止单点误判放大。');

    const leftDraftPath = path.join(dir, 'left.json');
    const rightDraftPath = path.join(dir, 'right.json');
    const leftAsset = path.join(dir, 'left.kdna');
    const rightAsset = path.join(dir, 'right.kdna');
    fs.writeFileSync(leftDraftPath, JSON.stringify(leftDraft, null, 2));
    fs.writeFileSync(rightDraftPath, JSON.stringify(rightDraft, null, 2));
    assert.equal(runCli(['create', '--draft', leftDraftPath, '--output', leftAsset, '--allow-create']).status, 0);
    assert.equal(runCli(['create', '--draft', rightDraftPath, '--output', rightAsset, '--allow-create']).status, 0);

    const leftView = await wholeViewOf(leftAsset);
    const rightView = await wholeViewOf(rightAsset);
    const diff = diffViews(leftView, rightView);

    // 1. Authored relationships separated from internal_references (3 authored rels, NOT mixed with IR edges)
    assert.equal(diff.relations.unchanged_count, 3);
    assert.equal(diff.relations.added.length + diff.relations.removed.length + diff.relations.changed.length, 0);
    assert.ok(diff.internal_references, 'internal_references field must exist separately');
    assert.ok(diff.internal_references.unchanged_count > 10);
    assert.ok(diff.internal_references.added.length >= 1, 'new reason creates an internal IR reference edge');

    // 2. Exception edit is deduplicated: reported ONCE under j:01, NOT duplicated under conditions
    assert.equal(diff.conditions.changed.length, 0, 'judgment-owned exception/replacement boundary must not duplicate under conditions: ' + JSON.stringify(diff.conditions));
    assert.equal(diff.judgments.changed.length, 1);

    // 3. affected_by_change includes ALL 3 semantic neighbors of j:01 (incoming qualify j:03, incoming support j:02, complement j:04)
    const neighborIds = diff.affected_by_change.map(e => e.judgment_id).sort();
    assert.deepEqual(neighborIds, ['j:02', 'j:03', 'j:04']);

    // 4. Human diff shows inline changed-span highlights, hides internal IR reference edges by default, and reveals them under --verbose
    const human = renderDiffHuman(diff);
    assert.match(human, /Summary: .*relations: \+0 -0 ~0 =3/);
    assert.match(human, /\[-便利-\]/);
    assert.match(human, /\[\+效率\+\]/);
    assert.doesNotMatch(human, /reference\|judgment:/);
    assert.match(human, /internal IR reference edge change/);
    const verbose = renderDiffHuman(diff, { verbose: true });
    assert.match(verbose, /Internal references/);
    assert.match(verbose, /reference\|/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scale & navigation: budget alignment at 50/100/300 judgments, stateless --section, and multi-asset --assets catalog & --session', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-craft-scale-'));
  try {
    // 1. Stateless --section selection
    const secDraftPath = path.join(dir, 'sec.draft.json');
    const secAssetPath = path.join(dir, 'sec.kdna');
    fs.writeFileSync(secDraftPath, JSON.stringify(makeRichZhDraft(), null, 2));
    assert.equal(runCli(['create', '--draft', secDraftPath, '--output', secAssetPath, '--allow-create']).status, 0);

    const bySecId = runCli(['read', secAssetPath, '--allow-read', '--section', 'sec:guard', '--format', 'human']);
    assert.equal(bySecId.status, 0, bySecId.stdout + bySecId.stderr);
    assert.match(bySecId.stdout, /Selected: j:03, j:04/);
    assert.match(bySecId.stdout, /Judgment j:03/);
    assert.match(bySecId.stdout, /Judgment j:04/);

    const badSec = runCli(['read', secAssetPath, '--allow-read', '--section', 'sec:missing']);
    assert.equal(badSec.status, 1);
    const badSecJson = JSON.parse(badSec.stdout);
    assert.equal(badSecJson.code, 'KDNA_SECTION_UNKNOWN');
    assert.equal(badSecJson.available_sections.length, 2);

    // 2. Multi-asset --assets batch catalog & multi-asset --session (explicit paths only)
    const draftB = makeRichZhDraft({
      asset: { id: 'second-asset', title: '第二份测试资产', summary: '用于多资产读取测试。', language: 'zh-CN', version: '1.0.0', lineage: [], history: { coverage: 'complete', statement: '初始', entries: [] } },
      sections: undefined,
      relationships: [],
      judgments: [{ id: 'b:01', focus: '第二份资产的核心判断问题', statement: '在多资产会话中按 asset_id 精确路由。', applies_when: '同时查询多个显式列出的判断文件时。', boundaries: '禁止扫描未显式传入的目录。' }],
    });
    const draftBPath = path.join(dir, 'b.draft.json');
    const assetBPath = path.join(dir, 'b.kdna');
    fs.writeFileSync(draftBPath, JSON.stringify(draftB, null, 2));
    assert.equal(runCli(['create', '--draft', draftBPath, '--output', assetBPath, '--allow-create']).status, 0);

    const batchCat = runCli(['read', '--assets', `${secAssetPath},${assetBPath}`, '--mode', 'catalog', '--allow-read']);
    assert.equal(batchCat.status, 0, batchCat.stdout + batchCat.stderr);
    const batchJson = JSON.parse(batchCat.stdout);
    assert.equal(batchJson.multi_asset, 'kdna.read.multi-catalog/1');
    assert.equal(batchJson.asset_count, 2);
    assert.deepEqual(batchJson.assets.map(a => a.asset.asset_id), ['asset:craft-zh-suite', 'asset:second-asset']);

    const batchHuman = runCli(['read', '--assets', secAssetPath, '--assets', assetBPath, '--mode', 'catalog', '--allow-read', '--format', 'human']);
    assert.equal(batchHuman.status, 0, batchHuman.stdout);
    assert.match(batchHuman.stdout, /multi-asset catalog, 2 assets/);
    assert.match(batchHuman.stdout, /中文判断渲染与验证套件/);
    assert.match(batchHuman.stdout, /第二份测试资产/);

    // Multi-asset --session routes exact_selection by asset_id in 1 process
    const sessionInput = [
      JSON.stringify({ request_id: 's:1', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:craft-zh-suite', judgment_ids: ['j:02'] }, handle: null }),
      JSON.stringify({ request_id: 's:2', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:second-asset', judgment_ids: ['b:01'] }, handle: null }),
    ].join('\n') + '\n';
    const sessionRun = runCli(['read', '--assets', `${secAssetPath},${assetBPath}`, '--session', '--allow-read'], { input: sessionInput });
    assert.equal(sessionRun.status, 0, sessionRun.stdout + sessionRun.stderr);
    const sessionRows = sessionRun.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(sessionRows.length, 2);
    assert.equal(sessionRows[0].fingerprint.asset.asset_id, 'asset:craft-zh-suite');
    assert.equal(sessionRows[1].fingerprint.asset.asset_id, 'asset:second-asset');

    // Multi-asset --session duplicate asset_id (v1.0.0 + v1.1.0): fail closed without version, route accurately with asset_version
    const draftBv2 = makeRichZhDraft({
      asset: { id: 'second-asset', title: '第二份测试资产 v1.1', summary: '多版本路由测试。', language: 'zh-CN', version: '1.1.0', lineage: [], history: { coverage: 'complete', statement: '修订', entries: [] } },
      sections: undefined,
      relationships: [],
      judgments: [{ id: 'b:01', focus: '第二份资产 v1.1 核心判断', statement: '显式指定 asset_version 精确路由到 1.1.0。', applies_when: '同 asset_id 多版本并存时。', boundaries: '禁止静默覆盖早期版本槽位。' }],
    });
    const draftBv2Path = path.join(dir, 'b-v2.draft.json');
    const assetBv2Path = path.join(dir, 'b-v2.kdna');
    fs.writeFileSync(draftBv2Path, JSON.stringify(draftBv2, null, 2));
    assert.equal(runCli(['create', '--draft', draftBv2Path, '--output', assetBv2Path, '--allow-create']).status, 0);

    const dupSessionInput = [
      JSON.stringify({ request_id: 'dup:ambig', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:second-asset', judgment_ids: ['b:01'] }, handle: null }),
      JSON.stringify({ request_id: 'dup:v1', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:second-asset', asset_version: '1.0.0', judgment_ids: ['b:01'] }, handle: null }),
      JSON.stringify({ request_id: 'dup:v2', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', asset_version: '1.1.0', selection: { asset_id: 'asset:second-asset', judgment_ids: ['b:01'] }, handle: null }),
      JSON.stringify({ request_id: 'dup:miss', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:second-asset', asset_version: '9.9.9', judgment_ids: ['b:01'] }, handle: null }),
    ].join('\n') + '\n';
    const dupSessionRun = runCli(['read', '--assets', `${assetBPath},${assetBv2Path}`, '--session', '--allow-read'], { input: dupSessionInput });
    assert.equal(dupSessionRun.status, 1);
    const dupRows = dupSessionRun.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(dupRows.length, 4);
    assert.equal(dupRows[0].code, 'KDNA_ASSET_AMBIGUOUS');
    assert.deepEqual(dupRows[0].available_versions.sort(), ['1.0.0', '1.1.0']);
    assert.equal(dupRows[1].status, 'ready');
    assert.equal(dupRows[1].fingerprint.asset.asset_version, '1.0.0');
    assert.equal(dupRows[2].status, 'ready');
    assert.equal(dupRows[2].fingerprint.asset.asset_version, '1.1.0');
    assert.equal(dupRows[3].code, 'KDNA_ASSET_ID_UNKNOWN');
    assert.equal(dupRows[3].requested_asset_version, '9.9.9');
    assert.equal(runCli(['explain', 'KDNA_ASSET_AMBIGUOUS']).status, 0);

    // Table cell escaping in review Markdown escapes backslashes before pipes (no unescaped `|` injection)
    const pipeDoc = {
      format: 'kdna.review/1',
      asset: { id: 'asset:esc', title: 'Escape Test', version: '1.0.0', languages: ['en'] },
      actors: [],
      declarations: { boundaries: [], exceptions: [], misuse: [] },
      sections: [],
      judgments: [{ id: 'j:esc', focus: 'Path C:\\tmp\\|pipe', statement: 'Escape a\\|b cleanly.' }],
      relationships: [],
      examples: [],
      materials: [],
      sources: [],
      revisions: [],
    };
    const pipeMd = renderReviewMarkdown(pipeDoc);
    assert.match(pipeMd, /Path C:\\\\tmp\\\\\\\|pipe/);
    assert.match(pipeMd, /Escape a\\\\\\\|b cleanly\./);

    // Directory path passed to --assets is refused (zero directory scanning)
    const dirRefused = runCli(['read', '--assets', dir, '--mode', 'catalog', '--allow-read']);
    assert.equal(dirRefused.status, 1);

    // 3. Scale stress test: 50, 100, and 300 judgments read cleanly with projected human/compact output under default 1 MB budget
    for (const count of [50, 100, 300]) {
      const judgments = [];
      for (let i = 1; i <= count; i++) {
        judgments.push({
          id: `j:${String(i).padStart(3, '0')}`,
          focus: `Scale test decision question number ${i} for budget alignment`,
          statement: `Prefer structured verification rule ${i} with explicit boundaries before proceeding.`,
          applies_when: `Evaluating scenario ${i} in a large judgment library.`,
          boundaries: `Stop rule ${i} whenever explicit safety override criteria are met.`,
        });
      }
      const scaleDraft = {
        format: 'kdna.draft/1',
        asset: { id: `scale-${count}`, title: `Scale Test ${count}`, summary: `Stress asset with ${count} judgments.`, language: 'en', version: '1.0.0' },
        scope: 'Budget scaling test.',
        actors: [{ id: 'author', name: 'Scale Tester' }],
        highest_question: `Does projected reading scale cleanly to ${count} judgments?`,
        boundaries: 'Test fixture only.',
        judgments,
        timestamp: '2026-11-30T00:00:00Z',
      };
      const sdPath = path.join(dir, `scale-${count}.draft.json`);
      const saPath = path.join(dir, `scale-${count}.kdna`);
      fs.writeFileSync(sdPath, JSON.stringify(scaleDraft));
      const cRes = runCli(['create', '--draft', sdPath, '--output', saPath, '--allow-create', '--no-checksums']);
      assert.equal(cRes.status, 0, `create ${count} failed: ${cRes.stdout}`);

      // Select all judgments on 50, first 40 on 100, first 30 on 300 (raw JCS exceeds 1 MB on 50+/100/300 while projected human fits well under 1 MB!)
      const pickCount = count === 50 ? 50 : (count === 100 ? 40 : 30);
      const ids = judgments.slice(0, pickCount).map(j => j.id).join(',');
      const humanRead = runCli(['read', saPath, '--mode', 'exact_selection', '--judgment-id', ids, '--allow-read', '--format', 'human']);
      assert.equal(humanRead.status, 0, `human read ${count} failed: ${humanRead.stdout.slice(0, 400)}`);
      assert.match(humanRead.stdout, /Read: ready \[view body\]/);
      assert.ok(Buffer.byteLength(humanRead.stdout, 'utf8') < 1_000_000, `projected human output for ${count} must stay under 1 MB`);

      const compactRead = runCli(['read', saPath, '--mode', 'exact_selection', '--judgment-id', ids, '--allow-read', '--compact']);
      assert.equal(compactRead.status, 0, `compact read ${count} failed: ${compactRead.stdout.slice(0, 400)}`);
      assert.equal(JSON.parse(compactRead.stdout).judgments.length, pickCount);

      if (count === 50) {
        // Explicit tiny --budget still rejects cleanly on projected output
        const tinyBudget = runCli(['read', saPath, '--mode', 'exact_selection', '--judgment-id', ids, '--allow-read', '--format', 'human', '--budget', '500']);
        assert.equal(tinyBudget.status, 1);
        assert.match(tinyBudget.stdout, /READ_BUDGET_INSUFFICIENT/);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function rewriteStoredZipEntry(zipBytes, entryName, replacementBytes) {
  const container = readStoredContainer(zipBytes);
  assert.ok(container, 'expected valid stored ZIP container');
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of container.entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const localExtraLen = entry.local.readUInt16LE(28);
    const dataBytes = entry.name === entryName
      ? replacementBytes
      : entry.local.subarray(30 + nameBuf.length + localExtraLen);
    const crc = zlib.crc32(dataBytes) >>> 0;

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBytes.length, 18);
    lfh.writeUInt32LE(dataBytes.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBytes.length, 20);
    cdh.writeUInt32LE(dataBytes.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);

    localParts.push(lfh, dataBytes);
    centralParts.push(cdh);
    offset += lfh.length + dataBytes.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(container.entries.length, 8);
  eocd.writeUInt16LE(container.entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('bundled Core 0.38.0 + Read 0.14.0 live contracts: catalog_overview, deferred_summary, preserved closure constraints, doctor tuple, and pre-schema LOADER_VERSION_UNSUPPORTED', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-live-contracts-'));
  try {
    // 1. Doctor reports exact 0.51.0 / 0.39.3 / 0.16.0 tuple as ok
    const docRes = runCli(['doctor']);
    assert.equal(docRes.status, 0, docRes.stdout + docRes.stderr);
    const doc = JSON.parse(docRes.stdout);
    assert.equal(doc.status, 'ok');
    assert.equal(doc.packages.cli.version, '0.51.0');
    assert.equal(doc.packages.core.version, '0.39.3');
    assert.equal(doc.packages.read.version, '0.16.0');

    // Create a rich asset via real CLI
    const draftPath = path.join(dir, 'live.draft.json');
    const assetPath = path.join(dir, 'live.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(makeRichZhDraft(), null, 2));
    assert.equal(runCli(['create', '--draft', draftPath, '--output', assetPath, '--uncompressed', '--allow-create', '--no-checksums']).status, 0);

    // 2. Live L0 catalog (--view body AND --view raw) emits native content.catalog_overview from Read 0.13.8
    const catBody = JSON.parse(runCli(['read', assetPath, '--mode', 'catalog', '--allow-read']).stdout);
    assert.equal(catBody.status, 'catalog_only');
    assert.ok(catBody.content.catalog_overview, 'Read 0.13.8 body catalog must emit content.catalog_overview');
    assert.equal(catBody.content.catalog_overview.title, '中文判断渲染与验证套件');
    assert.equal(catBody.content.catalog_overview.version, '1.1.0');
    assert.equal(catBody.content.catalog_overview.highest_question, '如何在多判断资产中完整保留边界、例外与章节结构？');
    assert.equal(catBody.content.catalog_overview.sections.length, 2);
    assert.equal(catBody.content.catalog_overview.deferred_counts.examples, 1);

    const catRaw = JSON.parse(runCli(['read', assetPath, '--mode', 'catalog', '--view', 'raw', '--allow-read']).stdout);
    assert.ok(catRaw.envelope.content.catalog_overview, 'Read 0.13.8 raw catalog must also emit content.catalog_overview');
    assert.equal(catRaw.envelope.content.catalog_overview.sections.length, 2);

    // 3. Live exact_selection (--view body) emits native content.deferred_summary and preserves closure boundaries
    const selBody = JSON.parse(runCli(['read', assetPath, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read']).stdout);
    assert.equal(selBody.status, 'ready');
    assert.ok(selBody.content.deferred_summary, 'Read 0.13.8 body read must emit content.deferred_summary');
    assert.equal(selBody.content.deferred_summary.counts_by_kind.example, 1);
    assert.equal(selBody.content.deferred_summary.items[0].id, 'example:j:01');
    assert.equal(typeof selBody.content.deferred_summary.items[0].handle_id, 'string');
    const reducedJ3 = selBody.content.closure.find(n => n.role === 'judgment' && n.value?.id === 'j:03');
    assert.ok(reducedJ3 && reducedJ3.state === 'reduced', 'j:03 must remain a reduced closure peer');
    assert.ok(reducedJ3.value.scope?.statement, 'Read 0.13.8 must preserve scope on reduced closure peer');
    assert.equal(reducedJ3.value.boundaries?.state, 'provided', 'Read 0.13.8 must preserve boundaries on reduced closure peer');
    assert.equal(reducedJ3.value.misuse?.state, 'provided', 'Read 0.13.8 must preserve misuse on reduced closure peer');

    // 4. Live pre-schema min_loader_version rejection (99.0.0 + unknown future field) emits LOADER_VERSION_UNSUPPORTED / READ_UNSUPPORTED_VERSION
    const origBytes = fs.readFileSync(assetPath);
    const origContainer = readStoredContainer(origBytes);
    const mEntry = origContainer.entries.find(e => e.name === 'kdna.json');
    const mLocalExtra = mEntry.local.readUInt16LE(28);
    const manifestObj = JSON.parse(mEntry.local.subarray(30 + Buffer.byteLength('kdna.json') + mLocalExtra).toString('utf8'));
    manifestObj.compatibility = { ...(manifestObj.compatibility ?? {}), min_loader_version: '99.0.0' };
    manifestObj.future_schema_extension_field = 'must_not_trigger_schema_error_before_version_gate';
    const futureBytes = rewriteStoredZipEntry(origBytes, 'kdna.json', Buffer.from(JSON.stringify(manifestObj), 'utf8'));
    const futureAssetPath = path.join(dir, 'future-99.kdna');
    fs.writeFileSync(futureAssetPath, futureBytes);

    const valFuture = runCli(['validate', futureAssetPath]);
    assert.equal(valFuture.status, 1);
    const valFutureJson = JSON.parse(valFuture.stdout);
    const valCode = valFutureJson.code ?? valFutureJson.reason ?? valFutureJson.diagnostics?.[0]?.code;
    assert.equal(valCode, 'LOADER_VERSION_UNSUPPORTED', JSON.stringify(valFutureJson));
    assert.match(valFuture.stdout, /99\.0\.0/);
    assert.match(valFuture.stdout, /0\.39\.3/);

    const readFuture = runCli(['read', futureAssetPath, '--mode', 'catalog', '--allow-read']);
    assert.equal(readFuture.status, 1);
    const readFutureJson = JSON.parse(readFuture.stdout);
    const readCode = readFutureJson.code ?? readFutureJson.reason ?? readFutureJson.diagnostic?.code ?? readFutureJson.diagnostics?.[0]?.code;
    assert.ok(['READ_UNSUPPORTED_VERSION', 'LOADER_VERSION_UNSUPPORTED'].includes(readCode), JSON.stringify(readFutureJson));
    assert.match(readFuture.stdout, /99\.0\.0/);

    const readFutureHuman = runCli(['read', futureAssetPath, '--mode', 'catalog', '--allow-read', '--format', 'human']);
    assert.equal(readFutureHuman.status, 1);
    assert.match(readFutureHuman.stdout, /READ_UNSUPPORTED_VERSION|LOADER_VERSION_UNSUPPORTED/);
    assert.match(readFutureHuman.stdout, /kdna doctor/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('KDNA_ARGUMENT_CONFLICT renders conflict-specific Next: remediation across all 11 conflict reasons and generalizes kdna explain', () => {
  // 1. kdna explain KDNA_ARGUMENT_CONFLICT describes mutually exclusive flags generally (never hardcodes --compact)
  const expJsonRun = runCli(['explain', 'KDNA_ARGUMENT_CONFLICT']);
  assert.equal(expJsonRun.status, 0, expJsonRun.stdout + expJsonRun.stderr);
  const expJson = JSON.parse(expJsonRun.stdout);
  assert.equal(expJson.code, 'KDNA_ARGUMENT_CONFLICT');
  assert.doesNotMatch(expJson.summary, /--compact/);
  assert.doesNotMatch(expJson.next, /--compact/);
  const expHumanRun = runCli(['explain', 'KDNA_ARGUMENT_CONFLICT', '--format', 'human']);
  assert.equal(expHumanRun.status, 0, expHumanRun.stdout);
  assert.doesNotMatch(expHumanRun.stdout, /--compact/);
  assert.match(expHumanRun.stdout, /Mutually exclusive CLI flags or arguments/);

  // 2. Real CLI invocations across all 11 conflict() callers with --format human
  const cases = [
    {
      reason: 'cannot_combine_code_and_list',
      command: 'explain',
      args: ['explain', 'READ_BUDGET_INSUFFICIENT', '--list', '--format', 'human'],
      expectNext: /Pass either an error code or --list, not both\./,
      allowCompact: false,
    },
    {
      reason: 'cannot_combine_positional_file_and_assets',
      command: 'read',
      args: ['read', 'a.kdna', '--assets', 'a.kdna,b.kdna', '--allow-read', '--format', 'human'],
      expectNext: /single positional <asset\.kdna> or --assets/,
      allowCompact: false,
    },
    {
      reason: 'cannot_combine_draft_and_authored_file',
      command: 'create',
      args: ['create', 'author.json', '--draft', 'draft.json', '--output', 'out.kdna', '--allow-create', '--format', 'human'],
      expectNext: /either `--draft <draft\.json>` or a positional `<authored\.json>`/,
      allowCompact: false,
    },
    {
      reason: 'multiple_password_sources',
      command: 'protect',
      args: ['protect', 'a.kdna', '--output', 'out.kdna', '--password-env', 'A', '--password-file', 'pw.txt', '--format', 'human'],
      expectNext: /at most one passphrase source per side\./,
      allowCompact: false,
    },
    {
      reason: 'mixed_shared_and_sided_password_sources',
      command: 'diff',
      args: ['diff', 'a.kdna', 'b.kdna', '--password-env', 'A', '--left-password-env', 'B', '--format', 'human'],
      expectNext: /shared --password-\* OR side-specific --left-password-\*/,
      allowCompact: false,
    },
    {
      reason: 'metadata_conflicts_with_password',
      command: 'inspect',
      args: ['inspect', 'a.kdna', '--metadata', '--password-env', 'A', '--format', 'human'],
      expectNext: /`--metadata` reads only the unencrypted outer manifest and takes no password source\./,
      allowCompact: false,
    },
    {
      reason: 'compact_conflicts_with_human_format',
      command: 'read',
      args: ['read', 'a.kdna', '--mode', 'catalog', '--allow-read', '--compact', '--format', 'human'],
      expectNext: /Use `--compact` for lean JSON output, OR `--format human` for human-readable text/,
      allowCompact: true,
    },
    {
      reason: 'cannot_combine_section_and_judgment_id',
      command: 'read',
      args: ['read', 'a.kdna', '--section', 'sec:1', '--judgment-id', 'j:1', '--allow-read', '--format', 'human'],
      expectNext: /Select either by --section or by --judgment-id, not both\./,
      allowCompact: false,
    },
    {
      reason: 'cannot_combine_section_and_assets',
      command: 'read',
      args: ['read', '--assets', 'a.kdna,b.kdna', '--section', 'sec:1', '--allow-read', '--format', 'human'],
      expectNext: /Pass --asset-id <id> or --artifact-digest <sha256:\.\.\.> to target one asset in --assets, or use --batch-json \/ --session with --assets\./,
      allowCompact: false,
    },
    {
      reason: 'cannot_combine_expand_target_and_assets',
      command: 'read',
      args: ['read', '--assets', 'a.kdna,b.kdna', '--expand-target', 'example:ex-1', '--allow-read', '--format', 'human'],
      expectNext: /Pass --artifact-digest <sha256:\.\.\.> to target one asset in --assets, or use --session with --assets\./,
      allowCompact: false,
    },
    {
      reason: 'section_requires_exact_selection',
      command: 'read',
      args: ['read', 'a.kdna', '--mode', 'catalog', '--section', 'sec:1', '--allow-read', '--format', 'human'],
      expectNext: /Omit --mode or pass --mode exact_selection when using --section\./,
      allowCompact: false,
    },
    {
      reason: 'session_owns_stdin',
      command: 'read',
      args: ['read', 'a.kdna', '--session', '--password-prompt', '--allow-read', '--format', 'human'],
      expectNext: /Use --password-env, --password-keychain, --password-cmd, --password-file, or --password-fd with --session\./,
      allowCompact: false,
    },
  ];

  for (const tc of cases) {
    const res = runCli(tc.args);
    assert.equal(res.status, 2, `${tc.reason} must exit 2: ${res.stdout}`);
    assert.match(res.stdout, /KDNA_ARGUMENT_CONFLICT/, `${tc.reason} missing code:\n${res.stdout}`);
    assert.match(res.stdout.replace(/\s+/g, ' '), new RegExp(`Detail:.*flags:.*reason: ${tc.reason}`), `${tc.reason} Detail must include flags & reason:\n${res.stdout}`);
    assert.match(res.stdout, /^Next:\s+/m, `${tc.reason} missing Next: line:\n${res.stdout}`);
    const nextBlock = res.stdout.slice(res.stdout.indexOf('Next:'));
    assert.match(nextBlock.replace(/\s+/g, ' '), tc.expectNext, `${tc.reason} Next mismatch:\n${res.stdout}`);
    assert.doesNotMatch(res.stdout, /^\s*Hint:/m, `${tc.reason} should not duplicate Hint when Next already shows it:\n${res.stdout}`);
    if (!tc.allowCompact) {
      assert.doesNotMatch(res.stdout, /--compact/, `${tc.reason} must never mention --compact:\n${res.stdout}`);
    }

    // Unit check: renderRejectionHuman & renderReadHuman resolve accurate Next: from reason even when hint is omitted
    const hintless = {
      status: 'unavailable',
      code: 'KDNA_ARGUMENT_CONFLICT',
      diagnostic: { flags: ['--flag-a', '--flag-b'], reason: tc.reason },
      action_authorized: false,
    };
    const rejText = renderRejectionHuman(tc.command, hintless, { noWrap: true });
    assert.match(rejText, tc.expectNext, `hintless renderRejectionHuman(${tc.reason}) failed:\n${rejText}`);
    if (!tc.allowCompact) assert.doesNotMatch(rejText, /--compact/);
    if (tc.command === 'read') {
      const readText = renderReadHuman(hintless, { noWrap: true });
      assert.match(readText, tc.expectNext, `hintless renderReadHuman(${tc.reason}) failed:\n${readText}`);
      if (!tc.allowCompact) assert.doesNotMatch(readText, /--compact/);
    }
  }

  // 3. Fallback when diagnostic is absent or reason is unknown stays general and command-specific (no --compact)
  const genericRej = renderRejectionHuman('read', { status: 'unavailable', code: 'KDNA_ARGUMENT_CONFLICT' }, { noWrap: true });
  assert.match(genericRej, /Next: Remove one of the conflicting flags or arguments shown above and compare against `kdna read --help`\./);
  assert.doesNotMatch(genericRej, /--compact/);
  const genericRead = renderReadHuman({ status: 'unavailable', code: 'KDNA_ARGUMENT_CONFLICT', diagnostic: { reason: 'future_conflict_reason' } }, { noWrap: true });
  assert.match(genericRead, /Next: Remove one of the conflicting flags or arguments shown above and compare against `kdna read --help`\./);
  assert.doesNotMatch(genericRead, /--compact/);
});

test('release hygiene: changelog completeness gate passes on live repo and blocks missing tags or SemVer-base read-contract collisions', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const live = checkChangelog({ root: repoRoot });
  assert.deepEqual(live.failures, [], JSON.stringify(live.failures));
  assert.ok(live.documented.has('0.42.0'));
  assert.ok(live.documented.has('0.46.0'));
  assert.ok(live.documented.has('0.47.0'));
  assert.ok(live.documented.has('0.47.2'));
  assert.ok(live.documented.has('0.47.4'));
  assert.ok(live.documented.has('0.47.5'));
  assert.ok(live.documented.has('0.47.6'));
  assert.ok(live.documented.has('0.47.7'));
  assert.ok(live.documented.has('0.47.8'));
  assert.ok(live.documented.has('0.47.9'));
  assert.ok(live.documented.has('0.47.10'));
  assert.ok(live.documented.has('0.47.11'));
  assert.ok(live.documented.has('0.47.12'));
  assert.ok(live.documented.has('0.48.0'));
  assert.ok(live.documented.has('0.49.2'));
  assert.ok(live.documented.has('0.50.0'));
  assert.ok(live.documented.has('0.51.0'));

  // Negative control: undocumented tag fails
  const missing = checkChangelog({ root: repoRoot, tags: ['0.46.0', '0.99.0'] });
  assert.equal(missing.failures.length, 1);
  assert.match(missing.failures[0], /0\.99\.0/);

  // Negative control: SemVer-base collision across incompatible read-contract lines fails
  const collisions = checkSemverBaseMonotonicity([
    { version: '0.42.0-rc.local-agent.1', read_contract: 'kdna.read/0.6.4' },
    { version: '0.42.0', read_contract: 'kdna.read/0.7.0-candidate' },
  ]);
  assert.equal(collisions.length, 1);
  assert.match(collisions[0], /0\.42\.0/);

  // Clean monotonic release line passes
  const clean = checkSemverBaseMonotonicity([
    { version: '0.42.0-rc.1', read_contract: 'kdna.read/0.7.0-candidate' },
    { version: '0.42.0', read_contract: 'kdna.read/0.7.0-candidate' },
    { version: '0.43.0', read_contract: 'kdna.read/0.7.0-candidate' },
  ]);
  assert.deepEqual(clean, []);
});

test('ci hygiene: dependabot suppresses version and security update PRs for frozen /retired baseline', () => {
  const dependabotYml = fs.readFileSync(path.resolve(__dirname, '..', '.github', 'dependabot.yml'), 'utf8');
  const retiredBlock = dependabotYml.split(/\n(?=\s*-\s*package-ecosystem:)/u).find(block => /directory:\s*['"]?\/retired['"]?\b/u.test(block));
  assert.ok(retiredBlock, '.github/dependabot.yml must declare an explicit /retired entry');
  assert.match(retiredBlock, /package-ecosystem:\s*['"]?npm['"]?/u);
  assert.match(retiredBlock, /open-pull-requests-limit:\s*0\b/u);
  assert.match(retiredBlock, /dependency-name:\s*['"]\*['"]/u);
  assert.doesNotMatch(retiredBlock, /update-types:/u, 'wildcard ignore must cover both version and security updates');
});

test('artifact_digest disambiguates same-(asset_id, asset_version) bilingual editions in multi-asset and single-asset sessions and verifies Read 0.13.8 compact/1.2.0', async () => {
  const { spawn } = require('node:child_process');
  const { createInterface } = require('node:readline');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-artifact-digest-'));
  try {
    const zhDraft = makeRichZhDraft({
      asset: { id: 'bilingual-edition', title: '双语测试白皮书', summary: '中文版。', language: 'zh-CN', version: '2.1.0', lineage: [], history: { coverage: 'complete', statement: '中文首版', entries: [] } },
    });
    const enDraft = makeRichZhDraft({
      asset: { id: 'bilingual-edition', title: 'Bilingual Test Whitepaper', summary: 'English edition.', language: 'en', version: '2.1.0', lineage: [], history: { coverage: 'complete', statement: 'English edition', entries: [] } },
      judgments: zhDraft.judgments.map(j => ({
        ...j,
        focus: j.id === 'j:01' ? 'How does the English edition preserve boundaries?' : j.focus,
        statement: j.id === 'j:01' ? 'English edition statement with preserved limits and examples.' : j.statement,
      })),
    });
    const zhDraftPath = path.join(dir, 'zh.draft.json');
    const enDraftPath = path.join(dir, 'en.draft.json');
    const zhAsset = path.join(dir, 'bilingual-2.1.0.zh-CN.kdna');
    const enAsset = path.join(dir, 'bilingual-2.1.0.en.kdna');
    fs.writeFileSync(zhDraftPath, JSON.stringify(zhDraft, null, 2));
    fs.writeFileSync(enDraftPath, JSON.stringify(enDraft, null, 2));
    assert.equal(runCli(['create', '--draft', zhDraftPath, '--output', zhAsset, '--allow-create']).status, 0);
    assert.equal(runCli(['create', '--draft', enDraftPath, '--output', enAsset, '--allow-create']).status, 0);

    // 1. Multi-asset batch catalog exposes distinct artifact_digest values for same (asset_id, asset_version)
    const batchRes = runCli(['read', '--assets', `${zhAsset},${enAsset}`, '--mode', 'catalog', '--allow-read']);
    assert.equal(batchRes.status, 0, batchRes.stdout + batchRes.stderr);
    const batch = JSON.parse(batchRes.stdout);
    assert.equal(batch.asset_count, 2);
    const zhDigest = batch.assets[0].artifact_digest;
    const enDigest = batch.assets[1].artifact_digest;
    assert.match(zhDigest, /^sha256:[0-9a-f]{64}$/);
    assert.match(enDigest, /^sha256:[0-9a-f]{64}$/);
    assert.notEqual(zhDigest, enDigest);

    // 2. Interactive multi-asset --session: ambiguous without artifact_digest; exact_selection + handle_id expand succeed with artifact_digest and refuse mismatched digest
    const runSession = (args, makeReq) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
      const rows = [];
      let stderr = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('session timeout')); }, 20000);
      child.stderr.on('data', d => { stderr += d; });
      createInterface({ input: child.stdout }).on('line', line => {
        rows.push(JSON.parse(line));
        const next = makeReq(rows);
        if (next) child.stdin.write(JSON.stringify(next) + '\n');
        else child.stdin.end();
      });
      child.on('close', code => { clearTimeout(timer); resolve({ code, rows, stderr }); });
      child.stdin.write(JSON.stringify(makeReq(rows)) + '\n');
    });

    const multi = await runSession(['read', '--assets', `${zhAsset},${enAsset}`, '--session', '--allow-read'], (rows) => {
      if (rows.length === 0) {
        return { request_id: 'm:ambig', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:bilingual-edition', asset_version: '2.1.0', judgment_ids: ['j:01'] }, handle: null };
      }
      if (rows.length === 1) {
        return { request_id: 'm:zh', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:bilingual-edition', asset_version: '2.1.0', artifact_digest: zhDigest, judgment_ids: ['j:01'] }, handle: null };
      }
      if (rows.length === 2) {
        return { request_id: 'm:en', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:bilingual-edition', asset_version: '2.1.0', artifact_digest: enDigest, judgment_ids: ['j:01'] }, handle: null };
      }
      const enExampleHandle = rows[2].content?.deferred_summary?.items?.find(i => i.id === 'example:j:01')?.handle_id;
      if (rows.length === 3) {
        return { request_id: 'm:expand-wrong-digest', tuple: binding.tuple, budget_bytes: 1000000, mode: 'expand', handle_id: enExampleHandle, artifact_digest: zhDigest };
      }
      if (rows.length === 4) {
        return { request_id: 'm:expand-en-ok', tuple: binding.tuple, budget_bytes: 1000000, mode: 'expand', handle_id: enExampleHandle, artifact_digest: enDigest };
      }
      return null;
    });
    assert.equal(multi.rows.length, 5, JSON.stringify(multi.rows));
    assert.equal(multi.rows[0].code, 'KDNA_ASSET_AMBIGUOUS');
    assert.deepEqual(multi.rows[0].available_artifact_digests.sort(), [zhDigest, enDigest].sort());
    assert.equal(multi.rows[1].status, 'ready');
    assert.equal(multi.rows[1].fingerprint.attested.A, zhDigest);
    assert.equal(multi.rows[2].status, 'ready');
    assert.equal(multi.rows[2].fingerprint.attested.A, enDigest);
    assert.equal(multi.rows[3].status, 'unavailable');
    assert.equal(multi.rows[3].code, 'READ_HANDLE_ASSET_MISMATCH');
    assert.equal(multi.rows[4].status, 'ready', JSON.stringify(multi.rows[4]));
    assert.equal(multi.rows[4].fingerprint.attested.A, enDigest);

    // 3. Single-asset --session handle_id expand enforces artifact_digest match
    const single = await runSession(['read', enAsset, '--session', '--allow-read'], (rows) => {
      if (rows.length === 0) {
        return { request_id: 's:sel', tuple: binding.tuple, budget_bytes: 1000000, mode: 'exact_selection', selection: { asset_id: 'asset:bilingual-edition', asset_version: '2.1.0', judgment_ids: ['j:01'] }, handle: null };
      }
      const handleId = rows[0].content?.deferred_summary?.items?.find(i => i.id === 'example:j:01')?.handle_id;
      if (rows.length === 1) {
        return { request_id: 's:bad-digest', tuple: binding.tuple, budget_bytes: 1000000, mode: 'expand', handle_id: handleId, artifact_digest: zhDigest };
      }
      if (rows.length === 2) {
        return { request_id: 's:ok-digest', tuple: binding.tuple, budget_bytes: 1000000, mode: 'expand', handle_id: handleId, artifact_digest: enDigest };
      }
      return null;
    });
    assert.equal(single.rows.length, 3, JSON.stringify(single.rows));
    assert.equal(single.rows[1].code, 'READ_HANDLE_ASSET_MISMATCH');
    assert.equal(single.rows[2].status, 'ready');

    // 4. Bundled @aikdna/kdna-read@0.13.8 compact-view exports kdna.read.compact/1.2.0 with safety-floor degrade + target-only expand
    const compactView = require('@aikdna/kdna-read/compact-view');
    const fullBody = JSON.parse(runCli(['read', enAsset, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read']).stdout);
    const compactFull = compactView.compactReadResult(fullBody);
    assert.equal(compactFull.compact, 'kdna.read.compact/1.2.0');
    assert.equal(compactFull.asset.asset_id, 'asset:bilingual-edition');
    const compactBytes = Buffer.byteLength(JSON.stringify(compactFull), 'utf8');
    const degraded = compactView.compactReadResult(fullBody, { maxBytes: Math.floor(compactBytes * 0.85), budgetStrategy: 'degrade' });
    assert.equal(degraded.truncation_diagnostic?.code, 'READ_COMPACT_DEGRADED');
    assert.equal(degraded.truncation_diagnostic?.safety_floor_preserved, true);
    assert.throws(
      () => compactView.compactReadResult(fullBody, { maxBytes: 100, budgetStrategy: 'degrade' }),
      err => err.code === 'READ_BUDGET_INSUFFICIENT' && err.truncation_diagnostic?.safety_floor_preserved === true,
    );
    const expandCompact = compactView.compactReadResult(single.rows[2], { target: { kind: 'example', id: 'example:j:01' } });
    assert.equal(expandCompact.compact, 'kdna.read.compact/1.2.0');
    assert.ok(Buffer.byteLength(JSON.stringify(expandCompact), 'utf8') < compactBytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI 0.47.5: --mode overview (plaintext & protected), --budget-strategy strict|degrade via compact-view, --expand-target, and persistent multi-request --session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-cli-0475-'));
  try {
    const draftPath = path.join(dir, 'rich.draft.json');
    const plainAsset = path.join(dir, 'rich-plain.kdna');
    const protAsset = path.join(dir, 'rich-prot.kdna');
    const draft = makeRichZhDraft();
    draft.asset.summary = '用于验证 0.47.5 overview、degrade 与 persistent session 的中文测试资产。'.repeat(4);
    draft.worldview = ['长周期稳定性优先于短期速度。'.repeat(6)];
    draft.value_order = ['安全边界优先', '透明可追溯其次'];
    draft.sources = [{ id: 'src:ops', name: 'Operations Runbook', identity: 'Internal runbook 2026', version: '2.0', uri: 'https://example.invalid/runbook' }];
    draft.judgments[0].reasons.push({ statement: '非常详尽的支撑理由说明文本。'.repeat(20), role: 'support' });
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
    assert.equal(runCli(['create', '--draft', draftPath, '--output', plainAsset, '--allow-create', '--no-checksums']).status, 0);

    const pwEnv = { ...process.env, KDNA_TEST_PW_0475: 'cli-0475-passphrase' };
    const protRes = spawnSync(process.execPath, [CLI, 'protect', plainAsset, '--output', protAsset, '--password-env', 'KDNA_TEST_PW_0475'], { encoding: 'utf8', env: pwEnv });
    assert.equal(protRes.status, 0, protRes.stdout + protRes.stderr);

    // 1. Single-call --mode overview: plaintext & protected parity + human rendering + budget reject/degrade
    const ovPlainRun = runCli(['read', plainAsset, '--mode', 'overview', '--allow-read']);
    assert.equal(ovPlainRun.status, 0, ovPlainRun.stdout + ovPlainRun.stderr);
    const ovPlain = JSON.parse(ovPlainRun.stdout);
    assert.equal(ovPlain.overview, 'kdna.read.overview/1.0.0');
    assert.equal(ovPlain.status, 'ready');
    assert.equal(ovPlain.asset.asset_id, 'asset:craft-zh-suite');
    assert.ok(ovPlain.trust);
    assert.equal(ovPlain.sections.length, 2);
    assert.equal(ovPlain.catalog.length, 4);
    assert.equal(ovPlain.worldview.length, 1);
    assert.deepEqual(ovPlain.value_order, ['安全边界优先', '透明可追溯其次']);
    assert.ok(ovPlain.boundaries.length >= 1);
    assert.ok(ovPlain.misuse.length >= 1);
    assert.ok(ovPlain.sources.some(s => s.id === 'src:ops'));
    assert.ok(ovPlain.examples.some(e => e.id === 'example:j:01' && e.adopted_judgment_ids?.includes('j:01')));
    assert.equal(ovPlain.counts.examples, 1);

    const ovProtRun = spawnSync(process.execPath, [CLI, 'read', protAsset, '--mode', 'overview', '--allow-read', '--password-env', 'KDNA_TEST_PW_0475'], { encoding: 'utf8', env: pwEnv });
    assert.equal(ovProtRun.status, 0, ovProtRun.stdout + ovProtRun.stderr);
    const ovProt = JSON.parse(ovProtRun.stdout);
    assert.equal(ovProt.overview, 'kdna.read.overview/1.0.0');
    assert.deepEqual(ovProt.worldview, ovPlain.worldview);
    assert.deepEqual(ovProt.value_order, ovPlain.value_order);
    assert.deepEqual(ovProt.counts, ovPlain.counts);
    assert.deepEqual(ovProt.examples[0].adopted_judgment_ids, ovPlain.examples[0].adopted_judgment_ids);

    const ovHuman = runCli(['read', plainAsset, '--mode', 'overview', '--allow-read', '--format', 'human']);
    assert.equal(ovHuman.status, 0, ovHuman.stdout + ovHuman.stderr);
    assert.match(ovHuman.stdout, /Read: ready \(overview\)/);
    assert.match(ovHuman.stdout, /Value order:/);
    assert.match(ovHuman.stdout, /Counts: judgments=4/);

    const ovBytes = Buffer.byteLength(JSON.stringify(ovPlain), 'utf8');
    const ovStrictOver = runCli(['read', plainAsset, '--mode', 'overview', '--allow-read', '--budget', String(ovBytes - 50)]);
    assert.equal(ovStrictOver.status, 1);
    assert.equal(JSON.parse(ovStrictOver.stdout).code, 'READ_BUDGET_INSUFFICIENT');

    const ovDegradedRun = runCli(['read', plainAsset, '--mode', 'overview', '--allow-read', '--budget', String(Math.floor(ovBytes * 0.72)), '--budget-strategy', 'degrade']);
    assert.equal(ovDegradedRun.status, 0, ovDegradedRun.stdout + ovDegradedRun.stderr);
    const ovDegraded = JSON.parse(ovDegradedRun.stdout);
    assert.equal(ovDegraded.truncation_diagnostic?.code, 'READ_COMPACT_DEGRADED');
    assert.equal(ovDegraded.truncation_diagnostic?.safety_floor_preserved, true);
    assert.deepEqual(ovDegraded.value_order, ['安全边界优先', '透明可追溯其次']);
    assert.ok(Buffer.byteLength(JSON.stringify(ovDegraded), 'utf8') <= Math.floor(ovBytes * 0.72));

    // 2. read --compact delegates to upstream @aikdna/kdna-read/compact-view (kdna.read.compact/1.2.0)
    //    with loaded_judgment_ids and --budget-strategy strict|degrade + converged floor_bytes
    const compRun = runCli(['read', plainAsset, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read', '--compact']);
    assert.equal(compRun.status, 0, compRun.stdout + compRun.stderr);
    const compFull = JSON.parse(compRun.stdout);
    assert.equal(compFull.compact, 'kdna.read.compact/1.2.0');
    assert.deepEqual(compFull.loaded_judgment_ids, ['j:01', 'j:03']);
    assert.ok(compFull.related_judgments.some((r) => r.id === 'j:02'), 'support-only peer j:02 remains referenced as expandable summary');
    const compBytes = Buffer.byteLength(JSON.stringify(compFull), 'utf8');

    const strictOver = runCli(['read', plainAsset, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read', '--compact', '--budget', String(Math.floor(compBytes * 0.75)), '--budget-strategy', 'strict']);
    assert.equal(strictOver.status, 1);
    assert.equal(JSON.parse(strictOver.stdout).code, 'READ_BUDGET_INSUFFICIENT');

    const degradedRun = runCli(['read', plainAsset, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read', '--compact', '--budget', String(Math.floor(compBytes * 0.75)), '--budget-strategy', 'degrade']);
    assert.equal(degradedRun.status, 0, degradedRun.stdout + degradedRun.stderr);
    const degraded = JSON.parse(degradedRun.stdout);
    assert.equal(degraded.compact, 'kdna.read.compact/1.2.0');
    assert.equal(degraded.truncation_diagnostic?.code, 'READ_COMPACT_DEGRADED');
    assert.equal(degraded.truncation_diagnostic?.safety_floor_preserved, true);
    assert.ok(Buffer.byteLength(JSON.stringify(degraded), 'utf8') <= Math.floor(compBytes * 0.75));
    assert.ok(degraded.loaded_judgment_ids.includes('j:01'));
    assert.ok(degraded.judgments[0].body.boundaries?.value?.length >= 1, 'Tier-0 boundaries preserved');

    // Below Tier-0 safety floor returns floor_bytes; retrying with floor_bytes succeeds
    const belowFloor = runCli(['read', plainAsset, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read', '--compact', '--budget', '100', '--budget-strategy', 'degrade']);
    assert.equal(belowFloor.status, 1);
    const belowFloorJson = JSON.parse(belowFloor.stdout);
    assert.equal(belowFloorJson.code, 'READ_BUDGET_INSUFFICIENT');
    assert.equal(belowFloorJson.truncation_diagnostic?.safety_floor_preserved, true);
    const floorBytes = Number(belowFloorJson.budget.floor_bytes);
    assert.ok(Number.isSafeInteger(floorBytes) && floorBytes > 100 && floorBytes < compBytes);
    const atFloor = runCli(['read', plainAsset, '--mode', 'exact_selection', '--judgment-id', 'j:01', '--allow-read', '--compact', '--budget', String(floorBytes), '--budget-strategy', 'degrade']);
    assert.equal(atFloor.status, 0, atFloor.stdout + atFloor.stderr);
    assert.equal(JSON.parse(atFloor.stdout).truncation_diagnostic?.code, 'READ_COMPACT_DEGRADED');

    // Invalid --budget-strategy or degrade with --view raw rejected with exit 2
    assert.equal(runCli(['read', plainAsset, '--allow-read', '--budget-strategy', 'unknown']).status, 2);
    assert.equal(runCli(['read', plainAsset, '--allow-read', '--view', 'raw', '--budget-strategy', 'degrade']).status, 2);

    // 3. One-shot --expand-target <kind>:<id> (exact + prefix convenience, plaintext & protected, unknown target)
    const expExact = runCli(['read', plainAsset, '--allow-read', '--expand-target', 'example:example:j:01']);
    assert.equal(expExact.status, 0, expExact.stdout + expExact.stderr);
    const expExactJson = JSON.parse(expExact.stdout);
    assert.equal(expExactJson.compact, 'kdna.read.compact/1.2.0');
    assert.deepEqual(expExactJson.expanded_target, { kind: 'example', id: 'example:j:01' });
    assert.equal(expExactJson.examples?.length, 1);
    assert.equal(expExactJson.judgments, undefined);

    const expShort = spawnSync(process.execPath, [CLI, 'read', protAsset, '--allow-read', '--expand-target', 'example:j:01', '--password-env', 'KDNA_TEST_PW_0475'], { encoding: 'utf8', env: pwEnv });
    assert.equal(expShort.status, 0, expShort.stdout + expShort.stderr);
    const expShortJson = JSON.parse(expShort.stdout);
    assert.deepEqual(expShortJson.expanded_target, { kind: 'example', id: 'example:j:01' });
    assert.equal(expShortJson.examples?.length, 1);

    const expMissing = runCli(['read', plainAsset, '--allow-read', '--expand-target', 'example:no-such-item']);
    assert.equal(expMissing.status, 1);
    assert.equal(JSON.parse(expMissing.stdout).code, 'READ_TARGET_NOT_FOUND');

    // 4. Persistent single-asset --session serving overview + compact degrade + expand_target + error recovery in 1 process
    const runPersistentSession = (args, requests, env = process.env) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env });
      let out = '', err = '';
      const rows = [];
      let idx = 0;
      const sendNext = () => {
        if (idx >= requests.length) { child.stdin.end(); return; }
        child.stdin.write(JSON.stringify(requests[idx++]) + '\n');
      };
      child.stdout.on('data', chunk => {
        out += chunk.toString('utf8');
        let nl;
        while ((nl = out.indexOf('\n')) >= 0) {
          const line = out.slice(0, nl);
          out = out.slice(nl + 1);
          if (!line.trim()) continue;
          rows.push(JSON.parse(line));
          sendNext();
        }
      });
      child.stderr.on('data', chunk => { err += chunk.toString('utf8'); });
      child.on('error', reject);
      child.on('close', status => resolve({ status, rows, stderr: err }));
      sendNext();
    });

    const singlePersist = await runPersistentSession(
      ['read', plainAsset, '--session', '--allow-read', '--compact', '--budget-strategy', 'degrade'],
      [
        { mode: 'overview', budget_bytes: 1000000, include_handles: false },
        { request_id: 'p:sel', tuple: binding.tuple, budget_bytes: Math.floor(compBytes * 0.75), mode: 'exact_selection', selection: { asset_id: 'asset:craft-zh-suite', asset_version: '1.1.0', judgment_ids: ['j:01'] }, handle: null },
        { expand_target: 'example:j:01' },
        { expand_target: 'example:does-not-exist' },
        { expand_target: { kind: 'source', id: 'src:ops' } },
      ],
    );
    assert.equal(singlePersist.rows.length, 5, JSON.stringify(singlePersist.rows));
    assert.equal(singlePersist.rows[0].overview, 'kdna.read.overview/1.0.0');
    assert.equal(singlePersist.rows[0].examples[0].handle_id, undefined);
    assert.equal(singlePersist.rows[1].compact, 'kdna.read.compact/1.2.0');
    assert.equal(singlePersist.rows[1].truncation_diagnostic?.code, 'READ_COMPACT_DEGRADED');
    assert.deepEqual(singlePersist.rows[2].expanded_target, { kind: 'example', id: 'example:j:01' });
    assert.equal(singlePersist.rows[2].examples?.length, 1);
    assert.equal(singlePersist.rows[3].code, 'READ_TARGET_NOT_FOUND', 'failed request must not kill persistent session');
    assert.deepEqual(singlePersist.rows[4].expanded_target, { kind: 'source', id: 'src:ops' });
    assert.equal(singlePersist.rows[4].sources?.[0]?.id, 'src:ops');

    // 5. Persistent multi-asset --assets --session serving batch overview + targeted expand_target across 2 assets
    const asset2Path = path.join(dir, 'asset-two.kdna');
    const draft2 = makeRichZhDraft();
    draft2.asset.id = 'second-work';
    draft2.asset.title = 'Second Persistent Session Asset';
    fs.writeFileSync(path.join(dir, 'd2.json'), JSON.stringify(draft2, null, 2));
    assert.equal(runCli(['create', '--draft', path.join(dir, 'd2.json'), '--output', asset2Path, '--allow-create', '--no-checksums']).status, 0);

    const multiOvOneShot = runCli(['read', '--assets', `${plainAsset},${asset2Path}`, '--mode', 'overview', '--allow-read']);
    assert.equal(multiOvOneShot.status, 0, multiOvOneShot.stdout + multiOvOneShot.stderr);
    const multiOvJson = JSON.parse(multiOvOneShot.stdout);
    assert.equal(multiOvJson.multi_asset, 'kdna.read.multi-overview/1.0'.replace('1.0', '1'));
    assert.equal(multiOvJson.assets.length, 2);
    assert.equal(multiOvJson.assets[0].overview, 'kdna.read.overview/1.0.0');

    const multiPersist = await runPersistentSession(
      ['read', '--assets', `${plainAsset},${asset2Path}`, '--session', '--allow-read', '--compact', '--budget-strategy', 'degrade'],
      [
        { mode: 'overview' },
        { asset_id: 'asset:second-work', mode: 'overview', include_handles: false },
        { asset_id: 'asset:craft-zh-suite', expand_target: 'example:j:01' },
        { asset_id: 'asset:second-work', expand_target: 'example:j:01' },
      ],
    );
    assert.equal(multiPersist.rows.length, 4, JSON.stringify(multiPersist.rows));
    assert.equal(multiPersist.rows[0].multi_asset, 'kdna.read.multi-overview/1');
    assert.equal(multiPersist.rows[1].asset.asset_id, 'asset:second-work');
    assert.equal(multiPersist.rows[2].asset.asset_id, 'asset:craft-zh-suite');
    assert.equal(multiPersist.rows[2].examples?.length, 1);
    assert.equal(multiPersist.rows[3].asset.asset_id, 'asset:second-work');
    assert.equal(multiPersist.rows[3].examples?.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
