"use strict";

const path = require("path");
const { generateDetails, readJson, writeJson } = require("./registry.cjs");
const { buildCatalog, validateCatalog } = require("./catalog.cjs");
const { buildCoverIndex, validateCoverIndex } = require("./cover-artifacts.cjs");

function findSyncFailures(details) {
  return (Array.isArray(details) ? details : [])
    .filter(item => item && String(item.verification_error || "").startsWith("同步失败："))
    .map(item => `${item.id}: ${item.verification_error}`);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const entries = readJson(path.join(root, "plugins.json"));
  const { details, warnings } = await generateDetails(entries, process.env.GITHUB_TOKEN || "", { root });
  const syncFailures = findSyncFailures(details);
  if (syncFailures.length) {
    throw new Error(`同步未完成，保留现有 plugin_details.json：${syncFailures.join(" | ")}`);
  }
  const catalog = buildCatalog(details);
  const covers = buildCoverIndex(details);
  validateCatalog(catalog, details);
  validateCoverIndex(root, covers, details);
  writeJson(path.join(root, "plugin_details.json"), details);
  writeJson(path.join(root, "catalog.json"), catalog);
  writeJson(path.join(root, "covers", "index.json"), covers);
  for (const warning of warnings) console.warn(`::warning::${warning}`);
  console.log(`Generated ${details.length} plugin detail record(s).`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = { findSyncFailures, main };
