import { useEffect, useState } from "react";
import { api } from "../api";
import type { IOCall } from "../types";

/** Modal showing the prompt/response of an agent's LLM decision at a step. */
export function IOViewer({ runId, agent, step, onClose }: { runId: string; agent: string; step: number; onClose: () => void }) {
  const [recorded, setRecorded] = useState<number[] | null>(null);
  const [cur, setCur] = useState<number | null>(null);
  const [calls, setCalls] = useState<IOCall[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .ioSteps(runId, agent)
      .then(({ steps }) => {
        const sorted = [...steps].sort((a, b) => a - b);
        setRecorded(sorted);
        // the requested step, else the latest decision before it
        const before = sorted.filter((s) => s <= step);
        setCur(before.length ? before[before.length - 1] : (sorted[0] ?? null));
      })
      .catch((e: Error) => setError(e.message));
  }, [runId, agent, step]);

  useEffect(() => {
    if (cur == null) return;
    let stale = false;
    setCalls(null);
    api
      .io(runId, agent, cur)
      .then((d) => {
        if (stale) return;
        setCalls(d.calls);
        setError(null);
      })
      .catch((e: Error) => {
        if (!stale) setError(e.message);
      });
    return () => {
      stale = true;
    };
  }, [runId, agent, cur]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pos = recorded && cur != null ? recorded.indexOf(cur) : -1;
  const go = (d: number) => recorded && setCur(recorded[pos + d]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal window" onClick={(e) => e.stopPropagation()}>
        <div className="window-title">
          <span>
            LLM 入出力 · {agent}
            {cur != null && ` · ステップ ${cur}`}
          </span>
          <button className="btn small" onClick={onClose}>
            閉じる
          </button>
        </div>
        {recorded && recorded.length > 0 && (
          <div className="row">
            <button className="btn small" disabled={pos <= 0} onClick={() => go(-1)}>
              ← 前
            </button>
            <select value={cur ?? ""} onChange={(e) => setCur(Number(e.target.value))}>
              {recorded.map((s) => (
                <option key={s} value={s}>
                  ステップ {s}
                </option>
              ))}
            </select>
            <button className="btn small" disabled={pos < 0 || pos >= recorded.length - 1} onClick={() => go(1)}>
              次 →
            </button>
            {cur !== step && <span className="muted small">（ステップ {step} の記録はありません）</span>}
          </div>
        )}
        {recorded?.length === 0 && (
          <p className="muted">記録がありません（log_agent_io が無効、または歩行中で LLM を呼んでいません）。</p>
        )}
        {error && <p className="err">{error}</p>}
        {cur != null && !calls && !error && <p className="muted">読み込み中…</p>}
        <div className="io-calls">
          {calls?.map((c, i) => (
            <section key={i} className="io-call">
              <h4>
                {calls.length > 1 ? `呼び出し ${i + 1}` : "呼び出し"}
                {c.tag && <span className="tag">{c.tag}</span>}
              </h4>
              <details>
                <summary>プロンプト（{c.prompt.length} 文字）</summary>
                <pre>{c.prompt}</pre>
              </details>
              <div className="io-label">応答</div>
              <pre className="io-response">{c.response}</pre>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
