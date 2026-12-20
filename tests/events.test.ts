import { describe, expect, test } from "bun:test";
import { EVENT, EVENT_META, EVENT_TYPES } from "../src/events";

describe("event registry", () => {
  test("covers every subscribed event", () => {
    expect([...EVENT_TYPES].toSorted()).toEqual(Object.values(EVENT).toSorted());
    for (const type of Object.values(EVENT)) {
      expect(EVENT_META[type]).toBeDefined();
    }
  });

  test("maps terminal and non-terminal events in the registry", () => {
    expect(EVENT_META[EVENT.executionSucceeded]).toEqual({
      kind: "terminal",
      status: "finished",
    });
    expect(EVENT_META[EVENT.executionFailed]).toEqual({
      kind: "terminal",
      status: "failed",
    });
    expect(EVENT_META[EVENT.executionInterrupted]).toEqual({
      kind: "terminal",
      status: "stopped",
    });
    expect(EVENT_META[EVENT.idle]).toEqual({ kind: "terminal", status: "unknown" });
    expect(EVENT_META[EVENT.deleted]).toEqual({ kind: "deleted" });
    expect(EVENT_META[EVENT.executionStarted]).toEqual({ kind: "started" });
    expect(EVENT_META[EVENT.status]).toEqual({ kind: "status" });
    expect(EVENT_META[EVENT.shellStarted]).toEqual({ kind: "background" });
    expect(EVENT_META[EVENT.shellEnded]).toEqual({ kind: "background" });
    expect(EVENT_META[EVENT.synthetic]).toEqual({ kind: "background" });
    expect(EVENT_META[EVENT.inboxEnqueued]).toEqual({ kind: "background" });
  });

  test("subscribes to synthetic and inbox notices for shell completion cleanup", () => {
    expect(EVENT_TYPES).toContain("session.synthetic");
    expect(EVENT_META["session.synthetic"]).toEqual({ kind: "background" });
    expect(EVENT_TYPES).toContain("session.inbox.enqueued");
    expect(EVENT_META["session.inbox.enqueued"]).toEqual({ kind: "background" });
  });
});
