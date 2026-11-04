"""Regression coverage for real coordinator request construction, without inference."""
import ast
import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

AGENTS = Path(__file__).resolve().parents[1] / 'agents'


@pytest.fixture
def config(monkeypatch):
    monkeypatch.delenv('COORDINATOR_MODEL', raising=False)
    monkeypatch.delenv('SWARM_ARCHITECT_MODEL', raising=False)
    spec = importlib.util.spec_from_file_location('_gemma_test_config', AGENTS / 'config.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_function(relative, name, namespace):
    """Execute the production function with controlled IO dependencies.

    Other test modules replace config/ollama globally at collection time, so
    importing this module normally would test those mocks instead of its payload.
    """
    path = AGENTS / relative
    tree = ast.parse(path.read_text(encoding='utf-8'), filename=str(path))
    function = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == name)
    exec(compile(ast.Module(body=[function], type_ignores=[]), str(path), 'exec'), namespace)
    return namespace[name]


@pytest.mark.parametrize('model,expected_context', [('gemma4:26b', 16384), ('qwen3:14b', 16384), ('unknown', 8192)])
@pytest.mark.parametrize('kind', ['perspectives', 'framework'])
def test_coordinator_structured_requests_use_the_selected_model_context(config, model, expected_context, kind):
    chat = Mock(return_value={'message': {'content': '{"is_multifaceted":true,"perspectives":[],"summary":"ok"}'}})
    client = Mock(return_value=SimpleNamespace(chat=chat))
    host_selector = Mock(side_effect=AssertionError('An explicit lane must not be reselected'))
    namespace = dict(json=json, COORDINATOR_MODEL=config.COORDINATOR_MODEL,
                     get_ollama_options=config.get_ollama_options, Client=client,
                     get_swarm_worker_host=host_selector, PERSPECTIVE_TAXONOMY=['technical', 'ethical', 'economic'],
                     logger=Mock())
    if kind == 'perspectives':
        function = load_function('coordination/decomposer.py', '_decompose_task_perspectives', namespace)
        result = function('Compare the benefits and costs', model_name=model, host_url='http://127.0.0.1:11434/')
        assert result['is_multifaceted'] is True
    else:
        function = load_function('coordination/frameworks.py', 'structured_llm_call', namespace)
        assert function('Review the result', {'type': 'object'}, model_name=model,
                        host_url='http://127.0.0.1:11434/') is not None
    assert client.call_args.kwargs['host'] == 'http://127.0.0.1:11434'
    payload = chat.call_args.kwargs
    assert payload['model'] == model
    assert payload['options']['num_ctx'] == expected_context
    assert payload['think'] is False
    host_selector.assert_not_called()


def test_gemma_default_and_planning_role_share_the_measured_context(config):
    assert config.COORDINATOR_MODEL == 'gemma4:26b'
    assert config.SWARM_ARCHITECT_MODEL == config.COORDINATOR_MODEL
    assert config.get_ollama_options(config.COORDINATOR_MODEL)['num_ctx'] == 16384


@pytest.mark.parametrize('secondary,host,allowed', [
    ('http://primary:11434', 'http://primary:11434', True),
    ('http://secondary:11434', 'http://primary:11434', True),
    ('http://secondary:11434', 'http://secondary:11434', False),
])
def test_primary_large_models_remain_eligible_without_a_separate_secondary(secondary, host, allowed):
    namespace = dict(OLLAMA_HOST='http://primary:11434', SECONDARY_OLLAMA_HOST=secondary,
                     _model_can_run_on_turing=lambda model: False)
    eligible = load_function('utils/gpu_queue.py', '_host_can_run_model', namespace)
    assert eligible(host, 'gemma4:26b') is allowed


@pytest.mark.parametrize('schema', [None, {'type': 'object'}])
def test_streaming_synthesis_reserves_structured_budget_for_json(schema):
    chat = Mock(return_value=iter([{'message': {'content': '{"ok":true}'}}]))
    namespace = dict(os=os)
    stream = load_function('coordination/synthesizer.py', '_stream_chat', namespace)
    result = stream(SimpleNamespace(chat=chat), model='gemma4:26b',
                    messages=[{'role':'user','content':'Summarize'}],
                    options={'num_ctx':16384,'num_predict':8192}, format=schema)
    assert result == '{"ok":true}'
    payload = chat.call_args.kwargs
    assert payload['stream'] is True
    if schema is not None:
        assert payload['think'] is False
        assert payload['format'] == schema
    else:
        assert 'think' not in payload
