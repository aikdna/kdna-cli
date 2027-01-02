# KDNA CLI Operation Permissions & Offline Password Protection (`0.51.0`)

`@aikdna/kdna-cli@0.51.0` requires explicit file-path arguments (zero directory scanning or auto-discovery; legacy `--allow-read`, `--allow-create`, and `--allow-source` flags remain permanently accepted as silent no-op aliases) and supports offline AEAD password protection (`scrypt-sha256` / `argon2id` + `AES-256-KW` + `AES-256-GCM`, container `0.6.0`) via `--password-env`, `--password-keychain`, `--password-cmd` (`shell: false`), `--password-prompt`, `--password-file`, or `--password-fd`. All operations run locally and permanently require no online account.

## 1. Per-Invocation Operation Flags

| Command | Required Flag / Input | Scope & Guarantee |
| --- | --- | --- |
| `inspect`, `validate`, `lint` | Explicit file path (`--metadata` for pre-unlock outer manifest; `--allow-read` on `lint` to include `.kdna` prose advisories) | Technical admission, digest verification, graph/closure diagnostics, and metadata without disclosing `.kdna` judgment prose unless `--allow-read` is passed. |
| `read`, `review` | `--allow-read` | Admits the named `.kdna` file (and optional `--artifact-digest <sha256:...>`) and discloses the requested catalog, overview, exact selection, target expansion, or single-page author review sheet. |
| `create` | `--allow-create` | Encodes a validated draft (`--draft`) or full authored JSON into a new `.kdna` file; never overwrites an existing file or symlink. |
| `export-draft`, `draft-patch` | `--allow-source` or `--allow-read` on `export-draft`; `--patch <patch.json\|proposal.json>` on `draft-patch` | Reverse-projects a `.kdna` container to `kdna.draft/1` (`0600` permissions; fails closed on unrepresentable `0.6.0` features unless `--allow-lossy` is set) or applies an atomic judgment patch / `kdna.proposal/1.0.0` envelope with fail-closed graph collision checks. |
| `attribution-check`, `proposal-check`, `proposal-pack`, `propose`, `proposal-apply` | Explicit JSON paths (`--receipt <read.json>` optional; `--output <file.json\|dir>` on `proposal-pack`/`propose`; `--proposal <file.proposal.json>` on `proposal-apply`, defaulting to read-only `--dry-run`) | Validates `kdna.attribution/1.0.0` traces against `loaded_judgment_ids` / `T_read` receipts, validates/packs `kdna.proposal/1.0.0` (`RFC-0023` non-destructive `agent_suggested`) envelopes (`0600` permissions), and previews or explicitly applies reviewed proposals (`--apply`, `--allow-high-risk`). |
| `activate` | `--target <live.kdna>` (`<candidate.kdna>` or `--restore <archived.kdna>`, optional `--expect-a <sha256:...>`) | Acquires `<target>.lock`, admits both assets, verifies `asset_uid` lineage and SemVer monotonicity, archives the displaced asset read-only (`0400`) in `.kdna-archive/`, and atomically swaps `<live.kdna>`. |
| `source-open`, `source-pack` | `--allow-source` + `--expected-a <sha256:...>` (+ `--password-*` when protected) | Verifies the exact original container SHA-256 (`--expected-a`), extracts `{manifest, payload}` edits (`0600` permissions), or packs a revised public or password-protected `.kdna` to a new path. |
| `protect`, `unprotect` | `--password-env <var>`, `--password-keychain <service[:account]>`, `--password-cmd <cmd>`, `--password-prompt` (TTY), `--password-file <path>`, or `--password-fd <fd>` | Encrypts a plaintext `0.6.0` `.kdna` into an offline password-protected envelope (`0600` permissions) or restores plaintext bytes to a new file. |

Operation flags apply only to the current CLI invocation; they never grant human confirmation, editorial adoption, or external action authority.

## 2. Revising Checksum-Sealed vs. Cryptographically Signed Containers

- **Unsigned containers with `checksums.json`:** Official distribution `.kdna` files embed an unsigned `checksums.json` entry manifest. After verifying `--expected-a` against the original bytes, `kdna source-pack` (`>=0.45.1`) automatically refreshes `checksums.json` over the revised container entries and re-admits the output before saving.
- **Cryptographically signed containers:** If an asset carries a cryptographic signature entry (e.g., `*.kdsig` / `signature.json` or a manifest signature declaration), `source-pack` fails closed (`KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED`) rather than stripping or forging a signature. Revise from the unencrypted `.authored.json` source and re-sign through your signing authority.

```sh
# Revise an official unsigned .kdna asset directly
ORIG_A="sha256:$(shasum -a 256 work-1.0.0.kdna | awk '{print $1}')"
kdna source-open work-1.0.0.kdna --expected-a "$ORIG_A" --allow-source --output edits.json
# Update manifest.version / payload.asset.asset_version (e.g. 1.0.0 -> 1.0.1) and judgment fields in edits.json
kdna validate-input edits.json --format human
kdna source-pack work-1.0.0.kdna --edits edits.json --expected-a "$ORIG_A" --output work-1.0.1.kdna --allow-source
kdna validate work-1.0.1.kdna --system --format human
kdna diff work-1.0.0.kdna work-1.0.1.kdna --format human
```

## 3. Offline Password Protection (`protect` / `unprotect`)

Passwords in command-line arguments (`argv`) are strictly rejected so secrets never leak via process tables or shell history. Outer `kdna.json` manifest fields (`title`, `summary`, `creator`, `keywords`, `version`) remain unencrypted so readers can identify the file (`kdna inspect --metadata`), while `payload.kdnab` is AEAD-encrypted. For interactive terminal use, pass `--password-prompt` (confirmed twice on `protect`, fails closed on non-TTY); for cross-platform scripts and non-interactive Agent shells, pass `--password-env <VAR>` (or `--password-file` / `--password-fd >= 3`), and use `--left-password-*` / `--right-password-*` on `kdna diff` when comparing rotated passphrases:

```sh
# Interactive TTY prompt (hidden input, confirmed twice on protect)
kdna protect my-work.kdna --output my-work.protected.kdna --password-prompt
kdna inspect my-work.protected.kdna --metadata --format human

# Cross-platform environment variable (works on macOS, Linux, Windows, and Agent subshells)
export KDNA_PASS='...'
kdna read my-work.protected.kdna --mode catalog --allow-read --password-env KDNA_PASS --format human
kdna unprotect my-work.protected.kdna --output my-work.restored.kdna --password-env KDNA_PASS
unset KDNA_PASS
```

## 4. Compression and Protected Containers

`kdna create --compression` accepts `none` (default, `0.6.0` STORED), `rfc0024-tier0`, or `rfc0024-tier1` (`>= 0.47.8`). RFC-0024 compression is refused for password-protected containers (`payload.kdnab`, `manifest.protection`, `manifest.encryption`) and for `access: licensed` containers with `KDNA_COMPRESSION_PROTECTED_CONTAINER`. The shipped macOS Reader unlock parser and the iOS reader currently require every ZIP member to use method `0`, so compressing `kdna.json`, `checksums.json`, `signature.kdsig`, or `attachments/*` inside a protected container would make the asset unreadable on those clients. `--allow-compressed-protected` bypasses this guard only for consumers that explicitly support compressed protected containers; it does not change the asset's password, signature, or license terms.

See [SECURITY.md](../SECURITY.md), [public-contract-binding.json](../public-contract-binding.json), and [docs/authoring-field-reference.md](./authoring-field-reference.md).
