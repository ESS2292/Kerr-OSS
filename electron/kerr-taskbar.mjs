// Kerr on the Windows taskbar: a moving progress bar while agents work, amber when one also needs you, a crimson
// badge with the count of things that need you, and a jump list (right-click the taskbar icon) for the common starts.
// Jump-list entries relaunch Kerr with --kerr-task=<id>; the running instance gets that through second-instance.

export const TASK_ARG = "--kerr-task=";
export const TASKS = [
  { id: "new", title: "New Code session", description: "Start an agent on a project" },
  { id: "ask", title: "Quick ask", description: "Ask Kerr anything from anywhere (Ctrl+Shift+Space)" },
  { id: "work", title: "Open the queue", description: "Work queued for overnight and later" },
];

export function taskFromArgs(argv) {
  if (!Array.isArray(argv)) return null;
  const arg = argv.find((a) => typeof a === "string" && a.startsWith(TASK_ARG));
  const id = arg?.slice(TASK_ARG.length);
  return TASKS.some((t) => t.id === id) ? id : null;
}

/** What the taskbar should show for a tray state. Pure, so it is tested without Electron. */
export function taskbarLook(state) {
  const running = Math.max(0, Number(state?.running) || 0);
  const needs = Math.max(0, Array.isArray(state?.needsYou) ? state.needsYou.length : Number(state?.needsYou) || 0);
  return {
    progress: running > 0 ? 1 : -1,
    mode: running > 0 ? (needs > 0 ? "paused" : "indeterminate") : "none",
    badge: needs > 0,
    label: needs > 0 ? `${needs} ${needs === 1 ? "thing needs" : "things need"} you` : "",
  };
}

/** A 16x16 crimson dot with a light rim, as raw BGRA for nativeImage.createFromBitmap. */
export function badgeBitmap(size = 16) {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const edge = Math.max(0, Math.min(1, c + 0.5 - d));
      const rim = d > c - 1.6;
      const i = (y * size + x) * 4;
      buf[i] = rim ? 0xe9 : 0x28;
      buf[i + 1] = rim ? 0xe8 : 0x12;
      buf[i + 2] = rim ? 0xff : 0xc4;
      buf[i + 3] = Math.round(edge * 255);
    }
  }
  return buf;
}

export function installTaskbar({ app, nativeImage, window, platform = process.platform, exePath = process.execPath, log = () => {} }) {
  const win32 = platform === "win32";
  let badge = null;
  let last = "";
  if (win32) {
    try {
      app.setUserTasks(TASKS.map((t) => ({ program: exePath, arguments: `${TASK_ARG}${t.id}`, title: t.title, description: t.description, iconPath: exePath, iconIndex: 0 })));
    } catch (error) { log(`jump list: ${error?.message ?? error}`); }
  }
  return {
    setState(state) {
      const look = taskbarLook(state);
      const key = JSON.stringify(look);
      if (key === last) return;
      last = key;
      const w = window();
      if (!w || w.isDestroyed()) return;
      try { w.setProgressBar(look.progress, { mode: look.mode }); } catch (error) { log(`progress: ${error?.message ?? error}`); }
      if (!win32) return;
      try {
        if (look.badge) badge ??= nativeImage.createFromBitmap(badgeBitmap(), { width: 16, height: 16 });
        w.setOverlayIcon(look.badge ? badge : null, look.label);
      } catch (error) { log(`badge: ${error?.message ?? error}`); }
    },
  };
}
