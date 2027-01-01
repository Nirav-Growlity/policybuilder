import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { settledComposition } from "../../components/builder/cover-editor-state";
import { normalizeCoverComposition, withCompanyBrand } from "../cover-composition";
import { lostLogoShare, readLogoMark } from "../logo-mark";
import { makeSamplePolicy } from "../store";
import type { CoverComposition, CoverTextElement, LogoMark, Policy } from "../types";
import { AI_COVER_BRAND_GROUP_ID, AI_COVER_LOGO_PLATE_ID, applyAICoverLettering, coverTitleBox, localAICoverTextPicks } from "./cover";
import { calmTitleBox, CoverArtworkUnreadableError, coverReadability, coverTextGround, coverTextReadability, readableCoverColour, readCoverGround, settleCoverLettering, settleCoverLogo, titleColoursOnArtwork } from "./cover-contrast";

const policy = makeSamplePolicy();
const ART = { width: 420, height: 594 };
const picture = (markup: string, { width, height } = ART) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${markup}</svg>`)).png().toBuffer();
const fill = (colour: string) => `<rect width="100%" height="100%" fill="${colour}"/>`;
const text = { type: "text", rotation: 0, opacity: 1, visible: true, locked: false, fontFamily: "Arial", color: "#000000", bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2, letterSpacing: 0, zIndex: 5, content: { kind: "literal", text: "Readable words" } };
const cover = (elements: object[], background: object = {}): CoverComposition => normalizeCoverComposition({ schemaVersion: 1, authored: true, sourceTemplateId: "x", background: { color: "#FFFFFF", assetId: "a", fit: "cover", focalPoint: { x: 50, y: 50 }, ...background }, elements })!;
const under = async (art: Buffer, element: object, background: object = {}, others: object[] = []) => {
  const composition = cover([...others, { ...text, id: "t", x: 20, y: 40, width: 120, height: 20, fontSize: 24, ...element }], background);
  const { ground } = await readCoverGround(policy, composition.background, art);
  return coverTextGround(policy, composition, composition.elements.find((item) => item.id === "t") as CoverTextElement, ground)!;
};
const near = (hex: string, wanted: string, tolerance = 4) => assert.ok([1, 3, 5].every((at) => Math.abs(parseInt(hex.slice(at, at + 2), 16) - parseInt(wanted.slice(at, at + 2), 16)) <= tolerance), `${hex} is not ${wanted}`);

test("see-through artwork is measured on the cover's own colour, as it prints", async () => {
  const clear = await picture("");
  near((await under(clear, {}, { color: "#102030" })).colour, "#102030");
  near((await under(await picture('<rect width="100%" height="100%" fill="#fff" fill-opacity=".5"/>'), {}, { color: "#000000" })).colour, "#808080");
});

test("the measured place follows fit and focal point, the way the page shows the picture", async () => {
  // Twice as wide as the page: only half of it shows, and the focal point says which.
  const halves = await picture('<rect width="50%" height="100%" fill="#C00000"/><rect x="50%" width="50%" height="100%" fill="#0000C0"/>', { width: 840, height: 594 });
  near((await under(halves, {}, { focalPoint: { x: 0, y: 50 } })).colour, "#C00000");
  near((await under(halves, {}, { focalPoint: { x: 100, y: 50 } })).colour, "#0000C0");
  // Contained, the picture is a band in the middle, so the top of the page is the cover's colour.
  near((await under(halves, {}, { fit: "contain", color: "#00A000" })).colour, "#00A000");
  // The page shows 2% less than the picture: a mark on the picture's edge is off the page.
  const edge = await under(await picture(`${fill("#FFFFFF")}<rect width="3" height="100%" fill="#000"/>`), { x: 0, content: { kind: "literal", text: "|" }, width: 2 });
  near(edge.colour, "#FFFFFF");
  near((await under(await picture(fill("#FFFFFF")), {}, { overlay: { color: "#000000", opacity: 0.5, from: "full" } })).colour, "#808080");
});

test("what is measured is under the printed letters, not under the whole box", async () => {
  // Black everywhere except under the words, which stand at the right of a wide box.
  const art = await picture(`${fill("#000000")}<rect x="220" y="60" width="200" height="60" fill="#FFFFFF"/>`);
  const right = await under(art, { x: 20, width: 180, align: "right" });
  near(right.colour, "#FFFFFF");
  assert.ok(coverReadability(right, "#000000") >= 1);
  near((await under(art, { x: 20, width: 180, align: "left" })).colour, "#000000");
  // Turned a quarter round, the same words cover another part of the page.
  const strip = await picture(`${fill("#FFFFFF")}<rect x="150" width="40" height="100%" fill="#000000"/>`);
  near((await under(strip, { x: 25, y: 90, width: 120, height: 12, rotation: 90 })).colour, "#000000");
});

test("small text needs 4.5:1 and large letters 3:1", async () => {
  const white = await picture(fill("#FFFFFF"));
  const large = await under(white, { fontSize: 24 });
  const small = await under(white, { fontSize: 12 });
  assert.deepEqual([large.minimum, small.minimum], [3, 4.5]);
  // #8A8A8A on white is 3.45:1, #767676 is 4.54:1, #959595 is 2.98:1.
  assert.ok(coverReadability(large, "#8A8A8A") >= 1);
  assert.ok(coverReadability(small, "#8A8A8A") < 1);
  assert.ok(coverReadability(small, "#767676") >= 1);
  assert.ok(coverReadability(large, "#959595") < 1);
});

test("one bad spot decides, however good the average is", async () => {
  // Dark for a single letter's width in a white page.
  const spot = await under(await picture(`${fill("#FFFFFF")}<rect x="80" y="60" width="26" height="60" fill="#101010"/>`), { fontSize: 30 });
  near(spot.colour, "#FFFFFF");
  assert.ok(coverReadability(spot, "#000000") < 1);
  assert.ok(coverReadability(await under(await picture(fill("#FFFFFF")), { fontSize: 30 }), "#000000") > 5);
});

test("busy artwork needs more contrast than calm artwork that is just as dark", async () => {
  const stripes = Array.from({ length: 300 }, (_, index) => `<rect x="${index * 6}" width="3" height="100%" fill="#6A6A6A"/>`).join("");
  const busy = await under(await picture(fill("#050505") + stripes), { fontSize: 24 });
  const calm = await under(await picture(fill("#6A6A6A")), { fontSize: 24 });
  assert.ok(coverReadability(busy, "#FFFFFF") < coverReadability(calm, "#FFFFFF"));
});

test("a shape or highlight under the text is what the text is held against", async () => {
  const black = await picture(fill("#000000"));
  const panel = { id: "p", type: "shape", shape: "rectangle", fill: "#FFFFFF", stroke: null, strokeWidth: 0, cornerRadius: 0, x: 10, y: 30, width: 150, height: 50, rotation: 0, opacity: 1, visible: true, locked: false, zIndex: 5 };
  near((await under(black, {}, {}, [panel])).colour, "#FFFFFF");
  near((await under(black, {}, {}, [{ ...panel, opacity: 0.5 }])).colour, "#808080");
  near((await under(black, {}, {}, [{ ...panel, visible: false }])).colour, "#000000");
  near((await under(black, {}, {}, [{ ...panel, zIndex: 9 }])).colour, "#000000");
  near((await under(black, {}, {}, [{ ...panel, fill: null, gradient: { from: "#FF0000", to: "#FF0000", angle: 90 } }])).colour, "#FF0000");
  near((await under(black, { highlight: { color: "#FFD400", padding: 1, radius: 0 } })).colour, "#FFD400");
});

test("a colour stays when it reads, and moves to a shade of itself when it does not", async () => {
  const white = await under(await picture(fill("#FFFFFF")), { fontSize: 12 });
  assert.deepEqual(readableCoverColour("#0F766E", [white]).colour, "#0F766E");
  const { colour, score } = readableCoverColour("#7FD8CF", [white]);
  assert.ok(score >= 1);
  const [red, green] = [colour.slice(1, 3), colour.slice(3, 5)].map((value) => parseInt(value, 16));
  assert.ok(green > red + 20, `${colour} is still a teal`);
  const night = await under(await picture(fill("#0A1420")), { fontSize: 12 });
  assert.ok(readableCoverColour("#0F2233", [night]).score >= 1);
  // No single colour reads on both; the best of a bad lot comes back, marked as such.
  assert.ok(readableCoverColour("#808080", [white, night]).score < 1);
});

test("a colour that has to change gets comfortable, and dull ones make way for the cover's own", async () => {
  const contrast = (score: number, minimum: number) => score * minimum;
  const night = await under(await picture(fill("#0A1420")), { fontSize: 40 });
  const spread = (hex: string) => { const values = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)); return Math.max(...values) - Math.min(...values); };
  const blue = readableCoverColour("#1D3A73", [night], false, "#F6F3EA");
  assert.ok(contrast(blue.score, night.minimum) >= 6.9, `${blue.colour} is only ${contrast(blue.score, night.minimum).toFixed(1)}:1`);
  assert.ok(spread(blue.colour) >= 48 && parseInt(blue.colour.slice(5), 16) > parseInt(blue.colour.slice(1, 3), 16), `${blue.colour} is still a blue`);
  assert.equal(readableCoverColour("#0B2233", [night], false, "#F6F3EA").colour, "#F6F3EA", "near-black turns into the cover's light ink, not into grey");
});

const logoOf = async (markup: string) => `data:image/png;base64,${(await picture(markup, { width: 330, height: 88 })).toString("base64")}`;
const disc = '<circle cx="44" cy="44" r="36" fill="#0f766e"/><path d="M28 56 44 24l16 32z" fill="#fff"/>';
const bars = (colour: string) => `<path d="M100 26h30v36h-30zM142 26h30v36h-30zM184 26h30v36h-30zM226 26h30v36h-30z" fill="${colour}"/>`;
const withLogo = async (logo: string, artwork: string, place: object = {}) => {
  const base = normalizeCoverComposition({ ...cover([{ id: "logo", type: "logo", x: 20, y: 22, width: 110, height: 22, rotation: 0, opacity: 1, visible: true, locked: false, zIndex: 12, focalPoint: { x: 0, y: 50 }, ...place }]), generated: true })!;
  const branded = { ...policy, company: { ...policy.company, companyLogo: logo } };
  const { ground } = await readCoverGround(branded, base.background, await picture(artwork));
  const after = await settleCoverLogo(branded, base, ground);
  return { base, after, plate: after.elements.find((element) => element.id === AI_COVER_LOGO_PLATE_ID), logo: after.elements.find((element) => element.type === "logo")! };
};

test("a logo whose name disappears in the artwork gets a plate, however clear its symbol is", async () => {
  const { base, after, plate, logo } = await withLogo(await logoOf(disc + bars("#0f2f2b")), fill("#0A1C28"));
  assert.ok(plate?.type === "shape" && plate.fill === "#FFFFFF" && plate.cornerRadius > 0);
  assert.deepEqual([plate.groupId, logo.groupId], [AI_COVER_BRAND_GROUP_ID, AI_COVER_BRAND_GROUP_ID]);
  assert.ok(after.elements.indexOf(plate) < after.elements.indexOf(logo), "behind the logo");
  assert.deepEqual([logo.width, logo.height], [base.elements[0].width, base.elements[0].height]);
  assert.equal(plate.x, 20, "the plate keeps the margin and the logo moves in");
  // The disc starts 8 px into a picture that is drawn 4 px to the millimetre.
  assert.ok(Math.abs(logo.x + 2 - plate.x - 3) < 0.4, `${logo.x} in ${plate.x}`);
  assert.deepStrictEqual(normalizeCoverComposition(after), after);
  const light = await withLogo(await logoOf(bars("#FFFFFF")), fill("#F4F2EC"));
  assert.ok(light.plate?.type === "shape" && light.plate.fill === "#14181B", "a white logo gets a dark plate");
});

test("a plate stays on the page on every side", async () => {
  const dark = await logoOf(bars("#0f2f2b"));
  for (const [x, focal] of [[8, 0], [92, 100], [50, 50]]) {
    const { plate } = await withLogo(dark, fill("#0A1C28"), { x, y: 8, focalPoint: { x: focal, y: 50 } });
    assert.ok(plate && plate.x >= 7.9 && plate.y >= 7.9 && plate.x + plate.width <= 202.1, JSON.stringify(plate));
    if (focal === 100) assert.ok(Math.abs(plate.x + plate.width - 202) < 0.05);
  }
});

test("a logo that shows well enough stays as it is", async (context) => {
  context.mock.method(console, "warn", () => undefined);
  const logo = await logoOf(disc + bars("#0f2f2b"));
  // The white mark inside the disc is as white as the page, and is seen all the same.
  for (const [picked, artwork] of [[logo, "#FFFFFF"], [await logoOf(disc + bars("#FFFFFF")), "#0A1C28"], [await logoOf(fill("#FFFFFF") + bars("#0f2f2b")), "#FFFFFF"], ["data:image/png;base64,AAAA", "#000000"], ["/api/policycraft/cover-assets/x", "#000000"]]) {
    const { base, after } = await withLogo(picked, fill(artwork));
    assert.deepStrictEqual(after.elements, base.elements, artwork);
  }
});

/** The company with another logo, noted as the browser notes it on upload. */
const company = async (markup?: string): Promise<{ policy: Policy; mark?: LogoMark }> => {
  if (!markup) return { policy: { ...policy, company: { ...policy.company, companyLogo: "", logoPalette: undefined } } };
  const { data, info } = await sharp(await picture(markup, { width: 330, height: 88 })).resize({ width: 320 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const mark = readLogoMark({ width: info.width, height: info.height, data })!;
  const colours = { primary: "#123456", primaryDark: "#112233", soft: "#EEEEEE", accent: "#998877", onPrimary: "#FFFFFF" };
  return { mark, policy: { ...policy, company: { ...policy.company, companyLogo: await logoOf(markup), logoPalette: { ...colours, mark } } } };
};
const DARK_LOGO = disc + bars("#0f2f2b"), WHITE_LOGO = bars("#FFFFFF");
const plateOf = (composition: CoverComposition) => composition.elements.find((element) => element.id === AI_COVER_LOGO_PLATE_ID);
/** Dark where the brand stands, light under the detail lines. */
const TWO_TONES = `${fill("#F4F2EC")}<rect width="100%" height="25%" fill="#0A1C28"/>`;
const detail = { ...text, id: "cover-effective-date", groupId: "cover-details", x: 20, y: 150, width: 100, height: 8, fontSize: 12, zIndex: 40, color: "#17241D", content: { kind: "binding", binding: "effectiveDate" } };
const madeWith = async (markup: string | undefined, artwork: string) => {
  const brand = markup
    ? { id: "ai-cover-logo", type: "logo", x: 20, y: 22, width: 110, height: 22, rotation: 0, opacity: 1, visible: true, locked: false, zIndex: 12, focalPoint: { x: 0, y: 50 } }
    : { ...text, id: "ai-cover-companyName", x: 20, y: 22, width: 110, height: 22, fontSize: 13, bold: true, color: "#FFFFFF", zIndex: 12, content: { kind: "binding", binding: "companyName" } };
  const base = normalizeCoverComposition({ ...cover([brand, detail]), generated: true })!;
  const owner = (await company(markup)).policy;
  const { ground } = await readCoverGround(owner, base.background, await picture(artwork));
  return { ground, owner, made: await settleCoverLogo(owner, base, ground) };
};

test("another logo on a finished cover gets its own plate, or none", async () => {
  const { made, owner } = await madeWith(DARK_LOGO, fill("#0A1C28"));
  assert.ok(plateOf(made));
  assert.equal(withCompanyBrand(owner, made), made, "with its own logo the cover is as it was made");
  const white = withCompanyBrand((await company(WHITE_LOGO)).policy, made);
  assert.equal(plateOf(white), undefined, "a white logo reads on dark artwork, and would vanish on the old plate");
  const logo = white.elements.find((element) => element.type === "logo")!;
  assert.deepEqual([logo.x, logo.y, logo.width, logo.height], [20, 22, 110, 22], "back on the margin");
  // Another dark logo, half as wide: the plate follows its shape.
  const narrow = withCompanyBrand((await company('<path d="M10 20h40v48h-40zM70 20h40v48h-40z" fill="#0f2f2b"/>')).policy, made);
  const plate = plateOf(narrow)!;
  assert.ok(plate.type === "shape" && plate.fill === "#FFFFFF" && Math.abs(plate.width - 31) < 1 && plate.x === 20, JSON.stringify(plate));
  assert.deepStrictEqual(withCompanyBrand((await company('<path d="M10 20h40v48h-40zM70 20h40v48h-40z" fill="#0f2f2b"/>')).policy, narrow).elements, narrow.elements, "asking twice changes nothing");
  // A logo nobody has read, as on policies saved before: nothing changes.
  assert.equal(withCompanyBrand({ ...owner, company: { ...owner.company, logoPalette: undefined } }, made), made);
});

test("the company name that replaces a logo reads where it stands, not where the detail lines stand", async () => {
  for (const [logo, artwork] of [[WHITE_LOGO, TWO_TONES], [DARK_LOGO, TWO_TONES], [DARK_LOGO, `${fill("#0A1C28")}<rect width="100%" height="25%" fill="#F4F2EC"/>`]]) {
    const { made, ground } = await madeWith(logo, artwork);
    const bare = (await company()).policy;
    const printed = withCompanyBrand(bare, made);
    assert.equal(plateOf(printed), undefined);
    const name = printed.elements.find((element): element is CoverTextElement => element.type === "text" && element.content.kind === "binding" && element.content.binding === "companyName")!;
    assert.equal(name.x, 20);
    const score = coverTextReadability(bare, printed, coverTextGround(bare, printed, name, ground)!);
    assert.ok(score >= 1, `${name.color} reads ${score.toFixed(2)}`);
  }
});

test("a logo added later gets a plate where the artwork hides it", async () => {
  const { made } = await madeWith(undefined, fill("#0A1C28"));
  const dark = withCompanyBrand((await company(DARK_LOGO)).policy, made);
  assert.deepEqual(dark.elements.map((element) => element.type), ["shape", "logo", "text"]);
  const plate = plateOf(dark)!;
  assert.ok(plate.type === "shape" && plate.fill === "#FFFFFF" && plate.x === 20);
  assert.equal(plateOf(withCompanyBrand((await company(WHITE_LOGO)).policy, made)), undefined);
  assert.equal(plateOf(withCompanyBrand((await company(fill("#FFFFFF") + bars("#0f2f2b"))).policy, made)), undefined, "a logo with its own background needs none");
});

/** The share of the logo that cannot be told from its plate, or from the artwork without one. */
const hiddenShare = async (markup: string, composition: CoverComposition, artwork: string) => {
  const plate = plateOf(composition);
  const behind = plate?.type === "shape" ? plate.fill! : artwork;
  const { data, info } = await sharp(await picture(markup, { width: 330, height: 88 })).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return lostLogoShare({ width: info.width, height: info.height, data }, () => [1, 3, 5].map((at) => parseInt(behind.slice(at, at + 2), 16)) as [number, number, number]);
};

test("a logo in the artwork's own colour gets a plate it is seen on, made with the cover or put in later", async () => {
  for (const [name, logo, artwork] of [
    ["teal", bars("#1F8A8A"), "#28827F"], ["green", bars("#3F8F4F"), "#4A9A5A"], ["orange", bars("#D9762B"), "#E08A3C"], ["blue", bars("#2F7FC1"), "#3B8ACB"],
    ["teal with a white dot", `${bars("#1F8A8A")}<circle cx="290" cy="44" r="6" fill="#fff"/>`, "#28827F"],
    ["yellow", bars("#FFD400"), "#F5CC10"],
    ["white and black", `${bars("#FFFFFF")}<path d="M20 26h60v36h-60z" fill="#111111"/>`, "#14181B"],
  ]) {
    const fresh = await madeWith(logo, fill(artwork));
    assert.ok(plateOf(fresh.made), `${name}: a plate at once`);
    assert.ok(await hiddenShare(logo, fresh.made, artwork) < 0.04, `${name}: seen on its plate`);
    assert.equal(withCompanyBrand(fresh.owner, fresh.made), fresh.made);
    for (const before of [undefined, WHITE_LOGO, DARK_LOGO]) {
      const { made } = await madeWith(before, fill(artwork));
      const later = withCompanyBrand((await company(logo)).policy, made);
      assert.ok(plateOf(later), `${name}: a plate later`);
      assert.ok(await hiddenShare(logo, later, artwork) < 0.04, `${name}: seen on its later plate`);
    }
  }
});

test("a logo of one colour needs contrast, and one with a dark name is seen by the hue of its symbol", async () => {
  for (const [logo, artwork, plate] of [
    [bars("#FFD400"), "#F5CC10", "#14181B"], [bars("#FFD400"), "#F4F2EC", "#14181B"], [bars("#D9762B"), "#6F8F7C", "#FFFFFF"],
    [`<circle cx="44" cy="44" r="36" fill="#FFD400"/>${bars("#0f2f2b")}`, "#F4F2EC", undefined],
  ] as const) {
    for (const cover of [(await madeWith(logo, fill(artwork))).made, withCompanyBrand((await company(logo)).policy, (await madeWith(undefined, fill(artwork))).made)]) {
      const found = plateOf(cover);
      assert.equal(found?.type === "shape" ? found.fill : undefined, plate, artwork);
    }
  }
});

test("a coloured logo needs no plate on another colour, and a logo with its own background never does", async () => {
  for (const [logo, artwork] of [[bars("#1F8A8A"), "#F4F2EC"], [bars("#D9762B"), "#0A1C28"], [fill("#1F8A8A") + bars("#FFFFFF"), "#28827F"]]) {
    assert.equal(plateOf((await madeWith(logo, fill(artwork))).made), undefined);
    for (const before of [undefined, DARK_LOGO]) assert.equal(plateOf(withCompanyBrand((await company(logo)).policy, (await madeWith(before, fill(artwork))).made)), undefined);
  }
  // The same shape in another colour is another logo.
  const { made } = await madeWith(bars("#F0A03C"), fill("#28827F"));
  assert.equal(plateOf(made), undefined);
  assert.ok(plateOf(withCompanyBrand((await company(bars("#1F8A8A"))).policy, made)));
});

test("the same logo keeps its plate when the browser reads thin lines a little differently", async () => {
  const { made, owner } = await madeWith(DARK_LOGO, fill("#0A1C28"));
  const palette = owner.company.logoPalette!;
  for (const [server, browser] of [[0.045, 0.035], [0.035, 0.045]]) {
    const cover = { ...made, brand: { ...made.brand!, logo: { ...made.brand!.logo!, onBlack: server } } };
    const read = { ...owner, company: { ...owner.company, logoPalette: { ...palette, mark: { ...palette.mark!, onBlack: browser } } } };
    assert.equal(withCompanyBrand(read, cover), cover);
  }
});

test("notes without colours work as they did, and damaged colours are dropped", async () => {
  const { made } = await madeWith(DARK_LOGO, fill("#0A1C28"));
  const { ground, ...oldNote } = made.brand!;
  assert.ok(ground?.length && ground.length <= 8);
  const old = { ...made, brand: { ...oldNote, logo: { ...oldNote.logo!, colours: undefined } } };
  const white = await company(WHITE_LOGO), dark = await company(bars("#0f2f2b"));
  assert.equal(plateOf(withCompanyBrand(white.policy, old)), undefined);
  assert.ok(plateOf(withCompanyBrand(dark.policy, old)));
  const { colours, ...oldMark } = dark.mark!;
  assert.ok(colours?.length);
  assert.ok(plateOf(withCompanyBrand({ ...dark.policy, company: { ...dark.policy.company, logoPalette: { ...dark.policy.company.logoPalette!, mark: oldMark } } }, made)));
  const many = Array.from({ length: 500 }, () => ({ color: "#123456", share: 0.1 }));
  const cleaned = normalizeCoverComposition({ ...made, brand: { ...made.brand, ground: [null, { color: "red", share: 1 }, { color: "#abcdef", share: 2 }, { color: "#abcdef", share: 0.5, more: "x" }, ...many] } })!;
  assert.deepEqual(cleaned.brand!.ground!.slice(0, 2), [{ color: "#ABCDEF", share: 0.5 }, { color: "#123456", share: 0.1 }]);
  assert.ok(cleaned.brand!.ground!.length <= 8);
  assert.ok(JSON.stringify(made.brand).length < 1500, "small enough to keep on every cover");
});

test("the note about the artwork survives saving and goes with the first edit", async () => {
  const { made } = await madeWith(DARK_LOGO, fill("#0A1C28"));
  assert.ok(made.brand?.logo && made.brand.hidesDark && !made.brand.hidesLight);
  assert.deepStrictEqual(normalizeCoverComposition(JSON.parse(JSON.stringify(made))), made);
  assert.equal("brand" in settledComposition(made), false);
  assert.equal("brand" in normalizeCoverComposition({ ...made, authored: undefined })!, false);
  for (const brand of [null, "x", {}, { ...made.brand, name: { color: "red" } }, { ...made.brand, box: { x: "a" } }]) assert.equal("brand" in normalizeCoverComposition({ ...made, brand })!, false);
  const edited = settledComposition(made);
  assert.equal(withCompanyBrand((await company(WHITE_LOGO)).policy, edited), edited, "an edited cover prints as saved");
});

test("looking for lettering makes room for other work and stops when nobody waits", async () => {
  const noise = Array.from({ length: 900 }, (_, index) => `<rect x="${index * 37 % 420}" y="${index * 61 % 594}" width="22" height="13" fill="${["#10301f", "#8fbf6a", "#eef3d4", "#d9a441"][index % 4]}"/>`).join("");
  const base = cover([{ ...text, id: "t", role: "title", x: 30, y: 60, width: 140, height: 60, fontSize: 30, content: { kind: "binding", binding: "policyTitle" } }]);
  const { ground } = await readCoverGround(policy, base.background, await picture(fill("#6f8f7c") + noise));
  const box = coverTitleBox(policy, base)!, own = titleColoursOnArtwork(policy, ground, base, box);
  let builds = 0, turns = 0, looking = true;
  const search = (signal?: AbortSignal) => settleCoverLettering(policy, ground, localAICoverTextPicks(policy, "seed", [], own).map((pick) => ({ ...pick, source: "local" as const })), 3, box, own, (lettering) => { builds += 1; return applyAICoverLettering(policy, base, lettering); }, signal);
  const other = () => { if (looking) { turns += 1; setImmediate(other); } };
  setImmediate(other);
  assert.equal((await search()).length, 3);
  looking = false;
  assert.ok(turns >= 8, `other work got ${turns} turns`);
  const whole = builds;
  builds = 0;
  const stop = new AbortController();
  const running = search(stop.signal);
  setImmediate(() => stop.abort());
  await assert.rejects(running, { name: "AbortError" });
  assert.ok(builds < whole / 2, `${builds} of ${whole} after leaving`);
});

test("a title without a place goes to the quiet part of the artwork", async () => {
  // A chequerboard over the upper half of the page.
  const noise = Array.from({ length: 14 * 9 }, (_, index) => `<rect x="${(index % 14) * 30}" y="${Math.floor(index / 14) * 32}" width="30" height="32" fill="${(index % 14 + Math.floor(index / 14)) % 2 ? "#000" : "#fff"}"/>`).join("");
  const { ground } = await readCoverGround(policy, cover([]).background, await picture(fill("#888888") + noise));
  assert.ok(calmTitleBox(ground).y >= 145);
  const { ground: plain } = await readCoverGround(policy, cover([]).background, await picture(fill("#888888")));
  assert.deepEqual(calmTitleBox(plain), { x: 22, y: 66, width: 126, height: 64 });
});

test("a file that is no picture is told apart from other errors", async (context) => {
  context.mock.method(console, "error", () => undefined);
  await assert.rejects(readCoverGround(policy, cover([]).background, Buffer.from("nope")), CoverArtworkUnreadableError);
});
