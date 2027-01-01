import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { PDFDict, PDFDocument, PDFName, type PDFRawStream } from "pdf-lib";
import sharp from "sharp";
import { makeSamplePolicy } from "../store";
import { generatePdf, type PolicyPdfEngine } from "./generate";
import { applyCustomCoverPage, readSectionPages } from "./print-document";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { buildDocumentRenderModel } from "../document-render-model";
import { decodeLogoDataUrl, fitRunningLogo, prepareRunningLogo } from "../running-logo";

const ENGINES: PolicyPdfEngine[] = ["chromium", "typst"];

for (const engine of ENGINES) {
  test(`${engine}: generatePdf returns a non-empty PDF buffer`, async () => {
    const output = await generatePdf(makeSamplePolicy(), undefined, "test", engine);

    assert.ok(Buffer.isBuffer(output));
    assert.ok(output.length > 0);
    assert.equal(output.subarray(0, 5).toString("ascii"), "%PDF-");
    for (const page of (await PDFDocument.load(output)).getPages()) {
      assert.ok(Math.abs(page.getWidth() - 595.28) < 1);
      assert.ok(Math.abs(page.getHeight() - 841.89) < 1);
    }
  });

  test(`${engine}: generatePdf renders a distinct author approval block on the acknowledgement page`, async () => {
    const policy = makeSamplePolicy();
    policy.showAcknowledgement = true;
    const signature = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="70"><path d="M8 55 C40 4 62 68 95 30 S150 52 226 10" fill="none" stroke="#173F4B" stroke-width="5"/></svg>')).png().toBuffer();
    const output = await generatePdf(policy, {
      displayName: "Policy Author",
      date: "2026-09-28",
      signatureDataUrl: `data:image/png;base64,${signature.toString("base64")}`,
    }, "test", engine);
    const pages = (await PDFDocument.load(output)).getPages();
    assert.ok(pages.length > 0);
    const finalPageResources = pages.at(-1)!.node.normalizedEntries().Resources;
    const images = finalPageResources.lookupMaybe(PDFName.of("XObject"), PDFDict);
    assert.ok(images && images.keys().length > 0, "the acknowledgement page should include signature artwork");
  });

  test(`${engine}: generatePdf renders a custom gradient theme as A4`, async () => {
    const policy = makeSamplePolicy();
    policy.documentThemeOverrides = {
      schemaVersion: 1,
      colors: { primary: "#315C49", accent: "#B47B36" },
      background: { kind: "gradient", from: "#FFFFFF", to: "#E7F0EA", direction: "vertical" },
      density: "compact",
      logoScale: "large",
    };
    const output = await generatePdf(policy, undefined, "test", engine);

    assert.ok(output.length > 0);
    assert.equal(output.subarray(0, 5).toString("ascii"), "%PDF-");
    for (const page of (await PDFDocument.load(output)).getPages()) {
      assert.ok(Math.abs(page.getWidth() - 595.28) < 1);
      assert.ok(Math.abs(page.getHeight() - 841.89) < 1);
    }
  });

  test(`${engine}: generatePdf renders custom cover compositions as A4`, async () => {
    const policy = makeSamplePolicy();
    policy.coverComposition = {
      schemaVersion: 1,
      sourceTemplateId: "standard-pack",
      background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
      elements: [{ id: "title", type: "text", x: 20, y: 20, width: 160, height: 20, rotation: 0, opacity: 1, zIndex: 1, visible: true, locked: false, content: { kind: "binding", binding: "policyTitle" }, fontFamily: "Arial", fontSize: 20, color: "#123456", bold: true, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0 }],
    };
    const output = await generatePdf(policy, undefined, "test", engine);
    const pages = (await PDFDocument.load(output)).getPages();
    assert.ok(output.length > 0);
    assert.ok(pages.length >= 1);
    assert.ok(Math.abs(pages[0].getWidth() - 595.28) < 1);
    assert.ok(Math.abs(pages[0].getHeight() - 841.89) < 1);
  });
}

test("chromium captures a cover at three times screen size, without a pale line at the paper edge", async () => {
  const cover = async (photo: boolean) => {
    const policy = makeSamplePolicy();
    const box = { rotation: 0, opacity: 1, visible: true, locked: false };
    const noise = photo && await sharp({ create: { width: 900, height: 900, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toBuffer();
    policy.coverComposition = {
      schemaVersion: 1, authored: true, sourceTemplateId: "custom",
      background: { color: "#FFFFFF", fit: "cover", focalPoint: { x: 50, y: 50 } },
      elements: [
        // Ends exactly on the paper edge.
        { ...box, id: "page", type: "shape", shape: "rectangle", x: 0, y: 0, width: 210, height: 297, zIndex: 1, fill: "#204060", stroke: null, strokeWidth: 0, cornerRadius: 0 },
        ...(noise ? [{ ...box, id: "photo", type: "image" as const, assetId: `data:image/png;base64,${noise.toString("base64")}`, x: 10, y: 10, width: 180, height: 180, zIndex: 2, fit: "cover" as const, altText: "" }] : []),
      ],
    } as unknown as typeof policy.coverComposition;
    const pdf = await PDFDocument.load(await generatePdf(policy, undefined, "test", "chromium"));
    const images = pdf.getPages()[0].node.normalizedEntries().Resources.lookup(PDFName.of("XObject"), PDFDict);
    return images.keys().map((key) => images.lookup(key) as PDFRawStream).find(({ dict }) => dict.get(PDFName.of("Width"))?.toString() === "2381");
  };
  const flat = await cover(false);
  assert.equal(flat?.dict.get(PDFName.of("Height"))?.toString(), "3367");
  const pixels = inflateSync(flat!.contents);
  assert.deepEqual([...pixels.subarray(-3)], [0x20, 0x40, 0x60], "the last pixel is still the shape");
  const photo = await cover(true);
  assert.equal(photo?.dict.get(PDFName.of("Filter"))?.toString(), "/DCTDecode", "a photo cover would be several megabytes as PNG");
});

test("custom cover overlay is attached to the complete first page", async () => {
  const document = await PDFDocument.create();
  document.addPage([595.28, 841.89]);
  const cover = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 12, g: 34, b: 56, alpha: 1 } } }).png().toBuffer();
  const output = await applyCustomCoverPage(await document.save(), cover);
  const page = (await PDFDocument.load(output)).getPages()[0];
  const { Resources } = page.node.normalizedEntries();
  const xObjects = Resources.lookupMaybe(PDFName.of("XObject"), PDFDict);
  assert.ok(xObjects && xObjects.keys().length > 0, "the first page should contain the full-page cover image");
});

for (const engine of ENGINES) {
  test(`${engine}: every contents entry shows the page its section heading is on`, async () => {
    const policy = makeSamplePolicy();
    policy.showTableOfContents = true;
    policy.showAcknowledgement = true;
    const model = buildDocumentRenderModel(policy);
    const titles = [...model.tocEntries.map((entry) => entry.title), model.acknowledgement!.title];
    const pdf = await getDocument({ data: new Uint8Array(await generatePdf(policy, undefined, "test", engine)), verbosity: 0 }).promise;
    try {
      const pages: { str: string; x: number; y: number; h: number }[][] = [];
      for (let number = 1; number <= pdf.numPages; number++) {
        const content = await (await pdf.getPage(number)).getTextContent();
        pages.push((content.items as Array<{ str: string; height: number; transform: number[] }>).filter((item) => item.str?.trim()).map((item) => ({ str: item.str.trim(), x: item.transform[4], y: item.transform[5], h: item.height })));
      }
      const contents = pages[1];
      for (const title of titles) {
        const entry = contents.find((item) => title.startsWith(item.str) && item.str.length >= 4)!;
        const shown = contents.filter((item) => /^\d+$/.test(item.str) && item.x > entry.x && Math.abs(item.y - entry.y) < 4).sort((a, b) => a.x - b.x)[0];
        // Headings are the large text after the contents page.
        const heading = pages.findIndex((items, index) => index > 1 && items.some((item) => item.h >= 14.5 && item.str.length >= 4 && title.includes(item.str))) + 1;
        assert.ok(heading > 2, `${title}: heading not found`);
        assert.equal(Number(shown?.str), heading, `${title}: contents page number`);
      }
    } finally { await pdf.destroy(); }
  });
}

test("a PDF without link destinations yields no section pages, so the slots stay empty", async () => {
  const document = await PDFDocument.create();
  document.addPage([595.28, 841.89]);
  assert.equal((await readSectionPages(await document.save(), ["standard-scope"])).size, 0);
});

const png = (buffer: Buffer) => ({ content: buffer, mime: "image/png" });
const block = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();

test("the running logo is cropped to its artwork, whether the padding is transparent or a flat colour", async () => {
  const art = await block(500, 100, "#126845");
  for (const background of [{ r: 0, g: 0, b: 0, alpha: 0 }, { r: 255, g: 255, b: 255, alpha: 1 }]) {
    const padded = await sharp(art).extend({ top: 60, bottom: 60, left: 100, right: 100, background }).png().toBuffer();
    const logo = await prepareRunningLogo(png(padded));
    assert.deepEqual([logo.widthPx, logo.heightPx], [500, 100]);
    assert.equal(logo.scalable, false);
  }
});

test("the running logo keeps the original when there is nothing safe to crop", async () => {
  const blank = await block(200, 80, "#FFFFFF");
  const gradient = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient></defs><rect width="200" height="80" fill="url(#g)"/></svg>')).png().toBuffer();
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect x="40" y="10" width="40" height="20" fill="#39378E"/></svg>');
  for (const source of [png(blank), png(gradient), png(Buffer.from("not an image")), { content: svg, mime: "image/svg+xml" }]) {
    assert.equal((await prepareRunningLogo(source)).content, source.content);
  }
  assert.equal(decodeLogoDataUrl("/logo.png"), null);
});

test("a running logo is contained in its box, and only vector artwork is enlarged", () => {
  const box = { widthMm: 46, heightMm: 12 };
  const wide = fitRunningLogo({ widthPx: 1000, heightPx: 200, scalable: false }, box);
  assert.deepEqual([Math.round(wide.widthMm), Math.round(wide.heightMm * 10) / 10], [46, 9.2]);
  assert.ok(fitRunningLogo({ widthPx: 20, heightPx: 10, scalable: false }, box).widthMm < 6);
  assert.equal(Math.round(fitRunningLogo({ widthPx: 20, heightPx: 10, scalable: true }, box).heightMm), 12);
});
