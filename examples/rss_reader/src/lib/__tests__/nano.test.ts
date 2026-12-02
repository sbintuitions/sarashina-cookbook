import { describe, expect, it } from "vitest";
import { clipToSentences, parseNanoResult } from "../nano";

describe("parseNanoResult", () => {
  it("正当なJSONを解析する", () => {
    const content = JSON.stringify({
      short_title: "新型AIサービス発表",
      summary: "新サービスが発表されました。対応言語が拡大しています。来月から提供されます。",
      category: "テクノロジー",
      topics: ["AI", "サービス"],
    });
    const result = parseNanoResult(content);
    expect(result.shortTitle).toBe("新型AIサービス発表");
    expect(result.category).toBe("テクノロジー");
    expect(result.topics).toEqual(["AI", "サービス"]);
  });

  it("コードフェンス付きJSONも解析する", () => {
    const content = '```json\n{"short_title":"t","summary":"s。","category":"その他","topics":[]}\n```';
    expect(parseNanoResult(content).shortTitle).toBe("t");
  });

  it("3文を超える要約を3文に切り詰める", () => {
    const content = JSON.stringify({
      short_title: "t",
      summary: "一つ目。二つ目。三つ目。四つ目。",
      category: "経済",
      topics: [],
    });
    expect(parseNanoResult(content).summary).toBe("一つ目。二つ目。三つ目。");
  });

  it("カテゴリがリスト外ならエラーになる", () => {
    const content = JSON.stringify({
      short_title: "t",
      summary: "s",
      category: "宇宙開発",
      topics: [],
    });
    expect(() => parseNanoResult(content)).toThrow();
  });

  it("JSONでない応答はエラーになる", () => {
    expect(() => parseNanoResult("すみません、わかりません")).toThrow();
  });

  it("トピックは最大5個に制限される", () => {
    const content = JSON.stringify({
      short_title: "t",
      summary: "s",
      category: "その他",
      topics: ["a", "b", "c", "d", "e", "f", "g"],
    });
    expect(parseNanoResult(content).topics).toHaveLength(5);
  });
});

describe("clipToSentences", () => {
  it("文数を制限する", () => {
    expect(clipToSentences("あ。い。う。え。", 2)).toBe("あ。い。");
  });
});
