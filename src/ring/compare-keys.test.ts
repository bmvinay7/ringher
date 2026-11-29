import { describe, expect, it } from "vitest";

import {
  isDuplicateShortcut,
  isTextEntryTarget,
  lookShortcut,
  lookSourceFromTitle,
  projectWindowTitle,
  shouldEndCompare,
  shouldStartCompare,
  type KeyLike,
} from "./compare-keys";

const key = (k: string, extra: Partial<KeyLike> = {}): KeyLike => ({
  altKey: false,
  ctrlKey: false,
  key: k,
  metaKey: false,
  shiftKey: false,
  ...extra,
});

const canvas = { tagName: "DIV" };
const free = { pointerDown: false, target: canvas };

describe("text entry targets", () => {
  it("knows text fields", () => {
    expect(isTextEntryTarget({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTextEntryTarget({ tagName: "INPUT", type: "number" })).toBe(true);
    expect(isTextEntryTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTextEntryTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTextEntryTarget({ tagName: "SELECT" })).toBe(true);
    expect(isTextEntryTarget({ isContentEditable: true, tagName: "DIV" })).toBe(true);
    expect(isTextEntryTarget({ getAttribute: (n) => (n === "role" ? "textbox" : null), tagName: "DIV" })).toBe(true);
  });

  it("lets other targets through", () => {
    expect(isTextEntryTarget(null)).toBe(false);
    expect(isTextEntryTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTextEntryTarget({ tagName: "INPUT", type: "range" })).toBe(false);
    expect(isTextEntryTarget({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isTextEntryTarget({ tagName: "BODY" })).toBe(false);
  });
});

describe("compare key", () => {
  it("starts on backslash", () => {
    expect(shouldStartCompare(key("\\", { code: "Backslash" }), free)).toBe(true);
    expect(shouldStartCompare(key("\\"), free)).toBe(true);
    expect(shouldStartCompare(key("ß", { code: "Backslash" }), free)).toBe(true);
  });

  it("does not start on other keys, with modifiers, in a text field or during a drag", () => {
    expect(shouldStartCompare(key("a"), free)).toBe(false);
    expect(shouldStartCompare(key("\\", { metaKey: true }), free)).toBe(false);
    expect(shouldStartCompare(key("\\", { ctrlKey: true }), free)).toBe(false);
    expect(shouldStartCompare(key("\\", { altKey: true }), free)).toBe(false);
    expect(shouldStartCompare(key("\\"), { pointerDown: false, target: { tagName: "INPUT", type: "text" } })).toBe(false);
    expect(shouldStartCompare(key("\\"), { pointerDown: true, target: canvas })).toBe(false);
  });

  it("ends on release, also when Shift turned the key into a bar", () => {
    expect(shouldEndCompare(key("\\"))).toBe(true);
    expect(shouldEndCompare(key("|", { code: "Backslash", shiftKey: true }))).toBe(true);
    expect(shouldEndCompare(key("|"))).toBe(true);
    expect(shouldEndCompare(key("a"))).toBe(false);
  });
});

describe("look shortcuts", () => {
  it("copy and paste with Cmd or Ctrl and Shift", () => {
    expect(lookShortcut(key("C", { code: "KeyC", metaKey: true, shiftKey: true }), canvas)).toBe("copy");
    expect(lookShortcut(key("c", { ctrlKey: true, shiftKey: true }), canvas)).toBe("copy");
    expect(lookShortcut(key("V", { code: "KeyV", metaKey: true, shiftKey: true }), canvas)).toBe("paste");
  });

  it("ignore plain copy, Option, key repeat and text fields", () => {
    expect(lookShortcut(key("c", { metaKey: true }), canvas)).toBeNull();
    expect(lookShortcut(key("C", { shiftKey: true }), canvas)).toBeNull();
    expect(lookShortcut(key("V", { altKey: true, metaKey: true, shiftKey: true }), canvas)).toBeNull();
    expect(lookShortcut(key("C", { metaKey: true, repeat: true, shiftKey: true }), canvas)).toBeNull();
    expect(lookShortcut(key("V", { metaKey: true, shiftKey: true }), { tagName: "TEXTAREA" })).toBeNull();
    expect(lookShortcut(key("X", { metaKey: true, shiftKey: true }), canvas)).toBeNull();
  });
});

describe("duplicate ring shortcut", () => {
  it("runs on Cmd+D or Ctrl+D", () => {
    expect(isDuplicateShortcut(key("d", { code: "KeyD", metaKey: true }), canvas)).toBe(true);
    expect(isDuplicateShortcut(key("d", { ctrlKey: true }), canvas)).toBe(true);
  });

  it("ignores Shift, Option, plain D, key repeat, other keys and text fields", () => {
    expect(isDuplicateShortcut(key("d"), canvas)).toBe(false);
    expect(isDuplicateShortcut(key("D", { metaKey: true, shiftKey: true }), canvas)).toBe(false);
    expect(isDuplicateShortcut(key("d", { altKey: true, metaKey: true }), canvas)).toBe(false);
    expect(isDuplicateShortcut(key("d", { metaKey: true, repeat: true }), canvas)).toBe(false);
    expect(isDuplicateShortcut(key("e", { metaKey: true }), canvas)).toBe(false);
    for (const field of [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "SELECT" }, { isContentEditable: true }]) {
      expect(isDuplicateShortcut(key("d", { metaKey: true }), field)).toBe(false);
    }
  });
});

describe("window title and look source name", () => {
  it("reads the project name from the RingHer title", () => {
    expect(projectWindowTitle("Hand test")).toBe("Hand test - RingHer");
    expect(lookSourceFromTitle(projectWindowTitle("Hand test"), "hand.jpg")).toBe("Hand test");
  });
  it("falls back to the photo name for other titles", () => {
    expect(lookSourceFromTitle("RingHer", "hand.jpg")).toBe("hand.jpg");
    expect(lookSourceFromTitle("Hand test - Ring Fitter", "hand.jpg")).toBe("hand.jpg");
    expect(lookSourceFromTitle(" - RingHer", "hand.jpg")).toBe("hand.jpg");
  });
});
