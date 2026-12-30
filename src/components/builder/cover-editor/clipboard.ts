import { normalizeCoverComposition } from "@/lib/cover-composition";
import type { CoverElement } from "@/lib/types";

/** Carried by the system clipboard next to plain text, so layers can move between covers and tabs. */
export const COVER_CLIPBOARD_TYPE = "application/x-policycraft-cover-layers";

export type CoverClipboard = { scope: string; elements: CoverElement[] };

export function writeClipboard(clipboard: CoverClipboard): string {
  return JSON.stringify({ version: 1, ...clipboard });
}

export function readClipboard(value: string): CoverClipboard | null {
  try {
    const parsed = JSON.parse(value) as { version?: unknown; scope?: unknown; elements?: unknown };
    if (parsed?.version !== 1 || !Array.isArray(parsed.elements)) return null;
    const checked = normalizeCoverComposition({ schemaVersion: 1, authored: true, elements: parsed.elements });
    return checked?.elements.length ? { scope: String(parsed.scope ?? ""), elements: checked.elements } : null;
  } catch {
    return null;
  }
}

/**
 * Runs the browser's own copy from a button or menu, so it leaves the same on the
 * system clipboard as Ctrl C. False when the browser did not allow it.
 */
export function copyToSystem(fill: (data: DataTransfer) => void): boolean {
  let filled = false;
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.clipboardData) return;
    fill(event.clipboardData);
    filled = true;
  };
  window.addEventListener("copy", onCopy, true);
  try {
    document.execCommand("copy");
    if (filled) return true;
    // Some browsers only copy while something is selected.
    const selection = window.getSelection();
    const anchor = Object.assign(document.createElement("span"), { textContent: "copy" });
    anchor.style.cssText = "position:fixed;opacity:0;user-select:text";
    document.body.append(anchor);
    selection?.selectAllChildren(anchor);
    document.execCommand("copy");
    selection?.removeAllRanges();
    anchor.remove();
    return filled;
  } finally {
    window.removeEventListener("copy", onCopy, true);
  }
}

/** What is on the system clipboard, as far as a menu may see: layers only show as their words. Null when the browser does not allow it. */
export async function readSystem(): Promise<{ files: File[]; text: string } | null> {
  try {
    const files: File[] = [];
    let text = "";
    for (const item of await navigator.clipboard.read()) {
      const picture = item.types.find((type) => type.startsWith("image/"));
      if (picture) files.push(new File([await item.getType(picture)], "Pasted image", { type: picture }));
      else if (item.types.includes("text/plain")) text += await (await item.getType("text/plain")).text();
    }
    return { files, text: text.trim() };
  } catch {
    return null;
  }
}

/** Uploaded pictures belong to one workspace, so they stay behind when layers are pasted in another. */
export function usableIn(clipboard: CoverClipboard, scope: string): CoverElement[] {
  if (clipboard.scope === scope) return clipboard.elements;
  return clipboard.elements.filter((element) => (element.type !== "image" && element.type !== "logo") || !element.assetId || element.assetId.startsWith("data:"));
}
