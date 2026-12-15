// Shared modal/dialog keyboard & focus hygiene. Open dialogs form a stack: Escape closes only the top one, Tab and
// Shift+Tab stay inside it, and keyboard focus returns to the control that opened it when it closes.
import { useEffect, useRef } from "react";
import { FOCUSABLE_SELECTOR } from "./a11y";

let lastNonModalFocus: HTMLElement | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && !target.closest('[aria-modal="true"]')) lastNonModalFocus = target;
  });
}

const layers: symbol[] = [];

/** The visible modal on top, if any: the last `aria-modal` element in the document that is drawn. */
export function topModal(root: ParentNode = document): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter((el) => el.offsetParent !== null || el.getClientRects().length > 0).at(-1);
}

/** Where Tab goes from `current` inside `dialog`: wraps from the last control to the first, and back with Shift. */
export function trapTarget(dialog: HTMLElement, current: Element | null, backwards: boolean): HTMLElement | null {
  const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((el) => !el.hasAttribute("disabled") && (el.offsetParent !== null || el.getClientRects().length > 0));
  if (!items.length) return null;
  const at = current ? items.indexOf(current as HTMLElement) : -1;
  if (at === -1) return backwards ? items.at(-1)! : items[0]!;
  if (backwards && at === 0) return items.at(-1)!;
  if (!backwards && at === items.length - 1) return items[0]!;
  return null;
}

export function useDialog(onClose: () => void, active = true, returnTo?: HTMLElement | null): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active) return;
    const layer = Symbol("dialog");
    layers.push(layer);
    const dialog = topModal();
    const focused = document.activeElement;
    const inferredOpener = focused instanceof HTMLElement && focused !== document.body && !dialog?.contains(focused)
      ? focused : lastNonModalFocus?.isConnected ? lastNonModalFocus : null;
    const opener = returnTo ?? inferredOpener;
    if (dialog && !dialog.contains(focused)) {
      const first = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].find((el) => el.offsetParent !== null);
      first?.focus({ preventScroll: true });
    }
    const onKey = (event: KeyboardEvent) => {
      if (layers.at(-1) !== layer) return;
      if (event.key === "Tab") {
        const top = topModal();
        const next = top && trapTarget(top, document.activeElement, event.shiftKey);
        if (next) { event.preventDefault(); next.focus(); }
        return;
      }
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      layers.splice(layers.indexOf(layer), 1);
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [active, returnTo]);
}
