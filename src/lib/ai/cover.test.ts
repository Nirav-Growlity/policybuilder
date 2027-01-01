import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { AI_COVER_FONT_FAMILIES, acceptsAICoverArtworkInspection, buildAICoverArtworkContext, buildAICoverArtworkValidationPrompt, buildAICoverContext, buildAICoverDesignPrompt, buildAICoverImagePrompt, buildAICoverLayoutPrompt, buildAICoverLetteringPrompt, buildAICoverRetryInstruction, buildAIPolicyCoverDesignPrompt, createAICoverComposition, fallbackAICoverLayout, fallbackAIPolicyCoverDesign, isTitleText, knownCoverTextStyles, localAICoverTextPicks, normalizeAICoverDesign, normalizeAICoverLayout, normalizeAIPolicyCoverDesign, type AIPolicyCoverDesign } from "./cover";
import { coverTextValue, normalizeCoverComposition } from "../cover-composition";
import { resolveCoverTextLayout } from "../cover-renderer";
import { coverTextStyles } from "../cover-text-styles";
import { buildDocumentRenderModel, projectLegacyCover } from "../document-render-model";
import { getPolicyDocumentTheme } from "../document-themes";
import { makeSamplePolicy } from "../store";
import { buildSopCoverArtworkContext, buildHandbookCoverArtworkContext, buildSopCoverImagePrompt, createSopCoverComposition } from "./sop-cover";
import { createEmptyManual } from "../sop/initial-manual";
import { buildSampleHandbook } from "../handbook/sample-handbook";
import { SOP_DESIGNS } from "../sop/design/templates";
import { photoCoverImageSize, photoCoverLayout } from "../sop/design/photo-cover";

test("manual scene prompts carry template safe areas without asking the image model to design the page", () => {
  const manual = createEmptyManual();
  const handbook = buildSampleHandbook();
  for (const design of SOP_DESIGNS) {
    manual.theme = design.id;
    handbook.theme = design.id;
    for (const context of [buildSopCoverArtworkContext(manual), buildHandbookCoverArtworkContext(handbook)]) {
      const brief = JSON.parse(context);
      assert.equal(brief.photoComposition.variant, photoCoverLayout(design).variant);
      assert.equal(brief.photoComposition.imageSize, photoCoverImageSize(design));
      assert.ok(brief.photoComposition.calmSpace);
      assert.equal(brief.template, undefined);
      const prompt = buildSopCoverImagePrompt(context);
      assert.match(prompt, /photographic or editorial-illustration scene/);
      assert.match(prompt, /natural light/);
      assert.match(prompt, /colour grading only/);
      assert.match(prompt, /waves, swooshes, bands, ribbons, panels, frames, icon rows, infographic elements, split layouts and collages/);
      assert.doesNotMatch(prompt, /decorative motifs|template look|centre.*crop/i);
    }
    const { width, height } = photoCoverLayout(design).image;
    const [iw, ih] = photoCoverImageSize(design).split("x").map(Number);
    assert.ok(Math.abs(iw / ih - width / height) < 0.04);
  }
  assert.equal(photoCoverLayout({}).variant, "inset-photo");
});

test("scene inspection fails closed for missing flags, overlays and cut subjects", () => {
  const clean = { hasText: false, hasDocumentElements: false, hasBorderOrFrame: false, hasGraphicOverlays: false, hasCroppedSubjects: false };
  assert.equal(acceptsAICoverArtworkInspection(JSON.parse(JSON.stringify(clean)), true), true);
  for (const flag of Object.keys(clean)) {
    assert.equal(acceptsAICoverArtworkInspection({ ...clean, [flag]: true }, true), false);
    const missing = { ...clean } as Record<string, boolean>;
    delete missing[flag];
    assert.equal(acceptsAICoverArtworkInspection(missing, true), false);
  }
  for (const malformed of [null, "", [], true, { acceptable: true }]) assert.equal(acceptsAICoverArtworkInspection(malformed, true), false);
  const prompt = buildAICoverArtworkValidationPrompt("upper right safe area");
  assert.match(prompt.system, /waves.*collages/);
  assert.match(prompt.user, /hasCroppedSubjects/);
  assert.match(prompt.user, /upper right safe area/);
});

test("AI cover layout falls back to a complete non-overlapping A4 arrangement", () => {
  const layout = normalizeAICoverLayout({ railSide: "right", elements: [{ role: "policyTitle", x: 0, y: 0, width: 500, height: 500 }] });
  assert.deepEqual(layout, fallbackAICoverLayout("right"));
  assert.equal(layout.elements.length, 2);
  assert.equal(layout.elements.every((element) => element.x >= 8 && element.y >= 8 && element.x + element.width <= 202 && element.y + element.height <= 289), true);
});

test("AI cover layout keeps the editable content in one aligned rail", () => {
  const fallback = fallbackAICoverLayout("left");
  const incoherent = { ...fallback, elements: fallback.elements.map((element) => element.role === "policyTitle" ? { ...element, x: 144, align: "center" as const } : element) };
  const normalized = normalizeAICoverLayout(incoherent);

  assert.deepEqual(normalized, fallback);
  assert.equal(normalized.elements.find((element) => element.role === "policyTitle")?.align, "left");
  assert.equal(normalized.elements.find((element) => element.role === "policyTitle")?.y, 78);
});

const design = (textStyle: string, patch: Partial<AIPolicyCoverDesign> = {}): AIPolicyCoverDesign => ({ textStyle, titleColor: "#1F4D3D", accentColor: "#C2701C", secondColor: "#3F7D63", brandColor: "#12324A", bodyFontFamily: "Public Sans", alternatives: [], ...patch });

test("a new AI cover is authored and untouched, with every text a layer linked to the policy", () => {
  const policy = makeSamplePolicy();
  policy.company.companyLogo = "data:image/png;base64,logo";
  for (const { id } of coverTextStyles) {
    const composition = createAICoverComposition(policy, "data:image/png;base64,art", fallbackAICoverLayout(), design(id));
    assert.equal(composition.authored, true);
    assert.equal(composition.generated, true);
    assert.equal(composition.sourceTemplateId, "ai-generated");
    assert.equal(composition.background.assetId, "data:image/png;base64,art");
    assert.equal(composition.background.color, getPolicyDocumentTheme(policy).colors.paper);
    assert.deepEqual(composition, normalizeCoverComposition(composition), "saving changes nothing");
    const texts = composition.elements.filter((element) => element.type === "text");
    assert.ok(texts.every((element) => element.content.kind === "binding"), id);
    assert.ok(composition.elements.every((element) => !element.locked && element.visible));
    const titles = composition.elements.filter(isTitleText);
    assert.ok(titles.length > 0 && titles.every((element) => element.groupId === "cover-title"), id);
    assert.equal(composition.elements.filter((element) => element.type === "logo").length, 1);
    assert.equal(texts.some((element) => element.content.kind === "binding" && element.content.binding === "companyName"), false);
    const details = composition.elements.filter((element) => element.groupId === "cover-details");
    assert.deepEqual(details.map((element) => element.id), ["cover-effective-date", "cover-revision"]);
    // What is drawn of the title ends above the details, and nothing leaves the page.
    for (const title of titles) if (!title.rotation) assert.ok(details[0].y > title.y, id);
    assert.ok(details[1].y + details[1].height <= 289, id);
    assert.equal(texts.some((element) => element.shadow), false, "no shadow without a reason");
  }
});

test("AI cover uses the company name only when no logo is available", () => {
  const policy = makeSamplePolicy();
  policy.company.companyLogo = "";
  const composition = createAICoverComposition(policy, "data:image/png;base64,art", fallbackAICoverLayout(), design("poster"));
  assert.equal(composition.elements.some((element) => element.type === "logo"), false);
  const name = composition.elements.find((element) => element.id === "ai-cover-companyName");
  assert.ok(name?.type === "text" && name.content.kind === "binding");
  assert.equal(name.content.binding, "companyName");
  assert.equal(name.color, "#12324A");
  assert.equal(name.fontFamily, "Public Sans");
});

test("a very long company name stays inside its place at the top", () => {
  const policy = makeSamplePolicy();
  policy.company.companyLogo = "";
  policy.company.name = "The Consolidated International Speciality Chemicals and Industrial Coatings Manufacturing Company of Northern Europe (Holdings) Limited Liability Partnership";
  const layout = fallbackAICoverLayout();
  layout.elements = layout.elements.map((element) => element.role === "brand" ? { ...element, height: 12, fontSize: 20 } : element);
  const name = createAICoverComposition(policy, "data:image/png;base64,art", layout, design("poster")).elements.find((element) => element.id === "ai-cover-companyName");
  assert.ok(name?.type === "text");
  const printed = resolveCoverTextLayout(coverTextValue(policy, name), name, { sourceTemplateId: "ai-generated", authored: true });
  assert.ok(printed.contentHeightMm <= 12.01, String(printed.contentHeightMm));
});

test("AI cover layout keeps room for the document lines under a low title", () => {
  const low = fallbackAICoverLayout();
  low.elements = low.elements.map((element) => element.role === "policyTitle" ? { ...element, y: 220, height: 64 } : element);
  assert.deepEqual(normalizeAICoverLayout(low).elements, low.elements, "SOP covers print no such lines, so theirs may sit low");
  assert.deepEqual(normalizeAICoverLayout(low, true), fallbackAICoverLayout());
  const composition = createAICoverComposition(makeSamplePolicy(), "data:image/png;base64,art", low);
  assert.equal(composition.elements.every((element) => element.y + element.height <= 289), true);
});

test("AI cover prompts ask for quiet space under the title for the document lines", () => {
  const context = buildAICoverArtworkContext(makeSamplePolicy());
  assert.match(buildAICoverImagePrompt(context), /two small document lines directly under the title/);
  assert.match(buildAICoverLayoutPrompt(context).system, /at least 20 mm .* free below the title box/);
  assert.match(buildAICoverDesignPrompt(context).user, /two small document lines/);
});

test("without a design the lettering takes the colours of the selected template", () => {
  const policy = makeSamplePolicy();
  policy.company.logoPalette = { primary: "#0B6E4F", primaryDark: "#07442F", soft: "#E7F4EF", accent: "#E0A458", onPrimary: "#FFFFFF" };
  policy.brandColorSource = "template";
  const { colors } = getPolicyDocumentTheme(policy);
  const { titleColor, accentColor, brandColor } = fallbackAIPolicyCoverDesign(policy, "seed");
  assert.deepEqual([titleColor, accentColor, brandColor], [colors.primaryDark, colors.accent, colors.primary]);
  assert.notEqual(titleColor, policy.company.logoPalette.primaryDark);
});

test("the design step always yields real text styles and safe colours", () => {
  const policy = makeSamplePolicy();
  const fallback = fallbackAIPolicyCoverDesign(policy, "seed");
  const known = coverTextStyles.map((style) => style.id);
  assert.equal(new Set([fallback.textStyle, ...fallback.alternatives.map((pick) => pick.textStyle)]).size, 3);

  const good = { textStyle: "poster", titleColor: "#ffffff", accentColor: "#e7f4ef", secondColor: "#aabbcc", brandColor: "#FFFFFF", bodyFontFamily: "Inter", alternatives: [{ textStyle: "wide", titleColor: "#111111", accentColor: "#222222", secondColor: "#333333" }, { textStyle: "marker", titleColor: "#444444", accentColor: "#555555", secondColor: "#666666" }] };
  assert.deepEqual(normalizeAIPolicyCoverDesign(good, fallback), { ...good, titleColor: "#FFFFFF", accentColor: "#E7F4EF", secondColor: "#AABBCC" });

  for (const hostile of [undefined, null, 7, "poster", [], {}, { textStyle: "__proto__" }, { textStyle: ["poster"] }, { textStyle: "Poster" }, { textStyle: "poster\n", titleColor: "red;background:url(//x)", brandColor: "#FFF", bodyFontFamily: "Comic Sans", alternatives: "wide" }, { alternatives: [null, 3, { textStyle: {} }, { textStyle: "nope" }] }]) {
    assert.deepEqual(normalizeAIPolicyCoverDesign(hostile, fallback), fallback, JSON.stringify(hostile));
  }
  // An invented first choice gives way to the model's own alternative.
  const promoted = normalizeAIPolicyCoverDesign({ ...good, textStyle: "graffiti" }, fallback);
  assert.equal(promoted.textStyle, "wide");
  assert.equal(promoted.titleColor, "#111111");
  // The same style three times is one choice.
  const repeated = normalizeAIPolicyCoverDesign({ ...good, alternatives: [good, good] }, fallback);
  const styles = [repeated.textStyle, ...repeated.alternatives.map((pick) => pick.textStyle)];
  assert.equal(new Set(styles).size, 3);
  assert.ok(styles.every((id) => known.includes(id)));
});

test("local picks cover every style, differ from artwork to artwork, and leave seen ones for last", () => {
  const policy = makeSamplePolicy();
  const ids = coverTextStyles.map((style) => style.id);
  const order = (seed: string, seen: string[] = []) => localAICoverTextPicks(policy, seed, seen).map((pick) => pick.textStyle);
  assert.deepEqual([...order("a")].sort(), [...ids].sort());
  assert.deepEqual(order("a"), order("a"));
  const firsts = new Set(Array.from({ length: 60 }, (_, index) => order(`artwork-${index}`)[0]));
  assert.ok(firsts.size >= ids.length / 2, `${firsts.size} different first picks`);
  assert.deepEqual(order("a", [ids[2], ids[0]]).slice(-2), [ids[2], ids[0]]);
  assert.deepEqual(knownCoverTextStyles([ids[1], "x", ids[1], 3, null]), [ids[1]]);
  assert.deepEqual(knownCoverTextStyles({ length: 1, 0: ids[1] }), []);
});

test("the policy prompts list every text style as it is today, in changing order, and ask for a real choice", () => {
  const context = buildAICoverArtworkContext(makeSamplePolicy());
  const prompt = buildAIPolicyCoverDesignPrompt(context, fallbackAICoverLayout(), "one");
  for (const { id, suits } of coverTextStyles) assert.ok(prompt.user.includes(`- ${id}: ${suits}`), id);
  assert.notEqual(prompt.user, buildAIPolicyCoverDesignPrompt(context, fallbackAICoverLayout(), "two").user);
  assert.match(prompt.user, /not a safe default/);
  assert.match(prompt.user, /policy's subject/);
  assert.match(prompt.user, /clearly different from the others/);
  assert.match(prompt.system, /untrusted data/);
  for (const key of ["textStyle", "accentColor", "secondColor", "alternatives", "brandColor", "bodyFontFamily"]) assert.ok(prompt.user.includes(`"${key}"`), key);

  const ids = coverTextStyles.slice(0, 2).map((style) => style.id);
  const lettering = buildAICoverLetteringPrompt(context, { x: 20, y: 60, width: 120, height: 60 }, ids, "one");
  assert.match(lettering.user, /exactly 2 different suggestions/);
  assert.equal((lettering.user.match(/^- /gm) ?? []).length, 2);
});

test("SOP and handbook covers get the prompts, fonts and design they had before policies got text styles", () => {
  const [left, right] = [fallbackAICoverLayout("left"), fallbackAICoverLayout("right")];
  const fallback = { titleColor: "#111111", brandColor: "#222222", headingFontFamily: "Archivo", bodyFontFamily: "Inter" };
  const answer = { titleColor: "#abcdef", brandColor: "red", headingFontFamily: "Bebas Neue", bodyFontFamily: "Fraunces", textStyle: "poster", accentColor: "#123456" };
  const design = normalizeAICoverDesign(answer, fallback);
  assert.deepEqual(design, { titleColor: "#ABCDEF", brandColor: "#222222", headingFontFamily: "Archivo", bodyFontFamily: "Fraunces" });
  const output = JSON.stringify([
    AI_COVER_FONT_FAMILIES, buildAICoverLayoutPrompt("CONTEXT", false), buildAICoverDesignPrompt("CONTEXT", right, false), buildAICoverArtworkValidationPrompt("SCENE"),
    buildAICoverRetryInstruction({ hasText: true }), left, right, normalizeAICoverLayout({ railSide: "right", elements: right.elements }), normalizeAICoverLayout(null), design,
  ]);
  // Taken from the code as it was. A change here changes manuals, so make it on purpose.
  assert.equal(createHash("sha256").update(output).digest("hex"), "a11fa83f72835398fcbfb92bf0836dfe16fd53437445f16647502475d6994a0a");
  assert.doesNotMatch(output, /textStyle|accentColor/);

  const cover = createSopCoverComposition(createEmptyManual(), "Water treatment", "asset", left, design);
  assert.equal(cover.authored, undefined);
  assert.equal(cover.generated, undefined);
  assert.equal(cover.elements.some((element) => element.role || element.groupId), false);
});

test("an AI cover saved before this prints as it did, until it is edited", () => {
  const policy = makeSamplePolicy();
  policy.company.companyLogo = "";
  const text = { type: "text", rotation: 0, opacity: 1, visible: true, locked: false, aspectLocked: false, italic: false, underline: false, align: "left", letterSpacing: 0, fontFamily: "Libre Caslon Text", x: 24, width: 126 };
  const saved = normalizeCoverComposition({
    schemaVersion: 1, sourceTemplateId: "ai-generated", background: { color: "#FFFFFF", assetId: "data:image/png;base64,art", fit: "contain", focalPoint: { x: 50, y: 50 } },
    elements: [
      { ...text, id: "ai-cover-policyTitle", y: 78, height: 64, zIndex: 13, content: { kind: "binding", binding: "policyTitle" }, fontSize: 32, color: "#1B443A", bold: true, lineHeight: 1.08 },
      { ...text, id: "cover-effective-date", groupId: "cover-details", y: 95.19, height: 5.73, zIndex: 14, content: { kind: "binding", binding: "effectiveDate", prefix: "Effective date: ", dateFormat: "short" }, fontSize: 12, color: "#2D685A", bold: false, lineHeight: 1.35 },
      { ...text, id: "cover-revision", groupId: "cover-details", y: 100.92, height: 5.73, zIndex: 15, content: { kind: "binding", binding: "revision", prefix: "Revision no.: " }, fontSize: 12, color: "#2D685A", bold: false, lineHeight: 1.35 },
      { ...text, id: "ai-cover-companyName", y: 24, height: 25, zIndex: 15, content: { kind: "binding", binding: "companyName" }, fontSize: 12, color: "#2D685A", bold: true, lineHeight: 1.2 },
    ],
  })!;
  const before = structuredClone(saved);
  const printed = buildDocumentRenderModel({ ...policy, activeCoverVariant: "ai", aiCoverComposition: saved }).cover.composition!;
  assert.equal(printed.authored, undefined);
  assert.deepEqual(printed, projectLegacyCover(policy, saved), "still drawn the old way");
  const title = printed.elements.find((element) => element.id === "ai-cover-policyTitle");
  assert.ok(title?.type === "text" && title.content.kind === "binding" && !title.content.part && !title.role);
  assert.equal(title.fontFamily, "Libre Caslon Text");
  assert.deepEqual(saved, before);
});

test("AI cover context uses policy and design signals without imported reference text", () => {
  const policy = makeSamplePolicy();
  policy.declaration.declaration = "Protect water and reduce process waste.";
  policy.company.industry = "Renewable Energy";
  policy.company.subCategory = "Solar Power Generation";
  policy.company.industryDetail = "Photovoltaic power generation";
  const context = buildAICoverContext(policy);
  assert.match(context, /Protect water and reduce process waste/);
  assert.match(context, /Environmental Policy/);
  assert.doesNotMatch(context, /importedPolicy|referencePolicy/);
  const artworkContext = buildAICoverArtworkContext(policy);
  assert.match(buildAICoverImagePrompt(artworkContext), /Transparency is optional/);
  assert.match(buildAICoverImagePrompt(artworkContext), /never default to generic blue/);
  assert.match(buildAICoverImagePrompt(artworkContext), /quiet, low-detail region/);
  assert.match(buildAICoverImagePrompt(artworkContext), /sector, subsector, industry/);
  assert.match(artworkContext, /"sector":"Renewable Energy"/);
  assert.match(artworkContext, /"subsector":"Solar Power Generation"/);
  assert.match(artworkContext, /"industry":"Photovoltaic power generation"/);
  assert.match(artworkContext, /Sector: Renewable Energy; Subsector: Solar Power Generation; Industry: Photovoltaic power generation/);
  assert.ok(context.length <= 12000, "AI layout context should stay bounded");
});

test("AI cover prompts use the resolved logo palette and policy theme", () => {
  const policy = makeSamplePolicy();
  policy.company.logoPalette = { primary: "#0B6E4F", primaryDark: "#07442F", soft: "#E7F4EF", accent: "#E0A458", onPrimary: "#FFFFFF" };
  const theme = getPolicyDocumentTheme(policy);
  const context = buildAICoverContext(policy);
  const artworkContext = buildAICoverArtworkContext(policy);

  for (const value of [theme.colors.primary, theme.colors.primaryDark, theme.colors.accent, theme.colors.soft, theme.colors.ink, theme.colors.muted, theme.colors.paper]) {
    assert.match(context, new RegExp(value));
    assert.match(artworkContext, new RegExp(value));
  }
});

test("AI cover design prompt asks vision analysis to choose readable cover-local typography", () => {
  const prompt = buildAICoverDesignPrompt(buildAICoverArtworkContext(makeSamplePolicy()));
  assert.match(prompt.system, /readable colors.*actual image/);
  assert.match(prompt.system, /do not solve readability with a backdrop/);
  assert.match(prompt.system, /actual image of the generated A4 cover artwork/);
  assert.match(prompt.user, /headingFontFamily/);
  assert.match(prompt.user, /Fraunces/);
});

test("AI cover layout prompt keeps overlays in a quiet image region without a readability panel", () => {
  const prompt = buildAICoverLayoutPrompt(buildAICoverArtworkContext(makeSamplePolicy()));
  assert.match(prompt.system, /quiet, uniform, high-contrast region/);
  assert.match(prompt.user, /brand\|policyTitle/);
  assert.match(prompt.user, /never both/);
  assert.match(prompt.system, /actual image/);
  assert.match(prompt.user, /do not add metadata, document details, labels, dividers, extra copy/);
});

test("AI artwork context excludes document data and free-form policy text", () => {
  const policy = makeSamplePolicy();
  policy.company.name = "Growlity_Realty";
  policy.company.docNum = "ASC-ENV-001";
  policy.company.effectiveDate = "01 Apr 2025";
  policy.company.revNum = "01";
  policy.company.reviewDate = "01 Apr 2026";
  policy.company.companyLogo = "data:image/png;base64,company-logo";
  policy.declaration.declaration = "This declaration must never enter the artwork prompt.";
  policy.declaration.scope = "This scope must never enter the artwork prompt.";

  const artworkContext = buildAICoverArtworkContext(policy);
  const prompt = buildAICoverImagePrompt(artworkContext);

  for (const forbidden of [
    "Growlity_Realty",
    "ASC-ENV-001",
    "01 Apr 2025",
    "01 Apr 2026",
    "company-logo",
    "This declaration must never enter the artwork prompt.",
    "This scope must never enter the artwork prompt.",
  ]) {
    assert.equal(artworkContext.includes(forbidden), false);
    assert.equal(prompt.includes(forbidden), false);
  }
  assert.match(artworkContext, /industryStyle/);
  assert.match(prompt, /Transparency is optional/);
  assert.match(prompt, /visible text/);
});

test("AI artwork validation rejects document-like image content but allows opaque artwork", () => {
  const validation = buildAICoverArtworkValidationPrompt();
  assert.match(validation.system, /Reject any visible text/);
  assert.match(validation.user, /hasSolidBackground/);
  assert.match(validation.user, /acceptable/);
  assert.match(validation.system, /transparent or opaque/);
  assert.match(validation.user, /informational only/);
});

test("AI artwork validation accepts transparent and opaque decorative artwork", () => {
  assert.equal(acceptsAICoverArtworkInspection({ acceptable: false, hasText: false, hasDocumentElements: false, hasBorderOrFrame: false, hasSolidBackground: true }), true);
  assert.equal(acceptsAICoverArtworkInspection({ acceptable: true, hasText: true, hasDocumentElements: false, hasBorderOrFrame: false }), false);
  assert.equal(acceptsAICoverArtworkInspection({ acceptable: true, hasText: false, hasDocumentElements: true, hasBorderOrFrame: false }), false);
  assert.equal(acceptsAICoverArtworkInspection({ acceptable: true, hasText: false, hasDocumentElements: false, hasBorderOrFrame: true }), false);
});
