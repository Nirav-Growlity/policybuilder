import { COVER_HEIGHT_MM, COVER_WIDTH_MM, coverDetailElements, coverDetailLines, coverTextValue, normalizeCoverComposition } from "../cover-composition";
import { resolveCoverTextLayout } from "../cover-renderer";
import type { CoverComposition, CoverElement, CoverShapeElement, CoverTextContent, CoverTextElement, Policy } from "../types";

/** A page being composed. Layers stack in the order they are added. All measures are mm, sizes pt. */

type Align = CoverTextElement["align"];

export type TextStyle = {
  font: string;
  size: number;
  color: string;
  bold?: boolean;
  italic?: boolean;
  align?: Align;
  lineHeight?: number;
  letterSpacing?: number;
};

type ShapeOptions = { radius?: number; rotation?: number; opacity?: number; group?: string; stroke?: string; strokeWidth?: number };

type Box = { x: number; y: number; width: number; height: number };

const BLEED = 1;

const geometry = (box: Box) => ({ ...box, rotation: 0, opacity: 1, visible: true, locked: false });

const roundUp = (value: number) => Math.ceil(value * 100) / 100;

export class CoverSheet {
  private readonly elements: CoverElement[] = [];
  private image?: Pick<CoverComposition["background"], "assetId" | "focalPoint">;

  constructor(readonly policy: Policy, private readonly sourceTemplateId: string, private readonly ground: string) {}

  /** A photo across the whole page, under every layer. */
  photo(assetId: string, focalPoint: { x: number; y: number }) {
    this.image = { assetId, focalPoint: { ...focalPoint } };
  }

  private add(element: CoverElement) {
    this.elements.push({ ...element, zIndex: this.elements.length });
  }

  shape(name: string, shape: CoverShapeElement["shape"], box: Box, fill: string | null, options: ShapeOptions = {}) {
    this.add({
      ...geometry(box),
      id: `cover-shape-${this.elements.length + 1}`,
      name,
      ...(options.group ? { groupId: options.group } : {}),
      type: "shape",
      shape,
      aspectLocked: false,
      rotation: options.rotation ?? 0,
      opacity: options.opacity ?? 1,
      zIndex: 0,
      fill,
      stroke: options.stroke ?? null,
      strokeWidth: options.strokeWidth ?? 1,
      cornerRadius: options.radius ?? 0,
    });
  }

  /** A side that reaches the page edge runs a little past it, so no hairline of the ground shows there. */
  rect(name: string, x: number, y: number, width: number, height: number, fill: string | null, options?: ShapeOptions) {
    const left = x <= 0 ? x - BLEED : x;
    const top = y <= 0 ? y - BLEED : y;
    const right = x + width >= COVER_WIDTH_MM ? x + width + BLEED : x + width;
    const bottom = y + height >= COVER_HEIGHT_MM ? y + height + BLEED : y + height;
    this.shape(name, "rectangle", { x: left, y: top, width: right - left, height: bottom - top }, fill, options);
  }

  /** A circle from its centre, which must be on the page. */
  circle(name: string, cx: number, cy: number, radius: number, fill: string | null, options?: ShapeOptions) {
    this.shape(name, "ellipse", { x: cx - radius, y: cy - radius, width: radius * 2, height: radius * 2 }, fill, options);
  }

  private textElement(id: string, name: string, content: CoverTextContent, x: number, width: number, style: TextStyle): CoverTextElement {
    return {
      ...geometry({ x, y: 0, width, height: 10 }),
      id,
      name,
      type: "text",
      aspectLocked: false,
      zIndex: 0,
      content,
      fontFamily: style.font,
      fontSize: style.size,
      color: style.color,
      bold: style.bold ?? false,
      italic: style.italic ?? false,
      underline: false,
      align: style.align ?? "left",
      lineHeight: style.lineHeight ?? 1.25,
      letterSpacing: style.letterSpacing ?? 0,
    };
  }

  private measure(element: CoverTextElement, size = element.fontSize) {
    const value = coverTextValue(this.policy, element);
    const layout = resolveCoverTextLayout(value, { ...element, fontSize: size }, { authored: true, sourceTemplateId: this.sourceTemplateId });
    // A word cut in two shows up as more words in the lines than in the value.
    const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
    return { lines: layout.lines.length, height: roundUp(layout.contentHeightMm), whole: words(layout.lines.join(" ")) === words(value) };
  }

  /** The largest size, up to `style.size`, at which the text keeps its words whole within the limits. */
  private fit(element: CoverTextElement, maxLines: number, maxHeight = Infinity) {
    let size = element.fontSize;
    let result = this.measure(element, size);
    while (size > 8 && (!result.whole || result.lines > maxLines || result.height > maxHeight)) {
      size -= 1;
      result = this.measure(element, size);
    }
    return { size, ...result };
  }

  /**
   * The linked policy title, as large as the space allows. Give `top`, `bottom`
   * or `middle` to say which edge stays put. Returns the box it takes.
   */
  title(options: TextStyle & { x: number; width: number; top?: number; bottom?: number; middle?: number; maxLines?: number; maxHeight?: number }) {
    const element = this.textElement("cover-policy-title", "Policy title", { kind: "binding", binding: "policyTitle" }, options.x, options.width, options);
    // A long title may run to more lines before it gives up size.
    const extraLines = coverTextValue(this.policy, element).length > 40 ? 2 : 0;
    const { size, height } = this.fit(element, (options.maxLines ?? 3) + extraLines, options.maxHeight);
    const y = options.top ?? (options.bottom !== undefined ? options.bottom - height : (options.middle ?? 148) - height / 2);
    this.add({ ...element, fontSize: size, y: Math.round(y * 100) / 100, height });
    return { y, height, bottom: y + height, size };
  }

  /**
   * The company logo when there is one, else the company name, in the same
   * reserved box. The box holds a long name on up to `maxLines` lines.
   */
  owner(box: Box, style: TextStyle & { anchor?: "top" | "middle" | "bottom"; maxLines?: number }) {
    const align = style.align ?? "left";
    const anchor = style.anchor ?? "top";
    const focus = { left: 0, center: 50, right: 100, top: 0, middle: 50, bottom: 100 };
    if (this.policy.company.companyLogo) {
      this.add({
        ...geometry(box),
        id: "cover-logo",
        name: "Company logo",
        type: "logo",
        aspectLocked: true,
        zIndex: 0,
        fit: "contain",
        focalPoint: { x: focus[align], y: focus[anchor] },
        altText: "Company logo",
      });
      return;
    }
    const element = this.textElement("cover-company-name", "Company name", { kind: "binding", binding: "companyName" }, box.x, box.width, style);
    const { size } = this.fit(element, style.maxLines ?? 2, box.height);
    this.add({ ...this.balance({ ...element, fontSize: size }), y: box.y, height: box.height, ...(anchor === "top" ? {} : { verticalAlign: anchor }) });
  }

  /** Narrows text that wraps until its lines are even, so a name never ends in a lone "Ltd.". */
  private balance(element: CoverTextElement): CoverTextElement {
    const { lines } = this.measure(element);
    if (lines < 2) return element;
    let { width } = element;
    for (let next = width - 1; next >= element.width / 2; next -= 1) {
      const tried = this.measure({ ...element, width: next });
      if (!tried.whole || tried.lines > lines) break;
      width = next;
    }
    const slack = element.width - width;
    return { ...element, width, x: element.x + (element.align === "center" ? slack / 2 : element.align === "right" ? slack : 0) };
  }

  /**
   * Effective date and revision number, which every cover prints. Stacked by
   * default; with `columns` they sit side by side at those x positions, and a
   * single one with a value moves to the middle.
   */
  details(options: TextStyle & { x: number; y: number; width: number; columns?: [number, number] }) {
    const lineHeight = 1.4;
    const single = coverDetailLines(this.policy).length === 1;
    const lines = coverDetailElements(this.policy, { x: options.x, y: options.y, width: options.width, fontFamily: options.font, fontSize: options.size, color: options.color, align: options.align ?? "left", lineHeight, bold: options.bold });
    lines.forEach((line, index) => {
      this.add({
        ...line,
        name: line.id === "cover-revision" ? "Revision number" : "Effective date",
        // The empty one prints nothing; it waits below, so filling it in later cannot cover the other.
        ...(!options.columns ? {}
          : !single ? { x: options.columns[index], y: options.y }
          : { x: (options.columns[0] + options.columns[1]) / 2, y: line.y }),
      });
    });
  }

  /** Document number and next review date, left out when empty. */
  extras(options: TextStyle & { x: number; y: number; width: number; columns?: [number, number] }) {
    const entries = [
      { id: "cover-document-number", name: "Document number", content: { kind: "binding", binding: "documentNumber", prefix: "Document no.: " } },
      { id: "cover-next-review", name: "Next review", content: { kind: "binding", binding: "nextReview", prefix: "Next review: ", dateFormat: "short" } },
    ] as const;
    const filled = entries
      .map(({ id, name, content }) => this.textElement(id, name, { ...content }, options.x, options.width, { ...options, lineHeight: options.lineHeight ?? 1.4 }))
      .filter((element) => coverTextValue(this.policy, element));
    let y = options.y;
    filled.forEach((element, index) => {
      const { height } = this.measure(element);
      const { columns } = options;
      // Centred, a detail on its own sits between the two columns rather than in the first.
      const place = !columns ? { y } : { x: filled.length === 1 && options.align === "center" ? (columns[0] + columns[1]) / 2 : columns[index], y: options.y };
      this.add({ ...element, groupId: "cover-extras", height, ...place });
      y += height;
    });
  }

  composition(): CoverComposition {
    return normalizeCoverComposition({
      schemaVersion: 1,
      sourceTemplateId: this.sourceTemplateId,
      authored: true,
      background: { color: this.ground, fit: "cover", focalPoint: { x: 50, y: 50 }, ...this.image },
      elements: this.elements,
    })!;
  }
}
