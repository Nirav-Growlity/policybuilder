"use client";

import * as React from "react";

/** How saving the document goes, in the words of the builder's header; null before it has a place on the server. */
export const SaveStatusContext = React.createContext<string | null>(null);

/** Whether the user's own Ctrl S has been stored yet. */
export type Storing = "now" | "done" | "failed";

/** What the cover editor says about its work. It only says Saved when the document is. */
export function coverSaveStatus({ changed, saved, storing, header }: { changed: boolean; saved: boolean; storing: Storing; header: string | null }): string {
  if (changed) return "Edited";
  if (!saved) return "";
  if (storing === "now") return "Saving…";
  if (header === "Offline" || header === "Conflict") return "Not saved";
  if (storing === "failed" && header !== "Saved") return "Not saved";
  return header === "Saving…" ? "Saving…" : "Saved";
}
