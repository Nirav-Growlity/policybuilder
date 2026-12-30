"use client";

import * as React from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { PolicyCraftWorkspaceScope } from "@/lib/policycraft-access-types";
import { getPolicyDocumentTheme } from "@/lib/document-themes";
import type { CoverComposition } from "@/lib/types";
import type { CoverCommands } from "./commands";
import { currentComposition, selectedLayers, type CoverEditorApi, type EditorState } from "./editor-store";
import type { Point } from "./geometry";
import type { Lettering } from "./lettering";
import type { PlacedAsset } from "./starters";
import type { CanvasView } from "./view";

export type EditorTools = {
  editor: CoverEditorApi;
  commands: CoverCommands;
  view: CanvasView;
  /** Suggestions from the AI for the title and other text, kept while panels open and close. */
  lettering: Lettering;
  assetScope: PolicyCraftWorkspaceScope | null;
  /** Uploads files and places them on the page. */
  placeImages: (files: File[], at?: Point) => void;
  /** Uploads one image and hands it to `place`; false when that did not work, which the user is told. */
  uploadImage: (file: File, place: (asset: PlacedAsset) => void) => Promise<boolean>;
  save: () => void;
  openShortcuts: () => void;
};

const EditorContext = React.createContext<EditorTools | null>(null);
export const EditorProvider = EditorContext.Provider;

export function useTools(): EditorTools {
  const tools = React.useContext(EditorContext);
  if (!tools) throw new Error("Cover editor components need an EditorProvider.");
  return tools;
}

/** Reads from the editor's state; the component draws again only when the result changes. */
export function useEditor<T>(selector: (state: EditorState) => T): T {
  return useStore(useTools().editor.store, useShallow(selector));
}

export const useSelectedLayers = () => useEditor(selectedLayers);
export const useBackground = (): CoverComposition["background"] => useEditor((state) => currentComposition(state).background);

export function useTheme() {
  const policy = useEditor((state) => state.policy);
  return React.useMemo(() => getPolicyDocumentTheme(policy), [policy]);
}

/** Drawing helpers take a composition only to know that this cover prints exactly as saved. */
export const AUTHORED_FRAME: CoverComposition = {
  schemaVersion: 1, sourceTemplateId: "custom", authored: true, background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } }, elements: [],
};
