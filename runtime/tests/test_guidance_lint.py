"""K3: guidance lint. Fails when a role contract, the return-block spec, or an expert charter is incomplete."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import specs.runtime as rt
from modules.registry import ModuleRegistry
from specs import SpecRegistry
from specs.lint import contract_issues, lint

REPO = Path(__file__).resolve().parents[2]


def test_shipped_guidance_is_complete(tmp_path):
    reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=tmp_path / "u", context=rt._context())
    assert lint(reg) == []


def test_the_lint_catches_gaps(tmp_path):
    bad = SimpleNamespace(owns="the code", done_means=" ", returns="", never=())
    assert contract_issues("x", bad) == ["x: contract.done_means is empty", "x: contract.returns is empty",
                                         "x: contract.never is empty or has a blank entry"]
    user = tmp_path / "u"
    (user / "agents").mkdir(parents=True)
    (user / "agents" / "tax.yaml").write_text(
        "spec: agent/1\nid: tax\nversion: 1.0.0\nname: Tax\nkind: expert\nrole: tax\n"
        "expert: {domain: tax, charter: '  '}\ntools: {allow: [read_file]}\n", encoding="utf-8")
    (user / "agents" / "half.yaml").write_text(
        "spec: agent/1\nid: half\nversion: 1.0.0\nname: Half\nkind: worker\nrole: coder\n"
        "guidance: {contract: {owns: things, done_means: '', returns: x, never: [y]}}\n", encoding="utf-8")
    reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=user, context=rt._context())
    issues = lint(reg)
    assert "user:tax: an expert needs a charter" in issues
    assert "user:half: contract.done_means is empty" in issues
