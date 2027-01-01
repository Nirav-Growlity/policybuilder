// Covers for scripts/cover-output-check.ts: every kind of cover the app can hold.
import sharp from "sharp";
import { aiCoverTitleBox, createAICoverComposition, fallbackAICoverLayout } from "../lib/ai/cover";
import { readCoverGround, settleAICover, settleCoverLogo } from "../lib/ai/cover-contrast";
import { toAuthoredCover } from "../lib/authored-cover";
import { rememberLogoSize } from "../lib/logo-artwork";
import { decodeLogoDataUrl, prepareRunningLogo } from "../lib/running-logo";
import { coverDetailElements, getActiveCoverComposition, normalizeCoverComposition } from "../lib/cover-composition";
import { applyCoverTextStyle, coverTextStyles } from "../lib/cover-text-styles";
import { getPolicyProfile } from "../lib/constants";
import { coverGallery } from "../lib/cover-gallery";
import { TEMPLATE_LAYOUT_ID, pictureCover, pictureGround, pictureLayouts } from "../lib/cover-gallery/on-picture";
import { applyCoverTextLook, applyCoverTextSet, coverTextLooks } from "../lib/cover-text-looks";
import { makeSamplePolicy } from "../lib/store";
import type { CoverComposition, Policy } from "../lib/types";
import { fixtureLogo, fixturePhoto } from "./cover-editor-fixture.mjs";
import { savedAICover } from "./saved-ai-cover";

export type CoverOutputCase = { name: string; policy: Policy };

const page = { rotation: 0, opacity: 1, visible: true, locked: false };
const text = { ...page, type: "text" as const, fontFamily: "Public Sans", fontSize: 12, color: "#1D2822", bold: false, italic: false, underline: false, align: "left" as const, lineHeight: 1.2, letterSpacing: 0 };

/** `prefix` picks cases by name. The ready-made designs ("design"), text styles ("style") and looks for other text ("look") are many, so they and the layouts on AI pictures ("picture") only come when it asks for them. */
export async function coverOutputCases(prefix = ""): Promise<CoverOutputCase[]> {
  const sample = makeSamplePolicy();
  const logo = await fixtureLogo();
  const photo = `data:image/jpeg;base64,${(await sharp(await fixturePhoto()).jpeg({ quality: 88 }).toBuffer()).toString("base64")}`;
  const withLogo = { ...sample, company: { ...sample.company, companyLogo: logo } };
  const portrait = `data:image/jpeg;base64,${(await sharp(await fixturePhoto()).resize(1240, 1754, { fit: "cover" }).jpeg().toBuffer()).toString("base64")}`;
  const legacy: CoverComposition = {
    schemaVersion: 1, sourceTemplateId: sample.documentTheme || "standard-pack",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [
      { ...text, id: "cover-policy-title", x: 22, y: 84, width: 166, height: 60, zIndex: 10, content: { kind: "binding", binding: "policyTitle" }, fontFamily: "Libre Caslon Text", fontSize: 34 },
      { ...text, id: "cover-company-name", x: 22, y: 32, width: 166, height: 18, zIndex: 11, bold: true, content: { kind: "binding", binding: "companyName" } },
      { ...text, id: "text-1", x: 22, y: 170, width: 100, height: 20, zIndex: 12, content: { kind: "literal", text: "User note that was never printed" } },
    ],
  };
  const authored = {
    schemaVersion: 1, authored: true, sourceTemplateId: "custom",
    background: { color: "#F4EFE6", fit: "cover", focalPoint: { x: 82, y: 20 }, assetId: photo, overlay: { color: "#0B2B26", opacity: 0.7, from: "bottom" } },
    elements: [
      { ...page, id: "block", type: "shape", shape: "rectangle", fill: "#0F766E", stroke: null, strokeWidth: 0, cornerRadius: 6, x: 18, y: 24, width: 90, height: 70, zIndex: 1 },
      { ...page, id: "wash", type: "shape", shape: "rectangle", fill: null, gradient: { from: "#FFFFFF", to: "#4186F3", angle: 90 }, stroke: "#0B2B26", strokeWidth: 1, cornerRadius: 0, x: 120, y: 24, width: 70, height: 30, zIndex: 2 },
      { ...page, id: "wedge", type: "shape", shape: "triangle", fill: "#F2C14E", stroke: null, strokeWidth: 0, cornerRadius: 0, x: -10, y: 230, width: 120, height: 80, zIndex: 3 },
      { ...text, id: "title", x: 26, y: 34, width: 150, height: 20, zIndex: 4, content: { kind: "binding", binding: "policyTitle" }, uppercase: true, fontFamily: "Archivo", bold: true, fontSize: 40, color: "#FFFFFF" },
      { ...page, id: "disc", type: "shape", shape: "ellipse", fill: "#E4572E", stroke: null, strokeWidth: 0, cornerRadius: 0, opacity: 0.85, x: 92, y: 52, width: 34, height: 34, zIndex: 5 },
      { ...page, id: "rule", type: "shape", shape: "line", fill: null, stroke: "#FFFFFF", strokeWidth: 2, cornerRadius: 0, x: 26, y: 206, width: 158, height: 4, zIndex: 6 },
      { ...page, id: "photo", type: "image", assetId: photo, fit: "cover", focalPoint: { x: 78, y: 25 }, altText: "Hills", cornerRadius: 8, x: 128, y: 110, width: 60, height: 60, rotation: 8, zIndex: 7 },
      { ...text, id: "date", x: 26, y: 214, width: 90, height: 6, zIndex: 8, content: { kind: "binding", binding: "effectiveDate", prefix: "Effective date: ", dateFormat: "short" }, color: "#FFFFFF" },
      { ...text, id: "revision", x: 116, y: 214, width: 68, height: 6, zIndex: 9, align: "right", content: { kind: "binding", binding: "revision", prefix: "Revision no.: " }, color: "#FFFFFF" },
      { ...text, id: "note", x: 26, y: 110, width: 90, height: 40, zIndex: 10, verticalAlign: "bottom", opacity: 0.6, italic: true, fontFamily: "Source Serif 4", fontSize: 15, content: { kind: "literal", text: "Bottom aligned note at sixty percent opacity, wrapping over a few lines." } },
      { ...page, id: "logo", type: "logo", fit: "contain", focalPoint: { x: 50, y: 50 }, altText: "Company logo", x: 126, y: 60, width: 60, height: 18, zIndex: 11 },
    ],
  } as unknown as CoverComposition;
  const manual = (policy: Policy, coverComposition?: CoverComposition): Policy => ({ ...policy, coverComposition, aiCoverComposition: undefined, activeCoverVariant: "manual" });
  const withAI = (policy: Policy, aiCoverComposition: CoverComposition): Policy => ({ ...policy, coverComposition: undefined, activeCoverVariant: "ai", aiCoverComposition });
  /** An AI cover as they were saved before they had text styles. It has to go on printing the same. */
  const ai = (policy: Policy, titleFont?: string): Policy => withAI(policy, savedAICover(portrait, { logo: Boolean(policy.company.companyLogo), titleFont }));
  const generated = (policy: Policy, textStyle: string): Policy => withAI(policy, createAICoverComposition(policy, portrait, fallbackAICoverLayout(), { textStyle, titleColor: "#FFFFFF", accentColor: "#F2C14E", secondColor: "#DCEBE4", brandColor: "#FFFFFF", bodyFontFamily: "Public Sans" }));
  /** An AI cover held against its artwork, as the route does it: that is where a logo plate and bands behind small text come from. */
  const settled = async (policy: Policy, artwork: string): Promise<Policy> => {
    const picture = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="1754">${artwork}</svg>`)).png().toBuffer();
    const layout = fallbackAICoverLayout(), box = aiCoverTitleBox(layout);
    const pick = { textStyle: "poster", titleColor: "#FFFFFF", accentColor: "#F2C14E", secondColor: "#DCEBE4", brandColor: "#FFFFFF", bodyFontFamily: "Public Sans" };
    const made = createAICoverComposition(policy, `data:image/png;base64,${picture.toString("base64")}`, layout, pick);
    const { ground } = await readCoverGround(policy, made.background, picture);
    return withAI(policy, await settleCoverLogo(policy, (await settleAICover(policy, made, ground, box, [{ ...pick, source: "ai" }], 1)).composition, ground));
  };
  const withoutLogo = (policy: Policy): Policy => ({ ...policy, company: { ...policy.company, companyLogo: "" } });
  const night = '<rect width="1240" height="1754" fill="#0A1C28"/><circle cx="980" cy="1300" r="420" fill="#1F6F64"/>';
  const checks = '<defs><pattern id="c" width="120" height="120" patternUnits="userSpaceOnUse"><rect width="120" height="120" fill="#F4F1E8"/><path d="M0 0h60v60H0zM60 60h60v60H60z" fill="#12324A"/></pattern></defs><rect width="1240" height="1754" fill="url(#c)"/>';
  const plated = await settled(withLogo, night), banded = await settled(withLogo, checks);
  const cases = [
    { name: "standard-name", policy: manual(sample) },
    { name: "standard-logo", policy: manual(withLogo) },
    { name: "legacy-manual", policy: manual(sample, legacy) },
    { name: "ai-name", policy: ai(sample) },
    { name: "ai-logo", policy: ai(withLogo) },
    // Their titles are wider than estimated, so they take a line more than planned, and the dates have to stay clear of it.
    { name: "ai-wide-title", policy: ai(sample, "Libre Caslon Text") },
    { name: "ai-wide-title-long", policy: ai({ ...sample, policyType: "labour-human-rights" }) },
    { name: "authored", policy: manual(withLogo, authored) },
    { name: "generated-ai-name", policy: generated(sample, "retro-shadow") },
    { name: "generated-ai-logo", policy: generated(withLogo, "gradient-display") },
    { name: "generated-ai-plate", policy: plated },
    { name: "generated-ai-plate-name", policy: withoutLogo(plated) },
    { name: "generated-ai-bands", policy: banded },
    { name: "generated-ai-bands-name", policy: withoutLogo(banded) },
  ];
  if (prefix.startsWith("look")) return lookCases(sample, portrait, manual);
  if (prefix.startsWith("picture")) {
    const picture = Buffer.from(portrait.split(",")[1], "base64");
    /** The layouts of the Designs panel on an AI cover, set on its picture. */
    const laid = async (policy: Policy, id: string, artwork: Buffer = picture): Promise<CoverOutputCase> => {
      const made = createAICoverComposition(policy, artwork === picture ? portrait : `data:image/png;base64,${artwork.toString("base64")}`, fallbackAICoverLayout());
      const cover = pictureCover(policy, made)!;
      const { ground } = await readCoverGround(policy, pictureGround(cover).background, artwork);
      const layout = pictureLayouts(policy, cover, ground, made).find((item) => item.id === id)!;
      return { name: `picture-${id}`, policy: withAI(policy, normalizeCoverComposition(layout.build())!) };
    };
    const busy = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="1754">${checks}</svg>`)).png().toBuffer();
    return [await laid(sample, TEMPLATE_LAYOUT_ID), await laid(withLogo, "quiet"), await laid(sample, "swiss"), await laid(withLogo, "framed", busy)];
  }
  const cover = (elements: unknown[], background: Partial<CoverComposition["background"]> = {}) => ({
    schemaVersion: 1, authored: true, sourceTemplateId: "custom",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 }, ...background }, elements,
  }) as unknown as CoverComposition;
  const literal = (value: string) => ({ kind: "literal", text: value });
  const shape = { ...page, type: "shape", stroke: null, strokeWidth: 0, cornerRadius: 0, fill: "#0F766E" };
  const longTitle = "Occupational Health, Safety, Wellbeing and Environmental Management Policy";
  const wide = cover([
    ...[["Montserrat", 6], ["Archivo", 78], ["JetBrains Mono", 150], ["Playfair Display", 222]].map(([fontFamily, y], index) => ({ ...text, id: `caps-${index}`, x: 14, y, width: 182, height: 60, zIndex: index + 1, content: literal(longTitle), uppercase: true, bold: true, fontFamily, fontSize: 30, lineHeight: 1.05 })),
  ]);
  // Every line sits on a rule at its box edge, so a different baseline or line break shows at once.
  const faces = cover(["Arial", "Calibri", "Cambria", "Georgia", "Times New Roman", "Source Serif 4", "Fraunces", "Poppins", "Caveat", "Merriweather", "Noto Sans", "EB Garamond"].flatMap((fontFamily, index) => {
    const x = 12 + (index % 2) * 96, y = 12 + Math.floor(index / 2) * 46;
    return [
      { ...shape, id: `rule-${index}`, shape: "rectangle", fill: "#E8EEF5", x, y, width: 88, height: 40, zIndex: 0 },
      { ...text, id: `face-${index}`, x, y, width: 88, height: 40, zIndex: 1, content: literal(`${fontFamily}: Ägypten – “quality” & jumping façades, São Paulo`), fontFamily, fontSize: 19, italic: index % 4 === 3, bold: index % 3 === 1, lineHeight: 1.2, verticalAlign: (["top", "middle", "bottom"] as const)[Math.floor(index / 4)] },
    ];
  }));
  const layers = cover([
    { ...text, id: "under", x: 20, y: 30, width: 170, height: 40, zIndex: 1, content: literal("UNDER THE SHAPE"), fontFamily: "Montserrat", bold: true, fontSize: 52, color: "#12324A" },
    { ...shape, id: "veil", shape: "rectangle", fill: "#F2C14E", opacity: 0.75, x: 60, y: 24, width: 70, height: 50, rotation: -12, zIndex: 2 },
    { ...text, id: "over", x: 62, y: 44, width: 70, height: 12, zIndex: 3, content: literal("Over the shape"), fontSize: 22, bold: true, shadow: true, color: "#FFFFFF" },
    { ...page, id: "picture", type: "image", assetId: photo, fit: "cover", focalPoint: { x: 10, y: 90 }, altText: "Hills", cornerRadius: 60, x: 96, y: 40, width: 60, height: 60, zIndex: 4 },
    { ...text, id: "on-picture", x: 100, y: 78, width: 60, height: 10, zIndex: 5, content: literal("Caption on the photo"), fontSize: 16, color: "#FFFFFF", opacity: 0.7 },
    { ...text, id: "turned", x: 0, y: 190, width: 90, height: 14, rotation: -90, zIndex: 6, content: literal("Turned a quarter"), fontFamily: "Georgia", fontSize: 28 },
    { ...text, id: "tilted", x: 90, y: 170, width: 90, height: 14, rotation: 30, zIndex: 7, align: "center", content: literal("Tilted thirty degrees"), fontFamily: "Georgia", fontSize: 24, underline: true },
    ...([-45, -100, 135, 180, 60] as const).map((rotation, index) => ({ ...text, id: `angle-${index}`, x: 40 + index * 28, y: 226, width: 34, height: 8, rotation, zIndex: 20 + index, align: (["left", "right", "center"] as const)[index % 3], content: literal(`Angle ${rotation}`), fontSize: 14 })),
    { ...shape, id: "line-thick", shape: "line", fill: null, stroke: "#E4572E", strokeWidth: 12, x: 20, y: 120, width: 170, height: 1, zIndex: 8 },
    { ...text, id: "spaced", x: 20, y: 270, width: 170, height: 10, zIndex: 9, align: "right", letterSpacing: 6, uppercase: true, content: literal("Letter spaced"), fontSize: 18 },
  ]);
  const bleed = cover([
    { ...shape, id: "corner", shape: "ellipse", gradient: { from: "#0F766E", to: "#F2C14E", angle: 45 }, x: -60, y: -60, width: 160, height: 160, zIndex: 1 },
    { ...shape, id: "band", shape: "rectangle", fill: "#12324A", x: -40, y: 130, width: 290, height: 40, rotation: -20, zIndex: 2 },
    { ...shape, id: "outline", shape: "rectangle", fill: null, stroke: "#E4572E", strokeWidth: 10, cornerRadius: 12, x: 150, y: 20, width: 90, height: 60, rotation: 35, zIndex: 3 },
    { ...shape, id: "wedge", shape: "triangle", fill: "#E4572E", stroke: "#12324A", strokeWidth: 8, x: 100, y: 220, width: 160, height: 110, rotation: 12, zIndex: 4 },
    { ...page, id: "photo", type: "image", assetId: photo, fit: "cover", focalPoint: { x: 100, y: 0 }, altText: "Hills", x: -50, y: 215, width: 110, height: 110, rotation: 45, zIndex: 5 },
    { ...text, id: "title", x: 30, y: 100, width: 150, height: 20, zIndex: 6, content: { kind: "binding", binding: "policyTitle" }, fontSize: 32 },
  ], { gradient: { from: "#F4EFE6", to: "#9CC4C0", angle: 135 }, overlay: { color: "#0B2B26", opacity: 0.35, from: "top" } });
  const bordered = (policy: Policy): Policy => ({ ...policy, documentThemeOverrides: { schemaVersion: 1, pageBorder: { enabled: true, widthPt: 3, insetMm: 8, color: "#E4572E", scope: "all" } } });
  const details = (effectiveDate: string, revNum: string): Policy => ({ ...sample, company: { ...sample.company, effectiveDate, revNum } });
  cases.push(
    { name: "wide-capitals", policy: manual(sample, wide) },
    { name: "faces", policy: manual(sample, faces) },
    { name: "layers", policy: manual(sample, layers) },
    { name: "bleed", policy: manual(sample, bleed) },
    { name: "border-standard", policy: manual(bordered(sample)) },
    { name: "border-authored", policy: manual(bordered(sample), bleed) },
    { name: "border-ai", policy: ai(bordered(sample)) },
    { name: "empty-date", policy: manual(details("", "03")) },
    { name: "empty-revision", policy: manual(details("2026-04-01", "")) },
    { name: "empty-both", policy: manual(details("", "")) },
    { name: "empty-date-ai", policy: ai(details("", "03")) },
    { name: "empty-both-ai", policy: ai(details("", "")) },
  );
  cases.push(...letteringCases().map(({ name, elements, background }) => ({ name: `effect-${name}`, policy: manual(sample, cover(elements, background)) })));
  // No policy type has a one-word title, so one that no other case uses is given one. All of it is the last part.
  getPolicyProfile("living-wage").label = "Anticorruption";
  cases.push({ name: "effect-parts-one-word", policy: manual({ ...sample, policyType: "living-wage" }, cover([
    { ...text, id: "lead", role: "titleLead", x: 16, y: 20, width: 178, height: 16, zIndex: 10, fontFamily: "Archivo", bold: true, fontSize: 30, content: { kind: "binding", binding: "policyTitle", part: "lead" }, highlight: { color: "#F2C14E", padding: 2, radius: 1.5 } },
    { ...text, id: "last", role: "titleLast", x: 16, y: 40, width: 178, height: 30, zIndex: 11, fontFamily: "Archivo", bold: true, fontSize: 60, content: { kind: "binding", binding: "policyTitle", part: "last" }, gradient: { from: "#0B5FFF", to: "#E4572E" }, offsetShadow: { color: "#F2C14E", x: 1.2, y: 1.2 } },
  ])) });
  // The editor knows the logo's size from the preview; here it is measured.
  for (const { policy } of cases) {
    const logo = decodeLogoDataUrl(policy.company.companyLogo);
    if (!logo) continue;
    const { widthPx, heightPx } = await prepareRunningLogo(logo);
    rememberLogoSize(policy.company.companyLogo!, { width: widthPx, height: heightPx });
  }
  // The same covers as the editor opens them, to hold against what they printed before.
  const converted = cases.filter(({ name }) => /^(?:standard|legacy|ai)-/.test(name))
    .map(({ name, policy }) => ({ name: `converted-${name}`, policy: manual(policy, toAuthoredCover(policy, getActiveCoverComposition(policy))) }));
  if (prefix.startsWith("design")) {
    const withPhoto: Policy = { ...sample, featureImage: { dataUrl: photo, mimeType: "image/jpeg", width: 1600, height: 1000, placement: "cover", focalPosition: { x: 30, y: 40 }, altText: "Hills" } };
    const design = (policy: Policy, id: string, name = `design-${id}`) => {
      const found = coverGallery(policy).find((item) => item.id === id);
      return found ? [{ name, policy: manual(policy, found.build()) }] : [];
    };
    return [
      ...coverGallery(sample).flatMap(({ id }) => design(id === "photo" ? withPhoto : sample, id)),
      ...design(withLogo, "split", "design-split-logo"),
    ];
  }
  if (prefix.startsWith("style")) {
    const grounds = { light: { color: "#F4EFE6" }, dark: { color: "#0B2B26" } };
    return coverTextStyles.flatMap(({ id }) => Object.entries(grounds).flatMap(([ground, background]) => (["sustainable-procurement", "ethics"] as const).map((policyType) => {
      const policy: Policy = { ...sample, policyType };
      const plain = cover([
        { ...text, id: "title", role: "title", x: 20, y: 84, width: 160, height: 60, zIndex: 10, content: { kind: "binding", binding: "policyTitle" }, fontFamily: "Archivo", bold: true, fontSize: 36, color: ground === "dark" ? "#FFFFFF" : "#12324A" },
        ...coverDetailElements(policy, { x: 20, y: 150, width: 120, zIndex: 11, align: "left", fontFamily: "Public Sans", fontSize: 12, lineHeight: 1.35, color: ground === "dark" ? "#FFFFFF" : "#12324A" }),
      ], background);
      return { name: `style-${id}-${ground}-${policyType}`, policy: manual(policy, applyCoverTextStyle(policy, plain, id)) };
    })));
  }
  return [...cases, ...converted];
}

/** The lettering effects: one page each, then the ones that go together, turned, aligned and faded. */
function letteringCases(): { name: string; elements: unknown[]; background?: { color: string } }[] {
  const literal = (value: string) => ({ kind: "literal", text: value });
  const title = { kind: "binding", binding: "policyTitle" };
  const gradient = { from: "#0B5FFF", to: "#E4572E" };
  const outline = { color: "#12324A", width: 1.2 };
  const offsetShadow = { color: "#F2C14E", x: 1.2, y: 1.2 };
  const highlight = { color: "#F2C14E", padding: 2, radius: 1.5 };
  /** The same words in four fonts and sizes, so one look tells whether an effect follows the font. */
  const sheet = (effect: object, fonts = ["Archivo", "Bebas Neue", "Georgia", "Open Sans"]) => fonts.map((fontFamily, index) => ({
    ...text, id: `sheet-${index}`, x: 16, y: 16 + index * 68, width: 178, height: 50, zIndex: index + 1, fontFamily, bold: index % 2 === 0, fontSize: [50, 46, 36, 24][index], lineHeight: 1.1,
    content: literal("Énergie & Quality\nPolicy, first page"), ...effect,
  }));
  const at = (id: string, y: number, extra: object) => ({ ...text, id, x: 16, y, width: 178, height: 20, zIndex: 10, fontFamily: "Archivo", bold: true, fontSize: 34, content: title, ...extra });
  return [
    { name: "gradient", elements: sheet({ gradient }, ["Archivo", "Playfair Display", "Georgia", "Caveat"]) },
    { name: "outline", elements: sheet({ outline, color: "#F2C14E" }) },
    { name: "hollow", elements: sheet({ outline, hollow: true }) },
    { name: "offset-shadow", elements: sheet({ offsetShadow, color: "#12324A" }, ["Archivo", "Abril Fatface", "Montserrat", "Lora"]) },
    { name: "highlight", elements: sheet({ highlight, color: "#12324A" }, ["Archivo", "Fraunces", "Georgia", "Poppins"]) },
    { name: "soft-shadow", background: { color: "#D9E4DE" }, elements: [
      ...sheet({ shadow: true, color: "#FFFFFF" }).slice(0, 2),
      ...[8, 10, 12, 16, 22].map((fontSize, index) => at(`small-${index}`, 160 + index * 18, { fontSize, bold: false, fontFamily: "Public Sans", shadow: true, color: "#FFFFFF", content: literal(`Effective date: 1 April 2026, at ${fontSize} points`) })),
    ] },
    { name: "together", elements: [
      at("gradient-outline", 14, { gradient, outline }),
      at("gradient-highlight", 58, { gradient: { from: "#FFFFFF", to: "#F2C14E" }, highlight: { color: "#12324A", padding: 3, radius: 0 } }),
      at("outline-shadow", 104, { outline, offsetShadow, color: "#FFFFFF" }),
      at("hollow-highlight", 148, { outline, hollow: true, highlight }),
      at("shadow-highlight", 192, { offsetShadow: { color: "#12324A", x: -0.8, y: 1 }, highlight, color: "#E4572E" }),
      at("all-underlined", 236, { gradient, outline: { color: "#12324A", width: 0.5 }, highlight: { color: "#E8EEF5", padding: 2, radius: 20 }, underline: true }),
    ] },
    { name: "turned", elements: [
      at("tilt", 40, { rotation: -8, highlight, offsetShadow: { color: "#E4572E", x: 1, y: 1 } }),
      at("tilt-gradient", 95, { rotation: 20, x: 60, width: 130, gradient, outline: { color: "#12324A", width: 0.6 } }),
      at("quarter", 190, { rotation: -90, x: -20, width: 110, fontSize: 28, offsetShadow }),
      at("quarter-highlight", 190, { rotation: 90, x: 40, width: 110, fontSize: 28, highlight }),
      at("upside", 236, { rotation: 180, x: 110, width: 84, fontSize: 24, shadow: true, color: "#FFFFFF", highlight: { color: "#0F766E", padding: 2, radius: 2 } }),
    ] },
    { name: "aligned", elements: [
      at("centre", 14, { align: "center", gradient, x: 40, width: 130 }),
      at("right", 70, { align: "right", highlight, x: 40, width: 130 }),
      at("centre-tracked", 126, { align: "center", letterSpacing: 5, uppercase: true, fontSize: 22, highlight, offsetShadow: { color: "#FFFFFF", x: 0.5, y: 0.5 }, x: 40, width: 130 }),
      at("right-tracked", 176, { align: "right", letterSpacing: 4, uppercase: true, fontSize: 24, outline, hollow: true, x: 40, width: 130 }),
      at("bottom", 212, { align: "center", verticalAlign: "bottom", height: 60, lineHeight: 0.85, uppercase: true, gradient, x: 40, width: 130 }),
    ] },
    { name: "faded", background: { color: "#E8EEF5" }, elements: [
      at("gradient", 14, { opacity: 0.5, gradient }),
      at("highlight", 64, { opacity: 0.5, highlight }),
      at("offset", 114, { opacity: 0.5, outline, offsetShadow, color: "#FFFFFF" }),
      at("soft", 164, { opacity: 0.5, shadow: true, color: "#FFFFFF" }),
      at("hollow", 214, { opacity: 0.5, outline, hollow: true, highlight }),
    ] },
    { name: "parts", elements: [
      at("lead", 20, { role: "titleLead", fontSize: 30, content: { ...title, part: "lead" }, outline: { color: "#12324A", width: 0.8 }, hollow: true }),
      at("last", 40, { role: "titleLast", fontSize: 60, content: { ...title, part: "last" }, gradient }),
    ] },
    { name: "missing-letters", elements: ["Abril Fatface", "DM Serif Display", "Cinzel", "Bebas Neue", "Great Vibes", "Archivo"].map((fontFamily, index) => ({
      ...text, id: `missing-${index}`, x: 16, y: 14 + index * 45, width: 178, height: 36, zIndex: index + 1, fontFamily, fontSize: 32, content: literal("₹ 20 Łódź, Şişli\n€ & Ærø №5 ½"), ...(index % 2 ? { gradient } : { color: "#12324A" }),
    })) },
  ];
}

/** Every look on small and large text, on light, dark and picture grounds, and a few sets for all text. */
function lookCases(sample: Policy, portrait: string, manual: (policy: Policy, cover: CoverComposition) => Policy): CoverOutputCase[] {
  const cover = (color: string, elements: unknown[]) => normalizeCoverComposition({ schemaVersion: 1, authored: true, sourceTemplateId: "custom", background: { color, fit: "cover", focalPoint: { x: 50, y: 50 } }, elements })!;
  const sheet = (color: string, ink: string, large: boolean) => {
    const cells = coverTextLooks.flatMap((look, index) => {
      const x = large ? 14 : 14 + index % 2 * 96, y = large ? 8 + index * 19 : 14 + Math.floor(index / 2) * 34;
      const at = (id: string, down: number, extra: object) => ({ ...text, id: `${look.id}-${id}`, x, y: y + down, width: large ? 180 : 86, height: 6, zIndex: 1, color: ink, ...extra });
      return large ? [at("heading", 0, { height: 14, fontSize: 32, content: { kind: "literal", text: "Working together, 2026" } })] : [
        at("date", 0, { fontSize: 11, lineHeight: 1.4, height: 5.44, content: { kind: "binding", binding: "effectiveDate", prefix: "Effective date: ", dateFormat: "long" } }),
        at("revision", 5.44, { fontSize: 11, lineHeight: 1.4, height: 5.44, content: { kind: "binding", binding: "revision", prefix: "Revision no.: " } }),
        at("note", 13, { fontSize: 10, height: 12, lineHeight: 1.35, align: index % 3 === 1 ? "center" : index % 3 === 2 ? "right" : "left", content: { kind: "literal", text: "Suppliers, contractors and visitors follow the same rules as our own people, at every site and in every country." } }),
      ];
    });
    return coverTextLooks.reduce((page, look) => [["date", "revision"], ["note"], ["heading"]].reduce((each, part) => applyCoverTextLook(sample, each, part.map((id) => `${look.id}-${id}`), look.id), page), cover(color, cells));
  };
  const HINDI = "पर्यावरण संरक्षण नीति", GUJARATI = "અસરકારક તારીખ: સ્વીકૃતિ";
  const say = (value: string) => ({ content: { kind: "literal", text: value } });
  /** Hindi and Gujarati in every look, with the text as it was above them. Large text is shorter, so it stays on its row. */
  const scripts = (large: boolean) => {
    const looks = [undefined, ...coverTextLooks];
    const cells = looks.flatMap((look, index) => (large ? ["पर्यावरण नीति", "સ્વીકૃતિ તારીખ"] : [HINDI, GUJARATI]).map((value, column) => ({ ...text, id: `${look?.id ?? "before"}-${column}`, x: 14 + column * 96, y: 6 + index * 17.5, width: 88, height: 7, zIndex: 1, fontSize: large ? 28 : 14, lineHeight: 1.4, ...say(value) })));
    return looks.reduce((page, look) => look ? applyCoverTextLook(sample, page, [`${look.id}-0`, `${look.id}-1`], look.id) : page, cover("#FFFFFF", cells));
  };
  /** Text nobody styled, in lines lower than its marks. */
  const low = cover("#FFFFFF", [1.4, 1.2, 1.05, 0.92].flatMap((lineHeight, row) => (["top", "middle", "bottom"] as const).map((verticalAlign, column) => ({ ...text, id: `low-${row}-${column}`, x: 14 + column * 62, y: 14 + row * 40, width: 60, height: 16, zIndex: 1, fontSize: 20, lineHeight, verticalAlign, rotation: row === 3 && column === 2 ? 20 : 0, ...say(column === 1 ? GUJARATI.slice(0, 13) : HINDI.slice(0, 14)) }))));
  const standard = toAuthoredCover(sample);
  const hindi = { ...standard, elements: standard.elements.map((element) => element.id === "cover-policy-title" ? { ...element, ...say(HINDI) } as typeof element : element) };
  const onPicture = { ...standard, background: { ...standard.background, assetId: portrait } };
  return [
    { name: "look-small-light", policy: manual(sample, sheet("#FFFFFF", "#1D2822", false)) },
    { name: "look-small-dark", policy: manual(sample, sheet("#10242B", "#F5F3EC", false)) },
    { name: "look-large-light", policy: manual(sample, sheet("#F6F3EA", "#1D2822", true)) },
    { name: "look-large-dark", policy: manual(sample, sheet("#10242B", "#F5F3EC", true)) },
    ...["poster", "engraved", "handwritten", "technical"].map((id) => ({ name: `look-set-${id}`, policy: manual(sample, applyCoverTextSet(sample, standard, id)) })),
    { name: "look-scripts-small", policy: manual(sample, scripts(false)) },
    { name: "look-scripts-large", policy: manual(sample, scripts(true)) },
    { name: "look-scripts-low", policy: manual(sample, low) },
    ...["poster", "marker", "handwritten", "classic"].map((id) => ({ name: `look-scripts-title-${id}`, policy: manual(sample, applyCoverTextSet(sample, hindi, id)) })),
    { name: "look-set-picture", policy: manual(sample, applyCoverTextSet(sample, onPicture, "tagged", { lookId: "label" })) },
  ];
}
