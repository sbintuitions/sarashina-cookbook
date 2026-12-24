using MovieMakerTts.Core;

namespace MovieMakerTts;

/// <summary>プロセスで 1 つだけ持つ部品(HTTP クライアントとレートリミッタは共有する)。</summary>
internal static class SarashinaRuntime
{
    static readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(60) };
    static readonly RateLimiter limiter = new();   // 1 分に 30 回(sarashina3.2-tts の公式の上限)
    static readonly SpeechService service = new(
        new SarashinaClient(http, () => MovieMakerTtsSettings.Default.GetApiKey()),
        limiter);

    public static Task<byte[]> SynthesizeAsync(string text, string voice, double speed, CancellationToken ct)
        => service.SynthesizeAsync(text, voice, speed, ct);
}
