// Preview pane: the app a session's dev server serves, or any site you give it, inside Kerr.
import { useRef, useState } from "react";
import { previewUrl } from "./preview";

export function PreviewPane({ url, setUrl, suggested }: { url: string | null; setUrl: (url: string | null) => void; suggested: string[] }) {
  const [draft, setDraft] = useState(url ?? "");
  const [error, setError] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const go = (value: string) => {
    const next = previewUrl(value);
    if (!next) { setError("Enter a web address (http or https) or a port number."); return; }
    setError(null);
    setDraft(next);
    setUrl(next);
  };
  return (
    <div className="preview">
      <form className="preview-bar" onSubmit={(e) => { e.preventDefault(); go(draft); }}>
        <input className="mono" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="localhost:5173" aria-label="Preview address" />
        <button className="ghost" type="submit">Open</button>
        {url && <button className="ghost" type="button" onClick={() => { if (frame.current) frame.current.src = url; }}>Reload</button>}
      </form>
      {error && <p className="error small-text">{error}</p>}
      {!url && (
        <div className="quiet preview-empty">
          <p>Start the dev server in the terminal and its address shows up here.</p>
          {suggested.map((s) => <button key={s} className="chip" onClick={() => go(s)}>{s}</button>)}
        </div>
      )}
      {url && <iframe ref={frame} src={url} title="App preview" className="preview-frame" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals" />}
    </div>
  );
}
