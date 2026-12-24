from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from deepseek_harness import (
    CHECKPOINT_SCHEMA_VERSION,
    CheckpointFormatError,
    CheckpointVersionError,
    DeepSeekHarness,
    RecoveryRecord,
    SessionCheckpoint,
    inspect_checkpoint,
    load_checkpoint,
    recover_checkpoint,
    save_checkpoint,
    summarize_checkpoint,
)
from deepseek_harness.errors import TransportClosedError


def _write_fake_runtime(script: Path) -> None:
    script.write_text(
        """
import json
import os
import sys

mode = os.environ.get("MODE", "complete")
for line in sys.stdin:
    frame = json.loads(line)
    with open(os.environ["REQUESTS"], "a", encoding="utf-8") as log:
        log.write(line)
    method = frame["method"]
    response = {"jsonrpc": "2.0", "id": frame["id"]}
    if method == "initialize":
        response["result"] = {"serverInfo": {"name": "fake-runtime"}}
        print(json.dumps(response), flush=True)
    elif method == "session/resume":
        response["result"] = {}
        print(json.dumps(response), flush=True)
    elif method == "session/query":
        session_id = frame["params"]["sessionId"]
        msg_id = "msg-1" if mode == "crash_mid_run" else "msg-2"
        response["result"] = {"kind": "prompt", "messageId": msg_id}
        print(json.dumps(response), flush=True)

        def notify(n_method, payload):
            print(json.dumps({"jsonrpc": "2.0", "method": n_method, "params": payload}), flush=True)

        notify("session.event", {
            "sessionId": session_id,
            "event": {"type": "agent/inbox/spliced", "data": {"inserted": [{"id": msg_id}]}},
        })
        notify("session.status", {"sessionId": session_id, "status": "running"})
        if mode == "crash_mid_run":
            notify("session.event", {
                "sessionId": session_id,
                "event": {
                    "type": "assistant/message",
                    "data": {"message": {"content": [{"type": "text", "text": "partial progress before crash"}]}},
                },
            })
            sys.exit(1)
        notify("session.event", {
            "sessionId": session_id,
            "event": {
                "type": "assistant/message",
                "data": {"message": {"content": [{"type": "text", "text": "resumed and finished"}]}},
            },
        })
        notify("session.event", {
            "sessionId": session_id,
            "event": {"type": "turn/end", "data": {"reason": {"kind": "stop"}}},
        })
        notify("session.status", {"sessionId": session_id, "status": "idle"})
    elif method == "shutdown":
        response["result"] = {}
        print(json.dumps(response), flush=True)
        break
    else:
        response["result"] = {}
        print(json.dumps(response), flush=True)
""",
        encoding="utf-8",
    )


def test_interrupted_run_persists_checkpoint_inspects_offline_and_resumes_cleanly(tmp_path: Path) -> None:
    script = tmp_path / "runtime.py"
    requests_1 = tmp_path / "requests_1.jsonl"
    requests_2 = tmp_path / "requests_2.jsonl"
    checkpoint_path = tmp_path / "checkpoints" / "session-alpha.json"
    _write_fake_runtime(script)

    # Phase 1: run is interrupted mid-flight by a runtime crash.
    with DeepSeekHarness(
        _launch_args=(sys.executable, str(script)),
        env={"MODE": "crash_mid_run", "REQUESTS": str(requests_1)},
    ) as harness:
        session = harness.start_session("session-alpha")
        with pytest.raises(TransportClosedError):
            session.run("analyze repository", checkpoint_path=checkpoint_path)

    # Phase 2: inspect the interrupted checkpoint completely offline (no runtime started).
    inspection = inspect_checkpoint(checkpoint_path)
    assert inspection.session_id == "session-alpha"
    assert inspection.status == "interrupted"
    assert inspection.resumable is True
    assert inspection.receipt_kind == "prompt"
    assert inspection.receipt_id == "msg-1"
    assert inspection.event_count == 2
    assert inspection.last_event_type == "assistant/message"
    assert inspection.last_response == "partial progress before crash"
    assert inspection.finish_reason is None
    assert inspection.interruption is not None
    assert inspection.interruption.error_type == "TransportClosedError"
    assert "event:assistant/message" in inspection.diagnostic_trail
    assert "status:running" in inspection.diagnostic_trail
    assert "interrupted:TransportClosedError" in inspection.diagnostic_trail

    # Phase 3: a returning session resumes from the checkpoint with prior context intact.
    with DeepSeekHarness(
        _launch_args=(sys.executable, str(script)),
        env={"MODE": "complete", "REQUESTS": str(requests_2)},
    ) as harness:
        resumed = harness.resume_from_checkpoint(checkpoint_path)
        assert resumed.id == "session-alpha"
        assert resumed.prior_checkpoint is not None
        assert resumed.prior_checkpoint.status == "interrupted"
        assert resumed.prior_checkpoint.final_response == "partial progress before crash"

        result = resumed.run("continue from where you left off", checkpoint_path=checkpoint_path)
        assert result.final_response == "resumed and finished"
        assert result.finish_reason == "stop"

    # Phase 4: checkpoint now reflects clean completion.
    final_inspection = inspect_checkpoint(checkpoint_path)
    assert final_inspection.status == "completed"
    assert final_inspection.last_response == "resumed and finished"
    assert final_inspection.finish_reason == "stop"
    assert final_inspection.interruption is None

    frames = [json.loads(line) for line in requests_2.read_text(encoding="utf-8").splitlines()]
    assert [frame["method"] for frame in frames] == ["initialize", "session/resume", "session/query", "shutdown"]
    assert frames[1]["params"] == {"sessionId": "session-alpha"}


def test_observer_keyboard_interrupt_persists_interrupted_checkpoint(tmp_path: Path) -> None:
    script = tmp_path / "runtime.py"
    requests = tmp_path / "requests.jsonl"
    checkpoint_path = tmp_path / "kb-interrupt.json"
    _write_fake_runtime(script)

    def stop_on_assistant(notification) -> None:
        if notification.method == "session.event" and notification.payload.get("event", {}).get("type") == "assistant/message":
            raise KeyboardInterrupt("user paused")

    with DeepSeekHarness(
        _launch_args=(sys.executable, str(script)),
        env={"MODE": "complete", "REQUESTS": str(requests)},
    ) as harness:
        session = harness.start_session("session-kb")
        with pytest.raises(KeyboardInterrupt, match="user paused"):
            session.run("long task", on_notification=stop_on_assistant, checkpoint_path=checkpoint_path)

    inspection = inspect_checkpoint(checkpoint_path)
    assert inspection.session_id == "session-kb"
    assert inspection.status == "interrupted"
    assert inspection.interruption is not None
    assert inspection.interruption.error_type == "KeyboardInterrupt"
    assert inspection.interruption.message == "user paused"


def test_checkpoint_versioning_and_additive_field_compatibility(tmp_path: Path) -> None:
    path = tmp_path / "compat.json"
    raw = {
        "schema_version": CHECKPOINT_SCHEMA_VERSION,
        "session_id": "sess-compat",
        "status": "interrupted",
        "final_response": "step 1",
        "events": [],
        "notifications": [],
        "interruption": {"error_type": "TimeoutError", "message": "timed out"},
        "future_additive_meta": {"trace_id": "abc-123"},
    }
    path.write_text(json.dumps(raw), encoding="utf-8")

    loaded = load_checkpoint(path)
    assert loaded.extra_fields == {"future_additive_meta": {"trace_id": "abc-123"}}

    resaved_path = tmp_path / "compat-resaved.json"
    save_checkpoint(loaded, resaved_path)
    reloaded = load_checkpoint(resaved_path)
    assert reloaded.extra_fields == {"future_additive_meta": {"trace_id": "abc-123"}}

    bad_version = tmp_path / "v99.json"
    bad_version.write_text(json.dumps({**raw, "schema_version": 99}), encoding="utf-8")
    with pytest.raises(CheckpointVersionError, match="99"):
        load_checkpoint(bad_version)

    malformed = tmp_path / "bad.json"
    malformed.write_text("{not valid json", encoding="utf-8")
    with pytest.raises(CheckpointFormatError, match="invalid JSON"):
        load_checkpoint(malformed)

    missing_id = tmp_path / "no-id.json"
    missing_id.write_text(json.dumps({"schema_version": 1, "status": "completed"}), encoding="utf-8")
    with pytest.raises(CheckpointFormatError, match="session_id"):
        load_checkpoint(missing_id)

    bad_recoveries = tmp_path / "bad-recoveries.json"
    bad_recoveries.write_text(
        json.dumps({**raw, "recoveries": [{"kind": "unknown", "original": "x", "action": "detached"}]}),
        encoding="utf-8",
    )
    with pytest.raises(CheckpointFormatError, match="recoveries"):
        load_checkpoint(bad_recoveries)


def test_recover_checkpoint_handles_renamed_and_missing_workspace_tools_and_plugins(tmp_path: Path) -> None:
    renamed_ws = tmp_path / "workspace-new"
    renamed_ws.mkdir()
    old_ws = str(tmp_path / "workspace-old")

    checkpoint = SessionCheckpoint(
        session_id="sess-stale-refs",
        status="interrupted",
        receipt_kind="prompt",
        receipt_id="msg-7",
        final_response="halfway done",
        events=[{"type": "assistant/message", "data": {"message": {"content": [{"type": "text", "text": "halfway done"}]}}}],
        workspace_path=old_ws,
        tools=["legacy_grep", "removed_tool", "read_file"],
        plugins=["dsh-old-plugin", "dsh-gone-plugin", "dsh-fs"],
        extra_fields={"owner_tag": "keep-me"},
    )

    recovered, records = recover_checkpoint(
        checkpoint,
        workspace_renames={old_ws: str(renamed_ws)},
        tool_renames={"legacy_grep": "rg_search"},
        available_tools={"rg_search", "read_file"},
        plugin_renames={"dsh-old-plugin": "dsh-new-plugin"},
        available_plugins={"dsh-new-plugin", "dsh-fs"},
    )

    assert recovered.workspace_path == str(renamed_ws)
    assert recovered.tools == ["rg_search", "read_file"]
    assert recovered.plugins == ["dsh-new-plugin", "dsh-fs"]
    assert recovered.extra_fields == {"owner_tag": "keep-me"}
    assert recovered.final_response == "halfway done"
    assert recovered.events == checkpoint.events
    assert len(records) == 5
    assert (
        RecoveryRecord(
            kind="workspace_path",
            original=old_ws,
            action="remapped",
            replacement=str(renamed_ws),
            reason="workspace path renamed",
        )
        in records
    )
    assert any(r.kind == "tool" and r.original == "legacy_grep" and r.action == "remapped" and r.replacement == "rg_search" for r in records)
    assert any(r.kind == "tool" and r.original == "removed_tool" and r.action == "detached" for r in records)
    assert any(r.kind == "plugin" and r.original == "dsh-old-plugin" and r.action == "remapped" and r.replacement == "dsh-new-plugin" for r in records)
    assert any(r.kind == "plugin" and r.original == "dsh-gone-plugin" and r.action == "detached" for r in records)

    inspection = summarize_checkpoint(recovered)
    assert inspection.workspace_path == str(renamed_ws)
    assert inspection.tools == ("rg_search", "read_file")
    assert inspection.plugins == ("dsh-new-plugin", "dsh-fs")
    assert len(inspection.recoveries) == 5
    assert "event:assistant/message" in inspection.diagnostic_trail
    assert f"recovered:workspace_path:remapped:{old_ws}->{renamed_ws}" in inspection.diagnostic_trail
    assert "recovered:tool:detached:removed_tool" in inspection.diagnostic_trail
    assert "recovered:plugin:detached:dsh-gone-plugin" in inspection.diagnostic_trail

    # Missing workspace with no fallback detaches cleanly without losing state.
    missing_ws_cp = SessionCheckpoint(
        session_id="sess-missing-ws",
        status="interrupted",
        workspace_path=str(tmp_path / "does-not-exist"),
        extra_fields={"keep": True},
    )
    detached_cp, detached_records = recover_checkpoint(missing_ws_cp)
    assert detached_cp.workspace_path is None
    assert detached_cp.extra_fields == {"keep": True}
    assert len(detached_records) == 1
    assert detached_records[0].kind == "workspace_path"
    assert detached_records[0].action == "detached"


def test_resume_from_checkpoint_recovers_stale_references_and_preserves_history(tmp_path: Path) -> None:
    script = tmp_path / "runtime.py"
    requests = tmp_path / "requests.jsonl"
    checkpoint_path = tmp_path / "stale-session.json"
    active_ws = tmp_path / "active-workspace"
    active_ws.mkdir()
    _write_fake_runtime(script)

    stale_cp = SessionCheckpoint(
        session_id="session-recover-e2e",
        status="interrupted",
        receipt_kind="prompt",
        receipt_id="msg-old",
        final_response="before move",
        events=[{"type": "assistant/message", "data": {"message": {"content": [{"type": "text", "text": "before move"}]}}}],
        workspace_path=str(tmp_path / "deleted-workspace"),
        tools=["old_shell", "vanished_tool"],
        plugins=["dsh-legacy-lsp", "dsh-removed-mcp"],
        extra_fields={"custom_trace": "trace-42"},
    )
    save_checkpoint(stale_cp, checkpoint_path)

    with DeepSeekHarness(
        cwd=str(active_ws),
        _launch_args=(sys.executable, str(script)),
        env={"MODE": "complete", "REQUESTS": str(requests)},
    ) as harness:
        resumed = harness.resume_from_checkpoint(
            checkpoint_path,
            tool_renames={"old_shell": "shell_exec"},
            available_tools={"shell_exec"},
            plugin_renames={"dsh-legacy-lsp": "dsh-lsp"},
            available_plugins={"dsh-lsp"},
            persist_recovery=True,
        )
        assert resumed.id == "session-recover-e2e"
        assert resumed.prior_checkpoint is not None
        assert resumed.prior_checkpoint.workspace_path == str(active_ws.resolve())
        assert resumed.prior_checkpoint.tools == ["shell_exec"]
        assert resumed.prior_checkpoint.plugins == ["dsh-lsp"]
        assert resumed.prior_checkpoint.extra_fields == {"custom_trace": "trace-42"}
        assert len(resumed.recovery_records) == 5

        result = resumed.run("finish task", checkpoint_path=checkpoint_path)
        assert result.final_response == "resumed and finished"
        assert result.finish_reason == "stop"

    final_cp = load_checkpoint(checkpoint_path)
    assert final_cp.status == "completed"
    assert final_cp.workspace_path == str(active_ws.resolve())
    assert final_cp.tools == ["shell_exec"]
    assert final_cp.plugins == ["dsh-lsp"]
    assert final_cp.extra_fields == {"custom_trace": "trace-42"}
    assert len(final_cp.recoveries) == 5

    final_inspection = inspect_checkpoint(checkpoint_path)
    assert final_inspection.status == "completed"
    assert len(final_inspection.recoveries) == 5
    assert "recovered:tool:remapped:old_shell->shell_exec" in final_inspection.diagnostic_trail
    assert "recovered:plugin:detached:dsh-removed-mcp" in final_inspection.diagnostic_trail
