import { useMemo, useState } from "react";
import { fmtClock, speech } from "../format";
import { useStore } from "../store";
import type { SimEvent } from "../types";
import { Avatar } from "./Avatar";

const LIMIT = 80;

/** Recent events up to the cursor, newest first. */
export function EventFeed({ upto, onSelect }: { upto: number; onSelect: (name: string) => void }) {
  const steps = useStore((s) => s.steps);
  const [talkOnly, setTalkOnly] = useState(false);

  const items = useMemo(() => {
    const out: { e: SimEvent; time: string }[] = [];
    for (let i = upto; i >= 0 && out.length < LIMIT; i--) {
      const evs = steps[i].events;
      for (let j = evs.length - 1; j >= 0 && out.length < LIMIT; j--)
        if (!talkOnly || evs[j].kind === "say") out.push({ e: evs[j], time: steps[i].time });
    }
    return out;
  }, [steps, upto, talkOnly]);

  return (
    <div className="feed">
      <label className="check">
        <input type="checkbox" checked={talkOnly} onChange={(e) => setTalkOnly(e.target.checked)} />
        会話のみ
      </label>
      {items.length === 0 && <p className="muted">まだ出来事はありません。</p>}
      {items.map(({ e, time }, i) => (
        <div key={`${e.step}-${i}`} className={`ev ev-${e.kind}`}>
          <button className="ev-who" onClick={() => onSelect(e.agent)} title={e.agent}>
            <Avatar name={e.agent} size={24} />
          </button>
          <div className="ev-body">
            <div className="ev-head">
              <b>{e.agent}</b>
              <span className="muted">
                {fmtClock(time)} · #{e.step}
              </span>
              {e.broadcast?.length ? <span className="tag">放送</span> : null}
            </div>
            {e.kind === "say" ? <div className="say">{speech(e.text)}</div> : <div className="act">{e.text}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}
