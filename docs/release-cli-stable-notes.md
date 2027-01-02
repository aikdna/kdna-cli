# Stable CLI change notes

## CLI 0.51.0

- Retains exact companion packages `@aikdna/kdna-core@0.39.3` and `@aikdna/kdna-read@0.16.0` (Container `0.6.0`).
- Ships explicit human-reviewed `kdna proposal-apply <draft.json> --proposal <file.proposal.json>`: read-only `--dry-run` default (zero disk writes), explicit `--apply` (`--output <path>` or `--in-place` with symlink-refused parent/target checks), asset ID and `--expected-digest` / `--base-asset` verification, Unicode Bidi and Unicode Tag (`U+E0000..U+E007F`) stripping with explicit warning, and `--allow-high-risk` guards for `remove`, `withdraw`, multi-operation, and brake/lifecycle edits alongside `draft-patch` regression guards.
- Hardens `validateProposalEnvelope` and proposal sidecar sanitization with fail-closed nesting-depth bounds (`<= 20`), control-character- and case-normalized rejection of `confirmation_record`, prototype-pollution keys, and duplicate normalized keys using null-prototype objects.

## CLI 0.50.0

- Binds exact companion packages `@aikdna/kdna-core@0.39.3` and `@aikdna/kdna-read@0.16.0` (`composeMultiAssetSelection`, `kdna.read.multi-selection/1`, lossless `kdna.read.wire/2`, `cacheStable` byte-identical prompt-cache reads with `catalog_digest`, `compactTrustBadge`, and `sha256JcsDigest` without mutating Container `0.6.0` bytes).
- Ships `--cache-stable` (100% byte-identical reads across JSON and `--format human`), opt-in `--receipt-out <path>` (`kdna.read.receipt/1.0.0` JSONL with `0600` + `O_NOFOLLOW` symlink refusal), unified multi-asset catalog projection preserving `trust` and `attested.{A,C,E}`, and `src/sidecars.js` `attested.A` + JSONL receipt parity across `attribution-check` and `proposal-pack`.
- Ships `--batch-json <file|->` multi-asset `exact_selection`, `--wire-dedup` lossless `kdna.read.wire/2` flattening, hardened `--section` (Chinese/Arabic numerals, ordinal fallback, `KDNA_SECTION_EMPTY`, multi-asset disambiguation), `--max-brake-hops` alias, and cloud-neutral `kdna propose` (metadata-only outer manifest extraction on unprotected and password-protected `.kdna` containers, atomic `0700`/`0600` save).

## CLI 0.49.2

- Binds exact live companion packages `@aikdna/kdna-core@0.39.2` and `@aikdna/kdna-read@0.15.2` (`composeMultiAssetCatalog`, `MULTI_CATALOG_CONTRACT`, recursive deep volatile stripping, `compact: false` parity, and OS username/path sanitization without mutating Container `0.6.0` bytes).
- Ships unified multi-asset catalog and overview reading (`kdna read <f1> <f2> ... --allow-read --mode catalog|overview [--compact]` and `--assets`) with array-backed positional files (comma-safe), recursive volatile-key stripping across success and partial-failure slots (`>= 99%` cross-turn prompt-cache prefix sharing), safe basename path sanitization, cross-asset safety-brake `multi_asset_safety_gate` + `artifact_digest` in JSON and `--format human`, and `--asset-id` Step-2 routing with duplicate deduplication, password-error preservation, and `available_asset_versions` diagnostics.
- Adds non-blocking advisory `KDNA_CRAFT_SCOPE_EXCLUDES_SAFETY_BRAKE` (`severity: warning`, `stage: advisory`) in `src/lint-core.js` with `O(n)` concept-scoped positive-brake handling, Chinese troubleshooting verb and negated exclusion exemptions, ASCII sentence splitting, and `--allow-read` redaction.

## CLI 0.49.1

- Binds exact live companion packages `@aikdna/kdna-core@0.39.1` and `@aikdna/kdna-read@0.15.1` (`CATALOG_WHEN_CJK_WEIGHT = 0.5` for 24 CJK chars per 12-unit `when` window, plus safety-brake abstention and zero-selection `catalog_routing_summary` machine routing invariants without mutating human `asset.scope` or Container `0.6.0` bytes).
- Synchronizes `schema/quality-contract.json` (`when_cjk_char_weight: 0.5`) and `src/lint-core.js` so `kdna lint --catalog-preview` stays byte-identical with `kdna read --mode catalog --compact`, reducing ZH Whitepaper `2.2.2` catalog `when` truncations from `44/44` to `4/44` with calibrated ZH catalog budget accounting.
- Eliminates craft lint false positives using ReDoS-free `O(n)` `findQuotedSpans` (skipping short quoted puns like `“的的不休”` and quoted counter-example jargon like `「严禁」`/`「用户」` while preserving unquoted violation detection) and narrows `domain_register_jargon_heshi` to avoid false positives on natural Chinese verbs (`单凭对话无法核实身份`).

## CLI 0.49.0

- Binds exact live companion packages `@aikdna/kdna-core@0.39.0` and `@aikdna/kdna-read@0.15.0` (default RFC-0024 Tier-1 `deflate-raw` plaintext Container `0.6.0` framing with `--uncompressed` / `--compression none` opt-out, SHA-256-verified plaintext local read-only index cache, `64 MiB` aggregate decoded ceiling / `100k` collection bounds, and `schema/quality-contract.json` `1.1.0`).
- Ships offline authoring and review tools: `kdna lint --catalog-preview` (`9===9` craft rule parity lock and Tier B routing advisories), `kdna review --stage-a` / `--diff-against` (ZH `Intl.Segmenter` `dropped_terms` tokenization and `--baseline-password-prompt`), `kdna draft-patch` `kdna.draft-patch/1.1` (`--dry-run` and five-rule regression guard), `kdna diff --audit-regression`, `kdna triage-apply`, and `kdna init --with-suite [--bilingual]`.
- Resolves authoring and trace-check ergonomics: SemVer 2.0.0 prerelease suffixes in draft/export/extract-trace (fail-closed in `kdna hub-manifest`), possessive/contraction-safe quoted literals and mixed-polarity compound-sentence handling in `--trace-check`, and `exact_selection --compact` `shared:worldview` deferral docs.

## CLI 0.48.1

- Binds exact live companion packages `@aikdna/kdna-core@0.38.1` and `@aikdna/kdna-read@0.14.1` (Container `0.6.0`, 7×–14.8× faster cold reads, EN catalog `when` cue word weighting, `24 MiB` Read ceiling, `Symbol.for` shared side-channel WeakMaps, and slimmed `exact_selection` payloads with monotonic degrade floors).
- Moves volatile `request_id` and `snapshot_id` to the JSON tail and bottom `human` footer for prompt-cache prefix stability (zero degrade drift), emits explicit `truncated` / `omitted_fields` / conditional `full_read_hint`, adds `--include-examples`, and aligns `source-input`, `protect`, and `resolve` to the unified `16 MiB` entry / `24 MiB` total ceiling with fail-closed ZIP pre-scanner hardening.
- Upgrades `kdna lint` (calibrated `--closure` byte estimation, blast-radius & `top_amplifying_edges` advisories, placeholder boundary & `highest_question_form` craft gates, and `--trace-check` negation/contrastive fixes), upgrades `kdna test --suite` to `kdna.test-suite/1.1` with ReDoS-safe regex guards, adds `kdna diff --compact` and `--structural-parity`, and corrects Quickstart `--all` scope documentation.

## CLI 0.48.0

- Binds exact live companion packages `@aikdna/kdna-core@0.38.0` and `@aikdna/kdna-read@0.14.0` (Container `0.6.0`, Step 1 `catalog` routing cues with word-boundary-safe Chinese `when` hints, and slimmed `compactReadResult` payloads preserving the RFC-0005 Tier-0 safety floor).
- Embeds the single-source `schema/quality-contract.json` and upgrades `kdna lint` to enforce deterministic `CRAFT_CHECKED` craft gates (single question, no imperative question, calibrated focus length excluding punctuation/whitespace, no strawman binary, no duplicate/typo pairs, Q/A polarity consistency, register purity, and near-duplicate checks), returning non-zero on blocking errors.
- Separates `FORMAT_VALID` (`kdna validate`), `CRAFT_CHECKED` (`kdna lint`), and out-of-band `HUMAN_APPROVED` reporting, and forwards/renders Step 1 `catalog` routing cues across `human` and JSON outputs.

## CLI 0.47.12

- Binds exact live companion packages `@aikdna/kdna-core@0.37.18` and `@aikdna/kdna-read@0.13.12` (Container `0.6.0`, unified `16 MiB` container / `24 MiB` decoded payload ceilings, `REALITY_FIRST_PREAMBLE`, and `protected-host-crypto` slot bounds) while preserving 100% backward compatibility on the `0.47.x` line (26-line slim default `--help`, 30 top-level commands under `kdna help --all`).
- Adds `precedence_notice` (`Reality > File`) to `kdna read` JSON outputs (including `--compact`, `--all`, `--mode overview`, `--mode exact_selection`, `--mode catalog`, and `--session`) while keeping `--view raw` untouched.
- Enforces a 32 KiB emitted-payload byte ceiling (`--max-all-bytes`, default `32768`) on `kdna read --all` across every view and format (`human`, `compact`, `body`, `full`, `raw`), failing closed with `KDNA_READ_ALL_TOO_LARGE` when exceeded.
- Adds opt-in `kdna pull --allow-private-index` (with explicit `--index-url` only) for enterprise RFC-1918 / IPv6 ULA HTTPS mirrors while permanently blocking loopback and cloud metadata endpoints (`169.254/16`, `fd00:ec2::254`, `fe80::/10`), and classifies Windows PowerShell CLM/WDAC failures on `--password-keychain` as `KDNA_PASSWORD_KEYCHAIN_UNAVAILABLE`.
- Extends `kdna extract-trace` raw-ore ingestion to ChatGPT/Claude JSON exports, Claude Code/Codex `.jsonl` logs (with fail-closed truncated-line handling), Chat Memo exports, and Markdown headings with `kdna.provenance.sources/1.0.0`, and adds hidden `kdna hub-manifest` for zero-transcription `kdna.hub.entry/1` Hub submission manifests.

## CLI 0.47.11

- Retains exact companion packages `@aikdna/kdna-core@0.37.17` and `@aikdna/kdna-read@0.13.11` (Container `0.6.0`) with 100% backward compatibility on the `0.47.x` line (26-line slim default `--help`, 29 top-level commands, `--allow-*` silent aliases, TTY vs piped JSON defaults, and `--password-cmd` security).
- Adds single-step `kdna read <asset.kdna> --all` composed directly over `@aikdna/kdna-read` (`catalog` -> soft cap `<= 25` judgments -> one catalog-ordered `exact_selection`), preserving `Reality > File` framing, boundaries, conditional exceptions, and conflict brakes across plaintext, protected, JSON, `--compact`, `--format human`, and interactive TTY outputs while failing closed with `KDNA_READ_ALL_LIMIT_EXCEEDED` above 25 judgments.
- Pre-validates `kdna read` `--mode` whitelist (`catalog`, `overview`, `whole_asset`, `exact_selection`, `expand`), required companion flags (`exact_selection` -> `--judgment-id`/`--section`/`--all`; `expand` -> `--expand-target`/`--session`), and `--all` mutual exclusions before reading any `.kdna` file, returning `KDNA_ARGUMENT_INVALID` (exit `2`) instead of misleading `READ_INPUT_INVALID`.
- Fixes Windows Credential Manager (`--password-keychain` on `win32`) decoding for pure CJK / non-ASCII UTF-16LE blobs without `0x00` bytes using deterministic UTF-16LE/UTF-8 BOM handling, strict UTF-8 validation with strict UTF-16LE fallback, buffer clearing, and fail-closed invalid-blob rejection (`decodeWin32CredManBlob` + embedded PowerShell script), and documents 3-OS keychain write commands in `README.md`.
- Filters `CHANGELOG*`, `HISTORY*`, lockfiles (`package-lock.json`, `Cargo.lock`, `pnpm-lock.yaml`, `yarn.lock`, `npm-shrinkwrap.json`, `poetry.lock`, `uv.lock`), and pure release/version-bump commits (`chore(release)`, `release:`, and version-metadata-only diffs) by default in `kdna extract-trace` Git ingestion.

## CLI 0.47.10

- Retains exact companion packages `@aikdna/kdna-core@0.37.17` and `@aikdna/kdna-read@0.13.11` (Container `0.6.0`) with 100% backward compatibility across all 29 top-level commands on the `0.47.x` line.
- Slims default `kdna --help` (`29 -> 8` primary verbs, `<= 35` lines, `< 2 KB`) and adds `kdna help --all` / `kdna help <command>` for full command visibility.
- Makes explicit-path invocations work cleanly by default while keeping `--allow-read`, `--allow-create`, and `--allow-source` as permanent silent no-op compatibility aliases on all subcommands and strictly enforcing zero implicit auto-discovery.
- Defaults human-readable output strictly on interactive TTY (`process.stdout.isTTY === true`, overridable via `--json` / `--format json`), preserving 100% unchanged JSON when piped (`!isTTY`).
- Adds native offline `--password-keychain <service[:account]|account>` (macOS `security`, Linux `secret-tool`, Windows CredMan) and `--password-cmd <command>` (`shell: false`, safe quoted argv tokenizer, fail-closed metacharacter/empty/NUL/timeout/buffer guards, zero temp files, zero secret leakage) across all password-capable commands.

## CLI 0.47.9

- Retains exact companion packages `@aikdna/kdna-core@0.37.17` and `@aikdna/kdna-read@0.13.11` (Container `0.6.0`) with 100% backward compatibility on the `0.47.x` line.
- Adds native, zero-dependency `kdna extract-trace` (and `@aikdna/kdna-cli/extract-trace`) for offline pure-text Trace-First Taste Crystallization with Git diff/ADR ingestion, PR comments, redlines, JSON request/trace payloads, in-process `runTraceCheck`, human-sovereign Stage A/B triage (`human_only`, `auto_apply_allowed: false`), pure `0.6.0` `.kdna` output, Git-diffable `AGENTS.md`, and OKF v0.3 Markdown export.
- Ships `kdna lint --trace-check` (`runTraceCheck`), verbatim `Reality > File` precedence header on `kdna read --format human`, `kdna resolve --lock <kdna.lock>`, `kdna init --template graph`, `kdna git-setup`, `kdna diff --git-external-diff`, and `kdna draft-patch --auto-lineage --in-place`.
- Hardens `kdna source-pack` and `src/protect.js` fail-closed guards against multi-slot/hardware/X25519/recovery/`0.2.0` envelopes, signed containers (`signature.kdsig` / manifest signature metadata), non-default `entitlement` fields, and unreadable/corrupt/duplicated `kdna.json` manifests.

## CLI 0.47.8

- Stays on the `0.47.x` minor (Core `0.37.17`, Read `0.13.11`) so the MCP runtime guard (`MIN_RUNTIME_VERSIONS.cli = "0.47.7"`, same-minor forward compatibility) accepts the release.
- Ships account-free `kdna pull`, multi-layer `kdna resolve`, deterministic `kdna test --suite`, and `create --compression rfc0024-tier0|rfc0024-tier1` (default `none`), and pins `docs/examples/kdna-ci.yml` to `0.47.8`.
- Refuses compression for protected containers by default (`KDNA_COMPRESSION_PROTECTED_CONTAINER`): password-protected (`payload.kdnab`, `manifest.protection`/`manifest.encryption`) and `access: licensed` assets stay STORED unless `--allow-compressed-protected` is passed, because the shipped macOS Reader and iOS unlock paths reject `method !== 0`.
- Marks the new commands as requiring `@aikdna/kdna-cli >= 0.47.8` in the public README.

## CLI 0.47.7

- Binds Core `0.37.16` and Read `0.13.10` under the pre-`1.0` 3-package exact-pin atomic lockstep policy (`@aikdna/kdna-core`, `@aikdna/kdna-read`, `@aikdna/kdna-cli` until `1.0` ABI stabilization).
- Adds atomic live activation and rollback (`kdna activate` / `kdna activate --restore`) with `<target>.lock`, `--expect-a`, `asset_uid` lineage and SemVer monotonicity guards, semantic `diff_summary` + `affected_by_change`, immutable `0o400` `.kdna-archive/` backups, and plaintext + password-protected parity.
- Adds opt-in transitive brake hop-folding (`kdna read --max-inline-brake-hops <int>` and `--session` `max_inline_brake_hops`) surfacing `folded_transitive_judgments` stubs while bounding `loaded_judgment_ids` strictly to inline-delivered judgments.
- Exports pure-JS zero-`fs` `./sidecars` and adds `kdna attribution-check`, `kdna proposal-check`, `kdna proposal-pack` (`0o600`), and direct `kdna.proposal/1.0.0` (`RFC-0023` non-destructive `agent_suggested`) support in `kdna draft-patch`.

## CLI 0.47.6

- Retains exact published companion archives `@aikdna/kdna-core@0.37.15` and `@aikdna/kdna-read@0.13.9`.
- Extends `kdna.draft/1` (`asset.asset_uid`, `created_at`, `judgment_version`, `asset.extensions`, `judgments[].lifecycle`, 1-role `experience`/`observation` method shorthands, `missing_roles` diagnostics, `kdna.provenance.sources/1.0.0` source provenance extensions, and clean conditional-exception punctuation/rendering) and exports pure-JS zero-`fs` subpaths (`./draft`, `./diff`, `./lint-core`).
- Adds unified read-only `kdna lint` (Tier-A schema/admission errors, Tier-B graph `system_warnings` + CJK/ASCII-weighted `long_focus` craft advisories + single-snapshot mandatory closure floor & BFS cascade culprit-edge diagnostics, and opt-in Tier-C `--staleness --as-of` span locators with zero unconsented `.kdna` prose disclosure).
- Adds password-protected `source-open`/`source-pack` (`0o600` extracted edits), fail-closed `kdna export-draft` (`0o600`, `--allow-lossy`), atomic `kdna draft-patch` (`KDNA_DRAFT_PATCH_GRAPH_COLLISION`), `kdna read --artifact-digest <sha256:...>`, target-scoped `--session` `handle_id` compact expansion, and CLI flag typo hints.

## CLI 0.47.5

- Binds Core `0.37.15` and Read `0.13.9` under the pre-`1.0` 3-package exact-pin atomic lockstep policy (`@aikdna/kdna-core`, `@aikdna/kdna-read`, `@aikdna/kdna-cli` until `1.0` ABI stabilization).
- Adds `--mode overview` (single-call bounded `projectAssetOverview` with plaintext and unlocked protected parity), `--budget-strategy strict|degrade` delegating `read --compact` to upstream `@aikdna/kdna-read/compact-view` (`kdna.read.compact/1.2.0` with `truncation_diagnostic` and `loaded_judgment_ids`), and persistent `--session` + `--expand-target <kind>:<id>` target-scoped expansion.

## CLI 0.47.4

- Binds Core `0.37.14` and Read `0.13.8` under the pre-`1.0` 3-package exact-pin atomic lockstep policy (`@aikdna/kdna-core`, `@aikdna/kdna-read`, `@aikdna/kdna-cli` until `1.0` ABI stabilization), bringing `kdna.read.compact/1.2.0` safety-floor projection, protected peer parity, indexed retained-plan closure, and optional `artifact_digest` handle disambiguation.
- Passes `artifact_digest` through single-asset and multi-asset `--session` expansion and slot routing to disambiguate multi-edition assets sharing `(asset_id, asset_version)`, with persistent per-slot Host providers in multi-asset `--session`.

## CLI 0.47.3

- Honor an explicit zero-byte budget for password-protected reads in one-shot commands and retained sessions. Zero-byte requests return a read error and omit judgment content. Authorized reads with sufficient budget return the selected judgment.

## CLI 0.47.2

- Binds Core `0.37.13` and Read `0.13.7` for historical exact reads.
- Supports explicit password-slot selection for protected inspections, reads, and sessions.
- Aligns the optional CBOR extractor lock with the installed dependency graph.

## CLI 0.47.1

This source keeps the exact published Core `0.37.12` and Read `0.13.6` companion pair and fixes human-format CLI argument-conflict diagnostics alongside CI workflow hygiene: `KDNA_ARGUMENT_CONFLICT` now resolves conflict-specific `Next:` remediation across all 11 parser conflict reasons (including `--section`, `--assets`, `--draft`, `--password-*`, `--metadata`, `--session`, and `--compact` / `--format human`), generalizes `kdna explain KDNA_ARGUMENT_CONFLICT` so non-compact conflicts never print misleading `--compact` advice, surfaces conflicting `flags:` in `Detail:`, and deduplicates identical `Hint:` and `Next:` lines; repository CI aligns `github/codeql-action/{init,autobuild,analyze}` at `4.39.5` and configures `.github/dependabot.yml` to suppress updates against the frozen preserved `/retired` baseline. Earlier published coordinates remain in place, including CLI `0.47.0`.

## CLI 0.47.0

This source binds the exact published Core `0.37.12` and Read `0.13.6` companion pair and delivers end-to-end authoring, CJK/review craft, semantic diff, diagnostics, and scale navigation upgrades: bundled `@aikdna/kdna-core@0.37.12` and `@aikdna/kdna-read@0.13.6` bring dramatically smaller package footprints, live L0 `catalog_overview` (`title`, `display_name`, `version`, `highest_question`, `kdna.reading-sections/1` sections, and `deferred_counts`), live `--view body` `deferred_summary`, preserved `scope`/`boundaries`/`exceptions`/`misuse` on reduced mandatory-closure judgments, and pre-schema `LOADER_VERSION_UNSUPPORTED` / `READ_UNSUPPORTED_VERSION` admission diagnostics; `kdna.draft/1` raises `compatibility.min_loader_version` to `0.37.11`, supports optional `asset.lineage`, `asset.history`, `asset.provenance_mode: "works"`, `rights_holder`, structured boundaries/reasons, localized Chinese `输入：` example labels, non-blocking `validate-input` drift advisories, and default unsigned `checksums.json` generation in `kdna create` (`--no-checksums` opt-out); `kdna read --format human`, `--compact`, and `kdna review` eliminate CJK label splitting and orphan punctuation lines, add `--no-wrap`, render exception triggers/limits on dedicated indented lines, surface inline `Qualified by:` links and `deferred_summary` expansion hints, group judgments by `kdna.reading-sections/1`, localize Chinese review labels, escape backslashes before pipes in Markdown tables, improve Chinese summary truncation, and fix `1 judgment` singular grammar; CLI ergonomics add `kdna doctor`, `kdna explain`, `--format human` on `create`/`compile`, explicit `KDNA_ARGUMENT_CONFLICT`, flag-level `KDNA_ARGUMENT_INVALID` diagnostics, umask-respecting `0o644` permissions on public artifacts (`0o600` retained on `protect`), raw-vs-projected budget alignment on `--view body` human/compact reads, stateless `--section` selection, explicit-path-only `--assets` batch catalog and version-disambiguated multi-asset `--session` routing (`KDNA_ASSET_AMBIGUOUS`), semantic `kdna diff` fixes (separating `relations` from `--verbose`-only `internal_references`, deduplicating exception edits, expanding `affected_by_change`, and highlighting inline spans), and `npm run check:changelog` completeness enforcement. Earlier published coordinates remain in place, including CLI `0.46.0`.

## CLI 0.46.0

This source keeps the exact published Core `0.37.11` and Read `0.13.5` companion pair and delivers human/review rendering fixes, backward-compatible `kdna.draft/1` structural authoring extensions, and cross-platform encrypted `.kdna` usability: `kdna read --format human` and `kdna review` now resolve and render Core `0.6.0` conditional exceptions (`when` condition statements plus `waive` and `replace_limit` replacement boundaries at both asset and judgment levels) alongside explicit open/undecided (`answer_kind: "other"` / `answer_other`) and rule (`form: "rule"` / `formation_rule` + linked conditions) markers; `kdna.draft/1` keeps minimal drafts unchanged while adding optional `creator` (always emitting both `manifest.creator` and `payload.attributions` for KDNA Reader display), `worldview`, `value_order`, `sources` / `source_refs`, `sections` (`extension:reading-sections`), `relationships` (compiled to Core's four normative tuples), asset- and judgment-level `exceptions` (with Reader-compatible judgment `owner_ref`) and `misuse`, `form: "rule"` with dynamic `asset_capability`, `answer_kind: "other"` + `answer_other`, cross-domain `init --example` diversity, non-endorsement craft advisories (`vague_or_short_focus`, `unbounded_absolutism`, `isolated_multi_judgment`, `research_provenance_mismatch`), and typo hints; encrypted workflows gain cross-platform `--password-env <var>`, hidden TTY `--password-prompt` (confirmed twice on `protect`, fail-closed on non-TTY), an explicit `plaintext_metadata_notice` on `protect`, pre-unlock `kdna inspect --metadata`, and rotated-passphrase `kdna diff --left-password-* / --right-password-*`; and `kdna source-pack` safely preserves `manifest.representation_metadata` from the verified original container when omitted in edits. Earlier published coordinates remain in place, including CLI `0.45.2`.

## CLI 0.45.2

This source keeps the exact published Core `0.37.11` and Read `0.13.5` companion pair and reconciles `kdna source-pack` receipt evidence after unsigned `checksums.json` regeneration: `evidence.output.A` (along with `C`, `E`, `source_A`, and `member_actions`) now reflects the post-checksum container written to disk so multi-hop `source-open` / `source-pack` revisions chain seamlessly using `evidence.output.A`. Earlier published coordinates remain in place, including CLI `0.45.1`.

## CLI 0.45.1

This source keeps the exact published Core `0.37.11` and Read `0.13.5` companion pair and updates `kdna source-pack` and packaged authorization documentation: after verifying `--expected-a` against the original container bytes, `source-pack` automatically regenerates unsigned `checksums.json` entry manifests via Core's native checksum producer and re-admits the resulting container before saving (while continuing to fail closed with `KDNA_SOURCE_SIGNED_CHECKSUMS_REFUSED` if any cryptographic signature entry or manifest signature declaration is present); and `docs/asset-authorization.md` now documents the current `0.45.1` operation flags and offline `protect`/`unprotect` routes cleanly. Earlier published coordinates remain in place, including CLI `0.45.0`.

## CLI 0.45.0

This source keeps the exact published Core `0.37.11` and Read `0.13.5` companion
pair and delivers one-page author review sheets (`kdna review`), clean
author-facing stance diffs (`kdna diff --format human` and `--verbose`) with
downstream relationship impact analysis and zero tail-edit truncation, and
Windows atomic file-save compatibility on non-hardlink filesystems: `kdna review
<asset.kdna> --allow-read` renders a top Quick Sign-off Summary table followed
by complete judgment claims, premises, method components, reasons, boundaries,
conditional exceptions, foreseeable misuse, examples, relationships, sources,
and revision history in localized Chinese or English (with automatic `.json`
output format inference when `--output <file.json>` is passed); `kdna diff
--format human` folds mechanical internal component/reference IDs by default
(restored in full by `--verbose`), removes the 300-character string truncation
ceiling so tail modifications on long judgment paragraphs are always displayed
in full context, and surfaces downstream judgments affected via `support`,
`qualify`, and `conflict` edges; and `saveNewAsset` falls back cleanly to
exclusive atomic `wx` creation on Windows filesystems that do not support hard
links (`EPERM`, `ENOTSUP`, `ENOSYS`, `EXDEV`, `EINVAL`, `EACCES`). Earlier
published coordinates remain in place, including CLI `0.44.0`.

## CLI 0.44.0

This source binds the exact Core `0.37.11` and Read `0.13.5` companion pair and
delivers canonical ASCII `method_roles` with full legacy Chinese role backward
compatibility, sub-second CLI startup and read/inspect latency via lazy route
validator loading, explicit `method: "other"` draft omission semantics,
offline `kdna unprotect` decryption, and direct `source-open`
`.edits` consumption/export ergonomics: `kdna init` and `kdna compile` emit
language-neutral ASCII `method.components[].role` identifiers while accepting
both ASCII and legacy Chinese roles in drafts and existing `0.6.0` `.kdna`
containers; `kdna read --format human` renders localized Chinese role labels on
Chinese works and English role labels on English works regardless of wire role
encoding; omitting `method` in `kdna.draft/1` compiles to `method.term: "other"`
with an explicit unstated-method definition rather than assuming `feeling`;
`kdna unprotect` atomically decrypts a password-protected `0.6.0` container back
to an unprotected `0.6.0` section container; `kdna source-open --output
<edits.json>` exports `{manifest, payload}` directly and `kdna source-pack` /
`validate-input` also accept full `source-open` JSON envelopes cleanly; and
`README.md` / `SECURITY.md` document the true Container `0.6.0` AEAD protection
stack (`scrypt-sha256` / `argon2id` + `AES-256-KW` + `AES-256-GCM`). Earlier
published coordinates remain in place, including CLI `0.43.5`.

## CLI 0.43.5

This source keeps the exact published Core `0.37.9` and Read `0.13.3` pair and
delivers English human-format role rendering, subcommand help ergonomics,
placeholder checks on `compile`, and `source-pack` revision diagnostics:
`kdna read --format human` renders English method-component role labels
(`[subject_interpreted]`, `[options]`, `[priority_rule]`, etc.) when the asset
or judgment language is English while retaining Chinese labels on Chinese works
and leaving wire JSON tokens unchanged; `kdna <subcommand> --help` / `-h` and
`kdna -v` exit `0` with accurate flag synopses (`--allow-read` mandatory and
`--mode` / `--budget` defaults explicit); `kdna compile` rejects unreplaced
`TODO:` scaffold placeholders consistently with `kdna create --draft`;
`kdna validate-input` validates `source-open` `.edits` documents cleanly; and
`kdna source-pack` emits an explicit `.edits` hint when passed a raw
`source_opened` envelope, reports 4-version alignment diagnostics when
`manifest` and `payload.asset` version pairs diverge, and syncs
`result.value.value` when `core_expression.statement` is revised on a
`conclusion` judgment whose two fields matched in the base asset. `README.md`,
`SECURITY.md`, and `docs/authoring-field-reference.md` are updated accordingly.
Public, local, and password-protected `0.6.0` workflows remain permanently
offline and account-free. Earlier published coordinates remain in place,
including CLI `0.43.4`.

## CLI 0.43.4

This source keeps the exact published Core `0.37.9` and Read `0.13.3` pair and
delivers safety-closure preservation, bilingual authoring ergonomics, and
human-readable diagnostics across the CLI: `kdna read --compact` preserves all
asset-wide boundaries, anti-misuse declarations, shared declarations,
inter-judgment relationships, reasons, materials, examples, sources, and
mandatory-closure related judgments while continuing to strip repeated IR node
wrappers and catalog bloat; `kdna read --format human` renders full reasoning
components, reasons, boundaries, examples, and relationships with CJK-aware
wrapping, and routes `read` and `diff` rejections through human text when
`--format human` is requested; `kdna diff` deduplicates judgment-owned IR mirror
nodes so single statement edits are reported once; `kdna init` adds English
draft role aliases (`--lang en` default, `--lang zh` for canonical Chinese role
keys) and `--example` ready-to-compile starter drafts; and `kdna read --mode
whole_asset` defaults `--budget` to `4000000` bytes while `catalog` and
`exact_selection` retain `1000000` bytes. Public, local, and password-protected
`0.6.0` workflows remain permanently offline and account-free. Earlier published
coordinates remain in place, including CLI `0.43.3`.

## CLI 0.43.3

This source keeps the exact published Core `0.37.9` and Read `0.13.3` pair and
adds authoring, local password protection, revision comparison, and human-first
terminal ergonomics: `kdna init [--mode minimal|interview|works|research]`
scaffolds ready-to-edit `kdna.draft/1` templates across minimal, interview,
works-distillation, and research-choice authoring flows; `kdna validate-input
[--format json|human]` validates both `kdna.draft/1` and full `0.6.0` authored
inputs (pinpointing duplicate or invalid `method.components` roles and emitting
non-blocking structural craft advisories); `kdna compile` and `kdna create
--draft` expand `kdna.draft/1` into full native `0.6.0` input before Core
admission; `kdna protect` produces offline password-protected `0.6.0` containers
using `--password-file` or `--password-fd`; `kdna inspect`, `validate`, `read`,
and `diff` accept `--password-file` or `--password-fd` on protected assets;
`kdna validate --system` adds warnings-only system-integrity checks; `kdna diff`
compares two `.kdna` revisions at judgment granularity; and `kdna read --compact`
plus `--format human` provide lean agent and human projections while default
JSON output remains deterministic. Earlier published coordinates remain in
place, including CLI `0.43.2`.

## CLI 0.43.2

This source binds the published Core `0.37.9` and Read `0.13.3` archives and
moves every byte-pinned coordinate — the six route-contract digests, the
accepted companion pair, the dependency and delivery archive receipts, the
offline host lock, the root lock and the stable profile — to those exact
registry tarballs. It includes the read-help clarification of the budget object,
the body/full/raw views and the three read modes, and the one-shot read stderr
guidance for budget rejections. No runtime behavior or protocol semantics
change. Both Core `0.37.9` and Read `0.13.3` carry registry `gitHead` and
provenance attestations. Earlier published coordinates remain in place,
including CLI `0.43.1`.

## CLI 0.43.1

This source binds the published Core `0.37.8` and Read `0.13.2` archives and
moves every byte-pinned coordinate — the six route-contract digests, the
accepted companion pair, the dependency and delivery archive receipts, the
offline host lock, the root lock and the stable profile — to those exact
registry tarballs. It does not change runtime behavior or protocol semantics.
Read `0.13.2` has no registry `gitHead` or provenance attestation; the release
binds its exact archive SHA256/SRI/SHA1 only and does not claim provenance for
it. Core `0.37.8` retains its registry `gitHead` and provenance. Earlier
published coordinates remain in place.

## CLI 0.43.0

This source binds the published Core `0.37.7` and Read `0.13.1` and adds the
explicit `kdna convert` command: it reads exactly the current `0.5` public
source generation and writes an admitted `0.6` container with a confirmed
`representation_origin`, saves a new file under the existing no-replace
policy, refuses historical tuples, protected sources and extension members by
name before any conversion, and never converts implicitly on the read or
source routes. Every byte-pinned coordinate — the six route-contract digests,
the accepted companion pair, the dependency and delivery archive receipts and
the offline host lock — moves back to the exact published archives in this
release batch, and the publish-coordinate gate reports zero findings again.
Earlier published coordinates remain in place.

## CLI 0.42.0

This source candidate adds the explicit `--view raw` adapter carrier. Raw
prints the library envelope exactly as the library returns it — reduction
machinery and issued handles included — for adapters that apply the installed
Read projection themselves; it is not a model view, and an explicit
`--view-accept` beside it is refused rather than ignored. The default body,
`--view full`, and every model-view contract value, including the 0.41.0
paired projection, are unchanged, so existing consumers keep their exact
surfaces.

## CLI 0.41.0

This source candidate binds the exact released Core 0.37.6 and Read 0.13.0
archives and carries the paired model-view 0.2.0 projection. The delivered read
request answers with the author body while the non-selected closure members
arrive behind their own expansion handles; `--view full` prints the complete
surface without the reduction machinery, and `--view-accept` pins the
model-view contract the caller accepts, defaulting to the contract this CLI is
built against. A session may expand a returned handle either by echoing it or
by naming the compact `handle_id` a reduced entry carries; the CLI resolves it
within the same session with explicit refusals and still passes the complete
read admission. The 0.40.1 method-role guidance sibling is unchanged.

No content, field or route is removed. Publication targets `latest` only, keeps
every other dist-tag and the prior version in place, retains exact companion
archive identities, and re-verifies the published bytes through a fresh
registry consumer.

## CLI 0.40.1

This source candidate binds the exact released Core 0.37.4 and Read 0.12.1
archives and adds one authoring aid: when `create` is refused by Core with a
method or method-component diagnostic, the output carries a `guidance` sibling
that quotes the per-term role vocabulary from the installed Core's read-only
method-role table, names which required roles the authored input does not
contain, and points at the documented encoding for a method the author never
stated. The guidance presents authored input and the public vocabulary only; it
decides nothing, and the Core diagnostic object, its fields and the complete
core result remain exactly as the installed Core produced them. An installation
without the read-only table keeps byte-identical previous output.

No content, field or route is removed. Publication targets `latest` only, keeps
every other dist-tag and the prior version in place, retains exact companion
archive identities, and re-verifies the published bytes through a fresh registry
consumer.

## CLI 0.40.0

This source candidate binds Core 0.37.3 and Read 0.12.0 to the exact approved
archives, and moves with the Read distribution coordinate that adds the model
view projection.

The default surface of `kdna read` is the author body plus one fingerprint
whenever the installed Read package provides that projection; the CLI probes for
the capability rather than assuming it, an explicit `--view body` against an
installation without it is refused instead of quietly answered with the full
surface, and `--view full` prints exactly what this CLI printed before the flag
existed. No content, field or route is removed, and the native section contracts
are unchanged.

The source release gate retains exact commit and tree identity, two matching
packs, companion archive identities, an approved artifact and notes digest, and
a real published stable GitHub release event. Publication targets `latest` only;
other npm dist-tags must remain unchanged, and a registry version with
conflicting bytes is refused. Public installation and registry byte identity are
checked again after publication.

File generation, local Read permission and producer evidence do not establish
human confirmation, task adoption or action authorization. Studio protected
assets use their separately documented protection route.

## CLI 0.39.0

This source candidate binds Core 0.37.2 and Read 0.11.3 to the exact approved
archives. It creates native section assets from explicit authored input, saves
to an exclusive destination, and exposes local inspection and Read with
explicit permission. An installed example performs a reasoned revision while
preserving the original file, then verifies the revised asset through Read.

The source release gate retains exact commit and tree identity, two matching
packs, companion archive identities, an approved artifact and notes digest,
and a real published stable GitHub release event. Publication targets latest
only; other npm dist-tags must remain unchanged. A registry version with
conflicting bytes is refused. Public installation and registry byte identity
are checked again after publication.

File generation, local Read permission and producer evidence do not establish
human confirmation, task adoption or action authorization. Studio protected
assets use their separately documented protection route.
