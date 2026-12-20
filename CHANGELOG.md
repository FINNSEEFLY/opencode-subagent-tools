# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.3.0 - 2026-12-21

### Added

- `activity` tool: a bounded, section-selected snapshot of one session. `maxChars` defaults to 4000 and accepts 200 to 12000. `include` accepts `state`, `background`, `pendingPermissions`, `toolCalls`, `lastText`, `lastError`, and `compactionSummary`. The `toolCalls` query selects calls by `scope`, `ids`, `name`, and `statuses`, applies `limit`, and projects `input`, `output`, `error`, and `metadata` fields without changing selection. Tool calls carry `id`, timestamps, durations, structured errors, file outputs, and metadata. `pendingPermissions` returns structured requests with resources, metadata, message, and source; `lastError` is structured; `backgroundJob` includes known job details. `toolCalls`, `lastText`, and `lastError` read messages after the latest completed compaction; `compactionSummary` comes from that compaction when it has a summary. Text output normalizes and escapes the session heading and pending-permission fields.
- Background job details (`jobs`) in `backgroundJob` output for `list`, `usage`, `activity`, and `send` when the idle hook or shell event provides them.
- Background shell jobs clear when a terminal shell completion notice arrives, without waiting for another idle snapshot. Stale shell jobs do not keep `list`, `usage`, or `activity` reporting background work, `active: true`, or a lagging usage marker.
- `send` tool: `mode` selects `"steer"`, `"queue"`, or `"context"`. The default mode is `"steer"`. Its description names its job: sending an instruction, correction, or follow-up to an existing child, and warns against calling the built-in `subagent` tool with its `sessionID` for this, because it also steers a running child but requires an agent and has no queue, context, or resume:false mode. Non-boolean `resume` and non-string `text` or `description` are rejected with `Tool.Error`.
- `readPolicy` option: `"none"`, `"descendants"`, or `"all"`. The default is `"descendants"`.

### Changed

- Reads default to the caller's subtree. `readPolicy: "all"` restores the old unrestricted reads.
- The namespace description is `Inspect and message subagent sessions. Use send to steer, correct, or follow up with an already-launched subagent.`
- The bundled `subagent-tools` skill description names when to use it: launching a subagent, sending a message or follow-up to an existing child, managing child or descendant sessions, stuck or expensive children, and `<subagent>` reports. The skill body contrasts `send` with the built-in `subagent` tool.
- The `ctx.session.list` compatibility error points to the README instead of naming a fixed OpenCode version.
- Requires OpenCode 2.4.6+.
- Tested against `@opencode/plugin` 2.6.1.

### Fixed

- `list` rejects a non-integer or out-of-range `limit` with `Tool.Error` instead of clamping it, matching the documented input contract.
- `list` text ages show days (`d`) after 24 hours instead of a running hour count.
- `usage` normalizes `parentID`, omits it when invalid, and escapes it in text output.
- `usage` rejects a non-boolean `includeDescendants` with `Tool.Error` instead of treating it as `false`.
- `discoveryComplete` stays `true` when discovery finds exactly `maxDiscoveryNodes` nodes; it is `false` only when more nodes remain.

### Removed

- `cancel` and `cancel_descendants` tools and their docs. Use OpenCode's built-in `opencode.session.interrupt` tool to stop sessions.
- `steer`, `queue`, and `context` tools and their docs; `send` replaces them.

### Migration

- `cancel` and `cancel_descendants` → OpenCode's built-in `opencode.session.interrupt`. It interrupts the session, cancels its background jobs, and stops its subagent subtree.
- `steer` → `send({ mode: "steer" })`.
- `queue` → `send({ mode: "queue" })`.
- `context` → `send({ mode: "context" })`.
- `readPolicy: "all"` restores old reads. The default `"descendants"` limits reads to the caller's subtree.
- `readPolicy: "none"` disables `list`, `usage`, and `activity`.

## 0.2.2 - 2026-11-25

### Added

- Background video jobs (`video`) are reported in `backgroundJob.kinds` and count as active work. OpenCode 2.4.0+ reports them through the `experimental.idle` hook; older versions never send this kind.

### Changed

- Tested against `@opencode/plugin` 2.4.1.

### Fixed

- Background probes recognize the current `generate_image` tool name and the older `experimental_image_generate` name.

## 0.2.1 - 2026-11-18

### Added

- Code Mode background jobs (`codemode`) are reported in `backgroundJob.kinds` and count as active work. OpenCode 2.3.1+ reports them through the `experimental.idle` hook; older versions never send this kind.

### Changed

- Tested against `@opencode/plugin` 2.3.2.

### Fixed

- A Code Mode idle item no longer falls into the unknown-kind path and marks its owner `stateUnknown`.

## 0.2.0 - 2026-11-17

### Added

- Background subagent activity tracking: the experimental idle hook, shell events, structured context probes, and a bounded background-job store. The hook is disposed on cleanup; `session.deleted` clears live and background state.
- `list`: `active`, `subtreeActive`, `activeDescendants`, `backgroundJob`, `activeCount`, `subtreeActiveCount`, and the `active`/`subtreeActive` filters. `status` remains execution-oriented; use `active` and `subtreeActive` for work that is still in progress.
- `usage`: `active`, optional `subtreeActive` with `includeDescendants`, `backgroundJob`, and background-aware lag flags.
- `cancel`: `active`, `backgroundJob`, an on-demand probe for idle/terminal targets, and `mayRemain`/`stateUnknown`.
- `cancel_descendants`: `activeCount`, `subtreeActiveCount`, `backgroundJobCount`, `backgroundJobMayRemain`, and per-target background jobs.
- `queue`: `queued`; `steer`, `queue`, and `context`: `active` and `backgroundJob`. `queue` waits for the current execution, not background jobs, which continue in parallel.

### Changed

- Requires OpenCode 2.3.0+.
- `usageMayLag` covers active sessions with background work, not only running/unknown executions.

### Fixed

- An idle event no longer overrides a known terminal status.
- `cancel` no longer prints only "no interrupt was needed" when an idle target owns background work.
- `cancel_descendants` reports idle background jobs instead of returning an unqualified "No running subagents".

## 0.1.0 - 2026-11-07

### Added

- Initial release of the `subagent-tools` OpenCode plugin.
- Seven tools under the default `subagent` namespace:
  - `subagent_list` — list subagent sessions, filter by status, and page through results.
  - `subagent_usage` — read cost, tokens, current context, and optional descendant totals for any session.
  - `subagent_cancel` — stop one session with a soft interrupt.
  - `subagent_cancel_descendants` — stop the caller's running descendants in batches.
  - `subagent_steer` — send an instruction at the target session's next model request.
  - `subagent_queue` — queue a message as the next independent turn.
  - `subagent_context` — inject a synthetic context message without starting a turn.
- Options: `namespace`, `enforcePermissions`, `sessionControlPolicy`, `allowedOutputFormats`, `registerSkill`, and `limits` for discovery, list size, cancellation batch, and text length.
- Permission action `subagent.control` for mutations; `list` and `usage` are read-only. `cancel_descendants` checks the whole batch in one permission request.
- Per-call text or JSON output when both formats are allowed; `list`, `usage`, and `cancel_descendants` default to JSON. Set `allowedOutputFormats` to one format to omit the per-call choice.
- Discovery through `ctx.session.list`; requires OpenCode 2.2.5+. Tested against `@opencode/plugin` 2.2.5.
- Input validation for session IDs and text lengths.
- Bundled `SKILL.md` skill with operational guidance.
- Bun test suite, lint, typecheck, and CI scripts.
