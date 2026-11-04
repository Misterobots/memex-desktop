"""Acceptance coverage for bounded Collective project-resource retrieval."""
from __future__ import annotations

import base64

from coordination import project_resources


def test_collects_labeled_text_and_pdf_from_only_the_project_root(monkeypatch):
    calls = []

    def fake_exec(args, workdir="/workspace"):
        calls.append(args)
        if args[0] == "test":
            return 0, ""
        if args[0] == "find":
            return 0, "/workspace/project/BPAF_Heatmap.txt\n/workspace/project/associated.pdf\n"
        if args[0] == "stat":
            return 0, "128"
        if args[0] == "cat":
            return 0, "heatmap source data"
        if args[0] == "base64":
            return 0, base64.b64encode(b"pdf bytes").decode("ascii")
        raise AssertionError(args)

    monkeypatch.setattr(project_resources, "_exec", fake_exec)
    monkeypatch.setattr(project_resources, "_extract_pdf_text", lambda raw: "extracted PDF analysis")
    result = project_resources.collect_project_resources("/workspace/project", "review BPAF heatmap")

    assert "[Project resource: BPAF_Heatmap.txt]" in result["context"]
    assert "heatmap source data" in result["context"]
    assert "[Project resource: associated.pdf]" in result["context"]
    assert "extracted PDF analysis" in result["context"]
    assert all(
        call[0] in {"find", "test"} or call[-1].startswith("/workspace/project/")
        for call in calls
    )
    assert [item["status"] for item in result["manifest"]] == ["included", "included"]


def test_invalid_root_is_rejected_without_sandbox_access(monkeypatch):
    def fail_if_called(*args, **kwargs):
        raise AssertionError("invalid root must not be scanned")

    monkeypatch.setattr(project_resources, "_exec", fail_if_called)
    result = project_resources.collect_project_resources("/workspace/../other", "topic")

    assert result["context"] == ""
    assert "invalid project root" in result["summary"].lower()


def test_empty_root_and_pdf_failure_are_reported(monkeypatch):
    def fake_exec(args, workdir="/workspace"):
        if args[0] == "test":
            return 0, ""
        if args[0] == "find":
            return 0, "/workspace/project/broken.pdf\n"
        if args[0] == "stat":
            return 0, "128"
        if args[0] == "base64":
            return 0, base64.b64encode(b"broken pdf").decode("ascii")
        raise AssertionError(args)

    monkeypatch.setattr(project_resources, "_exec", fake_exec)
    monkeypatch.setattr(project_resources, "_extract_pdf_text", lambda raw: (_ for _ in ()).throw(ValueError("PDF parse error")))
    failed = project_resources.collect_project_resources("/workspace/project", "topic")
    assert failed["context"] == ""
    assert failed["manifest"][0]["status"] == "extraction_failed"
    assert "could not be included" in failed["summary"]

    monkeypatch.setattr(project_resources, "_exec", lambda args, **kwargs: (0, "") if args[0] in {"test", "find"} else (_ for _ in ()).throw(AssertionError(args)))
    empty = project_resources.collect_project_resources("/workspace/project", "topic")
    assert empty["context"] == ""
    assert "included 0 document(s)" in empty["summary"]


def test_topic_filename_is_ranked_first_and_file_limit_is_visible(monkeypatch):
    monkeypatch.setattr(project_resources, "_MAX_FILES", 1)
    calls = []

    def fake_exec(args, workdir="/workspace"):
        calls.append(args)
        if args[0] == "test":
            return 0, ""
        if args[0] == "find":
            return 0, "/workspace/project/unrelated.txt\n/workspace/project/topic_notes.txt\n"
        if args[0] == "stat":
            return 0, "32"
        if args[0] == "cat":
            return 0, "topic matched"
        raise AssertionError(args)

    monkeypatch.setattr(project_resources, "_exec", fake_exec)
    result = project_resources.collect_project_resources("/workspace/project", "topic summary")

    assert "[Project resource: topic_notes.txt]" in result["context"]
    assert not any(call[0] == "cat" and call[-1].endswith("unrelated.txt") for call in calls)
    assert {"status": "omitted_file_limit", "count": 1} in result["manifest"]


def test_unlinked_answer_run_accepts_only_a_flat_document_bundle(monkeypatch):
    def fake_exec(args, workdir="/workspace"):
        if args[0] == "test":
            return 1, ""
        if args[0] == "find" and "-printf" in args:
            return 0, "f\tBPAF_Heatmap.txt\nf\tbackground.pdf\n"
        if args[0] == "find":
            return 0, "/workspace/BPAF_Heatmap.txt\n/workspace/background.pdf\n"
        if args[0] == "stat":
            return 0, "64"
        if args[0] == "cat":
            return 0, "adequacy source"
        if args[0] == "base64":
            return 0, base64.b64encode(b"pdf bytes").decode("ascii")
        raise AssertionError(args)

    monkeypatch.setattr(project_resources, "_exec", fake_exec)
    monkeypatch.setattr(project_resources, "_extract_pdf_text", lambda raw: "supporting PDF")
    result = project_resources.collect_project_resources(
        "/workspace/user_projects/review", "review BPAF heatmap",
        allow_flat_workspace_bundle=True,
    )
    assert "No linked project; using the flat document-only sandbox bundle" in result["summary"]
    assert "[Project resource: BPAF_Heatmap.txt]" in result["context"]
    assert "[Project resource: background.pdf]" in result["context"]


def test_mixed_workspace_is_not_used_as_unlinked_fallback(monkeypatch):
    def fake_exec(args, workdir="/workspace"):
        if args[0] == "test":
            return 1, ""
        if args[0] == "find" and "-printf" in args:
            return 0, "f\tBPAF_Heatmap.txt\nd\tcode\n"
        raise AssertionError(args)

    monkeypatch.setattr(project_resources, "_exec", fake_exec)
    result = project_resources.collect_project_resources(
        "/workspace/user_projects/review", "review BPAF heatmap",
        allow_flat_workspace_bundle=True,
    )
    assert result["context"] == ""
    assert "Project resources unavailable" in result["summary"]


def test_total_source_byte_cap_skips_later_documents(monkeypatch):
    monkeypatch.setattr(project_resources, "_MAX_TOTAL_BYTES", 50)
    calls = []

    def fake_exec(args, workdir="/workspace"):
        calls.append(args)
        if args[0] == "test":
            return 0, ""
        if args[0] == "find":
            return 0, "/workspace/project/a.txt\n/workspace/project/b.txt\n"
        if args[0] == "stat":
            return 0, "40" if args[-1].endswith("a.txt") else "30"
        if args[0] == "cat":
            return 0, "first resource"
        raise AssertionError(args)

    monkeypatch.setattr(project_resources, "_exec", fake_exec)
    result = project_resources.collect_project_resources("/workspace/project", "topic")

    assert [item["status"] for item in result["manifest"]] == ["included", "skipped_total_size"]
    assert not any(call[0] == "cat" and call[-1].endswith("b.txt") for call in calls)
