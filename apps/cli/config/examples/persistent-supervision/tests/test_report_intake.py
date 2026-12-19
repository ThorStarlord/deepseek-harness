from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

PACK = Path(__file__).resolve().parents[1]
SCRIPT = PACK / "report_intake.py"
EXAMPLE_CATALOG = PACK / "program-catalog.example.json"
EXAMPLE_BINDING = PACK / "report-binding.example.json"
FIXTURE = PACK / "fixtures" / "sample-review.md"
sys.path.insert(0, str(PACK))
import report_intake as intake  # noqa: E402


def run_cli(*args: str) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True,
        check=False,
    )


def pin(data: bytes) -> dict[str, object]:
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def write_catalog(root: Path, *, report_path: str = "review.md", max_bytes: int = 262_144, **pin_override: object) -> tuple[Path, Path]:
    report = root / report_path
    report.parent.mkdir(parents=True, exist_ok=True)
    data = b"approved report content\n"
    report.write_bytes(data)
    fields = {**pin(data), **pin_override}
    catalog = {
        "schemaVersion": 1,
        "programs": [{
            "id": "prog",
            "label": "Probe program",
            "root": ".",
            "maxBytes": max_bytes,
            "reports": [{
                "id": "review",
                "title": "Probe review",
                "path": report_path,
                "revision": "abc123",
                **fields,
            }],
        }],
    }
    catalog_path = root / "catalog.json"
    catalog_path.write_text(json.dumps(catalog), encoding="utf-8")
    return catalog_path, report


class ReportIntakeTests(unittest.TestCase):
    def test_example_catalog_lists_approved_reports(self) -> None:
        result = run_cli("inspect", "--catalog", str(EXAMPLE_CATALOG))
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        payload = json.loads(result.stdout)
        reports = {item["report"]: item for item in payload["reports"]}
        self.assertEqual(reports["example/sample-review"]["bytes"], FIXTURE.stat().st_size)
        self.assertEqual(reports["example/sample-brief"]["bytes"], (PACK / "fixtures" / "sample-developmental-brief.md").stat().st_size)

    def test_exact_recovery_in_three_independent_reads(self) -> None:
        expected = FIXTURE.read_bytes()
        for _ in range(3):
            result = run_cli("read", "--catalog", str(EXAMPLE_CATALOG), "--report", "example/sample-review")
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            self.assertEqual(result.stdout, expected)
            self.assertIn(b"verified example/sample-review", result.stderr)

    def test_relative_root_and_report_are_accepted(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            catalog, _ = write_catalog(root, report_path="nested/review.md")
            result = run_cli("read", "--catalog", str(catalog), "--report", "prog/review")
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            self.assertEqual(result.stdout, b"approved report content\n")

    def test_path_escape_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            catalog, _ = write_catalog(root)
            payload = json.loads(catalog.read_text(encoding="utf-8"))
            payload["programs"][0]["reports"][0]["path"] = "../outside.md"
            catalog.write_text(json.dumps(payload), encoding="utf-8")
            result = run_cli("read", "--catalog", str(catalog), "--report", "prog/review")
            self.assertEqual(result.returncode, 1)
            self.assertIn("escapes the approved program root", result.stderr.decode())

    def test_absolute_report_path_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            catalog, report = write_catalog(root)
            payload = json.loads(catalog.read_text(encoding="utf-8"))
            payload["programs"][0]["reports"][0]["path"] = str(report.resolve())
            catalog.write_text(json.dumps(payload), encoding="utf-8")
            result = run_cli("read", "--catalog", str(catalog), "--report", "prog/review")
            self.assertEqual(result.returncode, 1)
            self.assertIn("non-empty relative path", result.stderr.decode())

    def test_changed_report_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            catalog, report = write_catalog(root)
            catalog_bytes = catalog.read_bytes()
            report.write_bytes(b"changed report content\n")
            result = run_cli("read", "--catalog", str(catalog), "--report", "prog/review")
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, b"")
            error = json.loads(result.stderr)
            self.assertIn("changed since approval", error["error"])
            self.assertEqual(error["expected"]["bytes"], len(b"approved report content\n"))
            self.assertEqual(error["current"]["bytes"], len(b"changed report content\n"))
            self.assertEqual(catalog.read_bytes(), catalog_bytes)

    def test_check_detects_correction_without_mutation(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            catalog, report = write_catalog(root)
            report.write_bytes(b"corrected report content\n")
            before = (catalog.read_bytes(), report.read_bytes())
            result = run_cli("check", "--catalog", str(catalog))
            self.assertEqual(result.returncode, 2)
            payload = json.loads(result.stdout)
            self.assertEqual(payload["status"], "changed")
            self.assertEqual(payload["reports"][0]["report"], "prog/review")
            self.assertEqual((catalog.read_bytes(), report.read_bytes()), before)

    def test_read_enforces_max_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            approved_bytes = len(b"approved report content\n")
            catalog, report = write_catalog(root, max_bytes=approved_bytes)
            report.write_bytes(b"x" * (approved_bytes + 1))
            result = run_cli("read", "--catalog", str(catalog), "--report", "prog/review")
            self.assertEqual(result.returncode, 2)
            self.assertIn(f"exceeds the approved {approved_bytes}-byte limit", result.stderr.decode())

    def test_read_rechecks_approved_path_before_open(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            catalog, _ = write_catalog(root)
            approved = intake.load_catalog(catalog).reports["prog/review"]
            other = root / "other.md"
            other.write_bytes(b"other content\n")
            forged = replace(approved, path=other.resolve())
            with self.assertRaises(intake.IntakeError) as caught:
                intake.read_report(forged)
            self.assertIn("path no longer matches the approved location", str(caught.exception))

    def test_handoff_draft_is_native_payload_and_read_only(self) -> None:
        before = {
            "catalog": EXAMPLE_CATALOG.read_bytes(),
            "binding": EXAMPLE_BINDING.read_bytes(),
            "fixture": FIXTURE.read_bytes(),
        }
        result = run_cli("handoff", "--catalog", str(EXAMPLE_CATALOG), "--binding", str(EXAMPLE_BINDING))
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        command = result.stdout.decode("utf-8").strip()
        prefix = "/activity handoff add "
        self.assertTrue(command.startswith(prefix))
        rest = command[len(prefix):]
        activity_id, payload_text = rest.split(" ", 1)
        self.assertEqual(activity_id, "11111111-1111-4111-8111-111111111111")
        payload = json.loads(payload_text)
        self.assertEqual(payload["source"], "owner-approved example report")
        self.assertIn("sha256:", payload["sourceReference"])
        self.assertEqual(payload["artifacts"][0]["label"], "Sample historical review")
        self.assertEqual(payload["artifacts"][0]["revision"], "000000000000")
        self.assertEqual(payload["artifacts"][0]["location"], str(FIXTURE.resolve()))
        for key, value in before.items():
            self.assertEqual({"catalog": EXAMPLE_CATALOG, "binding": EXAMPLE_BINDING, "fixture": FIXTURE}[key].read_bytes(), value)

    def test_binding_activity_and_summary_are_used(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            binding = Path(raw) / "binding.json"
            binding.write_text(json.dumps({
                "schemaVersion": 1,
                "activityId": "22222222-2222-4222-8222-222222222222",
                "report": "example/sample-review",
                "summary": "A source-attributed summary from the binding.",
            }), encoding="utf-8")
            result = run_cli("handoff", "--catalog", str(EXAMPLE_CATALOG), "--binding", str(binding))
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            activity_id, payload_text = result.stdout.decode("utf-8").removeprefix("/activity handoff add ").split(" ", 1)
            self.assertEqual(activity_id, "22222222-2222-4222-8222-222222222222")
            self.assertEqual(json.loads(payload_text)["summary"], "A source-attributed summary from the binding.")

    def test_invalid_binding_and_unknown_report_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            binding = Path(raw) / "binding.json"
            binding.write_text(json.dumps({
                "schemaVersion": 1,
                "activityId": "not-a-uuid",
                "report": "example/sample-review",
            }), encoding="utf-8")
            result = run_cli("handoff", "--catalog", str(EXAMPLE_CATALOG), "--binding", str(binding))
            self.assertEqual(result.returncode, 1)
            self.assertIn("binding activityId must be a UUID", result.stderr.decode())
        result = run_cli("read", "--catalog", str(EXAMPLE_CATALOG), "--report", "example/missing")
        self.assertEqual(result.returncode, 1)
        self.assertIn("not in the approved catalog", result.stderr.decode())

    def test_summary_is_sanitized_and_command_is_bounded(self) -> None:
        catalog = intake.load_catalog(EXAMPLE_CATALOG)
        report = catalog.reports["example/sample-review"]
        summary = "line one\nline two\t\u2028\ud800" + ("word " * 2_000)
        details = intake.handoff_details(report, summary)
        self.assertNotIn("\n", details["summary"])
        self.assertNotIn("\t", details["summary"])
        self.assertNotIn("\ud800", details["summary"])
        self.assertTrue(details["summary"].encode("utf-8"))
        self.assertLessEqual(len(details["summary"]), 4_000)
        command = intake.draft_handoff("33333333-3333-4333-8333-333333333333", details)
        self.assertLessEqual(len(command.encode("utf-8")), intake.MAX_HANDOFF_BYTES)
        self.assertLessEqual(len(details["summary"]), 4_000)

    def test_developmental_brief_validates_approved_sources(self) -> None:
        result = run_cli("brief", "--catalog", str(EXAMPLE_CATALOG), "--report", "example/sample-brief")
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        payload = json.loads(result.stdout)
        self.assertEqual(payload["status"], "verified")
        self.assertEqual(payload["brief"], "example/sample-brief")
        self.assertEqual(payload["sources"][0]["report"], "example/sample-review")
        self.assertEqual(payload["sources"][0]["status"], "unchanged")

    def test_developmental_brief_rejects_unapproved_and_stale_sources(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            brief_path = root / "brief.md"
            brief_path.write_text("Source: program:example/report:missing@rev:0 sha256:" + "0" * 64, encoding="utf-8")
            result = run_cli("brief", "--catalog", str(EXAMPLE_CATALOG), "--brief", str(brief_path))
            self.assertEqual(result.returncode, 1)
            self.assertIn("outside the approved catalog", result.stderr.decode())

            catalog, report = write_catalog(root)
            data = report.read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            brief_path.write_text(f"Source: program:prog/report:review@rev:changed sha256:{digest}", encoding="utf-8")
            result = run_cli("brief", "--catalog", str(catalog), "--brief", str(brief_path))
            self.assertEqual(result.returncode, 2)
            self.assertIn("does not match the approved catalog pin", result.stderr.decode())

            brief_path.write_text(f"Source: program:prog/report:review@rev:abc123 sha256:{digest}", encoding="utf-8")
            report.write_bytes(b"corrected report content\n")
            result = run_cli("brief", "--catalog", str(catalog), "--brief", str(brief_path))
            self.assertEqual(result.returncode, 2)
            self.assertIn("changed since approval", result.stderr.decode())

    def test_developmental_brief_requires_a_source_and_is_bounded(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            brief_path = Path(raw) / "brief.md"
            brief_path.write_text("No source reference here.", encoding="utf-8")
            result = run_cli("brief", "--catalog", str(EXAMPLE_CATALOG), "--brief", str(brief_path))
            self.assertEqual(result.returncode, 1)
            self.assertIn("must cite at least one approved source reference", result.stderr.decode())

            brief_path.write_bytes(b"x" * (intake.MAX_BRIEF_BYTES + 1))
            result = run_cli("brief", "--catalog", str(EXAMPLE_CATALOG), "--brief", str(brief_path))
            self.assertEqual(result.returncode, 2)
            self.assertIn("exceeds", result.stderr.decode())

    def test_duplicate_identifiers_and_missing_reports_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            catalog, _ = write_catalog(root)
            payload = json.loads(catalog.read_text(encoding="utf-8"))
            payload["programs"][0]["reports"].append(dict(payload["programs"][0]["reports"][0]))
            catalog.write_text(json.dumps(payload), encoding="utf-8")
            with self.assertRaises(intake.IntakeError) as duplicate:
                intake.load_catalog(catalog)
            self.assertIn("duplicate report id", str(duplicate.exception))

            catalog, report = write_catalog(root)
            report.unlink()
            with self.assertRaises(intake.IntakeError) as missing:
                intake.load_catalog(catalog)
            self.assertIn("report file not found", str(missing.exception))

    def test_missing_or_invalid_pin_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            for bad in ("A" * 64, "0" * 63):
                catalog, _ = write_catalog(root, sha256=bad)
                with self.assertRaises(intake.IntakeError):
                    intake.load_catalog(catalog)
            catalog, _ = write_catalog(root)
            payload = json.loads(catalog.read_text(encoding="utf-8"))
            del payload["programs"][0]["reports"][0]["sha256"]
            catalog.write_text(json.dumps(payload), encoding="utf-8")
            with self.assertRaises(intake.IntakeError):
                intake.load_catalog(catalog)


if __name__ == "__main__":
    unittest.main()
