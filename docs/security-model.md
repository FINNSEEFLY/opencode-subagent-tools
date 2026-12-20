# Security model

The plugin exposes model-facing tools that can read and message sessions. The defaults are deliberately scoped.

## Permissions

The mutating tool (`send`) calls `ctx.permission.assert` with action `subagent.control` when `enforcePermissions` is `true` (the default). A denial returns a tool error.

Read-only `list`, `usage`, and `activity` do not request `subagent.control`. They follow `readPolicy`.

OpenCode's base policy allows all actions, so `enforcePermissions: true` by itself does not prompt. Add an `ask` or `deny` rule for `subagent.control` if you want a prompt or a block; see [configuration](configuration.md) for the option.

The TUI may render the custom `subagent.control` action without the target IDs or titles carried in the permission metadata. When target visibility matters, review the tool call or use explicit `allow`/`deny` rules instead of relying only on an `ask` prompt.

`subagent.control` covers only `send`; changing the `namespace` option does not change the action.

## Read policy

`readPolicy` controls which sessions the read-only tools may inspect. It defaults to `"descendants"`: the caller and its subtree.

| Value | `list` | `usage` | `activity` |
| --- | --- | --- | --- |
| `"none"` | deny | deny | deny |
| `"descendants"` (default) | caller or descendant | caller or descendant | caller or descendant |
| `"all"` | any readable session | any readable session | any readable session |

`"none"` denies even the caller's own session. It does not deny `send`, which still authorizes targets through `sessionControlPolicy` and `subagent.control`.

A target outside the caller's read scope is denied. A parent chain that is too deep, cyclic, malformed, or unreadable is a denial, never an allow. Under `"all"`, an unreadable target is a tool error, not an empty result.

`readPolicy: "all"` is privileged. It exposes ancestor and foreign session metadata, cost, token totals, context budgets, and activity transcript sections to the agent. Enable it only for deliberate orchestration setups.

## Session control policy

`sessionControlPolicy` applies only to `send`:

| Value | `send` may target |
| --- | --- |
| `"descendants"` (default) | Only the calling session's subtree. |
| `"all-except-ancestors"` | Any session except the caller and its ancestors. |
| `"all"` | Any session, including the caller's ancestors, except the caller itself. |

`"all"` is security-sensitive: a subagent can target its parent or root session if it knows the ID. Under the default `readPolicy: "descendants"`, `list` cannot discover those IDs, but a known ID is still enough. Enable `"all"` only for deliberate orchestration setups.

`"all-except-ancestors"` walks the caller's parent chain and refuses a target that appears in it. If the chain is too deep, cyclic, or unreadable, the plugin fails closed and refuses the mutation rather than assuming the target is safe.

Under `"descendants"`, `send` verifies the target by walking its `parentID` chain with `session.get`. This lets it message a descendant that the current discovery pass did not return. A chain that exceeds `maxDiscoveryDepth`, is cyclic, or is malformed is refused as unverified. Under `"all-except-ancestors"`, the plugin walks the caller's parent chain. Under `"all"`, it only reads the target. In every mode, an unreadable target is refused before any mutation.

## Other protections

- `send` can never target the calling session itself. Read tools may read the caller when `readPolicy` allows it.
- Session IDs are validated for length and control characters; they are never silently truncated.
- Discovery can be incomplete; see [limitations](limitations.md#discovery-and-status).
- `enforcePermissions: false` skips permission evaluation entirely. Do not combine it with `sessionControlPolicy: "all"` unless you intend to allow unrestricted control of any session except the caller.

See [SECURITY.md](../SECURITY.md) for vulnerability reporting and [configuration](configuration.md) for the full option reference.
