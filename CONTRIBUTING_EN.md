# Contributing to the DiceFrame Plugin Registry

[中文](CONTRIBUTING.md) | English

This file covers only the **repository layout, submission steps, automated checks, and current compatibility constraints** for this registry repository. The canonical risk tiers, update policies, theme rules, and review policy live in the [Plugin Registry and Review Policy](https://diceframe.com/en/docs/plugin-registry) and are not duplicated here.

## Repository requirements

Each plugin must live in its own public, active GitHub repository with the plugin at the repository root containing at least:

- `plugin.json` (the latest stable Release must have a three-part semantic `version` such as `1.0.0`)
- `README_CN.md` or `README.md`
- `LICENSE`, `LICENSE.md`, or `LICENSE.txt`
- `config.schema.json` (or the relative path set in `plugin.json.config_schema`; sandboxed mechanics packs may not default `enabled` to `true`)

You do not need to upload a `.dfplugin` ZIP or archive SHA-256 (only `mechanics` contributions require the `sha256` of their `.wasm` entry file).

### Starter templates

- Content packs (worlds, lorebooks, character templates, adventures): copy [`templates/content-pack/`](templates/content-pack), which includes the manifest, config schema, and release workflow.
- External ruleset runtimes (high-risk process plugins): copy [`templates/ruleset-runtime/`](templates/ruleset-runtime) and replace the example `runtime.py` with your own implementation; never import DiceFrame source code inside the plugin process.

### Optional content pack cover

Set `"cover": "assets/cover.webp"` at the top level of `plugin.json` and include a single-frame WebP, PNG, or JPEG (up to 8 MiB, 8192 px per edge, 24 million pixels total; 1280 × 720 centered artwork works well). Sync extracts a metadata-stripped 640 × 360 thumbnail from the installable commit; missing or invalid covers never block publication or installation.

## Submission and updates

1. Open the [Add plugin issue form](https://github.com/diceframe/diceframe-plugins/issues/new/choose) with the plugin ID and public repository URL.
2. Wait for the automated check comment; if it fails, fix your repository and reply `/recheck`.
3. Once checks pass, wait for maintainer review and target-client verification (`/approve` or `/reject reason`). Do not edit `plugins.json` or `plugin_details.json` directly.
4. For subsequent releases, bump `plugin.json.version`, push a new tag, and publish a stable GitHub Release. Permission increases, new contribution kinds, changed WASM digests, or repository transfers pause updates as `approval-required` for re-review.

## Two-layer automated checks

1. **Registry manifest and layout checks**: validates repository status, stable Release/commit, required `plugin.json` fields, permissions and `declared_contributions`, docs/license/config schema, file count/size limits, secret-file checks, and ID uniqueness.
2. **Isolated content-package validation** (for `content-pack` and packages with explicit contributions): hashes the exact candidate commit archive and validates it in an isolated directory using the pinned DiceFrame core validator in [`scripts/validator-pin.json`](scripts/validator-pin.json). Submitter scripts, entrypoints, and workflows are never executed.

## Check compatibility before submitting

The [host extension guide](https://github.com/diceframe/diceframe/blob/main/docs/plugins/EXTENDING_EN.md) tracks `main`, while this registry runs the pinned validator in [`scripts/validator-pin.json`](scripts/validator-pin.json) (template defaults to `DICEFRAME_CORE_REF=v5.0.8`). Always test preview, enablement, and gameplay on your target stable release:

| Declaration supported on `main` | Current registry behavior |
|---|---|
| Custom `content` | Specify `schema_version: 1`; `variant`, `composition`, and separate `definition_patch` contributions are currently rejected |
| `requires.rulesets[]` | Accepts `id` and positive integer `minimum_version`; rejects `maximum_version` (set app minimums in `min_app_version`) |
| `kind_schema_versions` and native spell catalogs | The pinned validator predates these features; a passing check does not guarantee compatibility |
| `views` / `mechanics` contributions | Require `min_app_version >= 5.1.0`; `mechanics` must declare `mechanics.execute` and may not auto-enable |

If your pack depends on a feature not yet supported by both the registry and a stable client release, keep its requirements accurate and wait until both support it.

---

For the complete review policy, risk tiers, and development reference:
- [Plugin registry and review policy](https://diceframe.com/en/docs/plugin-registry)
- [Plugin development guide](https://diceframe.com/en/docs/plugin-dev)
- [Content Pack V2 format and localization](https://diceframe.com/en/docs/content-pack-v2)
