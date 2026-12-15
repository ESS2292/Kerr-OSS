import { useState, type FormEvent } from "react";

/** A small steer composer shared by Side Peek and Worker X-ray. It reports accepted input, not that a child read it. */
export function SteerForm({
  placeholder,
  submitLabel = "Send",
  sentMessage,
  disabled = false,
  onSend,
}: {
  placeholder: string;
  submitLabel?: string;
  sentMessage?: string;
  disabled?: boolean;
  onSend: (text: string) => Promise<void> | void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      await onSend(value);
      setText("");
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <form className="side-peek-form" onSubmit={(event) => void submit(event)}>
        <input
          value={text}
          onChange={(event) => { setText(event.target.value); setSent(false); }}
          placeholder={placeholder}
          disabled={busy || disabled}
          aria-label={placeholder}
        />
        <button className="primary small" disabled={busy || disabled || !text.trim()}>{submitLabel}</button>
      </form>
      {sent && sentMessage && <p className="quiet small-text" role="status">{sentMessage}</p>}
      {error && <p className="quiet small-text" role="alert">{error}</p>}
    </div>
  );
}