"use client";

import * as React from "react";
import { CalendarPlus, Circle, ImagePlus, Minus, Square, Triangle } from "lucide-react";
import { COVER_BINDINGS, coverTextValue } from "@/lib/cover-composition";
import { coverAssetSource } from "@/components/policy/cover-layers";
import { useEditor, useTheme, useTools } from "../context";
import { currentComposition } from "../editor-store";
import { BINDING_LABELS } from "../layers";
import { linkedContent, missingDetails } from "../starters";
import { Hint } from "../fields";
import { TextStyles } from "../text-styles";
import styles from "../cover-editor.module.css";

const SHAPES = [
  { shape: "rectangle", label: "Rectangle", keys: "R", icon: Square },
  { shape: "ellipse", label: "Ellipse", keys: "O", icon: Circle },
  { shape: "triangle", label: "Triangle", keys: undefined, icon: Triangle },
  { shape: "line", label: "Line", keys: "L", icon: Minus },
] as const;

export function AddPanel() {
  const { commands, assetScope } = useTools();
  const policy = useEditor((state) => state.policy);
  const detailsMissing = useEditor((state) => missingDetails(state.policy, currentComposition(state)).length > 0);
  const theme = useTheme();
  const logo = coverAssetSource(policy.company.companyLogo, assetScope, true);
  return (
    <div className={styles.panelBody}>
      {detailsMissing ? (
        <button type="button" className={styles.suggestion} onClick={commands.addMissingDetails}>
          <CalendarPlus size={17} aria-hidden="true" />
          <span>Add effective date and revision no.</span>
        </button>
      ) : null}
      <h3 className={styles.panelTitle}>Text</h3>
      <div className={styles.addList}>
        <button type="button" className={styles.addText} style={{ fontSize: 19, fontWeight: 700, fontFamily: `"${theme.defaults.typography.headingFontFamily || theme.defaults.typography.fontFamily}"` }} onClick={() => commands.addText("heading")}>Heading</button>
        <button type="button" className={styles.addText} style={{ fontSize: 15, fontWeight: 600 }} onClick={() => commands.addText("subheading")}>Subheading</button>
        <Hint label="Add body text" keys="T" side="right"><button type="button" className={styles.addText} onClick={() => commands.addText("body")}>Body text</button></Hint>
      </div>

      <h3 className={styles.panelTitle}>Text styles</h3>
      <p className={styles.quietText}>Ready-made looks for the policy title or all text.</p>
      <TextStyles of="title" />

      <h3 className={styles.panelTitle}>Linked to this policy</h3>
      <p className={styles.quietText}>These follow the policy details and update by themselves.</p>
      <ul className={styles.linkedList}>
        {COVER_BINDINGS.map((binding) => {
          const value = coverTextValue(policy, { content: { ...linkedContent(binding), prefix: undefined } as ReturnType<typeof linkedContent> }).trim();
          return (
            <li key={binding}>
              <button type="button" className={styles.linkedItem} onClick={() => commands.addLinked(binding)}>
                <span className={styles.linkedName}>{BINDING_LABELS[binding]}</span>
                <span className={styles.linkedValue}>{value || "Not filled in yet"}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className={styles.wideButton} onClick={commands.addDetailsBlock}>Add all document details</button>

      <h3 className={styles.panelTitle}>Shapes</h3>
      <div className={styles.shapeGrid}>
        {SHAPES.map(({ shape, label, keys, icon: Icon }) => (
          <Hint key={shape} label={label} keys={keys}>
            <button type="button" aria-label={label} className={styles.shapeButton} onClick={() => commands.addShape(shape)}><Icon size={22} strokeWidth={1.6} aria-hidden="true" /></button>
          </Hint>
        ))}
      </div>

      <h3 className={styles.panelTitle}>Company logo</h3>
      {logo ? (
        <button type="button" aria-label="Add the company logo" className={styles.logoButton} onClick={commands.addLogo}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={logo} alt="" />
        </button>
      ) : (
        <div className={styles.emptyNote}><ImagePlus size={17} aria-hidden="true" /><span>No logo yet. Add one in Company details, or upload an image.</span></div>
      )}
    </div>
  );
}
