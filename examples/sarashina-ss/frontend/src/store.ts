import { create } from "zustand";
import { api, openRunSocket } from "./api";
import type { PersonaProfile, RunSummary, StepLine, WorldDefinition } from "./types";

interface State {
  runs: RunSummary[] | null;
  runsError: string | null;

  runId: string | null;
  meta: RunSummary | null;
  world: WorldDefinition | null;
  /** Why the run can't be shown (e.g. its world is missing). */
  runError: string | null;
  personas: Record<string, PersonaProfile>;
  steps: StepLine[];
  /** WebSocket connected (history + live tail). */
  live: boolean;
  /** Index into `steps` being viewed; null = follow the latest step. */
  cursor: number | null;
  selected: string | null;

  refreshRuns: () => Promise<void>;
  openRun: (id: string) => void;
  closeRun: () => void;
  setCursor: (i: number | null) => void;
  select: (name: string | null) => void;
}

const ACTIVE = new Set(["created", "running"]);

let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
// Step lines arrive one message at a time (history can be thousands):
// batch them so the store updates once per flush.
let pending: StepLine[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastStep = -1;

function reset() {
  socket?.close();
  socket = null;
  if (retry) clearTimeout(retry);
  if (flushTimer) clearTimeout(flushTimer);
  retry = flushTimer = null;
  pending = [];
  lastStep = -1;
}

export const useStore = create<State>((set, get) => ({
  runs: null,
  runsError: null,
  runId: null,
  meta: null,
  world: null,
  runError: null,
  personas: {},
  steps: [],
  live: false,
  cursor: null,
  selected: null,

  refreshRuns: async () => {
    try {
      const { runs } = await api.listRuns(); // newest first
      set({ runs, runsError: null });
    } catch (e) {
      set({ runsError: (e as Error).message });
    }
  },

  openRun: (id) => {
    reset();
    set({ runId: id, meta: null, world: null, runError: null, personas: {}, steps: [], live: false, cursor: null, selected: null });
    api
      .personas(id)
      .then(({ personas }) => {
        if (get().runId === id) set({ personas: Object.fromEntries(personas.map((p) => [p.name, p])) });
      })
      .catch(() => {});

    const flush = () => {
      flushTimer = null;
      if (get().runId !== id || pending.length === 0) return;
      const batch = pending;
      pending = [];
      set((s) => ({ steps: s.steps.concat(batch) }));
    };
    const connect = () => {
      socket = openRunSocket(
        id,
        lastStep + 1,
        (msg) => {
          if (get().runId !== id) return;
          if (msg.type === "meta" || msg.type === "run_status") {
            const { type: _type, ...meta } = msg;
            set({ meta });
          } else if (msg.type === "world") {
            set({ live: true, ...(get().world ? {} : { world: msg.world }) });
          } else if (msg.type === "error") {
            set({ runError: msg.message });
          } else if (msg.type === "step" && msg.step > lastStep) {
            lastStep = msg.step;
            pending.push(msg);
            if (!flushTimer) flushTimer = setTimeout(flush, 50);
          }
        },
        () => {
          if (get().runId !== id) return;
          set({ live: false });
          // The run may still be executing elsewhere: keep tailing it.
          if (ACTIVE.has(get().meta?.status ?? "running")) retry = setTimeout(connect, 3000);
        },
      );
    };
    connect();
  },

  closeRun: () => {
    reset();
    set({ runId: null, meta: null, world: null, runError: null, steps: [], live: false, cursor: null, selected: null });
  },

  setCursor: (i) => set({ cursor: i }),
  select: (name) => set({ selected: name }),
}));

/** The step line under the cursor and its index. */
export function useCurrent(): { idx: number; line: StepLine | null } {
  const steps = useStore((s) => s.steps);
  const cursor = useStore((s) => s.cursor);
  const idx = cursor == null ? steps.length - 1 : Math.min(cursor, steps.length - 1);
  return { idx, line: steps[idx] ?? null };
}
