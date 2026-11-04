import builtins


def test_missing_langfuse_disables_tracing_with_safe_defaults(monkeypatch):
    from langfuse_client import load_langfuse

    real_import = builtins.__import__

    def without_langfuse(name, *args, **kwargs):
        if name == "langfuse":
            raise ImportError("Langfuse intentionally unavailable in this test")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", without_langfuse)
    client, observe, enabled = load_langfuse()

    assert client is None
    assert enabled is False
    assert observe(name="test")(lambda: "kept")() == "kept"
