# Superagent Home local bundle — verification record

Date: 2026-12-18.

## Scope

This record covers the private local bundle `@local/dsh-superagent-home` in the
DSH repository and its installation into the current Host profile. It does not
claim an official published bundle, a shipped standard-preset change or a paid
model run.

## Package checks

```text
node --check memory.js
node --check activity-recall.js
node --check scripts/render-preset.mjs
node scripts/render-preset.mjs --check
node --test tests/memory.test.mjs tests/activity-recall.test.mjs tests/preset.test.mjs
npm test
```

`npm test` exited 0. The generator check passed, and the suite passed 16 tests:

- eight memory tests: bounded non-authoritative rendering, threat omission with
  visible notice and warning log, total cap, reserved file quotas, Session
  freezing across Agent recreation, a new snapshot for another Session, and an
  absent directory;
- five Activity tests: exact cwd roots from every linked Workspace, required
  explicit `activity_id`, rejection of an unlinked caller, rejection of the
  whole scope when any linked Workspace does not resolve, and failure when the
  Activity services are unavailable;
- three preset tests: package exports and bundle declaration, the generated
  preset's isolated query and recall rows, and the absence of checkout-local
  `file://` paths.

The icon parsed as XML at 325 bytes; both locale JSON files parsed; the package
declared `@local/dsh-superagent-home` version 0.1.0, `private: true` and
`dsh.bundle.patch: ./cordis.patch.yml`.

## Current Host installation

The current Host is the Web profile at `C:\Users\Admin\.dsh\profiles\web`
served on `127.0.0.1:3080`. Plugin Manager `install_bundle` was called with the
absolute bundle directory in the candidate worktree.

The successful result was:

```text
target: @local/dsh-superagent-home
version: 0.1.0
enabled: true
changed: true
application: applied
warnings: []
```

`list_bundles` then reported the bundle with `availability: profile`,
`installed: true`, `enabled: true`, `removable: true`, source
`link:H:\GithubRepositories\deepseek-harness\.worktrees\superagent-dev-working-20261202\apps\cli\config\examples\superagent-home`,
and row `preset-superagent-home`; it had no bundle error.
`list_plugins` showed `include:preset-superagent-home` with `fiberPhase:
active`. The profile `package.json` now contains the local dependency and the
bundle selection; the profile `cordis.patch.yml` was unchanged. The current
Host was not restarted.

Install note: the first target used the wrong drive letter and installed no
profile bundle. The resulting stray `node_modules` link was removed before the
successful install with the candidate worktree path.

## Bundle activation check

A separate keyless Web boot used a temporary `DSH_HOME`, an ephemeral
`127.0.0.1:0` listener, `--no-open`, the bundle's generated patch and a
temporary module-resolution link to the same package. This checked the package
subpath plugins rather than only the profile manifest. It observed:

```text
agentPresets.list: {"id":"superagent-home","name":"Superagent Home","description":"Developmental supervision with non-authoritative memory and Activity-scoped recall.","order":20}
tools: {"sessionSearch":true,"activitySessionSearch":true,"read":true,"skill":true,"rootSessionQueryOpenAt":"never"}
systemPrompt: {"memorySection":true,"memoryText":true}
```

The preset activated without a `broken` diagnostic. An Agent mounted with it
saw `session_search`, `activity_session_search`, `read` and `skill`; its
agent-scoped system prompt contained the `superagent:developmental-memory`
section and the temporary test memory text. The root host Session-query service
still reported `openAt: never`, while the preset-local isolated index supplied
the session tools. No model turn was run and no current-Host memory files were
modified.

## Limits

- Memory remains read-only and owner-edited; there is no write, proposal,
  acceptance or curation path.
- The preset roster is generated from the shipped standard preset. It must be
  regenerated when that roster changes; the generator check detects drift.
- The bundle is a private link package, not a published official bundle. The
  current profile depends on this candidate worktree path, so moving or deleting
  the checkout breaks the installation; reinstall from the new path.
- The current Host was not restarted. The profile manifest persists the
  dependency and selection, and a fresh-process activation check passed; a
  restart-time persistence check on the current Host remains for the owner to
  confirm.
- The bundle's files have not been visually inspected in a browser. The locale
  metadata, icon and package manifest were validated, and the live bundle row
  was active, but the Web display itself was not checked.
- The Activity tool requires an explicit saved Activity, a caller Session link,
  and resolvable links for every Workspace. It does not select an Activity,
  create root Sessions, search multiple Activities or widen ordinary
  `session_search`.
- The threat scan is a small heuristic guard, not a security boundary.
