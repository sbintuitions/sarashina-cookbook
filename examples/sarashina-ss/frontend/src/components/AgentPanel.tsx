import { type ReactNode, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { fmtClock, speech } from "../format";
import { useStore } from "../store";
import type { AgentNote, PersonaProfile, PlanResponse, ReflectionResponse } from "../types";
import { Avatar } from "./Avatar";
import { IOViewer } from "./IOViewer";

interface Props {
  runId: string;
  name: string;
  /** Index of the step line under the cursor. */
  upto: number;
}

interface Versioned {
  step: number;
  time: string;
  text: string;
}

export function AgentPanel({ runId, name, upto }: Props) {
  const steps = useStore((s) => s.steps);
  const world = useStore((s) => s.world);
  const profile = useStore((s) => s.personas[name]) as PersonaProfile | undefined;
  const [io, setIo] = useState<number | null>(null);
  const line = steps[upto];
  const step = line?.step;

  const { thoughts, recent, notes } = useMemo(() => {
    const thoughts: Versioned[] = [];
    const recent: { step: number; time: string; kind: string; text: string }[] = [];
    // Kept notes as of the cursor, and every note written so far.
    let kept: AgentNote[] | null = null;
    const written = new Map<string, AgentNote>();
    for (let i = 0; i <= upto; i++) {
      const l = steps[i];
      const t = l.thoughts?.[name];
      if (t) thoughts.push({ step: l.step, time: l.time, text: t });
      const n = l.notes?.[name];
      if (n) {
        kept = n;
        for (const x of n) written.set(noteKey(x), x);
      }
      for (const e of l.events) if (e.agent === name) recent.push({ step: l.step, time: l.time, kind: e.kind, text: e.text });
    }
    const notes = kept && {
      kept: [...kept].reverse(),
      forgotten: [...written.values()].filter((x) => !kept!.some((k) => noteKey(k) === noteKey(x))).reverse(),
    };
    return { thoughts: thoughts.reverse(), recent: recent.slice(-30).reverse(), notes };
  }, [steps, upto, name]);

  const pos = line?.positions[name];
  const area = pos && world?.areas.find((a) => pos[0] >= a.rect.x && pos[0] < a.rect.x + a.rect.w && pos[1] >= a.rect.y && pos[1] < a.rect.y + a.rect.h);

  return (
    <div className="agent">
      <div className="agent-head">
        <Avatar name={name} size={48} />
        <div>
          <h3>{name}</h3>
          {profile && (
            <div className="muted small">
              {profile.age != null && `${profile.age}歳 · `}
              {profile.occupation}
            </div>
          )}
        </div>
      </div>
      <div className="status-box">
        <div>{line?.statuses[name] || "—"}</div>
        <div className="muted small">
          {area ? area.name : "—"}
          {pos && ` (${pos[0]}, ${pos[1]})`}
        </div>
      </div>
      {step != null && (
        <button className="btn small" onClick={() => setIo(step)}>
          LLM 入出力を見る
        </button>
      )}

      {profile && <Profile p={profile} />}

      {thoughts.length > 0 && (
        <History title="考えていること" items={thoughts} />
      )}

      {notes && <Notes kept={notes.kept} forgotten={notes.forgotten} />}

      <Lazy title="今日の予定" deps={[runId, name, step]} load={() => api.plan(runId, name, step)} render={renderPlan} />
      <Lazy
        title="内省"
        deps={[runId, name, step]}
        load={() => api.reflection(runId, name, step)}
        render={renderReflection}
      />

      <h4 className="section">最近の行動</h4>
      {recent.length === 0 && <p className="muted small">まだ行動していません。</p>}
      <ul className="acts">
        {recent.map((r, i) => (
          <li key={`${r.step}-${i}`} className={`ev-${r.kind}`}>
            <span className="muted small">{fmtClock(r.time)}</span>{" "}
            {r.kind === "say" ? <span className="say-inline">「{speech(r.text)}」</span> : r.text}
            <button className="link" onClick={() => setIo(r.step)} title="この行動を決めた LLM 入出力">
              I/O
            </button>
          </li>
        ))}
      </ul>

      {io != null && <IOViewer runId={runId} agent={name} step={io} onClose={() => setIo(null)} />}
    </div>
  );
}

function Profile({ p }: { p: PersonaProfile }) {
  const fold = (title: string, body: ReactNode, show: boolean) =>
    show && (
      <details>
        <summary>{title}</summary>
        <div className="small">{body}</div>
      </details>
    );
  const list = (xs: string[]) => (
    <ul>
      {xs.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
  const dict = (d: Record<string, string>) => list(Object.entries(d).map(([k, v]) => `${k}: ${v}`));
  return (
    <div className="profile">
      {p.traits.length > 0 && (
        <div className="traits">
          {p.traits.map((t) => (
            <span key={t} className="tag">
              {t}
            </span>
          ))}
        </div>
      )}
      {p.goal && (
        <p className="small">
          <b>目標</b> {p.goal}
        </p>
      )}
      {fold("経歴", <p>{p.backstory}</p>, !!p.backstory)}
      {fold("性格", <p>{p.personality}</p>, !!p.personality)}
      {fold(`悩み (${p.concerns.length})`, list(p.concerns), p.concerns.length > 0)}
      {fold(`意見 (${Object.keys(p.opinions).length})`, dict(p.opinions), Object.keys(p.opinions).length > 0)}
      {fold(`人間関係 (${Object.keys(p.relationships).length})`, dict(p.relationships), Object.keys(p.relationships).length > 0)}
      {fold(`初期の記憶 (${p.seed_memories.length})`, list(p.seed_memories), p.seed_memories.length > 0)}
    </div>
  );
}

/** Latest version first; earlier ones folded. */
function History({ title, items }: { title: string; items: Versioned[] }) {
  const [latest, ...older] = items;
  return (
    <div className="history">
      <h4 className="section">
        {title} <span className="muted small">{fmtClock(latest.time)} · #{latest.step}</span>
      </h4>
      <p className="bubble-note">{latest.text || "（空）"}</p>
      {older.length > 0 && (
        <details>
          <summary>これまで ({older.length})</summary>
          <ul className="small">
            {older.map((v) => (
              <li key={v.step}>
                <span className="muted">{fmtClock(v.time)}</span> {v.text || "（空）"}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function noteKey(n: AgentNote) {
  return `${n.step}\u0000${n.text}`;
}

/** The notes the agent keeps (newest first); forgotten ones folded. */
function Notes({ kept, forgotten }: { kept: AgentNote[]; forgotten: AgentNote[] }) {
  const item = (n: AgentNote) => (
    <li key={noteKey(n)}>
      <span className="muted">
        {fmtClock(n.time)} · #{n.step}
      </span>{" "}
      {n.text}
    </li>
  );
  return (
    <div className="history notes">
      <h4 className="section">
        メモ <span className="muted small">{kept.length} 件</span>
      </h4>
      {kept.length === 0 ? <p className="muted small">（なし）</p> : <ul className="small note-list">{kept.map(item)}</ul>}
      {forgotten.length > 0 && (
        <details>
          <summary>忘れたメモ ({forgotten.length})</summary>
          <ul className="small forgotten">{forgotten.map(item)}</ul>
        </details>
      )}
    </div>
  );
}

/** Folded section fetched from a checkpoint endpoint when opened (debounced while scrubbing). */
function Lazy<T>({
  title,
  deps,
  load,
  render,
}: {
  title: string;
  deps: unknown[];
  load: () => Promise<T>;
  render: (d: T) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let stale = false;
    const t = setTimeout(() => {
      load()
        .then((d) => {
          if (stale) return;
          setData(d);
          setError(null);
        })
        .catch((e: Error) => {
          if (!stale) setError(e.message);
        });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ...deps]);
  return (
    <details className="lazy" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{title}</summary>
      {error && <p className="err small">{error}</p>}
      {!error && !data && <p className="muted small">読み込み中…</p>}
      {!error && data && render(data)}
    </details>
  );
}

function renderPlan(d: PlanResponse) {
  if (d.checkpoint_step == null) return <p className="muted small">まだチェックポイントがありません。</p>;
  if (!d.plan) return <p className="muted small">このランでは予定を立てていません。</p>;
  const p = d.plan;
  return (
    <div className="small">
      <p className="muted">
        ステップ {d.checkpoint_step} 時点{p.day ? ` · ${p.day}` : ""}
      </p>
      <pre className="plan">{p.agenda || "（なし）"}</pre>
      {p.hour_plan && (
        <>
          <div className="io-label">この時間{p.hour ? `（${p.hour}）` : ""}</div>
          <pre className="plan">{p.hour_plan}</pre>
        </>
      )}
      {p.yesterday && (
        <details>
          <summary>昨日</summary>
          <pre className="plan">{p.yesterday}</pre>
        </details>
      )}
    </div>
  );
}

function renderReflection(d: ReflectionResponse) {
  if (d.checkpoint_step == null) return <p className="muted small">まだチェックポイントがありません。</p>;
  const r = d.reflection;
  if (!r) return <p className="muted small">このランでは内省をしていません。</p>;
  const insights = [...r.insights].reverse();
  return (
    <div className="small">
      <p className="muted">
        ステップ {d.checkpoint_step} 時点 · 内省 {r.reflection_count} 回
      </p>
      {insights.length === 0 && <p className="muted">まだ気づきはありません。</p>}
      <ul className="insights">
        {insights.map((ins, i) => (
          <li key={i}>
            <span className="tag">#{ins.step}</span>
            {ins.depth > 1 && <span className="tag">深さ {ins.depth}</span>}
            <div>{ins.text}</div>
            {ins.evidence.length > 0 && (
              <details>
                <summary>根拠 ({ins.evidence.length})</summary>
                <ul>
                  {ins.evidence.map((ev) => (
                    <li key={ev.index}>
                      {ev.importance != null && <span className="tag">{ev.importance}</span>} {ev.text}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
