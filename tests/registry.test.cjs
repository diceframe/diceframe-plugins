"use strict";

const crypto = require("node:crypto");
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  LICENSE_FILE_NAMES,
  addedPermissions,
  classifyManifest,
  detailFromSnapshot,
  downloadFileSha256,
  effectivePermissions,
  loadReleaseSnapshot,
  normalizeRepositoryUrl,
  parseSubmission,
  rulesetTargets,
  validateRegistry,
  validateManifest,
  warnUndeclaredRuleset,
} = require("../scripts/registry.cjs");
const { buildCatalog, validateCatalog } = require("../scripts/catalog.cjs");
const { setListingStatus } = require("../scripts/set-listing-status.cjs");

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

test("the warning points at compatible_rulesets for systems without a runtime", () => {
  const warnings = [];
  warnUndeclaredRuleset({ id: "coc-pack", manifest: { plugin_type: "content-pack" } }, warnings);
  assert.match(warnings[0], /compatible_rulesets/);
  assert.match(warnings[0], /system_agnostic/);
});
