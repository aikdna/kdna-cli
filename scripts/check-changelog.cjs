#!/usr/bin/env node
'use strict';
/*
 * Release hygiene gate:
 *   1. Ensures the current stable package.json version and every bare SemVer
 *      git release tag (>= 0.40.0) has a corresponding `## <version>` section
 *      in CHANGELOG.md so no tagged release is silently omitted.
 *   2. Provides SemVer-base monotonicity checking so a prerelease tag and a
 *      stable tag (or two tags) sharing the same MAJOR.MINOR.PATCH base cannot
 *      silently span incompatible read-contract lines.
 *
 * usage: node scripts/check-changelog.cjs [--root <dir>] [--tag <semver>]
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BARE_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const ANY_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/u;
const HEADING_RE = /^##\s+v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?)\b/gmu;

function parseSemverTuple(ver) {
  const m = BARE_SEMVER.exec(String(ver || '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function semverGte(a, b) {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (!ta || !tb) return false;
  for (let i = 0; i < 3; i++) {
    if (ta[i] !== tb[i]) return ta[i] > tb[i];
  }
  return true;
}

function semverBase(version) {
  const m = ANY_SEMVER.exec(String(version || '').trim());
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

function extractDocumentedVersions(changelogText) {
  const versions = new Set();
  for (const match of String(changelogText || '').matchAll(HEADING_RE)) {
    versions.add(match[1]);
  }
  return versions;
}

function readGitTags(root) {
  try {
    const out = execFileSync('git', ['-C', root, 'tag', '-l'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    return out.split('\n').map(s => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Checks that no two releases sharing the same MAJOR.MINOR.PATCH base declare
 * incompatible read-contract versions (for example a prerelease on 0.6.4 and a
 * final release with the same base on 0.7.0-candidate).
 * @param {Array<{version: string, read_contract: string}>} records
 */
function checkSemverBaseMonotonicity(records) {
  const byBase = new Map();
  const failures = [];
  for (const rec of (records ?? [])) {
    if (!rec || typeof rec.version !== 'string' || typeof rec.read_contract !== 'string') continue;
    const base = semverBase(rec.version);
    if (!base) continue;
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push({ version: rec.version, read_contract: rec.read_contract });
  }
  for (const [base, entries] of byBase.entries()) {
    const contracts = [...new Set(entries.map(e => e.read_contract))];
    if (contracts.length > 1) {
      failures.push(
        `SemVer base ${base} spans incompatible read contracts (${contracts.join(' vs ')}): ` +
          entries.map(e => `${e.version}@${e.read_contract}`).join(', '),
      );
    }
  }
  return failures;
}

function checkChangelog({ root, tags = null, requireTag = null, minCheckedVersion = '0.40.0' }) {
  const pkgPath = path.join(root, 'package.json');
  const changelogPath = path.join(root, 'CHANGELOG.md');
  const failures = [];
  if (!fs.existsSync(changelogPath)) {
    return { failures: ['CHANGELOG.md is missing'], documented: new Set(), checkedTags: [] };
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const documented = extractDocumentedVersions(fs.readFileSync(changelogPath, 'utf8'));

  if (BARE_SEMVER.test(pkg.version) && !documented.has(pkg.version)) {
    failures.push(`package.json version ${pkg.version} is not documented in CHANGELOG.md`);
  }
  if (requireTag && !documented.has(requireTag)) {
    failures.push(`release tag ${requireTag} is not documented in CHANGELOG.md`);
  }
  const tagList = Array.isArray(tags) ? tags : readGitTags(root);
  const checkedTags = tagList.filter(t => BARE_SEMVER.test(t) && semverGte(t, minCheckedVersion)).sort();
  for (const tag of checkedTags) {
    if (!documented.has(tag)) {
      failures.push(`tagged release ${tag} is missing a "## ${tag}" section in CHANGELOG.md`);
    }
  }
  return { failures, documented, checkedTags };
}

function main(argv) {
  let root = path.resolve(__dirname, '..');
  let requireTag = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root' && i + 1 < argv.length) {
      root = path.resolve(argv[++i]);
    } else if (arg === '--tag' && i + 1 < argv.length) {
      requireTag = argv[++i];
    } else {
      console.error(`check-changelog: unknown argument ${arg}`);
      return 2;
    }
  }
  const { failures, checkedTags } = checkChangelog({ root, requireTag });
  if (failures.length > 0) {
    for (const f of failures) console.error(`CHANGELOG FAIL: ${f}`);
    return 1;
  }
  console.log(`Changelog hygiene MATCH: package version and ${checkedTags.length} release tag(s) documented in CHANGELOG.md.`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = {
  extractDocumentedVersions,
  checkSemverBaseMonotonicity,
  checkChangelog,
  semverBase,
};
