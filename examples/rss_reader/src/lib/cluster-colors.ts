import type { ClusterView } from "./types";

/**
 * クラスタの色スロット → CSS変数。実際の色はglobals.cssの--series-1〜8(ライト/ダークで別の段階)。
 * 「その他の話題」(colorIndex = -1)はグレー。
 */
export function clusterColorVar(colorIndex: number | undefined): string {
  if (colorIndex === undefined || colorIndex < 0) return "var(--series-misc)";
  return `var(--series-${(colorIndex % 8) + 1})`;
}

export function clusterColorOf(cluster: Pick<ClusterView, "colorIndex"> | undefined): string {
  return clusterColorVar(cluster?.colorIndex);
}
