import type { CoverComposition } from "@/lib/types";
import { normalizeHexColor } from "@/lib/document-themes";
import { useEditor, useTheme } from "../context";
import type { SwatchGroup } from "../fields";

const unique = (colors: readonly (string | null | undefined)[]) =>
  [...new Set(colors.map((color) => color ? normalizeHexColor(color)?.toUpperCase() : undefined).filter((color): color is string => Boolean(color)))];

function colorsOn({ background, elements }: CoverComposition): (string | null | undefined)[] {
  return [
    ...elements.flatMap((element) => element.type === "text" ? [element.color, element.gradient?.from, element.gradient?.to, element.outline?.color, element.offsetShadow?.color, element.highlight?.color] : element.type === "shape" ? [element.fill, element.stroke, element.gradient?.from, element.gradient?.to] : []),
    background.color, background.gradient?.from, background.gradient?.to, background.overlay?.color,
  ];
}

/** The theme's colours, then the ones already on this cover. */
export function useSwatches(): SwatchGroup[] {
  const { colors } = useTheme();
  const theme = unique([colors.primary, colors.primaryDark, colors.accent, colors.subheading, colors.ink, colors.muted, colors.line, colors.soft, colors.paper, "#FFFFFF", "#000000"]);
  // The colours of a finished step: a colour being picked should not fill the list with shades.
  const used = useEditor((state) => unique(colorsOn(state.history.present.composition)));
  return [{ name: "Theme", colors: theme.slice(0, 12) }, { name: "On this cover", colors: used.filter((color) => !theme.includes(color)).slice(0, 12) }];
}
