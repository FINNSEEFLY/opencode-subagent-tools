---
name: subagent-tools
description: Use the subagent tools to inspect and message OpenCode subagent sessions. Use this skill whenever you launch a subagent with the built-in subagent tool, or need to check on, message, or follow up with a child or descendant session — for example when the user asks to send an instruction, correction, or follow-up to an existing subagent, when a child seems stuck, waits on a permission, edits the wrong file, runs expensive background work, or when a <subagent> report arrives with state="running". Covers the list, usage, activity, and send tools, plus read policy, permissions, nested descendants, and token and context usage.
---

# Subagent Tools

These tools inspect and message OpenCode subagent sessions. They complement the built-in `subagent` launch tool.

## Messaging a child vs the built-in `subagent` tool

To message a child you already launched, use `send`. It handles instructions, corrections, scope changes, follow-ups, and context notes, and applies this plugin's `subagent.control` permission and `sessionControlPolicy`.

The built-in `subagent` tool with a `sessionID` also steers a running child and can switch its agent or model. It requires `agent`, `description`, and `prompt`, has no `queue` or `context` mode, and has no `resume: false` option, so it cannot accept a message for an idle child without waking it. Use it when you need to switch the child's agent or model; use `send` for a plain steer, queue, context, or a message with `resume: false`.

The default `mode: "steer"` delivers the message at the child's next step boundary, between the current step and the next one. It does not interrupt the current step. See [send](#send) for the three modes.

## Names and namespace

Tool names below omit the default `subagent_` prefix. With the default namespace, call `subagent_list`, `subagent_usage`, `subagent_activity`, and `subagent_send`. The prefix follows the plugin's `namespace` option and may be different in the user's config. In Code Mode, call the same tools as `tools.subagent.list`, `tools.subagent.usage`, and so on; the namespace separator is `.` instead of `_`.

## Choose the tool

| Goal | Tool |
| --- | --- |
| See children, cost, usage, and status | `list` |
| Read current context, cost, and context limit | `usage` |
| Check state, background work, tools, or errors | `activity` |
| Message an existing child: instruction, correction, or follow-up | `send` (default `mode: "steer"`) |
| Queue a follow-up turn after the current execution settles | `send` with `mode: "queue"` |
| Give a child a fact without waking it | `send` with `mode: "context"` |

## Stopping sessions

To stop a session, use OpenCode's built-in mechanism for stopping a session. After a stop, re-run `list` or `activity` if a status still looks running or background work remains.

## Token and cost terms

- `tokens` — cumulative token breakdown for the session: `input`, `output`, `reasoning`, `cache.read`, and `cache.write`. It includes every cache read and is not the current context.
- `tokensUsed` — `input + output + reasoning`; a cumulative non-cache budget.
- `contextTokens` — current context footprint: the last assistant step after the last completed compaction and before the staged-revert boundary, `input + output + reasoning + cache.read + cache.write`. Only `usage` returns it.
- `costUSD` — the session's own cost. For a family total, use `usage` with `includeDescendants: true` and read `tree.costUSD`.

## Status and activity

- `status` — the last or current execution: `running`, `finished`, `failed`, `stopped`, or `unknown`. `finished` does not mean the delegated task is done.
- `active` — the session itself is running, unknown, or owns a background job. Descendants are not included.
- `subtreeActive` — the session or any discovered descendant is active.
- `activeDescendants` — at least one discovered child is active in its subtree. An idle parent with active descendants may wake.
- `backgroundJob` — the session's own observed background work. `kinds` can contain `shell`, `image`, `video`, `subagent`, and `codemode`; `stateUnknown` means work may remain but could not be verified. `jobs` carries known details for observed jobs, each with `kind` and optional `observedAt` (local epoch milliseconds when the plugin handled the observation). Display text is normalized to one line and clipped to 500 code points; a job whose required detail fields are missing is omitted from `jobs`. Job kinds and required fields:
  - `shell` — `shellID`, `command`.
  - `image` — `path`, `model`.
  - `video` — `path`.
  - `subagent` — `childSessionID`, `agent`, `description`.
  - `codemode` — `jobID`.
- `usageMayLag` — usage may still grow because the session is active or unknown.

Use `active: true` for one session's own work and `subtreeActive: true` for the whole delegated task. Do not use `statuses: ["running"]` for "still working".

## Text vs JSON

When both formats are allowed (the default), every tool accepts `format`. If the user configured only one format, the `format` input is absent: `["text"]` returns text only, and `["json"]` always returns structured output.

- Use `text` for a quick read. Use `json` when you need fields such as `pending`, `queued`, `active`, `subtreeActive`, `backgroundJob`, `toolCalls`, `usage`, `tree`, or `lastRequest`.
- Choose by task; do not force JSON everywhere.

## Read policy

`readPolicy` controls the read-only tools. Values are exact and case-sensitive.

- `"descendants"` (default) — `list`, `usage`, and `activity` may read the caller and its descendants.
- `"all"` — any readable session, including ancestors and foreign sessions. This is privileged.
- `"none"` — all three read tools fail, including for the caller's own session. `send` works with a known ID and authorizes targets through `sessionControlPolicy` and `subagent.control`.

An invalid value falls back to `"descendants"`. `readPolicy` governs reads; mutations follow `sessionControlPolicy`.

## list

List child sessions discovered through the server's session tree, newest launch first.

### Inputs

- `parentID?` — parent session ID. Defaults to the calling session. The root must be readable under `readPolicy`; under the default, use the caller or a descendant.
- `statuses?` — execution statuses: `running`, `stopped`, `failed`, `finished`, or `unknown`. Omit it to include all five. An empty array is an error; unknown values are rejected.
- `active?` — filter on the session's own activity. Omit to include both.
- `subtreeActive?` — filter on the session or any discovered descendant. Omit to include both.
- `limit?` — maximum rows. Defaults to `maxListRows` (20); non-integer or out-of-range values are rejected.
- `cursor?` — cursor from a previous `list` call. Pass it back unchanged.
- `format?` — default `json`.

### Output

Text is a table-like summary. With `format: "json"`, the output contains:

- `root`, `statuses`, `discoveryComplete`, `warning?`
- `known` — all discovered sessions before the status and activity filters and cursor.
- `activeCount` — all discovered sessions with own active execution or background job, before filters.
- `subtreeActiveCount` — all discovered sessions that are active or have an active descendant, before filters.
- `matching` — all matches in the current discovery pass, before the cursor.
- `window` — matches after the cursor; `remaining` is the part not returned; `remainingPages` is pages left.
- `cursor?` — cursor for the next page; omitted on the last page.
- `counts` — counts for all five execution statuses across all discovered sessions, before filter and cursor. It still sums to `known`.
- `rows[]` — one entry per session:
  - `id`, `parentID?`, `agent?`, `title?`, `titleTruncated?`, `status`, `active`, `subtreeActive`, `activeDescendants?`, `backgroundJob?`, `ageSeconds?`, `launchedAt`, `usageMayLag?`, and optional `usage` with `costUSD?`, `tokens?`, and `tokensUsed?`.

### Notes

- A cursor is bound to the tool, root, and status and activity filters. A cursor walk sees the sessions found when it started. New children can increase `known`/`matching` without appearing in `window`; re-run without a cursor to include them.
- Discovery can miss sessions. `discoveryComplete: false` and `warning` mean the result may be incomplete; an empty list is not proof that no subagents exist. Incomplete discovery can make `subtreeActive` false.
- A `finished` row with a background job still sets `usageMayLag`; see [Status and activity](#status-and-activity).
- `list` reports cumulative usage; use `usage` for `contextTokens`; see [Token and cost terms](#token-and-cost-terms).
- Text markers distinguish own activity (`active`), subtree-only activity (`subtree`), background kind (`background=shell`), active descendants (`descendants=active`), and lagging usage (`usage=lagging`). The age appears as `age=<value>` with compact units (`s`, `m`, `h`, `d`) for each row; cost and token usage appear when available.
- Use `cursor` until `remaining` is 0.

## usage

Read cost, tokens, current context, status, and activity for a session. Read-only: the target must be readable under `readPolicy`.

### Inputs

- `sessionID` — required. Target session ID.
- `includeDescendants?` — when `true`, add `tree` totals for the target and its descendants.
- `format?` — default `json`.

### Output

With `format: "json"`:

- `sessionID`, `parentID?`, `status`, `active`, `usageMayLag?`
- `subtreeActive?` — present only with `includeDescendants: true`; see [Status and activity](#status-and-activity).
- `backgroundJob?` — see [Status and activity](#status-and-activity).
- `costUSD?` — own cost; see [Token and cost terms](#token-and-cost-terms).
- `tokens?`, `tokensUsed?` — cumulative counts; see [Token and cost terms](#token-and-cost-terms).
- `contextTokens?` — current context footprint; see [Token and cost terms](#token-and-cost-terms).
- `lastRequest?` — `input`, `output`, `reasoning`, `cacheRead`, `cacheWrite`, and `total` for that step.
- `contextLimit?`, `contextPercent?`, `model?` (`id?`, `providerID?`, `variant?`), `warning?`.
- `tree?` — with `includeDescendants: true`: `sessions` includes the target, `descendants` excludes it, and `costUSD`/`tokens`/`tokensUsed` include the target's own values when available. `tokens` and `tokensUsed` are omitted when no session in the tree reports token data. `discoveryComplete` covers the descendant walk; `descendantsMayLag?` flags active/unknown descendants; `warning?` marks incomplete discovery and is also mirrored at the top-level `warning`.

### Notes

- `contextTokens: 0` is legitimate when no assistant step exists in the current context. If context is unavailable, the field is omitted and `warning` explains why.
- For token, cost, and family-total semantics, see [Token and cost terms](#token-and-cost-terms).
- The caller's own status is reported as `running` while the tool executes.
- `subtreeActive` is omitted without the tree: descendant activity is unknown, not false.
- `parentID` is omitted when missing or invalid.
- Re-query after the step completes or after the session is interrupted when `usageMayLag` is true.

## activity

Read a bounded snapshot of one session. The tool returns only the sections you name in `include`. Read-only.

### Inputs

- `sessionID` — required. Target session ID.
- `include` — required array; at least one section, no duplicates. Values: `state`, `background`, `pendingPermissions`, `toolCalls`, `lastText`, `lastError`, `compactionSummary`.
- `toolCalls?` — query for the `toolCalls` section; only allowed when `include` contains `toolCalls`.
- `maxChars?` — total text budget from 200 to 12000; default 4000.
- `format?` — default `text`.

To include tool-call inputs, use `include: ["toolCalls"]` with `toolCalls.fields: ["input"]`.

`include` values:

| Section | Returns |
| --- | --- |
| `state` | `status`, optional `outcome`, `active` |
| `background` | optional `backgroundJob`; see [Status and activity](#status-and-activity) |
| `pendingPermissions` | `pendingPermissions`; `[]` when no requests are pending |
| `toolCalls` | `toolCalls`; calls selected by the query |
| `lastText` | optional `lastText` |
| `lastError` | optional `lastError`; structured assistant or tool error |
| `compactionSummary` | optional `compactionSummary` from the latest completed compaction |

`toolCalls` query:

- `scope?` — `"active"` (default; streaming/running only), `"recent"` (any status), or `"all"` (any status; recent and all differ only in the default limit).
- `fields?` — array of fields to add: `input`, `output`, `error`, `metadata`; default `[]`. Fields never change which calls are selected.
- `limit?` — newest matching calls to keep, 1 to 100; default 10 for active/recent and 100 for all.
- `ids?` — exact tool call IDs; unknown IDs are listed in `warning` when the transcript was read.
- `name?` — exact tool name.
- `statuses?` — array of `streaming`, `running`, `completed`, or `error`.
- Filters (`ids`, `name`, `statuses`) are combined with AND, then `scope` is applied, then the newest `limit` calls are kept; output is oldest first.
- When `toolCalls` is omitted with the section requested, it defaults to `{ scope: "active", fields: [] }`.

### Output

With `format: "json"`:

- `sessionID` is always present.
- `status`, `outcome?`, `active` with `state`. `outcome` is `interrupted`, `failed`, or `succeeded`, and is present only when it matches the terminal `status` (`stopped`, `failed`, or `finished`).
- `backgroundJob?` with `background`; see [Status and activity](#status-and-activity).
- `pendingPermissions?` — `[]` when the read succeeded and nothing is pending; entries have `id`, `action`, `resources`, optional `metadata` (compact JSON), optional `message`, and optional `source` (`messageID`, `toolCallID`).
- `toolCalls?` — oldest first. Structural fields: `id`, `name`, `status`, optional `executed`, `createdAt`, `ranAt`, `completedAt`, optional `runningForMs` (streaming/running with `ranAt`), and optional `durationMs` (completed/error with `ranAt` and `completedAt`). Optional fields appear only when requested:
  - `input` — collapsed streaming input or compact JSON; omitted when absent or an empty string; `{}` is returned as `"{}"`.
  - `output` — only for completed/error calls: `text` joins non-empty text parts with `\n\n`; `files` lists `uri`, `mime`, and optional `name`.
  - `error` — only for error calls: `type`, `message`, optional `status`, `responseBody`, `retryAfterMs`.
  - `metadata` — compact JSON; in text output it renders as `metadata: <json>`.
- `omittedToolCalls?` — matching calls left out by `limit`; not a text truncation.
- `lastText?` — latest assistant text since the latest completed compaction.
- `lastError?` — newest assistant or tool error; `source` is `assistant` or `tool`, with `toolID` and `toolName` for tool errors.
- `compactionSummary?` — latest completed compaction's summary.
- `scope?` — `"since-last-compaction"` when any transcript section was requested: `toolCalls`, `lastText`, `lastError`, or `compactionSummary`.
- `truncated?` — true when `maxChars` cut or omitted text.
- `warning?` — a failed transcript or permission read, malformed context, or unknown requested tool call IDs. A failed background probe sets `active: true` for `state` and reports `stateUnknown` in `backgroundJob` for `background` instead.

A requested array returns `[]` only when the read succeeded. A failed read omits the field and adds `warning`; it never returns `[]`.

Text output prints only the requested sections.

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

Tool call lines use `- <name> (<status>[, <duration>]) [<id>]: <input> => <output> => error: <type>: <message> => metadata: <json>`; files render as `[file: <uri> (<mime>)]`. When `omittedToolCalls > 0`, the header shows `Tool calls (<scope>, <returned> of <total>):`; otherwise `Tool calls (<scope>):`. A requested empty array prints `none`; a requested scalar with no data is omitted. Truncated text adds `Some text was truncated to fit maxChars.` When `warning` is set, the output adds `Warning: <warning>`. In text output, the session heading and pending-permission fields are normalized to one line and escaped.

### Notes

- Transcript sections start at the latest completed compaction. If there is no completed compaction, the tool reads all available messages.
- `maxChars` covers `lastError`, `toolCalls[].error`, `toolCalls[].output.text`, `toolCalls[].input`, `toolCalls[].metadata`, `lastText`, and `compactionSummary`; names, IDs, statuses, timestamps, files, permissions, and background fields are not counted. Budget order: `lastError`, then selected calls newest first (`error`, `output.text`, `input`, `metadata`), then the end of `lastText`, then the start of `compactionSummary`. A head-cut field ends with `…`; a tail-cut field starts with `…`. A field omitted because the budget was exhausted sets `truncated: true`.
- `lastError`, `lastText`, and `compactionSummary` are omitted when there is no data; they are not replaced with empty strings.
- A malformed context leaves `toolCalls` empty, omits `lastText`/`lastError`/`compactionSummary`, adds a warning, and does not list requested `toolCalls.ids` as unknown. `state`, `background`, and `pendingPermissions` still work.
- `state` and `background` probe once for an idle target with no stored job and no authoritative snapshot. The probe reports `stateUnknown` instead of claiming there is no work, so `active` is true. `state` alone shows this as `active: true` without `backgroundJob`; request `background` to see `stateUnknown` and kinds.
- A probe and transcript sections share one context read per call.
- The caller's status is `running`, and the previous run's `outcome` is not returned for the caller.

## send

Send a message to one session. `mode` selects the delivery path.

### Inputs

- `sessionID` — required. Target session ID.
- `text` — required; non-blank; up to `maxTextLength` (16000) characters (Unicode code points). Longer input is rejected.
- `mode?` — `"steer"` (default), `"queue"`, or `"context"`.
- `resume?` — default `true` for steer and queue, `false` for context. `true` is an error for context. Set `false` on steer or queue to accept the message without waking an idle child.
- `description?` — only for context; up to 200 characters. Present on another mode is an error.
- `format?` — default `text`.

| Mode | Delivery | Default resume | Effect |
| --- | --- | --- | --- |
| `steer` | `"steer"` | `true` | Deliver an instruction at the next step boundary. |
| `queue` | `"queue"` | `true` | Start a follow-up turn after the current execution settles. |
| `context` | `"next-step"` | `false` | Inject a synthetic note without requesting a turn. |

### Output

With `format: "json"`:

- `sessionID`, `messageID?`, `delivery`, `chars`, `resume`
- `chars` — admitted text length in Unicode code points
- `status?` — status observed before the message was accepted
- `active`, `backgroundJob?` — observed target activity and own background work
- `pending?` — true when the target was observed idle and `resume` is `false`
- `queued?` — only for mode queue; true when the message was accepted but has not started yet. Inferred from observed status and `resume`: true when the target was running or unknown, when status was not observed, or when it was idle with `resume: false`; the tool does not inspect the server's existing queue.
- `description?` — only for mode context when provided

Text examples:

```text
Steering message sent to ses_... as msg_... (delivery=steer, resume=true, 42 chars).
Message queued for ses_... as msg_... (delivery=queue, resume=true, queued=true, 42 chars).
Context injected into ses_... as msg_... (42 chars).
```

### Notes

- Delivery uses the existing admission path: authorization, `subagent.control`, and the observed snapshot all happen before admission.
- Steer mode does not interrupt the current tool call. It cannot move a blocking shell to the background, so delivery may wait for that shell. This is a UI parity gap.
- Queue mode waits for the current execution, not background jobs. Background work continues in parallel.
- `queued` is inferred from the observed status and `resume`; other queued prompts may be ahead.
- Context mode is a synthetic message, not a user instruction. An idle child keeps it pending until its next run.

## Permissions and policy

- `send` is the mutating tool. It uses `subagent.control` when `enforcePermissions` is `true` (the default); `false` skips the permission check, but ownership still follows `sessionControlPolicy`. The action is always `subagent.control`, even if you change `namespace`.
- `list`, `usage`, and `activity` are read-only and follow `readPolicy`.
- `sessionControlPolicy` governs `send`: `"descendants"` (default; the caller's subtree), `"all-except-ancestors"` (any session except the caller and its ancestors), or `"all"` (any session except the caller).
- `send` targets other sessions; a read tool may read the caller when `readPolicy` allows.
- OpenCode's base policy allows all actions, so add an `ask` or `deny` rule to prompt or block. Both `"all"` policies are privileged.

## Errors

Refusals are `Tool.Error`: unknown, unreadable, malformed, or overlong session or parent ID; self-target; invalid `limit`, cursor, `statuses`, `active`, or `subtreeActive`; invalid `include`, `toolCalls`, or `maxChars`; non-boolean `includeDescendants` or `resume`; `resume: true` for context; target outside `readPolicy` or `sessionControlPolicy`; missing, non-string, blank, or overlong `text`; non-string, overlong, or misplaced `description`; invalid `mode`; or permission denial.

Abort behavior:

- `list`, `usage`, and `activity` return `Tool.Error` when a read is aborted.
- `send` returns `Tool.Error` before admission. Abort during admission says the message may or may not have been accepted.

These `Tool.Error` results are normal tool call results. The error message is actionable; correct the call and continue.

Context failures inside `usage` and in `activity` transcript reads, transcript and pending-permission failures inside `activity`, malformed context, incomplete discovery, and unknown tool call IDs requested through `toolCalls.ids` produce warnings, not tool errors.

## Background reports

OpenCode runs subagents in the background. A `<subagent>` report arrives each time a child goes idle, and again after each later round. A report can say `state="running"` and include `Background work still running` when the child's execution is idle but its own background work remains. Read the report; do not resume the child just to read its result.

## Nested subagents

Recent OpenCode releases create nested subagents by default; some builds default `experimental.subagent_depth` to `1`. Set it to at least `2` if nested subagents are disabled. This is an OpenCode setting, not a plugin option. The plugin can list, inspect, and send to nested descendants up to the configured limits. To stop nested sessions, use OpenCode's built-in stop mechanism. `activity` reads a grandchild like any descendant, but it still starts at the latest completed compaction.

## Limits

- `list` returns up to 20 rows by default.
- `send` accepts up to 16000 characters (Unicode code points) by default.
- `activity` accepts `maxChars` from 200 to 12000; default 4000.
- `description` is capped at 200 characters. `description`, `activity`'s `maxChars`, and `toolCalls.limit` are fixed values, independent of the `limits` options.
- Discovery defaults: 200 nodes, 8 levels, and 5 pages.
- The discovery, list, and send text limits are configurable through the plugin's `limits` options.

## Example: budget handoff

If cost matters for your workflow, check `list` for `tokensUsed`. Call `usage` for a child that is approaching your budget. Send a steer message asking for a handoff summary and no new work. If the child does not wind down, use OpenCode's built-in stop mechanism. Read the handoff and start a fresh child. Keep the old session for audit. See [Token and cost terms](#token-and-cost-terms) for why current context and cumulative cost diverge.

## Workflow

1. Call `list`; it includes all statuses by default. Pass `active: true` for one session's own work or `subtreeActive: true` for the whole delegated task. Use `statuses` only when you need a specific execution outcome.
2. Pick the session ID from the result. Do not invent or guess IDs.
3. To change what a running child is doing, use `send` with `mode: "steer"`; to add a follow-up turn, use `send` with `mode: "queue"`; to add a fact without waking it, use `send` with `mode: "context"`. These adjust the existing session and keep its current run and context. Restarting it with the built-in `subagent` tool is a different workflow.
4. To stop a session, use OpenCode's built-in stop mechanism.

## Examples

- The child is editing the wrong file: `send` with `mode: "steer"` and a concrete constraint.
- The child should run the benchmark after its current task: `send` with `mode: "queue"`.
- The child is idle and you want to leave it idle: `send` with `mode: "steer"` and `resume: false`.
- The migration is already applied: `send` with `mode: "context"` and that fact; do not wake the child.
- A child must be stopped: use OpenCode's built-in stop mechanism.
- Check whether a child is stuck on a permission: `activity` with `include: ["state", "pendingPermissions", "toolCalls"]` and `toolCalls: { scope: "active", fields: ["input"] }`.
