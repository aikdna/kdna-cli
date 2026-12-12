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
const { parsePullTarget, validatePullTransportUrl } = require('../src/pull.js');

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
        focus: 'Gate automated deployment on deterministic closure checks',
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
        focus: 'Enforce canary traffic ceiling before full promotion',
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
        focus: 'Collect deterministic post-build digest evidence',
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
        focus: 'Halt automated promotion during active SEV-1 incident',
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

    // 1. Requires --allow-read
    const noPerm = await invoke(['test', kdnaOkPath, '--suite', suitePath]);
    assert.equal(noPerm.code, 1);
    assert.equal(noPerm.json.code, 'KDNA_READ_PERMISSION_REQUIRED');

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

    // 7. Check docs/examples/kdna-ci.yml template integrity
    const ciTemplatePath = path.join(__dirname, '..', 'docs', 'examples', 'kdna-ci.yml');
    assert.equal(fs.existsSync(ciTemplatePath), true);
    const ciTemplate = fs.readFileSync(ciTemplatePath, 'utf8');
    assert.match(ciTemplate, /kdna lint .*--closure/);
    assert.match(ciTemplate, /kdna diff .*--format human/);
    assert.match(ciTemplate, /kdna test .*--suite/);
    assert.doesNotMatch(ciTemplate, /\/Users\//);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
