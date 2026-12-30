/**
 * The choices for a new policy live in the local copy, which outlives them and is shared by all tabs. The tab that is
 * making them keeps their id, so a reload of step 3 finds its own choices, and a new policy never finds older ones.
 */
const KEY = "policycraft-policy-setup";

function session(): Storage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; }
}

/** Remembers new choices as this tab's. Returns their id. */
export function beginPolicySetup(): string {
  const id = crypto.randomUUID();
  try { session()?.setItem(KEY, id); } catch { /* A reload then starts afresh. */ }
  return id;
}

export const isPolicySetupInProgress = (id: string) => session()?.getItem(KEY) === id;

export function endPolicySetup() { session()?.removeItem(KEY); }

/** Whether this page was opened by reloading the builder or returning to it, and not through a link or an address. */
export function continuesPolicySetup({ type, name }: Pick<PerformanceNavigationTiming, "type" | "name">): boolean {
  return (type === "reload" || type === "back_forward") && new URL(name).pathname === "/builder";
}

// Leaving for a page that is loaded anew looks like a reload until the next page has opened.
if (session()) {
  const [opened] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (!opened || !continuesPolicySetup(opened)) endPolicySetup();
}
