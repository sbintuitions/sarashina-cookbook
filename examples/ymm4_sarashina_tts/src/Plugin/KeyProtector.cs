using System.Security.Cryptography;
using System.Text;

namespace MovieMakerTts;

/// <summary>
/// API キーを、Windows の DPAPI(現在のユーザー)で暗号化して保存する。
/// 別のユーザーや別の PC に設定ファイルをコピーしても、読めない。
/// 同じユーザーで動くプログラムからは読める(ローカルに置く以上、避けられない)。
/// </summary>
internal static class KeyProtector
{
    const string Prefix = "dpapi:";
    static readonly byte[] Entropy = Encoding.UTF8.GetBytes("MovieMakerTts.Sarashina.ApiKey.v1");

    public static string Protect(string plain)
    {
        if (plain.Length == 0) return "";
        var enc = ProtectedData.Protect(Encoding.UTF8.GetBytes(plain), Entropy, DataProtectionScope.CurrentUser);
        return Prefix + Convert.ToBase64String(enc);
    }

    /// <summary>復号できないとき(別ユーザーの設定ファイルなど)は空文字を返す。</summary>
    public static string Unprotect(string stored)
    {
        if (!stored.StartsWith(Prefix, StringComparison.Ordinal)) return "";
        try
        {
            var enc = Convert.FromBase64String(stored[Prefix.Length..]);
            return Encoding.UTF8.GetString(ProtectedData.Unprotect(enc, Entropy, DataProtectionScope.CurrentUser));
        }
        catch (Exception e) when (e is CryptographicException or FormatException)
        {
            return "";
        }
    }
}
