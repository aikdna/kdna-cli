'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { parseJsonBytes, readAuthoredInput, saveNewAsset } = require('../src/authored-input.js');

test('JSON transport preserves absence, order and prototype-looking authored keys', () => {
  const value = parseJsonBytes(Buffer.from('{"__proto__":{"x":1},"members":[],"payload":{"values":[0,false,null,"🙂"]}}'));
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.equal(Object.hasOwn(value, '__proto__'), true);
  assert.equal(Object.hasOwn(value, 'manifest'), false);
  assert.deepEqual(value.payload.values, [0, false, null, '🙂']);
  assert.equal({}.x, undefined);
});

test('duplicate decoded keys and lossy JSON representations fail before authoring', () => {
  for (const text of ['{"x":1,"\\u0078":2}', '{"nested":{"x":1,"x":2}}', '1e10000', '"\\ud800"', '"\\udfff"', '{"x":1,}', '[1,]', '01', '{}{}']) {
    assert.throws(() => parseJsonBytes(Buffer.from(text)), undefined, text);
  }
  assert.throws(() => parseJsonBytes(Buffer.from([0xff])));
});

test('authored file transport owns exact bytes, refuses erased fields and bounds decoded bodies', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kdna-authored-'));
  const file = path.join(directory, 'input.json');
  const document = { manifest: {}, payload: {}, members: [{ name: 'attachments/a.bin', type: 'file', mode: 420, bytes_base64: 'AAH/' }] };
  try {
    await fs.writeFile(file, JSON.stringify(document));
    assert.deepEqual(Array.from((await readAuthoredInput(file)).members[0].bytes), [0, 1, 255]);
    for (const bad of [{ ...document, ignored: true }, { ...document, members: [{ ...document.members[0], ignored: true }] },
      { ...document, members: [{ ...document.members[0], bytes_base64: 'AB==' }] },
      { ...document, members: [{ ...document.members[0], bytes_base64: 'AAH/\n' }] },
      { ...document, members: [{ ...document.members[0], bytes_base64: 'AQ' }] }]) {
      await fs.writeFile(file, JSON.stringify(bad));
      await assert.rejects(readAuthoredInput(file));
    }
    const body = Buffer.alloc(8 * 1024 * 1024, 0xa5);
    document.members[0].bytes_base64 = body.toString('base64');
    await fs.writeFile(file, JSON.stringify(document));
    assert.deepEqual(Buffer.from((await readAuthoredInput(file)).members[0].bytes), body);
    document.members[0].bytes_base64 = Buffer.alloc(body.length + 1).toString('base64');
    await fs.writeFile(file, JSON.stringify(document)); await assert.rejects(readAuthoredInput(file));
    const handle = await fs.open(file, 'w'); await handle.truncate(20 * 1024 * 1024 + 1); await handle.close();
    await assert.rejects(readAuthoredInput(file));
    await assert.rejects(readAuthoredInput(directory));
    // Optional externally prepared FIFO fixture verifies ingress cannot wait
    // for a writer; the descriptor's regular-file check must reject it.
    if (process.env.KDNA_CLI_FIFO_FIXTURE) await assert.rejects(readAuthoredInput(process.env.KDNA_CLI_FIFO_FIXTURE));
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('exclusive atomic save preserves old files and symlinks, including competing writers', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kdna-save-'));
  const file = path.join(directory, 'asset.kdna'), old = Buffer.from('old complete asset');
  try {
    await fs.writeFile(file, old);
    await assert.rejects(saveNewAsset(file, Buffer.from('replacement')), { message: 'KDNA_OUTPUT_EXISTS' });
    assert.deepEqual(await fs.readFile(file), old);
    const link = path.join(directory, 'link.kdna'); await fs.symlink(file, link);
    await assert.rejects(saveNewAsset(link, Buffer.from('replacement')), { message: 'KDNA_OUTPUT_EXISTS' });
    assert.deepEqual(await fs.readFile(file), old); assert.equal((await fs.lstat(link)).isSymbolicLink(), true);
    const target = path.join(directory, 'new.kdna'), one = Buffer.alloc(524288, 0x31), two = Buffer.alloc(524288, 0x32);
    const results = await Promise.allSettled([saveNewAsset(target, one), saveNewAsset(target, two)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.find(result => result.status === 'rejected').reason.message, 'KDNA_OUTPUT_EXISTS');
    assert.deepEqual(await fs.readFile(target), results[0].status === 'fulfilled' ? one : two);
    if (process.platform !== 'win32') {
      const currentUmask = process.umask();
      process.umask(currentUmask);
      assert.equal((await fs.stat(target)).mode & 0o777, 0o644 & ~currentUmask);
      const secret = path.join(directory, 'protected.kdna');
      await saveNewAsset(secret, Buffer.from('protected bytes'), () => {}, { mode: 0o600 });
      assert.equal((await fs.stat(secret)).mode & 0o777, 0o600);
      await fs.unlink(secret);
    }
    assert.deepEqual((await fs.readdir(directory)).sort(), ['asset.kdna', 'link.kdna', 'new.kdna']);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('post-publication cleanup failure preserves the saved result and exact bytes', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kdna-retained-temporary-'));
  const file = path.join(directory, 'asset.kdna'), bytes = Buffer.from('complete asset');
  const unlink = fs.unlink;
  try {
    fs.unlink = async candidate => {
      if (path.dirname(candidate) === directory && path.basename(candidate).startsWith('.kdna-save-')) throw new Error('injected cleanup failure');
      return unlink(candidate);
    };
    assert.deepEqual(await saveNewAsset(file, bytes), { cleanup: 'temporary_retained' });
    assert.deepEqual(await fs.readFile(file), bytes);
    assert.equal((await fs.readdir(directory)).length, 2);
  } finally { fs.unlink = unlink; await fs.rm(directory, { recursive: true, force: true }); }
});

test('observed output failure prevents publication before and after staging', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kdna-canceled-save-'));
  try {
    for (const failAt of [1, 2]) {
      let checks = 0;
      await assert.rejects(saveNewAsset(path.join(directory, 'asset.kdna'), Buffer.alloc(1024), () => {
        if (++checks === failAt) throw new Error('output failed');
      }));
      assert.deepEqual(await fs.readdir(directory), []);
    }
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('input-shape failures name the field and reason instead of only refusing', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kdna-authored-diagnostic-'));
  const file = path.join(directory, 'input.json');
  const base = { manifest: {}, payload: {}, members: [] };
  const member = { name: 'attachments/a.bin', type: 'file', mode: 420, bytes_base64: 'AAH/' };
  const cases = [
    ['top-level key missing', (() => { const d = { ...base }; delete d.members; return d; })(),
      { field: '/', reason: 'key_set', missing: ['members'], unexpected: [], expected: ['manifest', 'payload', 'members'] }],
    ['top-level key unexpected', { ...base, extra: 1 },
      { field: '/', reason: 'key_set', missing: [], unexpected: ['extra'], expected: ['manifest', 'payload', 'members'] }],
    ['members null', { ...base, members: null },
      { field: '/members', reason: 'null', expected: 'array of attachment descriptors' }],
    ['members not an array', { ...base, members: 'x' },
      { field: '/members', reason: 'not_array', expected: 'array of attachment descriptors' }],
    ['member key missing', { ...base, members: [{ name: 'a', type: 'file', mode: 420 }] },
      { field: '/members/0', reason: 'key_set', missing: ['bytes_base64'], unexpected: [], expected: ['name', 'type', 'mode', 'bytes_base64'] }],
    ['member value wrong type', { ...base, members: [{ ...member, mode: '420' }] },
      { field: '/members/0/mode', reason: 'wrong_value', expected: 'integer 0..65535', actual: '420' }],
    ['base64 not canonical', { ...base, members: [{ ...member, bytes_base64: 'AB==' }] },
      { field: '/members/0/bytes_base64', reason: 'not_canonical_base64' }],
  ];
  try {
    for (const [label, document, expected] of cases) {
      await fs.writeFile(file, JSON.stringify(document));
      await assert.rejects(readAuthoredInput(file), (error) => {
        assert.equal(error.message, 'KDNA_AUTHORED_INPUT_INVALID', label);
        assert.deepEqual(error.diagnostic, expected, label);
        return true;
      }, label);
    }
    await fs.writeFile(file, JSON.stringify({ ...base, members: [member] }));
    const accepted = await readAuthoredInput(file);
    assert.deepEqual(Array.from(accepted.members[0].bytes), [0, 1, 255]);
    await fs.writeFile(file, 'not json at all');
    await assert.rejects(readAuthoredInput(file), (error) => {
      assert.deepEqual(error.diagnostic, { field: '/', reason: 'not_json', expected: 'one UTF-8 JSON object' });
      return true;
    });
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
