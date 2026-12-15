// "Share as web page": any of Kerr's Markdown exports (a chat, a Code session, a crew job) as one self-contained HTML
// file. No hosting and no link: the file opens in any browser, offline, and can be emailed, attached or put on any
// site. Raw HTML in the Markdown is shown as text, never run (react-markdown without rehype-raw), so a shared page
// can't carry script from an agent's answer.
import { createElement } from "react";

const CSS = `
:root{color-scheme:light dark;--bg:#fbfaf8;--fg:#1c1b1a;--muted:#6b6862;--line:#e4e1db;--code:#f1eee9;--accent:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--fg:#ecebe8;--muted:#9a978f;--line:#2a2927;--code:#1d1c1b;--accent:#ff6b5e}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:56px 24px 80px}
h1{font-size:2rem;line-height:1.2;margin:0 0 .4em;letter-spacing:-.01em}
h2{font-size:1.3rem;margin:2.2em 0 .6em;padding-top:1.2em;border-top:1px solid var(--line)}
h3{font-size:1.05rem;margin:1.8em 0 .4em}
p,ul,ol,blockquote,pre,table{margin:0 0 1em}
em{color:var(--muted)}
a{color:var(--accent)}
blockquote{margin-left:0;padding:.2em 1em;border-left:3px solid var(--line);color:var(--muted)}
code{font:.9em/1.5 ui-monospace,"Cascadia Code",Consolas,monospace;background:var(--code);padding:.1em .35em;border-radius:4px}
pre{background:var(--code);padding:14px 16px;border-radius:8px;overflow:auto}
pre code{background:none;padding:0}
table{border-collapse:collapse;width:100%;font-size:.95em}
th,td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}
img{max-width:100%}
footer{max-width:760px;margin:0 auto;padding:0 24px 48px;color:var(--muted);font-size:.85rem}
`.trim();

export const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The whole page, ready to save as .html. */
export async function sharePage(title: string, markdown: string): Promise<string> {
  const [{ renderToStaticMarkup }, { default: Markdown }, { default: remarkGfm }] = await Promise.all([
    import("react-dom/server"),
    import("react-markdown"),
    import("remark-gfm"),
  ]);
  const body = renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm] }, markdown));
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="generator" content="Kerr">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${CSS}</style>`,
    "</head>",
    "<body>",
    `<main>${body}</main>`,
    "<footer>Made with Kerr</footer>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** Builds the page and saves it through the browser's download, e.g. "my-chat.html". */
export async function downloadPage(fileName: string, title: string, markdown: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([await sharePage(title, markdown)], { type: "text/html" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pageName(markdownName: string): string {
  return markdownName.replace(/\.md$/i, "") + ".html";
}
