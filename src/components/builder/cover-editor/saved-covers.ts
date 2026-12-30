"use client";

import * as React from "react";
import type { CoverComposition, PolicyType } from "@/lib/types";
import { policyCraftScopeKey, policyCraftUrl } from "@/lib/policycraft-client-scope";
import { useTools } from "./context";

export type SavedCover = { id: string; name: string; composition: CoverComposition; canDelete?: boolean };
type Library = { scope: string; covers: SavedCover[]; problem: string | null };

/** The organisation's saved covers. Answers for a workspace the user has left are ignored. */
export function useSavedCovers() {
  const { assetScope: scope } = useTools();
  const key = policyCraftScopeKey(scope);
  const [library, setLibrary] = React.useState<Library | null>(null);
  const current = library?.scope === key ? library : null;

  React.useEffect(() => {
    let active = true;
    fetch(policyCraftUrl("/api/policycraft/cover-templates", scope), { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const body = await response.json() as { templates?: SavedCover[] };
        if (active) setLibrary({ scope: key, covers: (body.templates ?? []).filter((item) => item.composition), problem: null });
      })
      .catch(() => { if (active) setLibrary({ scope: key, covers: [], problem: "Saved covers could not be loaded." }); });
    return () => { active = false; };
  }, [key, scope]);

  const change = (update: (covers: SavedCover[]) => SavedCover[]) =>
    setLibrary((state) => state?.scope === key ? { ...state, covers: update(state.covers), problem: null } : state);

  return {
    covers: current?.covers ?? NONE,
    loading: !current,
    problem: current?.problem ?? null,
    async save(name: string, cover: CoverComposition, policyType: PolicyType): Promise<boolean> {
      // A saved cover is a cover of its own, not this policy's version of another one.
      const composition = { ...cover };
      delete composition.madeFrom;
      try {
        const response = await fetch(policyCraftUrl("/api/policycraft/cover-templates", scope), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, composition, ...(composition.sourceTemplateId === "ai-generated" ? { policyType } : {}) }),
          cache: "no-store",
        });
        const body = await response.json() as { id?: string };
        if (!response.ok || !body.id) return false;
        change((covers) => [{ id: body.id!, name, composition, canDelete: true }, ...covers]);
        return true;
      } catch {
        return false;
      }
    },
    async remove(id: string): Promise<boolean> {
      try {
        const response = await fetch(policyCraftUrl(`/api/policycraft/cover-templates/${encodeURIComponent(id)}`, scope), { method: "DELETE", cache: "no-store" });
        if (!response.ok) return false;
        change((covers) => covers.filter((cover) => cover.id !== id));
        return true;
      } catch {
        return false;
      }
    },
  };
}

const NONE: SavedCover[] = [];
