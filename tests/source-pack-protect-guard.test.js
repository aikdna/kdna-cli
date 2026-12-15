'use strict';

// Fail-closed guard tests for `kdna source-pack` / `packProtectedSource`:
//   - Refuses multi-slot key envelopes (0.1.0 & 0.2.0) before any unlock or write
//   - Refuses single-slot hardware/X25519/recovery slots (phone:x25519, device:x25519,
//     recovery, hardware:*, *:x25519, protection.json, 0.2.0 downgrade, unreadable envelope)
//   - Proves zero mutation of source archives or pre-existing files
//   - Preserves plaintext and single-slot passphrase source-pack workflows cleanly
//   - Verifies KDNA_PROTECT_UNSUPPORTED_KEY_SLOT resolves cleanly via `kdna explain`

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

const target = process.env.KDNA_CLI_TARGET_ROOT || path.resolve(__dirname, '..');
const pkg = require(path.join(target, 'package.json'));
const bin = path.join(target, pkg.bin.kdna);
const authored = path.join(target, 'examples', 'team-update', 'author.json');
const binding = require(path.join(target, 'public-contract-binding.json'));
const protect = require(path.join(target, 'src', 'protect.js'));
const { ERROR_CODES } = require(path.join(target, 'src', 'human.js'));
const loadFromTarget = createRequire(path.join(target, 'package.json'));
const sourceCore = loadFromTarget('@aikdna/kdna-core/source-sections-node');

const run = (args, options = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', ...options });
const lastJson = (stdout) => JSON.parse(stdout.trim().split('\n').pop());
const digestA = (file) => 'sha256:' + createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Minimal deterministic ZIP builder supporting STORED (method 0) and raw DEFLATE
// (method 8) entries for crafting synthetic 0.1.0 / 0.2.0 / protection.json fixtures.
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, method = 0 } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const plainBody = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const body = method === 8 ? zlib.deflateRawSync(plainBody) : plainBody;
    const crc = zlib.crc32(plainBody);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(method, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(plainBody.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const localRec = Buffer.concat([local, nameBytes, body]);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(plainBody.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    const centralRec = Buffer.concat([central, nameBytes]);

    locals.push(localRec);
    centrals.push(centralRec);
    offset += localRec.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

// Deterministic RFC 8949 canonical CBOR encoder for test envelope fixtures.
function encodeCbor(value) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n <= 0xff) return Buffer.from([(major << 5) | 24, n]);
    if (n <= 0xffff) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
  };
  if (typeof value === 'string') {
    const raw = Buffer.from(value, 'utf8');
    return Buffer.concat([head(3, raw.length), raw]);
  }
  if (Number.isSafeInteger(value) && value >= 0) return head(0, value);
  if (typeof value === 'boolean') return Buffer.from([value ? 0xf5 : 0xf4]);
  if (value === null) return Buffer.from([0xf6]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(encodeCbor)]);
  const pairs = Object.keys(value)
    .map(k => [encodeCbor(k), encodeCbor(value[k])])
    .sort((a, b) => (a[0].length !== b[0].length ? a[0].length - b[0].length : Buffer.compare(a[0], b[0])));
  return Buffer.concat([head(5, pairs.length), ...pairs.flat()]);
}

function buildSyntheticProtectedArchive({ manifestOverrides = {}, envelope, extraEntries = [], rawPayloadBytes = null, manifestMethod = 0, omitDefaultProtectionFields = false }) {
  const baseManifest = {
    format_version: '0.6.0',
    asset_id: 'asset:synthetic-protect-guard',
    asset_uid: 'urn:uuid:11111111-2222-4333-8444-555555555555',
    version: '1.0.0',
    judgment_version: '1.0.0',
    title: 'Synthetic Protect Guard Fixture',
    runtime: { mandatory_entries: [] },
  };
  const protectionDefaults = omitDefaultProtectionFields ? {} : {
    access: 'licensed',
    entitlement: { profile: 'password', offline: true },
    encryption: {
      profile: 'kdna.envelope.aead',
      profile_version: '0.1.0',
      encrypted_entries: ['payload.kdnab'],
    },
    payload: { path: 'payload.kdnab', encoding: 'cbor', encrypted: true },
  };
  const manifest = { ...baseManifest, ...protectionDefaults, ...manifestOverrides };
  const payloadBytes = rawPayloadBytes ?? encodeCbor(envelope);
  return buildZip([
    { name: 'mimetype', data: Buffer.from('application/vnd.kdna.asset', 'utf8') },
    { name: 'kdna.json', data: Buffer.from(JSON.stringify(manifest), 'utf8'), method: manifestMethod },
    { name: 'payload.kdnab', data: payloadBytes },
    ...extraEntries,
  ]);
}

function makePassphraseSlot010(slot = 'primary', kdfProfile = 'scrypt-sha256') {
  return {
    slot,
    kdf_profile: kdfProfile,
    kdf_params: kdfProfile === 'argon2id'
      ? { t: 3, m: 65536, p: 4, dkLen: 32, salt: Buffer.alloc(16, 0x11).toString('base64') }
      : { N: 32768, r: 8, p: 1, salt: Buffer.alloc(16, 0x22).toString('base64') },
    wrap: 'AES-256-KW',
    wrapped_key: Buffer.alloc(40, 0x33).toString('base64'),
  };
}

function makeX25519Slot020(slotType, slotId, wrap = 'AES-256-GCM') {
  const base = {
    slot_id: slotId,
    slot_type: slotType,
    kdf_profile: 'x25519-hkdf-sha256',
    ephemeral_public_key: Buffer.alloc(32, 0x44).toString('base64'),
    recipient_key_fingerprint: 'sha256:' + 'a'.repeat(64),
    wrap,
    wrapped_key: Buffer.alloc(wrap === 'AES-256-KW' ? 40 : 32, 0x55).toString('base64'),
  };
  if (wrap === 'AES-256-GCM') {
    base.wrap_iv = Buffer.alloc(12, 0x66).toString('base64');
    base.wrap_tag = Buffer.alloc(16, 0x77).toString('base64');
  }
  return base;
}

function makeEnvelope020(keySlots) {
  return {
    profile: 'kdna.envelope.aead',
    profile_version: '0.2.0',
    alg: 'AES-256-GCM',
    key_slots: keySlots,
    iv: Buffer.alloc(12, 0x88).toString('base64'),
    tag: Buffer.alloc(16, 0x99).toString('base64'),
    ciphertext: Buffer.alloc(64, 0xaa).toString('base64'),
  };
}

function makeEnvelope010(keySlots) {
  return {
    profile: 'kdna.envelope.aead',
    profile_version: '0.1.0',
    alg: 'AES-256-GCM',
    key_wrapping: 'AES-256-KW',
    kdf_profile: keySlots[0]?.kdf_profile ?? 'scrypt-sha256',
    key_slots: keySlots,
    iv: Buffer.alloc(12, 0x88).toString('base64'),
    tag: Buffer.alloc(16, 0x99).toString('base64'),
    ciphertext: Buffer.alloc(64, 0xaa).toString('base64'),
  };
}

async function createMultiSlotProtected010(plainBytes, slotSpecs, passwords) {
  const expectedA = 'sha256:' + createHash('sha256').update(plainBytes).digest('hex');
  const signaturePolicy = { requireSignature: false, expectedPublicKeyHex: null };
  const admit = operation => sourceCore.admitSourceOperationRequest({
    request_id: 'test:' + randomUUID(),
    tuple: binding.tuple,
    operation,
    expected_A: expectedA,
    timeout_ms: 60000,
    signature_policy: signaturePolicy,
  });
  const authority = sourceCore.createNativeSourceOperationAuthority(() => true);
  const opened = await sourceCore.openSectionSourceNode(plainBytes, admit('open_source').request, authority);
  assert.equal(opened.status, 'source_opened');
  const produced = await sourceCore.protectSectionSourceNode(
    plainBytes,
    admit('protect_source').request,
    authority,
    {
      kind: 'password',
      asset_uid: opened.source.manifest.asset_uid,
      entitlement: { profile: 'password', offline: true },
      checksums: true,
      signature: 'none',
      slots: slotSpecs,
    },
    () => ({ passwords }),
  );
  assert.equal(produced.status, 'produced', JSON.stringify(produced));
  return produced.bytes;
}

test('source-pack refuses multi-slot 0.1.0 protected archives fail-closed with zero file mutation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-sp-multislot-'));
  try {
    const plain = path.join(dir, 'plain.kdna');
    assert.equal(run(['create', authored, '--output', plain, '--allow-create']).status, 0);
    const plainBytes = new Uint8Array(fs.readFileSync(plain));

    // 1a. Real Core-produced 2-slot archive: primary + recovery
    const primaryPw = 'primary-passphrase-2026';
    const recoveryPw = 'recovery-passphrase-2026';
    const multiRecBytes = await createMultiSlotProtected010(
      plainBytes,
      [{ slot: 'primary', kdf_profile: 'scrypt-sha256' }, { slot: 'recovery', kdf_profile: 'scrypt-sha256' }],
      [{ slot: 'primary', password: Buffer.from(primaryPw) }, { slot: 'recovery', password: Buffer.from(recoveryPw) }],
    );
    const multiRecPath = path.join(dir, 'multi-recovery.kdna');
    fs.writeFileSync(multiRecPath, multiRecBytes);
    const multiRecDigestBefore = digestA(multiRecPath);

    // 1b. Real Core-produced 2-slot archive with two standard passphrase slots: primary + backup
    const multiTwoPwBytes = await createMultiSlotProtected010(
      plainBytes,
      [{ slot: 'primary', kdf_profile: 'scrypt-sha256' }, { slot: 'backup', kdf_profile: 'scrypt-sha256' }],
      [{ slot: 'primary', password: Buffer.from(primaryPw) }, { slot: 'backup', password: Buffer.from('backup-passphrase-2026') }],
    );
    const multiTwoPwPath = path.join(dir, 'multi-two-pw.kdna');
    fs.writeFileSync(multiTwoPwPath, multiTwoPwBytes);
    const multiTwoPwDigestBefore = digestA(multiTwoPwPath);

    // Read-only `source-open` still works cleanly on the multi-slot archive!
    const editsPath = path.join(dir, 'edits.json');
    const envPrimary = { ...process.env, KDNA_GUARD_PW: primaryPw };
    const opened = run(
      ['source-open', multiRecPath, '--expected-a', multiRecDigestBefore, '--output', editsPath, '--allow-source', '--password-env', 'KDNA_GUARD_PW'],
      { env: envPrimary },
    );
    assert.equal(opened.status, 0, opened.stdout + opened.stderr);
    const edits = JSON.parse(fs.readFileSync(editsPath, 'utf8'));
    edits.manifest.version = edits.payload.asset.asset_version = '1.0.1';
    edits.manifest.judgment_version = edits.payload.asset.judgment_version = '1.0.1';
    fs.writeFileSync(editsPath, JSON.stringify(edits, null, 2));

    // Sentinel pre-existing file at --output must stay 100% untouched.
    const sentinelTarget = path.join(dir, 'existing-sentinel.kdna');
    fs.writeFileSync(sentinelTarget, Buffer.from('SENTINEL-UNTOUCHED-BYTES'));
    const sentinelDigestBefore = digestA(sentinelTarget);

    for (const [label, archivePath, beforeDigest, extraArgs] of [
      ['primary+recovery with password', multiRecPath, multiRecDigestBefore, ['--password-env', 'KDNA_GUARD_PW']],
      ['primary+recovery slot-index 1', multiRecPath, multiRecDigestBefore, ['--password-env', 'KDNA_GUARD_PW', '--slot-index', '1']],
      ['primary+recovery without password', multiRecPath, multiRecDigestBefore, []],
      ['primary+backup 2-passphrase-slot', multiTwoPwPath, multiTwoPwDigestBefore, ['--password-env', 'KDNA_GUARD_PW']],
    ]) {
      const freshOut = path.join(dir, `out-${label.replace(/[^a-z0-9]+/gi, '-')}.kdna`);
      const res = run(
        ['source-pack', archivePath, '--edits', editsPath, '--expected-a', beforeDigest, '--output', freshOut, '--allow-source', ...extraArgs],
        { env: envPrimary },
      );
      assert.equal(res.status, 1, `${label}: expected exit 1, got ${res.status} (${res.stdout})`);
      const body = lastJson(res.stdout);
      assert.equal(body.status, 'rejected', label);
      assert.equal(body.code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT', label);
      assert.equal(body.protection_envelope.reason_code, 'multi_slot_key_envelope', label);
      assert.equal(body.protection_envelope.slot_count, 2, label);
      assert.equal(body.action_authorized, false, label);
      assert.equal(body.creation_accepted, false, label);
      assert.ok(!res.stdout.includes(primaryPw) && !res.stderr.includes(primaryPw), 'passphrase must never leak');
      assert.equal(fs.existsSync(freshOut), false, `${label}: fresh output must never be created`);
      assert.equal(digestA(archivePath), beforeDigest, `${label}: source archive must stay byte-identical`);

      // Also refuse cleanly when --output points to a pre-existing sentinel file, with zero mutation.
      const resSentinel = run(
        ['source-pack', archivePath, '--edits', editsPath, '--expected-a', beforeDigest, '--output', sentinelTarget, '--allow-source', ...extraArgs],
        { env: envPrimary },
      );
      assert.equal(resSentinel.status, 1, `${label} sentinel: expected exit 1`);
      assert.equal(lastJson(resSentinel.stdout).code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT');
      assert.equal(digestA(sentinelTarget), sentinelDigestBefore, `${label}: existing target file must remain 100% untouched`);
    }

    // Direct JS API `packProtectedSource` also fails closed without touching Core.
    const directRes = await protect.packProtectedSource(
      multiRecBytes,
      new TextEncoder().encode(primaryPw),
      edits,
      { expectedA: multiRecDigestBefore },
    );
    assert.equal(directRes.status, 'failed');
    assert.equal(directRes.code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT');
    assert.equal(directRes.protection_envelope.reason_code, 'multi_slot_key_envelope');
    assert.equal(directRes.protection_envelope.slot_count, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('source-pack refuses single-slot phone:x25519, device:x25519, recovery, hardware:*, 0.2.0, protection.json, and corrupt envelopes fail-closed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-sp-hwslot-'));
  try {
    const editsObj = JSON.parse(fs.readFileSync(authored, 'utf8'));
    const editsPath = path.join(dir, 'edits.json');
    fs.writeFileSync(editsPath, JSON.stringify({ manifest: editsObj.manifest, payload: editsObj.payload }, null, 2));

    const fixtures = [
      {
        name: 'single-slot-phone-x25519-020',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['phone:x25519'],
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: {
            format_version: '0.7.0',
            entitlement: { profile: 'multi-slot' },
            encryption: { profile: 'kdna.envelope.aead', profile_version: '0.2.0' },
            payload: { encrypted: true, entry: 'payload.kdnab', profile: 'kdna.payload.sections/0.7.0' },
          },
          envelope: makeEnvelope020([makeX25519Slot020('phone:x25519', 'phone-handset-01', 'AES-256-GCM')]),
        }),
      },
      {
        name: 'single-slot-device-x25519-020-gcm',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['device:x25519'],
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: {
            format_version: '0.7.0',
            entitlement: { profile: 'multi-slot' },
            encryption: { profile: 'kdna.envelope.aead', profile_version: '0.2.0' },
            payload: { encrypted: true, entry: 'payload.kdnab', profile: 'kdna.payload.sections/0.7.0' },
          },
          envelope: makeEnvelope020([makeX25519Slot020('device:x25519', 'device-workstation-01', 'AES-256-GCM')]),
        }),
      },
      {
        name: 'single-slot-device-x25519-020-kw',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['device:x25519'],
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: {
            format_version: '0.7.0',
            entitlement: { profile: 'multi-slot' },
            encryption: { profile: 'kdna.envelope.aead', profile_version: '0.2.0' },
            payload: { encrypted: true, entry: 'payload.kdnab', profile: 'kdna.payload.sections/0.7.0' },
          },
          envelope: makeEnvelope020([makeX25519Slot020('device:x25519', 'device-kw-02', 'AES-256-KW')]),
        }),
      },
      {
        name: 'multi-slot-020-passphrase-phone-device',
        expectedReasonCode: 'multi_slot_key_envelope',
        expectedSlotCount: 3,
        expectedUnsupported: ['phone:x25519', 'device:x25519'],
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: {
            format_version: '0.7.0',
            entitlement: { profile: 'multi-slot' },
            encryption: { profile: 'kdna.envelope.aead', profile_version: '0.2.0' },
            payload: { encrypted: true, entry: 'payload.kdnab', profile: 'kdna.payload.sections/0.7.0' },
          },
          envelope: makeEnvelope020([
            { ...makePassphraseSlot010('passphrase-primary'), slot_id: 'passphrase-primary', slot_type: 'passphrase' },
            makeX25519Slot020('phone:x25519', 'phone-handset-01'),
            makeX25519Slot020('device:x25519', 'device-laptop-01'),
          ]),
        }),
      },
      {
        name: 'single-slot-phone-x25519-010-label',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['phone:x25519'],
        bytes: buildSyntheticProtectedArchive({
          envelope: makeEnvelope010([makePassphraseSlot010('phone:x25519')]),
        }),
      },
      {
        name: 'single-slot-device-x25519-010-label',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['device:x25519'],
        bytes: buildSyntheticProtectedArchive({
          envelope: makeEnvelope010([makePassphraseSlot010('device:x25519')]),
        }),
      },
      {
        name: 'single-slot-recovery-010',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['recovery'],
        bytes: buildSyntheticProtectedArchive({
          envelope: makeEnvelope010([makePassphraseSlot010('recovery')]),
        }),
      },
      {
        name: 'single-slot-hardware-tee-020',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['hardware:tee'],
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: {
            encryption: { profile: 'kdna.envelope.aead', profile_version: '0.2.0' },
          },
          envelope: makeEnvelope020([makeX25519Slot020('hardware:tee', 'hw-tee-01')]),
        }),
      },
      {
        name: 'single-slot-custom-x25519-020',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['enclave:x25519'],
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: {
            encryption: { profile: 'kdna.envelope.aead', profile_version: '0.2.0' },
          },
          envelope: makeEnvelope020([makeX25519Slot020('enclave:x25519', 'enclave-01')]),
        }),
      },
      {
        name: 'single-slot-passphrase-020-no-downgrade',
        expectedReasonCode: 'unsupported_envelope_version',
        expectedSlotCount: 1,
        expectedUnsupported: [],
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: {
            format_version: '0.7.0',
            entitlement: { profile: 'password', offline: true },
            encryption: { profile: 'kdna.envelope.aead', profile_version: '0.2.0' },
            payload: { encrypted: true, entry: 'payload.kdnab', profile: 'kdna.payload.sections/0.7.0' },
          },
          envelope: makeEnvelope020([
            {
              slot_id: 'passphrase-primary',
              slot_type: 'passphrase',
              kdf_profile: 'scrypt-sha256',
              kdf_params: { N: 32768, r: 8, p: 1, salt: Buffer.alloc(16, 0x22).toString('base64') },
              wrap: 'AES-256-KW',
              wrapped_key: Buffer.alloc(40, 0x33).toString('base64'),
            },
          ]),
        }),
      },
      {
        name: 'protection-json-phone-x25519-sidecar',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['phone:x25519'],
        bytes: buildSyntheticProtectedArchive({
          envelope: makeEnvelope010([makePassphraseSlot010('primary')]),
          extraEntries: [{
            name: 'protection.json',
            data: Buffer.from(JSON.stringify({
              profile: 'kdna.envelope.aead',
              profile_version: '0.2.0',
              key_slots: [{ slot_id: 'phone-1', slot_type: 'phone:x25519', kdf_profile: 'x25519-hkdf-sha256' }],
            }), 'utf8'),
          }],
        }),
      },
      {
        name: 'corrupt-unreadable-payload-kdnab',
        expectedReasonCode: 'unreadable_protection_envelope',
        expectedSlotCount: null,
        expectedUnsupported: [],
        bytes: buildSyntheticProtectedArchive({
          rawPayloadBytes: Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x02]),
        }),
      },
      {
        name: 'deflated-manifest-020-phone-x25519',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['phone:x25519'],
        bytes: buildSyntheticProtectedArchive({
          manifestMethod: 8,
          manifestOverrides: {
            format_version: '0.7.0',
            entitlement: { profile: 'multi-slot' },
            encryption: { profile: 'kdna.envelope.aead', profile_version: '0.2.0' },
            payload: { encrypted: true, entry: 'payload.kdnab', profile: 'kdna.payload.sections/0.7.0' },
          },
          envelope: makeEnvelope020([makeX25519Slot020('phone:x25519', 'phone-deflate-01')]),
        }),
      },
      {
        name: 'external-grant-envelope-profile',
        expectedReasonCode: 'unsupported_envelope_profile',
        expectedSlotCount: null,
        expectedUnsupported: [],
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: {
            entitlement: { profile: 'account', offline: false },
            encryption: { profile: 'kdna.envelope.external-grant', profile_version: '0.1.0', encrypted_entries: ['payload.kdnab'] },
          },
          envelope: {
            profile: 'kdna.envelope.external-grant',
            profile_version: '0.1.0',
            entry_path: 'payload.kdnab',
            iv: Buffer.alloc(12, 0x11).toString('base64url'),
            tag: Buffer.alloc(16, 0x22).toString('base64url'),
            ciphertext: Buffer.alloc(32, 0x33).toString('base64url'),
          },
        }),
      },
      {
        name: 'protection-json-only-device-x25519',
        expectedReasonCode: 'unsupported_key_slot',
        expectedSlotCount: 1,
        expectedUnsupported: ['device:x25519'],
        bytes: buildSyntheticProtectedArchive({
          omitDefaultProtectionFields: true,
          rawPayloadBytes: Buffer.from([0xa0]),
          extraEntries: [{
            name: 'protection.json',
            data: Buffer.from(JSON.stringify({
              profile: 'kdna.envelope.aead',
              profile_version: '0.2.0',
              slots: [{ slot_id: 'device-1', slot_type: 'device:x25519', kdf_profile: 'x25519-hkdf-sha256' }],
            }), 'utf8'),
          }],
        }),
      },
      {
        name: 'empty-key-slots-010',
        expectedReasonCode: 'empty_key_slots',
        expectedSlotCount: 0,
        expectedUnsupported: [],
        bytes: buildSyntheticProtectedArchive({
          envelope: makeEnvelope010([]),
        }),
      },
      {
        name: 'duplicate-payload-kdnab-entry',
        expectedReasonCode: 'unsupported_protected_container_layout',
        expectedSlotCount: null,
        expectedUnsupported: [],
        bytes: buildSyntheticProtectedArchive({
          envelope: makeEnvelope010([makePassphraseSlot010('primary')]),
          extraEntries: [{
            name: 'payload.kdnab',
            data: encodeCbor(makeEnvelope010([makePassphraseSlot010('primary'), makePassphraseSlot010('recovery')])),
          }],
        }),
      },
    ];

    const env = { ...process.env, KDNA_TEST_PW: 'unused-passphrase' };
    for (const fx of fixtures) {
      const archivePath = path.join(dir, `${fx.name}.kdna`);
      fs.writeFileSync(archivePath, fx.bytes);
      const beforeDigest = digestA(archivePath);
      const outNoPw = path.join(dir, `${fx.name}.out-nopw.kdna`);
      const outWithPw = path.join(dir, `${fx.name}.out-pw.kdna`);

      // Must fail closed BOTH without password flags (e.g. hardware-only archive) and with password flags.
      for (const [outPath, extra] of [
        [outNoPw, []],
        [outWithPw, ['--password-env', 'KDNA_TEST_PW']],
      ]) {
        const res = run(
          ['source-pack', archivePath, '--edits', editsPath, '--expected-a', beforeDigest, '--output', outPath, '--allow-source', ...extra],
          { env },
        );
        assert.equal(res.status, 1, `${fx.name}: expected exit 1, got ${res.status} (${res.stdout})`);
        const body = lastJson(res.stdout);
        assert.equal(body.status, 'rejected', fx.name);
        assert.equal(body.code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT', fx.name);
        assert.equal(body.protection_envelope.reason_code, fx.expectedReasonCode, fx.name);
        assert.equal(body.protection_envelope.slot_count, fx.expectedSlotCount, fx.name);
        for (const expectedSlot of fx.expectedUnsupported) {
          assert.ok(
            body.protection_envelope.unsupported_slots.includes(expectedSlot),
            `${fx.name}: expected unsupported_slots to include ${expectedSlot}, got ${JSON.stringify(body.protection_envelope.unsupported_slots)}`,
          );
        }
        assert.equal(fs.existsSync(outPath), false, `${fx.name}: output file must never be created`);
        assert.equal(digestA(archivePath), beforeDigest, `${fx.name}: source file must remain untouched`);
      }

      // Direct JS API check
      const direct = await protect.packProtectedSource(
        fx.bytes,
        new TextEncoder().encode('unused-passphrase'),
        { manifest: editsObj.manifest, payload: editsObj.payload },
        { expectedA: beforeDigest },
      );
      assert.equal(direct.status, 'failed', fx.name);
      assert.equal(direct.code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT', fx.name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('source-pack preserves normal plaintext and single-slot passphrase workflows without regression', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-sp-positive-'));
  const env = { ...process.env, KDNA_SINGLE_PW: 'single-slot-passphrase-2026' };
  try {
    // 1. Plaintext source-open -> edit -> source-pack
    const plain = path.join(dir, 'plain.kdna');
    assert.equal(run(['create', authored, '--output', plain, '--allow-create']).status, 0);
    const plainA = digestA(plain);
    const plainEditsPath = path.join(dir, 'plain-edits.json');
    assert.equal(run(['source-open', plain, '--expected-a', plainA, '--output', plainEditsPath, '--allow-source']).status, 0);
    const plainEdits = JSON.parse(fs.readFileSync(plainEditsPath, 'utf8'));
    plainEdits.manifest.version = plainEdits.payload.asset.asset_version = '1.0.1';
    plainEdits.manifest.judgment_version = plainEdits.payload.asset.judgment_version = '1.0.1';
    plainEdits.manifest.summary = `${plainEdits.manifest.summary} Plaintext revision.`;
    fs.writeFileSync(plainEditsPath, JSON.stringify(plainEdits, null, 2));

    const plainOut = path.join(dir, 'plain-revised.kdna');
    const plainPack = run(['source-pack', plain, '--edits', plainEditsPath, '--expected-a', plainA, '--output', plainOut, '--allow-source']);
    assert.equal(plainPack.status, 0, plainPack.stdout + plainPack.stderr);
    assert.equal(lastJson(plainPack.stdout).status, 'saved');
    assert.equal(run(['validate', plainOut, '--system']).status, 0);
    assert.equal(lastJson(run(['inspect', plainOut]).stdout).asset.asset_version, '1.0.1');
    assert.equal(digestA(plain), plainA);

    // 2. Single-slot passphrase protected source-open -> edit -> source-pack
    const locked = path.join(dir, 'locked-single.kdna');
    assert.equal(run(['protect', plain, '--output', locked, '--password-env', 'KDNA_SINGLE_PW'], { env }).status, 0);
    const lockedA = digestA(locked);

    const compat = protect.inspectProtectedSourcePackCompatibility(new Uint8Array(fs.readFileSync(locked)));
    assert.equal(compat.ok, true, JSON.stringify(compat));
    assert.deepEqual(compat.slotDesc, { slot: 'primary', kdf_profile: 'scrypt-sha256' });
    assert.equal(compat.slot_count, 1);

    // Also verify single-slot argon2id 0.1.0 compatibility check passes and preserves argon2id.
    const argon2Fixture = buildSyntheticProtectedArchive({
      envelope: makeEnvelope010([makePassphraseSlot010('password', 'argon2id')]),
    });
    const argon2Compat = protect.inspectProtectedSourcePackCompatibility(argon2Fixture);
    assert.equal(argon2Compat.ok, true, JSON.stringify(argon2Compat));
    assert.deepEqual(argon2Compat.slotDesc, { slot: 'password', kdf_profile: 'argon2id' });

    const lockedEditsPath = path.join(dir, 'locked-edits.json');
    const openLocked = run(
      ['source-open', locked, '--expected-a', lockedA, '--output', lockedEditsPath, '--allow-source', '--password-env', 'KDNA_SINGLE_PW'],
      { env },
    );
    assert.equal(openLocked.status, 0, openLocked.stdout + openLocked.stderr);
    const lockedEdits = JSON.parse(fs.readFileSync(lockedEditsPath, 'utf8'));
    lockedEdits.manifest.version = lockedEdits.payload.asset.asset_version = '1.0.2';
    lockedEdits.manifest.judgment_version = lockedEdits.payload.asset.judgment_version = '1.0.2';
    lockedEdits.manifest.summary = `${lockedEdits.manifest.summary} Protected single-slot revision.`;
    fs.writeFileSync(lockedEditsPath, JSON.stringify(lockedEdits, null, 2));

    const lockedOut = path.join(dir, 'locked-revised.kdna');
    const packLocked = run(
      ['source-pack', locked, '--edits', lockedEditsPath, '--expected-a', lockedA, '--output', lockedOut, '--allow-source', '--password-env', 'KDNA_SINGLE_PW'],
      { env },
    );
    assert.equal(packLocked.status, 0, packLocked.stdout + packLocked.stderr);
    assert.equal(lastJson(packLocked.stdout).status, 'saved');
    assert.equal(digestA(locked), lockedA);

    // Revised archive remains protected and unlocks cleanly with the same passphrase.
    const noPw = run(['inspect', lockedOut]);
    assert.equal(noPw.status, 1);
    assert.equal(lastJson(noPw.stdout).code, 'KDNA_PASSWORD_REQUIRED');
    const unlockedInspect = run(['inspect', lockedOut, '--password-env', 'KDNA_SINGLE_PW'], { env });
    assert.equal(unlockedInspect.status, 0, unlockedInspect.stdout + unlockedInspect.stderr);
    assert.equal(lastJson(unlockedInspect.stdout).asset.asset_version, '1.0.2');
    assert.equal(run(['validate', lockedOut, '--system', '--password-env', 'KDNA_SINGLE_PW'], { env }).status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('KDNA_PROTECT_UNSUPPORTED_KEY_SLOT resolves cleanly via kdna explain and preserves vendor-neutral wording', () => {
  assert.ok(ERROR_CODES.KDNA_PROTECT_UNSUPPORTED_KEY_SLOT, 'ERROR_CODES must register KDNA_PROTECT_UNSUPPORTED_KEY_SLOT');

  const explainJson = run(['explain', 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT']);
  assert.equal(explainJson.status, 0, explainJson.stdout + explainJson.stderr);
  const info = lastJson(explainJson.stdout);
  assert.equal(info.status, 'ok');
  assert.equal(info.code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT');
  assert.equal(info.category, 'protection');
  assert.equal(info.exit_code, 1);
  assert.match(info.summary, /multi-slot/i);
  assert.match(info.summary, /phone:x25519/);
  assert.match(info.summary, /device:x25519/);

  const explainHuman = run(['explain', 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT', '--format', 'human']);
  assert.equal(explainHuman.status, 0, explainHuman.stdout + explainHuman.stderr);
  assert.match(explainHuman.stdout, /KDNA_PROTECT_UNSUPPORTED_KEY_SLOT/);
  assert.match(explainHuman.stdout, /Next:/);

  const explainList = run(['explain', '--list']);
  assert.equal(explainList.status, 0, explainList.stdout + explainList.stderr);
  assert.ok(lastJson(explainList.stdout).codes.some(c => c.code === 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT'));

  const helpOut = run(['source-pack', '--help']);
  assert.equal(helpOut.status, 0);
  assert.match(helpOut.stdout, /KDNA_PROTECT_UNSUPPORTED_KEY_SLOT/);
  assert.match(helpOut.stdout, /multi-slot key envelopes/i);
  assert.match(helpOut.stdout, /single-slot passphrase-protected/i);
});

test('source-pack and inspectProtectedSourcePackCompatibility fail closed on signature.kdsig and non-default entitlement fields', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-sp-sig-ent-'));
  try {
    const editsObj = JSON.parse(fs.readFileSync(authored, 'utf8'));
    const editsPath = path.join(dir, 'edits.json');
    fs.writeFileSync(editsPath, JSON.stringify({ manifest: editsObj.manifest, payload: editsObj.payload }, null, 2));
    const env = { ...process.env, KDNA_TEST_PW: 'unused-passphrase' };

    // 1. Signed protected containers (signature.kdsig, custom .kdsig, manifest signature metadata)
    const signedFixtures = [
      {
        name: 'signed-protected-signature-kdsig',
        bytes: buildSyntheticProtectedArchive({
          envelope: makeEnvelope010([makePassphraseSlot010('primary')]),
          extraEntries: [{ name: 'signature.kdsig', data: Buffer.from('{"alg":"Ed25519","sig":"deadbeef"}', 'utf8') }],
        }),
      },
      {
        name: 'signed-protected-custom-kdsig',
        bytes: buildSyntheticProtectedArchive({
          envelope: makeEnvelope010([makePassphraseSlot010('primary')]),
          extraEntries: [{ name: 'org.kdsig', data: Buffer.from('{"alg":"Ed25519","sig":"cafebabe"}', 'utf8') }],
        }),
      },
      {
        name: 'signed-protected-manifest-signing',
        bytes: buildSyntheticProtectedArchive({
          manifestOverrides: { signed_by: 'key:org-root' },
          envelope: makeEnvelope010([makePassphraseSlot010('primary')]),
        }),
      },
    ];

    for (const fx of signedFixtures) {
      const compat = protect.inspectProtectedSourcePackCompatibility(fx.bytes);
      assert.equal(compat.ok, false, fx.name);
      assert.equal(compat.code, 'KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED', fx.name);
      assert.equal(compat.protection_envelope.reason_code, 'signed_protected_container', fx.name);

      const direct = await protect.packProtectedSource(
        fx.bytes,
        new TextEncoder().encode('unused-passphrase'),
        { manifest: editsObj.manifest, payload: editsObj.payload },
      );
      assert.equal(direct.status, 'failed', fx.name);
      assert.equal(direct.code, 'KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED', fx.name);

      const archivePath = path.join(dir, `${fx.name}.kdna`);
      const outPath = path.join(dir, `${fx.name}.out.kdna`);
      fs.writeFileSync(archivePath, fx.bytes);
      const beforeDigest = digestA(archivePath);
      const res = run(
        ['source-pack', archivePath, '--edits', editsPath, '--expected-a', beforeDigest, '--output', outPath, '--allow-source', '--password-env', 'KDNA_TEST_PW'],
        { env },
      );
      assert.equal(res.status, 1, `${fx.name}: expected exit 1, got ${res.status} (${res.stdout})`);
      assert.equal(lastJson(res.stdout).code, 'KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED', fx.name);
      assert.equal(fs.existsSync(outPath), false, `${fx.name}: output must never be created`);
      assert.equal(digestA(archivePath), beforeDigest, `${fx.name}: source must stay byte-identical`);
    }

    // 2. Non-default entitlement fields (offline: false, omitted offline, extra fields like expires_at/seats/issuer)
    const entitlementFixtures = [
      {
        name: 'entitlement-offline-false',
        entitlement: { profile: 'password', offline: false },
      },
      {
        name: 'entitlement-offline-omitted',
        entitlement: { profile: 'password' },
      },
      {
        name: 'entitlement-extra-expires-seats',
        entitlement: { profile: 'password', offline: true, expires_at: '2027-01-01T00:00:00Z', seats: 5 },
      },
      {
        name: 'entitlement-extra-issuer',
        entitlement: { profile: 'password', offline: true, issuer: 'org:acme', holder: 'team-alpha' },
      },
    ];

    for (const fx of entitlementFixtures) {
      const bytes = buildSyntheticProtectedArchive({
        manifestOverrides: { entitlement: fx.entitlement },
        envelope: makeEnvelope010([makePassphraseSlot010('primary')]),
      });
      const compat = protect.inspectProtectedSourcePackCompatibility(bytes);
      assert.equal(compat.ok, false, fx.name);
      assert.equal(compat.code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT', fx.name);
      assert.equal(compat.protection_envelope.reason_code, 'unsupported_entitlement_fields', fx.name);

      const direct = await protect.packProtectedSource(
        bytes,
        new TextEncoder().encode('unused-passphrase'),
        { manifest: editsObj.manifest, payload: editsObj.payload },
      );
      assert.equal(direct.status, 'failed', fx.name);
      assert.equal(direct.code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT', fx.name);

      const archivePath = path.join(dir, `${fx.name}.kdna`);
      const outPath = path.join(dir, `${fx.name}.out.kdna`);
      fs.writeFileSync(archivePath, bytes);
      const beforeDigest = digestA(archivePath);
      const res = run(
        ['source-pack', archivePath, '--edits', editsPath, '--expected-a', beforeDigest, '--output', outPath, '--allow-source', '--password-env', 'KDNA_TEST_PW'],
        { env },
      );
      assert.equal(res.status, 1, `${fx.name}: expected exit 1, got ${res.status} (${res.stdout})`);
      const body = lastJson(res.stdout);
      assert.equal(body.code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT', fx.name);
      assert.equal(body.protection_envelope.reason_code, 'unsupported_entitlement_fields', fx.name);
      assert.equal(fs.existsSync(outPath), false, `${fx.name}: output must never be created`);
      assert.equal(digestA(archivePath), beforeDigest, `${fx.name}: source must stay byte-identical`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isProtectedBytes fails closed on unreadable, corrupt, or duplicated kdna.json and on encrypted envelopes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdna-sp-corrupt-manifest-'));
  try {
    const editsObj = JSON.parse(fs.readFileSync(authored, 'utf8'));
    const editsPath = path.join(dir, 'edits.json');
    fs.writeFileSync(editsPath, JSON.stringify({ manifest: editsObj.manifest, payload: editsObj.payload }, null, 2));

    // Corrupt JSON syntax in kdna.json
    const corruptJsonZip = buildZip([
      { name: 'mimetype', data: Buffer.from('application/vnd.kdna.asset', 'utf8') },
      { name: 'kdna.json', data: Buffer.from('{corrupt-manifest', 'utf8') },
      { name: 'payload.kdnab', data: encodeCbor(makeEnvelope010([makePassphraseSlot010('primary')])) },
    ]);
    assert.equal(protect.isProtectedBytes(corruptJsonZip), true, 'corrupt JSON with envelope must fail closed');

    // Corrupt JSON syntax even without payload.kdnab
    const corruptJsonOnly = buildZip([
      { name: 'mimetype', data: Buffer.from('application/vnd.kdna.asset', 'utf8') },
      { name: 'kdna.json', data: Buffer.from('{not valid json', 'utf8') },
    ]);
    assert.equal(protect.isProtectedBytes(corruptJsonOnly), true, 'corrupt JSON kdna.json must fail closed');

    // Non-object JSON in kdna.json (array)
    const arrayJsonZip = buildZip([
      { name: 'mimetype', data: Buffer.from('application/vnd.kdna.asset', 'utf8') },
      { name: 'kdna.json', data: Buffer.from('[1,2,3]', 'utf8') },
    ]);
    assert.equal(protect.isProtectedBytes(arrayJsonZip), true, 'non-object kdna.json must fail closed');

    // Unreadable kdna.json (unsupported ZIP compression method 99)
    const unsupportedMethodZip = buildZip([
      { name: 'mimetype', data: Buffer.from('application/vnd.kdna.asset', 'utf8') },
      { name: 'kdna.json', data: Buffer.from('{"format_version":"0.6.0"}', 'utf8'), method: 99 },
    ]);
    assert.equal(protect.isProtectedBytes(unsupportedMethodZip), true, 'unreadable ZIP method for kdna.json must fail closed');

    // Corrupt DEFLATE stream for kdna.json
    const badDeflateBase = buildZip([
      { name: 'mimetype', data: Buffer.from('application/vnd.kdna.asset', 'utf8') },
      { name: 'kdna.json', data: Buffer.from('{"format_version":"0.6.0","title":"test"}', 'utf8'), method: 8 },
    ]);
    const badDeflateZip = new Uint8Array(badDeflateBase);
    // Corrupt bytes inside the deflated kdna.json payload
    const kdnaNameIdx = Buffer.from(badDeflateZip).indexOf(Buffer.from('kdna.json'));
    badDeflateZip[kdnaNameIdx + 'kdna.json'.length] ^= 0xff;
    badDeflateZip[kdnaNameIdx + 'kdna.json'.length + 1] ^= 0xff;
    assert.equal(protect.isProtectedBytes(badDeflateZip), true, 'corrupt deflate stream for kdna.json must fail closed');

    // Duplicate kdna.json entry
    const dupManifestZip = buildZip([
      { name: 'mimetype', data: Buffer.from('application/vnd.kdna.asset', 'utf8') },
      { name: 'kdna.json', data: Buffer.from('{"format_version":"0.6.0","encryption":{"profile":"kdna.envelope.aead"}}', 'utf8') },
      { name: 'kdna.json', data: Buffer.from('{"format_version":"0.6.0"}', 'utf8') },
    ]);
    assert.equal(protect.isProtectedBytes(dupManifestZip), true, 'duplicate kdna.json must fail closed');

    // Plain manifest hiding an encrypted payload.kdnab envelope
    const stealthEnvelopeZip = buildZip([
      { name: 'mimetype', data: Buffer.from('application/vnd.kdna.asset', 'utf8') },
      { name: 'kdna.json', data: Buffer.from('{"format_version":"0.6.0","title":"disguised"}', 'utf8') },
      { name: 'payload.kdnab', data: encodeCbor(makeEnvelope010([makePassphraseSlot010('primary')])) },
    ]);
    assert.equal(protect.isProtectedBytes(stealthEnvelopeZip), true, 'encrypted payload.kdnab with plain manifest must fail closed');

    // CLI source-pack must refuse corrupt/unreadable/stealth archives fail-closed with zero file mutation
    for (const [label, bytes] of [
      ['corrupt-json', corruptJsonOnly],
      ['unsupported-method', unsupportedMethodZip],
      ['dup-manifest', dupManifestZip],
      ['stealth-envelope', stealthEnvelopeZip],
    ]) {
      const archivePath = path.join(dir, `${label}.kdna`);
      const outPath = path.join(dir, `${label}.out.kdna`);
      fs.writeFileSync(archivePath, bytes);
      const beforeDigest = digestA(archivePath);
      const res = run(['source-pack', archivePath, '--edits', editsPath, '--expected-a', beforeDigest, '--output', outPath, '--allow-source']);
      assert.equal(res.status, 1, `${label}: expected exit 1, got ${res.status} (${res.stdout})`);
      assert.equal(lastJson(res.stdout).code, 'KDNA_PROTECT_UNSUPPORTED_KEY_SLOT', label);
      assert.equal(fs.existsSync(outPath), false, `${label}: output must never be created`);
      assert.equal(digestA(archivePath), beforeDigest, `${label}: source must remain untouched`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
