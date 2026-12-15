// Handoff packets: what one agent hands another across a department boundary, versioned so the receiver sees what
// changed since the last packet on the same thread (including source-message revisions and active cancellations)
// and which decisions it must keep. A returned packet stays with its author until a revised one is delivered;
// delivering the same packet twice records it once.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readThreadDecisions } from "./intent-ledger.ts";

export type PacketStatus = "pending" | "acknowledged" | "returned";
export type Packet = {
  id: string;
  at: number;
  from: string;
  to: string;
  thread: string;
  revision: number;
  scope: string;
  constraints: string[];
  pinned: string[];
  /** Active cancelled instructions carried across worker boundaries (Proposal 09). */
  cancellations?: string[];
  /** Explicit dependent work items affected by this packet or source update (Proposal 10). */
  affectedWork?: string[];
  source: string;
  status: PacketStatus;
  returnNote?: string;
  acknowledgedAt?: number;
  acknowledgedBy?: string;
  acknowledgedRevision?: number;
  contentHash: string;
};

export type SourceDiff = {
  before: string;
  after: string;
  beforeRevision?: number;
  afterRevision?: number;
  addedLines: string[];
  removedLines: string[];
  affectedWork: string[];
};

export type PacketDiff = {
  added: string[];
  removed: string[];
  pinnedAdded: string[];
  pinnedRemoved: string[];
  scope: { before: string; after: string } | null;
  /** Populated whenever the source message changed between revisions, even if scope/constraints/pins stayed identical (Proposal 10). */
  source?: SourceDiff;
  cancellationsAdded?: string[];
  cancellationsRemoved?: string[];
};

export type SourceRevisionEntry = {
  revision: number;
  at: number;
  source: string;
  scope: string;
};

const file = (dir: string) => join(dir, "kerr", "handoff-packets.jsonl");
const lines = (list: unknown, max: number) => (Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 300)).filter(Boolean).slice(0, max) : []);

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function splitNonEmptyLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function readPackets(dir: string): Packet[] {
  if (!existsSync(file(dir))) return [];
  return readFileSync(file(dir), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Packet]; } catch { return []; } });
}

function writeAll(dir: string, packets: Packet[]): void {
  writeFileSync(file(dir), packets.map((p) => JSON.stringify(p)).join("\n") + (packets.length ? "\n" : ""));
}

type DiffablePacket = Pick<Packet, "scope" | "constraints" | "pinned"> & {
  source?: string;
  revision?: number;
  cancellations?: string[];
  affectedWork?: string[];
};

export function diffPackets(prev: DiffablePacket | null, next: DiffablePacket): PacketDiff {
  const before = new Set(prev?.constraints ?? []);
  const after = new Set(next.constraints);
  const pinBefore = new Set(prev?.pinned ?? []);
  const pinAfter = new Set(next.pinned);

  const prevSource = prev?.source ?? "";
  const nextSource = next.source ?? "";
  const sourceChanged = prev !== null && prevSource !== nextSource;

  let source: SourceDiff | undefined;
  if (sourceChanged) {
    const beforeLines = splitNonEmptyLines(prevSource);
    const afterLines = splitNonEmptyLines(nextSource);
    const beforeSet = new Set(beforeLines);
    const afterSet = new Set(afterLines);
    const affected = next.affectedWork && next.affectedWork.length > 0
      ? [...next.affectedWork]
      : [next.scope, ...next.constraints.slice(0, 4)].filter(Boolean);
    source = {
      before: prevSource,
      after: nextSource,
      ...(typeof prev.revision === "number" ? { beforeRevision: prev.revision } : {}),
      ...(typeof next.revision === "number" ? { afterRevision: next.revision } : {}),
      addedLines: afterLines.filter((line) => !beforeSet.has(line)),
      removedLines: beforeLines.filter((line) => !afterSet.has(line)),
      affectedWork: affected,
    };
  }

  const prevCancels = prev?.cancellations ?? [];
  const nextCancels = next.cancellations ?? [];
  const cancelBefore = new Set(prevCancels);
  const cancelAfter = new Set(nextCancels);
  const cancellationsAdded = nextCancels.filter((c) => !cancelBefore.has(c));
  const cancellationsRemoved = prevCancels.filter((c) => !cancelAfter.has(c));

  return {
    added: next.constraints.filter((c) => !before.has(c)),
    removed: (prev?.constraints ?? []).filter((c) => !after.has(c)),
    pinnedAdded: next.pinned.filter((p) => !pinBefore.has(p)),
    pinnedRemoved: (prev?.pinned ?? []).filter((p) => !pinAfter.has(p)),
    scope: prev && prev.scope !== next.scope ? { before: prev.scope, after: next.scope } : null,
    ...(source ? { source } : {}),
    ...(cancellationsAdded.length > 0 ? { cancellationsAdded } : {}),
    ...(cancellationsRemoved.length > 0 ? { cancellationsRemoved } : {}),
  };
}

export function hasPacketDiff(diff: PacketDiff): boolean {
  return Boolean(
    diff.scope
    || diff.added.length > 0
    || diff.removed.length > 0
    || diff.pinnedAdded.length > 0
    || diff.pinnedRemoved.length > 0
    || diff.source
    || (diff.cancellationsAdded?.length ?? 0) > 0
    || (diff.cancellationsRemoved?.length ?? 0) > 0,
  );
}

/** The packet before this one on the same thread between the same agents, if any. */
export function previousPacket(packets: readonly Packet[], p: Packet): Packet | null {
  return packets.filter((x) => x.from === p.from && x.to === p.to && x.thread === p.thread && x.revision < p.revision).sort((a, b) => b.revision - a.revision)[0] ?? null;
}

/** All saved source revisions up through `p` on the same thread between the same agents (both revisions preserved). */
export function sourceRevisions(packets: readonly Packet[], p: Packet): SourceRevisionEntry[] {
  return packets
    .filter((x) => x.from === p.from && x.to === p.to && x.thread === p.thread && x.revision <= p.revision)
    .sort((a, b) => a.revision - b.revision)
    .map((x) => ({ revision: x.revision, at: x.at, source: x.source, scope: x.scope }));
}

export function deliverPacket(dir: string, input: unknown, agents: readonly string[], now = Date.now()): { ok: true; packet: Packet; duplicate: boolean } | { ok: false; error: string } {
  const i = input as Partial<Record<keyof Packet, unknown>> | null;
  if (typeof i?.from !== "string" || typeof i.to !== "string" || !agents.includes(i.from) || !agents.includes(i.to) || i.from === i.to) return { ok: false, error: "from and to must be two different agents" };
  const scope = typeof i.scope === "string" ? i.scope.trim().slice(0, 500) : "";
  if (!scope) return { ok: false, error: "A handoff needs a scope" };
  const thread = typeof i.thread === "string" ? i.thread.slice(0, 80) : "";

  // Carry forward active thread cancellations automatically so switched workers never miss a cancelled instruction.
  const threadCancels = thread
    ? readThreadDecisions(dir, thread)
      .filter((rec) => rec.active && rec.kind === "cancellation")
      .map((rec) => rec.text)
    : [];
  const mergedCancels = [...new Set([...lines(i.cancellations, 20), ...threadCancels])].slice(0, 20);
  const affectedWork = lines(i.affectedWork, 10);

  const body = {
    scope,
    constraints: lines(i.constraints, 30),
    pinned: lines(i.pinned, 20),
    ...(mergedCancels.length > 0 ? { cancellations: mergedCancels } : {}),
    ...(affectedWork.length > 0 ? { affectedWork } : {}),
    source: typeof i.source === "string" ? i.source.slice(0, 2000) : "",
  };
  const contentHash = hash(JSON.stringify(body));
  const packets = readPackets(dir);
  const same = packets.filter((p) => p.from === i.from && p.to === i.to && p.thread === thread);
  const duplicate = same.find((p) => p.contentHash === contentHash);
  if (duplicate) return { ok: true, packet: duplicate, duplicate: true };
  const packet: Packet = { id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: now, from: i.from, to: i.to, thread, revision: Math.max(0, ...same.map((p) => p.revision)) + 1, ...body, status: "pending", contentHash };
  mkdirSync(join(dir, "kerr"), { recursive: true });
  appendFileSync(file(dir), `${JSON.stringify(packet)}\n`);
  return { ok: true, packet, duplicate: false };
}

export function settlePacket(
  dir: string,
  id: string,
  status: Exclude<PacketStatus, "pending">,
  note = "",
  now = Date.now(),
): Packet | null {
  const packets = readPackets(dir);
  const at = packets.findIndex((p) => p.id === id);
  if (at === -1 || packets[at]!.status !== "pending") return null;
  const prev = packets[at]!;
  const next: Packet = {
    ...prev,
    status,
    ...(status === "returned" ? { returnNote: note.trim().slice(0, 500) } : {}),
    ...(status === "acknowledged" ? { acknowledgedAt: now, acknowledgedBy: prev.to, acknowledgedRevision: prev.revision } : {}),
  };
  packets[at] = next;
  writeAll(dir, packets);
  return next;
}

/** Proposal 10: Verifies whether the downstream worker received and acknowledged the latest source revision. */
export function verifyDownstreamPacketDelivery(
  dir: string,
  thread: string,
  from: string,
  to: string,
): { latest: Packet | null; delivered: boolean; latestRevision: number; acknowledgedRevision: number | null; sourceHistory: SourceRevisionEntry[] } {
  const all = readPackets(dir);
  const chain = all.filter((p) => p.thread === thread && p.from === from && p.to === to).sort((a, b) => a.revision - b.revision);
  const latest = chain.at(-1) ?? null;
  if (!latest) return { latest: null, delivered: false, latestRevision: 0, acknowledgedRevision: null, sourceHistory: [] };
  const acked = [...chain].reverse().find((p) => p.status === "acknowledged");
  return {
    latest,
    delivered: latest.status === "acknowledged" && latest.acknowledgedRevision === latest.revision,
    latestRevision: latest.revision,
    acknowledgedRevision: acked?.acknowledgedRevision ?? (acked ? acked.revision : null),
    sourceHistory: sourceRevisions(all, latest),
  };
}
