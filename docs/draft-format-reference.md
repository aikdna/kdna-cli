# `kdna.draft/1` Format Reference

`kdna.draft/1` is the concise, human- and agent-friendly authoring format supported by `@aikdna/kdna-cli@0.51.0`. All authoring commands (`init`, `validate-input`, `compile`, `create --draft`, `export-draft`, `draft-patch`) run 100% offline with no online account required.

For the full compiled `0.6.0` creation JSON (`{manifest, payload, members}`) accepted by `kdna create <authored.json>`, see [Authoring field reference](./authoring-field-reference.md).

---

## 1. End-to-End Authoring Lifecycle

```sh
# 1. Scaffold a starter draft (omit --example for TODO: prompts)
kdna init --mode interview --lang en --example --output draft.json

# 2. Validate structure, TODO placeholders, and non-blocking craft advisories
kdna validate-input draft.json --format human

# 3. Compile directly into a native 0.6.0 .kdna container (never overwrites existing files)
kdna create --draft draft.json --output my-work-1.0.0.kdna --allow-create

# 4. Export a controlled kdna.draft/1 projection from an existing .kdna (mode 0600)
kdna export-draft my-work-1.0.0.kdna --output exported.draft.json --allow-source

# 5. Apply an atomic draft patch or kdna.proposal/1.0.0 envelope to produce the next draft
kdna draft-patch exported.draft.json --patch changes.patch.json --output next.draft.json
```

`kdna compile <draft.json> [--output authored.json]` expands a completed `kdna.draft/1` file into the full `0.6.0` creation JSON deterministically (pass `timestamp` for byte-identical output). `kdna create --draft` runs `validate-input` + `compile` + native packing in one step and embeds unsigned `checksums.json` by default (opt out with `--no-checksums`).

---

## 2. Top-Level `kdna.draft/1` Fields

| Field | Required | Shape / Purpose |
| --- | --- | --- |
| `format` | Yes | Must be `"kdna.draft/1"`. |
| `asset` | Yes | Asset identity, versioning, license, lineage, history, and non-critical extensions (see §3). |
| `scope` | Yes | One clear sentence naming what the work covers and what stays outside its scope. |
| `actors` | Yes | Non-empty array of `{ id, name, kind? }` (`kind`: `person` \| `organization` \| `collective` \| `anonymous` \| `asset_native` \| `agent`; defaults to `person`). |
| `creator` | No | Actor `id` string from `actors[]`, or `{ id?, name, kind?, statement? }`. Emits both `manifest.creator` and `payload.attributions`. |
| `rights_holder` | No | Actor `id` string or `{ id?, name, kind?, statement? }` emitted as a `rights_holder` attribution entry. |
| `highest_question` | Yes | The overarching question this judgment work answers. |
| `boundaries` | Yes | Asset-level limits (`string`, `{ statement, effect? }`, non-empty array of those, or `null`; `effect`: `limit` \| `exclude` \| `out_of_domain`). |
| `exceptions` | No | Asset-level conditional exceptions `[{ when, statement?, then?: "waive" \| "replace_boundary", replace_boundary? }]` (requires non-empty `boundaries`). |
| `misuse` | No | `string[]` listing foreseeable misuse warnings at the asset level. |
| `worldview` | No | `string[]` declaring shared premises (`shared_declarations` kind `worldview`). Note: deferred by default in `exact_selection --compact` (see note below). |
| `value_order` | No | `string[]` declaring ranked priorities (`shared_declarations` kind `value_order`). |
| `sources` | No | Evidence/source records `[{ id, name?, title?, identity, version?, uri?, digest?, source_kind?, anchor?, lineage? }]`. |
| `sections` | No | Topic/chapter grouping (`topics` navigation) `[{ id?, number?, title, range?, judgments: string[] }]` (see §4). |
| `relationships` | No | Cross-judgment links `[{ id?, kind, from, to, statement }]` (see §6). |
| `judgments` | Yes | Non-empty array of authored judgment units (see §5). |
| `timestamp` | No | ISO-8601 UTC `"Z"` timestamp used for `created_at` (if omitted on `asset`) and `updated_at`; defaults to current UTC time. |

> **Consumption projection contract (`exact_selection --compact` & `worldview`)**: To keep single-turn payloads lean, `kdna read --mode exact_selection --compact` defers `shared:worldview` by default (while keeping `boundaries`, `misuse`, and `value_order` inline). Put any global hard boundary or invariant that **must** be visible on every single-judgment selection into `boundaries` (`asset.boundaries`), `misuse` (`asset.misuse`), or `value_order`—do not place it solely in `worldview`.

---

## 3. `asset` Object Fields

Required keys: `id` (lowercase slug `[a-z0-9][a-z0-9._-]*`), `title`, `summary`, `language` (e.g. `"en"`, `"zh-CN"`), and `version` (SemVer 2.0.0: `MAJOR.MINOR.PATCH` or `MAJOR.MINOR.PATCH-prerelease`, e.g. `"1.3.0-dev"` / `"1.3.0-rc.1"` for internal candidates; `kdna hub-manifest` refuses prerelease suffixes for public Hub publication).

Optional keys:

- `asset_uid`: Stable cross-version Core Identifier (defaults to `"uid:<asset.id>"`). Preserved automatically across `export-draft` and `draft-patch`.
- `type`: `"domain"` (default) | `"cluster"` | `"tool"` | `"sample"` | `"fixture"` | `"bundle"`.
- `judgment_version`: Semantic judgment version identifier (defaults to `asset.version`).
- `created_at`: ISO-8601 UTC `"Z"` creation timestamp (preserved across revisions).
- `description`, `keywords` (`string[]`), `license` (`{ identifier, uri? }`).
- `provenance_mode`: `"works" | "research" | "interview" | "personal"`.
- `lineage`: `[{ source_asset_id, source_version, relationship }]`.
- `history`: `{ coverage?: "complete" | "partial", statement?, entries?: [{ id?, version, judgment_version?, at?, summary, affected_refs?, actor_refs?, previous? }] }`.
- `extensions`: Non-critical asset extensions `[{ id, critical?: false, definition, value }]`.

---

## 4. Topics & Reading Navigation (`sections[]`)

In `kdna.draft/1`, topic/chapter groupings are authored in top-level `sections[]` (and individual judgment topics are named via `judgments[].focus`). When `sections[]` is present:

- Every judgment ID in `judgments[]` must appear in **exactly one** section (`1-to-1` partition; uncovered or duplicate IDs fail validation).
- `compileDraft` emits the non-critical `extension:reading-sections` (`kdna.reading-sections/1`) extension and orders `payload.judgments[]` to match section reading order.
- Readers can filter directly by topic/chapter with `kdna read <asset.kdna> --section <id|number|title> --allow-read`, and `kdna review` groups the sign-off sheet by section.

---

## 5. `judgments[]` Entry Fields

Required keys on every judgment:

- `id`: Unique judgment identifier (e.g. `"decision:first-dilemma"`).
- `focus`: Short topic/question title (kept concise; `validate-input` flags overly long titles).
- `statement`: Authored conclusion (required when `form` is `"conclusion"` or omitted; optional fallback when `form` is `"rule"`).
- `applies_when`: Concrete conditions under which this judgment applies.

Optional & conditional keys:

- `form`: `"conclusion"` (default) or `"rule"`. When `"rule"`, `formation_rule` is required as a `string` or `{ statement, conditions?: string[] }`.
- `boundaries`: `string | { statement, effect? } | Array<...>` (judgment-level limits).
- `exceptions`: `[{ when, statement?, then?: "waive" | "replace_boundary", replace_boundary? }]` (requires judgment-level `boundaries`).
- `misuse`: `string[]` of judgment-specific anti-misuse warnings.
- `method`:
  - Omitted or `"other"` → explicitly records unstated method via Core `method.term: "other"` (never assumes `feeling`).
  - `"feeling"` → shorthand for personal preference.
  - `{ term, summary }` → single-role shorthand for `experience`, `observation`, `feeling`, or `other`.
  - `{ term, roles: { ... }, other? }` → full method roles using canonical ASCII keys from [Authoring field reference §6](./authoring-field-reference.md#6-judgmentmethodcomponents) (legacy Chinese role keys also remain accepted).
- `answer_kind` & `answer_other`: `answer_kind` defaults to `"preference"`. Use `answer_kind: "other"` with `answer_other` (`string` or `{ name, definition, exclusion_reason }`) for open/undecided questions inside the domain. (`"composite"` is reserved for full authored JSON.)
- `reasons`: `Array<string | { statement, role?: "support" | "counter" | "qualification" | "calibration" }>`.
- `source_refs`: `string[]` referencing `id` values declared in top-level `sources[]`.
- `example`: `{ summary, context, input?, application, result }`.
- `lifecycle`: `"active" | "deprecated" | "superseded" | "withdrawn"`, or `{ status, statement?, superseded_by?: Array<string | { judgment_id, asset? }> }`.

---

## 6. `relationships[]` Fields

Each entry in top-level `relationships[]` carries `{ id?, kind, from, to, statement }`:

| `kind` | Semantics |
| --- | --- |
| `support` | `from` (`supporter`) offers support for `to` (`claim`). |
| `qualify` | `from` (`qualifier`) limits or qualifies interpretation of `to` (`qualified`). |
| `conflict` | Undirected disagreement between `from` (`side_a`) and `to` (`side_b`). |
| `complement` | `from` (`supplement`) adds perspective to `to` (`base`). |

---

## 7. `export-draft` & `draft-patch` Workflows

### Exporting from an existing `.kdna` (`export-draft`)

```sh
kdna export-draft work.kdna --output work.draft.json --allow-source
```

- Accepts both `--allow-source` and `--allow-read`, plus `--password-*` / `--slot-index` for protected containers.
- Writes the exported `kdna.draft/1` JSON with `0600` file permissions and preserves `asset_uid`, `created_at`, `judgment_version`, `lifecycle`, `sections`, and `kdna.provenance.sources/1.0.0`.
- **Fail-closed lossless guard:** If the `.kdna` asset contains `0.6.0` IR features outside `kdna.draft/1` (such as attachments, `signature.kdsig`, standalone `materials`, `dependencies`, `contracts`, `composite` answers, or divergent `result` values), `export-draft` fails closed with `KDNA_EXPORT_DRAFT_LOSSY` and lists `unrepresentable_features[]`. Use `kdna source-open` + `kdna source-pack` for 100% lossless full-IR editing, or pass `--allow-lossy` to export a controlled draft projection.

### Patching a draft (`draft-patch`)

```sh
kdna draft-patch work.draft.json --patch update.patch.json --output work-next.draft.json
```

`--patch` accepts either a `kdna.draft-patch/1` object or a validated RFC-0023 non-destructive `kdna.proposal/1.0.0` envelope (`agent_suggested`, `auto_apply_allowed: false`, compiled by `kdna proposal-pack`):

- **Top-level metadata & version updates:** `version`, `judgment_version`, `timestamp`, `summary`, `revision`, `asset`, plus optional replacement of `scope`, `highest_question`, `boundaries`, `exceptions`, `misuse`, `worldview`, `value_order`, `sources`, `sections`, `relationships`.
- **Judgment operations (`operations[]` or `add` / `update` / `withdraw` / `remove`):**
  - `add`: `{ op: "add", judgment: { ... }, section?: "<id|number|title>" }`
  - `update`: `{ op: "update", id, changes: { ... }, append_boundaries?: [...], append_reasons?: [...] }`
  - `withdraw`: `{ op: "withdraw", id, status?: "withdrawn" | "superseded" | "deprecated", superseded_by?: [...], statement? }`
  - `remove`: `{ op: "remove", id, rewire_to? }`
- **Relationship mutations:** `add_relationships`, `remove_relationships`.
- **Fail-closed graph collision guards (`KDNA_DRAFT_PATCH_GRAPH_COLLISION`):** Adding a judgment when `sections[]` exists requires `section` (or updating `sections[]`). Removing or withdrawing a judgment with active `relationships[]`, `sections[]`, or `value_order[]` references fails closed unless an explicit disposition is provided (`edge_disposition`: `"drop"` | `"rewire"` | `"keep_with_warning"`, `section_disposition`: `"remove_from_section"`, `value_order_disposition`: `"drop"` | `"keep"`).
