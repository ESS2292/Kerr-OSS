import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useKerrDictation } from "./dictation";
import { speakText, stopSpeaking, useSpeakingId } from "./voice";
import { initialVoiceDock, voiceDockReducer, voicePrompt } from "./voice-dock";

const SPEECH_ID = "voice-dock";

export function VoiceDock({
  open,
  onClose,
  context,
  onAsk,
  task,
  destination,
}: {
  open: boolean;
  onClose: () => void;
  context: string;
  onAsk: (text: string) => Promise<string>;
  task?: string;
  destination?: string;
}) {
  const [state, dispatch] = useReducer(voiceDockReducer, {
    ...initialVoiceDock,
    open,
    context,
    task: task ?? "",
  });
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;

  const onTranscript = useCallback((transcript: string) => {
    dispatch({ type: "transcript", transcript });
  }, []);
  const dictation = useKerrDictation({
    draftId: "kerr-voice-dock",
    text: state.transcript,
    onText: onTranscript,
  });
  const speakingId = useSpeakingId();

  useEffect(() => {
    dispatch({ type: "context", context });
  }, [context]);

  useEffect(() => {
    dispatch({ type: "task", task: task ?? "" });
  }, [task]);

  useEffect(() => {
    if (open) {
      dispatch({ type: "open" });
      return;
    }
    dictation.stop();
    stopSpeaking();
    dispatch({ type: "close" });
    setAnswer("");
    setError(null);
  }, [open, dictation.stop]);

  useEffect(() => () => {
    dictation.stop();
    stopSpeaking();
  }, [dictation.stop]);

  useEffect(() => {
    dispatch({ type: "listening", listening: dictation.recording });
  }, [dictation.recording]);

  useEffect(() => {
    dispatch({ type: "speaking", speaking: speakingId === SPEECH_ID });
  }, [speakingId]);

  const send = useCallback(async () => {
    const prompt = voicePrompt(state.transcript, state.context);
    if (!prompt || busy) return;
    if (dictation.recording) dictation.stop();
    setBusy(true);
    setError(null);
    setAnswer("");
    try {
      const result = await onAsk(prompt);
      if (!openRef.current) return;
      setAnswer(result);
      dispatch({ type: "transcript", transcript: "" });
      if (result.trim()) speakText(SPEECH_ID, result);
    } catch (cause) {
      if (openRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [busy, dictation, onAsk, state.context, state.transcript]);

  const requestClose = useCallback(() => {
    dictation.stop();
    stopSpeaking();
    dispatch({ type: "close" });
    setAnswer("");
    setError(null);
    onClose();
  }, [dictation, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      requestClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, requestClose]);

  if (!open) return null;

  const listening = dictation.recording || state.listening;

  return (
    <aside className="voice-dock voice-dock-root" aria-label="Voice dock">
      <div className="voice-dock-header">
        <strong className="voice-dock-title">Voice</strong>
        <span className="quiet" data-testid="voice-dock-status">
          Mic: {listening ? "Listening" : "Idle"}{destination ? ` · To: ${destination}` : ""} · Dictation requires Send
        </span>
        <button type="button" className="voice-dock-close" aria-label="Close voice dock" onClick={requestClose}>
          Close
        </button>
      </div>

      {state.task && <p className="voice-dock-task">{state.task}</p>}
      {state.context && <p className="voice-dock-context">{state.context}</p>}

      <form
        className="voice-dock-form"
        aria-label="Voice prompt"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          className="voice-dock-transcript voice-dock-input"
          aria-label="Voice transcript"
          placeholder="Speak or type a prompt"
          rows={3}
          value={state.transcript}
          onChange={(event) => dispatch({ type: "transcript", transcript: event.target.value })}
        />
        <div className="voice-dock-controls">
          <button
            type="button"
            className={`voice-dock-mic${listening ? " voice-dock-mic-active" : ""}`}
            aria-label={listening ? "Stop listening" : "Start listening"}
            aria-pressed={listening}
            disabled={!dictation.ready && !listening}
            onClick={dictation.toggle}
          >
            {listening ? "Stop listening" : "Start listening"}
          </button>
          <button
            type="submit"
            className="voice-dock-send voice-dock-send-button"
            aria-label="Send"
            disabled={busy || !state.transcript.trim()}
          >
            {busy ? "Sending…" : "Send"}
          </button>
          <button
            type="button"
            className="voice-dock-stop-speaking"
            aria-label="Stop speaking"
            disabled={!state.speaking}
            onClick={() => {
              stopSpeaking();
              dispatch({ type: "speaking", speaking: false });
            }}
          >
            Stop speaking
          </button>
        </div>
      </form>

      <p className="voice-dock-status" role="status">
        {listening ? "Listening…" : "Ready"}
      </p>
      {dictation.speechError && (
        <p className="voice-dock-error" role="alert">{dictation.speechError}</p>
      )}
      {error && <p className="voice-dock-error" role="alert">{error}</p>}
      {answer && <div className="voice-dock-response" aria-live="polite">{answer}</div>}
    </aside>
  );
}
