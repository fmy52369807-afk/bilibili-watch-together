const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const root = path.resolve(__dirname, "..");
const source = path.join(root, "extension");
const dist = path.join(root, "dist");
const stage = path.join(dist, "extension");
const manifestPath = path.join(source, "manifest.json");

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const archiveTimestamp = new Date("2000-01-01T00:00:00.000Z");
const files = [
  "manifest.json",
  "background.js",
  "content.js",
  "content.css",
  "shared/sync-engine.js",
  "shared/reconnect-policy.js",
  "icons/icon-16.png",
  "icons/icon-32.png",
  "icons/icon-48.png",
  "icons/icon-128.png"
];

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return value >>> 0;
});

function crc32(data) {
  let value = 0xffffffff;
  for (const byte of data) value = (value >>> 8) ^ crcTable[(value ^ byte) & 0xff];
  return (value ^ 0xffffffff) >>> 0;
}

function createDeterministicZip(outputPath, entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const dosDate = ((2000 - 1980) << 9) | (1 << 5) | 1;

  for (const entry of entries) {
    const name = Buffer.from(entry.name.replaceAll("\\", "/"), "utf8");
    const data = fs.readFileSync(entry.path);
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(outputPath, Buffer.concat([...localParts, centralDirectory, end]));
}

fs.rmSync(dist, { recursive: true, force: true });
for (const relative of files) {
  const input = path.join(source, relative);
  if (!fs.existsSync(input)) throw new Error(`Missing extension build file: ${relative}`);
  const output = path.join(stage, relative);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.copyFileSync(input, output);
  fs.utimesSync(output, archiveTimestamp, archiveTimestamp);
}

const archive = path.join(dist, `bilibili-watch-together-v${manifest.version}.zip`);
createDeterministicZip(archive, files.map((relative) => ({ name: relative, path: path.join(stage, relative) })));

const digest = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
fs.writeFileSync(path.join(dist, "build-info.json"), `${JSON.stringify({
  name: manifest.name,
  version: manifest.version,
  archive: path.basename(archive),
  sha256: digest,
  createdAt: new Date().toISOString()
}, null, 2)}\n`);
console.log(`Extension package created: ${archive}`);
console.log(`SHA-256: ${digest}`);
