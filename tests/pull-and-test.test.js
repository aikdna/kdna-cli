'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { Readable, Writable } = require('node:stream');

const { run } = require('../src/public-cli.js');
const {
  parsePullTarget,
  validatePullTransportUrl,
  classifyResolvedIpAddress,
  resolveAndValidateRemoteAddresses,
  createPinnedLookup,
  pullAsset,
  normalizeSpdxLicense,
  validateHubReleaseUrl,
} = require('../src/pull.js');
const { buildJudgmentCorpusMap } = require('../src/test-suite.js');

async function invoke(argv, { input = '' } = {}) {
  const chunks = [];
  const stdout = new Writable({
    write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
  });
  const stdin = Readable.from(typeof input === 'string' ? (input ? [Buffer.from(input, 'utf8')] : []) : input);
  const code = await run(argv, stdout, stdin);
  const text = Buffer.concat(chunks).toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { code, text, json };
}

function sha256Hex(filePathOrBuf) {
  const bytes = Buffer.isBuffer(filePathOrBuf) ? filePathOrBuf : fs.readFileSync(filePathOrBuf);
  return createHash('sha256').update(bytes).digest('hex');
}

function makeRichDraft({
  slug = 'ci-gate-work',
  ownerLabel = 'Test Team',
  version = '1.2.0',
  includeConflictEdge = true,
} = {}) {
  const relationships = [
    {
      kind: 'qualify',
      from: 'j:qualify-brake',
      to: 'j:primary',
      statement: 'j:qualify-brake qualifies j:primary with mandatory rollout ceiling.',
    },
    {
      kind: 'support',
      from: 'j:support-evidence',
      to: 'j:primary',
      statement: 'j:support-evidence supports j:primary with deterministic telemetry.',
    },
  ];
  if (includeConflictEdge) {
    relationships.push({
      kind: 'conflict',
      from: 'j:conflict-brake',
      to: 'j:primary',
      statement: 'j:conflict-brake halts automatic rollout whenever an active incident SEV-1 is open.',
    });
  }
  return {
    format: 'kdna.draft/1',
    asset: {
      id: slug,
      asset_uid: `uid:${slug}`,
      version,
      language: 'en',
      title: 'CI Gate & Brake Closure Demo',
      summary: 'Synthetic asset for pull and deterministic suite regression tests.',
      license: { identifier: 'Apache-2.0' },
    },
    highest_question: 'When must automated deployment halt on brake edges?',
    scope: 'Applies to automated CI/CD release decisions.',
    boundaries: ['Does not override manual incident commander sign-off.'],
    misuse: ['Do not bypass mandatory brake closure checks in production CI.'],
    actors: [{ id: 'author', name: ownerLabel }],
    judgments: [
      {
        id: 'j:primary',
        focus: 'When should automated deployment be gated on deterministic closure checks?',
        statement: 'Require deterministic verification before promoting release artifacts.',
        applies_when: 'Evaluating a release candidate in CI.',
        reasons: ['Prevents unverified mutations from reaching production traffic.'],
        boundaries: ['Never skip SHA-256 verification on pulled containers.'],
        example: {
          summary: 'Counterexample when digest verification was skipped',
          context: 'A truncated artifact bypassed checksum validation.',
          input: 'Corrupt container bytes with stale cache tag',
          application: 'Refused at admission gate before atomic swap',
          result: 'Deployment aborted cleanly without corrupting live target',
        },
        method: {
          term: 'observation',
          summary: 'Observed corrupt cache payloads during CI artifact staging.',
        },
      },
      {
        id: 'j:qualify-brake',
        focus: 'How should canary traffic ceilings be enforced before full promotion?',
        statement: 'Cap initial rollout at 5% traffic until error budget holds.',
        applies_when: 'Promoting a validated artifact to production.',
        reasons: ['Limits blast radius of unseen runtime regressions.'],
        boundaries: ['Emergency security hotfix may accelerate with incident lead sign-off.'],
        method: {
          term: 'experience',
          summary: 'Unbounded 100% flips amplified edge-case failures.',
        },
      },
      {
        id: 'j:support-evidence',
        focus: 'What deterministic post-build digest evidence must be collected?',
        statement: 'Record immutable SHA-256 and IR digest receipts per release.',
        applies_when: 'Building a release artifact.',
        reasons: ['Enables reproducible verification across offline hosts.'],
        boundaries: ['Receipts do not replace runtime health probes.'],
        method: {
          term: 'observation',
          summary: 'Digest receipts eliminated drift across build hosts.',
        },
      },
      {
        id: 'j:conflict-brake',
        focus: 'When must automated promotion halt during an active SEV-1 incident?',
        statement: 'Block all non-hotfix promotions while an active SEV-1 incident is open.',
        applies_when: 'An active SEV-1 incident banner is present.',
        reasons: ['Concurrent changes obscure root-cause isolation during outages.'],
        boundaries: ['Targeted SEV-1 mitigation patches remain permitted.'],
        method: {
          term: 'experience',
          summary: 'Background deploys prolonged prior SEV-1 recovery.',
        },
      },
    ],
    relationships,
  };
}

function startLocalServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise(res => server.close(() => res())),
      });
    });
    server.on('error', reject);
  });
}

test('kdna pull: happy path (<owner>/<slug> & <slug>), fail-closed digest/corrupt/ambiguous/symlink/transport guards, and temp cleanup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-pull-test-'));
  let srv = null;
  try {
    const draftPath = path.join(dir, 'work.draft.json');
    const sourceKdna = path.join(dir, 'source.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(makeRichDraft({ slug: 'code-review-system', version: '1.0.2' }), null, 2));
    const created = await invoke(['create', '--draft', draftPath, '--output', sourceKdna, '--allow-create']);
    assert.equal(created.code, 0, created.text);
    const validBytes = fs.readFileSync(sourceKdna);
    const validSha = sha256Hex(validBytes);

    const corruptBytes = Buffer.from('not-a-valid-kdna-zip-container');
    const corruptSha = sha256Hex(corruptBytes);

    const assetsByPath = {
      '/aikdna/code-review.en.kdna': validBytes,
      '/aikdna/code-review.zh.kdna': validBytes,
      '/fallback/code-review.en.kdna': validBytes,
      '/corrupt.kdna': corruptBytes,
    };

    const makeIndex = (baseUrl) => ({
      schema: 'kdna.hub.index/1',
      site: baseUrl,
      generated_at: '2026-12-12T00:00:00Z',
      count: 4,
      assets: [
        {
          owner: 'aikdna',
          slug: 'code-review-system',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'kdna-code-review-system-1.0.2.en.kdna',
              url: `${baseUrl}/aikdna/code-review.en.kdna`,
              sha256: validSha,
              size_bytes: validBytes.length,
            },
            {
              lang: 'zh-CN',
              filename: 'kdna-code-review-system-1.0.2.zh-CN.kdna',
              url: `${baseUrl}/aikdna/code-review.zh.kdna`,
              sha256: validSha,
              size_bytes: validBytes.length,
            },
          ],
        },
        {
          owner: 'aikdna',
          slug: 'shared-slug',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'shared-aikdna.kdna',
              url: `${baseUrl}/aikdna/code-review.en.kdna`,
              sha256: validSha,
              size_bytes: validBytes.length,
            },
          ],
        },
        {
          owner: 'community',
          slug: 'shared-slug',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'shared-community.kdna',
              url: `${baseUrl}/aikdna/code-review.en.kdna`,
              sha256: validSha,
              size_bytes: validBytes.length,
            },
          ],
        },
        {
          owner: 'aikdna',
          slug: 'bad-digest',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'bad-digest.kdna',
              url: `${baseUrl}/aikdna/code-review.en.kdna`,
              sha256: '0'.repeat(64),
              size_bytes: validBytes.length,
            },
          ],
        },
        {
          owner: 'aikdna',
          slug: 'missing-digest',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'missing-digest.kdna',
              url: `${baseUrl}/aikdna/code-review.en.kdna`,
            },
          ],
        },
        {
          owner: 'aikdna',
          slug: 'corrupt-container',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'corrupt.kdna',
              url: `${baseUrl}/corrupt.kdna`,
              sha256: corruptSha,
              size_bytes: corruptBytes.length,
            },
          ],
        },
        {
          owner: 'aikdna',
          slug: 'traversal-name',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: '../escape.kdna',
              url: `${baseUrl}/aikdna/code-review.en.kdna`,
              sha256: validSha,
              size_bytes: validBytes.length,
            },
          ],
        },
        {
          owner: 'aikdna',
          slug: 'http-404',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'not-found.kdna',
              url: `${baseUrl}/does-not-exist.kdna`,
              sha256: validSha,
              size_bytes: validBytes.length,
            },
          ],
        },
        {
          owner: 'aikdna',
          slug: 'fallback-work',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'fallback-work.kdna',
              url: `${baseUrl}/primary-503`,
              github_fallback_url: `${baseUrl}/fallback/code-review.en.kdna`,
              sha256: validSha,
              size_bytes: validBytes.length,
            },
          ],
        },
        {
          owner: 'aikdna',
          slug: 'insecure-redirect',
          asset_id: 'asset:code-review-system',
          version: '1.0.2',
          status: 'active',
          editions: [
            {
              lang: 'en',
              filename: 'redirect.kdna',
              url: `${baseUrl}/redirect-remote-http`,
              sha256: validSha,
              size_bytes: validBytes.length,
            },
          ],
        },
      ],
    });

    srv = await startLocalServer((req, res) => {
      if (req.url === '/index.json') {
        const body = JSON.stringify(makeIndex(srv.baseUrl));
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
        res.end(body);
        return;
      }
      if (req.url === '/redirect-remote-http') {
        res.writeHead(302, { location: 'http://example.com/evil.kdna' });
        res.end();
        return;
      }
      if (req.url === '/primary-503') {
        res.writeHead(503);
        res.end('Upstream Unavailable');
        return;
      }
      const payload = assetsByPath[req.url];
      if (payload) {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length });
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    const outDir = path.join(dir, 'pulled');
    fs.mkdirSync(outDir);

    // 1. Happy path: <owner>/<slug> into --dir with --version and --lang
    const okOwner = await invoke([
      'pull', 'aikdna/code-review-system',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--version', '1.0.2',
      '--lang', 'zh-CN',
      '--dir', outDir,
    ]);
    assert.equal(okOwner.code, 0, okOwner.text);
    assert.equal(okOwner.json.status, 'pulled');
    assert.equal(okOwner.json.verified.sha256_match, true);
    assert.equal(okOwner.json.verified.container_admitted, true);
    assert.equal(okOwner.json.verified.judgment_count, 4);
    assert.equal(okOwner.json.asset.lang, 'zh-CN');
    const pulledZh = path.join(outDir, 'kdna-code-review-system-1.0.2.zh-CN.kdna');
    assert.equal(fs.existsSync(pulledZh), true);
    assert.equal(sha256Hex(pulledZh), validSha);

    // 2. Happy path: unambiguous <slug> with --out and --format human
    const explicitOut = path.join(outDir, 'explicit.kdna');
    const okSlug = await invoke([
      'pull', 'code-review-system',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--out', explicitOut,
      '--format', 'human',
    ]);
    assert.equal(okSlug.code, 0, okSlug.text);
    assert.match(okSlug.text, /Pulled aikdna\/code-review-system@1\.0\.2/);
    assert.match(okSlug.text, /sha256_match=true, container_admitted=true/);
    assert.equal(sha256Hex(explicitOut), validSha);

    // 3. Offline file:// index URL happy path
    const localIndexDir = path.join(dir, 'local-hub');
    fs.mkdirSync(localIndexDir);
    fs.copyFileSync(sourceKdna, path.join(localIndexDir, 'local-work.kdna'));
    const localIndexPath = path.join(localIndexDir, 'index.json');
    fs.writeFileSync(localIndexPath, JSON.stringify({
      schema: 'kdna.hub.index/1',
      assets: [{
        owner: 'aikdna',
        slug: 'local-work',
        asset_id: 'asset:code-review-system',
        version: '1.0.2',
        editions: [{
          lang: 'en',
          filename: 'local-work.kdna',
          url: './local-work.kdna',
          sha256: validSha,
          size_bytes: validBytes.length,
        }],
      }],
    }));
    const localOut = path.join(outDir, 'from-file-index.kdna');
    const okFileIdx = await invoke([
      'pull', 'local-work',
      '--index-url', pathToFileURL(localIndexPath).toString(),
      '--out', localOut,
    ]);
    assert.equal(okFileIdx.code, 0, okFileIdx.text);
    assert.equal(sha256Hex(localOut), validSha);

    // 4. Ambiguous slug across owners fails explicitly
    const ambig = await invoke([
      'pull', 'shared-slug',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(ambig.code, 1);
    assert.equal(ambig.json.code, 'KDNA_PULL_AMBIGUOUS');
    assert.equal(ambig.json.candidates.length, 2);

    // 5. Missing digest in index fails closed
    const missingDig = await invoke([
      'pull', 'aikdna/missing-digest',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(missingDig.code, 1);
    assert.equal(missingDig.json.code, 'KDNA_PULL_DIGEST_MISSING');

    // 6. SHA-256 mismatch fails closed, cleans temp files, and leaves existing target untouched!
    const protectedTarget = path.join(outDir, 'precious-existing.kdna');
    fs.writeFileSync(protectedTarget, 'ORIGINAL_GOOD_BYTES');
    const badSha = await invoke([
      'pull', 'aikdna/bad-digest',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--out', protectedTarget,
    ]);
    assert.equal(badSha.code, 1);
    assert.equal(badSha.json.code, 'KDNA_PULL_DIGEST_MISMATCH');
    assert.equal(fs.readFileSync(protectedTarget, 'utf8'), 'ORIGINAL_GOOD_BYTES');
    assert.equal(fs.readdirSync(outDir).some(f => f.endsWith('.tmp')), false, 'temp files must be cleaned up');

    // 7. Corrupt container fails structural admission even if SHA-256 matches, cleans temp files
    const corruptTarget = path.join(outDir, 'should-not-exist-corrupt.kdna');
    const badContainer = await invoke([
      'pull', 'aikdna/corrupt-container',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--out', corruptTarget,
    ]);
    assert.equal(badContainer.code, 1);
    assert.equal(badContainer.json.code, 'KDNA_PULL_ADMISSION_FAILED');
    assert.equal(fs.existsSync(corruptTarget), false);
    assert.equal(fs.readdirSync(outDir).some(f => f.endsWith('.tmp')), false);

    // 8. HTTP 404 error fails closed and cleans temp files
    const httpErr = await invoke([
      'pull', 'aikdna/http-404',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(httpErr.code, 1);
    assert.equal(httpErr.json.code, 'KDNA_PULL_FETCH_FAILED');
    assert.equal(fs.readdirSync(outDir).some(f => f.endsWith('.tmp')), false);

    // 9. Symlink destination refusal
    const symlinkDest = path.join(outDir, 'symlink-target.kdna');
    fs.symlinkSync(explicitOut, symlinkDest);
    const symRefuse = await invoke([
      'pull', 'aikdna/code-review-system',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--lang', 'en',
      '--out', symlinkDest,
    ]);
    assert.equal(symRefuse.code, 1);
    assert.equal(symRefuse.json.code, 'KDNA_PULL_SYMLINK_REFUSED');
    assert.equal(fs.lstatSync(symlinkDest).isSymbolicLink(), true);

    // 10. Path traversal filename in index rejected
    const travRes = await invoke([
      'pull', 'aikdna/traversal-name',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(travRes.code, 1);
    assert.equal(travRes.json.code, 'KDNA_PULL_INVALID_INDEX');

    // 11. Insecure transport & disallowed --allow-insecure-http flag
    const insecureFlag = await invoke(['pull', 'aikdna/code-review-system', '--allow-insecure-http']);
    assert.equal(insecureFlag.code, 2);
    assert.equal(insecureFlag.json.code, 'KDNA_ARGUMENT_INVALID');

    const remoteHttp = await invoke(['pull', 'aikdna/code-review-system', '--index-url', 'http://example.com/index.json']);
    assert.equal(remoteHttp.code, 1);
    assert.equal(remoteHttp.json.code, 'KDNA_PULL_INSECURE_TRANSPORT');

    const redirHttp = await invoke([
      'pull', 'aikdna/insecure-redirect',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(redirHttp.code, 1);
    assert.equal(redirHttp.json.code, 'KDNA_PULL_INSECURE_TRANSPORT');

    // 12. Transport & target parser checks (including Windows path safety & fallback URL)
    const fallbackRes = await invoke([
      'pull', 'aikdna/fallback-work',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(fallbackRes.code, 0, fallbackRes.text);
    assert.equal(sha256Hex(path.join(outDir, 'fallback-work.kdna')), validSha);

    assert.equal(parsePullTarget('../evil'), null);
    assert.equal(parsePullTarget('a/b/c'), null);
    assert.deepEqual(parsePullTarget('aikdna/code-review-system'), { owner: 'aikdna', slug: 'code-review-system' });
    assert.equal(validatePullTransportUrl('http://127.0.0.1:8080/x.kdna', { allowLocalTestSources: false }).ok, false);
    assert.equal(validatePullTransportUrl('file:///etc/passwd', { allowLocalTestSources: true, allowLocalFiles: false }).ok, false);
    assert.equal(validatePullTransportUrl('https://dl.aikdna.com/x.kdna', { allowLocalTestSources: false }).ok, true);
    assert.equal(validatePullTransportUrl('C:\\hub\\index.json', { allowLocalTestSources: true }).kind, 'file');
    assert.equal(validatePullTransportUrl('C:\\hub\\index.json', { allowLocalTestSources: false }).ok, false);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna test --suite: deterministic regression & brake-closure CI gate, failure diagnostics, protected assets, and PR CI template', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-suite-test-'));
  try {
    const draftOkPath = path.join(dir, 'ok.draft.json');
    const kdnaOkPath = path.join(dir, 'ok.kdna');
    fs.writeFileSync(draftOkPath, JSON.stringify(makeRichDraft({ slug: 'ci-gate-work', version: '1.2.0', includeConflictEdge: true }), null, 2));
    assert.equal((await invoke(['create', '--draft', draftOkPath, '--output', kdnaOkPath, '--allow-create'])).code, 0);

    const insp = await invoke(['inspect', kdnaOkPath]);
    assert.equal(insp.code, 0, insp.text);
    const digestA = insp.json.digests.A.observed;
    const irDigest = insp.json.ir_digest;

    const suitePath = path.join(dir, 'work.suite.json');
    const baseSuite = {
      schema: 'kdna.test-suite/1',
      name: 'PR Governance & Brake Closure Gate',
      asset_id: 'asset:ci-gate-work',
      min_version: '1.2.0',
      artifact_digest: digestA,
      ir_digest: irDigest,
      required_judgment_ids: ['j:primary', 'j:qualify-brake', 'j:support-evidence', 'j:conflict-brake'],
      closure_assertions: [
        {
          name: 'primary pulls conflict, qualify, and support brakes',
          select_ids: ['j:primary'],
          must_include: ['j:primary', 'j:conflict-brake', 'j:qualify-brake', 'j:support-evidence'],
          must_not_include: ['j:non-existent'],
          relationship_types: ['conflict', 'qualify', 'support'],
        },
      ],
      content_assertions: [
        {
          judgment_id: 'j:primary',
          must_contain: [
            'deterministic verification',
            'Never skip SHA-256 verification',
            'Deployment aborted cleanly without corrupting live target',
          ],
          must_not_contain: ['skip verification silently'],
        },
        {
          judgment_id: 'j:conflict-brake',
          must_contain: ['active SEV-1 incident'],
        },
      ],
    };
    fs.writeFileSync(suitePath, JSON.stringify(baseSuite, null, 2));

    // 1. Works directly without --allow-read when explicit file path is supplied, and refuses missing file (zero auto-discovery)
    const missingFile = await invoke(['test', '--suite', suitePath]);
    assert.equal(missingFile.code, 2);
    assert.equal(missingFile.json.code, 'KDNA_ARGUMENT_INVALID');
    const directPass = await invoke(['test', kdnaOkPath, '--suite', suitePath, '--format', 'json']);
    assert.equal(directPass.code, 0, directPass.text);
    assert.equal(directPass.json.status, 'passed');

    // 2. Passing suite in JSON & human format
    const passJson = await invoke(['test', kdnaOkPath, '--suite', suitePath, '--allow-read', '--format', 'json']);
    assert.equal(passJson.code, 0, passJson.text);
    assert.equal(passJson.json.format, 'kdna.test/1');
    assert.equal(passJson.json.status, 'passed');
    assert.equal(passJson.json.summary.failed, 0);
    assert.ok(passJson.json.summary.total >= 7);
    assert.equal(passJson.json.action_authorized, false);

    const passHuman = await invoke(['test', kdnaOkPath, '--suite', suitePath, '--allow-read', '--format', 'human']);
    assert.equal(passHuman.code, 0, passHuman.text);
    assert.match(passHuman.text, /KDNA Test \[PASSED\]/);
    assert.match(passHuman.text, /\[PASS\] \(closure\)/);

    // 3. Failing when conflict brake edge is missing from asset
    const draftNoConflictPath = path.join(dir, 'no-conflict.draft.json');
    const kdnaNoConflictPath = path.join(dir, 'no-conflict.kdna');
    fs.writeFileSync(draftNoConflictPath, JSON.stringify(makeRichDraft({ slug: 'ci-gate-work', version: '1.2.0', includeConflictEdge: false }), null, 2));
    assert.equal((await invoke(['create', '--draft', draftNoConflictPath, '--output', kdnaNoConflictPath, '--allow-create'])).code, 0);

    const suiteNoDigestPath = path.join(dir, 'closure-only.suite.json');
    const closureOnlySuite = { ...baseSuite };
    delete closureOnlySuite.artifact_digest;
    delete closureOnlySuite.ir_digest;
    fs.writeFileSync(suiteNoDigestPath, JSON.stringify(closureOnlySuite, null, 2));

    const missingBrakeFail = await invoke(['test', kdnaNoConflictPath, '--suite', suiteNoDigestPath, '--allow-read']);
    assert.equal(missingBrakeFail.code, 1);
    assert.equal(missingBrakeFail.json.status, 'failed');
    assert.equal(missingBrakeFail.json.code, 'KDNA_TEST_FAILED');
    const closureFailure = missingBrakeFail.json.failures.find(f => f.kind === 'closure');
    assert.ok(closureFailure, JSON.stringify(missingBrakeFail.json.failures));
    assert.deepEqual(closureFailure.missing_include, ['j:conflict-brake']);
    assert.deepEqual(closureFailure.missing_relationship_types, ['conflict']);

    // 4. Failing on min_version, artifact_digest, required_judgment_ids, and content_assertions
    const strictFailSuitePath = path.join(dir, 'strict-fail.suite.json');
    fs.writeFileSync(strictFailSuitePath, JSON.stringify({
      schema: 'kdna.test-suite/1',
      asset_id: 'asset:wrong-id',
      min_version: '2.0.0',
      artifact_digest: 'sha256:' + 'f'.repeat(64),
      ir_digest: 'sha256:' + 'e'.repeat(64),
      required_judgment_ids: ['j:primary', 'j:missing-judgment'],
      content_assertions: [
        {
          judgment_id: 'j:primary',
          must_contain: ['phrase-that-does-not-exist'],
          must_not_contain: ['deterministic verification'],
        },
      ],
    }, null, 2));
    const multiFail = await invoke(['test', kdnaOkPath, '--suite', strictFailSuitePath, '--allow-read']);
    assert.equal(multiFail.code, 1);
    assert.equal(multiFail.json.status, 'failed');
    assert.equal(multiFail.json.summary.failed, 6);
    assert.ok(multiFail.json.failures.some(f => f.kind === 'asset_id'));
    assert.ok(multiFail.json.failures.some(f => f.kind === 'min_version'));
    assert.ok(multiFail.json.failures.some(f => f.kind === 'artifact_digest'));
    assert.ok(multiFail.json.failures.some(f => f.kind === 'ir_digest'));
    assert.ok(multiFail.json.failures.some(f => f.kind === 'required_judgment_ids'));
    assert.ok(multiFail.json.failures.some(f => f.kind === 'content'));

    // 5. Malformed or empty suite fails closed with exit 2 (KDNA_TEST_SUITE_INVALID)
    const emptySuitePath = path.join(dir, 'empty.suite.json');
    fs.writeFileSync(emptySuitePath, JSON.stringify({ schema: 'kdna.test-suite/1' }));
    const emptyRes = await invoke(['test', kdnaOkPath, '--suite', emptySuitePath, '--allow-read']);
    assert.equal(emptyRes.code, 2);
    assert.equal(emptyRes.json.code, 'KDNA_TEST_SUITE_INVALID');

    // 6. Password-protected .kdna test execution
    const lockedPath = path.join(dir, 'locked.kdna');
    process.env.KDNA_SUITE_TEST_PW = 'suite-passphrase-2026';
    try {
      assert.equal((await invoke(['protect', kdnaOkPath, '--output', lockedPath, '--password-env', 'KDNA_SUITE_TEST_PW'])).code, 0);
      const protRes = await invoke([
        'test', lockedPath,
        '--suite', suiteNoDigestPath,
        '--allow-read',
        '--password-env', 'KDNA_SUITE_TEST_PW',
      ]);
      assert.equal(protRes.code, 0, protRes.text);
      assert.equal(protRes.json.status, 'passed');
    } finally {
      delete process.env.KDNA_SUITE_TEST_PW;
    }

    // 7. Check docs/examples/kdna-ci.yml template integrity (pinned 40-char SHAs, --ignore-scripts, env vars)
    const ciTemplatePath = path.join(__dirname, '..', 'docs', 'examples', 'kdna-ci.yml');
    assert.equal(fs.existsSync(ciTemplatePath), true);
    const ciTemplate = fs.readFileSync(ciTemplatePath, 'utf8');
    assert.match(ciTemplate, /actions\/checkout@[0-9a-f]{40}/);
    assert.match(ciTemplate, /actions\/setup-node@[0-9a-f]{40}/);
    assert.match(ciTemplate, /npm install --global --ignore-scripts "\$KDNA_CLI_PKG"/);
    assert.match(ciTemplate, /kdna lint "\$ASSET_PATH" --closure/);
    assert.match(ciTemplate, /kdna diff \.kdna-ci-tmp\/base\.kdna "\$ASSET_PATH" --format human/);
    assert.match(ciTemplate, /kdna test "\$ASSET_PATH" --suite "\$SUITE_PATH"/);
    assert.doesNotMatch(ciTemplate, /\/Users\//);

    // 8. buildJudgmentCorpusMap resolves exception `when` and `condition_refs` text for content_assertions
    const syntheticView = {
      ir: {
        nodes: [
          {
            role: 'condition',
            target: { id: 'cond:exc-when' },
            value: { id: 'cond:exc-when', expression: { statement: 'When emergency break-glass ticket is approved' } },
          },
          {
            role: 'condition',
            target: { id: 'cond:exc-extra' },
            value: { id: 'cond:exc-extra', statement: 'When secondary pager confirms outage' },
          },
          {
            role: 'judgment',
            target: { id: 'j:exc-check' },
            value: {
              id: 'j:exc-check',
              core_expression: { statement: 'Block unreviewed deploys.' },
              exceptions: {
                state: 'provided',
                value: [{
                  id: 'exc:1',
                  statement: 'Allow hotfix path.',
                  when: 'cond:exc-when',
                  condition_refs: ['cond:exc-extra'],
                }],
              },
            },
          },
        ],
      },
    };
    const { corpusByJudgment } = buildJudgmentCorpusMap(syntheticView);
    const excCorpus = corpusByJudgment.get('j:exc-check') || '';
    assert.match(excCorpus, /emergency break-glass ticket is approved/);
    assert.match(excCorpus, /secondary pager confirms outage/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna pull: SSRF host/IP/redirect blocking, default non-overwrite vs --force, parent symlink refusal, and asset_version parity', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-pull-hardening-'));
  let srv = null;
  try {
    // 1. validatePullTransportUrl SSRF & allowlist matrix
    // Allowed default hub hosts (including long GitHub signed redirect URL with %2F in query)
    const longGitHubQuery = 'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA%2F20261212%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=' + 'a'.repeat(900);
    const longSignedUrl = `https://objects.githubusercontent.com/github-production-release-asset-123/456?${longGitHubQuery}`;
    assert.ok(longSignedUrl.length > 950 && longSignedUrl.length < 1500);
    assert.equal(validatePullTransportUrl(longSignedUrl, { allowLocalTestSources: false }).ok, true);
    for (const okUrl of [
      'https://kdnahub.com/index.json',
      'https://dl.aikdna.com/exemplars/work.kdna',
      'https://github.com/aikdna/kdna-assets/releases/download/v1/a.kdna',
      'https://release-assets.githubusercontent.com/r/a.kdna?sig=1%2F2',
      'https://raw.githubusercontent.com/aikdna/kdna-assets/main/a.kdna',
    ]) {
      assert.equal(validatePullTransportUrl(okUrl, { allowLocalTestSources: false }).ok, true, okUrl);
    }

    // Non-allowlisted host blocked in default hub mode
    assert.equal(validatePullTransportUrl('https://evil.example.com/a.kdna', { allowLocalTestSources: false }).reason, 'host_not_allowlisted');

    // RL-03: aikdna.cn & subdomains unconditionally blocked (even with allowLocalTestSources: true)
    assert.equal(validatePullTransportUrl('https://aikdna.cn/a.kdna', { allowLocalTestSources: true }).ok, false);
    assert.equal(validatePullTransportUrl('https://dl.aikdna.cn/a.kdna', { allowLocalTestSources: true }).ok, false);

    // Loopback, RFC-1918, link-local/metadata, IPv6 local, and obfuscated IPs unconditionally blocked on HTTPS
    for (const badUrl of [
      'https://127.0.0.1/a.kdna',
      'https://localhost/a.kdna',
      'https://[::1]/a.kdna',
      'https://10.0.0.1/a.kdna',
      'https://172.16.0.5/a.kdna',
      'https://192.168.1.10/a.kdna',
      'https://169.254.169.254/latest/meta-data',
      'https://[::ffff:169.254.169.254]/a.kdna',
      'https://[::ffff:127.0.0.1]/a.kdna',
      'https://[::ffff:0:127.0.0.1]/a.kdna',
      'https://[::ffff:0:169.254.169.254]/a.kdna',
      'https://[::ffff:0:10.0.0.1]/a.kdna',
      'https://[2002:7f00:0001::1]/a.kdna',
      'https://[2002:a9fe:a9fe::1]/a.kdna',
      'https://[2002:0a00:0001::1]/a.kdna',
      'https://[fe80::1]/a.kdna',
      'https://[fc00::1]/a.kdna',
      'https://0.0.0.0/a.kdna',
      'https://[::]/a.kdna',
      'https://2130706433/a.kdna',
      'https://0x7f000001/a.kdna',
      'https://0177.0.0.1/a.kdna',
      'https://metadata.google.internal/computeMetadata/v1/',
    ]) {
      assert.equal(validatePullTransportUrl(badUrl, { allowLocalTestSources: true }).ok, false, `must block ${badUrl}`);
      assert.equal(validatePullTransportUrl(badUrl, { allowLocalTestSources: false }).ok, false, `must block ${badUrl}`);
    }
    // Cloud metadata over http:// MUST also be blocked even with allowLocalTestSources: true
    assert.equal(validatePullTransportUrl('http://169.254.169.254/latest/meta-data', { allowLocalTestSources: true }).ok, false);

    // 2. End-to-end server tests: redirect-hop SSRF, default non-overwrite vs --force, parent symlink, asset_version mismatch
    const draftPath = path.join(dir, 'work.draft.json');
    const sourceKdna = path.join(dir, 'source.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(makeRichDraft({ slug: 'pull-sec', version: '1.0.2' }), null, 2));
    assert.equal((await invoke(['create', '--draft', draftPath, '--output', sourceKdna, '--allow-create'])).code, 0);
    const validBytes = fs.readFileSync(sourceKdna);
    const validSha = sha256Hex(validBytes);

    srv = await startLocalServer((req, res) => {
      if (req.url === '/index.json') {
        const body = JSON.stringify({
          schema: 'kdna.hub.index/1',
          assets: [
            {
              owner: 'aikdna',
              slug: 'pull-sec',
              asset_id: 'asset:pull-sec',
              version: '1.0.2',
              editions: [{
                lang: 'en',
                filename: 'pull-sec-1.0.2.kdna',
                url: `${srv.baseUrl}/good.kdna`,
                sha256: validSha,
                size_bytes: validBytes.length,
              }],
            },
            {
              owner: 'aikdna',
              slug: 'version-spoof',
              asset_id: 'asset:pull-sec',
              version: '2.0.0',
              editions: [{
                lang: 'en',
                filename: 'spoof-2.0.0.kdna',
                url: `${srv.baseUrl}/good.kdna`,
                sha256: validSha,
                size_bytes: validBytes.length,
              }],
            },
            {
              owner: 'aikdna',
              slug: 'ssrf-redirect-meta',
              asset_id: 'asset:pull-sec',
              version: '1.0.2',
              editions: [{
                lang: 'en',
                filename: 'meta.kdna',
                url: `${srv.baseUrl}/redir-meta`,
                sha256: validSha,
                size_bytes: validBytes.length,
              }],
            },
            {
              owner: 'aikdna',
              slug: 'ssrf-redirect-cn',
              asset_id: 'asset:pull-sec',
              version: '1.0.2',
              editions: [{
                lang: 'en',
                filename: 'cn.kdna',
                url: `${srv.baseUrl}/redir-cn`,
                sha256: validSha,
                size_bytes: validBytes.length,
              }],
            },
          ],
        });
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
        res.end(body);
        return;
      }
      if (req.url === '/redir-meta') {
        res.writeHead(302, { location: 'https://169.254.169.254/latest/meta-data' });
        res.end();
        return;
      }
      if (req.url === '/redir-cn') {
        res.writeHead(302, { location: 'https://dl.aikdna.cn/work.kdna' });
        res.end();
        return;
      }
      if (req.url === '/good.kdna') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': validBytes.length });
        res.end(validBytes);
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    const outDir = path.join(dir, 'out');
    fs.mkdirSync(outDir);

    // 2a. Redirect hop to metadata IP blocked
    const metaRedir = await invoke([
      'pull', 'aikdna/ssrf-redirect-meta',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(metaRedir.code, 1);
    assert.equal(metaRedir.json.code, 'KDNA_PULL_INSECURE_TRANSPORT');

    // 2b. Redirect hop to aikdna.cn blocked
    const cnRedir = await invoke([
      'pull', 'aikdna/ssrf-redirect-cn',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(cnRedir.code, 1);
    assert.equal(cnRedir.json.code, 'KDNA_PULL_INSECURE_TRANSPORT');

    // 2c. asset_version mismatch rejected (index claims 2.0.0, container is 1.0.2)
    const verMismatch = await invoke([
      'pull', 'aikdna/version-spoof',
      '--version', '2.0.0',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', outDir,
    ]);
    assert.equal(verMismatch.code, 1);
    assert.equal(verMismatch.json.code, 'KDNA_PULL_ADMISSION_FAILED');
    assert.equal(verMismatch.json.reason, 'asset_version_mismatch');

    // 2d. Default non-overwrite refuses existing file (KDNA_OUTPUT_EXISTS, exit 1) unless --force is passed
    const existingFile = path.join(outDir, 'existing.kdna');
    fs.writeFileSync(existingFile, 'DO_NOT_OVERWRITE_BY_DEFAULT');
    const noForce = await invoke([
      'pull', 'aikdna/pull-sec',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--out', existingFile,
    ]);
    assert.equal(noForce.code, 1, noForce.text);
    assert.equal(noForce.json.code, 'KDNA_OUTPUT_EXISTS');
    assert.equal(fs.readFileSync(existingFile, 'utf8'), 'DO_NOT_OVERWRITE_BY_DEFAULT');

    const withForce = await invoke([
      'pull', 'aikdna/pull-sec',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--out', existingFile,
      '--force',
    ]);
    assert.equal(withForce.code, 0, withForce.text);
    assert.equal(sha256Hex(existingFile), validSha);

    // 2e. Intermediate symlinked parent directory on --dir and --out refused before mkdir/write
    const realParent = path.join(dir, 'real-parent');
    fs.mkdirSync(realParent);
    const symParent = path.join(dir, 'sym-parent');
    fs.symlinkSync(realParent, symParent);

    const symDirPull = await invoke([
      'pull', 'aikdna/pull-sec',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--dir', path.join(symParent, 'nested-new'),
    ]);
    assert.equal(symDirPull.code, 1);
    assert.equal(symDirPull.json.code, 'KDNA_PULL_SYMLINK_REFUSED');
    assert.equal(fs.existsSync(path.join(realParent, 'nested-new')), false, 'must NOT mkdir through symlinked parent');

    const realSub = path.join(realParent, 'sub');
    fs.mkdirSync(realSub);
    const symOutPull = await invoke([
      'pull', 'aikdna/pull-sec',
      '--index-url', `${srv.baseUrl}/index.json`,
      '--out', path.join(symParent, 'sub', 'out.kdna'),
    ]);
    assert.equal(symOutPull.code, 1);
    assert.equal(symOutPull.json.code, 'KDNA_PULL_SYMLINK_REFUSED');

    // 2f. Custom remote https:// --index-url MUST NOT allow 302 downgrade redirect to http://127.0.0.1
    const fetchedUrls = [];
    const downgradeRes = await pullAsset({
      targetSpec: 'aikdna/pull-sec',
      indexUrl: 'https://custom-hub.example/index.json',
      dirOption: outDir,
      fetchImpl: async (url) => {
        fetchedUrls.push(url);
        return {
          status: 302,
          ok: false,
          headers: { get: (k) => (k.toLowerCase() === 'location' ? 'http://127.0.0.1:9999/secret' : null) },
          body: { cancel: async () => {} },
        };
      },
    });
    assert.equal(downgradeRes.status, 'rejected');
    assert.equal(downgradeRes.code, 'KDNA_PULL_INSECURE_TRANSPORT');
    assert.deepEqual(fetchedUrls, ['https://custom-hub.example/index.json'], 'must never fetch http://127.0.0.1 after HTTPS index 302');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna pull: DNS resolution blocks private/loopback/metadata/rebind IPs before fetch and pins validated IP at connect time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-pull-dns-'));
  try {
    // 1. Direct resolved-IP classifier checks
    for (const blockedIp of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.5',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fe80::1',
      'fe80::1%lo0',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:0:10.0.0.1',
      '2002:7f00:0001::1',
      '64:ff9b::169.254.169.254',
    ]) {
      assert.equal(classifyResolvedIpAddress(blockedIp).blocked, true, `must block resolved IP ${blockedIp}`);
    }
    assert.equal(classifyResolvedIpAddress('93.184.216.34').blocked, false);
    assert.equal(classifyResolvedIpAddress('2606:4700:4700::1111').blocked, false);

    // 2. resolveAndValidateRemoteAddresses blocks multi-record partial private DNS and poisoned http://localhost
    await assert.rejects(
      () => resolveAndValidateRemoteAddresses('https://rebind.example/a.kdna', async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ]),
      (err) => err?.pullCode === 'KDNA_PULL_INSECURE_TRANSPORT' && err?.detail?.reason === 'blocked_dns_resolved_ip',
    );
    await assert.rejects(
      () => resolveAndValidateRemoteAddresses('http://localhost:8080/index.json', async () => [
        { address: '169.254.169.254', family: 4 },
      ]),
      (err) => err?.pullCode === 'KDNA_PULL_INSECURE_TRANSPORT' && err?.detail?.reason === 'blocked_dns_resolved_ip',
    );
    const okLocal = await resolveAndValidateRemoteAddresses('http://localhost:8080/index.json', async () => [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]);
    assert.equal(okLocal.length, 2);

    // 3. Pinned lookup supports both Node autoSelectFamily {all:true} and single-family callbacks
    const pinnedLookup = createPinnedLookup([{ address: '93.184.216.34', family: 4 }]);
    await new Promise((resolve, reject) => {
      pinnedLookup('cdn.example', { all: true }, (err, list) => {
        if (err) return reject(err);
        assert.deepEqual(list, [{ address: '93.184.216.34', family: 4 }]);
        resolve();
      });
    });
    await new Promise((resolve) => {
      pinnedLookup('cdn.example', { family: 6 }, (err) => {
        assert.equal(err?.code, 'ENOTFOUND');
        resolve();
      });
    });

    // 4. End-to-end pullAsset: index DNS rebind rejected before fetch
    let indexFetchCalled = false;
    const indexRebind = await pullAsset({
      targetSpec: 'aikdna/demo',
      indexUrl: 'https://evil-index.example/index.json',
      dirOption: dir,
      dnsLookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
      fetchImpl: async () => {
        indexFetchCalled = true;
        throw new Error('must not be called');
      },
    });
    assert.equal(indexRebind.status, 'rejected');
    assert.equal(indexRebind.code, 'KDNA_PULL_INSECURE_TRANSPORT');
    assert.equal(indexRebind.reason, 'blocked_dns_resolved_ip');
    assert.equal(indexFetchCalled, false);

    // Build a valid container fixture for artifact/redirect/pinning checks
    const draftPath = path.join(dir, 'dns-work.draft.json');
    const sourceKdna = path.join(dir, 'dns-work.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(makeRichDraft({ slug: 'dns-work', version: '1.0.2' }), null, 2));
    assert.equal((await invoke(['create', '--draft', draftPath, '--output', sourceKdna, '--allow-create'])).code, 0);
    const validBytes = fs.readFileSync(sourceKdna);
    const validSha = sha256Hex(validBytes);

    const makeDnsIndex = (artifactUrl, fallbackUrl = undefined) => JSON.stringify({
      schema: 'kdna.hub.index/1',
      assets: [{
        owner: 'aikdna',
        slug: 'dns-work',
        asset_id: 'asset:dns-work',
        version: '1.0.2',
        editions: [{
          lang: 'en',
          filename: 'dns-work-1.0.2.kdna',
          url: artifactUrl,
          ...(fallbackUrl ? { github_fallback_url: fallbackUrl } : {}),
          sha256: validSha,
          size_bytes: validBytes.length,
        }],
      }],
    });

    // 5. Artifact hostname resolving to RFC-1918 IP is blocked before fetch
    const requestedUrls = [];
    const artifactRebind = await pullAsset({
      targetSpec: 'aikdna/dns-work',
      indexUrl: 'https://good-hub.example/index.json',
      dirOption: dir,
      dnsLookupImpl: async (host) => {
        if (host === 'good-hub.example') return [{ address: '93.184.216.34', family: 4 }];
        if (host === 'rebind-artifact.example') return [{ address: '10.0.0.1', family: 4 }];
        throw new Error(`unexpected host ${host}`);
      },
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        return {
          status: 200,
          ok: true,
          headers: { get: () => null },
          body: Readable.from([Buffer.from(makeDnsIndex('https://rebind-artifact.example/dns-work.kdna'))]),
        };
      },
    });
    assert.equal(artifactRebind.status, 'rejected');
    assert.equal(artifactRebind.code, 'KDNA_PULL_INSECURE_TRANSPORT');
    assert.equal(artifactRebind.reason, 'blocked_dns_resolved_ip');
    assert.deepEqual(requestedUrls, ['https://good-hub.example/index.json']);

    // 6. Redirect hop to hostname resolving to loopback ::1 is blocked before hop fetch
    const hopUrls = [];
    const redirectRebind = await pullAsset({
      targetSpec: 'aikdna/dns-work',
      indexUrl: 'https://good-hub.example/index.json',
      dirOption: dir,
      dnsLookupImpl: async (host) => {
        if (host === 'good-hub.example' || host === 'cdn-hop1.example') return [{ address: '93.184.216.34', family: 4 }];
        if (host === 'rebind-hop2.example') return [{ address: '::1', family: 6 }];
        throw new Error(`unexpected host ${host}`);
      },
      fetchImpl: async (url) => {
        hopUrls.push(url);
        if (url === 'https://good-hub.example/index.json') {
          return {
            status: 200,
            ok: true,
            headers: { get: () => null },
            body: Readable.from([Buffer.from(makeDnsIndex('https://cdn-hop1.example/a.kdna'))]),
          };
        }
        return {
          status: 302,
          ok: false,
          headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://rebind-hop2.example/evil.kdna' : null) },
          body: { cancel: async () => {} },
        };
      },
    });
    assert.equal(redirectRebind.status, 'rejected');
    assert.equal(redirectRebind.code, 'KDNA_PULL_INSECURE_TRANSPORT');
    assert.equal(redirectRebind.reason, 'blocked_dns_resolved_ip');
    assert.deepEqual(hopUrls, ['https://good-hub.example/index.json', 'https://cdn-hop1.example/a.kdna']);

    // 7. Zero-TOCTOU HTTPS connect pinning: DNS is queried ONCE per host and httpsRequestImpl receives pinned IP
    const dnsCounts = new Map();
    const observedReqCalls = [];
    const outPinned = path.join(dir, 'pinned-out');
    fs.mkdirSync(outPinned);
    const pinnedPull = await pullAsset({
      targetSpec: 'aikdna/dns-work',
      indexUrl: 'https://good-hub.example/index.json',
      dirOption: outPinned,
      dnsLookupImpl: async (host) => {
        const next = (dnsCounts.get(host) || 0) + 1;
        dnsCounts.set(host, next);
        // Simulate attacker DNS server flipping to 127.0.0.1 if queried a second time
        if (next > 1) return [{ address: '127.0.0.1', family: 4 }];
        return [{ address: '93.184.216.34', family: 4 }];
      },
      httpsRequestImpl: (parsedUrl, reqOpts, onRes) => {
        const { EventEmitter } = require('node:events');
        const req = new EventEmitter();
        req.end = () => {
          reqOpts.lookup(parsedUrl.hostname, { all: true }, (lookupErr, addrs) => {
            if (lookupErr) return req.emit('error', lookupErr);
            observedReqCalls.push({
              host: parsedUrl.hostname,
              servername: reqOpts.servername,
              addrs,
            });
            const bodyPayload = parsedUrl.hostname === 'good-hub.example'
              ? Buffer.from(makeDnsIndex('https://good-cdn.example/dns-work.kdna'))
              : validBytes;
            const res = Readable.from([bodyPayload]);
            res.statusCode = 200;
            res.headers = { 'content-length': String(bodyPayload.length) };
            onRes(res);
          });
        };
        return req;
      },
    });
    assert.equal(pinnedPull.status, 'pulled', JSON.stringify(pinnedPull));
    assert.equal(dnsCounts.get('good-hub.example'), 1);
    assert.equal(dnsCounts.get('good-cdn.example'), 1);
    assert.deepEqual(observedReqCalls, [
      { host: 'good-hub.example', servername: 'good-hub.example', addrs: [{ address: '93.184.216.34', family: 4 }] },
      { host: 'good-cdn.example', servername: 'good-cdn.example', addrs: [{ address: '93.184.216.34', family: 4 }] },
    ]);
    assert.equal(sha256Hex(path.join(outPinned, 'dns-work-1.0.2.kdna')), validSha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna pull --allow-private-index: opt-in RFC-1918/ULA enterprise VPC across redirects while permanently blocking metadata & loopback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-pull-priv-'));
  try {
    // 1. CLI and programmatic guard: --allow-private-index without --index-url MUST fail closed
    const noIdxCli = await invoke(['pull', 'aikdna/code-review-system', '--allow-private-index']);
    assert.equal(noIdxCli.code, 2, noIdxCli.text);
    assert.equal(noIdxCli.json.code, 'KDNA_ARGUMENT_INVALID');
    assert.equal(noIdxCli.json.diagnostic.reason, 'allow_private_index_requires_index_url');

    const noIdxApi = await pullAsset({
      targetSpec: 'aikdna/code-review-system',
      allowPrivateIndex: true,
      dirOption: dir,
    });
    assert.equal(noIdxApi.status, 'rejected');
    assert.equal(noIdxApi.code, 'KDNA_ARGUMENT_INVALID');
    assert.equal(noIdxApi.reason, 'allow_private_index_requires_index_url');

    // 2. Transport URL & resolved IP matrix with allowPrivateIps: true vs false
    for (const privUrl of [
      'https://10.0.0.5/index.json',
      'https://172.16.4.10/index.json',
      'https://172.31.255.254/index.json',
      'https://192.168.10.20/index.json',
      'https://[fc00::1]/index.json',
      'https://[fd12:3456:789a::1]/index.json',
    ]) {
      assert.equal(
        validatePullTransportUrl(privUrl, { allowLocalTestSources: true, enforceDefaultHostAllowlist: false, allowPrivateIps: false }).ok,
        false,
        `default mode must block private URL ${privUrl}`,
      );
      assert.equal(
        validatePullTransportUrl(privUrl, { allowLocalTestSources: true, enforceDefaultHostAllowlist: false, allowPrivateIps: true }).ok,
        true,
        `--allow-private-index must permit private HTTPS URL ${privUrl}`,
      );
      // Even if allowPrivateIps: true is passed with enforceDefaultHostAllowlist: true, default hub mode MUST still block
      assert.equal(
        validatePullTransportUrl(privUrl, { allowLocalTestSources: false, enforceDefaultHostAllowlist: true, allowPrivateIps: true }).ok,
        false,
        `default hub mode must never permit private URL ${privUrl}`,
      );
    }

    // Plaintext HTTP to RFC-1918 remains permanently blocked even with allowPrivateIps: true
    assert.equal(
      validatePullTransportUrl('http://10.0.0.5/index.json', { allowLocalTestSources: true, enforceDefaultHostAllowlist: false, allowPrivateIps: true }).ok,
      false,
    );

    // Permanently blocked URLs & resolved IPs (cloud metadata, AWS IPv6 IMDS fd00:ec2::254, link-local, CGNAT, loopback, CN host, embedded IPv4)
    for (const alwaysBlockedUrl of [
      'https://169.254.169.254/latest/meta-data',
      'https://169.254.0.1/a.kdna',
      'https://100.100.100.200/latest/meta-data',
      'https://[fd00:ec2::254]/latest/meta-data',
      'https://[fd00:ec2::253]/dns',
      'https://[fe80::1]/a.kdna',
      'https://127.0.0.1/a.kdna',
      'https://localhost/a.kdna',
      'https://[::1]/a.kdna',
      'https://0.0.0.0/a.kdna',
      'https://[::]/a.kdna',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://dl.aikdna.cn/a.kdna',
      'https://[::ffff:169.254.169.254]/a.kdna',
      'https://[::ffff:127.0.0.1]/a.kdna',
      'https://[64:ff9b::169.254.169.254]/a.kdna',
      'https://[2002:a9fe:a9fe::1]/a.kdna',
      'https://167772161/a.kdna',
    ]) {
      assert.equal(
        validatePullTransportUrl(alwaysBlockedUrl, { allowLocalTestSources: true, enforceDefaultHostAllowlist: false, allowPrivateIps: true }).ok,
        false,
        `must permanently block ${alwaysBlockedUrl} even with --allow-private-index`,
      );
    }

    for (const alwaysBlockedIp of [
      '169.254.169.254', '169.254.1.1', '100.100.100.200', '127.0.0.1', '0.0.0.0',
      '::1', '::', 'fd00:ec2::254', 'fe80::1', '::ffff:169.254.169.254', '::ffff:127.0.0.1',
      '64:ff9b::169.254.169.254', '2002:7f00:0001::1',
    ]) {
      assert.equal(
        classifyResolvedIpAddress(alwaysBlockedIp, { allowPrivateIps: true }).blocked,
        true,
        `resolved IP ${alwaysBlockedIp} must remain permanently blocked`,
      );
    }
    for (const allowedPrivIp of ['10.10.0.1', '172.16.8.2', '192.168.1.9', 'fc00::1', 'fd12:3456::9']) {
      assert.equal(classifyResolvedIpAddress(allowedPrivIp, { allowPrivateIps: false }).blocked, true);
      assert.equal(classifyResolvedIpAddress(allowedPrivIp, { allowPrivateIps: true }).blocked, false);
    }

    // 3. End-to-end VPC pull across RFC-1918 + ULA redirect hops with DNS pinning
    const draftPath = path.join(dir, 'vpc-work.draft.json');
    const sourceKdna = path.join(dir, 'vpc-work.kdna');
    fs.writeFileSync(draftPath, JSON.stringify(makeRichDraft({ slug: 'vpc-work', version: '1.0.2' }), null, 2));
    assert.equal((await invoke(['create', '--draft', draftPath, '--output', sourceKdna, '--allow-create'])).code, 0);
    const validBytes = fs.readFileSync(sourceKdna);
    const validSha = sha256Hex(validBytes);

    const makeVpcIndex = (artifactUrl) => JSON.stringify({
      schema: 'kdna.hub.index/1',
      assets: [{
        owner: 'corp',
        slug: 'vpc-work',
        asset_id: 'asset:vpc-work',
        version: '1.0.2',
        editions: [{
          lang: 'en',
          filename: 'vpc-work-1.0.2.kdna',
          url: artifactUrl,
          sha256: validSha,
          size_bytes: validBytes.length,
        }],
      }],
    });

    const outVpc = path.join(dir, 'vpc-out');
    fs.mkdirSync(outVpc);
    const { EventEmitter } = require('node:events');
    const vpcPinnedCalls = [];
    const vpcOk = await pullAsset({
      targetSpec: 'corp/vpc-work',
      indexUrl: 'https://hub.corp.internal/index.json',
      allowPrivateIndex: true,
      dirOption: outVpc,
      dnsLookupImpl: async (host) => {
        if (host === 'hub.corp.internal') return [{ address: '10.20.30.40', family: 4 }];
        if (host === 'mirror.corp.internal') return [{ address: 'fd12:3456::1', family: 6 }];
        if (host === 'cdn.corp.internal') return [{ address: '192.168.50.10', family: 4 }];
        throw new Error(`unexpected host ${host}`);
      },
      httpsRequestImpl: (parsedUrl, reqOpts, onRes) => {
        const req = new EventEmitter();
        req.end = () => {
          reqOpts.lookup(parsedUrl.hostname, { all: true }, (lookupErr, addrs) => {
            if (lookupErr) return req.emit('error', lookupErr);
            vpcPinnedCalls.push({ host: parsedUrl.hostname, addrs });
            if (parsedUrl.hostname === 'hub.corp.internal') {
              const res = Readable.from([]);
              res.statusCode = 302;
              res.headers = { location: 'https://mirror.corp.internal/index.json' };
              onRes(res);
              return;
            }
            const payload = parsedUrl.hostname === 'mirror.corp.internal'
              ? Buffer.from(makeVpcIndex('https://cdn.corp.internal/vpc-work.kdna'))
              : validBytes;
            const res = Readable.from([payload]);
            res.statusCode = 200;
            res.headers = { 'content-length': String(payload.length) };
            onRes(res);
          });
        };
        return req;
      },
    });
    assert.equal(vpcOk.status, 'pulled', JSON.stringify(vpcOk));
    assert.equal(sha256Hex(path.join(outVpc, 'vpc-work-1.0.2.kdna')), validSha);
    assert.deepEqual(vpcPinnedCalls, [
      { host: 'hub.corp.internal', addrs: [{ address: '10.20.30.40', family: 4 }] },
      { host: 'mirror.corp.internal', addrs: [{ address: 'fd12:3456::1', family: 6 }] },
      { host: 'cdn.corp.internal', addrs: [{ address: '192.168.50.10', family: 4 }] },
    ]);

    // 4. Negative security check: even with allowPrivateIndex: true, redirect to AWS IPv6 IMDS (fd00:ec2::254) or IPv4 IMDS fails closed!
    for (const evilTarget of ['https://[fd00:ec2::254]/latest/meta-data', 'https://169.254.169.254/latest/meta-data', 'https://127.0.0.1/secret']) {
      const seen = [];
      const blockedRedir = await pullAsset({
        targetSpec: 'corp/vpc-work',
        indexUrl: 'https://hub.corp.internal/index.json',
        allowPrivateIndex: true,
        dirOption: outVpc,
        dnsLookupImpl: async () => [{ address: '10.20.30.40', family: 4 }],
        fetchImpl: async (url) => {
          seen.push(url);
          return {
            status: 302,
            ok: false,
            headers: { get: (k) => (k.toLowerCase() === 'location' ? evilTarget : null) },
            body: { cancel: async () => {} },
          };
        },
      });
      assert.equal(blockedRedir.status, 'rejected', `must reject redirect to ${evilTarget}`);
      assert.equal(blockedRedir.code, 'KDNA_PULL_INSECURE_TRANSPORT');
      assert.deepEqual(seen, ['https://hub.corp.internal/index.json']);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kdna hub-manifest: URL/SPDX validation, EN/ZH single-language kdna.hub.entry/1 generation, --out/human, provenance, and fail-closed gates', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-hub-manifest-'));
  try {
    // 1. SPDX normalization unit checks
    assert.equal(normalizeSpdxLicense('Apache-2.0'), 'Apache-2.0');
    assert.equal(normalizeSpdxLicense('CC BY 4.0'), 'CC-BY-4.0');
    assert.equal(normalizeSpdxLicense('CC BY-NC-SA 4.0'), 'CC-BY-NC-SA-4.0');
    assert.equal(normalizeSpdxLicense('CC0 1.0'), 'CC0-1.0');
    assert.equal(normalizeSpdxLicense('MIT OR Apache-2.0'), 'MIT OR Apache-2.0');
    assert.equal(normalizeSpdxLicense('All Rights Reserved!'), null);

    // 2. validateHubReleaseUrl matrix (valid immutable coordinates vs rejected floating/unsafe URLs)
    const sha40 = 'a'.repeat(40);
    const ghDownload = validateHubReleaseUrl('https://github.com/alice/my-skill/releases/download/v1.2.0/my-skill.kdna');
    assert.equal(ghDownload.ok, true);
    assert.equal(ghDownload.downloadUrl, 'https://github.com/alice/my-skill/releases/download/v1.2.0/my-skill.kdna');
    assert.equal(ghDownload.repositoryUrl, 'https://github.com/alice/my-skill');
    assert.equal(ghDownload.releaseUrl, 'https://github.com/alice/my-skill/releases/tag/v1.2.0');
    assert.equal(ghDownload.filename, 'my-skill.kdna');

    const ghTag = validateHubReleaseUrl('https://github.com/alice/my-skill/releases/tag/v1.2.0', 'my-skill.kdna');
    assert.equal(ghTag.ok, true);
    assert.equal(ghTag.downloadUrl, 'https://github.com/alice/my-skill/releases/download/v1.2.0/my-skill.kdna');
    assert.equal(ghTag.releaseUrl, 'https://github.com/alice/my-skill/releases/tag/v1.2.0');

    const ghCommit = validateHubReleaseUrl(`https://github.com/alice/my-skill/commit/${sha40}`, 'my-skill.kdna');
    assert.equal(ghCommit.ok, true);
    assert.equal(ghCommit.downloadUrl, `https://github.com/alice/my-skill/raw/${sha40}/my-skill.kdna`);
    assert.equal(ghCommit.releaseUrl, `https://github.com/alice/my-skill/commit/${sha40}`);

    const rawGh = validateHubReleaseUrl(`https://raw.githubusercontent.com/alice/my-skill/${sha40}/dist/my-skill.kdna`);
    assert.equal(rawGh.ok, true);
    assert.equal(rawGh.repositoryUrl, 'https://github.com/alice/my-skill');
    assert.equal(rawGh.releaseUrl, `https://github.com/alice/my-skill/commit/${sha40}`);
    assert.equal(rawGh.filename, 'my-skill.kdna');

    const dlUrl = validateHubReleaseUrl('https://dl.aikdna.com/exemplars/code-review/1.0.2/code-review-1.0.2.kdna');
    assert.equal(dlUrl.ok, true);
    assert.equal(dlUrl.filename, 'code-review-1.0.2.kdna');
    assert.equal(dlUrl.releaseUrl, null);

    for (const badUrl of [
      'http://github.com/alice/my-skill/releases/download/v1.0.0/my-skill.kdna',
      'https://user:pass@github.com/alice/my-skill/releases/download/v1.0.0/my-skill.kdna',
      'https://github.com:8443/alice/my-skill/releases/download/v1.0.0/my-skill.kdna',
      'https://evil.example.com/alice/my-skill/releases/download/v1.0.0/my-skill.kdna',
      'https://github.com/alice/my-skill/releases/download/latest/my-skill.kdna',
      'https://raw.githubusercontent.com/alice/my-skill/main/my-skill.kdna',
      'https://raw.githubusercontent.com/alice/my-skill/master/my-skill.kdna',
      'https://github.com/alice/my-skill/raw/refs/heads/main/my-skill.kdna',
      `https://raw.githubusercontent.com/alice/my-skill/${sha40}/../secret.kdna`,
      `https://raw.githubusercontent.com/alice/my-skill/${sha40}/%2e%2e/secret.kdna`,
      'https://github.com/alice/my-skill/releases/download/v1%2fmain/my-skill.kdna',
      'https://github.com/alice/my-skill/releases/tag/v1.0.0', // missing fallback filename
    ]) {
      const bad = validateHubReleaseUrl(badUrl);
      assert.equal(bad.ok, false, `Expected URL rejection for ${badUrl}`);
    }

    // 3. Build a clean EN .kdna asset (3 judgments, 2 relations incl. 1 conflict brake, closure_status === "clean")
    const enDraftPath = path.join(dir, 'en.draft.json');
    const enKdnaPath = path.join(dir, 'ci-gate-work.kdna');
    assert.equal((await invoke(['init', '--template', 'graph', '--example', '--output', enDraftPath])).code, 0);
    const enDraft = JSON.parse(fs.readFileSync(enDraftPath, 'utf8'));
    enDraft.asset.id = 'ci-gate-work';
    enDraft.asset.version = '1.2.0';
    enDraft.asset.keywords = ['CI Gate', 'Code Review', 'ci-gate'];
    enDraft.asset.license = { identifier: 'CC BY 4.0' };
    enDraft.actors = [{ id: 'author', name: 'Alice Eng', kind: 'person' }];
    enDraft.creator = 'author';
    fs.writeFileSync(enDraftPath, JSON.stringify(enDraft, null, 2));
    assert.equal((await invoke(['create', '--draft', enDraftPath, '--output', enKdnaPath])).code, 0);

    const lintRes = await invoke(['lint', enKdnaPath, '--closure', '--allow-read', '--json']);
    assert.equal(lintRes.code, 0, lintRes.text);
    assert.equal(lintRes.json.closure.status, 'clean');

    const fixedNow = '2026-12-20T08:15:30.987Z';
    const pipedRes = await invoke([
      'hub-manifest', enKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'ci-gate-work',
      '--release-url', 'https://github.com/alice-dev/ci-gate-work/releases/tag/v1.2.0',
      '--category', 'engineering-fde',
      '--now', fixedNow,
    ]);
    assert.equal(pipedRes.code, 0, pipedRes.text);
    const entry = pipedRes.json;
    assert.ok(entry && typeof entry === 'object');

    // Strict additionalProperties: false check on root & verified_metrics (no CLI wrapper keys, no precedence_notice)
    const allowedTopKeys = new Set([
      'schema_version', 'owner', 'slug', 'asset_id', 'version', 'status', 'release_state',
      'takedown_note', 'license', 'category', 'trust_tier', 'author', 'repository_url',
      'release_url', 'title', 'summary', 'highest_question', 'tags', 'provenance_sources',
      'doi', 'benchmark', 'editions', 'verified_metrics',
    ]);
    for (const k of Object.keys(entry)) {
      assert.ok(allowedTopKeys.has(k), `Unexpected root key "${k}" in kdna.hub.entry/1 output`);
    }
    assert.equal(entry.schema_version, 'kdna.hub.entry/1');
    assert.equal(entry.owner, 'alice-dev');
    assert.equal(entry.slug, 'ci-gate-work');
    assert.equal(entry.asset_id, 'asset:ci-gate-work');
    assert.equal(entry.version, '1.2.0');
    assert.equal(entry.status, 'active');
    assert.equal(entry.release_state, 'live');
    assert.equal(entry.takedown_note, null);
    assert.equal(entry.license, 'CC-BY-4.0');
    assert.equal(entry.category, 'engineering-fde');
    assert.equal(entry.trust_tier, 'structure-verified');
    assert.deepEqual(entry.author, { name: 'Alice Eng', github: 'alice-dev' });
    assert.equal(entry.repository_url, 'https://github.com/alice-dev/ci-gate-work');
    assert.equal(entry.release_url, 'https://github.com/alice-dev/ci-gate-work/releases/tag/v1.2.0');
    assert.deepEqual(Object.keys(entry.title), ['en']);
    assert.deepEqual(Object.keys(entry.summary), ['en']);
    assert.deepEqual(Object.keys(entry.highest_question), ['en']);
    assert.deepEqual(entry.tags, ['ci-gate', 'code-review']);
    assert.equal(entry.editions.length, 1);
    assert.deepEqual(entry.editions[0], {
      lang: 'en',
      filename: 'ci-gate-work.kdna',
      url: 'https://github.com/alice-dev/ci-gate-work/releases/download/v1.2.0/ci-gate-work.kdna',
      sha256: sha256Hex(enKdnaPath),
      size_bytes: fs.statSync(enKdnaPath).size,
    });
    assert.match(entry.editions[0].sha256, /^[0-9a-f]{64}$/);
    const vmKeys = new Set([
      'container_version', 'judgment_count', 'max_closure_judgment_count', 'max_catalog_ratio',
      'closure_status', 'error_count', 'system_warning_count', 'craft_advisory_count',
      'cli_version', 'verified_at',
    ]);
    assert.deepEqual(new Set(Object.keys(entry.verified_metrics)), vmKeys);
    assert.equal(entry.verified_metrics.container_version, '0.6.0');
    assert.equal(entry.verified_metrics.judgment_count, lintRes.json.judgment_count);
    assert.equal(entry.verified_metrics.max_closure_judgment_count, lintRes.json.closure.max_closure_judgment_count);
    assert.equal(entry.verified_metrics.max_catalog_ratio, lintRes.json.closure.max_catalog_ratio);
    assert.equal(entry.verified_metrics.closure_status, 'clean');
    assert.equal(entry.verified_metrics.error_count, 0);
    assert.equal(entry.verified_metrics.system_warning_count, 0);
    assert.equal(entry.verified_metrics.craft_advisory_count, lintRes.json.craft_advisories.length);
    assert.match(entry.verified_metrics.cli_version, /^[0-9]+\.[0-9]+\.[0-9]+$/);
    assert.equal(entry.verified_metrics.verified_at, '2026-12-20T08:15:30Z');

    // 4. --out writes pure kdna.hub.entry/1 JSON to disk & stdout carries asset_uid, relation_count, conflict_count
    const outFile = path.join(dir, 'ci-gate-work.hub.json');
    const savedRes = await invoke([
      'hub-manifest', enKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'ci-gate-work',
      '--release-url', 'https://github.com/alice-dev/ci-gate-work/releases/download/v1.2.0/ci-gate-work.kdna',
      '--out', outFile,
      '--now', fixedNow,
    ]);
    assert.equal(savedRes.code, 0, savedRes.text);
    assert.equal(savedRes.json.status, 'saved');
    assert.equal(savedRes.json.metrics.judgment_count, 3);
    assert.equal(savedRes.json.metrics.relation_count, 2);
    assert.equal(savedRes.json.metrics.conflict_count, 1);
    assert.ok(typeof savedRes.json.asset.asset_uid === 'string' && savedRes.json.asset.asset_uid.length > 0);
    const writtenJson = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(writtenJson.schema_version, 'kdna.hub.entry/1');
    assert.equal(writtenJson.editions[0].sha256, sha256Hex(enKdnaPath));
    assert.equal(Object.hasOwn(writtenJson, 'metrics'), false);

    // Refuses to overwrite existing --out file
    const dupOut = await invoke([
      'hub-manifest', enKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'ci-gate-work',
      '--release-url', 'https://github.com/alice-dev/ci-gate-work/releases/tag/v1.2.0',
      '--out', outFile,
    ]);
    assert.equal(dupOut.code, 1);
    assert.equal(dupOut.json.code, 'KDNA_OUTPUT_EXISTS');

    // Human format surfaces asset_uid, relation/conflict counts, sha256, highest_question
    const humanRes = await invoke([
      'hub-manifest', enKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'ci-gate-work',
      '--release-url', 'https://github.com/alice-dev/ci-gate-work/releases/tag/v1.2.0',
      '--format', 'human',
    ]);
    assert.equal(humanRes.code, 0, humanRes.text);
    assert.match(humanRes.text, /kdna\.hub\.entry\/1/);
    assert.match(humanRes.text, /2 relation\(s\) \(1 conflict\)/);
    assert.match(humanRes.text, new RegExp(sha256Hex(enKdnaPath)));
    assert.match(humanRes.text, /Highest question:/);

    // 5. Chinese single-language asset emits title.zh / summary.zh / highest_question.zh without requiring en
    const zhDraftPath = path.join(dir, 'zh.draft.json');
    const zhKdnaPath = path.join(dir, 'zh-writing-taste.kdna');
    assert.equal((await invoke(['init', '--lang', 'zh', '--example', '--output', zhDraftPath])).code, 0);
    assert.equal((await invoke(['create', '--draft', zhDraftPath, '--output', zhKdnaPath])).code, 0);
    const zhRes = await invoke([
      'hub-manifest', zhKdnaPath,
      '--owner', 'zhangling',
      '--slug', 'zh-writing-taste',
      '--release-url', 'https://github.com/zhangling/zh-writing-taste/releases/tag/v0.1.0',
      '--lang', 'zh',
    ]);
    assert.equal(zhRes.code, 0, zhRes.text);
    assert.deepEqual(Object.keys(zhRes.json.title), ['zh']);
    assert.deepEqual(Object.keys(zhRes.json.summary), ['zh']);
    assert.equal(zhRes.json.editions[0].lang, 'zh');

    // 6. curated-reference requires public https:// provenance_sources
    const curatedFail = await invoke([
      'hub-manifest', enKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'ci-gate-work',
      '--release-url', 'https://github.com/alice-dev/ci-gate-work/releases/tag/v1.2.0',
      '--category', 'curated-reference',
    ]);
    assert.equal(curatedFail.code, 1);
    assert.equal(curatedFail.json.code, 'KDNA_HUB_MANIFEST_INVALID');
    assert.equal(curatedFail.json.reason, 'provenance_sources_required');

    const refDraftPath = path.join(dir, 'curated.draft.json');
    const refKdnaPath = path.join(dir, 'curated-ref.kdna');
    const refDraft = makeRichDraft({ slug: 'curated-ref', ownerLabel: 'Curator', version: '1.0.0', includeConflictEdge: false });
    refDraft.sources = [{
      id: 'src:rfc-example',
      title: 'Public Engineering Standard RFC',
      identity: 'RFC-9999',
      uri: 'https://example.org/standards/rfc-9999',
    }];
    refDraft.judgments[0].source_refs = ['src:rfc-example'];
    fs.writeFileSync(refDraftPath, JSON.stringify(refDraft, null, 2));
    assert.equal((await invoke(['create', '--draft', refDraftPath, '--output', refKdnaPath])).code, 0);
    const curatedOk = await invoke([
      'hub-manifest', refKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'curated-ref',
      '--release-url', 'https://github.com/alice-dev/curated-ref/releases/tag/v1.0.0',
      '--category', 'curated-reference',
    ]);
    assert.equal(curatedOk.code, 0, curatedOk.text);
    assert.deepEqual(curatedOk.json.provenance_sources, [{
      title: 'Public Engineering Standard RFC',
      url: 'https://example.org/standards/rfc-9999',
      attribution_role: 'primary-public-source',
    }]);

    // 7. Protected .kdna container fails closed
    const lockedPath = path.join(dir, 'locked.kdna');
    process.env.KDNA_HUB_TEST_PW = 'hub-manifest-secret-2026';
    try {
      assert.equal((await invoke(['protect', enKdnaPath, '--output', lockedPath, '--password-env', 'KDNA_HUB_TEST_PW'])).code, 0);
    } finally {
      delete process.env.KDNA_HUB_TEST_PW;
    }
    const lockedFail = await invoke([
      'hub-manifest', lockedPath,
      '--owner', 'alice-dev',
      '--slug', 'locked-work',
      '--release-url', 'https://github.com/alice-dev/locked-work/releases/tag/v1.0.0',
    ]);
    assert.equal(lockedFail.code, 1);
    assert.equal(lockedFail.json.code, 'KDNA_HUB_MANIFEST_INVALID');
    assert.equal(lockedFail.json.reason, 'protected_container_refused');

    // 8. Container with system warning OR transitive closure cascade fails closed with KDNA_HUB_MANIFEST_LINT_FAILED
    const cascadeDraftPath = path.join(dir, 'cascade.draft.json');
    const cascadeKdnaPath = path.join(dir, 'cascade-work.kdna');
    const cascadeDraft = makeRichDraft({ slug: 'cascade-work', ownerLabel: 'Cascade Team', version: '1.0.0', includeConflictEdge: true });
    fs.writeFileSync(cascadeDraftPath, JSON.stringify(cascadeDraft, null, 2));
    assert.equal((await invoke(['create', '--draft', cascadeDraftPath, '--output', cascadeKdnaPath])).code, 0);
    const cascadeFail = await invoke([
      'hub-manifest', cascadeKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'cascade-work',
      '--release-url', 'https://github.com/alice-dev/cascade-work/releases/tag/v1.0.0',
    ]);
    assert.equal(cascadeFail.code, 1);
    assert.equal(cascadeFail.json.code, 'KDNA_HUB_MANIFEST_LINT_FAILED');
    assert.equal(cascadeFail.json.reason, 'closure_not_clean');

    const warnDraftPath = path.join(dir, 'warn.draft.json');
    const warnKdnaPath = path.join(dir, 'warn-work.kdna');
    const warnDraft = JSON.parse(fs.readFileSync(enDraftPath, 'utf8'));
    warnDraft.asset.id = 'warn-work';
    warnDraft.relationships.push({
      id: 'rel:support-same-pair',
      kind: 'support',
      from: warnDraft.relationships.find(r => r.kind === 'conflict').from,
      to: warnDraft.relationships.find(r => r.kind === 'conflict').to,
      statement: 'Contradictory support edge on already-conflicting pair.',
    });
    fs.writeFileSync(warnDraftPath, JSON.stringify(warnDraft, null, 2));
    assert.equal((await invoke(['create', '--draft', warnDraftPath, '--output', warnKdnaPath])).code, 0);
    const warnFail = await invoke([
      'hub-manifest', warnKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'warn-work',
      '--release-url', 'https://github.com/alice-dev/warn-work/releases/tag/v1.0.0',
    ]);
    assert.equal(warnFail.code, 1);
    assert.equal(warnFail.json.code, 'KDNA_HUB_MANIFEST_LINT_FAILED');
    assert.equal(warnFail.json.reason, 'system_warnings_present');

    // 9. Prohibited endorsement / retired brand phrasing fails closed
    const badBrandDraftPath = path.join(dir, 'brand.draft.json');
    const badBrandKdnaPath = path.join(dir, 'brand-work.kdna');
    const badBrandDraft = makeRichDraft({ slug: 'brand-work', ownerLabel: 'Brand Team', version: '1.0.0', includeConflictEdge: false });
    badBrandDraft.asset.summary = 'Officially endorsed checklist for KDNA ID sign-in flows.';
    fs.writeFileSync(badBrandDraftPath, JSON.stringify(badBrandDraft, null, 2));
    assert.equal((await invoke(['create', '--draft', badBrandDraftPath, '--output', badBrandKdnaPath])).code, 0);
    const brandFail = await invoke([
      'hub-manifest', badBrandKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'brand-work',
      '--release-url', 'https://github.com/alice-dev/brand-work/releases/tag/v1.0.0',
    ]);
    assert.equal(brandFail.code, 1);
    assert.equal(brandFail.json.code, 'KDNA_HUB_MANIFEST_INVALID');
    assert.equal(brandFail.json.reason, 'prohibited_policy_phrasing');

    // 10. Symlink input file fails closed
    const symPath = path.join(dir, 'symlink.kdna');
    fs.symlinkSync(enKdnaPath, symPath);
    const symFail = await invoke([
      'hub-manifest', symPath,
      '--owner', 'alice-dev',
      '--slug', 'ci-gate-work',
      '--release-url', 'https://github.com/alice-dev/ci-gate-work/releases/tag/v1.2.0',
    ]);
    assert.equal(symFail.code, 1);
    assert.equal(symFail.json.code, 'KDNA_ASSET_INPUT_INVALID');

    // 11. Missing required args, floating ref URL, invalid args fail closed
    assert.equal((await invoke(['hub-manifest', enKdnaPath])).code, 2);
    assert.equal((await invoke(['hub-manifest', enKdnaPath, '--owner', 'UPPER', '--slug', 'ok-slug', '--release-url', 'https://github.com/a/b/releases/tag/v1'])).code, 2);
    assert.equal((await invoke(['hub-manifest', enKdnaPath, '--owner', 'alice', '--slug', 'ok-slug', '--release-url', 'https://github.com/a/b/releases/tag/v1', '--out', 'bad.txt'])).code, 2);
    const floatFail = await invoke([
      'hub-manifest', enKdnaPath,
      '--owner', 'alice-dev',
      '--slug', 'ci-gate-work',
      '--release-url', 'https://raw.githubusercontent.com/alice-dev/ci-gate-work/main/ci-gate-work.kdna',
    ]);
    assert.equal(floatFail.code, 1);
    assert.equal(floatFail.json.code, 'KDNA_HUB_MANIFEST_INVALID');
    assert.equal(floatFail.json.reason, 'floating_ref_rejected');

    // 12. Default --help stays strictly 26 lines and hides hub-manifest; explain covers new error codes
    const helpRes = await invoke(['--help']);
    assert.equal(helpRes.code, 0);
    assert.equal(helpRes.text.trimEnd().split('\n').length, 26);
    assert.ok(!helpRes.text.includes('hub-manifest'));
    assert.equal((await invoke(['explain', 'KDNA_HUB_MANIFEST_INVALID'])).code, 0);
    assert.equal((await invoke(['explain', 'KDNA_HUB_MANIFEST_LINT_FAILED'])).code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
