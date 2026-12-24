using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace MovieMakerTts.Core;

public sealed record SpeechRequest(string Text, string Voice, double Speed);

public interface ISpeechClient
{
    Task<byte[]> SynthesizeAsync(SpeechRequest request, CancellationToken ct);
}

/// <summary>Sarashina TTS API への 1 リクエスト。レート制限や再試行は <see cref="SpeechService"/> が扱う。</summary>
public sealed class SarashinaClient : ISpeechClient
{
    public const string DefaultEndpoint = "https://api.sarashina.ai/v1/audio/speech";
    public const string Model = "sarashina3.2-tts";
    /// <summary>このプラグインからのリクエストだと分かるようにする User-Agent。</summary>
    public const string UserAgent = "SarashinaTTS-YMM4-Plugin/0.1.0";

    public const int Seed = 42;   // 固定。同じ入力で、再生成しても声が変わらないようにする

    readonly HttpClient http;
    readonly Func<string?> apiKey;
    readonly Uri endpoint;

    public SarashinaClient(HttpClient http, Func<string?> apiKey, string endpoint = DefaultEndpoint)
    {
        this.http = http;
        this.apiKey = apiKey;
        this.endpoint = new Uri(endpoint);
    }

    public async Task<byte[]> SynthesizeAsync(SpeechRequest request, CancellationToken ct)
    {
        var key = ApiKeyCleaner.Clean(apiKey());
        if (key.Length == 0)
            throw new SarashinaException(SarashinaErrorKind.NoApiKey,
                "Sarashina の API キーが設定されていません。YMM4 の「ファイル」→「設定」(英語表示では File → Settings)を開き、左の一覧の「Sarashina TTS」で API キーを保存してください。");

        var speed = Math.Clamp(request.Speed, 0.25, 4.0);
        var body = JsonSerializer.Serialize(new
        {
            model = Model,
            input = request.Text,
            voice = request.Voice,
            response_format = "wav",
            speed,
            seed = Seed,
        });

        using var msg = new HttpRequestMessage(HttpMethod.Post, endpoint)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        msg.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        msg.Headers.TryAddWithoutValidation("User-Agent", UserAgent);

        HttpResponseMessage resp;
        try
        {
            resp = await http.SendAsync(msg, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new SarashinaException(SarashinaErrorKind.Timeout,
                "Sarashina からの応答がありませんでした(タイムアウト)。しばらくしてから、もう一度お試しください。");
        }
        catch (HttpRequestException e)
        {
            throw new SarashinaException(SarashinaErrorKind.Network,
                "Sarashina に接続できませんでした。ネットワーク接続を確認してください。", e.Message, inner: e);
        }

        using (resp)
        {
            var status = (int)resp.StatusCode;
            if (resp.IsSuccessStatusCode)
            {
                var bytes = await resp.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
                if (!WavUtil.LooksLikeWav(bytes))
                    throw new SarashinaException(SarashinaErrorKind.InvalidResponse,
                        "Sarashina から、音声ではない応答が返りました。", $"HTTP {status}, {bytes.Length} bytes");
                return bytes;
            }

            // 応答本文は読まない・出さない(サーバーが入力をそのまま返す場合に、セリフが画面やログに残らないように)
            var detail = $"HTTP {status}";
            throw resp.StatusCode switch
            {
                HttpStatusCode.BadRequest => new SarashinaException(SarashinaErrorKind.BadRequest,
                    "Sarashina に受け付けられませんでした(400)。使えない文字が含まれているか、文章の長さが 2〜700 文字の範囲外の可能性があります。", detail),
                HttpStatusCode.Unauthorized => new SarashinaException(SarashinaErrorKind.Unauthorized,
                    "Sarashina の API キーが正しくありません(401)。設定のキーを確認してください。", detail),
                HttpStatusCode.Forbidden => new SarashinaException(SarashinaErrorKind.Forbidden,
                    "Sarashina へのアクセスが拒否されました(403)。日本国外からの接続、または不審な接続と判断された可能性があります。", detail),
                HttpStatusCode.TooManyRequests => RateLimited(resp, detail),
                >= HttpStatusCode.InternalServerError => new SarashinaException(SarashinaErrorKind.ServerError,
                    $"Sarashina のサーバーでエラーが発生しました({status})。しばらくしてから、もう一度お試しください。", detail),
                _ => new SarashinaException(SarashinaErrorKind.BadRequest,
                    $"Sarashina から予期しない応答が返りました({status})。", detail),
            };
        }
    }

    static SarashinaException RateLimited(HttpResponseMessage resp, string detail)
    {
        var ra = resp.Headers.RetryAfter?.Delta
                 ?? (resp.Headers.RetryAfter?.Date is { } d ? d - DateTimeOffset.UtcNow : null);
        var wait = ra is { } v && v > TimeSpan.Zero ? v : TimeSpan.FromSeconds(10);
        var sec = (int)Math.Ceiling(wait.TotalSeconds);
        return new SarashinaException(SarashinaErrorKind.RateLimited,
            $"Sarashina TTS の上限(1 分あたりの回数)に達しました(429)。約 {sec} 秒後に、もう一度お試しください。",
            detail, retryAfter: wait);
    }

}
