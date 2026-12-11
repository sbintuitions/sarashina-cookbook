import { useEffect, useMemo, useState } from "react";
import { AgentPanel } from "../components/AgentPanel";
import { Avatar } from "../components/Avatar";
import { EventFeed } from "../components/EventFeed";
import { STATUS_LABEL, fmtClock, fmtDay, speech } from "../format";
import { MapCanvas } from "../render/MapCanvas";
import { useCurrent, useStore } from "../store";

const SPEEDS = [1, 2, 4, 8]; // steps per second

export function RunPage({ runId }: { runId: string }) {
  const { meta, world, runError, steps, live, cursor, selected, setCursor, select, openRun, closeRun } = useStore();
  const { idx, line } = useCurrent();
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [tab, setTab] = useState<"feed" | "agent">("feed");

  useEffect(() => {
    openRun(runId);
    return closeRun;
  }, [runId, openRun, closeRun]);
  useEffect(() => {
    document.title = `${meta?.world_name ?? "run"} - sarashina-ss`;
  }, [meta?.world_name]);

  // Replay: advance one step per tick; reaching the end switches to following.
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const { steps: ss, cursor: c, setCursor: set } = useStore.getState();
      const lastIdx = ss.length - 1;
      const cur = c == null ? lastIdx : c;
      if (cur + 1 >= lastIdx) {
        set(null);
        setPlaying(false);
      } else set(cur + 1);
    }, 1000 / SPEEDS[speed]);
    return () => clearInterval(timer);
  }, [playing, speed]);

  const lastIdx = steps.length - 1;
  const following = cursor == null;
  const names = useMemo(() => meta?.persona_names ?? Object.keys(line?.positions ?? {}), [meta, line]);

  // Recent speech per agent, shown as bubbles for about one round of turns.
  const bubbles = useMemo(() => {
    const out = new Map<string, string>();
    const window = Math.max(3, names.length);
    for (let i = Math.max(0, idx - window + 1); i <= idx; i++)
      for (const e of steps[i]?.events ?? []) if (e.kind === "say") out.set(e.agent, speech(e.text));
    return out;
  }, [steps, idx, names.length]);

  const pick = (name: string | null) => {
    select(name);
    if (name) setTab("agent");
  };
  const seek = (i: number) => {
    setPlaying(false);
    setCursor(i >= lastIdx ? null : Math.max(0, i));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea")) return;
      if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === "ArrowRight") seek(idx + 1);
      else if (e.key === "ArrowLeft") seek(idx - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const togglePlay = () => {
    if (playing) return setPlaying(false);
    if (idx >= lastIdx) setCursor(0); // replaying from the end restarts
    setPlaying(true);
  };

  return (
    <div className="run">
      <header className="topbar">
        <a className="btn small" href="#/">
          ← 一覧
        </a>
        <div className="title">
          <b>{meta?.world_name ?? world?.name ?? "…"}</b>
          <code className="run-id">{runId}</code>
        </div>
        {meta && <span className={`badge badge-${meta.status}`}>{STATUS_LABEL[meta.status] ?? meta.status}</span>}
        {live && meta?.status === "running" && <span className="live-dot" title="ライブ" />}
        {meta?.memo && (
          <span className="memo" title={meta.memo}>
            {meta.memo}
          </span>
        )}
        <div className="clock">
          <b>{fmtClock(line?.time)}</b>
          <span>{fmtDay(line?.time)}</span>
        </div>
      </header>

      <div className="main">
        <div className="stage">
          {world ? (
            <MapCanvas
              world={world}
              line={line}
              speech={bubbles}
              selected={selected}
              onSelect={pick}
              stepMs={playing ? 1000 / SPEEDS[speed] : 500}
            />
          ) : (
            <div className="center-msg">{runError ? `表示できません: ${runError}` : "読み込み中…"}</div>
          )}
          <div className="stage-hint">ドラッグで移動・ホイールで拡大・ダブルクリックで全体表示</div>
        </div>

        <aside className="side">
          <div className="roster">
            {names.map((n) => (
              <button
                key={n}
                className={"chip" + (n === selected ? " on" : "")}
                onClick={() => pick(n === selected ? null : n)}
                title={n}
              >
                <Avatar name={n} size={20} />
                {n}
              </button>
            ))}
          </div>
          <div className="tabs">
            <button className={tab === "feed" ? "on" : ""} onClick={() => setTab("feed")}>
              出来事
            </button>
            <button className={tab === "agent" ? "on" : ""} onClick={() => setTab("agent")}>
              人物{selected ? `: ${selected}` : ""}
            </button>
          </div>
          <div className="side-body">
            {tab === "feed" ? (
              <EventFeed upto={idx} onSelect={pick} />
            ) : selected ? (
              <AgentPanel key={selected} runId={runId} name={selected} upto={idx} />
            ) : (
              <p className="muted">マップか上の一覧から人物を選んでください。</p>
            )}
          </div>
        </aside>
      </div>

      <footer className="timeline">
        <button className="btn small" onClick={togglePlay} disabled={steps.length < 2}>
          {playing ? "❚❚ 停止" : "▶ 再生"}
        </button>
        <div className="seg">
          {SPEEDS.map((s, i) => (
            <button key={s} className={i === speed ? "on" : ""} onClick={() => setSpeed(i)}>
              ×{s}
            </button>
          ))}
        </div>
        <input
          className="scrubber"
          type="range"
          min={0}
          max={Math.max(0, lastIdx)}
          value={Math.max(0, idx)}
          onChange={(e) => seek(Number(e.target.value))}
          aria-label="ステップ"
        />
        <span className="step-count">
          {line ? line.step : 0}
          <span className="muted"> / {steps.length ? steps[lastIdx].step : 0}</span>
        </span>
        <button
          className={"btn small" + (following ? " on" : "")}
          onClick={() => seek(lastIdx)}
          disabled={following}
          title="最新ステップに移動して追従"
        >
          ≫ 最新
        </button>
      </footer>
    </div>
  );
}
