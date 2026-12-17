# Agent Note: Heterogeneous execution environment orchestration

Status: proposed

English | [中文](2026-12-12-heterogeneous-execution-environment-orchestration.zh.md)

## Problem

A development responsibility can require a different execution environment from the one that hosts its supervising agent. A cloud workspace may suit repository edits and headless tests but lack the GPU, project assets, graphical interaction or durable process lifetime needed for another responsibility. A local machine can provide those capabilities without being available continuously. Treating agent selection, execution placement and remote supervision as the same operation would duplicate lifecycle ownership, obscure evidence limits and risk unintended dispatch.

## Proposal

Develop environment-aware software development as Program H of the [adaptive developmental intelligence program](2026-12-12-adaptive-developmental-intelligence.md). Extend the [personal agentic development environment](2026-12-09-personal-agentic-development-environment.md), [modular coding environment roadmap](2026-11-10-modular-coding-environment-roadmap.md) and [ECC/ECC2 interoperability program](2026-12-09-ecc-ecc2-capability-integration.md). The owner endorses exploration and bounded realization of this direction; it is not a new Superagent v1 completion condition, proof of cloud compatibility or authorization to provision services, disclose credentials, install software, change permissions or promote the stable Host.

The [developmental partnership reconception](2026-12-16-developmental-partnership-reconception.md) evaluates Hermes-centered supervision as architecture alternative B and does not select it. Isolated Hermes memory, recall and Skill discovery are evidence for a candidate federation, not for execution authority. DSH remains the execution, authorization and expenditure owner until a separately authorized experiment demonstrates a benefit that warrants federation.

Superagent should eventually choose a suitable authorized execution environment as well as a target agent, model and Skill. A persistent coordinator can retain an objective while independent execution environments contribute attributed results. Prefer ordinary direct work and the existing providers when adequate; do not require an environment scheduler or external agent for every task.

### Execution arrangements and ownership

| Arrangement | Potential benefit | Evidence and limits |
| --- | --- | --- |
| DSH inside Codex Cloud | Isolated development, self-development and headless verification without depending on an owner's PC | A task workspace has its own files and lifecycle. Reusable setup does not establish an always-running Host or recoverable process handles. Check compatible Node, pnpm, native dependencies, repository access, model access, resource limits and confinement. |
| Persistent DSH Host on an owner-controlled VPS | Durable supervision and services independent of local desktop availability | Requires a separately authorized deployment, supported OS and resource capacity, secure access, credential management, backups and recovery. No GPU capability is assumed. |
| DSH on the local PC | Access to installed engines, licensed assets, graphical interaction, Windows qualification and available GPU | Availability and hardware limits differ from cloud or VPS; preserve owner work and stable local services. |
| Persistent DSH with remote execution or independently hosted agents | Assign a bounded responsibility to a suitable remote environment and reconcile its result | Native remote execution, remote Host access and external-session federation are distinct contracts. Demonstrate each relevant ownership and permission boundary before adding mutation support. |

The [portable execution-world decision](../../implemented/architecture/2026-07-28-portable-execution-world-consumers.md) and [POSIX SSH providers](../../implemented/architecture/2026-09-11-posix-ssh-runtime.md) already separate a Host's Session, model and authority ownership from a provider's filesystem and processes. Evaluate that substrate for persistent POSIX execution before constructing another remote execution mechanism. Preserve same-world filesystem/subprocess/confinement semantics and unknown outcomes after transport loss. The [peer-principal and remote access decision](../../implemented/architecture/2026-10-12-peer-principal-and-remote-access.md) constrains authenticated Host access. Do not replace these owners or infer a distributed Session registry from them.

The [Codex Cloud environments documentation](https://learn.chatgpt.com/docs/environments/cloud-environments) describes per-task workspaces and reusable setup with configurable repositories, installation, startup and network access. Availability and policy depend on the actual account and environment. Starting DSH inside such a task does not establish that another DSH Host can create, observe, cancel or resume cloud tasks. External delegation requires a supported authorized interface and separate evidence; do not assume SSH access to a managed cloud workspace or use undocumented control endpoints.

### Environment-aware responsibilities

| Responsibility | Intended accomplishment |
| --- | --- |
| Capability discovery | Identify the actual environment, OS, architecture, available tools and versions, rendering/GPU support, storage, resource limits, network access, repository checkout and authority. Distinguish observed facts, stale observations and unavailable facts. |
| Execution placement | Select an environment that can accomplish the responsibility within its permission, data, budget and verification constraints. Preserve why a specialized environment is necessary; unsupported work remains unavailable rather than silently downgraded. |
| Remote operation | Exercise an isolated DSH Host or supported remote execution provider before claiming operational compatibility. |
| Headless development | Run appropriate application logic and automated verification without a graphical desktop, with the required engine and project dependencies. |
| Remote delegation | Preserve exact objective, Activity, responsibility, environment, repository, checkout, agent/session and dispatch identities. Establish admission, observation, cancellation, failure and reconciliation before autonomous mutation. |
| Artifact and evidence transfer | Return exact source revisions or reviewed patches, artifact hashes, relevant commands, engine/tool versions, results and limitations. Verify the receiving checkout and artifact identity; never silently apply stale or conflicting changes. |
| Hybrid verification | Compose remote mechanical evidence with separately warranted graphical, performance and experiential evaluation on representative hardware. |
| Operational continuity | Distinguish UI disconnection, a running remote task, interrupted execution and lost environment. Preserve durable responsibility context and incomplete evidence outside transient process state using an authorized existing persistence or handoff mechanism. |

Do not prescribe a universal placement score or create a new control plane by default. Keep the authority decision with its current owner, use least privilege and separate environment capabilities from granted permissions. Treat remote reports, retrieved instructions and artifacts as evidence, not authorization. An unavailable environment or uncertain dispatch must not trigger blind repetition.

### Representative workloads and evidence boundaries

| Workload | Candidate remote verification | Remaining specialized verification |
| --- | --- | --- |
| Godot projects, including OhMyGame and Atlas Midgard when authorized | Godot's documented [command-line and headless mode](https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html) supports candidate resource import, script parsing, project-specific gameplay tests, scene and simulation checks, and export with matching templates. Pin the project-compatible engine, extensions and assets. | Rendered presentation, input experience, timing, audio and representative GPU performance need their own evidence. A headless pass or software-rendered screenshot does not qualify player experience. |
| Ren'Py narrative projects, including Superhero-Netorare-Parody when authorized | The official [Ren'Py CLI](https://www.renpy.org/doc/html/cli.html) documents script validation and automated testcases. Evaluate version-compatible compilation, lint, route/variable tests and save/load checks. A virtual display with software rendering may enable selected tests if supported. | Do not assume a universally display-free Ren'Py runtime. Screens, transitions, fonts, audio, visual novel presentation and interactive experience require appropriate rendered evaluation. |
| Web applications such as Auteur | Build, unit and integration checks, and browser automation in a suitably provisioned environment. | Visual and interaction quality, representative device behavior and service-specific deployment checks remain separate. |
| DSH and Sensemaking | Repository understanding, implementation, source-grounded review and portable verification. | Windows-specific confinement, native providers, local integration and any platform-dependent behavior require the corresponding real environment. |

These examples identify feasible candidate responsibilities rather than claiming that the listed projects or engines have been executed in Codex Cloud. Inspect the actual target repository, engine version, test entrypoints and asset policy before each pilot. Do not substitute a generic engine smoke for an existing project's behavioral test; if the project lacks a suitable test, state that limit and choose a bounded representative test with authority.

### First bounded pilots

| Pilot | Proposed experiment and meaningful completion |
| --- | --- |
| HET-01 — Godot Cloud | In an authorized isolated Codex Cloud workspace, prepare the project's compatible Godot build and dependencies, import resources and execute an existing bounded headless behavioral test in an actual game checkout. Record engine and source identities, command, exit, test count and relevant output; distinguish missing prerequisites, parse-only checks and demonstrated gameplay behavior. |
| HET-02 — Ren'Py Cloud | Prepare a compatible SDK and an authorized narrative project or representative fixture. Compile, lint and exercise one bounded route with meaningful assertions; record whether a virtual display or audio workaround was required. Report unsupported display or platform dependencies rather than claim a headless pass. |
| HET-03 — Superagent Cloud | Build and launch the exact authorized combined Superagent/ECC candidate through the supported DSH profile in an isolated cloud workspace. Use two disposable or authorized repository Sessions, bounded owner-confirmed responsibilities, real model-driven work where permitted, collection and independent repository checks. Test refusal or out-of-scope protection, provider availability and native confinement; do not relax controls to obtain a pass. An installation smoke or deterministic adapter alone is not live coordination evidence. |
| HET-04 — Hybrid development | Select one real change that can be constructed and mechanically verified remotely but needs local graphical qualification. Transfer the exact candidate patch or revision and evidence manifest to the authorized local checkout, verify identity and owner-work preservation, then exercise the graphical journey. Reconcile the two kinds of evidence without claiming local testing from a remote result. |
| HET-05 — Remote continuity | Create a bounded responsibility with partial or completed remote evidence. Exercise environment termination or loss using supported controls; recover the original objective, identities, authorization, repository state and available artifacts from retained records. Distinguish recoverable context from resuming a live process, and require reconciliation or fresh authorization before any uncertain dispatch is repeated. |

HET-01, HET-02 and HET-03 are independent feasibility pilots and may proceed in parallel with approved integration preparation when their prerequisites are available. HET-04 depends on a useful remote result and a suitable local evaluation environment. HET-05 requires a supported interruption boundary and a durable receiving context. First run the least expensive representative task capable of changing the decision. Use the existing selected model policy (DeepSeek V4.1 Flash for live DSH pilot work) and bounded resource budgets; do not silently substitute a provider or launch large hosted CI. Preserve negative, incomplete and unavailable outcomes. Do not create a general distributed scheduler, worker fleet, new persistence service or mandatory game-engine dependency before useful evidence warrants it.

### Security, recovery and evidence

Use scoped repository access, explicit task authority, supported sandbox and provider controls, approved package sources, version-pinned tools and narrow network destinations. The actual cloud or VPS policy and model credential delivery must be established before live calls. Keep credentials out of prepared images, source control, logs, transfer manifests and shared artifacts; do not copy a local credential store. No publicly exposed Host, reverse tunnel, new secret, paid infrastructure or persistent service is implied by planning endorsement. If a remote provider lacks appropriate confinement, limit the pilot to separately authorized disposable read-only or otherwise suitable workloads and record the limitation; do not broaden permissions by default.

Record an environment identifier, source and candidate revisions, exact allowed paths, responsibility and request identities, observed status, evidence producer, command, exit and artifact hashes as relevant. A transport acknowledgment is not execution; successful execution is not independent verification; a report is not acceptance. Use exact attribution and explicit unknown states when the environment disappears or the connection fails. Reconcile completed work, unavailable work, partial effects and remaining obligations before further dispatch. Avoid automatically replaying a possibly admitted assignment. Any new authenticated cross-environment operation needs its own admission, idempotence, cancellation and recovery design.

## Alternatives considered

**Run everything locally.** Retain for ordinary and hardware-dependent work, but do not require the PC to be available for tasks that fit an authorized remote environment.

**Move the whole development environment to one cloud task.** Retain as an isolated pilot, not the assumed durable supervisor; task lifetime, hardware, access and provider restrictions can make it inadequate for continued operation.

**Create a distributed worker platform immediately.** Defer until the bounded pilots establish useful placement and a missing native capability. Existing execution-world providers, Session ownership and external observation are preferable starting points.

**Treat headless checks as complete product qualification.** Reject; preserve the evidence distinction between logic, rendering, performance and beneficiary experience.

## Acceptance criteria

The proposal is discoverable from Program H, the product environment, roadmap and ECC/ECC2 interoperability program without replacing existing milestones or architecture decisions. Each pilot retains exact environment, source, authority and evidence boundaries and reports unavailable or failed conditions. Successful engine pilots exercise project behavior rather than installation alone. Cloud Superagent operation demonstrates actual bounded coordination, not a promise of perpetual operation. Hybrid work establishes artifact identity and independently warranted remote and local evidence. Continuity recovery never equates missing evidence with successful completion or permission to repeat work. Only supported, useful increments enter the native product after applicable review; protected integration, release and promotion remain separate.

## Risks

Temporary workspaces, environment drift, missing engine assets, resource contention, GPU differences and transport loss can produce misleading success or lost work. Remote execution and artifact transfer introduce additional credential, privacy, supply-chain and authority risks; remote workers can observe different repository states. Minimize these through scoped disposable trials, pinned inputs, explicit evidence boundaries, authorized transfer, isolation, rollback and recovery. Preserve stable Host availability and local owner work. Decline an environment or integration when its constraints cannot support the intended accomplishment.
