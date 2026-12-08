import type {
  IOCall,
  PersonaProfile,
  PlanResponse,
  ReflectionResponse,
  RunSummary,
  StepLine,
  WsMessage,
} from "./types";

async function get<T>(path: string): Promise<T> {
  const resp = await fetch(path);
  if (!resp.ok) throw new Error(`${resp.status}: ${await resp.text()}`);
  return resp.json() as Promise<T>;
}

async function del(path: string): Promise<void> {
  const resp = await fetch(path, { method: "DELETE" });
  if (!resp.ok) throw new Error(`${resp.status}: ${await resp.text()}`);
}

const run = (id: string) => `/api/runs/${encodeURIComponent(id)}`;
const agent = (id: string, name: string) => `${run(id)}/agents/${encodeURIComponent(name)}`;
const at = (step?: number) => (step != null ? `?step=${step}` : "");

export const api = {
  listRuns: () => get<{ runs: RunSummary[] }>("/api/runs"),
  deleteRun: (id: string) => del(run(id)),
  getRun: (id: string) => get<RunSummary>(run(id)),
  personas: (id: string) => get<{ personas: PersonaProfile[] }>(`${run(id)}/personas`),
  events: (id: string, from = 0, to?: number) =>
    get<{ events: StepLine[] }>(`${run(id)}/events?from_step=${from}${to != null ? `&to_step=${to}` : ""}`),
  plan: (id: string, name: string, step?: number) => get<PlanResponse>(`${agent(id, name)}/plan${at(step)}`),
  reflection: (id: string, name: string, step?: number) =>
    get<ReflectionResponse>(`${agent(id, name)}/reflection${at(step)}`),
  ioSteps: (id: string, name: string) => get<{ agent: string; steps: number[] }>(`${agent(id, name)}/io`),
  io: (id: string, name: string, step: number) =>
    get<{ agent: string; step: number; calls: IOCall[] }>(`${agent(id, name)}/io?step=${step}`),
};

export function openRunSocket(
  id: string,
  fromStep: number,
  onMessage: (msg: WsMessage) => void,
  onClose: () => void,
): WebSocket {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws/runs/${encodeURIComponent(id)}?from_step=${fromStep}`);
  ws.onmessage = (e) => onMessage(JSON.parse(e.data) as WsMessage);
  ws.onclose = onClose;
  return ws;
}
