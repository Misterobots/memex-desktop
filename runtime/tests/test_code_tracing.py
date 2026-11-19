from dev_harness.tracing import CodeTrace
from dev_harness.history import StreamChunk

class Span:
    def __init__(self): self.events=[]; self.ended=False
    def start_observation(self, **kwargs):
        child=Span(); self.events.append((kwargs, child)); return child
    def update(self, **kwargs): self.events.append(kwargs)
    def score(self, **kwargs): self.events.append(kwargs)
    def end(self): self.ended=True

class Client:
    def __init__(self): self.root=Span(); self.arguments=None
    def start_observation(self, **kwargs): self.arguments=kwargs; return self.root

def test_code_trace_exports_metadata_and_ends_tools_without_content():
    client=Client(); trace=CodeTrace('dev-example', client)
    trace.record(StreamChunk(type='tool_start',tool_name='run_command',tool_call_id='one',tool_input={'command':'PRIVATE COMMAND'}))
    trace.record(StreamChunk(type='tool_result',tool_call_id='one',content='PRIVATE RESULT'))
    trace.record(StreamChunk(type='model_metadata',data={'actual_model':'test','reasoning_text':'PRIVATE REASONING','done_reason':'stop'}))
    trace.record(StreamChunk(type='status',data={'type':'reward','stage':'turn','reward':0.5,'turn':1}))
    trace.finish('complete')
    assert client.root.ended
    assert 'PRIVATE' not in str(client.root.events)
    assert client.arguments['metadata']['content_capture'] is False
    assert len(client.arguments['trace_context']['trace_id']) == 32
    assert client.root.events[0][1].ended

def test_export_failure_does_not_break_execution():
    class Broken:
        def start_observation(self, **kwargs): raise RuntimeError('unavailable')
    trace=CodeTrace('run',Broken())
    trace.record(StreamChunk(type='error',content='tool failure'))
    trace.finish('error')

def test_default_exporter_does_not_import_sdk_even_with_credentials(monkeypatch):
    import builtins
    from dev_harness.tracing import NullTrace
    monkeypatch.delenv('MEMEX_TRACE_EXPORTER', raising=False)
    monkeypatch.setenv('LANGFUSE_SECRET_KEY', 'test-placeholder-not-a-real-key')
    original = builtins.__import__
    def guarded(name, *args, **kwargs):
        if name == 'langfuse' or name.endswith('langfuse_exporter'):
            raise AssertionError('Disabled exporter imported an integration')
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', guarded)
    trace = CodeTrace('disabled-run')
    assert isinstance(trace, NullTrace)
    assert not trace.enabled
    trace.record(StreamChunk(type='content',content='private'))
    trace.finish('complete')


def test_unknown_exporter_falls_back_to_local_only(monkeypatch):
    monkeypatch.setenv('MEMEX_TRACE_EXPORTER','unknown')
    assert not CodeTrace('run').enabled
