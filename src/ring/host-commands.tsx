import * as React from "react";

import { toast } from "@/toolcraft/ui";

import { getBridge, type RingFitterCommand } from "./host";

/** Panel actions that the Mac app menu starts, and the panel section that holds each one. */
const PANEL_ACTIONS = {
  "export-png": { label: "PNG native", section: "Output" },
  "final-render": { label: "Final render", section: "Final render" },
} as const;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });
}

/** The page can get a command a moment before the runtime shell is mounted. */
async function findWhenMounted<T>(find: () => T | null, timeoutMs = 4000): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = find();
    if (found || Date.now() > deadline) return found;
    await wait(100);
  }
}

/** Gives the photo to the runtime upload control, the same way as a file selection. */
export async function openPhoto(command: Extract<RingFitterCommand, { type: "open-photo" }>): Promise<void> {
  const input = await findWhenMounted(() =>
    document.querySelector<HTMLInputElement>('input[type="file"]'),
  );
  if (!input) {
    toast.error("The photo did not open: the upload control is not available.");
    return;
  }
  const bytes = new Uint8Array(command.bytes);
  const file = new File([bytes], command.name, { type: command.mimeType });
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function findButton(label: string, sectionToggle: boolean): HTMLButtonElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (candidate) =>
        candidate.textContent?.trim() === label &&
        candidate.hasAttribute("aria-expanded") === sectionToggle,
    ) ?? null
  );
}

/**
 * Starts a panel action through its own button, so the menu and the panel do the same work.
 * A section title can have the same text as the action. A title button has `aria-expanded`.
 * Resolves to true when the button was pressed.
 */
export async function pressPanelButton(action: { label: string; section: string }): Promise<boolean> {
  const { label, section } = action;
  let button = await findWhenMounted(() => findButton(label, false), 1500);
  if (!button) {
    // The section is closed. Open it, then look again.
    const toggle = findButton(section, true);
    if (toggle?.getAttribute("aria-expanded") === "false") {
      toggle.click();
      button = await findWhenMounted(() => findButton(label, false), 1500);
    }
  }
  if (!button) {
    toast.error(`"${label}" is not available. Open the Controls panel, then try again.`);
    return false;
  }
  if (button.disabled) {
    toast.error(`"${label}" is not available now. Load a photo and mark the finger first.`);
    return false;
  }
  button.click();
  return true;
}

/** Presses the panel "Final render" button. */
export function pressFinalRender(): Promise<boolean> {
  return pressPanelButton(PANEL_ACTIONS["final-render"]);
}

function runCommand(command: RingFitterCommand): void {
  if (command.type === "screens-changed") return; // the Screens library control listens for it
  if (command.type === "duplicate-ring") return; // the ring canvas listens for it
  const work =
    command.type === "open-photo" ? openPhoto(command) : pressPanelButton(PANEL_ACTIONS[command.type]);
  work.catch((error: unknown) => {
    toast.error(error instanceof Error ? error.message : String(error));
  });
}

/** Mac app only: listens for the menu commands (Open Photo, Export PNG, Final Render). */
export function useHostCommands(): void {
  React.useEffect(() => getBridge()?.onCommand?.(runCommand), []);
}
