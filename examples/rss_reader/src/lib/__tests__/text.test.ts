import { describe, expect, it } from "vitest";
import { detectLanguage, stripHtml, truncateByChars } from "../text";
import { prepareSpeechText } from "../tts";

describe("stripHtml", () => {
  it("タグと実体参照を除去する", () => {
    expect(stripHtml("<p>こんにちは<b>世界</b></p>")).toBe("こんにちは 世界");
  });

  it("script/styleブロックを丸ごと除去する", () => {
    const result = stripHtml("<div>本文<script>alert('x')</script><style>.a{}</style>続き</div>");
    expect(result).toBe("本文 続き");
  });

  it("名前付き実体と数値実体をデコードする", () => {
    expect(stripHtml("A &amp; B &#x27;C&#39; &quot;D&quot;")).toBe("A & B 'C' \"D\"");
  });

  it("連続する空白を圧縮する", () => {
    expect(stripHtml("a\n\n  b\tc")).toBe("a b c");
  });
});

describe("truncateByChars", () => {
  it("上限以内ならそのまま返す", () => {
    expect(truncateByChars("あいう", 3)).toBe("あいう");
  });

  it("コードポイント単位で切り詰め、サロゲートペアを壊さない", () => {
    const text = "𩸽うに";
    const result = truncateByChars(text, 2);
    expect(Array.from(result).length).toBe(2);
    expect(result).toBe("𩸽…");
  });
});

describe("detectLanguage", () => {
  it("日本語を判定する", () => {
    expect(detectLanguage("東京都心で初雪を観測しました。気温は氷点下まで下がる見込みです。")).toBe("ja");
  });

  it("英語を判定する", () => {
    expect(detectLanguage("The company announced a new data center region in Tokyo next year.")).toBe("en");
  });

  it("英語の常用語を含まないラテン文字テキストはotherを返す", () => {
    expect(detectLanguage("Bonjour, ceci est un exemple de texte en français.")).toBe("other");
    expect(detectLanguage("Правительство объявило о новых мерах.")).toBe("other");
    expect(detectLanguage("12345")).toBe("other");
  });
});

describe("prepareSpeechText", () => {
  it("未対応文字を置換・除去する", () => {
    const { text } = prepareSpeechText("価格は…1,000・円です☆ ※送料別");
    expect(text).not.toMatch(/[…☆※・]/);
    expect(text).toContain("、"); // …と・は読点に置換
  });

  it("絵文字を除去する", () => {
    const { text } = prepareSpeechText("今日は晴れです☀️暖かいですね。");
    expect(text).toBe("今日は晴れです暖かいですね。");
  });

  it("700文字以内に文の区切りで切り詰める", () => {
    const sentence = "これはテスト用の文章です。".repeat(200); // 2600文字
    const { text, truncated } = prepareSpeechText(sentence);
    expect(truncated).toBe(true);
    expect(Array.from(text!).length).toBeLessThanOrEqual(700);
    expect(text!.endsWith("。")).toBe(true);
  });

  it("2文字未満になる場合はnullを返す", () => {
    const { text } = prepareSpeechText("☆☆☀️");
    expect(text).toBeNull();
  });

  it("改行を読点に変換する", () => {
    const { text } = prepareSpeechText("一行目\n二行目");
    expect(text).toBe("一行目。二行目");
  });
});
