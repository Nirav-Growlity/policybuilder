import { Block, MM, clamp, isDark, mix, onFill, textStyle, vivid, type Face, type Placed, type Setting } from "./kit";
import { NEAR_BLACK, WHITE, gradientOf, hardShadowOf, markerOf } from "./paint";
import type { CoverTextStyle } from "./types";

/**
 * Sixteen ways to set a cover title. All policy titles end in "Policy", so each
 * one gives the lead words the weight and keeps the last word quiet.
 */

/** Where the quiet part goes: under the main one by `gap` millimetres. */
function below(block: Block, above: Placed, setting: Setting, gap: number, color: string) {
  return block.put(setting, { top: above.bottom + gap, color: block.ink(color, setting.size) });
}

/** Short rules beside a line of small capitals, on whichever sides it leaves free. */
function flank(block: Block, setting: Setting, top: number, color: string, ruleColor: string, length: number, points: number) {
  const gap = setting.em * 0.8;
  const placed = block.put(setting, { top, color });
  const middle = (placed.top + placed.bottom) / 2;
  const before = Math.min(length, placed.left - gap);
  const after = Math.min(length, block.width - placed.right - gap);
  if (block.align !== "left" && before >= 4) block.rule("Title rule", placed.left - gap - before, middle, before, ruleColor, points);
  if (block.align !== "right" && after >= 4) block.rule("Title rule", placed.right + gap, middle, after, ruleColor, points);
  return placed;
}

const scriptCapitals = textStyle({
  id: "script-capitals",
  name: "Script and capitals",
  suits: "A warm, personal headline: people, wellbeing, labour and wage policies, or soft artwork.",
  compose(block) {
    const { letters, accent, second } = block.colours;
    const hero = block.set(block.main, { font: "Great Vibes", lineHeight: 1.04 }, { max: 96, min: 30, lines: 2, height: block.boxHeight * 0.7, gain: 1.1 });
    const main = block.put(hero, { top: 0, color: block.ink(accent, hero.size) });
    if (block.split) {
      const tail = block.sub("last", { font: "Montserrat", lineHeight: 1.2, bold: true, caps: true, track: 0.5 }, clamp(hero.size * 0.23, 13, 21));
      below(block, main, tail, hero.em * 0.06 + 2.5, letters);
    } else {
      block.rule("Title rule", block.side(48), main.bottom + hero.em * 0.08 + 4, 48, block.ink(second, 24), 1.5);
    }
  },
});

const outlineSolid = textStyle({
  id: "outline-solid",
  name: "Outline and solid",
  suits: "A bold, modern headline on a plain, calm background with room around it.",
  compose(block) {
    const { letters, accent } = block.colours;
    const face: Face = { font: "Archivo", lineHeight: 0.98, bold: true, caps: true, track: 0.005 };
    const hero = block.set(block.main, face, { max: 96, min: 30, lines: 3, height: block.boxHeight * 0.68, gain: 1.1 });
    const color = block.ink(letters, hero.size);
    // Thin letters drawn only by their edge need size; under it they are set solid.
    const hollow = hero.size >= 26;
    const main = block.put(hero, { top: 0, color, ...(hollow ? { outline: { color, width: 1.5 }, hollow: true } : {}) });
    if (block.split) {
      const tail = block.sub("last", { ...face, track: 0.07 }, clamp(hero.size * 0.7, 18, 52));
      below(block, main, tail, hero.em * 0.26 + 2, accent);
    } else {
      block.bar("Title bar", block.side(34), main.bottom + hero.em * 0.14 + 1.5, 34, 3.2, block.ink(accent, 24));
    }
  },
});

const gradientDisplay = textStyle({
  id: "gradient-display",
  name: "Gradient headline",
  suits: "A rich, confident magazine headline for flat or softly shaded backgrounds.",
  compose(block) {
    const { letters } = block.colours;
    const hero = block.set(block.main, { font: "Abril Fatface", lineHeight: 1.04, track: -0.005 }, { max: 96, min: 26, lines: 3, height: block.boxHeight * 0.74 });
    const gradient = gradientOf(block.colours, hero.size);
    const main = block.put(hero, { top: 0, color: gradient.from, gradient });
    if (block.split) {
      const tail = block.sub("last", { font: "Lato", lineHeight: 1.2, track: 0.01 }, clamp(hero.size * 0.36, 15, 30));
      below(block, main, tail, hero.em * 0.08 + 2, letters);
    }
  },
});

const marker = textStyle({
  id: "marker",
  name: "Marker highlight",
  suits: "A direct, friendly headline for staff-facing or awareness policies.",
  compose(block) {
    const { letters } = block.colours;
    const color = markerOf(block.colours);
    const face: Face = { font: "Libre Franklin", lineHeight: 1.44, bold: true, track: -0.01 };
    const hero = block.set(block.main, face, { max: 62, min: 20, lines: 3, height: block.boxHeight * 0.72 });
    // The letters line up with the title's place; the band reaches past them, as a pen would.
    const padding = clamp(hero.em * 0.09, 1, 3);
    const main = block.put(hero, { top: padding, color: onFill(color, WHITE, NEAR_BLACK), highlight: { color, padding: Math.round(padding * 100) / 100, radius: 0.6 } });
    if (block.split) {
      const tail = block.sub("last", { ...face, lineHeight: 1.2, bold: false }, clamp(hero.size * 0.6, 16, 32));
      below(block, main, tail, hero.em * 0.22 + padding + 1.5, letters);
    }
  },
});

const retroShadow = textStyle({
  id: "retro-shadow",
  name: "Retro shadow",
  suits: "A playful, vintage poster feel for culture, community and awareness themes.",
  compose(block) {
    const { accent, second, behind } = block.colours;
    const hero = block.set(block.main, { font: "Alfa Slab One", lineHeight: 1.1, caps: true, track: 0.014 }, { max: 72, min: 24, lines: 3, height: block.boxHeight * 0.68 });
    const { color, shade } = hardShadowOf(block.colours, hero.size);
    const depth = Math.round(clamp(hero.em * 0.075, 0.8, 2.4) * 100) / 100;
    const main = block.put(hero, { top: 0, color, offsetShadow: { color: shade, x: depth, y: depth } });
    if (block.split) {
      const tail = block.sub("last", { font: "Pacifico", lineHeight: 1.1 }, clamp(hero.size * 0.6, 18, 40));
      below(block, main, tail, hero.em * 0.1 + depth + 0.5, isDark(behind) ? vivid(accent, 0.66) : mix(vivid(second, 0.4), "#000000", 0.1));
    }
  },
});

const engraved = textStyle({
  id: "engraved",
  name: "Engraved rules",
  suits: "A formal, established look for governance, ethics and board-level policies.",
  compose(block) {
    const { letters, accent } = block.colours;
    const line = block.ink(accent, 24);
    const hero = block.set(block.main, { font: "Cinzel", lineHeight: 1.2, track: 0.04, caps: true }, { max: 62, min: 20, lines: 3, height: block.boxHeight * 0.6 });
    const pad = clamp(hero.em * 0.34, 4, 7.5);
    block.rule("Title rule", 0, 1, block.width, line, 2);
    block.rule("Title rule", 0, 3, block.width, line, 0.5);
    const main = block.put(hero, { top: 3 + pad, color: block.ink(letters, hero.size) });
    let bottom = main.bottom;
    if (block.split) {
      const tail = block.sub("last", { font: "Cinzel", lineHeight: 1.2, bold: true, track: 0.5, caps: true }, clamp(hero.size * 0.36, 14, 22), block.width * 0.7);
      bottom = flank(block, tail, main.bottom + pad * 0.85, block.ink(accent, tail.size), line, 26, 0.5).bottom;
    }
    block.rule("Title rule", 0, bottom + pad, block.width, line, 0.5);
    block.rule("Title rule", 0, bottom + pad + 2, block.width, line, 2);
  },
});

const poster = textStyle({
  id: "poster",
  name: "Condensed poster",
  suits: "A tall, loud campaign poster for safety, environment and action themes; strong photography.",
  compose(block) {
    const { letters, accent } = block.colours;
    const face: Face = { font: "Bebas Neue", lineHeight: 0.88, caps: true, track: 0.004 };
    const hero = block.set(block.main, face, { min: 30, lines: 3, height: block.boxHeight * 0.74, gain: 1.02 });
    const main = block.put(hero, { top: 0, color: block.ink(letters, hero.size) });
    const tail = block.split ? block.sub("last", { ...face, lineHeight: 1, track: 0.3 }, clamp(hero.size * 0.36, 18, 36)) : undefined;
    const width = Math.min(block.width, Math.max(main.right - main.left, tail?.ink ?? 0));
    const thickness = clamp(hero.em * 0.09, 2, 4);
    const gap = clamp(hero.em * 0.12, 2.5, 5);
    block.bar("Title bar", block.side(width), main.bottom + gap, width, thickness, block.ink(accent, 24));
    if (tail) block.put(tail, { top: main.bottom + gap * 2 + thickness, color: block.ink(accent, tail.size) });
  },
});

const italicCapitals = textStyle({
  id: "italic-caps",
  name: "Italic and capitals",
  suits: "An elegant editorial voice for sustainability reports, nature artwork and refined brands.",
  compose(block) {
    const { letters, accent } = block.colours;
    const hero = block.set(block.main, { font: "DM Serif Display", lineHeight: 1.04, italic: true, track: -0.008 }, { max: 96, min: 26, lines: 3, height: block.boxHeight * 0.74 });
    const main = block.put(hero, { top: 0, color: block.ink(letters, hero.size) });
    if (!block.split) {
      block.rule("Title rule", block.side(32), main.bottom + 5, 32, block.ink(accent, 24), 1.5);
      return;
    }
    const tail = block.sub("last", { font: "Lato", lineHeight: 1.2, bold: true, caps: true, track: 0.48 }, clamp(hero.size * 0.23, 13, 20), block.width * 0.6);
    flank(block, tail, main.bottom + hero.em * 0.06 + 3.5, block.ink(accent, tail.size), block.ink(accent, 24), 20, 1);
  },
});

const tagged = textStyle({
  id: "tagged",
  name: "Tagged headline",
  suits: "A crisp, contemporary layout for technology, procurement and supplier-facing policies.",
  compose(block) {
    const { letters, accent } = block.colours;
    const hero = block.set(block.main, { font: "Space Grotesk", lineHeight: 1.02, bold: true, track: -0.028 }, { max: 90, min: 24, lines: 3, height: block.boxHeight * 0.72 });
    const main = block.put(hero, { top: 0, color: block.ink(letters, hero.size) });
    const fill = block.ink(accent, 24);
    if (!block.split) {
      block.bar("Title bar", block.side(26), main.bottom + 5, 26, 4.5, fill, { radius: 2.25 });
      return;
    }
    const tail = block.sub("last", { font: "Space Grotesk", lineHeight: 1.2, bold: true, caps: true, track: 0.2 }, clamp(hero.size * 0.25, 14, 22));
    const side = tail.em * 0.95;
    const inset = tail.em * 0.5;
    const height = block.inkHeight(tail) + inset * 2;
    const width = tail.ink + side * 2;
    const x = block.side(width);
    const top = main.bottom + hero.em * 0.08 + 3;
    block.bar("Title tag", x, top, width, height, fill, { radius: height / 2 });
    block.put(tail, { top: top + inset, x: x + side - block.inkOffset(tail), color: onFill(fill, WHITE, NEAR_BLACK) });
  },
});

const handwritten = textStyle({
  id: "handwritten",
  name: "Handwritten underline",
  suits: "An approachable, human note for wellbeing, inclusion and employee-facing policies.",
  compose(block) {
    const { letters, accent } = block.colours;
    const hero = block.set(block.main, { font: "Caveat", lineHeight: 0.96, bold: true }, { max: 96, min: 30, lines: 3, height: block.boxHeight * 0.66, gain: 1.12 });
    const main = block.put(hero, { top: 0, color: block.ink(letters, hero.size) });
    const line = block.lastLine(main);
    const thickness = clamp(hero.em * 0.05, 1, 2.4);
    const width = Math.min(block.width - 2, line.width);
    const x = clamp(line.left, 1, block.width - width - 1);
    const tails = /[gjpqy]/.test(line.text);
    const y = line.baseline + hero.em * (tails ? 0.24 : 0.09);
    const color = block.ink(accent, 24);
    const rise = (length: number, degrees: number) => Math.abs(Math.sin(degrees * Math.PI / 180)) * length / 2;
    // Two quick strokes of a pen, the second shorter and a little steeper.
    block.bar("Underline stroke", x, y + rise(width, 1.3), width, thickness, color, { radius: thickness / 2, rotation: -1.3 });
    const short = width * 0.56;
    block.bar("Underline stroke", x + width - short - 1, y + rise(width, 1.3) + thickness * 1.5, short, thickness * 0.7, color, { radius: thickness / 2, rotation: -2.1 });
    if (block.split) {
      const tail = block.sub("last", { font: "Lato", lineHeight: 1.2, caps: true, bold: true, track: 0.42 }, clamp(hero.size * 0.19, 12.5, 17));
      block.put(tail, { top: y + rise(width, 1.3) * 2 + thickness * 2.6 + 3, color: block.ink(letters, tail.size) });
    }
  },
});

const sideTitle = textStyle({
  id: "side-title",
  name: "Turned side title",
  suits: "An architectural, gallery-like layout for structured artwork, grids and strong verticals.",
  compose(block) {
    const { letters, accent } = block.colours;
    const right = block.align === "right";
    const barColor = block.ink(accent, 24);
    const gap = 4;
    const strip = block.split ? 14 : 0;
    const taken = strip + (strip ? gap : 0) + 1.2 + gap + 1;
    const hero = block.set(block.main, { font: "Oswald", lineHeight: 1.08, bold: true, caps: true, track: 0.004 }, { max: 92, min: 24, lines: 3, width: block.width - taken, height: block.boxHeight * 0.82, gain: 1.04 });
    const tall = block.inkHeight(hero);
    const face: Face = { font: "Oswald", lineHeight: 1.2, caps: true, track: 0.34 };
    const turned = block.split ? block.sub("last", face, clamp(hero.size * 0.46, 16, 34), Math.max(tall, 28)) : undefined;
    const run = turned?.height ?? 0;
    const lead = (turned ? run + gap : 0) + 1.2 + gap;
    const total = lead + hero.ink;
    const start = block.side(total);
    // Where the title's letters start, and where the bar beside them stands.
    const heroLeft = right ? start : start + lead;
    const barX = right ? start + hero.ink + gap : start + lead - gap - 1.2;
    const top = turned ? Math.max(0, turned.ink - tall) : 0;
    const main = block.put(hero, { top, x: heroLeft - block.inkOffset(hero), color: block.ink(letters, hero.size) });
    const barTop = Math.min(main.top, turned ? main.bottom - turned.ink : main.top);
    block.bar("Title divider", barX, barTop, 1.2, main.bottom - barTop, barColor);
    if (turned) {
      const centre = right ? start + total - run / 2 : start + run / 2;
      const placed = block.put(turned, { top: 0, x: centre - turned.width / 2, color: block.ink(accent, turned.size) });
      // Turned a quarter about its own middle, its letters ending level with the title's.
      const element = placed.element;
      element.rotation = right ? 90 : -90;
      element.y = main.bottom - turned.ink / 2 - element.height / 2;
    }
    block.rule("Title rule", 0, main.bottom + 6, block.width, barColor, 1);
  },
});

const technical = textStyle({
  id: "technical",
  name: "Technical mono",
  suits: "A precise, engineering tone for data, IT, quality and measured-target policies.",
  compose(block) {
    const { letters, accent, second } = block.colours;
    const line = block.ink(accent, 24);
    const hero = block.set(block.main, { font: "JetBrains Mono", lineHeight: 1.14, bold: true, track: -0.04 }, { max: 66, min: 20, lines: 3, height: block.boxHeight * 0.7 });
    const main = block.put(hero, { top: 0, color: block.ink(letters, hero.size) });
    let bottom = main.bottom;
    if (block.split) {
      const tail = block.sub("last", { font: "JetBrains Mono", lineHeight: 1.2, bold: true, caps: true, track: 0.3 }, clamp(hero.size * 0.3, 14, 22), block.width * 0.6);
      const square = tail.em * 0.62;
      const gap = tail.em * 0.6;
      // Tracked capitals carry their spacing after the last letter too.
      const width = square + gap + tail.ink + tail.letterSpacing * MM;
      const x = block.side(width);
      const top = main.bottom + hero.em * 0.1 + 4;
      const placed = block.put(tail, { top, x: x + square + gap - block.inkOffset(tail), color: block.ink(accent, tail.size) });
      const middle = (placed.top + placed.bottom) / 2;
      block.bar("Title marker", x, middle - square / 2, square, square, block.ink(second, 24));
      const reach = block.align === "center" ? (block.width - width) / 2 - gap : block.width - width - gap;
      if (reach > 6) {
        if (block.align !== "left") block.rule("Title rule", x - gap - reach, middle, reach, line, 1);
        if (block.align !== "right") block.rule("Title rule", x + width + gap, middle, reach, line, 1);
      }
      bottom = placed.bottom;
    } else {
      block.rule("Title rule", 0, bottom + 6, block.width, line, 0.75);
    }
  },
});

const classic = textStyle({
  id: "classic",
  name: "Quiet classic",
  suits: "An understated serif title that suits any formal policy and busy or detailed artwork.",
  compose(block) {
    const { letters, accent } = block.colours;
    const hero = block.set(block.main, { font: "EB Garamond", lineHeight: 1.04, track: -0.008 }, { max: 96, min: 24, lines: 3, height: block.boxHeight * 0.68 });
    const main = block.put(hero, { top: 0, color: block.ink(letters, hero.size) });
    const ruleY = main.bottom + clamp(hero.em * 0.2, 3.5, 7);
    block.rule("Title rule", block.side(24), ruleY, 24, block.ink(accent, 24), 1.25);
    if (block.split) {
      const tail = block.sub("last", { font: "EB Garamond", lineHeight: 1.15, italic: true }, clamp(hero.size * 0.52, 18, 40));
      block.put(tail, { top: ruleY + clamp(hero.em * 0.16, 3, 6), color: block.ink(accent, tail.size) });
    }
  },
});

const panel = textStyle({
  id: "panel",
  name: "Reversed panel",
  suits: "A solid corporate block that keeps the title readable over photographs and textured artwork.",
  compose(block) {
    const { letters, accent } = block.colours;
    const fill = block.ink(accent, 24);
    const face: Face = { font: "IBM Plex Sans", lineHeight: 1.1, bold: true, track: -0.016 };
    const hero = block.set(block.main, face, { max: 72, min: 20, lines: 3, width: block.width - 16, height: block.boxHeight * 0.62 });
    const pad = clamp(hero.em * 0.38, 5, 8);
    const height = block.inkHeight(hero) + pad * 2;
    block.bar("Title panel", 0, 0, block.width, height, fill);
    block.put(hero, { top: pad, from: pad, to: block.width - pad, color: onFill(fill, WHITE, NEAR_BLACK) });
    if (block.split) {
      const tail = block.sub("last", { ...face, bold: false, track: 0 }, clamp(hero.size * 0.55, 16, 30));
      // Level with the panel's edge, where the lines under the title start too.
      block.put(tail, { top: height + pad * 0.7, color: block.ink(letters, tail.size) });
    }
  },
});

const sideBar = textStyle({
  id: "side-bar",
  name: "Side bar",
  suits: "A clean Swiss layout for clear, factual policies and pages with plenty of open space.",
  compose(block) {
    const { letters, accent } = block.colours;
    const centred = block.align === "center";
    const bar = 4;
    const inset = centred ? 0 : bar + 6;
    const region = { from: block.align === "left" ? inset : 0, to: block.align === "right" ? block.width - inset : block.width };
    const face: Face = { font: "Inter", lineHeight: 1.03, bold: true, track: -0.032 };
    const hero = block.set(block.main, face, { max: 86, min: 24, lines: 3, width: block.width - inset, height: block.boxHeight * 0.72 });
    const top = centred ? 11 : 1.5;
    const main = block.put(hero, { top, ...region, color: block.ink(letters, hero.size) });
    let bottom = main.bottom;
    if (block.split) {
      const tail = block.sub("last", { ...face, bold: false, track: -0.01 }, clamp(hero.size * 0.6, 16, 38), block.width - inset);
      bottom = block.put(tail, { top: main.bottom + hero.em * 0.09 + 1.5, ...region, color: block.ink(accent, tail.size) }).bottom;
    }
    const color = block.ink(accent, 24);
    if (centred) block.bar("Title bar", block.side(30), 0, 30, 3.5, color);
    else block.bar("Title bar", block.align === "left" ? 0 : block.width - bar, 0, bar, bottom + 1.5, color);
  },
});

const wideLight = textStyle({
  id: "wide",
  name: "Wide and light",
  suits: "An airy, premium look with generous letter spacing for minimal pages and quiet artwork.",
  compose(block) {
    const { letters, accent } = block.colours;
    const line = block.ink(accent, 24);
    const hero = block.set(block.main, { font: "Lato", lineHeight: 1.36, caps: true, track: 0.2 }, { max: 48, min: 18, lines: 3, height: block.boxHeight * 0.66, gain: 1.08 });
    block.rule("Title rule", block.side(16), 1, 16, line, 1.5);
    const main = block.put(hero, { top: 7, color: block.ink(letters, hero.size) });
    if (block.split) {
      const tail = block.sub("last", { font: "Cormorant Garamond", lineHeight: 1.15, italic: true }, clamp(hero.size * 1.08, 20, 40));
      below(block, main, tail, hero.em * 0.3 + 1.8, accent);
    }
  },
});

export const TEXT_STYLES: readonly CoverTextStyle[] = [
  scriptCapitals, outlineSolid, gradientDisplay, marker, retroShadow, engraved, poster, italicCapitals,
  tagged, handwritten, sideTitle, technical, classic, panel, sideBar, wideLight,
];
