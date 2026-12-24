namespace MovieMakerTts;

/// <summary>名前や識別子はここに集める(表示名は後から変えられる)。</summary>
internal static class PluginInfo
{
    // 表示名(2026-12-21 に「Sarashina TTS」に決定。名称の使用可否は未確認)。
    public const string DisplayName = "Sarashina TTS";

    // 保存されるプロジェクトに残る識別子。公開後は変えない(変える場合は IsMatch で旧 ID も受ける)。
    public const string ApiId = "MovieMakerTts.Sarashina";

    public const string EnvApiKey = "SARASHINA_API_KEY";
}
