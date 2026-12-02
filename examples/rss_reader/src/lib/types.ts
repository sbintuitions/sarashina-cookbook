export type Lang = "ja" | "en" | "other";

export interface FeedEntry {
  /** 記事URL(重複排除キー) */
  url: string;
  title: string;
  publishedAt: string | null;
  /** HTMLタグを除去した本文 */
  contentText: string;
  feedUrl: string;
  /** フィードのチャンネル/フィードタイトル(RSS channel.title / Atom feed.title)。旧データでは存在しない */
  feedTitle?: string;
}

/** クライアントに返す記事(埋め込みベクトルは含めない) */
export interface ArticleView {
  id: string;
  url: string;
  /** フィード上の元タイトル */
  sourceTitle: string;
  /** 表示用タイトル(英語記事は翻訳) */
  title: string;
  summary: string;
  category: string;
  topics: string[];
  publishedAt: string | null;
  language: Lang;
  translated: boolean;
  feedUrl: string;
  /** 表示元フィードのタイトル(NHKなら「NHKONEニュース|社会」等)。旧データでは存在しない */
  feedTitle?: string;
  /** 要求された粒度(AnalyzeResult.granularity)でのクラスタID。他の粒度はclusteringsを参照 */
  clusterId: number;
  /** 埋め込みをt-SNE(少数時はPCA)で2次元に配置した座標([-1,1])。埋め込み失敗時はnull */
  projection: { x: number; y: number } | null;
}

/** クラスタの粒度。シルエット係数が最大のkを「標準」とし、それより粗い/細かい中での最良kを併せて返す */
export type ClusterGranularity = "coarse" | "standard" | "fine";

export const CLUSTER_GRANULARITIES: readonly ClusterGranularity[] = ["coarse", "standard", "fine"];

export interface ClusterView {
  id: number;
  name: string;
  /** クラスタを特徴づけるトピック語(c-TF-IDFの上位。最大5語) */
  keywords: string[];
  /** 所属記事数 */
  size: number;
  /**
   * カテゴリ配色のスロット(0〜7)。粒度を切り替えても重なりの大きいクラスタは同じ色を保つ。
   * 「その他の話題」は-1(グレー)
   */
  colorIndex: number;
  /** 1件だけのクラスタや埋め込み失敗記事をまとめた「その他の話題」 */
  misc?: boolean;
  /** クラスタの代表記事(メドイド)のURL。埋め込みが取れたメンバーがいない場合は存在しない */
  mainArticleUrl?: string;
}

/** 1つの粒度でのクラスタリング結果 */
export interface ClusteringView {
  granularity: ClusterGranularity;
  /** 「その他の話題」を除くクラスタ数 */
  k: number;
  /** シルエット係数(-1〜1。高いほどクラスタ内がまとまり、クラスタ間が離れている)。計算不能ならnull */
  silhouette: number | null;
  clusters: ClusterView[];
  /** 記事ID → クラスタID */
  assignments: Record<string, number>;
}

export interface AnalyzeResult {
  /** 興味キーワードのリランク順(キーワードが空なら公開日時の降順) */
  articles: ArticleView[];
  /** 要求された粒度(granularity)のクラスタ。clusterings[granularity].clustersと同じ */
  clusters: ClusterView[];
  /** 要求された粒度。articles[].clusterIdはこの粒度での割当 */
  granularity: ClusterGranularity;
  /** 3粒度すべてのクラスタリング結果(クライアントで即座に切り替えられる) */
  clusterings: Record<ClusterGranularity, ClusteringView>;
  /** マップ座標の計算方法(t-SNE / 記事数が少ないときはPCA) */
  layout: "tsne" | "pca" | "none";
  /** サーバー側キャッシュから再利用した記事数(翻訳・要約・埋め込みのAPI呼び出しを省略) */
  cachedArticles: number;
  /** guardで「有害」と判定され除外された件数(guardEnabled=falseでは常に0) */
  excludedHarmful: number;
  /** 安全判定(Guard)を実行したか。falseはGuard呼び出し自体を行っていない */
  guardEnabled: boolean;
  warnings: string[];
  fetchedAt: string;
}

export interface AnalyzeParams {
  urls: string[];
  query?: string;
  maxItems: number;
  /** 安全判定(Guard)を行うか。省略時はfalse(Guard呼び出し自体を行わない) */
  guardEnabled?: boolean;
  /** クラスタの粒度。省略時は"standard" */
  clusterGranularity?: ClusterGranularity;
}

/** 解析処理の進捗フェーズ */
export type AnalyzePhase = "feed" | "articles" | "clustering" | "rerank" | "done";

/** NDJSONストリームで流す進捗イベント(実処理の完了に連動) */
export interface AnalyzeProgressEvent {
  type: "progress";
  phase: AnalyzePhase;
  /** 単調増加する進捗率(0〜100)。処理段階の重みと実完了数から算出 */
  percent: number;
  /** 実処理の内容を表すメッセージ */
  message: string;
  /** 処理対象の全記事数(フィード取得前は0) */
  totalArticles: number;
  /** guard判定が完了した記事数(guardEnabled=falseでは常に0) */
  guardDone: number;
  /** 記事パイプライン(翻訳・要約・埋め込み含む)が完了した記事数 */
  articlesDone: number;
  /** 安全判定(Guard)を実行しているか。falseはGuard呼び出し自体を行っていない */
  guardEnabled: boolean;
}

/** /api/analyze のNDJSONストリームが返すイベント */
export type AnalyzeStreamEvent =
  | AnalyzeProgressEvent
  | { type: "preview"; article: ArticleView }
  | { type: "result"; result: AnalyzeResult }
  | { type: "error"; error: string; status?: number };
