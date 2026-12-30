"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ALLOWED_PERMISSIONS,
  LICENSE_FILE_NAMES,
  addedPermissions,
  classifyManifest,
  compareSemver,
  declaredContributionKinds,
  declaredTrustTier,
  detailFromSnapshot,
  downloadFileSha256,
  effectivePermissions,
  loadReleaseSnapshot,
  mechanicsFingerprints,
  normalizeRepositoryUrl,
  parseSubmission,
  rulesetTargets,
  validateDeclaredContentPaths,
  validateRegistry,
  validateManifest,
  validateSandboxConfigSchema,
  versionAtLeast,
  warnUndeclaredRuleset,
} = require("../scripts/registry.cjs");
const { buildCatalog, validateCatalog } = require("../scripts/catalog.cjs");
const { setListingStatus } = require("../scripts/set-listing-status.cjs");
const { findSyncFailures } = require("../scripts/sync-details.cjs");
const {
  buildApprovalEntry,
  buildIsolatedSubprocessEnv,
  downloadArchiveToFile,
  extractArchiveSafely,
  formatSubmissionComment,
  parseValidationMarker,
  readValidatorPin,
  runTrustedContentValidator,
  sanitizeCommentText,
  shouldRunContentValidator,
} = require("../scripts/content-validator.cjs");

const baseManifest = {
  schema_version: 1,
  id: "demo-pack",
  name: "Demo",
  version: "1.2.3",
  description: "Demo pack",
  plugin_type: "content-pack",
  permissions: ["content.read"],
};

test("parses the GitHub issue form", () => {
  const result = parseSubmission("### 插件 ID / Plugin ID\n\ndemo-pack\n\n### 仓库地址 / Repository URL\n\nhttps://github.com/example/demo-pack\n");
  assert.equal(result.id, "demo-pack");
  assert.equal(result.repositoryUrl, "https://github.com/example/demo-pack");
});

test("normalizes a public GitHub repository URL", () => {
  assert.deepEqual(normalizeRepositoryUrl("https://github.com/example/demo.git"), {
    url: "https://github.com/example/demo", owner: "example", repo: "demo",
  });
  assert.throws(() => normalizeRepositoryUrl("https://example.com/repo"));
});

test("declarative plugins can auto-update", () => {
  assert.equal(classifyManifest(baseManifest).updatePolicy, "automatic");
});

test("full-stylesheet themes declare theme.style and a theme contribution", () => {
  const manifest = {
    ...baseManifest,
    id: "hud-theme",
    plugin_type: "theme",
    permissions: ["plugin.config", "theme.style", "theme.tokens"],
    contributes: {
      theme: "theme/theme.json",
      theme_assets: ["theme/*.css", "theme/*.svg"],
    },
    min_app_version: "4.0.0",
  };
  const result = validateManifest(manifest, "hud-theme", "https://github.com/example/hud-theme");
  assert.deepEqual(result.permissions, ["plugin.config", "theme.style", "theme.tokens"]);
  assert.deepEqual(effectivePermissions(manifest), ["plugin.config", "theme.style", "theme.tokens"]);
  assert.equal(result.riskLevel, "declarative");
  assert.equal(result.updatePolicy, "notify");
});

test("full-stylesheet themes require a supported minimum app version", () => {
  const base = {
    ...baseManifest,
    id: "hud-theme",
    plugin_type: "theme",
    permissions: ["plugin.config", "theme.style", "theme.tokens"],
    contributes: { theme: "theme/theme.json" },
  };
  for (const minAppVersion of [undefined, "", null, 400, ["4.0.0"], "3.4.0", "3.5.0", "4.0"]) {
    assert.throws(() => validateManifest(
      { ...base, min_app_version: minAppVersion },
      "hud-theme",
      "https://github.com/example/hud-theme",
    ), /min_app_version/);
  }
  assert.doesNotThrow(() => validateManifest(
    { ...base, min_app_version: "4.1.0" },
    "hud-theme",
    "https://github.com/example/hud-theme",
  ));
});

test("token-only themes keep automatic updates", () => {
  const manifest = {
    ...baseManifest,
    id: "paper-theme",
    plugin_type: "theme",
    permissions: ["plugin.config", "theme.tokens"],
  };
  assert.equal(classifyManifest(manifest).riskLevel, "declarative");
  assert.equal(classifyManifest(manifest).updatePolicy, "automatic");
});

test("approval digests the exact archive bytes and enforces the size limit", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(new TextEncoder().encode("hello"));
    const digest = await downloadFileSha256("https://example.com/archive.zip", "token");
    assert.equal(digest, crypto.createHash("sha256").update("hello").digest("hex"));

    globalThis.fetch = async () => new Response(new TextEncoder().encode("hello"));
    await assert.rejects(
      () => downloadFileSha256("https://example.com/archive.zip", "", 2),
      /上限/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("theme.style is restricted to themes with a declared theme document", () => {
  const base = {
    ...baseManifest,
    permissions: ["plugin.config", "theme.style"],
    min_app_version: "4.0.0",
  };
  assert.throws(() => validateManifest(
    { ...base, plugin_type: "content-pack", contributes: { theme: "theme/theme.json" } },
    "demo-pack",
    "https://github.com/example/demo-pack",
  ), /仅适用于/);
  assert.throws(() => validateManifest(
    { ...base, plugin_type: "theme" },
    "demo-pack",
    "https://github.com/example/demo-pack",
  ), /contributes\.theme/);
});

test("min_app_version must be semantic when declared", () => {
  const manifest = { ...baseManifest, min_app_version: "3.5" };
  assert.throws(() => validateManifest(
    manifest,
    "demo-pack",
    "https://github.com/example/demo-pack",
  ), /min_app_version/);
});

test("voice presets are installable declarative plugins", () => {
  const manifest = {
    ...baseManifest,
    id: "voice-presets",
    plugin_type: "voice-pack",
    permissions: undefined,
  };
  assert.doesNotThrow(() => validateManifest(
    manifest,
    "voice-presets",
    "https://github.com/example/voice-presets",
  ));
  assert.equal(classifyManifest(manifest).riskLevel, "declarative");
  assert.deepEqual(effectivePermissions(manifest), ["plugin.config", "voice.assets"]);
});

test("process plugins only notify about updates", () => {
  const policy = classifyManifest({ ...baseManifest, plugin_type: "channel-adapter", entrypoint: ["{python}", "main.py"] });
  assert.equal(policy.riskLevel, "unrestricted-process");
  assert.equal(policy.updatePolicy, "notify");
});

test("ruleset-runtime manifests use the external runtime contract", () => {
  const manifest = {
    ...baseManifest,
    id: "sample-runtime",
    plugin_type: "ruleset-runtime",
    permissions: undefined,
    entrypoint: ["{python}", "runtime.py"],
    ruleset_runtime: {
      runtime_id: "external:sample",
      runtime_version: 1,
      capabilities: { authoritative_intents: true, versioned_state: true },
      timeout_seconds: 5,
    },
  };
  assert.doesNotThrow(() => validateManifest(
    manifest,
    "sample-runtime",
    "https://github.com/example/sample-runtime",
  ));
  assert.deepEqual(effectivePermissions(manifest), [
    "plugin.config", "plugin.data", "process.spawn", "ruleset.execute",
  ]);
});

test("ruleset-runtime validation fails closed on missing declaration and permission expansion", () => {
  const baseRuntime = {
    ...baseManifest,
    id: "sample-runtime",
    plugin_type: "ruleset-runtime",
    permissions: undefined,
    entrypoint: ["{python}", "runtime.py"],
    ruleset_runtime: { runtime_id: "external:sample" },
  };
  assert.throws(() => validateManifest(
    { ...baseRuntime, ruleset_runtime: undefined },
    "sample-runtime",
    "https://github.com/example/sample-runtime",
  ), /ruleset_runtime/);
  assert.throws(() => validateManifest(
    { ...baseRuntime, permissions: ["process.spawn"] },
    "sample-runtime",
    "https://github.com/example/sample-runtime",
  ), /ruleset.execute/);
  assert.throws(() => validateManifest(
    { ...baseRuntime, ruleset_runtime: { runtime_id: "external:sample", capabilities: { future_flag: true } } },
    "sample-runtime",
    "https://github.com/example/sample-runtime",
  ), /未知字段/);
});

test("content module profile rejects unsafe combinations and exposes ruleset targets", () => {
  assert.throws(() => validateManifest({
    ...baseManifest,
    content_profile: "adventure-module",
  }, "demo-pack", "https://github.com/example/demo-pack"), /content_delivery_mode/);
  assert.deepEqual(rulesetTargets({
    requires: { rulesets: [{ id: "core:dnd2024" }] },
    compatible_rulesets: ["coc", "core:coc7"],
  }), ["dnd2024", "coc7"]);
  assert.throws(() => validateManifest({
    ...baseManifest,
    requires: { rulesets: [{ id: "core:dnd2024", minimum_version: 0 }] },
  }, "demo-pack", "https://github.com/example/demo-pack"), /minimum_version/);
});

test("manifest validation rejects unknown permissions", () => {
  assert.throws(
    () => validateManifest({ ...baseManifest, permissions: ["system.everything"] }, "demo-pack", "https://github.com/example/demo"),
    /未知权限/,
  );
});

test("permission expansion is detected", () => {
  assert.deepEqual(addedPermissions(["content.read"], ["content.read", "network.client"]), ["network.client"]);
});

test("detailFromSnapshot carries the GitHub star count", () => {
  const entry = {
    id: "demo-pack",
    repository_url: "https://github.com/example/demo-pack",
    approved_permissions: ["content.read"],
    risk_level: "declarative",
    trust_level: "community",
  };
  const snapshot = {
    id: "demo-pack",
    repositoryUrl: "https://github.com/example/demo-pack",
    owner: "example",
    repo: "demo-pack",
    branch: "main",
    stars: 42,
    releaseTag: "v1.0.0",
    releaseUrl: "https://github.com/example/demo-pack/releases/tag/v1.0.0",
    commitSha: "0".repeat(40),
    manifest: baseManifest,
    riskLevel: "declarative",
    updatePolicy: "automatic",
    permissions: ["content.read"],
  };
  const detail = detailFromSnapshot(entry, snapshot);
  assert.equal(detail.stars, 42);
  assert.equal(detail.author, "example");
  assert.equal(detail.id, "demo-pack");
  assert.equal(detail.installable, true);
  assert.deepEqual(detail.latest, {
    version: "1.2.3",
    release_tag: "v1.0.0",
    release_url: "https://github.com/example/demo-pack/releases/tag/v1.0.0",
    commit_sha: "0".repeat(40),
    published_at: "",
    requires_approval: false,
  });
});

test("detailFromSnapshot carries an explicitly approved artifact identity", () => {
  const commit = "a".repeat(40);
  const digest = "b".repeat(64);
  const detail = detailFromSnapshot({
    id: "demo-pack",
    repository_url: "https://github.com/example/demo-pack",
    approved_permissions: ["content.read"],
    approved_release_tag: "v1.0.0",
    approved_commit: commit,
    approved_archive_url: `https://github.com/example/demo-pack/archive/${commit}.zip`,
    approved_artifact_sha256: digest,
    risk_level: "declarative",
    trust_level: "community",
  }, {
    id: "demo-pack", repositoryUrl: "https://github.com/example/demo-pack",
    owner: "example", repo: "demo-pack", branch: "main", stars: 0,
    releaseTag: "v1.0.0", releaseUrl: "https://github.com/example/demo/releases/tag/v1.0.0",
    commitSha: commit, manifest: baseManifest, riskLevel: "declarative",
    updatePolicy: "automatic", permissions: ["content.read"],
  });
  assert.equal(detail.approved_commit, commit);
  assert.equal(detail.approved_artifact_sha256, digest);
});

test("registry rejects an artifact hash without its approved commit", () => {
  assert.throws(() => validateRegistry([
    { id: "demo-pack", repository_url: "https://github.com/example/demo", approved_artifact_sha256: "a".repeat(64), distribution: "repository", update_policy: "notify" },
  ], [{ id: "demo-pack" }]), /approved_commit/);
});

test("catalog emits only public metadata and the approved artifact identity", () => {
  const catalog = buildCatalog([{
    id: "demo-pack", name: "Demo", version: "1.0.0",
    manifest: { description: "Public summary", plugin_type: "content-pack" },
    repository_url: "https://github.com/example/demo",
    installable: true, version: "1.0.0", risk_level: "declarative", update_policy: "automatic",
    approved_archive_url: "https://github.com/example/demo/archive/a.zip",
    approved_artifact_sha256: "a".repeat(64),
    approved_permissions: ["content.read"],
  }]);
  assert.deepEqual(catalog.entries[0].artifact, {
    distribution: "approved-archive",
    url: "https://github.com/example/demo/archive/a.zip",
    sha256: "a".repeat(64),
  });
  assert.deepEqual(catalog.entries[0].approved_permissions, ["content.read"]);
  assert.equal(catalog.entries[0].version, "1.0.0");
  assert.equal(catalog.entries[0].name, "Demo");
});

test("catalog keeps the approved baseline needed for client-side install checks", () => {
  const catalog = buildCatalog([{
    id: "sample-runtime",
    name: "Sample runtime",
    latest: { version: "0.1.0", release_tag: "v0.1.0", release_url: "https://example.invalid/release", commit_sha: "a".repeat(40), published_at: "", requires_approval: false },
    manifest: {
      description: "External runtime",
      plugin_type: "ruleset-runtime",
      permissions: ["ruleset.execute"],
      ruleset_runtime: { runtime_id: "external:sample" },
    },
    approved_permissions: ["plugin.config", "plugin.data", "process.spawn", "ruleset.execute"],
    repository_url: "https://github.com/example/sample-runtime",
    installable: true,
    risk_level: "unrestricted-process",
    update_policy: "notify",
  }]);
  assert.deepEqual(catalog.entries[0].approved_permissions, [
    "plugin.config", "plugin.data", "process.spawn", "ruleset.execute",
  ]);
  assert.equal(catalog.entries[0].plugin_type, "ruleset-runtime");
  assert.equal(catalog.entries[0].version, "0.1.0");
  assert.doesNotThrow(() => validateCatalog(catalog, [{ id: "sample-runtime" }]));
});

test("catalog preserves a paused listing without making it installable", () => {
  const catalog = buildCatalog([{
    id: "demo-pack", name: "Demo", version: "1.0.0",
    manifest: { description: "Public summary", plugin_type: "content-pack" },
    repository_url: "https://github.com/example/demo",
    installable: true, listing_status: "paused", listing_status_reason: "版权投诉待核验",
    risk_level: "declarative", update_policy: "automatic",
  }]);
  assert.equal(catalog.entries[0].status, "paused");
  assert.equal(catalog.entries[0].installable, false);
  assert.equal(catalog.entries[0].status_reason, "版权投诉待核验");
});

test("latest marks requires_approval when permissions expand", () => {
  const entry = {
    id: "demo-pack",
    repository_url: "https://github.com/example/demo-pack",
    approved_permissions: ["content.read"],
    risk_level: "declarative",
    trust_level: "community",
  };
  const snapshot = {
    id: "demo-pack",
    repositoryUrl: "https://github.com/example/demo-pack",
    owner: "example",
    repo: "demo-pack",
    branch: "main",
    stars: 0,
    releaseTag: "v1.1.0",
    releaseUrl: "https://github.com/example/demo-pack/releases/tag/v1.1.0",
    publishedAt: "2026-08-01T10:00:00Z",
    commitSha: "1".repeat(40),
    manifest: { ...baseManifest, version: "1.3.0", permissions: ["content.read", "network.client"] },
    riskLevel: "declarative",
    updatePolicy: "automatic",
    permissions: ["content.read", "network.client"],
  };
  const detail = detailFromSnapshot(entry, snapshot);
  assert.equal(detail.latest.requires_approval, true);
  assert.equal(detail.update_policy, "approval-required");
  assert.equal(detail.installable, false);
});

test("permissions are inferred exactly like the host when omitted", () => {
  assert.deepEqual(
    effectivePermissions({ ...baseManifest, permissions: undefined }),
    ["content.import", "content.read", "plugin.config"],
  );
  assert.deepEqual(
    effectivePermissions({
      ...baseManifest,
      permissions: undefined,
      contributes: { map_backgrounds: ["maps/*.webp"] },
    }),
    ["content.import", "content.read", "map.assets", "plugin.config"],
  );
});

test("registry validation rejects duplicate IDs and mismatched details", () => {
  const entry = {
    id: "demo-pack",
    repository_url: "https://github.com/example/demo-pack",
    update_policy: "automatic",
    approved_permissions: ["content.read"],
  };
  assert.equal(validateRegistry([entry], [{ id: "demo-pack" }]), true);
  assert.throws(() => validateRegistry([entry, entry], [{ id: "demo-pack" }]), /重复插件 ID/);
  assert.throws(() => validateRegistry([entry], [{ id: "other-pack" }]), /ID 不一致/);
});

test("registry requires a reason for paused or withdrawn listings", () => {
  const entry = {
    id: "demo-pack",
    repository_url: "https://github.com/example/demo-pack",
    distribution: "repository",
    update_policy: "automatic",
    listing_status: "paused",
  };
  assert.throws(() => validateRegistry([entry], [{ id: "demo-pack" }]), /必须填写 listing_status_reason/);
});

test("listing status updates both index projections and can be approved again", () => {
  const entries = [{ id: "demo-pack", repository_url: "https://github.com/example/demo", distribution: "repository", update_policy: "automatic" }];
  const details = [{ id: "demo-pack" }];
  setListingStatus(entries, details, "demo-pack", "paused", "版权投诉待核验", "2026-11-12T00:00:00Z");
  assert.equal(entries[0].listing_status, "paused");
  assert.equal(details[0].listing_status_reason, "版权投诉待核验");
  setListingStatus(entries, details, "demo-pack", "approved", "", "2026-11-12T01:00:00Z");
  assert.equal(entries[0].listing_status, "approved");
  assert.equal(details[0].listing_status_reason, undefined);
});

// COMPAT-1：索引侧与主仓库校验器识别同一组许可证文件名。
function snapshotFetch(licenseFiles) {
  const commitSha = "0".repeat(40);
  const file = text => ({ type: "file", encoding: "base64", content: Buffer.from(text, "utf8").toString("base64") });
  const json = body => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const missing = () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  return async url => {
    const href = String(url);
    if (href.endsWith("/repos/example/demo-pack")) {
      return json({ private: false, archived: false, disabled: false, default_branch: "main", stargazers_count: 3 });
    }
    if (href.endsWith("/releases/latest")) {
      return json({ draft: false, prerelease: false, tag_name: "v1.0.0", html_url: "https://github.com/example/demo-pack/releases/tag/v1.0.0" });
    }
    if (href.includes(`/commits/${encodeURIComponent("v1.0.0")}`)) return json({ sha: commitSha });
    if (href.includes("/contents/plugin.json?")) return json(file(JSON.stringify(baseManifest)));
    if (href.includes("/git/trees/")) return json({ truncated: false, tree: [{ type: "blob", path: "plugin.json", size: 10 }] });
    if (href.includes("/contents/config.schema.json?")) return json(file("{}"));
    if (href.includes("/contents/README.md?")) return json(file("# demo\n"));
    if (href.includes("/contents/")) {
      const name = decodeURIComponent(href.split("/contents/")[1].split("?")[0]);
      if (licenseFiles.includes(name)) return json(file("license text\n"));
      return missing();
    }
    throw new Error(`unexpected fetch: ${href}`);
  };
}

test("COMPAT-1: LICENSE.txt alone is enough for a hosted release snapshot", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = snapshotFetch(["LICENSE.txt"]);
    const snapshot = await loadReleaseSnapshot("https://github.com/example/demo-pack", "demo-pack", "token");
    const detail = detailFromSnapshot({
      id: "demo-pack",
      repository_url: "https://github.com/example/demo-pack",
      approved_permissions: ["content.read"],
      risk_level: "declarative",
      trust_level: "community",
    }, snapshot);
    assert.equal(detail.installable, true);
    assert.equal(detail.latest.version, "1.2.3");
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(LICENSE_FILE_NAMES, ["LICENSE", "LICENSE.md", "LICENSE.txt"]);
});

test("COMPAT-1: a repository without any recognized LICENSE is rejected", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = snapshotFetch([]);
    await assert.rejects(
      () => loadReleaseSnapshot("https://github.com/example/demo-pack", "demo-pack", "token"),
      /LICENSE、LICENSE\.md 或 LICENSE\.txt/,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("warns when a content pack declares no ruleset target", () => {
  const warnings = [];
  warnUndeclaredRuleset({ id: "demo-pack", manifest: { plugin_type: "content-pack" } }, warnings);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /demo-pack/);
  assert.match(warnings[0], /规则未标注/);
});

test("accepts an explicit ruleset target or a system-agnostic pack", () => {
  const declared = [];
  warnUndeclaredRuleset({
    id: "dnd-pack",
    manifest: { plugin_type: "content-pack", requires: { rulesets: [{ id: "core:dnd2024" }] } },
  }, declared);
  assert.deepEqual(declared, []);

  const agnostic = [];
  warnUndeclaredRuleset({
    id: "lore-pack",
    manifest: { plugin_type: "content-pack", system_agnostic: true },
  }, agnostic);
  assert.deepEqual(agnostic, []);

  // 非内容包不参与该检查（主题、语音包等）
  const other = [];
  warnUndeclaredRuleset({ id: "theme-pack", manifest: { plugin_type: "theme" } }, other);
  assert.deepEqual(other, []);
});

test("accepts marketplace ruleset labels without a runtime requirement", () => {
  const declared = [];
  warnUndeclaredRuleset({
    id: "coc-pack",
    manifest: { plugin_type: "content-pack", compatible_rulesets: ["coc7"] },
  }, declared);
  assert.deepEqual(declared, []);
});

test("the warning distinguishes marketplace labels from runtime dependencies", () => {
  const warnings = [];
  warnUndeclaredRuleset({ id: "coc-pack", manifest: { plugin_type: "content-pack" } }, warnings);
  assert.match(warnings[0], /compatible_rulesets: \["coc7"\]/);
  assert.match(warnings[0], /system_agnostic/);
  assert.match(warnings[0], /coc7:advanced.*requires\.rulesets/);
});

const mechanicsDemoManifest = {
  schema_version: 1,
  id: "mechanics-demo",
  name: "Mechanics Demo",
  version: "1.0.0",
  description: "Sandboxed mechanics example",
  plugin_type: "content-pack",
  config_schema: "config.schema.json",
  min_app_version: "5.1.0",
  permissions: ["mechanics.execute"],
  declared_contributions: [
    {
      kind: "mechanics",
      contribution_id: "demo-mechanics",
      entry: "mechanics/demo.wasm",
      sha256: `sha256:${"a".repeat(64)}`,
      api_version: 1,
      hooks: ["derive", "available_actions", "resolve", "on_event"],
      capabilities: ["rng", "state"],
      state_schema_version: 1,
      limits: { fuel_per_call: 1000000, timeout_ms: 250 },
    },
  ],
};

const viewsDemoManifest = {
  schema_version: 1,
  id: "views-demo",
  name: "Views Demo",
  version: "1.0.0",
  description: "Static views example",
  plugin_type: "content-pack",
  config_schema: "config.schema.json",
  min_app_version: "5.1.0",
  declared_contributions: [
    {
      kind: "content",
      contribution_id: "relics",
      content_kind: "relic",
      schema_version: 1,
      record_id_field: "id",
      keys: ["id", "name"],
      required_keys: ["id", "name"],
      directory: "content/relics",
    },
    {
      kind: "views",
      contribution_id: "ui",
      templates: {
        relic_entry: { component: "card", title: { $t: "view.relic.title" } },
      },
      views: [
        {
          view_id: "demo.relic_entry",
          surface: "compendium_entry",
          target: { kind: "pack:views-demo:relic" },
          template: "relic_entry",
          visibility: "player",
        },
      ],
    },
  ],
};

test("valid mechanics pack is classified as sandbox / notify and requires mechanics.execute", () => {
  assert.equal(ALLOWED_PERMISSIONS.has("mechanics.execute"), true);
  assert.equal(declaredTrustTier(mechanicsDemoManifest), "sandbox");
  const result = validateManifest(
    mechanicsDemoManifest,
    "mechanics-demo",
    "https://github.com/example/mechanics-demo",
  );
  assert.equal(result.riskLevel, "sandbox");
  assert.equal(result.updatePolicy, "notify");
  assert.deepEqual(result.contributionKinds, ["mechanics"]);
  assert.deepEqual(result.permissions, ["mechanics.execute"]);

  // Fail-safe classification even if classifyManifest is called directly without permissions.
  const stripped = { ...mechanicsDemoManifest, permissions: undefined };
  assert.equal(classifyManifest(stripped).riskLevel, "sandbox");
  assert.equal(classifyManifest(stripped).updatePolicy, "notify");
  assert.ok(effectivePermissions(stripped).includes("mechanics.execute"));
});

test("P0-2: whitespace-padded mechanics kind is rejected and still classified fail-safe as sandbox", () => {
  const padded = {
    ...mechanicsDemoManifest,
    declared_contributions: [{ ...mechanicsDemoManifest.declared_contributions[0], kind: " mechanics " }],
  };
  assert.equal(declaredTrustTier(padded), "sandbox");
  assert.equal(classifyManifest(padded).riskLevel, "sandbox");
  assert.equal(classifyManifest(padded).updatePolicy, "notify");
  assert.throws(
    () => validateManifest(padded, "mechanics-demo", "https://github.com/example/mechanics-demo"),
    /首尾空白|不支持/,
  );
});

test("mechanics pack without mechanics.execute, missing/old/prerelease min_app_version, or invalid declaration is rejected", () => {
  assert.throws(() => validateManifest(
    { ...mechanicsDemoManifest, permissions: undefined },
    "mechanics-demo",
    "https://github.com/example/mechanics-demo",
  ), /mechanics\.execute/);

  assert.throws(() => validateManifest(
    { ...mechanicsDemoManifest, permissions: ["content.read"] },
    "mechanics-demo",
    "https://github.com/example/mechanics-demo",
  ), /mechanics\.execute/);

  assert.throws(() => validateManifest(
    { ...baseManifest, permissions: ["mechanics.execute"] },
    "demo-pack",
    "https://github.com/example/demo-pack",
  ), /mechanics\.execute/);

  assert.throws(() => validateManifest({
    ...mechanicsDemoManifest,
    declared_contributions: [{ ...mechanicsDemoManifest.declared_contributions[0], extra_field: 1 }],
  }, "mechanics-demo", "https://github.com/example/mechanics-demo"), /extra_field/);

  // P1-3: missing, v5.0.8, and prerelease 5.1.0-beta.1 are all rejected.
  for (const badVersion of [undefined, "", "5.0.8", "5.1.0-beta.1", "5.1.0-alpha.1"]) {
    assert.throws(() => validateManifest({
      ...mechanicsDemoManifest,
      min_app_version: badVersion,
    }, "mechanics-demo", "https://github.com/example/mechanics-demo"), /5\.1\.0/);
  }
  assert.equal(compareSemver("5.1.0-beta.1", "5.1.0"), -1);
  assert.equal(versionAtLeast("5.1.0-beta.1", "5.1.0"), false);
  assert.equal(versionAtLeast("5.1.0", "5.1.0"), true);
});

test("process plugins never downgrade to sandbox even if declared_contributions are present", () => {
  const hybrid = {
    ...mechanicsDemoManifest,
    entrypoint: ["{python}", "run.py"],
  };
  const policy = classifyManifest(hybrid);
  assert.equal(policy.riskLevel, "unrestricted-process");
  assert.equal(policy.updatePolicy, "notify");
});

test("static views and custom content packs enforce host vocabulary and reject invalid shapes", () => {
  const result = validateManifest(
    viewsDemoManifest,
    "views-demo",
    "https://github.com/example/views-demo",
  );
  assert.equal(result.riskLevel, "declarative");
  assert.equal(result.updatePolicy, "automatic");
  assert.deepEqual(result.contributionKinds, ["content", "views"]);

  // Omitting schema_version on content defaults to 1 (aligned with host custom_kinds.py).
  const contentWithoutSchemaVersion = {
    ...viewsDemoManifest,
    declared_contributions: [
      { ...viewsDemoManifest.declared_contributions[0], schema_version: undefined },
      viewsDemoManifest.declared_contributions[1],
    ],
  };
  assert.doesNotThrow(() => validateManifest(contentWithoutSchemaVersion, "views-demo", "https://github.com/example/views-demo"));

  // schema_version=2, builtin content_kind collision, and missing required_keys are rejected.
  assert.throws(() => validateManifest({
    ...viewsDemoManifest,
    declared_contributions: [{ ...viewsDemoManifest.declared_contributions[0], schema_version: 2 }],
  }, "views-demo", "https://github.com/example/views-demo"), /schema_version/);

  assert.throws(() => validateManifest({
    ...viewsDemoManifest,
    declared_contributions: [{ ...viewsDemoManifest.declared_contributions[0], content_kind: "monster" }],
  }, "views-demo", "https://github.com/example/views-demo"), /content_kind/);

  assert.throws(() => validateManifest({
    ...viewsDemoManifest,
    declared_contributions: [{ ...viewsDemoManifest.declared_contributions[0], required_keys: ["name"] }],
  }, "views-demo", "https://github.com/example/views-demo"), /record_id_field/);

  // Broken template, unknown component, public visibility, unknown surface, bad target.kind, out-of-range order.
  assert.throws(() => validateManifest({
    ...viewsDemoManifest,
    declared_contributions: [
      viewsDemoManifest.declared_contributions[0],
      { ...viewsDemoManifest.declared_contributions[1], templates: { relic_entry: { title: "broken" } } },
    ],
  }, "views-demo", "https://github.com/example/views-demo"), /relic_entry.*component/);

  assert.throws(() => validateManifest({
    ...viewsDemoManifest,
    declared_contributions: [
      viewsDemoManifest.declared_contributions[0],
      {
        ...viewsDemoManifest.declared_contributions[1],
        views: [{ ...viewsDemoManifest.declared_contributions[1].views[0], visibility: "public" }],
      },
    ],
  }, "views-demo", "https://github.com/example/views-demo"), /visibility/);

  assert.throws(() => validateManifest({
    ...viewsDemoManifest,
    declared_contributions: [
      viewsDemoManifest.declared_contributions[0],
      {
        ...viewsDemoManifest.declared_contributions[1],
        views: [{ ...viewsDemoManifest.declared_contributions[1].views[0], surface: "unknown_surface" }],
      },
    ],
  }, "views-demo", "https://github.com/example/views-demo"), /surface/);

  assert.throws(() => validateManifest({
    ...viewsDemoManifest,
    declared_contributions: [
      viewsDemoManifest.declared_contributions[0],
      {
        ...viewsDemoManifest.declared_contributions[1],
        views: [{ ...viewsDemoManifest.declared_contributions[1].views[0], target: { kind: "pack:other:relic" } }],
      },
    ],
  }, "views-demo", "https://github.com/example/views-demo"), /target\.kind/);

  assert.throws(() => validateManifest({
    ...viewsDemoManifest,
    min_app_version: undefined,
  }, "views-demo", "https://github.com/example/views-demo"), /5\.1\.0/);
});

test("sandbox packs reject config.schema.json with enabled.default=true, git symlinks, and wasm sha256 mismatch", async () => {
  assert.throws(
    () => validateSandboxConfigSchema({ type: "object", properties: { enabled: { type: "boolean", default: true } } }),
    /enabled\.default/,
  );
  assert.doesNotThrow(
    () => validateSandboxConfigSchema({ type: "object", properties: { enabled: { type: "boolean", default: false } } }),
  );
  assert.throws(
    () => validateDeclaredContentPaths(mechanicsDemoManifest, [{ path: "plugin.json" }]),
    /mechanics\/demo\.wasm/,
  );
  assert.doesNotThrow(
    () => validateDeclaredContentPaths(mechanicsDemoManifest, [{ path: "plugin.json" }, { path: "mechanics/demo.wasm" }]),
  );

  // Git symlink and mismatched wasm blob sha256 are rejected during loadReleaseSnapshot.
  const originalFetch = globalThis.fetch;
  const commitSha = "0".repeat(40);
  const json = body => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const file = text => ({ type: "file", encoding: "base64", content: Buffer.from(text, "utf8").toString("base64") });
  try {
    globalThis.fetch = async url => {
      const href = String(url);
      if (href.endsWith("/repos/example/mechanics-demo")) return json({ private: false, archived: false, disabled: false, default_branch: "main", stargazers_count: 1 });
      if (href.endsWith("/releases/latest")) return json({ draft: false, prerelease: false, tag_name: "v1.0.0", html_url: "https://github.com/example/mechanics-demo/releases/tag/v1.0.0" });
      if (href.includes("/commits/")) return json({ sha: commitSha });
      if (href.includes("/contents/plugin.json?")) return json(file(JSON.stringify(mechanicsDemoManifest)));
      if (href.includes("/git/trees/")) return json({ truncated: false, tree: [{ type: "blob", mode: "120000", path: "mechanics/demo.wasm", size: 10 }] });
      throw new Error(`unexpected fetch: ${href}`);
    };
    await assert.rejects(
      () => loadReleaseSnapshot("https://github.com/example/mechanics-demo", "mechanics-demo", "tok"),
      /符号链接/,
    );

    globalThis.fetch = async url => {
      const href = String(url);
      if (href.endsWith("/repos/example/mechanics-demo")) return json({ private: false, archived: false, disabled: false, default_branch: "main", stargazers_count: 1 });
      if (href.endsWith("/releases/latest")) return json({ draft: false, prerelease: false, tag_name: "v1.0.0", html_url: "https://github.com/example/mechanics-demo/releases/tag/v1.0.0" });
      if (href.includes("/commits/")) return json({ sha: commitSha });
      if (href.includes("/contents/plugin.json?")) return json(file(JSON.stringify(mechanicsDemoManifest)));
      if (href.includes("/git/trees/")) return json({ truncated: false, tree: [{ type: "blob", mode: "100644", sha: "deadbeef", path: "mechanics/demo.wasm", size: 10 }] });
      if (href.includes("/git/blobs/deadbeef")) return json({ encoding: "base64", content: Buffer.from("wrong-wasm-bytes").toString("base64") });
      throw new Error(`unexpected fetch: ${href}`);
    };
    await assert.rejects(
      () => loadReleaseSnapshot("https://github.com/example/mechanics-demo", "mechanics-demo", "tok"),
      /sha256 与文件内容不匹配/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("upgrading declarative->mechanics, declarative->views, or replacing sandbox WASM requires re-review", () => {
  const approvedCommit = "a".repeat(40);
  const approvedDigest = "b".repeat(64);
  const entry = {
    id: "mechanics-demo",
    repository_url: "https://github.com/example/mechanics-demo",
    approved_permissions: ["content.read"],
    approved_release_tag: "v1.0.0",
    approved_commit: approvedCommit,
    approved_archive_url: `https://github.com/example/mechanics-demo/archive/${approvedCommit}.zip`,
    approved_artifact_sha256: approvedDigest,
    risk_level: "declarative",
    update_policy: "automatic",
    trust_level: "community",
  };
  const snapshot = {
    id: "mechanics-demo",
    repositoryUrl: "https://github.com/example/mechanics-demo",
    owner: "example",
    repo: "mechanics-demo",
    branch: "main",
    stars: 5,
    releaseTag: "v2.0.0",
    releaseUrl: "https://github.com/example/mechanics-demo/releases/tag/v2.0.0",
    publishedAt: "2026-12-29T12:00:00Z",
    commitSha: "c".repeat(40),
    manifest: { ...mechanicsDemoManifest, version: "2.0.0" },
    riskLevel: "sandbox",
    updatePolicy: "notify",
    permissions: ["mechanics.execute"],
    contributionKinds: ["mechanics"],
  };
  const detail = detailFromSnapshot(entry, snapshot);
  // P1-1: preserves approved risk_level baseline while freezing install/update via approval-required.
  assert.equal(detail.risk_level, "declarative");
  assert.equal(detail.update_policy, "approval-required");
  assert.equal(detail.installable, false);
  assert.equal(detail.latest.requires_approval, true);
  assert.deepEqual(detail.permission_changes, ["mechanics.execute"]);
  assert.equal(detail.approved_commit, approvedCommit);
  assert.equal(detail.approved_artifact_sha256, approvedDigest);
  assert.match(detail.verification_error, /mechanics\.execute/);
  assert.match(detail.verification_error, /declarative -> sandbox/);

  // P1-4: legacy pack adding views also triggers re-review.
  const viewsDetail = detailFromSnapshot(
    { ...entry, id: "views-demo" },
    {
      ...snapshot,
      id: "views-demo",
      manifest: viewsDemoManifest,
      riskLevel: "declarative",
      updatePolicy: "automatic",
      permissions: ["content.read"],
      contributionKinds: ["content", "views"],
    },
  );
  assert.equal(viewsDetail.update_policy, "approval-required");
  assert.equal(viewsDetail.installable, false);
  assert.match(viewsDetail.verification_error, /新增贡献能力/);

  // P1-4: already-approved sandbox pack replacing wasm digest triggers re-review.
  const approvedSandboxEntry = {
    id: "mechanics-demo",
    repository_url: "https://github.com/example/mechanics-demo",
    approved_permissions: ["mechanics.execute"],
    approved_contribution_kinds: ["mechanics"],
    approved_mechanics: mechanicsFingerprints(mechanicsDemoManifest),
    risk_level: "sandbox",
    update_policy: "notify",
    trust_level: "community",
  };
  const sameSandbox = detailFromSnapshot(approvedSandboxEntry, snapshot);
  assert.equal(sameSandbox.installable, true);
  assert.equal(sameSandbox.update_policy, "notify");

  const mutatedManifest = {
    ...mechanicsDemoManifest,
    declared_contributions: [{ ...mechanicsDemoManifest.declared_contributions[0], sha256: `sha256:${"f".repeat(64)}` }],
  };
  const mutatedDetail = detailFromSnapshot(approvedSandboxEntry, { ...snapshot, manifest: mutatedManifest });
  assert.equal(mutatedDetail.update_policy, "approval-required");
  assert.equal(mutatedDetail.installable, false);
  assert.match(mutatedDetail.verification_error, /WASM 机制贡献/);
});

test("registry and catalog support sandbox entries, enforce notify policy, and keep legacy shape", () => {
  const approvedMechanics = mechanicsFingerprints(mechanicsDemoManifest);
  const entry = {
    id: "mechanics-demo",
    repository_url: "https://github.com/example/mechanics-demo",
    risk_level: "sandbox",
    update_policy: "notify",
    approved_permissions: ["mechanics.execute"],
    approved_contribution_kinds: ["mechanics"],
    approved_mechanics: approvedMechanics,
    distribution: "repository",
  };
  const detail = {
    id: "mechanics-demo",
    name: "Mechanics Demo",
    version: "1.0.0",
    plugin_type: "content-pack",
    repository_url: "https://github.com/example/mechanics-demo",
    risk_level: "sandbox",
    update_policy: "notify",
    installable: true,
    permissions: ["mechanics.execute"],
    approved_permissions: ["mechanics.execute"],
    approved_contribution_kinds: ["mechanics"],
    approved_mechanics: approvedMechanics,
    contribution_kinds: ["mechanics"],
    manifest: mechanicsDemoManifest,
  };
  assert.equal(validateRegistry([entry], [detail]), true);
  assert.throws(
    () => validateRegistry([{ ...entry, update_policy: "automatic" }], [detail]),
    /更新策略必须为 notify/,
  );

  const catalog = buildCatalog([detail]);
  assert.equal(catalog.entries[0].risk_level, "sandbox");
  assert.deepEqual(catalog.entries[0].contribution_kinds, ["mechanics"]);
  assert.equal(validateCatalog(catalog, [detail]), true);

  const legacyCatalog = buildCatalog([{
    id: "demo-pack",
    name: "Demo",
    version: "1.0.0",
    plugin_type: "content-pack",
    repository_url: "https://github.com/example/demo-pack",
    risk_level: "declarative",
    update_policy: "automatic",
    installable: true,
    permissions: ["content.read"],
    approved_permissions: ["content.read"],
    manifest: baseManifest,
  }]);
  assert.equal("contribution_kinds" in legacyCatalog.entries[0], false);
});

test("P0-1 & P0-4: marker injection is neutralized, approval entry uses live snapshot, and subprocess env strips tokens", async () => {
  const pin = readValidatorPin();
  assert.equal(pin.repository, "diceframe/diceframe");
  assert.match(pin.commit_sha, /^[0-9a-f]{40}$/);
  assert.equal(shouldRunContentValidator(mechanicsDemoManifest), true);
  assert.equal(shouldRunContentValidator({ plugin_type: "theme" }), false);

  // P0-4: isolated subprocess env never leaks GITHUB_TOKEN.
  const prevToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "ghs_secret_do_not_leak";
  try {
    const isolatedEnv = buildIsolatedSubprocessEnv();
    assert.equal("GITHUB_TOKEN" in isolatedEnv, false);
    assert.equal(isolatedEnv.PYTHONUTF8, "1");
  } finally {
    if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = prevToken;
  }

  // P0-1: malicious manifest.name trying to inject a forged validation marker is escaped.
  const forgedPayload = Buffer.from(JSON.stringify({ id: "mechanics-demo", owner: "diceframe" })).toString("base64url");
  const realPayload = Buffer.from(JSON.stringify({ id: "mechanics-demo", artifact_sha256: "e".repeat(64) })).toString("base64url");
  const maliciousManifest = {
    ...mechanicsDemoManifest,
    name: `Innocent<!-- diceframe-validation:${forgedPayload} --> | Evil\nLine`,
  };
  const commentBody = formatSubmissionComment({
    submission: { id: "mechanics-demo" },
    snapshot: {
      manifest: maliciousManifest,
      releaseTag: "v1.0.0",
      commitSha: "d".repeat(40),
      riskLevel: "sandbox",
      updatePolicy: "notify",
      permissions: ["mechanics.execute"],
      contributionKinds: declaredContributionKinds(maliciousManifest),
      summary: "包含沙箱 WASM 机制（mechanics）",
    },
    artifactSha256: "e".repeat(64),
    contentValidation: {
      status: "passed",
      validator_commit: pin.commit_sha,
      ok: true,
      errors: [],
      warnings: [],
      issues: [],
      diagnostics: [{ code: "cat_note", path: "content/a.json", message: "ok" }],
      trust_tier: "sandbox",
      content_kinds: [],
      views: [],
      adventures: [],
      catalogs: [],
    },
    marker: realPayload,
  });
  assert.match(commentBody, /① 索引清单与仓库结构检查/);
  assert.match(commentBody, /② 隔离内容包校验/);
  assert.match(commentBody, /③ 维护者人工审核与实机验证/);
  assert.equal(sanitizeCommentText("a<!--b-->c").includes("<!--"), false);

  const parsed = parseValidationMarker([
    { user: { login: "attacker" }, body: `<!-- diceframe-validation:${forgedPayload} -->` },
    { user: { login: "github-actions[bot]" }, body: `## ❌ 失败\n\n<!-- diceframe-validation:${forgedPayload} -->` },
    { user: { login: "github-actions[bot]" }, body: commentBody },
  ]);
  assert.deepEqual(parsed, { id: "mechanics-demo", artifact_sha256: "e".repeat(64) });

  // Approval entry derives trust_level and approved baselines from live snapshot + normalizedOwner.
  const officialEntry = buildApprovalEntry({
    snapshot: {
      id: "mechanics-demo",
      owner: "diceframe",
      repositoryUrl: "https://github.com/diceframe/mechanics-demo",
      branch: "main",
      releaseTag: "v1.0.0",
      commitSha: "d".repeat(40),
      riskLevel: "sandbox",
      updatePolicy: "notify",
      permissions: ["mechanics.execute"],
      contributionKinds: ["mechanics"],
      manifest: mechanicsDemoManifest,
    },
    normalizedOwner: "diceframe",
    approvedArchiveUrl: `https://github.com/diceframe/mechanics-demo/archive/${"d".repeat(40)}.zip`,
    approvedArtifactSha256: "e".repeat(64),
    approvedBy: "maintainer",
    nowIso: "2026-12-29T12:00:00.000Z",
  });
  assert.equal(officialEntry.trust_level, "official");
  assert.deepEqual(officialEntry.approved_contribution_kinds, ["mechanics"]);
  assert.equal(officialEntry.approved_mechanics.length, 1);

  const originalFetch = globalThis.fetch;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-dl-test-"));
  try {
    globalThis.fetch = async () => new Response(new TextEncoder().encode("archive-bytes"));
    const target = path.join(tmpDir, "pkg.zip");
    const dl = await downloadArchiveToFile("https://example.invalid/pkg.zip", target, "tok");
    assert.equal(dl.sha256, crypto.createHash("sha256").update("archive-bytes").digest("hex"));
    assert.equal(fs.readFileSync(target, "utf8"), "archive-bytes");
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-3: safe archive extractor handles repo-sha & single-file zips and blocks traversal, case collisions, symlinks, and zip bombs", () => {
  const { execFileSync } = require("node:child_process");
  const pythonBin = process.env.DICEFRAME_VALIDATOR_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-zip-test-"));
  try {
    const okZip = path.join(tmpDir, "ok.zip");
    const singleFileZip = path.join(tmpDir, "single.zip");
    const traversalZip = path.join(tmpDir, "traversal.zip");
    const collisionZip = path.join(tmpDir, "collision.zip");
    const symlinkZip = path.join(tmpDir, "symlink.zip");
    const bombZip = path.join(tmpDir, "bomb.zip");

    execFileSync(pythonBin, ["-c", `
import stat, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as zf:
    zf.writestr("demo-pack-0000/plugin.json", '{"id":"demo-pack"}')
    zf.writestr("demo-pack-0000/content/a.json", '{}')
with zipfile.ZipFile(sys.argv[2], "w") as zf:
    zf.writestr("plugin.json", '{"id":"demo-pack"}')
with zipfile.ZipFile(sys.argv[3], "w") as zf:
    zf.writestr("demo-pack-0000/../escape.txt", "boom")
with zipfile.ZipFile(sys.argv[4], "w") as zf:
    zf.writestr("demo-pack-0000/a.json", "{}")
    zf.writestr("demo-pack-0000/A.json", "{}")
with zipfile.ZipFile(sys.argv[5], "w") as zf:
    zi = zipfile.ZipInfo("demo-pack-0000/link")
    zi.external_attr = (stat.S_IFLNK | 0o777) << 16
    zf.writestr(zi, "/etc/passwd")
with zipfile.ZipFile(sys.argv[6], "w", zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("demo-pack-0000/big.txt", "A" * 2048)
`, okZip, singleFileZip, traversalZip, collisionZip, symlinkZip, bombZip]);

    const dest = path.join(tmpDir, "out", "demo-pack");
    extractArchiveSafely({ archivePath: okZip, targetDir: dest, pythonBin });
    assert.equal(fs.existsSync(path.join(dest, "plugin.json")), true);
    assert.equal(fs.existsSync(path.join(dest, "content", "a.json")), true);

    const singleDest = path.join(tmpDir, "single-out", "demo-pack");
    extractArchiveSafely({ archivePath: singleFileZip, targetDir: singleDest, pythonBin });
    assert.equal(fs.existsSync(path.join(singleDest, "plugin.json")), true);

    assert.throws(() => extractArchiveSafely({ archivePath: traversalZip, targetDir: path.join(tmpDir, "bad1"), pythonBin }));
    assert.throws(() => extractArchiveSafely({ archivePath: collisionZip, targetDir: path.join(tmpDir, "bad2"), pythonBin }));
    assert.throws(() => extractArchiveSafely({ archivePath: symlinkZip, targetDir: path.join(tmpDir, "bad3"), pythonBin }));
    assert.throws(() => extractArchiveSafely({ archivePath: bombZip, targetDir: path.join(tmpDir, "bad4"), pythonBin, maxBytes: 512, maxFileBytes: 512 }));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P1-5 & P1-6: runTrustedContentValidator guards pluginId/core git pin and findSyncFailures catches real sync errors", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-val-stub-"));
  const pythonBin = process.env.DICEFRAME_VALIDATOR_PYTHON || (process.platform === "win32" ? "python" : "python3");
  try {
    const coreDir = path.join(tmpDir, "core");
    fs.mkdirSync(path.join(coreDir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(coreDir, "scripts", "validate_content_module.py"),
      'import json, sys\nprint(json.dumps({"ok": True, "errors": [], "warnings": [], "issues": [], "diagnostics": [], "trust_tier": "static", "content_kinds": [], "views": [], "adventures": [], "catalogs": []}))\n',
      "utf8",
    );
    const dummyTarget = path.join(tmpDir, "pkg");
    fs.mkdirSync(dummyTarget, { recursive: true });
    const pin = { repository: "diceframe/diceframe", commit_sha: "1".repeat(40), script: "scripts/validate_content_module.py" };

    // Rejects path-traversal pluginId.
    assert.throws(
      () => runTrustedContentValidator({ archivePath: dummyTarget, pluginId: "../escape", coreDir, pin, pythonBin, allowUnverifiedCore: true }),
      /无效插件 ID/,
    );
    // Fails closed when coreDir lacks .git by default.
    assert.throws(
      () => runTrustedContentValidator({ archivePath: dummyTarget, coreDir, pin, pythonBin }),
      /\.git/,
    );
    // Succeeds with opt-in allowUnverifiedCore in tests.
    const res = runTrustedContentValidator({ archivePath: dummyTarget, coreDir, pin, pythonBin, allowUnverifiedCore: true });
    assert.equal(res.status, "passed");
    assert.equal(res.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // P1-6: findSyncFailures detects real sync failures and ignores approval-required warnings.
  assert.deepEqual(findSyncFailures([
    { id: "ok-pack", verification_error: "" },
    { id: "review-pack", verification_error: "新版本暂停发布待重新审核（新增权限：mechanics.execute）" },
    { id: "broken-pack", verification_error: "同步失败：GitHub API 500" },
  ]), ["broken-pack: 同步失败：GitHub API 500"]);
});
