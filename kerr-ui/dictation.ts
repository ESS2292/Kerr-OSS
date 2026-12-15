// Lightweight, store-free dictation hook for Kerr's AskBox, Composer, and Palette.
// Avoids pulling MausBot's 3,251-line StoreProvider or 882 KB locale-en into Kerr's critical boot bundle.
import { useCallback, useEffect, useRef, useState } from "react";
import { useDesktopCapabilities } from "@/components/DesktopCapabilities";

type SpeechBridgeLike = {
  speechStart: () => Promise<unknown>;
  speechStop: () => Promise<unknown>;
  speechFinish?: () => Promise<unknown>;
  onSpeechTranscript: (cb: (line: { text?: string }) => void) => () => void;
  onSpeechEnd: (cb: (end: { code?: number | null; reason?: string; message?: string }) => void) => () => void;
};

type DictationConfig = {
  tts?: { provider?: string; hearWith?: string };
  keys?: Record<string, { configured?: boolean; included?: boolean }>;
  fishAudioConfigured?: boolean;
  deepseekConfigured?: boolean;
  elevenlabsConfigured?: boolean;
  elevenlabsIncluded?: boolean;
};

let cachedConfig: DictationConfig | null = null;
let configPromise: Promise<DictationConfig | null> | null = null;

function loadDictationConfig(): Promise<DictationConfig | null> {
  if (cachedConfig) return Promise.resolve(cachedConfig);
  configPromise ??= fetch("/api/config", { credentials: "same-origin" })
    .then((r) => (r.ok ? (r.json() as Promise<DictationConfig>) : null))
    .then((cfg) => { cachedConfig = cfg; return cfg; })
    .catch(() => null)
    .finally(() => { configPromise = null; });
  return configPromise;
}

function hasServerSpeechKey(config: DictationConfig | null): boolean {
  if (!config) return false;
  const tts = config.tts;
  const ownEleven = Boolean(config.elevenlabsConfigured && !config.elevenlabsIncluded);
  if (tts?.hearWith === "elevenlabs" && ownEleven) return true;
  if (tts?.provider === "deepseek") return Boolean(config.deepseekConfigured);
  return Boolean(config.fishAudioConfigured || ownEleven);
}

function needsServerRecorder(engine: string | undefined, config: DictationConfig | null): boolean {
  if (engine === "fish-audio") return true;
  if (engine === "windows-speech" && hasServerSpeechKey(config)) return true;
  if (config?.tts?.provider === "deepseek") return true;
  if (config?.tts?.hearWith === "elevenlabs" && Boolean(config.elevenlabsConfigured && !config.elevenlabsIncluded)) return true;
  return false;
}

async function resolveSpeechBridge(engine: string | undefined, config: DictationConfig | null): Promise<{ bridge: SpeechBridgeLike | null; clipBased: boolean }> {
  if (needsServerRecorder(engine, config)) {
    const mod = await import("@/lib/fish-speech");
    const isDeepseek = config?.tts?.provider === "deepseek";
    const bridge: SpeechBridgeLike = isDeepseek
      ? {
          ...mod.fishSpeech,
          speechStart: () => mod.fishSpeech.speechStart({ maxMs: 55_000 }),
        }
      : mod.fishSpeech;
    return { bridge, clipBased: true };
  }
  const ogb = typeof window !== "undefined" ? (window.ogb as unknown as SpeechBridgeLike | undefined) : undefined;
  return { bridge: ogb?.speechStart ? ogb : null, clipBased: false };
}

function errorCopy(reason: string | undefined, message: string | undefined): string {
  if (message) return message;
  switch (reason) {
    case "speech-not-authorized": return "Speech permission is turned off in system settings.";
    case "dictation-disabled": return "System dictation is disabled on this computer.";
    case "speech-language-missing": return "No speech recognition language is installed on this computer.";
    default: return "Voice input stopped unexpectedly.";
  }
}

export function useKerrDictation({ draftId, text, onText }: {
  draftId: string;
  text: string;
  onText: (text: string) => void;
}) {
  const { capabilities } = useDesktopCapabilities();
  const [config, setConfig] = useState<DictationConfig | null>(() => cachedConfig);
  const engine = capabilities.dictation.engine;
  const available = capabilities.dictation.available;

  // Only fetch /api/config lazily if the platform's speech engine depends on server keys (fish-audio).
  // Native Windows/macOS dictation is ready immediately with zero boot HTTP traffic.
  useEffect(() => {
    if (!available || engine !== "fish-audio" || cachedConfig) return;
    let alive = true;
    void loadDictationConfig().then((cfg) => { if (alive && cfg) setConfig(cfg); });
    return () => { alive = false; };
  }, [available, engine]);

  const ready = available && (engine !== "fish-audio" || hasServerSpeechKey(config));
  const [recording, setRecording] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const draft = useRef({ id: draftId, text });
  draft.current = { id: draftId, text };
  const session = useRef({ draftId: "", base: "" });
  const cancel = useRef<(() => void) | null>(null);
  const finish = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    cancel.current?.();
    setRecording(false);
  }, []);

  useEffect(() => {
    if (!recording) return;
    if (session.current.draftId !== draftId) {
      setRecording(false);
      return;
    }
    setSpeechError(null);
    const base = session.current.base;
    let lastText = base;
    let active = true;
    let offTranscript: (() => void) | null = null;
    let offEnd: (() => void) | null = null;
    let activeBridge: SpeechBridgeLike | null = null;

    const cancelSession = () => {
      if (!active) return;
      active = false;
      void activeBridge?.speechStop();
      setRecording(false);
    };
    cancel.current = cancelSession;

    void (async () => {
      const cfg = config ?? (await loadDictationConfig());
      if (!active) return;
      const { bridge, clipBased } = await resolveSpeechBridge(engine, cfg);
      if (!active) return;
      if (!bridge) {
        active = false;
        setRecording(false);
        setSpeechError("Voice input is unavailable right now.");
        return;
      }
      activeBridge = bridge;
      finish.current = clipBased && bridge.speechFinish ? () => void bridge.speechFinish?.() : null;
      offTranscript = bridge.onSpeechTranscript((line) => {
        if (!active || draft.current.id !== draftId) return;
        if (draft.current.text !== lastText) {
          cancelSession();
          return;
        }
        if (typeof line.text !== "string" || !line.text.trim()) return;
        lastText = base ? `${base}${/\s$/.test(base) ? "" : " "}${line.text}` : line.text;
        draft.current.text = lastText;
        onText(lastText);
      });
      offEnd = bridge.onSpeechEnd(({ code, reason, message }) => {
        if (!active || draft.current.id !== draftId) return;
        active = false;
        setRecording(false);
        if (code === 2) setSpeechError("Native voice input is unavailable on this computer.");
        else if (code === 1) setSpeechError(errorCopy(reason, message));
      });
      try {
        await bridge.speechStart();
      } catch {
        if (!active) return;
        cancelSession();
        setSpeechError("Voice input could not start.");
      }
    })();

    return () => {
      if (cancel.current === cancelSession) cancel.current = null;
      finish.current = null;
      offTranscript?.();
      offEnd?.();
      if (active) {
        active = false;
        void activeBridge?.speechStop();
      }
    };
  }, [recording, draftId, onText, engine, config]);

  const dismissSpeechError = useCallback(() => setSpeechError(null), []);
  const toggle = useCallback(() => {
    if (!ready) {
      setSpeechError("Voice input is unavailable right now.");
    } else if (recording) {
      if (finish.current) finish.current();
      else stop();
    } else {
      session.current = { draftId, base: text };
      setRecording(true);
    }
  }, [ready, recording, stop, draftId, text]);

  return { recording, ready, speechError, dismissSpeechError, toggle, stop };
}
