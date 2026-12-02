"use client";

import { Database, Info, Menu, ShieldCheck, ShieldOff, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_FEED_URLS, isLegacyDefaultFeedText } from "@/lib/constants";
import { DEFAULT_CLUSTER_GRANULARITY, DEFAULT_MAX_ARTICLES } from "@/lib/validation";
import { readAnalyzeStream } from "@/lib/analyze-stream";
import { ArticleCard } from "@/components/ArticleCard";
import { ClusterMap } from "@/components/ClusterMap";
import { ClusterSections } from "@/components/ClusterSections";
import { SettingsSidebar, type SettingsState } from "@/components/SettingsSidebar";
import {
  ClusterChips,
  EmptyState,
  ErrorBanner,
  GranularityToggle,
  LoadingGrid,
  ProgressPanel,
  WarningsBanner,
} from "@/components/StatusViews";
import {
  CLUSTER_GRANULARITIES,
  type AnalyzeProgressEvent,
  type AnalyzeResult,
  type ArticleView,
  type ClusterGranularity,
} from "@/lib/types";

const URLS_STORAGE_KEY = "sarashina-rss-reader:urls";
const SETTINGS_STORAGE_KEY = "sarashina-rss-reader:settings";

interface PersistedSettings {
  urlsText?: string;
  maxItems?: number;
  clusterGranularity?: ClusterGranularity;
  query?: string;
  voice?: string;
  speed?: number;
  /** 旧保存値には存在しないため、無い場合はデフォルト(OFF)になる */
  guardEnabled?: boolean;
}

function loadPersisted(): PersistedSettings {
  if (typeof window === "undefined") return {};
  try {
    const rawUrls = window.localStorage.getItem(URLS_STORAGE_KEY);
    const rawSettings = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    // 旧デフォルトと完全一致する保存値だけ新デフォルトへ移行する(カスタマイズ済みURLは尊重)
    const urlsText =
      rawUrls !== null
        ? isLegacyDefaultFeedText(rawUrls)
          ? DEFAULT_FEED_URLS.join("\n")
          : rawUrls
        : undefined;
    return {
      ...(rawSettings ? (JSON.parse(rawSettings) as PersistedSettings) : {}),
      ...(urlsText !== undefined ? { urlsText } : {}),
    };
  } catch {
    return {};
  }
}

function isGranularity(value: unknown): value is ClusterGranularity {
  return typeof value === "string" && (CLUSTER_GRANULARITIES as readonly string[]).includes(value);
}

export default function Home() {
  const [settings, setSettings] = useState<SettingsState>({
    apiKey: "",
    urlsText: DEFAULT_FEED_URLS.join("\n"),
    maxItems: DEFAULT_MAX_ARTICLES,
    clusterGranularity: DEFAULT_CLUSTER_GRANULARITY,
    query: "最新の注目ニュース",
    voice: "ja_f_1",
    speed: 1,
    guardEnabled: false,
  });
  const [restored, setRestored] = useState(false);
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [progress, setProgress] = useState<AnalyzeProgressEvent | null>(null);
  /** 段階描画用。各記事の処理完了順に届く暫定カード(最終result到着で破棄) */
  const [previews, setPreviews] = useState<ArticleView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeCluster, setActiveCluster] = useState<number | "all">("all");
  /** カードとマップの点で連動するホバー中の記事ID */
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredCluster, setHoveredCluster] = useState<number | null>(null);
  /** マップから移動してきた記事(折りたたみ展開とハイライト用) */
  const [revealId, setRevealId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // 秘密でない設定のみlocalStorageに保存する(APIキーは対象外)
  useEffect(() => {
    const persisted = loadPersisted();
    setSettings((prev) => ({
      ...prev,
      ...(persisted.urlsText !== undefined ? { urlsText: persisted.urlsText } : {}),
      ...(persisted.maxItems !== undefined ? { maxItems: persisted.maxItems } : {}),
      // 旧バージョンの類似度閾値は保存されていても無視し、粒度の既定値(標準)を使う
      ...(isGranularity(persisted.clusterGranularity) ? { clusterGranularity: persisted.clusterGranularity } : {}),
      ...(persisted.query !== undefined ? { query: persisted.query } : {}),
      ...(persisted.voice !== undefined ? { voice: persisted.voice } : {}),
      ...(persisted.speed !== undefined ? { speed: persisted.speed } : {}),
      // 旧保存値には無いため、保存済みの値が無ければOFFのまま
      ...(persisted.guardEnabled !== undefined ? { guardEnabled: persisted.guardEnabled } : {}),
    }));
    setRestored(true);
  }, []);

  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem(URLS_STORAGE_KEY, settings.urlsText);
      window.localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          maxItems: settings.maxItems,
          clusterGranularity: settings.clusterGranularity,
          query: settings.query,
          voice: settings.voice,
          speed: settings.speed,
          guardEnabled: settings.guardEnabled,
        })
      );
    } catch {
      // プライベートブラウズ等で保存できなくても動作には影響しない
    }
  }, [restored, settings]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const updateSettings = (patch: Partial<SettingsState>) => setSettings((prev) => ({ ...prev, ...patch }));

  const cancel = () => abortRef.current?.abort();

  const analyze = async () => {
    const apiKey = settings.apiKey.trim();
    if (!apiKey || loading) return;
    // 前の解析が残っていれば中断する(サーバー側のAPI呼び出しも止まる)
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    setProgress(null);
    setPreviews([]);
    try {
      const urls = settings.urlsText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .slice(0, 5);
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/x-ndjson",
          "x-sarashina-api-key": apiKey,
        },
        body: JSON.stringify({
          urls,
          query: settings.query.trim() || undefined,
          maxItems: settings.maxItems,
          clusterGranularity: settings.clusterGranularity,
          guardEnabled: settings.guardEnabled,
        }),
        signal: controller.signal,
      });
      // NDJSONストリーム(進捗+プレビュー) / 通常JSON(旧動作)のどちらでも読める
      const outcome = await readAnalyzeStream(
        res,
        (event) => setProgress(event),
        // 段階描画: 完成した記事から暫定カードとして表示する
        (article) => setPreviews((prev) => [...prev, article])
      );
      if (controller.signal.aborted) return;
      if (outcome.error) {
        throw new Error(outcome.error);
      }
      if (!outcome.result) throw new Error("応答の解析に失敗しました。");
      setResult(outcome.result);
      setActiveCluster("all");
      setRevealId(null);
    } catch (err) {
      if (controller.signal.aborted) {
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : "解析に失敗しました。");
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
        setProgress(null);
        setPreviews([]);
      }
    }
  };

  const granularity = settings.clusterGranularity;
  const clustering = result?.clusterings?.[granularity] ?? null;

  const changeGranularity = (g: ClusterGranularity) => updateSettings({ clusterGranularity: g });

  // クラスタIDは粒度ごとに別物なので、どこから粒度を変えても(マップ上/サイドバー)絞り込みとホバーを解除する
  useEffect(() => {
    setActiveCluster("all");
    setHoveredId(null);
    setHoveredCluster(null);
    setRevealId(null);
  }, [settings.clusterGranularity]);

  const selectCluster = useCallback((id: number | "all") => {
    setActiveCluster(id);
    setRevealId(null);
  }, []);

  // マップの「カードへ移動」: 絞り込みで隠れていれば解除し、折りたたみを開いてからスクロール
  const locateArticle = useCallback(
    (id: string) => {
      if (!clustering) return;
      const clusterId = clustering.assignments[id];
      if (activeCluster !== "all" && activeCluster !== clusterId) setActiveCluster("all");
      setRevealId(id);
      setHoveredId(id);
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      // 展開・再描画を待ってからスクロールする
      window.setTimeout(() => {
        const el = document.getElementById(`article-${id}`);
        if (!el) return;
        el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
        el.classList.remove("flash");
        void el.getBoundingClientRect();
        el.classList.add("flash");
      }, 60);
    },
    [clustering, activeCluster]
  );

  const translatedCount = result?.articles.filter((a) => a.translated).length ?? 0;
  const granularityCounts = useMemo(
    () =>
      result?.clusterings
        ? {
            coarse: result.clusterings.coarse.k,
            standard: result.clusterings.standard.k,
            fine: result.clusterings.fine.k,
          }
        : undefined,
    [result]
  );

  return (
    <div className="app">
      {sidebarOpen && (
        <button className="sidebar-scrim" aria-label="設定を閉じる" onClick={() => setSidebarOpen(false)} />
      )}
      <SettingsSidebar
        settings={settings}
        onChange={updateSettings}
        onAnalyze={() => {
          void analyze();
          setSidebarOpen(false);
        }}
        loading={loading}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      <main className="main">
        <div className="topbar">
          <button className="menu-btn" aria-label="設定を開く" onClick={() => setSidebarOpen(true)}>
            <Menu size={18} />
          </button>
          <h2>今日のニュース</h2>
          {result && (
            <div className="stats">
              <span
                className="stat-chip"
                title={result.guardEnabled ? "全記事をGuardで安全判定しました" : "安全判定はOFFのため実行していません"}
              >
                {result.guardEnabled ? <ShieldCheck size={12} /> : <ShieldOff size={12} />}
                安全判定 {result.guardEnabled ? "ON" : "OFF"}
              </span>
              {result.guardEnabled && result.excludedHarmful > 0 && (
                <span className="stat-chip excluded" title="ガード判定で除外された記事">
                  <ShieldCheck size={12} />
                  有害除外 {result.excludedHarmful}件
                </span>
              )}
              {translatedCount > 0 && (
                <span className="stat-chip" title="英語記事を日本語に翻訳">
                  <Sparkles size={12} />
                  翻訳 {translatedCount}件
                </span>
              )}
              {result.cachedArticles > 0 && (
                <span
                  className="stat-chip"
                  title="前回の解析結果を再利用し、翻訳・要約・埋め込みのAPI呼び出しを省略した記事数"
                >
                  <Database size={12} />
                  キャッシュ再利用 {result.cachedArticles}件
                </span>
              )}
            </div>
          )}
        </div>

        {error && <ErrorBanner message={error} />}
        {result && !loading && <WarningsBanner warnings={result.warnings} />}

        {loading ? (
          <>
            <ProgressPanel progress={progress} onCancel={cancel} />
            {/* 段階描画: 処理が済んだ記事から暫定カードを表示し、残りだけ骨格にする */}
            {previews.length > 0 && (
              <>
                <div className="preview-head" aria-live="polite">
                  完了した記事（{previews.length}件・クラスタとマップは全記事の完了後に表示します）
                </div>
                <div className="article-grid">
                  {previews.map((article) => (
                    <ArticleCard
                      key={article.id}
                      article={article}
                      apiKey={settings.apiKey.trim()}
                      voice={settings.voice}
                      speed={settings.speed}
                    />
                  ))}
                </div>
              </>
            )}
            <LoadingGrid count={previews.length > 0 ? 2 : settings.maxItems > 12 ? 6 : 4} />
          </>
        ) : result === null ? (
          <EmptyState guardEnabled={settings.guardEnabled} />
        ) : result.articles.length === 0 || !clustering ? (
          <div className="empty-state">
            <h3>表示できる記事がありません</h3>
            <p>
              {result.guardEnabled
                ? "有害と判定された記事が除外されたか、フィードに記事がありませんでした。"
                : "フィードに記事がありませんでした。別のURLを試してください。"}
            </p>
          </div>
        ) : (
          <div className="results-layout">
            <aside className="map-panel" aria-label="クラスターマップ">
              <div className="map-panel-head">
                <div>
                  <h3>トピックマップ</h3>
                  <p className="map-panel-sub">
                    {result.articles.length}件 → {clustering.k}トピック
                    {clustering.silhouette !== null && (
                      <span
                        className="quality"
                        title="分かれ方の良さの指標(-1〜1、高いほど良い)。「標準」はこの値が最大になるクラスタ数です。"
                      >
                        <Info size={11} /> シルエット {clustering.silhouette.toFixed(2)}
                      </span>
                    )}
                  </p>
                </div>
                <GranularityToggle value={granularity} onChange={changeGranularity} counts={granularityCounts} size="sm" />
              </div>
              <ClusterMap
                articles={result.articles}
                clustering={clustering}
                active={activeCluster}
                onSelect={selectCluster}
                hoveredId={hoveredId}
                onHover={setHoveredId}
                hoveredCluster={hoveredCluster}
                onLocate={locateArticle}
              />
              <ClusterChips
                clusters={clustering.clusters}
                active={activeCluster}
                onSelect={selectCluster}
                onHoverCluster={setHoveredCluster}
              />
            </aside>

            <div className="results-list">
              <ClusterSections
                articles={result.articles}
                clustering={clustering}
                active={activeCluster}
                onSelect={selectCluster}
                hoveredId={hoveredId}
                onHover={setHoveredId}
                apiKey={settings.apiKey.trim()}
                voice={settings.voice}
                speed={settings.speed}
                revealId={revealId}
              />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
