"use client";

import * as React from "react";

/**
 * Text that arrives pushes down what is below it. When that happens between pressing and releasing a button, the
 * browser sees two different places and drops the click. So arriving text waits while a button is pressed.
 */

/** Touch sends its click a little after the finger is lifted. */
const RELEASE_MS = 60;
/** The release can happen outside the window, where nobody reports it. */
const LONGEST_PRESS_MS = 1500;

let pressing = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function change(next: boolean) {
  if (pressing === next) return;
  pressing = next;
  listeners.forEach((listener) => listener());
}

function changeAfter(ms: number) {
  clearTimeout(timer);
  timer = setTimeout(() => change(false), ms);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("pointerdown", (event) => {
    if (!(event.target instanceof Element) || !event.target.closest("button, a, label")) return;
    change(true);
    changeAfter(LONGEST_PRESS_MS);
  }, true);
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => { if (pressing) changeAfter(RELEASE_MS); }, true);
}

export const isPressing = () => pressing;
const isPressingOnServer = () => false;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The value as it was when a button was pressed, until it is released. */
export function useHeldWhilePressing<T>(value: T): T {
  const held = React.useSyncExternalStore(subscribe, isPressing, isPressingOnServer);
  const [shown, setShown] = React.useState({ value });
  if (!held && shown.value !== value) setShown({ value });
  return held ? shown.value : value;
}
