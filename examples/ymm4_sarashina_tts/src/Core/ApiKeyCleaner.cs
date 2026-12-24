namespace MovieMakerTts.Core;

public static class ApiKeyCleaner
{
    /// <summary>
    /// 貼り付けで混ざる、改行・空白・制御文字(Ctrl+V が文字になった場合など)を取り除く。
    /// 印字できる ASCII(0x21〜0x7E)だけを残す。
    /// </summary>
    public static string Clean(string? key)
    {
        if (string.IsNullOrEmpty(key)) return "";
        var chars = key.Where(c => c >= '!' && c <= '~').ToArray();
        return new string(chars);
    }
}
