// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { trapTarget, useDialog } from "./use-dialog";

const visible = (el: HTMLElement) => { el.getClientRects = () => [{}] as unknown as DOMRectList; return el; };

describe("modal focus trap", () => {
  it("wraps Tab from the last control to the first and Shift+Tab back, and pulls outside focus inside", () => {
    document.body.innerHTML = `<button id="outside">x</button><div id="d"><button id="a">a</button><input id="b"/><button id="c" disabled>c</button><button id="e">e</button></div>`;
    for (const el of document.querySelectorAll<HTMLElement>("button,input")) visible(el);
    const dialog = document.getElementById("d")!;
    const [a, e] = [document.getElementById("a")!, document.getElementById("e")!];
    expect(trapTarget(dialog, e, false)).toBe(a);
    expect(trapTarget(dialog, a, true)).toBe(e);
    expect(trapTarget(dialog, document.getElementById("b"), false)).toBeNull();
    expect(trapTarget(dialog, document.getElementById("outside"), false)).toBe(a);
  });

  it("restores focus to the launcher inside the parent dialog", () => {
    document.body.innerHTML = '<button id="outside">Settings</button><div aria-modal="true"><button id="launch">Add an API key</button><div id="host"></div></div>';
    const outside = document.getElementById("outside")!;
    const launch = document.getElementById("launch")!;
    const root = createRoot(document.getElementById("host")!);
    function Sheet() {
      useDialog(() => undefined);
      return createElement("div", { "aria-modal": "true", ref: (el) => { if (el) visible(el); } }, createElement("button", { id: "cancel" }, "Cancel"));
    }
    try {
      outside.focus();
      launch.focus();
      flushSync(() => root.render(createElement(Sheet)));
      document.getElementById("cancel")!.focus();
      flushSync(() => root.render(null));
      expect(document.activeElement).toBe(launch);
    } finally {
      root.unmount();
      document.body.innerHTML = "";
    }
  });
});
