<div align="center">

# KDNA CLI

**Official CLI (`@aikdna/kdna-cli@0.51.0`) for authoring, extracting traces, linting, pulling, resolving, testing, protecting, and selectively reading `.kdna` judgment works.**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](./LICENSE)
[![Container 0.6.0](https://img.shields.io/badge/Container-0.6.0-0ea5e9.svg)](https://github.com/aikdna/kdna)
[![npm @aikdna/kdna-cli@0.51.0](https://img.shields.io/badge/npm-%40aikdna%2Fkdna--cli%400.51.0-cb3837.svg)](https://www.npmjs.com/package/@aikdna/kdna-cli)
[![Node >=22](https://img.shields.io/badge/Node-%3E%3D22-339933.svg)](https://nodejs.org)

[Website](https://aikdna.com) · [Exemplars & Benchmarks](https://aikdna.com/en/explore/systems) · [Downloads](https://aikdna.com/en/downloads) · [Specifications](https://github.com/aikdna/kdna) · [Skills & MCP](https://github.com/aikdna/kdna-skills) · [KDNA Work](https://github.com/aikdna/kdna-work) · [Reference Works](https://github.com/aikdna/kdna-assets)

</div>

---

Public, local, and password-protected `.kdna` workflows in `@aikdna/kdna-cli@0.51.0` run offline on **Node.js `>=22`** and **permanently require no online account**.

## 10-Second Quickstart

Pull a verified public `.kdna` work and load only the judgments relevant to your task—with premises, boundaries, conditional exceptions, and conflict brakes intact:

```sh
# 1. Pull an account-free verified public work from KDNA Hub
npx -y @aikdna/kdna-cli@0.51.0 pull aikdna/code-review-system --lang en --out code-review-system.en.kdna

# 2. Browse the lightweight catalog (human-readable on TTY, JSON when piped)
npx -y @aikdna/kdna-cli@0.51.0 read code-review-system.en.kdna --mode catalog

# 3. Read only the judgments needed for the current task (full supporting & brake closure attached)
npx -y @aikdna/kdna-cli@0.51.0 read code-review-system.en.kdna --mode exact_selection --judgment-id judgment:approve-on-net-code-health-improvement --compact
```

Larger reference works like `code-review-system.en.kdna` (22 judgments, `> 32 KiB` full payload) use the two-step `catalog -> exact_selection` flow above. For compact works (`<= 25` judgments and `<= 32 KiB` emitted output, such as the starter `my-judgments.kdna` created below), load every judgment in one step with `kdna read my-judgments.kdna --all` (or pass `--max-all-bytes <bytes>` when you intentionally want a larger single-step read).

To install `kdna` globally on `PATH`:

```sh
npm install -g @aikdna/kdna-cli@0.51.0
```

### Everyday Workflows

```sh
# Create a native 0.6.0 .kdna work from a starter draft and read it in one step (<= 25 judgments, <= 32 KiB)
kdna init --example --mode interview --output draft.json
kdna validate-input draft.json --format human
kdna create --draft draft.json --output my-judgments.kdna --allow-create
kdna read my-judgments.kdna --all

# Export a one-page author review sheet for human sign-off
kdna review my-judgments.kdna --allow-read --output my-judgments-review.md

# Protect locally with offline AEAD encryption (no plaintext file left on disk)
kdna protect my-judgments.kdna --output locked.kdna --password-prompt
kdna inspect locked.kdna --metadata --format human
KDNA_PASS='a long passphrase' kdna read locked.kdna --mode exact_selection --judgment-id decision:first-dilemma --allow-read --password-env KDNA_PASS --format human

# Compare two versions in plain text
kdna diff my-judgments.kdna revised.kdna --format human
```

Prefer conversational co-creation with an AI agent instead of editing JSON directly? Install [`aikdna/kdna-skills`](https://github.com/aikdna/kdna-skills) (`kdna-creator` and `kdna-loader`, plus local stdio MCP adapter `@aikdna/kdna-mcp-server@0.11.0`). For Python workflows, use `pip install aikdna==1.0.2`. For desktop reading or local workspace authoring on macOS, install **KDNA Reader `v0.4.1`** (`brew install --cask aikdna/tap/kdna-reader`) or **KDNA Work `v0.3.1`** (`brew install --cask aikdna/tap/kdna-work`).

To explore a complete reference work, pull or download ***AIKDNA Whitepaper* `2.2.2`** (`44` judgments, `68` relations, `7` conflict brakes, native `zh-CN` & `en`, by Zhang Ling / 张零, `CC BY 4.0`) from [`dl.aikdna.com/whitepaper/2.2.2/`](https://dl.aikdna.com/whitepaper/2.2.2/kdna-whitepaper-2.2.2.en.kdna), [`aikdna/kdna-assets` (`kdna-whitepaper-2.2.2`)](https://github.com/aikdna/kdna-assets/releases/tag/kdna-whitepaper-2.2.2), or Zenodo DOI [`10.5281/zenodo.24942588`](https://doi.org/10.5281/zenodo.24942588). Account-free domain exemplars and clean benchmarks are also available at [aikdna.com/en/explore/systems](https://aikdna.com/en/explore/systems) ([Human-Sounding Writing `v1.1.0`](https://aikdna.com/en/explore/human-writing) · [Code Review `v1.1.0`](https://aikdna.com/en/explore/code-review)).

---

## Operations & Explicit Permissions

Passwords are read only from `--password-env <var>`, `--password-keychain <service[:account]>`, `--password-cmd <cmd>` (direct `execFileSync` with `shell: false`), `--password-prompt` (hidden TTY), `--password-file`, or an inherited descriptor (`--password-fd`, `>=3`)—never from command-line arguments. Every operation requires an explicit file path (zero implicit directory scanning or auto-discovery), and `--allow-read`, `--allow-create`, and `--allow-source` remain permanently accepted as compatibility aliases. Run `kdna --help` for the 8 core commands or `kdna help --all` for all 33 commands:

| Operation | Command | Explicit Permission |
| --- | --- | --- |
| Scaffold, extract traces, compile, lint, and patch authoring input | `init`, `extract-trace`, `compile`, `validate-input`, `lint` (`--trace-check`), `draft-patch` | None (reads/prints input or writes a new draft/export; `extract-trace --format kdna` requires `--allow-create` or `--confirm-human`) |
| Pack a native `0.6.0` `.kdna` work | `create` | `--allow-create` (atomic no-replace save; optional `--compression none\|rfc0024-tier0\|rfc0024-tier1`) |
| Encrypt or decrypt payload locally with a password | `protect`, `unprotect` | `--password-env`, `--password-prompt`, `--password-file`, or `--password-fd` |
| Inspect metadata, validate integrity, and lint closures | `inspect` (`--metadata`), `validate`, `lint` (`asset.kdna`) | Explicit file path (`--allow-read` on `lint` to disclose prose advisories; password source if protected) |
| Pull verified assets or generate Hub PR manifests | `pull` (`<owner/slug \| slug>`), `hub-manifest` | Account-free HTTPS (`pull` verifies SHA-256 + Core admission; `hub-manifest` computes exact `kdna.hub.entry/1` metrics offline) |
| Run deterministic regression & brake-closure suite | `test` (`--suite <suite.json>`) | `--allow-read` (plus password source if protected) |
| Resolve multi-layer policy & team `.kdna` stacks | `resolve` (`--layer <role>:<path.kdna>` \| `--lock <kdna.lock>`) | `--allow-read` (explicit file paths only; `--hard-floor <role>` fails closed on conflicts) |
| Configure local Git semantic diff driver | `git-setup` | Local `.git/config` + `.gitattributes` by default (`--global` opt-in) |
| Read catalog, overview, selected judgments, or expansions | `read` | `--allow-read` (plus `--artifact-digest` for bilingual disambiguation; password source if protected) |
| Render a one-page author review sheet | `review` | `--allow-read` (plus password source if protected) |
| Compare two `.kdna` versions | `diff` | Explicit file paths (shared `--password-*` or `--left-password-*` / `--right-password-*`) |
| Export draft or repack full authored source | `export-draft`, `source-open`, `source-pack` | `--allow-source` (`--allow-read` also accepted on `export-draft`; `--expected-a` on `source-open`/`source-pack`) |
| Validate delta attribution & author/review/apply external proposals | `attribution-check`, `proposal-check`, `proposal-pack`, `propose`, `proposal-apply` | Explicit local paths (`--receipt` accepts JSON or `--receipt-out` JSONL; `propose` saves `0600` `agent_suggested` sidecars; `proposal-apply` defaults to read-only `--dry-run` and requires explicit `--apply` + `--allow-high-risk` for brake/lifecycle/bulk changes) |
| Atomically activate or roll back a live `.kdna` file | `activate` | `--target <live.kdna>` (`--restore` for rollback, `--expect-a` pre-switch guard, `0400` `.kdna-archive/` backup) |
| Migrate an explicit `0.5.0` public source to `0.6.0` | `convert` | `--allow-source` and exact `--expected-a` SHA-256 |

---

## Command Reference

```sh
# Hub retrieval, multi-layer resolution & deterministic CI regression testing
kdna pull aikdna/code-review-system --lang en --dir ./assets
kdna pull aikdna/kdna-whitepaper --version 2.2.2 --out ./whitepaper.kdna
kdna resolve --layer compliance:compliance.kdna --layer team:team.kdna --layer personal:personal.kdna --hard-floor compliance --allow-read --format human
kdna test asset.kdna --suite tests/work.suite.json --allow-read --format human

# Scoped reading, compact single-step full read (<= 25 judgments, <= 32 KiB), overview, target expansion, bilingual digest disambiguation & one-page review
kdna read asset.kdna --mode catalog --allow-read
kdna read starter.kdna --all   # compact works only (<= 25 judgments, <= 32 KiB; larger works use catalog -> exact_selection or --max-all-bytes)
kdna read asset.kdna --mode overview --budget 6000 --budget-strategy degrade --allow-read
kdna read asset.kdna --mode exact_selection --judgment-id j:one --judgment-id j:two --allow-read --compact
kdna read asset.kdna --mode exact_selection --judgment-id j:one --max-brake-hops 1 --allow-read --compact
kdna read asset.kdna --mode catalog --compact --cache-stable --receipt-out ./read-receipts.jsonl
kdna read a.kdna b.kdna --batch-json ./batch.json --wire-dedup --cache-stable --receipt-out ./read-receipts.jsonl
kdna read asset.kdna --expand-target example:j:one --allow-read
kdna read --assets work.zh-CN.kdna,work.en.kdna --artifact-digest 'sha256:<64-lowercase-hex-digits>' --mode exact_selection --judgment-id j:one --allow-read --compact
kdna read asset.kdna --session --allow-read
kdna review asset.kdna --allow-read --format markdown --output review.md

# Authoring, trace extraction, linting & compilation
kdna init --template graph --example --output draft.json
kdna extract-trace --git . --format agents-md --output AGENTS.md
kdna extract-trace --git . --format okf --output taste.okf.md
kdna extract-trace --git . --format kdna --output taste.kdna --confirm-human
kdna lint draft.json --trace-check --format human
kdna create --draft draft.json --output asset.kdna --allow-create
kdna lint asset.kdna --trace-check --allow-read --format human
kdna git-setup --dir .
kdna compile draft.json --output authored.json
kdna create authored.json --output asset.kdna --allow-create

# Local password protection, OS keychain setup, pre-unlock manifest summary & decryption
kdna protect asset.kdna --output protected.kdna --password-prompt
kdna inspect protected.kdna --metadata --format human
kdna inspect protected.kdna --password-env KDNA_PASS
kdna inspect protected.kdna --password-env KDNA_RECOVERY --slot-index 1
kdna unprotect protected.kdna --output restored.kdna --password-env KDNA_PASS
kdna validate asset.kdna

# Store a passphrase once in your OS keychain for `--password-keychain kdna:my-work` (never pass secrets on argv)
# macOS Keychain (prompts interactively):
security add-generic-password -U -s kdna -a my-work -w
# Linux Secret Service (GNOME Keyring / KWallet, prompts interactively):
secret-tool store --label="KDNA my-work" service kdna account my-work
# Windows Credential Manager (cmdkey prompts interactively; use UTF-8 or UTF-16LE with BOM via CredWriteW for short pure-CJK passphrases):
cmdkey /generic:kdna:my-work /user:my-work /pass
kdna read protected.kdna --all --password-keychain kdna:my-work   # compact works (<= 25 judgments, <= 32 KiB); use --mode catalog / exact_selection for larger works

# Draft export, atomic patching, attribution/proposal sidecars, live activation & Source revision
kdna propose --asset asset.kdna --op update --judgment-id j:one --statement "Refined decision rule." --out-dir ./proposals
kdna attribution-check attribution.json --receipt read-receipts.jsonl
kdna proposal-pack --from-attribution attribution.json --receipt read-receipts.jsonl --output proposal.json
kdna proposal-check proposal.json
kdna export-draft asset.kdna --output exported-draft.json --allow-source
kdna proposal-apply exported-draft.json --proposal proposal.json --base-asset asset.kdna
kdna proposal-apply exported-draft.json --proposal proposal.json --base-asset asset.kdna --apply --output revised-draft.json
kdna draft-patch exported-draft.json --patch proposal.json --output revised-draft.json
kdna create --draft revised-draft.json --output revised.kdna --allow-create
kdna activate revised.kdna --target asset.kdna
kdna activate --restore .kdna-archive/asset-1.0.0-abcdef012345.kdna --target asset.kdna
kdna diff old.kdna new.kdna --format human
kdna diff old.locked.kdna new.locked.kdna --left-password-env KDNA_OLD --right-password-env KDNA_NEW --format human
kdna source-open asset.kdna --expected-a 'sha256:<64-lowercase-hex-digits>' --output edits.json --allow-source
kdna source-pack asset.kdna --edits edits.json --expected-a 'sha256:<64-lowercase-hex-digits>' --output revised.kdna --allow-source
kdna convert asset.kdna --expected-a 'sha256:<64-lowercase-hex-digits>' --output converted.kdna --allow-source
```

---

<details>
<summary><strong>Behavioral Notes, Password Slots, Compression &amp; Security Guarantees</strong></summary>

- **Version availability (`0.51.0`):** explicit human-reviewed `kdna proposal-apply` (read-only `--dry-run` default, symlink-refused `--apply --output` / `--in-place`, Bidi/Unicode Tag stripping & key-collision refusal, and `--allow-high-risk` brake/lifecycle guards) ships in `@aikdna/kdna-cli >= 0.51.0` (Core `0.39.3` + Read `0.16.0`); cache-stable byte-identical reads (`--cache-stable`), opt-in `0600`/`O_NOFOLLOW` JSONL read receipts (`--receipt-out`, `kdna.read.receipt/1.0.0`), multi-asset batch selection (`--batch-json <file|->`, `kdna.read.multi-selection/1`), lossless wire deduplication (`--wire-dedup`, `kdna.read.wire/2`), Chinese/Arabic `--section` matching + `KDNA_SECTION_EMPTY` guard, `--max-brake-hops`, and cloud-neutral `kdna propose` (metadata-only outer manifest extraction on unprotected and password-protected `.kdna` works) ship in `@aikdna/kdna-cli >= 0.50.0` (Core `0.39.3` + Read `0.16.0`); unified multi-asset `catalog`/`overview` reading (`kdna read <f1> <f2> ...`), cross-asset `multi_asset_safety_gate` routing guidance, `--asset-id` Step-2 routing, and non-blocking `KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE` lint advisories ship in `@aikdna/kdna-cli >= 0.49.2` (Core `0.39.2` + Read `0.15.2`); CJK `when` cue weighting (`0.5`), `catalog_routing_summary` safety-brake/zero-selection invariants, and quoted-span craft lint false-positive fixes ship in `@aikdna/kdna-cli >= 0.49.1` (Core `0.39.1` + Read `0.15.1`); default RFC-0024 Tier-1 plaintext compression (`--uncompressed` / `--compression none` opt-out), SHA-256-verified local plaintext index cache, `64 MiB` aggregate decoded ceiling, `kdna lint --catalog-preview`, `kdna review --stage-a` / `--diff-against`, `kdna draft-patch --dry-run` regression guards, `kdna diff --audit-regression`, `kdna triage-apply`, `kdna init --with-suite`, and SemVer 2.0.0 prerelease draft support ship in `@aikdna/kdna-cli >= 0.49.0` (Core `0.39.0` + Read `0.15.0`); faster cold reads, tail-pinned volatile `request_id`/`snapshot_id`, `--include-examples`, and `kdna.test-suite/1.1` ship in `@aikdna/kdna-cli >= 0.48.1` (Core `0.38.1` + Read `0.14.1`); Step-1 `catalog` routing cues (`when`/`section`/brake flags) and blocking `CRAFT_CHECKED` lint gates (`kdna.quality-contract/1`) ship in `@aikdna/kdna-cli >= 0.48.0` (Core `0.38.0` + Read `0.14.0`); `Reality > File` `precedence_notice` JSON parity, `kdna read --all` 32 KiB emitted-payload byte ceiling (`--max-all-bytes` / `KDNA_READ_ALL_TOO_LARGE`), `kdna pull --allow-private-index` (enterprise VPC RFC-1918/ULA HTTPS hubs), Windows PowerShell CLM/WDAC classification on `--password-keychain`, `kdna extract-trace` ChatGPT/Claude/JSONL/Chat-Memo/heading raw-ore ingestion + `kdna.provenance.sources/1.0.0`, and hidden `kdna hub-manifest` (`kdna.hub.entry/1`) ship in `@aikdna/kdna-cli >= 0.47.12` (Core `0.37.18` + Read `0.13.12`); single-step `kdna read --all`, pre-validated `--mode` whitelist, Win32 CJK CredMan decoding, and `extract-trace` noise filtering ship in `@aikdna/kdna-cli >= 0.47.11`; slim default `--help` + `kdna help --all`, zero-friction explicit-path reads/writes with permanent `--allow-*` compatibility aliases, TTY-only human output defaults, and native `--password-keychain` / `--password-cmd` ship in `@aikdna/kdna-cli >= 0.47.10`; `kdna extract-trace`, `kdna lint --trace-check`, `kdna resolve --lock`, `kdna init --template graph`, `kdna git-setup`, and `kdna draft-patch --auto-lineage --in-place` require `@aikdna/kdna-cli >= 0.47.9`; `kdna pull`, `kdna resolve`, `kdna test --suite`, and `create --compression rfc0024-tier0|rfc0024-tier1` require `@aikdna/kdna-cli >= 0.47.8`.
- **Multiple password slots:** For a container with multiple password slots, pass `--slot-index` (`0`–`15`, default `0`) alongside the matching passphrase source on `inspect`, `validate`, `read`, `review`, or `unprotect`. For `diff` with separate passphrases, `--left-slot-index` and `--right-slot-index` select the slot on each side.
- **Authoring drafts (`init`, `validate-input`, `compile`, `export-draft`, `draft-patch`):** `init` generates a `kdna.draft/1` document across four cross-domain modes (`minimal`, `interview`, `works`, `research`) in English (`--lang en`, default) or Chinese (`--lang zh`) using canonical ASCII method-role keys (legacy Chinese role keys remain accepted in drafts and on admission). `kdna.draft/1` supports minimal drafts unchanged as well as optional `creator`, `worldview`, `value_order`, `sources` / `source_refs`, `sections` (`extension:reading-sections`), `relationships`, `exceptions` (`waive` or `replace_boundary`), `misuse`, `form: "rule"` (`formation_rule`), and open/undecided questions (`answer_kind: "other"` + `answer_other`). Omitting `method` on a draft judgment records that absence explicitly via `method.term: "other"`. Pass `--example` for an immediately compilable starter, or omit it for `TODO:` prompts checked before `compile` and `create --draft`. `validate-input` checks drafts, full authored JSON, and `source-open` `.edits` documents. See [`docs/draft-format-reference.md`](./docs/draft-format-reference.md) and [`docs/authoring-field-reference.md`](./docs/authoring-field-reference.md).
- **Selective reading (`read` & `review`):** `catalog` lists judgment IDs without bodies; `exact_selection` returns the chosen judgments together with their mandatory supporting and qualifying context (`--judgment-id` may repeat or take a comma-separated list; `--all` reads every judgment in catalog order in one step for compact works (`<= 25` judgments and `<= 32 KiB` emitted output), failing closed with `KDNA_READ_ALL_LIMIT_EXCEEDED` above 25 judgments or `KDNA_READ_ALL_TOO_LARGE` above 32 KiB (unless `--max-all-bytes` is passed) to guide two-step `catalog -> exact_selection`; `--compact` trims wrapper envelopes while keeping every safety boundary, conditional exception, reason, example, and relation intact; `--budget` defaults to `1000000` bytes on `catalog` / `exact_selection` and `4000000` bytes on `whole_asset` / `--all`). `kdna review <asset.kdna> --allow-read [--format markdown|human|json] [--output <review.md>]` renders a complete one-page author review sheet for human sign-off. `--format human` renders `inspect`, `validate`, `read`, `review`, `protect`, `unprotect`, and `diff` in clean plain text. See [`docs/consumption-runtime.md`](./docs/consumption-runtime.md).
- **Local password protection (`protect`, `unprotect`):** `protect` encrypts `payload.kdnab` with a Container `0.6.0` offline AEAD envelope (`scrypt-sha256` / `argon2id` + `AES-256-KW` + `AES-256-GCM` per `kdna.envelope.aead`). Outer `kdna.json` manifest fields (`title`, `summary`, `creator`, `keywords`, `version`) remain unencrypted for file identification (`kdna inspect --metadata` reads only that outer manifest). Passphrases are read once per side from `--password-env <var>`, `--password-prompt` (hidden TTY with confirmation on `protect`; fails closed on non-TTY), `--password-file <path>`, or `--password-fd <fd>`, stripping one trailing newline and zeroing secret buffers on exit; `kdna diff` also supports `--left-password-*` and `--right-password-*` for rotated passphrases. `unprotect` decrypts a protected `0.6.0` container back into an unprotected `0.6.0` section container atomically. Wrong passwords fail with `PROTECTION_AUTHENTICATION_FAILED`; missing passwords fail with `KDNA_PASSWORD_REQUIRED`.
- **Safe saving, capacity limits, RFC-0024 compression & exit codes:** File saves never overwrite existing paths or symlinks—always choose a new filename for a revision. Capacity bounds are explicit across layers: **`16 MiB`** unified single-file limit for desktop/mobile clients, **`24 MiB`** max encrypted/logical container archive ceiling in Core/Read, and **`64 MiB`** internal decompressed ZIP safety bound. `create --compression` defaults to `rfc0024-tier1` on unprotected `0.6.0` containers (with `--compression none|rfc0024-tier0|rfc0024-tier1` supported), failing closed (`KDNA_COMPRESSION_UNSUPPORTED`) without writing an uncompressed file if the bound `@aikdna/kdna-core` lacks RFC-0024 writer support. **Protected containers stay uncompressed by default:** password-protected assets (`payload.kdnab`, `manifest.protection`/`manifest.encryption`) and `access: licensed` assets are refused with `KDNA_COMPRESSION_PROTECTED_CONTAINER` because shipped desktop and mobile unlock paths reject ZIP members whose method is not `0`; `--allow-compressed-protected` is an explicit opt-in for consumers that support compressed protected containers. Exit codes: `0` on success/ready, `1` on validation/auth/save rejection, and `2` on invalid CLI arguments, retired commands, or `KDNA_HARD_FLOOR_CONFLICT`.
- **Enterprise multi-asset layer resolution (`resolve`):** `kdna resolve --layer <role>:<path.kdna> [...] --allow-read [--hard-floor <role> ...] [--judgment-id <id1,id2>] [--report-only]` resolves ordered explicit `.kdna` layers offline without directory scanning or symlinks (`O_NOFOLLOW`), merges effective judgments with `overridden_by` provenance, enforces order-independent `--hard-floor` protection (exit `2`, `HARD_FLOOR_CONFLICT` unless `--report-only`) against explicit same-ID overrides and cross-layer `conflict`/`qualify`/`superseded_by` edges, and emits the resolved judgments plus mandatory `support`/`qualify`/`conflict` brake closure. Natural-language topic/stance tension checks are advisory lexical heuristics: when a hard-floor layer is involved they surface as non-blocking `HARD_FLOOR_ADVISORY` diagnostics, never as fatal conflicts, and they do not guarantee semantic conflict completeness across paraphrases or languages.
- **Account-free hub retrieval & PR CI governance (`pull`, `test`, `docs/examples/kdna-ci.yml`):** `kdna pull <owner/slug | slug> [--force]` fetches assets from `https://kdnahub.com/index.json` (or `--index-url` for enterprise private hubs and local tests) without any account, enforces an HTTPS host allowlist and private/loopback/metadata IP blocking across redirects, verifies exact SHA-256, `asset_id`/`asset_version` parity, and full `0.6.0` Core container admission on a temporary file before placement, and refuses to overwrite existing files (unless `--force` is passed) or traverse symlinked directories/targets. `kdna test <asset.kdna> --suite <suite.json> --allow-read` runs deterministic, zero-LLM regression checks (`asset_id`, `min_version`, `artifact_digest`, `ir_digest`, `required_judgment_ids`, Step-2 `closure_assertions`, and `content_assertions`). See [`docs/examples/kdna-ci.yml`](./docs/examples/kdna-ci.yml) for a GitHub Actions PR workflow combining `kdna lint --closure`, `kdna diff --format human`, and `kdna test --suite`.

</details>

<details>
<summary><strong>Programmatic JavaScript API</strong></summary>

```js
const { run } = require('@aikdna/kdna-cli');
const { compileDraft, exportDraftFromSource, applyDraftPatch } = require('@aikdna/kdna-cli/draft');
const { diffViews } = require('@aikdna/kdna-cli/diff');
const { computeAdvisories, systemWarnings, analyzeClosureCascades, verifyVerbatimQuotes, checkDerivationLicense } = require('@aikdna/kdna-cli/lint-core');
const { validateAttributionTrace, validateProposalEnvelope, compileProposalsFromAttribution } = require('@aikdna/kdna-cli/sidecars');
const { crystallizeTracesToDraft, extractGitDiffTraces, renderAgentsMd, renderOkfMarkdown } = require('@aikdna/kdna-cli/extract-trace');

const exitCode = await run(['validate', '/absolute/path/asset.kdna'], process.stdout);
```

- `run(argv, stdout = process.stdout, stdin = process.stdin)` resolves to the numeric CLI exit code (`0`, `1`, or `2`) after sequential writes complete, honoring Node.js `Writable` backpressure, and accepts any async iterable of UTF-8 lines/chunks on `stdin` for `--session` JSONL mode.
- `@aikdna/kdna-cli/draft`, `@aikdna/kdna-cli/diff`, `@aikdna/kdna-cli/lint-core`, and `@aikdna/kdna-cli/sidecars` are pure-JavaScript modules with zero `node:fs`, `node:os`, or `node:child_process` dependencies for browser, WebView, and offline bundling environments.

</details>

<details>
<summary><strong>Offline Verification, Companion Bindings &amp; Contract Boundaries</strong></summary>

`@aikdna/kdna-cli@0.51.0` binds to exact companion packages (`@aikdna/kdna-core@0.39.3` and `@aikdna/kdna-read@0.16.0`, container `0.6.0`, recorded in [`public-contract-binding.json`](./public-contract-binding.json)). See [`docs/native-delivery.md`](./docs/native-delivery.md), [`examples/team-update/README.md`](./examples/team-update/README.md), and [`aikdna/kdna` release coordinates](https://github.com/aikdna/kdna/blob/main/docs/release-coordinates.json) for offline host setup:

```sh
npm ci --prefix release-surface/native-offline-host --offline --ignore-scripts --omit=optional --no-audit --no-fund
export NODE_PATH="$PWD/release-surface/native-offline-host/node_modules"
npm run build
npm test
```

**Contract boundaries:** Technical validation confirms container structure and digests, never whether a judgment is true or suitable for your task. Reading content (`--allow-read`) delivers structured judgment text and never grants filesystem mutation, network, payment, or external execution permissions (see [`docs/asset-authorization.md`](./docs/asset-authorization.md)).

</details>

---

## Licenses

Code is licensed under [Apache-2.0](./LICENSE); documentation and bundled examples are licensed under [CC BY 4.0](./LICENSE-DOCS) as stated in [`NOTICE`](./NOTICE).
