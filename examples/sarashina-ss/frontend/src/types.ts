// Shapes of the read-only backend API (see src/sarashina_ss/server).

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TileDef {
  name: string;
  blocked: boolean;
  opaque?: boolean;
  sprite: string;
}

export interface Area {
  name: string;
  rect: Rect;
  description: string;
}

export interface WorldObject {
  name: string;
  area: string;
  x: number;
  y: number;
  description: string;
  icon: string;
}

export interface BroadcastZone {
  name: string;
  rect: Rect;
  areas: string[];
  description?: string;
}

export interface WorldDefinition {
  name: string;
  description: string;
  default_start_time?: string;
  width: number;
  height: number;
  legend: Record<string, TileDef>;
  /** rows[y][x] */
  rows: string[];
  areas: Area[];
  objects: WorldObject[];
  spawns: [number, number][];
  broadcast_zones?: BroadcastZone[];
}

export interface PersonaProfile {
  name: string;
  age: number | null;
  occupation: string;
  traits: string[];
  backstory: string;
  personality: string;
  concerns: string[];
  opinions: Record<string, string>;
  goal: string;
  relationships: Record<string, string>;
  seed_memories: string[];
  spawn_area: string | null;
  sprite?: string | null;
}

export type RunStatus = "created" | "running" | "finished" | "failed" | "interrupted";

export interface RunSummary {
  run_id: string;
  status: RunStatus;
  step: number;
  world_name: string;
  persona_names: string[];
  /** persona name -> sprite id, for personas that set one */
  sprites?: Record<string, string>;
  premise: string;
  memo: string;
  start_time: string | null;
  created_at: string;
  finished_at: string | null;
  sim_start: string | null;
  sim_end: string | null;
}

export interface SimEvent {
  /** World step at which the action was taken (its step line is step + 1). */
  step: number;
  kind: "say" | "move" | "use" | "action";
  agent: string;
  text: string;
  position: [number, number];
  broadcast?: string[];
}

export interface StepLine {
  type: "step";
  step: number;
  time: string;
  acting: string;
  positions: Record<string, [number, number]>;
  statuses: Record<string, string>;
  events: SimEvent[];
  thoughts?: Record<string, string>;
  /** Agents whose kept notes changed in this step (thinking_notes; absent
   * otherwise), each with all its kept notes, oldest first. */
  notes?: Record<string, AgentNote[]>;
}

export interface AgentNote {
  /** Step line the note was written in. */
  step: number;
  /** Time of the decision that wrote it. */
  time: string;
  text: string;
}

export type WsMessage =
  | ({ type: "meta" } & RunSummary)
  | ({ type: "run_status" } & RunSummary)
  | { type: "world"; world: WorldDefinition }
  | { type: "error"; message: string }
  | StepLine;

export interface AgentPlan {
  day: string | null;
  agenda: string;
  yesterday: string;
  hour: string | null;
  hour_plan: string;
}

export interface PlanResponse {
  checkpoint_step: number | null;
  plan: AgentPlan | null;
}

export interface Insight {
  text: string;
  depth: number;
  step: number;
  evidence: { index: number; text: string; importance: number | null }[];
}

export interface ReflectionResponse {
  checkpoint_step: number | null;
  reflection: {
    reflection_count: number;
    importance: number;
    last_check_step: number;
    insights: Insight[];
  } | null;
}

export interface IOCall {
  step: number;
  agent: string;
  tag: string;
  prompt: string;
  response: string;
}
