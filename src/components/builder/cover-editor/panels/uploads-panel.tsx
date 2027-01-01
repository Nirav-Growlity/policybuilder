"use client";

import * as React from "react";
import { ImageUp, LoaderCircle } from "lucide-react";
import { clsx } from "clsx";
import { coverAssetSource } from "@/components/policy/cover-layers";
import { useEditor, useTools } from "../context";
import { currentComposition } from "../editor-store";
import { MissingPicture } from "../missing-picture";
import type { PlacedAsset } from "../starters";
import { IMAGE_TYPES } from "../uploads";
import styles from "../cover-editor.module.css";

/** Reads the picture's own size, which layers keep only as their box. */
function measure(source: string, name: string, assetId: string): Promise<PlacedAsset> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve({ assetId, name, width: image.naturalWidth || 4, height: image.naturalHeight || 3 });
    image.onerror = () => resolve({ assetId, name, width: 4, height: 3 });
    image.src = source;
  });
}

export function UploadsPanel({ recent }: { recent: readonly PlacedAsset[] }) {
  const { editor, commands, assetScope, placeImages } = useTools();
  const uploading = useEditor((state) => state.uploading);
  const missing = useEditor((state) => state.missing);
  const used = useEditor((state) => {
    const { background, elements } = currentComposition(state);
    return [...new Set([background.assetId, ...elements.map((element) => element.type === "image" ? element.assetId : undefined)].filter((id): id is string => Boolean(id)))];
  });
  const names = useEditor((state) => currentComposition(state).elements.flatMap((element) => element.type === "image" ? [`${element.assetId}\n${element.altText}`] : []));
  const [over, setOver] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);

  const nameOf = (id: string) => recent.find((asset) => asset.assetId === id)?.name || names.find((entry) => entry.startsWith(`${id}\n`))?.slice(id.length + 1) || "Image";
  const images = [...recent.map((asset) => asset.assetId), ...used.filter((id) => !recent.some((asset) => asset.assetId === id))];
  const place = async (id: string) => {
    const known = recent.find((asset) => asset.assetId === id);
    commands.addImage(known ?? await measure(coverAssetSource(id, assetScope) ?? "", nameOf(id), id));
  };
  return (
    <div className={styles.panelBody}>
      <input ref={input} type="file" accept={IMAGE_TYPES} multiple hidden onChange={(event) => {
        placeImages([...(event.target.files ?? [])]);
        event.target.value = "";
      }} />
      <button type="button" className={clsx(styles.dropzone, over && styles.dropzoneOver)} onClick={() => input.current?.click()}
        onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); setOver(true); }}
        onDragLeave={(event) => { event.stopPropagation(); setOver(false); }}
        onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setOver(false); placeImages([...event.dataTransfer.files]); }}>
        <ImageUp size={20} aria-hidden="true" />
        <span>Upload an image</span>
        <small>Or drop it here or on the page. PNG, JPEG or WebP, up to 10 MB.</small>
      </button>
      {uploading.map((name, index) => <p key={`${name}${index}`} role="status" className={styles.uploading}><LoaderCircle size={15} className={styles.spinner} aria-hidden="true" /><span>Uploading {name}</span></p>)}
      {images.length ? (
        <>
          <h3 className={styles.panelTitle}>Images</h3>
          <ul className={styles.imageList}>
            {images.map((id) => missing.includes(id) ? <li key={id} className={styles.imageItem}><div className={styles.missingThumb}><MissingPicture /></div></li> : (
              <li key={id} className={styles.imageItem}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={coverAssetSource(id, assetScope, true)} alt={nameOf(id)} loading="lazy" onError={() => editor.pictureMissing(id)} />
                <div className={styles.imageActions}>
                  <button type="button" className={styles.quietButton} onClick={() => void place(id)}>Place</button>
                  <button type="button" className={styles.quietButton} onClick={() => commands.changeBackground({ assetId: id, fit: "cover", focalPoint: { x: 50, y: 50 } })}>Set as background</button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : <p className={styles.quietText}>Images you upload or place on this cover are listed here.</p>}
    </div>
  );
}
