using MovieMakerTts.Core;

namespace Core.Tests;

public class SpeechServiceTests
{
    static (SpeechService Service, FakeSpeechClient Client, FakeClock Clock) Make(int max = 6)
    {
        var clock = new FakeClock();
        var limiter = new RateLimiter(max, TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(90), clock.Get, clock.Delay);
        var client = new FakeSpeechClient();
        return (new SpeechService(client, limiter), client, clock);
    }

    [Fact]
    public async Task Short_text_is_one_request_with_cleaned_text()
    {
        var (svc, client, _) = Make();
        await svc.SynthesizeAsync("えっ…本当?", "ja_f_2", 1.25);
        var r = Assert.Single(client.Requests);
        Assert.Equal("えっ、本当?", r.Text);
        Assert.Equal("ja_f_2", r.Voice);
        Assert.Equal(1.25, r.Speed);
    }

    [Fact]
    public async Task Long_text_is_split_into_requests_and_the_audio_is_joined()
    {
        var (svc, client, _) = Make();
        client.Results.Enqueue(Wav.Make(100));
        client.Results.Enqueue(Wav.Make(200));
        client.Results.Enqueue(Wav.Make(300));
        var text = string.Concat(Enumerable.Repeat("これはテストの文章です。", 120));
        var wav = await svc.SynthesizeAsync(text, "ja_f_1", 1);
        Assert.Equal(3, client.Requests.Count);
        Assert.Equal(44 + 600 * 2, wav.Length);
    }

    [Fact]
    public async Task Rate_limited_response_waits_for_retry_after_and_retries_once()
    {
        var (svc, client, clock) = Make();
        client.Results.Enqueue(new SarashinaException(SarashinaErrorKind.RateLimited, "429", retryAfter: TimeSpan.FromSeconds(8)));
        client.Results.Enqueue(Wav.Make(100));
        await svc.SynthesizeAsync("こんにちは", "ja_f_1", 1);
        Assert.Equal(2, client.Requests.Count);
        Assert.Equal(8, clock.Delays.Sum(d => d.TotalSeconds), 3);
    }

    [Fact]
    public async Task Second_rate_limit_is_reported_to_the_user()
    {
        var (svc, client, _) = Make();
        client.Results.Enqueue(new SarashinaException(SarashinaErrorKind.RateLimited, "429", retryAfter: TimeSpan.FromSeconds(8)));
        client.Results.Enqueue(new SarashinaException(SarashinaErrorKind.RateLimited, "429", retryAfter: TimeSpan.FromSeconds(8)));
        var e = await Assert.ThrowsAsync<SarashinaException>(() => svc.SynthesizeAsync("こんにちは", "ja_f_1", 1));
        Assert.Equal(SarashinaErrorKind.RateLimited, e.Kind);
        Assert.Equal(2, client.Requests.Count);
    }

    [Fact]
    public async Task Other_errors_are_not_retried()
    {
        var (svc, client, _) = Make();
        client.Results.Enqueue(new SarashinaException(SarashinaErrorKind.Unauthorized, "401"));
        var e = await Assert.ThrowsAsync<SarashinaException>(() => svc.SynthesizeAsync("こんにちは", "ja_f_1", 1));
        Assert.Equal(SarashinaErrorKind.Unauthorized, e.Kind);
        Assert.Single(client.Requests);
    }

    [Fact]
    public async Task Empty_text_fails_before_any_request()
    {
        var (svc, client, _) = Make();
        var e = await Assert.ThrowsAsync<SarashinaException>(() => svc.SynthesizeAsync("😀", "ja_f_1", 1));
        Assert.Equal(SarashinaErrorKind.EmptyText, e.Kind);
        Assert.Empty(client.Requests);
    }

    [Fact]
    public async Task The_limit_is_shared_across_calls()
    {
        var (svc, client, clock) = Make(max: 2);
        for (var i = 0; i < 3; i++) await svc.SynthesizeAsync($"こんにちは{i}", "ja_f_1", 1);
        Assert.Equal(3, client.Requests.Count);
        Assert.Equal(60, clock.Delays.Sum(d => d.TotalSeconds), 3);   // 3 回目は 60 秒待つ
    }
}

public class ApiKeyCleanerTests
{
    [Theory]
    [InlineData("abc123", "abc123")]
    [InlineData("  abc\r\n123 ", "abc123")]
    [InlineData("\u0016abc", "abc")]          // Ctrl+V が文字として入った場合(PoC で起きた)
    [InlineData("あabc", "abc")]
    [InlineData(null, "")]
    public void Clean_keeps_only_printable_ascii(string? input, string expected)
        => Assert.Equal(expected, ApiKeyCleaner.Clean(input));
}
