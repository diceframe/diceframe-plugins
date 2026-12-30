"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
  coverBlob, publishReleaseCover, readPreviousCoverIndex, reusableCoverDigest, TemporaryCoverError,
} = require("./cover-artifacts.cjs");

const PLUGIN_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
// 与 DiceFrame 主仓库 scripts/validate_content_module.py 接受的文件名保持一致。
const LICENSE_FILE_NAMES = ["LICENSE", "LICENSE.md", "LICENSE.txt"];
const PLUGIN_TYPES = new Set([
  "channel-adapter", "bot-extension", "content-pack", "theme", "voice-pack",
  "import-export", "provider", "tool", "ruleset-runtime",
]);
const DECLARATIVE_TYPES = new Set(["content-pack", "theme", "voice-pack"]);
const INSTALLABLE_TYPES = new Set([
  "channel-adapter", "bot-extension", "content-pack", "theme", "voice-pack", "tool",
  "ruleset-runtime",
]);
const ALLOWED_PERMISSIONS = new Set([
  "process.spawn", "network.client", "diceframe.http", "plugin.config",
  "plugin.secrets", "ai.providers", "plugin.data", "content.read", "content.import",
  "theme.tokens", "theme.style", "map.assets", "voice.assets", "tool.execute", "ruleset.execute",
  "bot.extend", "tunnel.publish", "mechanics.execute",
]);
const MAP_CONTRIBUTION_FIELDS = new Set([
  "map_definitions", "map_locations", "map_icons", "map_backgrounds",
]);
const LISTING_STATUSES = new Set(["approved", "paused", "withdrawn"]);
const APPROVED_RISK_LEVELS = new Set(["declarative", "sandbox", "unrestricted-process", "bundled"]);
// 首个完整支持 theme.style + copy/layout 的正式核心版本。发布负责人核定后调整。
const MIN_THEME_STYLE_VERSION = "4.0.0";
// 首个支持显式 views / mechanics 贡献的核心版本（v5.0.8 仍将 views 视作 declared_only 且不执行 WASM）。
const MIN_EXPLICIT_CONTRIBUTION_APP_VERSION = "5.1.0";

const TRUSTED_PROCESS_TYPES = new Set([
  "tool", "provider", "bot-extension", "channel-adapter", "ruleset-runtime",
]);
const EXPLICIT_CONTENT_PACK_KINDS = new Set(["content", "views", "mechanics"]);
const CONTRIBUTION_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const RESERVED_CONTRIBUTION_ID_PREFIX = "legacy-";
const NEAR_MISS_MANIFEST_KEYS = new Set([
  "contributions", "contribution", "declared_contribution", "mechanics", "views",
]);

const MECHANICS_CONTRIBUTION_FIELDS = new Set([
  "kind", "contribution_id", "entry", "sha256", "api_version",
  "hooks", "capabilities", "state_schema_version", "limits",
]);
const MECHANICS_HOOKS = new Set(["derive", "available_actions", "resolve", "on_event"]);
const MECHANICS_CAPABILITIES = new Set(["rng", "state"]);
const MECHANICS_LIMIT_FIELDS = new Set(["fuel_per_call", "timeout_ms"]);
const MECHANICS_SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const MECHANICS_FUEL_MIN = 10000;
const MECHANICS_FUEL_MAX = 10000000;
const MECHANICS_TIMEOUT_MIN = 10;
const MECHANICS_TIMEOUT_MAX = 250;

const VIEWS_CONTRIBUTION_FIELDS = new Set(["kind", "contribution_id", "templates", "views"]);
const VIEW_BINDING_FIELDS = new Set(["view_id", "surface", "target", "template", "visibility", "order"]);
const VIEW_TARGET_FIELDS = new Set(["kind"]);
const VIEW_SURFACES = new Set([
  "character_sheet_block", "item_card", "spell_card", "monster_card",
  "action_bar", "ledger_card", "choice_dialog", "compendium_entry",
]);
const VIEW_COMPONENTS = new Set([
  "text", "rich_text", "number", "meter", "list", "table",
  "card", "badge", "button", "select", "dice_roll",
]);
const VIEW_VISIBILITIES = new Set(["player", "gm", "owner"]);
const VIEW_ID_RE = /^[a-z][a-z0-9_.-]{1,63}$/;
const TEMPLATE_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const MAX_VIEW_TEMPLATES = 32;
const MAX_VIEW_BINDINGS = 64;
const MIN_VIEW_ORDER = -100;
const MAX_VIEW_ORDER = 100;

const BUILTIN_CONTENT_KINDS = new Set([
  "scene", "npc", "map_location", "encounter_catalog",
  "world", "lorebook", "adventure", "character_template", "rule", "class",
  "monster", "npc_statblock", "item", "spell", "class_extension",
  "feature", "hazard", "trap", "encounter_profile", "reward", "event_table",
  "portrait_asset", "scene_image_asset", "standing_portrait",
]);
const CONTENT_CONTRIBUTION_FIELDS = new Set([
  "kind", "contribution_id", "content_kind", "schema_version", "record_id_field",
  "keys", "required_keys", "enums", "ref_fields", "directory",
]);
const CUSTOM_KIND_NAME_RE = /^[a-z][a-z0-9_]{1,47}$/;
const RESERVED_CUSTOM_KIND_NAMES = new Set(["base", "overrides"]);
const RECORD_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const RESERVED_RECORD_KEYS = new Set(["base", "overrides", "kind"]);
const MAX_CONTENT_KEYS = 64;
const MAX_CONTENT_ENUM_VALUES = 32;
const MAX_CONTENT_ENUM_VALUE_CHARS = 64;
const MAX_CONTENT_REF_FIELDS = 8;
const BAD_PATH_SEGMENT_RE = /[<>:"|?*\x00-\x1f]/;

// Keep the registry-side manifest guard aligned with DiceFrame's
// src/plugin_host/requirements.py and RulesetCapabilities contract. A runtime
// package is executable code, so accepting an unknown field here would only
// move the failure to installation time.
const RULESET_RUNTIME_FIELDS = new Set([
  "runtime_id", "runtime_version", "capabilities", "timeout_seconds",
]);
const RULESET_CAPABILITY_FIELDS = new Set([
  "experience_profile", "character_builder", "character_lifecycle",
  "authoritative_intents", "deterministic_combat", "versioned_state",
  "session_zero", "tutorial_coach", "narrative_turns", "adventure_formats",
  "combat_action_effects", "combat_resource_pools", "combat_scheduler",
  "sequential_checks", "composite_action",
]);
const RULESET_BOOLEAN_CAPABILITIES = new Set([
  "authoritative_intents", "deterministic_combat", "versioned_state", "session_zero",
  "tutorial_coach", "narrative_turns", "combat_action_effects", "combat_resource_pools",
  "sequential_checks", "composite_action",
]);
const RULESET_SCHEDULERS = new Set(["", "round_robin", "initiative", "threshold"]);
const RULESET_RUNTIME_ID_MAX = 160;
const RULESET_RUNTIME_TIMEOUT_MAX = 30;

function field(body, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(body || "").match(new RegExp(`###\\s+${escaped}\\s*\\r?\\n+([\\s\\S]*?)(?=\\r?\\n###\\s|$)`, "i"));
  if (!match) return "";
  const value = match[1].trim();
  return value === "_No response_" ? "" : value;
}

function parseSubmission(body) {
  return {
    id: field(body, "插件 ID / Plugin ID").split(/\r?\n/, 1)[0].trim(),
    repositoryUrl: field(body, "仓库地址 / Repository URL").split(/\r?\n/, 1)[0].trim(),
    note: field(body, "补充说明 / Additional information").trim(),
  };
}

function normalizeRepositoryUrl(value) {
  const raw = String(value || "").trim().replace(/\/$/, "").replace(/\.git$/, "");
  const match = raw.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match) throw new Error("仓库地址必须是 https://github.com/owner/repo 格式的公开 GitHub 仓库");
  return { url: `https://github.com/${match[1]}/${match[2]}`, owner: match[1], repo: match[2] };
}

function cleanStringArray(value, name) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim())) {
    throw new Error(`${name} 必须是非空字符串数组`);
  }
  return [...new Set(value.map(item => item.trim()))].sort();
}

function normalizeRulesetLabel(value) {
  let label = String(value || "").trim().toLowerCase();
  if (label.startsWith("core:")) label = label.slice("core:".length);
  return ({ coc: "coc7", coc7e: "coc7" })[label] || label;
}

function rulesetTargets(manifest) {
  const result = [];
  const requires = manifest && typeof manifest.requires === "object" && !Array.isArray(manifest.requires)
    ? manifest.requires.rulesets
    : [];
  const labels = Array.isArray(requires)
    ? requires.map(item => item && typeof item === "object" ? item.id : "")
    : [];
  if (manifest && Array.isArray(manifest.compatible_rulesets)) labels.push(...manifest.compatible_rulesets);
  for (const value of labels) {
    const label = normalizeRulesetLabel(value);
    if (label && !result.includes(label)) result.push(label);
  }
  return result;
}

function validateContentManifestFields(manifest) {
  const profile = manifest.content_profile;
  const delivery = manifest.content_delivery_mode;
  if (profile !== undefined && !["content-pack", "adventure-module"].includes(String(profile).trim())) {
    throw new Error(`不支持的 content_profile：${profile}`);
  }
  if (delivery !== undefined && !["legacy_autoimport", "catalog"].includes(String(delivery).trim())) {
    throw new Error(`不支持的 content_delivery_mode：${delivery}`);
  }
  const effectiveProfile = String(profile || "content-pack").trim();
  const effectiveDelivery = String(delivery || "legacy_autoimport").trim();
  if (effectiveProfile === "adventure-module" && effectiveDelivery !== "catalog") {
    throw new Error("adventure-module 必须使用 content_delivery_mode: catalog");
  }
  const labels = manifest.compatible_rulesets;
  if (labels !== undefined) {
    if (!Array.isArray(labels) || labels.length > 6 || labels.some(item => typeof item !== "string" || !item.trim())) {
      throw new Error("compatible_rulesets 必须是最多 6 条非空字符串数组");
    }
    if (labels.some(item => !normalizeRulesetLabel(item))) {
      throw new Error("compatible_rulesets 不允许空标签");
    }
  }
  if (labels && labels.length && manifest.system_agnostic === true) {
    throw new Error("system_agnostic: true 与 compatible_rulesets 互斥");
  }
  for (const fieldName of ["adventure_packages", "ruleset_catalogs"]) {
    if (manifest[fieldName] !== undefined && (
      !Array.isArray(manifest[fieldName]) ||
      !manifest[fieldName].length ||
      manifest[fieldName].some(item => typeof item !== "string" || !item.trim())
    )) {
      throw new Error(`${fieldName} 必须是非空字符串数组`);
    }
  }
  if (manifest.plugin_type !== "content-pack" && (manifest.adventure_packages !== undefined || manifest.ruleset_catalogs !== undefined)) {
    throw new Error("adventure_packages 和 ruleset_catalogs 仅支持 content-pack");
  }
  if (effectiveDelivery === "catalog" && manifest.entrypoint !== undefined) {
    throw new Error("catalog 纯内容包不得声明 entrypoint");
  }
}

function validateRulesetRequirements(manifest) {
  const requires = manifest.requires;
  if (requires === undefined) return [];
  if (!requires || typeof requires !== "object" || Array.isArray(requires)) {
    throw new Error("requires 必须是对象");
  }
  const rulesets = requires.rulesets;
  if (rulesets === undefined) return [];
  if (!Array.isArray(rulesets) || rulesets.length > 32) {
    throw new Error("requires.rulesets 必须是最多 32 项的数组");
  }
  const seen = new Set();
  return rulesets.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("requires.rulesets entry 必须是对象");
    }
    const unknown = Object.keys(entry).filter(key => !["id", "minimum_version"].includes(key));
    if (unknown.length) throw new Error(`requires.rulesets entry 含未知字段：${unknown[0]}`);
    const id = String(entry.id || "").trim();
    if (!id || id.length > RULESET_RUNTIME_ID_MAX) throw new Error("requires.rulesets entry id 无效");
    const minimum = entry.minimum_version === undefined ? 1 : entry.minimum_version;
    if (!Number.isInteger(minimum) || minimum < 1) throw new Error("requires.rulesets minimum_version 必须是正整数");
    if (seen.has(id)) throw new Error(`requires.rulesets 含重复 id：${id}`);
    seen.add(id);
    return { id, minimum_version: minimum };
  });
}

function validateRulesetRuntimeDeclaration(manifest) {
  if (manifest.plugin_type !== "ruleset-runtime") return null;
  const declared = manifest.ruleset_runtime;
  if (!declared || typeof declared !== "object" || Array.isArray(declared)) {
    throw new Error("ruleset-runtime 插件必须提供 ruleset_runtime 对象声明");
  }
  const unknown = Object.keys(declared).filter(key => !RULESET_RUNTIME_FIELDS.has(key));
  if (unknown.length) throw new Error(`ruleset_runtime 含未知字段：${unknown[0]}`);
  const runtimeId = String(declared.runtime_id || "").trim();
  if (!runtimeId) throw new Error("ruleset_runtime.runtime_id 是必填项");
  if (runtimeId.length > RULESET_RUNTIME_ID_MAX) throw new Error("ruleset_runtime.runtime_id 过长");
  const runtimeVersion = declared.runtime_version === undefined ? 1 : declared.runtime_version;
  if (!Number.isInteger(runtimeVersion) || runtimeVersion < 1) {
    throw new Error("ruleset_runtime.runtime_version 必须是正整数");
  }
  const timeout = declared.timeout_seconds === undefined ? 5 : declared.timeout_seconds;
  if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0 || timeout > RULESET_RUNTIME_TIMEOUT_MAX) {
    throw new Error(`ruleset_runtime.timeout_seconds 必须位于 (0, ${RULESET_RUNTIME_TIMEOUT_MAX}]`);
  }
  const capabilities = declared.capabilities === undefined || declared.capabilities === null
    ? {}
    : declared.capabilities;
  if (!capabilities || typeof capabilities !== "object" || Array.isArray(capabilities)) {
    throw new Error("ruleset_runtime.capabilities 必须是对象");
  }
  const unknownCapabilities = Object.keys(capabilities).filter(key => !RULESET_CAPABILITY_FIELDS.has(key));
  if (unknownCapabilities.length) throw new Error(`ruleset_runtime.capabilities 含未知字段：${unknownCapabilities[0]}`);
  for (const [key, value] of Object.entries(capabilities)) {
    if (value === null || (typeof value !== "boolean" && typeof value !== "string" && !Array.isArray(value))) {
      throw new Error(`ruleset_runtime.capabilities.${key} 类型无效`);
    }
    if (Array.isArray(value) && value.some(item => typeof item !== "string" || !item.trim())) {
      throw new Error(`ruleset_runtime.capabilities.${key} 必须是字符串数组`);
    }
  }
  for (const key of RULESET_BOOLEAN_CAPABILITIES) {
    if (capabilities[key] !== undefined && typeof capabilities[key] !== "boolean") {
      throw new Error(`ruleset_runtime.capabilities.${key} 必须是布尔值`);
    }
  }
  if (capabilities.combat_scheduler !== undefined && !RULESET_SCHEDULERS.has(capabilities.combat_scheduler)) {
    throw new Error("ruleset_runtime.capabilities.combat_scheduler 无效");
  }
  for (const key of ["experience_profile", "character_builder", "character_lifecycle"]) {
    if (capabilities[key] !== undefined && (typeof capabilities[key] !== "string" || !capabilities[key].trim())) {
      throw new Error(`ruleset_runtime.capabilities.${key} 必须是非空字符串`);
    }
  }
  return {
    runtime_id: runtimeId,
    runtime_version: runtimeVersion,
    capabilities: { ...capabilities },
    timeout_seconds: timeout,
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function strictString(value) {
  return typeof value === "string" && value.length > 0 && value === value.trim() ? value : "";
}

function normalizeSafeRelativePath(raw, options = {}) {
  if (typeof raw !== "string" || !raw.trim() || raw !== raw.trim()) return "";
  const normalized = raw.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return "";
  if (options.suffix && !normalized.toLowerCase().endsWith(options.suffix)) return "";
  const parts = normalized.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") return "";
    if (BAD_PATH_SEGMENT_RE.test(part)) return "";
    if (part !== part.replace(/[ .]+$/, "") || part.startsWith(" ")) return "";
  }
  return parts.join("/");
}

function declaredTrustTier(manifest) {
  if (!isPlainObject(manifest)) return "static";
  if (Array.isArray(manifest.entrypoint) && manifest.entrypoint.length > 0) return "trusted-process";
  if (TRUSTED_PROCESS_TYPES.has(String(manifest.plugin_type || "").trim())) return "trusted-process";
  let tier = "static";
  if (Array.isArray(manifest.declared_contributions)) {
    for (const entry of manifest.declared_contributions) {
      if (!isPlainObject(entry) || typeof entry.kind !== "string") continue;
      const kind = entry.kind.trim();
      if (TRUSTED_PROCESS_TYPES.has(kind)) return "trusted-process";
      if (kind === "mechanics") tier = "sandbox";
    }
  }
  return tier;
}

function declaredContributionKinds(manifest) {
  if (!isPlainObject(manifest) || !Array.isArray(manifest.declared_contributions)) return [];
  const kinds = new Set();
  for (const entry of manifest.declared_contributions) {
    if (isPlainObject(entry) && typeof entry.kind === "string" && entry.kind.trim()) {
      kinds.add(entry.kind.trim());
    }
  }
  return [...kinds].sort();
}

function mechanicsFingerprints(manifest) {
  if (!isPlainObject(manifest) || !Array.isArray(manifest.declared_contributions)) return [];
  const items = [];
  for (const entry of manifest.declared_contributions) {
    if (!isPlainObject(entry) || typeof entry.kind !== "string" || entry.kind.trim() !== "mechanics") continue;
    const id = typeof entry.contribution_id === "string" ? entry.contribution_id.trim() : "";
    const entryPath = typeof entry.entry === "string" ? entry.entry.trim().replace(/\\/g, "/") : "";
    const sha256 = typeof entry.sha256 === "string" ? entry.sha256.trim() : "";
    const hooks = Array.isArray(entry.hooks) ? [...new Set(entry.hooks.map(item => String(item)))].sort() : [];
    const capabilities = Array.isArray(entry.capabilities) ? [...new Set(entry.capabilities.map(item => String(item)))].sort() : [];
    items.push({
      id,
      entry: entryPath,
      sha256,
      api_version: Number.isInteger(entry.api_version) ? entry.api_version : 0,
      hooks,
      capabilities,
    });
  }
  return items.sort((a, b) => a.id.localeCompare(b.id));
}

function mechanicsFingerprintChanged(approved, current) {
  if (!Array.isArray(current) || !current.length) return false;
  if (!Array.isArray(approved) || approved.length !== current.length) return true;
  const normalize = list => list
    .map(item => ({
      id: String(item && item.id || ""),
      entry: String(item && item.entry || ""),
      sha256: String(item && item.sha256 || ""),
      api_version: Number(item && item.api_version || 0),
      hooks: Array.isArray(item && item.hooks) ? [...item.hooks].map(String).sort() : [],
      capabilities: Array.isArray(item && item.capabilities) ? [...item.capabilities].map(String).sort() : [],
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(normalize(approved)) !== JSON.stringify(normalize(current));
}

function summarizeDeclaredContributions(manifest) {
  if (!isPlainObject(manifest) || !Array.isArray(manifest.declared_contributions)) return [];
  const items = [];
  for (const entry of manifest.declared_contributions) {
    if (!isPlainObject(entry)) continue;
    const kind = typeof entry.kind === "string" ? entry.kind.trim() : "";
    const id = typeof entry.contribution_id === "string" ? entry.contribution_id.trim() : "";
    if (!kind || !id) continue;
    const summary = {
      id,
      kind,
      trust_tier: kind === "mechanics" ? "sandbox" : "static",
    };
    if (kind === "mechanics" && typeof entry.entry === "string") {
      summary.entry = entry.entry.trim().replace(/\\/g, "/");
      if (Array.isArray(entry.hooks)) summary.hooks = [...entry.hooks];
    } else if (kind === "views" && Array.isArray(entry.views)) {
      summary.view_count = entry.views.length;
    } else if (kind === "content") {
      if (typeof entry.content_kind === "string") summary.content_kind = entry.content_kind.trim();
      if (typeof entry.directory === "string") summary.directory = entry.directory.trim().replace(/\\/g, "/");
    }
    items.push(summary);
  }
  return items;
}

function nearMissManifestKeys(manifest) {
  if (!isPlainObject(manifest)) return [];
  return Object.keys(manifest).filter(key => NEAR_MISS_MANIFEST_KEYS.has(key)).sort();
}

function validateMechanicsContribution(entry, id) {
  const unknown = Object.keys(entry).filter(key => !MECHANICS_CONTRIBUTION_FIELDS.has(key));
  if (unknown.length) throw new Error(`mechanics 贡献 (${id}) 含未知字段：${unknown[0]}`);
  const entryPath = normalizeSafeRelativePath(entry.entry, { suffix: ".wasm" });
  if (!entryPath) throw new Error(`mechanics 贡献 (${id}) 的 entry 必须是安全的相对 .wasm 路径`);
  const digest = strictString(entry.sha256);
  if (!MECHANICS_SHA256_RE.test(digest)) {
    throw new Error(`mechanics 贡献 (${id}) 的 sha256 必须为 sha256:<64位小写hex> 格式`);
  }
  if (!Number.isInteger(entry.api_version) || entry.api_version !== 1) {
    throw new Error(`mechanics 贡献 (${id}) 的 api_version 必须为 1`);
  }
  if (
    !Array.isArray(entry.hooks)
    || !entry.hooks.length
    || entry.hooks.some(item => !strictString(item) || !MECHANICS_HOOKS.has(item))
    || new Set(entry.hooks).size !== entry.hooks.length
  ) {
    throw new Error(`mechanics 贡献 (${id}) 的 hooks 必须是非空、无重复的已知 hook 列表`);
  }
  if (
    !Array.isArray(entry.capabilities)
    || entry.capabilities.some(item => !strictString(item) || !MECHANICS_CAPABILITIES.has(item))
    || new Set(entry.capabilities).size !== entry.capabilities.length
  ) {
    throw new Error(`mechanics 贡献 (${id}) 的 capabilities 必须是无重复的已知能力列表（rng / state）`);
  }
  if (!Number.isInteger(entry.state_schema_version) || entry.state_schema_version < 1) {
    throw new Error(`mechanics 贡献 (${id}) 的 state_schema_version 必须是正整数`);
  }
  if (entry.limits !== undefined) {
    if (!isPlainObject(entry.limits)) throw new Error(`mechanics 贡献 (${id}) 的 limits 必须是对象`);
    const unknownLimits = Object.keys(entry.limits).filter(key => !MECHANICS_LIMIT_FIELDS.has(key));
    if (unknownLimits.length) throw new Error(`mechanics 贡献 (${id}) 的 limits 含未知字段：${unknownLimits[0]}`);
    if (entry.limits.fuel_per_call !== undefined) {
      const fuel = entry.limits.fuel_per_call;
      if (!Number.isInteger(fuel) || fuel < MECHANICS_FUEL_MIN || fuel > MECHANICS_FUEL_MAX) {
        throw new Error(`mechanics 贡献 (${id}) 的 limits.fuel_per_call 必须为 [${MECHANICS_FUEL_MIN}, ${MECHANICS_FUEL_MAX}] 内的整数`);
      }
    }
    if (entry.limits.timeout_ms !== undefined) {
      const timeout = entry.limits.timeout_ms;
      if (!Number.isInteger(timeout) || timeout < MECHANICS_TIMEOUT_MIN || timeout > MECHANICS_TIMEOUT_MAX) {
        throw new Error(`mechanics 贡献 (${id}) 的 limits.timeout_ms 必须为 [${MECHANICS_TIMEOUT_MIN}, ${MECHANICS_TIMEOUT_MAX}] 内的整数`);
      }
    }
  }
}

function validViewTargetKind(rawKind, pluginId, declaredCustomKinds) {
  const kind = strictString(rawKind);
  if (!kind) return false;
  if (BUILTIN_CONTENT_KINDS.has(kind)) return true;
  if (kind.startsWith("pack:")) {
    const parts = kind.split(":");
    return parts.length === 3 && parts[0] === "pack" && Boolean(pluginId) && parts[1] === pluginId && declaredCustomKinds.has(parts[2]);
  }
  return false;
}

function validateViewsContribution(entry, id, pluginId, declaredCustomKinds) {
  const unknown = Object.keys(entry).filter(key => !VIEWS_CONTRIBUTION_FIELDS.has(key));
  if (unknown.length) throw new Error(`views 贡献 (${id}) 含未知字段：${unknown[0]}`);
  if (!isPlainObject(entry.templates) || !Object.keys(entry.templates).length) {
    throw new Error(`views 贡献 (${id}) 必须提供非空 templates 对象`);
  }
  const templateEntries = Object.entries(entry.templates);
  if (templateEntries.length > MAX_VIEW_TEMPLATES) {
    throw new Error(`views 贡献 (${id}) 的模板数超过上限 (${MAX_VIEW_TEMPLATES})`);
  }
  for (const [templateId, template] of templateEntries) {
    if (!TEMPLATE_ID_RE.test(templateId)) {
      throw new Error(`views 贡献 (${id}) 包含无效的模板 ID：${templateId}`);
    }
    if (!isPlainObject(template)) {
      throw new Error(`views 贡献 (${id}) 的模板 ${templateId} 缺少有效 component 定义`);
    }
    const component = strictString(template.component);
    if (!component || !VIEW_COMPONENTS.has(component)) {
      throw new Error(`views 贡献 (${id}) 的模板 ${templateId} 缺少有效 component 定义：${template.component ?? "<missing>"}`);
    }
  }
  if (!Array.isArray(entry.views) || !entry.views.length) {
    throw new Error(`views 贡献 (${id}) 必须提供非空 views 绑定数组`);
  }
  if (entry.views.length > MAX_VIEW_BINDINGS) {
    throw new Error(`views 贡献 (${id}) 的视图绑定数超过上限 (${MAX_VIEW_BINDINGS})`);
  }
  const seenViewIds = new Set();
  for (const binding of entry.views) {
    if (!isPlainObject(binding)) throw new Error(`views 贡献 (${id}) 的视图绑定项必须是对象`);
    const unknownBinding = Object.keys(binding).filter(key => !VIEW_BINDING_FIELDS.has(key));
    if (unknownBinding.length) throw new Error(`views 贡献 (${id}) 的视图绑定含未知字段：${unknownBinding[0]}`);
    const viewId = strictString(binding.view_id);
    if (!viewId || !VIEW_ID_RE.test(viewId)) throw new Error(`views 贡献 (${id}) 的视图绑定 view_id 无效：${binding.view_id ?? "<missing>"}`);
    if (seenViewIds.has(viewId)) throw new Error(`views 贡献 (${id}) 含重复 view_id：${viewId}`);
    seenViewIds.add(viewId);
    const surface = strictString(binding.surface);
    if (!surface || !VIEW_SURFACES.has(surface)) {
      throw new Error(`views 贡献 (${id}) 的视图 ${viewId} 的 surface 无效：${binding.surface ?? "<missing>"}`);
    }
    if (!isPlainObject(binding.target)) {
      throw new Error(`views 贡献 (${id}) 的视图 ${viewId} 缺少有效 target 对象`);
    }
    const unknownTarget = Object.keys(binding.target).filter(key => !VIEW_TARGET_FIELDS.has(key));
    if (unknownTarget.length) {
      throw new Error(`views 贡献 (${id}) 的视图 ${viewId} 的 target 含未知字段：${unknownTarget[0]}`);
    }
    if (!validViewTargetKind(binding.target.kind, pluginId, declaredCustomKinds)) {
      throw new Error(`views 贡献 (${id}) 的视图 ${viewId} 的 target.kind 无效：${binding.target.kind ?? "<missing>"}`);
    }
    const templateName = strictString(binding.template);
    if (!templateName || !(templateName in entry.templates)) {
      throw new Error(`views 贡献 (${id}) 的视图 ${viewId} 引用了未定义的模板：${binding.template || "<empty>"}`);
    }
    if (binding.visibility !== undefined) {
      const visibility = strictString(binding.visibility);
      if (!visibility || !VIEW_VISIBILITIES.has(visibility)) {
        throw new Error(`views 贡献 (${id}) 的视图 ${viewId} 的 visibility 无效：${binding.visibility}`);
      }
    }
    if (binding.order !== undefined) {
      if (!Number.isInteger(binding.order) || binding.order < MIN_VIEW_ORDER || binding.order > MAX_VIEW_ORDER) {
        throw new Error(`views 贡献 (${id}) 的视图 ${viewId} 的 order 必须是 [${MIN_VIEW_ORDER}, ${MAX_VIEW_ORDER}] 内的整数`);
      }
    }
  }
}

function validateContentContribution(entry, id, seenKinds, seenDirs) {
  const unknown = Object.keys(entry).filter(key => !CONTENT_CONTRIBUTION_FIELDS.has(key));
  if (unknown.length) throw new Error(`content 贡献 (${id}) 含未知字段：${unknown[0]}`);
  const contentKind = strictString(entry.content_kind);
  if (
    !contentKind
    || !CUSTOM_KIND_NAME_RE.test(contentKind)
    || BUILTIN_CONTENT_KINDS.has(contentKind)
    || RESERVED_CUSTOM_KIND_NAMES.has(contentKind)
  ) {
    throw new Error(`content 贡献 (${id}) 的 content_kind 无效或与内置类型冲突：${entry.content_kind ?? "<missing>"}`);
  }
  if (seenKinds.has(contentKind)) throw new Error(`content 贡献 (${id}) 重复声明了 content_kind：${contentKind}`);
  seenKinds.add(contentKind);
  const schemaVersion = entry.schema_version === undefined ? 1 : entry.schema_version;
  if (!Number.isInteger(schemaVersion) || schemaVersion !== 1) {
    throw new Error(`content 贡献 (${id}) 的 schema_version 必须为 1`);
  }
  if (!Array.isArray(entry.keys) || !entry.keys.length || entry.keys.length > MAX_CONTENT_KEYS) {
    throw new Error(`content 贡献 (${id}) 的 keys 必须是 1-${MAX_CONTENT_KEYS} 项的字符串数组`);
  }
  const keySet = new Set();
  for (const key of entry.keys) {
    const cleanKey = strictString(key);
    if (!cleanKey || !RECORD_KEY_RE.test(cleanKey) || RESERVED_RECORD_KEYS.has(cleanKey) || keySet.has(cleanKey)) {
      throw new Error(`content 贡献 (${id}) 的 keys 包含无效、保留或重复键名：${key}`);
    }
    keySet.add(cleanKey);
  }
  if (!Array.isArray(entry.required_keys) || !entry.required_keys.length) {
    throw new Error(`content 贡献 (${id}) 必须提供非空 required_keys 数组`);
  }
  const reqSet = new Set();
  for (const key of entry.required_keys) {
    const cleanKey = strictString(key);
    if (!cleanKey || !keySet.has(cleanKey) || reqSet.has(cleanKey)) {
      throw new Error(`content 贡献 (${id}) 的 required_keys 必须是 keys 中无重复的子集：${key}`);
    }
    reqSet.add(cleanKey);
  }
  const idField = strictString(entry.record_id_field);
  if (!idField || !RECORD_KEY_RE.test(idField) || RESERVED_RECORD_KEYS.has(idField) || !keySet.has(idField) || !reqSet.has(idField)) {
    throw new Error(`content 贡献 (${id}) 的 record_id_field 必须同时出现在 keys 与 required_keys 中`);
  }
  if (entry.enums !== undefined) {
    if (!isPlainObject(entry.enums)) throw new Error(`content 贡献 (${id}) 的 enums 必须是对象`);
    for (const [enumKey, values] of Object.entries(entry.enums)) {
      if (!keySet.has(enumKey)) throw new Error(`content 贡献 (${id}) 的 enums 键未在 keys 中声明：${enumKey}`);
      if (
        !Array.isArray(values)
        || !values.length
        || values.length > MAX_CONTENT_ENUM_VALUES
        || new Set(values).size !== values.length
        || values.some(item => !strictString(item) || item.length > MAX_CONTENT_ENUM_VALUE_CHARS)
      ) {
        throw new Error(`content 贡献 (${id}) 的 enums.${enumKey} 必须是 1-${MAX_CONTENT_ENUM_VALUES} 项无重复非空短字符串数组`);
      }
    }
  }
  if (entry.ref_fields !== undefined) {
    if (
      !Array.isArray(entry.ref_fields)
      || entry.ref_fields.length > MAX_CONTENT_REF_FIELDS
      || new Set(entry.ref_fields).size !== entry.ref_fields.length
      || entry.ref_fields.some(item => !strictString(item) || !keySet.has(item))
    ) {
      throw new Error(`content 贡献 (${id}) 的 ref_fields 必须是最多 ${MAX_CONTENT_REF_FIELDS} 项且属于 keys 的无重复数组`);
    }
  }
  const directory = normalizeSafeRelativePath(entry.directory);
  if (!directory) throw new Error(`content 贡献 (${id}) 的 directory 必须是安全的相对目录路径`);
  if (seenDirs.has(directory)) throw new Error(`content 贡献 (${id}) 重复声明了目录：${directory}`);
  seenDirs.add(directory);
}

function validateDeclaredContributions(manifest) {
  const raw = manifest.declared_contributions;
  if (raw === undefined) return [];
  if (manifest.plugin_type !== "content-pack") {
    throw new Error(`declared_contributions 仅支持 plugin_type: content-pack（当前：${manifest.plugin_type}）`);
  }
  if (!Array.isArray(raw) || !raw.length || raw.some(item => !isPlainObject(item))) {
    throw new Error("declared_contributions 必须是非空对象数组");
  }
  const pluginId = String(manifest.id || "");
  const declaredCustomKinds = new Set();
  for (const entry of raw) {
    if (strictString(entry.kind) === "content") {
      const ck = strictString(entry.content_kind);
      if (ck) declaredCustomKinds.add(ck);
    }
  }
  const seenIds = new Set();
  const seenContentKinds = new Set();
  const seenContentDirs = new Set();
  for (const entry of raw) {
    const kind = strictString(entry.kind);
    if (!EXPLICIT_CONTENT_PACK_KINDS.has(kind)) {
      throw new Error(`declared_contributions 包含不支持或含首尾空白的贡献类型：${entry.kind || "<missing>"}`);
    }
    const id = strictString(entry.contribution_id);
    if (!CONTRIBUTION_ID_RE.test(id)) {
      throw new Error(`declared_contributions 包含无效的 contribution_id：${entry.contribution_id || "<missing>"}`);
    }
    if (id.startsWith(RESERVED_CONTRIBUTION_ID_PREFIX)) {
      throw new Error(`declared_contributions 不允许使用保留前缀 ${RESERVED_CONTRIBUTION_ID_PREFIX}：${id}`);
    }
    if (seenIds.has(id)) {
      throw new Error(`declared_contributions 包含重复的 contribution_id：${id}`);
    }
    seenIds.add(id);
    if (kind === "mechanics") {
      validateMechanicsContribution(entry, id);
    } else if (kind === "views") {
      validateViewsContribution(entry, id, pluginId, declaredCustomKinds);
    } else if (kind === "content") {
      validateContentContribution(entry, id, seenContentKinds, seenContentDirs);
    }
  }
  return summarizeDeclaredContributions(manifest);
}

function validateSandboxConfigSchema(schema) {
  if (!isPlainObject(schema) || !isPlainObject(schema.properties)) return;
  const enabled = schema.properties.enabled;
  if (!isPlainObject(enabled)) return;
  if (enabled.default !== undefined && enabled.default !== false) {
    throw new Error("沙箱机制插件不得通过 config.schema.json 将 enabled.default 设为自动启用");
  }
}

function validateDeclaredContentPaths(manifest, files) {
  const fileSet = new Set(files.map(item => String(item.path || "").replace(/\\/g, "/")));
  for (const fieldName of ["adventure_packages", "ruleset_catalogs"]) {
    const declared = manifest[fieldName];
    if (declared === undefined) continue;
    const normalized = declared.map(value => String(value).trim().replace(/\\/g, "/"));
    const parents = new Set();
    for (const relative of normalized) {
      const parts = relative.split("/");
      if (!relative || relative.startsWith("/") || parts.includes("..") || parts.includes(".")) {
        throw new Error(`${fieldName} 路径不能是绝对路径或包含 . / ..`);
      }
      const prefix = `${relative}/`;
      if (!files.some(item => String(item.path || "").replace(/\\/g, "/").startsWith(prefix))) {
        throw new Error(`${fieldName} 路径不存在：${relative}`);
      }
      if (fieldName === "adventure_packages" && !fileSet.has(`${relative}/manifest.json`)) {
        throw new Error(`${fieldName} 缺少 manifest.json：${relative}`);
      }
      parents.add(parts.slice(0, -1).join("/"));
    }
    if (parents.size > 1) throw new Error(`${fieldName} 必须共享同一父目录`);
  }
  if (Array.isArray(manifest.declared_contributions)) {
    for (const entry of manifest.declared_contributions) {
      if (!isPlainObject(entry)) continue;
      const id = String(entry.contribution_id || "<unknown>");
      if (entry.kind === "mechanics" && typeof entry.entry === "string") {
        const entryPath = normalizeSafeRelativePath(entry.entry, { suffix: ".wasm" });
        if (!entryPath || !fileSet.has(entryPath)) {
          throw new Error(`mechanics 贡献 (${id}) 声明的入口文件不存在：${entry.entry}`);
        }
      } else if (entry.kind === "content" && typeof entry.directory === "string") {
        const directory = normalizeSafeRelativePath(entry.directory);
        const prefix = `${directory}/`;
        if (!directory || !files.some(item => String(item.path || "").replace(/\\/g, "/").startsWith(prefix))) {
          throw new Error(`content 贡献 (${id}) 声明的目录不存在：${entry.directory}`);
        }
      }
    }
  }
}

function classifyManifest(manifest) {
  const hasEntrypoint = Array.isArray(manifest.entrypoint) && manifest.entrypoint.length > 0;
  if (hasEntrypoint) {
    return {
      riskLevel: "unrestricted-process",
      updatePolicy: "notify",
      summary: "包含可执行进程；以当前操作系统用户权限运行，更新只提醒，不静默安装",
    };
  }
  if (declaredTrustTier(manifest) === "sandbox") {
    return {
      riskLevel: "sandbox",
      updatePolicy: "notify",
      summary: "包含沙箱 WASM 机制（mechanics）；安装后默认停用，启用需用户显式确认，更新只提醒，不静默安装",
    };
  }
  if (DECLARATIVE_TYPES.has(manifest.plugin_type)) {
    const fullStyles = manifest.plugin_type === "theme" && effectivePermissions(manifest).includes("theme.style");
    if (fullStyles) {
      return {
        riskLevel: "declarative",
        updatePolicy: "notify",
        summary: "完整样式表主题；权限不变时只提醒更新，由用户确认后安装",
      };
    }
    return {
      riskLevel: "declarative",
      updatePolicy: "automatic",
      summary: "仅声明数据与资源；权限不扩大时自动检查并提示，由用户确认后更新",
    };
  }
  return {
    riskLevel: "unsupported-runtime",
    updatePolicy: "blocked",
    summary: "当前 DiceFrame 尚未提供此类型所需的安全运行时",
  };
}

function themeContributionDeclared(manifest) {
  const contributes = manifest.contributes;
  if (!contributes || typeof contributes !== "object" || Array.isArray(contributes)) return false;
  for (const key of ["theme", "themes"]) {
    const value = contributes[key];
    if (typeof value === "string" && value.trim()) return true;
    if (
      Array.isArray(value)
      && value.length > 0
      && value.every(item => typeof item === "string" && item.trim())
    ) return true;
  }
  return false;
}

function parseSemver(value) {
  const raw = String(value || "").trim().replace(/^v/i, "");
  const dash = raw.indexOf("-");
  const coreText = dash >= 0 ? raw.slice(0, dash) : raw;
  const preText = dash >= 0 ? raw.slice(dash + 1) : "";
  const core = coreText.split(".").map(part => {
    const parsed = Number.parseInt(part, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });
  const prerelease = preText ? preText.split(".") : [];
  return { core: [core[0] || 0, core[1] || 0, core[2] || 0], prerelease };
}

function compareSemver(leftRaw, rightRaw) {
  const left = parseSemver(leftRaw);
  const right = parseSemver(rightRaw);
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) return left.core[index] > right.core[index] ? 1 : -1;
  }
  const lPre = left.prerelease;
  const rPre = right.prerelease;
  if (!lPre.length && !rPre.length) return 0;
  if (!lPre.length) return 1;
  if (!rPre.length) return -1;
  const len = Math.max(lPre.length, rPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= lPre.length) return -1;
    if (i >= rPre.length) return 1;
    const a = lPre[i];
    const b = rPre[i];
    const aNum = /^\d+$/.test(a);
    const bNum = /^\d+$/.test(b);
    if (aNum && bNum) {
      const diff = Number.parseInt(a, 10) - Number.parseInt(b, 10);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (a !== b) {
      return a > b ? 1 : -1;
    }
  }
  return 0;
}

function versionAtLeast(value, minimum) {
  return compareSemver(value, minimum) >= 0;
}

function validateManifest(manifest, expectedId, repositoryUrl) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("plugin.json 必须是 JSON 对象");
  for (const key of ["schema_version", "id", "name", "version", "description", "plugin_type"]) {
    if (manifest[key] === undefined || manifest[key] === "") throw new Error(`plugin.json 缺少 ${key}`);
  }
  if (manifest.schema_version !== 1) throw new Error("plugin.json.schema_version 必须为 1");
  if (!PLUGIN_ID_RE.test(String(manifest.id))) throw new Error("plugin.json.id 格式无效");
  if (manifest.id !== expectedId) throw new Error(`投稿 ID (${expectedId}) 与 plugin.json.id (${manifest.id}) 不一致`);
  if (!SEMVER_RE.test(String(manifest.version))) throw new Error("plugin.json.version 必须使用三段式版本号，例如 1.0.0");
  if (!PLUGIN_TYPES.has(String(manifest.plugin_type))) throw new Error(`不支持的 plugin_type：${manifest.plugin_type}`);
  if (!INSTALLABLE_TYPES.has(String(manifest.plugin_type))) throw new Error(`plugin_type ${manifest.plugin_type} 仍是预留能力，暂不收录`);
  if (typeof manifest.name !== "string" || !manifest.name.trim()) throw new Error("plugin.json.name 不能为空");
  if (typeof manifest.description !== "string" || !manifest.description.trim()) throw new Error("plugin.json.description 不能为空");
  validateContentManifestFields(manifest);
  validateRulesetRequirements(manifest);
  validateRulesetRuntimeDeclaration(manifest);
  const declaredContributions = validateDeclaredContributions(manifest);
  const contributionKinds = declaredContributionKinds(manifest);
  const hasMechanics = contributionKinds.includes("mechanics");
  const hasViews = contributionKinds.includes("views");
  const capabilities = cleanStringArray(manifest.capabilities, "capabilities");
  const permissions = cleanStringArray(manifest.permissions, "permissions");
  const unknown = permissions.filter(item => !ALLOWED_PERMISSIONS.has(item));
  if (unknown.length) throw new Error(`plugin.json 包含未知权限：${unknown.join(", ")}`);
  if (hasMechanics && !permissions.includes("mechanics.execute")) {
    throw new Error("声明 mechanics 贡献的插件必须在 permissions 中显式声明 mechanics.execute");
  }
  if (permissions.includes("mechanics.execute") && !hasMechanics) {
    throw new Error("mechanics.execute 权限仅适用于声明了 mechanics 贡献的 content-pack");
  }
  if (permissions.includes("theme.style")) {
    if (manifest.plugin_type !== "theme") {
      throw new Error("theme.style 仅适用于 plugin_type: theme 的插件");
    }
    if (typeof manifest.min_app_version !== "string" || !manifest.min_app_version.trim()) {
      throw new Error(`声明 theme.style 的主题必须声明字符串 min_app_version（不低于 ${MIN_THEME_STYLE_VERSION}）`);
    }
    if (
      !SEMVER_RE.test(manifest.min_app_version)
      || !versionAtLeast(manifest.min_app_version, MIN_THEME_STYLE_VERSION)
    ) {
      throw new Error(`theme.style 主题的 min_app_version 必须不低于 ${MIN_THEME_STYLE_VERSION}`);
    }
    if (!themeContributionDeclared(manifest)) {
      throw new Error("声明 theme.style 的主题插件必须在 contributes.theme 中提供主题描述文件");
    }
  } else if (hasMechanics || hasViews) {
    if (typeof manifest.min_app_version !== "string" || !manifest.min_app_version.trim()) {
      throw new Error(`声明 views 或 mechanics 贡献的插件必须声明字符串 min_app_version（不低于 ${MIN_EXPLICIT_CONTRIBUTION_APP_VERSION}）`);
    }
    if (!SEMVER_RE.test(manifest.min_app_version)) {
      throw new Error("plugin.json.min_app_version 必须使用三段式版本号，例如 5.1.0");
    }
    if (!versionAtLeast(manifest.min_app_version, MIN_EXPLICIT_CONTRIBUTION_APP_VERSION)) {
      throw new Error(`声明 views 或 mechanics 贡献的插件要求 min_app_version 不低于 ${MIN_EXPLICIT_CONTRIBUTION_APP_VERSION}（当前：${manifest.min_app_version}）`);
    }
  } else if (manifest.min_app_version !== undefined) {
    if (typeof manifest.min_app_version !== "string" || !SEMVER_RE.test(manifest.min_app_version)) {
      throw new Error("plugin.json.min_app_version 必须使用三段式版本号，例如 4.0.0");
    }
  }
  const risk = classifyManifest(manifest);
  if (risk.updatePolicy === "blocked") throw new Error(risk.summary);
  if (manifest.plugin_type === "ruleset-runtime" && !effectivePermissions(manifest).includes("ruleset.execute")) {
    throw new Error("ruleset-runtime 插件必须声明 ruleset.execute 权限");
  }
  const repository = String(manifest.repository_url || manifest.repositoryUrl || "").replace(/\/$/, "").replace(/\.git$/, "");
  if (repository && repository.toLowerCase() !== repositoryUrl.toLowerCase()) {
    throw new Error("plugin.json 中声明的仓库地址与投稿地址不一致");
  }
  return {
    ...risk,
    capabilities,
    permissions,
    contributionKinds,
    declaredContributions,
    mechanicsFingerprints: mechanicsFingerprints(manifest),
    nearMissKeys: nearMissManifestKeys(manifest),
  };
}

function addedPermissions(approved, current) {
  const baseline = new Set(Array.isArray(approved) ? approved : []);
  return (Array.isArray(current) ? current : []).filter(item => !baseline.has(item));
}

function effectivePermissions(manifest, schema = {}) {
  const declared = Array.isArray(manifest.permissions) ? manifest.permissions.filter(item => String(item || "").trim()) : [];
  if (declared.length) return [...new Set(declared.map(item => String(item).trim()))].sort();
  const inferred = new Set(["plugin.config"]);
  const properties = schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object"
    ? Object.values(schema.properties)
    : [];
  if (properties.some(field => field && typeof field === "object" && (field.ui?.sensitive || field.ui?.control === "secret"))) {
    inferred.add("plugin.secrets");
  }
  if (Array.isArray(manifest.entrypoint) && manifest.entrypoint.length) {
    inferred.add("process.spawn");
    inferred.add("plugin.data");
  }
  if (manifest.plugin_type === "channel-adapter") {
    inferred.add("network.client");
    inferred.add("diceframe.http");
  } else if (manifest.plugin_type === "content-pack") {
    inferred.add("content.read");
    inferred.add("content.import");
    const contributes = manifest.contributes && typeof manifest.contributes === "object"
      ? manifest.contributes
      : {};
    if (Object.keys(contributes).some(key => MAP_CONTRIBUTION_FIELDS.has(key))) inferred.add("map.assets");
    if (declaredContributionKinds(manifest).includes("mechanics")) inferred.add("mechanics.execute");
  } else if (manifest.plugin_type === "theme") {
    inferred.add("theme.tokens");
  } else if (manifest.plugin_type === "voice-pack") {
    inferred.add("voice.assets");
  } else if (manifest.plugin_type === "tool") {
    inferred.add("tool.execute");
  } else if (manifest.plugin_type === "bot-extension") {
    inferred.add("bot.extend");
  } else if (manifest.plugin_type === "ruleset-runtime") {
    inferred.add("ruleset.execute");
  }
  return [...inferred].sort();
}

async function githubApi(apiPath, options = {}) {
  const token = options.token || process.env.GITHUB_TOKEN || "";
  const requestOptions = {
    method: options.method || "GET",
    ...(options.maxBytes ? { redirect: options.redirect || "error", signal: AbortSignal.timeout(20_000) } : {}),
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "diceframe-plugin-registry",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  };
  let response;
  try {
    response = await fetch(`https://api.github.com${apiPath}`, requestOptions);
  } catch (error) {
    if (options.maxBytes) throw new TemporaryCoverError("GitHub cover source unavailable", { cause: error });
    throw error;
  }
  if (options.allow404 && response.status === 404) return null;
  if (!response.ok) {
    if (options.maxBytes) {
      const message = `GitHub API ${response.status}`;
      if (response.status >= 500 || response.status === 429) throw new TemporaryCoverError(message);
      throw new Error(message);
    }
    const text = await response.text();
    throw new Error(`GitHub API ${response.status}: ${text.slice(0, 300)}`);
  }
  if (response.status === 204) return null;
  if (!options.maxBytes) return response.json();
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body || []) {
    total += chunk.byteLength;
    if (total > options.maxBytes) throw new Error("GitHub cover source exceeds response size limit");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
}

async function downloadFileSha256(url, token, maxBytes = 100 * 1024 * 1024) {
  const response = await fetch(url, {
    redirect: "follow",
    headers: {
      Accept: "application/octet-stream",
      "User-Agent": "diceframe-plugin-registry",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error(`下载批准工件失败：HTTP ${response.status}`);
  if (!response.body) throw new Error("下载批准工件失败：响应没有正文");
  const hash = crypto.createHash("sha256");
  const reader = response.body.getReader();
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`批准工件超过 ${maxBytes} 字节上限`);
    }
    hash.update(value);
  }
  return hash.digest("hex");
}

async function getJsonFile(owner, repo, filePath, ref, token) {
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  const data = await githubApi(`/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, { token });
  if (!data || data.type !== "file" || data.encoding !== "base64") throw new Error(`${filePath} 不是普通文件`);
  try {
    return JSON.parse(Buffer.from(data.content, "base64").toString("utf8"));
  } catch (error) {
    throw new Error(`${filePath} 不是有效 JSON：${error.message}`);
  }
}

async function fileExists(owner, repo, filePath, ref, token) {
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  return Boolean(await githubApi(`/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, { token, allow404: true }));
}

async function findLicenseFile(owner, repo, ref, token) {
  for (const name of LICENSE_FILE_NAMES) {
    if (await fileExists(owner, repo, name, ref, token)) return name;
  }
  return "";
}

async function loadReleaseSnapshot(repositoryUrl, expectedId, token) {
  const parsed = normalizeRepositoryUrl(repositoryUrl);
  const repoInfo = await githubApi(`/repos/${parsed.owner}/${parsed.repo}`, { token });
  if (repoInfo.private) throw new Error("插件仓库必须公开");
  if (repoInfo.archived || repoInfo.disabled) throw new Error("插件仓库已归档或禁用");
  const release = await githubApi(`/repos/${parsed.owner}/${parsed.repo}/releases/latest`, { token, allow404: true });
  if (!release || release.draft || release.prerelease) throw new Error("仓库必须先发布一个非草稿、非预发布的 GitHub Release");
  const commit = await githubApi(`/repos/${parsed.owner}/${parsed.repo}/commits/${encodeURIComponent(release.tag_name)}`, { token });
  const manifest = await getJsonFile(parsed.owner, parsed.repo, "plugin.json", commit.sha, token);
  const policy = validateManifest(manifest, expectedId, parsed.url);

  const tree = await githubApi(`/repos/${parsed.owner}/${parsed.repo}/git/trees/${commit.sha}?recursive=1`, { token });
  const rawTree = Array.isArray(tree.tree) ? tree.tree : [];
  const symlinks = rawTree.filter(item => item.mode === "120000").map(item => String(item.path || ""));
  if (symlinks.length) throw new Error(`仓库包含不允许的符号链接：${symlinks.slice(0, 5).join(", ")}`);
  const files = rawTree.filter(item => item.type === "blob");
  if (tree.truncated) throw new Error("插件仓库文件树过大，无法完整审核");
  if (files.length > 2048) throw new Error("插件文件数量超过 2048 个");
  const totalBytes = files.reduce((sum, item) => sum + Number(item.size || 0), 0);
  if (totalBytes > 100 * 1024 * 1024) throw new Error("插件仓库文件总大小超过 100 MB");
  const suspicious = files.map(item => String(item.path || "")).filter(name =>
    /(^|\/)(\.env(?:\.|$)|id_rsa|id_ed25519|secrets?\.json|credentials?\.json)$/i.test(name) ||
    /\.(pem|p12|pfx|key)$/i.test(name)
  );
  if (suspicious.length) throw new Error(`仓库包含疑似秘密文件：${suspicious.slice(0, 5).join(", ")}`);
  validateDeclaredContentPaths(manifest, files);

  if (policy.mechanicsFingerprints && policy.mechanicsFingerprints.length) {
    const fileByPath = new Map(files.map(item => [String(item.path || "").replace(/\\/g, "/"), item]));
    for (const mech of policy.mechanicsFingerprints) {
      const blobEntry = fileByPath.get(mech.entry);
      if (blobEntry && blobEntry.sha) {
        const blob = await githubApi(`/repos/${parsed.owner}/${parsed.repo}/git/blobs/${encodeURIComponent(blobEntry.sha)}`, { token });
        if (!blob || blob.encoding !== "base64" || typeof blob.content !== "string") {
          throw new Error(`mechanics 贡献 (${mech.id}) 的入口文件无法读取：${mech.entry}`);
        }
        const bytes = Buffer.from(blob.content.replace(/\s+/g, ""), "base64");
        const actualDigest = `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
        if (actualDigest !== mech.sha256) {
          throw new Error(`mechanics 贡献 (${mech.id}) 的 sha256 与文件内容不匹配`);
        }
      }
    }
  }

  const configPath = String(manifest.config_schema || "config.schema.json").trim();
  let schema;
  try {
    schema = await getJsonFile(parsed.owner, parsed.repo, configPath, commit.sha, token);
  } catch (error) {
    throw new Error(`plugin.json 指向的配置文件无效：${configPath}；${error.message}`);
  }
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new Error("配置 Schema 必须是 JSON 对象");
  if (policy.riskLevel === "sandbox") validateSandboxConfigSchema(schema);
  policy.permissions = effectivePermissions(manifest, schema);
  const docsPath = String(manifest.docs || "").trim();
  const hasDocs = docsPath
    ? await fileExists(parsed.owner, parsed.repo, docsPath, commit.sha, token)
    : (await fileExists(parsed.owner, parsed.repo, "README_CN.md", commit.sha, token)) ||
      (await fileExists(parsed.owner, parsed.repo, "README.md", commit.sha, token));
  if (!hasDocs) throw new Error("仓库根目录需要 README_CN.md、README.md，或 plugin.json.docs 指向的说明文件");
  const hasLicense = await findLicenseFile(parsed.owner, parsed.repo, commit.sha, token);
  if (!hasLicense) throw new Error("仓库根目录需要 LICENSE、LICENSE.md 或 LICENSE.txt");

  return {
    id: expectedId,
    repositoryUrl: parsed.url,
    owner: parsed.owner,
    repo: parsed.repo,
    branch: repoInfo.default_branch,
    stars: Number(repoInfo.stargazers_count) || 0,
    releaseTag: release.tag_name,
    releaseUrl: release.html_url,
    publishedAt: release.published_at || "",
    commitSha: commit.sha,
    manifest,
    coverBlob: coverBlob(manifest, files),
    ...policy,
  };
}

function warnUndeclaredRuleset(detail, warnings) {
  const manifest = detail.manifest && typeof detail.manifest === "object" ? detail.manifest : {};
  if (manifest.plugin_type !== "content-pack") return;
  if (manifest.system_agnostic === true) return;
  const requires = manifest.requires && typeof manifest.requires === "object"
    ? manifest.requires.rulesets
    : null;
  const labels = Array.isArray(manifest.compatible_rulesets) ? manifest.compatible_rulesets : [];
  if ((Array.isArray(requires) && requires.length > 0) || labels.length > 0) return;
  // 两个字段语义不同，别再笼统地让作者「补 requires」：
  // - requires.rulesets 是运行时硬要求，runtime 未注册时会让发布/安装直接失败；
  // - compatible_rulesets 只是市场归属标签，不要求 runtime 存在（见 diceframe#694）。
  warnings.push(
    `${detail.id}: content-pack 未声明适用规则，在线内容包的规则筛选只能归入「规则未标注」。` +
    "声明方式：" +
    "依赖特定运行时（如 core:dnd2024 或 coc7:advanced）→ requires.rulesets；" +
    '仅标注适用规则 → compatible_rulesets: ["coc7"]；' +
    "与规则无关 → system_agnostic: true",
  );
}

function detailFromSnapshot(entry, snapshot) {
  const added = addedPermissions(entry.approved_permissions, snapshot.permissions);
  const riskChanged = Boolean(entry.risk_level && entry.risk_level !== snapshot.riskLevel);
  const policyTightened = entry.update_policy === "automatic" && snapshot.updatePolicy === "notify";
  const contributionKinds = Array.isArray(snapshot.contributionKinds)
    ? snapshot.contributionKinds
    : declaredContributionKinds(snapshot.manifest);
  const declaredContributions = Array.isArray(snapshot.declaredContributions)
    ? snapshot.declaredContributions
    : summarizeDeclaredContributions(snapshot.manifest);
  const currentMechanics = Array.isArray(snapshot.mechanicsFingerprints)
    ? snapshot.mechanicsFingerprints
    : mechanicsFingerprints(snapshot.manifest);
  const approvedKinds = Array.isArray(entry.approved_contribution_kinds)
    ? entry.approved_contribution_kinds
    : [];
  const addedContributionKinds = contributionKinds.filter(kind => !approvedKinds.includes(kind));
  const mechanicsUpdated = currentMechanics.length > 0 && mechanicsFingerprintChanged(entry.approved_mechanics, currentMechanics);
  const approvalRequired = added.length > 0 || riskChanged || policyTightened || addedContributionKinds.length > 0 || mechanicsUpdated;
  const approvalReasons = [];
  if (added.length > 0) approvalReasons.push(`新增权限：${added.join(", ")}`);
  if (riskChanged) approvalReasons.push(`风险等级变化：${entry.risk_level} -> ${snapshot.riskLevel}`);
  if (policyTightened) approvalReasons.push(`更新策略收紧：${entry.update_policy} -> ${snapshot.updatePolicy}`);
  if (addedContributionKinds.length > 0) approvalReasons.push(`新增贡献能力：${addedContributionKinds.join(", ")}`);
  if (mechanicsUpdated) approvalReasons.push("WASM 机制贡献（entry / sha256 / hooks / capabilities）发生变化");
  const listingStatus = String(entry.listing_status || "approved");
  const listingBlocked = listingStatus !== "approved";
  return {
    id: entry.id,
    name: String(snapshot.manifest.name || entry.id),
    version: String(snapshot.manifest.version || ""),
    description: String(snapshot.manifest.description || ""),
    plugin_type: String(snapshot.manifest.plugin_type || ""),
    repository_url: entry.repository_url,
    branch: snapshot.branch,
    author: snapshot.owner,
    ...(entry.license ? { license: entry.license } : {}),
    stars: snapshot.stars,
    release_tag: snapshot.releaseTag,
    release_url: snapshot.releaseUrl,
    commit_sha: snapshot.commitSha,
    latest: {
      version: String(snapshot.manifest.version || ""),
      release_tag: snapshot.releaseTag,
      release_url: snapshot.releaseUrl,
      commit_sha: snapshot.commitSha,
      published_at: snapshot.publishedAt || "",
      requires_approval: approvalRequired,
    },
    archive_url: `https://github.com/${snapshot.owner}/${snapshot.repo}/archive/${snapshot.commitSha}.zip`,
    distribution: "repository",
    // 待重审时保留已批准风险基线，避免与客户端按 approved_commit 计算的风险基线矛盾。
    risk_level: approvalRequired && entry.risk_level ? entry.risk_level : snapshot.riskLevel,
    update_policy: approvalRequired ? "approval-required" : snapshot.updatePolicy,
    approved_permissions: entry.approved_permissions || [],
    ...(entry.approved_contribution_kinds ? { approved_contribution_kinds: entry.approved_contribution_kinds } : {}),
    ...(entry.approved_mechanics ? { approved_mechanics: entry.approved_mechanics } : {}),
    ...(entry.approved_release_tag ? { approved_release_tag: entry.approved_release_tag } : {}),
    ...(entry.approved_commit ? { approved_commit: entry.approved_commit } : {}),
    ...(entry.approved_archive_url ? { approved_archive_url: entry.approved_archive_url } : {}),
    ...(entry.approved_artifact_sha256 ? { approved_artifact_sha256: entry.approved_artifact_sha256 } : {}),
    ...(contributionKinds.length ? { contribution_kinds: contributionKinds } : {}),
    ...(declaredContributions.length ? { declared_contributions: declaredContributions } : {}),
    listing_status: listingStatus,
    ...(entry.listing_status_reason ? { listing_status_reason: entry.listing_status_reason } : {}),
    ...(entry.listing_status_at ? { listing_status_at: entry.listing_status_at } : {}),
    permission_changes: added,
    permissions: snapshot.permissions,
    capabilities: snapshot.capabilities,
    trust_level: entry.trust_level || "community",
    installable: !approvalRequired && !listingBlocked,
    verification_error: listingBlocked
      ? (listingStatus === "paused" ? `条目已暂停：${entry.listing_status_reason || "未提供原因"}` : `条目已撤回：${entry.listing_status_reason || "未提供原因"}`)
      : (approvalRequired ? `新版本暂停发布待重新审核（${approvalReasons.join("；")}）；批准工件未自动替换，当前冻结安装与更新` : ""),
    manifest: snapshot.manifest,
  };
}

async function generateDetails(entries, token, { root } = {}) {
  const previousCovers = root ? readPreviousCoverIndex(root) : null;
  const details = [];
  const warnings = [];
  for (const entry of entries) {
    if (entry.distribution === "bundled") {
      const listingStatus = String(entry.listing_status || "approved");
      details.push({
        id: entry.id,
        repository_url: entry.repository_url,
        branch: entry.branch || "main",
        plugin_path: entry.plugin_path || "",
        distribution: "bundled",
        risk_level: "bundled",
        update_policy: "application",
        trust_level: "official",
        installable: false,
        verification_error: "此插件随 DiceFrame 提供并跟随主程序更新",
        listing_status: listingStatus,
        ...(entry.listing_status_reason ? { listing_status_reason: entry.listing_status_reason } : {}),
        ...(entry.listing_status_at ? { listing_status_at: entry.listing_status_at } : {}),
        stars: 0,
        manifest: entry.manifest || {},
      });
      continue;
    }
    try {
      const snapshot = await loadReleaseSnapshot(entry.repository_url, entry.id, token);
      const detail = detailFromSnapshot(entry, snapshot);
      if (root) {
        try {
          const digest = await publishReleaseCover(root, detail, snapshot, githubApi, token);
          if (digest) detail.cover_sha256 = digest;
        } catch (error) {
          if (error instanceof TemporaryCoverError) {
            const digest = reusableCoverDigest(root, previousCovers, detail);
            if (digest) {
              detail.cover_sha256 = digest;
              warnings.push(`${detail.id}: 封面暂时无法刷新，保留已批准提交的缩略图`);
            }
          }
          if (!detail.cover_sha256) warnings.push(`${detail.id}: 封面缩略图生成失败`);
        }
      }
      details.push(detail);
      warnUndeclaredRuleset(detail, warnings);
      if (Array.isArray(snapshot.nearMissKeys) && snapshot.nearMissKeys.length) {
        warnings.push(`${detail.id}: manifest 含疑似拼写错误键（${snapshot.nearMissKeys.join(", ")}），如为显式贡献请使用 declared_contributions`);
      }
      if (detail.latest && detail.latest.requires_approval) {
        warnings.push(`${detail.id}: ${detail.verification_error}`);
      }
    } catch (error) {
      warnings.push(`${entry.id}: 同步失败：${error.message}`);
      details.push({
        id: entry.id,
        repository_url: entry.repository_url,
        distribution: "repository",
        risk_level: entry.risk_level || "unknown",
        update_policy: "blocked",
        trust_level: entry.trust_level || "community",
        installable: false,
        verification_error: `同步失败：${error.message}`,
        listing_status: String(entry.listing_status || "approved"),
        ...(entry.listing_status_reason ? { listing_status_reason: entry.listing_status_reason } : {}),
        ...(entry.listing_status_at ? { listing_status_at: entry.listing_status_at } : {}),
        stars: 0,
        manifest: {},
      });
    }
  }
  return { details, warnings };
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}


function validateRegistry(entries, details) {
  if (!Array.isArray(entries) || !Array.isArray(details)) throw new Error("plugins.json 和 plugin_details.json 必须是数组");
  const ids = new Set();
  const repositories = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("plugins.json 条目必须是对象");
    const id = String(entry.id || "");
    if (!PLUGIN_ID_RE.test(id)) throw new Error(`无效插件 ID：${id || "<empty>"}`);
    if (ids.has(id)) throw new Error(`重复插件 ID：${id}`);
    ids.add(id);
    const repository = normalizeRepositoryUrl(entry.repository_url).url.toLowerCase();
    if (repositories.has(repository) && entry.distribution !== "bundled") throw new Error(`重复插件仓库：${entry.repository_url}`);
    repositories.add(repository);
    cleanStringArray(entry.approved_permissions, `${id}.approved_permissions`).forEach(permission => {
      if (!ALLOWED_PERMISSIONS.has(permission)) throw new Error(`${id} 包含未知已批准权限：${permission}`);
    });
    if (entry.approved_commit !== undefined && !/^[0-9a-f]{40}$/.test(String(entry.approved_commit))) {
      throw new Error(`${id}.approved_commit 必须是 40 位小写 commit SHA`);
    }
    if (entry.approved_artifact_sha256 !== undefined && !/^[0-9a-f]{64}$/.test(String(entry.approved_artifact_sha256))) {
      throw new Error(`${id}.approved_artifact_sha256 必须是 64 位小写 SHA-256`);
    }
    if (entry.approved_artifact_sha256 !== undefined && entry.approved_commit === undefined) {
      throw new Error(`${id} 声明 approved_artifact_sha256 时必须同时声明 approved_commit`);
    }
    const distribution = String(entry.distribution || "repository");
    if (!["repository", "bundled"].includes(distribution)) throw new Error(`${id} 的 distribution 无效`);
    const listingStatus = String(entry.listing_status || "approved");
    if (!LISTING_STATUSES.has(listingStatus)) throw new Error(`${id} 的 listing_status 无效`);
    if (listingStatus !== "approved" && !String(entry.listing_status_reason || "").trim()) {
      throw new Error(`${id} 暂停或撤回时必须填写 listing_status_reason`);
    }
    if (distribution === "repository" && !["automatic", "notify"].includes(entry.update_policy)) {
      throw new Error(`${id} 的社区更新策略必须是 automatic 或 notify`);
    }
    if (entry.risk_level !== undefined && !APPROVED_RISK_LEVELS.has(String(entry.risk_level))) {
      throw new Error(`${id} 的 risk_level 无效：${entry.risk_level}`);
    }
    if (
      distribution === "repository"
      && (entry.risk_level === "sandbox" || entry.risk_level === "unrestricted-process")
      && entry.update_policy !== "notify"
    ) {
      throw new Error(`${id} 的风险等级为 ${entry.risk_level}，更新策略必须为 notify`);
    }
    if (entry.approved_contribution_kinds !== undefined) {
      cleanStringArray(entry.approved_contribution_kinds, `${id}.approved_contribution_kinds`).forEach(kind => {
        if (!EXPLICIT_CONTENT_PACK_KINDS.has(kind)) throw new Error(`${id} 包含未知已批准贡献类型：${kind}`);
      });
    }
    if (entry.approved_mechanics !== undefined) {
      if (!Array.isArray(entry.approved_mechanics)) throw new Error(`${id}.approved_mechanics 必须是数组`);
      for (const item of entry.approved_mechanics) {
        if (!isPlainObject(item) || !CONTRIBUTION_ID_RE.test(String(item.id || "")) || !MECHANICS_SHA256_RE.test(String(item.sha256 || ""))) {
          throw new Error(`${id}.approved_mechanics 条目无效`);
        }
      }
    }
  }
  const detailIds = details.map(item => String(item && item.id || ""));
  if (new Set(detailIds).size !== detailIds.length) throw new Error("plugin_details.json 包含重复 ID");
  const missing = [...ids].filter(id => !detailIds.includes(id));
  const extra = detailIds.filter(id => !ids.has(id));
  if (missing.length || extra.length) throw new Error(`索引与详情 ID 不一致；缺少：${missing.join(", ") || "无"}；多余：${extra.join(", ") || "无"}`);
  const detailById = new Map(details.map(item => [String(item.id || ""), item]));
  for (const entry of entries) {
    const detail = detailById.get(String(entry.id));
    for (const fieldName of ["approved_release_tag", "approved_commit", "approved_archive_url", "approved_artifact_sha256", "listing_status", "listing_status_reason", "listing_status_at"]) {
      if (entry[fieldName] !== undefined && detail[fieldName] !== entry[fieldName]) {
        throw new Error(`${entry.id} 的 ${fieldName} 与 plugin_details.json 不一致`);
      }
    }
    for (const jsonField of ["approved_contribution_kinds", "approved_mechanics"]) {
      if (entry[jsonField] !== undefined && JSON.stringify(detail[jsonField]) !== JSON.stringify(entry[jsonField])) {
        throw new Error(`${entry.id} 的 ${jsonField} 与 plugin_details.json 不一致`);
      }
    }
    const listingStatus = String(entry.listing_status || "approved");
    if (String(detail.listing_status || "approved") !== listingStatus) {
      throw new Error(`${entry.id} 的 listing_status 与 plugin_details.json 不一致`);
    }
  }
  return true;
}

module.exports = {
  ALLOWED_PERMISSIONS,
  APPROVED_RISK_LEVELS,
  EXPLICIT_CONTENT_PACK_KINDS,
  LICENSE_FILE_NAMES,
  MIN_EXPLICIT_CONTRIBUTION_APP_VERSION,
  PLUGIN_ID_RE,
  SEMVER_RE,
  addedPermissions,
  classifyManifest,
  compareSemver,
  declaredContributionKinds,
  declaredTrustTier,
  detailFromSnapshot,
  downloadFileSha256,
  effectivePermissions,
  field,
  findLicenseFile,
  generateDetails,
  githubApi,
  loadReleaseSnapshot,
  mechanicsFingerprintChanged,
  mechanicsFingerprints,
  nearMissManifestKeys,
  normalizeRepositoryUrl,
  parseSubmission,
  readJson,
  summarizeDeclaredContributions,
  validateDeclaredContributions,
  validateManifest,
  validateRegistry,
  validateSandboxConfigSchema,
  versionAtLeast,
  LISTING_STATUSES,
  normalizeRulesetLabel,
  rulesetTargets,
  validateContentManifestFields,
  validateDeclaredContentPaths,
  validateRulesetRequirements,
  validateRulesetRuntimeDeclaration,
  warnUndeclaredRuleset,
  writeJson,
};
