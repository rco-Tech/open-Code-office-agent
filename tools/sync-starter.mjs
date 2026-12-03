/**
 * Keep the bundled starter workbook's embedded webextension reference in sync
 * with manifest.xml. Run this after changing the add-in Id or Version.
 *
 *   npm run sync:starter
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync } from "fflate";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "manifest.xml");
const starterPath = path.join(root, "OpenCode Office Agent.xlsx");
const entryName = "xl/webextensions/webextension.xml";

const manifest = fs.readFileSync(manifestPath, "utf8");
const id = manifest.match(/<Id>\s*([^<]+)\s*<\/Id>/i)?.[1]?.trim();
const version = manifest.match(/<Version>\s*([^<]+)\s*<\/Version>/i)?.[1]?.trim();
if (!id || !version) {
  console.error("Could not read <Id> or <Version> from manifest.xml");
  process.exit(1);
}
if (!fs.existsSync(starterPath)) {
  console.error(`Starter workbook not found: ${starterPath}`);
  process.exit(1);
}

const files = unzipSync(new Uint8Array(fs.readFileSync(starterPath)));
const entry = files[entryName];
if (!entry) {
  console.error(`Starter workbook has no ${entryName}`);
  process.exit(1);
}

let xml = new TextDecoder("utf-8").decode(entry);
xml = xml.replace(/(<we:webextension\b[^>]*\bid=")\{[^}]+\}(")/, `$1{${id}}$2`);
xml = xml.replace(/(<we:reference\b[^>]*\bid=")[^"]+(")/, `$1${id}$2`);
xml = xml.replace(/(<we:reference\b[^>]*\bversion=")[^"]+(")/, `$1${version}$2`);
files[entryName] = new TextEncoder().encode(xml);

fs.writeFileSync(starterPath, zipSync(files, { level: 6 }));
console.log(`Synced ${path.basename(starterPath)} to ${id} v${version}`);
