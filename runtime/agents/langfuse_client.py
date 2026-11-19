"""Optional Langfuse initialization shared by the router and isolated tests."""

import os


def load_langfuse():
    """Return a client, decorator, and availability flag without requiring Langfuse."""
    try:
        from langfuse import Langfuse, observe

        client = Langfuse(
            secret_key=os.getenv("LANGFUSE_SECRET_KEY", "sk-lf-dev"),
            public_key=os.getenv("LANGFUSE_PUBLIC_KEY", "pk-lf-dev"),
            host=os.getenv("LANGFUSE_HOST", "http://localhost:3001"),
        )
        return client, observe, True
    except ImportError:
        return None, (lambda *args, **kwargs: lambda f: f), False
