.PHONY: format lint test frontend check serve demo help

PY_SRC := src tests

format:            ## ruff format + auto-fix lint issues
	uv run ruff format $(PY_SRC)
	uv run ruff check --fix $(PY_SRC)

lint:              ## check formatting + lint without changing files
	uv run ruff format --check $(PY_SRC)
	uv run ruff check $(PY_SRC)

test:              ## offline test suite (scripted/mock LLMs)
	uv run pytest tests/ -q

frontend:          ## typecheck + build the UI
	cd frontend && npm install && npm run build

check: lint test frontend   ## everything CI should run

serve:             ## viewer (API + UI) on http://127.0.0.1:8731
	uv run sarashina-ss serve

demo:              ## short offline run of the izakaya scenario (mock LLM)
	uv run sarashina-ss run --scenario data/izakaya.toml --steps 20 --mock-llm

help:              ## show this help
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  make %-10s %s\n", $$1, $$2}'
