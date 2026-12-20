import { describe, expect, test } from "bun:test";
import { makeHarness, createChild, sessionInfo, cleanups } from "./harness";
describe("ownership and mutations", () => {
  test("send refuses an unknown target", async () => {
    const h = makeHarness();
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_foreign", text: "go", mode: "steer" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("could not be verified");
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("a sibling cannot send to another session's child", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_other_parent");
    createChild(h, "ses_other_parent", "ses_root");
    h.sessions.set("ses_root", {
      id: "ses_root",
      agent: "general",
      title: "Root",
      time: { created: 1, updated: 2 },
    });
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: "go", mode: "steer" },
          { sessionID: "ses_sibling" },
        ),
    ).rejects.toThrow("not a descendant");
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("send verifies an unobserved descendant through the parent chain", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    createChild(h, "ses_grandchild", "ses_child");
    cleanups.push(await h.setup());

    const result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_grandchild", text: "go", mode: "steer" },
        { sessionID: "ses_parent" },
      );
    expect(h.calls.prompt).toHaveLength(1);
    expect(h.calls.prompt[0].sessionID).toBe("ses_grandchild");
    expect(result.content).toContain("Steering message sent to ses_grandchild");
  });

  test("a descendant beyond maxDiscoveryDepth is unverified, not foreign", async () => {
    const h = makeHarness({ options: { limits: { maxDiscoveryDepth: 2 } } });
    createChild(h, "ses_child", "ses_parent");
    createChild(h, "ses_grandchild", "ses_child");
    createChild(h, "ses_great", "ses_grandchild");
    cleanups.push(await h.setup());

    try {
      await h.tools
        .get("send")
        .execute(
          { sessionID: "ses_great", text: "go", mode: "steer" },
          { sessionID: "ses_parent" },
        );
      throw new Error("expected a refusal");
    } catch (error) {
      expect(String(error)).toContain("could not be verified");
      expect(String(error)).not.toContain("not a descendant");
    }
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("a session cannot control itself", async () => {
    const h = makeHarness();
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_parent", text: "go", mode: "steer" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("cannot control itself");
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("mutations refuse an unknown calling session", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("send")
        .execute({ sessionID: "ses_child", text: "go", mode: "steer" }, {}),
    ).rejects.toThrow("calling session is unknown");
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("sessionControlPolicy all permits a foreign target but still requires a caller", async () => {
    const h = makeHarness({ options: { sessionControlPolicy: "all" } });
    createChild(h, "ses_foreign", "ses_other_parent");
    cleanups.push(await h.setup());

    const result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_foreign", text: "go", mode: "steer" },
        { sessionID: "ses_parent" },
      );
    expect(h.calls.prompt).toHaveLength(1);
    expect(h.calls.prompt[0].sessionID).toBe("ses_foreign");
    expect(result.content).toContain("Steering message sent to ses_foreign");

    await expect(
      h.tools
        .get("send")
        .execute({ sessionID: "ses_foreign", text: "go", mode: "steer" }, {}),
    ).rejects.toThrow("calling session is unknown");
    expect(h.calls.prompt).toHaveLength(1);
  });

  test("send steer admits an instruction and warns for a finished child", async () => {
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
        text: "use the smaller fix",
        mode: "steer",
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(h.calls.prompt).toEqual([
      {
        sessionID: "ses_child",
        text: "use the smaller fix",
        delivery: "steer",
        resume: true,
      },
    ]);
    expect(result.content).toContain("Steering message sent to");
    expect(result.output.status).toBe("finished");
    expect(result.output.resume).toBe(true);
  });

  test("reports the delivery and text admitted by the server", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    h.ctx.session.prompt = async () => ({
      id: "inbox_user",
      delivery: "queue",
      payload: { text: "rewritten" },
    });
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "original",
        mode: "steer",
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.delivery).toBe("queue");
    expect(result.output.chars).toBe(9);
    expect(result.content).toContain("Message queued for");
    expect(result.content).toContain("delivery=queue");
    expect(result.content).toContain("9 chars");
  });

  test("send context reports the admitted text", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    h.ctx.session.synthetic = async () => ({
      id: "inbox_synthetic",
      payload: { text: "rewritten" },
    });
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "original",
        mode: "context",
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.delivery).toBe("next-step");
    expect(result.output.chars).toBe(9);
    expect(result.content).toContain("9 chars");
  });

  test("send steer can admit without waking an idle child", async () => {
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
        text: "use the smaller fix",
        mode: "steer",
        resume: false,
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(h.calls.prompt).toEqual([
      {
        sessionID: "ses_child",
        text: "use the smaller fix",
        delivery: "steer",
        resume: false,
      },
    ]);
    expect(result.output.resume).toBe(false);
    expect(result.output.pending).toBe(true);
  });

  test("send queue admits a follow-up turn with delivery queue", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "run the benchmark next",
        mode: "queue",
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(h.calls.prompt).toEqual([
      {
        sessionID: "ses_child",
        text: "run the benchmark next",
        delivery: "queue",
        resume: true,
      },
    ]);
    expect(result.content).toContain("Message queued for");
    expect(result.output.delivery).toBe("queue");
    expect(result.output.resume).toBe(true);
  });

  test("send queue can admit without waking an idle child", async () => {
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
        text: "run the benchmark next",
        mode: "queue",
        resume: false,
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(h.calls.prompt).toEqual([
      {
        sessionID: "ses_child",
        text: "run the benchmark next",
        delivery: "queue",
        resume: false,
      },
    ]);
    expect(result.output.pending).toBe(true);
  });

  test("send queue reports the observed status for a finished child", async () => {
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
        text: "run the benchmark next",
        mode: "queue",
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.delivery).toBe("queue");
    expect(result.output.status).toBe("finished");
    expect(result.output.resume).toBe(true);
    expect(result.output.queued).toBe(false);
    expect(result.output.active).toBe(false);
  });

  test("send queue reports queued from observed status and resume", async () => {
    const h = makeHarness();
    createChild(h, "ses_run", "ses_parent");
    h.sessions.set(
      "ses_done",
      sessionInfo("ses_done", "ses_parent", {
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    cleanups.push(await h.setup());

    let result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_run", text: "next", mode: "queue", format: "json" },
        { sessionID: "ses_parent" },
      );
    expect(result.output.queued).toBe(true);
    expect(result.output.active).toBe(true);

    result = await h.tools.get("send").execute(
      {
        sessionID: "ses_done",
        text: "next",
        mode: "queue",
        resume: false,
        format: "json",
      },
      { sessionID: "ses_parent" },
    );
    expect(result.output.queued).toBe(true);
    expect(result.output.pending).toBe(true);
  });

  test("send output reflects the target before admission", async () => {
    const h = makeHarness();
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    cleanups.push(await h.setup());
    h.ctx.session.prompt = async () => {
      h.emit({
        type: "session.execution.started",
        data: { sessionID: "ses_child" },
      });
      await h.flush();
      return { id: "inbox_user" };
    };

    const result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "next", mode: "queue", format: "json" },
        { sessionID: "ses_parent" },
      );
    expect(result.output.status).toBe("finished");
    expect(result.output.active).toBe(false);
    expect(result.output.queued).toBe(false);
  });

  test("send queue and context report observed background work", async () => {
    const h = makeHarness();
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    cleanups.push(await h.setup());
    await h.fireIdle("ses_child", [
      {
        kind: "shell",
        sessionID: "ses_child",
        shellID: "sh_1",
        command: "run",
      },
    ]);

    let result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "next", mode: "queue", format: "json" },
        { sessionID: "ses_parent" },
      );
    expect(result.output.active).toBe(true);
    expect(result.output.backgroundJob).toEqual({
      kinds: ["shell"],
      jobs: [
        {
          kind: "shell",
          shellID: "sh_1",
          command: "run",
          observedAt: expect.any(Number),
        },
      ],
    });
    expect(result.output.queued).toBe(false);

    result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "note", mode: "context", format: "json" },
        { sessionID: "ses_parent" },
      );
    expect(result.output.active).toBe(true);
    expect(result.output.backgroundJob).toEqual({
      kinds: ["shell"],
      jobs: [
        {
          kind: "shell",
          shellID: "sh_1",
          command: "run",
          observedAt: expect.any(Number),
        },
      ],
    });
    expect(result.output.queued).toBeUndefined();
  });

  test("rejects non-boolean resume values instead of coercing them", async () => {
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

    for (const resume of ["false", "true", 1, null]) {
      await expect(
        h.tools
          .get("send")
          .execute(
            { sessionID: "ses_child", text: "stay idle", mode: "steer", resume },
            { sessionID: "ses_parent" },
          ),
      ).rejects.toThrow("resume must be a boolean.");
      await expect(
        h.tools
          .get("send")
          .execute(
            { sessionID: "ses_child", text: "note", mode: "context", resume },
            { sessionID: "ses_parent" },
          ),
      ).rejects.toThrow("resume must be a boolean.");
    }
    expect(h.calls.prompt).toHaveLength(0);
    expect(h.calls.synthetic).toHaveLength(0);
  });

  test("send counts chars by Unicode code point", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "🙂🙂", mode: "steer", format: "json" },
        { sessionID: "ses_parent" },
      );
    expect(result.output.chars).toBe(2);
    expect(result.content).toContain("2 chars");
  });

  test("send context injects a synthetic message", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const result = await h.tools.get("send").execute(
      {
        sessionID: "ses_child",
        text: "migration applied",
        mode: "context",
        description: "state",
      },
      { sessionID: "ses_parent" },
    );
    expect(h.calls.synthetic).toEqual([
      {
        sessionID: "ses_child",
        text: "migration applied",
        description: "state",
        metadata: { source: "subagent-tools" },
        resume: false,
      },
    ]);
    expect(result.content).toContain("Context injected");
  });

  test("reports send steer and context failures", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());
    h.ctx.session.prompt = async () => {
      throw new Error("child is gone");
    };
    h.ctx.session.synthetic = async () => {
      throw new Error("inbox closed");
    };

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: "hello", mode: "steer" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("Steer failed for ses_child");

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: "note", mode: "context" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("Context injection failed");
  });

  test("tools validate required input and reject over-long text with a short error", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("send")
        .execute({ sessionID: "ses_child" }, { sessionID: "ses_parent" }),
    ).rejects.toThrow("text is required");

    const longText = "x".repeat(16001);
    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: longText, mode: "steer" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("text is 16001 characters; maximum is 16000");
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("send context rejects over-long text without echoing the payload", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const longText = "secret-marker-" + "x".repeat(16000);
    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: longText, mode: "context" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("text is 16014 characters; maximum is 16000");
    expect(h.calls.synthetic).toHaveLength(0);

    await expect(
      h.tools.get("send").execute(
        {
          sessionID: "ses_child",
          text: "note",
          mode: "context",
          description: "d".repeat(201),
        },
        { sessionID: "ses_parent" },
      ),
    ).rejects.toThrow("description is 201 characters; maximum is 200");
    expect(h.calls.synthetic).toHaveLength(0);
  });

  test("trims model-provided text and rejects blank text", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: "   ", mode: "steer" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("text is required");

    await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "  go  ", mode: "steer" },
        { sessionID: "ses_parent" },
      );
    expect(h.calls.prompt[0].text).toBe("go");
  });

  test("applies a custom maxTextLength to rejection", async () => {
    const h = makeHarness({ options: { limits: { maxTextLength: 5 } } });
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: "abcdefgh", mode: "steer" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("text is 8 characters; maximum is 5");
    expect(h.calls.prompt).toHaveLength(0);
  });
});
