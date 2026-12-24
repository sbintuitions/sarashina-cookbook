using YukkuriMovieMaker.Plugin;
using MovieMakerTts.Core;

namespace MovieMakerTts;

/// <summary>
/// 設定。API キーは DPAPI で暗号化した文字列だけを保存する。
/// キーの平文を返すプロパティは作らない(設定の保存で、公開プロパティが書き出されるおそれがあるため)。
/// </summary>
public class MovieMakerTtsSettings : SettingsBase<MovieMakerTtsSettings>
{
    public override SettingsCategory Category => SettingsCategory.Voice;
    public override string Name => PluginInfo.DisplayName;
    public override bool HasSettingView => true;

    SettingsView? view;
    public override object SettingView => view ??= new SettingsView(this);

    string protectedApiKey = "";
    /// <summary>保存用。DPAPI で暗号化済み。直接は使わない。</summary>
    public string ProtectedApiKey { get => protectedApiKey; set => Set(ref protectedApiKey, value); }

    public override void Initialize() { }

    /// <summary>設定画面で入力したキーを優先し、なければ環境変数 SARASHINA_API_KEY を使う。</summary>
    internal string GetApiKey()
    {
        var saved = KeyProtector.Unprotect(ProtectedApiKey);
        if (saved.Length > 0) return saved;
        return ApiKeyCleaner.Clean(Environment.GetEnvironmentVariable(PluginInfo.EnvApiKey));
    }

    internal bool HasSavedKey => KeyProtector.Unprotect(ProtectedApiKey).Length > 0;
    internal bool HasEnvKey => ApiKeyCleaner.Clean(Environment.GetEnvironmentVariable(PluginInfo.EnvApiKey)).Length > 0;

    internal void SetApiKey(string? plain)
    {
        var clean = ApiKeyCleaner.Clean(plain);
        var protectedKey = KeyProtector.Protect(clean);
        ProtectedApiKey = protectedKey;
        Save();
        // 設定画面と声の生成は、同じインスタンス(Default)を使っていることをログで確認した(2026-12-21)。
        var same = ReferenceEquals(this, Default);
        DiagLog.Write($"key saved length={clean.Length} sameInstanceAsDefault={same}");
    }
}
