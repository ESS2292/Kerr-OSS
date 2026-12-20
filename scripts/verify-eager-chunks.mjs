#!/usr/bin/env node
// Startup bundle budget gate: verifies initial JS/CSS assets referenced by dist/index.html stay
// within bounded ceilings so accidental eager imports are caught in CI.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");
const INDEX_HTML = join(DIST_DIR, "index.html");

const MAX_JS_GZIP_KB = Number(process.env.KERR_MAX_ENTRY_JS_GZIP_KB || 450);
const MAX_CSS_GZIP_KB = Number(process.env.KERR_MAX_ENTRY_CSS_GZIP_KB || 80);
const MAX_TOTAL_RAW_KB = Number(process.env.KERR_MAX_ENTRY_TOTAL_RAW_KB || 2048);

if (!existsSync(INDEX_HTML)) {
  console.error(`[verify:chunks] Missing ${INDEX_HTML}. Run \`pnpm build\` first.`);
  process.exit(1);
}

const html = readFileSync(INDEX_HTML, "utf8");
const refs = new Set();
for (const match of html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)) {
  refs.add(match[1]);
}

if (refs.size === 0) {
  console.error("[verify:chunks] No entry JS/CSS assets found in dist/index.html.");
  process.exit(1);
}

let jsRaw = 0;
let jsGzip = 0;
let cssRaw = 0;
let cssGzip = 0;

const rows = [];
for (const ref of [...refs].sort()) {
  const full = join(DIST_DIR, ref.replace(/^\//, ""));
  if (!existsSync(full)) {
    console.error(`[verify:chunks] Referenced asset missing on disk: ${ref}`);
    process.exit(1);
  }
  const buf = readFileSync(full);
  const rawBytes = statSync(full).size;
  const gzipBytes = gzipSync(buf).length;
  if (ref.endsWith(".js")) {
    jsRaw += rawBytes;
    jsGzip += gzipBytes;
  } else {
    cssRaw += rawBytes;
    cssGzip += gzipBytes;
  }
  rows.push({ ref, rawKb: (rawBytes / 1024).toFixed(1), gzipKb: (gzipBytes / 1024).toFixed(1) });
}

const jsGzipKb = jsGzip / 1024;
const cssGzipKb = cssGzip / 1024;
const totalRawKb = (jsRaw + cssRaw) / 1024;

console.log("[verify:chunks] Startup eager assets:");
for (const row of rows) {
  console.log(`  - ${row.ref}: ${row.rawKb} KiB raw (${row.gzipKb} KiB gzip)`);
}
console.log(
  `[verify:chunks] Totals: JS ${jsGzipKb.toFixed(1)}/${MAX_JS_GZIP_KB} KiB gzip, CSS ${cssGzipKb.toFixed(1)}/${MAX_CSS_GZIP_KB} KiB gzip, Total raw ${totalRawKb.toFixed(1)}/${MAX_TOTAL_RAW_KB} KiB`,
);

const failures = [];
if (jsGzipKb > MAX_JS_GZIP_KB) failures.push(`Entry JS gzip (${jsGzipKb.toFixed(1)} KiB) exceeds ${MAX_JS_GZIP_KB} KiB`);
if (cssGzipKb > MAX_CSS_GZIP_KB) failures.push(`Entry CSS gzip (${cssGzipKb.toFixed(1)} KiB) exceeds ${MAX_CSS_GZIP_KB} KiB`);
if (totalRawKb > MAX_TOTAL_RAW_KB) failures.push(`Total raw entry assets (${totalRawKb.toFixed(1)} KiB) exceed ${MAX_TOTAL_RAW_KB} KiB`);

if (failures.length) {
  for (const f of failures) console.error(`[verify:chunks] FAIL: ${f}`);
  process.exit(1);
}
console.log("[verify:chunks] OK");
