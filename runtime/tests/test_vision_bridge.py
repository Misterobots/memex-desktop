import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'agents'))
from providers import vision_bridge as bridge

def test_direct_route_does_not_load_assistant(monkeypatch):
    monkeypatch.setattr(bridge, 'capabilities', lambda model: True)
    assert bridge.resolve('visual-model')['mode'] == 'direct'

def test_unavailable_route_is_explicit(monkeypatch):
    monkeypatch.setattr(bridge, 'capabilities', lambda model: False)
    assert bridge.resolve('text-model', 'missing')['mode'] == 'unavailable'

def test_assigned_local_bridge_preserves_main_model(monkeypatch):
    import providers.model_client as client
    monkeypatch.setattr(client, 'provider_of', lambda model: None)
    monkeypatch.setattr(bridge, 'capabilities', lambda model: model == 'local-vision')
    route = bridge.resolve('text-model', 'local-vision')
    assert route['mode'] == 'bridge'
    assert route['model'] == 'text-model'
    assert route['assistant'] == 'local-vision'
