"use strict";

const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  MIN_EXPLICIT_CONTRIBUTION_APP_VERSION,
  PLUGIN_ID_RE,
  declaredContributionKinds,
  mechanicsFingerprints,
  nearMissManifestKeys,
  normalizeRepositoryUrl,
  summarizeDeclaredContributions,
} = require("./registry.cjs");

const SHA40_RE = /^[0-9a-f]{40}$/;
const SUBPROCESS_ENV_KEYS = [
  "PATH",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "SYSTEMROOT",
  "COMSPEC",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
];

function buildIsolatedSubprocessEnv() {
  const env = {
    PYTHONUTF8: "1",
    PYTHONDONTWRITEBYTECODE: "1",
  };
  for (const key of SUBPROCESS_ENV_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function sanitizeCommentText(value, maxLength = 500) {
  return String(value ?? "")
    .replace(/<!--/g, "<! --")
    .replace(/-->/g, "-- >")
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "\\|")
    .trim()
    .slice(0, maxLength);
}

function parseValidationMarker(comments) {
  if (!Array.isArray(comments)) return null;
  for (const item of comments.slice().reverse()) {
    if (!item || !item.user || item.user.login !== "github-actions[bot]") continue;
    const body = String(item.body || "");
    if (/^##\s+❌/m.test(body)) continue;
    const match = body.match(/(?:^|\n)<!-- diceframe-validation:([A-Za-z0-9_-]+) -->\s*$/);
    if (!match) continue;
    try {
      const parsed = JSON.parse(Buffer.from(match[1], "base64url").toString("utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // Ignore malformed markers and keep scanning older bot comments.
    }
  }
  return null;
}

function readValidatorPin(rootDir = path.resolve(__dirname, "..")) {
  const pinPath = path.join(rootDir, "scripts", "validator-pin.json");
  const pin = JSON.parse(fs.readFileSync(pinPath, "utf8"));
  if (!pin || typeof pin !== "object" || Array.isArray(pin)) {
    throw new Error("validator-pin.json 必须是 JSON 对象");
  }
  const repository = String(pin.repository || "").trim();
  const commitSha = String(pin.commit_sha || "").trim();
  const script = String(pin.script || "").trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error("validator-pin.json.repository 格式无效");
  }
  if (!SHA40_RE.test(commitSha)) {
    throw new Error("validator-pin.json.commit_sha 必须是 40 位小写 commit SHA");
  }
  if (!script || script.startsWith("/") || script.includes("..")) {
    throw new Error("validator-pin.json.script 必须是安全的相对路径");
  }
  return { repository, commit_sha: commitSha, script };
}

function shouldRunContentValidator(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return false;
  if (manifest.plugin_type === "content-pack") return true;
  return Array.isArray(manifest.declared_contributions) && manifest.declared_contributions.length > 0;
}

async function downloadArchiveToFile(url, targetPath, token = "", maxBytes = 100 * 1024 * 1024) {
  const response = await fetch(url, {
    redirect: "follow",
    headers: {
      Accept: "application/octet-stream",
      "User-Agent": "diceframe-plugin-registry",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error(`下载待校验工件失败：HTTP ${response.status}`);
  if (!response.body) throw new Error("下载待校验工件失败：响应没有正文");
  const hash = crypto.createHash("sha256");
  const reader = response.body.getReader();
  const fd = fs.openSync(targetPath, "w");
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`待校验工件超过 ${maxBytes} 字节上限`);
      }
      hash.update(value);
      fs.writeFileSync(fd, value);
    }
  } catch (error) {
    fs.closeSync(fd);
    fs.rmSync(targetPath, { force: true });
    throw error;
  }
  fs.closeSync(fd);
  return { sha256: hash.digest("hex"), bytes: total };
}

function verifyCoreCommit(coreDir, expectedCommitSha, options = {}) {
  if (!expectedCommitSha) return "";
  if (!fs.existsSync(path.join(coreDir, ".git"))) {
    if (options.allowUnverifiedCore) return expectedCommitSha;
    throw new Error("受信任主仓校验器目录缺少 .git 元数据，无法核验固定提交 SHA");
  }
  const actual = execFileSync("git", ["-C", coreDir, "rev-parse", "HEAD"], {
    encoding: "utf8",
    timeout: 10000,
    env: buildIsolatedSubprocessEnv(),
  }).trim();
  if (actual !== expectedCommitSha) {
    throw new Error(`受信任主仓校验器提交不匹配：期望 ${expectedCommitSha}，实际 ${actual}`);
  }
  return actual;
}

function parseValidatorJsonOutput(rawStdout, fallbackError) {
  const text = String(rawStdout || "").trim();
  if (text) {
    try {
      return JSON.parse(text);
    } catch {
      // Fall through to structured failure report below.
    }
  }
  return {
    ok: false,
    errors: [fallbackError || "主仓校验器未返回可解析的 JSON 报告"],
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

const SAFE_EXTRACT_SCRIPT = [
  "import os, pathlib, stat, sys, zipfile",
  "archive_path, target_dir = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])",
  "MAX_FILES = int(sys.argv[3]) if len(sys.argv) > 3 else 2048",
  "MAX_BYTES = int(sys.argv[4]) if len(sys.argv) > 4 else 100 * 1024 * 1024",
  "MAX_FILE_BYTES = int(sys.argv[5]) if len(sys.argv) > 5 else 80 * 1024 * 1024",
  "MAX_PATH_LEN = 240",
  "BAD_CHARS = set('<>:\"|?*')",
  "with zipfile.ZipFile(archive_path, 'r') as zf:",
  "    infos = zf.infolist()",
  "    if len(infos) > MAX_FILES:",
  "        raise SystemExit(f'归档文件数超过上限 ({MAX_FILES})')",
  "    top_dirs = set()",
  "    entries = []",
  "    seen_casefold = set()",
  "    for info in infos:",
  "        if info.flag_bits & 0x1:",
  "            raise SystemExit(f'归档包含加密条目：{info.filename}')",
  "        mode = (info.external_attr >> 16) & 0o170000",
  "        if mode not in (0, stat.S_IFREG, stat.S_IFDIR):",
  "            raise SystemExit(f'归档包含不允许的特殊文件类型：{info.filename}')",
  "        norm = info.filename.replace('\\\\', '/')",
  "        if len(norm) > MAX_PATH_LEN:",
  "            raise SystemExit(f'归档路径过长：{info.filename}')",
  "        if norm.startswith('/') or (len(norm) >= 2 and norm[1] == ':'):",
  "            raise SystemExit(f'归档包含非法绝对路径：{info.filename}')",
  "        parts = [p for p in norm.split('/') if p]",
  "        if not parts:",
  "            continue",
  "        for p in parts:",
  "            if p in ('.', '..') or any(c in BAD_CHARS or ord(c) < 32 for c in p) or p != p.rstrip(' .') or p.startswith(' '):",
  "                raise SystemExit(f'归档包含非法路径段：{info.filename}')",
  "        top_dirs.add(parts[0])",
  "        if not info.is_dir():",
  "            if info.file_size > MAX_FILE_BYTES:",
  "                raise SystemExit(f'归档单文件超过体积上限：{info.filename}')",
  "            entries.append((info, parts))",
  "    strip_top = len(top_dirs) == 1 and bool(entries) and all(len(parts) >= 2 for _, parts in entries)",
  "    root = target_dir.resolve()",
  "    root.mkdir(parents=True, exist_ok=True)",
  "    actual_total = 0",
  "    for info, parts in entries:",
  "        rel_parts = parts[1:] if strip_top else parts",
  "        if not rel_parts:",
  "            continue",
  "        rel_key = '/'.join(rel_parts).casefold()",
  "        if rel_key in seen_casefold:",
  "            raise SystemExit(f'归档包含大小写碰撞的重复路径：{\"/\".join(rel_parts)}')",
  "        seen_casefold.add(rel_key)",
  "        dest = (root / pathlib.Path(*rel_parts)).resolve()",
  "        if root not in dest.parents:",
  "            raise SystemExit(f'归档路径逃逸：{info.filename}')",
  "        dest.parent.mkdir(parents=True, exist_ok=True)",
  "        actual_file = 0",
  "        with zf.open(info, 'r') as src, open(dest, 'wb') as dst:",
  "            while True:",
  "                chunk = src.read(65536)",
  "                if not chunk:",
  "                    break",
  "                actual_file += len(chunk)",
  "                actual_total += len(chunk)",
  "                if actual_file > MAX_FILE_BYTES:",
  "                    raise SystemExit(f'归档单文件实际解压体积超过上限：{info.filename}')",
  "                if actual_total > MAX_BYTES:",
  "                    raise SystemExit('归档实际解压总体积超过上限')",
  "                dst.write(chunk)",
].join("\n");

function extractArchiveSafely({
  archivePath,
  targetDir,
  pythonBin = process.env.DICEFRAME_VALIDATOR_PYTHON || (process.platform === "win32" ? "python" : "python3"),
  maxFiles = 2048,
  maxBytes = 100 * 1024 * 1024,
  maxFileBytes = 80 * 1024 * 1024,
}) {
  execFileSync(
    pythonBin,
    ["-c", SAFE_EXTRACT_SCRIPT, path.resolve(archivePath), path.resolve(targetDir), String(maxFiles), String(maxBytes), String(maxFileBytes)],
    {
      encoding: "utf8",
      timeout: 60000,
      env: buildIsolatedSubprocessEnv(),
    },
  );
}

function runTrustedContentValidator({
  archivePath,
  pluginId = "",
  coreDir,
  pythonBin = process.env.DICEFRAME_VALIDATOR_PYTHON || (process.platform === "win32" ? "python" : "python3"),
  pin = readValidatorPin(),
  artifactSha256 = "",
  allowUnverifiedCore = false,
}) {
  if (pluginId && !PLUGIN_ID_RE.test(String(pluginId))) {
    throw new Error(`无效插件 ID：${pluginId}`);
  }
  const resolvedCore = path.resolve(coreDir);
  const scriptPath = path.join(resolvedCore, pin.script);
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`未找到受信任主仓校验器：${scriptPath}`);
  }
  const actualCommit = verifyCoreCommit(resolvedCore, pin.commit_sha, { allowUnverifiedCore });
  const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "diceframe-validator-"));
  const isolatedCwd = path.join(isolatedRoot, "cwd");
  fs.mkdirSync(isolatedCwd, { recursive: true });
  try {
    let targetPath = path.resolve(archivePath);
    if (pluginId) {
      // GitHub commit archive 的顶层目录为 <repo>-<sha>；安全解包到与插件 ID 同名的隔离目录再交给主仓校验器。
      const extractedDir = path.join(isolatedRoot, "pkg", pluginId);
      try {
        extractArchiveSafely({ archivePath, targetDir: extractedDir, pythonBin });
      } catch (error) {
        const detail = error.stderr ? String(error.stderr).trim() : error.message;
        return {
          status: "failed",
          validator_commit: actualCommit || pin.commit_sha,
          artifact_sha256: artifactSha256,
          ok: false,
          errors: [`安全解包失败：${detail.slice(0, 600)}`],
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
      targetPath = extractedDir;
    }
    let stdout = "";
    let exitCode = 0;
    try {
      stdout = execFileSync(pythonBin, [scriptPath, targetPath, "--json"], {
        cwd: isolatedCwd,
        encoding: "utf8",
        timeout: 120000,
        maxBuffer: 10 * 1024 * 1024,
        env: buildIsolatedSubprocessEnv(),
      });
    } catch (error) {
      exitCode = typeof error.status === "number" ? error.status : 1;
      stdout = error.stdout ? String(error.stdout) : "";
      if (!stdout.trim()) {
        const stderr = error.stderr ? String(error.stderr).trim() : error.message;
        return {
          status: "failed",
          validator_commit: actualCommit || pin.commit_sha,
          artifact_sha256: artifactSha256,
          ok: false,
          errors: [`内容包校验进程退出 (${exitCode})：${stderr.slice(0, 600)}`],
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
    const report = parseValidatorJsonOutput(stdout, `内容包校验失败（exit=${exitCode}）`);
    const ok = Boolean(report.ok) && exitCode === 0;
    return {
      status: ok ? "passed" : "failed",
      validator_commit: actualCommit || pin.commit_sha,
      artifact_sha256: artifactSha256,
      ok,
      errors: Array.isArray(report.errors) ? report.errors : [],
      warnings: Array.isArray(report.warnings) ? report.warnings : [],
      issues: Array.isArray(report.issues) ? report.issues : [],
      diagnostics: Array.isArray(report.diagnostics) ? report.diagnostics : [],
      contributions: Array.isArray(report.contributions) ? report.contributions : [],
      trust_tier: String(report.trust_tier || ""),
      content_kinds: Array.isArray(report.content_kinds) ? report.content_kinds : [],
      views: Array.isArray(report.views) ? report.views : [],
      adventures: Array.isArray(report.adventures) ? report.adventures : [],
      catalogs: Array.isArray(report.catalogs) ? report.catalogs : [],
    };
  } finally {
    fs.rmSync(isolatedRoot, { recursive: true, force: true });
  }
}

function formatContributionList(snapshot) {
  const items = Array.isArray(snapshot.declaredContributions)
    ? snapshot.declaredContributions
    : summarizeDeclaredContributions(snapshot.manifest);
  if (!items.length) return "无显式声明（传统插件形态）";
  return items.map(item => {
    const id = sanitizeCommentText(item.id, 80);
    if (item.kind === "mechanics") return `\`mechanics:${id}\` (${sanitizeCommentText(item.entry || "wasm", 120)}, sandbox)`;
    if (item.kind === "views") return `\`views:${id}\` (${Number(item.view_count) || 0} 个视图)`;
    if (item.kind === "content") return `\`content:${id}\` (${sanitizeCommentText(item.content_kind || "custom", 64)} @ ${sanitizeCommentText(item.directory || "", 120)})`;
    return `\`${sanitizeCommentText(item.kind, 40)}:${id}\``;
  }).join("、");
}

function reviewChecklistLines(snapshot, contentValidation) {
  const kinds = Array.isArray(snapshot.contributionKinds)
    ? snapshot.contributionKinds
    : declaredContributionKinds(snapshot.manifest);
  const lines = [
    "- 核对来源与授权、版本号、声明能力与实际仓库内容是否一致。",
    "- 自动检查**不会**执行投稿者入口、构建脚本或作者仓库中的 workflow，也不能替代目标正式版客户端的实机验证。",
  ];
  if (snapshot.riskLevel === "sandbox" || kinds.includes("mechanics")) {
    lines.push(`- **WASM 机制包（\`sandbox\`）**：核对 \`mechanics.execute\`、\`notify\` 策略、默认停用与显式启用确认；确认目标正式版客户端已支持沙箱执行（\`v5.0.8\` 尚不支持执行，需 \`${MIN_EXPLICIT_CONTRIBUTION_APP_VERSION}+\`）。`);
  }
  if (kinds.includes("views")) {
    lines.push(`- **静态视图（\`views\`）**：核对模板、绑定、可见性、实际渲染效果及最低客户端版本（\`v5.0.8\` 仅将 views 视作 \`declared_only\`，需 \`${MIN_EXPLICIT_CONTRIBUTION_APP_VERSION}+\`）。`);
  }
  if (kinds.includes("content")) {
    lines.push("- **自定义内容类型（`content`）**：核对目录、字段、ID、引用与包校验报告；只读数据不得宣称已有自动结算。");
  }
  if (snapshot.riskLevel === "unrestricted-process") {
    lines.push("- **高风险进程插件（`unrestricted-process`）**：人工审计进程入口、权限声明与执行说明，保持 `notify` 策略。");
  }
  if (contentValidation && contentValidation.status === "unavailable") {
    lines.push("- **包校验缺失（阻断）**：未配置固定受信任主仓校验器，不得批准收录。");
  }
  return lines;
}

function formatSubmissionComment({ submission, snapshot, artifactSha256 = "", contentValidation = null, marker = "" }) {
  const passed = !contentValidation || (contentValidation.status !== "failed" && contentValidation.status !== "unavailable");
  const heading = passed
    ? "## ✅ 自动检查通过 / Validation passed"
    : "## ❌ 内容包校验失败 / Content package validation failed";
  const minAppVersion = snapshot.manifest && snapshot.manifest.min_app_version
    ? `\`${sanitizeCommentText(snapshot.manifest.min_app_version, 40)}\``
    : "未声明";
  const nearMiss = Array.isArray(snapshot.nearMissKeys)
    ? snapshot.nearMissKeys
    : nearMissManifestKeys(snapshot.manifest);
  const safeName = sanitizeCommentText(snapshot.manifest && snapshot.manifest.name, 120);
  const safeVersion = sanitizeCommentText(snapshot.manifest && snapshot.manifest.version, 64);
  const safeTag = sanitizeCommentText(snapshot.releaseTag, 80);
  const rows = [
    `| 插件 | \`${sanitizeCommentText(submission.id, 80)}\` ${safeName} |`,
    `| 类型 | \`${sanitizeCommentText(snapshot.manifest && snapshot.manifest.plugin_type, 40)}\` |`,
    `| 版本 | \`${safeVersion}\` / \`${safeTag}\` |`,
    `| 固定提交 | \`${sanitizeCommentText(snapshot.commitSha, 64)}\` |`,
    ...(artifactSha256 ? [`| 归档 SHA-256 | \`${sanitizeCommentText(artifactSha256, 80)}\` |`] : []),
    `| 最低应用版本 | ${minAppVersion} |`,
    `| 显式贡献 | ${formatContributionList(snapshot)} |`,
    `| 风险等级 | \`${sanitizeCommentText(snapshot.riskLevel, 40)}\` |`,
    `| 更新策略 | \`${sanitizeCommentText(snapshot.updatePolicy, 40)}\` |`,
    `| 权限 | ${snapshot.permissions.length ? snapshot.permissions.map(item => `\`${sanitizeCommentText(item, 64)}\``).join(", ") : "无"} |`,
  ];

  const stages = [
    `- **① 索引清单与仓库结构检查**：✅ 已通过（${sanitizeCommentText(snapshot.summary, 200)}）`,
  ];
  if (!contentValidation || contentValidation.status === "skipped") {
    stages.push("- **② 隔离内容包校验**：⏭️ 不适用（非 `content-pack` 且无显式内容包贡献）");
  } else if (contentValidation.status === "passed") {
    const shortSha = sanitizeCommentText(String(contentValidation.validator_commit || "").slice(0, 12), 16);
    const details = [
      contentValidation.trust_tier ? `trust_tier=\`${sanitizeCommentText(contentValidation.trust_tier, 32)}\`` : "",
      `content_kinds=${contentValidation.content_kinds.length}`,
      `views=${contentValidation.views.length}`,
      `adventures=${contentValidation.adventures.length}`,
      `catalogs=${contentValidation.catalogs.length}`,
    ].filter(Boolean).join("，");
    stages.push(`- **② 隔离内容包校验（受信任主仓 \`${shortSha}\`）**：✅ 已通过（${details}）`);
  } else if (contentValidation.status === "failed") {
    const shortSha = sanitizeCommentText(String(contentValidation.validator_commit || "").slice(0, 12), 16);
    stages.push(`- **② 隔离内容包校验（受信任主仓 \`${shortSha}\`）**：❌ 未通过（共 ${contentValidation.errors.length} 项错误）`);
  } else {
    stages.push("- **② 隔离内容包校验**：❌ 未配置受信任固定主仓校验器，自动检查已阻断");
  }
  stages.push("- **③ 维护者人工审核与实机验证**：⏳ 待完成（未执行代码、未安装到目标客户端实机验证）");

  const blocks = [
    heading,
    "",
    "| 项目 | 结果 |",
    "|---|---|",
    ...rows,
    "",
    "### 检查分层",
    ...stages,
  ];

  if (nearMiss.length) {
    blocks.push(
      "",
      `> ⚠️ 检测到疑似拼写错误字段：${nearMiss.map(key => `\`${sanitizeCommentText(key, 64)}\``).join(", ")}。如需声明显式贡献，请确认键名为 \`declared_contributions\`。`,
    );
  }

  if (contentValidation && contentValidation.errors && contentValidation.errors.length) {
    blocks.push(
      "",
      "### 内容包校验错误",
      ...contentValidation.errors.slice(0, 20).map(item => `- \`${sanitizeCommentText(item, 400)}\``),
    );
  }
  const structuredIssues = [
    ...(contentValidation && Array.isArray(contentValidation.issues) ? contentValidation.issues : []),
    ...(contentValidation && Array.isArray(contentValidation.diagnostics) ? contentValidation.diagnostics : []),
  ];
  if (structuredIssues.length) {
    blocks.push(
      "",
      "### 结构化诊断定位",
      ...structuredIssues.slice(0, 20).map(issue => {
        const code = sanitizeCommentText(issue && (issue.code || issue.kind || "diagnostic"), 80);
        const loc = sanitizeCommentText(issue && (issue.path || issue.file || "plugin.json"), 160);
        const fix = issue && (issue.fix || issue.message) ? `（${sanitizeCommentText(issue.fix || issue.message, 200)}）` : "";
        return `- \`${code}\` @ \`${loc}\`${fix}`;
      }),
    );
  }

  if (contentValidation && contentValidation.warnings && contentValidation.warnings.length) {
    blocks.push(
      "",
      "### 内容包校验提醒",
      ...contentValidation.warnings.slice(0, 15).map(item => `- ${sanitizeCommentText(item, 300)}`),
    );
  }

  blocks.push(
    "",
    "### 维护者人工核对要点",
    ...reviewChecklistLines(snapshot, contentValidation),
  );

  if (passed) {
    blocks.push(
      "",
      "维护者完成人工核对与实机验证后回复 `/approve`；拒绝请回复 `/reject 原因`。",
    );
    if (marker) {
      blocks.push("", `<!-- diceframe-validation:${marker} -->`);
    }
  } else {
    blocks.push("", "请按上述错误修复插件仓库并发布新 Release 后回复 `/recheck`。");
  }

  return blocks.join("\n");
}

function buildApprovalEntry({
  snapshot,
  normalizedOwner = "",
  approvedArchiveUrl,
  approvedArtifactSha256,
  approvedBy,
  nowIso = new Date().toISOString(),
}) {
  if (!snapshot || typeof snapshot !== "object") {
    throw new Error("buildApprovalEntry 需要实时拉取的 snapshot");
  }
  const owner = String(normalizedOwner || snapshot.owner || "").trim() || normalizeRepositoryUrl(snapshot.repositoryUrl).owner;
  const contributionKinds = Array.isArray(snapshot.contributionKinds)
    ? [...new Set(snapshot.contributionKinds.map(item => String(item || "").trim()).filter(Boolean))].sort()
    : declaredContributionKinds(snapshot.manifest);
  const mechanics = Array.isArray(snapshot.mechanicsFingerprints)
    ? snapshot.mechanicsFingerprints
    : mechanicsFingerprints(snapshot.manifest);
  return {
    id: snapshot.id,
    repository_url: snapshot.repositoryUrl,
    branch: snapshot.branch,
    approved_release_tag: snapshot.releaseTag,
    approved_commit: snapshot.commitSha,
    approved_archive_url: approvedArchiveUrl,
    approved_artifact_sha256: approvedArtifactSha256,
    risk_level: snapshot.riskLevel,
    update_policy: snapshot.updatePolicy,
    approved_permissions: snapshot.permissions,
    ...(contributionKinds.length ? { approved_contribution_kinds: contributionKinds } : {}),
    ...(mechanics.length ? { approved_mechanics: mechanics } : {}),
    // diceframe 组织维护的官方插件标 official，其余投稿默认 community（绝不信任评论 marker 中的 owner）。
    trust_level: owner.toLowerCase() === "diceframe" ? "official" : "community",
    approved_by: approvedBy,
    approved_at: nowIso,
  };
}

module.exports = {
  buildApprovalEntry,
  buildIsolatedSubprocessEnv,
  downloadArchiveToFile,
  extractArchiveSafely,
  formatSubmissionComment,
  parseValidationMarker,
  parseValidatorJsonOutput,
  readValidatorPin,
  runTrustedContentValidator,
  sanitizeCommentText,
  shouldRunContentValidator,
  verifyCoreCommit,
};
