# Contributing to the DiceFrame Plugin Registry

[中文](CONTRIBUTING.md) | English

## Repository requirements

A plugin must use its own public GitHub repository, with the plugin at the repository root. The index stores only the repository URL and the review baseline; DiceFrame never hosts the package. The root must contain:

- `plugin.json`
- `README_CN.md` or `README.md`
- `LICENSE`, `LICENSE.md`, or `LICENSE.txt`
- `config.schema.json` when referenced by `plugin.json.config_schema`

Publish at least one non-draft, non-prerelease GitHub Release. The `plugin.json.version` at that Release must use a three-part version such as `1.0.0`.

Authors do not upload a plugin ZIP or calculate SHA-256. DiceFrame downloads the repository source snapshot at the immutable Git commit referenced by the Release.

Content packs (worlds, lorebooks, character templates, adventure modules) and themes or voice presets are ordinary plugins too — `plugin_type` is `content-pack`, `theme` or `voice-pack`. Projects that provide an external ruleset runtime use `plugin_type: ruleset-runtime` and must declare `ruleset_runtime`, an `entrypoint`, and `ruleset.execute`; they follow the same submission flow but are always treated as high-risk process plugins.

## Content pack repository skeleton (recommended)

Copy [`templates/content-pack/`](templates/content-pack) into a new public repository of your own: it already contains `plugin.json`, `config.schema.json`, a README, a LICENSE and a workflow that validates the pack and creates the `v<version>` Release for you.

For a ruleset runtime, copy [`templates/ruleset-runtime/`](templates/ruleset-runtime). Its
`runtime.py` is only a JSON-lines protocol example and must be replaced with the actual rules
implementation; do not import DiceFrame source code into the plugin process.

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

Declarative plugins are checked and prompted when the user opens the plugin store, and updates are installed only after user confirmation, while permissions and runtime remain unchanged. Process plugins, including `ruleset-runtime`, only notify users. Permission expansion, a change from declarative to process execution, repository transfer, or plugin ID change requires another review.


## Automated checks

Automation verifies that:

- the GitHub repository is public, active, and consistent with the plugin declaration;
- the latest Release, tag, fixed commit, and `plugin.json` are readable;
- plugin ID, version, type, permissions, and required fields are valid;
- documentation, license, and referenced configuration schema exist;
- file count and total size remain within installer limits;
- obvious secret files such as `.env`, private keys, and credential JSON files are absent;
- the ID and repository are not already registered.

Automation never executes the plugin entrypoint and cannot prove that executable code is harmless.

## Theme plugins

- A v2 theme that only changes semantic tokens such as colors and fonts declares `theme.tokens`.
- A v3 theme that ships full stylesheets and theme assets must also declare `theme.style` and provide the theme document through `contributes.theme`; stylesheets and other assets are declared through `contributes.theme_assets`.
- `theme.style` is only allowed for `plugin_type: theme`. A full stylesheet shares the app origin and can change the entire interface; `min_app_version` is required and must not be lower than the first release that fully supports the capability (currently planned as `4.0.0`, subject to the release owner).
- Full-stylesheet themes use the `notify` update policy: new versions are announced and installed only after user confirmation. Token-only v2 themes keep declarative automatic checks.
- Copy overrides and layout directives live in the v3 theme document (`copy` / `layout`) and may only target host-approved keys and regions.

## Risk and update levels

- `declarative`: a content pack, voice preset, or v2 token theme without a process entrypoint; checked and prompted when the store is opened, with updates installed only after user confirmation if permissions do not expand. A v3 full-stylesheet theme is still a declarative stop process-wise, but its update policy is `notify`: it announces new versions instead of applying them automatically.
- `unrestricted-process`: launches a process with the current user's operating-system privileges; updates are notification-only.
- `bundled`: maintained by the DiceFrame organization and released with the application.
- `approval-required`: a release expanded permissions or changed runtime behavior; installation and updates are paused.

Registry inclusion means that the listing rules were satisfied. It is not a security or quality warranty.

