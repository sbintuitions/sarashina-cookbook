import { useEffect, useRef, useState } from "react";
import type { StepLine, WorldDefinition, WorldObject } from "../types";
import { useStore } from "../store";
import { Avatar } from "../components/Avatar";
import { FONT, ROW, type Dir, spriteUrl } from "./sprites";
import { type Art, TILE, loadArt, spriteFor } from "./tiles";

let artPromise: Promise<Art> | null = null;

interface Props {
  world: WorldDefinition;
  line: StepLine | null;
  /** Latest recent speech per agent (shown as bubbles). */
  speech: Map<string, string>;
  selected: string | null;
  onSelect: (name: string | null) => void;
  /** Replay interval, so walking eases over about one step. */
  stepMs: number;
}

const OUTDOOR = new Set(["grass", "road", "tree", "crop", "sand", "water"]);

function floorFor(world: WorldDefinition, x: number, y: number): string {
  const area = world.areas.find(
    (a) => x >= a.rect.x && x < a.rect.x + a.rect.w && y >= a.rect.y && y < a.rect.y + a.rect.h,
  );
  const name = (area?.name ?? "").toLowerCase();
  if (/kitchen|厨房|台所|キッチン/.test(name)) return "stone";
  if (/tatami|座敷|和室|畳/.test(name)) return "tatami";
  return "floor";
}

/** Pre-render the static world (tiles + objects) once. */
function bakeMap(world: WorldDefinition, art: Art): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = world.width * TILE;
  c.height = world.height * TILE;
  const g = c.getContext("2d")!;
  g.imageSmoothingEnabled = false;
  const def = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < world.width && y < world.height ? world.legend[world.rows[y][x]] : undefined;
  const sprite = (x: number, y: number) => {
    const d = def(x, y);
    return d ? spriteFor(d.sprite, d.name) : "";
  };
  const indoor = !Object.values(world.legend).some((d) => OUTDOOR.has(spriteFor(d.sprite, d.name)));

  for (let y = 0; y < world.height; y++) {
    for (let x = 0; x < world.width; x++) {
      let s = sprite(x, y);
      const put = (name: string) => g.drawImage(art.tile(name, x, y), x * TILE, y * TILE);
      if (s === "wall") {
        // Plaster front face where a wall borders walkable ground to the south.
        const below = def(x, y + 1);
        put(below && !below.blocked ? "wall_front" : "wall");
      } else if (s === "fence") {
        if (indoor) {
          put(floorFor(world, x, y));
          const h = sprite(x - 1, y) === "fence" || sprite(x + 1, y) === "fence";
          const v = sprite(x, y - 1) === "fence" || sprite(x, y + 1) === "fence";
          put(h || !v ? "counter_h" : "counter_v");
        } else {
          put("grass");
          put("fence");
        }
      } else {
        if (s === "floor" && indoor) s = floorFor(world, x, y);
        if (s === "tree") put("grass");
        put(s);
      }
    }
  }
  // Soft shadow under the top walls for some depth.
  for (let y = 1; y < world.height; y++)
    for (let x = 0; x < world.width; x++)
      if (sprite(x, y - 1) === "wall" && !def(x, y)?.blocked) {
        g.fillStyle = "rgba(40,20,10,0.22)";
        g.fillRect(x * TILE, y * TILE, TILE, 5);
      }
  for (const o of world.objects) g.drawImage(art.icon(o.icon), o.x * TILE, o.y * TILE);
  return c;
}

interface Shown {
  x: number;
  y: number;
  tx: number;
  ty: number;
  dir: Dir;
  moving: boolean;
}

interface Hover {
  left: number;
  top: number;
  title: string;
  body?: string;
}

/** Popup listing agents that overlap under the cursor. */
interface Picker {
  left: number;
  top: number;
  names: string[];
}

/** Grace period so the pointer can travel from the cluster onto the popup. */
const PICKER_HIDE_MS = 300;

export function MapCanvas({ world, line, speech, selected, onSelect, stepMs }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ line, speech, selected, onSelect, stepMs });
  live.current = { line, speech, selected, onSelect, stepMs };
  const [art, setArt] = useState<Art | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  // Agent highlighted on the map; also set while hovering a picker row.
  const hoverAgent = useRef<string | null>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const cancelHide = () => window.clearTimeout(hideTimer.current);
  const scheduleHide = () => {
    cancelHide();
    hideTimer.current = window.setTimeout(() => {
      hoverAgent.current = null;
      setPicker(null);
    }, PICKER_HIDE_MS);
  };

  useEffect(() => {
    (artPromise ??= loadArt()).then(setArt);
  }, []);

  useEffect(() => {
    if (!art) return;
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const map = bakeMap(world, art);
    const sheets = new Map<string, HTMLImageElement>();
    // Keyed by URL: the run's personas (and their sprites) may arrive after
    // the first frames.
    const sheet = (name: string) => {
      const url = spriteUrl(name, useStore.getState().personas[name]?.sprite);
      let img = sheets.get(url);
      if (!img) {
        img = new Image();
        img.src = url;
        sheets.set(url, img);
      }
      return img;
    };
    void document.fonts?.load(`12px "LINE Seed JP"`);

    const cam = { scale: 1, ox: 0, oy: 0, user: false };
    const shown = new Map<string, Shown>();
    let hoverKey = "";
    let pickerKey = "";
    let raf = 0;
    let last = performance.now();
    const dpr = () => window.devicePixelRatio || 1;

    const fit = () => {
      const s = Math.min(canvas.width / map.width, canvas.height / map.height) * 0.94;
      cam.scale = s;
      cam.ox = (canvas.width - map.width * s) / 2;
      cam.oy = (canvas.height - map.height * s) / 2;
    };
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(r.width * dpr()));
      canvas.height = Math.max(1, Math.floor(r.height * dpr()));
      if (!cam.user) fit();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const toWorld = (e: { clientX: number; clientY: number }) => {
      const r = canvas.getBoundingClientRect();
      return [
        ((e.clientX - r.left) * dpr() - cam.ox) / cam.scale / TILE,
        ((e.clientY - r.top) * dpr() - cam.oy) / cam.scale / TILE,
      ] as const;
    };
    /** Agents under the point, nearest first. */
    const agentsAt = (wx: number, wy: number): string[] =>
      [...shown]
        .map(([name, s]) => [name, Math.hypot(s.x + 0.5 - wx, s.y + 0.4 - wy)] as const)
        .filter(([, d]) => d < 0.75)
        .sort((a, b) => a[1] - b[1])
        .map(([name]) => name);
    const agentAt = (wx: number, wy: number): string | null => agentsAt(wx, wy)[0] ?? null;
    const objectAt = (wx: number, wy: number): WorldObject | undefined =>
      world.objects.find((o) => o.x === Math.floor(wx) && o.y === Math.floor(wy));

    let drag: { x: number; y: number; moved: boolean } | null = null;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const px = (e.clientX - r.left) * dpr();
      const py = (e.clientY - r.top) * dpr();
      const ns = Math.min(12, Math.max(0.5, cam.scale * Math.exp(-e.deltaY * 0.0015)));
      cam.ox = px - ((px - cam.ox) / cam.scale) * ns;
      cam.oy = py - ((py - cam.oy) / cam.scale) * ns;
      cam.scale = ns;
      cam.user = true;
    };
    const onDown = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY, moved: false };
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        if (drag.moved) {
          cam.ox += dx * dpr();
          cam.oy += dy * dpr();
          cam.user = true;
          drag.x = e.clientX;
          drag.y = e.clientY;
          setHover(null);
          pickerKey = "";
          cancelHide();
          setPicker(null);
          return;
        }
      }
      const [wx, wy] = toWorld(e);
      const hits = agentsAt(wx, wy);
      const r = canvas.getBoundingClientRect();
      const pos = { left: e.clientX - r.left + 14, top: e.clientY - r.top + 14 };
      canvas.style.cursor = hits.length ? "pointer" : drag ? "grabbing" : "grab";

      if (hits.length > 1) {
        // Several agents overlap: offer a popup to choose among them.
        cancelHide();
        hoverKey = "";
        setHover(null);
        const key = [...hits].sort().join("\n");
        if (key !== pickerKey) {
          pickerKey = key;
          hoverAgent.current = hits[0];
          const left = e.clientX - r.left + 8;
          const top = e.clientY - r.top + 8;
          setPicker({
            // flip to the other side of the cursor near the right/bottom edge
            left: left + 240 > r.width ? Math.max(4, left - 256) : left,
            top: top + 40 * hits.length + 16 > r.height ? Math.max(4, top - 16 - 40 * hits.length) : top,
            names: hits,
          });
        }
        return;
      }
      if (pickerKey) {
        pickerKey = "";
        scheduleHide();
      }
      hoverAgent.current = hits[0] ?? null;
      const obj = hits.length ? undefined : objectAt(wx, wy);
      const key = hoverAgent.current ?? obj?.name ?? "";
      if (key === hoverKey) return;
      hoverKey = key;
      if (hoverAgent.current) {
        const status = live.current.line?.statuses[hoverAgent.current];
        setHover({ ...pos, title: hoverAgent.current, body: status });
      } else if (obj) setHover({ ...pos, title: obj.name, body: obj.description });
      else setHover(null);
    };
    const onUp = (e: PointerEvent) => {
      if (drag && !drag.moved) {
        const [wx, wy] = toWorld(e);
        live.current.onSelect(agentAt(wx, wy));
      }
      drag = null;
    };
    const onLeave = () => {
      hoverKey = "";
      setHover(null);
      if (pickerKey) {
        // keep the popup briefly so the pointer can reach it
        pickerKey = "";
        scheduleHide();
      } else hoverAgent.current = null;
    };
    const onDbl = () => {
      cam.user = false;
      fit();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("dblclick", onDbl);

    const frame = (now: number) => {
      const { line: ln, speech: sp, selected: sel, stepMs: ms } = live.current;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const follow = 1 - Math.exp(-dt * Math.max(6, 2400 / ms));
      const positions = ln?.positions ?? {};
      for (const name of [...shown.keys()]) if (!(name in positions)) shown.delete(name);
      for (const [name, [tx, ty]] of Object.entries(positions)) {
        let s = shown.get(name);
        if (!s) shown.set(name, (s = { x: tx, y: ty, tx, ty, dir: "down", moving: false }));
        if (tx !== s.tx || ty !== s.ty) {
          const dx = tx - s.tx;
          const dy = ty - s.ty;
          s.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up";
          s.tx = tx;
          s.ty = ty;
        }
        if (Math.hypot(tx - s.x, ty - s.y) > 3) [s.x, s.y] = [tx, ty]; // scrubbed: jump
        s.x += (tx - s.x) * follow;
        s.y += (ty - s.y) * follow;
        s.moving = Math.hypot(tx - s.x, ty - s.y) > 0.06;
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#1b1622";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(cam.scale, 0, 0, cam.scale, cam.ox, cam.oy);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(map, 0, 0);

      // area labels in the top-left corner of each area
      ctx.font = `9px ${FONT}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      for (const ar of world.areas) {
        const w = ctx.measureText(ar.name).width + 6;
        const x = ar.rect.x * TILE + 2;
        const y = ar.rect.y * TILE + 2;
        ctx.fillStyle = "rgba(30,20,40,0.45)";
        ctx.fillRect(x, y, w, 11);
        ctx.fillStyle = "#fff4d6";
        ctx.fillText(ar.name, x + 3, y + 6);
      }

      const order = [...shown.entries()].sort((a, b) => a[1].y - b[1].y);
      const t = now / 1000;
      for (const [name, s] of order) {
        const px = s.x * TILE;
        const py = s.y * TILE;
        ctx.fillStyle = "rgba(0,0,0,0.28)";
        ctx.beginPath();
        ctx.ellipse(px + 16, py + 28, 9, 4, 0, 0, Math.PI * 2);
        ctx.fill();
        if (sel === name) {
          ctx.strokeStyle = "#ffe14d";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(px + 16, py + 28, 13, 6, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        const img = sheet(name);
        const col = s.moving ? [0, 1, 2, 1][Math.floor(t * 8) % 4] : 1;
        if (img.complete && img.naturalWidth) ctx.drawImage(img, col * 32, ROW[s.dir] * 32, 32, 32, px, py - 4, 32, 32);
        else {
          ctx.fillStyle = "#e66";
          ctx.fillRect(px + 8, py + 2, 16, 24);
        }
        if (ln?.acting === name) {
          // small bouncing marker over whoever acted at this step
          const by = py - 8 + Math.sin(t * 6) * 1.5;
          ctx.fillStyle = "#ffe14d";
          ctx.beginPath();
          ctx.moveTo(px + 13, by - 3);
          ctx.lineTo(px + 19, by - 3);
          ctx.lineTo(px + 16, by + 1);
          ctx.closePath();
          ctx.fill();
        }
      }
      // name chips, then bubbles on top so they stay readable
      ctx.textAlign = "center";
      for (const [name, s] of order) {
        const highlight = sel === name || hoverAgent.current === name;
        const px = s.x * TILE + 16;
        const py = s.y * TILE + 34;
        ctx.font = `9px ${FONT}`;
        const w = ctx.measureText(name).width + 6;
        ctx.fillStyle = highlight ? "rgba(210,96,58,0.92)" : "rgba(30,20,40,0.72)";
        ctx.fillRect(px - w / 2, py - 5, w, 11);
        ctx.fillStyle = "#fff";
        ctx.fillText(name, px, py + 1);
      }
      const talkers = order.filter(([n]) => sp.has(n));
      // the selected agent's bubble last (on top)
      talkers.sort((a, b) => Number(a[0] === sel) - Number(b[0] === sel));
      for (const [name, s] of talkers) drawBubble(ctx, sp.get(name)!, s.x * TILE + 16, s.y * TILE - 8, name === sel);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("dblclick", onDbl);
      cancelHide();
    };
  }, [world, art]);

  return (
    <div className="map-wrap">
      <canvas ref={ref} className="map-canvas" />
      {!art && <div className="map-loading">Loading…</div>}
      {hover && (
        <div className="map-tip" style={{ left: hover.left, top: hover.top }}>
          <b>{hover.title}</b>
          {hover.body && <div>{hover.body}</div>}
        </div>
      )}
      {picker && (
        <div
          className="map-picker"
          style={{ left: picker.left, top: picker.top }}
          onPointerEnter={cancelHide}
          onPointerLeave={scheduleHide}
        >
          {picker.names.map((name) => (
            <button
              key={name}
              className={name === selected ? "on" : ""}
              onPointerEnter={() => (hoverAgent.current = name)}
              onClick={() => {
                cancelHide();
                hoverAgent.current = null;
                setPicker(null);
                onSelect(name);
              }}
            >
              <Avatar name={name} size={28} />
              <span>
                <b>{name}</b>
                {line?.statuses[name] && <small>{line.statuses[name]}</small>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function drawBubble(ctx: CanvasRenderingContext2D, text: string, cx: number, bottom: number, strong: boolean) {
  ctx.font = `9px ${FONT}`;
  const maxW = 112;
  const lines: string[] = [];
  let cur = "";
  for (const ch of text) {
    if (ctx.measureText(cur + ch).width > maxW) {
      lines.push(cur);
      cur = ch;
    } else cur += ch;
  }
  if (cur) lines.push(cur);
  const shown = lines.slice(0, 3);
  if (lines.length > 3) shown[2] = shown[2].slice(0, -1) + "…";
  const w = Math.max(...shown.map((l) => ctx.measureText(l).width)) + 10;
  const h = shown.length * 11 + 7;
  const x = cx - w / 2;
  const y = bottom - h - 5;
  ctx.fillStyle = "#fffdf4";
  ctx.strokeStyle = strong ? "#d2603a" : "#3a3024";
  ctx.lineWidth = strong ? 2 : 1.25;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 4, y + h - 0.5);
  ctx.lineTo(cx, y + h + 5);
  ctx.lineTo(cx + 4, y + h - 0.5);
  ctx.fill();
  ctx.fillStyle = "#2a2018";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  shown.forEach((l, i) => ctx.fillText(l, cx, y + 9 + i * 11));
}
