# Persistent supervision example pack

This default-off pack reconstructs the first reversible increment described in DeepSeek Harness issue #97 and PR #83: bounded read-only report intake, a portable supervision Skill, and draft-only native Activity handoffs. It installs no runtime, credential, profile default, or authority.

## Files

| Path | Role |
| --- | --- |
| `report_intake.py` | Read-only adapter over an explicitly approved program catalog; verifies SHA-256 pins and prints draft handoffs. |
| `program-catalog.example.json` | Example catalog with an approved program root, report pin, source revision, and byte bound. |
| `report-binding.example.json` | Example binding of an approved report to an Activity id; replace the placeholder Activity id before use. |
| `supervision.patch.yml` | Optional DSH filesystem-provider overlay for the Skill. |
| `skills/persistent-developmental-supervision/SKILL.md` | Portable supervision practice for recovering reports, selecting responsibilities, and preserving native authority. |
| `fixtures/sample-review.md` | Small historical report fixture used by the tests. |
| `tests/test_report_intake.py` | Standalone Python tests. |
| `VERIFICATION.md` | Commands and observed results from this construction. |

## Report intake

The program catalog is the approval boundary. For each program it names a root directory and a bounded set of report paths. A report entry must be pinned to one SHA-256 digest and byte count. The adapter resolves every report inside the approved root, reads at most `maxBytes + 1` bytes, and rejects absolute paths, path escapes, missing files, oversized files, malformed pins, duplicate identifiers, and changed reports.

```powershell
$pack = Join-Path (Get-Location) "apps/cli/config/examples/persistent-supervision"
python (Join-Path $pack "report_intake.py") inspect --catalog (Join-Path $pack "program-catalog.example.json")
python (Join-Path $pack "report_intake.py") read --catalog (Join-Path $pack "program-catalog.example.json") --report example/sample-review
python (Join-Path $pack "report_intake.py") check --catalog (Join-Path $pack "program-catalog.example.json")
```

`read` writes the exact approved report bytes to stdout and a verification line to stderr. Add `--json` for metadata and text in one JSON value. A report that no longer matches its pin makes `read`, `check`, and `handoff` fail; `check` also reports the current digest and byte count. The adapter never changes the catalog or report. A person who accepts a correction must update the pin explicitly.

To bind a local program, copy the catalog shape to a location outside the pack and replace the example root, report path, revision, digest, and byte count. Keep the catalog outside every approved program root and writable only by the owner: a producer that can rewrite the catalog can replace its pins or roots and defeat the approval boundary. The approved root can be absolute or relative to the catalog file. Do not point a root at an unreviewed or mutable external directory, and do not remove pins to make a read succeed. Before each read, the adapter re-resolves the approved relative path and checks that it still resolves to the approved location inside the root; this narrows a swap between catalog load and read, though an operating system without component-level no-follow opens cannot eliminate that race.

## Draft handoff

The adapter prints a native `/activity handoff add` command; it does not run it.

```powershell
python (Join-Path $pack "report_intake.py") handoff `
  --catalog (Join-Path $pack "program-catalog.example.json") `
  --binding (Join-Path $pack "report-binding.example.json")
```

The generated JSON uses only the native handoff fields (`source`, `summary`, `sourceReference`, `artifacts`). It is bounded to the native command's 16,384-byte input and stays a draft. Recording it is a separate, explicit owner/supervisor action in an existing Activity. The record stores source attribution; it does not import a transcript, verify the report, accept a responsibility, or start work.

## Optional Skill overlay

The Skill can be loaded without changing a default profile. Set the environment variable to the absolute `skills` directory, then load the overlay with the normal profile launcher.

```powershell
$env:DSH_PERSISTENT_SUPERVISION_SKILLS = (Resolve-Path (Join-Path $pack "skills")).Path
dsh --profile web --patch (Join-Path $pack "supervision.patch.yml") --dump-config
dsh --profile web --patch (Join-Path $pack "supervision.patch.yml")
```

The overlay adds one `@deepseek-ai/dsh-skill-filesystem` provider and no other service. The Skill is advice; native Session, Workspace, Activity, permission, and owner-confirmation mechanisms retain authority.

## Tests and boundaries

Run the standalone suite with:

```powershell
python -m unittest discover -s $pack/tests -v
```

The adapter has no network, credential, shell, or write operation. It does not create or update Activities, accept owner decisions, enforce a resource envelope, or read reports outside the supplied catalog. The Skill does not authorize dispatch, merge, publication, installation, or paid execution. The pack is an opt-in example, not a new control plane or a default profile.
