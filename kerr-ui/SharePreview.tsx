// Share a result without what should stay on this PC: one redaction pass, previewed as the exact text both formats carry,
// then downloaded as Markdown or a web page. Nothing is uploaded and the source conversation is not changed.
import { useMemo, useState } from "react";
import { useDialog } from "./use-dialog";
import { DEFAULT_REDACT, redact, type RedactOptions } from "./redact";
import { downloadPage } from "./share-page";
import { downloadText } from "./session-export";

export function SharePreview({ title, markdown, transcript, fileBase, onClose }: { title: string; markdown: string; transcript?: string; fileBase: string; onClose: () => void }) {
  useDialog(onClose);
  const [options, setOptions] = useState<RedactOptions>(DEFAULT_REDACT);
  const [withTranscript, setWithTranscript] = useState(false);
  const source = withTranscript && transcript ? `${markdown}\n\n## Agent transcripts\n\n${transcript}` : markdown;
  const out = useMemo(() => redact(source, title, options), [source, title, options]);
  const name = fileBase.replace(/[^\p{L}\p{N} ._-]+/gu, "-").slice(0, 60) || "shared-result";
  const toggle = (key: keyof RedactOptions) => setOptions((o) => ({ ...o, [key]: !o[key] }));
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette sheet share-preview" role="dialog" aria-modal="true" aria-label="Share a redacted result" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Choose what travels</h2>
        <div className="share-options" role="group" aria-label="What to hide">
          <label><input type="checkbox" checked={options.paths} onChange={() => toggle("paths")} /> Replace machine paths with [local path]</label>
          <label><input type="checkbox" checked={options.secrets} onChange={() => toggle("secrets")} /> Replace keys and tokens with [secret]</label>
          <label><input type="checkbox" checked={options.neutralTitle} onChange={() => toggle("neutralTitle")} /> Use a neutral title</label>
          {transcript !== undefined && <label><input type="checkbox" checked={withTranscript} onChange={() => setWithTranscript((v) => !v)} /> Include agent transcripts</label>}
        </div>
        <p className="quiet">{out.replaced.paths} {out.replaced.paths === 1 ? "path" : "paths"} and {out.replaced.secrets} {out.replaced.secrets === 1 ? "secret" : "secrets"} replaced. Pattern matching can miss things: read the preview before you send it. This preview stays on your PC.</p>
        <pre className="share-text" tabIndex={0} aria-label="Exactly what the file will contain"># {out.title}{"\n\n"}{out.text}</pre>
        <div className="sheet-actions">
          <button type="button" className="ghost" onClick={onClose}>Close</button>
          <button type="button" className="ghost" onClick={() => downloadText(`${name}.md`, `# ${out.title}\n\n${out.text}`)}>Download .md</button>
          <button type="button" className="primary" onClick={() => void downloadPage(`${name}.html`, out.title, out.text)}>Download web page</button>
        </div>
      </div>
    </div>
  );
}
