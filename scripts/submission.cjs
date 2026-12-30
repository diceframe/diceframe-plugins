"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  downloadFileSha256,
  generateDetails,
  githubApi,
  loadReleaseSnapshot,
  normalizeRepositoryUrl,
  parseSubmission,
  readJson,
  validateRegistry,
  writeJson,
} = require("./registry.cjs");
const { buildCatalog, validateCatalog } = require("./catalog.cjs");
const { buildCoverIndex, validateCoverIndex } = require("./cover-artifacts.cjs");
const {
  buildApprovalEntry,
  downloadArchiveToFile,
  formatSubmissionComment,
  parseValidationMarker,
  readValidatorPin,
  runTrustedContentValidator,
  sanitizeCommentText,
  shouldRunContentValidator,
} = require("./content-validator.cjs");

const ROOT = path.resolve(__dirname, "..");
const EVENT = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
const REPOSITORY = process.env.GITHUB_REPOSITORY;
const [OWNER, REPO] = REPOSITORY.split("/");
const TOKEN = process.env.GITHUB_TOKEN || "";
const ISSUE = EVENT.issue;
const ISSUE_NUMBER = ISSUE.number;
const LABELS = {
  "plugin-submission": ["8250df", "Plugin submission"],
  "pending-validation": ["d4c5f9", "Waiting for automated validation"],
  "validated": ["0e8a16", "Automated validation passed"],
  "validation-failed": ["d73a4a", "Automated validation failed"],
  "approved": ["1d76db", "Approved and added to the registry"],
  "rejected": ["b60205", "Rejected by a maintainer"],
};

async function comment(body) {
  await githubApi(`/repos/${OWNER}/${REPO}/issues/${ISSUE_NUMBER}/comments`, { token: TOKEN, method: "POST", body: { body } });
}

async function ensureLabel(name) {
  const existing = await githubApi(`/repos/${OWNER}/${REPO}/labels/${encodeURIComponent(name)}`, { token: TOKEN, allow404: true });
  if (!existing) {
    const [color, description] = LABELS[name];
    await githubApi(`/repos/${OWNER}/${REPO}/labels`, { token: TOKEN, method: "POST", body: { name, color, description } });
  }
}

async function setStatusLabel(name) {
  for (const label of Object.keys(LABELS)) await ensureLabel(label);
  const liveIssue = await githubApi(`/repos/${OWNER}/${REPO}/issues/${ISSUE_NUMBER}`, { token: TOKEN });
  const current = new Set((liveIssue.labels || []).map(label => label.name));
  for (const label of ["pending-validation", "validated", "validation-failed", "approved", "rejected"]) {
    if (label !== name && current.has(label)) {
      await githubApi(`/repos/${OWNER}/${REPO}/issues/${ISSUE_NUMBER}/labels/${encodeURIComponent(label)}`, { token: TOKEN, method: "DELETE", allow404: true });
    }
  }
  await githubApi(`/repos/${OWNER}/${REPO}/issues/${ISSUE_NUMBER}/labels`, { token: TOKEN, method: "POST", body: { labels: ["plugin-submission", name] } });
}

async function permission(login) {
  const result = await githubApi(`/repos/${OWNER}/${REPO}/collaborators/${encodeURIComponent(login)}/permission`, { token: TOKEN, allow404: true });
  return result ? result.permission : "none";
}

async function requireMaintainer() {
  const login = EVENT.comment.user.login;
  if (!["admin", "maintain", "write"].includes(await permission(login))) throw new Error("只有仓库维护者可以执行此命令");
  return login;
}

async function validate() {
  if (!/^\[Plugin Submission\]/i.test(ISSUE.title)) return;
  if (EVENT.comment && !/^\/recheck\s*$/i.test(EVENT.comment.body.trim())) return;
  if (EVENT.comment) {
    const login = EVENT.comment.user.login;
    if (login !== ISSUE.user.login && !["admin", "maintain", "write"].includes(await permission(login))) {
      throw new Error("只有投稿者或维护者可以重新检查");
    }
  }
  await setStatusLabel("pending-validation");
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "diceframe-submission-"));
  try {
    const submission = parseSubmission(ISSUE.body);
    if (!submission.id || !submission.repositoryUrl) throw new Error("请使用添加插件模板并填写插件 ID 与仓库地址");
    const parsed = normalizeRepositoryUrl(submission.repositoryUrl);
    const entries = readJson(path.join(ROOT, "plugins.json"));
    if (entries.some(item => item.id === submission.id)) throw new Error(`插件 ID 已存在：${submission.id}`);
    if (entries.some(item => String(item.repository_url || "").toLowerCase() === parsed.url.toLowerCase())) throw new Error("该仓库已经收录");
    const snapshot = await loadReleaseSnapshot(parsed.url, submission.id, TOKEN);

    const archiveUrl = `https://github.com/${snapshot.owner}/${snapshot.repo}/archive/${snapshot.commitSha}.zip`;
    const archivePath = path.join(scratchDir, `${submission.id}-${snapshot.commitSha}.zip`);
    const downloaded = await downloadArchiveToFile(archiveUrl, archivePath, TOKEN);

    let contentValidation = { status: "skipped", validator_commit: "", artifact_sha256: downloaded.sha256 };
    if (shouldRunContentValidator(snapshot.manifest)) {
      const coreDir = String(process.env.DICEFRAME_VALIDATOR_CORE_DIR || "").trim();
      const pin = readValidatorPin(ROOT);
      if (coreDir) {
        contentValidation = runTrustedContentValidator({
          archivePath,
          pluginId: submission.id,
          coreDir,
          pin,
          artifactSha256: downloaded.sha256,
        });
      } else {
        contentValidation = {
          status: "unavailable",
          validator_commit: pin.commit_sha,
          artifact_sha256: downloaded.sha256,
          ok: false,
          errors: ["未配置受信任主仓校验器目录（DICEFRAME_VALIDATOR_CORE_DIR），无法完成内容包校验"],
          warnings: [],
          issues: [],
          diagnostics: [],
          contributions: [],
          trust_tier: "",
          content_kinds: [],
          views: [],
          adventures: [],
          catalogs: [],
        };
      }
    }

    if (contentValidation.status === "failed" || contentValidation.status === "unavailable") {
      await setStatusLabel("validation-failed");
      await comment(formatSubmissionComment({
        submission,
        snapshot,
        artifactSha256: downloaded.sha256,
        contentValidation,
      }));
      process.exitCode = 1;
      return;
    }

    const marker = Buffer.from(JSON.stringify({
      id: submission.id,
      repository_url: snapshot.repositoryUrl,
      release_tag: snapshot.releaseTag,
      commit_sha: snapshot.commitSha,
      artifact_sha256: downloaded.sha256,
      validator_commit: contentValidation.validator_commit || "",
      risk_level: snapshot.riskLevel,
      update_policy: snapshot.updatePolicy,
      permissions: snapshot.permissions,
      contribution_kinds: snapshot.contributionKinds || [],
    })).toString("base64url");
    await setStatusLabel("validated");
    await comment(formatSubmissionComment({
      submission,
      snapshot,
      artifactSha256: downloaded.sha256,
      contentValidation,
      marker,
    }));
  } catch (error) {
    await setStatusLabel("validation-failed");
    await comment(`## ❌ 自动检查失败 / Validation failed\n\n${sanitizeCommentText(error.message, 600)}\n\n修复插件仓库后回复 \`/recheck\`。`);
    process.exitCode = 1;
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

async function listAllIssueComments() {
  const all = [];
  for (let page = 1; page <= 20; page += 1) {
    const batch = await githubApi(`/repos/${OWNER}/${REPO}/issues/${ISSUE_NUMBER}/comments?per_page=100&page=${page}`, { token: TOKEN });
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

async function latestMarker() {
  const comments = await listAllIssueComments();
  const marker = parseValidationMarker(comments);
  if (marker) return marker;
  throw new Error("找不到有效的自动检查记录，请先回复 /recheck");
}

async function approve() {
  if (!EVENT.comment || !/^\/approve\s*$/i.test(EVENT.comment.body.trim())) return;
  const approvedBy = await requireMaintainer();
  const marker = await latestMarker();
  const submission = parseSubmission(ISSUE.body);
  const normalized = normalizeRepositoryUrl(submission.repositoryUrl);
  if (marker.id !== submission.id || String(marker.repository_url || "").toLowerCase() !== normalized.url.toLowerCase()) {
    throw new Error("投稿内容在检查后发生变化，请先回复 /recheck");
  }
  if (!/^[0-9a-f]{64}$/.test(String(marker.artifact_sha256 || ""))) {
    throw new Error("自动检查记录缺少有效归档 SHA-256，请先回复 /recheck");
  }
  const current = await loadReleaseSnapshot(normalized.url, submission.id, TOKEN);
  if (current.commitSha !== marker.commit_sha || current.releaseTag !== marker.release_tag) {
    throw new Error("插件最新 Release 在检查后发生变化，请先回复 /recheck");
  }
  if (shouldRunContentValidator(current.manifest)) {
    const pin = readValidatorPin(ROOT);
    if (marker.validator_commit !== pin.commit_sha) {
      throw new Error("主仓内容包校验器基线已更新，请先回复 /recheck 重新校验内容包");
    }
  }
  // 批准身份必须绑定客户端实际下载的提交归档，并与自动检查通过时的精确归档一致。
  const approvedArchiveUrl = `https://github.com/${normalized.owner}/${normalized.repo}/archive/${current.commitSha}.zip`;
  const approvedArtifactSha256 = await downloadFileSha256(approvedArchiveUrl, TOKEN);
  if (marker.artifact_sha256 !== approvedArtifactSha256) {
    throw new Error("待批准归档 SHA-256 与自动检查时的工件摘要不一致，请先回复 /recheck");
  }
  if (
    marker.risk_level !== current.riskLevel
    || marker.update_policy !== current.updatePolicy
    || JSON.stringify([...(Array.isArray(marker.permissions) ? marker.permissions : [])].sort()) !== JSON.stringify([...current.permissions].sort())
    || JSON.stringify([...(Array.isArray(marker.contribution_kinds) ? marker.contribution_kinds : [])].sort()) !== JSON.stringify([...(current.contributionKinds || [])].sort())
  ) {
    throw new Error("自动检查记录中的风险/权限/贡献摘要与当前提交不一致，请先回复 /recheck");
  }
  const entriesPath = path.join(ROOT, "plugins.json");
  const entries = readJson(entriesPath);
  if (entries.some(item => item.id === current.id)) throw new Error(`插件 ID 已存在：${current.id}`);
  entries.push(buildApprovalEntry({
    snapshot: current,
    normalizedOwner: normalized.owner,
    approvedArchiveUrl,
    approvedArtifactSha256,
    approvedBy,
  }));
  entries.sort((a, b) => a.id.localeCompare(b.id));
  const generated = await generateDetails(entries, TOKEN, { root: ROOT });
  const catalog = buildCatalog(generated.details);
  validateRegistry(entries, generated.details);
  validateCatalog(catalog, generated.details);
  const covers = buildCoverIndex(generated.details);
  validateCoverIndex(ROOT, covers, generated.details);
  writeJson(entriesPath, entries);
  writeJson(path.join(ROOT, "plugin_details.json"), generated.details);
  writeJson(path.join(ROOT, "catalog.json"), catalog);
  writeJson(path.join(ROOT, "covers", "index.json"), covers);
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `plugin_id=${current.id}\napproved_by=${approvedBy}\n`, "utf8");
}

async function finish() {
  const pluginId = process.env.PLUGIN_ID;
  const approvedBy = process.env.APPROVED_BY;
  await setStatusLabel("approved");
  await comment(`## ✅ 已收录 / Approved\n\n插件 \`${sanitizeCommentText(pluginId, 80)}\` 已由 @${sanitizeCommentText(approvedBy, 64)} 批准并加入 DiceFrame 插件中心索引。\n\n索引同步、用户安装与启用是三个独立动作：后续 Release 会按风险等级同步到索引或进入重新审核；用户在客户端确认安装并启用后才会生效（沙箱机制插件安装后默认停用，需显式确认启用）。`);
  await githubApi(`/repos/${OWNER}/${REPO}/issues/${ISSUE_NUMBER}`, { token: TOKEN, method: "PATCH", body: { state: "closed" } });
}

async function reject() {
  if (!EVENT.comment || !/^\/reject(?:\s+[\s\S]+)?$/i.test(EVENT.comment.body.trim())) return;
  const rejectedBy = await requireMaintainer();
  const reason = EVENT.comment.body.trim().replace(/^\/reject\s*/i, "").trim() || "未提供原因";
  await setStatusLabel("rejected");
  await comment(`## ❌ 未收录 / Rejected\n\n维护者：@${sanitizeCommentText(rejectedBy, 64)}\n\n原因：${sanitizeCommentText(reason, 600)}`);
  await githubApi(`/repos/${OWNER}/${REPO}/issues/${ISSUE_NUMBER}`, { token: TOKEN, method: "PATCH", body: { state: "closed" } });
}

const command = process.argv[2];
({ validate, approve, finish, reject }[command] || (() => { throw new Error(`Unknown command: ${command}`); }))()
  .catch(async error => {
    console.error(error.stack || error.message);
    if (command === "approve") await comment(`## ❌ 批准失败\n\n${sanitizeCommentText(error.message, 600)}`).catch(() => {});
    process.exitCode = 1;
  });
