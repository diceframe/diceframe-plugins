# DiceFrame Plugin Registry

[中文](README.md) | English

This repository is the public index for DiceFrame community plugins. Plugin source code remains in repositories maintained by each author.

## Submitting a plugin

Open [Issues](https://github.com/diceframe/diceframe-plugins/issues/new/choose), choose “Add plugin”, and provide only the plugin ID and public repository URL. No fork, JSON editing, archive SHA-256 calculation, or uploaded package is required.

Before submitting a content pack, [check compatibility](CONTRIBUTING_EN.md#check-compatibility-before-submitting). The registry still rejects variants, definition patches and runtime version ceilings supported on the host’s `main` branch.

Content packs (worlds, lorebooks, adventure modules) need their own public repository just like other plugins: start from [`templates/content-pack/`](templates/content-pack), which already contains `plugin.json`, a README, a LICENSE and a workflow that creates the Release. Projects that provide an external ruleset runtime should start from [`templates/ruleset-runtime/`](templates/ruleset-runtime); it is a high-risk process plugin and is never treated as a first-party DiceFrame ruleset.

Automation runs two check layers on the latest GitHub Release: first it validates `plugin.json`, version, repository layout, explicit contributions (`declared_contributions`), declared permissions, documentation, license, and obvious secret files; for content packs it also runs the DiceFrame core validator pinned to a trusted commit against the exact candidate archive in an isolated directory. Author-side workflows are informational only and automation never runs a submitter's entrypoint or build scripts. After validation, a maintainer reviews the submission and completes target-client verification before deciding whether to include it:

```text
/approve
```

Once approved, your plugin appears in the store index so users can discover, install, and enable it in DiceFrame. **Index sync, user installation, and user enablement are three separate actions**: subsequent releases refresh index metadata or trigger re-review according to the risk and update policy, clients do not silently upgrade without user confirmation, and sandboxed mechanics packs stay disabled after install until the user explicitly confirms enabling them.

To reject a submission:

```text
/reject reason
```

If your plugin is not accepted, the reason is given so you can adjust and resubmit.

See the [contribution guide](CONTRIBUTING_EN.md) for the complete requirements.


## Update policy

- Declarative `content-pack` (including static `views` and custom `content` contributions), `voice-pack`, and v2 token themes use the `automatic` check policy while permissions and runtime model remain unchanged: the client checks for new versions and installs updates only after user confirmation.
- v3 full-stylesheet themes use the `notify` policy: new versions are announced and installed only after user confirmation.
- Content packs with WASM `mechanics` contributions in `declared_contributions` are classified as `sandbox` with update policy `notify`: they must explicitly declare `mechanics.execute`, must not default `enabled` to `true` in `config.schema.json`, and remain disabled after install until the user explicitly confirms enabling them.
- Plugins that launch Python, Node, executables, or another process are classified as `unrestricted-process` and only notify users about updates; they are never silently updated.
- `ruleset-runtime` plugins use the RuntimeProbe stdio process boundary for authoritative rules; they are classified as `unrestricted-process`, always use notification-only updates, and must declare `ruleset_runtime` plus `ruleset.execute`.
- A permission increase, new contribution kind, changed WASM entry or digest, tighter update policy, risk-level change, runtime change, repository transfer, or plugin ID change pauses updates as `approval-required` and requires another review without replacing the previously approved artifact.
- Bundled plugins such as QQ / NapCat ship with DiceFrame and are not installed again from the store.

The registry syncs once per day (around 11:17 Beijing time / 03:17 UTC) to generate a static catalog. Approved entries carry the maintainer-approved Release/commit/archive SHA-256; DiceFrame downloads and verifies that exact artifact instead of switching to an author's latest release. Missing approval metadata, a hash mismatch, a failed sync, or a paused listing stops installation while preserving the previous index and installation.

## Security

Passing automated validation (manifest checks and isolated core package checks) means only that machine-verifiable format and policy checks passed. It does not prove that code is safe and does not replace target-client verification. Third-party sandboxed and process plugins are displayed with explicit risk classifications, and registry inclusion is not a security warranty from DiceFrame.

## Development documentation

- [DiceFrame](https://github.com/diceframe/diceframe)
- [Plugin development guide](https://github.com/diceframe/diceframe-content/blob/main/docs/en/plugin-development.md)
- [Registry and review policy](https://github.com/diceframe/diceframe-content/blob/main/docs/en/plugin-registry.md)
- [Bot Bridge core](https://github.com/diceframe/diceframe-content/blob/main/docs/en/bot-bridge-core.md)
- [Publishing voice presets](https://github.com/diceframe/diceframe-content/blob/main/docs/en/voice-pack-publishing.md)

This registry is licensed under the MIT License. Each plugin uses the license declared in its own repository.

