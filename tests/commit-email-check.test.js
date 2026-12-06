'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluateCommitEmail,
  resolveCommitRange,
  verifyCommitEmailLines,
} = require('../scripts/check-commit-emails.cjs');

test('commit email check allows GitHub noreply, org, and non-personal domains', () => {
  for (const email of [
    '283974009+aikdna@users.noreply.github.com',
    'noreply@github.com',
    'team@aikdna.com',
    'contributor@example.com',
  ]) {
    assert.equal(evaluateCommitEmail(email).ok, true, email);
  }
  const sha = 'a'.repeat(40);
  assert.deepEqual(
    verifyCommitEmailLines([`${sha}\t283974009+aikdna@users.noreply.github.com\tnoreply@github.com`]),
    [],
  );
});

for (const blocked of [
  '123456@qq.com',
  'author@gmail.com',
  'author@163.com',
  'author@126.com',
  'author@foxmail.com',
  'author@icloud.com',
  'author@outlook.com',
  'author@hotmail.com',
  'not-an-email',
]) {
  test(`commit email check rejects blocked personal or invalid author email: ${blocked}`, () => {
    assert.equal(evaluateCommitEmail(blocked).ok, false);
    const sha = 'b'.repeat(40);
    const failures = verifyCommitEmailLines([
      `${sha}\t${blocked}\t283974009+aikdna@users.noreply.github.com`,
    ]);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].role, 'author');
  });
}

test('commit email check rejects personal committer email even when author email is clean', () => {
  const sha = 'c'.repeat(40);
  const failures = verifyCommitEmailLines([
    `${sha}\t283974009+aikdna@users.noreply.github.com\tperson@qq.com`,
  ]);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].role, 'committer');
  assert.equal(failures[0].reason, 'blocked_personal_domain:qq.com');
});

test('resolveCommitRange scopes pull_request events strictly to PR base..head', () => {
  const base = '1'.repeat(40);
  const head = '2'.repeat(40);
  assert.equal(
    resolveCommitRange([], {
      GITHUB_EVENT_NAME: 'pull_request',
      PR_BASE_SHA: base,
      PR_HEAD_SHA: head,
    }),
    `${base}..${head}`,
  );
  assert.equal(resolveCommitRange([base, head], {}), `${base}..${head}`);
});
