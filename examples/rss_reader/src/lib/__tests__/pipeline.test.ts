import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedEntry } from "../types";

vi.mock("../sarashina", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sarashina")>();
  return {
    ...actual,
    chatCompletion: vi.fn(),
    embedText: vi.fn(),
    rerankScores: vi.fn(),
    translateText: vi.fn(),
    speechAudio: vi.fn(),
  };
});

vi.mock("../rss", () => ({
  fetchFeed: vi.fn(),
  selectArticles: vi.fn(),
}));

import { chatCompletion, embedText, rerankScores, SarashinaApiError, translateText } from "../sarashina";
import { fetchFeed, selectArticles } from "../rss";
import { clearArticleCache } from "../article-cache";
import { MISC_CLUSTER_NAME, MISC_COLOR_INDEX } from "../cluster-visuals";
import { runAnalyze } from "../pipeline";
import type { ArticleView } from "../types";

const { fetchFeedMock, selectArticlesMock, chatMock, embedMock, translateMock, rerankMock } = {
  fetchFeedMock: vi.mocked(fetchFeed),
  selectArticlesMock: vi.mocked(selectArticles),
  chatMock: vi.mocked(chatCompletion),
  embedMock: vi.mocked(embedText),
  translateMock: vi.mocked(translateText),
  rerankMock: vi.mocked(rerankScores),
};

function entry(
  url: string,
  title = `記事${url}`,
  contentText = "本文です。",
  feedTitle?: string
): FeedEntry {
  return {
    url,
    title,
    publishedAt: "2026-12-01T00:00:00.000Z",
    contentText,
    feedUrl: "https://example.com/rss.xml",
    ...(feedTitle !== undefined ? { feedTitle } : {}),
  };
}

/** guard/nanoのchat応答を振り分けるモック(全メッセージ本文を連結して渡す) */
function mockChat(handler: (model: string, content: string) => string | Promise<string>) {
  chatMock.mockImplementation(async (_apiKey, params) => {
    const allContent = params.messages.map((m) => m.content).join("\n");
    return handler(params.model, allContent);
  });
}

beforeEach(() => {
  // 記事キャッシュはプロセス全体で共有されるため、テスト間で必ず空にする
  clearArticleCache();
  vi.clearAllMocks();
  embedMock.mockResolvedValue([1, 0.5, 0.25]);
  // selectArticlesは実引数からそのまま選ぶ素通しモック
  selectArticlesMock.mockImplementation((entries, maxItems) => entries.slice(0, maxItems));
});

function mockFeeds(entries: FeedEntry[]) {
  fetchFeedMock.mockResolvedValue(entries);
}

describe("runAnalyze", () => {
  it("安全な記事3件を解析して部分成功を返す", async () => {
    mockFeeds([entry("https://e.com/1"), entry("https://e.com/2"), entry("https://e.com/3")]);
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano")
        return JSON.stringify({
          short_title: "見出し",
          summary: "要約です。",
          category: "テクノロジー",
          topics: ["AI"],
        });
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 3, guardEnabled: true });

    expect(result.articles).toHaveLength(3);
    expect(result.excludedHarmful).toBe(0);
    expect(result.warnings).toEqual([]);
    // 記事ごとのパイプラインが並列に動くため、各モデルは記事数ぶん呼ばれる
    expect(chatMock.mock.calls.filter(([, p]) => p.model === "sarashina3-guard")).toHaveLength(3);
    expect(chatMock.mock.calls.filter(([, p]) => p.model === "sarashina3-nano")).toHaveLength(3);
    expect(embedMock).toHaveBeenCalledTimes(3);
  });

  it("有害記事は除外して件数を返す", async () => {
    mockFeeds([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockChat((model, content) => {
      if (model !== "sarashina3-guard") return "{}";
      return content.includes("記事https://e.com/1") ? "有害\nT8, T9" : "安全";
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: true });

    expect(result.excludedHarmful).toBe(1);
    expect(result.articles).toHaveLength(1);
    expect(result.articles[0].url).toBe("https://e.com/2");
  });

  it("公式形式外のguard応答(unknown)はfail-closedで除外する", async () => {
    mockFeeds([entry("https://e.com/1")]);
    mockChat((model) => (model === "sarashina3-guard" ? "安全ではありません" : "{}"));

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true });

    expect(result.articles).toHaveLength(0);
    expect(result.excludedHarmful).toBe(0);
    expect(result.warnings.some((w) => w.includes("公式形式から外れていたため除外"))).toBe(true);
  });

  it("認証エラー(401)は警告に変換せず即座に伝播する", async () => {
    mockFeeds([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockChat((model) => {
      if (model === "sarashina3-guard") throw new SarashinaApiError("無効なキーです", 401);
      return "安全";
    });

    await expect(runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: true })).rejects.toMatchObject({
      name: "SarashinaApiError",
      status: 401,
    });
  });

  it("認証エラー(403)も即座に伝播する", async () => {
    mockFeeds([entry("https://e.com/1")]);
    mockChat((model) => {
      if (model === "sarashina3-guard") throw new SarashinaApiError("権限がありません", 403);
      return "安全";
    });

    await expect(runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true })).rejects.toMatchObject({
      status: 403,
    });
  });

  it("Guard OFF・query空でもnanoの401を警告に変換せず伝播する", async () => {
    mockFeeds([entry("https://e.com/1")]);
    mockChat(() => {
      throw new SarashinaApiError("無効なキーです", 401);
    });

    await expect(
      runAnalyze("bad-key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: false, query: "" })
    ).rejects.toMatchObject({ status: 401 });
  });

  it("英語記事のタイトル翻訳403をGuard OFFでも伝播する", async () => {
    mockFeeds([entry("https://e.com/en", "Cloudflare announced", "The company announced a new product.")]);
    mockChat(() =>
      JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "テクノロジー", topics: ["AI"] })
    );
    translateMock.mockRejectedValue(new SarashinaApiError("権限がありません", 403));

    await expect(
      runAnalyze("bad-key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: false, query: "" })
    ).rejects.toMatchObject({ status: 403 });
  });

  it("nano失敗後の本文翻訳403も警告に変換せず伝播する", async () => {
    mockFeeds([entry("https://e.com/en", "Cloudflare announced", "The company announced a new product.")]);
    mockChat(() => {
      throw new Error("nano down");
    });
    translateMock
      .mockResolvedValueOnce("翻訳済みタイトル")
      .mockRejectedValueOnce(new SarashinaApiError("権限がありません", 403));

    await expect(
      runAnalyze("bad-key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: false, query: "" })
    ).rejects.toMatchObject({ status: 403 });
  });

  it("埋め込みの401をGuard OFF・query空でも警告に変換せず伝播する", async () => {
    mockFeeds([entry("https://e.com/1")]);
    mockChat(() =>
      JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "テクノロジー", topics: ["AI"] })
    );
    embedMock.mockRejectedValue(new SarashinaApiError("無効なキーです", 401));

    await expect(
      runAnalyze("bad-key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: false, query: "" })
    ).rejects.toMatchObject({ status: 401 });
  });

  it("英語記事はタイトル翻訳1回と並列で、英語原文のままnanoに渡す", async () => {
    mockFeeds([entry("https://e.com/en", "Cloudflare announces", "An announcement about AI.")]);
    translateMock.mockImplementation(async (_key, text) => `翻訳:${text}`);
    let nanoInput = "";
    mockChat((model, content) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano") {
        nanoInput = content;
        return JSON.stringify({
          short_title: "翻訳済み見出し",
          summary: "翻訳済みの要約。",
          category: "テクノロジー",
          topics: [],
        });
      }
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true });

    // 通常時のTranslateはタイトルの1回のみ(本文翻訳はnano失敗時のフォールバック)
    expect(translateMock).toHaveBeenCalledTimes(1);
    expect(translateMock).toHaveBeenCalledWith("key", "Cloudflare announces", "en", "ja");
    // nanoには翻訳前の英語原文が渡る
    expect(nanoInput).toContain("Cloudflare announces");
    expect(nanoInput).toContain("An announcement about AI.");
    expect(nanoInput).not.toContain("翻訳:");
    expect(result.articles[0].translated).toBe(true);
    expect(result.articles[0].title).toBe("翻訳済み見出し");
    expect(result.warnings).toEqual([]);
  });

  it("英語記事ではnanoがタイトル翻訳の完了を待たずに開始する", async () => {
    mockFeeds([entry("https://e.com/en", "Cloudflare announces", "An announcement about AI.")]);
    let resolveTranslate!: (value: string) => void;
    translateMock.mockImplementation(
      () => new Promise<string>((resolve) => { resolveTranslate = resolve; })
    );
    let nanoCalled = false;
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano") {
        nanoCalled = true;
        return JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "テクノロジー", topics: [] });
      }
      throw new Error(`unexpected model: ${model}`);
    });

    const pending = runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true });
    // Translate Promiseを未解決のまま1マクロタスク待ち、nanoの呼び出しが始まっていることを確認する
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(translateMock).toHaveBeenCalledTimes(1);
    expect(nanoCalled).toBe(true);
    // deferredは必ず解決してテストを完了させる
    resolveTranslate("翻訳:Cloudflare announces");
    const result = await pending;
    expect(result.articles[0].title).toBe("見出し");
  });

  it("英語記事でタイトル翻訳だけ失敗してもnanoの日本語metadataで表示する", async () => {
    mockFeeds([entry("https://e.com/en", "Cloudflare announces", "An announcement about AI.")]);
    translateMock.mockRejectedValue(new Error("translate down"));
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano")
        return JSON.stringify({
          short_title: "日本語見出し",
          summary: "日本語の要約。",
          category: "テクノロジー",
          topics: [],
        });
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true });

    // 記事は落とさずnanoの日本語metadataで表示する
    expect(result.articles).toHaveLength(1);
    expect(result.articles[0].title).toBe("日本語見出し");
    expect(result.articles[0].summary).toBe("日本語の要約。");
    expect(result.articles[0].translated).toBe(true);
    expect(result.warnings.some((w) => w.includes("タイトル翻訳に失敗しました"))).toBe(true);
    // 本文翻訳のフォールバックは行わない(nano成功時はTranslate 1回のみ)
    expect(translateMock).toHaveBeenCalledTimes(1);
  });

  it("英語記事でnanoが失敗したら本文翻訳して要約の代替にする", async () => {
    mockFeeds([entry("https://e.com/en", "Cloudflare announces", "An announcement about AI.")]);
    translateMock.mockImplementation(async (_key, text) => `翻訳:${text}`);
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano") throw new Error("nano timeout");
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true });

    // nano失敗時のみタイトル+本文の2回Translateし、翻訳後本文の先頭を要約の代替にする
    expect(translateMock).toHaveBeenCalledTimes(2);
    expect(result.articles[0].title).toBe("翻訳:Cloudflare announces");
    expect(result.articles[0].summary).toBe("翻訳:An announcement about AI.");
    expect(result.articles[0].translated).toBe(true);
    expect(result.warnings.some((w) => w.includes("要約生成に失敗しました"))).toBe(true);
  });

  it("英語記事でタイトル翻訳・nano・本文翻訳の全てに失敗したら原文のまま表示する", async () => {
    mockFeeds([entry("https://e.com/en", "Cloudflare announces", "An announcement about AI.")]);
    translateMock.mockRejectedValue(new Error("translate down"));
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano") throw new Error("nano timeout");
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true });

    expect(result.articles).toHaveLength(1);
    expect(result.articles[0].title).toBe("Cloudflare announces");
    expect(result.articles[0].summary).toBe("An announcement about AI.");
    expect(result.articles[0].translated).toBe(false);
    expect(result.warnings.some((w) => w.includes("本文翻訳にも失敗したため原文を表示します"))).toBe(true);
  });

  it("1記事のnano失敗は警告を集めて部分成功となる", async () => {
    mockFeeds([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockChat((model, content) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano") {
        if (content.includes("記事https://e.com/1")) throw new Error("nano timeout");
        return JSON.stringify({ short_title: "t", summary: "s。", category: "その他", topics: [] });
      }
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: true });

    expect(result.articles).toHaveLength(2);
    expect(result.warnings.some((w) => w.includes("要約生成に失敗"))).toBe(true);
  });

  it("feedTitleはentryからArticleViewまで引き継がれ、無い場合は省略される", async () => {
    mockFeeds([
      entry("https://e.com/1", "記事1", "本文です。", "NHKONEニュース|社会"),
      entry("https://e.com/2"),
    ]);
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano")
        return JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "社会", topics: [] });
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: true });

    const byUrl = new Map(result.articles.map((a) => [a.url, a]));
    expect(byUrl.get("https://e.com/1")?.feedTitle).toBe("NHKONEニュース|社会");
    // feedTitleが無いentryはArticleViewでもundefined(JSONには含まれない)
    expect(byUrl.get("https://e.com/2")?.feedTitle).toBeUndefined();
  });
});

describe("runAnalyzeのGuard ON/OFF", () => {
  it("guardEnabled省略(デフォルトOFF)ではsarashina3-guardを1回も呼ばず全記事を処理する", async () => {
    mockFeeds([entry("https://e.com/1"), entry("https://e.com/2"), entry("https://e.com/3")]);
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano")
        return JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "テクノロジー", topics: ["AI"] });
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 3 });

    // Guardは呼ばない(予防的な不要API呼び出しもしない)。後段はそのまま実行する
    expect(chatMock.mock.calls.filter(([, p]) => p.model === "sarashina3-guard")).toHaveLength(0);
    expect(chatMock.mock.calls.filter(([, p]) => p.model === "sarashina3-nano")).toHaveLength(3);
    expect(embedMock).toHaveBeenCalledTimes(3);
    expect(result.articles).toHaveLength(3);
    expect(result.excludedHarmful).toBe(0);
    expect(result.guardEnabled).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it("guardEnabled:falseの明示でもGuardを呼ばない", async () => {
    mockFeeds([entry("https://e.com/1")]);
    mockChat((model) => {
      if (model === "sarashina3-guard") return "有害\nT8, T9";
      if (model === "sarashina3-nano")
        return JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "その他", topics: [] });
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: false });

    // 「有害」応答を返すモックでもOFFなら呼ばれないため、記事は除外されない
    expect(chatMock.mock.calls.filter(([, p]) => p.model === "sarashina3-guard")).toHaveLength(0);
    expect(result.articles).toHaveLength(1);
    expect(result.guardEnabled).toBe(false);
  });

  it("guardEnabled:trueのときはresult.guardEnabledがtrueになる", async () => {
    mockFeeds([entry("https://e.com/1")]);
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano")
        return JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "その他", topics: [] });
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: true });

    expect(result.guardEnabled).toBe(true);
    expect(chatMock.mock.calls.filter(([, p]) => p.model === "sarashina3-guard")).toHaveLength(1);
  });
});

describe("runAnalyzeのGuard時の大量処理警告", () => {
  function mockSafePipeline() {
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano")
        return JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "テクノロジー", topics: ["AI"] });
      throw new Error(`unexpected model: ${model}`);
    });
  }

  function entriesOf(count: number): FeedEntry[] {
    return Array.from({ length: count }, (_, i) => entry(`https://e.com/${i + 1}`));
  }

  it("Guard有効で処理対象が24件のとき遅くなる可能性の警告を出す(重複なし)", async () => {
    mockFeeds(entriesOf(24));
    mockSafePipeline();

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 24, guardEnabled: true });

    const slowWarnings = result.warnings.filter((w) => w.includes("処理が遅くなるおそれがあります"));
    expect(slowWarnings).toHaveLength(1);
  });

  it("Guard有効でも処理対象が23件なら警告を出さない", async () => {
    mockFeeds(entriesOf(23));
    mockSafePipeline();

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 23, guardEnabled: true });

    expect(result.warnings.some((w) => w.includes("処理が遅くなるおそれがあります"))).toBe(false);
  });

  it("Guard無効なら24件以上でも警告を出さない", async () => {
    mockFeeds(entriesOf(24));
    mockSafePipeline();

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 24, guardEnabled: false });

    expect(result.warnings).toEqual([]);
  });
});

describe("runAnalyzeの段階描画(preview)", () => {
  function mockNanoMeta() {
    return JSON.stringify({ short_title: "見出し", summary: "要約です。", category: "テクノロジー", topics: ["AI"] });
  }

  it("onPreviewを渡すと各記事の完了順に暫定ArticleViewが届き、最終result前に受け取れる", async () => {
    mockFeeds([entry("https://e.com/1"), entry("https://e.com/2")]);
    let resolveNano1!: (value: string) => void;
    mockChat((model, content) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano") {
        // 1記事目のnanoだけ未解決にして、2記事目が先に完了する状況を作る
        if (content.includes("記事https://e.com/1")) {
          return new Promise<string>((resolve) => { resolveNano1 = resolve; });
        }
        return mockNanoMeta();
      }
      throw new Error(`unexpected model: ${model}`);
    });

    const previews: ArticleView[] = [];
    const pending = runAnalyze(
      "key",
      { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: false },
      undefined,
      (article) => previews.push(article)
    );
    // 2記事目のパイプラインが完了しpreviewが届くのを1マクロタスク待つ
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(previews).toHaveLength(1);
    expect(previews[0].url).toBe("https://e.com/2");
    // 残った1記事目を解決して完了させる
    resolveNano1(mockNanoMeta());
    const result = await pending;

    expect(previews).toHaveLength(2);
    expect(new Set(previews.map((p) => p.url))).toEqual(new Set(["https://e.com/1", "https://e.com/2"]));
    // プレビューは暫定値: URLベースの安定ID・クラスタ/投影は未確定
    for (const preview of previews) {
      expect(preview.id).toBe(`preview:${preview.url}`);
      expect(preview.clusterId).toBe(0);
      expect(preview.projection).toBeNull();
      expect(preview.title).toBe("見出し");
      expect(preview.feedTitle).toBeUndefined();
    }
    // 最終resultのID体系とは別物で、埋め込みは絶対に含まれない
    expect(previews.map((p) => p.id).some((id) => id === "a1")).toBe(false);
    expect(JSON.stringify(previews)).not.toContain("embedding");
    expect(result.articles).toHaveLength(2);
  });

  it("Guard ONで有害除外された記事はプレビューに出さない", async () => {
    mockFeeds([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockChat((model, content) => {
      if (model !== "sarashina3-guard") return mockNanoMeta();
      return content.includes("記事https://e.com/1") ? "有害\nT8, T9" : "安全";
    });

    const previews: ArticleView[] = [];
    await runAnalyze(
      "key",
      { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: true },
      undefined,
      (article) => previews.push(article)
    );

    expect(previews).toHaveLength(1);
    expect(previews[0].url).toBe("https://e.com/2");
  });

  it("OFFでは全記事がプレビュー対象で、nano失敗や埋め込み失敗の記事も表示できる", async () => {
    mockFeeds([entry("https://e.com/1"), entry("https://e.com/2")]);
    mockChat((model, content) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano") {
        if (content.includes("記事https://e.com/1")) throw new Error("nano timeout");
        return mockNanoMeta();
      }
      throw new Error(`unexpected model: ${model}`);
    });
    let embedCall = 0;
    embedMock.mockImplementation(async () => {
      embedCall++;
      if (embedCall === 2) throw new Error("embed down");
      return [1, 0.5, 0.25];
    });

    const previews: ArticleView[] = [];
    const result = await runAnalyze(
      "key",
      { urls: ["https://example.com/rss.xml"], maxItems: 2, guardEnabled: false },
      undefined,
      (article) => previews.push(article)
    );

    expect(previews).toHaveLength(2);
    expect(result.articles).toHaveLength(2);
    // nano失敗記事はフォールバック表示、埋め込み失敗記事もプレビューに含まれる
    const failedNano = previews.find((p) => p.url === "https://e.com/1");
    expect(failedNano?.title).toBe("記事https://e.com/1");
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("onPreviewを渡さなければ従来どおりの動作でプレビュー通知は行われない", async () => {
    mockFeeds([entry("https://e.com/1")]);
    mockChat((model) => {
      if (model === "sarashina3-guard") return "安全";
      if (model === "sarashina3-nano") return mockNanoMeta();
      throw new Error(`unexpected model: ${model}`);
    });

    const result = await runAnalyze("key", { urls: ["https://example.com/rss.xml"], maxItems: 1, guardEnabled: false });

    expect(result.articles).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// クラスタリング・キャッシュ・並び順(実クラスタリング+分離した埋め込みモック)
// ---------------------------------------------------------------------------

const FEED = ["https://example.com/rss.xml"];
const GRANULARITIES = ["coarse", "standard", "fine"] as const;
const DIM = 8;

/** 話題tの記事タイトル。タイトルのT<話題>-<連番>から埋め込みを決める */
function topicEntries(topics: number, perTopic: number): FeedEntry[] {
  const list: FeedEntry[] = [];
  for (let i = 0; i < perTopic; i++) {
    for (let t = 0; t < topics; t++) list.push(entry(`https://e.com/t${t}-${i}`, `T${t}-${i}`, "本文です。"));
  }
  return list;
}

/** 共通の大きなバイアス(第0軸)+話題ごとの軸+わずかなノイズ。T<数字>が無ければ話題外の方向 */
function topicVector(text: string): number[] {
  const m = /T(\d+)-(\d+)/.exec(text);
  const v = new Array<number>(DIM).fill(0);
  v[0] = 5;
  if (!m) {
    v[DIM - 1] = 1;
    return v;
  }
  const topic = Number(m[1]);
  const idx = Number(m[2]);
  v[1 + topic] = 1;
  v[1 + ((topic + 3) % (DIM - 2))] += 0.02 * ((idx % 3) - 1);
  return v;
}

function mockTopicModels(options: { failEmbedFor?: (text: string) => boolean } = {}) {
  embedMock.mockImplementation(async (_key, text) => {
    if (options.failEmbedFor?.(text)) throw new Error("embed down");
    return topicVector(text);
  });
  mockChat((model, content) => {
    if (model === "sarashina3-guard") return "安全";
    if (model === "sarashina3-nano") {
      const tag = /T\d+-\d+/.exec(content)?.[0] ?? "X";
      return JSON.stringify({ short_title: `見出し ${tag}`, summary: `要約 ${tag}。`, category: "テクノロジー", topics: [`話題${tag.slice(0, 2)}`, "共通"] });
    }
    throw new Error(`unexpected model: ${model}`);
  });
}

const baseParams = { urls: FEED, maxItems: 100 } as const;

describe("runAnalyzeのクラスタリング結果", () => {
  it("3粒度のclusteringsを返し、全記事が各粒度のassignmentsに現れる", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();

    const result = await runAnalyze("key", { ...baseParams });

    expect(Object.keys(result.clusterings).sort()).toEqual(["coarse", "fine", "standard"]);
    expect(result.articles).toHaveLength(12);
    for (const g of GRANULARITIES) {
      const view = result.clusterings[g];
      expect(view.granularity).toBe(g);
      expect(Object.keys(view.assignments).sort()).toEqual(result.articles.map((a) => a.id).sort());
      // サイズの合計は記事数、割当先は必ず存在するクラスタ
      expect(view.clusters.reduce((s, c) => s + c.size, 0)).toBe(12);
      const clusterIds = new Set(view.clusters.map((c) => c.id));
      for (const id of Object.values(view.assignments)) expect(clusterIds.has(id)).toBe(true);
      // 各クラスタのsizeは割当の実数と一致
      for (const c of view.clusters) {
        expect(Object.values(view.assignments).filter((id) => id === c.id)).toHaveLength(c.size);
      }
    }
  });

  it("articles[].clusterIdは要求粒度のassignmentsと一致し、clustersも同じ粒度のもの", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();

    for (const g of GRANULARITIES) {
      clearArticleCache();
      const result = await runAnalyze("key", { ...baseParams, clusterGranularity: g });
      expect(result.granularity).toBe(g);
      expect(result.clusters).toEqual(result.clusterings[g].clusters);
      for (const a of result.articles) expect(a.clusterId).toBe(result.clusterings[g].assignments[a.id]);
    }
  });

  it("粒度の省略時はstandard", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();
    const result = await runAnalyze("key", { ...baseParams });
    expect(result.granularity).toBe("standard");
  });

  it("共通バイアスの強い埋め込みでも、分離した3話題をstandardで3クラスタに復元する", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();

    const result = await runAnalyze("key", { ...baseParams });
    const standard = result.clusterings.standard;

    expect(standard.k).toBe(3);
    expect(standard.clusters.filter((c) => !c.misc)).toHaveLength(3);
    // 同じ話題の記事は同じクラスタ、別話題は別クラスタ
    const clusterOfTopic = new Map<string, number>();
    for (const a of result.articles) {
      const topic = /T(\d+)/.exec(a.title)![1];
      const prev = clusterOfTopic.get(topic);
      if (prev !== undefined) expect(a.clusterId).toBe(prev);
      clusterOfTopic.set(topic, a.clusterId);
    }
    expect(new Set(clusterOfTopic.values()).size).toBe(3);
    expect(standard.silhouette).not.toBeNull();
    expect(standard.silhouette!).toBeGreaterThan(0.5);
  });

  it("クラスタの形式: 特徴語・名前・代表記事(メンバーのURL)・色スロットが付く", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();

    const result = await runAnalyze("key", { ...baseParams });

    for (const g of GRANULARITIES) {
      const { clusters } = result.clusterings[g];
      const names = clusters.map((c) => c.name);
      expect(new Set(names).size).toBe(names.length);
      const slots = clusters.filter((c) => !c.misc).map((c) => c.colorIndex);
      expect(new Set(slots).size).toBe(slots.length);
      for (const c of clusters.filter((x) => !x.misc)) {
        expect(c.colorIndex).toBeGreaterThanOrEqual(0);
        expect(c.colorIndex).toBeLessThan(8);
        expect(c.size).toBeGreaterThanOrEqual(2);
        expect(c.keywords.length).toBeGreaterThan(0);
        const memberUrls = result.articles.filter((a) => result.clusterings[g].assignments[a.id] === c.id).map((a) => a.url);
        expect(memberUrls).toContain(c.mainArticleUrl);
      }
    }
    // 標準粒度は大きい順に色スロット0,1,2
    const standard = result.clusterings.standard.clusters;
    expect(standard.map((c) => c.colorIndex)).toEqual(standard.map((_, i) => i));
  });

  it("2次元配置(layout)と各記事の投影座標を返す(12件ならt-SNE、5件以下ならPCA)", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();
    const result = await runAnalyze("key", { ...baseParams });
    expect(result.layout).toBe("tsne");
    for (const a of result.articles) {
      expect(a.projection).not.toBeNull();
      expect(Math.abs(a.projection!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(a.projection!.y)).toBeLessThanOrEqual(1);
    }

    clearArticleCache();
    mockFeeds(topicEntries(1, 4));
    const small = await runAnalyze("key", { ...baseParams });
    expect(small.layout).toBe("pca");
  });

  it("埋め込みを取得できなかった記事は「その他の話題」(最後のID・灰色)に入る", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels({ failEmbedFor: (text) => text.includes("T0-0") || text.includes("T1-1") });

    const result = await runAnalyze("key", { ...baseParams });

    const failed = result.articles.filter((a) => a.title.includes("T0-0") || a.title.includes("T1-1"));
    expect(failed).toHaveLength(2);
    for (const g of GRANULARITIES) {
      const view = result.clusterings[g];
      const misc = view.clusters.find((c) => c.misc);
      expect(misc).toBeDefined();
      expect(misc!.name).toBe(MISC_CLUSTER_NAME);
      expect(misc!.colorIndex).toBe(MISC_COLOR_INDEX);
      expect(misc!.id).toBe(view.clusters.length - 1);
      expect(misc!.mainArticleUrl).toBeUndefined();
      for (const a of failed) expect(view.assignments[a.id]).toBe(misc!.id);
      // 通常クラスタにはその他は混ざらない
      expect(view.clusters.filter((c) => c.misc)).toHaveLength(1);
      // 投影座標も無い
    }
    for (const a of failed) expect(a.projection).toBeNull();
    expect(result.warnings.some((w) => w.includes("埋め込み生成に失敗"))).toBe(true);
  });

  it("全記事の埋め込みが失敗してもクラスタは「その他」のみで、layoutはnone", async () => {
    mockFeeds(topicEntries(2, 3));
    mockTopicModels({ failEmbedFor: () => true });

    const result = await runAnalyze("key", { ...baseParams });

    expect(result.layout).toBe("none");
    for (const g of GRANULARITIES) {
      const view = result.clusterings[g];
      expect(view.k).toBe(0);
      expect(view.silhouette).toBeNull();
      expect(view.clusters).toHaveLength(1);
      expect(view.clusters[0].misc).toBe(true);
      expect(view.clusters[0].size).toBe(6);
    }
    expect(result.articles.every((a) => a.projection === null)).toBe(true);
  });

  it("1件だけ離れた記事は通常クラスタを作らず(MIN_CLUSTER_SIZE未満)、どの粒度でも1件クラスタは存在しない", async () => {
    // 3話題×4件 + 話題外(T9)の1件
    mockFeeds([...topicEntries(3, 4), entry("https://e.com/outlier", "T6-0", "本文です。")]);
    mockTopicModels();

    const result = await runAnalyze("key", { ...baseParams });

    for (const g of GRANULARITIES) {
      for (const c of result.clusterings[g].clusters) {
        if (!c.misc) expect(c.size).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("どの記事とも似ていない孤立した記事は、粗い/標準/細かいの全粒度で「その他の話題」に入る", async () => {
    // 3話題×4件 + 話題軸と直交する方向の1件(topicVectorは話題外の軸を使う)
    mockFeeds([...topicEntries(3, 4), entry("https://e.com/isolated", "孤立した記事", "本文です。")]);
    mockTopicModels();

    const result = await runAnalyze("key", { ...baseParams });

    const isolated = result.articles.find((a) => a.url === "https://e.com/isolated")!;
    expect(isolated.projection).not.toBeNull(); // 埋め込みはあるので配置はされる
    for (const g of GRANULARITIES) {
      const view = result.clusterings[g];
      const misc = view.clusters.find((c) => c.misc);
      expect(misc).toBeDefined();
      expect(view.assignments[isolated.id]).toBe(misc!.id);
      expect(misc!.size).toBe(1);
      expect(misc!.colorIndex).toBe(MISC_COLOR_INDEX);
      // 通常クラスタには孤立記事が混ざらず、他の12件は全て通常クラスタに残る
      expect(view.clusters.filter((c) => !c.misc).reduce((s, c) => s + c.size, 0)).toBe(12);
      expect(view.k).toBeGreaterThanOrEqual(2);
    }
  });

  it("フィードが全て失敗したら空のclusteringsとlayout=none", async () => {
    fetchFeedMock.mockRejectedValue(new Error("取得失敗"));
    const result = await runAnalyze("key", { ...baseParams });
    expect(result.articles).toEqual([]);
    expect(result.layout).toBe("none");
    expect(result.cachedArticles).toBe(0);
    for (const g of GRANULARITIES) {
      expect(result.clusterings[g]).toMatchObject({ granularity: g, k: 0, silhouette: null, clusters: [], assignments: {} });
    }
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("同じ入力には同じクラスタリング結果を返す(決定的)", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();
    const first = await runAnalyze("key", { ...baseParams });
    clearArticleCache();
    const second = await runAnalyze("key", { ...baseParams });
    expect(second.clusterings).toEqual(first.clusterings);
    expect(second.articles).toEqual(first.articles);
  });
});

describe("runAnalyzeの記事の並び順", () => {
  it("クエリが無ければ公開日時の降順(クラスタ順ではない)", async () => {
    const list = topicEntries(3, 4).map((e, i) => ({
      ...e,
      publishedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(),
    }));
    mockFeeds(list);
    mockTopicModels();

    const result = await runAnalyze("key", { ...baseParams });

    const times = result.articles.map((a) => Date.parse(a.publishedAt!));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    // 話題が交互に並ぶ=クラスタごとに固まってはいない
    const ids = result.articles.map((a) => a.clusterId);
    expect(ids.some((id, i) => i > 0 && id !== ids[i - 1])).toBe(true);
    expect(rerankMock).not.toHaveBeenCalled();
  });

  it("クエリがあればリランクのスコア降順になる", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();
    // 記事のドキュメント文字列にT<話題>-<連番>が含まれる。T2を最上位、連番が大きいほど高スコアにする
    rerankMock.mockImplementation(async (_key, _query, docs) =>
      docs.map((doc, documentId) => {
        const m = /T(\d+)-(\d+)/.exec(doc)!;
        return { documentId, score: Number(m[1]) * 10 + Number(m[2]) };
      })
    );

    const result = await runAnalyze("key", { ...baseParams, query: "AI" });

    const scores = result.articles.map((a) => {
      const m = /T(\d+)-(\d+)/.exec(a.title)!;
      return Number(m[1]) * 10 + Number(m[2]);
    });
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(rerankMock).toHaveBeenCalledTimes(1);
    // idは並び順に a1, a2, ... と振られ、assignmentsと整合する
    expect(result.articles.map((a) => a.id)).toEqual(result.articles.map((_, i) => `a${i + 1}`));
    for (const a of result.articles) expect(a.clusterId).toBe(result.clusterings.standard.assignments[a.id]);
  });

  it("リランクに失敗したら警告して日付順で表示する", async () => {
    const list = topicEntries(2, 3).map((e, i) => ({
      ...e,
      publishedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(),
    }));
    mockFeeds(list);
    mockTopicModels();
    rerankMock.mockRejectedValue(new Error("rerank down"));

    const result = await runAnalyze("key", { ...baseParams, query: "AI" });

    const times = result.articles.map((a) => Date.parse(a.publishedAt!));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(result.warnings.some((w) => w.includes("リランクに失敗"))).toBe(true);
  });
});

describe("runAnalyzeの記事キャッシュ", () => {
  it("同じフィードの2回目はnano・埋め込み・guardを一切呼ばず、cachedArticlesを報告する", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();

    const first = await runAnalyze("key", { ...baseParams, guardEnabled: true });
    expect(first.cachedArticles).toBe(0);
    expect(chatMock.mock.calls.length).toBe(24); // guard 12 + nano 12
    expect(embedMock).toHaveBeenCalledTimes(12);

    chatMock.mockClear();
    embedMock.mockClear();
    const second = await runAnalyze("key", { ...baseParams, guardEnabled: true });

    expect(chatMock).not.toHaveBeenCalled();
    expect(embedMock).not.toHaveBeenCalled();
    expect(translateMock).not.toHaveBeenCalled();
    expect(second.cachedArticles).toBe(12);
    // キャッシュ経由でも結果は同じ
    expect(second.articles).toEqual(first.articles);
    expect(second.clusterings).toEqual(first.clusterings);
  });

  it("キャッシュ命中でも公開日時・feedUrl・feedTitleは今回のFeedEntryを使う", async () => {
    const original = {
      ...topicEntries(1, 1)[0],
      publishedAt: "2026-11-30T00:00:00.000Z",
      feedUrl: "https://old.example/rss.xml",
      feedTitle: "旧フィード",
    };
    mockFeeds([original]);
    mockTopicModels();
    await runAnalyze("key", { ...baseParams });
    chatMock.mockClear();
    embedMock.mockClear();

    const updated = {
      ...original,
      publishedAt: "2026-12-01T00:00:00.000Z",
      feedUrl: "https://new.example/rss.xml",
      feedTitle: "新フィード",
    };
    mockFeeds([updated]);
    const second = await runAnalyze("key", { ...baseParams });

    expect(second.cachedArticles).toBe(1);
    expect(second.articles[0]).toMatchObject({
      publishedAt: updated.publishedAt,
      feedUrl: updated.feedUrl,
      feedTitle: updated.feedTitle,
    });
    expect(chatMock).not.toHaveBeenCalled();
    expect(embedMock).not.toHaveBeenCalled();
  });

  it("粒度だけ変えて再実行してもAPIは呼ばれない", async () => {
    mockFeeds(topicEntries(3, 4));
    mockTopicModels();
    await runAnalyze("key", { ...baseParams });
    chatMock.mockClear();
    embedMock.mockClear();

    const fine = await runAnalyze("key", { ...baseParams, clusterGranularity: "fine" });

    expect(chatMock).not.toHaveBeenCalled();
    expect(embedMock).not.toHaveBeenCalled();
    expect(fine.granularity).toBe("fine");
    expect(fine.cachedArticles).toBe(12);
  });

  it("APIキーが違えばキャッシュを共有しない", async () => {
    mockFeeds(topicEntries(2, 3));
    mockTopicModels();
    await runAnalyze("key-a", { ...baseParams });
    embedMock.mockClear();

    const other = await runAnalyze("key-b", { ...baseParams });

    expect(other.cachedArticles).toBe(0);
    expect(embedMock).toHaveBeenCalledTimes(6);
  });

  it("Guard有無が違えばキャッシュを共有しない(OFFの結果をON要求に流用しない)", async () => {
    mockFeeds(topicEntries(2, 2));
    mockTopicModels();
    await runAnalyze("key", { ...baseParams, guardEnabled: false });

    const on = await runAnalyze("key", { ...baseParams, guardEnabled: true });

    expect(on.cachedArticles).toBe(0);
    expect(chatMock.mock.calls.filter(([, p]) => p.model === "sarashina3-guard")).toHaveLength(4);
  });

  it("本文が変わった記事だけ再処理する", async () => {
    const list = topicEntries(2, 3);
    mockFeeds(list);
    mockTopicModels();
    await runAnalyze("key", { ...baseParams });
    embedMock.mockClear();

    mockFeeds(list.map((e, i) => (i === 0 ? { ...e, contentText: "更新された本文です。" } : e)));
    const second = await runAnalyze("key", { ...baseParams });

    expect(second.cachedArticles).toBe(5);
    expect(embedMock).toHaveBeenCalledTimes(1);
  });

  it("警告が出た記事(要約失敗)はキャッシュされず、次回やり直す", async () => {
    mockFeeds(topicEntries(2, 3));
    mockTopicModels();
    let nanoFails = true;
    mockChat((model, content) => {
      if (model !== "sarashina3-nano") return "安全";
      if (nanoFails && content.includes("T0-0")) throw new Error("nano timeout");
      const tag = /T\d+-\d+/.exec(content)?.[0] ?? "X";
      return JSON.stringify({ short_title: `見出し ${tag}`, summary: `要約 ${tag}。`, category: "テクノロジー", topics: ["話題"] });
    });

    const first = await runAnalyze("key", { ...baseParams });
    expect(first.warnings.some((w) => w.includes("要約生成に失敗"))).toBe(true);
    expect(first.cachedArticles).toBe(0);

    // 復旧後の2回目: 成功した5件はキャッシュ、失敗した1件だけnanoを再実行して警告は消える
    nanoFails = false;
    chatMock.mockClear();
    embedMock.mockClear();
    const second = await runAnalyze("key", { ...baseParams });

    expect(second.cachedArticles).toBe(5);
    expect(chatMock).toHaveBeenCalledTimes(1);
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(second.warnings).toEqual([]);

    // 3回目は全件キャッシュ
    const third = await runAnalyze("key", { ...baseParams });
    expect(third.cachedArticles).toBe(6);
  });

  it("埋め込みに失敗した記事もキャッシュされない", async () => {
    mockFeeds(topicEntries(2, 3));
    mockTopicModels({ failEmbedFor: (text) => text.includes("T1-2") });
    const first = await runAnalyze("key", { ...baseParams });
    expect(first.cachedArticles).toBe(0);

    mockTopicModels();
    embedMock.mockClear();
    const second = await runAnalyze("key", { ...baseParams });
    expect(second.cachedArticles).toBe(5);
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(second.articles.every((a) => a.projection !== null)).toBe(true);
  });

  it("キャッシュ命中でもGuard ONの進捗(guardDone)とpreviewは通常どおり届く", async () => {
    mockFeeds(topicEntries(2, 2));
    mockTopicModels();
    await runAnalyze("key", { ...baseParams, guardEnabled: true });

    const events: Array<{ guardDone: number; articlesDone: number }> = [];
    const previews: ArticleView[] = [];
    await runAnalyze(
      "key",
      { ...baseParams, guardEnabled: true },
      (e) => events.push(e),
      (a) => previews.push(a)
    );

    expect(previews).toHaveLength(4);
    const last = events[events.length - 1];
    expect(last.guardDone).toBe(4);
    expect(last.articlesDone).toBe(4);
  });
});
