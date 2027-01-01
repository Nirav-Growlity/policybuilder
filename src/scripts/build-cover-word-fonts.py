"""Build the faces Word needs to set bold cover text as heavy as the PDF does.

The Word TTFs draw "bold" at 600, which suits the document's body. Cover text
is bold at 700 in the browser and in Typst, where the font offers that weight.
The 400 and 700 faces of those families are written here once more under the family name
"<family> Cover", so a cover can use them without changing the body.
lib/docx/cover-fonts.ts embeds them. The optical-size families need no copy:
their Typst faces already have family names of their own.

Run with fontTools installed, after scripts/build-typst-fonts.py:
    python scripts/build-cover-word-fonts.py
"""

import re
from pathlib import Path

from fontTools.ttLib import TTFont

FONTS = Path(__file__).resolve().parent.parent / "public" / "fonts"
OUT = FONTS / "typst" / "cover-word"
OUT.mkdir(exist_ok=True)

slugs = {re.sub(r"-(opsz-.*|\d+i?)$", "", path.stem) for path in FONTS.glob("typst/*.ttf")}
for slug in sorted(slugs):
    # Families with optical sizes are embedded from their Typst faces.
    if any(FONTS.glob(f"typst/{slug}-opsz-*.ttf")):
        continue
    # A face that also serves 800 is classed at 750.
    bold = next(path for path in (FONTS / "typst" / f"{slug}-{weight}.ttf" for weight in (700, 750)) if path.exists())
    for source, slot in ((FONTS / "word" / f"{slug}-regular.ttf", "regular"), (bold, "bold")):
        font = TTFont(source)
        name = font["name"]
        family = name.getDebugName(1)
        for record in name.names:
            if record.nameID in (1, 16):
                record.string = f"{family} Cover"
            elif record.nameID in (3, 4):
                record.string = f"{family} Cover {slot.capitalize()}"
            elif record.nameID == 6:
                record.string = f"{re.sub(r'\W', '', family)}Cover-{slot.capitalize()}"
        font.save(OUT / f"{slug}-{slot}.ttf")
        print(f"{family} Cover {slot}")
