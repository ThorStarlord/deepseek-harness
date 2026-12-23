# Persistent supervision pack — verification record

Date: 2026-12-16.

## Pack checks

The Python suite passed with 18 tests:

```text
python -m unittest discover -s tests
Ran 18 tests in 8.417s
OK
```

`python -m py_compile report_intake.py tests/test_report_intake.py` also passed. The tests cover exact reads through three independent CLI invocations, relative roots, path escape and absolute-path rejection, changed-report detection for `read`, `check`, `handoff`, and `brief`, byte bounds, malformed pins, duplicate and missing catalog entries, binding validation, draft handoff fields, read-only behavior, summary sanitization including lone surrogates, pre-open path rechecking, the native input bound, brief source validation, stale source rejection, required source references, and the brief byte bound.

The example review (`fixtures/sample-review.md`, 661 bytes) was read exactly with SHA-256 `50f83fb674a795bc9f41257a21c528062054bc419a2a8cf08322e78f4910e9af`. The example developmental brief (`fixtures/sample-developmental-brief.md`, 1,954 bytes, SHA-256 `8bab03d55f99f29ce6a44282eb07c818dca3bca6d683fe1df628209b160ed371`) was validated against that approved source. The `handoff` command exited successfully and produced a draft only; it did not write the catalog, binding, fixture, or any Activity state.

## ECC-guided specialist review and corrections

A read-only ECC-guided specialist subagent read `apps/cli/config/examples/ecc-engineering/skills/ecc-security-review/SKILL.md` and reviewed this packet and the native handoff schema. This was an ECC-guided specialist contribution, not a DSH runtime Skill-provider load. It reported two low defects and acceptable limitations.

The two defects were corrected: `read_report` now re-resolves the approved relative path immediately before opening and rejects a changed location; `_safe_line` removes lone surrogate characters so approval input cannot cause an uncaught UTF-8 crash. The example catalog now places its approved root under `fixtures/`, outside the catalog's location, and SETUP.txt states that the catalog must be owner-controlled and outside every approved root. The tests include the path-recheck and surrogate cases. The review's remaining notes (catalog trust anchor, chat-command versus shell interface, and unbounded approval JSON) are documented limitations of the example, not authorization or verification claims.

## Actual owner-approved OhMyGame reports

A local catalog outside this checkout pinned the retained reports at:

- `OHMYGAME-PLAYTEST-LAST-PROGRESS.md`: 9,553 bytes, SHA-256 `50ea3912ce73c4ab46d426c599b9de1167d2d1ff757a7f6f998e78d6ba157e61`, revision `8704c6acba83`.
- `OHMYGAME-PLAYTEST-MOMENTS.md`: 10,004 bytes, SHA-256 `924624889caeefd24f9f98b24d4b4e0486eadcc2664cf787abce005c2b8570c4`, revision `d8f8c56511ce`.

`report_intake.py check` reported both as unchanged. The two generated handoff payloads were accepted by the native `createActivityHandoffDetailsSchema` in the candidate worktree. This validates their field structure and bounds; it does not establish independent verification or owner acceptance.

A compact developmental brief at `OHMYGAME-DEVELOPMENTAL-BRIEF.md` was written from those reports and validated with `report_intake.py brief --catalog ... --brief ...`. The command exited 0 and reported both sources unchanged at their approved revisions. The brief preserves the two accomplishments, the rationale, the unresolved route-coverage and local-only limits, the later baseline work that the older reports do not contain, the possible successor work, and the authority limits. Its verification establishes source identity and currentness only; it does not establish that the brief's judgments are correct or accepted.

## Native Activity use

The candidate home `H:\GithubRepositories\worktrees\adi-v1-20261212\gen5\superagent-home-20261215` was used as the isolated Activity writer. The SDK profile was driven from the candidate source checkout over stdio. Only native `/activity` commands were sent, so the control Session did not need a model turn.

- Created Activity `0361c3bd-ef0d-4792-a538-f01e36825459` (`OhMyGame experiential narrative supervision`).
- Recorded external handoff `bb55e4bb-2f74-41fd-a8b7-5a81fbdb3709` for the last-progress report.
- Recorded external handoff `f9eedd63-0f94-49b4-a09a-2145abd4d458` for the named-moments report.
- Linked the control Session `session-ohmygame-experiential-supervision` and the `omg-baseline-accept` Workspace to the Activity.

The `/activity open` result kept both records as user-supplied external reports, with the source reference, digest, artifact path, revision and recording Session. It explicitly stated that they were not imported native execution and had not been independently verified or accepted.

The optional Skill overlay composed successfully with `--profile web --dump-config`; the composition contained `persistent-supervision-skills` and the `persistent-supervision` filesystem provider. This proves configuration composition, not a live model's use of the Skill.

## Limits of this record

The pack's intake adapter is read-only and does not call DSH, so the `/activity handoff add` command remains a manual or supervised step. The native handoff records do not create responsibilities, grant authority, or count as verification. The standalone tests use a keyless model environment; no paid Agent or target Session was dispatched here. The optional Skill mount was verified at configuration composition, not through a live model invocation.

A prebuilt candidate CLI (`apps/cli/lib/bin.js`) misclassified an `/activity` probe as an ordinary prompt in this environment; the source launch recognized and executed the registered command correctly. Rebuild or run from source before relying on that built artifact for this pack. The probe wrote only a session header and no provider usage event.
