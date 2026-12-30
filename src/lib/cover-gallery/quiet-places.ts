import type { CoverGround } from "../ai/cover-ground";
import { COVER_HEIGHT_MM, COVER_WIDTH_MM } from "../cover-composition";
import type { CoverArea } from "../cover-renderer";
import { luminance } from "../logo-mark";

/**
 * Where a picture is quiet. The page is cut into small cells once, and sums over
 * them answer for any place at once, so hundreds of places can be compared.
 */
export type QuietPlaces = {
  /** 0 for an even ground, about 1 where it is full of detail or half dark and half light. */
  unrest(area: CoverArea): number;
  /** How much of someone's skin may be there, 0 to 1. Wood and other warm things look the same. */
  people(area: CoverArea): number;
  /** The faces the area cuts into, however little: 1 for a large one, less for a small one, a hand or a face far away. */
  faces(area: CoverArea): number;
};

const CELL_MM = 3;
const COLUMNS = Math.ceil(COVER_WIDTH_MM / CELL_MM);
const ROWS = Math.ceil(COVER_HEIGHT_MM / CELL_MM);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const lightnessOf = (value: number) => value > 0.008856 ? 116 * Math.cbrt(value) - 16 : 903.3 * value;

/** Sums over every rectangle that starts at the top left, one row and column larger than the cells. */
function sums(values: Float64Array): (left: number, top: number, right: number, bottom: number) => number {
  const width = COLUMNS + 1;
  const table = new Float64Array(width * (ROWS + 1));
  for (let row = 0; row < ROWS; row += 1) {
    let line = 0;
    for (let column = 0; column < COLUMNS; column += 1) {
      line += values[row * COLUMNS + column];
      table[(row + 1) * width + column + 1] = table[row * width + column + 1] + line;
    }
  }
  return (left, top, right, bottom) => table[bottom * width + right] - table[top * width + right] - table[bottom * width + left] + table[top * width + left];
}

/** Patches of skin in the shape of a face, with some room for the hair: upright, full, and neither a speck nor half the page. */
function facesIn(skin: readonly boolean[]): (CoverArea & { weight: number })[] {
  const seen = new Set<number>();
  const faces: ReturnType<typeof facesIn> = [];
  for (let start = 0; start < skin.length; start += 1) {
    if (!skin[start] || seen.has(start)) continue;
    let left = COLUMNS, right = 0, top = ROWS, bottom = 0, size = 0;
    const open = [start];
    seen.add(start);
    while (open.length) {
      const cell = open.pop()!;
      const column = cell % COLUMNS, row = Math.floor(cell / COLUMNS);
      [left, right, top, bottom, size] = [Math.min(left, column), Math.max(right, column), Math.min(top, row), Math.max(bottom, row), size + 1];
      for (const next of [column ? cell - 1 : -1, column < COLUMNS - 1 ? cell + 1 : -1, cell - COLUMNS, cell + COLUMNS]) if (skin[next] && !seen.has(next)) {
        seen.add(next);
        open.push(next);
      }
    }
    const width = right - left + 1, height = bottom - top + 1;
    if (width < 3 || width > 20 || height < width || height > width * 2.6 || size < width * height * 0.5) continue;
    faces.push({ x: left * CELL_MM, y: top * CELL_MM - height * CELL_MM * 0.25, width: width * CELL_MM, height: height * CELL_MM * 1.25, weight: Math.min(1, size / 100) });
  }
  return faces;
}

const known = new WeakMap<CoverGround, QuietPlaces>();

export function quietPlaces(ground: CoverGround): QuietPlaces {
  const before = known.get(ground);
  if (before) return before;
  const { width, height, pixels } = ground;
  const count = new Float64Array(COLUMNS * ROWS), light = new Float64Array(COLUMNS * ROWS), square = new Float64Array(COLUMNS * ROWS), skin = new Float64Array(COLUMNS * ROWS);
  // Every second pixel is a point each half millimetre, finer than any detail that disturbs a letter.
  for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
    const offset = (y * width + x) * 3;
    const red = pixels[offset], green = pixels[offset + 1], blue = pixels[offset + 2];
    const value = lightnessOf(luminance([red, green, blue]));
    const cell = Math.floor(y / height * COVER_HEIGHT_MM / CELL_MM) * COLUMNS + Math.floor(x / width * COVER_WIDTH_MM / CELL_MM);
    count[cell] += 1;
    light[cell] += value;
    square[cell] += value * value;
    if (red > 80 && red - green > 20 && green - blue > 5 && red - blue < 120 && green > red * 0.5) skin[cell] += 1;
  }
  for (let cell = 0; cell < count.length; cell += 1) light[cell] /= count[cell] || 1;
  const detail = light.map((mean, cell) => {
    const column = cell % COLUMNS;
    const inside = Math.sqrt(Math.max(0, square[cell] / (count[cell] || 1) - mean * mean));
    const step = Math.max(column < COLUMNS - 1 ? Math.abs(mean - light[cell + 1]) : 0, cell + COLUMNS < light.length ? Math.abs(mean - light[cell + COLUMNS]) : 0);
    return clamp((Math.max(inside, step * 0.8) - 1.5) / 9, 0, 1);
  });
  const isSkin = Array.from(skin, (found, cell) => found > count[cell] * 0.6);
  const faces = facesIn(isSkin);
  const [skins, details, lights, squares] = [sums(Float64Array.from(isSkin, Number)), sums(detail), sums(light), sums(light.map((value) => value * value))];
  const cellsOf = (area: CoverArea): [number, number, number, number] => {
    const left = clamp(Math.floor(area.x / CELL_MM), 0, COLUMNS - 1), top = clamp(Math.floor(area.y / CELL_MM), 0, ROWS - 1);
    return [left, top, clamp(Math.ceil((area.x + area.width) / CELL_MM), left + 1, COLUMNS), clamp(Math.ceil((area.y + area.height) / CELL_MM), top + 1, ROWS)];
  };
  const places: QuietPlaces = {
    // A face on a cover is some 25 mm wide, about forty cells.
    people: (area) => Math.min(1, skins(...cellsOf(area)) / 40),
    faces: (area) => faces.reduce((sum, face) => area.x < face.x + face.width && face.x < area.x + area.width && area.y < face.y + face.height && face.y < area.y + area.height ? sum + face.weight : sum, 0),
    unrest(area) {
      const [left, top, right, bottom] = cellsOf(area);
      const cells = (right - left) * (bottom - top);
      const mean = lights(left, top, right, bottom) / cells;
      const spread = Math.sqrt(Math.max(0, squares(left, top, right, bottom) / cells - mean * mean));
      return Math.min(1, details(left, top, right, bottom) / cells + clamp((spread - 6) / 45, 0, 0.5));
    },
  };
  known.set(ground, places);
  return places;
}
