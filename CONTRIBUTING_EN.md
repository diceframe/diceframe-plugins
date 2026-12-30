# Contributing to the DiceFrame Plugin Registry

[中文](CONTRIBUTING.md) | English

## Repository requirements

A plugin must use its own public GitHub repository, with the plugin at the repository root. The index stores only the repository URL and the review baseline; DiceFrame never hosts the package. The root must contain:

- `plugin.json`
- `README_CN.md` or `README.md`
- `LICENSE`, `LICENSE.md`, or `LICENSE.txt`
- `config.schema.json` (read from the root by default, or at the relative path set in `plugin.json.config_schema`)

Publish at least one non-draft, non-prerelease GitHub Release. The `plugin.json.version` at that Release must use a three-part version such as `1.0.0`.

You do not need to upload a ZIP or hash the release archive. A `mechanics` contribution still requires the `sha256` of its `.wasm` entry file.

Content packs (worlds, lorebooks, character templates, adventure modules) and themes or voice presets are ordinary plugins too — `plugin_type` is `content-pack`, `theme` or `voice-pack`. Projects that provide an external ruleset runtime use `plugin_type: ruleset-runtime` and must declare `ruleset_runtime`, an `entrypoint`, and `ruleset.execute`; they follow the same submission flow but are always treated as high-risk process plugins.

## Content pack repository skeleton (recommended)

Copy [`templates/content-pack/`](templates/content-pack) into a new public repository of your own: it already contains `plugin.json`, `config.schema.json`, a README, a LICENSE and a workflow that validates the pack and creates the `v<version>` Release for you.

For a ruleset runtime, copy [`templates/ruleset-runtime/`](templates/ruleset-runtime). Its
`runtime.py` is only a JSON-lines protocol example and must be replaced with the actual rules
implementation; do not import DiceFrame source code into the plugin process.

## Optional content pack cover

Set a top-level `"cover": "assets/cover.webp"` in the release's `plugin.json` and include the image at that path. Use a single-frame WebP, PNG or JPEG. The source limits are 8 MiB, 8192 pixels per edge and 24 million pixels total. A centered subject on a 1280 × 720 image works well.

The registry takes the cover from the installable commit, resizes the thumbnail to fit within 640 × 360 and removes image metadata. The thumbnail appears in the store. The original pack stays intact, and a missing or invalid cover leaves publication and installation available. Use artwork you have permission to distribute.

## First submission

1. Open the [plugin submission form](https://github.com/diceframe/diceframe-plugins/issues/new/choose).
2. Enter the plugin ID and public repository URL.
3. Wait for the automated validation comment.
4. If validation fails, fix the plugin repository and reply `/recheck`.
5. Wait for a maintainer after validation passes.

Do not edit this repository's `plugins.json` or `plugin_details.json`. Pull request submissions are no longer used.

## Later releases

For an ordinary update:

1. Update `plugin.json.version`.
2. Commit the code and create a Git tag.
3. Publish a non-draft, non-prerelease GitHub Release.

Declarative plugins are checked and prompted when the user opens the plugin store, and updates are installed only after user confirmation, while permissions, contribution risk, and runtime remain unchanged. Full-stylesheet themes, sandboxed mechanics packs (`sandbox`), and process plugins (including `ruleset-runtime`) always use `notify`. **Index sync, user installation, and user enablement are three separate actions**: daily sync refreshes registry metadata only, installation requires user confirmation, and sandboxed mechanics packs remain disabled after install until the user explicitly confirms enabling them. Permission expansion, adding contribution kinds, changing an approved WASM entry or digest, tightening the update policy, a risk-level or runtime change, repository transfer, or plugin ID change pauses updates as `approval-required` (preserving the previously approved artifact) and requires another review.


## Automated checks

Automation runs two separate layers, both distinct from maintainer manual and target-client verification:

1. **Registry manifest and repository checks**:
   - the GitHub repository is public, active, and consistent with the plugin declaration;
   - the latest Release, tag, fixed commit, and `plugin.json` are readable;
   - plugin ID, version, type, permissions, explicit contributions (`declared_contributions`), and required fields are valid;
   - documentation, license, and referenced configuration schema exist (sandboxed mechanics packs may not default `enabled` to `true` in `config.schema.json`);
   - file count and total size remain within installer limits, and obvious secret files such as `.env`, private keys, and credential JSON files are absent;
   - the ID and repository are not already registered.
2. **Isolated content-package validation** (for `content-pack` and packages with explicit contributions):
   - downloads the exact candidate commit archive and records its SHA-256;
   - runs `scripts/validate_content_module.py` from a pinned trusted DiceFrame core commit inside an isolated directory;
   - treats author-side GitHub Actions workflows as informational only and **never executes** the submitter's entrypoint, build scripts, or workflows.

Automation cannot prove that executable or sandboxed code is harmless and never replaces target-release client verification.

## Explicit contributions (`declared_contributions`) and sandboxed mechanics

A `content-pack` may declare explicit contributions under `declared_contributions`:

- `content` (custom read-only content kinds): validated for directories, keys, IDs, and references; read-only data must not claim automatic rule settlement.
- `views` (declarative static views): validated for templates, bindings, visibility, and locales; must explicitly declare `min_app_version >= 5.1.0` (`v5.0.8` still treats `views` as `declared_only`).
- `mechanics` (WASM sandboxed mechanics): classified as `sandbox` with update policy `notify`; must explicitly declare `mechanics.execute` in `permissions` (never strip permissions to pass checks); must explicitly declare `min_app_version >= 5.1.0`; must not set `enabled.default` to `true` in `config.schema.json`; listing opens only once a stable release supports sandbox execution.

### Check compatibility before submitting

The [host extension guide](https://github.com/diceframe/diceframe/blob/main/docs/plugins/EXTENDING_EN.md) tracks `main`. The template currently sets `DICEFRAME_CORE_REF` to `v5.0.8`. The registry uses a [separately pinned validator](scripts/validator-pin.json). Test preview, enablement and gameplay on your target stable release.

| Declaration supported on main | Current registry behavior |
|---|---|
| Custom `content` | Specify `schema_version: 1`. The registry rejects `variant`, `composition` and separate `definition_patch` contributions |
| `requires.rulesets[]` | Accepts `id` and a positive integer `minimum_version`. Rejects `maximum_version`. Set the app requirement separately in `min_app_version` |
| `kind_schema_versions` and native spell catalogs | The pinned validator predates these features. A passing check cannot establish compatibility |

If your pack depends on an unsupported feature, keep its requirements intact and wait until both the registry and the stable client support it.

## Theme plugins

- A v2 theme that only changes semantic tokens such as colors and fonts declares `theme.tokens`.
- A v3 theme that ships full stylesheets and theme assets must also declare `theme.style` and provide the theme document through `contributes.theme`; stylesheets and other assets are declared through `contributes.theme_assets`.
- `theme.style` is only allowed for `plugin_type: theme`. A full stylesheet shares the app origin and can change the entire interface; `min_app_version` is required and must not be lower than the first release that fully supports the capability (`4.0.0`).
- Full-stylesheet themes use the `notify` update policy: new versions are announced and installed only after user confirmation. Token-only v2 themes keep declarative automatic checks.
- Copy overrides and layout directives live in the v3 theme document (`copy` / `layout`) and may only target host-approved keys and regions.

## Risk and update levels

- `declarative`: a content pack (including custom `content` and static `views` contributions), voice preset, or v2 token theme without a process entrypoint; checked and prompted when the store is opened, with updates installed only after user confirmation if permissions and risk do not expand. A v3 full-stylesheet theme is still declarative without a process entrypoint, but its update policy is `notify`: it announces new versions instead of applying them automatically.
- `sandbox`: a content pack with WASM `mechanics` contributions; must declare `mechanics.execute`, uses `notify`, and remains disabled after install until the user explicitly confirms enabling it.
- `unrestricted-process`: launches a process (including `ruleset-runtime`, tools, and channel adapters) with the current user's operating-system privileges; updates are notification-only.
- `bundled`: maintained by the DiceFrame organization and released with the application.
- `approval-required`: a release expanded permissions, added contribution kinds, changed the WASM fingerprint, tightened the update policy, or changed risk/runtime behavior; installation and updates are paused while preserving the previously approved artifact.

Registry inclusion means that the listing rules were satisfied. It is not a security or quality warranty.

