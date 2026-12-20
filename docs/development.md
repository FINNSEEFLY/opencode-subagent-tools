# Development

## Dependencies

Runtime imports are `@opencode/plugin` plus Node built-ins:

```ts
import { Plugin, Skill } from "@opencode/plugin";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
```

`src/tools/output.ts` also has a type-only import from `effect`, which adds no runtime dependency.

- `@opencode/plugin` is the plugin API package; see the README for the supported OpenCode V2 version. The plugin uses only these public V2 plugin APIs: `Plugin.define`, `ctx.tool.transform`, `ctx.event`, `ctx.session` (`list`, `get`, `context`, `prompt`, `synthetic`, and the experimental `experimental.idle` hook), `ctx.permission`, `ctx.model`, `ctx.skill`, and `ctx.options`, including the typed `ctx.session.list`.
- At runtime **OpenCode resolves `@opencode/plugin` itself**, so a user who copies the package into a plugins directory does not need to install anything for the plugin to work.
- `package.json` declares `@opencode/plugin` as an **optional peer dependency** (and as a dev dependency for local typechecking and tests), not a bundled runtime dependency. OpenCode provides it at runtime, so installing the plugin does not need to pull in a second copy.
- There are **no third-party runtime dependencies** in the plugin source.
- `ctx.session.list` is required. `setup` fails with a clear error on a build that does not expose it.
- The optional `limits` options are validated and clamped in `config.ts`; see [configuration](configuration.md) for the public defaults and ranges.

## Source layout

`src/index.ts` is the composition root. It resolves configuration, constructs the runtime services, registers tools and the skill, starts the event stream, and returns the cleanup function. Domain modules own one concept each:

| Module | Owns |
| --- | --- |
| `config.ts` | Public `Options`/`Limits`, defaults, and clamping |
| `status.ts` | Run-status vocabulary and session-record status derivation |
| `session.ts` | Session-shaped types and `session.list` response adapters |
| `live-state.ts` | Process-local live evidence and freshness rules |
| `background.ts` | Background job store, idle hook, shell event helpers, and context probe helper |
| `session-row.ts` | `SessionRow` projection and recursive subtree activity |
| `discovery.ts` | Bounded subtree walk and row discovery |
| `access.ts` | `session.get` read-back, `readPolicy`, and ownership verification |
| `permissions.ts` | `subagent.control` permission gate |
| `messages.ts` | Shared send admission path for steer, queue, and context modes |
| `activity.ts` | Activity transcript parsing and text budget |
| `cursor.ts` | Opaque paging cursor encode/decode/compare |
| `tokens.ts` | Token normalization, totals, context formula, usage schema |
| `format.ts` | Human-readable age, cost, and compact-number formatting |
| `text.ts` | Clipping, Unicode code-point length, max-length errors, identifier and control-character checks, label sanitization, text escaping, shared time constants, duration formatting, and XML-aware head/tail truncation |
| `record.ts` | Shared record guards, own-property checks, and compact JSON helpers |
| `errors.ts` | `Tool.Error` helper and the OpenCode capability message |
| `events.ts` | Event names, reducer, reconnect loop, shell completion cleanup |
| `skill.ts` | Bundled `SKILL.md` parsing and registration |
| `tools/*.ts` | Tool registration grouped by shared behavior, plus input/output helpers |

`SKILL.md` sits at the package root, beside `src/`; `skill.ts` resolves it with `new URL("../SKILL.md", import.meta.url)`.

## Tests

The suite lives in `tests/` and mirrors the feature areas: `list`, `usage`, `activity` (tool and parsing), `background`, `actions`, `status`, `mutations`, `permissions`, `policy`, `discovery`, `options`, and `send`, plus focused unit tests for config, cursor, events, messages, output, schema validation, and tokens. `tests/harness.ts` builds the mocked plugin context, the idle-hook and synthetic-message helpers, and the per-test cleanup hook. Tests exercise the plugin through its public `setup`/tool surface.

CI runs the unit suite against the `@opencode/plugin` version from `package.json`. Loading the packed package into a real OpenCode server is a manual release check, not a CI job.

`tests/`, `.oxlintrc.json`, and `bun.lock` are repository-only. The npm package contents are defined by `files` in `package.json`.

## Commands

```sh
bun install
bun run lint
bun run format:check
bun run typecheck
bun test
```

`bun run check` runs lint, format checking, typecheck, and the test suite. `bun run format` rewrites files with Prettier. The lint configuration is in `.oxlintrc.json`; it enables Oxlint's `correctness` and `suspicious` categories plus the `Reflect` restriction.

The tests cover:

- Discovery through `ctx.session.list`: pagination, depth/node/page limits, bare arrays, malformed responses, failures, and incomplete-discovery warnings.
- Status filtering, activity filtering, and cursor pagination for `list`: `known`/`activeCount`/`subtreeActiveCount`/`matching`/`window`/`remaining`, empty-status rejection, new children between pages, and cursor scoping.
- Background job tracking: idle-hook snapshots, shell events, shell completion notices, structured probes, descendant owner attribution, stale-event rejection, and deletion tombstones.
- Activity projection: own `active`, recursive `subtreeActive`, `activeDescendants`, missing parents, cycles, and order-independent row projection.
- `activity` tool: section selection, `include`, `toolCalls`, and `maxChars` validation, tool-call selection and field projection, budget order and truncation, empty versus failed reads, malformed context, self status, structured pending permissions, background probes and job details, text rendering, and abort behavior.
- Configurable limits, `readPolicy`, `sessionControlPolicy` modes, and ancestor verification (depth exhaustion is unverified).
- `send`: steer, queue, and context modes, resume defaults, description rules, queue state, and permission routing.
- Usage freshness markers (`usageMayLag` and tree), context unavailable/zero handling, and `Tool.Error` refusals.
- Live status and freshness (`activeAt`), stale live terminal reconciliation, out-of-order event rejection, event-stream reconnect, and event subscription filtering.
- Permission routing and denial identity, cleanup, and the `ctx.session.list` capability guard.
- Abort behavior across discovery, context reads, permission checks, and send admission.

Discovery, ownership checks, prompt/synthetic admission, and read-backs accept the tool's `context.signal`; aborting a tool call stops the underlying work where the client supports it.

## CI

`.github/workflows/ci.yml` runs on push and pull requests on `ubuntu-latest`:

- install with `bun install --frozen-lockfile`;
- `bun run check`;
- `npm pack --dry-run`.

The workflow uses read-only contents permission, a 15-minute timeout, and cancels superseded runs on the same ref.

CI is Ubuntu-only. Windows-specific tests run locally on Windows and are not part of CI.
