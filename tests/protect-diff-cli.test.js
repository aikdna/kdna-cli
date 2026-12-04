"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { createHash, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");

const target = process.env.KDNA_CLI_TARGET_ROOT || path.resolve(__dirname, "..");
const pkg = require(path.join(target, "package.json"));
const bin = path.join(target, pkg.bin.kdna);
const authored = path.join(target, "examples", "team-update", "author.json");

const run = (args, options = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", ...options });
const last = (stdout) => JSON.parse(stdout.trim().split("\n").pop());

// One plain asset, one protected copy and one revised asset are shared by the cases.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kdna-protect-cli-"));
const plain = path.join(dir, "plain.kdna");
const protectedAsset = path.join(dir, "protected.kdna");
const revised = path.join(dir, "revised.kdna");
const passwordFile = path.join(dir, "password.txt");
const wrongFile = path.join(dir, "wrong.txt");
fs.writeFileSync(passwordFile, "correct horse battery staple\n");
fs.writeFileSync(wrongFile, "not the password");

test("setup: create a plain asset and protect it with a password file", () => {
  const created = run(["create", authored, "--output", plain, "--allow-create"]);
  assert.equal(created.status, 0, created.stdout + created.stderr);
  const protectedRun = run(["protect", plain, "--output", protectedAsset, "--password-file", passwordFile]);
  assert.equal(protectedRun.status, 0, protectedRun.stdout + protectedRun.stderr);
  const result = last(protectedRun.stdout);
  assert.equal(result.status, "saved");
  assert.deepEqual(result.protection.encrypted_entries, ["payload.kdnab"]);
  assert.equal(result.action_authorized, false);
  assert.ok(!protectedRun.stdout.includes("correct horse"), "the password never reaches the output");
});

test("protect never replaces a file, needs a password source and refuses argv passwords", () => {
  const again = run(["protect", plain, "--output", protectedAsset, "--password-file", passwordFile]);
  assert.equal(again.status, 1);
  assert.equal(last(again.stdout).code, "KDNA_OUTPUT_EXISTS");
  assert.equal(run(["protect", plain, "--output", path.join(dir, "n.kdna")]).status, 2);
  assert.equal(run(["protect", plain, "--output", path.join(dir, "n.kdna"), "--password", "secret"]).status, 2);
  assert.equal(run(["protect", plain, "--output", path.join(dir, "n.kdna"), "--password-fd", "3", "--password-file", passwordFile]).status, 2);
  assert.equal(run(["protect", plain, "--output", path.join(dir, "n.kdna"), "--password-fd", "1"]).status, 2);
  assert.equal(run(["protect", protectedAsset, "--output", path.join(dir, "again.kdna"), "--password-file", passwordFile]).status, 1);
});

test("a protected asset is refused by name without a password and with a wrong one", () => {
  const none = run(["inspect", protectedAsset]);
  assert.equal(none.status, 1);
  assert.equal(last(none.stdout).code, "KDNA_PASSWORD_REQUIRED");
  const wrong = run(["inspect", protectedAsset, "--password-file", wrongFile]);
  assert.equal(wrong.status, 1);
  assert.equal(last(wrong.stdout).code, "PROTECTION_AUTHENTICATION_FAILED");
  assert.ok(!wrong.stdout.includes("not the password"));
  const empty = path.join(dir, "empty.txt");
  fs.writeFileSync(empty, "\n");
  assert.equal(last(run(["inspect", protectedAsset, "--password-file", empty]).stdout).code, "KDNA_PASSWORD_INVALID");
});

test("inspect and validate unlock a protected asset to the same identity as the plain one", () => {
  const plainView = last(run(["inspect", plain]).stdout);
  const unlocked = run(["inspect", protectedAsset, "--password-file", passwordFile]);
  assert.equal(unlocked.status, 0, unlocked.stdout);
  const view = last(unlocked.stdout);
  assert.deepEqual(view.asset, plainView.asset);
  assert.equal(view.judgment_count, plainView.judgment_count);
  assert.equal(view.protection.status, "unlocked");
  assert.equal(run(["validate", protectedAsset, "--system", "--password-file", passwordFile]).status, 0);
});

test("the password also comes from an inherited descriptor", () => {
  const fd = fs.openSync(passwordFile, "r");
  const result = spawnSync(process.execPath, [bin, "inspect", protectedAsset, "--password-fd", "3"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe", fd] });
  fs.closeSync(fd);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(last(result.stdout).status, "accepted");
});

test("read of a protected asset returns the same judgments as the plain asset", () => {
  const ids = ["update:order", "update:evidence"];
  const args = (file, extra) => ["read", file, "--mode", "exact_selection", ...ids.flatMap((id) => ["--judgment-id", id]), "--allow-read", "--view", "raw", ...extra];
  const open = run(args(protectedAsset, ["--password-file", passwordFile]));
  assert.equal(open.status, 0, open.stdout + open.stderr);
  const plainRead = last(run(args(plain, [])).stdout);
  const protectedRead = last(open.stdout);
  assert.deepEqual(protectedRead.envelope.content.selected.judgment_ids, plainRead.envelope.content.selected.judgment_ids);
  const refusal = run(["read", protectedAsset, "--mode", "catalog", "--allow-read"]);
  assert.equal(refusal.status, 1);
  assert.equal(last(refusal.stdout).code, "KDNA_PASSWORD_REQUIRED");
});

test("protected exact reads honor zero and small byte budgets", async (t) => {
  const { tuple } = require(path.join(target, "public-contract-binding.json"));
  const { asset, judgments } = require(authored).payload;
  const judgmentId = "update:order";
  const statement = judgments.find((judgment) => judgment.id === judgmentId).core_expression.statement;
  const selection = { asset_id: asset.asset_id, asset_version: asset.asset_version, judgment_ids: [judgmentId] };
  const readArgs = ["read", protectedAsset, "--allow-read", "--view", "raw", "--slot-index", "0"];
  const sufficient = 1000000;

  function assertReady(stdout) {
    const reply = JSON.parse(stdout);
    assert.equal(reply.envelope.status, "ready");
    assert.equal(reply.envelope.budget.limit_bytes, sufficient);
    const judgment = reply.envelope.content.closure.find((node) => node.role === "judgment" && node.value.id === judgmentId);
    assert.equal(judgment?.value.core_expression.statement, statement);
  }

  function assertRefused(stdout, code = "KDNA_PROTECTED_READ_FAILED") {
    const reply = JSON.parse(stdout);
    assert.equal(reply.code, code);
    assert.ok(reply.content == null && reply.envelope?.content == null);
    assert.ok(!stdout.includes(statement));
  }

  await t.test("one-shot read", () => {
    const args = [...readArgs, "--mode", "exact_selection", "--judgment-id", judgmentId];
    for (const budget of [0, 1]) {
      const refused = run([...args, "--password-file", passwordFile, "--budget", String(budget)]);
      assert.equal(refused.status, 1, `budget ${budget} must refuse`);
      assertRefused(refused.stdout);
    }
    for (const budgetArgs of [[], ["--budget", String(sufficient)]]) {
      const ready = run([...args, "--password-file", passwordFile, ...budgetArgs]);
      assert.equal(ready.status, 0, ready.stderr);
      assertReady(ready.stdout);
    }
    const wrong = run([...args, "--password-file", wrongFile, "--budget", String(sufficient)]);
    assert.equal(wrong.status, 1);
    assertRefused(wrong.stdout, "PROTECTION_AUTHENTICATION_FAILED");
  });

  await t.test("protected session continues after a budget refusal", () => {
    const request = (budget) => JSON.stringify({ request_id: `test:protected-budget:${budget}`, tuple,
      budget_bytes: budget, mode: "exact_selection", selection, handle: null }) + "\n";
    const args = [...readArgs, "--session", "--password-file"];
    const mixed = run([...args, passwordFile], { input: [0, 1, sufficient].map(request).join("") });
    assert.equal(mixed.status, 1);
    const replies = mixed.stdout.trim().split("\n");
    assert.equal(replies.length, 3);
    assertRefused(replies[0]);
    assertRefused(replies[1]);
    assertReady(replies[2]);
    const wrong = run([...args, wrongFile], { input: request(sufficient) });
    assert.equal(wrong.status, 1);
    assertRefused(wrong.stdout, "PROTECTION_AUTHENTICATION_FAILED");
  });
});

test("a recovery passphrase opens only the explicitly selected slot across local CLI routes", async () => {
  const load = createRequire(path.join(target, "package.json"));
  const source = load("@aikdna/kdna-core/source-sections-node");
  const { tuple } = load("./public-contract-binding.json");
  const plainBytes = fs.readFileSync(plain);
  const expected_A = "sha256:" + createHash("sha256").update(plainBytes).digest("hex");
  const signature_policy = { requireSignature: false, expectedPublicKeyHex: null };
  const admission = operation => source.admitSourceOperationRequest({
    request_id: "test:" + randomUUID(), tuple, operation, expected_A, timeout_ms: 60000, signature_policy,
  });
  const authority = source.createNativeSourceOperationAuthority(() => true);
  const opened = await source.openSectionSourceNode(plainBytes, admission("open_source").request, authority);
  assert.equal(opened.status, "source_opened");
  const recovery = Buffer.from("synthetic recovery phrase for slot one");
  const produced = await source.protectSectionSourceNode(plainBytes, admission("protect_source").request, authority, {
    kind: "password", asset_uid: opened.source.manifest.asset_uid,
    entitlement: { profile: "password", offline: true }, checksums: true, signature: "none",
    slots: ["primary", "recovery"].map(slot => ({ slot, kdf_profile: "scrypt-sha256" })),
  }, () => ({ passwords: [{ slot: "primary", password: Buffer.from("synthetic primary slot credential") }, { slot: "recovery", password: recovery }] }));
  assert.equal(produced.status, "produced");
  const asset = path.join(dir, "multi-slot.kdna"), passwordPath = path.join(dir, "recovery.txt");
  fs.writeFileSync(asset, produced.bytes);
  fs.writeFileSync(passwordPath, recovery, { mode: 0o600 });
  const passwordArgs = ["--password-file", passwordPath];
  const recoveryArgs = [...passwordArgs, "--slot-index", "1"];
  assert.equal(last(run(["inspect", asset, ...passwordArgs]).stdout).code, "PROTECTION_AUTHENTICATION_FAILED");
  for (const args of [
    ["inspect", asset], ["validate", asset, "--system"],
    ["read", asset, "--allow-read", "--mode", "exact_selection", "--judgment-id", "update:order"],
    ["review", asset, "--allow-read", "--format", "json"],
    ["unprotect", asset, "--output", path.join(dir, "recovered.kdna")],
  ]) {
    const result = run([...args, ...recoveryArgs]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(!result.stdout.includes(recovery.toString()));
  }
  const diff = run(["diff", protectedAsset, asset, "--left-password-file", passwordFile,
    "--right-password-file", passwordPath, "--right-slot-index", "1"]);
  assert.equal(diff.status, 0, diff.stdout + diff.stderr);
  const request = { request_id: "test:recovery-catalog", tuple, mode: "catalog", budget_bytes: 1000000, selection: null, handle: null };
  const session = run(["read", asset, "--allow-read", "--session", ...recoveryArgs], { input: JSON.stringify(request) + "\n" });
  assert.equal(session.status, 0, session.stdout + session.stderr);
  assert.ok(last(session.stdout).content.catalog.some(row => row.judgment_id === "update:order"));
  for (const index of ["-1", "01", "16", "Infinity"]) {
    assert.equal(run(["inspect", asset, ...passwordArgs, "--slot-index", index]).status, 2);
  }
  assert.equal(run(["inspect", asset, "--slot-index", "1"]).status, 2);
  assert.equal(run(["inspect", asset, ...passwordArgs, "--slot-index", "2"]).status, 1);
});

test("--compact keeps the answer's judgments and is much smaller than the default body", () => {
  const base = ["read", plain, "--mode", "exact_selection", "--judgment-id", "update:order", "--judgment-id", "update:evidence", "--allow-read"];
  const normal = run(base);
  const compact = run([...base, "--compact"]);
  assert.equal(compact.status, 0, compact.stdout + compact.stderr);
  assert.ok(compact.stdout.length < normal.stdout.length / 2, compact.stdout.length + " vs " + normal.stdout.length);
  assert.ok(compact.stdout.includes("update:order") && compact.stdout.includes("update:evidence"));
  assert.equal(run([...base, "--compact", "--view", "full"]).status, 2);
});

test("--format human renders inspect, validate and read as text and rejects other formats", () => {
  const inspected = run(["inspect", plain, "--format", "human"]);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.ok(!inspected.stdout.trimStart().startsWith("{"));
  assert.ok(inspected.stdout.includes("asset:team-update-format"));
  const validated = run(["validate", plain, "--system", "--format", "human"]);
  assert.equal(validated.status, 0, validated.stderr);
  assert.ok(!validated.stdout.trimStart().startsWith("{"));
  const read = run(["read", plain, "--mode", "exact_selection", "--judgment-id", "update:order,update:evidence", "--allow-read", "--format", "human"]);
  assert.equal(read.status, 0, read.stderr);
  assert.ok(read.stdout.includes("update:order"));
  assert.equal(run(["inspect", plain, "--format", "yaml"]).status, 2);
});

test("diff compares assets, including a protected one, as JSON and as text", () => {
  const input = JSON.parse(fs.readFileSync(authored, "utf8"));
  const judgment = input.payload.judgments.find((entry) => entry.id === "update:order");
  judgment.core_expression.statement = judgment.core_expression.statement + " Keep it under five lines.";
  const file = path.join(dir, "revised.json");
  fs.writeFileSync(file, JSON.stringify(input));
  assert.equal(run(["create", file, "--output", revised, "--allow-create"]).status, 0);
  const identical = run(["diff", plain, plain]);
  assert.equal(identical.status, 0, identical.stdout + identical.stderr);
  assert.equal(last(identical.stdout).identical, true);
  const changed = run(["diff", plain, revised]);
  assert.equal(changed.status, 0, changed.stdout + changed.stderr);
  const result = last(changed.stdout);
  assert.equal(result.identical, false);
  assert.ok(result.judgments.changed.some((entry) => entry.id === "update:order"), JSON.stringify(result.judgments));
  const viaProtected = last(run(["diff", protectedAsset, revised, "--password-file", passwordFile]).stdout);
  assert.ok(viaProtected.judgments.changed.some((entry) => entry.id === "update:order"));
  const human = run(["diff", plain, revised, "--format", "human"]);
  assert.equal(human.status, 0);
  assert.ok(human.stdout.includes("update:order"));
  assert.equal(run(["diff", plain]).status, 2);
  assert.equal(run(["inspect", plain, revised]).status, 2);
  assert.equal(last(run(["diff", protectedAsset, revised]).stdout).code, "KDNA_PASSWORD_REQUIRED");
});

test("unprotect decrypts a protected asset to a plain 0.6.0 container that source-open and diff accept", () => {
  const { createHash } = require("node:crypto");
  const restored = path.join(dir, "restored.kdna");
  assert.equal(run(["unprotect", protectedAsset, "--output", restored]).status, 2);
  assert.equal(run(["unprotect", plain, "--output", restored, "--password-file", passwordFile]).status, 1);
  assert.equal(last(run(["unprotect", plain, "--output", restored, "--password-file", passwordFile]).stdout).code, "KDNA_NOT_PROTECTED");
  assert.equal(last(run(["unprotect", protectedAsset, "--output", restored, "--password-file", wrongFile]).stdout).code, "PROTECTION_AUTHENTICATION_FAILED");
  assert.equal(fs.existsSync(restored), false);

  const ok = run(["unprotect", protectedAsset, "--output", restored, "--password-file", passwordFile]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(last(ok.stdout).status, "saved");
  // Never overwrites an existing output
  assert.equal(last(run(["unprotect", protectedAsset, "--output", restored, "--password-file", passwordFile]).stdout).code, "KDNA_OUTPUT_EXISTS");
  // Restored container requires no password and matches plain asset judgments
  assert.equal(run(["inspect", restored]).status, 0);
  assert.equal(last(run(["diff", plain, restored]).stdout).identical, true);
  const restoredA = "sha256:" + createHash("sha256").update(fs.readFileSync(restored)).digest("hex");
  assert.equal(run(["source-open", restored, "--expected-a", restoredA, "--allow-source"]).status, 0);
});

test("encrypted usability: --password-env, --password-prompt non-TTY fail-closed, plaintext_metadata_notice, inspect --metadata, and rotated-password diff", () => {
  const envLocked = path.join(dir, "env-locked.kdna");
  const envRestored = path.join(dir, "env-restored.kdna");
  const rotatedLocked = path.join(dir, "rotated-locked.kdna");
  const envA = { ...process.env, KDNA_TEST_PASS_A: "alpha-passphrase-2026" };
  const envB = { ...process.env, KDNA_TEST_PASS_B: "beta-passphrase-2026" };
  const envBoth = { ...process.env, KDNA_TEST_PASS_A: "alpha-passphrase-2026", KDNA_TEST_PASS_B: "beta-passphrase-2026" };

  // protect with --password-env emits explicit plaintext_metadata_notice
  const protEnv = run(["protect", plain, "--output", envLocked, "--password-env", "KDNA_TEST_PASS_A"], { env: envA });
  assert.equal(protEnv.status, 0, protEnv.stdout + protEnv.stderr);
  const protRes = last(protEnv.stdout);
  assert.equal(protRes.status, "saved");
  assert.match(protRes.plaintext_metadata_notice, /Outer manifest.*unencrypted.*payload\.kdnab/i);
  assert.deepEqual(protRes.protection.plaintext_metadata, ["kdna.json"]);
  assert.ok(!protEnv.stdout.includes("alpha-passphrase-2026"));

  // protect --format human includes plaintext metadata notice
  const protHuman = run(["protect", revised, "--output", rotatedLocked, "--password-env", "KDNA_TEST_PASS_B", "--format", "human"], { env: envB });
  assert.equal(protHuman.status, 0, protHuman.stdout + protHuman.stderr);
  assert.match(protHuman.stdout, /Notice: Outer manifest/);

  // unset env var fails closed with KDNA_PASSWORD_ENV_UNSET
  const unsetEnv = run(["inspect", envLocked, "--password-env", "KDNA_UNSET_VAR_XYZ"]);
  assert.equal(unsetEnv.status, 1);
  assert.equal(last(unsetEnv.stdout).code, "KDNA_PASSWORD_ENV_UNSET");

  // --password-prompt fails closed immediately on non-TTY stdin (never hangs)
  const nonTty = run(["inspect", envLocked, "--password-prompt"], { input: "" });
  assert.equal(nonTty.status, 1);
  assert.equal(last(nonTty.stdout).code, "KDNA_PASSWORD_TTY_REQUIRED");
  const sessionPrompt = run(["read", envLocked, "--session", "--allow-read", "--password-prompt"], { input: "" });
  assert.equal(sessionPrompt.status, 2);

  // inspect --metadata reads unencrypted outer manifest safely without unlocking payload
  const metaJson = run(["inspect", envLocked, "--metadata"]);
  assert.equal(metaJson.status, 0, metaJson.stdout + metaJson.stderr);
  const meta = last(metaJson.stdout);
  assert.equal(meta.status, "metadata_only");
  assert.equal(meta.locked, true);
  assert.equal(meta.asset.asset_id, "asset:team-update-format");
  assert.equal(meta.protection.status, "locked");
  assert.equal(meta.states.core, "not_evaluated");
  const metaHuman = run(["inspect", envLocked, "--metadata", "--format", "human"]);
  assert.equal(metaHuman.status, 0, metaHuman.stderr);
  assert.match(metaHuman.stdout, /KDNA asset \(unencrypted manifest only\):/);
  assert.match(metaHuman.stdout, /Locked: yes/);
  // inspect locked without --metadata still refuses with KDNA_PASSWORD_REQUIRED + unencrypted_manifest hint
  const lockedNoFlag = run(["inspect", envLocked]);
  assert.equal(lockedNoFlag.status, 1);
  assert.equal(last(lockedNoFlag.stdout).code, "KDNA_PASSWORD_REQUIRED");
  assert.equal(last(lockedNoFlag.stdout).unencrypted_manifest.asset_id, "asset:team-update-format");
  // --metadata cannot combine with password options
  assert.equal(run(["inspect", envLocked, "--metadata", "--password-env", "KDNA_TEST_PASS_A"], { env: envA }).status, 2);

  // --password-env works across inspect, validate, read (including --session), review, unprotect
  assert.equal(run(["inspect", envLocked, "--password-env", "KDNA_TEST_PASS_A"], { env: envA }).status, 0);
  assert.equal(run(["validate", envLocked, "--system", "--password-env", "KDNA_TEST_PASS_A"], { env: envA }).status, 0);
  const envRead = run(["read", envLocked, "--mode", "catalog", "--allow-read", "--password-env", "KDNA_TEST_PASS_A", "--format", "human"], { env: envA });
  assert.equal(envRead.status, 0, envRead.stderr);
  assert.match(envRead.stdout, /update:order/);
  const envReview = run(["review", envLocked, "--allow-read", "--password-env", "KDNA_TEST_PASS_A"], { env: envA });
  assert.equal(envReview.status, 0, envReview.stderr);
  assert.match(envReview.stdout, /`update:order`/);
  const binding = require(path.join(target, "public-contract-binding.json"));
  const sessionReq = JSON.stringify({ request_id: "req:env-session", tuple: binding.tuple, budget_bytes: 1000000, mode: "catalog", selection: null, handle: null }) + "\n";
  const envSession = run(["read", envLocked, "--session", "--allow-read", "--password-env", "KDNA_TEST_PASS_A"], { env: envA, input: sessionReq });
  assert.equal(envSession.status, 0, envSession.stdout + envSession.stderr);
  assert.equal(last(envSession.stdout).status, "catalog_only");
  assert.equal(run(["unprotect", envLocked, "--output", envRestored, "--password-env", "KDNA_TEST_PASS_A"], { env: envA }).status, 0);

  // diff with rotated passphrases via --left-password-env & --right-password-env
  const rotatedDiff = run(["diff", envLocked, rotatedLocked, "--left-password-env", "KDNA_TEST_PASS_A", "--right-password-env", "KDNA_TEST_PASS_B"], { env: envBoth });
  assert.equal(rotatedDiff.status, 0, rotatedDiff.stdout + rotatedDiff.stderr);
  const diffRes = last(rotatedDiff.stdout);
  assert.equal(diffRes.identical, false);
  assert.ok(diffRes.judgments.changed.some((e) => e.id === "update:order"));
  // mixing shared --password-env with --left-password-env fails closed with exit 2
  assert.equal(run(["diff", envLocked, rotatedLocked, "--password-env", "KDNA_TEST_PASS_A", "--left-password-env", "KDNA_TEST_PASS_A"], { env: envBoth }).status, 2);
});
