# Work Items: Design

> Last validated against code: `49ff3ea5` (2026-11-20)

*Task C0 of [AGENT_PLATFORM_EXECUTION_PLAN.md](../AGENT_PLATFORM_EXECUTION_PLAN.md). Checked against the code at `79b8133e` (0.1.213 + B1/B2), 2026-11-19. Settled decisions S2 and C0 D-1…D-4 apply and are not reopened here.*

## 1. Purpose

A **work item** is one piece of assigned work with an owner, a state and a history. It's the durable record of what a coordinated run committed to do, so that:
- a handoff between agents is a recorded step, not a chat message;
- "done" means a closed item with a reason and evidence, not a ticked todo;
- after a crash, the run resumes from its open items instead of failing or replaying.

Work items **do not** replace `TodoWrite` (turn-local scratch), the composer's "Queue next" (a user follow-up message), or `checkpoint_store` (crash-recovery snapshots). §6 says how each one relates.

## 2. Where it lives

- **Database:** the harness's main SQLite file, `harness.sqlite` under `MEMEX_DATA_DIR` (`runtime/agents/memex_db/paths.py:main_db`), the same file as `swarm_runs`, `swarm_workers` and `swarm_run_events`. Those tables are created unprefixed in `runtime/agents/swarm_run_store.py:67-122` and `swarm_run_event_store.py:35-48`, so the work-item tables are unprefixed too.
- **Access:** through `from memex_db import pg as psycopg2`, the same as the other stores. `pg.py` supports the `%s` parameters, `ON CONFLICT`, `RETURNING` and `FOR UPDATE` used below, and sets `PRAGMA busy_timeout=30000` (`memex_db/pg.py:371`). Writers take the write lock up front and wait instead of failing.
- **Module:** new package `runtime/agents/work_items/` (`models.py`, `store.py`, `projection.py`), initialised next to `swarm_run_store.init_table()` in `main.py` startup.

## 3. Schema

```sql
CREATE TABLE IF NOT EXISTS work_items (
    item_id            TEXT PRIMARY KEY,           -- uuid4 hex
    coordination_id    TEXT NOT NULL,              -- swarm_runs.coordination_id
    owner_id           TEXT NOT NULL,              -- same owner scoping as swarm_runs
    parent_id          TEXT,                       -- sub-item of another item, or NULL
    title              TEXT NOT NULL,              -- one line, shown on the board
    body               TEXT NOT NULL,              -- the brief the worker receives
    destination        TEXT NOT NULL,              -- member that should do it (role today; spec member id after A3)
    state              TEXT NOT NULL DEFAULT 'open',
    claimed_by         TEXT,                       -- swarm_workers.worker_id while claimed
    blocked_on         TEXT,                       -- item_id, or 'user:<exact decision>'
    wake_after         BIGINT,                     -- epoch seconds; NULL = no timer
    closure_reason     TEXT,                       -- set exactly when state is terminal
    result_block       JSONB,                      -- parsed worker return block (B2), on close
    origin             TEXT NOT NULL DEFAULT 'decomposer', -- decomposer | promoted_todo | handoff | gauntlet_migration | workflow
    created_at         BIGINT NOT NULL,
    updated_at         BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_work_items_run   ON work_items (coordination_id, state);
CREATE INDEX IF NOT EXISTS idx_work_items_owner ON work_items (owner_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS work_item_transitions (
    item_id     TEXT NOT NULL,
    seq         INTEGER NOT NULL,                  -- 0,1,2… per item
    from_state  TEXT,                              -- NULL for creation
    to_state    TEXT NOT NULL,
    actor       TEXT NOT NULL,                     -- worker_id, 'coordinator', 'user', 'runtime'
    reason      TEXT NOT NULL,
    note        TEXT,
    at          BIGINT NOT NULL,
    PRIMARY KEY (item_id, seq)
);
```

Every write to `work_items.state` goes through one store function that inserts the transition row **in the same transaction**. Each transition is also appended to `swarm_run_events` (type `work_item`), so the existing event replay and the Tasks board see it without new plumbing.

## 4. States and transitions

| From → To | Who | Required `reason` / fields |
|---|---|---|
| (new) → `open` | coordinator, user, runtime | `created` (+ `origin`) |
| `open` → `claimed` | worker | `claimed`; sets `claimed_by` (atomic, §5) |
| `claimed` → `open` | worker, runtime | `released` (voluntary) or `owner_lost` (recovery, §7) |
| `claimed` → `blocked` | worker | `blocked_on` set: an item id, or `user:<decision>` from a `BLOCKED:` return block (B2 `is_blocked`) |
| `blocked` → `open` | runtime, user | `unblocked` (the blocking item closed, the user answered, or `wake_after` passed) |
| `claimed` → `handed_off` | worker | `handed_off_to:<new item_id>`; creates the next item atomically (§5) |
| `claimed` → `done` | worker | `completed`; `result_block` **must** be present and structured |
| `claimed`/`open`/`blocked` → `denied` | coordinator, user | `denied:<why>` |
| `open`/`blocked` → `canceled` | coordinator, user | `canceled:<why>` (also for every open item when a run is cancelled) |
| any non-terminal → `superseded` | coordinator | `superseded_by:<item_id>` (replan) |
| `claimed`/`blocked` → `escalated` | worker, coordinator | `escalated:<to whom and why>` (B8 objections end here or in a replan) |

- **Terminal states:** `done`, `handed_off`, `denied`, `canceled`, `superseded`, `escalated`. A terminal item never changes again. Work continues in a new item.
- **Rejected:** any transition not in the table, a terminal state without `closure_reason`, `done` without a structured `result_block`, and an actor of kind `expert` for any transition (experts never own work; plan G1).
- `done` means the worker finished its assignment. It **is not** acceptance. Acceptance is a separate proof judgment (plan WS-F, S3).

## 5. Atomic operations

Each one is a single transaction under SQLite's write lock:

- **Claim:**
  ```sql
  UPDATE work_items SET state='claimed', claimed_by=%s, updated_at=%s
   WHERE item_id=%s AND state='open'
  ```
  `rowcount == 1` means the caller won. `0` means someone else claimed it first, and the caller gets `False`. No read-then-write race is possible, because `busy_timeout` serialises the writers.
- **Handoff:** in one transaction, close the source item `handed_off` with `handed_off_to:<id>` and insert the destination item `open` with `origin='handoff'` and `parent_id` set to the source. The receiving worker records its own claim (§4).
- **Unblock sweep:** `UPDATE … SET state='open' WHERE state='blocked' AND ((blocked_on is a closed item) OR wake_after <= now)`. It runs after every close and on a timer. The timer service is J2. Until J2 exists, the sweep runs only after closes and at startup.

## 6. How the existing trackers map in

| Existing mechanism | Where | Relationship |
|---|---|---|
| **TodoWrite** | `dev_harness/tool_defs.py`; plan state in `dev_harness/loop.py:221-290` (`todo_items`, `pending_todos`) | Stays turn-local (D-3). New tool `promote_todo(index)` creates a work item from a todo, with `origin='promoted_todo'`. Todos are never written to `work_items` automatically. |
| **Task → todo link** (0.1.206+) | `loop.py:80` `_match_todo`, `loop.py:245` `_advance_plan_for_task`; up to `_MAX_PARALLEL_TASKS = 3` (`loop.py:51`) | Keep for the main agent's own plan display. **Change:** inside a coordinated run, a Task maps to a work item, and the matching todo is marked completed only when its item closes `done`, not when the Task call returns. Today a returned Task completes the todo, which is the "ticked todo = done" problem. |
| **Gauntlet handoff packets** | `electron/gauntlet-handoff-store.ts` (`gauntlet-handoffs.jsonl` in userData, statuses `ready/accepted/needs_input/completed/blocked/cancelled`) | The desktop keeps owning the immutable goal, quality bar and effort policy (the file's stated purpose). Each packet's runtime-side progress becomes work items for that `runId`. The status maps as: `ready`→`open`, `accepted`→`claimed`, `needs_input`/`blocked`→`blocked`, `completed`→`done`, `cancelled`→`canceled`. **Migration:** read the JSONL once at startup, create items with `origin='gauntlet_migration'` for packets that aren't terminal, record the migrated ids, and never write the JSONL again. |
| **Coordinator checkpoints** | `coordination/checkpoint_store.py` (owner-scoped JSON; "loading a document never authorizes execution") | Kept for crash recovery. Each checkpoint `state` gains `open_item_ids: [...]`, so a recovery view (`recovery_view`, `checkpoint_store.py:65`) can list the items it would resume. |
| **Stale-run reconcile** | `swarm_run_store.py:233` `reconcile_stale_runs`, called from `main.py:266` | Extended in §7. |
| **Composer "Queue next"** | `src/components/layout/InputBar*` (`InputBar.midrun.test.tsx:143`) | Unrelated. It is a user message delivered when the run ends, and it never creates a work item. |
| **`task_queue.py`** | `coordination/task_queue.py` | Only a live-repo lock. Renamed `live_repo_lock.py` (plan K1). No relationship to work items. |
| **`workflow_engine.py`** | — | Deleted (K1) after J1 reused its ideas: TeamSpec workflows run as one work item per step visit, `origin='workflow'` (`coordination/workflow.py`, `coordination/workflow_driver.py`). `inject_task.py` is unrelated: it is a cross-process CLI that injects dispatcher events, not a work tracker, and stays. |

## 7. Recovery

At runtime startup, **before** `reconcile_stale_runs()` runs:

1. For every item in `claimed` whose `claimed_by` worker isn't live (all workers are dead after a restart), move it to `open` with actor `runtime`, reason `owner_lost` and `claimed_by=NULL`.
2. Run the unblock sweep (§5).
3. `reconcile_stale_runs` changes: a run that has **any non-terminal work item** is set to `needs_input` (resumable), with error "Runtime restarted; N open work items can resume", exactly as Gauntlet runs are today (`swarm_run_store.py:241-260`). Runs without work items keep today's behaviour.
4. **Resuming needs the user**, as with Gauntlet handoffs and checkpoints today. When the user resumes, the coordinator re-dispatches each `open` item to its `destination`. Nothing re-runs automatically, and finished (`done`) items are never redone (plan B7's orientation preamble shows the worker the earlier attempts).

## 8. Read-only Markdown copies (D-2)

`work_items/projection.py` regenerates three files in the run's worktree after every transition. It is idempotent and writes only when the content changed:
- `SPEC.md`: the run goal and every item's title and body, by state.
- `PROGRESS.md`: the transitions table (state, actor, reason, time) per item.
- `PROOF.md`: the result blocks of `done` items, plus proof records once WS-F exists.

Each file starts with `<!-- Generated by Memex from the run's work items. Edits here are ignored. -->`. After writing, the projection triggers `graphify update` in the background, the same way as plan D3. The files are excluded from the run's diff and push preview, so they never land in the user's commits unless the user asks.

## 9. Store API (for C1)

```python
create(coordination_id, owner_id, *, title, body, destination, parent_id=None, origin="decomposer", actor="coordinator") -> str
claim(item_id, worker_id) -> bool
release(item_id, worker_id, *, lost=False) -> None
block(item_id, worker_id, *, on_item=None, user_decision=None, wake_after=None) -> None
unblock(item_id, actor, reason="unblocked") -> None
handoff(item_id, worker_id, *, title, body, destination, note=None) -> str   # returns new item_id
close(item_id, actor, state, reason, *, result_block=None) -> None            # done/denied/canceled/superseded/escalated
record_handover(item_id, from_worker, to_worker, recap) -> None              # E3: history row, no state change
promote_todo(coordination_id, owner_id, todo: dict, destination, actor="coordinator") -> str
list_items(coordination_id, owner_id, states=None) -> list[dict]
get_item(item_id, owner_id) -> dict | None
transitions(item_id, owner_id) -> list[dict]
open_item_count(coordination_id, owner_id) -> int
sweep_unblock(now=None) -> int  # reopen blocked items whose blocker closed or timer passed
recover_on_startup() -> dict   # {"released": n, "unblocked": m}
```

Every read takes `owner_id` and filters by it, as `swarm_run_store.get_run` does. An illegal transition raises `WorkItemError`. Unlike the fire-and-forget `swarm_run_store` writes, these writes **raise**: losing a work-item transition silently would defeat the point.

## 10. Tests C1/C2 must include

- Every legal transition succeeds, and every illegal one raises (a table-driven test over §4).
- A terminal state without a reason is rejected, as is `done` without a structured result block, and any transition by an expert actor.
- Two threads claim the same item: exactly one gets `True`.
- A handoff is atomic: when the insert fails mid-way, the source stays `claimed`.
- Owner isolation: another owner sees nothing.
- Recovery: claimed items are reopened with `owner_lost`; a run with open items becomes `needs_input`; a run without items is unchanged.
- Gauntlet JSONL migration runs once and is idempotent on the second start.
- Projection: files are regenerated on a transition and left untouched when nothing changed, and carry the header.
- A todo is completed only when its item closes `done`, not when the Task returns (coordinated runs only).

## 10a. Later additions

- **Peer policy (J3):** a team member's `peer_policy` (`no-intervention` | `advise` | `full`) limits what it may do to other members' items (`coordination/peer_policy.py`). A refused claim in `work_item_bridge.claim_for_worker` continues the work in a new child item rather than failing the run.
- **Workflows (J1):** each step visit is one item, claimed by a fresh worker and closed `done` (with the worker's return block, or one that says the fields weren't reported) or `escalated` when the step is blocked. See [AGENT_TEAM_SPEC.md](AGENT_TEAM_SPEC.md) §4.1.

## 11. Open points

None. Mapping a work item's `destination` to a spec member id waits for A3. Until then it holds the role name used by `_get_agent_for_role`.
