"""Compare decision models as the Code harness's judge, on real reviews from your own runs.

    extract  rebuilds each logged verifier review (log line + run checkpoint) as a case
    run      sends every case to one or more `/v1/systemone` models and reports
             agreement with the logged verdict, latency and failures
    accept   acceptance cases (plan F3): one JSON object per line with "goal", "verification"
             and "expected" (accept / reject / needs_user, usually the user's own judgment);
             reports how often each model's acceptance verdict matches it

The cases hold your project's tool output, so keep them outside the repository:

    python -I runtime/tools/judge_bench.py extract --log %APPDATA%/memex-desktop/logs/harness.log \
        --log %APPDATA%/memex-desktop/logs/harness.log.1 \
        --db %APPDATA%/memex-desktop/harness-data/harness.sqlite --out cases.jsonl
    python -I runtime/tools/judge_bench.py run --cases cases.jsonl \
        --url http://host:11434/v1/systemone --model nimble --model tev1:4b --model tev1:0.8b

The logged verdict came from the LLM verifier, so "agreement" is a comparison, not
ground truth; the report lists the disagreements so they can be read by hand.
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

LINE = re.compile(r"\[dev_verifier\] trace=(?P<trace>\S*) turn=(?P<turn>\d+) decision=(?P<decision>\w+) "
                  r"elapsed_ms=(?P<ms>\d+) evidence=(?P<ids>\[.*?\])")


def _evidence_index(db: str) -> dict[str, dict]:
    """call_id -> {objective, records-before-and-including-this-call} from every checkpoint."""
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    index: dict[str, dict] = {}
    for (data,) in con.execute("select data from dev_harness_checkpoints"):
        try:
            turns = json.loads(data)["history"]["turns"]
        except (ValueError, KeyError, TypeError):
            continue
        objective, records = "", []
        for turn in turns:
            if turn.get("type") == "user" and isinstance(turn.get("content"), str):
                text = turn["content"]
                if not text.startswith("[Automated") and not text.startswith("Process verifier") and not objective:
                    objective = text.rsplit("[Current request]\n", 1)[-1]
            for item in turn.get("items", []) if turn.get("type") == "tool_results" else []:
                output = str(item.get("output", ""))
                records.append({"call_id": item.get("call_id"), "tool": item.get("name"), "failed": bool(item.get("is_error")),
                                "output": output if len(output) <= 1800 else output[:1000] + "\n[...]\n" + output[-800:]})
                index[item.get("call_id")] = {"objective": objective, "records": list(records[-8:])}
    # Checkpoints keep only each session's latest, compacted history, and subagents have
    # none; the synced conversation copies keep every turn's tool results as events.
    for (data,) in con.execute("select data from hive_conversations"):
        try:
            conv = json.loads(data)
        except ValueError:
            continue
        objective = ""
        for message in conv.get("messages", []):
            if message.get("role") == "user":
                objective = str(message.get("content") or "").rsplit("[Current request]\n", 1)[-1]
                continue
            records = []
            for event in message.get("events", []) or []:
                d = event.get("data") or {}
                if d.get("type") != "tool_result" or not d.get("tool_call_id"):
                    continue
                output = str(d.get("tool_output") or d.get("content") or "")
                records.append({"call_id": d["tool_call_id"], "tool": d.get("tool_name"),
                                "failed": d.get("tool_state") in ("failed", "error"),
                                "output": output if len(output) <= 1800 else output[:1000] + "\n[...]\n" + output[-800:]})
                index.setdefault(d["tool_call_id"], {"objective": objective, "records": list(records[-8:])})
    return index


def extract(logs: list[str], db: str, out: str) -> None:
    index = _evidence_index(db)
    written = skipped = 0
    with open(out, "w", encoding="utf-8") as handle:
        for log in logs:
            for line in Path(log).read_text(encoding="utf-8", errors="replace").splitlines():
                match = LINE.search(line)
                if not match:
                    continue
                ids = re.findall(r"'([^']+)'", match["ids"])
                # The latest cited call fixes the moment of the review.
                found = [index[i] for i in ids if i in index]
                if not found:
                    skipped += 1
                    continue
                moment = max(found, key=lambda entry: len(entry["records"]))
                handle.write(json.dumps({"trace": match["trace"], "turn": int(match["turn"]),
                                         "logged_decision": match["decision"], "logged_ms": int(match["ms"]),
                                         "objective": moment["objective"], "evidence": moment["records"]}) + "\n")
                written += 1
    print(f"wrote {written} cases to {out} ({skipped} reviews had no matching checkpoint)")


def run(cases_path: str, url: str, models: list[str], limit: int | None) -> None:
    from dev_harness import decision_judge as judge
    cases = [json.loads(line) for line in Path(cases_path).read_text(encoding="utf-8").splitlines() if line.strip()]
    cases = [c for c in cases if c["logged_decision"] in ("progress", "correct", "blocked")][:limit]
    print(f"{len(cases)} progress-review cases; logged LLM verifier median {statistics.median(c['logged_ms'] for c in cases):.0f} ms\n")
    for model in models:
        agree, failures, latencies, disagreements = 0, 0, [], []
        for case in cases:
            started = time.monotonic()
            try:
                verdict = judge.review(url, model, case["objective"], case["objective"], case["evidence"], timeout=60)
            except Exception as error:  # a judge failure is a data point, not a crash
                failures += 1
                if failures <= 3:
                    print(f"  [{model}] failure: {type(error).__name__}: {str(error)[:160]}")
                continue
            latencies.append((time.monotonic() - started) * 1000)
            if verdict.decision == case["logged_decision"]:
                agree += 1
            else:
                disagreements.append((case["trace"][-8:], case["turn"], case["logged_decision"], verdict.decision, verdict.reason))
        answered = len(cases) - failures
        print(f"== {model}: answered {answered}/{len(cases)}, agreement {agree}/{answered or 1} "
              f"({100 * agree / (answered or 1):.0f}%), median {statistics.median(latencies) if latencies else 0:.0f} ms")
        for row in disagreements[:12]:
            print("   trace ...%s turn %s: logged %s, judge %s - %s" % row)
        print()


def accept(cases_path: str, url: str, models: list[str], limit: int | None) -> None:
    from coordination.judgment import evidence_ids
    from dev_harness import decision_judge as judge
    cases = [json.loads(line) for line in Path(cases_path).read_text(encoding="utf-8").splitlines() if line.strip()]
    cases = [c for c in cases if c.get("expected") in ("accept", "reject", "needs_user")][:limit]
    print(f"{len(cases)} acceptance cases\n")
    for model in models:
        agree, failures, latencies, misses = 0, 0, [], []
        for i, case in enumerate(cases):
            started = time.monotonic()
            try:
                decision, p, _ = judge.judge_acceptance(url, model, case["goal"], case["verification"],
                                                        evidence_ids(case["verification"]), timeout=60)
            except Exception as error:  # an off-menu answer lands here too: a failure, never a verdict
                failures += 1
                if failures <= 3:
                    print(f"  [{model}] failure: {type(error).__name__}: {str(error)[:160]}")
                continue
            latencies.append((time.monotonic() - started) * 1000)
            if decision == case["expected"]:
                agree += 1
            else:
                misses.append((i, case["expected"], decision, p))
        answered = len(cases) - failures
        print(f"== {model}: answered {answered}/{len(cases)}, agreement {agree}/{answered or 1} "
              f"({100 * agree / (answered or 1):.0f}%), median {statistics.median(latencies) if latencies else 0:.0f} ms")
        for row in misses[:12]:
            print("   case %s: expected %s, judge %s (p=%.2f)" % row)
        print()


def compare(cases_path: str) -> None:
    """Summarise shadow-mode records (<data dir>/judge-cases.jsonl): both verdicts were
    recorded live on the same input, so no model is called here."""
    rows = [json.loads(line) for line in Path(cases_path).read_text(encoding="utf-8").splitlines() if line.strip()]
    rows = [r for r in rows if "logged_decision" in r]
    by_judge: dict[str, list[dict]] = {}
    for row in rows:
        by_judge.setdefault(row.get("judge", "?"), []).append(row)
    for name, items in by_judge.items():
        answered = [r for r in items if "judge_decision" in r]
        agree = [r for r in answered if r["judge_decision"] == r["logged_decision"]]
        print(f"== {name}: {len(items)} reviews, answered {len(answered)}, agreement {len(agree)}/{len(answered) or 1} "
              f"({100 * len(agree) / (len(answered) or 1):.0f}%)")
        if answered:
            print(f"   median latency: judge {statistics.median(r['judge_ms'] for r in answered):.0f} ms, "
                  f"LLM verifier {statistics.median(r['logged_ms'] for r in answered):.0f} ms")
        matrix: dict[tuple[str, str], int] = {}
        for r in answered:
            matrix[(r["logged_decision"], r["judge_decision"])] = matrix.get((r["logged_decision"], r["judge_decision"]), 0) + 1
        for (logged, judged), count in sorted(matrix.items()):
            print(f"   LLM {logged:>8} -> judge {judged:<8} {count}")
        for r in [r for r in items if "judge_error" in r][:3]:
            print("   error:", r["judge_error"])
        print()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("extract")
    e.add_argument("--log", action="append", required=True)
    e.add_argument("--db", required=True)
    e.add_argument("--out", required=True)
    r = sub.add_parser("run")
    r.add_argument("--cases", required=True)
    r.add_argument("--url", required=True)
    r.add_argument("--model", action="append", required=True)
    r.add_argument("--limit", type=int)
    a = sub.add_parser("accept")
    a.add_argument("--cases", required=True)
    a.add_argument("--url", required=True)
    a.add_argument("--model", action="append", required=True)
    a.add_argument("--limit", type=int)
    c = sub.add_parser("compare")
    c.add_argument("--cases", required=True)
    args = parser.parse_args()
    if args.cmd == "extract":
        extract(args.log, args.db, args.out)
    elif args.cmd == "accept":
        accept(args.cases, args.url, args.model, args.limit)
    elif args.cmd == "compare":
        compare(args.cases)
    else:
        run(args.cases, args.url, args.model, args.limit)


if __name__ == "__main__":
    main()
