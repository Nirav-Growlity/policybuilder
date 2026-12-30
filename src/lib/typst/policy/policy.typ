// Policy document template. Reads the model built by lib/typst/policy/model.ts
// from /model.json and lays it out to match the professional templates of the
// HTML preview (components/policy/policy-preview.tsx) as printed by Chromium
// (lib/pdf/print-document.tsx). Lengths in the model are millimetres.
//
// Text metrics follow CSS: every line box is exactly line-height x size, with
// the baseline placed from the font's ascent and descent (see `css-edges`).
// Chromium breaks lines greedily and only stretches spaces when justifying,
// so lines break "simple" and justification never shrinks.

#let m = json("/model.json")
#let t = m.theme
#let pal = t.colors
#let col(hex) = rgb(hex)
#let primary = col(pal.primary)
#let primary-dark = col(pal.primaryDark)
#let soft = col(pal.soft)
#let paper = col(pal.paper)
#let ink = col(pal.ink)
#let muted = col(pal.muted)
#let line-color = col(pal.line)
#let table-line = col(t.tableLine)
#let accent = col(pal.accent)
#let on-primary = col(pal.onPrimary)
#let mm(value) = value * 1mm
#let px = 0.75pt

#let typo = m.typography
#let body-font = typo.body
#let head-font = typo.heading
#let body-size = typo.paragraphSize * 1pt
#let heading-size = typo.headingSize * 1pt
#let subheading-size = typo.subheadingSize * 1pt
#let lh = typo.lineSpacing
#let align-map = (left: left, center: center, right: right, justify: left)
#let content-align = align-map.at(t.alignment)
#let justified = t.alignment == "justify"
#let label-align = align-map.at(t.tableLabelAlignment)

// CSS line box: half the leading above the ascent and half below the descent.
#let css-edges(family, line-height) = {
  let f = m.fonts.at(family, default: (ascent: 0.9, descent: 0.25))
  let half = (line-height - f.ascent - f.descent) / 2
  (top: (f.ascent + half) * 1em, bottom: -(f.descent + half) * 1em)
}
// Chromium draws variable fonts with opsz at the CSS px size (font-optical-sizing: auto).
// Families with an opsz axis come as "<family> Opsz <size>" instances, built per weight;
// upright text uses the nearest size built for its weight, anything else the base
// family at its default opsz.
#let weight-number = (thin: 100, extralight: 200, light: 300, regular: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900)
#let face(family, size, weight: "regular", style: "normal") = {
  let w = if type(weight) == str { weight-number.at(weight) } else { weight }
  let sizes = m.opticalSizes.at(family, default: (:)).at(str(w), default: none)
  if sizes == none or style != "normal" { return family }
  let target = size / px
  let nearest = sizes.sorted(key: s => calc.abs(s - target)).first()
  (family + " Opsz " + str(nearest), family)
}
#let css(family: body-font, size: body-size, line-height: lh, weight: "regular", fill: ink, tracking: 0pt, style: "normal", body) = {
  let edges = css-edges(family, line-height)
  set text(font: face(family, size, weight: weight, style: style), size: size, weight: weight, fill: fill, tracking: tracking, style: style, top-edge: edges.top, bottom-edge: edges.bottom)
  set par(leading: 0pt, spacing: 0pt)
  body
}

#set document(title: m.meta.title, author: m.meta.author)
// Words break only at the soft hyphens typesetProse put into justified prose,
// as in Chromium, which has no hyphenation dictionaries; Typst's own patterns
// would pick other points. No hanging punctuation: Chromium never lets a comma
// or hyphen into the margin.
#set text(font: face(body-font, body-size), size: body-size, fill: ink, lang: "en", region: "us", hyphenate: false, overhang: false,
  top-edge: css-edges(body-font, lh).top, bottom-edge: css-edges(body-font, lh).bottom)
#set par(justify: justified, linebreaks: "simple", leading: 0pt, spacing: 0pt,
  justification-limits: (spacing: (min: 100%, max: 1000%), tracking: (min: 0em, max: 0em)))
// A CSS block fills its container; Typst's would shrink to its content.
#set block(spacing: 0pt, width: 100%)

// ---------------------------------------------------------------- page furniture

#let page-fill = {
  let bg = m.page.background
  if bg.kind == "solid" { col(bg.color) }
  else {
    // Chromium's PDF draws the gradient corner to corner, not at the CSS 135deg.
    let angle = if bg.direction == "horizontal" { 0deg } else if bg.direction == "vertical" { 90deg } else { calc.atan2(m.page.widthMm, m.page.heightMm) }
    gradient.linear(col(bg.from), col(bg.to), angle: angle)
  }
}

#let border-on(page-number) = {
  let b = m.page.border
  b.enabled and (b.scope == "all" or (b.scope == "cover" and page-number == 1) or (b.scope == "all-except-cover" and page-number > 1))
}

#let cover-is-image = m.cover.kind == "composition"

// Chromium offsets header and footer templates from their CSS positions; these
// were measured from its PDFs (scripts/pdf-text-dump.ts).
#let header-drop = 5.3mm
#let footer-rule-y = 297mm - 5.2mm - mm(m.footer.heightMm) - mm(m.footer.shiftMm)

#let header-brand() = {
  let h = m.header
  let brand = h.brand
  let box-width = mm(brand.widthMm)
  let x = if h.position == "right" { 210mm - mm(h.insetMm) - box-width }
    else if h.position == "center" { 105mm - box-width / 2 }
    else { mm(h.insetMm) }
  if brand.kind == "logo" {
    // The image keeps its aspect ratio and sits against the edge its position names.
    let edge = if h.position == "right" { right } else if h.position == "center" { center } else { left }
    place(top + left, dx: x, dy: mm(h.logoTopMm) + header-drop,
      box(width: box-width, height: mm(brand.heightMm), align(edge + horizon, image(brand.image, width: mm(brand.fitWidthMm), height: mm(brand.fitHeightMm), fit: "contain"))))
  } else {
    // 8 px Arial, never hyphenated. Chromium centres the name block vertically (a flex
    // item); a two-line name, as in the sample company, has its first baseline 6.8 mm
    // below the logo top, and other line counts centre on the same middle.
    let name = css(family: "Arimo", size: 6pt, line-height: 1.15, fill: ink, { set text(hyphenate: false); brand.text })
    let line-box = 6pt * 1.15
    context {
      let natural = measure(name).width
      // Like a logo, the name sits against the edge its position names.
      let edge = if h.position == "right" { right } else if h.position == "center" { center } else { left }
      let wrapped = box(width: box-width, align(edge, if natural <= box-width { name } else { par(justify: false, name) }))
      let lift = (measure(wrapped).height - 2 * line-box) / 2
      place(top + left, dx: x, dy: mm(h.logoTopMm) + 6.82mm - 6pt * 0.97 - lift, wrapped)
    }
  }
}

// Chromium cannot load web fonts into its footer template, so today's footer
// prints in Arial; Arimo keeps that look. The baseline is 6.86 mm below the rule.
#let footer-bar() = {
  let inset = mm(m.footer.insetMm)
  let label(body) = text(weight: "bold", body)
  place(top + left, dx: inset, dy: footer-rule-y, line(length: 210mm - 2 * inset, stroke: (paint: line-color, thickness: px)))
  place(top + left, dx: inset, dy: footer-rule-y + 6.86mm - 7.5pt, block(width: 210mm - 2 * inset,
    text(font: "Arimo", size: 7.5pt, fill: ink, top-edge: 1em, bottom-edge: 0em, grid(
      columns: (1fr, 1.5fr, 1fr), column-gutter: 8mm,
      align(left, [#label[Document No.] #m.footer.documentNumber]),
      align(center, [#label[Next Review] #m.footer.reviewDate]),
      align(right, [#label[Page] #counter(page).display() / #counter(page).final().first()]),
    ))))
}

#let page-border() = {
  let b = m.page.border
  place(top + left, dx: mm(b.insetMm), dy: mm(b.insetMm),
    rect(width: 210mm - 2 * mm(b.insetMm), height: 297mm - 2 * mm(b.insetMm), stroke: (paint: col(b.color), thickness: b.widthPt * 1pt)))
}

#let page-background() = context {
  let n = here().page()
  if border-on(n) {
    page-border()
  }
  // The cover never carries the running header; an image cover has no footer either.
  if n > 1 { header-brand() }
  if not (n == 1 and cover-is-image) { footer-bar() }
}

#set page(
  width: 210mm, height: 297mm,
  margin: (top: mm(m.page.marginTopMm), x: mm(m.page.marginXMm), bottom: mm(m.page.marginBottomMm)),
  fill: page-fill,
  header: none, footer: none,
  background: page-background(),
)
#let outline-pass = m.at("outlinePass", default: false)
#set page(margin: 0pt, fill: none, background: none) if outline-pass

// ---------------------------------------------------------------- shared pieces

// CSS `text-wrap: balance`: the narrowest width that keeps the line count.
#let balanced(max-width, body) = context {
  let height = measure(block(width: max-width, body)).height
  let low = max-width * 0.3
  let high = max-width
  for _ in range(14) {
    let mid = (low + high) / 2
    if measure(block(width: mid, body)).height > height + 0.5pt { low = mid } else { high = mid }
  }
  block(width: high, body)
}

// ---------------------------------------------------------------- cover

#let standard-cover() = {
  let c = m.cover
  // The simplified cover fills the printable area with a 48 px inset.
  block(width: 100%, inset: 48 * px, {
    if c.feature != none {
      block(below: 10mm, image(c.feature.image, width: 100%, height: 52mm, fit: "cover"))
    }
    // The brand row is at least 34 px tall; a logo is at most 38% wide and 64 px tall.
    layout(size => context {
      let brand = if c.brand.kind == "logo" {
        let natural = measure(image(c.brand.image))
        image(c.brand.image, width: calc.min(size.width * 0.38, 64 * px * (natural.width / natural.height)))
      } else {
        css(size: 14 * px, weight: "bold", fill: primary, c.brand.text)
      }
      block(height: calc.max(34 * px, measure(brand, width: size.width).height), brand)
    })
    v(42 * px)
    let title = css(family: head-font, size: heading-size * 2.65, line-height: 1.04, weight: "bold", fill: primary, {
      set text(hyphenate: false)
      par(justify: false, c.title)
    })
    // `.policy-cover h1 { max-width: 100% }` comes after the simplified cover's 76%
    // in the stylesheet, so the title may use the full width; text-wrap: balance.
    layout(size => balanced(size.width, title))
    if c.details.len() > 0 {
      // `.policy-cover-details`: 14 px lines, 18 px under the title.
      v(18 * px)
      for detail in c.details { css(size: 14 * px, line-height: 1.5, fill: muted, par(justify: false, detail)) }
    }
  })
}

// The font of a cover text, then the one that has the characters it lacks.
#let cover-fonts(layer, fallback) = (face(layer.font, layer.size * 1pt, weight: if layer.bold { "bold" } else { "regular" }, style: if layer.italic { "italic" } else { "normal" }), fallback).flatten()

// Authored text with a gradient or an outline. The gradient runs down every
// line, and Typst fits it to the box around the text, so each line has a box of
// its own. The room above and below keeps the ends inside it on tight lines.
#let lettered-lines(layer, width, edge) = {
  let look = layer.lettering
  let fallback = layer.at("fallback", default: none)
  let seen(hex) = col(hex).transparentize(100% - layer.opacity * 100%)
  // The outline is never quite solid (254 of 255): then the PDF holds the letters as
  // shapes, with the text itself once and unseen for copying. As outlined text, pdf.js
  // (the builder's own preview, Firefox) draws nothing for hollow letters or a gradient.
  let ink(hex) = col(hex).transparentize(100% - calc.min(layer.opacity, 254 / 255) * 100%)
  let size = layer.size * 1pt
  let line = size * layer.lineHeight
  let total = line + 2 * size
  let paint = if look.hollow { rgb(0, 0, 0, 0) } else if look.gradient == none { seen(layer.color) } else {
    let (from, to, start, end) = look.gradient
    let stop(em) = (size + em * size) / total * 100%
    gradient.linear(angle: 90deg, space: rgb, relative: "parent", (seen(from), 0%), (seen(from), stop(start)), (seen(to), stop(end)), (seen(to), 100%))
  }
  // An underline is one colour, as in CSS.
  let rule = if look.gradient != none { seen(look.gradient.to) } else if look.hollow { seen(look.stroke.color) } else { seen(layer.color) }
  for (index, words) in layer.lines.enumerate() {
    place(top + left, dy: index * line - size, box(width: width, height: total, align(top + edge, pad(y: size,
      css(family: layer.font, size: size, line-height: layer.lineHeight, weight: if layer.bold { "bold" } else { "regular" }, fill: paint,
        tracking: layer.letterSpacing * 1pt, style: if layer.italic { "italic" } else { "normal" }, {
          set text(stroke: (paint: ink(look.stroke.color), thickness: look.stroke.widthPt * 1pt, join: "miter", miter-limit: 4)) if look.stroke != none
          set text(font: cover-fonts(layer, fallback)) if fallback != none
          par(justify: false, if layer.underline { underline(stroke: (paint: rule), words) } else { words })
        })))))
  }
}

// One cover text layer, placed against the page's top-left corner (`origin`
// is that corner relative to the current position).
#let cover-text(layer, origin, stroke: none) = {
  let lettering = layer.at("lettering", default: none)
  let under = layer.at("under", default: none)
  let fallback = layer.at("fallback", default: none)
  let drawn = css(family: layer.font, size: layer.size * 1pt, line-height: layer.lineHeight, weight: if layer.bold { "bold" } else { "regular" },
    fill: if stroke == none { col(layer.color).transparentize(100% - layer.opacity * 100%) } else { rgb(0, 0, 0, 0) },
    tracking: layer.letterSpacing * 1pt, style: if layer.italic { "italic" } else { "normal" }, {
      set text(stroke: stroke)
      set text(font: cover-fonts(layer, fallback)) if fallback != none
      show: it => if layer.underline { underline(it) } else { it }
      par(justify: false, layer.lines.join("
"))
    })
  let width = mm(layer.width)
  let height = mm(layer.height)
  let edge = align-map.at(layer.align)
  let content = if layer.clip { box(width: width, height: height, clip: true, align(edge, drawn)) } else {
    // Authored lines are final: with room to spare on the open side, one that
    // measures wider here than in the browser overhangs instead of wrapping again.
    let spare = width * 0.3
    // CSS letter spacing also follows the last letter; Typst's does not.
    let trailing = layer.letterSpacing * 1pt
    let shift = if edge == right { -spare - trailing } else if edge == center { -spare / 2 - trailing / 2 } else { 0pt }
    box(width: width, height: height, {
      // Both sizes, as for the outlines below.
      if under != none { place(top + left, dx: mm(under.area.x), dy: mm(under.area.y), image(under.image, width: mm(under.area.width), height: mm(under.area.height))) }
      place(top + left, dx: shift, dy: mm(layer.offset), if lettering == none { box(width: width + spare, align(edge, drawn)) } else { lettered-lines(layer, width + spare, edge) })
    })
  }
  // The outer box keeps the turning point in the layer's centre: `rotate` is a
  // block, and blocks fill the page width here.
  place(top + left, dx: mm(layer.x) + origin.x, dy: mm(layer.y) + origin.y,
    box(width: width, height: height, rotate(layer.rotation * 1deg, origin: center + horizon, reflow: false, content)))
}

// The AI cover's soft text shadow becomes a dark outline painted behind the
// glyphs (SVG `paint-order: stroke fill`), as in the Word export. Typst strokes
// on top of the fill, so the outlines are drawn on their own in a first pass
// (`outlinePass`), exported as SVG and placed under the text: they are shapes,
// not a second copy of the text, so copying the title gets it once. Authored
// text gets its shadow the same way, but with the preview's soft edge (`under`).
#let outline-stroke = (paint: rgb(0, 0, 0, 45%), thickness: 0.35mm)

#let composition-cover() = {
  let c = m.cover
  let origin = (x: -mm(m.page.marginXMm), y: -mm(m.page.marginTopMm))
  for run in c.runs {
    if run.image != none {
      place(top + left, dx: origin.x + mm(run.image.x), dy: origin.y + mm(run.image.y), image(run.image.path, width: mm(run.image.width), height: mm(run.image.height)))
    }
    if run.outline != none {
      // Both sizes: a placed SVG with only a width lands off by the margin.
      place(top + left, dx: origin.x, dy: origin.y, image(run.outline.image, width: run.outline.widthPt * 1pt, height: run.outline.heightPt * 1pt))
    }
    for layer in run.texts { cover-text(layer, origin) }
  }
  // The cover hides the border in the page background, and Chromium draws it on top.
  if border-on(1) { place(top + left, dx: origin.x, dy: origin.y, page-border()) }
}

// ---------------------------------------------------------------- contents

#let contents() = {
  let toc = m.toc
  // Titles keep the document alignment but are never hyphenated (they carry no soft hyphens in HTML).
  // The page the section's heading is on: the number the footer prints there.
  let page-of(e) = context counter(page).at(label("section-" + e.id)).first()
  let entry(e) = link(label("section-" + e.id), css(size: 10.5pt, fill: primary-dark, {
    set text(hyphenate: false)
    grid(columns: (auto, 1fr, auto), column-gutter: 5mm,
      text(fill: primary, number-type: "lining", number-width: "tabular", e.marker),
      // Titles are short labels: justifying one that wraps spreads its words across the column.
      align(content-align, par(justify: false, e.title)),
      align(right, text(number-type: "lining", number-width: "tabular", page-of(e))))
  }))
  let body = {
    let heading-block = css(family: head-font, size: 17pt, line-height: 1.14, weight: "semibold", fill: primary, [Contents])
    block(below: 7mm, if t.variant == "institutional" { align(center, heading-block) } else { heading-block })
    if t.layout.toc == "tile-index" {
      grid(columns: (1fr, 1fr), column-gutter: 3mm, row-gutter: 3mm,
        // A CSS border adds to the box; a Typst stroke does not, so the inset carries it.
        ..toc.entries.map(e => block(fill: soft, stroke: (paint: line-color, thickness: px), inset: 5mm + px, entry(e))))
    } else {
      for e in toc.entries { block(inset: (y: 3mm), entry(e)) }
    }
  }
  // The rail is the contents section's own 3 px left border, padding included.
  // A Typst stroke is centred on the edge and takes no space, a CSS border
  // fills its first 3 px: the block moves in by half and pads the other half.
  if t.layout.toc == "rail-index" {
    pad(left: 1.5 * px, block(stroke: (left: (paint: primary, thickness: 3 * px)), inset: (left: 10mm + 1.5 * px, y: 12mm), body))
  } else {
    block(inset: (y: 12mm), body)
  }
}

// ---------------------------------------------------------------- body
//
// Sizes below are the computed styles Chromium prints for the professional
// templates (scripts/policy-css-probe.ts), in CSS px where the stylesheet uses
// px. Margins follow CSS: they collapse between siblings (Typst block spacing
// takes the larger of two neighbours), but stay inside a padded box, where
// `kept` adds them back as strong spacing.

#let frame = t.layout.pageFrame
#let variant = t.variant
// Headings inherit the body's alignment (a wrapped heading justifies) but never hyphenate.
#let heading-par(body) = { set text(hyphenate: false); par(justify: justified, body) }
#let subhead(body, fill: primary) = css(family: head-font, size: subheading-size, line-height: 1.2, weight: "bold", fill: fill, heading-par(body))
#let kept(amount) = v(amount, weak: false)
// A box's bottom padding: Chromium moves it whole to the next page when it does
// not fit, where Typst would drop spacing at a page end. Margins before it stay
// weak, so they still vanish at a break as CSS margins do.
#let pad-end(amount) = block(height: amount, breakable: false)

// The first baseline of a CSS line box, for rows laid out with `align-items: baseline`.
#let first-baseline(family, size, line-height) = {
  let f = m.fonts.at(family, default: (ascent: 0.9, descent: 0.25))
  (f.ascent + (line-height - f.ascent - f.descent) / 2) * size
}
// A flex row aligned on baselines: each item is (body, family, size, line-height, width).
#let baseline-row(gap, items) = {
  let base = calc.max(..items.map(i => first-baseline(i.family, i.size, i.lh)))
  // Blocks fill their container by default here; an auto-width cell must shrink to its content.
  grid(columns: items.map(i => i.width), column-gutter: gap,
    ..items.map(i => {
      set block(width: if i.width == auto { auto } else { 100% })
      pad(top: base - first-baseline(i.family, i.size, i.lh), i.body)
    }))
}

// Chromium paints a `disc` list marker as a dot, not a glyph, sized and placed
// from the font's ascent in whole CSS px (ListMarker in Blink): with a = the
// rounded ascent and o = floor(2a/3), the dot is floor((o + 1) / 2) wide, its
// left edge o + 7 px before the text and its top a - floor(3(a - o) / 2) px
// above the first baseline. It isn't part of the text layer either.
#let disc-marker(family, size, line-height) = {
  let f = m.fonts.at(family, default: (ascent: 0.9, descent: 0.25))
  let a = calc.round(f.ascent * size / px)
  let o = calc.floor(a * 2 / 3)
  let d = calc.floor((o + 1) / 2)
  let rise = a - calc.floor(3 * (a - o) / 2)
  context place(top + right, dx: -(o + 7 - d) * px, dy: first-baseline(family, size, line-height) - rise * px,
    circle(width: d * px, fill: text.fill, stroke: none))
}

// An outside CSS list marker ends before the item text: a disc (see `disc-marker`),
// or a number with one space after it.
// `leading`: the list opens a table cell or grid item, where CSS keeps the first
// item's top margin inside instead of collapsing it away.
// `close-box`: the list ends a padded box. Chromium never leaves a box's bottom
// padding alone on a page, so the last item goes with it (see `pad-end`).
#let css-list(items, style, indent: 19 * px, item-gap: 5 * px, size: body-size, line-height: lh, trailing: none, leading: false, start: 0, close-box: false, first-above: none) = {
  if leading { kept(item-gap) }
  for (index, item) in items.enumerate() {
    let marker = if style == "bullet" { box(width: 100%, disc-marker(body-font, size, line-height)) }
      // A no-break space keeps "1. " together and copies as a space.
      else { align(right, str(start + index + 1) + ".\u{00A0}") }
    let last = index == items.len() - 1
    // The closing margin (`trailing`, or the box's own spacing after a `close-box`
    // list) replaces the last item's.
    let below = if (trailing != none or close-box) and last { 0pt } else { item-gap }
    let above = if index == 0 and first-above != none { first-above } else { item-gap }
    block(above: above, below: below, sticky: close-box and last, css(size: size, line-height: line-height, grid(columns: (indent, 1fr),
      marker,
      par(justify: justified, item))))
  }
  if trailing != none { kept(trailing) }
}

// The 1 px CSS border-bottom takes space; a Typst stroke is centred on the edge
// and takes none, so half a pixel goes on each side of it.
// Responsibilities laid out as a card grid (rail and modular frames): two up,
// or one up when dense, the cards styled the same either way.
#let two-up-cards(s) = s.content.type == "responsibilities" and s.content.treatment != "table" and (frame == "numbered-rail" or frame == "modular-grid")

// A heading stays with what follows, except a card grid or a table that ends a
// modular box: Chromium moves those with the box's bottom padding and leaves the
// heading behind (see `responsibilities`, `data-table`).
#let section-heading(s) = block(below: 5mm + 0.5 * px, sticky: not (two-up-cards(s) or (frame == "modular-grid" and s.content.type == "table")),
  stroke: (bottom: (paint: primary, thickness: px)), inset: (bottom: 2.5mm + 0.5 * px), {
    let marker-shown = frame != "numbered-rail" and frame != "editorial-margin"
    // CSS letter-spacing also follows the last letter, so the gap to the title includes it.
    let marker = css(size: heading-size, line-height: lh, weight: "extrabold", fill: primary, tracking: 0.12em, { s.marker; h(0.12em) })
    let title = css(family: head-font, size: heading-size, line-height: 1.14, weight: "semibold", fill: primary, tracking: -0.01em,
      heading-par(s.title))
    let items = (
      (body: title, family: head-font, size: heading-size, lh: 1.14, width: 1fr),
    )
    if marker-shown { items.insert(0, (body: marker, family: body-font, size: heading-size, lh: lh, width: auto)) }
    baseline-row(4mm, items)
    // Where a card grid follows, it measures its room from here (see `responsibilities`).
    if two-up-cards(s) { [#metadata(none)#label("cards-" + s.id)] }
  })

// ------------------------------------------------ tables

#let institutional = variant == "institutional"
// Collapsed CSS borders (1 px) take space where a Typst stroke takes none: each
// cell gives half a pixel to every border around it, and the table's outer
// borders take half a pixel inside its box (see `data-table`).
#let cell(body, alignment: content-align, padding: (x: 2mm, y: 2.5mm)) = table.cell(
  inset: (x: padding.x + 0.5 * px, y: padding.y + 0.5 * px), align(alignment, body))
#let cell-text(body, justify: justified) = css(size: 9.5pt, line-height: 1.35, par(justify: justify, body))
#let header-text(body) = css(family: if institutional or variant == "editorial" { head-font } else { body-font },
  size: 9.5pt, line-height: 1.35, weight: "semibold", fill: primary, { set text(hyphenate: false); par(justify: false, body) })
#let zebra = t.layout.dataLayout == "target-bands"

// `header-align`: one alignment for every header, or one per column.
// `closing`: the table ends a padded box, whose bottom padding can't be left alone
// on a page (Chromium carries the last row with it), so the table sticks to it.
#let data-table(tbl, columns: none, cells: none, header-padding: (x: 2mm, y: 2.5mm), header-align: none, closing: false) = block(above: 17 * px, inset: 0.5 * px, sticky: closing, {
  let count = tbl.headers.len()
  let head-align = if header-align != none { header-align } else if institutional { center } else { content-align }
  let head-aligns = if type(head-align) == array { head-align } else { (head-align,) * count }
  // `tr { break-inside: avoid }`: a row that does not fit moves to the next page.
  set table.cell(breakable: false)
  table(
    columns: if columns != none { columns } else { (1fr,) * count },
    stroke: (paint: table-line, thickness: px),
    inset: 0pt,
    fill: (x, y) => if y == 0 { soft } else if zebra and calc.even(y) { soft } else { none },
    table.header(..tbl.headers.enumerate().map(((i, h)) => cell(header-text(h), alignment: head-aligns.at(i) + horizon, padding: header-padding))),
    ..if cells != none { cells } else {
      tbl.rows.map(row => row.enumerate().map(((i, c)) => {
        let last = i == row.len() - 1
        let alignment = if institutional { center } else if last { content-align } else { label-align }
        cell(cell-text(c, justify: justified and last and not institutional), alignment: alignment + top)
      })).flatten()
    },
  )
})

// ------------------------------------------------ content

// The print CSS sets `orphans: 3; widows: 3`, and Chromium keeps both where it
// can: a paragraph splits only with three lines at the foot of the page and
// three at the top of the next, except that a five-line one may split 3 + 2.
// Four lines or fewer move whole.
//
// - The three at the foot: an empty unbreakable block three lines tall goes
//   first and the paragraph is pulled up over it. Where it doesn't fit, both
//   start on the next page (with a sticky heading).
// - The three at the top: the paragraph is set as its first n - 3 lines,
//   breakable, and its last three (two of five), unbreakable. Typst breaks lines
//   greedily, so the first part is the longest run of words (or syllables, at a
//   soft hyphen) that fills them; its last line keeps the justification it had.
//
// `tail`: the bottom padding of the box the paragraph ends (rail body, modular
// box). Chromium never leaves it alone on a page, so it joins the last lines,
// after the paragraph's own 12 px margin.
#let shy = "\u{ad}"
// The 12 px margin sits on a block outside `layout`, where it isn't dropped.
#let para(body, tail: none) = block(below: if tail != none { 0pt } else { 12 * px }, layout(size => {
  let line = lh * body-size
  let shape(t) = par(justify: justified, t)
  let count(t) = calc.round(measure(block(width: size.width, shape(t))).height / line)
  let lines = count(body)
  let closing = tail != none
  let end = if closing { 12 * px + tail } else { 0pt }
  let probe = { block(height: 3 * line, breakable: false); v(-3 * line) }
  {
    if lines <= 4 or type(body) != str {
      block(breakable: lines > 4 and not closing, { shape(body); if closing { v(end) } })
    } else {
      // Five lines split 3 + 2, more keep three for the next page.
      let last = if lines == 5 { 2 } else { 3 }
      let tokens = ()
      for (wi, word) in body.split(" ").enumerate() {
        for (si, syllable) in word.split(shy).enumerate() {
          tokens.push((text: syllable, glue: if si > 0 { shy } else if wi > 0 { " " } else { "" }))
        }
      }
      let join(from, to) = tokens.slice(from, to).enumerate().map(((i, t)) => if i == 0 and from > 0 and t.glue == " " { t.text } else { t.glue + t.text }).join("")
      // The first k tokens, with the hyphen a break inside a word would show.
      let prefix(k) = join(0, k) + if k < tokens.len() and tokens.at(k).glue == shy { "-" } else { "" }
      let low = 0
      let high = tokens.len()
      while low < high {
        let mid = calc.ceil((low + high) / 2)
        if count(prefix(mid)) <= lines - last { low = mid } else { high = mid - 1 }
      }
      probe
      // A single line left of the first part is no widow: the rest follows it.
      {
        set text(costs: (widow: 0%))
        par(justify: justified, { prefix(low); if justified { linebreak(justify: true) } })
      }
      block(breakable: false, { shape(join(low, tokens.len())); if closing { v(end) } })
    }
  }
}))

#let target-list(targets, style, size: body-size, line-height: lh, leading: false, start: 0, close-box: false) = css-list(targets, style, indent: 5mm, item-gap: 1.5mm, size: size, line-height: line-height, trailing: 1.5mm, leading: leading, start: start, close-box: close-box)

#let focus-list(c, recipe) = {
  let marker-style = if recipe == "atlas-modules" { (size: 22 * px, weight: "medium", family: body-font) }
    else if recipe == "journal-entries" { (size: 20 * px, weight: "regular", family: head-font) }
    else { (size: body-size, weight: "bold", family: body-font) }
  for item in c.items {
    block(inset: (y: 2.5mm), {
      let row = grid(columns: (auto, 1fr), column-gutter: 4mm, align: horizon,
        box(width: 8mm, align(center, css(family: marker-style.family, size: marker-style.size, weight: marker-style.weight, fill: primary, item.marker))),
        pad(x: 13 * px, y: 10 * px, par(justify: justified, item.text)))
      if recipe == "atlas-modules" {
        // min-height: 82px, content centred.
        context {
          let height = measure(row, width: 166mm).height
          block(height: calc.max(height, 82 * px - 5mm), align(horizon, row))
        }
      } else { row }
    })
  }
}

// `tail`: the bottom padding of the box the groups close (modular box, rail body).
// Chromium never leaves a box's bottom padding alone on a page, so it joins the
// last group's own, and the last item goes with both.
#let qualitative-groups(c, recipe, tail: none) = {
  let marker = if recipe == "journal-entries" { (family: head-font, weight: "regular", fill: accent) }
    else if recipe == "atlas-modules" { (family: body-font, weight: "medium", fill: primary) }
    else { (family: body-font, weight: "bold", fill: primary) }
  for (i, g) in c.groups.enumerate() {
    let closing = tail != none and i == c.groups.len() - 1
    // Padding, not inset: a broken Typst block repeats its inset on every page.
    block(below: if closing { 0pt } else { 6mm }, {
      kept(3mm)
      block(below: 2mm, sticky: true, baseline-row(4mm, (
        (body: css(family: marker.family, size: subheading-size, line-height: lh, weight: marker.weight, fill: marker.fill, g.marker), family: marker.family, size: subheading-size, lh: lh, width: auto),
        (body: subhead(g.area), family: head-font, size: subheading-size, lh: 1.2, width: 1fr),
      )))
      // In the group's own flow, so the last item can stick to the padding after it;
      // the list's 9 px top margin collapses with the header's 2 mm.
      css-list(g.items, c.itemMarker, close-box: true, first-above: 9 * px)
      v(5 * px)
      if closing {
        // The group's 6 mm margin may fall at the page end (CSS truncates it there);
        // its padding and the box's padding go with the last item.
        block(height: 3mm, breakable: false, sticky: true)
        v(6mm, weak: true)
        pad-end(tail)
      } else { pad-end(3mm) }
    })
  }
}

#let quantitative(c) = {
  if c.treatment == "table" {
    // Label cells never justify (tableLabelAlignment), so they skip `subhead`'s justified paragraph.
    let marker-cell(body, alignment) = cell(css(family: head-font, size: subheading-size, line-height: 1.2, weight: "bold", fill: primary,
      { set text(hyphenate: false); par(justify: false, body) }), alignment: alignment + top, padding: (x: 1.5mm, y: 2mm))
    data-table((headers: (c.indexHeader, "Focus Area", "Targets"), rows: ()),
      // `[data-target-table] th:first-child { text-align: center }`
      columns: (15.76%, 32.84%, 1fr), header-padding: (x: 1.5mm, y: 2mm), header-align: if institutional { center } else { (center, content-align, content-align) },
      cells: c.groups.map(g => (
        marker-cell(g.marker, center),
        marker-cell(g.area, label-align),
        cell(target-list(g.targets, c.itemMarker, size: 9.5pt, line-height: 1.35, leading: true), alignment: top, padding: (x: 1.5mm, y: 2mm)),
      )).flatten())
  } else if c.treatment == "bands" {
    // Grid gaps sit between items only, never after the last one.
    for (i, g) in c.groups.enumerate() {
      block(above: if i > 0 { 8 * px } else { 0pt }, grid(columns: (52 * px, 1fr), fill: soft,
        grid.cell(align(center + horizon, subhead(g.marker))),
        // Vertical padding as spacing, not inset: Chromium slices a band at a page break,
        // where a cell inset would pad both fragments.
        // Its 1 px side borders take space in CSS, a Typst stroke takes none.
        grid.cell(stroke: (x: (paint: line-color, thickness: px)), inset: (x: 15 * px + px),
          {
            // CSS can't break between a box's top padding and its first child, and a
            // heading stays with what follows, so a band opens with its first target.
            block(breakable: false, { kept(13 * px); subhead(g.area); css-list(g.targets.slice(0, 1), c.itemMarker, indent: 5mm, item-gap: 1.5mm) })
            if g.targets.len() > 1 { target-list(g.targets.slice(1), c.itemMarker, start: 1, close-box: true) } else { kept(1.5mm) }
            pad-end(13 * px)
          })))
    }
  } else if c.treatment == "journal" {
    for g in c.groups {
      block({ kept(14 * px); grid(columns: (150 * px, 1fr), subhead(g.area), target-list(g.targets, c.itemMarker, leading: true)); kept(14 * px) })
    }
  } else {
    for (i, g) in c.groups.enumerate() {
      block(above: if i > 0 { 9 * px } else { 0pt }, { kept(10 * px); grid(columns: (42 * px, 1fr), subhead(g.marker), { subhead(g.area); target-list(g.targets, c.itemMarker) }) })
    }
  }
}

#let sdg-goals(c) = {
  if c.display == "tiles" {
    let tile(g) = if c.mosaic {
      box(width: 100 * px, fill: soft, {
        image(g.icon, width: 100 * px, height: 100 * px)
        block(inset: 7 * px, css(size: 8 * px, weight: "bold", { set text(hyphenate: false); par(justify: false, g.label) }))
      })
    } else { box(width: 100 * px, image(g.icon, width: 100 * px, height: 100 * px)) }
    // flex-wrap with a 10px gap, tiles aligned to the top of each row (inline
    // boxes would align their bottoms, so a two-line label pushed its row-mates down).
    layout(size => {
      let per-row = calc.max(1, calc.floor((size.width + 10 * px) / (110 * px)))
      grid(columns: (100 * px,) * per-row, column-gutter: 10 * px, row-gutter: 10 * px, align: top,
        ..c.goals.filter(g => g.icon != none).map(tile))
    })
  } else {
    for (i, g) in c.goals.enumerate() {
      // A 1 px CSS border sits inside the box and takes space; a Typst stroke is
      // centred on the edge and takes none. Inset by half a pixel, the stroke covers
      // the border's pixel, and each inset adds the other half.
      block(above: if i > 0 { 7 * px } else { 0pt }, pad(0.5 * px, grid(columns: (80.5 * px, 1fr), stroke: (paint: col(g.color), thickness: px), inset: 0pt,
        grid.cell(fill: col(g.color), inset: (x: 8.5 * px, y: 8.5 * px), css(size: 9 * px, weight: "bold", fill: white, "SDG " + str(g.number))),
        grid.cell(inset: (left: 11 * px, right: 11.5 * px, y: 8.5 * px), par(justify: justified, g.label)))))
    }
  }
}

#let responsibilities(c, density, id: "") = {
  if c.treatment == "table" {
    data-table((headers: ("Role / Department", "Responsibility"), rows: c.entries.map(e => (e.role, e.duty))))
    return
  }
  let card(e) = {
    let marker = if frame == "editorial-margin" { css(family: head-font, size: 20 * px, line-height: 1.5, fill: accent, e.marker) }
      else { css(weight: "bold", fill: primary, e.marker) }
    // The role (an h3) stays with its duty, as `break-after: avoid` keeps it.
    grid(columns: (if frame == "editorial-margin" { 56 * px } else { 42 * px }, 1fr), marker,
      { block(sticky: true, subhead(e.role)); v(5 * px); par(justify: justified, e.duty) })
  }
  let carded = frame == "numbered-rail" or frame == "modular-grid"
  if carded {
    // A card's text never splits, but a card that does not fit leaves its top
    // padding on the page and continues flush at the top of the next one, as
    // Chromium fragments the grid row. min-height: 115px on soft cards.
    let soft-card = frame == "modular-grid"
    let pad = if soft-card { 15 * px } else { 12 * px + px }
    let per-row = if density == "dense" { 1 } else { 2 }
    // Soft cards in the first row take their top padding from before the grid
    // (same fill as the box), so it stays behind when the row moves on.
    let lead = soft-card
    let cards = grid(columns: (1fr,) * per-row, gutter: 9 * px, ..c.entries.enumerate().map(((i, e)) => grid.cell(
      fill: if soft-card { soft } else { none },
      stroke: if soft-card { none } else { (paint: line-color, thickness: px) },
      inset: (x: pad),
      {
        if not (lead and i < per-row) { kept(pad) }
        layout(size => {
          let body = card(e)
          let height = measure(body, width: size.width).height
          block(breakable: false, height: if soft-card { calc.max(height, 115 * px - 2 * pad) } else { height }, body)
        })
        kept(pad)
      })))
    // Chromium breaks a card grid between rows where a row doesn't fit. But when
    // every row fits and only the modular box's bottom padding after them doesn't,
    // it moves the whole grid to the next page and leaves the heading behind
    // (measured: 12 pt short moved whole, 75 pt short split between rows).
    // The room is measured from a marker in the heading, which stays put either
    // way (a position that moved with the grid would never settle).
    let anchor = label("cards-" + id)
    if not soft-card { cards } else {
      layout(size => context {
        // The marker ends the heading's content: its bottom inset and the gap follow.
        let room = m.page.heightMm * 1mm - mm(m.page.marginBottomMm) - locate(anchor).position().y - (2.5mm + 0.5 * px) - (5mm + 0.5 * px)
        let height = measure(cards, width: size.width).height + pad
        // The last row counts as fitting when only its cards' bottom padding runs
        // past the page end (1 pt allowed for Chromium's pixel snapping).
        let rows-fit = height - pad - 1pt <= room
        let tail = 5mm + px
        if rows-fit and height + tail > room {
          // Unbreakable together with the box's bottom padding, which the frame
          // adds after it: reserved here, then given back so the box keeps its size.
          block(breakable: false, { kept(pad); cards; v(tail) })
          v(-tail)
        } else { kept(pad); cards }
      })
    }
  } else {
    for (i, e) in c.entries.enumerate() { block(above: if i > 0 { 9 * px } else { 0pt }, { kept(10 * px); card(e) }) }
  }
}

#let custom-blocks(c, tail: none) = {
  for (bi, b) in c.blocks.enumerate() {
    let last-block = bi == c.blocks.len() - 1
    if b.type == "p" { for (i, p) in b.paragraphs.enumerate() { para(p, tail: if last-block and i == b.paragraphs.len() - 1 { tail } else { none }) } }
    else if b.type == "table" { data-table(b.table) }
    else { block(above: 12 * px, below: 12 * px, css-list(b.items, if b.type == "ul" { "bullet" } else { "number" }, indent: 20 * px)) }
  }
}

// Whether a boxed section's last content carries the box's bottom padding: its
// qualitative groups (see `qualitative-groups`; journal entries are left out,
// Chromium lets them run into the page end) or a closing paragraph (see `para`).
#let closes-box(s) = {
  let c = s.content
  if c.type == "qualitative" { s.recipe != "journal-entries" }
  else if c.type == "narrative" { c.sites == none and c.paragraphs.len() > 0 }
  else if c.type == "custom" { c.blocks.len() > 0 and c.blocks.last().type == "p" and c.blocks.last().paragraphs.len() > 0 }
  else { false }
}

#let section-body(s, tail: none) = {
  let c = s.content
  if c.type == "narrative" {
    for (i, p) in c.paragraphs.enumerate() { para(p, tail: if c.sites == none and i == c.paragraphs.len() - 1 { tail } else { none }) }
    if c.sites != none { data-table(c.sites, closing: frame == "modular-grid") }
  } else if c.type == "focus" { focus-list(c, s.recipe) }
  else if c.type == "qualitative" { qualitative-groups(c, s.recipe, tail: tail) }
  else if c.type == "quantitative" { quantitative(c) }
  else if c.type == "sdg" { sdg-goals(c) }
  else if c.type == "responsibilities" { responsibilities(c, s.density, id: s.id) }
  else if c.type == "table" { data-table(c.table, closing: frame == "modular-grid") }
  else if c.type == "custom" { custom-blocks(c, tail: tail) }
}

// Code mode, not markup: whitespace between the heading and the body would
// become a paragraph and break the heading's `sticky` keep-with-next.
// ------------------------------------------------ section frames

// The bottom margin of a section's last child, for wrappers that would drop
// it (the rail body's padding, the editorial grid cell). Grid gaps are not margins.
#let last-margin(s) = {
  let c = s.content
  if c.type == "narrative" { if c.sites != none { 0pt } else { 12 * px } }
  else if c.type == "qualitative" { 6mm }
  else if c.type == "custom" and c.blocks.len() > 0 { if c.blocks.last().type == "table" { 0pt } else { 12 * px } }
  else { 0pt }
}

#let section-content(s, tail: none) = {
  [#section-heading(s)#label("section-" + s.id)]
  section-body(s, tail: tail)
}

// A section is 9 mm from the next; unframed and editorial sections also keep
// 45 px x density between them, the larger margin winning as in CSS.
#let section-gap = if frame == "numbered-rail" or frame == "modular-grid" { 9mm } else { calc.max(9mm, 45 * px * t.densityFactor) }

#let render-section(s, first, last) = {
  // Before the acknowledgement's forced page break, a padding that does not fit
  // is dropped, as Chromium does, instead of opening a blank page. At the end of
  // the document it stays (weak spacing would vanish there), clipped at the page end.
  let end-pad(amount) = if last and m.acknowledgement != none { v(amount, weak: true) } else if last { v(amount) } else { pad-end(amount) }
  let above = if first { 0pt } else { section-gap }
  if frame == "modular-grid" {
    // A soft box, 5 mm padding inside a 1 px border (a CSS border adds to the box).
    block(above: above, below: 9mm, fill: soft, stroke: (paint: line-color, thickness: px), inset: (x: 5mm + px), {
      kept(5mm + px)
      // The last child's own bottom spacing precedes the padding, as its CSS margin does.
      // Qualitative groups carry the bottom padding themselves (see `qualitative-groups`).
      if closes-box(s) { section-content(s, tail: 5mm + px) }
      else { section-content(s); end-pad(5mm + px) }
    })
  } else if frame == "numbered-rail" {
    // The rail is the primary-filled 18 mm aside. Its number used to print in the
    // primary colour on the primary rail; it now prints in the on-primary colour.
    block(above: above, below: 9mm, grid(columns: (18mm, 1fr), column-gutter: 7mm,
      grid.cell(fill: primary, { kept(28 * px); pad(x: 22 * px, css(size: 24 * px, line-height: 1.3, weight: "medium", fill: on-primary, s.marker)) }),
      layout(size => {
        let body = if closes-box(s) {
          kept(30 * px); pad(left: 38 * px, right: 50 * px, section-content(s, tail: 36 * px))
        } else { kept(30 * px); pad(left: 38 * px, right: 50 * px, section-content(s)); v(last-margin(s)); end-pad(36 * px) }
        // The rail is at least 190 px tall.
        let height = measure(body, width: size.width).height
        body
        if height < 190 * px { kept(190 * px - height) }
      })))
  } else if frame == "editorial-margin" {
    block(above: above, below: 9mm, grid(columns: (18mm, 1fr), column-gutter: 7mm,
      { kept(4 * px); css(family: head-font, size: 24 * px, line-height: 1, fill: accent, s.marker) },
      // A grid item: its last child's margin stays inside it.
      { section-content(s); kept(last-margin(s)) }))
  } else {
    block(above: above, below: 9mm, section-content(s))
  }
}

#let acknowledgement() = {
  let a = m.acknowledgement
  pagebreak(weak: true)
  block(width: 100%, inset: (top: 27pt), [
    #block(below: 7pt, css(family: head-font, size: 18pt, line-height: 1.14, weight: "semibold", fill: primary, a.title)) #label("section-acknowledgement")
    #block(below: 14.1pt, css(line-height: lh * 1.22, par(justify: justified, a.statement)))
    // Each field: a 7 pt label, 5 pt gap, an underlined value line (11 pt, or the
    // 44 px signature mark) and its 8.5 pt bottom margin (13 pt under the signature).
    #grid(columns: (1fr, 1fr), row-gutter: 3.7pt, ..a.fields.map(f => block(inset: (x: 7pt), {
      let signature = f.label == "Signature"
      let rule = (bottom: (paint: muted, thickness: 0.75pt))
      kept(6pt)
      block(below: 5pt, css(size: 7pt, weight: "extrabold", fill: muted, tracking: 1.75pt, upper(f.label)))
      if signature and a.signature != none {
        block(height: 44 * px, stroke: rule, align(left + bottom, context {
          // max-width 180 px, max-height 44 px, kept at the bottom left.
          let natural = measure(image(a.signature))
          if natural.width / natural.height > 180 / 44 { image(a.signature, width: 180 * px) } else { image(a.signature, height: 44 * px) }
        }))
      } else if f.value != none {
        block(height: 11pt, stroke: rule, css(line-height: 1, f.value))
      } else {
        block(height: 11pt, stroke: rule)
      }
      kept(if signature { 13pt } else { 8.5pt } + 6pt)
    })))
  ])
}

// ---------------------------------------------------------------- document

#if outline-pass {
  for layer in m.cover.runs.first().texts { cover-text(layer, (x: 0pt, y: 0pt), stroke: if layer.clip { outline-stroke } else { none }) }
} else {
  if m.cover.kind == "composition" { composition-cover() } else { standard-cover() }
  pagebreak()
  if m.toc != none {
    contents()
    pagebreak()
  }
  if m.sectionFeature != none {
    block(width: 100%, height: 250 * px, clip: true, stroke: (y: (paint: line-color, thickness: px)), image(m.sectionFeature.image, width: 100%, height: 250 * px, fit: "cover"))
  }
  for (i, s) in m.sections.enumerate() { render-section(s, i == 0, i == m.sections.len() - 1) }
  if m.acknowledgement != none { acknowledgement() }
  // Read back by render.ts: the physical page of each contents target, for the Word contents page.
  let targets = m.sections.map(s => s.id) + if m.acknowledgement != none { ("acknowledgement",) } else { () }
  context [#metadata(targets.map(id => (id, counter(page).at(label("section-" + id)).first()))) <policy-anchor-pages>]
}
