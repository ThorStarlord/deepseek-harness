from __future__ import annotations

import json
import os
import tempfile
from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from .errors import HarnessError
from .models import JsonObject, Notification

CHECKPOINT_SCHEMA_VERSION = 1

CheckpointStatus = Literal["in_progress", "interrupted", "completed"]
ReceiptKind = Literal["prompt", "command"]
ReferenceKind = Literal["workspace_path", "tool", "plugin"]
RecoveryAction = Literal["remapped", "detached"]

_KNOWN_TOP_LEVEL_FIELDS = frozenset({
    "schema_version",
    "session_id",
    "status",
    "receipt_kind",
    "receipt_id",
    "action_id",
    "final_response",
    "finish_reason",
    "events",
    "notifications",
    "interruption",
    "workspace_path",
    "tools",
    "plugins",
    "recoveries",
})


class CheckpointError(HarnessError):
    """Base error for session continuity checkpoint persistence and inspection."""


class CheckpointVersionError(CheckpointError):
    """Raised when a checkpoint uses an unsupported schema version."""


class CheckpointFormatError(CheckpointError):
    """Raised when a checkpoint file cannot be parsed or lacks required fields."""


@dataclass(slots=True, frozen=True)
class InterruptionRecord:
    """Diagnostic record of an interruption or failure that stopped a session run."""

    error_type: str
    message: str


@dataclass(slots=True, frozen=True)
class RecoveryRecord:
    """Diagnostic record of a missing or renamed reference recovered during resume."""

    kind: ReferenceKind
    original: str
    action: RecoveryAction
    replacement: str | None = None
    reason: str = ""


@dataclass(slots=True)
class SessionCheckpoint:
    """Versioned, compatibility-safe snapshot of a Session run and its diagnostic trail."""

    session_id: str
    status: CheckpointStatus
    schema_version: int = CHECKPOINT_SCHEMA_VERSION
    receipt_kind: ReceiptKind | None = None
    receipt_id: str | None = None
    action_id: str | None = None
    final_response: str = ""
    finish_reason: str | None = None
    events: list[JsonObject] = field(default_factory=list)
    notifications: list[Notification] = field(default_factory=list)
    interruption: InterruptionRecord | None = None
    workspace_path: str | None = None
    tools: list[str] = field(default_factory=list)
    plugins: list[str] = field(default_factory=list)
    recoveries: list[RecoveryRecord] = field(default_factory=list)
    extra_fields: JsonObject = field(default_factory=dict)

    def to_dict(self) -> JsonObject:
        payload: JsonObject = dict(self.extra_fields)
        payload.update({
            "schema_version": self.schema_version,
            "session_id": self.session_id,
            "status": self.status,
            "receipt_kind": self.receipt_kind,
            "receipt_id": self.receipt_id,
            "action_id": self.action_id,
            "final_response": self.final_response,
            "finish_reason": self.finish_reason,
            "events": list(self.events),
            "notifications": [
                {"method": item.method, "payload": item.payload}
                for item in self.notifications
            ],
            "interruption": (
                {
                    "error_type": self.interruption.error_type,
                    "message": self.interruption.message,
                }
                if self.interruption is not None
                else None
            ),
            "workspace_path": self.workspace_path,
            "tools": list(self.tools),
            "plugins": list(self.plugins),
            "recoveries": [
                {
                    "kind": rec.kind,
                    "original": rec.original,
                    "action": rec.action,
                    "replacement": rec.replacement,
                    "reason": rec.reason,
                }
                for rec in self.recoveries
            ],
        })
        return payload

    @classmethod
    def from_dict(cls, raw: object) -> "SessionCheckpoint":
        if not isinstance(raw, dict):
            raise CheckpointFormatError("checkpoint root must be a JSON object")

        version = raw.get("schema_version")
        if type(version) is not int:
            raise CheckpointFormatError("checkpoint requires an integer schema_version")
        if version != CHECKPOINT_SCHEMA_VERSION:
            raise CheckpointVersionError(
                f"unsupported checkpoint schema_version {version}; expected {CHECKPOINT_SCHEMA_VERSION}"
            )

        session_id = raw.get("session_id")
        if not isinstance(session_id, str) or not session_id:
            raise CheckpointFormatError("checkpoint requires a non-empty string session_id")

        status = raw.get("status")
        if status not in ("in_progress", "interrupted", "completed"):
            raise CheckpointFormatError(f"invalid checkpoint status: {status!r}")

        receipt_kind = raw.get("receipt_kind")
        if receipt_kind is not None and receipt_kind not in ("prompt", "command"):
            raise CheckpointFormatError(f"invalid checkpoint receipt_kind: {receipt_kind!r}")

        receipt_id = raw.get("receipt_id")
        if receipt_id is not None and not isinstance(receipt_id, str):
            raise CheckpointFormatError("checkpoint receipt_id must be a string or null")

        action_id = raw.get("action_id")
        if action_id is not None and not isinstance(action_id, str):
            raise CheckpointFormatError("checkpoint action_id must be a string or null")

        final_response = raw.get("final_response", "")
        if not isinstance(final_response, str):
            raise CheckpointFormatError("checkpoint final_response must be a string")

        finish_reason = raw.get("finish_reason")
        if finish_reason is not None and not isinstance(finish_reason, str):
            raise CheckpointFormatError("checkpoint finish_reason must be a string or null")

        raw_events = raw.get("events", [])
        if not isinstance(raw_events, list) or not all(isinstance(e, dict) for e in raw_events):
            raise CheckpointFormatError("checkpoint events must be a list of JSON objects")

        raw_notifications = raw.get("notifications", [])
        if not isinstance(raw_notifications, list):
            raise CheckpointFormatError("checkpoint notifications must be a list")
        notifications: list[Notification] = []
        for item in raw_notifications:
            if (
                not isinstance(item, dict)
                or not isinstance(item.get("method"), str)
                or not isinstance(item.get("payload"), dict)
            ):
                raise CheckpointFormatError(
                    "each checkpoint notification must have string method and object payload"
                )
            notifications.append(Notification(method=item["method"], payload=item["payload"]))

        raw_interruption = raw.get("interruption")
        interruption: InterruptionRecord | None = None
        if raw_interruption is not None:
            if (
                not isinstance(raw_interruption, dict)
                or not isinstance(raw_interruption.get("error_type"), str)
                or not isinstance(raw_interruption.get("message"), str)
            ):
                raise CheckpointFormatError(
                    "checkpoint interruption must be null or an object with string error_type and message"
                )
            interruption = InterruptionRecord(
                error_type=raw_interruption["error_type"],
                message=raw_interruption["message"],
            )

        workspace_path = raw.get("workspace_path")
        if workspace_path is not None and not isinstance(workspace_path, str):
            raise CheckpointFormatError("checkpoint workspace_path must be a string or null")

        raw_tools = raw.get("tools", [])
        if not isinstance(raw_tools, list) or not all(isinstance(t, str) for t in raw_tools):
            raise CheckpointFormatError("checkpoint tools must be a list of strings")

        raw_plugins = raw.get("plugins", [])
        if not isinstance(raw_plugins, list) or not all(isinstance(p, str) for p in raw_plugins):
            raise CheckpointFormatError("checkpoint plugins must be a list of strings")

        raw_recoveries = raw.get("recoveries", [])
        if not isinstance(raw_recoveries, list):
            raise CheckpointFormatError("checkpoint recoveries must be a list")
        recoveries: list[RecoveryRecord] = []
        for item in raw_recoveries:
            if (
                not isinstance(item, dict)
                or item.get("kind") not in ("workspace_path", "tool", "plugin")
                or not isinstance(item.get("original"), str)
                or item.get("action") not in ("remapped", "detached")
                or (item.get("replacement") is not None and not isinstance(item.get("replacement"), str))
                or (item.get("reason") is not None and not isinstance(item.get("reason"), str))
            ):
                raise CheckpointFormatError("checkpoint recoveries must contain valid RecoveryRecord objects")
            recoveries.append(
                RecoveryRecord(
                    kind=item["kind"],
                    original=item["original"],
                    action=item["action"],
                    replacement=item.get("replacement"),
                    reason=item.get("reason") or "",
                )
            )

        extra_fields: JsonObject = {
            key: value for key, value in raw.items() if key not in _KNOWN_TOP_LEVEL_FIELDS
        }

        return cls(
            schema_version=version,
            session_id=session_id,
            status=status,
            receipt_kind=receipt_kind,
            receipt_id=receipt_id,
            action_id=action_id,
            final_response=final_response,
            finish_reason=finish_reason,
            events=list(raw_events),
            notifications=notifications,
            interruption=interruption,
            workspace_path=workspace_path,
            tools=list(raw_tools),
            plugins=list(raw_plugins),
            recoveries=recoveries,
            extra_fields=extra_fields,
        )


@dataclass(slots=True, frozen=True)
class SessionInspection:
    """Offline-inspectable summary of a paused, interrupted, or completed session checkpoint."""

    session_id: str
    status: CheckpointStatus
    resumable: bool
    receipt_kind: ReceiptKind | None
    receipt_id: str | None
    action_id: str | None
    event_count: int
    notification_count: int
    last_event_type: str | None
    last_response: str
    finish_reason: str | None
    interruption: InterruptionRecord | None
    diagnostic_trail: tuple[str, ...]
    workspace_path: str | None = None
    tools: tuple[str, ...] = ()
    plugins: tuple[str, ...] = ()
    recoveries: tuple[RecoveryRecord, ...] = ()


def _recover_named_references(
    items: list[str],
    *,
    kind: Literal["tool", "plugin"],
    renames: Mapping[str, str] | None,
    available: Collection[str] | None,
) -> tuple[list[str], list[RecoveryRecord]]:
    available_set = set(available) if available is not None else None
    recovered: list[str] = []
    seen: set[str] = set()
    records: list[RecoveryRecord] = []

    for original in items:
        if renames and original in renames:
            candidate = renames[original]
            if available_set is not None and candidate not in available_set:
                records.append(
                    RecoveryRecord(
                        kind=kind,
                        original=original,
                        action="detached",
                        replacement=None,
                        reason=f"{kind} renamed to {candidate!r} which is unavailable",
                    )
                )
                continue
            if candidate not in seen:
                recovered.append(candidate)
                seen.add(candidate)
            records.append(
                RecoveryRecord(
                    kind=kind,
                    original=original,
                    action="remapped",
                    replacement=candidate,
                    reason=f"{kind} renamed",
                )
            )
            continue

        if available_set is not None and original not in available_set:
            records.append(
                RecoveryRecord(
                    kind=kind,
                    original=original,
                    action="detached",
                    replacement=None,
                    reason=f"{kind} no longer available",
                )
            )
            continue

        if original not in seen:
            recovered.append(original)
            seen.add(original)

    return recovered, records


def recover_checkpoint(
    checkpoint: SessionCheckpoint,
    *,
    available_tools: Collection[str] | None = None,
    available_plugins: Collection[str] | None = None,
    workspace_renames: Mapping[str, str] | None = None,
    tool_renames: Mapping[str, str] | None = None,
    plugin_renames: Mapping[str, str] | None = None,
    fallback_workspace_path: str | Path | None = None,
    check_workspace_exists: bool = True,
) -> tuple[SessionCheckpoint, tuple[RecoveryRecord, ...]]:
    """Recover a checkpoint whose workspace path, tools, or plugins were renamed or removed.

    Preserves all other session state, ``extra_fields``, and prior diagnostic history,
    appending structured ``RecoveryRecord`` entries for every remapped or detached reference.
    """
    new_records: list[RecoveryRecord] = []

    workspace_path = checkpoint.workspace_path
    if workspace_path is not None:
        if workspace_renames and workspace_path in workspace_renames:
            renamed = workspace_renames[workspace_path]
            new_records.append(
                RecoveryRecord(
                    kind="workspace_path",
                    original=workspace_path,
                    action="remapped",
                    replacement=renamed,
                    reason="workspace path renamed",
                )
            )
            workspace_path = renamed

        if check_workspace_exists and not Path(workspace_path).exists():
            if fallback_workspace_path is not None:
                fallback = str(fallback_workspace_path)
                new_records.append(
                    RecoveryRecord(
                        kind="workspace_path",
                        original=workspace_path,
                        action="remapped",
                        replacement=fallback,
                        reason="workspace path missing; remapped to fallback",
                    )
                )
                workspace_path = fallback
            else:
                new_records.append(
                    RecoveryRecord(
                        kind="workspace_path",
                        original=workspace_path,
                        action="detached",
                        replacement=None,
                        reason="workspace path no longer exists",
                    )
                )
                workspace_path = None

    tools, tool_records = _recover_named_references(
        checkpoint.tools,
        kind="tool",
        renames=tool_renames,
        available=available_tools,
    )
    new_records.extend(tool_records)

    plugins, plugin_records = _recover_named_references(
        checkpoint.plugins,
        kind="plugin",
        renames=plugin_renames,
        available=available_plugins,
    )
    new_records.extend(plugin_records)

    recovered = SessionCheckpoint(
        schema_version=checkpoint.schema_version,
        session_id=checkpoint.session_id,
        status=checkpoint.status,
        receipt_kind=checkpoint.receipt_kind,
        receipt_id=checkpoint.receipt_id,
        action_id=checkpoint.action_id,
        final_response=checkpoint.final_response,
        finish_reason=checkpoint.finish_reason,
        events=list(checkpoint.events),
        notifications=list(checkpoint.notifications),
        interruption=checkpoint.interruption,
        workspace_path=workspace_path,
        tools=tools,
        plugins=plugins,
        recoveries=[*checkpoint.recoveries, *new_records],
        extra_fields=dict(checkpoint.extra_fields),
    )
    return recovered, tuple(new_records)


def save_checkpoint(checkpoint: SessionCheckpoint, path: str | Path) -> Path:
    """Atomically persist a versioned SessionCheckpoint to disk."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(checkpoint.to_dict(), indent=2, sort_keys=True) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(serialized)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, target)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return target


def load_checkpoint(path: str | Path) -> SessionCheckpoint:
    """Load and validate a versioned SessionCheckpoint from disk."""
    target = Path(path)
    try:
        raw_text = target.read_text(encoding="utf-8")
    except OSError as exc:
        raise CheckpointFormatError(f"unable to read checkpoint at {target}: {exc}") from exc
    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise CheckpointFormatError(f"invalid JSON in checkpoint at {target}: {exc}") from exc
    return SessionCheckpoint.from_dict(parsed)


def summarize_checkpoint(checkpoint: SessionCheckpoint) -> SessionInspection:
    """Build a concise, diagnostic-preserving inspection view from a SessionCheckpoint."""
    trail: list[str] = []
    last_event_type: str | None = None
    for event in checkpoint.events:
        event_type = event.get("type")
        if isinstance(event_type, str):
            last_event_type = event_type
            trail.append(f"event:{event_type}")
    for notification in checkpoint.notifications:
        if notification.method == "session.status":
            status_val = notification.payload.get("status")
            if isinstance(status_val, str):
                trail.append(f"status:{status_val}")
    if checkpoint.interruption is not None:
        trail.append(f"interrupted:{checkpoint.interruption.error_type}")
    for rec in checkpoint.recoveries:
        if rec.replacement is not None:
            trail.append(f"recovered:{rec.kind}:{rec.action}:{rec.original}->{rec.replacement}")
        else:
            trail.append(f"recovered:{rec.kind}:{rec.action}:{rec.original}")

    return SessionInspection(
        session_id=checkpoint.session_id,
        status=checkpoint.status,
        resumable=bool(checkpoint.session_id),
        receipt_kind=checkpoint.receipt_kind,
        receipt_id=checkpoint.receipt_id,
        action_id=checkpoint.action_id,
        event_count=len(checkpoint.events),
        notification_count=len(checkpoint.notifications),
        last_event_type=last_event_type,
        last_response=checkpoint.final_response,
        finish_reason=checkpoint.finish_reason,
        interruption=checkpoint.interruption,
        diagnostic_trail=tuple(trail),
        workspace_path=checkpoint.workspace_path,
        tools=tuple(checkpoint.tools),
        plugins=tuple(checkpoint.plugins),
        recoveries=tuple(checkpoint.recoveries),
    )


def inspect_checkpoint(path: str | Path) -> SessionInspection:
    """Load and inspect a persisted SessionCheckpoint without starting a runtime."""
    return summarize_checkpoint(load_checkpoint(path))
