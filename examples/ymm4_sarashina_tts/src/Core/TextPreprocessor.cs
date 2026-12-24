using System.Globalization;
using System.Text;

namespace MovieMakerTts.Core;

/// <summary>
/// 送信前の整形。API が 400 にする文字を置換・除去し、2〜700 文字に収める。
/// </summary>
public static class TextPreprocessor
{
    public const int MaxChars = 700;
    public const int MinChars = 2;

    public static IReadOnlyList<string> Prepare(string? text, int maxChars = MaxChars)
    {
        var t = Normalize(text);
        if (!t.Any(char.IsLetterOrDigit))
            throw new SarashinaException(SarashinaErrorKind.EmptyText,
                "読み上げられる文字がありません。(未対応の文字だけだった可能性があります)",
                $"normalized length={t.Length}");
        if (t.Length < MinChars) t += "。";
        return Split(t, maxChars);
    }

    public static string Normalize(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        // サロゲート(絵文字など)は先に取り除く。単独のサロゲートは Normalize が例外にするため。
        var s = string.Concat(text.Where(c => !char.IsSurrogate(c) && !IsNonCharacter(c))).Normalize(NormalizationForm.FormC)
                    .Replace("\r\n", "\n").Replace('\r', '\n');
        var sb = new StringBuilder(s.Length);
        foreach (var c in s)
        {
            if (c == '\t') { sb.Append(' '); continue; }
            if (IsSupported(c)) { sb.Append(c); continue; }
            Convert(c, sb);
        }
        return sb.ToString().Trim();
    }

    /// <summary>
    /// API の「対応文字」(公式ドキュメント、2026-12-21 確認)。ここに無い文字は 400 になる。
    /// 長音符「ー」はカタカナとして含まれると解釈している(実 API では未確認)。
    /// 中黒「・」は記載がないので、対応外として扱う。
    /// </summary>
    public static bool IsSupported(char c)
    {
        if (c >= '0' && c <= '9') return true;
        if (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z') return true;
        if (c >= '０' && c <= '９' || c >= 'Ａ' && c <= 'Ｚ' || c >= 'ａ' && c <= 'ｚ') return true;
        if (c >= '\u3041' && c <= '\u3096') return true;                 // ひらがな(゛゜の単独形 309B/309C は含まない)
        if (c == '\u309D' || c == '\u309E' || c == '\u309F') return true;
        if (c >= '\u30A1' && c <= '\u30FA' || c >= '\u30FC' && c <= '\u30FF') return true;   // カタカナ(゠ 30A0 と ・ 30FB を除く)
        if (c >= '\uFF66' && c <= '\uFF9F') return true;                 // 半角カナ
        if (c >= '\u3400' && c <= '\u4DBF' || c >= '\u4E00' && c <= '\u9FFF') return true;   // 漢字
        if (c == '々' || c == '〇' || c == '〆') return true;
        if (c == ' ' || c == '　' || c == '\n') return true;
        return "!$%&',-./:?、！＄％＆＇，－．／：？～。〜「」『』【】〈〉《》〔〕（）｢｣()".Contains(c);
    }

    // Unicode の非文字(U+FDD0〜FDEF、U+FFFE、U+FFFF)。Normalize が例外にする。
    static bool IsNonCharacter(char c) => c >= '\uFDD0' && c <= '\uFDEF' || c == '\uFFFE' || c == '\uFFFF';

    /// <summary>対応外の文字を、読める形に置き換えるか、取り除く。</summary>
    static void Convert(char c, StringBuilder sb)
    {
        switch (c)
        {
            case '…': case '‥': case '・': case ';': case '；': case '―': case '—': case '–':
                AppendComma(sb); return;
            case '×': sb.Append("かける"); return;
            case '°': case '℃': sb.Append("度"); return;
            case '￥': case '¥': sb.Append('円'); return;
            case '‐': case '‑': case '−': sb.Append('-'); return;
            case '~': sb.Append('〜'); return;
            case '[': case '［': sb.Append('「'); return;
            case ']': case '］': sb.Append('」'); return;
        }
        // ①→1、㈱→(株)、㌔→キロ、半角の濁点など、互換分解で対応文字になるものは分解した結果を使う。
        string d;
        try { d = c.ToString().Normalize(NormalizationForm.FormKC); }
        catch (ArgumentException) { return; }   // 分解できない文字は取り除く
        if (d == c.ToString()) return;   // 絵文字、♪、※、サロゲートなどは取り除く
        foreach (var x in d) if (IsSupported(x)) sb.Append(x);
    }

    static void AppendComma(StringBuilder sb)
    {
        if (sb.Length > 0 && sb[^1] == '、') return;   // 「……」は 1 つの読点にまとめる
        sb.Append('、');
    }

    /// <summary>maxChars を超える場合は、文末(。！？改行)、なければ読点・空白、それもなければ強制的に切る。</summary>
    public static IReadOnlyList<string> Split(string text, int maxChars = MaxChars)
    {
        var result = new List<string>();
        var pos = 0;
        while (text.Length - pos > maxChars)
        {
            var end = FindBreak(text, pos, maxChars);
            AddChunk(result, text[pos..end]);
            pos = end;
        }
        AddChunk(result, text[pos..]);
        return result;
    }

    static int FindBreak(string text, int pos, int maxChars)
    {
        var window = text.AsSpan(pos, maxChars);
        var i = window.LastIndexOfAny("。！？\n");
        if (i < 0) i = window.LastIndexOfAny("、, 　");
        return i < 0 ? pos + maxChars : pos + i + 1;
    }

    static void AddChunk(List<string> result, string chunk)
    {
        chunk = chunk.Trim();
        if (chunk.Length == 0 || !chunk.Any(char.IsLetterOrDigit)) return;   // 記号だけの断片は送らない
        if (chunk.Length < MinChars) chunk += "。";
        result.Add(chunk);
    }
}
