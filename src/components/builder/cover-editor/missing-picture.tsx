"use client";

import * as React from "react";
import { ImageOff } from "lucide-react";
import type { CoverElement, Policy } from "@/lib/types";
import styles from "./cover-editor.module.css";

export const MISSING_PICTURE = "This picture is no longer available";

/** The picture a layer shows, by the reference it is loaded with. */
export function pictureOf(element: CoverElement | undefined, policy: Policy): string | undefined {
  if (element?.type === "image") return element.assetId;
  return element?.type === "logo" ? element.assetId || policy.company.companyLogo : undefined;
}

/** Fills the place of a picture that could not be loaded. */
export function MissingPicture() {
  return (
    <div data-missing-picture className={styles.missing}>
      <div className={styles.missingInner}><ImageOff size={18} aria-hidden="true" /><span>{MISSING_PICTURE}</span></div>
    </div>
  );
}
