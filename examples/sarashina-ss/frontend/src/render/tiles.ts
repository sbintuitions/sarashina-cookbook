// Tile + object art (adapted from sarashina-village). Each sprite name is looked
// up in an optional image tileset (public/assets/tiles/tileset.png + .json,
// objects.png + .json) and falls back to a procedural "dotty" drawing, so the
// viewer works with no assets.

export const TILE = 32;

type Canvas = HTMLCanvasElement;
const make = (w = TILE, h = TILE): Canvas => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Style {
  base: string;
  dots: string[];
  density: number; // dots per tile
  size?: number;
}

const STYLES: Record<string, Style> = {
  grass: { base: "#7fbf5a", dots: ["#6fb04c", "#92cf6a", "#5f9f40"], density: 14 },
  road: { base: "#c9b48a", dots: ["#b9a276", "#d8c79f", "#a8926a"], density: 12 },
  floor: { base: "#d9ad72", dots: ["#c99c62", "#e5bd84"], density: 6 },
  tatami: { base: "#c8cf86", dots: ["#b4bc72", "#d6dc9a"], density: 10 },
  door: { base: "#9a6a3c", dots: ["#85582f", "#ad7b4a"], density: 8 },
  sand: { base: "#e4d29a", dots: ["#d3c086", "#efe0ae", "#c5b178"], density: 16 },
  stone: { base: "#b9bbbd", dots: ["#a6a8ab", "#cdcfd1"], density: 10 },
  crop: { base: "#8b6a45", dots: ["#765736", "#9d7b52"], density: 8 },
  water: { base: "#5aa5d8", dots: ["#4a95c8", "#7dbbe6"], density: 10 },
  wall: { base: "#6d5a4a", dots: ["#5d4b3c", "#7f6b59"], density: 10 },
  fence: { base: "#7fbf5a", dots: ["#6fb04c"], density: 6 },
  tree: { base: "#7fbf5a", dots: ["#6fb04c", "#92cf6a"], density: 10 },
};

function dotted(style: Style, seed: number, c: Canvas = make()): Canvas {
  const g = c.getContext("2d")!;
  g.fillStyle = style.base;
  g.fillRect(0, 0, TILE, TILE);
  const r = rng(seed);
  const s = style.size ?? 2;
  for (let i = 0; i < style.density; i++) {
    g.fillStyle = style.dots[Math.floor(r() * style.dots.length)];
    g.fillRect(Math.floor((r() * TILE) / s) * s, Math.floor((r() * TILE) / s) * s, s, s);
  }
  return c;
}

/** Wooden bar counter (indoor `fence` tiles), drawn over the floor. */
function drawCounter(horizontal: boolean): Canvas {
  const c = make();
  const g = c.getContext("2d")!;
  const box = (x: number, y: number, w: number, h: number, col: string) => {
    g.fillStyle = col;
    if (horizontal) g.fillRect(x, y, w, h);
    else g.fillRect(y, x, h, w);
  };
  box(0, 6, TILE, 22, "#00000033"); // shadow
  box(0, 4, TILE, 16, "#9c6434"); // top board
  box(0, 4, TILE, 3, "#c58a50"); // highlight
  box(0, 11, TILE, 1, "#8a5428");
  box(0, 20, TILE, 7, "#6a4020"); // front panel
  box(0, 27, TILE, 1, "#3e2410");
  for (let x = 3; x < TILE; x += 10) box(x, 21, 1, 6, "#57341a");
  return c;
}

function drawSprite(name: string, seed: number): Canvas {
  if (name === "counter_h" || name === "counter_v") return drawCounter(name === "counter_h");
  const style = STYLES[name] ?? STYLES.grass;
  const c = dotted(style, seed);
  const g = c.getContext("2d")!;
  switch (name) {
    case "floor": // plank lines
      g.fillStyle = "#b98c52";
      for (let y = 0; y < TILE; y += 8) g.fillRect(0, y, TILE, 1);
      break;
    case "tatami":
      g.fillStyle = "#8c9658";
      g.fillRect(0, 0, TILE, 2);
      g.fillRect(0, 0, 2, TILE);
      break;
    case "door":
      g.fillStyle = "#5e3c1c";
      g.fillRect(2, 2, TILE - 4, TILE - 4);
      g.fillStyle = "#9a6a3c";
      g.fillRect(4, 4, TILE - 8, TILE - 8);
      g.fillStyle = "#f0d060";
      g.fillRect(TILE - 10, TILE / 2 - 1, 3, 3);
      break;
    case "wall": // brick-ish
      g.fillStyle = "#4a3a2e";
      for (let y = 0; y < TILE; y += 8) {
        g.fillRect(0, y, TILE, 1);
        for (let x = (y / 8) % 2 ? 0 : 8; x < TILE; x += 16) g.fillRect(x, y, 1, 8);
      }
      break;
    case "wall_front":
      g.fillStyle = "#e8dcc4"; // plaster face
      g.fillRect(0, 0, TILE, TILE);
      g.fillStyle = "#cdbfa3";
      for (let x = 0; x < TILE; x += 8) g.fillRect(x, 0, 1, TILE);
      g.fillStyle = "#4a3a2e";
      g.fillRect(0, TILE - 4, TILE, 4);
      break;
    case "stone":
      g.fillStyle = "#8f9194";
      g.fillRect(0, 15, TILE, 2);
      g.fillRect(15, 0, 2, TILE);
      break;
    case "crop": // furrows with sprouts
      g.fillStyle = "#5e8f3a";
      for (let y = 6; y < TILE; y += 12) for (let x = 4; x < TILE; x += 8) g.fillRect(x, y, 4, 4);
      break;
    case "water":
      g.fillStyle = "#a6d6f2";
      g.fillRect(4, 8, 8, 2);
      g.fillRect(18, 22, 8, 2);
      break;
    case "tree": {
      g.fillStyle = "#00000033";
      g.fillRect(6, 24, 20, 5);
      g.fillStyle = "#6b4a2b";
      g.fillRect(13, 18, 6, 10);
      const blob = (x: number, y: number, w: number, h: number, col: string) => {
        g.fillStyle = col;
        g.fillRect(x, y, w, h);
      };
      blob(5, 6, 22, 14, "#2f7a3a");
      blob(8, 2, 16, 18, "#2f7a3a");
      blob(9, 5, 8, 6, "#4aa04f");
      blob(18, 9, 6, 6, "#3d8c45");
      break;
    }
    case "fence":
      g.fillStyle = "#8b6a45";
      g.fillRect(0, 12, TILE, 3);
      g.fillRect(0, 20, TILE, 3);
      g.fillRect(4, 8, 4, 18);
      g.fillRect(24, 8, 4, 18);
      break;
  }
  return c;
}

// ---- object icons (procedural fallbacks, 32x32, transparent) ----
type R = [number, number, number, number, string];
const ICONS: Record<string, R[]> = {
  coffee: [[10, 12, 12, 12, "#fff"], [10, 12, 12, 3, "#5a3a22"], [22, 15, 4, 6, "#fff"], [12, 25, 8, 2, "#0003"], [14, 6, 2, 4, "#fff9"], [18, 4, 2, 5, "#fff9"]],
  desk: [[3, 10, 26, 6, "#a8743c"], [3, 16, 26, 2, "#6e4a24"], [4, 18, 3, 9, "#6e4a24"], [25, 18, 3, 9, "#6e4a24"], [9, 5, 10, 5, "#3a4a5a"], [10, 6, 8, 3, "#8fd0f0"]],
  table: [[4, 10, 24, 12, "#b9824a"], [4, 22, 24, 2, "#7a5129"], [6, 24, 3, 5, "#7a5129"], [23, 24, 3, 5, "#7a5129"], [12, 12, 8, 3, "#e8e0c8"]],
  chair: [[9, 6, 14, 8, "#9a6030"], [9, 14, 14, 8, "#c58a50"], [10, 22, 3, 6, "#6e4a24"], [19, 22, 3, 6, "#6e4a24"]],
  sofa: [[3, 8, 26, 8, "#b04a4a"], [5, 14, 22, 8, "#c85a5a"], [2, 12, 5, 12, "#9a3c3c"], [25, 12, 5, 12, "#9a3c3c"], [5, 24, 3, 3, "#4a3020"], [24, 24, 3, 3, "#4a3020"]],
  whiteboard: [[3, 5, 26, 18, "#8a8a8a"], [5, 7, 22, 14, "#f6f6f2"], [8, 10, 10, 2, "#3a7ad0"], [8, 14, 14, 2, "#d04a4a"], [14, 24, 4, 4, "#6a6a6a"]],
  microwave: [[4, 9, 24, 16, "#d8d8d8"], [6, 11, 15, 12, "#2a3a44"], [23, 12, 3, 3, "#4aa04a"], [23, 17, 3, 3, "#d04a4a"], [4, 25, 24, 2, "#0003"]],
  shelf: [[4, 3, 24, 26, "#8a5a2c"], [6, 5, 20, 7, "#5a3a1c"], [6, 15, 20, 7, "#5a3a1c"], [8, 7, 4, 5, "#d05a5a"], [14, 8, 4, 4, "#5a8ad0"], [20, 7, 4, 5, "#e0c050"], [8, 17, 6, 5, "#6ab06a"], [17, 18, 6, 4, "#d08a5a"]],
  plant: [[11, 20, 10, 9, "#b06a3a"], [10, 19, 12, 3, "#c98050"], [8, 8, 6, 12, "#3f9a4a"], [14, 4, 6, 16, "#4aae55"], [19, 9, 6, 11, "#3f9a4a"]],
  phone: [[6, 17, 20, 9, "#2a2a2a"], [10, 12, 12, 5, "#3a3a3a"], [12, 19, 8, 5, "#7a7a7a"], [4, 14, 5, 4, "#2a2a2a"], [23, 14, 5, 4, "#2a2a2a"]],
  crate: [[4, 8, 24, 20, "#b98a50"], [4, 8, 24, 3, "#8a6030"], [4, 25, 24, 3, "#8a6030"], [4, 8, 3, 20, "#8a6030"], [25, 8, 3, 20, "#8a6030"], [8, 14, 16, 3, "#8a6030"]],
  // a plain cabinet: fits most unnamed indoor things (fridge, locker, ...)
  generic: [[6, 3, 20, 25, "#c9c4b8"], [6, 3, 20, 2, "#e8e4da"], [7, 14, 18, 1, "#8e887c"], [21, 7, 2, 5, "#6a655c"], [21, 17, 2, 5, "#6a655c"], [6, 28, 20, 2, "#0003"]],
};

function drawIcon(name: string): Canvas {
  const c = make();
  const g = c.getContext("2d")!;
  for (const [x, y, w, h, col] of ICONS[name] ?? ICONS.generic) {
    g.fillStyle = col;
    g.fillRect(x, y, w, h);
  }
  return c;
}

// ---- optional image tileset ----
interface TilesetSpec {
  tileSize: number;
  columns: number;
  tiles: string[];
}

async function loadSheet(base: string, name: string): Promise<Map<string, Canvas[]>> {
  const out = new Map<string, Canvas[]>();
  try {
    const spec = (await (await fetch(`${base}${name}.json`)).json()) as TilesetSpec;
    const img = new Image();
    img.src = `${base}${name}.png`;
    await img.decode();
    spec.tiles.forEach((tile, i) => {
      if (!tile) return;
      const c = make();
      const g = c.getContext("2d")!;
      g.imageSmoothingEnabled = false;
      const sx = (i % spec.columns) * spec.tileSize;
      const sy = Math.floor(i / spec.columns) * spec.tileSize;
      g.drawImage(img, sx, sy, spec.tileSize, spec.tileSize, 0, 0, TILE, TILE);
      const key = tile.replace(/_\d+$/, "");
      out.set(key, [...(out.get(key) ?? []), c]);
    });
  } catch {
    /* no custom sheet: procedural fallback */
  }
  return out;
}

export interface Art {
  tile(sprite: string, x: number, y: number): Canvas;
  icon(name: string): Canvas;
}

export async function loadArt(): Promise<Art> {
  const base = `${import.meta.env.BASE_URL}assets/tiles/`;
  const [tiles, icons] = await Promise.all([loadSheet(base, "tileset"), loadSheet(base, "objects")]);
  const cache = new Map<string, Canvas>();
  return {
    tile(sprite, x, y) {
      const custom = tiles.get(sprite);
      if (custom?.length) return custom[(x * 7 + y * 13) % custom.length];
      const variant = (x * 31 + y * 17) % 4;
      const key = `${sprite}:${variant}`;
      let c = cache.get(key);
      if (!c) {
        c = drawSprite(sprite, variant * 977 + sprite.length * 131);
        cache.set(key, c);
      }
      return c;
    },
    icon(name) {
      // The sheet's "generic" is a torii gate: too specific, use the cabinet.
      const custom = name === "generic" ? undefined : icons.get(name);
      if (custom?.length) return custom[0];
      const key = `icon:${name}`;
      let c = cache.get(key);
      if (!c) {
        c = drawIcon(name);
        cache.set(key, c);
      }
      return c;
    },
  };
}

/** Legend sprite names from LLM-made worlds may be unknown: map them sensibly. */
export function spriteFor(sprite: string, tileName: string): string {
  if (STYLES[sprite] || sprite === "wall_front") return sprite;
  const n = `${sprite} ${tileName}`.toLowerCase();
  const table: [RegExp, string][] = [
    [/wall|壁/, "wall"], [/door|門|扉|入口/, "door"], [/tatami|畳/, "tatami"], [/floor|wood|床|板/, "floor"],
    [/road|path|street|道|路/, "road"], [/tree|forest|木|林|森/, "tree"], [/crop|field|farm|畑|田/, "crop"],
    [/sand|ground|校庭|砂/, "sand"], [/stone|石/, "stone"], [/water|river|pond|池|川|水/, "water"],
    [/fence|柵|垣/, "fence"], [/grass|lawn|草|芝/, "grass"],
  ];
  return table.find(([re]) => re.test(n))?.[1] ?? "grass";
}
