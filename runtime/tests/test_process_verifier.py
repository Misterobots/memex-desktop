import json
import pytest
from dev_harness.process_verifier import verify_process
from dev_harness.base import ProviderResult

class Provider:
    def __init__(self, verdict): self.verdict = verdict
    def chat_with_tools(self, history, tools):
        assert tools == []
        assert 'quoted data' in history.system
        return ProviderResult(text=json.dumps(self.verdict))

def verdict(decision='progress', ids=None):
    return {'decision': decision, 'reason': 'Observed format is unchanged', 'next_action': 'Check the format specification instead of re-reading the header', 'evidence_ids': ['call1'] if ids is None else ids}

def test_verifier_requires_known_evidence_references():
    evidence = [{'call_id': 'call1', 'output': 'same bytes'}]
    result = verify_process(Provider(verdict()), 'Read the archive', 'Stop repeating', evidence)
    assert result.decision == 'progress'
    with pytest.raises(ValueError):
        verify_process(Provider(verdict(ids=['invented'])), 'task', 'request', evidence)
    with pytest.raises(ValueError):
        verify_process(Provider(verdict(ids=[])), 'task', 'request', evidence)

def test_verifier_does_not_accept_without_final_answer():
    with pytest.raises(ValueError):
        verify_process(Provider(verdict('accept')), 'task', 'request', [{'call_id': 'call1'}])


def test_final_answer_progress_is_read_as_accept_with_evidence_and_correct_without():
    evidence = [{'call_id': 'call1', 'output': 'same bytes'}]
    accepted = verify_process(Provider(verdict('progress')), 'task', 'request', evidence, 'Claimed done')
    assert accepted.decision == 'accept' and accepted.evidence_ids == ['call1']
    corrected = verify_process(Provider(verdict('progress', ids=['invented'])), 'task', 'request', evidence, 'Claimed done')
    assert corrected.decision == 'correct' and corrected.next_action and corrected.evidence_ids == []
    blank = verdict('progress', ids=[]); blank['next_action'] = ''
    assert verify_process(Provider(blank), 'task', 'request', evidence, 'Claimed done').next_action


def test_final_answer_prompt_asks_for_accept_or_correct_only():
    seen = {}
    class Capture(Provider):
        def chat_with_tools(self, history, tools):
            seen['system'] = history.system
            return super().chat_with_tools(history, tools)
    verify_process(Capture(verdict('accept')), 'task', 'request', [{'call_id': 'call1'}], 'Done')
    assert 'accept or correct only' in seen['system']

def test_final_review_accepts_only_a_supported_candidate():
    result = verify_process(Provider(verdict('accept')), 'task', 'request', [{'call_id': 'call1'}], 'Observed supported result')
    assert result.decision == 'accept'

def test_process_correction_changes_solver_next_turn_and_reviews_final():
    import asyncio
    from dev_harness.history import History, ToolCall
    from dev_harness.loop import DevHarness
    from dev_harness.process_verifier import ProcessVerdict
    class Router:
        def __init__(self): self.calls = 0; self.reviews = []; self.correction = None
        def complete(self, history, tools, state):
            self.calls += 1
            for turn in history.turns:
                if 'Suggested next step' in str(getattr(turn, 'content', '')):
                    self.correction = turn.content
            if self.correction:
                return ProviderResult(text='The investigation is incomplete; the header interpretation needs specification evidence.'), []
            # The same read with the same output every turn: no new evidence, so the
            # reward stays flat and the stuck lever trips.
            return ProviderResult(tool_calls=[ToolCall(str(self.calls), 'read_file', {'path': 'header.bin'})]), []
        def review_progress(self, objective, request, evidence, answer=''):
            self.reviews.append(bool(answer))
            return ProcessVerdict('accept' if answer else 'correct', 'Use relevant format evidence', 'Check the format specification', [evidence[-1]['call_id']])
    router = Router()
    async def run():
        history = History(); history.add_user('Investigate the archive format')
        async def execute(call_id, name, args): return 'same header bytes'
        return [chunk async for chunk in DevHarness(max_iterations=20).run(history, [], execute, router)]
    chunks = asyncio.run(run())
    # A flat run trips the stuck lever, which is what asks for the mid-run review.
    assert router.reviews[0] is False
    assert any(chunk.data and chunk.data.get('decision') == 'correct' for chunk in chunks)
    # The correction reaches the solver labelled as automated, never as the user.
    assert router.correction.startswith('[Automated progress review')
    assert 'Check the format specification' in router.correction


def test_progress_review_waits_for_the_stuck_lever():
    """A run that keeps finding new evidence is not interrupted by periodic reviews."""
    import asyncio
    from dev_harness.history import History, ToolCall
    from dev_harness.loop import DevHarness
    class Router:
        def __init__(self): self.calls = 0; self.reviews = []
        def complete(self, history, tools, state):
            self.calls += 1
            if self.calls > 8:
                return ProviderResult(text='Done: findings recorded.'), []
            return ProviderResult(tool_calls=[ToolCall(str(self.calls), 'read_file', {'path': f'part{self.calls}.bin'})]), []
        def review_progress(self, objective, request, evidence, answer=''):
            self.reviews.append(bool(answer))
            return ProcessVerdict('accept', 'Supported', 'none', [evidence[-1]['call_id']])
    from dev_harness.process_verifier import ProcessVerdict
    router = Router()
    async def run():
        history = History(); history.add_user('Read each part')
        async def execute(call_id, name, args): return f'distinct content {call_id}'
        return [chunk async for chunk in DevHarness(max_iterations=20).run(history, [], execute, router)]
    asyncio.run(run())
    assert router.reviews == [True]  # only the final-answer check, no mid-run orders


def test_unavailable_process_verifier_does_not_certify_completion():
    import asyncio
    from dev_harness.history import History
    from dev_harness.loop import DevHarness
    class Router:
        def complete(self, *args): return ProviderResult(text='Finished.'), []
        def review_progress(self, *args): raise ValueError('invalid judgment')
    async def run():
        history = History(); history.add_user('Inspect the format')
        return [chunk async for chunk in DevHarness().run(history, [], lambda *args: None, Router())]
    chunks = asyncio.run(run())
    # The work is kept but never certified: delivered with an explicit unverified marker.
    answer = ''.join(chunk.content for chunk in chunks if chunk.type == 'content')
    assert answer.startswith('[Unverified')
    assert 'Finished.' in answer
    assert not any(chunk.type == 'error' for chunk in chunks)
    assert not any(chunk.data and chunk.data.get('decision') == 'accept' for chunk in chunks)
    assert any(chunk.data and chunk.data.get('decision') == 'unverified' for chunk in chunks)


def test_unavailable_progress_review_does_not_end_the_run():
    """A judge that cannot answer mid-run is skipped; the agent keeps its work."""
    import asyncio
    from dev_harness.history import History, ToolCall
    from dev_harness.loop import DevHarness
    class Router:
        def __init__(self): self.calls = 0
        def complete(self, history, tools, state):
            self.calls += 1
            if self.calls > 12:
                return ProviderResult(text='Findings: the header is stable.'), []
            return ProviderResult(tool_calls=[ToolCall(str(self.calls), 'read_file', {'path': 'header.bin'})]), []
        def review_progress(self, *args): raise ValueError('reply was not JSON')
    async def run():
        history = History(); history.add_user('Inspect the header')
        async def execute(*args): return 'same header bytes'
        return [chunk async for chunk in DevHarness(max_iterations=30).run(history, [], execute, Router())]
    chunks = asyncio.run(run())
    assert not any(chunk.type == 'error' and 'unavailable' in (chunk.content or '') for chunk in chunks)
    assert 'Findings' in ''.join(chunk.content for chunk in chunks if chunk.type == 'content')


def test_verifier_keeps_real_citations_and_parses_wrapped_json():
    evidence = [{'call_id': 'call1', 'output': 'bytes'}]
    class Wrapped:
        def chat_with_tools(self, history, tools):
            body = json.dumps({'decision': 'Progress', 'reason': 'New fact', 'next_action': 'Continue',
                               'evidence_ids': ['call1', 'invented']})
            return ProviderResult(text='Here is my judgment: ' + body + ' Thanks.')
    result = verify_process(Wrapped(), 'task', 'request', evidence)
    assert result.decision == 'progress'
    assert result.evidence_ids == ['call1']

def test_coordinator_contract_requires_real_successful_task_calls():
    import asyncio
    from dev_harness.history import History, ToolCall
    from dev_harness.loop import DevHarness
    class Router:
        def __init__(self): self.calls = 0
        def complete(self, history, tools, state):
            self.calls += 1
            if self.calls in (2, 3):
                return ProviderResult(tool_calls=[ToolCall(str(self.calls), 'Task', {'description': 'Audit', 'prompt': 'Read-only audit', 'persona': 'verifier', 'framework': 'falsification'})]), []
            return ProviderResult(text='Coordinator report'), []
    router = Router(); delegated = []
    async def run():
        history = History(); history.add_user('Use Pioneers for this coordinator task')
        async def execute(call_id, name, args):
            delegated.append(call_id)
            return 'Worker completed the bounded audit with evidence.'
        return [chunk async for chunk in DevHarness(max_iterations=5).run(history, [], execute, router, required_pioneers=2)]
    chunks = asyncio.run(run())
    assert delegated == ['2', '3']
    assert router.calls == 4
    assert any(chunk.type == 'content' and chunk.content == 'Coordinator report' for chunk in chunks)


def test_failed_pioneer_does_not_satisfy_delegation_contract():
    import asyncio
    from dev_harness.history import History, ToolCall
    from dev_harness.loop import DevHarness
    class Router:
        def complete(self, history, tools, state):
            if state.turn == 1: return ProviderResult(tool_calls=[ToolCall('one', 'Task', {})]), []
            return ProviderResult(text='Claimed complete'), []
    async def run():
        history = History(); history.add_user('Use Pioneers')
        async def execute(*args): return 'Subagent (Verifier) failed: unavailable'
        return [chunk async for chunk in DevHarness(max_iterations=3).run(history, [], execute, Router(), required_pioneers=1)]
    chunks = asyncio.run(run())
    assert any(chunk.type == 'error' and '0/1' in chunk.content for chunk in chunks)
    assert not any(chunk.type == 'content' for chunk in chunks)

def test_incomplete_investigation_is_correctable_not_external_blocker():
    value = verdict('blocked')
    value['reason'] = 'Excerpt was truncated and the implementation has not been checked'
    result = verify_process(Provider(value), 'Fix the implementation', 'Continue', [{'call_id': 'call1', 'truncated': True}])
    assert result.decision == 'correct'
    assert result.next_action


def test_explicit_external_blocker_is_distinct():
    value = verdict('blocked')
    value.update(requires_user=True, blocker_kind='permission', reason='Required target access was denied')
    result = verify_process(Provider(value), 'task', 'request', [{'call_id': 'call1'}])
    assert result.decision == 'blocked'

def test_model_cannot_recertify_same_binary_observations_with_new_call_ids():
    from dev_harness.process_verifier import evidence_facts
    old = [{'call_id':'old','output':'First bytes: 0100000030010000dd821c7e3b9d0d33'}]
    current = [{'call_id':'call1','output':'Header dump: 0100000030010000dd821c7e3b9d0d33'}]
    previous = [{'decision':'progress','reason':'Observed bytes','next_action':'Inspect format','facts': evidence_facts(old,['old'])}]
    result = verify_process(Provider(verdict()), 'task', 'request', current, previous_reviews=previous)
    assert result.decision == 'correct'
    assert 'already reviewed' in result.reason
