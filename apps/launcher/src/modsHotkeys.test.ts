import { describe, expect, it } from "vitest";
import { resolveModsHotkey, type ModsKeyContext, type ModsKeyInput } from "./modsHotkeys";

const baseKey = (patch: Partial<ModsKeyInput>): ModsKeyInput => ({
  key: "",
  code: "",
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  repeat: false,
  ...patch,
});

const baseCtx = (patch: Partial<ModsKeyContext> = {}): ModsKeyContext => ({
  inEditable: false,
  inInteractive: false,
  modalOpen: false,
  hasSelection: true,
  ...patch,
});

describe("resolveModsHotkey", () => {
  it("resolves Ctrl+Z, Ctrl+Shift+Z, and Ctrl+Y on both English and Russian layouts", () => {
    expect(resolveModsHotkey(baseKey({ key: "z", code: "KeyZ", ctrlKey: true }), baseCtx())).toBe("undo");
    expect(resolveModsHotkey(baseKey({ key: "я", code: "KeyZ", ctrlKey: true }), baseCtx())).toBe("undo");
    expect(resolveModsHotkey(baseKey({ key: "z", code: "KeyZ", metaKey: true }), baseCtx())).toBe("undo");

    expect(resolveModsHotkey(baseKey({ key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true }), baseCtx())).toBe("redo");
    expect(resolveModsHotkey(baseKey({ key: "Я", code: "KeyZ", ctrlKey: true, shiftKey: true }), baseCtx())).toBe("redo");
    expect(resolveModsHotkey(baseKey({ key: "y", code: "KeyY", ctrlKey: true }), baseCtx())).toBe("redo");
    expect(resolveModsHotkey(baseKey({ key: "н", code: "KeyY", ctrlKey: true }), baseCtx())).toBe("redo");
  });

  it("resolves Ctrl+F, Ctrl+A, F2, F5, Space, Delete, Escape including Russian layout", () => {
    expect(resolveModsHotkey(baseKey({ key: "а", code: "KeyF", ctrlKey: true }), baseCtx())).toBe("search");
    expect(resolveModsHotkey(baseKey({ key: "ф", code: "KeyA", ctrlKey: true }), baseCtx())).toBe("selectAll");
    expect(resolveModsHotkey(baseKey({ key: "F2", code: "F2" }), baseCtx())).toBe("rename");
    expect(resolveModsHotkey(baseKey({ key: "F5", code: "F5" }), baseCtx())).toBe("reload");
    expect(resolveModsHotkey(baseKey({ key: " ", code: "Space" }), baseCtx())).toBe("toggleSelected");
    expect(resolveModsHotkey(baseKey({ key: "Delete", code: "Delete" }), baseCtx())).toBe("deleteSelected");
    expect(resolveModsHotkey(baseKey({ key: "Escape", code: "Escape" }), baseCtx())).toBe("clearSelection");
  });

  it("blocks hotkeys while a modal or menu is open", () => {
    const modal = baseCtx({ modalOpen: true });
    expect(resolveModsHotkey(baseKey({ key: "z", code: "KeyZ", ctrlKey: true }), modal)).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "f", code: "KeyF", ctrlKey: true }), modal)).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "Delete", code: "Delete" }), modal)).toBeNull();
  });

  it("keeps native editing keys inside text inputs except Ctrl+F and F5", () => {
    const editable = baseCtx({ inEditable: true });
    expect(resolveModsHotkey(baseKey({ key: "z", code: "KeyZ", ctrlKey: true }), editable)).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "a", code: "KeyA", ctrlKey: true }), editable)).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "Delete", code: "Delete" }), editable)).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "f", code: "KeyF", ctrlKey: true }), editable)).toBe("search");
    expect(resolveModsHotkey(baseKey({ key: "F5", code: "F5" }), editable)).toBe("reload");
  });

  it("does not hijack Space on interactive controls or trigger selection keys without selection", () => {
    expect(resolveModsHotkey(baseKey({ key: " ", code: "Space" }), baseCtx({ inInteractive: true }))).toBeNull();
    const empty = baseCtx({ hasSelection: false });
    expect(resolveModsHotkey(baseKey({ key: "F2", code: "F2" }), empty)).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "Delete", code: "Delete" }), empty)).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: " ", code: "Space" }), empty)).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "Escape", code: "Escape" }), empty)).toBeNull();
  });

  it("ignores key repeat for mutating shortcuts", () => {
    expect(resolveModsHotkey(baseKey({ key: "z", code: "KeyZ", ctrlKey: true, repeat: true }), baseCtx())).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "y", code: "KeyY", ctrlKey: true, repeat: true }), baseCtx())).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: "Delete", code: "Delete", repeat: true }), baseCtx())).toBeNull();
    expect(resolveModsHotkey(baseKey({ key: " ", code: "Space", repeat: true }), baseCtx())).toBeNull();
  });
});
