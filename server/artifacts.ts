import { fromMarkdown } from "mdast-util-from-markdown";
import type { BotLibrary } from "../shared/bot-library.ts";
import { windowsPathDestinations } from "../shared/markdown-windows-paths.ts";
import { redactSecretsInText } from "../shared/redact.ts";

export type ArtifactKind = "image" | "file" | "link";

export interface ArtifactItem {
  id: string;
  botId: string;
  threadId: string;
  messageId: string;
  at: number;
  kind: ArtifactKind;
  title: string;
  path?: string;
  url?: string;
  reference?: true;
}

export interface WebReply {
  threadId: string;
  messageId: string;
  at: number;
  text?: unknown;
  attachments?: unknown;
}

type MarkdownNode = { type: string; url?: string; identifier?: string; children?: MarkdownNode[] };

function markdownLinks(text: string): Array<{ href: string; image: boolean }> {
  const tree: MarkdownNode = fromMarkdown(text, { mdastExtensions: [windowsPathDestinations] });
  const definitions = new Map<string, string>();
  const links: MarkdownNode[] = [];
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === "definition" && node.identifier && node.url && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    else if (node.type === "link" || node.type === "linkReference") links.push(node);
    if (node.children) pending.push(...node.children);
  }
  return links.map((node) => {
    const href = node.url ?? (node.identifier ? definitions.get(node.identifier) : undefined);
    const image = Boolean(node.children?.some((child) => child.type === "image" || child.type === "imageReference"));
    return href ? { href, image } : null;
  }).filter((link): link is { href: string; image: boolean } => Boolean(link));
}

/** Web links in a reply, excluding images, anchors, mail and local file links. */
function galleryUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return false;
    if (url.hostname === "connect.composio.dev" || /(?:^|\/)(?:oauth2?|authorize|device-login)(?:\/|$)/i.test(url.pathname)) return false;
    const fields = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()];
    if (fields.some(key => /^(?:access[_-]?token|token|refresh[_-]?token|api[_-]?key|key|code|signature|sig|x-amz-signature|state|password)$/i.test(key))) return false;
    return redactSecretsInText(raw) === raw;
  } catch {
    return false;
  }
}

export function replyWebLinks(text: string): string[] {
  const links = markdownLinks(text)
    .filter((link) => !link.image && galleryUrl(link.href))
    .map((link) => link.href);
  return [...new Set(links)];
}

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|bmp|tiff?|svg)$/i;

export function artifactKindForPath(path: string, attachmentKind?: string): Exclude<ArtifactKind, "link"> {
  return attachmentKind === "image" || IMAGE_EXT.test(path) ? "image" : "file";
}

function fileName(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  return clean.slice(Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\")) + 1) || clean;
}

function webTitle(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

function idOf(item: Omit<ArtifactItem, "id">): string {
  return `${item.kind}:${item.botId}:${item.threadId}:${item.messageId}:${item.path ?? item.url ?? item.title}`;
}

function parseAttachments(raw: unknown): Array<{ path: string; kind?: string; name?: string }> {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry: { path?: unknown; kind?: unknown; name?: unknown }) => typeof entry?.path === "string" && entry.path
    ? [{ path: entry.path, ...(typeof entry.kind === "string" ? { kind: entry.kind } : {}), ...(typeof entry.name === "string" && entry.name ? { name: entry.name } : {}) }]
    : []);
}

/** Normalizes the existing Library rows plus web links into one gallery list. */
export function artifactItems(input: { botId: string; library: BotLibrary; webReplies?: readonly WebReply[] }): ArtifactItem[] {
  const items: ArtifactItem[] = [];
  const add = (item: Omit<ArtifactItem, "id">) => items.push({ ...item, id: idOf(item) });
  for (const page of input.library.pages) {
    if (!galleryUrl(page.url)) continue;
    add({ botId: input.botId, threadId: page.threadId, messageId: page.messageId, at: page.at, kind: "link", title: page.title, url: page.url });
  }
  for (const app of input.library.apps) {
    add({ botId: input.botId, threadId: app.threadId, messageId: app.messageId, at: app.at, kind: "link", title: app.title });
  }
  for (const file of input.library.files) {
    for (const path of file.links) {
      add({ botId: input.botId, threadId: file.threadId, messageId: file.messageId, at: file.at, kind: artifactKindForPath(path), title: fileName(path), path });
    }
    for (const attachment of file.attachments) {
      add({
        botId: input.botId,
        threadId: file.threadId,
        messageId: file.messageId,
        at: file.at,
        kind: artifactKindForPath(attachment.path, attachment.kind),
        title: attachment.name || fileName(attachment.path),
        path: attachment.path,
      });
    }
  }
  for (const reply of input.webReplies ?? []) {
    for (const attachment of parseAttachments(reply.attachments)) {
      add({
        botId: input.botId,
        threadId: reply.threadId,
        messageId: reply.messageId,
        at: reply.at,
        kind: artifactKindForPath(attachment.path, attachment.kind),
        title: attachment.name || fileName(attachment.path),
        path: attachment.path,
      });
    }
    if (typeof reply.text !== "string") continue;
    for (const url of replyWebLinks(reply.text)) {
      add({ botId: input.botId, threadId: reply.threadId, messageId: reply.messageId, at: reply.at, kind: "link", title: webTitle(url), url, reference: true });
    }
  }
  const seen = new Set<string>();
  return items
    .sort((a, b) => b.at - a.at)
    .filter((item) => {
      const key = item.kind === "link" && item.url ? `url:${item.url}` : item.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
