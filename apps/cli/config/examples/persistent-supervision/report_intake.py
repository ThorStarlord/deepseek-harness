#!/usr/bin/env python3
"""Read owner-approved development reports and draft native Activity handoffs.

This example adapter is read-only. It verifies a report against a SHA-256 pin
in an explicitly supplied program catalog, returns the exact report bytes,
validates a source-linked developmental brief, and can print a draft
``/activity handoff add`` command. It does not call DSH, write Activity state,
read arbitrary paths, or grant authority.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NoReturn

sys.dont_write_bytecode = True

DEFAULT_MAX_BYTES = 262_144
ABSOLUTE_MAX_BYTES = 1_048_576
MAX_HANDOFF_BYTES = 16_384
MAX_BRIEF_BYTES = 65_536
AMOUNT_LIMITS = {
    "source": 120,
    "summary": 4000,
    "sourceReference": 2048,
    "artifactLabel": 160,
    "artifactLocation": 2048,
    "artifactRevision": 256,
}
IDENTIFIER_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
SOURCE_REFERENCE_RE = re.compile(
    r"program:([a-z0-9][a-z0-9-]{0,63})/report:([a-z0-9][a-z0-9-]{0,63})@rev:([^\s]+) sha256:([0-9a-f]{64})"
)


class IntakeError(Exception):
    """A bounded report-intake failure with a process exit status."""

    def __init__(self, message: str, code: int = 1, *, detail: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.detail = detail or {}


@dataclass(frozen=True)
class Report:
    program_id: str
    report_id: str
    title: str
    root: Path
    path: Path
    relative_path: str
    revision: str
    sha256: str
    bytes: int
    summary: str
    source: str
    max_bytes: int

    @property
    def selector(self) -> str:
        return f"{self.program_id}/{self.report_id}"


@dataclass(frozen=True)
class Catalog:
    path: Path
    reports: dict[str, Report]


def _fail(message: str, code: int = 1, **detail: Any) -> NoReturn:
    raise IntakeError(message, code, detail=detail)


def _json_print(value: Any, *, stream: Any = sys.stdout) -> None:
    print(json.dumps(value, ensure_ascii=False, separators=(",", ":")), file=stream)


def _safe_line(value: Any, limit: int, field: str, *, required: bool = True) -> str:
    if not isinstance(value, str):
        _fail(f"{field} must be a string")
    cleaned = []
    for character in value:
        category = unicodedata.category(character)
        if category in {"Cc", "Cf", "Cs", "Zl", "Zp"} or character.isspace():
            cleaned.append(" ")
        else:
            cleaned.append(character)
    result = re.sub(r" +", " ", "".join(cleaned)).strip()
    result = result[:limit].rstrip()
    if required and not result:
        _fail(f"{field} must not be empty")
    return result


def _identifier(value: Any, field: str) -> str:
    if not isinstance(value, str) or not IDENTIFIER_RE.fullmatch(value):
        _fail(f"{field} must match {IDENTIFIER_RE.pattern}")
    return value


def _load_json(path: Path) -> Any:
    try:
        with path.open("r", encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        _fail(f"File not found: {path}")
    except (OSError, UnicodeError) as error:
        _fail(f"Could not read {path}: {error}")
    except json.JSONDecodeError as error:
        _fail(f"Invalid JSON in {path}: {error}")


def _resolve_inside(root: Path, relative: Any, field: str) -> Path:
    if not isinstance(relative, str) or not relative.strip() or Path(relative).is_absolute():
        _fail(f"{field} must be a non-empty relative path")
    candidate = (root / relative).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        _fail(f"{field} escapes the approved program root")
    return candidate


def load_catalog(catalog_path: Path) -> Catalog:
    """Validate an explicitly supplied program catalog and resolve its reports."""
    raw = _load_json(catalog_path)
    if not isinstance(raw, dict) or raw.get("schemaVersion") != 1:
        _fail("catalog schemaVersion must be 1")
    programs = raw.get("programs")
    if not isinstance(programs, list) or not programs:
        _fail("catalog must contain a non-empty programs array")
    catalog_root = catalog_path.resolve().parent
    reports: dict[str, Report] = {}
    program_ids: set[str] = set()
    for program in programs:
        if not isinstance(program, dict):
            _fail("each program must be an object")
        program_id = _identifier(program.get("id"), "program id")
        if program_id in program_ids:
            _fail(f"duplicate program id: {program_id}")
        program_ids.add(program_id)
        label = program.get("label")
        if not isinstance(label, str) or not label.strip():
            _fail(f"program {program_id} needs a label")
        root_raw = program.get("root")
        if not isinstance(root_raw, str) or not root_raw.strip():
            _fail(f"program {program_id} needs a root")
        root = Path(root_raw)
        if not root.is_absolute():
            root = catalog_root / root
        root = root.resolve()
        if not root.is_dir():
            _fail(f"program {program_id} root is not a directory: {root}")
        max_bytes = program.get("maxBytes", DEFAULT_MAX_BYTES)
        if not isinstance(max_bytes, int) or isinstance(max_bytes, bool) or not 1 <= max_bytes <= ABSOLUTE_MAX_BYTES:
            _fail(f"program {program_id} maxBytes must be 1..{ABSOLUTE_MAX_BYTES}")
        source = _safe_line(
            program.get("source", f"owner-approved {program_id} reports"),
            AMOUNT_LIMITS["source"],
            f"program {program_id} source",
        )
        program_reports = program.get("reports")
        if not isinstance(program_reports, list) or not program_reports:
            _fail(f"program {program_id} needs a non-empty reports array")
        for report in program_reports:
            if not isinstance(report, dict):
                _fail(f"program {program_id} report must be an object")
            report_id = _identifier(report.get("id"), "report id")
            selector = f"{program_id}/{report_id}"
            if selector in reports:
                _fail(f"duplicate report id: {selector}")
            title = _safe_line(report.get("title"), AMOUNT_LIMITS["artifactLabel"], f"{selector} title")
            relative_path = report.get("path")
            resolved = _resolve_inside(root, relative_path, f"{selector} path")
            if not resolved.is_file():
                _fail(f"report file not found: {selector} at {resolved}")
            sha256 = report.get("sha256")
            if not isinstance(sha256, str) or not SHA256_RE.fullmatch(sha256):
                _fail(f"{selector} sha256 must be 64 lowercase hex characters")
            size = report.get("bytes")
            if not isinstance(size, int) or isinstance(size, bool) or size < 0:
                _fail(f"{selector} bytes must be a non-negative integer")
            if size > max_bytes:
                _fail(f"{selector} pinned bytes exceed the approved maxBytes")
            revision = _safe_line(report.get("revision"), AMOUNT_LIMITS["artifactRevision"], f"{selector} revision")
            summary_raw = report.get("summary", title)
            summary = _safe_line(summary_raw, AMOUNT_LIMITS["summary"], f"{selector} summary")
            reports[selector] = Report(
                program_id=program_id,
                report_id=report_id,
                title=title,
                root=root,
                path=resolved,
                relative_path=str(relative_path),
                revision=revision,
                sha256=sha256,
                bytes=size,
                summary=summary,
                source=source,
                max_bytes=max_bytes,
            )
    return Catalog(path=catalog_path.resolve(), reports=reports)


def read_report(report: Report) -> bytes:
    """Read one approved report within its byte bound and verify its pin."""
    root = report.root.resolve()
    current = (root / report.relative_path).resolve()
    try:
        current.relative_to(root)
    except ValueError:
        _fail(f"Report {report.selector} path escapes the approved program root")
    if current != report.path:
        _fail(f"Report {report.selector} path no longer matches the approved location")
    try:
        with current.open("rb") as handle:
            data = handle.read(report.max_bytes + 1)
    except OSError as error:
        _fail(f"Could not read report {report.selector}: {error}")
    if len(data) > report.max_bytes:
        _fail(
            f"Report {report.selector} exceeds the approved {report.max_bytes}-byte limit",
            code=2,
            selector=report.selector,
            currentBytes=len(data),
            limit=report.max_bytes,
        )
    digest = hashlib.sha256(data).hexdigest()
    if len(data) != report.bytes or digest != report.sha256:
        _fail(
            f"Report {report.selector} changed since approval; update its catalog pin before drafting.",
            code=2,
            selector=report.selector,
            expected={"bytes": report.bytes, "sha256": report.sha256},
            current={"bytes": len(data), "sha256": digest},
        )
    return data


def handoff_details(report: Report, summary_override: str | None = None) -> dict[str, Any]:
    """Build only the fields accepted by native ``/activity handoff add``."""
    summary = _safe_line(summary_override if summary_override is not None else report.summary, AMOUNT_LIMITS["summary"], "summary")
    source_reference = f"program:{report.program_id}/report:{report.report_id}@rev:{report.revision} sha256:{report.sha256}"
    artifact = {
        "label": _safe_line(report.title, AMOUNT_LIMITS["artifactLabel"], "artifact label"),
        "location": _safe_line(str(report.path), AMOUNT_LIMITS["artifactLocation"], "artifact location"),
        "revision": report.revision,
    }
    source = _safe_line(report.source, AMOUNT_LIMITS["source"], "source")
    details: dict[str, Any] = {
        "source": source,
        "summary": summary,
        "sourceReference": source_reference,
        "artifacts": [artifact],
    }
    encoded = json.dumps(details, ensure_ascii=False, separators=(",", ":"))
    while len(encoded.encode("utf-8")) > MAX_HANDOFF_BYTES - 128 and len(details["summary"]) > 1:
        current = details["summary"]
        cut = max(1, int(len(current) * 0.8))
        details["summary"] = current[:cut].rstrip()
        encoded = json.dumps(details, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > MAX_HANDOFF_BYTES - 128:
        _fail("The handoff payload is too large for the native command input limit", code=2)
    return details


def draft_handoff(activity_id: str, details: dict[str, Any]) -> str:
    """Render a copyable command without executing it."""
    if not isinstance(activity_id, str) or not UUID_RE.fullmatch(activity_id):
        _fail("activityId must be a UUID")
    payload = json.dumps(details, ensure_ascii=False, separators=(",", ":"))
    command = f"/activity handoff add {activity_id} {payload}"
    if len(command.encode("utf-8")) > MAX_HANDOFF_BYTES:
        _fail("The rendered handoff command exceeds the native command input limit", code=2)
    return command


def read_brief(report: Report) -> bytes:
    """Read one approved developmental brief from the catalog without writing state."""
    data = read_report(report)
    return _decode_brief(data, report.selector)


def _decode_brief(data: bytes, label: str) -> bytes:
    if len(data) > MAX_BRIEF_BYTES:
        _fail(f"Developmental brief {label} exceeds the {MAX_BRIEF_BYTES}-byte limit", code=2)
    try:
        data.decode("utf-8")
    except UnicodeDecodeError as error:
        _fail(f"Developmental brief {label} is not valid UTF-8: {error}")
    return data


def _read_brief_file(path: Path) -> bytes:
    try:
        with path.open("rb") as handle:
            data = handle.read(MAX_BRIEF_BYTES + 1)
    except OSError as error:
        _fail(f"Could not read developmental brief {path}: {error}")
    return _decode_brief(data, str(path))


def validate_brief(catalog: Catalog, text: str) -> list[dict[str, Any]]:
    """Verify that every source pinned by a developmental brief matches the approved catalog."""
    references: list[tuple[str, str, str, str]] = []
    seen: set[tuple[str, str, str, str]] = set()
    for match in SOURCE_REFERENCE_RE.finditer(text):
        reference = match.groups()
        if reference not in seen:
            seen.add(reference)
            references.append(reference)
    if not references:
        _fail("Developmental brief must cite at least one approved source reference")
    rows: list[dict[str, Any]] = []
    for program_id, report_id, revision, sha256 in references:
        selector = f"{program_id}/{report_id}"
        report = catalog.reports.get(selector)
        if report is None:
            _fail(f"Developmental brief cites a source outside the approved catalog: {selector}")
        if revision != report.revision or sha256 != report.sha256:
            _fail(
                f"Developmental brief source {selector} does not match the approved catalog pin",
                code=2,
                selector=selector,
                expected={"revision": report.revision, "sha256": report.sha256},
                cited={"revision": revision, "sha256": sha256},
            )
        data = read_report(report)
        rows.append({
            "report": selector,
            "revision": report.revision,
            "bytes": len(data),
            "sha256": report.sha256,
            "status": "unchanged",
        })
    return rows


def _command_brief(catalog: Catalog, brief_path: Path | None, selector: str | None) -> None:
    if (brief_path is None) == (selector is None):
        _fail("brief needs exactly one of --brief or --report")
    if selector is not None:
        report = _select_report(catalog, selector)
        data = read_brief(report)
        label = report.selector
    else:
        data = _read_brief_file(brief_path)
        label = str(brief_path)
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as error:  # pragma: no cover - decoded by the readers above.
        _fail(f"Developmental brief {label} is not valid UTF-8: {error}")
    rows = validate_brief(catalog, text)
    _json_print({"status": "verified", "brief": label, "sources": rows})


def _binding_path(binding_path: Path) -> tuple[str, str, str | None]:
    raw = _load_json(binding_path)
    if not isinstance(raw, dict) or raw.get("schemaVersion") != 1:
        _fail("binding schemaVersion must be 1")
    activity_id = raw.get("activityId")
    if not isinstance(activity_id, str) or not UUID_RE.fullmatch(activity_id):
        _fail("binding activityId must be a UUID")
    report = raw.get("report")
    if not isinstance(report, str) or report.count("/") != 1:
        _fail("binding report must be <program>/<report>")
    summary = raw.get("summary")
    if summary is not None and not isinstance(summary, str):
        _fail("binding summary must be a string when present")
    return activity_id, report, summary


def _select_report(catalog: Catalog, selector: str) -> Report:
    report = catalog.reports.get(selector)
    if report is None:
        _fail(f"Report is not in the approved catalog: {selector}")
    return report


def _command_inspect(catalog: Catalog) -> None:
    rows = [
        {
            "report": report.selector,
            "title": report.title,
            "path": report.relative_path,
            "bytes": report.bytes,
            "sha256": report.sha256,
            "revision": report.revision,
        }
        for report in sorted(catalog.reports.values(), key=lambda item: item.selector)
    ]
    _json_print({"catalog": str(catalog.path), "reports": rows})


def _command_check(catalog: Catalog, selector: str | None) -> None:
    selected = [_select_report(catalog, selector)] if selector else sorted(catalog.reports.values(), key=lambda item: item.selector)
    rows = []
    changed = False
    for report in selected:
        try:
            data = read_report(report)
            rows.append({"report": report.selector, "status": "unchanged", "bytes": len(data), "sha256": report.sha256})
        except IntakeError as error:
            if error.code != 2:
                raise
            changed = True
            rows.append({"report": report.selector, "status": "changed", **error.detail})
    _json_print({"status": "changed" if changed else "unchanged", "reports": rows})
    if changed:
        raise SystemExit(2)


def _command_read(catalog: Catalog, selector: str, as_json: bool) -> None:
    report = _select_report(catalog, selector)
    data = read_report(report)
    if as_json:
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError as error:
            _fail(f"Report {selector} is not valid UTF-8: {error}")
        _json_print({
            "report": report.selector,
            "title": report.title,
            "revision": report.revision,
            "bytes": len(data),
            "sha256": report.sha256,
            "text": text,
        })
    else:
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    print(
        f"verified {report.selector} bytes={len(data)} sha256={report.sha256}",
        file=sys.stderr,
    )


def _command_handoff(catalog: Catalog, activity_id: str | None, selector: str | None, binding: Path | None, summary: str | None) -> None:
    binding_summary = None
    if binding is not None:
        if activity_id is not None or selector is not None:
            _fail("use either --binding or --activity-id/--report, not both")
        activity_id, selector, binding_summary = _binding_path(binding)
    if activity_id is None or selector is None:
        _fail("handoff needs --binding or both --activity-id and --report")
    report = _select_report(catalog, selector)
    data = read_report(report)
    details = handoff_details(report, summary if summary is not None else binding_summary)
    command = draft_handoff(activity_id, details)
    print(command)
    print(f"draft-only handoff for {report.selector}; report bytes={len(data)} sha256={report.sha256}", file=sys.stderr)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    inspect = sub.add_parser("inspect", help="list approved reports without reading their content")
    inspect.add_argument("--catalog", type=Path, required=True)

    check = sub.add_parser("check", help="verify approved report pins and detect corrections")
    check.add_argument("--catalog", type=Path, required=True)
    check.add_argument("--report", dest="selector")

    read = sub.add_parser("read", help="recover an exact approved report; use --json for metadata")
    read.add_argument("--catalog", type=Path, required=True)
    read.add_argument("--report", dest="selector", required=True)
    read.add_argument("--json", action="store_true")

    handoff = sub.add_parser("handoff", help="print a draft /activity handoff add command")
    handoff.add_argument("--catalog", type=Path, required=True)
    handoff.add_argument("--binding", type=Path)
    handoff.add_argument("--activity-id")
    handoff.add_argument("--report", dest="selector")
    handoff.add_argument("--summary")

    brief = sub.add_parser("brief", help="verify a developmental brief against approved source pins")
    brief.add_argument("--catalog", type=Path, required=True)
    brief.add_argument("--brief", type=Path)
    brief.add_argument("--report", dest="selector")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        catalog = load_catalog(args.catalog)
        if args.command == "inspect":
            _command_inspect(catalog)
        elif args.command == "check":
            _command_check(catalog, args.selector)
        elif args.command == "read":
            _command_read(catalog, args.selector, args.json)
        elif args.command == "handoff":
            _command_handoff(catalog, args.activity_id, args.selector, args.binding, args.summary)
        elif args.command == "brief":
            _command_brief(catalog, args.brief, args.selector)
        else:  # pragma: no cover - argparse owns this branch.
            _fail(f"unknown command: {args.command}")
    except IntakeError as error:
        _json_print({"error": str(error), **error.detail}, stream=sys.stderr)
        return error.code
    except SystemExit as error:
        return int(error.code)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
