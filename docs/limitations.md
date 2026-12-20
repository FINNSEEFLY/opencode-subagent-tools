# Limitations

Read these before you rely on the plugin for anything destructive. The tool contracts are in [reference](reference.md); this page covers what can go wrong and what to do about it.

## Discovery and status

- **Discovery can miss sessions.** The walk is bounded by the configured limits (see [configuration](configuration.md#limits)). OpenCode orders `session.list` by `time.updated`, so a child that updates between pages can move and be missed; `discoveryComplete` does not show it. Re-run discovery before you rely on a large set. An empty or partial result is not proof that no subagents exist; see [Discovery and pagination](reference.md#discovery-and-pagination).
- **Status can be stale.** `running` comes from live events and the session record. A resumed child can look finished if the server omits its busy/idle timestamps.
- **A finished child can still be working.** The execution can be idle while its own background job is still running; see [Statuses and activity](reference.md#statuses-and-activity) for the fields that show work in progress.
- **Background detection is live.** The plugin learns about background work from the `experimental.idle` hook, shell events, shell completion notices, and structured context probes in `activity`; terminal shell completion notices clear matching stored shell jobs without waiting for another idle snapshot. A job that started before the plugin loaded may not be visible until a later event or an `activity` probe. The idle hook is experimental; if it is unavailable, shell events still provide partial coverage, but image, video, subagent, and Code Mode jobs may be missed. Code Mode jobs are visible only through the idle hook; a context probe cannot see them. The hook has no timestamp, so the plugin stamps it locally; large clock skew can delay or drop a snapshot.
- **`subtreeActive` follows discovered rows.** Incomplete discovery can make it false when an active descendant is missing. `discoveryComplete` and the warning still apply.
- **Unknown activity is conservative.** `active` can be true for a session that is not actually running; the plugin prefers a false positive to claiming no work remains. See [activity](reference.md#activity) for probe rules.
- **Live state is not persisted.** After a restart, the plugin rediscovers sessions through `ctx.session.list` and infers status from `session.get`; live events fill it again.

## Reading sessions

- **Read tools can refuse sessions outside `readPolicy`.** See the [security model](security-model.md#read-policy) for policy values and which sessions each one allows.

## Activity

- **The text budget does not say which field was cut.** When the budget is exhausted, the output marks truncation but does not identify which field lost text; request only the fields you need. See [activity](reference.md#activity) for the budget order and truncation rules.
- **Background job details can be partial.** `backgroundJob.jobs` includes only details the plugin observed, and some jobs provide only `kinds`. See [Statuses and activity](reference.md#statuses-and-activity) for the job detail fields and display rules.
- **The snapshot can be partial.** Check `warning` before treating an empty section as data; see [activity](reference.md#activity) for failed-read, malformed-context, and probe rules.

## Send

- **Steer mode cannot move a blocking shell.** Delivery waits for the child's next model request, so a blocking shell delays it; see [send](reference.md#send).
- **`queued` can hide other queued prompts.** Because `queued` is inferred rather than read from a server queue, other queued prompts may be ahead of this message. See [send](reference.md#send).
- **`<subagent>` reports can be stale.** OpenCode sends a `<subagent>` report each time the child goes idle. A report can say `state="running"` and include `Background work still running` when the execution is idle but background work remains. Read the report; do not resume the child just to read its result.

## Nested subagents

- **Nested subagents may need an OpenCode setting.** Recent OpenCode releases create nested subagents by default; some builds default `experimental.subagent_depth` to `1`. Set it to at least `2` if nested subagents are disabled. This is an OpenCode setting, not a plugin option.

## Pagination and output

- **A cursor walk can hide new sessions.** New children launched after the walk started may not appear. See [Discovery and pagination](reference.md#discovery-and-pagination) for the cursor walk and how to refresh.
- **`list` rows are limited per page.** Use the cursor to page through the rest; see [list](reference.md#list) for the `limit` contract.

## Compatibility

- **A supported OpenCode release is required.** See the README for the minimum version. See [development](development.md#dependencies) for the required public plugin APIs and the `ctx.session.list` requirement.
- **No build step.** See [installation](installation.md#requirements).
