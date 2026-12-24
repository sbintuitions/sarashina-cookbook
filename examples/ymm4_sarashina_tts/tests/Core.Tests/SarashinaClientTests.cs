using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using MovieMakerTts.Core;

namespace Core.Tests;

public class SarashinaClientTests
{
    static (SarashinaClient Client, FakeHandler Handler) Make(string? key = "sk-test-KEY")
    {
        var h = new FakeHandler();
        return (new SarashinaClient(new HttpClient(h), () => key), h);
    }

    static HttpResponseMessage Status(HttpStatusCode code, string body = "", Action<HttpResponseMessage>? tweak = null)
    {
        var r = new HttpResponseMessage(code) { Content = new StringContent(body) };
        tweak?.Invoke(r);
        return r;
    }

    [Fact]
    public async Task Sends_the_expected_request_and_returns_the_wav()
    {
        var (client, h) = Make("  sk-test\n-KEY ");
        var wav = Wav.Make(100);
        h.Enqueue(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(wav) });

        var result = await client.SynthesizeAsync(new SpeechRequest("こんにちは", "ja_m_1", 1.5), default);

        Assert.Equal(wav, result);
        var (req, body) = Assert.Single(h.Calls);
        Assert.Equal("https://api.sarashina.ai/v1/audio/speech", req.RequestUri!.ToString());
        Assert.Equal("Bearer", req.Headers.Authorization!.Scheme);
        Assert.Equal("sk-test-KEY", req.Headers.Authorization.Parameter);   // 空白と改行は除かれる
        Assert.Equal("SarashinaTTS-YMM4-Plugin/0.1.0", req.Headers.UserAgent.ToString());
        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        Assert.Equal("sarashina3.2-tts", root.GetProperty("model").GetString());
        Assert.Equal("こんにちは", root.GetProperty("input").GetString());
        Assert.Equal("ja_m_1", root.GetProperty("voice").GetString());
        Assert.Equal("wav", root.GetProperty("response_format").GetString());
        Assert.Equal(1.5, root.GetProperty("speed").GetDouble());
        Assert.Equal(SarashinaClient.Seed, root.GetProperty("seed").GetInt32());
    }

    [Theory]
    [InlineData(10.0, 4.0)]
    [InlineData(0.01, 0.25)]
    public async Task Speed_is_clamped_to_the_supported_range(double given, double sent)
    {
        var (client, h) = Make();
        h.Enqueue(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Wav.Make(10)) });
        await client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", given), default);
        using var doc = JsonDocument.Parse(h.Calls[0].Body);
        Assert.Equal(sent, doc.RootElement.GetProperty("speed").GetDouble());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("  \n ")]
    public async Task Missing_key_fails_without_calling_the_api(string? key)
    {
        var (client, h) = Make(key);
        var e = await Assert.ThrowsAsync<SarashinaException>(() => client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", 1), default));
        Assert.Equal(SarashinaErrorKind.NoApiKey, e.Kind);
        Assert.Empty(h.Calls);
    }

    [Theory]
    [InlineData(HttpStatusCode.BadRequest, SarashinaErrorKind.BadRequest, "400")]
    [InlineData(HttpStatusCode.Unauthorized, SarashinaErrorKind.Unauthorized, "401")]
    [InlineData(HttpStatusCode.Forbidden, SarashinaErrorKind.Forbidden, "403")]
    [InlineData(HttpStatusCode.InternalServerError, SarashinaErrorKind.ServerError, "500")]
    [InlineData(HttpStatusCode.BadGateway, SarashinaErrorKind.ServerError, "502")]
    public async Task Http_errors_become_japanese_messages(HttpStatusCode code, SarashinaErrorKind kind, string codeText)
    {
        var (client, h) = Make();
        h.Enqueue(Status(code, "{\"error\":\"echo: あいうえお\"}"));
        var e = await Assert.ThrowsAsync<SarashinaException>(() => client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", 1), default));
        Assert.Equal(kind, e.Kind);
        Assert.Contains(codeText, e.Message);
        Assert.Contains("HTTP " + codeText, e.Detail);
        Assert.DoesNotContain("sk-test", e.Message + e.Detail);   // キーは出さない
        Assert.DoesNotContain("echo", e.Message + e.Detail);      // 応答の本文(入力のエコーなど)は出さない
    }

    [Fact]
    public async Task Rate_limit_reads_retry_after()
    {
        var (client, h) = Make();
        h.Enqueue(Status(HttpStatusCode.TooManyRequests, "", r => r.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromSeconds(7))));
        var e = await Assert.ThrowsAsync<SarashinaException>(() => client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", 1), default));
        Assert.Equal(SarashinaErrorKind.RateLimited, e.Kind);
        Assert.Equal(TimeSpan.FromSeconds(7), e.RetryAfter);
        Assert.Contains("7 秒", e.Message);
    }

    [Fact]
    public async Task Rate_limit_without_retry_after_defaults_to_ten_seconds()
    {
        var (client, h) = Make();
        h.Enqueue(Status(HttpStatusCode.TooManyRequests));
        var e = await Assert.ThrowsAsync<SarashinaException>(() => client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", 1), default));
        Assert.Equal(TimeSpan.FromSeconds(10), e.RetryAfter);
    }

    [Fact]
    public async Task Non_wav_success_is_an_invalid_response()
    {
        var (client, h) = Make();
        h.Enqueue(Status(HttpStatusCode.OK, "<html>oops</html>"));
        var e = await Assert.ThrowsAsync<SarashinaException>(() => client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", 1), default));
        Assert.Equal(SarashinaErrorKind.InvalidResponse, e.Kind);
    }

    [Fact]
    public async Task Connection_failure_is_a_network_error()
    {
        var (client, h) = Make();
        h.Enqueue(_ => throw new HttpRequestException("name resolution failed"));
        var e = await Assert.ThrowsAsync<SarashinaException>(() => client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", 1), default));
        Assert.Equal(SarashinaErrorKind.Network, e.Kind);
        Assert.Contains("name resolution failed", e.Detail);
    }

    [Fact]
    public async Task Timeout_is_reported_as_timeout_but_cancellation_is_not_swallowed()
    {
        var (client, h) = Make();
        h.Enqueue(_ => throw new TaskCanceledException("timeout"));
        var e = await Assert.ThrowsAsync<SarashinaException>(() => client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", 1), default));
        Assert.Equal(SarashinaErrorKind.Timeout, e.Kind);

        using var cts = new CancellationTokenSource();
        cts.Cancel();
        h.Enqueue(_ => throw new TaskCanceledException("cancelled"));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => client.SynthesizeAsync(new SpeechRequest("あい", "ja_f_1", 1), cts.Token));
    }
}
