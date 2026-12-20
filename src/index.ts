/**
 * subagent-tools — discovery-first control for OpenCode subagents.
 *
 * OpenCode exposes `session.list`, `session.get`, `session.context`,
 * and `session.prompt { delivery: "steer" }` to plugins.
 * This plugin adds the model-facing surface:
 *
 *   subagent_list          what is (or was) running, with observed state
 *   subagent_usage         cost, cumulative tokens, and current context footprint
 *   subagent_activity      a bounded, section-selected snapshot of one session
 *   subagent_send          steer, queue, or inject context into a child
 *
 * Discovery is authoritative: every `list` walks the server's session tree with
 * `ctx.session.list`. A small in-memory live map, fed by `session.status`,
 * `session.execution.*`, `session.idle`, and `session.deleted` events, adds
 * freshness for the current process. Live state is not persisted. After a
 * restart, the server's session records are the source of truth.
 *
 * Each mutation target follows `sessionControlPolicy`: the caller's subtree by
 * default, any session except ancestors, or any session except the caller. Read
 * tools follow `readPolicy`: the caller's subtree by default, any readable
 * session, or no reads at all.
 *
 * Approval: `enforcePermissions` defaults to true, so every mutation is routed
 * through `ctx.permission.assert` with the action `subagent.control`. `activity`
 * is read-only and never asserts permissions.
 *
 * Requires a supported OpenCode V2 release with `ctx.session.list`; see the README.
 */

import { Plugin } from "@opencode/plugin";
import { createAccess } from "./access";
import { createBackgroundJobStore, registerIdleHook } from "./background";
import { resolveConfig } from "./config";
import { createDiscovery } from "./discovery";
import { OPENCODE_REQUIREMENT } from "./errors";
import { startEventStream, type EventApi } from "./events";
import { createLiveState } from "./live-state";
import { createSendMessage } from "./messages";
import { createGuard } from "./permissions";
import type { SessionList } from "./session";
import { registerSkill } from "./skill";
import { registerTools } from "./tools";

export default Plugin.define({
  id: "subagent-tools",

  async setup(ctx) {
    const config = resolveConfig(ctx.options);

    const rawSessionList = (ctx.session as { list?: unknown }).list;
    const sessionList =
      typeof rawSessionList === "function"
        ? (rawSessionList.bind(ctx.session) as SessionList)
        : undefined;
    if (!sessionList) throw new Error(OPENCODE_REQUIREMENT);

    const live = createLiveState();
    const access = createAccess({
      session: ctx.session,
      limits: config.limits,
      policy: config.sessionControlPolicy,
      readPolicy: config.readPolicy,
      namespace: config.namespace,
    });
    const background = createBackgroundJobStore();
    const discovery = createDiscovery({
      sessionList,
      live,
      background,
      limits: config.limits,
    });
    const guard = createGuard({
      permission: ctx.permission,
      enabled: config.enforcePermissions,
    });
    const sendMessage = createSendMessage({
      session: ctx.session,
      access,
      guard,
      live,
      background,
    });

    const eventApi = ctx.event as unknown as EventApi | undefined;

    // Subscribe before the tools are registered so events that race setup are
    // visible to them.
    const eventsAbort = new AbortController();
    startEventStream({
      event: eventApi,
      live,
      background,
      signal: eventsAbort.signal,
    });

    let toolsRegistration: { dispose: () => Promise<void> } | undefined;
    try {
      toolsRegistration = await ctx.tool.transform((editor) => {
        registerTools(editor, {
          config,
          access,
          discovery,
          live,
          background,
          guard,
          sendMessage,
          session: ctx.session,
          model: ctx.model,
          permission: ctx.permission,
        });
      });
    } catch (error) {
      eventsAbort.abort();
      throw error;
    }

    let skillRegistration: { dispose: () => Promise<void> } | undefined;
    try {
      skillRegistration = config.registerSkill
        ? await registerSkill(ctx.skill)
        : undefined;
    } catch (error) {
      eventsAbort.abort();
      await toolsRegistration.dispose().catch(() => undefined);
      throw error;
    }

    // The idle hook is experimental and optional. Register it only after the
    // tools and skill succeeded, so a setup failure cannot leave it behind.
    const idleHook = await registerIdleHook(ctx.session, background);

    // Stop the event stream when the plugin unloads or its config reloads.
    return async () => {
      eventsAbort.abort();
      if (idleHook && typeof idleHook.dispose === "function") {
        await idleHook.dispose().catch(() => undefined);
      }
      if (skillRegistration) await skillRegistration.dispose().catch(() => undefined);
      await toolsRegistration.dispose().catch(() => undefined);
    };
  },
});
