"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { buildCatalog, validateCatalog } = require("../scripts/catalog.cjs");
const { buildCoverIndex, validateCoverIndex } = require("../scripts/cover-artifacts.cjs");
const { setListingStatus } = require("../scripts/set-listing-status.cjs");
const { generateDetails } = require("../scripts/registry.cjs");

const python = process.platform === "win32" ? "python" : "python3";
const approved = "a".repeat(40);
const latest = "b".repeat(40);
const cover = "assets/preview.png";
const repository = "https://github.com/example/pack";
const entry = {
  id: "pack",
  repository_url: repository,
  approved_commit: approved,
  approved_artifact_sha256: "2".repeat(64),
  approved_permissions: ["content.read"],
  risk_level: "declarative",
  update_policy: "automatic",
};
const manifest = {
  schema_version: 1,
  id: "pack",
  name: "Pack",
  description: "Sample content",
  version: "1.2.0",
  plugin_type: "content-pack",
  permissions: ["content.read"],
  cover,
};

function png(width = 900, height = 640) {
  return execFileSync(python, ["-I", "-B", "-c", [
    "from PIL import Image, PngImagePlugin",
    "import sys",
    "meta = PngImagePlugin.PngInfo()",
    "meta.add_text('comment', 'strip me')",
    "Image.new('RGB', (%d, %d), (40,90,180)).save(sys.stdout.buffer, 'PNG', pnginfo=meta)"
      .replace("%d", width).replace("%d", height),
  ].join("\n")]);
}

function fixture(t, { data = png(), stubManifest = manifest, oldManifest = manifest, current = approved,
  coverMode = "100644", coverSize = data.length, active = entry, redirect = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "registry-covers-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifestBytes = Buffer.from(JSON.stringify(oldManifest));
  const blobSha = bytes => createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
  const sha = blobSha(data);
  const manifestSha = blobSha(manifestBytes);
  const gitFiles = [
    { type: "blob", mode: "100644", path: "plugin.json", size: manifestBytes.length, sha: manifestSha },
    { type: "blob", mode: coverMode, path: cover, size: coverSize, sha },
  ];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const file = value => json({ type: "file", encoding: "base64", content: Buffer.from(value).toString("base64") });
  const reports = [];
  const control = { manifest: stubManifest, status: 200 };
  t.mock.method(globalThis, "fetch", async (request, options) => {
    const url = new URL(request);
    assert.equal(url.origin, "https://api.github.com");
    const endpoint = url.pathname.replace("/repos/example/pack", "");
    reports.push({ endpoint, ref: url.searchParams.get("ref"), options });
    if (endpoint === "") return json({ private: false, archived: false, disabled: false, default_branch: "main" });
    if (endpoint === "/releases/latest") return json({ tag_name: "v1.2.0", draft: false, prerelease: false });
    if (endpoint === "/commits/v1.2.0") return json({ sha: current });
    if (endpoint === "/git/trees/" + approved || endpoint === "/git/trees/" + current) {
      return json({ truncated: false, tree: gitFiles });
    }
    if (endpoint === "/contents/plugin.json") {
      return file(JSON.stringify(url.searchParams.get("ref") === current ? control.manifest : oldManifest));
    }
    if (endpoint === "/contents/config.schema.json") return file("{}");
    if (endpoint === "/contents/README.md" || endpoint === "/contents/LICENSE") return file("documentation");
    if (endpoint.startsWith("/contents/")) return json({ message: "Not found" }, 404);
    if (endpoint === "/git/blobs/" + manifestSha) {
      return json({ sha: manifestSha, encoding: "base64", content: manifestBytes.toString("base64"), size: manifestBytes.length });
    }
    if (endpoint === "/git/blobs/" + sha) {
      if (control.status !== 200) return json({ message: "GitHub temporarily unavailable" }, control.status);
      if (redirect) return new Response("", { status: 302, headers: { Location: "https://example.org/untrusted" } });
      return json({ sha, encoding: "base64", content: data.toString("base64"), size: data.length });
    }
    assert.fail("Unexpected fixture request " + url);
  });
  return { root, reports, active, control };
}

test("the approved content cover is generated, bounded, and indexed using the finished JPEG hash", async t => {
  const { root, active, reports } = fixture(t, {
    current: latest,
    stubManifest: { ...manifest, cover: "https://example.org/unapproved.png" },
  });
  const { details, warnings } = await generateDetails([active], "fixture-token", { root });
  assert.match(details[0].cover_sha256, /^[0-9a-f]{64}$/);
  const { cover_sha256: digest } = details[0];
  const bytes = fs.readFileSync(path.join(root, "covers", digest + ".jpg"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), digest);
  assert.ok(bytes.length <= 256 * 1024);
  execFileSync(python, ["-I", "-B", "-c", [
    "from PIL import Image",
    "import io, sys",
    "with Image.open(io.BytesIO(sys.stdin.buffer.read())) as im:",
    "    assert im.format == 'JPEG' and im.width <= 640 and im.height <= 360",
    "    assert 'comment' not in im.info and 'exif' not in im.info and 'icc_profile' not in im.info",
    "    im.load()",
  ].join("\n")], { input: bytes });
  const catalog = buildCatalog(details);
  assert.equal(catalog.entries[0].cover_sha256, digest);
  assert.equal(validateCatalog(catalog, details), true);
  const index = buildCoverIndex(details);
  assert.deepEqual(index, { schema_version: 1, covers: { pack: { cover_sha256: digest, commit_sha: approved } } });
  assert.doesNotThrow(() => validateCoverIndex(root, index, details));
  assert.throws(() => validateCoverIndex(root, { schema_version: 1, covers: {} }, details), /不一致/);
  fs.writeFileSync(path.join(root, "covers", digest + ".jpg"), "not the indexed bytes");
  assert.throws(() => validateCoverIndex(root, index, details), /摘要不一致/);
  setListingStatus([Object.assign({}, active)], details, active.id, "paused", "paused", "2026-12-30T00:00:00Z");
  assert.equal(details[0].cover_sha256, undefined);
  assert.deepEqual(buildCoverIndex(details), { schema_version: 1, covers: {} });
  assert.ok(reports.some(r => r.endpoint === "/contents/plugin.json" && r.ref === latest));
  assert.equal(reports.filter(r => r.endpoint.startsWith("/git/blobs/")).length, 2);
  assert.ok(reports.some(r => r.endpoint === "/git/trees/" + approved));
  const blob = reports.find(r => r.endpoint.startsWith("/git/blobs/"));
  assert.equal(blob.options.headers.Authorization, "Bearer fixture-token");
  assert.equal(blob.options.redirect, "error");
  assert.equal(blob.options.signal instanceof AbortSignal, true);
  assert.ok(warnings.every(warning => !warning.includes("封面")));
});

test("traversal, a URL, non-image bytes, image dimensions, size, redirects and blocked listings leave no references", async t => {
  const cases = [
    { stubManifest: { ...manifest, cover: "assets/../preview.png" }, fetchCover: false },
    { stubManifest: { ...manifest, cover: "https://example.org/preview.png" }, fetchCover: false },
    { stubManifest: { ...manifest, cover: undefined }, fetchCover: false },
    { data: Buffer.from("<svg/>"), fetchCover: true },
    { data: png(8200, 2), fetchCover: true },
    { coverSize: 8 * 1024 * 1024 + 1, fetchCover: false },
    { redirect: true, fetchCover: true },
    { active: { ...entry, listing_status: "withdrawn", listing_status_reason: "withdrawn" }, fetchCover: false },
    { stubManifest: { ...manifest, permissions: ["content.read", "content.import"] }, fetchCover: false },
  ];
  for (let i = 0; i < cases.length; i++) {
    await t.test("case " + i, async t => {
      const { root, active, reports } = fixture(t, cases[i]);
      const { details } = await generateDetails([active], "fixture-token", { root });
      assert.equal(details[0].cover_sha256, undefined);
      assert.equal(buildCatalog(details).entries[0].cover_sha256, undefined);
      assert.equal(reports.some(r => r.endpoint.startsWith("/git/blobs/")), cases[i].fetchCover);
      assert.equal(fs.existsSync(path.join(root, "covers")), false);
      assert.equal(details[0].verification_error.startsWith("同步失败："), false);
    });
  }
});

test("keeps an intact cover for the same approved commit on temporary failure", async t => {
  const { root, active, control } = fixture(t);
  const first = await generateDetails([active], "fixture-token", { root });
  const digest = first.details[0].cover_sha256;
  const indexPath = path.join(root, "covers", "index.json");
  const jpegPath = path.join(root, "covers", digest + ".jpg");
  const originalIndex = buildCoverIndex(first.details);
  const originalBytes = fs.readFileSync(jpegPath);
  const keepIndex = index => fs.writeFileSync(indexPath, JSON.stringify(index));
  const refresh = async record => (await generateDetails([record || active], "fixture-token", { root })).details[0].cover_sha256;
  keepIndex(originalIndex);

  control.status = 503;
  assert.equal(await refresh(), digest);

  fs.writeFileSync(jpegPath, "corrupt cache");
  assert.equal(await refresh(), undefined);
  fs.writeFileSync(jpegPath, originalBytes);
  assert.equal(await refresh({ ...active, listing_status: "withdrawn" }), undefined);
  const otherCommit = buildCoverIndex([{ ...first.details[0], approved_commit: latest }]);
  keepIndex(otherCommit);
  assert.equal(await refresh(), undefined);
  keepIndex(originalIndex);

  control.status = 404;
  assert.equal(await refresh(), undefined);
  control.status = 200;
  control.manifest = { ...manifest, cover: undefined };
  assert.equal(await refresh(), undefined);
  control.manifest = manifest;

  t.mock.method(require("node:child_process"), "execFileSync", () => { throw new Error("Decoder unavailable"); });
  assert.equal(await refresh(), digest);
});
