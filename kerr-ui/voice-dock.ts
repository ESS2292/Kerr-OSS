export type VoiceDockState = {
  open: boolean;
  listening: boolean;
  speaking: boolean;
  transcript: string;
  context: string;
  task: string;
};

export type VoiceDockAction =
  | { type: "open"; context?: string; task?: string }
  | { type: "close" }
  | { type: "listening"; listening: boolean }
  | { type: "speaking"; speaking: boolean }
  | { type: "transcript"; transcript: string }
  | { type: "context"; context: string }
  | { type: "task"; task: string };

export const initialVoiceDock: VoiceDockState = {
  open: false,
  listening: false,
  speaking: false,
  transcript: "",
  context: "",
  task: "",
};

export function voiceDockReducer(state: VoiceDockState, action: VoiceDockAction): VoiceDockState {
  switch (action.type) {
    case "open":
      return {
        ...state,
        open: true,
        context: action.context ?? state.context,
        task: action.task ?? state.task,
      };
    case "close":
      return { ...state, open: false, listening: false, speaking: false, transcript: "" };
    case "listening":
      return { ...state, listening: action.listening };
    case "speaking":
      return { ...state, speaking: action.speaking };
    case "transcript":
      return { ...state, transcript: action.transcript };
    case "context":
      return { ...state, context: action.context };
    case "task":
      return { ...state, task: action.task };
  }
}

/** One surface may hold the microphone. An unowned microphone is available to any named requester. */
export function canStartVoice(owner: string | null | undefined, requester: string): boolean {
  const current = owner?.trim() ?? "";
  const next = requester?.trim() ?? "";
  return next.length > 0 && (current.length === 0 || current === next);
}

/** Combines the visible context and spoken request into the text the user explicitly sends. */
export function voicePrompt(transcript: string, context: string): string {
  const request = transcript.trim();
  if (!request) return "";
  const surrounding = (context ?? "").trim();
  const prompt = surrounding ? `${surrounding}\n\n${request}` : request;
  return prompt.slice(0, 4_000);
}
