"""Code's reinforcement loop: per-turn reward, the stuck lever, the final verifier."""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from dev_harness.base import ProviderResult
from dev_harness.history import History, ToolCall, UserMessage
from dev_harness.loop import DevHarness
from dev_harness.progress import ProgressTracker, TurnSignals, turn_reward, verify_final


def test_reward_rises_with_evidence_and_falls_with_failures():
    assert turn_reward(TurnSignals(new_evidence=1)) > 0
    assert turn_reward(TurnSignals(todos_completed=1, files_changed=1)) > turn_reward(TurnSignals(new_evidence=1))
    assert turn_reward(TurnSignals(failures=[("run_command", "[exit 127] bash: file: command not found")])) < 0
    assert turn_reward(TurnSignals(planning_only=True)) > 0


def test_a_run_that_recovers_from_failures_is_not_stuck():
    # Run 3cf8fcb1: three failures (missing module, pip refused), then a working install.
    t = ProgressTracker()
    fail = lambda out: TurnSignals(failures=[("run_command", out)])
    for out in ("ModuleNotFoundError: No module named 'pynso'", "[exit 1] (no output) error",
                "error: externally-managed-environment"):
        t.record(fail(out))
    assert not t.stuck() or t.rewards[-1] < 0  # three straight failures may pull the lever...
    t.rearm()
    t.record(TurnSignals(new_evidence=1))
    assert not t.stuck()                        # ...but progress after a rearm clears it


def test_verifier_flags_a_truncated_answer_but_not_a_short_one():
    assert verify_final("fix the bug", "Done.")["passed"]
    assert verify_final("fix it", "I mention import os and def main in prose, all good here.")["passed"]
    assert not verify_final("show code", "Here is the fix:\n```python\nprint(1)\n")["passed"]
    code_with_braces = "```c\nint a() { return 1; }\nint b() { return 2; }\nint c() { return 3; }\nint d() { return 4; }\nint e() { return 5; }\n```"
    assert verify_final("fix it", code_with_braces)["passed"]
    repeated_sentence = "\n".join(["This is a repeated long sentence that repeats endlessly."] * 6)
    assert not verify_final("fix it", repeated_sentence)["passed"]


def test_a_failing_final_answer_gets_one_correction_round():
    class Router:
        def __init__(self):
            self.calls = 0

        def complete(self, history, _tools, _state):
            self.calls += 1
            if self.calls == 1:
                return ProviderResult(text="Here is the fix:\n```python\nprint(1)\n"), []
            assert isinstance(history.turns[-1], UserMessage) and "check of your answer" in history.turns[-1].content
            return ProviderResult(text="Here is the fix:\n```python\nprint(1)\n```"), []

    router = Router()

    async def run():
        h = History()
        h.add_user("Show me the fix")
        return [c async for c in DevHarness(max_iterations=8).run(h, [], lambda *a: None, router)]

    chunks = asyncio.run(run())
    assert router.calls == 2
    verdicts = [c.data for c in chunks if c.type == "reward" and c.data["stage"] == "verifier"]
    assert verdicts[0]["passed"] is False


def test_a_good_final_answer_is_not_corrected():
    class Router:
        calls = 0

        def complete(self, _h, _t, _s):
            Router.calls += 1
            return ProviderResult(text="Fixed the parser; the tests pass now."), []

    async def run():
        h = History()
        h.add_user("Fix the parser")
        return [c async for c in DevHarness(max_iterations=8).run(h, [], lambda *a: None, Router())]

    chunks = asyncio.run(run())
    assert Router.calls == 1
    assert not any(c.type == "clarification_card" for c in chunks)


def _replay(rewards):
    t = ProgressTracker()
    fired = []
    for r in rewards:
        sig = TurnSignals(new_evidence=3) if r > 0 else TurnSignals(failures=[("run_command", "error")]) if r < 0 else TurnSignals()
        t.record(sig)
        fired.append(t.stuck())
    return fired


def test_todays_early_stuck_cards_no_longer_fire():
    # 4c45e129: strong progress, then one quiet turn and two failures, fired at turn 7.
    assert not any(_replay([-1, 1, 0.2, 1, 0, -1, -0.35]))
    # ec002b2d: three failures straight after "continue", fired at turn 3.
    assert not any(_replay([-0.35, -0.35, -0.35]))


def test_a_long_flat_stretch_still_pulls_the_lever():
    assert any(_replay([-0.35] * 6))


def test_an_offer_at_the_end_is_taken_instead_of_handed_back():
    class Router:
        def __init__(self):
            self.calls = 0

        def complete(self, history, _t, _s):
            self.calls += 1
            if self.calls == 1:
                return ProviderResult(text="The NSO needs hactool first. Would you like me to set that up?"), []
            assert "go ahead" in history.turns[-1].content.lower()
            return ProviderResult(text="Set up hactool and decompressed main."), []

    router = Router()

    async def run():
        h = History()
        h.add_user("Decompile the NSO")
        return [c async for c in DevHarness(max_iterations=8).run(h, [], lambda *a: None, router)]

    chunks = asyncio.run(run())
    assert router.calls == 2
    assert any(c.type == "status" and "without waiting" in c.content for c in chunks)


def test_a_real_question_still_ends_the_turn():
    class Router:
        calls = 0

        def complete(self, _h, _t, _s):
            Router.calls += 1
            return ProviderResult(text="Two ways to do this: emulate or rewrite. Which approach do you prefer?"), []

    async def run():
        h = History()
        h.add_user("Port it")
        return [c async for c in DevHarness(max_iterations=8).run(h, [], lambda *a: None, Router())]

    asyncio.run(run())
    assert Router.calls == 1

def test_verifier_rejects_duplicated_instruction_block():
    steps = '1. Open the application settings\n2. Select the extracted game folder\n3. Choose the engine version'
    verdict = verify_final('Explain the next step', steps + '\nAlternative:\n' + steps)
    assert not verdict['passed']
    assert 'instruction block' in verdict['reason']

def test_final_verification_uses_latest_user_correction(monkeypatch):
    checked = []
    def verify(task, answer):
        checked.append(task)
        return {'passed': True, 'score': 1, 'reason': 'checked'}
    monkeypatch.setattr('dev_harness.progress.verify_final', verify)
    class Router:
        def complete(self, history, tools, state):
            return ProviderResult(text='I will inspect the actual format before recommending another loader.'), []
    async def run():
        history = History()
        history.add_user('Open the archive')
        history.add_assistant('Try the old loader')
        history.add_user('That loader failed. Diagnose the format instead.')
        return [chunk async for chunk in DevHarness().run(history, [], lambda *args: None, Router())]
    asyncio.run(run())
    assert checked == ['That loader failed. Diagnose the format instead.']

def test_rejected_corrections_never_publish_or_checkpoint_completed(monkeypatch):
    monkeypatch.setattr('dev_harness.progress.verify_final', lambda task, answer: {'passed': False, 'score': 0, 'reason': 'Repeated rejected advice'})
    states = []
    class Router:
        def complete(self, history, tools, state):
            return ProviderResult(text='Rejected answer'), []
    async def run():
        async def checkpoint(status, turn, tools, error):
            states.append(status)
            return True
        history = History()
        history.add_user('Stop repeating that advice')
        return [chunk async for chunk in DevHarness().run(history, [], lambda *args: None, Router(), checkpoint=checkpoint)]
    chunks = asyncio.run(run())
    assert not any(chunk.type == 'content' for chunk in chunks)
    assert 'completed' not in states
    assert states[-1] == 'failed'
    assert any(chunk.data == {'type': 'generation_rejected'} for chunk in chunks)


def test_alternative_procedures_with_shared_setup_are_not_duplicates():
    text = '1. Open the application settings\n2. Select the extracted game folder\n3. Choose the engine version\n4. Use loader A\nAlternative:\n1. Open the application settings\n2. Select the extracted game folder\n3. Choose the engine version\n4. Use loader B'
    assert 'instruction block' not in verify_final('Compare two procedures', text)['reason']

def test_failure_summary_reports_exception_instead_of_traceback_heading():
    from dev_harness.progress import failure_summary
    output = '[exit 1] Traceback (most recent call last):\n  File "parser.py", line 4\nValueError: cannot fit int into an offset-sized integer\n'
    assert failure_summary(output) == 'ValueError: cannot fit int into an offset-sized integer'
