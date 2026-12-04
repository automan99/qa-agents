# ATD Console — Plan 1: Progress Instrumentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the console deterministic run progress: phase/module timestamps, a structured event stream, a `run-status` summary, and the schema fields the UI renders.

**Architecture:** Extend the Python tool plane only. `run_state.update_phase` records timestamps; a new `events` module appends typed events to `logs/audit.jsonl`; a new `status` module derives a deterministic summary from `run.json`, events, module plan/progress, and conflict files. Claude Code skills call new CLI commands at phase/module boundaries. The Node console (Plan 2) reads these artifacts; it never writes them.

**Tech Stack:** Python 3.11 stdlib, unittest, jsonschema.

**Spec:** `docs/superpowers/specs/2026-12-04-atd-console-design.md`

**Plan series:** This spec is split into four plans. This is Plan 1 (instrumentation). Plans 2–4 cover the Node backend, the React frontend, and packaging/DSH/conversation-card integration.

## Global Constraints

- Python 3.11+; no new runtime dependencies.
- Only the tool plane writes `run.json`, `gates/`, `logs/`, and `artifacts/module-progress.json`; the console is read-only.
- Backwards compatible: runs created before this change (no events, no timestamps) must still produce a usable status.
- Event field name is `event` (existing audit convention), not `kind`. Exact event names:
  `phase_started`, `phase_finished`, `module_started`, `module_finished`,
  `gate_evaluated`, `artifact_written`, `decision_required`.
- All timestamps use `tools.atd.common.utc_now()` (UTC, second resolution, ISO 8601).
- Malformed JSONL lines are skipped by `audit.read_events`; callers must not crash on partial data.
- No LLM calls, no network, no Node in this plan.
- Respect existing `ATD_ALLOWED_ROOTS` behavior; new commands take only `--run-dir` paths.

## Review Focus

Input classes/failure modes a reasonable user will hit, most likely first:

1. **Malformed or partially written `logs/audit.jsonl`** → status must still return; tests in Task 6.
2. **Repeated or out-of-order phase updates** → `started_at` must not be overwritten; `finished_at` only on terminal status; tests in Task 2.
3. **Missing `module-plan.json` / `module-progress.json` or malformed conflict files** → counts fall back to 0/unknown without crashing; tests in Task 6.
4. **Parallel phases (A6/A7)** → `active_phases` lists all running phases; `current_phase` is deterministic (most recently started still open); tests in Task 6.
5. **Runs created before this plan** → status works with no events/timestamps; test in Task 6.

## File Structure

- Create: `tools/atd/events.py` — typed event emission over `audit.append_event`.
- Create: `tools/atd/progress.py` — module-level progress state.
- Create: `tools/atd/status.py` — deterministic `run-status` summary.
- Modify: `tools/atd/audit.py` — `append_event` returns the written record.
- Modify: `tools/atd/run_state.py` — phase timestamps.
- Modify: `tools/atd/cli.py` — new/updated subcommands.
- Modify: `schemas/requirement-ir.schema.json`, `schemas/test-point-ir.schema.json`, `schemas/test-case-ir.schema.json`, `schemas/run-manifest.schema.json`.
- Modify: `tools/atd/tool_contract.json`, `versions.lock`.
- Modify: `packaging/claude-code/commands/design.md`, `packaging/claude-code/commands/change.md`.
- Modify: `README.md` — progress commands section.
- Tests: `tools/atd/tests/test_events.py`, `test_progress.py`, `test_status.py`, `test_console_schemas.py`, `test_console_command_wiring.py`; extend `test_run_state.py`, `test_cli_m1.py`, `test_tool_contract*`.

---

### Task 1: Typed event emission

**Files:**
- Create: `tools/atd/events.py`
- Modify: `tools/atd/audit.py`
- Test: `tools/atd/tests/test_events.py`

**Interfaces:**
- Consumes: `tools.atd.audit.append_event(run_dir, event)`
- Produces: `EVENT_KINDS: frozenset[str]` and
  `emit_event(run_dir: Path, event: str, *, phase: str, agent: str | None = None, module: str | None = None, status: str | None = None, message: str | None = None, artifact: str | None = None) -> dict`
- Produces: `audit.append_event` now returns the written record (with `timestamp`).

- [ ] **Step 1: Write the failing tests**

```python
# tools/atd/tests/test_events.py
import tempfile
import unittest
from pathlib import Path

from tools.atd.audit import append_event, read_events
from tools.atd.events import EVENT_KINDS, emit_event


class EventsTest(unittest.TestCase):
    def test_emit_event_writes_typed_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            record = emit_event(
                run_dir, "module_started",
                phase="A6", agent="module-case-designer", module="order",
            )
            self.assertEqual(record["event"], "module_started")
            self.assertEqual(record["phase"], "A6")
            self.assertEqual(record["module"], "order")
            self.assertIn("timestamp", record)
            self.assertEqual(read_events(run_dir), [record])

    def test_emit_event_rejects_unknown_event(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                emit_event(Path(tmp), "made_up", phase="A1")

    def test_emit_event_omits_none_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = emit_event(Path(tmp), "phase_started", phase="A1")
            self.assertNotIn("agent", record)
            self.assertNotIn("module", record)

    def test_append_event_returns_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = append_event(Path(tmp), {"event": "x"})
            self.assertEqual(record["event"], "x")
            self.assertIn("timestamp", record)

    def test_event_kinds_are_exact(self):
        self.assertEqual(
            EVENT_KINDS,
            frozenset({
                "phase_started", "phase_finished",
                "module_started", "module_finished",
                "gate_evaluated", "artifact_written", "decision_required",
            }),
        )
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m unittest tools.atd.tests.test_events -v`
Expected: FAIL with `ModuleNotFoundError: tools.atd.events` / missing `EVENT_KINDS`.

- [ ] **Step 3: Implement**

In `tools/atd/audit.py`, make `append_event` return `record` after writing it.

Create `tools/atd/events.py`:

```python
"""为运行生成结构化进度事件。"""
from __future__ import annotations

from pathlib import Path

from .audit import append_event

EVENT_KINDS = frozenset({
    "phase_started", "phase_finished",
    "module_started", "module_finished",
    "gate_evaluated", "artifact_written", "decision_required",
})


def emit_event(
    run_dir: Path,
    event: str,
    *,
    phase: str,
    agent: str | None = None,
    module: str | None = None,
    status: str | None = None,
    message: str | None = None,
    artifact: str | None = None,
) -> dict:
    if event not in EVENT_KINDS:
        raise ValueError(f"未知事件类型：{event}")
    record = {"event": event, "phase": phase}
    for key, value in (
        ("agent", agent), ("module", module), ("status", status),
        ("message", message), ("artifact", artifact),
    ):
        if value is not None:
            record[key] = value
    return append_event(Path(run_dir), record)
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_events -v`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add tools/atd/events.py tools/atd/audit.py tools/atd/tests/test_events.py
git commit -m "feat: add typed progress events"
```

---

### Task 2: Phase timestamps in run state

**Files:**
- Modify: `tools/atd/run_state.py:18-23`
- Test: `tools/atd/tests/test_run_state.py`

**Interfaces:**
- Produces: `update_phase(run_dir: Path, phase: str, status: str) -> dict` (same signature, new behavior).
- `phases[phase]` keeps `status`; adds `started_at` on `running` (only if absent); adds `finished_at` on `passed`/`failed`/`skipped`.

- [ ] **Step 1: Write the failing tests**

Append to `tools/atd/tests/test_run_state.py`:

```python
    def test_running_sets_started_at_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            update_phase(run_dir, "A1", "running")
            first = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))
            started = first["phases"]["A1"]["started_at"]
            update_phase(run_dir, "A1", "running")
            again = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))
            self.assertEqual(again["phases"]["A1"]["started_at"], started)
            self.assertNotIn("finished_at", again["phases"]["A1"])

    def test_terminal_sets_finished_at_and_keeps_started(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            update_phase(run_dir, "A1", "running")
            update_phase(run_dir, "A1", "passed")
            phase = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))["phases"]["A1"]
            self.assertEqual(phase["status"], "passed")
            self.assertIn("started_at", phase)
            self.assertIn("finished_at", phase)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m unittest tools.atd.tests.test_run_state -v`
Expected: FAIL — `started_at` / `finished_at` missing.

- [ ] **Step 3: Implement**

In `tools/atd/run_state.py`, import `utc_now` (already imported) and change `update_phase`:

```python
def update_phase(run_dir: Path, phase: str, status: str) -> dict:
    run = _load_run(run_dir)
    phases = run.setdefault("phases", {})
    info = {**phases.get(phase, {}), "status": status}
    if status == "running":
        info.setdefault("started_at", utc_now())
    elif status in ("passed", "failed", "skipped"):
        info.setdefault("finished_at", utc_now())
    phases[phase] = info
    _save_run(run_dir, run)
    return run
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_run_state -v`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add tools/atd/run_state.py tools/atd/tests/test_run_state.py
git commit -m "feat: record phase start and finish timestamps"
```

---

### Task 3: `update-phase` emits phase events

**Files:**
- Modify: `tools/atd/cli.py:181-184` and parser at `tools/atd/cli.py:984-994`
- Test: `tools/atd/tests/test_cli_m1.py` (append a new test class) or `tools/atd/tests/test_progress_cli.py`

**Interfaces:**
- Consumes: `events.emit_event`, `run_state.update_phase`
- Produces: `update-phase` accepts `--agent <name>`; emits `phase_started` for `running` and `phase_finished` for `passed`/`failed`/`skipped`.

- [ ] **Step 1: Write the failing test**

Create `tools/atd/tests/test_progress_cli.py`:

```python
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.init_run import init_run

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


def run_cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(CLI), *args], capture_output=True, text=True)


class ProgressCliTest(unittest.TestCase):
    def test_update_phase_emits_start_and_finish(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            result = run_cli(
                "update-phase", "--run-dir", str(run_dir), "--phase", "A1",
                "--status", "running", "--agent", "requirement-analyzer",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            result = run_cli(
                "update-phase", "--run-dir", str(run_dir), "--phase", "A1",
                "--status", "passed", "--agent", "requirement-analyzer",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            events = [
                json.loads(line)
                for line in (run_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            self.assertEqual([e["event"] for e in events], ["phase_started", "phase_finished"])
            self.assertEqual(events[0]["agent"], "requirement-analyzer")
            self.assertEqual(events[1]["status"], "passed")
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python3 -m unittest tools.atd.tests.test_progress_cli -v`
Expected: FAIL — unexpected argument `--agent` (argparse exit 2).

- [ ] **Step 3: Implement**

In `tools/atd/cli.py`, import `emit_event` from `tools.atd.events`, update `_cmd_update_phase`:

```python
def _cmd_update_phase(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    run = update_phase(run_dir, args.phase, args.status)
    if args.status == "running":
        emit_event(run_dir, "phase_started", phase=args.phase, agent=args.agent)
    elif args.status in ("passed", "failed", "skipped"):
        emit_event(
            run_dir, "phase_finished",
            phase=args.phase, agent=args.agent, status=args.status,
        )
    print(json.dumps(run["phases"][args.phase], ensure_ascii=False, indent=2))
    return 0
```

Add to the parser:

```python
    update_phase_parser.add_argument("--agent")
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_progress_cli -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/atd/cli.py tools/atd/tests/test_progress_cli.py
git commit -m "feat: emit phase events from update-phase"
```

---

### Task 4: `emit-event` command and gate events

**Files:**
- Modify: `tools/atd/cli.py` (`_cmd_check_gate` at 166-178; add `_cmd_emit_event`; add parser)
- Test: `tools/atd/tests/test_progress_cli.py` (append)

**Interfaces:**
- Consumes: `events.emit_event`, `events.EVENT_KINDS`
- Produces: `emit-event --run-dir <run> --event <kind> --phase <phase> [--agent] [--module] [--status] [--message] [--artifact]`
- Produces: `check-gate` emits `gate_evaluated` with `status` = gate result.

- [ ] **Step 1: Write the failing tests**

Append to `tools/atd/tests/test_progress_cli.py`:

```python
    def test_emit_event_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            result = run_cli(
                "emit-event", "--run-dir", str(run_dir), "--event", "module_started",
                "--phase", "A6", "--agent", "module-case-designer", "--module", "order",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            event = json.loads((run_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8").splitlines()[0])
            self.assertEqual(event["module"], "order")

    def test_emit_event_rejects_unknown_kind(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            result = run_cli(
                "emit-event", "--run-dir", str(run_dir), "--event", "nope", "--phase", "A1",
            )
            self.assertEqual(result.returncode, 2)

    def test_check_gate_emits_gate_event(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            run_cli("check-gate", "--run-dir", str(run_dir), "--gate", "G1")
            events = [
                json.loads(line)
                for line in (run_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            self.assertTrue(any(e["event"] == "gate_evaluated" and e["phase"] == "A1" for e in events))
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m unittest tools.atd.tests.test_progress_cli -v`
Expected: FAIL — no `emit-event` command; no `gate_evaluated` event.

- [ ] **Step 3: Implement**

Add `emit_event` (already imported). In `_cmd_check_gate`, after `record_gate(...)`:

```python
    emit_event(
        run_dir, "gate_evaluated",
        phase=GATE_PHASES.get(result["gate"], result["gate"]),
        status=result["status"],
        message=f"{result['gate']} {result['status']}",
    )
```

Add handler:

```python
def _cmd_emit_event(args: argparse.Namespace) -> int:
    record = emit_event(
        Path(args.run_dir), args.event, phase=args.phase,
        agent=args.agent, module=args.module, status=args.status,
        message=args.message, artifact=args.artifact,
    )
    print(json.dumps(record, ensure_ascii=False, indent=2))
    return 0
```

Register in `build_parser()`:

```python
    emit_parser = subparsers.add_parser("emit-event", help="追加结构化进度事件")
    emit_parser.add_argument("--run-dir", required=True)
    emit_parser.add_argument("--event", required=True, choices=sorted(EVENT_KINDS))
    emit_parser.add_argument("--phase", required=True)
    emit_parser.add_argument("--agent")
    emit_parser.add_argument("--module")
    emit_parser.add_argument("--status")
    emit_parser.add_argument("--message")
    emit_parser.add_argument("--artifact")
    emit_parser.set_defaults(func=_cmd_emit_event)
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_progress_cli -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/atd/cli.py tools/atd/tests/test_progress_cli.py
git commit -m "feat: add emit-event and gate progress events"
```

---

### Task 5: Module-level progress

**Files:**
- Create: `tools/atd/progress.py`
- Modify: `tools/atd/cli.py` (add `_cmd_update_module` + parser)
- Modify: `tools/atd/tests/test_progress_cli.py` (append CLI test)
- Test: `tools/atd/tests/test_progress.py`

**Interfaces:**
- Produces: `load_module_progress(run_dir: Path) -> dict` returning `{"modules": {name: {...}}}`.
- Produces: `update_module(run_dir: Path, phase: str, module: str, status: str, *, agent: str | None = None) -> dict` writing `artifacts/module-progress.json`, emitting the matching event, and returning the module entry.
- Produces CLI: `update-module --run-dir <run> --phase A6 --module <name> --status running|passed|failed [--agent]`
- `update_module` itself emits `module_started` (status `running`) or `module_finished` (status `passed`/`failed`); the CLI must not emit a second event.

- [ ] **Step 1: Write the failing tests**

Create `tools/atd/tests/test_progress.py`:

```python
import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.audit import read_events
from tools.atd.progress import load_module_progress, update_module


class ModuleProgressTest(unittest.TestCase):
    def test_update_module_records_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            (run_dir / "artifacts").mkdir(parents=True)
            update_module(run_dir, "A6", "order", "running")
            update_module(run_dir, "A6", "order", "passed")
            data = load_module_progress(run_dir)
            order = data["modules"]["order"]
            self.assertEqual(order["status"], "passed")
            self.assertIn("started_at", order)
            self.assertIn("finished_at", order)
            self.assertEqual(
                [e["event"] for e in read_events(run_dir)],
                ["module_started", "module_finished"],
            )

    def test_missing_progress_file_returns_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(load_module_progress(Path(tmp)), {"modules": {}})
```

Also append to `tools/atd/tests/test_progress_cli.py`:

```python
    def test_update_module_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            result = run_cli(
                "update-module", "--run-dir", str(run_dir), "--phase", "A6",
                "--module", "order", "--status", "running",
                "--agent", "module-case-designer",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            progress = json.loads(
                (run_dir / "artifacts" / "module-progress.json").read_text(encoding="utf-8")
            )
            self.assertEqual(progress["modules"]["order"]["status"], "running")
            events = [
                json.loads(line)
                for line in (run_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            self.assertEqual(events[-1]["event"], "module_started")
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m unittest tools.atd.tests.test_progress tools.atd.tests.test_progress_cli -v`
Expected: FAIL with `ModuleNotFoundError: tools.atd.progress` and an unknown `update-module` command.

- [ ] **Step 3: Implement**

Create `tools/atd/progress.py`:

```python
"""记录按模块 fan-out 的进度。"""
from __future__ import annotations

from pathlib import Path

from .common import load_json, utc_now, write_json_atomic
from .events import emit_event


def _path(run_dir: Path) -> Path:
    return Path(run_dir) / "artifacts" / "module-progress.json"


def load_module_progress(run_dir: Path) -> dict:
    path = _path(run_dir)
    if not path.exists():
        return {"modules": {}}
    data = load_json(path)
    modules = data.get("modules")
    return {"modules": modules if isinstance(modules, dict) else {}}


def update_module(
    run_dir: Path, phase: str, module: str, status: str, *, agent: str | None = None
) -> dict:
    data = load_module_progress(run_dir)
    entry = {**data["modules"].get(module, {}), "phase": phase, "status": status}
    if status == "running":
        entry.setdefault("started_at", utc_now())
    elif status in ("passed", "failed"):
        entry.setdefault("finished_at", utc_now())
    data["modules"][module] = entry
    write_json_atomic(_path(run_dir), data)
    event = "module_started" if status == "running" else "module_finished"
    emit_event(
        run_dir, event, phase=phase, module=module, agent=agent, status=status,
    )
    return entry
```

In `cli.py`, import `from tools.atd.progress import update_module`, add handler:

```python
def _cmd_update_module(args: argparse.Namespace) -> int:
    entry = update_module(
        Path(args.run_dir), args.phase, args.module, args.status, agent=args.agent
    )
    print(json.dumps(entry, ensure_ascii=False, indent=2))
    return 0
```

Register:

```python
    module_parser = subparsers.add_parser("update-module", help="记录模块进度")
    module_parser.add_argument("--run-dir", required=True)
    module_parser.add_argument("--phase", required=True)
    module_parser.add_argument("--module", required=True)
    module_parser.add_argument("--status", required=True, choices=["running", "passed", "failed"])
    module_parser.add_argument("--agent")
    module_parser.set_defaults(func=_cmd_update_module)
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_progress tools.atd.tests.test_progress_cli -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/atd/progress.py tools/atd/cli.py \
  tools/atd/tests/test_progress.py tools/atd/tests/test_progress_cli.py
git commit -m "feat: record module-level progress"
```

---

### Task 6: `run-status` summary

**Files:**
- Create: `tools/atd/status.py`
- Modify: `tools/atd/cli.py` (add `_cmd_run_status` + parser)
- Test: `tools/atd/tests/test_status.py`

**Interfaces:**
- Produces: `build_run_status(run_dir: Path) -> dict` with exactly these keys:

```python
{
  "run_id": str, "project_id": str, "dag": str, "state": str,
  "current_phase": str | None,
  "active_phases": list[str],
  "phases": {phase: {"status": str, "started_at"?: str, "finished_at"?: str}},
  "gates": {gate: str},
  "progress": {"total_modules": int, "finished_modules": int, "running_modules": list[str]},
  "pending_decisions": list[{"source": str, "message": str, "id"?: str}],
  "last_event_at": str | None,
}
```

- Produces CLI: `run-status --run-dir <run> [--json]`; without `--json` print
  `"<run_id>: <current_phase or 'no active phase'> · modules <finished>/<total> · pending <n>"`.

- [ ] **Step 1: Write the failing tests**

Create `tools/atd/tests/test_status.py`:

```python
import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.audit import append_event
from tools.atd.init_run import init_run
from tools.atd.progress import update_module
from tools.atd.run_state import update_phase
from tools.atd.status import build_run_status


class StatusTest(unittest.TestCase):
    def make_run(self, tmp: str) -> Path:
        root = Path(tmp)
        doc = root / "prd.md"
        doc.write_text("# PRD", encoding="utf-8")
        return init_run(root / ".atd", "P1", "RUN-1", [doc])

    def test_status_from_events_phases_and_modules(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            update_phase(run_dir, "A1", "running")
            update_phase(run_dir, "A1", "passed")
            append_event(run_dir, {"event": "phase_started", "phase": "A6"})
            (run_dir / "artifacts" / "module-plan.json").write_text(
                json.dumps({"modules": {"order": {}, "payment": {}}}), encoding="utf-8"
            )
            update_module(run_dir, "A6", "order", "passed")
            update_module(run_dir, "A6", "payment", "running")
            status = build_run_status(run_dir)
            self.assertEqual(status["current_phase"], "A6")
            self.assertEqual(status["active_phases"], ["A6"])
            self.assertEqual(status["progress"]["total_modules"], 2)
            self.assertEqual(status["progress"]["finished_modules"], 1)
            self.assertEqual(status["progress"]["running_modules"], ["payment"])

    def test_parallel_phases_are_listed(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            append_event(run_dir, {"event": "phase_started", "phase": "A6"})
            append_event(run_dir, {"event": "phase_started", "phase": "A7"})
            status = build_run_status(run_dir)
            self.assertEqual(status["active_phases"], ["A6", "A7"])
            self.assertEqual(status["current_phase"], "A7")

    def test_malformed_events_do_not_crash(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            path = run_dir / "logs" / "audit.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("{bad\n", encoding="utf-8")
            status = build_run_status(run_dir)
            self.assertIsNone(status["current_phase"])
            self.assertEqual(status["active_phases"], [])

    def test_missing_progress_files_are_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            status = build_run_status(self.make_run(tmp))
            self.assertEqual(status["progress"], {
                "total_modules": 0, "finished_modules": 0, "running_modules": [],
            })

    def test_pending_decisions_from_conflicts_and_gates(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            (run_dir / "artifacts" / "conflict-ir.json").write_text(
                json.dumps({"conflicts": [{"id": "C1", "description": "R-07 vs R-09", "status": "open"}]}),
                encoding="utf-8",
            )
            (run_dir / "gates" / "rule-conflicts.json").write_text(
                json.dumps({"status": "fail", "conflicts": ["mandatory weakened"]}),
                encoding="utf-8",
            )
            append_event(run_dir, {"event": "decision_required", "phase": "A1", "message": "confirm R-07"})
            status = build_run_status(run_dir)
            sources = [d["source"] for d in status["pending_decisions"]]
            self.assertEqual(sources, ["event", "conflict_ir", "rule_conflicts"])

    def test_legacy_run_without_events(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            status = build_run_status(run_dir)
            self.assertIsNone(status["current_phase"])
            self.assertIsNone(status["last_event_at"])
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m unittest tools.atd.tests.test_status -v`
Expected: FAIL with `ModuleNotFoundError: tools.atd.status`.

- [ ] **Step 3: Implement**

Create `tools/atd/status.py` with `build_run_status`:

- Load `run.json`; copy `run_id`, `project_id`, `dag`, `state`, `phases` (only `status`, `started_at`, `finished_at`), `gates`.
- Read `audit.read_events(run_dir)`; compute `active_phases` by iterating in order: `phase_started` appends if absent; `phase_finished` removes. `current_phase = active_phases[-1]` if any; else fall back to the last phase whose status is `running` in `run["phases"]` (dict insertion order); else `None`.
- Module counts: total = keys of `artifacts/module-plan.json` → `modules` (dict); finished = `module-progress.json` modules with status `passed`; running = status `running`, sorted for determinism.
- Pending decisions, in this order:
  1. events with `event == "decision_required"` → `{"source": "event", "message": event.get("message", "")}`;
  2. `artifacts/conflict-ir.json` → `conflicts` entries with `status == "open"` → `{"source": "conflict_ir", "id": c.get("id", ""), "message": c.get("description", "")}`;
  3. `gates/rule-conflicts.json` → `conflicts` list (strings) → `{"source": "rule_conflicts", "message": str(c)}`;
  4. gates in `run["gates"]` with value `"fail"` or `"failed"` or `"blocked"` → `{"source": "gate", "id": gate, "message": f"{gate} {status}"}`.
  Missing or malformed files contribute nothing (catch `OSError`/`ValueError`/`json.JSONDecodeError`).
- `last_event_at` = last event's `timestamp` or `None`.

Add CLI handler and parser:

```python
def _cmd_run_status(args: argparse.Namespace) -> int:
    status = build_run_status(Path(args.run_dir))
    if args.json:
        print(json.dumps(status, ensure_ascii=False, indent=2))
    else:
        phase = status["current_phase"] or "no active phase"
        progress = status["progress"]
        print(
            f"{status['run_id']}: {phase} · "
            f"modules {progress['finished_modules']}/{progress['total_modules']} · "
            f"pending {len(status['pending_decisions'])}"
        )
    return 0
```

```python
    status_parser = subparsers.add_parser("run-status", help="输出运行进度摘要")
    status_parser.add_argument("--run-dir", required=True)
    status_parser.add_argument("--json", action="store_true")
    status_parser.set_defaults(func=_cmd_run_status)
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_status -v`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add tools/atd/status.py tools/atd/cli.py tools/atd/tests/test_status.py
git commit -m "feat: add deterministic run-status summary"
```

---

### Task 7: Schema fields the UI renders

**Files:**
- Modify: `schemas/requirement-ir.schema.json`
- Modify: `schemas/test-point-ir.schema.json`
- Modify: `schemas/test-case-ir.schema.json`
- Modify: `schemas/run-manifest.schema.json`
- Test: `tools/atd/tests/test_console_schemas.py`

**Interfaces:**
- Requirement items gain optional `feature_ref` (string), `layer` (string), `sub_feature_ref` (string).
- Test point items gain optional `priority` (`P0`–`P3`), `coverage_dimensions` (array of strings), `interface_refs` (array of objects), `expected_summary` (string).
- Test case items gain optional `coverage_dimensions`, `interface_refs`.
- `interface_refs` item shape: `{"operation_id"?: string, "method"?: string, "path"?: string, "source_doc"?: string}`, `additionalProperties: true`.
- Run manifest gains optional `host` enum `["claude-code", "dsh"]`.

- [ ] **Step 1: Write the failing tests**

Create `tools/atd/tests/test_console_schemas.py`:

```python
import unittest
from pathlib import Path

from tools.atd.validate import validate_artifact

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"
HASH = "sha256:" + "a" * 64


def envelope(artifact_id: str, artifact_type: str) -> dict:
    return {
        "artifact_id": artifact_id, "artifact_type": artifact_type,
        "schema_version": "1.0", "project_id": "P1", "task_id": "T1",
        "source_refs": [{"document": "PRD-1@v1#1"}], "created_by": "test",
        "created_at": "2026-12-04T10:00:00Z", "version": 1,
        "content_hash": HASH, "status": "draft", "quality_status": "pending",
        "lineage": [], "supersedes": None,
    }


def point(**overrides) -> dict:
    data = {
        "id": "TP-1", "title": "timeout", "module": "order",
        "category": "state", "requirement_ids": ["R-1"],
        "source_refs": [{"document": "PRD-1@v1#1"}], "status": "active",
    }
    data.update(overrides)
    return data


class ConsoleSchemaTest(unittest.TestCase):
    def assert_valid(self, data: dict, schema_name: str) -> None:
        errors = validate_artifact(data, SCHEMAS / schema_name, SCHEMAS)
        self.assertEqual(errors, [])

    def test_test_point_console_fields(self):
        data = {
            **envelope("TP-IR-1", "test_point_ir"),
            "test_points": [point(
                priority="P0",
                coverage_dimensions=["state_transition", "boundary"],
                interface_refs=[{
                    "operation_id": "cancelOrder", "method": "POST",
                    "path": "/orders/{id}/cancel",
                }],
                expected_summary="order cancelled after 15 minutes",
            )],
        }
        self.assert_valid(data, "test-point-ir.schema.json")

    def test_invalid_priority_rejected(self):
        data = {
            **envelope("TP-IR-2", "test_point_ir"),
            "test_points": [point(priority="P9")],
        }
        errors = validate_artifact(
            data, SCHEMAS / "test-point-ir.schema.json", SCHEMAS
        )
        self.assertTrue(errors)

    def test_test_case_console_fields(self):
        data = {
            **envelope("TC-IR-1", "test_case_ir"),
            "test_cases": [{
                "case_id": "TC-1", "title": "timeout", "module": "order",
                "priority": "P1", "test_type": "functional",
                "design_method": "state-transition",
                "preconditions": ["order pending"],
                "test_data": [{"minutes": 16}],
                "steps": ["wait 16 minutes"],
                "expected_results": ["order cancelled"],
                "requirement_ids": ["R-1"], "test_point_ids": ["TP-1"],
                "source_refs": [{"document": "PRD-1@v1#1"}],
                "version": 1, "change_status": "NEW", "status": "draft",
                "coverage_dimensions": ["state_transition"],
                "interface_refs": [{"operation_id": "cancelOrder"}],
            }],
        }
        self.assert_valid(data, "test-case-ir.schema.json")

    def test_requirement_hierarchy_fields(self):
        data = {
            **envelope("REQ-IR-1", "requirement_ir"),
            "requirements": [{
                "id": "REQ-1", "title": "timeout",
                "description": "order times out", "type": "functional",
                "priority": "P0",
                "acceptance_criteria": ["cancelled after 15 minutes"],
                "source_refs": [{"document": "PRD-1@v1#1"}],
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "feature_ref": "F-ORDER", "layer": "系统",
                "sub_feature_ref": "SF-TIMEOUT",
            }],
        }
        self.assert_valid(data, "requirement-ir.schema.json")

    def test_run_manifest_host(self):
        base = {
            "run_id": "R1", "project_id": "P1", "task_id": "R1",
            "dag": "first-design", "state": "running",
            "created_at": "2026-12-04T10:00:00Z",
            "schema_version": "1.8", "tool_contract_version": "1.8",
            "inputs": [], "phases": {},
        }
        self.assert_valid({**base, "host": "claude-code"}, "run-manifest.schema.json")
        errors = validate_artifact(
            {**base, "host": "unknown"},
            SCHEMAS / "run-manifest.schema.json", SCHEMAS,
        )
        self.assertTrue(errors)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python3 -m unittest tools.atd.tests.test_console_schemas -v`
Expected: FAIL on invalid `priority` (not constrained) and missing host constraint.

- [ ] **Step 3: Implement**

Add the properties exactly as listed in **Interfaces** to the item objects (leave `additionalProperties: true` unchanged). For `priority` use:

```json
"priority": { "enum": ["P0", "P1", "P2", "P3"] }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_console_schemas -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add schemas/requirement-ir.schema.json schemas/test-point-ir.schema.json \
  schemas/test-case-ir.schema.json schemas/run-manifest.schema.json \
  tools/atd/tests/test_console_schemas.py
git commit -m "feat: add console-facing schema fields"
```

(Use the four schema paths in the `git add`.)

---

### Task 8: Tool contract, versions, README

**Files:**
- Modify: `tools/atd/tool_contract.json`
- Modify: `versions.lock`
- Modify: `README.md`
- Test: `tools/atd/tests/test_versions.py` (append the new test)

**Interfaces:**
- Tool contract version becomes `1.8`; add entries:
  - `atd.emit_event` → `["python3","tools/atd/cli.py","emit-event"]`, inputs `["run_dir","event","phase","agent?","module?","status?","message?","artifact?"]`, outputs `["event_record"]`.
  - `atd.update_module` → `update-module`, inputs `["run_dir","phase","module","status","agent?"]`, outputs `["module-progress.json"]`.
  - `atd.run_status` → `run-status`, inputs `["run_dir"]`, outputs `["run_status"]`.
  - Update the existing `atd.update_phase` inputs to `["run_dir","phase","status","agent?"]`.
- `versions.lock`: `tool_contract_version = "1.8"`, `core_schema_version = "1.8"`.

- [ ] **Step 1: Write the failing test**

Append to `tools/atd/tests/test_versions.py`:

```python
    def test_progress_tools_in_contract(self):
        contract = json.loads((ROOT / "tools/atd/tool_contract.json").read_text(encoding="utf-8"))
        names = {tool["name"] for tool in contract["tools"]}
        self.assertTrue({"atd.emit_event", "atd.update_module", "atd.run_status"} <= names)
        self.assertEqual(contract["contract_version"], "1.8")
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python3 -m unittest tools.atd.tests.test_versions -v`
Expected: FAIL — tools missing; version mismatch.

- [ ] **Step 3: Implement**

Update `tool_contract.json` and `versions.lock`; add this README section (use a `bash` code block inside it):

~~~markdown
## Progress

Run-scoped progress is written by the tool plane:

```bash
python3 tools/atd/cli.py update-phase --run-dir <run> --phase A1 --status running --agent requirement-analyzer
python3 tools/atd/cli.py update-module --run-dir <run> --phase A6 --module order --status running
python3 tools/atd/cli.py emit-event --run-dir <run> --event decision_required --phase A1 --message "..."
python3 tools/atd/cli.py run-status --run-dir <run> --json
```

Events are appended to `<run>/logs/audit.jsonl`; module progress to
`<run>/artifacts/module-progress.json`.
~~~

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_versions -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/atd/tool_contract.json versions.lock README.md tools/atd/tests/test_versions.py
git commit -m "chore: register progress tools and bump contract version"
```

---

### Task 9: Wire Claude Code commands to the instrumentation

**Files:**
- Modify: `packaging/claude-code/commands/design.md`
- Modify: `packaging/claude-code/commands/change.md`
- Test: `tools/atd/tests/test_console_command_wiring.py`

**Interfaces:**
- Phase start calls use:
  `update-phase --run-dir "<run_dir>" --phase <phase> --status running --agent <agent>`
- Phase finish calls keep the existing `--status passed` and add `--agent <agent>`.
- A6 module loop uses `update-module --run-dir "<run_dir>" --phase A6 --module <module> --status running|passed --agent module-case-designer`.
- C5 module loop uses `update-module ... --phase C5 ... --agent incremental-designer`.
- Unresolved ambiguities/conflicts emit:
  `emit-event --run-dir "<run_dir>" --event decision_required --phase <phase> --agent <agent> --message "<summary>"`.

Phase → agent mapping (from `orchestration/dag/*.yaml`):

| Phase | Agent |
|---|---|
| A1 | requirement-analyzer |
| A2 | experience-retriever |
| A3 | test-strategist |
| A4 | test-modeler |
| A5 | test-point-designer |
| A6 | module-case-designer |
| A7 | risk-explorer |
| A8 | independent-reviewer |
| A9 | document-assembler |
| C1 | tool-plane |
| C2 | change-analyzer |
| C3 | tool-plane |
| C4 | tool-plane |
| C5 | incremental-designer |
| C5B | tool-plane |
| C6 | regression-reviewer |
| C6B | tool-plane |
| C7 | tool-plane |

- [ ] **Step 1: Write the failing test**

Create `tools/atd/tests/test_console_command_wiring.py`:

```python
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


class CommandWiringTest(unittest.TestCase):
    def test_design_command_instruments_phases_and_modules(self):
        text = (ROOT / "packaging/claude-code/commands/design.md").read_text(encoding="utf-8")
        self.assertIn("--status running", text)
        self.assertIn("--agent requirement-analyzer", text)
        self.assertIn("update-module", text)
        self.assertIn("--module", text)
        self.assertIn("emit-event", text)

    def test_change_command_instruments_phases_and_modules(self):
        text = (ROOT / "packaging/claude-code/commands/change.md").read_text(encoding="utf-8")
        self.assertIn("--status running", text)
        self.assertIn("--agent incremental-designer", text)
        self.assertIn("update-module", text)
```

(Adjust exact substrings to the lines you write, but keep them specific enough to fail before the change.)

- [ ] **Step 2: Run test to verify it fails**

Run: `python3 -m unittest tools.atd.tests.test_console_command_wiring -v`
Expected: FAIL — new calls absent.

- [ ] **Step 3: Implement**

In `design.md`:
- Before spawning the agent for each phase A1–A9, add an `update-phase ... --status running --agent <agent>` call.
- Add `--agent <agent>` to every existing `update-phase ... --status passed`.
- Replace the sentence at line ~145 that tells agents to record `module-progress.json` with the `update-module` command per module (running before spawn, passed after the module's cases are merged/validated).
- At G1/G2/G3 failure paths and open conflict handling, add a `decision_required` event.

In `change.md`:
- Same pattern for C1–C7; use the mapping above. Add module-level `update-module` inside the C5 loop.

Keep the human instructions and existing commands intact; only insert the new calls.

- [ ] **Step 4: Run tests to verify they pass**

Run: `python3 -m unittest tools.atd.tests.test_console_command_wiring -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packaging/claude-code/commands/design.md packaging/claude-code/commands/change.md tools/atd/tests/test_console_command_wiring.py
git commit -m "feat: wire Claude Code commands to progress events"
```

---

## Self-Review Checklist (run before handoff)

- [ ] Every spec §8.4 event requirement maps to a task: event kinds (Task 1), timestamps (Tasks 2–3), module progress (Task 5), run-status (Task 6), schema fields (Task 7).
- [ ] Review Focus items 1–5 each have a test in the owning task.
- [ ] No task uses a function name or field not defined in an earlier Interfaces block.
- [ ] No Node/frontend work is included (Plans 2–3).
- [ ] The plan does not claim DSH workflow integration; that is Plan 4.
