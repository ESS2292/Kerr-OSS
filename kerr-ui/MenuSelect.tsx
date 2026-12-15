// Kerr's picker: a button that opens a short list in Kerr's own menu style, in place of the system's grey drop-down.
// Keyboard works like a native select: arrows move, Enter or Space picks, Escape closes, Home and End jump.
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

export type MenuOption = { value: string; label: string; hint?: string };

export function MenuSelect({ value, options, onChange, label, className = "", disabled = false }: {
  value: string;
  options: readonly MenuOption[];
  onChange: (value: string) => void;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selected = Math.max(0, options.findIndex((o) => o.value === value));
  const current = options[selected];

  // The list lives on the page body, fixed to the window: a panel that clips its overflow, or a sheet with a transform
  // (which would re-anchor anything fixed inside it), can't cut it off or move it.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const height = Math.min(320, options.length * 34 + 8);
    const up = below < height + 12 && r.top > below;
    setPlace({ position: "fixed", left: r.left, right: "auto", minWidth: r.width, maxHeight: 320, ...(up ? { top: "auto", bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4, bottom: "auto" }) });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e.type === "mousedown" && (button.current?.contains(e.target as Node) || list.current?.contains(e.target as Node))) return;
      setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("resize", close); window.removeEventListener("blur", close); };
  }, [open]);

  useEffect(() => {
    // Scroll only the list itself; scrollIntoView would also scroll the sheet the picker sits in.
    const box = list.current;
    const row = box?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!open || !box || !row) return;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, [open, active, place]);

  const pick = (index: number) => {
    const option = options[index];
    setOpen(false);
    button.current?.focus();
    if (option && option.value !== value) onChange(option.value);
  };
  const onKey = (e: KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); setActive(selected); setOpen(true); }
      return;
    }
    // Escape closes only the list, not the sheet around it.
    if (e.key === "Escape" || e.key === "Tab") { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); } setOpen(false); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(options.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(options.length - 1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(active); }
  };

  return (
    <span className={`menu-select ${className}`.trim()}>
      <button
        ref={button}
        type="button"
        className={`menu-select-btn${open ? " on" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${label}: ${current?.label ?? "none"}`}
        disabled={disabled}
        onClick={() => { setActive(selected); setOpen((v) => !v); }}
        onKeyDown={onKey}
      >
        <span className="menu-select-value">{current?.label ?? ""}</span>
        <svg className="menu-select-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && createPortal(
        <div ref={list} id={listId} className="ag-popover menu-select-list" role="listbox" aria-label={label} style={place}
          aria-activedescendant={`${listId}-${active}`}>
          {options.map((o, i) => (
            <div key={o.value} id={`${listId}-${i}`} data-index={i} role="option" aria-selected={i === selected}
              className={`menu-select-option${i === selected ? " on" : ""}${i === active ? " active" : ""}`}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(i); }}>
              <span>{o.label}</span>
              {o.hint && <small>{o.hint}</small>}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </span>
  );
}
