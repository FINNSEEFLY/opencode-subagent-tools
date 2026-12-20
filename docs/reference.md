# Tool reference

The plugin registers four tools under a namespace. With the default namespace `subagent`, the names are `subagent_list`, `subagent_usage`, `subagent_activity`, and `subagent_send`.

The prefix follows the plugin's `namespace` option. OpenCode normalizes unsupported characters in names and namespaces to `_`. In Code Mode, call the same tools as `tools.subagent.list`, `tools.subagent.usage`, and so on; the namespace separator is `.` instead of `_`.

Inputs marked `?` are optional.

- When `allowedOutputFormats` allows both formats (the default), every tool accepts `format`; see [Text vs JSON](#text-vs-json).
- Read tools follow `readPolicy`; mutations follow `sessionControlPolicy`. See the [security model](security-model.md).
- For operational guidance, see the bundled `SKILL.md`.

## list

List discovered sessions in a subtree, newest launch first. Read-only.

### Inputs

| Name | Type | Default | Notes |
| --- | --- | --- | --- |
| `parentID` | string? | caller | Subtree root. |
| `statuses` | string[]? | all five | Execution statuses: `running`, `stopped`, `failed`, `finished`, or `unknown`. |
| `active` | boolean? | — | Filter on the session's own activity. Omit to include both active and inactive rows. |
| `subtreeActive` | boolean? | — | Filter on the session or any discovered descendant. Omit to include both. |
| `limit` | integer? | `maxListRows` | 1 to `maxListRows`; see [limits](configuration.md#limits) for the configured default. |
| `cursor` | string? | — | From a previous `list` call; pass it back unchanged. See [Discovery and pagination](#discovery-and-pagination). |
| `format` | string? | `json` | `text` or `json` when both formats are allowed. |

### Output

Text output is one row per session plus summary and warning lines. JSON output contains:

- `root` — subtree root: the caller or `parentID`.
- `statuses` — applied execution-status filter.
- `discoveryComplete`, `known`, `activeCount`, `subtreeActiveCount`, `matching`, `window`, `remaining`, `remainingPages`, `cursor?`, `counts` — discovery and pagination fields; see [Discovery and pagination](#discovery-and-pagination).
- `warning?` — set when discovery was incomplete.
- `rows[]` — one entry per session:
  - `id`, `parentID?`, `agent?`, `title?`, `titleTruncated?` (true when the title was truncated).
  - `status`, `active`, `subtreeActive`, `activeDescendants?`, `backgroundJob?`, and `usageMayLag?` — see [Statuses and activity](#statuses-and-activity).
  - `ageSeconds?` (omitted when the launch time is unknown), `launchedAt`.
  - `usage?` — `costUSD?`, `tokens?`, and `tokensUsed?` when the server provides them.

Text output adds `active` or `subtree` markers, `background=<kinds>`, `descendants=active`, and `usage=lagging` when relevant. `age` uses compact units (`45s`, `12m`, `3h`, `2d`).

### Errors and edge cases

- A malformed or unreadable `parentID` returns `Tool.Error`.
- A `parentID` outside `readPolicy` returns `Tool.Error`. Under the default `"descendants"`, the root must be the caller or a descendant.
- With `readPolicy: "none"`, `list` fails before discovery, including when `parentID` is omitted.
- If the caller is unknown and `parentID` is omitted, the tool returns `Tool.Error`.
- An invalid `cursor`, a non-boolean `active` or `subtreeActive`, a non-array, empty, or invalid `statuses` value, or a non-integer or out-of-range `limit` returns `Tool.Error`.

## usage

Read cost, tokens, current context, status, and activity for a session. Read-only.

### Inputs

| Name | Type | Default | Notes |
| --- | --- | --- | --- |
| `sessionID` | string | — | Required. |
| `includeDescendants` | boolean? | `false` | Adds `tree` totals for the target and its descendants. |
| `format` | string? | `json` | `text` or `json` when both formats are allowed. |

### Output

Text output is a summary. JSON output contains:

- `sessionID`, `parentID?` — `parentID` is omitted when missing or invalid.
- `status`, `active`, `subtreeActive?`, `backgroundJob?`, and `usageMayLag?` — see [Statuses and activity](#statuses-and-activity). `subtreeActive?` is present only with `includeDescendants: true`.
- `costUSD?`, `tokens?`, `tokensUsed?`, `contextTokens?`, and `tree?` — see [Context vs cumulative usage](#context-vs-cumulative-usage).
- `lastRequest?` — `input`, `output`, `reasoning`, `cacheRead`, `cacheWrite`, and `total` for the current-context step.
- `contextLimit?` — when the session's model and its catalog context limit are available.
- `contextPercent?` — when both `contextLimit` and `contextTokens` are available.
- `model?` — `id?`, `providerID?`, and `variant?` when known.
- `warning?` — set when context or discovery could not be read.

### Errors and edge cases

- An unknown or malformed session returns `Tool.Error`.
- A target outside `readPolicy` returns `Tool.Error`.
- A non-boolean `includeDescendants` returns `Tool.Error`.

## activity

Read a bounded snapshot of one session. The tool returns only the sections named in `include`. Read-only.

### Inputs

| Name | Type | Default | Notes |
| --- | --- | --- | --- |
| `sessionID` | string | — | Required. |
| `include` | string[] | — | Required. Section names to return. See the table below. |
| `toolCalls` | object? | — | Query for `toolCalls`. |
| `maxChars` | integer? | `4000` | Total text budget from 200 to 12000. |
| `format` | string? | `text` | `text` or `json` when both formats are allowed. |

To include tool-call inputs, use `include: ["toolCalls"]` with `toolCalls.fields: ["input"]`.

`include` values:

| Value | Output |
| --- | --- |
| `state` | `status`, optional `outcome`, `active` |
| `background` | optional `backgroundJob`; see [Statuses and activity](#statuses-and-activity) |
| `pendingPermissions` | `pendingPermissions`; `[]` when no requests are pending |
| `toolCalls` | `toolCalls`; selected and projected by the query |
| `lastText` | optional `lastText` |
| `lastError` | optional `lastError`; structured assistant or tool error |
| `compactionSummary` | optional `compactionSummary` |

The order of `include` values does not affect the output order.

`toolCalls` query:

| Name | Type | Default | Notes |
| --- | --- | --- | --- |
| `scope` | string? | `"active"` | `"active"` keeps streaming/running; `"recent"` and `"all"` keep any status. |
| `fields` | string[]? | `[]` | Adds `input`, `output`, `error`, `metadata`; does not change selection. |
| `limit` | integer? | `10` for active/recent, `100` for all | Newest matching calls to keep, from 1 to 100. |
| `ids` | string[]? | — | Exact tool call IDs; unknown IDs are listed in `warning` when the transcript was read. |
| `name` | string? | — | Exact tool name. |
| `statuses` | string[]? | — | Statuses to keep: `streaming`, `running`, `completed`, `error`. |

Selection starts with all tool calls in the transcript, applies `ids`, `name`, and `statuses` (AND), applies `scope`, keeps the newest `limit`, and returns the remaining calls oldest first. `omittedToolCalls` reports how many matching calls were left out by `limit`. A `scope: "active"` pool intersected with a conflicting `statuses` filter is empty. `recent` and `all` both keep any status; they differ only in the default `limit`. When the `toolCalls` object is omitted with the section requested, it defaults to `{ scope: "active", fields: [] }`.

### Output

Text output prints only the requested sections. JSON output contains:

- `sessionID` — always present.
- `status`, `outcome?`, `active` — with `state`; see [Statuses and activity](#statuses-and-activity). `outcome` is `interrupted`, `failed`, or `succeeded`, and is present only when it matches the terminal `status` (`stopped`, `failed`, or `finished`).
- `backgroundJob?` — with `background`; see [Statuses and activity](#statuses-and-activity).
- `pendingPermissions?` — with `pendingPermissions`: one entry per pending request with `id`, `action`, `resources`, optional `metadata` (compact JSON), optional `message`, and optional `source` with `messageID` and `toolCallID`.
- `toolCalls?` — with `toolCalls`: selected calls oldest first. Structural fields: `id`, `name`, `status` (`streaming`, `running`, `completed`, or `error`), optional `executed`, `createdAt`, `ranAt`, `completedAt`, `runningForMs`, and `durationMs`. Timestamps are epoch milliseconds from the tool part; `runningForMs` is present only for streaming/running calls with `ranAt`; `durationMs` is present only for completed/error calls with both `ranAt` and `completedAt`. `fields` selects the remaining fields:
  - `input` — collapsed streaming input for `streaming` calls and compact JSON for other statuses; an absent or empty input string is omitted, while `{}` is returned as `"{}"`.
  - `output` — for `completed`/`error` calls only: `text` joins non-empty text parts with `\n\n`; `files` lists `uri`, `mime`, and optional `name`; omitted when neither exists.
  - `error` — for `error` calls only: `type`, `message`, optional `status`, `responseBody`, and `retryAfterMs`. `message` and `responseBody` may be cut by `maxChars`; `type`, `status`, and `retryAfterMs` are structural.
  - `metadata` — compact JSON from the tool part and may be cut by `maxChars`; in text output it renders as a `metadata: <json>` segment.
- `omittedToolCalls?` — matching calls left out by `limit`; a structural limit, not `truncated`.
- `lastText?` — latest assistant text.
- `lastError?` — newest assistant or tool error: `type`, `message`, optional `status`, `responseBody`, and `retryAfterMs`; `source` is `assistant` or `tool`, with `toolID` and `toolName` for tool errors.
- `compactionSummary?` — latest completed compaction's summary.
- `scope?` — `"since-last-compaction"` when any transcript section was requested: `toolCalls`, `lastText`, `lastError`, or `compactionSummary`.
- `truncated?` — `true` when `maxChars` cut a text field or omitted a field because the budget was exhausted.
- `warning?` — set when a transcript or permission read fails, context is non-array or malformed, or requested tool call IDs are unknown; see the rules below.

Rules:

- A field is present only when its section was requested and data exists, except requested arrays: `pendingPermissions` and `toolCalls` return `[]` when the read succeeded and found no data.
- A failed transcript or permission read omits the affected fields and adds `warning`; a failed read never returns `[]`. A failed background probe sets `active: true` for `state` and reports `stateUnknown` in `backgroundJob` for `background`, without a `warning`.
- A non-array or malformed context is not a failed read: `toolCalls` is `[]`, `lastText`, `lastError`, and `compactionSummary` are omitted, `state`, `background`, and `pendingPermissions` still work, and `warning` explains the gap.
- `pendingPermissions` returns one entry per pending request with the fields listed above. A malformed response omits the section and adds a warning.
- The transcript sections read the session context since the latest completed compaction; if there is no completed compaction, the tool reads all available messages. `lastText` is the latest assistant text; `lastError` is the newest assistant or tool error, structured; `compactionSummary` is the latest completed compaction's summary when present. See [limitations](limitations.md#activity).
- `maxChars` is the total budget for textual content only: `lastError`, `toolCalls[].error`, `toolCalls[].output.text`, `toolCalls[].input`, `toolCalls[].metadata`, `lastText`, and `compactionSummary`. Names, IDs, statuses, timestamps, file descriptors, `pendingPermissions`, and `backgroundJob` are not counted. The budget is allocated to `lastError` first, then selected tool calls newest first (`error`, `output.text`, `input`, `metadata`), then the end of `lastText`, then the start of `compactionSummary`. A head-cut field ends with `…`; a tail-cut field starts with `…`. A field omitted because the budget was exhausted sets `truncated: true`.

`state` and `background` probe once for an idle target with no stored job and no authoritative snapshot. The probe reports `stateUnknown` instead of claiming there is no work, so `active` is true. `state` alone shows this as `active: true` without `backgroundJob`; request `background` to see `stateUnknown` and kinds. A probe and transcript sections share one context read per call.

Text example:

```text
Session ses_8a0d... (general, "Fix tokenizer")
State: finished; last run succeeded
Background: shell — sh_1 "npm test"
Pending permissions: shell [perm_1] resources=[bash] source=call_2
Tool calls (recent, 2 of 5):
- shell (completed, 12ms) [call_1]: {"command":"npm test"} => ok
- read (error) [call_2]: {"file":"a"} => error: RuntimeException: not found
Last error: tool read [call_2]: RuntimeException: not found
Last assistant text:
Fixing the escaper.
Compaction summary:
Earlier work summary...
Scope: since last compaction
```

Tool call lines show `- <name> (<status>[, <duration>]) [<id>]: <input> => <output> => error: <type>: <message> => metadata: <json>`. File outputs render as separate `[file: <uri> (<mime>)]` segments. With `omittedToolCalls > 0`, the header shows `Tool calls (<scope>, <returned> of <total>):`; otherwise it shows `Tool calls (<scope>):`. An empty section prints `Tool calls: none` or `Pending permissions: none`. A requested scalar with no data is omitted. When the budget cut text, the output adds: `Some text was truncated to fit maxChars.` When `warning` is set, the output adds `Warning: <warning>`. In text output, the session heading and pending-permission fields are normalized to one line and escaped.

### Errors and edge cases

- An unknown, malformed, or unreadable session, or a target outside `readPolicy`, returns `Tool.Error`.
- Missing or non-array `include`, an empty array, a duplicate value, or an unknown section returns `Tool.Error`.
- `toolCalls` without `"toolCalls"` in `include`, a non-object `toolCalls`, or a non-integer or out-of-range `limit` returns `Tool.Error`.
- An unknown `toolCalls` option, invalid `scope`, non-array `fields`, invalid or duplicate `fields` value, non-array or empty `statuses` array, invalid or duplicate `statuses` value, `ids` that is not a non-empty array of unique non-blank strings, or a non-string or blank `name` returns `Tool.Error`.
- A non-integer or out-of-range `maxChars` returns `Tool.Error`.
- Unknown IDs requested through `toolCalls.ids` are omitted and listed in `warning` when the transcript was read; an empty selection returns `toolCalls: []`. A non-array or malformed context reports the context warning instead of listing requested IDs.

## send

Send a message to one session. The `mode` selects the delivery path.

### Inputs

| Name | Type | Default | Notes |
| --- | --- | --- | --- |
| `sessionID` | string | — | Required. Target session ID. |
| `text` | string | — | Required. Non-blank; up to `maxTextLength` characters (Unicode code points); see [limits](configuration.md#limits) for the configured default. |
| `mode` | string? | `"steer"` | Exactly `"steer"`, `"queue"`, or `"context"`. |
| `resume` | boolean? | `true` for steer and queue; `false` for context | `false` accepts the message without waking an idle target. |
| `description` | string? | — | Only for `"context"`; up to 200 characters. |
| `format` | string? | `text` | `text` or `json` when both formats are allowed. |

Modes:

| Mode      | Core call           | Delivery      | Resume                   |
| --------- | ------------------- | ------------- | ------------------------ |
| `steer`   | `session.prompt`    | `"steer"`     | `resume`, default `true` |
| `queue`   | `session.prompt`    | `"queue"`     | `resume`, default `true` |
| `context` | `session.synthetic` | `"next-step"` | always `false`           |

Mode `context` passes `description` and metadata `{ source: "subagent-tools" }`. Modes `steer` and `queue` do not pass `description`.

### Output

Text output is one line per call. JSON output contains:

- `sessionID`, `messageID?`, `delivery`, `chars`, `resume`.
- `delivery` — the effective delivery: `"steer"` or `"queue"` for prompt messages, always `"next-step"` for context.
- `chars` — admitted text length in Unicode code points.
- `resume` — whether the message could wake an idle child; always `false` for context.
- `status?` — status observed before admission; a wake may not be reflected yet.
- `active` — true when the target was running, unknown, or owned a background job when observed.
- `backgroundJob?` — the target's own observed work.
- `pending?` — true when the target was observed idle and `resume` is `false`.
- `queued?` — present only for `mode: "queue"`. True when the message was accepted but has not started yet. Inferred from the observed status and `resume`: true when the target was running or unknown, when status was not observed, or when it was idle with `resume: false`. The tool does not inspect the server's existing queue.
- `description?` — present only for `mode: "context"` and only when provided.

Text examples:

```text
Steering message sent to ses_... as msg_... (delivery=steer, resume=true, 42 chars).
Message queued for ses_... as msg_... (delivery=queue, resume=true, queued=true, 42 chars).
Context injected into ses_... as msg_... (42 chars).
```

### Errors and edge cases

- Missing, non-string, or blank `text`, text over `maxTextLength`, or an invalid mode: `Tool.Error`.
- `mode: "context"` with `resume: true`, `description` on steer or queue, an overlong or non-string `description`, or a non-boolean `resume`: `Tool.Error`.
- An unknown, malformed, or self target, or a target outside `sessionControlPolicy`: `Tool.Error`.
- A permission denial propagates as a tool denial.
- Steer delivery waits for the child's next model request; it does not interrupt the current tool call. A blocking shell can delay delivery; see [limitations](limitations.md#send).
- Queue delivery waits for the current execution to settle and does not wait for background jobs.
- Context is a synthetic note, not a user instruction. An idle child keeps the message pending until its next run.
- For OpenCode `<subagent>` reports when background work remains, see [limitations](limitations.md#send).

## Statuses and activity

- `running` — the session is executing; a live start newer than the last idle marker, or `busy > idle` in the session record, keeps it running.
- `stopped` — the run was interrupted before it finished.
- `failed` — the last run failed.
- `finished` — the last run succeeded. This does not mean the delegated task is complete.
- `unknown` — no reliable status is available; the session may still be running.

`status` is execution-oriented. OpenCode can keep shell, image, video, subagent, or Code Mode work alive while a session is idle, so use the activity fields for "still working":

- `active` — the session itself is running, unknown, or owns a background job. Descendants are not included.
- `subtreeActive` — the session or any discovered descendant is active.
- `activeDescendants` — at least one discovered child is active in its subtree. An idle parent with active descendants may wake.
- `backgroundJob` — the session's own observed work. `kinds` can contain `shell`, `image`, `video`, `subagent`, and `codemode`; `stateUnknown` means work may remain but could not be verified. `jobs` carries known details for observed jobs, each with `kind` and optional `observedAt` (local epoch milliseconds when the plugin handled the observation). Display text is normalized to one line and clipped to 500 code points; a job whose required detail fields are missing is omitted from `jobs`. Job kinds and required fields:
  - `shell` — `shellID`, `command`.
  - `image` — `path`, `model`.
  - `video` — `path`.
  - `subagent` — `childSessionID`, `agent`, `description`.
  - `codemode` — `jobID`.
- `usageMayLag` — the session is active or unknown, so usage may still grow.

Status and activity are observed from live events, the idle hook, shell events, structured context probes, and the session record. They can lag; see [limitations](limitations.md#discovery-and-status) for detection limits and shell completion cleanup.

`statuses` filters executions only; use `active` and `subtreeActive` for work that is still in progress. If you filter by status, include `unknown` to keep sessions whose state is not yet known.

`usage` and `activity` report the caller's own `status` as `running` while the tool executes; `activity` also omits the caller's previous `outcome`.

## Discovery and pagination

`list` and `usage` with `includeDescendants: true` walk the relevant subtree through `ctx.session.list`. This finds children launched before the plugin loaded, from the TUI, or by another process.

The walk follows the server cursor: a short page with a cursor continues; a page without a cursor ends the walk; a full page without a cursor is treated as potentially truncated; a repeated cursor is treated as incomplete. Discovery stops at the configured limits (`maxDiscoveryNodes`, `maxDiscoveryDepth`, `maxDiscoveryPages`); see [configuration](configuration.md#limits). `list` and `usage` add a warning when a result is incomplete. See [limitations](limitations.md#discovery-and-status).

`list` returns a cursor for stable paging. A cursor keeps its place while statuses change. A `list` cursor is bound to the tool, root, and status and activity filters. A cursor walk sees the sessions found when it started; children launched after the first page may not appear in that walk. Re-run without a cursor to include them. A new child can increase `known` and `matching` without appearing in the current cursor walk; `matching - window` then includes previous pages and new children.

For `list`:

- `discoveryComplete` — whether discovery walked the whole subtree, not whether all rows fit on this page.
- `known` — all discovered sessions before the status and activity filters and cursor.
- `activeCount` — all discovered sessions with own active execution or background job, before filters.
- `subtreeActiveCount` — all discovered sessions that are active or have an active descendant, before filters.
- `matching` — matches in the current discovery pass, before the cursor.
- `window` — matches after the cursor; equals `matching` on the first page.
- `remaining` — matches in the window not returned on this page.
- `remainingPages` — pages left in the cursor walk.
- `cursor?` — cursor for the next page; omitted on the last page.
- `counts` — counts for all five execution statuses across all discovered sessions, before the status and activity filters and cursor; it sums to `known`.

## Text vs JSON

`format: "json"` returns a structured `output` object. `format: "text"` returns a string `output`.

If only one format is allowed, the `format` input is omitted. `["text"]` also omits the output schema and returns text only; `["json"]` keeps the structured output schema and always returns an object. Each tool's Inputs table lists its default `format` when both formats are allowed.

Use `text` for a quick read. Use `json` when you need fields such as `pending`, `queued`, `active`, `subtreeActive`, `backgroundJob`, `toolCalls`, `usage`, `tree`, or `lastRequest`. See [configuration](configuration.md#options) for `allowedOutputFormats`.

## Context vs cumulative usage

`usage.contextTokens` follows the OpenCode UI formula:

```text
last assistant step after the last completed compaction and before the staged-revert boundary:
  input + output + reasoning + cache.read + cache.write
```

It resets after a completed compaction and is the best available estimate of the current context footprint. A staged revert boundary ends the walk: the tool uses the last assistant step before that boundary. If the boundary is missing from the loaded context, `contextTokens` is omitted and `warning` explains why.

`Session.Info.tokens` is cumulative across the whole session and includes every cache read; it is not the current context. Use `tokensUsed` (`input + output + reasoning`) for a cumulative non-cache budget, and `costUSD` for the session's own spend. Use `tree.costUSD` for a family total.

`contextTokens: 0` is legitimate when no assistant step exists in the current context. If context cannot be read or token data is missing from the last assistant step, the field is omitted and `warning` explains why.

Values are as of the last persisted step. Re-query after the step completes or after the session is interrupted when `usageMayLag` is true; see [Statuses and activity](#statuses-and-activity) for the flag.

`usage.tree` is present with `includeDescendants: true` and includes the target: `tree.sessions` counts the target plus descendants, `tree.descendants` counts only descendants, and `tree.costUSD`, `tree.tokens`, and `tree.tokensUsed` include the target's own values. `tree.tokens` and `tree.tokensUsed` are both omitted when no session in the tree reports token data; the tree text summary then prints `used=unknown`. `tree.discoveryComplete` reports discovery completeness, not whether every session finished. `tree.descendantsMayLag` covers descendants; the top-level `usageMayLag` covers the target. `tree.warning` marks incomplete discovery and is also mirrored at the top-level `warning`.

## Errors

Validation, ownership, policy, and permission refusals return `Tool.Error`, not a successful output. Each tool's Errors and edge cases lists its own refusals and validation rules.

Read refusals use these messages:

- `Refusing: reading sessions is disabled by readPolicy: none.`
- `Refusing: <id> is outside the caller's read scope (readPolicy: descendants).`
- `Refusing: <id> could not be verified through the server's session tree.`
- `Refusing: <id> could not be read from the server.`

Abort behavior:

- `list`, `usage`, and `activity` return `Tool.Error` when a read is aborted.
- `send` returns `Tool.Error` before admission. Abort during admission says the message may or may not have been accepted.

These `Tool.Error` results are normal call results rather than interrupted tool calls. The error message is actionable; correct the call and continue.
