'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'src', 'cli.js');
const { validateDraft, compileDraft, applyDraftPatch } = require('../src/draft.js');

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  });
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeSurgicalDraft(overrides = {}) {
  return {
    format: 'kdna.draft/1',
    asset: {
      id: overrides.assetId ?? 'surgical-patch-demo',
      asset_uid: overrides.assetUid ?? 'uid:surgical-patch-demo',
      type: 'domain',
      title: 'Surgical Draft Patch 1.1 Demo',
      summary: 'Tests surgical 1.1 operations, dry-run, and anti-shrinkage guards.',
      language: 'en',
      version: overrides.version ?? '1.0.0',
    },
    scope: 'Applies to production software engineering review and deployment governance.',
    actors: [{ id: 'author', name: 'Platform Team', kind: 'person' }],
    highest_question: 'How should surgical judgment revisions preserve safety invariants?',
    worldview: [
      'Safety invariants survive every iterative edit.',
      'Reversibility precedes deployment velocity.',
    ],
    value_order: ['Safety first', 'Auditability second'],
    boundaries: [
      'Applies only to production deployment workflows.',
      'Excludes throwaway local prototypes.',
    ],
    exceptions: [
      { when: 'Active severity-0 data corruption emergency', then: 'waive' },
    ],
    misuse: [
      'Never use automated patch scripts to silently truncate judgment bodies.',
    ],
    sources: [
      { id: 'src:rfc-24', source_kind: 'standard', identity: 'RFC-0024 Compression Spec', title: 'Canonical compression rules.' },
      { id: 'src:ops-log', source_kind: 'document', identity: 'Ops Postmortem Archive', title: 'Incident review records.' },
    ],
    sections: overrides.sections ?? [
      { id: 'sec:core', number: '1', title: 'Core Gates', judgments: ['j:01', 'j:02'] },
    ],
    judgments: overrides.judgments ?? [
      {
        id: 'j:01',
        focus: 'When must a schema migration block merge for missing rollback proof?',
        statement: 'Block merging any production database schema migration until a verified rollback or forward-fix recovery plan has been rehearsed against a realistic staging dataset and confirmed safe for active traffic.',
        applies_when: 'Reviewing production schema migration pull requests',
        reasons: [
          'Unrehearsed schema changes frequently lock hot tables longer than planned maintenance windows.',
          'Verified rollback paths cap incident recovery time when unexpected query regressions surface.',
          'Redundant reason slated for removal during surgical editing.',
        ],
        boundaries: [
          'Applies strictly to shared production relational databases.',
          'Excludes ephemeral developer sandbox schemas.',
          'Temporary draft boundary slated for removal.',
        ],
        misuse: [
          'Do not treat a hand-written SQL comment as a rehearsed rollback script.',
          'Temporary misuse note slated for removal.',
        ],
        exceptions: [
          { when: 'Adding an isolated nullable column without backfill', then: 'waive' },
          { when: 'Emergency read-only diagnostic index', then: 'waive' },
        ],
        method: {
          term: 'observation',
          roles: {
            observed_basis: 'Schema locks block live write transactions.',
            criteria: 'Rehearsing rollback exposes lock contention before production.',
            observation_limits: 'Temporary observation limit to be deleted via null.',
          },
        },
        example: {
          summary: 'Original single example before upgrade',
          context: 'A payment table migration proposed dropping a composite index.',
          application: 'Reviewer required a timed rollback rehearsal in staging.',
          result: 'Staging run caught a 12-minute lock and switched to online migration.',
        },
      },
      {
        id: 'j:02',
        focus: 'How should emergency outage hotfixes keep verification intact?',
        statement: 'Keep emergency outage hotfixes strictly scoped to the failing component while retaining automated authorization and data integrity checks before rollout.',
        applies_when: 'Deploying an emergency production incident hotfix',
        reasons: ['Narrow scope prevents emergency patches from compounding active outages.'],
        boundaries: ['Applies strictly during active severity-1 or severity-2 outages.'],
        method: {
          term: 'observation',
          roles: {
            observed_basis: 'Untouched judgment stays byte-identical across patches.',
          },
        },
      },
    ],
    relationships: overrides.relationships ?? [
      {
        id: 'rel:conflict-1-2',
        kind: 'conflict',
        from: 'j:01',
        to: 'j:02',
        statement: 'Full rollback rehearsal competes with incident hotfix urgency.',
      },
    ],
  };
}

function makeTenJudgmentDraft() {
  const judgments = [];
  for (let i = 1; i <= 10; i++) {
    const id = `j:${String(i).padStart(2, '0')}`;
    judgments.push({
      id,
      focus: `How should production release gate number ${i} verify safety before cutover?`,
      statement: `Before advancing release gate ${i} into production, operators must capture reproducible verification artifacts, confirm rollback readiness, inspect live error budgets, validate schema compatibility, and document explicit blast-radius containment steps so that no silent regression reaches active users without an auditable stop-condition and deterministic recovery path.`,
      applies_when: `Evaluating production release gate ${i} readiness`,
      reasons: [
        `Gate ${i} prevents silent state corruption by forcing pre-cutover verification of deterministic invariants.`,
      ],
      boundaries: [
        `Applies strictly to production release gate ${i} changes; excludes ephemeral local sandbox tests.`,
      ],
    });
  }
  return {
    format: 'kdna.draft/1',
    asset: {
      id: 'forge-forensic-10j',
      asset_uid: 'uid:forge-forensic-10j',
      type: 'domain',
      title: 'Forge Forensic Anti-Shrinkage Fixture',
      summary: '10-judgment fixture testing G1-G5 anti-shrinkage & brake preservation guards.',
      language: 'en',
      version: '1.0.0',
    },
    scope: 'Applies to production release gates.',
    actors: [{ id: 'author', name: 'Release Eng', kind: 'person' }],
    highest_question: 'How do we prevent silent asset shrinkage during model-assisted revisions?',
    boundaries: ['Applies only to controlled production release pipelines.'],
    judgments,
    relationships: [
      {
        id: 'rel:conflict-01-02',
        kind: 'conflict',
        from: 'j:01',
        to: 'j:02',
        statement: 'Gate 1 thoroughness competes with Gate 2 rapid emergency mitigation.',
      },
      {
        id: 'rel:support-03-01',
        kind: 'support',
        from: 'j:03',
        to: 'j:01',
        statement: 'Gate 3 telemetry feeds directly into Gate 1 cutover evidence.',
      },
    ],
  };
}

test('Spec 4.5 Test 1: positive surgical kdna.draft-patch/1.1 ops across all judgment fields, update_relationship, and all 7 patch_array targets preserve untouched fields byte-for-byte', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-patch-t1-'));
  try {
    const baseDraft = makeSurgicalDraft();
    const untouchedJ2Before = JSON.stringify(baseDraft.judgments[1]);
    const j1FocusBefore = baseDraft.judgments[0].focus;
    const j1ScopeBefore = baseDraft.judgments[0].applies_when;
    const j1StmtBefore = baseDraft.judgments[0].statement;

    const patch = {
      format: 'kdna.draft-patch/1.1',
      version: '1.1.0',
      summary: 'Comprehensive surgical 1.1 edit',
      operations: [
        {
          op: 'update',
          id: 'j:01',
          update_boundaries: [
            {
              match_exact: 'Excludes ephemeral developer sandbox schemas.',
              value: { statement: 'Excludes ephemeral local developer sandbox schemas.', effect: 'limit' },
            },
          ],
          remove_boundaries: ['Temporary draft boundary slated for removal.'],
          update_reasons: [
            {
              index: 0,
              value: 'Unrehearsed schema changes frequently lock hot tables and block active production writes.',
            },
          ],
          remove_reasons: ['Redundant reason slated for removal during surgical editing.'],
          append_misuse: ['Never bypass staging rehearsal by labeling a breaking drop as harmless.'],
          remove_misuse: ['Temporary misuse note slated for removal.'],
          update_exceptions: [
            {
              match_when: 'Adding an isolated nullable column without backfill',
              set: { statement: 'Isolated nullable column additions without backfill may waive full staging rehearsal.' },
            },
          ],
          remove_exceptions: ['Emergency read-only diagnostic index'],
          append_exceptions: [
            {
              when: 'Pre-approved online zero-lock migration tool is used',
              then: 'replace_boundary',
              replace_boundary: 'Verify throttle threshold and abort trigger before running online migration.',
            },
          ],
          update_method_roles: {
            criteria: 'Rehearsing rollback on staging reveals lock duration before production cutover.',
            observation_limits: null,
          },
        },
        {
          op: 'update_relationship',
          match: 'rel:conflict-1-2',
          set: {
            statement: 'Full rollback rehearsal competes with incident hotfix urgency; isolate fault scope and document mitigation first.',
          },
        },
        // All 7 allowed patch_array targets:
        // 1. worldview
        { op: 'patch_array', target: 'worldview', action: 'append', value: 'Observability validates every rollout step.' },
        { op: 'patch_array', target: 'worldview', action: 'insert', index: 0, value: 'Zero silent regressions is the baseline.' },
        { op: 'patch_array', target: 'worldview', action: 'replace', match_exact: 'Reversibility precedes deployment velocity.', value: 'Verified reversibility precedes deployment velocity.' },
        { op: 'patch_array', target: 'worldview', action: 'remove', match_exact: 'Safety invariants survive every iterative edit.' },
        // 2. value_order
        { op: 'patch_array', target: 'value_order', action: 'append', value: 'Speed third' },
        { op: 'patch_array', target: 'value_order', action: 'replace', index: 1, value: 'Verifiable auditability second' },
        // 3. misuse
        { op: 'patch_array', target: 'misuse', action: 'append', value: 'Never drop conflict brakes without human review.' },
        // 4. boundaries
        { op: 'patch_array', target: 'boundaries', action: 'replace', match_exact: 'Excludes throwaway local prototypes.', value: 'Excludes ephemeral local experiment prototypes.' },
        // 5. exceptions
        { op: 'patch_array', target: 'exceptions', action: 'append', value: { when: 'Read-only telemetry fix with zero state change', then: 'waive' } },
        // 6. sources (via match_id)
        {
          op: 'patch_array',
          target: 'sources',
          action: 'replace',
          match_id: 'src:rfc-24',
          value: { id: 'src:rfc-24', source_kind: 'standard', identity: 'RFC-0024 Compression Spec Rev B', title: 'Updated compression rules.' },
        },
        {
          op: 'patch_array',
          target: 'sources',
          action: 'append',
          value: { id: 'src:sre-book', source_kind: 'document', identity: 'SRE Production Handbook', title: 'Canary and rollback reference.' },
        },
        {
          op: 'patch_array',
          target: 'sources',
          action: 'remove',
          match_id: 'src:ops-log',
        },
        // 7. sections (via match_id)
        {
          op: 'patch_array',
          target: 'sections',
          action: 'replace',
          match_id: 'sec:core',
          value: { id: 'sec:core', number: '1', title: 'Core Release Safety Gates', judgments: ['j:01', 'j:02'] },
        },
      ],
    };

    const draftPath = path.join(dir, 'base.draft.json');
    const patchPath = path.join(dir, 'surgical.patch.json');
    const outPath = path.join(dir, 'next.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2));
    fs.writeFileSync(patchPath, JSON.stringify(patch, null, 2));

    const res = runCli(['draft-patch', draftPath, '--patch', patchPath, '--output', outPath, '--json']);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const outJson = JSON.parse(res.stdout);
    assert.equal(outJson.status, 'saved');
    assert.equal(outJson.judgment_count, 2);

    const nextDraft = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    assert.equal(validateDraft(nextDraft).length, 0, JSON.stringify(validateDraft(nextDraft)));
    const compiled = compileDraft(nextDraft);
    assert.equal(compiled.payload.judgments.length, 2);

    // Untouched judgment j:02 is byte-identical!
    assert.equal(JSON.stringify(nextDraft.judgments[1]), untouchedJ2Before);

    // Untouched fields on j:01 are byte-identical!
    const j1 = nextDraft.judgments[0];
    assert.equal(j1.focus, j1FocusBefore);
    assert.equal(j1.applies_when, j1ScopeBefore);
    assert.equal(j1.statement, j1StmtBefore);

    // Surgical edits applied accurately
    assert.deepEqual(j1.boundaries, [
      'Applies strictly to shared production relational databases.',
      { statement: 'Excludes ephemeral local developer sandbox schemas.', effect: 'limit' },
    ]);
    assert.deepEqual(j1.reasons, [
      'Unrehearsed schema changes frequently lock hot tables and block active production writes.',
      'Verified rollback paths cap incident recovery time when unexpected query regressions surface.',
    ]);
    assert.deepEqual(j1.misuse, [
      'Do not treat a hand-written SQL comment as a rehearsed rollback script.',
      'Never bypass staging rehearsal by labeling a breaking drop as harmless.',
    ]);
    assert.equal(j1.exceptions.length, 2);
    assert.equal(j1.exceptions[0].statement, 'Isolated nullable column additions without backfill may waive full staging rehearsal.');
    assert.equal(j1.exceptions[1].then, 'replace_boundary');
    assert.equal(j1.method.term, 'observation');
    assert.equal(j1.method.roles.observed_basis, 'Schema locks block live write transactions.');
    assert.equal(j1.method.roles.criteria, 'Rehearsing rollback on staging reveals lock duration before production cutover.');
    assert.equal(Object.prototype.hasOwnProperty.call(j1.method.roles, 'observation_limits'), false);

    // Relationship update applied
    assert.equal(
      nextDraft.relationships[0].statement,
      'Full rollback rehearsal competes with incident hotfix urgency; isolate fault scope and document mitigation first.',
    );

    // All 7 top-level arrays updated cleanly
    assert.deepEqual(nextDraft.worldview, [
      'Zero silent regressions is the baseline.',
      'Verified reversibility precedes deployment velocity.',
      'Observability validates every rollout step.',
    ]);
    assert.deepEqual(nextDraft.value_order, ['Safety first', 'Verifiable auditability second', 'Speed third']);
    assert.equal(nextDraft.misuse.length, 2);
    assert.deepEqual(nextDraft.boundaries, [
      'Applies only to production deployment workflows.',
      'Excludes ephemeral local experiment prototypes.',
    ]);
    assert.equal(nextDraft.exceptions.length, 2);
    assert.deepEqual(nextDraft.sources.map(s => s.id), ['src:rfc-24', 'src:sre-book']);
    assert.equal(nextDraft.sources[0].identity, 'RFC-0024 Compression Spec Rev B');
    assert.equal(nextDraft.sections[0].title, 'Core Release Safety Gates');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 4.5 Test 2: singular example + append_examples losslessly upgrades to 2-item examples[], deletes example, and passes validateDraft + compileDraft', () => {
  const baseDraft = makeSurgicalDraft();
  assert.ok(baseDraft.judgments[0].example && !baseDraft.judgments[0].examples);

  const patch = {
    format: 'kdna.draft-patch/1.1',
    version: '1.0.1',
    operations: [
      {
        op: 'update',
        id: 'j:01',
        append_examples: [
          {
            summary: 'Second appended example after lossless upgrade',
            context: 'A user profile migration changed a NOT NULL default.',
            input: 'PR #482 adding non-null constraint without backfill.',
            application: 'Reviewer blocked merge pending staging rollback rehearsal.',
            result: 'Team split into expand-and-contract migration with zero errors.',
          },
        ],
      },
    ],
  };

  const res = applyDraftPatch(baseDraft, patch);
  assert.equal(res.status, 'ready', JSON.stringify(res));
  const j1 = res.draft.judgments[0];
  assert.equal(Object.prototype.hasOwnProperty.call(j1, 'example'), false, 'singular example key must be deleted');
  assert.ok(Array.isArray(j1.examples) && j1.examples.length === 2);
  assert.equal(j1.examples[0].summary, 'Original single example before upgrade');
  assert.equal(j1.examples[1].summary, 'Second appended example after lossless upgrade');
  assert.deepEqual(validateDraft(res.draft), []);
  const compiled = compileDraft(res.draft);
  assert.equal(compiled.payload.examples.length, 2);
});

test('Spec 4.5 Test 3: fail-closed targeting negative (0 matches, 2 matches, index out of range, disallowed patch_array targets) returns KDNA_DRAFT_PATCH_INVALID (exit 1) and leaves original file unchanged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-patch-t3-'));
  try {
    const baseDraft = makeSurgicalDraft();
    // Add duplicate boundary text on j:02 so match_exact hits 2 entries
    baseDraft.judgments[1].boundaries = [
      'Duplicate boundary text for ambiguity check.',
      'Duplicate boundary text for ambiguity check.',
    ];
    const draftPath = path.join(dir, 'orig.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2));
    const origHash = sha256File(draftPath);

    const cases = [
      {
        name: 'target_not_found',
        expectedReason: 'target_not_found',
        patch: {
          format: 'kdna.draft-patch/1.1',
          operations: [{
            op: 'update',
            id: 'j:01',
            update_boundaries: [{ match_exact: 'Nonexistent boundary sentence.', value: 'Replacement boundary.' }],
          }],
        },
      },
      {
        name: 'target_ambiguous',
        expectedReason: 'target_ambiguous',
        patch: {
          format: 'kdna.draft-patch/1.1',
          operations: [{
            op: 'update',
            id: 'j:02',
            update_boundaries: [{ match_exact: 'Duplicate boundary text for ambiguity check.', value: 'Disambiguated boundary.' }],
          }],
        },
      },
      {
        name: 'index_out_of_range',
        expectedReason: 'index_out_of_range',
        patch: {
          format: 'kdna.draft-patch/1.1',
          operations: [{
            op: 'update',
            id: 'j:01',
            remove_reasons: [99],
          }],
        },
      },
      {
        name: 'disallowed_judgments',
        expectedReason: 'disallowed_patch_array_target',
        patch: {
          format: 'kdna.draft-patch/1.1',
          operations: [{
            op: 'patch_array',
            target: 'judgments',
            action: 'remove',
            index: 0,
          }],
        },
      },
      {
        name: 'disallowed_relationships',
        expectedReason: 'disallowed_patch_array_target',
        patch: {
          format: 'kdna.draft-patch/1.1',
          operations: [{
            op: 'patch_array',
            target: 'relationships',
            action: 'remove',
            index: 0,
          }],
        },
      },
    ];

    for (const c of cases) {
      const patchPath = path.join(dir, `${c.name}.patch.json`);
      const outPath = path.join(dir, `${c.name}.out.json`);
      fs.writeFileSync(patchPath, JSON.stringify(c.patch, null, 2));

      const res = runCli(['draft-patch', draftPath, '--patch', patchPath, '--output', outPath, '--json']);
      assert.equal(res.status, 1, `${c.name} expected exit 1:\n${res.stdout}\n${res.stderr}`);
      const json = JSON.parse(res.stdout);
      assert.equal(json.code, 'KDNA_DRAFT_PATCH_INVALID', `${c.name}: ${JSON.stringify(json)}`);
      assert.equal(json.reason, c.expectedReason, `${c.name}: ${JSON.stringify(json)}`);
      assert.equal(fs.existsSync(outPath), false, `${c.name} must not write output`);
      assert.equal(sha256File(draftPath), origHash, `${c.name} must not modify original draft`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 4.5 Test 4: Forge forensic anti-shrinkage negative — G1..G5 all block with KDNA_PATCH_REGRESSION_GUARD (exit 1, zero disk write)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-patch-t4-'));
  try {
    const baseDraft = makeTenJudgmentDraft();
    const draftPath = path.join(dir, 'forge10.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2));
    const origHash = sha256File(draftPath);

    const runBlocked = (name, patchObj, expectedGuard, expectedReason) => {
      const patchPath = path.join(dir, `${name}.patch.json`);
      const outPath = path.join(dir, `${name}.out.json`);
      fs.writeFileSync(patchPath, JSON.stringify(patchObj, null, 2));
      const res = runCli(['draft-patch', draftPath, '--patch', patchPath, '--output', outPath, '--json']);
      assert.equal(res.status, 1, `${name} expected exit 1, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
      const json = JSON.parse(res.stdout);
      assert.equal(json.code, 'KDNA_PATCH_REGRESSION_GUARD', `${name}: ${JSON.stringify(json)}`);
      assert.equal(json.action_authorized, false);
      assert.ok(
        Array.isArray(json.violations) && json.violations.some(v => v.guard === expectedGuard && v.reason === expectedReason),
        `${name} expected ${expectedGuard}/${expectedReason} in violations: ${JSON.stringify(json.violations)}`,
      );
      assert.equal(fs.existsSync(outPath), false, `${name} must not write output file`);
      assert.equal(sha256File(draftPath), origHash, `${name} must not alter base draft`);
      return json;
    };

    // G1: 10 -> 3 judgments (remove 7 judgments)
    runBlocked('g1-cut-10-to-3', {
      format: 'kdna.draft-patch/1.1',
      operations: ['j:04', 'j:05', 'j:06', 'j:07', 'j:08', 'j:09', 'j:10'].map(id => ({ op: 'remove', id })),
    }, 'G1', 'judgment_count_shrunk');

    // G2a: drop conflict edge
    runBlocked('g2-drop-conflict', {
      format: 'kdna.draft-patch/1.1',
      remove_relationships: ['rel:conflict-01-02'],
    }, 'G2', 'conflict_brake_dropped');

    // G2b: downgrade conflict -> complement via update_relationship
    runBlocked('g2-downgrade-conflict', {
      format: 'kdna.draft-patch/1.1',
      operations: [{
        op: 'update_relationship',
        match: 'rel:conflict-01-02',
        set: { kind: 'complement' },
      }],
    }, 'G2', 'conflict_brake_dropped');

    // G3: replace substantive boundary with ["无"]
    runBlocked('g3-stub-boundary', {
      format: 'kdna.draft-patch/1.1',
      operations: [{
        op: 'update',
        id: 'j:01',
        set: { boundaries: ['无'] },
      }],
    }, 'G3', 'boundary_emptied_or_stubbed');

    // G4: shrink ~450-char body down to ~150 chars (>40% shrink)
    runBlocked('g4-body-shrink', {
      format: 'kdna.draft-patch/1.1',
      operations: [{
        op: 'update',
        id: 'j:01',
        set: {
          statement: 'Verify release gate 1 rollback plan and error budgets before production cutover.',
          reasons: ['Prevents silent corruption.'],
        },
      }],
    }, 'G4', 'judgment_body_shrunk');

    // G5: total asset prose shrinks >40% across all judgments (even with per-judgment allow_shrink: true waiving G4!)
    const g5Ops = baseDraft.judgments.map(j => ({
      op: 'update',
      id: j.id,
      allow_shrink: true,
      set: {
        statement: `Verify gate ${j.id} rollback before production deploy.`,
        reasons: ['Prevents regressions.'],
      },
    }));
    const g5Json = runBlocked('g5-total-prose-shrink', {
      format: 'kdna.draft-patch/1.1',
      operations: g5Ops,
    }, 'G5', 'asset_prose_shrunk');
    // Confirm G4 was waived individually so G5 alone is what caught total asset prose shrink
    assert.equal(g5Json.violations.some(v => v.guard === 'G4'), false);

    // Human render on KDNA_PATCH_REGRESSION_GUARD
    const humanBlocked = runCli([
      'draft-patch', draftPath,
      '--patch', path.join(dir, 'g2-drop-conflict.patch.json'),
      '--output', path.join(dir, 'human-blocked.out.json'),
      '--format', 'human',
    ]);
    assert.equal(humanBlocked.status, 1);
    assert.match(humanBlocked.stdout, /KDNA_PATCH_REGRESSION_GUARD/);
    assert.match(humanBlocked.stdout, /\[G2\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 4.5 Test 5: micro-short (< 40 meaningful chars) judgment shortened from ~30 to ~16 chars does NOT false-positive G4', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-patch-t5-'));
  try {
    const draft = {
      format: 'kdna.draft/1',
      asset: {
        id: 'micro-short-non-fp',
        asset_uid: 'uid:micro-short-non-fp',
        type: 'domain',
        title: 'Micro Short Test',
        summary: 'Checks min_body_chars_for_ratio=40 avoids G4 false positives.',
        language: 'en',
        version: '1.0.0',
      },
      scope: 'Short judgment typo fix test.',
      actors: [{ id: 'author', name: 'Tester', kind: 'person' }],
      highest_question: 'Should short typo fixes avoid shrinkage false positives?',
      boundaries: ['Only for unit testing micro-short edits.'],
      judgments: [
        {
          id: 'j:tiny',
          focus: 'How should tiny notes be trimmed?',
          // 30 meaningful chars (alphanumeric count = 30, < 40 threshold)
          statement: 'Keep logs clean and short daily.',
          applies_when: 'Writing short log notes',
        },
        {
          id: 'j:anchor',
          focus: 'How should normal judgments remain stable?',
          statement: 'Maintain full detailed justification and explicit stop-conditions for every normal operational judgment so the total asset body stays well above thresholds.',
          applies_when: 'Normal operational review',
          boundaries: ['Applies to normal production engineering reviews.'],
        },
      ],
      relationships: [],
    };
    const draftPath = path.join(dir, 'micro.draft.json');
    const patchPath = path.join(dir, 'micro.patch.json');
    const outPath = path.join(dir, 'micro.out.json');
    fs.writeFileSync(draftPath, JSON.stringify(draft, null, 2));
    fs.writeFileSync(patchPath, JSON.stringify({
      format: 'kdna.draft-patch/1.1',
      version: '1.0.1',
      operations: [{
        op: 'update',
        id: 'j:tiny',
        // 16 meaningful chars (47% shorter than 30, but before_chars < 40 -> NO G4!)
        set: { statement: 'Keep logs concise.' },
      }],
    }, null, 2));

    const res = runCli(['draft-patch', draftPath, '--patch', patchPath, '--output', outPath, '--json']);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const json = JSON.parse(res.stdout);
    assert.equal(json.status, 'saved');
    const tinyAudit = json.shrink_audit.judgments.find(j => j.judgment_id === 'j:tiny');
    assert.ok(tinyAudit.before_chars < 40, `expected before_chars < 40, got ${tinyAudit.before_chars}`);
    assert.ok(tinyAudit.after_chars >= 14 && tinyAudit.after_chars <= 20, `expected ~16 chars, got ${tinyAudit.after_chars}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 4.5 Test 6: explicit waiver audit trail (--allow-shrink, --allow-drop-brake, per-judgment allow_shrink, --max-shrink-pct, invalid --max-shrink-pct exit 2)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-patch-t6-'));
  try {
    const baseDraft = makeTenJudgmentDraft();
    const draftPath = path.join(dir, 'base.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2));

    // 1. Combined shrink + drop conflict brake -> unlocked by --allow-shrink + --allow-drop-brake with waived_violations audit trail
    const combinedPatchPath = path.join(dir, 'combined.patch.json');
    fs.writeFileSync(combinedPatchPath, JSON.stringify({
      format: 'kdna.draft-patch/1.1',
      version: '1.1.0',
      operations: [
        { op: 'remove', id: 'j:10' },
        {
          op: 'update',
          id: 'j:01',
          set: {
            statement: 'Shortened gate 1 text.',
            reasons: [],
            boundaries: ['无'],
          },
        },
      ],
      remove_relationships: ['rel:conflict-01-02'],
    }, null, 2));

    const waivedOut = path.join(dir, 'waived.draft.json');
    const waivedRun = runCli([
      'draft-patch', draftPath,
      '--patch', combinedPatchPath,
      '--output', waivedOut,
      '--allow-shrink',
      '--allow-drop-brake',
      '--json',
    ]);
    assert.equal(waivedRun.status, 0, waivedRun.stdout + waivedRun.stderr);
    const waivedJson = JSON.parse(waivedRun.stdout);
    assert.equal(waivedJson.status, 'saved');
    assert.equal(waivedJson.regression_overrides.allow_shrink, true);
    assert.equal(waivedJson.regression_overrides.allow_drop_brake, true);
    const waivedGuards = new Set(waivedJson.regression_overrides.waived_violations.map(v => v.guard));
    assert.ok(waivedGuards.has('G1'), JSON.stringify(waivedJson.regression_overrides));
    assert.ok(waivedGuards.has('G2'), JSON.stringify(waivedJson.regression_overrides));
    assert.ok(waivedGuards.has('G3'), JSON.stringify(waivedJson.regression_overrides));
    assert.ok(waivedGuards.has('G4'), JSON.stringify(waivedJson.regression_overrides));

    // 2. Per-judgment allow_shrink: true waives G4 ONLY (succeeds on single judgment shrink, fails closed on G1 or G2)
    const perJOkPath = path.join(dir, 'per-j-ok.patch.json');
    fs.writeFileSync(perJOkPath, JSON.stringify({
      format: 'kdna.draft-patch/1.1',
      version: '1.0.1',
      operations: [{
        op: 'update',
        id: 'j:01',
        allow_shrink: true,
        set: {
          statement: 'Concise gate 1 verification rule.',
          reasons: [],
        },
      }],
    }, null, 2));
    const perJOkRun = runCli([
      'draft-patch', draftPath, '--patch', perJOkPath, '--output', path.join(dir, 'per-j-ok.out.json'), '--json',
    ]);
    assert.equal(perJOkRun.status, 0, perJOkRun.stdout + perJOkRun.stderr);

    const perJWithG1G2Path = path.join(dir, 'per-j-still-blocked.patch.json');
    fs.writeFileSync(perJWithG1G2Path, JSON.stringify({
      format: 'kdna.draft-patch/1.1',
      operations: [
        {
          op: 'update',
          id: 'j:01',
          allow_shrink: true,
          set: { statement: 'Concise gate 1 verification rule.', reasons: [] },
        },
        { op: 'remove', id: 'j:10' },
      ],
      remove_relationships: ['rel:conflict-01-02'],
    }, null, 2));
    const perJBlocked = runCli([
      'draft-patch', draftPath, '--patch', perJWithG1G2Path, '--output', path.join(dir, 'per-j-blocked.out.json'), '--json',
    ]);
    assert.equal(perJBlocked.status, 1);
    const perJBlockedJson = JSON.parse(perJBlocked.stdout);
    assert.equal(perJBlockedJson.code, 'KDNA_PATCH_REGRESSION_GUARD');
    const stillGuards = new Set(perJBlockedJson.violations.map(v => v.guard));
    assert.ok(stillGuards.has('G1') && stillGuards.has('G2'));
    assert.equal(stillGuards.has('G4'), false);

    // 3. --max-shrink-pct 70 adjusts G4/G5 threshold; invalid --max-shrink-pct 150 fails exit 2 with KDNA_ARGUMENT_INVALID
    const shrink55PatchPath = path.join(dir, 'shrink55.patch.json');
    fs.writeFileSync(shrink55PatchPath, JSON.stringify({
      format: 'kdna.draft-patch/1.1',
      version: '1.0.2',
      operations: [{
        op: 'update',
        id: 'j:01',
        set: {
          statement: 'Before advancing release gate 1 into production, capture verification artifacts and confirm rollback readiness.',
          reasons: ['Prevents silent regressions.'],
        },
      }],
    }, null, 2));

    // Blocked at default 40%
    const blockedAt40 = runCli([
      'draft-patch', draftPath, '--patch', shrink55PatchPath, '--output', path.join(dir, 'blocked40.out.json'), '--json',
    ]);
    assert.equal(blockedAt40.status, 1);
    assert.equal(JSON.parse(blockedAt40.stdout).code, 'KDNA_PATCH_REGRESSION_GUARD');

    // Allowed at --max-shrink-pct 70
    const okAt70 = runCli([
      'draft-patch', draftPath, '--patch', shrink55PatchPath, '--output', path.join(dir, 'ok70.out.json'),
      '--max-shrink-pct', '70', '--json',
    ]);
    assert.equal(okAt70.status, 0, okAt70.stdout + okAt70.stderr);
    assert.equal(JSON.parse(okAt70.stdout).shrink_audit.max_shrink_pct, 70);

    // Invalid --max-shrink-pct 150 -> exit 2, KDNA_ARGUMENT_INVALID
    const invalidPct = runCli([
      'draft-patch', draftPath, '--patch', shrink55PatchPath, '--dry-run', '--max-shrink-pct', '150', '--json',
    ]);
    assert.equal(invalidPct.status, 2, invalidPct.stdout + invalidPct.stderr);
    assert.equal(JSON.parse(invalidPct.stdout).code, 'KDNA_ARGUMENT_INVALID');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 4.5 Test 7: --dry-run enforces strict zero disk writes (standalone, existing --output, --in-place) and renders human dry-run summary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-patch-t7-'));
  try {
    const baseDraft = makeSurgicalDraft();
    const draftPath = path.join(dir, 'live.draft.json');
    const patchPath = path.join(dir, 'minor.patch.json');
    const existingOutPath = path.join(dir, 'existing-out.json');
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2));
    fs.writeFileSync(patchPath, JSON.stringify({
      format: 'kdna.draft-patch/1.1',
      version: '1.0.1',
      operations: [{
        op: 'update',
        id: 'j:01',
        append_misuse: ['Do not ignore staging lock timings during rollback rehearsals.'],
      }],
    }, null, 2));
    fs.writeFileSync(existingOutPath, '{"sentinel":"do-not-touch"}\n');

    // 1. Standalone --dry-run (no --output / --in-place)
    const standalone = runCli(['draft-patch', draftPath, '--patch', patchPath, '--dry-run', '--json']);
    assert.equal(standalone.status, 0, standalone.stdout + standalone.stderr);
    const standaloneJson = JSON.parse(standalone.stdout);
    assert.equal(standaloneJson.status, 'dry_run');
    assert.equal(standaloneJson.written, false);
    assert.equal(standaloneJson.action_authorized, false);
    assert.deepEqual(standaloneJson.changed_judgment_ids, ['j:01']);
    assert.ok(Array.isArray(standaloneJson.field_changes) && standaloneJson.field_changes.length >= 1);
    assert.ok(standaloneJson.shrink_audit && typeof standaloneJson.shrink_audit === 'object');

    // 2. --dry-run with existing --output file: mtime & SHA-256 unchanged, zero temp files
    const outStatBefore = fs.statSync(existingOutPath);
    const outHashBefore = sha256File(existingOutPath);
    const withOut = runCli(['draft-patch', draftPath, '--patch', patchPath, '--output', existingOutPath, '--dry-run', '--json']);
    assert.equal(withOut.status, 0, withOut.stdout + withOut.stderr);
    const withOutJson = JSON.parse(withOut.stdout);
    assert.equal(withOutJson.status, 'dry_run');
    assert.equal(withOutJson.written, false);
    assert.equal(fs.statSync(existingOutPath).mtimeMs, outStatBefore.mtimeMs);
    assert.equal(sha256File(existingOutPath), outHashBefore);

    // 3. --dry-run with --in-place: target mtime & SHA-256 unchanged, zero temp files
    const inPlaceStatBefore = fs.statSync(draftPath);
    const inPlaceHashBefore = sha256File(draftPath);
    const withInPlace = runCli(['draft-patch', draftPath, '--patch', patchPath, '--in-place', '--dry-run', '--json']);
    assert.equal(withInPlace.status, 0, withInPlace.stdout + withInPlace.stderr);
    const withInPlaceJson = JSON.parse(withInPlace.stdout);
    assert.equal(withInPlaceJson.status, 'dry_run');
    assert.equal(withInPlaceJson.written, false);
    assert.equal(fs.statSync(draftPath).mtimeMs, inPlaceStatBefore.mtimeMs);
    assert.equal(sha256File(draftPath), inPlaceHashBefore);

    // Zero stray .kdna-* temp files left behind
    const leftoverTemps = fs.readdirSync(dir).filter(f => f.includes('.kdna-'));
    assert.deepEqual(leftoverTemps, []);

    // 4. --format human renders dry-run summary
    const humanDry = runCli(['draft-patch', draftPath, '--patch', patchPath, '--dry-run', '--format', 'human']);
    assert.equal(humanDry.status, 0, humanDry.stdout + humanDry.stderr);
    assert.match(humanDry.stdout, /Dry-run kdna\.draft\/1 patch/);
    assert.match(humanDry.stdout, /written=false/);
    assert.match(humanDry.stdout, /Shrink audit:/);
    assert.match(humanDry.stdout, /No files were written \(--dry-run\)\./);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 4.5 Test 8: kdna.draft-patch/1 and kdna.proposal/1.0.0 stay backward compatible while enforcing G1-G5 by default', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-p1a-patch-t8-'));
  try {
    const baseDraft = makeTenJudgmentDraft();
    const draftPath = path.join(dir, 'compat.draft.json');
    fs.writeFileSync(draftPath, JSON.stringify(baseDraft, null, 2));

    // 1a. kdna.draft-patch/1 clean additive patch succeeds
    const v1OkPatch = path.join(dir, 'v1-ok.patch.json');
    fs.writeFileSync(v1OkPatch, JSON.stringify({
      format: 'kdna.draft-patch/1',
      version: '1.0.1',
      operations: [{
        op: 'update',
        id: 'j:01',
        append_boundaries: ['Also excludes read-only analytics shadow clusters.'],
      }],
    }, null, 2));
    const v1OkRun = runCli([
      'draft-patch', draftPath, '--patch', v1OkPatch, '--output', path.join(dir, 'v1-ok.out.json'), '--json',
    ]);
    assert.equal(v1OkRun.status, 0, v1OkRun.stdout + v1OkRun.stderr);
    assert.equal(JSON.parse(v1OkRun.stdout).status, 'saved');

    // 1b. kdna.draft-patch/1 shrinking/brake-dropping patch is STILL blocked by G1-G5 by default
    const v1ShrinkPatch = path.join(dir, 'v1-shrink.patch.json');
    fs.writeFileSync(v1ShrinkPatch, JSON.stringify({
      format: 'kdna.draft-patch/1',
      version: '1.0.2',
      operations: [{ op: 'remove', id: 'j:10' }],
    }, null, 2));
    const v1Blocked = runCli([
      'draft-patch', draftPath, '--patch', v1ShrinkPatch, '--output', path.join(dir, 'v1-blocked.out.json'), '--json',
    ]);
    assert.equal(v1Blocked.status, 1);
    assert.equal(JSON.parse(v1Blocked.stdout).code, 'KDNA_PATCH_REGRESSION_GUARD');

    // 2a. kdna.proposal/1.0.0 clean additive proposal applies cleanly
    const digest = 'sha256:' + 'a'.repeat(64);
    const propOkPath = path.join(dir, 'prop-ok.json');
    fs.writeFileSync(propOkPath, JSON.stringify({
      schema: 'kdna.proposal/1.0.0',
      proposal_id: 'prop:compat-ok-01',
      created_at: '2026-12-26T10:00:00Z',
      base_asset: {
        asset_id: 'asset:forge-forensic-10j',
        asset_uid: 'uid:forge-forensic-10j',
        asset_version: '1.0.0',
        artifact_digest: digest,
      },
      provenance: {
        source_label: 'agent_suggested',
        trace_id: 'trace:compat-01',
        event_ids: ['ev-1'],
        generator: 'phase1a-test',
      },
      auto_apply_allowed: false,
      target_version: '1.0.1',
      summary: 'Append observed boundary from incident review',
      rationale: 'Preserves full existing prose while recording new edge case.',
      operations: [{
        op: 'update',
        id: 'j:01',
        append_boundaries: ['Waived only for isolated shadow replay environments.'],
      }],
    }, null, 2));
    const propOkRun = runCli([
      'draft-patch', draftPath, '--patch', propOkPath, '--output', path.join(dir, 'prop-ok.out.json'), '--json',
    ]);
    assert.equal(propOkRun.status, 0, propOkRun.stdout + propOkRun.stderr);
    const propOkJson = JSON.parse(propOkRun.stdout);
    assert.equal(propOkJson.status, 'saved');
    assert.equal(propOkJson.applied_proposal_id, 'prop:compat-ok-01');

    // 2b. kdna.proposal/1.0.0 shrinking proposal is STILL blocked by G1-G5 by default
    const propShrinkPath = path.join(dir, 'prop-shrink.json');
    fs.writeFileSync(propShrinkPath, JSON.stringify({
      schema: 'kdna.proposal/1.0.0',
      proposal_id: 'prop:compat-shrink-02',
      created_at: '2026-12-26T10:05:00Z',
      base_asset: {
        asset_id: 'asset:forge-forensic-10j',
        asset_uid: 'uid:forge-forensic-10j',
        asset_version: '1.0.0',
        artifact_digest: digest,
      },
      provenance: {
        source_label: 'agent_suggested',
        trace_id: 'trace:compat-02',
        event_ids: ['ev-2'],
        generator: 'phase1a-test',
      },
      auto_apply_allowed: false,
      target_version: '1.0.2',
      summary: 'Attempt silent body shrinkage via proposal envelope',
      rationale: 'Negative guard check.',
      operations: [{
        op: 'update',
        id: 'j:01',
        changes: {
          statement: 'Verify gate 1.',
          reasons: [],
        },
      }],
    }, null, 2));
    const propBlocked = runCli([
      'draft-patch', draftPath, '--patch', propShrinkPath, '--output', path.join(dir, 'prop-blocked.out.json'), '--json',
    ]);
    assert.equal(propBlocked.status, 1, propBlocked.stdout + propBlocked.stderr);
    assert.equal(JSON.parse(propBlocked.stdout).code, 'KDNA_PATCH_REGRESSION_GUARD');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
