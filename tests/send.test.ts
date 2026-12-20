import { describe, expect, test } from "bun:test";
import { makeHarness, createChild, sessionInfo, cleanups } from "./harness";
import { validateSchema } from "./schema";

describe("send tool", () => {
  test("send defaults to steer and preserves delivery", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "go", format: "json" },
        { sessionID: "ses_parent" },
      );
    expect(h.calls.prompt).toEqual([
      {
        sessionID: "ses_child",
        text: "go",
        delivery: "steer",
        resume: true,
      },
    ]);
    expect(result.output.delivery).toBe("steer");
    expect(result.output.resume).toBe(true);
    expect(result.content).toContain("Steering message sent to");
    expect(result.content).toContain("delivery=steer");
  });

  test("send queue reports queued and the queue label", async () => {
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
    expect(result.output.delivery).toBe("queue");
    expect(result.output.queued).toBe(true);
    expect(result.content).toContain("Message queued for");
    expect(result.content).toContain("queued=true");
  });

  test("send context injects a synthetic message without waking", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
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
    expect(h.calls.prompt).toHaveLength(0);
    expect(h.calls.synthetic).toEqual([
      {
        sessionID: "ses_child",
        text: "note",
        description: "state",
        metadata: { source: "subagent-tools" },
        resume: false,
      },
    ]);
    expect(result.output.delivery).toBe("next-step");
    expect(result.output.resume).toBe(false);
    expect(result.output.description).toBe("state");
    expect(result.content).toContain("Context injected into");
    expect(result.content).not.toContain("resume=");
  });

  test("send context rejects resume true", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    await expect(
      h.tools.get("send").execute(
        {
          sessionID: "ses_child",
          text: "note",
          mode: "context",
          resume: true,
        },
        { sessionID: "ses_parent" },
      ),
    ).rejects.toThrow("does not support resume");
    expect(h.calls.synthetic).toHaveLength(0);
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("send rejects description on steer and queue", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    for (const mode of ["steer", "queue"] as const) {
      await expect(
        h.tools
          .get("send")
          .execute(
            { sessionID: "ses_child", text: "go", mode, description: "label" },
            { sessionID: "ses_parent" },
          ),
      ).rejects.toThrow('description is only supported for mode "context"');
    }
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("send validates an unknown mode", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: "go", mode: "bogus" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("mode is invalid");
    expect(h.calls.prompt).toHaveLength(0);
    expect(h.calls.synthetic).toHaveLength(0);
  });

  test("send validates blank and over-long text", async () => {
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

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: "x".repeat(16001), mode: "steer" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("text is 16001 characters; maximum is 16000");
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("send validates description length", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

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

  test("send rejects non-string text and description values", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());
    const tool = h.tools.get("send");

    await expect(
      tool.execute(
        { sessionID: "ses_child", text: 123, mode: "steer" },
        { sessionID: "ses_parent" },
      ),
    ).rejects.toThrow("text must be a string.");
    await expect(
      tool.execute(
        { sessionID: "ses_child", text: "note", mode: "context", description: 123 },
        { sessionID: "ses_parent" },
      ),
    ).rejects.toThrow("description must be a string.");
    expect(h.calls.prompt).toHaveLength(0);
    expect(h.calls.synthetic).toHaveLength(0);
  });

  test("send output schema covers every mode", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());
    const tool = h.tools.get("send");
    const objectSchema = tool.output.anyOf[1];

    for (const mode of ["steer", "queue", "context"] as const) {
      const result = await tool.execute(
        { sessionID: "ses_child", text: "go", mode, format: "json" },
        { sessionID: "ses_parent" },
      );
      expect(validateSchema(result.output, tool.output)).toEqual([]);
      expect(validateSchema(result.output, objectSchema)).toEqual([]);
    }
  });

  test("send honors sessionControlPolicy", async () => {
    const denied = makeHarness();
    denied.sessions.set("ses_other_parent", {
      id: "ses_other_parent",
      agent: "general",
      title: "Other parent",
      time: { created: 1, updated: 2 },
    });
    createChild(denied, "ses_foreign", "ses_other_parent");
    cleanups.push(await denied.setup());

    await expect(
      denied.tools
        .get("send")
        .execute(
          { sessionID: "ses_foreign", text: "go", mode: "steer" },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("not a descendant");

    const allowed = makeHarness({ options: { sessionControlPolicy: "all" } });
    createChild(allowed, "ses_foreign", "ses_other_parent");
    cleanups.push(await allowed.setup());

    await allowed.tools
      .get("send")
      .execute(
        { sessionID: "ses_foreign", text: "note", mode: "context" },
        { sessionID: "ses_parent" },
      );
    expect(allowed.calls.synthetic).toHaveLength(1);
  });

  test("send works under readPolicy none", async () => {
    const h = makeHarness({ options: { readPolicy: "none" } });
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());

    const result = await h.tools
      .get("send")
      .execute(
        { sessionID: "ses_child", text: "go", mode: "steer" },
        { sessionID: "ses_parent" },
      );
    expect(h.calls.prompt).toHaveLength(1);
    expect(result.content).toContain("Steering message sent to");
  });

  test("send reports observed status and pending", async () => {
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
    expect(result.output.active).toBe(false);
    expect(result.output.pending).toBe(true);
    expect(result.output.queued).toBeUndefined();
  });

  test("send reports a server-reported delivery", async () => {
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
  });

  test("send reports an abort during admission", async () => {
    const h = makeHarness();
    createChild(h, "ses_child", "ses_parent");
    cleanups.push(await h.setup());
    const controller = new AbortController();
    h.ctx.session.prompt = async () => {
      controller.abort();
      throw new Error("aborted");
    };

    await expect(
      h.tools
        .get("send")
        .execute(
          { sessionID: "ses_child", text: "go", mode: "steer" },
          { sessionID: "ses_parent", signal: controller.signal },
        ),
    ).rejects.toThrow("may or may not have been accepted");
  });
});
