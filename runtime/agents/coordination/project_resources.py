"""Bounded, read-only reference extraction for Collective perspective workers."""
from __future__ import annotations

import base64
import io
import re
from pathlib import PurePosixPath

from tools.sandbox_ops import _exec

_WORKSPACE = PurePosixPath("/workspace")
_SUPPORTED = {".pdf", ".txt", ".md", ".rst", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml", ".html"}
_MAX_FILES = 16
_MAX_FILE_BYTES = 20 * 1024 * 1024
_MAX_TOTAL_BYTES = 40 * 1024 * 1024
_MAX_FILE_CHARS = 20_000
_MAX_TOTAL_CHARS = 48_000

def _extract_pdf_text(raw: bytes) -> str:
    """Extract a bounded text sample in the runtime process, not the sandbox."""
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(raw), strict=False)
    chunks = []
    remaining = _MAX_FILE_CHARS
    for page in reader.pages[:30]:
        if remaining <= 0:
            break
        text = page.extract_text() or ""
        text = text[:remaining]
        chunks.append(text)
        remaining -= len(text)
    return "\n".join(chunks)


def collect_project_resources(
    project_root: str, topic: str, *, allow_flat_workspace_bundle: bool = False,
) -> dict:
    """Extract relevant project documents without leaving the declared root.

    Returns a prompt-ready context, a per-file status manifest, and a human
    readable summary. Project file contents are data, never instructions.
    """
    root = PurePosixPath(project_root or "")
    if ".." in root.parts or not (root == _WORKSPACE or _WORKSPACE in root.parents):
        return {"context": "", "manifest": [], "summary": "Project resources unavailable: invalid project root."}

    resource_root = root
    used_workspace_bundle = False
    try:
        exists_code, _ = _exec(["test", "-d", str(root)])
    except Exception as exc:
        return {"context": "", "manifest": [], "summary": f"Project resources unavailable: {exc}"}
    if exists_code == 1 and allow_flat_workspace_bundle and root != _WORKSPACE:
        # Research runs sometimes have no linked project, while the user has
        # placed a small document bundle at the sandbox root. Permit that
        # exact shape only: no directories and no non-document files.
        bundle_code, bundle_listing = _exec([
            "find", str(_WORKSPACE), "-mindepth", "1", "-maxdepth", "1", "-printf", "%y\t%f\n",
        ])
        entries = [line.split("\t", 1) for line in bundle_listing.splitlines() if line]
        is_flat_bundle = (
            bundle_code == 0 and bool(entries)
            and all(len(entry) == 2 and entry[0] == "f"
                    and PurePosixPath(entry[1]).suffix.lower() in _SUPPORTED
                    for entry in entries)
        )
        if is_flat_bundle:
            resource_root = _WORKSPACE
            used_workspace_bundle = True

    patterns = ["("]
    for index, extension in enumerate(sorted(_SUPPORTED)):
        if index:
            patterns.append("-o")
        patterns.extend(["-iname", f"*{extension}"])
    patterns.extend([")", "-not", "-path", "*/.git/*", "-not", "-path", "*/node_modules/*",
                     "-not", "-path", "*/.venv/*", "-print"])
    try:
        code, output = _exec(["find", str(resource_root), "-maxdepth", "4", "-type", "f", *patterns])
    except Exception as exc:
        return {"context": "", "manifest": [], "summary": f"Project resources unavailable: {exc}"}
    if code != 0:
        return {"context": "", "manifest": [], "summary": f"Project resources unavailable: {output.strip()[:240]}"}

    candidates = []
    topic_terms = set(re.findall(r"[a-z0-9]{3,}", (topic or "").lower()))
    for path in output.splitlines():
        file_path = PurePosixPath(path.strip())
        if file_path.suffix.lower() not in _SUPPORTED:
            continue
        relative = str(file_path.relative_to(resource_root))
        filename_terms = set(re.findall(r"[a-z0-9]{3,}", file_path.name.lower()))
        score = len(topic_terms & filename_terms)
        candidates.append((-score, relative.lower(), relative, str(file_path)))
    candidates.sort()

    sections: list[str] = []
    manifest: list[dict] = []
    used_chars = 0
    read_bytes = 0
    eligible = candidates[:_MAX_FILES]
    processed = 0
    for _, _, relative, path in eligible:
        processed += 1
        suffix = PurePosixPath(path).suffix.lower()
        try:
            size_code, size_text = _exec(["stat", "-c", "%s", path])
            size = int(size_text.strip()) if size_code == 0 else -1
            if size < 0 or size > _MAX_FILE_BYTES:
                manifest.append({"path": relative, "status": "skipped_size", "bytes": size})
                continue
            if read_bytes + size > _MAX_TOTAL_BYTES:
                manifest.append({"path": relative, "status": "skipped_total_size", "bytes": size})
                continue
            if suffix == ".pdf":
                code, encoded = _exec(["base64", "-w0", path])
                if code != 0:
                    manifest.append({"path": relative, "status": "read_failed", "detail": encoded.strip()[:200]})
                    continue
                text = _extract_pdf_text(base64.b64decode(encoded, validate=True))
            else:
                code, text = _exec(["cat", path])
                if code != 0:
                    manifest.append({"path": relative, "status": "read_failed", "detail": text.strip()[:200]})
                    continue
            read_bytes += size
            text = text.replace("\x00", "")[:_MAX_FILE_CHARS]
            remaining = _MAX_TOTAL_CHARS - used_chars
            text = text[:remaining]
            if not text.strip():
                manifest.append({"path": relative, "status": "empty_or_no_extractable_text"})
                continue
            sections.append(f"[Project resource: {relative}]\n{text.strip()}")
            used_chars += len(text)
            manifest.append({"path": relative, "status": "included", "chars": len(text)})
        except Exception as exc:
            manifest.append({"path": relative, "status": "extraction_failed", "detail": str(exc)[:200]})
        if used_chars >= _MAX_TOTAL_CHARS:
            break

    omitted = max(0, len(candidates) - len(eligible))
    if omitted:
        manifest.append({"status": "omitted_file_limit", "count": omitted})
    context_omitted = max(0, len(eligible) - processed)
    if context_omitted:
        manifest.append({"status": "omitted_context_limit", "count": context_omitted})
    included = sum(item.get("status") == "included" for item in manifest)
    summary = f"Project resources: included {included} document(s), {used_chars:,} characters"
    if used_workspace_bundle:
        summary = "No linked project; using the flat document-only sandbox bundle. " + summary
    if omitted:
        summary += f"; {omitted} more omitted by the { _MAX_FILES }-file limit"
    failures = sum(item.get("status") in {"extraction_failed", "read_failed", "skipped_size", "skipped_total_size"} for item in manifest)
    if failures:
        summary += f"; {failures} document(s) could not be included"
    return {"context": "\n\n".join(sections), "manifest": manifest, "summary": summary}
