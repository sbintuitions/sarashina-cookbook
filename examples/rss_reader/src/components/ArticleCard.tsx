"use client";

import { ExternalLink, Languages, Loader2, Star, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ArticleView } from "@/lib/types";

interface Props {
  article: ArticleView;
  apiKey: string;
  voice: string;
  speed: number;
  /** 所属クラスタの色(CSSの色値またはvar())。無ければアクセント色 */
  color?: string;
  /**
   * - default: グリッド用の標準カード(プレビュー表示)
   * - lead: クラスタの代表記事として大きく見せるカード
   * - compact: クラスタ内の関連記事として1行見出し+2行要約で詰めて見せる行
   */
  variant?: "default" | "lead" | "compact";
  /** クラスタの代表記事(メドイド)なら「代表記事」バッジを出す */
  representative?: boolean;
  /** マップでホバー中の点と連動して強調する */
  linked?: boolean;
  onHoverChange?: (hovering: boolean) => void;
}

export function formatPublished(iso: string | null): string {
  if (!iso) return "日時不明";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "日時不明";
  const diffMs = Date.now() - t;
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 1) return "1時間以内";
  if (hours < 24) return `${hours}時間前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}日前`;
  return new Date(t).toLocaleDateString("ja-JP");
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function ArticleCard({
  article,
  apiKey,
  voice,
  speed,
  color,
  variant = "default",
  representative = false,
  linked = false,
  onHoverChange,
}: Props) {
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Blob URLの後始末(置き換え時・アンマウント時)
  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  const handleSpeak = async () => {
    if (!apiKey || speaking) return;
    setSpeaking(true);
    setSpeechError(null);
    try {
      const res = await fetch("/api/speech", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-sarashina-api-key": apiKey,
        },
        body: JSON.stringify({ text: article.summary, voice, speed }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? `音声の生成に失敗しました (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      setAudioUrl(URL.createObjectURL(blob));
      requestAnimationFrame(() => {
        audioRef.current?.play().catch(() => {
          // 自動再生がブロックされた場合はプレイヤーの再生ボタンで開始してもらう
        });
      });
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : "音声の生成に失敗しました。");
    } finally {
      setSpeaking(false);
    }
  };

  const speakButton = (
    <button
      className={`speak-btn${audioUrl ? " active" : ""}${variant === "compact" ? " icon-only" : ""}`}
      onClick={handleSpeak}
      disabled={speaking || !apiKey}
      title={apiKey ? "要約を読み上げる" : "APIキーを入力すると読み上げできます"}
      aria-label="要約を読み上げる"
    >
      {speaking ? <Loader2 size={13} className="spin" /> : <Volume2 size={13} />}
      {variant !== "compact" && "読み上げ"}
    </button>
  );

  const meta = (
    <div className="card-meta">
      <span title={article.feedTitle}>{article.feedTitle ?? hostOf(article.feedUrl)}</span>
      <span aria-hidden="true">·</span>
      <span>{formatPublished(article.publishedAt)}</span>
      {variant === "compact" && article.translated && (
        <>
          <span aria-hidden="true">·</span>
          <span className="meta-translated">
            <Languages size={11} /> 翻訳
          </span>
        </>
      )}
    </div>
  );

  const hoverProps = onHoverChange
    ? {
        // タッチではホバー状態が残り続けるため、マウス操作のときだけ連動させる
        onPointerEnter: (e: React.PointerEvent) => e.pointerType === "mouse" && onHoverChange(true),
        onPointerLeave: (e: React.PointerEvent) => e.pointerType === "mouse" && onHoverChange(false),
        onFocus: () => onHoverChange(true),
        onBlur: () => onHoverChange(false),
      }
    : {};

  if (variant === "compact") {
    return (
      <article
        id={`article-${article.id}`}
        className={`card card-compact${linked ? " linked" : ""}`}
        style={{ ["--cluster-color" as string]: color ?? "var(--accent)" }}
        {...hoverProps}
      >
        <div className="card-compact-body">
          <h4>
            <a href={article.url} target="_blank" rel="noreferrer">
              {article.title}
            </a>
          </h4>
          <p className="summary">{article.summary}</p>
          {meta}
        </div>
        <div className="card-compact-actions">{speakButton}</div>
        {speechError && <p className="speech-error">{speechError}</p>}
        {audioUrl && <audio ref={audioRef} src={audioUrl} controls className="audio-player" />}
      </article>
    );
  }

  return (
    <article
      id={`article-${article.id}`}
      className={`card${variant === "lead" ? " card-lead" : ""}${linked ? " linked" : ""}`}
      style={{ ["--cluster-color" as string]: color ?? "var(--accent)" }}
      {...hoverProps}
    >
      <div className="card-badges">
        {representative && (
          <span className="badge representative" title="クラスタ内の他の記事と最も内容が近い記事(メドイド)">
            <Star size={11} /> 代表記事
          </span>
        )}
        <span className="badge">{article.category}</span>
        {article.translated && (
          <span className="badge lang">
            <Languages size={11} /> 翻訳済み
          </span>
        )}
      </div>

      <h3>
        <a href={article.url} target="_blank" rel="noreferrer">
          {article.title}
        </a>
      </h3>

      {article.translated && article.sourceTitle && (
        <p className="source-title" title={article.sourceTitle}>
          原題: {article.sourceTitle}
        </p>
      )}

      <p className="summary">{article.summary}</p>

      {article.topics.length > 0 && (
        <div className="topics">
          {article.topics.map((topic) => (
            <span key={topic} className="topic-chip">
              {topic}
            </span>
          ))}
        </div>
      )}

      {meta}

      <div className="card-footer">
        {speakButton}
        <a className="external-link" href={article.url} target="_blank" rel="noreferrer">
          記事を開く <ExternalLink size={12} />
        </a>
      </div>

      {speechError && <p className="speech-error">{speechError}</p>}
      {audioUrl && <audio ref={audioRef} src={audioUrl} controls className="audio-player" />}
    </article>
  );
}
