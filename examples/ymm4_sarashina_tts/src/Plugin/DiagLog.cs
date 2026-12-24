using System.Text;

namespace MovieMakerTts;

/// <summary>
/// 動作の記録(%LOCALAPPDATA%\MovieMakerTts\log.txt)。時刻・声・文字数・所要時間・失敗の種類だけを書く。
/// セリフの本文と API キーは書かない。
/// </summary>
internal static class DiagLog
{
    static readonly object gate = new();
    static readonly string path = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MovieMakerTts", "log.txt");

    public static void Write(string message)
    {
        try
        {
            lock (gate)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                if (File.Exists(path) && new FileInfo(path).Length > 1_000_000) File.Delete(path);   // 肥大化を防ぐ
                File.AppendAllText(path, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} {message}{Environment.NewLine}", Encoding.UTF8);
            }
        }
        catch
        {
            // 記録に失敗しても、音声の生成は止めない
        }
    }
}
