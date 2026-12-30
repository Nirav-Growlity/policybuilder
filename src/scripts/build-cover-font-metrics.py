"""Write lib/cover-font-metrics.ts: how wide each cover font draws its characters.

Covers are broken into lines once, in code, and every output prints those
lines. The widths here are the widest any output draws: the browser and Typst
use the web font at the weight CSS picks, Word its own static face. A line that
fits by these numbers therefore fits everywhere.

Families with an opsz axis narrow as they grow in the browser and in Typst but
not in Word. They get extra rows for title sizes without Word's face, and the
Word export makes room for its wider letters (editableCoverTextBox).

Word draws the Office families (Arial, Calibri, Cambria, Georgia, Times New
Roman) with the real fonts, which differ from their web stand-ins in a few
characters, so run this on Windows, where they are installed.

An accented letter is only listed when it is wider than its base letter.

Run with fontTools installed:
    python scripts/build-cover-font-metrics.py
"""

import importlib.util
import json
import re
import unicodedata
from pathlib import Path

from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "lib" / "cover-font-metrics.ts"
WORD = ROOT / "public" / "fonts" / "word"

spec = importlib.util.spec_from_file_location("typst_fonts", ROOT / "scripts" / "build-typst-fonts.py")
typst_fonts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(typst_fonts)

# regular, bold, italic, bold italic
WINDOWS_FONTS = Path("C:/Windows/Fonts")
OFFICE = {
    "Arial": ("arial.ttf", "arialbd.ttf", "ariali.ttf", "arialbi.ttf"),
    "Calibri": ("calibri.ttf", "calibrib.ttf", "calibrii.ttf", "calibriz.ttf"),
    "Cambria": ("cambria.ttc", "cambriab.ttf", "cambriai.ttf", "cambriaz.ttf"),
    "Georgia": ("georgia.ttf", "georgiab.ttf", "georgiai.ttf", "georgiaz.ttf"),
    "Times New Roman": ("times.ttf", "timesbd.ttf", "timesi.ttf", "timesbi.ttf"),
}

ASCII = [chr(code) for code in range(32, 127)]
EXTRA = list("–—‘’“”•…·©®™€£§°×ßÆæØøŒœĐđŁłÞþÐðı" + "₹₺₽₩₫₱₦₪¥¢№‰†‡‹›‚„«»¿¡±²³¹½µªº−ĦħŦŧŊŋſẞ")
CHARS = ASCII + EXTRA
ACCENTED = [chr(code) for code in range(0xC0, 0x180) if len(unicodedata.normalize("NFD", chr(code))) > 1]
# Phrases that decide how much wider a family's italics can run than its upright faces.
ITALIC_SAMPLES = ["Quality & Safety Policy", "ENVIRONMENTAL POLICY", "ANTI-BRIBERY AND CORRUPTION", "Effective date: 15-01-2025", "Labour and Human Rights", "mill, will and hall", "“Ägypten” – São Paulo", "“quality” façades"]
# CSS px sizes from which a family with an opsz axis has its own, narrower row.
# Only sizes the Typst and Word faces are built at, so no output draws a wider one.
DISPLAY_PX = (32, 48, 60, 72, 96, 144)


def display_sizes(source: str) -> list[int]:
    face = typst_fonts.FONTS / DECLARED[source][0][2]
    return [size for size in DISPLAY_PX if size <= typst_fonts.opsz_axis(face)[1]]
DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz"


def read_list(name: str, path: Path, pattern: str) -> str:
    source = path.read_text(encoding="utf-8-sig")
    match = re.search(pattern, source, re.S)
    assert match, f"{name} not found in {path}"
    return match.group(1)


def widths(font: TTFont, location: dict[str, float]) -> dict[str, float]:
    cmap, glyphs, em = font.getBestCmap(), font.getGlyphSet(location=location), font["head"].unitsPerEm
    return {char: glyphs[cmap[ord(char)]].width / em for char in CHARS + ACCENTED if ord(char) in cmap}


def faces(family: str, bold: bool, italic: bool = False, display_px: int | None = None) -> list[tuple[TTFont, dict[str, float]]]:
    """Every face an output may draw this family and weight with, and where on its axes."""
    slot = ("bold-italic" if bold else "italic") if italic else ("bold" if bold else "regular")
    path = WORD / f"{typst_fonts.slug(family)}-{slot}.ttf"
    if bold and not italic and not path.exists():
        # Single-weight families are never set bold; their bold row is the regular one.
        path = WORD / f"{typst_fonts.slug(family)}-regular.ttf"
    found = [(TTFont(path, lazy=True), {})] if path.exists() and not display_px else []
    plan = typst_fonts.plan(DECLARED.get(family, []), "italic" if italic else "normal", (700 if bold else 400,))
    for source, drawn in plan.values():
        font = TTFont(source, lazy=True)
        if "fvar" not in font:
            found.append((font, {}))
            continue
        axis = typst_fonts.opsz_axis(source)
        found += [(font, {"wght": drawn, **({"opsz": size} if size else {})}) for size in (((display_px,) if display_px else (max(axis[0], 10), 14)) if axis else (None,))]
    return found


def office_face(family: str, bold: bool, italic: bool = False) -> list[tuple[TTFont, dict[str, float]]]:
    if family not in OFFICE:
        return []
    path = WINDOWS_FONTS / OFFICE[family][(2 if italic else 0) + (1 if bold else 0)]
    if not path.exists():
        raise SystemExit(f"{path} is missing: Word's own {family} has to be measured too.")
    return [(TTFont(path, lazy=True, fontNumber=0), {})]


def widest(fonts: list[tuple[TTFont, dict[str, float]]]) -> dict[str, float]:
    result: dict[str, float] = {}
    for font, location in fonts:
        for char, width in widths(font, location).items():
            result[char] = max(result.get(char, 0), width)
    return result


def encode(width: float | None) -> str:
    """Thousandths of an em as two base-36 digits; "00" is a character the font does not have."""
    if width is None:
        return "00"
    value = min(int(-(-width * 1000 // 1)), 1295)
    return DIGITS[value // 36] + DIGITS[value % 36]


DECLARED = typst_fonts.declared_faces()


def main() -> None:
    families = re.findall(r'"([^"]+)"', read_list("COVER_FONT_FAMILIES", ROOT / "lib" / "cover-composition.ts", r"COVER_FONT_FAMILIES[^=]*=\s*\[(.*?)\];"))
    alias_table = read_list("DOCUMENT_FONT_ALIASES", ROOT / "lib" / "document-fonts.ts", r"DOCUMENT_FONT_ALIASES[^=]*=\s*\{(.*?)\};")
    aliases = {quoted or plain: source for quoted, plain, source in re.findall(r'(?:"([^"]+)"|(\w+)):\s*"([^"]+)"', alias_table)}

    rows = []
    italic_ratio: dict[str, list[float]] = {}
    optical = [family for family in families if any(typst_fonts.opsz_axis(typst_fonts.FONTS / file) for _, _, file in DECLARED.get(family, [])[:1])]
    print("families with optical sizes: " + ", ".join(optical))
    for family, display_px in [(family, None) for family in families] + [(family, px) for family in optical for px in display_sizes(aliases.get(family, family))]:
        source = aliases.get(family, family)
        entry = []
        for bold in (False, True):
            table = widest(faces(source, bold, False, display_px) + office_face(family, bold))
            assert table, f"no font files for {family}"
            clipped = [char for char, width in table.items() if width > 1.295]
            if clipped:
                print(f"{family}: {ascii(clipped)} are wider than the table can say")
            wider = "".join(char + encode(table[char]) for char in ACCENTED
                            if char in table and table[char] > table.get(unicodedata.normalize("NFD", char)[0], 0) + 0.004)
            entry += ["".join(encode(table.get(char)) for char in CHARS), wider]
            slanted = [] if display_px else faces(source, bold, True) + office_face(family, bold, True)
            if slanted:
                other = widest(slanted)
                ratio = max(sum(other.get(c, table[c]) for c in sample) / sum(table[c] for c in sample) for sample in ITALIC_SAMPLES)
                if ratio > 1:
                    italic_ratio.setdefault(family, [1, 1])[bold] = -(-ratio * 1000 // 1) / 1000
        name = f"{family} {display_px}px" if display_px else family
        rows.append(f"  {json.dumps(name)}: {json.dumps(entry, ensure_ascii=False)},")

    OUT.write_text(
        "// Generated by scripts/build-cover-font-metrics.py. Do not hand-edit.\n\n"
        "/** The characters each width string lists, in order, two base-36 digits each: thousandths of an em. */\n"
        f"export const COVER_METRIC_CHARACTERS = {json.dumps(''.join(CHARS), ensure_ascii=False)};\n\n"
        "/** Per family: regular widths, regular accented letters wider than their base letter, then the same for bold. A row named \"<family> <n>px\" holds from that size up. */\n"
        "export const COVER_FONT_METRICS: Readonly<Record<string, readonly [string, string, string, string]>> = {\n"
        + "\n".join(rows) + "\n};\n\n"
        "/** CSS px sizes with a row of their own, for families whose letters narrow as they grow. */\n"
        f"export const COVER_DISPLAY_SIZES: Readonly<Record<string, readonly number[]>> = {json.dumps({family: display_sizes(aliases.get(family, family)) for family in optical})};\n\n"
        "/** How much wider the italics of a family can run than its upright faces: regular, bold. Families not listed run no wider. */\n"
        "export const COVER_ITALIC_WIDTH: Readonly<Record<string, readonly [number, number]>> = "
        + json.dumps(italic_ratio) + ";\n",
        encoding="utf-8", newline="\n",
    )
    print(f"{len(families)} families, {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    main()
