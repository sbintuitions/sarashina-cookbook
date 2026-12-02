"use client";

import { ChevronDown, ChevronUp, Crosshair } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ArticleCard } from "./ArticleCard";
import { clusterColorOf } from "@/lib/cluster-colors";
import type { ArticleView, ClusteringView, ClusterView } from "@/lib/types";

/** 「すべて」表示で各クラスタに最初から見せる関連記事の件数(残りは折りたたむ) */
const COLLAPSED_RELATED = 3;

interface Props {
  /** 表示順(リランク順 / 日付順)に並んだ記事 */
  articles: ArticleView[];
  clustering: ClusteringView;
  active: number | "all";
  onSelect: (id: number | "all") => void;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
  apiKey: string;
  voice: string;
  speed: number;
  /** マップから移動してきた記事。折りたたまれていれば展開する */
  revealId?: string | null;
}

interface Section {
  cluster: ClusterView;
  lead: ArticleView;
  related: ArticleView[];
}

/**
 * クラスタ単位のセクション表示(ストーリー型レイアウト)。
 * 代表記事(メドイド)を大きなカードで見出しにし、残りを関連記事として詰めて並べることで、
 * 「同じ話題の記事がまとまっている」ことを一目で分かるようにする。
 * セクションの並びは、各クラスタで最上位の記事の順位(リランク/日付順)。「その他の話題」は最後。
 */
export function ClusterSections({
  articles,
  clustering,
  active,
  onSelect,
  hoveredId,
  onHover,
  apiKey,
  voice,
  speed,
  revealId,
}: Props) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (!revealId) return;
    const id = clustering.assignments[revealId];
    if (id === undefined) return;
    setExpanded((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, [revealId, clustering]);

  const sections = useMemo<Section[]>(() => {
    const byCluster = new Map<number, ArticleView[]>();
    for (const article of articles) {
      const id = clustering.assignments[article.id];
      if (id === undefined) continue;
      const list = byCluster.get(id) ?? [];
      list.push(article);
      byCluster.set(id, list);
    }
    const clusterById = new Map(clustering.clusters.map((c) => [c.id, c]));
    const result: Section[] = [];
    for (const [id, members] of byCluster) {
      const cluster = clusterById.get(id);
      if (!cluster) continue;
      const lead = members.find((m) => m.url === cluster.mainArticleUrl) ?? members[0];
      result.push({ cluster, lead, related: members.filter((m) => m !== lead) });
    }
    // 「その他の話題」を最後に。それ以外はMapの挿入順(=最上位記事の順位)のまま
    return result.sort((a, b) => Number(a.cluster.misc ?? false) - Number(b.cluster.misc ?? false));
  }, [articles, clustering]);

  const visible = active === "all" ? sections : sections.filter((s) => s.cluster.id === active);

  if (visible.length === 0) {
    return (
      <div className="empty-state">
        <h3>表示できる記事がありません</h3>
      </div>
    );
  }

  return (
    <div className="cluster-sections">
      {visible.map(({ cluster, lead, related }) => {
        const color = clusterColorOf(cluster);
        const isOpen = active !== "all" || expanded.has(cluster.id) || related.length <= COLLAPSED_RELATED + 1;
        const shown = isOpen ? related : related.slice(0, COLLAPSED_RELATED);
        const hidden = related.length - shown.length;
        return (
          <section
            key={`${clustering.granularity}-${cluster.id}`}
            className={`cluster-section${cluster.misc ? " misc" : ""}`}
            style={{ ["--cluster-color" as string]: color }}
            aria-labelledby={`cluster-heading-${cluster.id}`}
          >
            <header className="cluster-section-head">
              <span className="swatch" aria-hidden="true" />
              <div className="cluster-section-title">
                <h3 id={`cluster-heading-${cluster.id}`}>{cluster.name}</h3>
                <span className="cluster-section-count">{cluster.size}件</span>
              </div>
              {active === "all" ? (
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => onSelect(cluster.id)}
                  title="このトピックだけを表示し、マップで拡大します"
                >
                  <Crosshair size={13} /> 絞り込む
                </button>
              ) : (
                <button type="button" className="ghost-btn" onClick={() => onSelect("all")}>
                  すべてに戻る
                </button>
              )}
            </header>
            {cluster.keywords.length > 0 && (
              <div className="cluster-keywords" aria-label="特徴語">
                {cluster.keywords.map((k) => (
                  <span key={k}>#{k}</span>
                ))}
              </div>
            )}

            <ArticleCard
              article={lead}
              apiKey={apiKey}
              voice={voice}
              speed={speed}
              color={color}
              variant="lead"
              representative={!cluster.misc && lead.url === cluster.mainArticleUrl && cluster.size > 1}
              linked={hoveredId === lead.id}
              onHoverChange={(h) => onHover(h ? lead.id : null)}
            />

            {shown.length > 0 && (
              <div className="related-list" role="list" aria-label={`「${cluster.name}」の関連記事`}>
                {shown.map((article) => (
                  <div role="listitem" key={article.id}>
                    <ArticleCard
                      article={article}
                      apiKey={apiKey}
                      voice={voice}
                      speed={speed}
                      color={color}
                      variant="compact"
                      linked={hoveredId === article.id}
                      onHoverChange={(h) => onHover(h ? article.id : null)}
                    />
                  </div>
                ))}
              </div>
            )}

            {active === "all" && related.length > COLLAPSED_RELATED + 1 && (
              <button
                type="button"
                className="expand-btn"
                aria-expanded={isOpen}
                onClick={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (next.has(cluster.id)) next.delete(cluster.id);
                    else next.add(cluster.id);
                    return next;
                  })
                }
              >
                {isOpen ? (
                  <>
                    <ChevronUp size={14} /> 折りたたむ
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} /> 他 {hidden} 件を表示
                  </>
                )}
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}
