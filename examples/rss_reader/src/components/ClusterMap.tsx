"use client";

import { ArrowDownToLine, ExternalLink, Maximize2, Minus, Plus, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatPublished, hostOf } from "./ArticleCard";
import { clusterColorOf } from "@/lib/cluster-colors";
import type { ArticleView, ClusteringView, ClusterView } from "@/lib/types";

interface Props {
  /** 表示順に並んだ記事(projectionがnullの記事は描画しない) */
  articles: ArticleView[];
  clustering: ClusteringView;
  active: number | "all";
  onSelect: (id: number | "all") => void;
  /** カード/マップ間で連動するホバー中の記事 */
  hoveredId: string | null;
  onHover: (id: string | null) => void;
  /** チップ等でホバー中のクラスタ */
  hoveredCluster?: number | null;
  /** 記事カードへ移動する(スクロール) */
  onLocate: (id: string) => void;
}

/** 画面座標 = ワールド座標 × k + (x, y)。ワールド座標は投影座標(yは上向きなので反転) */
interface Camera {
  k: number;
  x: number;
  y: number;
}

interface Point {
  article: ArticleView;
  clusterId: number;
  wx: number;
  wy: number;
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const POINT_R = 5;
/** 凸包の外側に取る余白(px)。線幅 = 2×余白、線端を丸めて角の丸い領域にする */
const HULL_PAD = 15;
const FIT_PADDING = { top: 44, right: 28, bottom: 28, left: 28 };
const ZOOM_STEP = 1.6;
/** 全体表示に対する最大/最小倍率 */
const MAX_ZOOM_RATIO = 14;
const MIN_ZOOM_RATIO = 0.6;
/** 全体表示に対してこの倍率以上で記事タイトルを表示する */
const TITLE_ZOOM_RATIO = 2.2;
const ANIMATION_MS = 380;

/**
 * 埋め込みの2次元配置(t-SNE/PCA)を描くクラスターマップ。
 * - 色・囲み(凸包)はクラスタリング結果。点の位置は2次元配置で、両者は独立に計算している
 * - 点のクリックで記事のポップオーバー、囲み/ラベル/チップのクリックでクラスタ絞り込み
 * - ドラッグ/2本指でパン、⌘(Ctrl)+スクロール・ピンチ・ダブルクリック・＋−ボタンでズーム
 * - 絞り込むとそのクラスタへ自動でズームし、カードのホバーと点の強調が連動する
 */
export function ClusterMap({
  articles,
  clustering,
  active,
  onSelect,
  hoveredId,
  onHover,
  hoveredCluster = null,
  onLocate,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [camera, setCamera] = useState<Camera>({ k: 1, x: 0, y: 0 });
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const [popoverId, setPopoverId] = useState<string | null>(null);
  const [wheelHint, setWheelHint] = useState(false);
  const wheelHintTimer = useRef<number | null>(null);
  const animRef = useRef<number | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const gesture = useRef<{ moved: number; lastDist?: number; lastMid?: { x: number; y: number } } | null>(null);
  const suppressClick = useRef(false);

  const clusterById = useMemo(() => new Map(clustering.clusters.map((c) => [c.id, c])), [clustering]);

  const points = useMemo<Point[]>(
    () =>
      articles
        .filter((a) => a.projection !== null && clustering.assignments[a.id] !== undefined)
        .map((article) => ({
          article,
          clusterId: clustering.assignments[article.id],
          wx: article.projection!.x,
          wy: -article.projection!.y,
        })),
    [articles, clustering]
  );
  const unprojectable = articles.length - points.length;

  // --- サイズ追従(ResizeObserver)。SVGは実ピクセル座標で描き、文字サイズを拡大率に左右させない ---
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      const h = Math.round(Math.min(580, Math.max(320, w * 0.84)));
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // --- カメラ計算 ---
  const fitCamera = useCallback(
    (subset: Point[]): Camera | null => {
      if (size.w === 0 || subset.length === 0) return null;
      const b = boundsOf(subset);
      // 1点だけ・ごく小さいクラスタで極端に拡大しないよう最小幅を設ける
      const all = boundsOf(points);
      const minSpan = Math.max(all.maxX - all.minX, all.maxY - all.minY, 1e-6) * 0.18;
      const bw = Math.max(b.maxX - b.minX, minSpan);
      const bh = Math.max(b.maxY - b.minY, minSpan);
      const availW = size.w - FIT_PADDING.left - FIT_PADDING.right;
      const availH = size.h - FIT_PADDING.top - FIT_PADDING.bottom;
      const k = Math.min(availW / bw, availH / bh);
      const cx = (b.minX + b.maxX) / 2;
      const cy = (b.minY + b.maxY) / 2;
      return {
        k,
        x: FIT_PADDING.left + availW / 2 - cx * k,
        y: FIT_PADDING.top + availH / 2 - cy * k,
      };
    },
    [points, size]
  );

  const homeK = useMemo(() => fitCamera(points)?.k ?? 1, [fitCamera, points]);

  const animateTo = useCallback((target: Camera, instant = false) => {
    if (animRef.current !== null) cancelAnimationFrame(animRef.current);
    const reduce =
      typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const from = cameraRef.current;
    if (instant || reduce || from.k === 0) {
      setCamera(target);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ANIMATION_MS);
      const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      // 倍率は対数空間で補間すると自然に見える
      const k = Math.exp(Math.log(from.k) + (Math.log(target.k) - Math.log(from.k)) * e);
      // 画面中央のワールド座標を補間して、ズーム中も目標へまっすぐ向かう
      const fc = { x: (size.w / 2 - from.x) / from.k, y: (size.h / 2 - from.y) / from.k };
      const tc = { x: (size.w / 2 - target.x) / target.k, y: (size.h / 2 - target.y) / target.k };
      const c = { x: fc.x + (tc.x - fc.x) * e, y: fc.y + (tc.y - fc.y) * e };
      setCamera({ k, x: size.w / 2 - c.x * k, y: size.h / 2 - c.y * k });
      if (t < 1) animRef.current = requestAnimationFrame(step);
      else animRef.current = null;
    };
    animRef.current = requestAnimationFrame(step);
  }, [size]);

  // 初回・サイズ変更・データ変更時は全体(または選択中クラスタ)にフィット
  const activeMembers = useMemo(
    () => (active === "all" ? points : points.filter((p) => p.clusterId === active)),
    [active, points]
  );
  const firstFit = useRef(true);
  useEffect(() => {
    const target = fitCamera(activeMembers.length > 0 ? activeMembers : points);
    if (!target) return;
    animateTo(target, firstFit.current);
    firstFit.current = false;
    // 粒度(clustering)の変更だけではカメラを動かさない(点の位置は変わらないため)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, size.w, size.h, articles]);

  useEffect(() => () => {
    if (animRef.current !== null) cancelAnimationFrame(animRef.current);
    if (wheelHintTimer.current !== null) window.clearTimeout(wheelHintTimer.current);
  }, []);

  // 粒度を変えたら開いているポップオーバーは維持(同じ記事)。結果が変わったら閉じる
  useEffect(() => setPopoverId(null), [articles]);

  const zoomAt = useCallback(
    (factor: number, sx: number, sy: number, animate = false) => {
      const cam = cameraRef.current;
      const k = clamp(cam.k * factor, homeK * MIN_ZOOM_RATIO, homeK * MAX_ZOOM_RATIO);
      const wx = (sx - cam.x) / cam.k;
      const wy = (sy - cam.y) / cam.k;
      const next = { k, x: sx - wx * k, y: sy - wy * k };
      if (animate) animateTo(next);
      else {
        if (animRef.current !== null) cancelAnimationFrame(animRef.current);
        setCamera(next);
      }
    },
    [animateTo, homeK]
  );

  const toLocal = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    return rect ? { x: clientX - rect.left, y: clientY - rect.top } : { x: clientX, y: clientY };
  };

  // --- ホイール: ⌘/Ctrl(トラックパッドのピンチを含む)のみズーム。通常スクロールはページへ ---
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) {
        setWheelHint(true);
        if (wheelHintTimer.current !== null) window.clearTimeout(wheelHintTimer.current);
        wheelHintTimer.current = window.setTimeout(() => setWheelHint(false), 1400);
        return;
      }
      e.preventDefault();
      const p = toLocal(e.clientX, e.clientY);
      // ピンチ(deltaYが小さく連続)にもマウスホイールにも滑らかに追従する
      zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), p.x, p.y);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // --- ポインター: マウスはドラッグでパン、タッチは2本指でパン/ピンチ(1本指はページスクロール) ---
  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    if (!gesture.current) gesture.current = { moved: 0 };
    // 押した瞬間にキャプチャするとclickの対象がSVGに置き換わり点のクリックが効かなくなるため、
    // マウスは動き始めてから、タッチは2本目の指が置かれた時点でキャプチャする
    const touches = [...pointers.current.entries()].filter(([, p]) => p.type !== "mouse");
    if (touches.length >= 2) {
      for (const [id] of touches) svgRef.current?.setPointerCapture?.(id);
    }
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev || !gesture.current) return;
    const next = { x: e.clientX, y: e.clientY, type: prev.type };
    pointers.current.set(e.pointerId, next);
    const all = [...pointers.current.values()];
    if (prev.type === "mouse") {
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      gesture.current.moved += Math.hypot(dx, dy);
      if (gesture.current.moved > 3) {
        if (!svgRef.current?.hasPointerCapture?.(e.pointerId)) svgRef.current?.setPointerCapture?.(e.pointerId);
        if (animRef.current !== null) cancelAnimationFrame(animRef.current);
        setCamera((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
      }
      return;
    }
    const touches = all.filter((p) => p.type !== "mouse");
    if (touches.length < 2) return;
    const [a, b] = touches;
    const mid = toLocal((a.x + b.x) / 2, (a.y + b.y) / 2);
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const g = gesture.current;
    if (g.lastDist !== undefined && g.lastMid) {
      const cam = cameraRef.current;
      const k = clamp(cam.k * (dist / Math.max(g.lastDist, 1)), homeK * MIN_ZOOM_RATIO, homeK * MAX_ZOOM_RATIO);
      const wx = (g.lastMid.x - cam.x) / cam.k;
      const wy = (g.lastMid.y - cam.y) / cam.k;
      setCamera({ k, x: mid.x - wx * k, y: mid.y - wy * k });
      g.moved += 10;
    }
    g.lastDist = dist;
    g.lastMid = mid;
  };

  const endPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0 && gesture.current) {
      suppressClick.current = gesture.current.moved > 4;
      gesture.current = null;
    } else if (gesture.current) {
      gesture.current.lastDist = undefined;
      gesture.current.lastMid = undefined;
    }
  };

  const consumeDrag = () => {
    const dragged = suppressClick.current;
    suppressClick.current = false;
    return dragged;
  };

  const onBackgroundClick = () => {
    if (consumeDrag()) return;
    if (popoverId) setPopoverId(null);
    else if (active !== "all") onSelect("all");
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const p = toLocal(e.clientX, e.clientY);
    zoomAt(e.shiftKey ? 1 / ZOOM_STEP : ZOOM_STEP, p.x, p.y, true);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const cx = size.w / 2;
    const cy = size.h / 2;
    const pan = (dx: number, dy: number) => animateTo({ ...cameraRef.current, x: cameraRef.current.x + dx, y: cameraRef.current.y + dy });
    switch (e.key) {
      case "+":
      case "=":
        zoomAt(ZOOM_STEP, cx, cy, true);
        break;
      case "-":
      case "_":
        zoomAt(1 / ZOOM_STEP, cx, cy, true);
        break;
      case "0": {
        const t = fitCamera(activeMembers.length > 0 ? activeMembers : points);
        if (t) animateTo(t);
        break;
      }
      case "ArrowLeft":
        pan(60, 0);
        break;
      case "ArrowRight":
        pan(-60, 0);
        break;
      case "ArrowUp":
        pan(0, 60);
        break;
      case "ArrowDown":
        pan(0, -60);
        break;
      case "Escape":
        if (popoverId) setPopoverId(null);
        else if (active !== "all") onSelect("all");
        else return;
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  // --- 画面座標での描画データ ---
  const screen = useMemo(
    () =>
      points.map((p) => ({
        ...p,
        sx: p.wx * camera.k + camera.x,
        sy: p.wy * camera.k + camera.y,
      })),
    [points, camera]
  );

  const groups = useMemo(() => {
    const map = new Map<number, typeof screen>();
    for (const p of screen) {
      const list = map.get(p.clusterId) ?? [];
      list.push(p);
      map.set(p.clusterId, list);
    }
    return map;
  }, [screen]);

  const [hullHover, setHullHover] = useState<number | null>(null);
  const focusCluster = hoveredCluster ?? hullHover ?? (active === "all" ? null : active);
  const hoveredPoint = hoveredId ? screen.find((p) => p.article.id === hoveredId) : undefined;
  const zoomRatio = camera.k / homeK;

  // クラスタラベル: 囲みの上端中央。大きいクラスタ・選択中を優先し、重なるものは省く
  const labels = useMemo(() => {
    // 右上のズームボタンの領域にはラベルを置かない
    const placed: Array<{ x0: number; x1: number; y0: number; y1: number }> = [
      { x0: size.w - 52, x1: size.w, y0: 0, y1: 116 },
    ];
    const items: Array<{ cluster: ClusterView; x: number; y: number; count: number }> = [];
    const order = [...groups.entries()]
      .map(([id, members]) => ({ cluster: clusterById.get(id), members }))
      .filter((g): g is { cluster: ClusterView; members: typeof screen } => !!g.cluster && !g.cluster.misc)
      .sort(
        (a, b) =>
          Number(b.cluster.id === focusCluster) - Number(a.cluster.id === focusCluster) ||
          b.members.length - a.members.length
      );
    // 他クラスタの点もラベルで隠さないよう障害物として扱う
    const dotBox = (m: { sx: number; sy: number }) => ({ x0: m.sx - 7, x1: m.sx + 7, y0: m.sy - 7, y1: m.sy + 7 });
    const hits = (box: { x0: number; x1: number; y0: number; y1: number }, others: Array<typeof box>) =>
      others.some((p) => p.x0 < box.x1 && box.x0 < p.x1 && p.y0 < box.y1 && box.y0 < p.y1);
    for (const { cluster, members } of order) {
      const x = members.reduce((s, m) => s + m.sx, 0) / members.length;
      const xs = members.map((m) => m.sx);
      const ys = members.map((m) => m.sy);
      const top = Math.min(...ys) - HULL_PAD - 6;
      const bottom = Math.max(...ys) + HULL_PAD + 18;
      const midY = (Math.min(...ys) + Math.max(...ys)) / 2 + 5;
      const width = estimateTextWidth(`${cluster.name} ${members.length}`, 13) + 26;
      const otherDots = screen.filter((p) => p.clusterId !== cluster.id).map(dotBox);
      // 囲みの上 → 下 → 右 → 左の順に試し、ラベル同士・他クラスタの点と重ならない位置を採用する
      const candidates = [
        { x, y: top },
        { x, y: bottom },
        { x: Math.max(...xs) + HULL_PAD + width / 2, y: midY },
        { x: Math.min(...xs) - HULL_PAD - width / 2, y: midY },
      ];
      const boxAt = (c: { x: number; y: number }) => {
        const cx = clamp(c.x, width / 2 + 4, size.w - width / 2 - 4);
        return { x: cx, y: c.y, box: { x0: cx - width / 2, x1: cx + width / 2, y0: c.y - 15, y1: c.y + 4 } };
      };
      let chosen: ReturnType<typeof boxAt> | null = null;
      for (const c of candidates) {
        if (c.y < 16 || c.y > size.h - 4) continue;
        const cand = boxAt(c);
        if (!hits(cand.box, placed) && !hits(cand.box, otherDots)) {
          chosen = cand;
          break;
        }
      }
      // 選択中・ホバー中のクラスタは重なっても必ず出す
      if (!chosen && cluster.id === focusCluster) chosen = boxAt({ x, y: clamp(top, 16, size.h - 4) });
      if (!chosen) continue;
      if (chosen.box.x1 < 0 || chosen.box.x0 > size.w) continue;
      placed.push(chosen.box);
      items.push({ cluster, x: chosen.x, y: chosen.y, count: members.length });
    }
    return items;
  }, [groups, clusterById, focusCluster, screen, size.w, size.h]);

  // 記事タイトル: 拡大時、または選択中クラスタが小さいときに、重ならない範囲で表示
  const titles = useMemo(() => {
    const candidates =
      zoomRatio >= TITLE_ZOOM_RATIO
        ? screen
        : focusCluster !== null && (groups.get(focusCluster)?.length ?? 0) <= 14 && zoomRatio >= 1.2
          ? (groups.get(focusCluster) ?? [])
          : [];
    const placed = labels.map((l) => {
      const w = estimateTextWidth(l.cluster.name, 13) + 30;
      return { x0: l.x - w / 2, x1: l.x + w / 2, y0: l.y - 16, y1: l.y + 4 };
    });
    const out: typeof screen = [];
    for (const p of candidates) {
      if (p.sx < -40 || p.sx > size.w + 40 || p.sy < -20 || p.sy > size.h + 20) continue;
      const w = estimateTextWidth(truncate(p.article.title, 18), 11);
      const box = { x0: p.sx - w / 2, x1: p.sx + w / 2, y0: p.sy + 8, y1: p.sy + 22 };
      if (placed.some((q) => q.x0 < box.x1 && box.x0 < q.x1 && q.y0 < box.y1 && box.y0 < q.y1)) continue;
      placed.push(box);
      out.push(p);
    }
    return out;
  }, [screen, groups, focusCluster, zoomRatio, labels, size.w, size.h]);

  if (points.length === 0) {
    return (
      <div className="cluster-map empty">
        <p>埋め込みを生成できた記事がなく、マップを表示できません。</p>
      </div>
    );
  }

  const popover = popoverId ? screen.find((p) => p.article.id === popoverId) : undefined;
  const popoverCluster = popover ? clusterById.get(popover.clusterId) : undefined;
  const moved = Math.abs(zoomRatio - 1) > 0.02 || active !== "all";

  return (
    <div className="cluster-map" ref={wrapRef}>
      <div className="cluster-map-stage" style={{ height: size.h || 360 }}>
        <svg
          ref={svgRef}
          className="cluster-map-svg"
          width={size.w}
          height={size.h}
          viewBox={`0 0 ${size.w} ${size.h}`}
          tabIndex={0}
          role="application"
          aria-roledescription="クラスターマップ"
          aria-label={`${points.length}件の記事を内容の近さで配置したマップ。${clustering.k}個のクラスタ。+と-でズーム、矢印キーで移動、0で全体表示`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onClick={onBackgroundClick}
          onDoubleClick={onDoubleClick}
          onKeyDown={onKeyDown}
        >
          {/* クラスタの領域(凸包に余白を付けた角丸の囲み) */}
          <g className="hulls">
            {[...groups.entries()].map(([id, members]) => {
              const cluster = clusterById.get(id);
              if (!cluster || cluster.misc) return null;
              const dim = focusCluster !== null && focusCluster !== id;
              const focus = focusCluster === id;
              return (
                <path
                  key={`${clustering.granularity}-${id}`}
                  className={`hull${dim ? " dim" : ""}${focus ? " focus" : ""}`}
                  d={hullPath(members.map((m) => [m.sx, m.sy]))}
                  style={{ ["--c" as string]: clusterColorOf(cluster) }}
                  strokeWidth={HULL_PAD * 2}
                  onPointerEnter={(e) => e.pointerType === "mouse" && setHullHover(id)}
                  onPointerLeave={() => setHullHover(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (consumeDrag()) return;
                    setPopoverId(null);
                    onSelect(active === id ? "all" : id);
                  }}
                >
                  <title>{`${cluster.name}（${cluster.size}件）をクリックで絞り込み`}</title>
                </path>
              );
            })}
          </g>

          {/* 記事の点(ホバー中は最前面) */}
          <g className="points">
            {[...screen]
              .sort((a, b) => Number(a.article.id === hoveredId) - Number(b.article.id === hoveredId))
              .map((p) => {
                const cluster = clusterById.get(p.clusterId);
                const dim = focusCluster !== null && focusCluster !== p.clusterId;
                const isHover = p.article.id === hoveredId;
                const isOpen = p.article.id === popoverId;
                const isMedoid = cluster?.mainArticleUrl === p.article.url && !cluster?.misc && (cluster?.size ?? 0) > 1;
                return (
                  <g
                    key={p.article.id}
                    className={`pt${dim ? " dim" : ""}${isHover || isOpen ? " hot" : ""}${cluster?.misc ? " misc" : ""}`}
                    transform={`translate(${p.sx} ${p.sy})`}
                    style={{ ["--c" as string]: clusterColorOf(cluster) }}
                    onPointerEnter={(e) => e.pointerType === "mouse" && onHover(p.article.id)}
                    onPointerLeave={(e) => e.pointerType === "mouse" && onHover(null)}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (consumeDrag()) return;
                      setPopoverId((cur) => (cur === p.article.id ? null : p.article.id));
                    }}
                  >
                    {/* 当たり判定は見た目より大きく */}
                    <circle className="hit" r={12} />
                    {isMedoid && <circle className="medoid-ring" r={POINT_R + 4} />}
                    <circle className="dot" r={isHover || isOpen ? POINT_R + 1.5 : POINT_R} />
                  </g>
                );
              })}
          </g>

          {/* 記事タイトル(LOD) */}
          <g className="titles" aria-hidden="true">
            {titles.map((p) => (
              <text key={p.article.id} x={p.sx} y={p.sy + 19} textAnchor="middle" className="pt-title">
                {truncate(p.article.title, 18)}
              </text>
            ))}
          </g>

          {/* クラスタラベル */}
          <g className="labels">
            {labels.map(({ cluster, x, y, count }) => (
              <g
                key={`${clustering.granularity}-${cluster.id}`}
                className={`cluster-label${focusCluster !== null && focusCluster !== cluster.id ? " dim" : ""}`}
                transform={`translate(${x} ${y})`}
                style={{ ["--c" as string]: clusterColorOf(cluster) }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (consumeDrag()) return;
                  onSelect(active === cluster.id ? "all" : cluster.id);
                }}
              >
                <circle cx={-estimateTextWidth(`${cluster.name} ${count}`, 13) / 2 - 8} cy={-5} r={4} className="label-dot" />
                <text textAnchor="middle" className="label-text">
                  {cluster.name}
                  <tspan className="label-count"> {count}</tspan>
                </text>
              </g>
            ))}
          </g>
        </svg>

        {/* ホバー中の記事のツールチップ(ポップオーバー表示中は出さない) */}
        {hoveredPoint && !popover && (
          <div
            className="map-tooltip"
            style={tooltipPosition(hoveredPoint.sx, hoveredPoint.sy, size.w)}
            role="tooltip"
          >
            <span className="tip-dot" style={{ background: clusterColorOf(clusterById.get(hoveredPoint.clusterId)) }} />
            {hoveredPoint.article.title}
          </div>
        )}

        {popover && (
          <div
            className="map-popover"
            style={popoverPosition(popover.sx, popover.sy, size.w, size.h)}
            role="dialog"
            aria-label={popover.article.title}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button type="button" className="popover-close" aria-label="閉じる" onClick={() => setPopoverId(null)}>
              <X size={14} />
            </button>
            {popoverCluster && (
              <button
                type="button"
                className="popover-cluster"
                style={{ ["--cluster-color" as string]: clusterColorOf(popoverCluster) }}
                onClick={() => onSelect(popoverCluster.id)}
                title="このクラスタで絞り込む"
              >
                <span className="dot" aria-hidden="true" />
                {popoverCluster.name}
              </button>
            )}
            <h4>{popover.article.title}</h4>
            <p className="popover-meta">
              {popover.article.feedTitle ?? hostOf(popover.article.feedUrl)} · {formatPublished(popover.article.publishedAt)}
            </p>
            <p className="popover-summary">{popover.article.summary}</p>
            <div className="popover-actions">
              <button
                type="button"
                className="popover-btn primary"
                onClick={() => {
                  setPopoverId(null);
                  onLocate(popover.article.id);
                }}
              >
                <ArrowDownToLine size={13} /> カードへ移動
              </button>
              <a className="popover-btn" href={popover.article.url} target="_blank" rel="noreferrer">
                記事を開く <ExternalLink size={12} />
              </a>
            </div>
          </div>
        )}

        <div className="map-controls" role="group" aria-label="ズーム">
          <button type="button" onClick={() => zoomAt(ZOOM_STEP, size.w / 2, size.h / 2, true)} aria-label="拡大" title="拡大 (+)">
            <Plus size={15} />
          </button>
          <button type="button" onClick={() => zoomAt(1 / ZOOM_STEP, size.w / 2, size.h / 2, true)} aria-label="縮小" title="縮小 (-)">
            <Minus size={15} />
          </button>
          <button
            type="button"
            onClick={() => {
              if (active !== "all") onSelect("all");
              else {
                const t = fitCamera(points);
                if (t) animateTo(t);
              }
            }}
            aria-label="全体を表示"
            title="全体を表示 (0)"
            disabled={!moved}
          >
            <Maximize2 size={14} />
          </button>
        </div>

        <div className={`map-wheel-hint${wheelHint ? " show" : ""}`} aria-hidden="true">
          <kbd>{isMac() ? "⌘" : "Ctrl"}</kbd> + スクロールでズーム
        </div>
      </div>

      <p className="cluster-map-note">
        {unprojectable > 0 && `埋め込みを生成できず配置できなかった記事: ${unprojectable}件。`}
        <span className="touch-only"> 2本指で移動・拡大できます。</span>
      </p>
    </div>
  );
}

function boundsOf(points: Array<{ wx: number; wy: number }>): Bounds {
  return points.reduce<Bounds>(
    (b, p) => ({
      minX: Math.min(b.minX, p.wx),
      maxX: Math.max(b.maxX, p.wx),
      minY: Math.min(b.minY, p.wy),
      maxY: Math.max(b.maxY, p.wy),
    }),
    { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
  );
}

/** 凸包(Andrewのmonotone chain)。1〜2点はそのまま返す */
function convexHull(pts: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length <= 2) return sorted;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Array<[number, number]> = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Array<[number, number]> = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** 凸包のパス。太い線幅+丸い線端/角で、1点なら円・2点ならカプセル・3点以上は角丸多角形になる */
function hullPath(pts: Array<[number, number]>): string {
  const hull = convexHull(pts);
  if (hull.length === 0) return "";
  if (hull.length === 1) return `M${hull[0][0]},${hull[0][1]}Z`;
  return `M${hull.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("L")}Z`;
}

function tooltipPosition(x: number, y: number, w: number): React.CSSProperties {
  const left = clamp(x, 120, Math.max(120, w - 120));
  return { left, top: y - 14, transform: "translate(-50%, -100%)" };
}

function popoverPosition(x: number, y: number, w: number, h: number): React.CSSProperties {
  const width = Math.min(300, w - 24);
  const left = clamp(x - width / 2, 12, w - width - 12);
  // 点の下に置けなければ上に出す
  const below = y + 16;
  return below + 200 < h ? { left, top: below, width } : { left, bottom: h - y + 16, width };
}

function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += /[\u0000-ÿ]/.test(ch) ? fontSize * 0.58 : fontSize;
  return w;
}

function truncate(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}
