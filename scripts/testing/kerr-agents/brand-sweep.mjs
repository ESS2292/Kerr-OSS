// Branding sweep for Kerr's views: nothing visible may name MausBot or OpenMausBot, OpenCode is allowed only in the
// engine's own data shown in Code settings, and MausBot's promo components (announcements, what's new, welcome, cloud and model
// offers, "move" notices) must not be on screen. Returns the hits so the caller can fail with them.
const BRAND = /open\s*maus\s*bot|maus\s*bot/i;
const OPENCODE = /open\s*code/i;
const PROMOS = [
  "[data-announcement-label]", "[data-whats-new]", "[data-mausbot-welcome]", "[data-boat-offer]", "[data-modelgo-sponsor]",
  "[data-account-move]", "[data-cloud-send-strip]", "[data-bot-move-line]",
];

export async function brandSweep(page, where) {
  return page.evaluate(({ brand, opencode, promos, where }) => {
    const hits = [];
    const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
    const allowedOpencode = () => false;
    // The engine import (Settings › Engines and billing) names OpenMausBot on purpose (the other app it imports from); the test fixture's data folder is
    // named openmausbot-verify-* by the shared verification harness (Kerr's own folder on a PC is ~/.kerr).
    const sourceApp = (el) => Boolean(el.closest("[data-kerr-source-app]"));
    const clean = (text) => text.replace(/\S*openmausbot-verify[^\s"']*/gi, "");
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? "";
      const el = n.parentElement;
      if (!el || !visible(el) || el.closest("script, style, textarea")) continue;
      if (new RegExp(brand, "i").test(clean(text)) && !sourceApp(el)) hits.push(`${where}: text "${text.trim().slice(0, 80)}"`);
      else if (new RegExp(opencode, "i").test(text) && !allowedOpencode(el) && !sourceApp(el)) hits.push(`${where}: text "${text.trim().slice(0, 80)}"`);
    }
    for (const el of document.querySelectorAll("[title], [aria-label], [placeholder], img[alt]")) {
      if (!visible(el)) continue;
      for (const attr of ["title", "aria-label", "placeholder", "alt"]) {
        const v = clean(el.getAttribute(attr) ?? "");
        if (new RegExp(brand, "i").test(v) || (new RegExp(opencode, "i").test(v) && !allowedOpencode(el))) hits.push(`${where}: ${attr} "${v.slice(0, 80)}"`);
      }
    }
    for (const sel of promos) for (const el of document.querySelectorAll(sel)) if (visible(el)) hits.push(`${where}: promo ${sel}`);
    if (/maus\s*bot/i.test(document.title)) hits.push(`${where}: window title "${document.title}"`);
    return hits;
  }, { brand: BRAND.source, opencode: OPENCODE.source, promos: PROMOS, where });
}
