from agents.user_permissions import FEATURES, UserPermissionStore


def test_missing_policy_preserves_existing_access(tmp_path):
    store = UserPermissionStore(str(tmp_path / "permissions.json"))

    policy = store.get("alice")

    assert policy["configured"] is False
    assert policy["allowed_models"] is None
    assert all(policy["features"].values())
    assert store.model_allowed("alice", "qwen3:14b")


def test_explicit_policy_enforces_models_and_features(tmp_path):
    store = UserPermissionStore(str(tmp_path / "permissions.json"))
    features = {key: True for key in FEATURES}
    features["code"] = False

    saved = store.set("alice", ["qwen3:8b", "qwen3:8b"], features)

    assert saved["configured"] is True
    assert saved["allowed_models"] == ["qwen3:8b"]
    assert store.model_allowed("alice", "qwen3:8b")
    assert not store.model_allowed("alice", "qwen3:14b")
    assert not store.feature_allowed("alice", "code")
    assert store.feature_allowed("alice", "chat")


def test_reset_restores_inherited_access(tmp_path):
    store = UserPermissionStore(str(tmp_path / "permissions.json"))
    store.set("alice", [], {key: False for key in FEATURES})

    assert store.delete("alice") is True
    assert store.get("alice")["configured"] is False
    assert store.feature_allowed("alice", "chat")


def test_cli_bridge_is_off_once_permissions_are_configured(tmp_path):
    from agents.user_permissions import bridge_feature
    store = UserPermissionStore(str(tmp_path / "permissions.json"))
    assert store.feature_allowed("alice", "cli_bridge"), "unconfigured users keep today's access"
    store.set("alice", None, {"chat": True})
    assert not store.feature_allowed("alice", "cli_bridge")
    assert not store.feature_allowed("alice", "mobile_bridge")
    store.set("alice", None, {"chat": True, "cli_bridge": True})
    assert store.feature_allowed("alice", "cli_bridge")
    assert bridge_feature("cli") == "cli_bridge" and bridge_feature(" CLI ") == "cli_bridge"
    assert bridge_feature("") is None and bridge_feature("mobile") is None
