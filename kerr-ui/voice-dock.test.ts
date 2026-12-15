// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceDock } from "./VoiceDock";
import {
  canStartVoice,
  initialVoiceDock,
  voiceDockReducer,
  voicePrompt,
  type VoiceDockState,
} from "./voice-dock";

const mocks = vi.hoisted(() => ({
  dictation: {
    ready: true,
    recording: false,
    speechError: null as string | null,
    onText: (_text: string) => {},
    toggle: vi.fn(),
    stop: vi.fn(),
    dismissSpeechError: vi.fn(),
  },
  speakText: vi.fn(() => false),
  stopSpeaking: vi.fn(),
  useSpeakingId: vi.fn(() => null),
}));

vi.mock("./dictation", () => ({
  useKerrDictation: ({ onText }: { onText: (text: string) => void }) => {
    mocks.dictation.onText = onText;
    return mocks.dictation;
  },
}));

vi.mock("./voice", () => ({
  speakText: mocks.speakText,
  stopSpeaking: mocks.stopSpeaking,
  useSpeakingId: mocks.useSpeakingId,
}));

describe("voice dock state", () => {
  it("tracks the surface and clears transient speech on close", () => {
    const opened = voiceDockReducer(initialVoiceDock, {
      type: "open",
      context: "kerr-ui/VoiceDock.tsx",
      task: "Review the voice flow",
    });
    expect(opened).toMatchObject({
      open: true,
      context: "kerr-ui/VoiceDock.tsx",
      task: "Review the voice flow",
    });

    let active: VoiceDockState = opened;
    active = voiceDockReducer(active, { type: "listening", listening: true });
    active = voiceDockReducer(active, { type: "speaking", speaking: true });
    active = voiceDockReducer(active, { type: "transcript", transcript: "partial words" });
    active = voiceDockReducer(active, { type: "context", context: "kerr-ui" });
    active = voiceDockReducer(active, { type: "task", task: "Review" });

    const closed = voiceDockReducer(active, { type: "close" });
    expect(closed).toEqual({
      ...active,
      open: false,
      listening: false,
      speaking: false,
      transcript: "",
    });
    expect(active).toMatchObject({ open: true, listening: true, speaking: true, transcript: "partial words" });
  });
});

describe("voice prompts", () => {
  it("returns empty for blank speech and trims surrounding whitespace", () => {
    expect(voicePrompt(" \n\t ", "context")).toBe("");
    expect(voicePrompt("  hello  ", "   ")).toBe("hello");
  });

  it("keeps context with the request and caps the prompt at 4000 characters", () => {
    expect(voicePrompt(" question ", " current file ")).toBe("current file\n\nquestion");
    const prompt = voicePrompt("x".repeat(4_500), "context");
    expect(prompt).toHaveLength(4_000);
    expect(prompt.startsWith("context\n\n")).toBe(true);
    expect(prompt.endsWith("x")).toBe(true);
  });
});

describe("microphone arbitration", () => {
  it("allows the current owner or any named requester when unowned", () => {
    expect(canStartVoice(null, "voice-dock")).toBe(true);
    expect(canStartVoice("", "voice-dock")).toBe(true);
    expect(canStartVoice("voice-dock", "voice-dock")).toBe(true);
    expect(canStartVoice("composer", "voice-dock")).toBe(false);
    expect(canStartVoice("voice-dock", "")).toBe(false);
  });
});

describe("VoiceDock", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    mocks.dictation.ready = true;
    mocks.dictation.recording = false;
    mocks.dictation.speechError = null;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  it("does not send dictated text until Send is pressed", async () => {
    const onAsk = vi.fn(async (_text: string) => "Done");
    await act(async () => {
      root.render(createElement(VoiceDock, {
        open: true,
        onClose: vi.fn(),
        context: "",
        onAsk,
      }));
    });

    expect(onAsk).not.toHaveBeenCalled();

    await act(async () => {
      mocks.dictation.onText("  send this  ");
    });

    expect(host.querySelector("textarea")?.value).toBe("  send this  ");
    expect(onAsk).not.toHaveBeenCalled();

    const send = host.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
    expect(send?.disabled).toBe(false);
    await act(async () => {
      send?.click();
    });

    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onAsk).toHaveBeenCalledWith("send this");
  });
});
