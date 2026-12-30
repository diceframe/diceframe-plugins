"use strict";

const childProcess = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 256 * 1024;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;

class TemporaryCoverError extends Error {}
const SHA40 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const isCommit = value => typeof value === "string" && SHA40.test(value);
const isDigest = value => typeof value === "string" && SHA256.test(value);
const FORMATS = new Map([[".png", "PNG"], [".webp", "WEBP"], [".jpg", "JPEG"], [".jpeg", "JPEG"]]);

function regularBlob(tree, filename, maxBytes) {
  return tree.find(blob => blob.path === filename && blob.type === "blob"
    && (blob.mode === "100644" || blob.mode === "100755")
    && isCommit(blob.sha) && Number.isSafeInteger(blob.size)
    && blob.size > 0 && blob.size <= maxBytes);
}

function coverBlob(manifest, tree) {
  if (manifest?.plugin_type !== "content-pack" || typeof manifest.cover !== "string"
      || !manifest.cover.trim() || manifest.cover.length > 240) return null;
  const relative = manifest.cover.trim().replace(/\\/g, "/");
  const parts = relative.split("/");
  if (parts[0] !== "assets" || parts.length < 2
      || parts.some(part => ["", ".", ".."].includes(part) || /[:\x00-\x1F]/.test(part))) return null;
  const format = FORMATS.get(path.posix.extname(relative).toLowerCase());
  if (!format) return null;
  const blob = regularBlob(tree, relative, MAX_SOURCE_BYTES);
  return blob ? { sha: blob.sha, size: blob.size, format } : null;
}

async function readBlob(githubApi, owner, repo, blob, token) {
  const maxBytes = Math.ceil(blob.size / 3) * 4 * 2 + 4096;
  const result = await githubApi("/repos/" + owner + "/" + repo + "/git/blobs/" + blob.sha, {
    token, maxBytes, redirect: "error",
  });
  if (result?.encoding !== "base64" || typeof result.content !== "string" || result.size !== blob.size || result.sha !== blob.sha) {
    throw new Error("Invalid GitHub blob response");
  }
  const bytes = Buffer.from(result.content, "base64");
  const sha = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
  if (bytes.length !== blob.size || sha !== blob.sha) throw new Error("GitHub blob does not match the reviewed file");
  return bytes;
}

function coverCommit(detail) {
  if (detail?.plugin_type !== "content-pack" || detail.installable !== true
      || detail.latest?.requires_approval || (detail.listing_status || "approved") !== "approved") return "";
  if (detail.approved_commit && !isDigest(detail.approved_artifact_sha256)) return "";
  const commit = detail.approved_commit || detail.commit_sha;
  return isCommit(commit) ? commit : "";
}

async function loadPinnedCoverBlob(githubApi, snapshot, commit, token) {
  const prefix = "/repos/" + snapshot.owner + "/" + snapshot.repo;
  const options = { token, maxBytes: 2 * 1024 * 1024, redirect: "error" };
  const tree = await githubApi(prefix + "/git/trees/" + commit + "?recursive=1", options);
  if (tree?.truncated || !Array.isArray(tree?.tree)) return null;
  const source = regularBlob(tree.tree, "plugin.json", 256 * 1024);
  if (!source) return null;
  const manifest = JSON.parse((await readBlob(githubApi, snapshot.owner, snapshot.repo, source, token)).toString("utf8"));
  return manifest?.id === snapshot.id ? coverBlob(manifest, tree.tree) : null;
}

function renderCover(format, input) {
  const python = process.platform === "win32" ? "python" : "python3";
  const env = {};
  for (const key of ["PATH", "PATHEXT", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  try {
    return childProcess.execFileSync(python, ["-I", "-B", path.join(__dirname, "render-cover.py"), format], {
      cwd: os.tmpdir(), env, input, timeout: 15_000, maxBuffer: MAX_THUMBNAIL_BYTES,
    });
  } catch (error) {
    throw new TemporaryCoverError("Cover decoder unavailable", { cause: error });
  }
}

function readCoverFile(filename) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.size > MAX_THUMBNAIL_BYTES || stat.size === 0) return null;
  return fs.readFileSync(filename);
}

function readPreviousCoverIndex(root) {
  try {
    const dir = path.join(root, "covers");
    if (!fs.lstatSync(dir).isDirectory()) return null;
    const source = path.join(dir, "index.json");
    const stat = fs.lstatSync(source);
    if (!stat.isFile() || stat.size > MAX_INDEX_BYTES) return null;
    const index = JSON.parse(fs.readFileSync(source, "utf8"));
    if (index?.schema_version === 1 && index.covers && typeof index.covers === "object" && !Array.isArray(index.covers)) {
      return index.covers;
    }
  } catch {
    // An absent or damaged prior index must not block publication.
  }
  return null;
}

function reusableCoverDigest(root, previousCovers, detail) {
  if (!detail.approved_commit || detail.approved_commit !== coverCommit(detail)
      || !previousCovers || !Object.hasOwn(previousCovers, detail.id)) return "";
  const previous = previousCovers[detail.id];
  const digest = previous?.cover_sha256;
  if (previous?.commit_sha !== detail.approved_commit || !isDigest(digest)) return "";

  try {
    const jpeg = readCoverFile(path.join(root, "covers", digest + ".jpg"));
    if (jpeg?.length >= 5 && jpeg.readUInt16BE(0) === 0xffd8 && jpeg.readUInt16BE(jpeg.length - 2) === 0xffd9
        && createHash("sha256").update(jpeg).digest("hex") === digest) return digest;
  } catch {
    // An unreadable or missing file cannot be republished.
  }
  return "";
}

function writeCover(root, jpeg) {
  const digest = createHash("sha256").update(jpeg).digest("hex");
  const dir = path.join(root, "covers");
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Cover directory must be a regular directory");
  const target = path.join(dir, digest + ".jpg");
  try {
    if (readCoverFile(target)?.equals(jpeg)) return digest;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temp = path.join(dir, ".cover-" + randomUUID() + ".tmp");
  try {
    fs.writeFileSync(temp, jpeg, { flag: "wx" });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return digest;
}

async function publishReleaseCover(root, detail, snapshot, githubApi, token) {
  const commit = coverCommit(detail);
  if (!commit || !/^[A-Za-z0-9_-]+$/.test(snapshot.owner)
      || !/^[A-Za-z0-9_.-]+$/.test(snapshot.repo) || [".", ".."].includes(snapshot.repo)) return "";
  const source = commit === snapshot.commitSha
    ? snapshot.coverBlob
    : await loadPinnedCoverBlob(githubApi, snapshot, commit, token);
  if (!source) return "";
  const bytes = await readBlob(githubApi, snapshot.owner, snapshot.repo, source, token);
  const jpeg = renderCover(source.format, bytes);
  return jpeg.length ? writeCover(root, jpeg) : "";
}

function publishedCoverDigest(detail) {
  return coverCommit(detail) && isDigest(detail.cover_sha256) ? detail.cover_sha256 : "";
}

function buildCoverIndex(details) {
  const covers = Object.fromEntries(details
    .filter(item => publishedCoverDigest(item))
    .map(item => [item.id, { cover_sha256: item.cover_sha256, commit_sha: coverCommit(item) }]));
  return { schema_version: 1, covers };
}

function validateCoverIndex(root, index, details) {
  if (JSON.stringify(index) !== JSON.stringify(buildCoverIndex(details))) {
    throw new Error("covers/index.json 与 plugin_details.json 不一致");
  }
  const dir = path.join(root, "covers");
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Cover directory must be a regular directory");
  for (const [id, { cover_sha256: digest }] of Object.entries(index.covers)) {
    const data = readCoverFile(path.join(dir, digest + ".jpg"));
    if (!data || createHash("sha256").update(data).digest("hex") !== digest) {
      throw new Error(id + " 的封面缩略图缺失或摘要不一致");
    }
  }
}

module.exports = {
  buildCoverIndex, coverBlob, publishReleaseCover, publishedCoverDigest, readPreviousCoverIndex,
  reusableCoverDigest, TemporaryCoverError, validateCoverIndex,
};
