import { useEffect } from "react";
import { api } from "../api";
import { Avatar } from "../components/Avatar";
import { STATUS_LABEL, fmtDateTime, fmtWindow } from "../format";
import { useStore } from "../store";

export function HomePage() {
  const { runs, runsError, refreshRuns } = useStore();
  const anyRunning = runs?.some((r) => r.status === "running" || r.status === "created") ?? false;

  useEffect(() => {
    document.title = "sarashina-ss";
    void refreshRuns();
  }, [refreshRuns]);
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => void refreshRuns(), 5000);
    return () => clearInterval(t);
  }, [anyRunning, refreshRuns]);

  const onDelete = async (id: string) => {
    if (!window.confirm(`シミュレーション ${id} を削除しますか？この操作は取り消せません。`)) return;
    try {
      await api.deleteRun(id);
    } catch (e) {
      window.alert(`削除に失敗しました: ${(e as Error).message}`);
    }
    await refreshRuns();
  };

  return (
    <div className="page">
      <header className="hero">
        <h1>sarashina-ss</h1>
        <p className="muted">LLM エージェントによる社会シミュレーションの記録</p>
      </header>
      <section className="window">
        <div className="window-title">
          <span>シミュレーション一覧</span>
          <button className="btn small" onClick={() => void refreshRuns()}>
            更新
          </button>
        </div>
        {runsError && <p className="err">サーバーに接続できません: {runsError}</p>}
        {runs === null && !runsError && <p className="muted">読み込み中…</p>}
        {runs?.length === 0 && (
          <p className="muted">
            まだシミュレーションがありません。<code>sarashina-ss run</code> で実行してください。
          </p>
        )}
        <ul className="run-list">
          {runs?.map((r) => (
            <li key={r.run_id} className="run-item">
              <a className="run-card" href={`#/run/${encodeURIComponent(r.run_id)}`}>
                <div className="run-card-head">
                  <b className="run-world">{r.world_name}</b>
                  <span className={`badge badge-${r.status}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
                  <code className="run-id">{r.run_id}</code>
                </div>
                {r.memo && <p className="run-memo">{r.memo}</p>}
                <div className="run-meta">
                  <span>ステップ {r.step}</span>
                  <span>時間 {fmtWindow(r.sim_start, r.sim_end)}</span>
                  <span>作成 {fmtDateTime(r.created_at)}</span>
                </div>
                <div className="run-people">
                  {r.persona_names.slice(0, 12).map((n) => (
                    <Avatar key={n} name={n} size={24} sprite={r.sprites?.[n] ?? null} />
                  ))}
                  <span className="muted small">{r.persona_names.length} 人</span>
                </div>
              </a>
              <button
                className="btn small run-delete"
                disabled={r.status === "running"}
                title={r.status === "running" ? "実行中は削除できません" : "削除"}
                onClick={() => void onDelete(r.run_id)}
              >
                削除
              </button>
            </li>
          ))}
        </ul>
      </section>
      <footer className="credit">
        キャラクター素材: <a href="https://pipoya.net/" target="_blank" rel="noreferrer">ぴぽや</a>
      </footer>
    </div>
  );
}
