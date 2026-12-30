"use client";

import { create } from "zustand";
import type { PolicyCraftWorkspaceScope } from "./policycraft-access-types";
import { policyCraftScopedUrl, policyCraftScopeKey } from "./policycraft-scope-utils";
export { policyCraftScopeKey } from "./policycraft-scope-utils";

/** Ephemeral, shared context for requests made by nested builder controls. */
export const usePolicyCraftScope = create<{
  scope: PolicyCraftWorkspaceScope | null;
  setScope: (scope: PolicyCraftWorkspaceScope | null) => void;
}>((set) => ({ scope: null, setScope: (scope) => set({ scope }) }));

export function policyCraftUrl(path: string, scope = usePolicyCraftScope.getState().scope): string {
  return policyCraftScopedUrl(path, scope?.organizationId);
}

export function policyCraftExportContext(scope = usePolicyCraftScope.getState().scope) {
  return scope ? { orgId: scope.organizationId, ...(scope.documentId ? { documentId: scope.documentId } : {}) } : {};
}

/** The policy open in the builder. A new draft stays the same one when it gets its first id. */
export interface OpenPolicy {
  readonly closed: Set<() => void>;
}

let open: { policy: OpenPolicy; workspace: string; documentId?: string } | null = null;

/** Work that belongs to the policy, such as an Undo message, ends with it. */
export function closeOpenPolicy() {
  const closing = open?.policy.closed;
  open = null;
  closing?.forEach((listener) => listener());
  closing?.clear();
}

let leaving: ReturnType<typeof setTimeout> | undefined;

/** Effect for the builder: the policy closes when the builder goes, but not when React only runs its effects again. */
export function holdOpenPolicy() {
  clearTimeout(leaving);
  return () => { leaving = setTimeout(closeOpenPolicy); };
}

usePolicyCraftScope.subscribe(({ scope }, { scope: before }) => {
  // The scope is empty while a draft loads. Which draft it is shows once the scope is set again.
  if (!scope || scope === before) return;
  const { documentId } = scope;
  const workspace = policyCraftScopeKey(scope);
  // Only an unbroken scope can say that a draft without an id is the one that now has one.
  const same = open?.workspace === workspace && (open.documentId ? open.documentId === documentId : Boolean(before));
  if (same) {
    open!.documentId = documentId;
    return;
  }
  closeOpenPolicy();
});

/** The open policy, or null while none is or one is loading. */
export function getOpenPolicy(): OpenPolicy | null {
  const { scope } = usePolicyCraftScope.getState();
  if (!scope) return null;
  open ??= { policy: { closed: new Set() }, workspace: policyCraftScopeKey(scope), documentId: scope.documentId };
  return open.policy;
}

/** For work that finishes later: a check that the policy it started in is still the open one. */
export function whileThisPolicyIsOpen(): () => boolean {
  const started = getOpenPolicy();
  return () => started !== null && getOpenPolicy() === started;
}
