"use client";

import { AlertTriangle, ChevronDown, ChevronUp, Loader2, Newspaper } from "lucide-react";
import { useState } from "react";
import { clusterColorOf } from "@/lib/cluster-colors";
import { CLUSTER_GRANULARITIES, type AnalyzePhase, type AnalyzeProgressEvent, type ClusterGranularity, type ClusterView } from "@/lib/types";

interface ChipProps {
  clusters: ClusterView[];
  active: number | "all";
  onSelect: (id: number | "all") => void;
  /** ホバー中のクラスタ(マップの強調と連動) */
  onHoverCluster?: (id: number | null) => void;
}

/**
 * クラスタの凡例と絞り込みを兼ねるチップ列(マップの凡例とタブを1つに統合)。
 * 色だけに頼らないよう、色の点・名前・件数を必ず並べて表示する。
 */
export function ClusterChips({ clusters, active, onSelect, onHoverCluster }: ChipProps) {
  const total = clusters.reduce((s, c) => s + c.size, 0);
  return (
    <div className="cluster-chips" role="toolbar" aria-label="クラスタで絞り込み">
      <button
        type="button"
        aria-pressed={active === "all"}
        className={`cluster-chip${active === "all" ? " active" : ""}`}
        onClick={() => onSelect("all")}
      >
        すべて <span className="count">{total}</span>
      </button>
      {clusters.map((cluster) => (
        <button
          type="button"
          key={cluster.id}
          aria-pressed={active === cluster.id}
          className={`cluster-chip${active === cluster.id ? " active" : ""}${cluster.misc ? " misc" : ""}`}
          style={{ ["--cluster-color" as string]: clusterColorOf(cluster) }}
          onClick={() => onSelect(active === cluster.id ? "all" : cluster.id)}
          onMouseEnter={() => onHoverCluster?.(cluster.id)}
          onMouseLeave={() => onHoverCluster?.(null)}
          title={cluster.keywords.length > 0 ? `特徴語: ${cluster.keywords.join("、")}` : undefined}
        >
          <span className="dot" aria-hidden="true" />
          {cluster.name} <span className="count">{cluster.size}</span>
        </button>
      ))}
    </div>
  );
}

const GRANULARITY_LABELS: Record<ClusterGranularity, string> = {
  coarse: "粗い",
  standard: "標準",
  fine: "細かい",
};

interface GranularityProps {
  value: ClusterGranularity;
  onChange: (g: ClusterGranularity) => void;
  /** 粒度ごとのクラスタ数(結果があれば表示する) */
  counts?: Partial<Record<ClusterGranularity, number>>;
  size?: "sm" | "md";
}

/** クラスタ粒度のセグメントコントロール。結果は3粒度とも計算済みなので切り替えは即時 */
export function GranularityToggle({ value, onChange, counts, size = "md" }: GranularityProps) {
  return (
    <div className={`segmented ${size}`} role="radiogroup" aria-label="クラスタの粒度">
      {CLUSTER_GRANULARITIES.map((g) => {
        const k = counts?.[g];
        const same = counts !== undefined && g !== "standard" && k === counts.standard;
        return (
          <button
            type="button"
            key={g}
            role="radio"
            aria-checked={value === g}
            className={value === g ? "on" : ""}
            onClick={() => onChange(g)}
            disabled={same}
            title={same ? "これ以上まとまりの良い分け方が見つからなかったため、標準と同じです" : undefined}
          >
            {GRANULARITY_LABELS[g]}
            {k !== undefined && <span className="seg-count">{k}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="banner error" role="alert">
      <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
      <div>{message}</div>
    </div>
  );
}

export function WarningsBanner({ warnings }: { warnings: string[] }) {
  const [open, setOpen] = useState(false);
  if (warnings.length === 0) return null;
  return (
    <div className="banner warnings">
      <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
      <div>
        <span onClick={() => setOpen((v) => !v)}>
          {warnings.length}件の警告があります（部分成功）
          <span className="detail" style={{ marginLeft: 8 }}>
            {open ? "閉じる" : "詳細を見る"}
            {open ? <ChevronUp size={12} style={{ verticalAlign: "middle" }} /> : <ChevronDown size={12} style={{ verticalAlign: "middle" }} />}
          </span>
        </span>
        {open && (
          <ul className="warnings-list">
            {warnings.map((warning, i) => (
              <li key={i}>{warning}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function EmptyState({ guardEnabled = false }: { guardEnabled?: boolean }) {
  return (
    <div className="empty-state">
      <div className="icon-wrap">
        <Newspaper size={28} />
      </div>
      <h3>ニュースを解析しましょう</h3>
      <ol>
        <li>サイドバーにSarashina APIキーを入力します</li>
        <li>読みたいRSSフィードを選びます（変更しなくてもOK）</li>
        <li>必要に応じて「安全判定（Guard）」をONにします（デフォルトはOFF）</li>
        <li>「ニュースを取得・解析」ボタンを押します</li>
      </ol>
      <p style={{ marginTop: 16 }}>
        {guardEnabled
          ? "翻訳・要約・クラスタリングはSarashina APIが自動で行います。安全判定（Guard）がONのため、有害記事を除外します。"
          : "翻訳・要約・クラスタリングはSarashina APIが自動で行います。安全判定（Guard）はOFFのため、有害な記事が表示される可能性があります。"}
      </p>
    </div>
  );
}

export function LoadingGrid({ count = 6 }: { count?: number }) {
  return (
    <div className="skeleton-grid" aria-label="読み込み中">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton-card">
          <div className="skeleton" style={{ width: 80, height: 18 }} />
          <div className="skeleton" style={{ width: "90%", height: 16 }} />
          <div className="skeleton" style={{ width: "75%", height: 16 }} />
          <div className="skeleton" style={{ flex: 1 }} />
          <div className="skeleton" style={{ width: "40%", height: 12 }} />
        </div>
      ))}
    </div>
  );
}

const PHASE_LABELS: Record<AnalyzePhase, string> = {
  feed: "フィード取得",
  articles: "記事処理",
  clustering: "クラスタリング",
  rerank: "リランク",
  done: "完了",
};

/**
 * 実処理イベントに連動した進捗パネル。
 * パーセント・現在フェーズ・guard完了数/記事完了数はサーバーから届いた実イベントの値。
 */
export function ProgressPanel({
  progress,
  onCancel,
}: {
  /** nullは接続中(まだ進捗イベントが届いていない) */
  progress: AnalyzeProgressEvent | null;
  onCancel?: () => void;
}) {
  const cancel = onCancel && (
    <button type="button" className="cancel-btn" onClick={onCancel}>
      中止
    </button>
  );
  if (progress === null) {
    return (
      <div className="progress-panel" aria-live="polite">
        <div className="progress-head">
          <span className="progress-phase">
            <Loader2 size={13} className="spin" aria-hidden="true" />
            接続中…
          </span>
          {cancel}
        </div>
        <div className="progress-bar" role="progressbar" aria-label="解析の進捗" aria-valuemin={0} aria-valuemax={100}>
          <div className="progress-bar-fill indeterminate" style={{ width: "100%" }} />
        </div>
        <p className="progress-message">サーバーに接続しています…</p>
      </div>
    );
  }
  const hasTotal = progress.totalArticles > 0;
  return (
    <div className="progress-panel" aria-live="polite">
      <div className="progress-head">
        <span className="progress-phase">
          <Loader2 size={13} className="spin" aria-hidden="true" />
          {PHASE_LABELS[progress.phase]}
        </span>
        <span className="progress-percent">{progress.percent}%</span>
        {cancel}
      </div>
      <div
        className="progress-bar"
        role="progressbar"
        aria-label="解析の進捗"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.percent}
      >
        <div className="progress-bar-fill" style={{ width: `${progress.percent}%` }} />
      </div>
      <p className="progress-message">{progress.message}</p>
      {hasTotal && (
        <div className="progress-counters">
          {progress.guardEnabled ? (
            <span className="progress-counter">
              安全判定 {Math.min(progress.guardDone, progress.totalArticles)}/{progress.totalArticles} 件
            </span>
          ) : (
            <span className="progress-counter">安全判定 OFF（Guard呼び出しなし）</span>
          )}
          <span className="progress-counter">
            記事処理 {Math.min(progress.articlesDone, progress.totalArticles)}/{progress.totalArticles} 件
          </span>
        </div>
      )}
    </div>
  );
}
