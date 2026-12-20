import { describe, expect, test } from "bun:test";
import { makeHarness, createChild, sessionInfo, cleanups } from "./harness";
describe("action structured output", () => {
  test("send steer returns structured output when requested", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "go", mode: "steer", format: "json" },
        { sessionID: "ses_parent" },
      );
    expect(result.output.sessionID).toBe("ses_child");
    expect(result.output.delivery).toBe("steer");
    expect(result.output.chars).toBe(2);
    expect(result.output.messageID).toBe("inbox_user");
  });

  test("send context returns structured output with pending state", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "note",
        mode: "context",
        description: "state",
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.delivery).toBe("next-step");
    expect(result.output.chars).toBe(4);
    expect(result.output.resume).toBe(false);
    expect(result.output.description).toBe("state");
    expect(result.output.status).toBe("finished");
    expect(result.output.pending).toBe(true);
    expect(result.output.messageID).toBe("inbox_synthetic");
  });

  test("an unknown status is not treated as idle for pending", async () => {
    const h = makeHarness();
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        time: { created: 1, updated: 1, busy: undefined },
      }),
    );
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "go",
        mode: "steer",
        resume: false,
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.status).toBe("unknown");
    expect(result.output.pending).toBeUndefined();
  });

  test("an unknown status with resume true is not pending", async () => {
    const h = makeHarness();
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        time: { created: 1, updated: 1, busy: undefined },
      }),
    );
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "go",
        mode: "steer",
        resume: true,
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.status).toBe("unknown");
    expect(result.output.pending).toBeUndefined();
  });

  test("a running status is not treated as idle for pending", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "go",
        mode: "steer",
        resume: false,
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.status).toBe("running");
    expect(result.output.pending).toBeUndefined();
  });

  test("a finished status with resume false is pending", async () => {
    const h = makeHarness();
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "go",
        mode: "steer",
        resume: false,
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.status).toBe("finished");
    expect(result.output.pending).toBe(true);
  });

  test("allowedOutputFormats text omits send output", async () => {
    const h = makeHarness({ options: { allowedOutputFormats: ["text"] } });
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "go", mode: "steer" },
        { sessionID: "ses_parent" },
      );
    expect(result.output).toBeUndefined();
    expect(h.tools.get("send").output).toBeUndefined();
  });
});
