'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.resolve(__dirname, '..', 'src', 'cli.js');

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

function packDraft(dir, name, draft) {
  const draftPath = path.join(dir, `${name}.draft.json`);
  const assetPath = path.join(dir, `${name}.kdna`);
  fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
  const res = runCli(['create', '--draft', draftPath, '--output', assetPath]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return { draftPath, assetPath, createJson: JSON.parse(res.stdout) };
}

function makeSuiteFixtureDraft({ includeForbiddenInStatement = false } = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: 'suite11-voice-demo',
      asset_uid: 'uid:suite11-voice-demo',
      version: '1.0.0',
      language: 'zh-CN',
      title: '温和表达判断集',
      summary: '个人内容表达与口吻边界示例。',
      license: { identifier: 'Apache-2.0' },
    },
    highest_question: '如何写出温和清醒而不套话的表达？',
    scope: '适用于个人随笔与口播表达。',
    boundaries: ['保持克制直接的自然口吻。'],
    misuse: ['资产级反例：严禁说“接住”或“赋能”等悬浮套话。'],
    actors: [{ id: 'author', name: '作者' }],
    worldview: ['WORLDVIEW_ANCHOR: 真诚优于表演，具体细节优于抽象口号。'],
    judgments: [
      {
        id: 'j:voice-1',
        focus: '面对焦虑读者时该如何落笔？',
        statement: includeForbiddenInStatement
          ? '先用温暖的话语接住对方的情绪，再慢慢展开具体观察。'
          : '先给出一个具体可核对的观察细节，不兜售空洞安慰。',
        applies_when: 'CATALOG_CUE_ALPHA: 撰写面向普通读者的长文开头时。',
        reasons: ['具体观察比廉价共情更能建立长期信任。'],
        boundaries: ['不居高临下说教。'],
        misuse: ['反例：严禁说“接住”这种廉价疗愈套话。'],
        method: { term: 'experience', summary: '多年长文写作与读者反馈复盘。' },
      },
      {
        id: 'j:voice-2',
        focus: '什么时候应该直接给出反例？',
        statement: '当某个原则容易被形式化套用时，紧跟一条具体反例。',
        applies_when: 'CATALOG_CUE_BETA: 整理核心判断与边界时。',
        reasons: ['反例能瞬间压缩理解偏差。'],
        boundaries: ['反例必须来自真实场景。'],
        method: { term: 'observation', summary: '对比有无反例的读者复述准确度。' },
      },
    ],
    relationships: [
      { kind: 'complement', from: 'j:voice-1', to: 'j:voice-2', statement: '两者共同维持温和克制的表达风格。' },
    ],
  };
}

test('C6 kdna.test-suite/1 backward compat and 1.1 slot-aware wildcard scope + regex + budget_assertions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c6-'));
  try {
    const { assetPath: cleanAsset } = packDraft(dir, 'voice-clean', makeSuiteFixtureDraft({ includeForbiddenInStatement: false }));
    const { assetPath: dirtyAsset } = packDraft(dir, 'voice-dirty', makeSuiteFixtureDraft({ includeForbiddenInStatement: true }));

    // 1. v1 backward compat: specific single judgment_id with omitted scope defaults to "all" (scans misuse too!)
    const v1Suite = {
      schema: 'kdna.test-suite/1',
      asset_id: 'asset:suite11-voice-demo',
      content_assertions: [
        { name: 'v1-single-default-all', judgment_id: 'j:voice-1', must_not_contain: ['接住'] },
      ],
    };
    const v1Path = path.join(dir, 'v1.suite.json');
    fs.writeFileSync(v1Path, JSON.stringify(v1Suite, null, 2));
    const v1Res = runCli(['test', cleanAsset, '--suite', v1Path, '--allow-read']);
    assert.equal(v1Res.status, 1, 'v1 single-ID omitted scope must default to "all" and catch text inside misuse');

    // 2. v1.1 Precision #3: judgment_id: "*" with omitted scope defaults to "positive_prose" (EXCLUDES misuse guardrails!)
    const v11WildcardSuite = {
      schema: 'kdna.test-suite/1.1',
      asset_id: 'asset:suite11-voice-demo',
      content_assertions: [
        { name: 'ban-jiezhu-positive-only', judgment_id: '*', must_not_contain: ['接住'] },
      ],
    };
    const v11WildPath = path.join(dir, 'v11-wild.suite.json');
    fs.writeFileSync(v11WildPath, JSON.stringify(v11WildcardSuite, null, 2));

    // Clean asset has "接住" ONLY inside misuse guardrail -> MUST PASS (exit 0)!
    const wildCleanRes = runCli(['test', cleanAsset, '--suite', v11WildPath, '--allow-read']);
    assert.equal(wildCleanRes.status, 0, wildCleanRes.stdout + wildCleanRes.stderr);
    const wildCleanJson = JSON.parse(wildCleanRes.stdout);
    assert.equal(wildCleanJson.status, 'passed');
    assert.equal(wildCleanJson.suite.schema, 'kdna.test-suite/1.1');

    // Dirty asset has "接住" inside positive statement -> MUST FAIL RED (exit 1)!
    const wildDirtyRes = runCli(['test', dirtyAsset, '--suite', v11WildPath, '--allow-read']);
    assert.equal(wildDirtyRes.status, 1, 'wildcard positive_prose ban must fail RED when forbidden term appears in positive statement');
    const wildDirtyJson = JSON.parse(wildDirtyRes.stdout);
    assert.equal(wildDirtyJson.status, 'failed');

    // 3. Explicit scopes + case_insensitive + safe regex + passing budget_assertions
    const richSuite = {
      schema: 'kdna.test-suite/1.1',
      asset_id: 'asset:suite11-voice-demo',
      content_assertions: [
        { name: 'misuse-explicit', judgment_id: '*', scope: 'guardrails_misuse', must_contain: ['接住'] },
        { name: 'shared-decl-explicit', judgment_id: '*', scope: 'shared_declarations', case_insensitive: true, must_contain: ['worldview_anchor'] },
        { name: 'catalog-explicit', judgment_id: '*', scope: 'catalog', must_match_regex: ['CATALOG_CUE_(ALPHA|BETA)'] },
        { name: 'positive-regex-ban', judgment_id: '*', scope: 'positive_prose', forbidden_regex: ['廉价疗愈套话'] },
      ],
      budget_assertions: {
        catalog_max_bytes: 50000,
        closure_max_bytes: 50000,
      },
    };
    const richPath = path.join(dir, 'rich.suite.json');
    fs.writeFileSync(richPath, JSON.stringify(richSuite, null, 2));
    const richRes = runCli(['test', cleanAsset, '--suite', richPath, '--allow-read']);
    assert.equal(richRes.status, 0, richRes.stdout + richRes.stderr);
    const richJson = JSON.parse(richRes.stdout);
    assert.equal(richJson.status, 'passed');
    const richBudgets = richJson.assertions.filter(a => a.kind === 'budget');
    assert.equal(richBudgets.length, 2);
    assert.ok(richBudgets.every(a => a.passed === true));

    // 4. Failing budget_assertions (tight ceiling -> exit 1)
    const tightBudgetSuite = {
      schema: 'kdna.test-suite/1.1',
      asset_id: 'asset:suite11-voice-demo',
      budget_assertions: {
        catalog_max_bytes: 100,
        closure_max_bytes: 100,
      },
    };
    const tightPath = path.join(dir, 'tight.suite.json');
    fs.writeFileSync(tightPath, JSON.stringify(tightBudgetSuite, null, 2));
    const tightRes = runCli(['test', cleanAsset, '--suite', tightPath, '--allow-read']);
    assert.equal(tightRes.status, 1);
    const tightJson = JSON.parse(tightRes.stdout);
    const tightBudgets = tightJson.assertions.filter(a => a.kind === 'budget');
    assert.equal(tightBudgets.length, 2);
    assert.ok(tightBudgets.every(a => a.passed === false && typeof a.observed_bytes === 'number'));

    // 5. ReDoS-vulnerable regex is rejected crisply at suite validation!
    const redosSuite = {
      schema: 'kdna.test-suite/1.1',
      asset_id: 'asset:suite11-voice-demo',
      content_assertions: [
        { name: 'redos-bad', judgment_id: '*', forbidden_regex: ['(a+)+$'] },
      ],
    };
    const redosPath = path.join(dir, 'redos.suite.json');
    fs.writeFileSync(redosPath, JSON.stringify(redosSuite, null, 2));
    const redosRes = runCli(['test', cleanAsset, '--suite', redosPath, '--allow-read']);
    assert.equal(redosRes.status, 2);
    assert.equal(JSON.parse(redosRes.stdout).code, 'KDNA_TEST_SUITE_INVALID');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeBilingualDraft(lang) {
  const isZh = lang === 'zh-CN';
  return {
    format: 'kdna.draft/1',
    asset: {
      id: 'bilingual-parity-demo',
      asset_uid: 'uid:bilingual-parity-demo',
      version: '1.0.0',
      language: lang,
      title: isZh ? '双语结构同构示例' : 'Bilingual Structural Parity Demo',
      summary: isZh ? '用于校验双语结构一致性的示例资产。' : 'Sample asset validating bilingual structural isomorphism.',
      license: { identifier: 'Apache-2.0' },
    },
    highest_question: isZh ? '如何在双语版本间保持严格结构同构？' : 'How should bilingual releases maintain exact structural isomorphism?',
    scope: isZh ? '适用于软件工程与双语知识资产发布。' : 'Applies to software engineering bilingual knowledge releases.',
    boundaries: [isZh ? '绝不丢弃任何冲突刹车边。' : 'Never drop any conflict brake edge.'],
    misuse: [isZh ? '不要只翻译 prose 而删改结构关系。' : 'Do not alter structural graph edges while translating prose.'],
    actors: [{ id: 'author', name: isZh ? '作者' : 'Author' }],
    sections: [
      { id: 'sec-foundation', number: isZh ? '一' : 'I', title: isZh ? '基础' : 'Foundation', range: 'J1-J2', judgments: ['j:alpha', 'j:beta'] },
      { id: 'sec-guards', number: isZh ? '二' : 'II', title: isZh ? '边界' : 'Guardrails', range: 'J3', judgments: ['j:gamma'] },
    ],
    judgments: [
      {
        id: 'j:alpha',
        focus: isZh ? '何时必须验证核心摘要？' : 'When must core digests be verified?',
        statement: isZh ? '每次发布前都必须验证完整摘要。' : 'Always verify full artifact digests before release.',
        applies_when: isZh ? '准备发布版本时。' : 'When preparing a release candidate.',
        reasons: [isZh ? '防止静默篡改。' : 'Prevents silent tampering.'],
        boundaries: [isZh ? '不得跳过校验。' : 'Never skip verification.'],
        example: {
          summary: isZh ? '摘要校验拦截示例' : 'Digest catch example',
          context: isZh ? '发布前检测。' : 'Pre-release check.',
          input: isZh ? '受损产物' : 'Corrupt artifact',
          application: isZh ? '拒绝上线' : 'Blocked promotion',
          result: isZh ? '零事故' : 'Zero incident',
        },
        method: { term: 'observation', summary: isZh ? '基于发布观察。' : 'Based on release observation.' },
      },
      {
        id: 'j:beta',
        focus: isZh ? '如何设置渐进灰度上限？' : 'How should progressive rollout caps be set?',
        statement: isZh ? '首批流量控制在百分之五以内。' : 'Cap initial rollout traffic at five percent.',
        applies_when: isZh ? '执行生产灰度时。' : 'When executing a production canary.',
        reasons: [isZh ? '限制影响半径。' : 'Limits blast radius.'],
        boundaries: [isZh ? '紧急安全修复可例外。' : 'Emergency security patches may bypass.'],
        method: { term: 'experience', summary: isZh ? '源于灰度经验。' : 'From canary rollout experience.' },
      },
      {
        id: 'j:gamma',
        focus: isZh ? '严重故障期间是否应暂停常规发布？' : 'Should routine releases pause during a severe outage?',
        statement: isZh ? '发生严重故障时暂停一切非止血发布。' : 'Halt all non-mitigation releases during an active severe outage.',
        applies_when: isZh ? '存在活跃故障时。' : 'While an active incident is open.',
        reasons: [isZh ? '避免干扰排障。' : 'Prevents noisy root-cause triage.'],
        boundaries: [isZh ? '止血补丁不受限。' : 'Targeted mitigation hotfixes remain permitted.'],
        method: { term: 'experience', summary: isZh ? '故障复盘结论。' : 'Post-incident review finding.' },
      },
    ],
    relationships: [
      { kind: 'qualify', from: 'j:beta', to: 'j:alpha', statement: isZh ? '灰度上限限定发布。' : 'Canary cap qualifies release.' },
      { kind: 'conflict', from: 'j:gamma', to: 'j:alpha', statement: isZh ? '活跃故障阻断常规发布。' : 'Active incident blocks routine release.' },
    ],
  };
}

test('C7 kdna diff --structural-parity passes on isomorphic bilingual assets and fails with machine-readable mismatches on drift', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c7-parity-'));
  try {
    const { assetPath: zhPath } = packDraft(dir, 'zh', makeBilingualDraft('zh-CN'));
    const { assetPath: enPath } = packDraft(dir, 'en', makeBilingualDraft('en'));

    // 1. Exact structural parity despite completely different natural-language prose & localized section numbers/titles
    const matchRes = runCli(['diff', zhPath, enPath, '--structural-parity', '--allow-read']);
    assert.equal(matchRes.status, 0, matchRes.stdout + matchRes.stderr);
    const matchJson = JSON.parse(matchRes.stdout);
    assert.equal(matchJson.parity, true);
    assert.equal(matchJson.status, 'match');
    assert.equal(matchJson.summary.mismatch_count, 0);

    const matchHuman = runCli(['diff', zhPath, enPath, '--structural-parity', '--format', 'human', '--allow-read']);
    assert.equal(matchHuman.status, 0);
    assert.match(matchHuman.stdout, /MATCH/);

    // 2. Negative control: missing judgment
    const missingJudg = makeBilingualDraft('en');
    missingJudg.judgments.pop();
    missingJudg.sections[1].judgments = [];
    missingJudg.sections.pop();
    missingJudg.relationships.pop();
    const { assetPath: missingJudgPath } = packDraft(dir, 'en-missing-j', missingJudg);
    const rMissingJ = runCli(['diff', zhPath, missingJudgPath, '--structural-parity', '--allow-read']);
    assert.equal(rMissingJ.status, 1);
    const jMissingJ = JSON.parse(rMissingJ.stdout);
    assert.equal(jMissingJ.parity, false);
    assert.ok(jMissingJ.mismatches.some(m => m.check === 'judgment_ids'));

    // 3. Negative control: changed relationship kind
    const changedRel = makeBilingualDraft('en');
    changedRel.relationships[1].kind = 'complement';
    const { assetPath: changedRelPath } = packDraft(dir, 'en-bad-rel', changedRel);
    const rBadRel = runCli(['diff', zhPath, changedRelPath, '--structural-parity', '--allow-read']);
    assert.equal(rBadRel.status, 1);
    const jBadRel = JSON.parse(rBadRel.stdout);
    assert.equal(jBadRel.parity, false);
    assert.ok(jBadRel.mismatches.some(m => m.check === 'relationships'));

    // 4. Negative control: mismatched section membership
    const badSec = makeBilingualDraft('en');
    badSec.sections[0].judgments = ['j:alpha'];
    badSec.sections[1].judgments = ['j:beta', 'j:gamma'];
    const { assetPath: badSecPath } = packDraft(dir, 'en-bad-sec', badSec);
    const rBadSec = runCli(['diff', zhPath, badSecPath, '--structural-parity', '--allow-read']);
    assert.equal(rBadSec.status, 1);
    assert.ok(JSON.parse(rBadSec.stdout).mismatches.some(m => m.check === 'sections'));

    // 5. Negative control: mismatched example count
    const badEx = makeBilingualDraft('en');
    delete badEx.judgments[0].example;
    const { assetPath: badExPath } = packDraft(dir, 'en-bad-ex', badEx);
    const rBadEx = runCli(['diff', zhPath, badExPath, '--structural-parity', '--allow-read']);
    assert.equal(rBadEx.status, 1);
    assert.ok(JSON.parse(rBadEx.stdout).mismatches.some(m => m.check === 'examples'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C7 KF-3 revision_guidance emitted on version increment without asset.lineage and omitted when lineage present', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-w2-c7-rev-'));
  try {
    // 1. Initial 1.0.0 create -> NO revision_guidance
    const v1Draft = makeBilingualDraft('en');
    const { draftPath: v1DraftPath, createJson: v1Create } = packDraft(dir, 'v1', v1Draft);
    assert.equal(v1Create.revision_guidance, undefined);

    // 2. Incremented 1.1.0 create WITHOUT asset.lineage -> emits revision_guidance!
    const v11NoLin = makeBilingualDraft('en');
    v11NoLin.asset.version = '1.1.0';
    const { createJson: v11Create } = packDraft(dir, 'v11-nolin', v11NoLin);
    assert.equal(v11Create.revision_guidance?.code, 'KDNA_REVISION_LINEAGE_MISSING');
    assert.equal(v11Create.revision_guidance?.missing_lineage, true);
    assert.match(v11Create.revision_guidance?.path_contract?.draft_revision ?? '', /--in-place --auto-lineage/);

    // 3. Incremented 1.1.0 create WITH asset.lineage -> NO revision_guidance
    const v11WithLin = makeBilingualDraft('en');
    v11WithLin.asset.version = '1.1.0';
    v11WithLin.asset.lineage = [{ source_asset_id: 'bilingual-parity-demo', source_version: '1.0.0', relationship: 'revised_from' }];
    const { createJson: v11LinCreate } = packDraft(dir, 'v11-lin', v11WithLin);
    assert.equal(v11LinCreate.revision_guidance, undefined);

    // 4. draft-patch incrementing version WITHOUT --auto-lineage -> emits revision_guidance
    const patchPath = path.join(dir, 'bump.patch.json');
    fs.writeFileSync(patchPath, JSON.stringify({
      format: 'kdna.draft-patch/1',
      asset: { version: '1.1.0' },
    }, null, 2));
    const outNoLin = path.join(dir, 'patched-nolin.draft.json');
    const patchNoLin = runCli(['draft-patch', v1DraftPath, '--patch', patchPath, '--output', outNoLin]);
    assert.equal(patchNoLin.status, 0, patchNoLin.stdout + patchNoLin.stderr);
    const patchNoLinJson = JSON.parse(patchNoLin.stdout);
    assert.equal(patchNoLinJson.revision_guidance?.code, 'KDNA_REVISION_LINEAGE_MISSING');

    // 5. draft-patch WITH --auto-lineage -> records lineage & omits revision_guidance!
    const outAutoLin = path.join(dir, 'patched-autolin.draft.json');
    const patchAutoLin = runCli(['draft-patch', v1DraftPath, '--patch', patchPath, '--output', outAutoLin, '--auto-lineage']);
    assert.equal(patchAutoLin.status, 0, patchAutoLin.stdout + patchAutoLin.stderr);
    const patchAutoLinJson = JSON.parse(patchAutoLin.stdout);
    assert.ok(patchAutoLinJson.auto_lineage_added);
    assert.equal(patchAutoLinJson.revision_guidance, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
