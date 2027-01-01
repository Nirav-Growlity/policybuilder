import { parseDocxWithImages } from "./parse";
import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import sharp from "sharp";
import { savedAICover } from "../../scripts/saved-ai-cover";
import { toAuthoredCover } from "../authored-cover";
import { documentHex, DOCUMENT_THEMES, getPolicyDocumentTheme } from "../document-themes";
import { pageFooterDistanceMm } from "../page-geometry";
import { templatePreviewPolicy } from "../sample-policies";
import type { Policy } from "../types";
import { generateDocx } from "./generate";
import { FONT_FAMILY_OPTIONS, pickerFontFamilies } from "../typography";
import { fontFaceCssFor } from "../document-fonts";
import { embeddedDocumentFonts } from "./document-fonts";

// Justified prose is split around native optional hyphens; rejoin it to
// compare the text a reader sees.
const visibleText = (xml: string) => xml.replaceAll(`</w:t><w:softHyphen/><w:t xml:space="preserve">`, "");

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="#126845"/></svg>');

test("long quantitative target groups can flow across Word pages with repeating headers", async () => {
  for (const theme of ["operations-guide", "sustainability-charter", "people-charter"]) {
    const policy = templatePreviewPolicy(theme, "environmental");
    policy.quantitative = [{
      ...policy.quantitative[0],
      targets: Array.from({ length: 4 }, (_, index) => ({
        ...policy.quantitative[0].targets[0],
        target: `Long target ${index + 1}: ${"Keep documented evidence and accountable owners across all operating locations. ".repeat(12)}`,
      })),
    }];
    const zip = await JSZip.loadAsync(await generateDocx(policy));
    const xml = visibleText(await zip.file("word/document.xml")!.async("string"));
    const table = [...xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)].find(([value]) => value.includes("Long target 1:"))?.[0];
    assert.ok(table, "the long target group should remain a table");
    const rows = [...table.matchAll(/<w:tr>[\s\S]*?<\/w:tr>/g)].map(([value]) => value);
    if (theme === "operations-guide") {
      assert.equal(rows.length, 2, "one header and one target-group row should be retained");
      assert.match(rows[0], /<w:tblHeader\b/, "continuation pages should repeat the table header");
      assert.match(rows[0], /<w:cantSplit\b/, "the compact header should remain together");
    } else assert.equal(rows.length, 1, "the target-group band should retain its single row");
    const targetRow = rows[rows.length - 1];
    assert.doesNotMatch(targetRow, /<w:cantSplit\b/, `${theme}: an oversized target group must be allowed to flow`);
    for (let index = 1; index <= 4; index++) assert.ok(targetRow.includes(`Long target ${index}:`), "flowing the row must retain every target");
  }
});

test("active theme fonts are embedded with real bold faces so Word does not synthesize them", async () => {
  for (const fixture of [
    { theme: "standard-pack", family: "Source Sans 3", italic: true },
    { theme: "executive-brief", family: "IBM Plex Sans", italic: false },
    { theme: "controlled-manual", family: "Public Sans", italic: false },
    { theme: "governance-register", family: "Inter", italic: false },
    { theme: "operations-guide", family: "Atkinson Hyperlegible", italic: true },
    { theme: "sustainability-charter", family: "Libre Caslon Text", italic: true },
    { theme: "people-charter", family: "Source Serif 4", italic: true },
    { theme: "metrics-ledger", family: "IBM Plex Mono", italic: false },
  ]) {
    const zip = await JSZip.loadAsync(await generateDocx(templatePreviewPolicy(fixture.theme, "environmental")));
    const document = await zip.file("word/document.xml")!.async("string");
    const fontTable = await zip.file("word/fontTable.xml")!.async("string");
    const relationships = await zip.file("word/_rels/fontTable.xml.rels")!.async("string");
    const settings = await zip.file("word/settings.xml")!.async("string");
    assert.match(settings, /<w:embedTrueTypeFonts\/>/, `${fixture.theme}: Word should keep the embedded fonts on save`);

    const family = fixture.family;
    assert.ok(document.includes(`w:ascii="${family}"`), `${fixture.theme}: document runs should request ${family}`);
    const escapedFamily = family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const fontRecord = fontTable.match(new RegExp(`<w:font w:name="${escapedFamily}">[\\s\\S]*?<\\/w:font>`));
    assert.ok(fontRecord, `${fixture.theme}: font table should declare ${family}`);
    assert.equal(/<w:embedItalic\b/.test(fontRecord[0]), fixture.italic, `${fixture.theme}: italic embedding should follow the faces the PDF loads`);
    if (["IBM Plex Sans", "Source Serif 4"].includes(family)) assert.doesNotMatch(fontRecord[0], /<w:embedBoldItalic\b/, "new manual faces must not change policy font embedding");
    const faces: Buffer[] = [];
    for (const element of ["embedRegular", "embedBold"]) {
      const relationshipId = fontRecord[0].match(new RegExp(`<w:${element} r:id="([^"]+)"`));
      assert.ok(relationshipId, `${fixture.theme}: font table should embed ${family} through ${element}`);
      const relationship = relationships.match(new RegExp(`<Relationship[^>]*Id="${relationshipId[1]}"[^>]*Target="fonts/font(\\d+)\\.odttf"`));
      assert.ok(relationship, `${fixture.theme}: ${family} ${element} should reference an embedded OpenType part`);
      const embeddedFont = await zip.file(`word/fonts/font${relationship[1]}.odttf`)!.async("nodebuffer");
      assert.ok(embeddedFont.length > 10_000, `${fixture.theme}: ${family} embedded data should contain the font face`);
      faces.push(embeddedFont);
    }
    assert.ok(!faces[0].equals(faces[1]), `${fixture.theme}: the bold face should carry its own glyphs`);
  }
});

test("every bundled picker font ships matching PDF and Word faces", async () => {
  // Office families stay as names in Word; the PDF draws them from metric-compatible stand-ins.
  const office = new Set(["Arial", "Aptos", "Calibri", "Cambria", "Georgia", "Garamond", "Tahoma", "Times New Roman", "Trebuchet MS", "Verdana"]);
  for (const family of FONT_FAMILY_OPTIONS.filter((name) => !office.has(name))) {
    assert.match(fontFaceCssFor([family]), new RegExp(`font-family:'${family}'`), `${family}: the PDF should load a bundled face`);
    assert.equal((await embeddedDocumentFonts([family])).length, 1, `${family}: Word should embed a bundled face`);
  }
  for (const family of ["Arial", "Calibri", "Cambria", "Georgia", "Garamond", "Times New Roman"]) {
    assert.match(fontFaceCssFor([family]), new RegExp(`font-family:'${family}'`), `${family}: the PDF should draw a stand-in face`);
  }
});

test("the font picker hides fonts the PDF cannot draw unless a policy already uses one", () => {
  for (const hidden of ["Tahoma", "Trebuchet MS", "Verdana"]) {
    assert.ok(!pickerFontFamilies("Arial").includes(hidden), `${hidden} should not be offered`);
    assert.ok(pickerFontFamilies(hidden).includes(hidden), `${hidden} should stay visible while selected`);
  }
});

test("page borders use Word's native page-edge border with valid spacing", async () => {
  for (const insetMm of [5, 10, 20]) {
    const policy = templatePreviewPolicy("standard-pack", "environmental");
    policy.templateBrandOverrides = { schemaVersion: 1, pageBorder: { enabled: true, widthPt: 1, insetMm, scope: "all", color: "#234567" } };
    const zip = await JSZip.loadAsync(await generateDocx(policy));
    const xml = await zip.file("word/document.xml")!.async("string");
    const border = xml.match(/<w:pgBorders[\s\S]*?<\/w:pgBorders>/)![0];
    assert.match(border, /w:offsetFrom="page"/);
    assert.match(border, /w:display="allPages"/);
    const sides = [...border.matchAll(/<w:(top|left|bottom|right)\b[^>]*w:space="(\d+)"/g)];
    assert.equal(sides.length, 4);
    for (const side of sides) assert.equal(Number(side[2]), Math.min(31, Math.round(insetMm * 72 / 25.4)));
    const pageMargins = xml.match(/<w:pgMar\b[^>]*>/)![0];
    const footerDistance = Number(pageMargins.match(/w:footer="(\d+)"/)![1]);
    assert.equal(footerDistance, Math.round(pageFooterDistanceMm({ enabled: true, widthPt: 1, insetMm, scope: "all" }) * 72 / 25.4 * 20));
  }
});

test("professional Word contents spacing matches the PDF and keeps its links", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const paragraphs = [...document.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((match) => match[0]);
  const contentsIndex = paragraphs.findIndex((paragraph) => paragraph.includes(">Contents</w:t>"));
  assert.ok(contentsIndex >= 0, "the professional contents heading should remain present");
  const contents = paragraphs[contentsIndex];
  const tocRows: string[] = [];
  for (const paragraph of paragraphs.slice(contentsIndex + 1)) {
    if (paragraph.includes('w:anchor="standard_') || paragraph.includes('w:anchor="acknowledgement"')) tocRows.push(paragraph);
    else if (tocRows.length) break;
  }
  assert.ok(tocRows.length > 0, "professional contents links should remain present");
  assert.match(contents, /<w:sz w:val="34"\/>/, "Contents should use the matching 17pt PDF heading size");
  assert.match(contents, /<w:spacing[^>]*w:after="597"/, "the contents heading should provide the measured 10pt additional gap");
  for (const row of tocRows) {
    assert.match(row, /w:after="340"/, "each row should use the PDF's 32.25pt pitch after Word margin collapse");
    assert.match(row, /w:line="305"[^>]*w:lineRule="exact"/, "Word line spacing should use an exact 10.5pt-derived measure");
    assert.match(row, /<w:sz w:val="21"\/>/, "TOC labels should use 10.5pt text");
    assert.doesNotMatch(row, /<w:pBdr/, "professional TOC rows should not have decorative separators");
  }
  assert.ok(tocRows.some((row) => row.includes('w:anchor="standard_focus"')), "the Focus Areas TOC anchor should remain intact");
  assert.ok(tocRows.some((row) => row.includes('w:anchor="acknowledgement"')), "the acknowledgement closes the contents");
  assert.equal((await contentsHeaders(zip)).join("").match(/PAGEREF \w+ \\h/g)?.length, tocRows.length, "every row has its page number in the contents header");
});

test("quantitative Word output groups repeated areas and omits metadata columns", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.quantitative = [{
    area: "Gifts & Hospitality",
    targets: [
      { target: "Achieve 100% timely disclosure of reportable gifts", baseline: "FY 2025-26", deadline: "FY 2028-29", reportingFrequency: "Target period", subtopics: ["Maintain a centralized register.", "Apply approval thresholds."] },
      { target: "Complete 100% compliance training for relevant employees", baseline: "FY 2025-26", deadline: "FY 2029-30", reportingFrequency: "Target period", subtopics: ["Cover conflicts of interest."] },
    ],
  }];
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = visibleText(await zip.file("word/document.xml")!.async("string"));
  assert.equal((document.match(/Gifts &amp; Hospitality/g) || []).length, 1);
  assert.match(document, />01<\/w:t>/, "quantitative area numbers should be zero-padded");
  assert.equal((document.match(/Achieve 100%/g) || []).length, 1);
  assert.equal((document.match(/Complete 100%/g) || []).length, 1);
  assert.doesNotMatch(document, /Achievement year|Reporting basis|Targets are tracked/);
  assert.doesNotMatch(document, /Maintain a centralized register|Apply approval thresholds|Cover conflicts of interest/);
  assert.ok((document.match(/w:numId/g) || []).length >= 2, "quantitative targets should use Word bullets");
});

test("Word quantitative table uses a serial label and preserves configured bullet headers", async () => {
  const numberedPolicy = templatePreviewPolicy("standard-pack", "environmental");
  numberedPolicy.visualStyle = "corporate";
  numberedPolicy.listFormatting = { quantitativeGroups: "number" };
  const numberedZip = await JSZip.loadAsync(await generateDocx(numberedPolicy));
  const numberedDocument = await numberedZip.file("word/document.xml")!.async("string");
  const numberedHeader = [...numberedDocument.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(([row]) => row).find((row) => row.includes("Focus Area") && row.includes("Targets"));
  assert.ok(numberedHeader, "the quantitative table header row should remain present");
  assert.match(numberedHeader!, /Sr No\./);
  assert.doesNotMatch(numberedHeader!, /<w:t[^>]*>#<\/w:t>/);

  const bulletPolicy = templatePreviewPolicy("standard-pack", "environmental");
  bulletPolicy.visualStyle = "corporate";
  bulletPolicy.listFormatting = { quantitativeGroups: "bullet" };
  const bulletZip = await JSZip.loadAsync(await generateDocx(bulletPolicy));
  const bulletDocument = await bulletZip.file("word/document.xml")!.async("string");
  const bulletHeader = [...bulletDocument.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(([row]) => row).find((row) => row.includes("Focus Area") && row.includes("Targets"));
  assert.ok(bulletHeader, "the quantitative table header row should remain present");
  assert.match(bulletHeader!, /<w:t[^>]*>•<\/w:t>/, "configured bullet headers should remain bullets");
  assert.doesNotMatch(bulletHeader!, /Sr No\./);
});

test("Word quantitative area numbers stay horizontal and align with the title", async () => {
  const policy = templatePreviewPolicy("sustainability-charter", "environmental");
  policy.quantitative = [{
    area: "Gifts & Hospitality",
    targets: [
      { target: "Achieve 100% timely disclosure of reportable gifts", baseline: "FY 2025-26", deadline: "FY 2028-29", reportingFrequency: "Target period", subtopics: [] },
      { target: "Complete 100% compliance training for relevant employees", baseline: "FY 2025-26", deadline: "FY 2029-30", reportingFrequency: "Target period", subtopics: [] },
    ],
  }];
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  assert.match(document, /w:tcW w:type="dxa" w:w="1000"/, "quantitative area number cells should have enough width for two digits");
  assert.match(document, /w:vAlign w:val="top"/, "quantitative area numbers should align with the area title");
});

test("author signature image appears inside the employee Signature field in Word output", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.employeeAcknowledgement = {
    employeeName: "Asha Rao",
    employeeId: "EMP-041",
    department: "Operations",
    date: "2026-09-28",
  };
  const signatureDataUrl = `data:image/png;base64,${(await sharp(svg).png().toBuffer()).toString("base64")}`;
  const zip = await JSZip.loadAsync(await generateDocx(policy, {
    displayName: "Policy Author",
    date: "2026-09-28",
    signatureDataUrl,
  }));
  const document = await zip.file("word/document.xml")!.async("string");

  const signatureLabelIndex = document.indexOf(">SIGNATURE</w:t>");
  assert.ok(signatureLabelIndex >= 0, "the acknowledgement should retain its Signature field");
  const signatureCellStart = document.lastIndexOf("<w:tc>", signatureLabelIndex);
  const signatureCellEnd = document.indexOf("</w:tc>", signatureLabelIndex);
  const signatureCell = document.slice(signatureCellStart, signatureCellEnd);
  assert.match(signatureCell, /<w:drawing>/, "the saved signature image should be in the Signature field cell");
  assert.match(signatureCell, /name="Signature"/);
  const signatureParagraph = [...signatureCell.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map(([paragraph]) => paragraph).find((paragraph) => paragraph.includes("<w:drawing>"));
  assert.ok(signatureParagraph, "the signature drawing paragraph should remain present");
  assert.match(signatureParagraph!, /<w:pBdr>[\s\S]*?<w:bottom[^>]*w:val="single"[\s\S]*?w:sz="6"[\s\S]*?<\/w:pBdr>/, "the saved signature should retain the same underline as the employee fields");
  assert.match(document, /Asha Rao/);
  assert.match(document, /EMP-041/);
  assert.match(document, /Operations/);
  assert.match(document, /28-09-2026/, "employee acknowledgement date formatting should remain unchanged");
  assert.doesNotMatch(document, /POLICY AUTHOR|Policy Author|2026-09-28/);
  assert.ok(Object.keys(zip.files).some((name) => /^word\/media\//.test(name)), "the signature artwork should be embedded as an image");
});

test("professional acknowledgement starts on a new page without a trailing section spacer", async () => {
  const policy = templatePreviewPolicy("people-charter", "environmental");
  policy.showTableOfContents = false;
  policy.sections = [{ id: "standard-preface", kind: "preface", title: "Preface", enabled: true }];
  policy.declaration.preface = "Short body content before the acknowledgement.";

  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const paragraphs = [...document.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map(([paragraph]) => paragraph);
  const acknowledgementIndex = paragraphs.findIndex((paragraph) => paragraph.includes("Employee Acknowledgement Form"));
  const acknowledgementParagraph = paragraphs[acknowledgementIndex];
  const precedingParagraph = paragraphs[acknowledgementIndex - 1] ?? "";

  assert.ok(acknowledgementParagraph, "the employee acknowledgement title should remain present");
  assert.match(acknowledgementParagraph!, /<w:pPr>[\s\S]*?<w:pageBreakBefore\/>[\s\S]*?<\/w:pPr>/, "the acknowledgement title should own its page break");
  assert.doesNotMatch(precedingParagraph, /<w:t xml:space="preserve"> <\/w:t>/, "there should be no trailing spacer paragraph before the acknowledgement page");
});

test("except-cover Word borders use the native not-first-page display", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.templateBrandOverrides = { schemaVersion: 1, pageBorder: { enabled: true, widthPt: 1, insetMm: 10, scope: "all-except-cover", color: "#234567" } };
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const xml = await zip.file("word/document.xml")!.async("string");
  const border = xml.match(/<w:pgBorders[\s\S]*?<\/w:pgBorders>/)![0];
  assert.match(border, /w:display="notFirstPage"/);
});

test("Word standard cover shows the logo, the policy title and the two document lines", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.coverComposition = undefined;
  policy.aiCoverComposition = undefined;
  policy.company.name = "Name Hidden By Logo";
  policy.company.companyLogo = `data:image/svg+xml;base64,${svg.toString("base64")}`;
  policy.company.docNum = "FOOTER-DOC-991";
  policy.company.effectiveDate = "FOOTER-DATE-992";
  policy.company.revNum = "FOOTER-REV-993";
  policy.company.reviewDate = "FOOTER-REVIEW-994";

  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const cover = document.slice(0, document.indexOf("<w:sectPr"));
  const footerName = Object.keys(zip.files).find((name) => /^word\/footer\d+\.xml$/.test(name));
  assert.ok(footerName, "Word output should retain a document footer");
  const footer = await zip.file(footerName!)!.async("string");

  assert.match(document, /Environmental Policy/);
  assert.match(document, /Company logo/);
  assert.doesNotMatch(cover, /Name Hidden By Logo|DOCUMENT NO\.|NEXT REVIEW|FOOTER-DOC-991|FOOTER-REVIEW-994/);
  assert.match(cover, /Environmental Policy[\s\S]*Effective date: FOOTER-DATE-992[\s\S]*Revision no\.: FOOTER-REV-993/);
  assert.match(footer, /FOOTER-DOC-991/);
  assert.match(footer, /FOOTER-REVIEW-994/);
});

test("Word applies independent marker choices without changing semantic numbers", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.visualStyle = "modern";
  policy.focusAreas = ["Energy"];
  policy.qualitative = { Energy: ["Improve training coverage."] };
  policy.quantitative = [{ area: "Energy", targets: [{ target: "Reduce energy use by 10%", baseline: "FY 2025-26", deadline: "FY 2028-29", reportingFrequency: "Target period" }] }];
  policy.responsibilities = [{ role: "Energy Manager", duty: "Track performance." }];
  policy.sdgs = [7];
  policy.listFormatting = {
    outline: "bullet",
    focusAreas: "bullet",
    qualitativeGroups: "bullet",
    qualitativeItems: "number",
    quantitativeGroups: "bullet",
    quantitativeItems: "number",
    responsibilities: "bullet",
  };

  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = visibleText(await zip.file("word/document.xml")!.async("string"));
  const numbering = await zip.file("word/numbering.xml")!.async("string");
  const paragraphContaining = (text: string) => [...document.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((match) => match[0]).find((paragraph) => paragraph.includes(text)) || "";
  const numberingIdFor = (text: string) => paragraphContaining(text).match(/<w:numId w:val="(\d+)"/)?.[1];
  const abstractBlocks = [...numbering.matchAll(/<w:abstractNum\b[^>]*>[\s\S]*?<\/w:abstractNum>/g)].map((match) => match[0]);
  const decimalAbstractIds = new Set(abstractBlocks.filter((block) => block.includes('w:numFmt w:val="decimal"')).map((block) => block.match(/w:abstractNumId="(\d+)"/)?.[1]).filter((id): id is string => Boolean(id)));
  const numberBlocks = [...numbering.matchAll(/<w:num\b[^>]*>[\s\S]*?<\/w:num>/g)].map((match) => match[0]);
  const decimalNumberIds = new Set(numberBlocks.filter((block) => decimalAbstractIds.has(block.match(/w:abstractNumId w:val="(\d+)"/)?.[1] || "")).map((block) => block.match(/w:numId="(\d+)"/)?.[1]).filter((id): id is string => Boolean(id)));

  const literalBullets = document.match(/•/g) || [];
  assert.ok(literalBullets.length >= 5, `outline and content group markers should use bullets; found ${literalBullets.length}`);
  const qualitativeNumberId = numberingIdFor("Improve training coverage.");
  const quantitativeNumberId = numberingIdFor("Reduce energy use by 10%");
  assert.ok(qualitativeNumberId, `qualitative numbering id is missing: ${paragraphContaining("Improve training coverage.")}`);
  assert.ok(quantitativeNumberId, `quantitative numbering id is missing: ${paragraphContaining("Reduce energy use by 10%")}`);
  assert.equal(qualitativeNumberId, quantitativeNumberId, "both configured item lists should share Word decimal numbering");
  assert.ok(decimalNumberIds.has(qualitativeNumberId), `qualitative items should use Word decimal numbering; found ${qualitativeNumberId}, decimal ids ${[...decimalNumberIds].join(",")}`);
  assert.match(document, /SDG 7/, "semantic SDG numbers must not be replaced");
});

test("Word quantitative numbers match area-heading typography and primary color", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.visualStyle = "modern";
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const quantitativeStart = document.indexOf('<w:bookmarkStart w:name="standard_quantitative"');
  assert.ok(quantitativeStart >= 0, "quantitative heading bookmark is missing");
  const quantitative = document.slice(quantitativeStart);
  const runFor = (text: string) => quantitative.match(new RegExp(`<w:r>[\\s\\S]*?<w:color w:val="([^"]+)"[\\s\\S]*?<w:sz w:val="(\\d+)"[\\s\\S]*?<w:t[^>]*>${text}[\\s\\S]*?</w:t>[\\s\\S]*?</w:r>`));
  const number = runFor("01");
  const heading = runFor("Energy Consumption &amp; GHG Emissions");
  assert.ok(number && heading, "quantitative number or area heading run is missing");
  assert.equal(number![2], heading![2], "quantitative number and area heading sizes should match");
  assert.equal(number![1], heading![1], "quantitative number and area heading colors should match");
  assert.equal(number![1], documentHex(getPolicyDocumentTheme(policy).colors.primary), "quantitative number should use the primary color");
});

test("Word professional section headings exceed subsection headings", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const headingStart = document.indexOf('<w:bookmarkStart w:name="standard_focus"');
  assert.ok(headingStart >= 0, "professional focus heading bookmark is missing");
  const heading = document.slice(headingStart, document.indexOf("</w:p>", headingStart) + 6);
  const focusRows = document.slice(headingStart + heading.length);
  const runSize = (xml: string, text: RegExp) => Number(xml.match(new RegExp(`<w:r>[\\s\\S]*?<w:sz w:val="(\\d+)"[\\s\\S]*?<w:t[^>]*>${text.source}[\\s\\S]*?</w:t>[\\s\\S]*?</w:r>`))?.[1]);
  const headingNumberSize = runSize(heading, /04\s*/);
  const headingTitleSize = runSize(heading, /Key Focus Areas/);
  const focusNumberSize = runSize(focusRows, /01/);
  const focusTitleSize = runSize(focusRows, /Energy Consumption &amp; GHG Emissions/);
  assert.equal(headingNumberSize, headingTitleSize, "professional section number and title should share one size");
  assert.ok(headingTitleSize > focusNumberSize, `professional section heading should exceed focus-row number: ${headingTitleSize} vs ${focusNumberSize}`);
  assert.ok(headingTitleSize > focusTitleSize, `professional section heading should exceed focus-row title: ${headingTitleSize} vs ${focusTitleSize}`);
  const model = getPolicyDocumentTheme(policy);
  assert.equal(headingTitleSize, Math.round(model.defaults.typography.headingSize * 2), "professional section heading should use the shared heading size");
});

test("Word professional qualitative numbers match their area-heading size", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const qualitativeStart = document.indexOf('<w:bookmarkStart w:name="standard_qualitative"');
  assert.ok(qualitativeStart >= 0, "professional qualitative heading bookmark is missing");
  const qualitative = document.slice(qualitativeStart);
  const headingEnd = qualitative.indexOf("</w:p>") + 6;
  const areaHeading = qualitative.slice(headingEnd).match(/<w:p>[\s\S]*?<w:t[^>]*>01\s*<\/w:t>[\s\S]*?<\/w:p>/)?.[0] || "";
  const sizes = [...areaHeading.matchAll(/<w:r>[\s\S]*?<w:sz w:val="(\d+)"[\s\S]*?<w:t[^>]*>/g)].map((match) => Number(match[1]));
  assert.deepEqual(sizes.slice(0, 2), [26, 26], "qualitative number and area title should share the subheading size");
});

test("Word running header keeps spacing without a separator rule", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const headerNames = Object.keys(zip.files).filter((name) => /^word\/header\d+\.xml$/.test(name));
  const headers = await Promise.all(headerNames.map((name) => zip.file(name)!.async("string")));
  assert.ok(headers.some((header) => header.includes('w:after="480"')), "content header should retain spacing before body content");
  assert.ok(headers.every((header) => !header.includes("<w:pBdr")), "running header should not contain a separator rule");
  assert.ok(headers.every((header) => !header.includes("M0 116H178")), "running header background should not contain a separator path");
});

test("Word table headers use the preview's soft fill and primary color", async () => {
  for (const theme of DOCUMENT_THEMES) {
    const policy = templatePreviewPolicy(theme.id, "environmental");
    policy.templateBrandOverrides = { schemaVersion: 1, colors: { soft: "#DDEEDD", subheading: "#234567" } };
    const zip = await JSZip.loadAsync(await generateDocx(policy));
    const xml = await zip.file("word/document.xml")!.async("string");
    const headers = [...xml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(match => match[0]).filter(row => row.includes("<w:tblHeader"));
    assert.ok(headers.length, `${theme.id}: expected data tables`);
    for (const header of headers) {
      assert.match(header, /w:fill="DDEEDD"/, `${theme.id}: preview table fill`);
      const expectedColor = theme.colors.primary.replace("#", "").toUpperCase();
      assert.match(header, new RegExp(`w:color w:val="${expectedColor}"`), `${theme.id}: preview table text`);
    }
  }
});

for (const format of ["png", "jpeg", "webp", "svg+xml"] as const) {
  test(`Word embeds ${format} logos in content headers for every template`, async () => {
    const bytes = format === "svg+xml" ? svg : await sharp(svg).toFormat(format).toBuffer();
    for (const theme of DOCUMENT_THEMES) {
      const policy = templatePreviewPolicy(theme.id, "environmental");
      policy.company.companyLogo = `data:image/${format};base64,${bytes.toString("base64")}`;
      const zip = await JSZip.loadAsync(await generateDocx(policy));
      const document = await zip.file("word/document.xml")!.async("string");
      const relationships = await zip.file("word/_rels/document.xml.rels")!.async("string");
      for (const kind of ["first", "default"]) {
        const id = document.match(new RegExp(`<w:headerReference w:type="${kind}" r:id="([^"]+)"`))![1];
        const target = relationships.match(new RegExp(`<Relationship[^>]*Id="${id}"[^>]*Target="([^"]+)"`))![1];
        const header = await zip.file(`word/${target}`)!.async("string");
        // Background drawings are anchored; the company logo is inline.
        assert.equal(header.includes("<wp:inline"), kind === "default", `${theme.id}: ${kind} header must ${kind === "first" ? "exclude" : "include"} the ${format} logo`);
      }
    }
  });
}

test("custom cover is embedded as the first-page image", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.company.name = "Cover Test Ltd";
  policy.coverComposition = {
    schemaVersion: 1,
    sourceTemplateId: "standard-pack",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [{ id: "title", type: "text", x: 20, y: 20, width: 150, height: 20, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "binding", binding: "companyName" }, fontFamily: "Arial", fontSize: 20, color: "#123456", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0 }],
  };
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const media = Object.keys(zip.files).filter((name) => name.startsWith("word/media/") && name.endsWith(".png"));
  assert.ok(media.length, "custom cover PNG should be embedded");
  const document = await zip.file("word/document.xml")!.async("string");
  // Cover, contents and body are Word sections; a page break beside a section break would add a blank page.
  const covers = document.split(/<w:sectPr[ >]/);
  assert.equal(covers.length - 1, 3);
  assert.ok(covers[1].includes(">Contents</w:t>"), "the contents follow the cover directly");
  assert.doesNotMatch(document, /<w:br w:type="page"\/>/, "custom cover must not add a blank page before the next section");
  const backgroundAnchor = document.match(/<wp:anchor[^>]*relativeHeight="1"[^>]*>[^]*?<wp:docPr[^>]*Custom cover background[^]*?<\/wp:anchor>/)?.[0] || "";
  assert.match(backgroundAnchor, /behindDoc="1"/, "custom cover artwork must stay behind editable Word layers");
  assert.match(document, /<wp:positionH relativeFrom="page"><wp:posOffset>0<\/wp:posOffset><\/wp:positionH>/, "the cover image should start at the page's left edge");
  assert.match(document, /<wp:positionV relativeFrom="page"><wp:posOffset>0<\/wp:posOffset><\/wp:positionV>/, "the cover image should start at the page's top edge");
  const extent = document.match(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/);
  assert.deepEqual(extent?.slice(1).map(Number), [794 * 9525, 1123 * 9525], "custom cover should use the full A4 pixel canvas");
  assert.doesNotMatch(document, /M0 116H178/, "Word page background must not add a running-header separator path");
});

test("custom cover keeps decorative layers but renders only logo and policy title in Word", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.company.name = "Editable Cover Ltd";
  policy.company.companyLogo = `data:image/svg+xml;base64,${svg.toString("base64")}`;
  policy.coverComposition = {
    schemaVersion: 1,
    sourceTemplateId: "standard-pack",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [
      { id: "logo", type: "logo", x: 20, y: 20, width: 50, height: 18, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, fit: "contain", focalPoint: { x: 50, y: 50 }, altText: "Company logo" },
      { id: "photo", type: "image", x: 90, y: 20, width: 70, height: 40, rotation: 8, opacity: .75, zIndex: 2, visible: true, locked: false, assetId: `data:image/svg+xml;base64,${svg.toString("base64")}`, fit: "cover", focalPoint: { x: 35, y: 65 }, altText: "Cover photo" },
      { id: "title", type: "text", x: 20, y: 70, width: 170, height: 40, rotation: 0, opacity: 1, zIndex: 3, visible: true, locked: false, content: { kind: "binding", binding: "companyName" }, fontFamily: "Arial", fontSize: 36, color: "#123456", bold: true, italic: false, underline: false, align: "center", lineHeight: 1.2, letterSpacing: 0 },
      { id: "hidden", type: "text", x: 20, y: 120, width: 170, height: 20, rotation: 0, opacity: 1, zIndex: 4, visible: false, locked: false, content: { kind: "literal", text: "Hidden cover layer" }, fontFamily: "Arial", fontSize: 20, color: "#123456", bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0 },
    ],
  };
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const media = Object.keys(zip.files).filter((name) => name.startsWith("word/media/") && name.endsWith(".png"));
  const coverEntries = (await Promise.all(media.map(async (name) => {
    const bytes = await zip.file(name)!.async("nodebuffer");
    return { name, bytes, metadata: await sharp(bytes).metadata() };
  }))).filter((entry) => entry.metadata.width === 2480 && entry.metadata.height === 3508);
  assert.equal(coverEntries.length, 1, "custom cover should have one full-page background image");
  const backgroundPixel = await sharp(coverEntries[0].bytes).extract({ left: 300, top: 300, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  assert.ok(backgroundPixel.every((channel) => channel > 250), "cover layers should not be baked into the background image");
  const document = await zip.file("word/document.xml")!.async("string");
  const cover = document.slice(0, document.indexOf("<w:sectPr"));
  assert.doesNotMatch(document, /<undefined>/, "custom cover layers must not add invalid XML wrappers");
  assert.match(document, /<w:txbxContent>[\s\S]*Environmental Policy[\s\S]*<\/w:txbxContent>/, "policy title should remain editable text");
  assert.doesNotMatch(cover, /Editable Cover Ltd/, "the company name should not duplicate the available logo");
  assert.match(document, /v-text-anchor:top/, "Word text box should match the editor's top-aligned text");
  assert.match(document, /<w:jc w:val="center"\/><w:ind w:left="0" w:right="0" w:firstLine="0"\//, "Word text box should have no implicit paragraph indentation");
  assert.match(document, /width:481\.89pt;height:113\.39pt/, "Word text boxes should preserve the saved cover element size");
  assert.doesNotMatch(document, /<v:shape[^>]*style="[^"]*text-align:/, "Word shape style must not include text-align as it causes horizontal displacement");
  assert.match(document, /Company logo/, "cover logo should remain a separate Word image");
  assert.match(document, /Cover photo/, "cover image should remain a separate Word image");
  assert.equal((document.match(/<wp:anchor[\s\S]*?<pic:pic[\s\S]*?<\/pic:pic>[\s\S]*?<\/wp:anchor>/g) || []).length, 3, "background, logo, and photo should be separate anchored images");
  const coverAnchors = [...document.matchAll(/<wp:anchor[^>]*behindDoc="(\d+)"[^>]*relativeHeight="(\d+)"[\s\S]*?<wp:docPr[^>]*descr="([^"]+)"[\s\S]*?<\/wp:anchor>/g)];
  assert.deepEqual(coverAnchors.map(([, behindDoc, relativeHeight, description]) => ({ relativeHeight: Number(relativeHeight), behindDoc, description })), [
    { relativeHeight: 1, behindDoc: "1", description: "Custom cover background" },
    { relativeHeight: 102, behindDoc: "0", description: "Cover photo" },
    { relativeHeight: 199, behindDoc: "0", description: "Company logo" },
  ], "editable cover media must remain in front of the page artwork");
  assert.doesNotMatch(document, /Hidden cover layer/, "hidden cover layers should not be exported");
});

test("an authored cover becomes separate Word layers in its own stacking order", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  const box = { rotation: 0, opacity: 1, visible: true, locked: false };
  const text = { ...box, type: "text", fontFamily: "Arial", fontSize: 20, color: "#123456", bold: false, italic: false, underline: false, align: "left", lineHeight: 1, letterSpacing: 0 };
  policy.coverComposition = {
    schemaVersion: 1, authored: true, sourceTemplateId: "custom",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [
      { ...text, id: "faded", x: 20, y: 20, width: 100, height: 30, zIndex: 5, opacity: 0.4, verticalAlign: "bottom", content: { kind: "literal", text: "Faded" } },
      // The same number as the text below it: order in the list decides.
      { ...box, id: "bleeding", type: "shape", shape: "rectangle", x: -20, y: 40, width: 100, height: 25.4, zIndex: 5, fill: "#336699", stroke: null, strokeWidth: 0, cornerRadius: 0 },
      { ...text, id: "turned", x: 20, y: 100, width: 60, height: 20, rotation: -90, zIndex: 6, content: { kind: "literal", text: "Turned" } },
    ],
  } as unknown as Policy["coverComposition"];
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");

  const faded = document.match(/<v:shape[^>]*id="cover-text-faded"[\s\S]*?<\/v:shape>/)?.[0] ?? "";
  // Every second number: the one below a text is for its highlight band.
  assert.match(faded, /z-index:102;/);
  assert.match(faded, /v-text-anchor:bottom/);
  assert.match(faded, /<w14:alpha w14:val="60000"\/>/, "Word ignores a text box's own opacity");
  assert.match(faded, /w:line="400" w:lineRule="exact"/, "lines are as tall as in the preview");

  const shape = [...document.matchAll(/<wp:anchor[\s\S]*?<\/wp:anchor>/g)].map(([anchor]) => anchor).find((anchor) => anchor.includes("Cover shape")) ?? "";
  assert.match(shape, /relativeHeight="104"/);
  assert.match(shape, /<wp:positionH[^>]*><wp:posOffset>0</, "a bleeding shape is cropped to the page");
  const media = await Promise.all(Object.keys(zip.files).filter((name) => /^word\/media\/.*\.png$/.test(name)).map(async (name) => sharp(await zip.file(name)!.async("nodebuffer")).metadata()));
  // 80 mm of the shape is on the page, plus a pixel for its edge.
  assert.ok(media.some(({ width = 0, height = 0 }) => Math.abs(width - 80 / 25.4 * 300) < 4 && Math.abs(height - 300) < 5), "shapes are drawn at 300 dpi");

  const turned = document.match(/<wps:wsp[\s\S]*?<\/wps:wsp>/)?.[0] ?? "";
  assert.match(turned, /rot="16200000"/, "VML would leave the letters upright");
  assert.match(turned, />Turned</);
});

test("custom cover text boxes encode horizontal alignment in the VML textbox", async () => {
  const policy = templatePreviewPolicy("standard-pack", "sustainable-procurement");
  policy.coverComposition = {
    schemaVersion: 1,
    sourceTemplateId: "standard-pack",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [{
      id: "policy-title",
      type: "text",
      x: 20,
      y: 70,
      width: 170,
      height: 60,
      rotation: 0,
      opacity: 1,
      zIndex: 1,
      visible: true,
      locked: false,
      content: { kind: "binding", binding: "policyTitle" },
      fontFamily: "Georgia",
      fontSize: 36,
      color: "#123456",
      bold: false,
      italic: false,
      underline: false,
      align: "center",
      lineHeight: 1.16,
      letterSpacing: 0,
    }],
  };
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");

  assert.match(document, /<w:jc w:val="center"\/>/, "Word paragraphs should retain the same horizontal alignment");
  assert.match(document, /<v:shape[^>]*style="left:0;top:0;[^\"]*position:absolute;/, "Word VML text boxes should start from the page origin before applying their saved offsets");
  assert.match(document, /<v:shape[^>]*o:allowincell="f"[^>]*style="[^"]*position:absolute;[^\"]*margin-left:56\.69pt;[^\"]*margin-top:198\.43pt;/, "Word VML text boxes should use absolute page positioning with saved coordinates");
  assert.match(document, /<v:shape[^>]*style="[^\"]*mso-position-horizontal:absolute;[^\"]*mso-position-horizontal-relative:page;[^\"]*mso-position-vertical:absolute;[^\"]*mso-position-vertical-relative:page;/, "Word VML text boxes should be anchored to the page");
  assert.match(document, /<v:shape[^>]*style="[^\"]*mso-wrap-style:square/, "Word must wrap text within the saved box width");
  assert.doesNotMatch(document, /<v:shape[^>]*style="[^"]*text-align:/, "VML shape style should not include text-align as it causes horizontal double-offset in Word");
  assert.match(document, /<v:textbox[^>]*style="[^"]*mso-fit-shape-to-text:f;v-text-anchor:top[^"]*"/, "Word must retain the saved box dimensions and top alignment");
  assert.match(document, /<w10:wrap type="none" anchorx="page" anchory="page"\/>/, "Word VML text boxes should not participate in document flow");
});

test("Word gives strokes that reach past their letter room at the sides", async () => {
  const policy = templatePreviewPolicy("standard-pack", "ethics");
  policy.activeCoverVariant = "manual";
  policy.coverComposition = {
    schemaVersion: 1, authored: true, sourceTemplateId: "custom",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [{ id: "title", type: "text", x: 20, y: 70, width: 100, height: 30, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "literal", text: "Well" }, fontFamily: "Caveat", fontSize: 60, color: "#123456", bold: true, italic: false, underline: false, align: "left", lineHeight: 1, letterSpacing: 0 }],
  };
  const document = await (await JSZip.loadAsync(await generateDocx(policy))).file("word/document.xml")!.async("string");
  const [, left, inset] = document.match(/margin-left:([\d.]+)pt[\s\S]*?<v:textbox inset="([\d.]+)pt/)!.map(Number);
  assert.ok(inset > 10, `only ${inset} pt at the sides`);
  assert.ok(Math.abs(left + inset - 20 * 72 / 25.4) < 0.05, "the words moved");
});

test("Word gives a single low line of Hindi a taller row around the same baseline, and leaves other text alone", async () => {
  const boxOf = async (value: string, lineHeight: number) => {
    const policy = templatePreviewPolicy("standard-pack", "ethics");
    policy.activeCoverVariant = "manual";
    policy.coverComposition = {
      schemaVersion: 1, authored: true, sourceTemplateId: "custom",
      background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
      elements: [{ id: "title", type: "text", x: 20, y: 70, width: 150, height: 30, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "literal", text: value }, fontFamily: "Arial", fontSize: 20, color: "#123456", bold: false, italic: false, underline: false, align: "left", lineHeight, letterSpacing: 0 }],
    };
    const document = await (await JSZip.loadAsync(await generateDocx(policy))).file("word/document.xml")!.async("string");
    const [, top, inset, line] = document.match(/id="cover-text-title"[\s\S]*?margin-top:([\d.-]+)pt[\s\S]*?<v:textbox inset="[\d.]+(?:pt)?,([\d.-]+)pt[\s\S]*?w:line="(\d+)"/)!.map(Number);
    // Word puts the baseline at 80% of an exact line.
    return { line: line / 20, baseline: top + inset + line / 20 * 0.8 };
  };
  const hindi = await boxOf("\u0928\u0940\u0924\u093F", 0.9), latin = await boxOf("Policy", 0.9);
  assert.equal(latin.line, 18);
  assert.ok(hindi.line >= 27, `${hindi.line} pt`);
  assert.ok(Math.abs(hindi.baseline - latin.baseline) < 0.1, `${hindi.baseline} and ${latin.baseline}`);
  assert.equal((await boxOf("\u0928\u0940\u0924\u093F", 1.5)).line, 30);
});

test("AI cover keeps editable Word text layers over its full-page artwork", async () => {
  const policy = templatePreviewPolicy("standard-pack", "ethics");
  policy.activeCoverVariant = "ai";
  policy.aiCoverComposition = {
    schemaVersion: 1,
    sourceTemplateId: "ai-generated",
    background: { color: "#FFFFFF", assetId: `data:image/svg+xml;base64,${svg.toString("base64")}`, fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [{
      id: "policy-title",
      type: "text",
      x: 20,
      y: 70,
      width: 170,
      height: 60,
      rotation: 0,
      opacity: 1,
      zIndex: 1,
      visible: true,
      locked: false,
      content: { kind: "binding", binding: "policyTitle" },
      fontFamily: "Arial",
      fontSize: 36,
      color: "#FFFFFF",
      bold: false,
      italic: false,
      underline: false,
      align: "center",
      lineHeight: 1.16,
      letterSpacing: 0,
    }],
  };
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const fullPageMedia = (await Promise.all(Object.keys(zip.files)
    .filter((name) => name.startsWith("word/media/") && name.endsWith(".png"))
    .map(async (name) => {
      const bytes = await zip.file(name)!.async("nodebuffer");
      return { bytes, metadata: await sharp(bytes).metadata() };
    })))
    .filter((entry) => entry.metadata.width === 2480 && entry.metadata.height === 3508);

  assert.match(document, /Custom cover background/, "Word should contain the composed AI cover artwork");
  assert.equal(fullPageMedia.length, 1, "AI artwork should remain a single background image");
  const artworkPixel = await sharp(fullPageMedia[0].bytes)
    .extract({ left: 300, top: 300, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer();
  assert.ok(artworkPixel[1] > artworkPixel[0] * 2, "AI artwork must contribute visible pixels to the full-page cover image");
  assert.match(document, /<v:shape[^>]*id="cover-text-policy-title"/, "AI cover text should use a Word-editable text box");
  assert.match(document, /<w:txbxContent>[\s\S]*Ethics Policy[\s\S]*<\/w:txbxContent>/, "AI cover title should remain editable document text");
  const titleShape = document.match(/<v:shape[^>]*id="cover-text-policy-title"[\s\S]*?<\/v:shape>/)?.[0];
  assert.ok(titleShape);
  assert.match(titleShape, /<w:rFonts w:ascii="Arial"/, "Word should use the saved editor font");
  assert.match(titleShape, /<w:color w:val="FFFFFF"\/>/, "Word should use the saved editor color");
  assert.match(titleShape, /<w:sz w:val="72"\/>/, "Word should use the saved editor font size when it fits the box");
  assert.doesNotMatch(titleShape, /<w:b\/>/, "Word should preserve the saved non-bold setting");
  assert.match(document, /<w:shadow w:val="true"\/>/, "Word should retain the AI cover title shadow used in preview");
});

test("Word wraps and reduces long cover titles to stay within the saved text box", async () => {
  const policy = templatePreviewPolicy("standard-pack", "labour-human-rights");
  policy.activeCoverVariant = "ai";
  policy.aiCoverComposition = {
    schemaVersion: 1,
    sourceTemplateId: "ai-generated",
    background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
    elements: [{
      id: "policy-title", type: "text", x: 60, y: 70, width: 90, height: 20, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false,
      content: { kind: "literal", text: "Labour & Human Rights Policy" }, fontFamily: "Arial", fontSize: 32, color: "#27C5EC", bold: false, italic: false, underline: false, align: "right", lineHeight: 1.08, letterSpacing: 0,
    }],
  };
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const titleShape = document.match(/<v:shape[^>]*id="cover-text-policy-title"[\s\S]*?<\/v:shape>/)?.[0];

  assert.ok(titleShape);
  assert.match(titleShape, /<w:br\/>/, "Word text should receive the same explicit line breaks as the preview");
  const renderedSize = Number(titleShape.match(/<w:sz w:val="(\d+)"/)?.[1]);
  assert.ok(renderedSize > 0 && renderedSize < 64, "Word should shrink only the rendered font size when wrapping does not fit the saved box");
  assert.match(titleShape, /margin-left:170\.08pt/);
  assert.match(titleShape, /width:255\.12pt/);
  assert.match(titleShape, /height:56\.69pt/);
  assert.match(titleShape, /mso-wrap-style:square/, "Word should wrap long titles within their saved width");
  assert.match(titleShape, /mso-fit-shape-to-text:f/, "Word should not expand the title box to fit its text");
});

test("professional focus rows keep number markers transparent like preview", async () => {
  const policy = templatePreviewPolicy("standard-pack", "labour-human-rights");
  policy.focusAreas = ["Focus parity proof"];
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const focusText = document.indexOf("Focus parity proof");
  assert.ok(focusText >= 0, "focus row should be present");
  const rowStart = document.lastIndexOf("<w:tr", focusText);
  const rowEnd = document.indexOf("</w:tr>", focusText);
  const row = document.slice(rowStart, rowEnd);
  assert.match(row, />01<\/w:t>/);
  assert.doesNotMatch(row, /w:fill="/, "professional focus marker should not render as a filled blue cell");
});

test("Word footer aligns document number, review ownership, and page number", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.company.docNum = "ENV-001";
  policy.company.reviewDate = "2027-01-14";
  policy.company.reviewerDesignations = ["Environmental Manager"];
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const footerFiles = Object.keys(zip.files).filter((name) => name.startsWith("word/footer") && name.endsWith(".xml"));
  assert.ok(footerFiles.length, "expected a Word footer");
  const footer = await zip.file(footerFiles[0])!.async("string");
  assert.match(footer, /Document No\./);
  assert.match(footer, /ENV-001/);
  assert.match(footer, /Review/);
  assert.match(footer, /Environmental Manager/);
  assert.match(footer, /w:instrText[^>]*>PAGE<\/w:instrText>/);
  assert.doesNotMatch(footer, /<w:pBdr/, "running footer should not contain a separator rule");
});

test("small Word logos are contained without being upscaled", async () => {
  const tiny = await sharp({ create: { width: 20, height: 10, channels: 4, background: { r: 18, g: 104, b: 69, alpha: 1 } } }).png().toBuffer();
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.company.companyLogo = `data:image/png;base64,${tiny.toString("base64")}`;
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = await zip.file("word/document.xml")!.async("string");
  const relationships = await zip.file("word/_rels/document.xml.rels")!.async("string");
  const id = document.match(/<w:headerReference w:type="default" r:id="([^"]+)"/)![1];
  const target = relationships.match(new RegExp(`<Relationship[^>]*Id="${id}"[^>]*Target="([^"]+)"`))![1];
  const header = await zip.file(`word/${target}`)!.async("string");
  const inlineExtent = header.slice(header.indexOf("<wp:inline")).match(/<wp:extent[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
  assert.deepEqual(inlineExtent?.slice(1).map(Number), [20 * 9525, 10 * 9525]);
});

test("justified Word tables keep label columns start-aligned and justify the prose column", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.visualStyle = "corporate";
  policy.responsibilities = [{ role: "Waste Management & Pollution Control", duty: "Follow environmental procedures and report incidents or concerns." }];
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const document = visibleText(await zip.file("word/document.xml")!.async("string"));
  const paragraphContaining = (text: string) => [...document.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((match) => match[0]).find((paragraph) => paragraph.includes(text)) || "";
  assert.match(paragraphContaining("Waste Management &amp; Pollution Control"), /<w:jc w:val="left"\/>/);
  assert.doesNotMatch(paragraphContaining("Follow environmental procedures"), /<w:jc /, "the prose cell inherits the justified document default");
});

// A 5:1 logo with a transparent border, as designers export them.
async function paddedWideLogo() {
  const art = await sharp({ create: { width: 500, height: 100, channels: 4, background: { r: 18, g: 104, b: 69, alpha: 1 } } })
    .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><rect width="200" height="60" fill="#F2B33D"/></svg>'), left: 40, top: 20 }]).png().toBuffer();
  const padded = await sharp(art).extend({ top: 60, bottom: 60, left: 100, right: 100, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  return `data:image/png;base64,${padded.toString("base64")}`;
}
async function defaultHeader(zip: JSZip) {
  const document = await zip.file("word/document.xml")!.async("string");
  const relationships = await zip.file("word/_rels/document.xml.rels")!.async("string");
  const id = document.match(/<w:headerReference w:type="default" r:id="([^"]+)"/)![1];
  const target = relationships.match(new RegExp(`<Relationship[^>]*Id="${id}"[^>]*Target="([^"]+)"`))![1];
  return zip.file(`word/${target}`)!.async("string");
}
const firstExtent = (xml: string) => xml.slice(xml.indexOf("<wp:inline")).match(/<wp:extent[^>]*cx="(\d+)"[^>]*cy="(\d+)"/)!.slice(1).map((value) => Number(value) / 9525);

test("the Word running logo is cropped to its artwork and fitted to the 46 x 12 mm box at its position edge", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.company.companyLogo = await paddedWideLogo();
  for (const [position, alignment] of [["left", "left"], ["center", "center"], ["right", "right"]] as const) {
    policy.logoPosition = position;
    const header = await defaultHeader(await JSZip.loadAsync(await generateDocx(policy)));
    const [width, height] = firstExtent(header);
    // 46 mm = 174 px wide, and the 500 x 100 artwork keeps its 5:1 shape (not the 700 x 220 file).
    assert.ok(Math.abs(width - 174) <= 1, `width ${width}`);
    assert.ok(Math.abs(width / height - 5) < 0.25, `${width} x ${height}`);
    assert.match(header, new RegExp(`<w:jc w:val="${alignment}"/>[\\s\\S]*<wp:inline`));
  }
});

test("the standard Word cover keeps the logo's proportions and follows the numeric size slider", async () => {
  const wide = await sharp({ create: { width: 400, height: 100, channels: 4, background: { r: 18, g: 104, b: 69, alpha: 1 } } }).png().toBuffer();
  const sizes: number[][] = [];
  for (const logoScale of [100, 50, 180]) {
    const policy = templatePreviewPolicy("standard-pack", "environmental");
    policy.coverComposition = undefined;
    policy.aiCoverComposition = undefined;
    policy.company.companyLogo = `data:image/png;base64,${wide.toString("base64")}`;
    policy.templateBrandOverrides = { schemaVersion: 1, logoScale };
    const document = await JSZip.loadAsync(await generateDocx(policy)).then((zip) => zip.file("word/document.xml")!.async("string"));
    sizes.push(firstExtent(document));
  }
  for (const [width, height] of sizes) assert.ok(Math.abs(width / height - 4) < 0.1, `${width} x ${height} is not 4:1`);
  assert.ok(Math.abs(sizes[1][0] / sizes[0][0] - 0.5) < 0.02, "50% is half of 100%");
  assert.ok(sizes[2][0] > sizes[0][0], "180% is larger than 100%");
});

test("the standard Word cover draws the logo cropped to its artwork, so it starts at the title's edge", async () => {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.coverComposition = undefined;
  policy.aiCoverComposition = undefined;
  policy.company.companyLogo = await paddedWideLogo();
  const [width, height] = firstExtent(await JSZip.loadAsync(await generateDocx(policy)).then((zip) => zip.file("word/document.xml")!.async("string")));
  assert.ok(Math.abs(width / height - 5) < 0.1, `${width} x ${height} is the 700 x 220 upload, not its 5:1 artwork`);
});

/** The headers that carry contents page numbers, in document order. */
async function contentsHeaders(zip: JSZip) {
  const document = await zip.file("word/document.xml")!.async("string");
  const relationships = await zip.file("word/_rels/document.xml.rels")!.async("string");
  const headers = await Promise.all([...document.matchAll(/<w:headerReference w:type="default" r:id="([^"]+)"/g)].map((match) =>
    zip.file(`word/${relationships.match(new RegExp(`<Relationship[^>]*Id="${match[1]}"[^>]*Target="([^"]+)"`))![1]}`)!.async("string")));
  return headers.filter((header) => header.includes("PAGEREF"));
}
const paragraphsOf = (xml: string) => [...xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((match) => match[0]);
const spacingOf = (paragraph: string) => ["after", "line"].map((name) => Number(paragraph.match(new RegExp(`<w:spacing[^>]*w:${name}="(\\d+)"`))![1]));
function contentsPolicy() {
  const policy = templatePreviewPolicy("standard-pack", "environmental");
  policy.showTableOfContents = true;
  policy.showAcknowledgement = true;
  return policy;
}

// Word refreshes fields in a page header by itself, and never those in the body, so the
// numbers live in the header of the contents page. Verified in Word 16: see contentsPageHeader.
test("the Word contents page numbers are header fields Word refreshes without asking", async () => {
  const policy = contentsPolicy();
  const plain = await JSZip.loadAsync(await generateDocx(policy));
  const ids = [...(await plain.file("word/document.xml")!.async("string")).matchAll(/<w:bookmarkStart [^>]*w:name="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(ids.includes("acknowledgement"), "the acknowledgement keeps a bookmark");
  for (const name of ids.filter((id) => !id.startsWith("_"))) assert.match(name, /^[A-Za-z][A-Za-z0-9_]{0,39}$/, `${name} is not a name PAGEREF resolves`);

  const sectionId = (bookmark: string) => bookmark.replace(/^standard_/, "standard-");
  const anchors = Object.fromEntries(ids.map((id, index) => [sectionId(id), index + 3]));
  const zip = await JSZip.loadAsync(await generateDocx(policy, undefined, { pages: { anchors } }));
  const document = await zip.file("word/document.xml")!.async("string");
  assert.doesNotMatch(document, /PAGEREF/, "Word would leave a number in the body stale");
  const headers = await contentsHeaders(zip);
  assert.equal(headers.length, 1);
  const numbers = paragraphsOf(headers[0]).filter((paragraph) => paragraph.includes("PAGEREF "));
  assert.deepEqual(numbers.map((paragraph) => paragraph.match(/PAGEREF (\w+) \\h/)![1]), ids, "one number per section and the acknowledgement, in order");
  for (const paragraph of numbers) {
    const target = paragraph.match(/PAGEREF (\w+) \\h/)![1];
    assert.match(paragraph, new RegExp(`fldCharType="separate"/></w:r><w:r>[\\s\\S]*?<w:t>${anchors[sectionId(target)]}</w:t>`), "the cached result is the Typst page");
    // Without it Word keeps the number it had when only the first pages were laid out.
    assert.match(paragraph, /<w:vanish\/>(?:(?!<\/w:r>)[\s\S])*NUMPAGES/, `${target} needs a hidden NUMPAGES in its own paragraph`);
    assert.match(document, new RegExp(`w:anchor="${target}"`), "the entry still links to its section");
  }
  assert.doesNotMatch(document + await zip.file("word/settings.xml")!.async("string"), /updateFields|w:dirty/, "both make Word ask the reader first");
});

test("the Word contents entries and their numbers are the same height, page by page", async () => {
  const policy = contentsPolicy();
  const long = "Extended Supplier Engagement, Traceability, Grievance Handling and Wastewater Management Programme for All Manufacturing Sites";
  policy.sections = [...policy.sections!, ...Array.from({ length: 16 }, (_, index) => ({
    id: `custom-${index}`, kind: "custom" as const, title: index % 4 ? `Commitment ${index}` : long, enabled: true,
    blocks: [{ id: `block-${index}`, type: "paragraph" as const, text: "Reviewed every year." }],
  }))];
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  const headers = await contentsHeaders(zip);
  const sections = (await zip.file("word/document.xml")!.async("string")).split(/<\/w:sectPr>/).slice(1, 1 + headers.length);
  assert.equal(headers.length, 2, "a long list continues on a second page with its own numbers");
  let wrapped = 0;
  headers.forEach((header, page) => {
    const rows = paragraphsOf(sections[page]).filter((paragraph) => paragraph.includes("w:anchor="));
    const numbers = paragraphsOf(header).filter((paragraph) => paragraph.includes("PAGEREF "));
    assert.equal(rows.length, numbers.length);
    rows.forEach((row, index) => {
      const lines = 1 + (row.match(/<w:br\/>/g)?.length ?? 0);
      if (lines > 1) wrapped++;
      const [rowAfter, rowLine] = spacingOf(row), [numberAfter, numberLine] = spacingOf(numbers[index]);
      assert.equal(numberLine + numberAfter, lines * rowLine + rowAfter, `row ${index} on contents page ${page + 1}`);
    });
    // The text starts at a fixed height (a negative margin is exact), and the numbers are placed from it.
    const top = Number(sections[page].match(/<w:pgMar[^>]*w:top="-(\d+)"/)![1]);
    const first = Number(header.match(/<w:framePr[^>]*w:y="(\d+)"/)![1]);
    assert.equal(first - top, page ? 0 : 440 + 597);
  });
  assert.equal(wrapped, 4, "the long titles wrap where the generator decided");
});

test("without Typst page numbers the Word contents still number themselves", async () => {
  const policy = contentsPolicy();
  const zip = await JSZip.loadAsync(await generateDocx(policy));
  assert.match((await contentsHeaders(zip))[0], /PAGEREF standard_preface \\h/);
  policy.showTableOfContents = false;
  assert.equal((await contentsHeaders(await JSZip.loadAsync(await generateDocx(policy)))).length, 0);
});

test("importing an exported policy does not read its contents page as sections", async () => {
  const policy = contentsPolicy();
  const { reference } = await parseDocxWithImages(await generateDocx(policy), { fileName: "policy.docx", policyType: "environmental" });
  assert.equal(reference.sections.filter((section) => /Preface/.test(section.title)).length, 1);
});

test("an older cover keeps its text effects and page border in Word after it is opened", async () => {
  const policy = templatePreviewPolicy("standard-pack", "ethics");
  policy.templateBrandOverrides = { schemaVersion: 1, pageBorder: { enabled: true, widthPt: 2, insetMm: 10, scope: "all" } };
  const ai = savedAICover(`data:image/svg+xml;base64,${svg.toString("base64")}`);
  const own = { ...ai, sourceTemplateId: "standard-pack" };
  const read = async (change: Partial<Policy>) => {
    const zip = await JSZip.loadAsync(await generateDocx({ ...policy, coverComposition: undefined, aiCoverComposition: undefined, ...change }));
    const xml = await zip.file("word/document.xml")!.async("string");
    const boxes = [...xml.matchAll(/<w:txbxContent>[\s\S]*?<\/w:txbxContent>/g)].map(([box]) => box);
    return { boxes: boxes.length, shadows: boxes.filter((box) => box.includes('<w:shadow w:val="true"/>')).length, effects: boxes.filter((box) => /w14:(?:glow|shadow)/.test(box)).length, borders: xml.match(/<w:pgBorders[\s\S]*?<\/w:pgBorders>/g) };
  };
  const savedAI = await read({ activeCoverVariant: "ai", aiCoverComposition: ai });
  assert.ok(savedAI.boxes >= 4 && savedAI.shadows === savedAI.boxes && savedAI.borders?.length);
  assert.deepEqual(await read({ activeCoverVariant: "ai", aiCoverComposition: toAuthoredCover(policy, ai) }), savedAI);
  const savedOwn = await read({ activeCoverVariant: "manual", coverComposition: own });
  assert.deepEqual([savedOwn.shadows, savedOwn.effects, savedOwn.borders], [0, 0, savedAI.borders]);
  assert.deepEqual(await read({ activeCoverVariant: "manual", coverComposition: toAuthoredCover(policy, own) }), savedOwn);
});
