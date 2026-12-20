// Ephemeral ring-buffered pub/sub hub for live command & terminal output streams.
// Keeps high-frequency stdout/stderr chunks in bounded memory off SQLite while allowing
// late-joining clients to receive a recent replay snapshot before live streaming.

export type OutputStreamKind = "stdout" | "stderr" | "system";

export type OutputChunk = {
  seq: number;
  at: number;
  stream: OutputStreamKind;
  text: string;
  bytes: number;
};

export type OutputListener = (chunk: OutputChunk) => void;

export type CommandOutputHubOptions = {
  maxBytesPerChannel?: number;
  maxChannels?: number;
};

type ChannelState = {
  chunks: OutputChunk[];
  bytes: number;
  nextSeq: number;
  truncatedBytes: number;
  closed: boolean;
  listeners: Set<OutputListener>;
};

const DEFAULT_MAX_BYTES_PER_CHANNEL = 512 * 1024; // 512 KiB per live command stream
const DEFAULT_MAX_CHANNELS = 64;

export class CommandOutputHub {
  private readonly maxBytesPerChannel: number;
  private readonly maxChannels: number;
  private readonly channels = new Map<string, ChannelState>();

  constructor(options: CommandOutputHubOptions = {}) {
    this.maxBytesPerChannel = Math.max(4096, options.maxBytesPerChannel ?? DEFAULT_MAX_BYTES_PER_CHANNEL);
    this.maxChannels = Math.max(4, options.maxChannels ?? DEFAULT_MAX_CHANNELS);
  }

  private getOrCreate(channelId: string): ChannelState {
    const existing = this.channels.get(channelId);
    if (existing) {
      // Refresh LRU insertion order.
      this.channels.delete(channelId);
      this.channels.set(channelId, existing);
      return existing;
    }
    while (this.channels.size >= this.maxChannels) {
      const oldest = this.channels.keys().next().value;
      if (oldest === undefined) break;
      this.channels.delete(oldest);
    }
    const created: ChannelState = {
      chunks: [],
      bytes: 0,
      nextSeq: 1,
      truncatedBytes: 0,
      closed: false,
      listeners: new Set(),
    };
    this.channels.set(channelId, created);
    return created;
  }

  /** Appends a chunk to the bounded ring buffer and notifies live subscribers. */
  append(channelId: string, text: string, stream: OutputStreamKind = "stdout", at = Date.now()): OutputChunk | null {
    if (!text) return null;
    const state = this.getOrCreate(channelId);
    if (state.closed) return null;

    let slice = text;
    let bytes = Buffer.byteLength(slice, "utf8");
    if (bytes > this.maxBytesPerChannel) {
      // Keep the tail of an oversized single write so the newest output is preserved.
      const buf = Buffer.from(slice, "utf8");
      const trimmed = buf.subarray(buf.length - this.maxBytesPerChannel);
      state.truncatedBytes += buf.length - trimmed.length;
      slice = trimmed.toString("utf8");
      bytes = trimmed.length;
    }

    const chunk: OutputChunk = {
      seq: state.nextSeq++,
      at,
      stream,
      text: slice,
      bytes,
    };
    state.chunks.push(chunk);
    state.bytes += bytes;

    while (state.bytes > this.maxBytesPerChannel && state.chunks.length > 1) {
      const dropped = state.chunks.shift()!;
      state.bytes -= dropped.bytes;
      state.truncatedBytes += dropped.bytes;
    }

    for (const listener of state.listeners) {
      try {
        listener(chunk);
      } catch {
        // Isolate subscriber errors so one broken socket never disrupts other readers.
      }
    }
    return chunk;
  }

  /** Returns buffered chunks (optionally after `afterSeq`) and truncation metadata without mutating state. */
  snapshot(channelId: string, afterSeq = 0): { chunks: OutputChunk[]; truncatedBytes: number; closed: boolean; totalBytes: number } {
    const state = this.channels.get(channelId);
    if (!state) return { chunks: [], truncatedBytes: 0, closed: false, totalBytes: 0 };
    const chunks = afterSeq > 0 ? state.chunks.filter((c) => c.seq > afterSeq) : [...state.chunks];
    return {
      chunks,
      truncatedBytes: state.truncatedBytes,
      closed: state.closed,
      totalBytes: state.bytes,
    };
  }

  /** Subscribes to future chunks on `channelId`; returns an unsubscribe function. */
  subscribe(channelId: string, listener: OutputListener): () => void {
    const state = this.getOrCreate(channelId);
    state.listeners.add(listener);
    return () => {
      state.listeners.delete(listener);
    };
  }

  /** Marks a channel complete and drops listeners while retaining the replay tail until evicted or cleared. */
  close(channelId: string): void {
    const state = this.channels.get(channelId);
    if (!state) return;
    state.closed = true;
    state.listeners.clear();
  }

  clear(channelId: string): void {
    this.channels.delete(channelId);
  }

  stats(): { channels: number; totalBytes: number } {
    let totalBytes = 0;
    for (const ch of this.channels.values()) totalBytes += ch.bytes;
    return { channels: this.channels.size, totalBytes };
  }
}

export const commandOutputHub = new CommandOutputHub();
