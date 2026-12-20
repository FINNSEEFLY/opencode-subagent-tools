import {
  SHELL_COMPLETION_SOURCE,
  SHELL_COMPLETION_STATES,
  SHELL_STATUS,
  normalizeBackgroundKey,
  type BackgroundJobStore,
} from "./background";
import type { LiveStore } from "./live-state";
import { asRecord } from "./record";
import { normalizeSessionID } from "./session";
import {
  BUSY_SESSION_STATUSES,
  OPENCODE_SESSION_STATUS,
  RUN_STATUS,
  type RunStatus,
} from "./status";

export const EVENT = {
  status: "session.status",
  executionStarted: "session.execution.started",
  executionSucceeded: "session.execution.succeeded",
  executionFailed: "session.execution.failed",
  executionInterrupted: "session.execution.interrupted",
  deleted: "session.deleted",
  idle: "session.idle",
  shellStarted: "session.shell.started",
  shellEnded: "session.shell.ended",
  synthetic: "session.synthetic",
  inboxEnqueued: "session.inbox.enqueued",
} as const;

export type EventType = (typeof EVENT)[keyof typeof EVENT];

export const SERVER_CONNECTED_EVENT = "server.connected";

const EVENT_KIND = {
  status: "status",
  started: "started",
  terminal: "terminal",
  background: "background",
  deleted: "deleted",
} as const;

type EventMeta =
  | { kind: typeof EVENT_KIND.status }
  | { kind: typeof EVENT_KIND.started }
  | { kind: typeof EVENT_KIND.terminal; status: RunStatus }
  | { kind: typeof EVENT_KIND.background }
  | { kind: typeof EVENT_KIND.deleted };

export const EVENT_META: Readonly<Record<EventType, EventMeta>> = {
  [EVENT.status]: { kind: EVENT_KIND.status },
  [EVENT.executionStarted]: { kind: EVENT_KIND.started },
  [EVENT.executionSucceeded]: { kind: EVENT_KIND.terminal, status: RUN_STATUS.finished },
  [EVENT.executionFailed]: { kind: EVENT_KIND.terminal, status: RUN_STATUS.failed },
  [EVENT.executionInterrupted]: { kind: EVENT_KIND.terminal, status: RUN_STATUS.stopped },
  [EVENT.deleted]: { kind: EVENT_KIND.deleted },
  [EVENT.idle]: { kind: EVENT_KIND.terminal, status: RUN_STATUS.unknown },
  [EVENT.shellStarted]: { kind: EVENT_KIND.background },
  [EVENT.shellEnded]: { kind: EVENT_KIND.background },
  [EVENT.synthetic]: { kind: EVENT_KIND.background },
  [EVENT.inboxEnqueued]: { kind: EVENT_KIND.background },
};

const EVENT_META_MAP: ReadonlyMap<string, EventMeta> = new Map(
  Object.entries(EVENT_META) as Array<[string, EventMeta]>,
);

export const EVENT_TYPES: readonly EventType[] = Object.keys(EVENT_META) as EventType[];

export const EVENT_RETRY_BASE_MS = 500;
export const EVENT_RETRY_MAX_MS = 30_000;
/** Short grace period before transport activity proves a fresh stream is live. */
const EVENT_CONNECT_GRACE_MS = 500;

export interface EventLike {
  type?: string;
  created?: number;
  data?: {
    sessionID?: unknown;
    parentID?: unknown;
    status?: { type?: unknown };
    shell?: { id?: unknown; status?: unknown; command?: unknown };
    item?: { type?: unknown; delivery?: unknown; payload?: unknown };
    delivery?: unknown;
    text?: unknown;
    description?: unknown;
    metadata?: unknown;
  };
}

export interface EventSubscriptionOptions {
  signal: AbortSignal;
  types?: readonly EventType[];
  onActivity?: () => void;
}

export interface EventApi {
  subscribe?: (options: EventSubscriptionOptions) => AsyncIterable<EventLike>;
}

export const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    let onAbort: () => void;
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // Abort may have fired between the initial check and addEventListener.
    if (signal.aborted) onAbort();
  });

export interface EventDeps {
  live: LiveStore;
  background: BackgroundJobStore;
}

/**
 * A terminal shell completion notice identifies the finished shell by
 * structured metadata. Remove only a matching shell job; missing IDs,
 * non-terminal states, and other synthetic sources are ignored.
 */
const recordShellCompletion = (
  background: BackgroundJobStore,
  sessionID: string,
  metadata: unknown,
  at: number,
) => {
  const record = asRecord(metadata);
  if (!record || record.source !== SHELL_COMPLETION_SOURCE) return;
  if (typeof record.state !== "string" || !SHELL_COMPLETION_STATES.has(record.state)) {
    return;
  }
  const key =
    normalizeBackgroundKey(record.shellID) ?? normalizeBackgroundKey(record.jobID);
  if (!key) return;
  background.recordShellEnded(sessionID, key, at);
};

export const handleEvent = async ({ live, background }: EventDeps, event: EventLike) => {
  const type = event?.type;
  const data = event?.data ?? {};
  const id = normalizeSessionID(data.sessionID);
  if (!id) return;
  const eventAt =
    typeof event?.created === "number" &&
    Number.isFinite(event.created) &&
    event.created > 0
      ? event.created
      : Date.now();

  if (type === EVENT.inboxEnqueued) {
    const item = asRecord(data.item);
    if (item?.type === "synthetic") {
      const payload = asRecord(item.payload);
      recordShellCompletion(background, id, payload?.metadata, eventAt);
    }
    return;
  }

  const meta = type ? EVENT_META_MAP.get(type) : undefined;
  if (!meta) return;

  if (meta.kind === EVENT_KIND.deleted) {
    live.forget(id);
    background.recordDeleted(id, eventAt);
    return;
  }

  if (meta.kind === EVENT_KIND.background) {
    if (type === EVENT.shellStarted) {
      background.recordShellStarted(
        id,
        data.shell?.id,
        eventAt,
        data.shell?.command,
        Date.now(),
      );
      return;
    }
    if (type === EVENT.shellEnded) {
      if (data.shell?.status === SHELL_STATUS.running) return;
      background.recordShellEnded(id, data.shell?.id, eventAt);
      return;
    }
    if (type === EVENT.synthetic) {
      recordShellCompletion(background, id, data.metadata, eventAt);
      return;
    }
    return;
  }

  const previous = live.live.get(id);

  if (meta.kind === EVENT_KIND.status) {
    const kind = data.status?.type;
    if (typeof kind !== "string") return;
    if (BUSY_SESSION_STATUSES.has(kind)) {
      if (eventAt <= live.lastTransitionAt(id)) return;
      live.rememberStarted(id, eventAt);
    } else if (kind === OPENCODE_SESSION_STATUS.idle) {
      if (eventAt < live.lastTransitionAt(id)) return;
      if ((previous?.activeAt ?? 0) > 0 || previous?.status === RUN_STATUS.running) {
        live.rememberTerminal(id, RUN_STATUS.unknown, eventAt);
      }
    }
    return;
  }

  if (meta.kind === EVENT_KIND.started) {
    if (eventAt <= live.lastTransitionAt(id)) return;
    live.rememberStarted(id, eventAt);
    return;
  }

  if (eventAt < live.lastTransitionAt(id)) return;
  if (
    meta.status === RUN_STATUS.unknown &&
    (previous?.activeAt ?? 0) === 0 &&
    previous?.status !== RUN_STATUS.running
  )
    return;
  live.rememberTerminal(id, meta.status, eventAt);
};

export interface EventStreamDeps {
  event: EventApi | undefined;
  live: LiveStore;
  background: BackgroundJobStore;
  signal: AbortSignal;
}

/**
 * Start the event stream once setup has its live stores. OpenCode's shared
 * event stream does not reconnect after a failure, so recreate it here;
 * `onActivity` also covers keepalive frames. A reconnect clears live state.
 */
export const startEventStream = ({
  event,
  live,
  background,
  signal,
}: EventStreamDeps) => {
  const subscribe = event?.subscribe;
  if (typeof subscribe !== "function") return;

  const subscribeBound = subscribe.bind(event);
  void (async () => {
    let attempt = 0;
    let gap = false;
    while (!signal.aborted) {
      if (gap) {
        // A reconnect loses any in-flight transitions.
        live.live.clear();
      }
      let healthy = false;
      const connectedAt = Date.now();
      try {
        const stream = subscribeBound({
          signal,
          types: EVENT_TYPES,
          onActivity: () => {
            // Ignore the initial server.connected frame; only transport
            // activity after a short grace period proves the stream is live.
            if (Date.now() - connectedAt < EVENT_CONNECT_GRACE_MS) return;
            healthy = true;
            attempt = 0;
          },
        });
        const iterator = stream[Symbol.asyncIterator]();
        // Lazy clients open the subscription on the first next(). Keep one
        // pull in flight so the subscription stays pumped.
        let pending = iterator.next();
        for (;;) {
          const result = await pending;
          if (result.done) break;
          // Keep the subscription pumped while the current event is handled.
          pending = iterator.next();
          const incoming = result.value;
          if (incoming.type === SERVER_CONNECTED_EVENT) continue;
          healthy = true;
          attempt = 0;
          try {
            await handleEvent({ live, background }, incoming);
          } catch (error) {
            console.error("subagent-tools: event handler failed", error);
          }
        }
      } catch (error) {
        if (!signal.aborted) {
          console.error("subagent-tools: event stream stopped", error);
        }
      }
      if (signal.aborted) return;
      gap = true;
      const delay = Math.min(EVENT_RETRY_MAX_MS, EVENT_RETRY_BASE_MS * 2 ** attempt);
      if (!healthy) attempt++;
      await sleep(delay, signal);
    }
  })();
};
