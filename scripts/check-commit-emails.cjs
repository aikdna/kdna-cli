#!/usr/bin/env node
'use strict';

/**
 * Commit author/committer email hygiene guard for newly introduced commits.
 *
 * Blocks personal consumer email domains (qq.com, gmail.com, 163.com, etc.) on
 * new pull_request / push commit ranges without retroactively failing on
 * historical commits.
 */

const { execFileSync } = require('node:child_process');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SHA_RE = /^[0-9a-f]{40}$/u;
const ZERO_SHA = '0'.repeat(40);

const BLOCKED_PERSONAL_EMAIL_DOMAINS = new Set([
  'qq.com',
  'vip.qq.com',
  'foxmail.com',
  'gmail.com',
  'googlemail.com',
  '163.com',
  '126.com',
  'yeah.net',
  'sina.com',
  'sina.cn',
  'sohu.com',
  'aliyun.com',
  '139.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'yahoo.co.jp',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'aol.com',
  'yandex.com',
  'mail.com',
  'gmx.com',
  'fastmail.com',
]);

function evaluateCommitEmail(rawEmail) {
  const email = String(rawEmail || '').trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1 || /\s/u.test(email)) {
    return { ok: false, reason: 'invalid_email', email };
  }
  const domain = email.slice(at + 1);
  if (BLOCKED_PERSONAL_EMAIL_DOMAINS.has(domain)) {
    return { ok: false, reason: `blocked_personal_domain:${domain}`, email };
  }
  return { ok: true, email };
}

function verifyCommitEmailLines(lines) {
  const failures = [];
  for (const rawLine of lines) {
    const line = String(rawLine || '').trim();
    if (!line) continue;
    const [sha, authorEmail, committerEmail] = line.split('\t');
    for (const [role, email] of [
      ['author', authorEmail],
      ['committer', committerEmail],
    ]) {
      const verdict = evaluateCommitEmail(email);
      if (!verdict.ok) {
        failures.push({ sha, role, email: verdict.email, reason: verdict.reason });
      }
    }
  }
  return failures;
}

function runGit(args, cwd = REPO_ROOT) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commitExists(ref, cwd = REPO_ROOT) {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function resolveCommitRange(argv = process.argv.slice(2), env = process.env, cwd = REPO_ROOT) {
  if (argv.length >= 2 && SHA_RE.test(argv[0]) && SHA_RE.test(argv[1])) {
    return `${argv[0]}..${argv[1]}`;
  }
  if (argv[0]) {
    return argv[0];
  }
  const eventName = env.GITHUB_EVENT_NAME || '';
  if (
    eventName === 'pull_request' &&
    SHA_RE.test(env.PR_BASE_SHA || '') &&
    SHA_RE.test(env.PR_HEAD_SHA || '')
  ) {
    return `${env.PR_BASE_SHA}..${env.PR_HEAD_SHA}`;
  }
  if (eventName === 'push') {
    const before = env.PUSH_BEFORE_SHA || '';
    const after = env.GITHUB_SHA || 'HEAD';
    if (SHA_RE.test(before) && before !== ZERO_SHA && commitExists(before, cwd)) {
      return `${before}..${after}`;
    }
    if (commitExists('origin/main', cwd) && commitExists(after, cwd)) {
      const base = runGit(['merge-base', 'origin/main', after], cwd);
      if (base && base !== after) {
        return `${base}..${after}`;
      }
    }
    if (commitExists(`${after}^`, cwd)) {
      return `${after}^..${after}`;
    }
    return `${after} -n 1`;
  }
  if (commitExists('HEAD^', cwd)) {
    return 'HEAD^..HEAD';
  }
  return 'HEAD -n 1';
}

function checkGitRange(rangeSpec, cwd = REPO_ROOT) {
  const args = ['log', '--format=%H%x09%ae%x09%ce'];
  if (rangeSpec.endsWith(' -n 1')) {
    args.push('-n', '1', rangeSpec.slice(0, -5));
  } else {
    args.push(rangeSpec);
  }
  const output = runGit(args, cwd);
  const lines = output ? output.split(/\r?\n/u).filter(Boolean) : [];
  const failures = verifyCommitEmailLines(lines);
  return { checkedCount: lines.length, failures, rangeSpec };
}

if (require.main === module) {
  try {
    const rangeSpec = resolveCommitRange();
    const { checkedCount, failures } = checkGitRange(rangeSpec);
    if (failures.length > 0) {
      for (const failure of failures) {
        console.error(
          `Commit email rejected: ${failure.sha} ${failure.role} <${failure.email}> (${failure.reason}). ` +
            'Use a GitHub noreply address (*@users.noreply.github.com) or an org email (@aikdna.com).',
        );
      }
      process.exitCode = 1;
    } else {
      console.log(`Commit email hygiene verified for ${checkedCount} commit(s) in range ${rangeSpec}.`);
    }
  } catch (error) {
    console.error(`Commit email check failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  BLOCKED_PERSONAL_EMAIL_DOMAINS,
  checkGitRange,
  evaluateCommitEmail,
  resolveCommitRange,
  verifyCommitEmailLines,
};
