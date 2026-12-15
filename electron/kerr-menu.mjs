// Kerr's own top-level menu: switch the main window between the Kerr shell (/kerr) and the classic view.
import { MenuItem } from "electron";

export function withKerrMenu(menu, open) {
  menu.append(new MenuItem({
    label: "Kerr",
    submenu: [
      { label: "Kerr", accelerator: "CommandOrControl+Shift+K", click: () => open("/kerr") },
      { label: "Classic view", click: () => open("/") },
    ],
  }));
  return menu;
}
