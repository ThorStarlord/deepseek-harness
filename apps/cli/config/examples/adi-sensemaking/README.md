# Pinned Sensemaking Skills (opt-in example)

An optional overlay that mounts the canonical Sensemaking Skills snapshot as a DSH
Skill provider without changing any default profile.

- Snapshot: `ThorStarlord/sensemaking-skills` commit
  `cd76840b46f03c775bd6ca66dc783921233c7002` (MIT).
- Provider: `@deepseek-ai/dsh-skill-filesystem` named `sensemaking`, with
  `includeDefaultRoots: false` and one custom root.
- Enable by setting `DSH_SENSEMAKING_SKILLS` to the snapshot's absolute `skills`
  directory and launching with `--patch .../sensemaking.patch.yml`.
- Remove the patch to disable. No profile, Session or credential state changes.

## Precedence

A custom root has rank 300, below project roots (100, 200) and the preset's
user roots (500) for global reads. The registry merges the global layer first and
then scope layers, so a preset-scoped `skill-filesystem` provider still shadows
this provider for the same Skill name in an Agent-scoped read
(`packages/skill/skill/src/index.ts:551-582`).

Consequences:

- Ordinary global lookups resolve the pinned snapshot for its names.
- `/activity assess` resolves Skills with `scope: agent`; to make it run the
  pinned `using-sensemaking`, create the assessment Session in a Workspace whose
  `.agents/skills` contains the pinned Skills (project-agents rank 200), as
  described in the mission record `70-pinned-assessment-and-pin-authority.md`.

## Verify

```sh
node .probe-sensemaking.mts   # local diagnostic used during development; not shipped
```

Live verification from the mission record: the episode digest of
`using-sensemaking` matched the pinned 149-line body
(`b70735e5ccf913fe073e9fe8d78d6cdb33ea970d0e00e1915ca91d978ded337a`), not the
installed 837-line copy.

## Limits

- The Skills are not vendored here; the snapshot must exist on disk.
- The installed user root still holds divergent copies; re-pinning it is a
  separate owner decision.
- Product-level provider selection for `/activity assess` is unresolved.
