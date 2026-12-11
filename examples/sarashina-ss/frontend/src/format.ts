const pad = (n: number) => String(n).padStart(2, "0");

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

/** "2026-10-02 20:00" */
export function fmtDateTime(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}` : "—";
}

/** "20:05" */
export function fmtClock(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : "--:--";
}

/** "10/2 (金)" */
export function fmtDay(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? `${d.getMonth() + 1}/${d.getDate()} (${"日月火水木金土"[d.getDay()]})` : "";
}

/** Simulated time window, collapsing the date when both ends share it. */
export function fmtWindow(start: string | null, end: string | null): string {
  if (!start && !end) return "—";
  const a = fmtDateTime(start);
  const b = fmtDateTime(end);
  return a.slice(0, 10) === b.slice(0, 10) ? `${a} → ${b.slice(11)}` : `${a} → ${b}`;
}

/** Speech text of a `say` event: `X said: "..."` -> `...`. */
export function speech(text: string): string {
  const m = /^.+? said:\s*"([\s\S]*)"\s*$/.exec(text);
  return m ? m[1] : text.replace(/^.+? said:\s*/, "");
}

export const STATUS_LABEL: Record<string, string> = {
  created: "準備中",
  running: "実行中",
  finished: "完了",
  failed: "失敗",
  interrupted: "中断",
};
