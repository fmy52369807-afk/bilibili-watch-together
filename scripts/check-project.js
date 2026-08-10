const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const manifestPath = path.join(root, "extension", "manifest.json");

function fail(message) {
  console.error(`Project check failed: ${message}`);
  process.exitCode = 1;
}

function readManifest() {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    fail(`invalid extension/manifest.json: ${error.message}`);
    return null;
  }

  if (manifest.manifest_version !== 3) fail("extension must use Manifest V3");
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) fail("extension version must use semver-like x.y.z format");
  return manifest;
}

function collectJavaScriptFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectJavaScriptFiles(absolute);
    return entry.name.endsWith(".js") ? [absolute] : [];
  });
}

const manifest = readManifest();
if (manifest) {
  const declaredFiles = [
    ...(manifest.content_scripts || []).flatMap((script) => [...(script.js || []), ...(script.css || [])]),
    manifest.background?.service_worker,
    ...Object.values(manifest.icons || {})
  ].filter(Boolean);

  for (const relative of declaredFiles) {
    if (!fs.existsSync(path.join(root, "extension", relative))) fail(`manifest references missing file: ${relative}`);
  }
}

for (const file of [
  ...collectJavaScriptFiles(path.join(root, "extension")),
  ...collectJavaScriptFiles(path.join(root, "server")),
  ...collectJavaScriptFiles(path.join(root, "test")),
  ...collectJavaScriptFiles(path.join(root, "scripts"))
]) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || `${file} failed syntax check\n`);
    process.exitCode = 1;
  }
}

if (!process.exitCode) console.log("Project checks passed: manifest references and JavaScript syntax are valid.");
