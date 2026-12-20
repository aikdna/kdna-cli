'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const allow = require('../release-surface/npm-file-allowlist.json').files;
assert.deepEqual([...pkg.files, 'package.json'].sort(), [...allow].sort());
assert.notEqual(pkg.private, true, 'stable artifact path: package must not be private');
assert.deepEqual(pkg.dependencies, {'@aikdna/kdna-core':'0.37.18','@aikdna/kdna-read':'0.13.12'});
assert.deepEqual(pkg.exports, {'.':'./src/public-cli.js','./draft':'./src/draft.js','./diff':'./src/diff.js','./lint-core':'./src/lint-core.js','./sidecars':'./src/sidecars.js','./extract-trace':'./src/extract-trace.js','./package.json':'./package.json'});
const sourceFiles = [];
for (const entry of fs.readdirSync(path.join(root, 'src'), { withFileTypes: true })) {
  if (entry.isDirectory()) {
    // The current repository retains this empty historical directory.
    assert.equal(entry.name, 'cmds');
    assert.deepEqual(fs.readdirSync(path.join(root, 'src', entry.name)), []);
  } else {
    assert.equal(entry.isFile(), true, 'No source symlinks or special entries');
    sourceFiles.push(entry.name);
  }
}
assert.deepEqual(sourceFiles.sort(), ['activate.js', 'authored-input.js', 'cli.js', 'diff.js', 'draft.js', 'extract-trace.js', 'human.js', 'lint-core.js', 'password-sources.js', 'protect.js', 'public-cli.js', 'pull.js', 'resolve.js', 'sidecars.js', 'source-input.js', 'test-suite.js']);
if (process.argv[2]) {
  const packed = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  assert.equal(packed.length, 1);
  assert.deepEqual(packed[0].files.map(f=>f.path).sort(), [...allow].sort());
}
console.log('Current CLI source/package allowlist MATCH; no publication asserted.');
