namespace MovieMakerTts.Core;

public enum SarashinaErrorKind
{
    NoApiKey,
    EmptyText,
    BadRequest,       // 400
    Unauthorized,     // 401
    Forbidden,        // 403(日本国外・不審な接続)
    RateLimited,      // 429
    ServerError,      // 5xx
    Network,
    Timeout,
    InvalidResponse,
}

/// <summary>
/// Sarashina TTS の呼び出しの失敗。<see cref="Exception.Message"/> は、そのままユーザーに見せる日本語の説明。
/// 技術情報(HTTP ステータス、応答の一部など)は <see cref="Detail"/>。API キーは含めない。
/// </summary>
public sealed class SarashinaException : Exception
{
    public SarashinaErrorKind Kind { get; }
    public string Detail { get; }
    public TimeSpan? RetryAfter { get; }

    public SarashinaException(SarashinaErrorKind kind, string userMessage, string detail = "", TimeSpan? retryAfter = null, Exception? inner = null)
        : base(userMessage, inner)
    {
        Kind = kind;
        Detail = detail;
        RetryAfter = retryAfter;
    }
}
