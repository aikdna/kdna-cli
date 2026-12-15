"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const target = process.env.KDNA_CLI_TARGET_ROOT || path.resolve(__dirname, "..");
const pkg = require(path.join(target, "package.json"));
const bin = path.join(target, pkg.bin.kdna);

test("default help is slim (<= 35 lines) and read help / help --all separate whole_asset delivery, model input and the envelope budget", () => {
  const slim = spawnSync(process.execPath, [bin], { encoding: "utf8" });
  assert.equal(slim.status, 0, slim.stderr);
  const slimLines = slim.stdout.trimEnd().split("\n");
  assert.ok(slimLines.length <= 35, `expected <= 35 lines, got ${slimLines.length}`);
  assert.ok(Buffer.byteLength(slim.stdout, "utf8") < 2048, "expected slim help < 2 KB");
  assert.ok(slim.stdout.includes('Run "kdna help --all" to see all 29 commands.'));

  for (const args of [["read", "--help"], ["help", "read"], ["help", "--all"]]) {
    const result = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    for (const phrase of [
      "whole_asset returns the Core asset closure",
      "may defer judgment bodies behind handles",
      "default body view can list the catalog with zero judgment bodies",
      "one session request with multiple judgment_ids",
      "--budget counts the complete final JCS read envelope",
      "Keep this disclosure budget separate from the",
      "model context budget",
    ]) {
      assert.ok(result.stdout.includes(phrase), `${args.join(" ")}: missing "${phrase}"`);
    }
  }
});
