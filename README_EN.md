# DiceFrame Plugin Registry

[中文](README.md) | English

This repository is the public static index and automated submission channel for the official DiceFrame Plugin Market. Plugin source code lives in each author's own public GitHub repository; this index stores review baselines and catalog metadata only.

## Quick submission

1. Prepare a public GitHub repository whose root is the plugin directory (start from [`templates/content-pack/`](templates/content-pack) for content packs or [`templates/ruleset-runtime/`](templates/ruleset-runtime) for external ruleset runtimes).
2. Publish at least one non-draft, non-prerelease GitHub Release with a three-part semantic version in `plugin.json`.
3. Open [Issues](https://github.com/diceframe/diceframe-plugins/issues/new/choose), choose **Add plugin**, and submit only the plugin ID and repository URL. Do not edit `plugins.json` or `plugin_details.json` via PR.
4. Fix any automated findings and reply `/recheck`; after checks pass, a maintainer performs target-client verification and replies `/approve` or `/reject reason`.

See [CONTRIBUTING_EN.md](CONTRIBUTING_EN.md) for repository layout, optional covers, automated checks, and current compatibility notes.

## Sync and governance

- Daily automation (around 11:17 Beijing time / 03:17 UTC) refreshes metadata into `catalog.json`; clients verify the maintainer-approved commit archive SHA-256 rather than tracking an unreviewed latest release.
- **Index sync, user installation, and user enablement are three separate actions**: clients never silently upgrade without user confirmation, and sandboxed mechanics packs remain disabled after install until explicitly enabled.
- The canonical review policy, risk tiers (`declarative` / `sandbox` / `unrestricted-process` / `approval-required`), and security boundaries live in the [Plugin Registry and Review Policy](https://diceframe.com/en/docs/plugin-registry).
- Maintainers update listing status with: `node scripts/set-listing-status.cjs <id> <approved|paused|withdrawn> [reason] [ISO-8601 time]`.

## Documentation

- [DiceFrame](https://github.com/diceframe/diceframe)
- [Plugin registry and review policy](https://diceframe.com/en/docs/plugin-registry) (canonical policy source)
- [Plugin development guide](https://diceframe.com/en/docs/plugin-dev)
- [Content Pack V2 format and localization](https://diceframe.com/en/docs/content-pack-v2)
- [Open a community store](https://diceframe.com/en/docs/community-store)
- [Bot Bridge core](https://diceframe.com/en/docs/bot-bridge)

This registry is licensed under the MIT License. Each plugin uses the license declared in its own repository.
