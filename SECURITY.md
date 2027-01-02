# Security Policy

## Supported versions

The current `@aikdna/kdna-cli` `0.51.x` / `0.50.x` / `0.49.x` / `0.48.x` / `0.47.x` lines (`0.51.0`, `0.50.0`, `0.49.2`, `0.49.1`, `0.49.0`, `0.48.1`, `0.48.0`, `0.47.12`, `0.47.11`, `0.47.10`, `0.47.9`, `0.47.8`, `0.47.7`, `0.47.6`, `0.47.5`, `0.47.4`, `0.47.3`, `0.47.2`, `0.47.1`, `0.47.0`), `0.46.x` line (`0.46.0`), `0.45.x` line (`0.45.2`, `0.45.1`, `0.45.0`), `0.44.x` line (`0.44.0`), and `0.43.x` line (`0.43.5`) are supported; earlier
pre-`0.6.0` (`<= 0.36.1`) and `0.40.x`–`0.42.x` releases are unsupported.
Reports should identify the exact package version or source commit affected.

## Current source boundary

`@aikdna/kdna-cli@0.51.0` supports local offline `init`, `extract-trace`, `compile`,
`validate-input`, `lint`, `create`, `export-draft`, `draft-patch`, `triage-apply`, `activate`, `attribution-check`, `proposal-check`, `proposal-pack`, `propose`, `proposal-apply`, `pull`, `hub-manifest`, `test`, `resolve`, `git-setup`, `protect`, `unprotect`, `diff`, `review`, `convert`, `source-open`,
`source-pack`, `inspect`, `validate`, `read`, `doctor`, `explain`, and `help`, including a process-local
retained Read session (`read --session`). It delegates native container
production, admission, disclosure, migration, and Source operations to the exact
`@aikdna/kdna-core@0.39.3` and `@aikdna/kdna-read@0.16.0` archives bound in
[`public-contract-binding.json`](./public-contract-binding.json). Matching
version strings alone do not substitute for those archive digests.

Technical admission does not establish authorship, Creation acceptance,
permission to disclose content, or authorization to act. Every file operation
requires an explicit file path argument (zero directory scanning or implicit
auto-discovery; `--allow-read`, `--allow-create`, and `--allow-source` remain
accepted as compatibility aliases). Password resolution supports `--password-env`,
`--password-file`, `--password-fd`, `--password-prompt`, `--password-keychain`,
and `--password-cmd` (invoked directly via `execFileSync` with `shell: false`,
refusing shell metacharacters, empty/NUL secrets, and plaintext temp files).
Output can contain asset content and goes to the caller's chosen `stdout`. The
CLI runs offline with the local OS account's privileges and makes no network
requests during local asset operations.

Local password protection (`kdna protect`) encrypts `payload.kdnab` locally with
a Container `0.6.0` authenticated-encryption envelope (`kdna.envelope.aead`:
`scrypt-sha256` / `argon2id` key derivation + `AES-256-KW` key wrapping +
`AES-256-GCM` payload encryption per `RFC-0018`), and `kdna unprotect` decrypts a
password-protected `0.6.0` container back into an unprotected `0.6.0` container
atomically.
Passwords are read once per side per invocation from `--password-env <var>`,
`--password-prompt` (hidden TTY; fails closed on non-TTY), `--password-file <path>`,
or an inherited file descriptor `--password-fd <fd>` (`>= 3`), never from command-line
arguments, and secret buffers are zeroed when the invocation completes. Outer `kdna.json`
manifest fields (`title`, `summary`, `creator`, `keywords`, `version`) remain unencrypted
for file identification while `payload.kdnab` is AEAD-encrypted. `source-open` and
`source-pack` support both public and password-protected `0.6.0` containers (preserving
key-slot KDF parameters on repack and writing extracted `source-open` JSON and
`export-draft` JSON with owner-only `0600` file permissions).

Session input must be valid UTF-8, with at most 1 MiB per line. Expansion
handles are valid only for their original process-local snapshot and issuing
Host provider. Reopening an asset or copying a serialized handle does not
preserve that authority. A failed output write is not acknowledged as delivery:
`run` rejects and the binary exits with code `1`. Writable callbacks control
local write completion; they do not prove remote consumption.

`--allow-create` permits encoding the supplied authored JSON or compiled draft
into a new file. `--allow-source` permits opening, migrating (`0.5.0` -> `0.6.0`
via `convert`), or repacking the explicitly named public asset when paired with
its exact SHA-256 (`--expected-a`, plus a password source when protected). All file-writing routes (`init --output`,
`compile --output`, `source-open --output`, `export-draft --output`, `draft-patch --output`, `review --output`, `create`, `protect`, `unprotect`, `source-pack`, `convert`) refuse
existing files and symlinks (`wx`). Source edits are complete Manifest and
Payload replacements; original resource members are retained and reverified.
These flags do not confer human confirmation or action authority.

Plan admission (`plan`), load/execution (`load`), legacy `pack`/`unpack`,
remote projection, and external action execution remain unavailable. Historical
code under `retired/` is excluded from the published npm package archive and
does not define supported behavior.

## Reporting a vulnerability

Do not open a public issue for a vulnerability. Report privately through
[GitHub Private Vulnerability Reporting](https://github.com/aikdna/kdna-cli/security/advisories/new)
or by email to `hi@aikdna.com` (`security@aikdna.com` also routes to the same
security inbox). Include the affected version or source commit, archive digest
when applicable, Node.js runtime version, reproduction steps, and observed
impact. Avoid including private `.kdna` content unless required to reproduce the
issue.

We acknowledge vulnerability reports within 5 business days and provide a
remediation timeline after triage.

## Supply chain

`@aikdna/kdna-cli` is published only through the repository's audited release
workflow with npm provenance attestations; the local `prepublishOnly` hook fails
closed to prevent ad-hoc local `npm publish` runs. For offline source builds,
install from `release-surface/native-offline-host` using exact vendored
archives, `--offline`, `--ignore-scripts`, and `--omit=optional` as documented
in [`README.md`](./README.md) and [`docs/native-delivery.md`](./docs/native-delivery.md).
Archive SHA-256 and SRI values are recorded in
`release-surface/dependency-archives.json`. Note that KDNA publishes official
packages on **npm under `@aikdna/*` only** (`@aikdna/kdna-cli`,
`@aikdna/kdna-core`, `@aikdna/kdna-read`)—never install unrelated third-party
packages on PyPI or unscoped npm names.

## Preserved historical dependency graph

The byte-preserved `retired/package-lock.json` contains `fast-uri@3.1.5`,
which is affected by the published
[fast-uri security advisories](https://github.com/advisories/GHSA-5jgf-p345-68v8).
The active dependency graph pins `fast-uri@3.1.8` in its exact archive
inventory, and `retired/` is excluded from the published `@aikdna/kdna-cli`
tarball. Keep the preserved `retired/` tree solely for historical baseline
checks on controlled local fixtures; do not deploy it or expose it to untrusted
input.
