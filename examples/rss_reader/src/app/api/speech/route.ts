import { SarashinaApiError, speechAudio } from "@/lib/sarashina";
import { prepareSpeechText } from "@/lib/tts";
import { SpeechRequestSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 要約テキストをTTS(sarashina3.2-tts)で音声化して返すバックエンドプロキシ。
 * テキストは公式仕様(2〜700文字・対応文字リスト)に合わせて正規化してから送る。
 */
export async function POST(req: Request): Promise<Response> {
  const apiKey = req.headers.get("x-sarashina-api-key")?.trim();
  if (!apiKey) {
    return Response.json({ error: "APIキーが入力されていません。サイドバーでキーを入力してください。" }, { status: 401 });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return Response.json({ error: "リクエストボディがJSONとして不正です。" }, { status: 400 });
  }

  const parsed = SpeechRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      { error: `リクエストの内容が不正です: ${parsed.error.issues[0]?.message ?? "入力値を確認してください"}` },
      { status: 400 }
    );
  }

  const prepared = prepareSpeechText(parsed.data.text);
  if (!prepared.text) {
    return Response.json(
      { error: "読み上げできるテキストがありません。要約が短すぎるか、対応文字のみで構成されています。" },
      { status: 400 }
    );
  }

  try {
    const audio = await speechAudio(apiKey, {
      input: prepared.text,
      voice: parsed.data.voice,
      speed: parsed.data.speed,
      format: parsed.data.format,
    });
    const contentType = audio.headers.get("content-type") ?? "audio/wav";
    return new Response(audio.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "X-Speech-Truncated": prepared.truncated ? "1" : "0",
      },
    });
  } catch (err) {
    if (err instanceof SarashinaApiError) {
      console.error(`[speech] Sarashina API error: ${err.message}`);
      const status =
        err.status === 401 ? 401 : err.status === 403 ? 403 : err.status === 400 ? 400 : 502;
      return Response.json({ error: err.message }, { status });
    }
    console.error("[speech] unexpected error", err);
    return Response.json({ error: "音声の生成中に予期しないエラーが発生しました。" }, { status: 500 });
  }
}
