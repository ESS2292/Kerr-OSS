#!/usr/bin/env node
// Startup bundle budget gate: verifies initial JS/CSS assets referenced by dist/kerr.html and
// dist/index.html stay within tight ceilings and never eagerly preload the 880 KiB locale-en chunk.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");

const BUDGETS = [
  {
    name: "kerr.html",
    maxJsGzipKb: Number(process.env.KERR_MAX_KERR_JS_GZIP_KB || 160),
    maxCssGzipKb: Number(process.env.KERR_MAX_KERR_CSS_GZIP_KB || 110),
    maxTotalRawKb: Number(process.env.KERR_MAX_KERR_TOTAL_RAW_KB || 1100),
  },
  {
    name: "index.html",
    maxJsGzipKb: Number(process.env.KERR_MAX_ENTRY_JS_GZIP_KB || 230),
    maxCssGzipKb: Number(process.env.KERR_MAX_ENTRY_CSS_GZIP_KB || 80),
    maxTotalRawKb: Number(process.env.KERR_MAX_ENTRY_TOTAL_RAW_KB || 1150),
  },
];

const failures = [];

for (const entry of BUDGETS) {
  const htmlPath = join(DIST_DIR, entry.name);
  if (!existsSync(htmlPath)) {
    failures.push(`Missing ${htmlPath}. Run \`pnpm build\` first.`);
    continue;
  }
  const html = readFileSync(htmlPath, "utf8");
  const refs = new Set();
  for (const match of html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)) {
    refs.add(match[1]);
  }
  if (refs.size === 0) {
    failures.push(`No entry JS/CSS assets found in dist/${entry.name}.`);
    continue;
  }

  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;

  console.log(`[verify:chunks] ${entry.name} startup eager assets:`);
  for (const ref of [...refs].sort()) {
    if (/locale-en/i.test(ref)) {
      failures.push(`${entry.name} eagerly preloads ${ref} (locale-en must remain lazy-loaded)`);
    }
    const full = join(DIST_DIR, ref.replace(/^\//, ""));
    if (!existsSync(full)) {
      failures.push(`Referenced asset missing on disk (${entry.name}): ${ref}`);
      continue;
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
    console.log(`  - ${ref}: ${(rawBytes / 1024).toFixed(1)} KiB raw (${(gzipBytes / 1024).toFixed(1)} KiB gzip)`);
  }

  const jsGzipKb = jsGzip / 1024;
  const cssGzipKb = cssGzip / 1024;
  const totalRawKb = (jsRaw + cssRaw) / 1024;
  console.log(
    `[verify:chunks] ${entry.name} totals: JS ${jsGzipKb.toFixed(1)}/${entry.maxJsGzipKb} KiB gzip, CSS ${cssGzipKb.toFixed(1)}/${entry.maxCssGzipKb} KiB gzip, Total raw ${totalRawKb.toFixed(1)}/${entry.maxTotalRawKb} KiB`,
  );

  if (jsGzipKb > entry.maxJsGzipKb) failures.push(`${entry.name} JS gzip (${jsGzipKb.toFixed(1)} KiB) exceeds ${entry.maxJsGzipKb} KiB`);
  if (cssGzipKb > entry.maxCssGzipKb) failures.push(`${entry.name} CSS gzip (${cssGzipKb.toFixed(1)} KiB) exceeds ${entry.maxCssGzipKb} KiB`);
  if (totalRawKb > entry.maxTotalRawKb) failures.push(`${entry.name} total raw (${totalRawKb.toFixed(1)} KiB) exceeds ${entry.maxTotalRawKb} KiB`);
}

if (failures.length) {
  for (const f of failures) console.error(`[verify:chunks] FAIL: ${f}`);
  process.exit(1);
}
console.log("[verify:chunks] OK");
