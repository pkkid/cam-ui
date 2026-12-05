import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { comboText } from "@shared/shortcuts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bindingFor,
  bindingProblem,
  defaultBinding,
  dispatchCombo,
  escGoesBack,
  fixedNav,
  isChanged,
  onShortcut,
  recordNextCombo,
  reloadBindings,
  removeBinding,
  resetAllBindings,
  resetBinding,
  runShortcut,
  SHORTCUTS,
  setBinding,
  withKeys,
} from "./shortcuts";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

function usePlatform(platform: string) {
  vi.stubGlobal("navigator", { platform });
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  usePlatform("Linux x86_64");
  reloadBindings();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const key = (code: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("shortcut defaults", () => {
  it("are F1, Ctrl+comma, Alt+arrows, F5 and F11 on Windows and Linux", () => {
    expect(SHORTCUTS.map((a) => bindingFor(a.id))).toEqual(["F1", "ctrl+Comma", "alt+ArrowLeft", "alt+ArrowRight", "F5", "F11"]);
  });

  it("use Cmd on macOS, and Cmd+[ / Cmd+] for Back and Forward (Option+arrow moves by word in fields)", () => {
    usePlatform("MacIntel");
    expect(SHORTCUTS.map((a) => bindingFor(a.id))).toEqual(["F1", "meta+Comma", "meta+BracketLeft", "meta+BracketRight", "F5", "F11"]);
  });

  it("have no conflicts between them on either platform", () => {
    for (const platform of ["Linux x86_64", "Win32", "MacIntel"]) {
      usePlatform(platform);
      for (const a of SHORTCUTS) expect(bindingProblem(a.id, defaultBinding(a.id))).toBeNull();
    }
  });

  it("run their handlers: F1 the palette, Ctrl+, Settings, Alt+arrows Back and Forward, F5 Refresh", () => {
    const ran: string[] = [];
    const offs = SHORTCUTS.map((a) => onShortcut(a.id, () => ran.push(a.id)));
    try {
      for (const combo of ["F1", "ctrl+Comma", "alt+ArrowLeft", "alt+ArrowRight", "F5", "F11"]) expect(dispatchCombo(combo)).toBe(true);
      expect(ran).toEqual(["palette.open", "nav.settings", "nav.back", "nav.forward", "data.refresh", "view.fullscreen"]);
      expect(dispatchCombo("F2")).toBe(false);
    } finally {
      offs.forEach((off) => off());
    }
  });

  it("let a key pass through when nothing handles its action yet", () => {
    expect(dispatchCombo("F1")).toBe(false);
  });

  it("run an action from a button (the topbar search opens the palette)", () => {
    expect(runShortcut("palette.open")).toBe(false);
    const opened = vi.fn();
    const off = onShortcut("palette.open", opened);
    expect(runShortcut("palette.open")).toBe(true);
    expect(opened).toHaveBeenCalledOnce();
    off();
  });
});

describe("rebinding", () => {
  it("moves the palette to the new keys and off F1, and Reset brings F1 back", () => {
    const opened = vi.fn();
    const off = onShortcut("palette.open", opened);
    try {
      expect(setBinding("palette.open", "ctrl+KeyP")).toBeNull();
      expect(isChanged("palette.open")).toBe(true);
      expect(dispatchCombo("F1")).toBe(false);
      expect(dispatchCombo("ctrl+KeyP")).toBe(true);
      expect(opened).toHaveBeenCalledTimes(1);

      resetBinding("palette.open");
      expect(isChanged("palette.open")).toBe(false);
      expect(dispatchCombo("ctrl+KeyP")).toBe(false);
      expect(dispatchCombo("F1")).toBe(true);
      expect(opened).toHaveBeenCalledTimes(2);
    } finally {
      off();
    }
  });

  it("survives a restart (read back from storage)", () => {
    setBinding("palette.open", "ctrl+KeyK");
    reloadBindings();
    expect(bindingFor("palette.open")).toBe("ctrl+KeyK");
  });

  it("runs Refresh on a key main caught (Ctrl+R) once it is bound there", () => {
    const refreshed = vi.fn();
    const off = onShortcut("data.refresh", refreshed);
    try {
      expect(dispatchCombo("ctrl+KeyR")).toBe(false);
      setBinding("data.refresh", "ctrl+KeyR");
      expect(dispatchCombo("ctrl+KeyR")).toBe(true);
      expect(refreshed).toHaveBeenCalledOnce();
    } finally {
      off();
    }
  });

  it("stores nothing when set back to the default, and Reset all clears every change", () => {
    setBinding("nav.settings", "alt+KeyS");
    setBinding("view.fullscreen", "F10");
    setBinding("nav.settings", "ctrl+Comma");
    expect(isChanged("nav.settings")).toBe(false);
    resetAllBindings();
    expect(SHORTCUTS.some((a) => isChanged(a.id))).toBe(false);
    expect(bindingFor("view.fullscreen")).toBe("F11");
  });

  it("Remove leaves the action with no keys, frees them for another action, and survives a restart", () => {
    const refreshed = vi.fn();
    const off = onShortcut("data.refresh", refreshed);
    try {
      removeBinding("data.refresh");
      expect(bindingFor("data.refresh")).toBe("");
      expect(isChanged("data.refresh")).toBe(true);
      expect(dispatchCombo("F5")).toBe(false);
      expect(dispatchCombo("")).toBe(false);
      expect(refreshed).not.toHaveBeenCalled();
      expect(setBinding("palette.open", "F5")).toBeNull();
      reloadBindings();
      expect(bindingFor("data.refresh")).toBe("");
      resetBinding("data.refresh");
      expect(bindingFor("data.refresh")).toBe("F5");
    } finally {
      off();
    }
  });

  it("drops the brackets from tooltips when an action has no keys", () => {
    expect(withKeys("Refresh", "F5")).toBe("Refresh (F5)");
    expect(withKeys("Refresh", "")).toBe("Refresh");
  });

  it("ignores stored junk", () => {
    localStorage.setItem("cam-ui:shortcuts", JSON.stringify({ "palette.open": "ctrl+", "nav.back": 3, nope: "F2" }));
    reloadBindings();
    expect(bindingFor("palette.open")).toBe("F1");
    expect(bindingFor("nav.back")).toBe("alt+ArrowLeft");
  });
});

describe("refused bindings", () => {
  it("refuse keys without Ctrl, Cmd or Alt, except function keys (so M and S on the wall stay free)", () => {
    expect(setBinding("nav.back", "KeyM")).toMatch(/Add Ctrl or Alt/);
    expect(setBinding("nav.back", "shift+KeyB")).toMatch(/Add Ctrl or Alt/);
    expect(setBinding("nav.back", "F2")).toBeNull();
    usePlatform("MacIntel");
    expect(setBinding("nav.forward", "KeyB")).toMatch(/Add Cmd, Ctrl or Option/);
    expect(bindingFor("nav.forward")).toBe("meta+BracketRight");
  });

  it("refuse keys another action has, and keep the old binding", () => {
    expect(setBinding("nav.settings", "F1")).toBe("F1 is already used by Open or close the command palette.");
    expect(bindingFor("nav.settings")).toBe("ctrl+Comma");
  });

  it("refuse the fixed wall, camera and Events keys and system keys, per platform", () => {
    expect(setBinding("palette.open", "ctrl+KeyC")).toBe("Ctrl+C is kept for Copy.");
    expect(setBinding("palette.open", "ctrl+Digit0")).toBe("Ctrl+0 is kept for the wall.");
    expect(setBinding("palette.open", "ctrl+Digit9")).toBe("Ctrl+9 is kept for camera 9.");
    expect(setBinding("palette.open", "ctrl+KeyE")).toBe("Ctrl+E is kept for Events.");
    expect(setBinding("palette.open", "alt+F4")).toMatch(/closing the window/);
    // Cmd+C is the Mac copy; Ctrl+C on a Mac is free.
    usePlatform("MacIntel");
    expect(setBinding("palette.open", "meta+KeyC")).toBe("⌘C is kept for Copy.");
    expect(setBinding("palette.open", "meta+KeyE")).toBe("⌘E is kept for Events.");
    expect(setBinding("palette.open", "ctrl+KeyC")).toBeNull();
  });
});

describe("recording", () => {
  it("takes the next keys instead of running shortcuts, until stopped", () => {
    const opened = vi.fn();
    const off = onShortcut("palette.open", opened);
    const got: Array<string | null> = [];
    const stop = recordNextCombo((c) => got.push(c));
    try {
      expect(dispatchCombo("F1")).toBe(true);
      expect(opened).not.toHaveBeenCalled();
      expect(got).toEqual(["F1"]);
    } finally {
      stop();
    }
    dispatchCombo("F1");
    expect(opened).toHaveBeenCalledOnce();
    off();
  });
});

describe("fixed navigation keys", () => {
  it("map Ctrl+0 to the wall, Ctrl+1 to 9 to cameras and Ctrl+E to Events", () => {
    expect(fixedNav(key("Digit0", { ctrlKey: true }), false)).toEqual({ to: "wall" });
    expect(fixedNav(key("Digit1", { ctrlKey: true }), false)).toEqual({ to: "camera", index: 1 });
    expect(fixedNav(key("Numpad9", { ctrlKey: true }), false)).toEqual({ to: "camera", index: 9 });
    expect(fixedNav(key("KeyE", { ctrlKey: true }), false)).toEqual({ to: "events" });
  });

  it("use Cmd on macOS, where Ctrl alone does nothing", () => {
    expect(fixedNav(key("Digit2", { metaKey: true }), true)).toEqual({ to: "camera", index: 2 });
    expect(fixedNav(key("Digit2", { ctrlKey: true }), true)).toBeNull();
    expect(fixedNav(key("KeyE", { metaKey: true }), false)).toBeNull();
  });

  it("ignore plain keys and Shift or Alt combinations", () => {
    expect(fixedNav(key("Digit1"), false)).toBeNull();
    expect(fixedNav(key("KeyE", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(fixedNav(key("Digit3", { ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(fixedNav(key("KeyM", { ctrlKey: true }), false)).toBeNull();
  });
});

describe("Esc", () => {
  it("goes back from Camera, Events and Settings with nothing open over them", () => {
    expect(escGoesBack({ atHome: false, overlayOpen: false, inField: false })).toBe(true);
  });

  it("does nothing on the wall, closes what is open first, and leaves text fields alone", () => {
    expect(escGoesBack({ atHome: true, overlayOpen: false, inField: false })).toBe(false);
    expect(escGoesBack({ atHome: false, overlayOpen: true, inField: false })).toBe(false);
    expect(escGoesBack({ atHome: false, overlayOpen: false, inField: true })).toBe(false);
  });
});

describe("docs/ux/overview.md#keyboard-shortcuts", () => {
  const doc = readFileSync(resolve(__dirname, "../../../../docs/ux/overview.md"), "utf8");
  const start = doc.indexOf("## Keyboard shortcuts");
  const section = doc.slice(start, doc.indexOf("\n## ", start + 5));
  const rows = section
    .split("\n")
    .filter((l) => l.startsWith("| `"))
    .map((l) => l.split("|").map((c) => c.trim()));
  const rebindable = rows.filter((r) => r[3]?.startsWith("Rebindable"));

  it("marks every rebindable action's Windows and Linux default as Rebindable", () => {
    for (const a of SHORTCUTS) {
      const keys = `\`${comboText(defaultBinding(a.id), false)}\``;
      expect(
        rebindable.some((r) => r[1]?.split(" / ").includes(keys)),
        `${keys} (${a.label}) is not a Rebindable row`,
      ).toBe(true);
    }
  });

  it("marks nothing else rebindable", () => {
    const defaults = SHORTCUTS.map((a) => `\`${comboText(defaultBinding(a.id), false)}\``);
    for (const r of rebindable) for (const keys of r[1]?.split(" / ") ?? []) expect(defaults).toContain(keys);
  });
});
