"use client";

import * as React from "react";
import { clamp } from "../geometry";
import styles from "../cover-editor.module.css";

type FocalPoint = { x: number; y: number };

/** Shows the whole picture; the part under the marker always stays in view. */
export function FocalPicker({ source, value, onChange }: { source: string; value: FocalPoint; onChange: (value: FocalPoint) => void }) {
  const put = (x: number, y: number) => onChange({ x: Math.round(clamp(x, 0, 100)), y: Math.round(clamp(y, 0, 100)) });
  const follow = (event: React.PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    put((event.clientX - box.left) / box.width * 100, (event.clientY - box.top) / box.height * 100);
  };
  return (
    <div className={styles.focal}>
      <div className={styles.focalImage} role="slider" tabIndex={0} aria-label="Focus point of the image" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value.x} aria-valuetext={`${value.x}% across, ${value.y}% down`}
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); follow(event); }}
        onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) follow(event); }}
        onKeyDown={(event) => {
          const by = event.shiftKey ? 10 : 2;
          const move = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[event.key];
          if (!move) return;
          event.preventDefault();
          put(value.x + move[0], value.y + move[1]);
        }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={source} alt="" draggable={false} />
        <span aria-hidden="true" className={styles.focalMark} style={{ left: `${value.x}%`, top: `${value.y}%` }} />
      </div>
      <p className={styles.quietText}>Drag to the part that must stay visible.</p>
    </div>
  );
}
