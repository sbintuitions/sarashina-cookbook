"""FastAPI server: a viewer of the runs in storage (runs can also be deleted).

Runs are executed by ``sarashina-ss run`` (possibly while the server is up,
in another process); the server reads their files. The WebSocket stream
sends a run's history and then tails its event log.
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from sarashina_ss.agents.components.memory_meta import MemoryMeta
from sarashina_ss.agents.components.plan import DailyPlan
from sarashina_ss.agents.components.reflection import Reflection
from sarashina_ss.config import Config, load_config
from sarashina_ss.memory import decode_bank_state, find_bank_state
from sarashina_ss.storage.backend import Storage
from sarashina_ss.storage.models import RunMeta, RunStatus

logger = logging.getLogger(__name__)

# How often the WebSocket stream looks for new event lines.
TAIL_INTERVAL_SECONDS = 0.5
FRONTEND_DIST = Path(__file__).parents[3] / "frontend" / "dist"


def _context_components(checkpoint: dict, agent: str) -> dict:
    entity = checkpoint.get("entities", {}).get(agent)
    if entity is None:
        raise KeyError(f"agent {agent!r} not found in checkpoint")
    # Concordia nests context components' states under "context_components".
    return entity.get("components", {}).get("context_components", {})


def _reflection_view(checkpoint: dict, agent: str) -> dict | None:
    """Insights with their evidence memories resolved (None without
    reflection)."""
    context = _context_components(checkpoint, agent)
    state = context.get(Reflection.KEY)
    if state is None:
        return None
    bank = find_bank_state(checkpoint["entities"][agent].get("components", {}))
    memories = decode_bank_state(bank)[0] if bank else []
    scores = context.get(MemoryMeta.KEY, {}).get("scores", [])

    def memory(index: int) -> dict[str, Any]:
        return {
            "index": index,
            "text": memories[index] if 0 <= index < len(memories) else "",
            "importance": scores[index] if 0 <= index < len(scores) else None,
        }

    return {
        "reflection_count": state.get("reflection_count", 0),
        "importance": state.get("importance", 0),
        "last_check_step": state.get("last_check_step", 0),
        "insights": [
            {
                "text": i.get("text", ""),
                "depth": i.get("depth", 1),
                "step": i.get("step", 0),
                "evidence": [memory(n) for n in i.get("evidence", [])],
            }
            for i in state.get("insights", [])
        ],
    }


def create_app(config: Config | None = None) -> FastAPI:
    config = config or load_config()
    storage = Storage(config.storage)

    app = FastAPI(title="sarashina-ss")
    app.add_middleware(
        CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"]
    )
    app.state.storage = storage

    def get_meta(run_id: str) -> RunMeta:
        try:
            return storage.get_run(run_id)
        except KeyError as e:
            raise HTTPException(404, str(e)) from e

    def sprites(run_id: str) -> dict[str, str]:
        """Persona name -> sprite id, for the personas that set one."""
        return {p.name: p.sprite for p in storage.get_run_personas(run_id) if p.sprite}

    def summary(meta: RunMeta) -> dict:
        first, last = storage.event_log(meta.run_id).first_last_times()
        start = meta.start_time or datetime.now()
        return {
            "run_id": meta.run_id,
            "status": meta.status.value,
            "step": meta.step,
            "world_name": meta.world_name,
            "persona_names": meta.persona_names,
            "sprites": sprites(meta.run_id),
            "premise": meta.premise,
            "memo": meta.memo,
            "start_time": meta.start_time.isoformat() if meta.start_time else None,
            "created_at": meta.created_at.isoformat(),
            "finished_at": meta.finished_at.isoformat() if meta.finished_at else None,
            "sim_start": first or start.isoformat(),
            "sim_end": last or (start + timedelta(hours=1)).isoformat(),
        }

    def checkpoint_at(run_id: str, step: int | None) -> tuple[int, dict] | None:
        try:
            return storage.latest_checkpoint(run_id, at_or_before=step)
        except sqlite3.OperationalError:  # run.db not written yet
            return None

    @app.get("/api/runs")
    def list_runs():
        return {"runs": [summary(m) for m in reversed(storage.list_runs())]}

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: str):
        return summary(get_meta(run_id))

    @app.delete("/api/runs/{run_id}", status_code=204)
    def delete_run(run_id: str):
        meta = get_meta(run_id)
        if meta.status == RunStatus.RUNNING:
            raise HTTPException(409, "run is still running")
        storage.delete_run(run_id)
        return Response(status_code=204)

    @app.get("/api/runs/{run_id}/world")
    def get_world(run_id: str):
        try:
            get_meta(run_id)
            return storage.get_run_world(run_id).model_dump(mode="json")
        except KeyError as e:
            raise HTTPException(404, str(e)) from e

    @app.get("/api/runs/{run_id}/personas")
    def get_personas(run_id: str):
        get_meta(run_id)
        return {
            "personas": [
                p.model_dump(mode="json") for p in storage.get_run_personas(run_id)
            ]
        }

    @app.get("/api/runs/{run_id}/events")
    def get_events(run_id: str, from_step: int = 0, to_step: int | None = None):
        get_meta(run_id)
        return {"events": storage.read_events(run_id, from_step, to_step)}

    @app.get("/api/runs/{run_id}/agents/{agent}/plan")
    def agent_plan(run_id: str, agent: str, step: int | None = None):
        get_meta(run_id)
        found = checkpoint_at(run_id, step)
        if found is None:
            return {"checkpoint_step": None, "plan": None}
        try:
            plan = _context_components(found[1], agent).get(DailyPlan.KEY)
        except KeyError as e:
            raise HTTPException(404, str(e)) from e
        return {"checkpoint_step": found[0], "plan": plan}

    @app.get("/api/runs/{run_id}/agents/{agent}/reflection")
    def agent_reflection(run_id: str, agent: str, step: int | None = None):
        get_meta(run_id)
        found = checkpoint_at(run_id, step)
        if found is None:
            return {"checkpoint_step": None, "reflection": None}
        try:
            reflection = _reflection_view(found[1], agent)
        except KeyError as e:
            raise HTTPException(404, str(e)) from e
        return {"checkpoint_step": found[0], "reflection": reflection}

    @app.get("/api/runs/{run_id}/agents/{agent}/io")
    def agent_io(run_id: str, agent: str, step: int | None = None):
        """LLM prompt/response(s) behind ``agent``'s action at ``step``;
        without ``step``, the steps that have recorded I/O."""
        get_meta(run_id)
        io_log = storage.open_agent_io(run_id, create=False)
        if io_log is None:
            raise HTTPException(404, "no agent I/O recorded for this run")
        try:
            if step is None:
                return {"agent": agent, "steps": io_log.steps_for(agent)}
            calls = io_log.read(step, agent)
        finally:
            io_log.close()
        if not calls:
            raise HTTPException(404, f"no recorded I/O for {agent!r} at step {step}")
        return {"agent": agent, "step": step, "calls": calls}

    @app.websocket("/ws/runs/{run_id}")
    async def run_stream(ws: WebSocket, run_id: str, from_step: int = 0):
        await ws.accept()
        try:
            meta = storage.get_run(run_id)
        except KeyError:
            await ws.close(code=4404)
            return
        await ws.send_json({"type": "meta", **summary(meta)})
        try:
            world = storage.get_run_world(run_id)
            await ws.send_json(
                {"type": "world", "world": world.model_dump(mode="json")}
            )
        except KeyError as e:
            await ws.send_json({"type": "error", "message": str(e)})

        # The UI never sends anything; notice a closed socket on idle runs.
        async def watch_disconnect() -> None:
            try:
                while (await ws.receive())["type"] != "websocket.disconnect":
                    pass
            except RuntimeError:
                pass

        watcher = asyncio.create_task(watch_disconnect())
        log = storage.event_log(run_id)
        offset, last_sent = 0, from_step - 1
        status = meta.status
        try:
            while not watcher.done():
                lines, offset = log.read_new(offset)
                for line in lines:
                    if line.get("step", 0) <= last_sent:
                        continue  # before from_step, or a resumed run's rewrite
                    last_sent = line.get("step", 0)
                    await ws.send_json(line)
                meta = storage.get_run(run_id)
                if meta.status != status:
                    status = meta.status
                    await ws.send_json({"type": "run_status", **summary(meta)})
                await asyncio.sleep(TAIL_INTERVAL_SECONDS)
        except WebSocketDisconnect, RuntimeError:
            pass
        finally:
            watcher.cancel()

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon():
        return Response(status_code=204)

    # Serve the built frontend (single-port deployment) when present.
    if FRONTEND_DIST.exists():
        app.mount("/", StaticFiles(directory=FRONTEND_DIST, html=True), name="ui")

    return app
