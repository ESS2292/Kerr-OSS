// Zero-key browser speech synthesis controller for reading Kerr briefings and Chats verdicts aloud.
import { useEffect, useState } from "react";

let activeId: string | null = null;
const listeners = new Set<(id: string | null) => void>();

function emit(): void {
  for (const fn of listeners) fn(activeId);
}

export function speechAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined";
}

/** Strips Markdown syntax so spoken summaries and verdicts sound natural. */
export function stripMarkdownForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " code block omitted. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[W\d+\]/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[*_~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4_000);
}

export function stopSpeaking(): void {
  if (speechAvailable()) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
  if (activeId !== null) {
    activeId = null;
    emit();
  }
}

export function speakText(id: string, markdown: string): boolean {
  if (!speechAvailable()) return false;
  if (activeId === id) {
    stopSpeaking();
    return false;
  }
  const clean = stripMarkdownForSpeech(markdown);
  if (!clean) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.rate = 1.04;
    utter.onend = () => {
      if (activeId === id) { activeId = null; emit(); }
    };
    utter.onerror = () => {
      if (activeId === id) { activeId = null; emit(); }
    };
    activeId = id;
    emit();
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    activeId = null;
    emit();
    return false;
  }
}

export function useSpeakingId(): string | null {
  const [id, setId] = useState<string | null>(activeId);
  useEffect(() => {
    listeners.add(setId);
    setId(activeId);
    return () => { listeners.delete(setId); };
  }, []);
  return id;
}
