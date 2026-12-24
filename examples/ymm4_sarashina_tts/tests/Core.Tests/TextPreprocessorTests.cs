using MovieMakerTts.Core;

namespace Core.Tests;

public class TextPreprocessorTests
{
    [Theory]
    [InlineData("えっ…本当ですか", "えっ、本当ですか")]
    [InlineData("えっ……本当", "えっ、本当")]         // 連続する省略記号は読点 1 つ
    [InlineData("楽しい♪です※ね★☆", "楽しいですね")]
    [InlineData("①と②", "1と2")]
    [InlineData("やった😀🎉ね", "やったね")]
    [InlineData("a\tb", "a b")]
    [InlineData("㈱サラシナ", "(株)サラシナ")]
    [InlineData("3×4", "3かける4")]
    [InlineData("30°", "30度")]
    [InlineData("￥500", "円500")]
    [InlineData("㌔", "キロ")]
    [InlineData("㋐", "ア")]
    [InlineData("ジョン・スミス", "ジョン、スミス")]
    [InlineData("ラーメン", "ラーメン")]
    [InlineData("a~b", "a〜b")]
    [InlineData("＜ＡＢ＞", "ＡＢ")]
    [InlineData("か゛", "か")]   // 単独の濁点は取り除く
    public void Normalize_replaces_or_removes_unsupported_characters(string input, string expected)
        => Assert.Equal(expected, TextPreprocessor.Normalize(input));

    [Fact]
    public void Normalize_output_contains_only_supported_characters()
    {
        var all = string.Concat(Enumerable.Range(0x20, 0xFFFF - 0x20)
            .Where(i => i is < 0xD800 or > 0xDFFF).Select(i => (char)i));
        var result = TextPreprocessor.Normalize(all);
        Assert.All(result, c => Assert.True(TextPreprocessor.IsSupported(c), $"U+{(int)c:X4}"));
    }

    [Theory]
    [InlineData("こんにちは。ＡＢＣ123、「テスト」(OK)!?")]
    [InlineData("ｱｲｳｴｵ ﾊﾞﾅﾅ")]
    [InlineData("々〆〇〜～")]
    public void Normalize_keeps_supported_text_unchanged(string s)
        => Assert.Equal(s, TextPreprocessor.Normalize(s));

    [Fact]
    public void Normalize_unifies_line_breaks()
        => Assert.Equal("あ\nい\nう", TextPreprocessor.Normalize("あ\r\nい\rう"));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("😀😀")]
    [InlineData("。。。")]
    [InlineData("♪♪")]
    public void Prepare_rejects_text_with_nothing_to_read(string? input)
    {
        var e = Assert.Throws<SarashinaException>(() => TextPreprocessor.Prepare(input));
        Assert.Equal(SarashinaErrorKind.EmptyText, e.Kind);
    }

    [Fact]
    public void Prepare_pads_a_single_character()
        => Assert.Equal(new[] { "あ。" }, TextPreprocessor.Prepare("あ"));

    [Fact]
    public void Prepare_returns_one_chunk_for_normal_text()
        => Assert.Equal(new[] { "こんにちは。" }, TextPreprocessor.Prepare("こんにちは。"));

    [Fact]
    public void Split_breaks_at_sentence_end_within_the_limit()
    {
        var s = string.Concat(Enumerable.Repeat("あいうえお。", 5));   // 30 文字
        var chunks = TextPreprocessor.Split(s, 12);
        Assert.All(chunks, c => Assert.InRange(c.Length, 2, 12));
        Assert.Equal(s, string.Concat(chunks));
        Assert.All(chunks, c => Assert.EndsWith("。", c));
    }

    [Fact]
    public void Split_prefers_comma_when_there_is_no_sentence_end()
    {
        var s = "あいうえお、かきくけこ、さしすせそ";                     // 17 文字
        var chunks = TextPreprocessor.Split(s, 8);
        Assert.Equal(s, string.Concat(chunks));
        Assert.All(chunks, c => Assert.True(c.Length <= 8));
        Assert.EndsWith("、", chunks[0]);
    }

    [Fact]
    public void Split_hard_cuts_when_there_is_no_break_point()
    {
        var s = new string('あ', 25);
        var chunks = TextPreprocessor.Split(s, 10);
        Assert.Equal(new[] { 10, 10, 5 }, chunks.Select(c => c.Length).ToArray());
    }

    [Fact]
    public void Prepare_keeps_every_chunk_within_700()
    {
        var s = string.Concat(Enumerable.Repeat("これはテストの文章です。", 120));   // 約 1440 文字
        var chunks = TextPreprocessor.Prepare(s);
        Assert.True(chunks.Count >= 3);
        Assert.All(chunks, c => Assert.InRange(c.Length, 2, TextPreprocessor.MaxChars));
        Assert.Equal(s, string.Concat(chunks));
    }
}
