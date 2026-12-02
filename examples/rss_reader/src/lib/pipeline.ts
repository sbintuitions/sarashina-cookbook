import { articleCacheKey, getCachedArticle, setCachedArticle } from "./article-cache";
import {
  centeredUnitVectors,
  clusterCandidates,
  foldSmallClusters,
  findIsolated,
  gramMatrix,
  medoidOf,
  pickGranularities,
  similarityQuantiles,
  type ClusterCandidate,
} from "./clustering";
import {
  assignColorSlots,
  clusterKeywords,
  inheritColorSlots,
  type ClusterCentroid,
  MISC_CLUSTER_NAME,
  MISC_COLOR_INDEX,
  nameClusters,
} from "./cluster-visuals";
import { embedForClustering } from "./embeddings";
import { parseGuardVerdict, type GuardResult } from "./guard";
import { enrichArticle } from "./nano";
import { layout2D } from "./projection";
import { throwIfAborted } from "./request-context";
import { orderIndicesByScore, rerankAll, RERANK_DOC_MAX_CHARS } from "./rerank";
import { fetchFeed, selectArticles } from "./rss";
import { chatCompletion, rerankScores, SarashinaApiError } from "./sarashina";
import { detectLanguage, normalizeWhitespace, truncateByChars } from "./text";
import { translateContentToJa, translateTitleToJa } from "./translate";
import type {
  AnalyzeParams,
  AnalyzePhase,
  AnalyzeProgressEvent,
  AnalyzeResult,
  ArticleView,
  ClusterGranularity,
  ClusteringView,
  ClusterView,
  FeedEntry,
  Lang,
} from "./types";

interface WorkingArticle {
  url: string;
  sourceTitle: string;
  displayTitle: string;
  summary: string;
  category: string;
  topics: string[];
  publishedAt: string | null;
  language: Lang;
  translated: boolean;
  feedUrl: string;
  /** 表示元フィードのタイトル(entryから引き継ぐ。取得できなかったフィードでは無い) */
  feedTitle?: string;
  /** クラスタリング用の埋め込みベクトル(応答には含めない)。取得失敗時はnull */
  embedding: number[] | null;
}

type ProcessOutcome =
  | { ok: true; article: WorkingArticle }
  | { ok: false; reason: "harmful" | "guard-failed" };

/** guardの判定に使うテキストの上限(高速化のため短めに切り詰める) */
const GUARD_INPUT_MAX_CHARS = 1_000;
/** Guard有効時にこの件数以上を処理する場合は遅くなる可能性の警告を出す */
const GUARD_SLOW_ARTICLE_COUNT = 24;
/** 埋め込み入力として使う要約/本文の上限 */
const FALLBACK_SUMMARY_CHARS = 200;

/** 進捗率の段階別重み(合計100)。実完了数に比例して区間内を進む */
const PHASE_WEIGHTS: Record<Exclude<AnalyzePhase, "done">, number> = {
  feed: 10,
  articles: 70,
  rerank: 8,
  clustering: 12,
};

export type ProgressCallback = (event: AnalyzeProgressEvent) => void;
/** 1記事分の処理が済み次第、最終resultに先立って受け取る暫定表示用コールバック */
export type PreviewCallback = (article: ArticleView) => void;

/**
 * 進捗コールバックを集計するカウンタ。並列に走る記事パイプラインが
 * guard完了・記事完了を報告し、処理段階と実完了数から単調増加するpercentを算出する。
 */
interface ProgressTracker {
  /** feedフェーズ終了時に総記事数を確定させる */
  setTotal(total: number): void;
  /** guard判定1件完了(記事パイプラインは継続中の可能性がある) */
  guardDone(): void;
  /** 記事1件のパイプライン完了 */
  articleDone(): void;
  /** 指定フェーズの実処理完了を報告(メッセージはpercent進行に連動して出す) */
  phase(phase: Exclude<AnalyzePhase, "articles" | "done">, message: string): void;
  /** 完了(percent=100) */
  finish(): void;
}

function createProgressTracker(onProgress?: ProgressCallback, guardEnabled = false): ProgressTracker {
  if (!onProgress) {
    const noop = () => {};
    return {
      setTotal: noop,
      guardDone: noop,
      articleDone: noop,
      phase: noop,
      finish: noop,
    };
  }

  let lastPercent = 0;
  let total = 0;
  let guardCount = 0;
  let articleCount = 0;

  const emit = (phase: AnalyzePhase, message: string, percent: number) => {
    // percentは常に単調増加(段階の重みと実完了数から算出)
    lastPercent = Math.max(lastPercent, Math.min(100, Math.round(percent)));
    onProgress({
      type: "progress",
      phase,
      percent: lastPercent,
      message,
      totalArticles: total,
      guardDone: guardCount,
      articlesDone: articleCount,
      guardEnabled,
    });
  };

  const articlePercent = () =>
    PHASE_WEIGHTS.feed +
    (total > 0 ? (articleCount / total) * PHASE_WEIGHTS.articles : PHASE_WEIGHTS.articles);

  return {
    setTotal(nextTotal) {
      total = nextTotal;
    },
    guardDone() {
      guardCount++;
      emit("articles", `安全判定 ${guardCount}/${total} 件完了`, articlePercent());
    },
    articleDone() {
      articleCount++;
      emit("articles", `記事処理 ${articleCount}/${total} 件完了`, articlePercent());
    },
    phase(phase, message) {
      // 各フェーズの開始点 = それより前のフェーズの重みの合計。
      // 記事処理の実完了でpercentが先に進んでいる場合もemit内のmaxで単調性を保つ
      const percent =
        phase === "feed"
          ? PHASE_WEIGHTS.feed
          : phase === "rerank"
            ? PHASE_WEIGHTS.feed + PHASE_WEIGHTS.articles
            : PHASE_WEIGHTS.feed + PHASE_WEIGHTS.articles + PHASE_WEIGHTS.rerank;
      emit(phase, message, percent);
    },
    finish() {
      emit("done", "解析が完了しました", 100);
    },
  };
}

/**
 * RSS取得から要約・埋め込み・クラスタリング・リランクまでを実行する。
 * [guard(ON時)] → 要約(nano) → 埋め込みを記事ごとの1本のパイプラインとして全記事並列で実行し、
 * 後段のAPI処理が他記事のguard待ちとオーバーラップする。
 * guardEnabled=false(デフォルト)のときはsarashina3-guardを1回も呼ばず全記事を処理する。
 * 英語記事はタイトル翻訳(Translate API)と、英語原文からのnano要約を並列実行する。
 * 1記事の失敗は警告として記録して部分成功を返すが、認証エラー(401/403)のみ即座に伝播する。
 * onProgressを渡すと実処理の完了に連動した進捗イベントを逐次通知する。
 * onPreviewを渡すと各記事のパイプライン完了時に暫定表示用のArticleViewを逐次通知する
 * (クラスタ割当・投影座標は未確定の仮値。埋め込みは含まない)。
 */
export async function runAnalyze(
  apiKey: string,
  params: AnalyzeParams,
  onProgress?: ProgressCallback,
  onPreview?: PreviewCallback
): Promise<AnalyzeResult> {
  const guardEnabled = params.guardEnabled ?? false;
  const progress = createProgressTracker(onProgress, guardEnabled);
  const warnings: string[] = [];

  // 1. フィード取得(全フィードを並列)
  const feedResults = await Promise.allSettled(params.urls.map((url) => fetchFeed(url)));
  const entries: FeedEntry[] = [];
  feedResults.forEach((result) => {
    if (result.status === "fulfilled") {
      entries.push(...result.value);
    } else {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      warnings.push(reason);
    }
  });
  if (entries.length === 0) {
    progress.finish();
    const granularity = params.clusterGranularity ?? "standard";
    const empty = (g: ClusterGranularity): ClusteringView => ({
      granularity: g,
      k: 0,
      silhouette: null,
      clusters: [],
      assignments: {},
    });
    return {
      articles: [],
      clusters: [],
      granularity,
      clusterings: { coarse: empty("coarse"), standard: empty("standard"), fine: empty("fine") },
      layout: "none",
      cachedArticles: 0,
      excludedHarmful: 0,
      guardEnabled,
      warnings: warnings.length > 0 ? warnings : ["フィードから記事を取得できませんでした。"],
      fetchedAt: new Date().toISOString(),
    };
  }

  // 2. 公開日時降順・URL重複排除・件数制限
  const selected = selectArticles(entries, params.maxItems);
  progress.setTotal(selected.length);
  progress.phase("feed", `RSSフィードから ${selected.length} 件の記事を取得しました`);
  // Guardは6 RPMのため大量件数ではレート制限待ちが繰り返され、完了まで長くかかる。
  // 処理開始前に1回だけ警告する(重複させて表示しない)
  if (guardEnabled && selected.length >= GUARD_SLOW_ARTICLE_COUNT) {
    warnings.push(
      `安全判定が有効なまま ${selected.length} 件の記事を処理します。Guardのレート制限により処理が遅くなるおそれがあります。`
    );
  }

  // 3. 記事ごとのパイプライン([guard] → 要約 → 埋め込み)を全記事並列実行
  //    警告なしで完了した記事はキャッシュし、再解析時はAPIを呼ばずに再利用する
  let cachedArticles = 0;
  const outcomes = await Promise.all(
    selected.map(async (entry) => {
      const cacheKey = articleCacheKey({
        apiKey,
        guardEnabled,
        url: entry.url,
        title: entry.title,
        content: entry.contentText,
      });
      let outcome = getCachedArticle<ProcessOutcome>(cacheKey);
      if (outcome) {
        cachedArticles++;
        // API結果を再利用しても、ソースの表示名・日時は今回取得したFeedEntryを優先する
        if (outcome.ok) {
          outcome = {
            ...outcome,
            article: {
              ...outcome.article,
              url: entry.url,
              sourceTitle: entry.title,
              publishedAt: entry.publishedAt,
              feedUrl: entry.feedUrl,
              feedTitle: entry.feedTitle,
            },
          };
        }
        if (guardEnabled) progress.guardDone();
      } else {
        const local: string[] = [];
        outcome = await processArticle(apiKey, entry, local, progress, guardEnabled);
        warnings.push(...local);
        if (local.length === 0) setCachedArticle(cacheKey, outcome);
      }
      // 有害除外・guard失敗も含む「1記事分の処理完了」として集計する
      progress.articleDone();
      // 段階描画(プレビュー): 完成した記事から最終resultに先立って通知する。
      // Guard除外された記事は出さない。クラスタ割当・配置は全記事完了後の最終resultで確定する
      if (outcome.ok && onPreview) {
        onPreview(previewView(outcome.article));
      }
      return outcome;
    })
  );
  throwIfAborted();

  const excludedHarmful = outcomes.filter((o) => !o.ok && o.reason === "harmful").length;
  const working = outcomes.filter((o): o is { ok: true; article: WorkingArticle } => o.ok).map((o) => o.article);

  // 4. 表示順: 興味キーワードがあればリランク順、無ければ公開日時の降順。
  //    クラスタごとのまとまりはクライアントが粒度に応じてセクション表示する
  const query = normalizeWhitespace(params.query ?? "");
  let finalOrder = working.map((_, i) => i).sort((a, b) => dateKey(working[b]) - dateKey(working[a]));
  if (query && working.length > 0) {
    progress.phase("rerank", `「${query}」でリランクしています…`);
    finalOrder = await rerankWithQuery(apiKey, query, working, warnings, finalOrder);
    progress.phase("rerank", "リランクによる並べ替えが完了しました");
  }
  const ordered = finalOrder.map((i) => working[i]);
  const ids = ordered.map((_, index) => `a${index + 1}`);

  // 5. クラスタリングと2次元配置(埋め込みに成功した記事のみ対象)
  const granularity = params.clusterGranularity ?? "standard";
  const analysis = clusterArticles(ordered);
  const clusterings = buildClusterings(ordered, ids, analysis);
  progress.phase(
    "clustering",
    analysis.embedded.length > 0
      ? `クラスタリングが完了しました (${analysis.embedded.length} 件 / 標準 ${clusterings.standard.k} クラスタ)`
      : "クラスタリングをスキップしました (埋め込みを生成できた記事がありません)"
  );

  const assigned = clusterings[granularity].assignments;
  const articles: ArticleView[] = ordered.map((w, index) => ({
    id: ids[index],
    url: w.url,
    sourceTitle: w.sourceTitle,
    title: w.displayTitle,
    summary: w.summary,
    category: w.category,
    topics: w.topics,
    publishedAt: w.publishedAt,
    language: w.language,
    translated: w.translated,
    feedUrl: w.feedUrl,
    feedTitle: w.feedTitle,
    clusterId: assigned[ids[index]],
    projection: analysis.projection.get(index) ?? null,
  }));

  progress.finish();

  return {
    articles,
    clusters: clusterings[granularity].clusters,
    granularity,
    clusterings,
    layout: analysis.layout,
    cachedArticles,
    excludedHarmful,
    guardEnabled,
    warnings,
    fetchedAt: new Date().toISOString(),
  };
}

interface ClusterAnalysis {
  /** 埋め込みに成功した記事のorderedでのインデックス */
  embedded: number[];
  /** 中心化済み単位ベクトルのGram行列(embedded順) */
  gram: number[][];
  /** 粒度ごとの候補(embedded順の割当) */
  picks: Record<ClusterGranularity, ClusterCandidate> | null;
  /** orderedインデックス → 2次元座標 */
  projection: Map<number, { x: number; y: number }>;
  layout: AnalyzeResult["layout"];
}

/** 埋め込みを中心化してクラスタ候補(3粒度)と2次元配置を求める */
function clusterArticles(ordered: WorkingArticle[]): ClusterAnalysis {
  const embedded = ordered.flatMap((w, i) => (w.embedding ? [i] : []));
  const projection = new Map<number, { x: number; y: number }>();
  if (embedded.length === 0) return { embedded, gram: [], picks: null, projection, layout: "none" };

  const gram = gramMatrix(centeredUnitVectors(embedded.map((i) => ordered[i].embedding as number[])));
  // 孤立点(どの記事とも似ていない記事)を先に除き、残りでk選択・クラスタリングする。
  // 孤立点込みでシルエット係数を計算すると、表示する分割(孤立点は「その他」)と指標がずれるため
  const isolated = findIsolated(gram);
  const core = gram.flatMap((_, i) => (isolated[i] ? [] : [i]));
  const coreGram = core.map((i) => core.map((j) => gram[i][j]));
  const candidates = clusterCandidates(coreGram);
  const corePicks = pickGranularities(candidates);
  const expand = (c: ClusterCandidate): ClusterCandidate => {
    const full = new Array<number>(gram.length).fill(-1);
    core.forEach((gi, ci) => {
      full[gi] = c.assignments[ci];
    });
    return { ...c, assignments: full };
  };
  const picks = {
    coarse: expand(corePicks.coarse),
    standard: expand(corePicks.standard),
    fine: expand(corePicks.fine),
  };
  const layout = layout2D(gram);
  embedded.forEach((orderedIndex, i) => projection.set(orderedIndex, layout.points[i]));

  if (process.env.NODE_ENV === "development") {
    // 開発時の診断: 中心化後の類似度分布とk候補ごとのシルエット係数
    const [p10, p50, p90] = similarityQuantiles(gram).map((v) => v.toFixed(3));
    console.info(
      `[cluster] n=${embedded.length} isolated=${embedded.length - core.length} cos(p10/p50/p90)=${p10}/${p50}/${p90} ` +
        candidates.map((c) => `k=${c.k}:${c.silhouette?.toFixed(3) ?? "-"}`).join(" ") +
        ` → coarse=${picks.coarse.k} standard=${picks.standard.k} fine=${picks.fine.k}`
    );
  }
  return { embedded, gram, picks, projection, layout: layout.method };
}

/**
 * 3粒度それぞれのクラスタ(名前・特徴語・代表記事・色スロット)と記事ID→クラスタIDの割当を作る。
 * どの記事とも似ていない孤立点(findIsolated)・1件だけのクラスタ・
 * 埋め込み失敗記事は「その他の話題」にまとめる。
 * 色スロットは標準粒度をサイズ順に0..k-1とし、他の粒度は重なりの大きいクラスタの色を引き継ぐ。
 */
function buildClusterings(
  ordered: WorkingArticle[],
  ids: string[],
  analysis: ClusterAnalysis
): Record<ClusterGranularity, ClusteringView> {
  // orderedインデックスごとのクラスタID(-1 = その他)
  const folded = {} as Record<ClusterGranularity, { assignments: number[]; clusterCount: number }>;
  const granularities: ClusterGranularity[] = ["standard", "coarse", "fine"];
  for (const g of granularities) {
    const raw = new Array<number>(ordered.length).fill(-1);
    if (analysis.picks) {
      const { assignments } = foldSmallClusters(analysis.picks[g].assignments);
      analysis.embedded.forEach((orderedIndex, i) => {
        raw[orderedIndex] = assignments[i];
      });
    }
    folded[g] = { assignments: raw, clusterCount: Math.max(-1, ...raw) + 1 };
  }

  // 色スロット: 標準粒度は2次元配置で近いクラスタ同士が見分けやすい色になるよう割り当て、
  // 他の粒度は重なりの大きい標準クラスタの色を引き継いだうえで、残りを同じ基準で埋める
  const centroidsOf = (g: ClusterGranularity): ClusterCentroid[] =>
    Array.from({ length: folded[g].clusterCount }, (_, c) => {
      const pts = folded[g].assignments.flatMap((a, i) => {
        const p = analysis.projection.get(i);
        return a === c && p ? [p] : [];
      });
      const x = pts.reduce((s, p) => s + p.x, 0) / Math.max(1, pts.length);
      const y = pts.reduce((s, p) => s + p.y, 0) / Math.max(1, pts.length);
      return { id: c, x, y };
    });
  const standardSlots = assignColorSlots(centroidsOf("standard"));
  const inherit = (g: ClusterGranularity) =>
    assignColorSlots(
      centroidsOf(g),
      inheritColorSlots(
        folded.standard.assignments,
        standardSlots,
        folded[g].assignments,
        folded[g].clusterCount,
        false
      )
    );
  const slots: Record<ClusterGranularity, Map<number, number>> = {
    standard: standardSlots,
    coarse: inherit("coarse"),
    fine: inherit("fine"),
  };

  // gramの行インデックス(embedded内の位置)
  const gramIndex = new Map(analysis.embedded.map((orderedIndex, i) => [orderedIndex, i]));

  const build = (g: ClusterGranularity): ClusteringView => {
    const { assignments: raw, clusterCount } = folded[g];
    const miscMembers = raw.flatMap((c, i) => (c < 0 ? [i] : []));
    const groups = Array.from({ length: clusterCount }, (_, c) => raw.flatMap((a, i) => (a === c ? [i] : [])));
    const keywords = clusterKeywords(groups.map((members) => members.map((i) => ordered[i].topics)));
    const fallbacks = groups.map((members) => categoryName(members.map((i) => ordered[i])));
    const names = nameClusters(keywords, fallbacks);

    const clusters: ClusterView[] = groups.map((members, c) => {
      const medoid = medoidOf(
        analysis.gram,
        members.flatMap((i) => (gramIndex.has(i) ? [gramIndex.get(i)!] : []))
      );
      return {
        id: c,
        name: names[c],
        keywords: keywords[c],
        size: members.length,
        colorIndex: slots[g].get(c) ?? MISC_COLOR_INDEX,
        mainArticleUrl: medoid !== undefined ? ordered[analysis.embedded[medoid]].url : undefined,
      };
    });
    const miscId = clusterCount;
    if (miscMembers.length > 0) {
      clusters.push({
        id: miscId,
        name: MISC_CLUSTER_NAME,
        keywords: clusterKeywords([miscMembers.map((i) => ordered[i].topics)])[0],
        size: miscMembers.length,
        colorIndex: MISC_COLOR_INDEX,
        misc: true,
      });
    }
    const assignments: Record<string, number> = {};
    raw.forEach((c, i) => {
      assignments[ids[i]] = c < 0 ? miscId : c;
    });
    const pick = analysis.picks?.[g];
    return {
      granularity: g,
      k: clusterCount,
      silhouette: pick?.silhouette != null ? Math.round(pick.silhouette * 1000) / 1000 : null,
      clusters,
      assignments,
    };
  };

  return { coarse: build("coarse"), standard: build("standard"), fine: build("fine") };
}

/** 特徴語が無いクラスタの名前(「その他」以外のカテゴリ上位2つ) */
function categoryName(members: WorkingArticle[]): string {
  const freq = new Map<string, number>();
  for (const m of members) if (m.category !== "その他") freq.set(m.category, (freq.get(m.category) ?? 0) + 1);
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([c]) => c)
    .join("・");
}

/**
 * プレビュー用の暫定ArticleView。IDはURLベースの安定値とし、クラスタ割当・投影座標は
 * 未確定の仮値(clusterId=0 / projection=null)。埋め込みは含まれない(ArticleViewに存在しない)
 */
function previewView(w: WorkingArticle): ArticleView {
  return {
    id: `preview:${w.url}`,
    url: w.url,
    sourceTitle: w.sourceTitle,
    title: w.displayTitle,
    summary: w.summary,
    category: w.category,
    topics: w.topics,
    publishedAt: w.publishedAt,
    language: w.language,
    translated: w.translated,
    feedUrl: w.feedUrl,
    feedTitle: w.feedTitle,
    clusterId: 0,
    projection: null,
  };
}

function dateKey(article: WorkingArticle): number {
  return article.publishedAt ? Date.parse(article.publishedAt) : 0;
}

function rethrowAuthError(err: unknown): void {
  if (err instanceof SarashinaApiError && (err.status === 401 || err.status === 403)) {
    throw err;
  }
}

/**
 * 1記事分の[guard] → 要約 → 埋め込みを実行する。
 * guardEnabled=falseのときはGuardを呼び出さず(予防的な不要API呼び出しもせず)翻訳・要約・
 * 埋め込みへ進む。ONの場合はguardで「有害」または公式形式外(unknown)なら除外する(fail-closed)。
 * 認証エラー(401/403)はそのまま呼び出し元へ伝播させる。
 * guard完了・パイプライン完了の都度progressへ報告する(並列実行のためカウンタ集計)。
 */
async function processArticle(
  apiKey: string,
  entry: FeedEntry,
  warnings: string[],
  progress: ProgressTracker,
  guardEnabled: boolean
): Promise<ProcessOutcome> {
  const shortTitle = truncateByChars(entry.title, 30);

  // --- guard (ONのときのみ実行) ---
  if (guardEnabled) {
    let guard: GuardResult;
    try {
      guard = parseGuardVerdict(
        await chatCompletion(apiKey, {
          model: "sarashina3-guard",
          messages: [
            {
              role: "user",
              content: truncateByChars(`${entry.title} ${entry.contentText}`, GUARD_INPUT_MAX_CHARS),
            },
          ],
        })
      );
    } catch (err) {
      if (err instanceof SarashinaApiError && (err.status === 401 || err.status === 403)) {
        throw err;
      }
      warnings.push(
        `「${shortTitle}」の安全判定に失敗したため除外しました: ${err instanceof Error ? err.message : String(err)}`
      );
      progress.guardDone();
      return { ok: false, reason: "guard-failed" };
    }
    if (guard.verdict === "harmful") {
      progress.guardDone();
      return { ok: false, reason: "harmful" };
    }
    if (guard.verdict === "unknown") {
      progress.guardDone();
      warnings.push(`「${shortTitle}」の安全判定応答が公式形式から外れていたため除外しました。`);
      return { ok: false, reason: "guard-failed" };
    }
    progress.guardDone();
  }

  // --- 翻訳と要約 ---
  const language = detectLanguage(`${entry.title} ${entry.contentText}`);
  let displayTitle = entry.title || "(無題)";
  let bodyText = entry.contentText || displayTitle;
  let translated = false;

  let summary = truncateByChars(bodyText, FALLBACK_SUMMARY_CHARS);
  let category = "その他";
  let topics: string[] = [];

  if (language === "other") {
    // Translate APIは日英のみ対応。嘘の検出・翻訳はせず、警告して原文のまま扱う。
    warnings.push(
      `「${shortTitle}」は日本語・英語以外の言語のため翻訳と要約を行わず原文を表示します。`
    );
  } else if (language === "en") {
    // 英語記事: 翻訳前の英語原文のままnanoの日本語metadata生成を開始し、
    // タイトル翻訳(Translate API)と並列実行する。通常時のTranslateはタイトルの1回のみで、
    // 本文翻訳はnano失敗時のフォールバックとしてのみ行う。
    // nanoのsystem promptは日本語のみの出力を指定しているため、英語入力から日本語metadataを得られる。
    const [titleResult, nanoResult] = await Promise.all([
      translateTitleToJa(apiKey, entry.title || "(無題)")
        .then((text) => ({ ok: true as const, text: normalizeWhitespace(text) }))
        .catch((err) => {
          rethrowAuthError(err);
          return { ok: false as const, error: err };
        }),
      enrichArticle(apiKey, {
        title: entry.title || "(無題)",
        content: entry.contentText || displayTitle,
      })
        .then((meta) => ({ ok: true as const, meta }))
        .catch((err) => {
          rethrowAuthError(err);
          return { ok: false as const, error: err };
        }),
    ]);

    if (titleResult.ok && titleResult.text) {
      displayTitle = titleResult.text;
      translated = true;
    } else if (!titleResult.ok) {
      warnings.push(
        `「${shortTitle}」のタイトル翻訳に失敗しました: ${
          titleResult.error instanceof Error ? titleResult.error.message : String(titleResult.error)
        }`
      );
    }

    if (nanoResult.ok) {
      const meta = nanoResult.meta;
      if (meta.shortTitle) displayTitle = meta.shortTitle;
      if (meta.summary) summary = meta.summary;
      category = meta.category;
      topics = meta.topics;
      translated = true;
      if (!titleResult.ok) {
        warnings.push(
          `「${truncateByChars(displayTitle, 30)}」はタイトル翻訳に失敗しましたが、日本語の要約を生成して表示します。`
        );
      }
    } else {
      warnings.push(
        `「${truncateByChars(displayTitle, 30)}」の要約生成に失敗しました: ${
          nanoResult.error instanceof Error ? nanoResult.error.message : String(nanoResult.error)
        }`
      );
      // nano失敗時のみ本文を翻訳し、翻訳後本文の先頭を要約の代替にする
      if (entry.contentText) {
        try {
          const jaContent = normalizeWhitespace(await translateContentToJa(apiKey, entry.contentText));
          if (jaContent) {
            bodyText = jaContent;
            summary = truncateByChars(jaContent, FALLBACK_SUMMARY_CHARS);
            translated = true;
          }
        } catch (err) {
          rethrowAuthError(err);
          warnings.push(
            `「${shortTitle}」の本文翻訳にも失敗したため原文を表示します: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }
  } else {
    // 日本語記事: nanoのみ
    try {
      const meta = await enrichArticle(apiKey, { title: displayTitle, content: bodyText });
      if (meta.shortTitle) displayTitle = meta.shortTitle;
      if (meta.summary) summary = meta.summary;
      category = meta.category;
      topics = meta.topics;
    } catch (err) {
      rethrowAuthError(err);
      warnings.push(
        `「${truncateByChars(displayTitle, 30)}」の要約生成に失敗しました: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  // --- 埋め込み ---
  let embedding: number[] | null = null;
  try {
    embedding = await embedForClustering(apiKey, `${displayTitle}\n${summary}\n${topics.join(" ")}`);
  } catch (err) {
    rethrowAuthError(err);
    warnings.push(
      `「${truncateByChars(displayTitle, 30)}」の埋め込み生成に失敗しました: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  return {
    ok: true,
    article: {
      url: entry.url,
      sourceTitle: entry.title,
      displayTitle,
      summary,
      category,
      topics,
      publishedAt: entry.publishedAt,
      language,
      translated,
      feedUrl: entry.feedUrl,
      feedTitle: entry.feedTitle,
      embedding,
    },
  };
}

async function rerankWithQuery(
  apiKey: string,
  query: string,
  working: WorkingArticle[],
  warnings: string[],
  fallbackOrder: number[]
): Promise<number[]> {
  try {
    const documents = working.map((w) =>
      truncateByChars(`${w.displayTitle}\n${w.summary}`, RERANK_DOC_MAX_CHARS)
    );
    const scores = await rerankAll(query, documents, (q, docs) => rerankScores(apiKey, q, docs));
    return orderIndicesByScore(scores, working.length);
  } catch (err) {
    if (err instanceof SarashinaApiError && (err.status === 401 || err.status === 403)) {
      throw err;
    }
    throwIfAborted();
    warnings.push(
      `リランクに失敗したため日付順で表示します: ${err instanceof Error ? err.message : String(err)}`
    );
    return fallbackOrder;
  }
}
