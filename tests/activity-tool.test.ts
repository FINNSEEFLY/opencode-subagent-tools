import { describe, expect, test } from "bun:test";
import { cleanups, createChild, makeHarness, sessionInfo } from "./harness";
import type { Harness, HarnessOptions } from "./harness";
import { validateSchema } from "./schema";

type Part = Record<string, any>;

const textPart = (text: string): Part => ({ type: "text", text });

const filePart = (uri: string, mime: string, name?: string): Part => ({
  type: "file",
  uri,
  mime,
  ...(name !== undefined ? { name } : {}),
});

const toolPart = (
  id: string,
  name: string,
  state: Record<string, any>,
  extra: Record<string, any> = {},
): Part => ({
  id,
  type: "tool",
  name,
  ...extra,
  state,
});

const assistant = (content: Part[], extra: Record<string, any> = {}): Part => ({
  id: "msg_1",
  type: "assistant",
  content,
  ...extra,
});

const compaction = (
  status: string,
  summary: string,
  extra: Record<string, any> = {},
): Part => ({
  id: "msg_compaction",
  type: "compaction",
  status,
  summary,
  ...extra,
});

const finishedChild = (h: Harness) =>
  h.sessions.set(
    "ses_child",
    sessionInfo("ses_child", "ses_parent", {
      outcome: "succeeded",
      time: { created: 1, updated: 2, idle: 2 },
    }),
  );

const setup = async (options: HarnessOptions = {}, finished = true): Promise<Harness> => {
  const h = makeHarness(options);
  if (finished) finishedChild(h);
  else createChild(h, "ses_child", "ses_parent");
  cleanups.push(await h.setup());
  return h;
};

const setContext = (h: Harness, messages: unknown) => {
  h.ctx.session.context = async () =>
    typeof messages === "function" ? messages() : messages;
};

const activity = (
  h: Harness,
  input: Record<string, unknown>,
  context: Record<string, unknown> = { sessionID: "ses_parent" },
): Promise<any> => h.tools.get("activity").execute(input, context);

const jsonCall = (
  h: Harness,
  input: Record<string, unknown>,
  context: Record<string, unknown> = { sessionID: "ses_parent" },
): Promise<any> => activity(h, { ...input, format: "json" }, context);

const blockOf = (char: string): string => char.repeat(60);

const hasLoneSurrogate = (value: string): boolean => {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
};

describe("activity input", () => {
  test("description names every include section, including toolCalls and compactionSummary", async () => {
    const h = await setup();
    const tool = h.tools.get("activity");
    for (const section of tool.input.properties.include.items.enum) {
      expect(tool.description).toContain(`\`${section}\``);
    }
    expect(tool.input.properties.include.items.enum).toEqual([
      "state",
      "background",
      "pendingPermissions",
      "toolCalls",
      "lastText",
      "lastError",
      "compactionSummary",
    ]);
  });

  test("requires include and rejects missing, empty, duplicate, unknown, and toolCalls without section", async () => {
    const h = await setup();
    let reads = 0;
    const originalGet = h.ctx.session.get;
    h.ctx.session.get = async (...args: any[]) => {
      reads++;
      return originalGet(...args);
    };
    const context = { sessionID: "ses_parent" };

    await expect(
      h.tools.get("activity").execute({ sessionID: "ses_child" }, context),
    ).rejects.toThrow("include is required");
    await expect(
      h.tools
        .get("activity")
        .execute({ sessionID: "ses_child", include: "state" }, context),
    ).rejects.toThrow("include must be an array");
    await expect(
      h.tools.get("activity").execute({ sessionID: "ses_child", include: [] }, context),
    ).rejects.toThrow("include is empty");
    await expect(
      h.tools
        .get("activity")
        .execute({ sessionID: "ses_child", include: ["state", "state"] }, context),
    ).rejects.toThrow("duplicate");
    await expect(
      h.tools
        .get("activity")
        .execute({ sessionID: "ses_child", include: ["bogus"] }, context),
    ).rejects.toThrow("Unknown include");
    await expect(
      h.tools
        .get("activity")
        .execute({ sessionID: "ses_child", include: ["activeTools"] }, context),
    ).rejects.toThrow("Unknown include");
    await expect(
      h.tools.get("activity").execute({ sessionID: "ses_child", include: [42] }, context),
    ).rejects.toThrow("Unknown include");
    await expect(
      h.tools.get("activity").execute(
        {
          sessionID: "ses_child",
          include: ["state"],
          toolCalls: { scope: "active" },
        },
        context,
      ),
    ).rejects.toThrow('toolCalls requires include to contain "toolCalls"');

    expect(reads).toBe(0);
  });

  test("rejects a non-integer or out-of-range maxChars and accepts 200..12000", async () => {
    const h = await setup();
    const context = { sessionID: "ses_parent" };

    for (const maxChars of [100, 199, 12001, 200.5, "200", Number.NaN]) {
      await expect(
        h.tools
          .get("activity")
          .execute({ sessionID: "ses_child", include: ["state"], maxChars }, context),
      ).rejects.toThrow("maxChars");
    }

    for (const maxChars of [200, 4000, 12000]) {
      const result = await jsonCall(h, {
        sessionID: "ses_child",
        include: ["state"],
        maxChars,
      });
      expect(result.output.truncated).toBeUndefined();
    }

    const result = await jsonCall(h, { sessionID: "ses_child", include: ["state"] });
    expect(result.output.sessionID).toBe("ses_child");
  });

  test("rejects malformed toolCalls queries without reading the session", async () => {
    const h = await setup();
    let reads = 0;
    h.ctx.session.get = async () => {
      reads++;
      return undefined;
    };
    const context = { sessionID: "ses_parent" };
    const base = { sessionID: "ses_child", include: ["toolCalls"] };

    const invalid: Array<[unknown, string]> = [
      [null, "toolCalls must be an object"],
      [[], "toolCalls must be an object"],
      [{ bogus: true }, "Unknown toolCalls option"],
      [{ scope: "bogus" }, "toolCalls.scope"],
      [{ fields: "input" }, "toolCalls.fields"],
      [{ fields: ["bogus"] }, "Unknown toolCalls.fields"],
      [{ fields: ["input", "input"] }, "duplicate"],
      [{ limit: 0 }, "toolCalls.limit"],
      [{ limit: 101 }, "toolCalls.limit"],
      [{ limit: 1.5 }, "toolCalls.limit"],
      [{ ids: [] }, "toolCalls.ids"],
      [{ ids: "call_1" }, "toolCalls.ids"],
      [{ ids: [""] }, "toolCalls.ids"],
      [{ ids: ["call_1", "call_1"] }, "duplicate"],
      [{ name: "   " }, "toolCalls.name"],
      [{ statuses: [] }, "toolCalls.statuses"],
      [{ statuses: ["bogus"] }, "Unknown toolCalls.statuses"],
      [{ statuses: ["completed", "completed"] }, "duplicate"],
    ];

    for (const [toolCalls, message] of invalid) {
      await expect(
        h.tools
          .get("activity")
          .execute({ ...base, toolCalls } as Record<string, unknown>, context),
      ).rejects.toThrow(message);
    }
    expect(reads).toBe(0);
  });
});

describe("toolCalls selection and fields", () => {
  const now = 1_000_000_000_000;

  test("defaults to active streaming/running calls with structural fields only", async () => {
    const h = await setup();
    h.setNow(now);
    setContext(h, [
      assistant([
        toolPart(
          "call_stream",
          "stream",
          { status: "streaming", input: '{"partial":\n 1}' },
          { time: { created: 100 } },
        ),
        toolPart(
          "call_run",
          "run",
          { status: "running", input: { command: "ls" }, metadata: { pid: 7 } },
          {
            executed: true,
            time: { created: 100, ran: now - 45_000 },
          },
        ),
        toolPart("call_done", "done", {
          status: "completed",
          input: { command: "cat" },
          content: [textPart("finished output")],
        }),
        toolPart("call_bad", "bad", {
          status: "error",
          input: { command: "fail" },
          error: { type: "RuntimeError", message: "failed" },
        }),
      ]),
    ]);

    const result = await jsonCall(h, { sessionID: "ses_child", include: ["toolCalls"] });
    expect(result.output.toolCalls).toEqual([
      {
        id: "call_stream",
        name: "stream",
        status: "streaming",
        createdAt: 100,
      },
      {
        id: "call_run",
        name: "run",
        status: "running",
        executed: true,
        createdAt: 100,
        ranAt: now - 45_000,
        runningForMs: 45_000,
      },
    ]);
    for (const call of result.output.toolCalls) {
      for (const field of ["input", "output", "error", "metadata"]) {
        expect(call).not.toHaveProperty(field);
      }
    }
    expect(result.output.omittedToolCalls).toBeUndefined();
    expect(validateSchema(result.output, h.tools.get("activity").output)).toEqual([]);
  });

  test("requested fields never change selection: active calls stay even without output", async () => {
    const h = await setup();
    h.setNow(now);
    setContext(h, [
      assistant([
        toolPart(
          "call_stream",
          "stream",
          { status: "streaming", input: '{"partial":\n 1}' },
          { time: { created: 100 } },
        ),
        toolPart(
          "call_run",
          "run",
          { status: "running", input: { command: "ls" }, metadata: { pid: 7 } },
          { time: { created: 100, ran: now - 45_000 } },
        ),
        toolPart("call_done", "done", {
          status: "completed",
          input: { command: "cat" },
          content: [textPart("finished output")],
        }),
      ]),
    ]);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: {
        scope: "active",
        fields: ["input", "output", "error", "metadata"],
      },
    });
    expect(result.output.toolCalls).toEqual([
      {
        id: "call_stream",
        name: "stream",
        status: "streaming",
        createdAt: 100,
        input: '{"partial":  1}',
      },
      {
        id: "call_run",
        name: "run",
        status: "running",
        createdAt: 100,
        ranAt: now - 45_000,
        runningForMs: 45_000,
        input: '{"command":"ls"}',
        metadata: '{"pid":7}',
      },
    ]);
    expect(result.output.toolCalls[0]).not.toHaveProperty("output");
    expect(result.output.toolCalls[0]).not.toHaveProperty("error");
    expect(result.output.toolCalls[0]).not.toHaveProperty("metadata");
  });

  test("fields expose input, output text/files, error, metadata, executed, and timing", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart(
          "call_done",
          "done",
          {
            status: "completed",
            input: { command: "cat" },
            content: [
              textPart(""),
              textPart("   "),
              filePart("file:///a.txt", "text/plain", "a.txt"),
              { type: "reasoning", text: "do not use" },
              textPart("first"),
              textPart("second"),
            ],
            metadata: { exitCode: 0 },
          },
          { executed: true, time: { created: 10, ran: 20, completed: 45 } },
        ),
        toolPart(
          "call_bad",
          "bad",
          {
            status: "error",
            input: { command: "fail" },
            error: {
              type: "RuntimeError",
              message: "failed",
              status: 503,
              response: { body: "upstream unavailable" },
              retryAfterMs: 250,
            },
            content: [textPart("error output")],
            metadata: { attempt: 2 },
          },
          { time: { created: 50, ran: 60, completed: 90 } },
        ),
        toolPart("call_file", "file-only", {
          status: "completed",
          input: {},
          content: [filePart("file:///b.txt", "text/plain")],
        }),
        toolPart("call_empty", "empty", {
          status: "completed",
          input: {},
          content: [textPart(""), textPart("  ")],
        }),
      ]),
    ]);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: {
        scope: "all",
        fields: ["input", "output", "error", "metadata"],
      },
    });
    expect(result.output.toolCalls).toEqual([
      {
        id: "call_done",
        name: "done",
        status: "completed",
        executed: true,
        createdAt: 10,
        ranAt: 20,
        completedAt: 45,
        durationMs: 25,
        input: '{"command":"cat"}',
        output: {
          text: "first\n\nsecond",
          files: [{ uri: "file:///a.txt", mime: "text/plain", name: "a.txt" }],
        },
        metadata: '{"exitCode":0}',
      },
      {
        id: "call_bad",
        name: "bad",
        status: "error",
        createdAt: 50,
        ranAt: 60,
        completedAt: 90,
        durationMs: 30,
        input: '{"command":"fail"}',
        output: { text: "error output" },
        error: {
          type: "RuntimeError",
          message: "failed",
          status: 503,
          responseBody: "upstream unavailable",
          retryAfterMs: 250,
        },
        metadata: '{"attempt":2}',
      },
      {
        id: "call_file",
        name: "file-only",
        status: "completed",
        input: "{}",
        output: { files: [{ uri: "file:///b.txt", mime: "text/plain" }] },
      },
      {
        id: "call_empty",
        name: "empty",
        status: "completed",
        input: "{}",
      },
    ]);
    expect(validateSchema(result.output, h.tools.get("activity").output)).toEqual([]);
  });

  test("filters by ids, name, and statuses; missing ids become a warning", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart("call_1", "read", {
          status: "completed",
          input: { path: "a" },
          content: [textPart("a")],
        }),
        toolPart("call_2", "read", {
          status: "error",
          input: { path: "b" },
          error: { type: "E", message: "bad" },
        }),
        toolPart("call_3", "shell", {
          status: "completed",
          input: { command: "ls" },
          content: [textPart("out")],
        }),
      ]),
    ]);

    const byId = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "all", ids: ["call_2"], fields: ["output"] },
    });
    expect(byId.output.toolCalls.map((call: any) => call.id)).toEqual(["call_2"]);
    expect(byId.output.toolCalls[0]).not.toHaveProperty("output");

    const missing = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent", ids: ["call_1", "missing_1", "missing_2"] },
    });
    expect(missing.output.toolCalls.map((call: any) => call.id)).toEqual(["call_1"]);
    expect(missing.output.warning).toContain(
      "unknown tool call IDs: missing_1, missing_2",
    );

    const byName = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { name: "read" },
    });
    expect(byName.output.toolCalls).toEqual([]);

    const statuses = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent", statuses: ["error"] },
    });
    expect(statuses.output.toolCalls.map((call: any) => call.id)).toEqual(["call_2"]);

    const combined = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: {
        scope: "recent",
        name: "read",
        statuses: ["completed"],
        ids: ["call_1", "call_2"],
      },
    });
    expect(combined.output.toolCalls.map((call: any) => call.id)).toEqual(["call_1"]);

    const activeCompleted = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "active", statuses: ["completed"] },
    });
    expect(activeCompleted.output.toolCalls).toEqual([]);

    const onlyMissing = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { ids: ["nope"] },
    });
    expect(onlyMissing.output.toolCalls).toEqual([]);
    expect(onlyMissing.output.warning).toContain("unknown tool call IDs: nope");
  });

  test("applies default limits for recent and all scopes", async () => {
    const h = await setup();
    const parts: Part[] = [];
    for (let index = 1; index <= 101; index++) {
      parts.push(
        toolPart(`call_${index}`, "tool", {
          status: "completed",
          input: { index },
        }),
      );
    }
    setContext(h, [assistant(parts)]);

    const recent = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent" },
    });
    expect(recent.output.toolCalls).toHaveLength(10);
    expect(recent.output.toolCalls[0].id).toBe("call_92");
    expect(recent.output.omittedToolCalls).toBe(91);

    const all = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "all" },
    });
    expect(all.output.toolCalls).toHaveLength(100);
    expect(all.output.toolCalls[0].id).toBe("call_2");
    expect(all.output.omittedToolCalls).toBe(1);
  });

  test("recent and all scopes keep newest limit first, report omitted, and print oldest first", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart("call_1", "one", { status: "completed", input: {} }),
        toolPart("call_2", "two", { status: "completed", input: {} }),
        toolPart("call_3", "three", { status: "completed", input: {} }),
        toolPart("call_4", "four", {
          status: "running",
          input: { step: 4 },
        }),
      ]),
    ]);

    const recent = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent", limit: 2, fields: ["input"] },
    });
    expect(recent.output.toolCalls.map((call: any) => call.id)).toEqual([
      "call_3",
      "call_4",
    ]);
    expect(recent.output.omittedToolCalls).toBe(2);
    expect(recent.output.truncated).toBeUndefined();

    const all = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "all", limit: 3 },
    });
    expect(all.output.toolCalls.map((call: any) => call.id)).toEqual([
      "call_2",
      "call_3",
      "call_4",
    ]);
    expect(all.output.omittedToolCalls).toBe(1);

    const text = await activity(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent", limit: 2, fields: ["input"] },
    });
    expect(text.content).toContain("Tool calls (recent, 2 of 4):");
    expect(text.content.indexOf("- one")).toBe(-1);
    expect(text.content.indexOf("- three")).toBeLessThan(text.content.indexOf("- four"));
    expect(text.content).not.toContain("Some text was truncated");
  });

  test("a single call can be fetched by id even among duplicate tool names", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart("call_a", "read", {
          status: "completed",
          input: { path: "a" },
          content: [textPart("A")],
        }),
        toolPart("call_b", "read", {
          status: "completed",
          input: { path: "b" },
          content: [textPart("B")],
        }),
      ]),
    ]);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { ids: ["call_b"], scope: "recent", fields: ["input", "output"] },
    });
    expect(result.output.toolCalls).toEqual([
      {
        id: "call_b",
        name: "read",
        status: "completed",
        input: '{"path":"b"}',
        output: { text: "B" },
      },
    ]);
  });
});

describe("activity data", () => {
  test("returns requested arrays as empty arrays on a successful empty read", async () => {
    const h = await setup();
    setContext(h, []);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions", "toolCalls"],
    });
    expect(result.output.pendingPermissions).toEqual([]);
    expect(result.output.toolCalls).toEqual([]);
    expect(result.output.scope).toBe("since-last-compaction");
    expect(validateSchema(result.output, h.tools.get("activity").output)).toEqual([]);
  });

  test("omits scalars when the read has no data", async () => {
    const h = await setup();
    setContext(h, []);
    await h.fireIdle("ses_child", []);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["state", "background", "lastText", "lastError", "compactionSummary"],
    });
    expect(result.output.status).toBe("finished");
    expect(result.output.active).toBe(false);
    expect(result.output.backgroundJob).toBeUndefined();
    expect(result.output.lastText).toBeUndefined();
    expect(result.output.lastError).toBeUndefined();
    expect(result.output.compactionSummary).toBeUndefined();
  });

  test("keeps state and background when context is malformed", async () => {
    const h = await setup();
    await h.fireIdle("ses_child", [
      {
        kind: "shell",
        sessionID: "ses_child",
        shellID: "sh_1",
        command: "run",
      },
    ]);

    setContext(h, [null]);
    const malformed = await jsonCall(h, {
      sessionID: "ses_child",
      include: [
        "state",
        "background",
        "toolCalls",
        "lastText",
        "lastError",
        "compactionSummary",
      ],
    });
    expect(malformed.output.status).toBe("finished");
    expect(malformed.output.backgroundJob).toEqual({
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
    expect(malformed.output.toolCalls).toEqual([]);
    expect(malformed.output.lastText).toBeUndefined();
    expect(malformed.output.lastError).toBeUndefined();
    expect(malformed.output.compactionSummary).toBeUndefined();
    expect(malformed.output.warning).toContain("malformed");

    setContext(h, {});
    const noList = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["state", "toolCalls"],
    });
    expect(noList.output.status).toBe("finished");
    expect(noList.output.toolCalls).toEqual([]);
    expect(noList.output.warning).toContain("no message list");
  });

  test("does not report requested ids as unknown when context is malformed or not a list", async () => {
    const h = await setup();
    for (const context of [[null], {}]) {
      setContext(h, context);
      const result = await jsonCall(h, {
        sessionID: "ses_child",
        include: ["toolCalls"],
        toolCalls: { ids: ["call_x"] },
      });
      expect(result.output.toolCalls).toEqual([]);
      expect(result.output.warning).toContain("context unavailable");
      expect(result.output.warning).not.toContain("unknown tool call IDs");
    }
  });

  test("reports self status as running and omits the previous outcome", async () => {
    const h = await setup();
    h.sessions.set(
      "ses_parent",
      sessionInfo("ses_parent", "ses_root", {
        outcome: "succeeded",
        time: { created: 1, updated: 3, idle: 3 },
      }),
    );
    setContext(h, []);

    const result = await jsonCall(
      h,
      { sessionID: "ses_parent", include: ["state"] },
      { sessionID: "ses_parent" },
    );
    expect(result.output.status).toBe("running");
    expect(result.output.outcome).toBeUndefined();
    expect(result.output.active).toBe(true);
  });

  test("returns latest text and compaction summary, and structures lastError", async () => {
    const h = await setup();
    setContext(h, [
      compaction("completed", "first summary"),
      assistant([
        toolPart("call_old", "old", {
          status: "error",
          error: { type: "OldError", message: "boom" },
        }),
      ]),
      compaction("running", "running summary"),
      compaction("completed", "latest summary"),
      assistant([textPart("older text")], {
        error: { type: "AssistantError", message: "assistant failed" },
      }),
      assistant([
        textPart("newest part one"),
        textPart("newest part two"),
        toolPart("call_error", "read", {
          status: "error",
          input: { path: "a" },
          error: {
            type: "ReadError",
            message: "not found",
            status: 404,
            response: { body: "missing" },
            retryAfterMs: 10,
          },
        }),
      ]),
    ]);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["lastText", "lastError", "compactionSummary"],
    });
    expect(result.output.lastText).toBe("newest part one\n\nnewest part two");
    expect(result.output.lastError).toEqual({
      source: "tool",
      type: "ReadError",
      message: "not found",
      status: 404,
      responseBody: "missing",
      retryAfterMs: 10,
      toolID: "call_error",
      toolName: "read",
    });
    expect(result.output.compactionSummary).toBe("latest summary");
    expect(validateSchema(result.output, h.tools.get("activity").output)).toEqual([]);

    setContext(h, [
      assistant([
        toolPart("call_old", "old", {
          status: "error",
          error: { type: "OldError", message: "boom" },
        }),
      ]),
      assistant([], { error: { type: "AssistantError", message: "failed" } }),
    ]);
    const assistantError = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["lastError"],
    });
    expect(assistantError.output.lastError).toEqual({
      source: "assistant",
      type: "AssistantError",
      message: "failed",
    });
  });

  test("limits transcript sections to messages after the latest completed compaction", async () => {
    const h = await setup();
    setContext(h, [
      assistant(
        [
          textPart("old text"),
          toolPart("call_before", "old", {
            status: "completed",
            input: { old: true },
          }),
          toolPart("call_before_error", "old", {
            status: "error",
            error: { type: "OldError", message: "old failure" },
          }),
        ],
        { error: { type: "OldAssistantError", message: "old assistant failure" } },
      ),
      compaction("completed", "before summary"),
      compaction("running", "not a boundary"),
      compaction("completed", "latest summary"),
      assistant([
        textPart("new text"),
        toolPart("call_after", "read", {
          status: "completed",
          input: { path: "a" },
        }),
      ]),
    ]);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls", "lastText", "lastError", "compactionSummary"],
      toolCalls: { scope: "all", fields: ["input"] },
    });
    expect(result.output.toolCalls.map((call: any) => call.id)).toEqual(["call_after"]);
    expect(result.output.lastText).toBe("new text");
    expect(result.output.lastError).toBeUndefined();
    expect(result.output.compactionSummary).toBe("latest summary");

    setContext(h, [
      assistant([
        textPart("old text"),
        toolPart("call_old", "old", { status: "completed", input: {} }),
      ]),
      compaction("completed", "latest summary"),
    ]);
    const empty = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls", "lastText", "lastError", "compactionSummary"],
      toolCalls: { scope: "all" },
    });
    expect(empty.output.toolCalls).toEqual([]);
    expect(empty.output.lastText).toBeUndefined();
    expect(empty.output.lastError).toBeUndefined();
    expect(empty.output.compactionSummary).toBe("latest summary");

    setContext(h, [
      compaction("completed", "older summary"),
      compaction("completed", "", { summary: undefined }),
      assistant([textPart("after empty summary")]),
    ]);
    const noSummary = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["compactionSummary", "lastText"],
    });
    expect(noSummary.output.compactionSummary).toBeUndefined();
    expect(noSummary.output.lastText).toBe("after empty summary");
  });

  test("maps pending permission requests with resources, metadata, message, and source", async () => {
    const h = await setup();
    const calls: any[] = [];
    h.ctx.permission.list = async (value: any) => {
      calls.push(value);
      return [
        {
          id: "perm_1",
          sessionID: "ses_child",
          action: "shell",
          resources: ["bash", "sh_1"],
          metadata: { command: "npm test" },
          message: "run tests?",
          source: { type: "tool", messageID: "msg_1", id: "call_1" },
        },
        {
          id: "perm_2",
          sessionID: "ses_child",
          action: "edit",
          resources: [],
          source: { type: "tool", messageID: "", id: "call_2" },
        },
      ];
    };

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions"],
    });
    expect(result.output.pendingPermissions).toEqual([
      {
        id: "perm_1",
        action: "shell",
        resources: ["bash", "sh_1"],
        metadata: '{"command":"npm test"}',
        message: "run tests?",
        source: { messageID: "msg_1", toolCallID: "call_1" },
      },
      { id: "perm_2", action: "edit", resources: [] },
    ]);
    expect(calls).toEqual([{ sessionID: "ses_child" }]);
    expect(h.calls.permission).toHaveLength(0);
    expect(validateSchema(result.output, h.tools.get("activity").output)).toEqual([]);

    const text = await activity(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions"],
    });
    expect(text.content).toContain(
      "Pending permissions: shell [perm_1] resources=[bash, sh_1] source=call_1; edit [perm_2] resources=[]",
    );
  });

  test("omits malformed pending permissions and adds a warning", async () => {
    const h = await setup();
    h.ctx.permission.list = async () => [
      { id: "perm_1", sessionID: "ses_child", action: "shell" },
    ];

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions"],
    });
    expect(result.output.pendingPermissions).toBeUndefined();
    expect(result.output.warning).toContain("pendingPermissions is omitted");
  });

  test("uses the background probe fallback when the store has no snapshot", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart("call_shell", "shell", {
          status: "running",
          input: { command: "sleep" },
        }),
      ]),
    ]);
    let contextReads = 0;
    const read = h.ctx.session.context;
    h.ctx.session.context = async (...args: any[]) => {
      contextReads++;
      return read(...args);
    };

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["background", "toolCalls"],
    });
    expect(result.output.backgroundJob).toEqual({
      kinds: ["shell"],
      stateUnknown: true,
    });
    expect(result.output.toolCalls).toEqual([
      { id: "call_shell", name: "shell", status: "running" },
    ]);
    expect(contextReads).toBe(1);
  });

  test("renders job details for every background kind in text", async () => {
    const h = await setup();
    await h.fireIdle("ses_child", [
      {
        kind: "image",
        sessionID: "ses_child",
        path: "out.png",
        model: "model",
      },
      {
        kind: "video",
        sessionID: "ses_child",
        path: "out.mp4",
      },
      {
        kind: "subagent",
        sessionID: "ses_child",
        childSessionID: "ses_grand",
        agent: "general",
        description: "task",
      },
      {
        kind: "codemode",
        sessionID: "ses_child",
        jobID: "cm_1",
      },
    ]);
    setContext(h, []);

    const result = await activity(h, {
      sessionID: "ses_child",
      include: ["background"],
    });
    expect(result.content).toContain(
      "Background: image,video,subagent,codemode — out.png (model); out.mp4; ses_grand (general: task); cm_1",
    );
  });

  test("renders background job details in text", async () => {
    const h = await setup();
    await h.fireIdle("ses_child", [
      {
        kind: "shell",
        sessionID: "ses_child",
        shellID: "sh_1",
        command: "npm test",
      },
    ]);
    setContext(h, []);

    const result = await activity(h, {
      sessionID: "ses_child",
      include: ["background"],
    });
    expect(result.content).toContain('Background: shell — sh_1 "npm test"');
  });

  test("reads context once when state, background, and transcript sections all need it", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart("call_shell", "shell", {
          status: "running",
          input: { command: "sleep" },
        }),
      ]),
    ]);
    let contextReads = 0;
    const read = h.ctx.session.context;
    h.ctx.session.context = async (...args: any[]) => {
      contextReads++;
      return read(...args);
    };

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["state", "background", "toolCalls"],
    });
    expect(result.output.status).toBe("finished");
    expect(result.output.active).toBe(true);
    expect(result.output.backgroundJob).toEqual({
      kinds: ["shell"],
      stateUnknown: true,
    });
    expect(result.output.toolCalls).toEqual([
      { id: "call_shell", name: "shell", status: "running" },
    ]);
    expect(contextReads).toBe(1);
  });

  test("reuses a failed context read for the background probe and transcript warning", async () => {
    const h = await setup();
    let contextReads = 0;
    h.ctx.session.context = async () => {
      contextReads++;
      throw new Error("context broken");
    };

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["state", "background", "toolCalls", "lastText"],
    });
    expect(contextReads).toBe(1);
    expect(result.output.status).toBe("finished");
    expect(result.output.active).toBe(true);
    expect(result.output.backgroundJob).toEqual({ kinds: [], stateUnknown: true });
    expect(result.output.toolCalls).toBeUndefined();
    expect(result.output.lastText).toBeUndefined();
    expect(result.output.warning).toContain("context broken");
  });

  test("reports stateUnknown when the background probe fails", async () => {
    const h = await setup();
    h.ctx.session.context = async () => {
      throw new Error("context broken");
    };

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["state", "background"],
    });
    expect(result.output.status).toBe("finished");
    expect(result.output.active).toBe(true);
    expect(result.output.backgroundJob).toEqual({ kinds: [], stateUnknown: true });
    expect(result.output.warning).toBeUndefined();
  });

  test("state treats unverified background work as active without requesting background", async () => {
    const h = await setup();
    let contextReads = 0;
    const read = h.ctx.session.context;
    h.ctx.session.context = async (...args: any[]) => {
      contextReads++;
      return read(...args);
    };

    const state = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["state"],
    });
    expect(state.output.status).toBe("finished");
    expect(state.output.active).toBe(true);
    expect(state.output.backgroundJob).toBeUndefined();
    expect(contextReads).toBe(1);

    await h.fireIdle("ses_child", []);
    const known = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["state"],
    });
    expect(known.output.active).toBe(false);
    expect(contextReads).toBe(1);
  });

  test("does not read context when no state, background, or transcript section is requested", async () => {
    const h = await setup();
    let contextReads = 0;
    h.ctx.session.context = async () => {
      contextReads++;
      return [];
    };

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions"],
    });
    expect(result.output.pendingPermissions).toEqual([]);
    expect(contextReads).toBe(0);
  });

  test("joins warnings in permission and transcript order", async () => {
    const h = await setup();
    h.ctx.permission.list = async () => {
      throw new Error("perm broken");
    };
    h.ctx.session.context = async () => {
      throw new Error("ctx broken");
    };

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions", "toolCalls"],
      toolCalls: { ids: ["missing"] },
    });
    expect(result.output.pendingPermissions).toBeUndefined();
    expect(result.output.toolCalls).toBeUndefined();
    expect(result.output.warning).toBe(
      "pending permissions could not be read: perm broken; context unavailable: ctx broken",
    );
  });

  test("adds the since-last-compaction scope only for transcript sections", async () => {
    const h = await setup();
    setContext(h, []);

    for (const include of [["state"], ["background"], ["pendingPermissions"]]) {
      const result = await jsonCall(h, { sessionID: "ses_child", include });
      expect(result.output.scope).toBeUndefined();
    }

    for (const include of [
      ["toolCalls"],
      ["lastText"],
      ["lastError"],
      ["compactionSummary"],
    ]) {
      const result = await jsonCall(h, { sessionID: "ses_child", include });
      expect(result.output.scope).toBe("since-last-compaction");
    }
  });
});

describe("activity budget and text", () => {
  test("prioritizes lastError, then newest call output before input, then lastText", async () => {
    const h = await setup();
    const errorText = "E".repeat(80);
    const outputText = "O".repeat(120);
    const inputText = "I".repeat(120);
    setContext(h, [
      assistant(
        [
          toolPart("call_1", "done", {
            status: "completed",
            input: { payload: inputText },
            content: [textPart(outputText)],
          }),
        ],
        { error: { type: "TestError", message: errorText } },
      ),
    ]);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls", "lastText", "lastError"],
      toolCalls: { scope: "recent", fields: ["input", "output"] },
      maxChars: 200,
    });
    expect(result.output.lastError.type).toBe("TestError");
    expect(result.output.lastError.message.length).toBeGreaterThan(0);
    expect(result.output.toolCalls[0].output?.text?.length ?? 0).toBeGreaterThan(0);
    expect(result.output.toolCalls[0].input?.length ?? 0).toBeLessThan(inputText.length);
    expect(result.output.truncated).toBe(true);

    setContext(h, [
      assistant([
        toolPart("call_1", "done", {
          status: "completed",
          input: { payload: inputText },
          content: [textPart(outputText)],
        }),
      ]),
    ]);
    const outputFirst = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent", fields: ["input", "output"] },
      maxChars: 200,
    });
    expect(outputFirst.output.toolCalls[0].output.text).toBe(outputText);
    expect(outputFirst.output.toolCalls[0].input.endsWith("…")).toBe(true);
    expect(outputFirst.output.truncated).toBe(true);

    const outputOnly = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent", fields: ["output"] },
      maxChars: 200,
    });
    expect(outputOnly.output.toolCalls[0].output.text).toBe(outputText);
    expect(outputOnly.output.toolCalls[0]).not.toHaveProperty("input");
  });

  test("spends the remaining budget on lastText and then compactionSummary", async () => {
    const h = await setup();
    const output = "O".repeat(50);
    const lastText = "START" + "x".repeat(82) + "END";
    setContext(h, [
      compaction("completed", "S".repeat(80)),
      assistant(
        [
          textPart(lastText),
          toolPart("call_1", "done", {
            status: "completed",
            input: { p: "I".repeat(50) },
            content: [textPart(output)],
          }),
        ],
        { error: { type: "E", message: "ERR" } },
      ),
    ]);

    const fits = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls", "lastText", "lastError", "compactionSummary"],
      toolCalls: { scope: "recent", fields: ["input", "output"] },
      maxChars: 240,
    });
    expect(fits.output.lastError).toEqual({
      source: "assistant",
      type: "E",
      message: "ERR",
    });
    expect(fits.output.toolCalls[0].output.text).toBe(output);
    expect(fits.output.toolCalls[0].input).toBe(`{"p":"${"I".repeat(50)}"}`);
    expect(fits.output.lastText).toBe(lastText);
    expect(fits.output.compactionSummary).toBe(`${"S".repeat(38)}…`);
    expect(fits.output.truncated).toBe(true);

    const tight = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls", "lastText", "lastError", "compactionSummary"],
      toolCalls: { scope: "recent", fields: ["input", "output"] },
      maxChars: 200,
    });
    expect(tight.output.lastError).toEqual({
      source: "assistant",
      type: "E",
      message: "ERR",
    });
    expect(tight.output.toolCalls[0].output.text).toBe(output);
    expect(tight.output.toolCalls[0].input).toBe(`{"p":"${"I".repeat(50)}"}`);
    expect(tight.output.lastText.startsWith("…")).toBe(true);
    expect(tight.output.lastText.endsWith("END")).toBe(true);
    expect(tight.output.compactionSummary).toBeUndefined();
    expect(tight.output.truncated).toBe(true);
  });

  test("cuts responseBody after the error message and omits it when the message uses the budget", async () => {
    const h = await setup();
    setContext(h, [
      assistant([], {
        error: {
          type: "E",
          message: "M".repeat(10),
          response: { body: "B".repeat(300) },
        },
      }),
    ]);

    const partial = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["lastError"],
      maxChars: 200,
    });
    expect(partial.output.lastError.message).toBe("M".repeat(10));
    expect(partial.output.lastError.responseBody).toBe(`${"B".repeat(189)}…`);
    expect(partial.output.truncated).toBe(true);

    setContext(h, [
      assistant([], {
        error: {
          type: "E",
          message: "M".repeat(250),
          response: { body: "B".repeat(300) },
        },
      }),
    ]);
    const messageOnly = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["lastError"],
      maxChars: 200,
    });
    expect(messageOnly.output.lastError.message).toBe(`${"M".repeat(199)}…`);
    expect(messageOnly.output.lastError).not.toHaveProperty("responseBody");
    expect(messageOnly.output.truncated).toBe(true);
  });

  test("allocates newest calls first and within a call error, output, input, metadata", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart("call_old", "old", {
          status: "completed",
          input: { value: blockOf("i") },
          content: [textPart(blockOf("o"))],
        }),
        toolPart("call_new", "new", {
          status: "error",
          input: { value: blockOf("I") },
          error: { type: "E", message: "new-error" },
          content: [textPart(blockOf("O"))],
          metadata: { key: blockOf("M") },
        }),
      ]),
    ]);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "all", fields: ["input", "output", "error", "metadata"] },
      maxChars: 200,
    });
    const [oldCall, newCall] = result.output.toolCalls;
    expect(newCall.error).toEqual({ type: "E", message: "new-error" });
    expect(newCall.output?.text).toBe(blockOf("O"));
    expect(newCall.input).toBe(`{"value":"${blockOf("I")}"}`);
    expect(newCall.metadata.endsWith("…")).toBe(true);
    expect(newCall.metadata.length).toBeLessThan(80);
    expect(oldCall.output).toBeUndefined();
    expect(oldCall.input).toBeUndefined();
    expect(result.output.truncated).toBe(true);
  });

  test("uses head cuts for errors/compaction/input and tail cuts for lastText, without splitting emoji or entities", async () => {
    const h = await setup();
    const longText = "s".repeat(300) + "TEXTEND";
    setContext(h, [
      compaction("completed", "SUMMARYSTART" + "c".repeat(300)),
      assistant([textPart(longText)], {
        error: {
          type: "TestError",
          message: "ERRORSTART" + "e".repeat(300),
          response: { body: "BODYSTART" + "b".repeat(300) },
        },
      }),
      assistant([
        toolPart("call_emoji", "emoji", {
          status: "running",
          input: "a".repeat(198) + "😀" + "b".repeat(50),
        }),
        toolPart("call_entity", "entity", {
          status: "running",
          input: "x".repeat(194) + "&amp;" + "y".repeat(50),
        }),
      ]),
    ]);

    const lastError = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["lastError"],
      maxChars: 200,
    });
    expect(lastError.output.lastError.message.startsWith("ERRORSTART")).toBe(true);
    expect(lastError.output.lastError.message.endsWith("…")).toBe(true);
    expect(lastError.output.lastError.responseBody).toBeUndefined();
    expect(lastError.output.truncated).toBe(true);

    const text = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["lastText"],
      maxChars: 200,
    });
    expect(text.output.lastText.startsWith("…")).toBe(true);
    expect(text.output.lastText.endsWith("TEXTEND")).toBe(true);
    expect(text.output.truncated).toBe(true);

    const summary = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["compactionSummary"],
      maxChars: 200,
    });
    expect(summary.output.compactionSummary.startsWith("SUMMARYSTART")).toBe(true);
    expect(summary.output.compactionSummary.endsWith("…")).toBe(true);

    const emojiResult = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { fields: ["input"] },
      maxChars: 450,
    });
    const emoji = emojiResult.output.toolCalls.find(
      (call: any) => call.id === "call_emoji",
    );
    const entity = emojiResult.output.toolCalls.find(
      (call: any) => call.id === "call_entity",
    );
    expect(entity.input).toContain("&amp;");
    expect(emoji.input).toContain("😀");
    expect(emoji.input.endsWith("…")).toBe(true);
    expect(hasLoneSurrogate(emoji.input)).toBe(false);
  });

  test("never splits a surrogate pair or XML entity in a single tool input", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart("call_emoji", "emoji", {
          status: "running",
          input: "a".repeat(198) + "😀" + "b".repeat(50),
        }),
      ]),
    ]);
    const emojiResult = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { fields: ["input"] },
      maxChars: 200,
    });
    const emoji = emojiResult.output.toolCalls[0].input as string;
    expect(emoji).toContain("😀");
    expect(emoji.endsWith("…")).toBe(true);
    expect(hasLoneSurrogate(emoji)).toBe(false);

    setContext(h, [
      assistant([
        toolPart("call_entity", "entity", {
          status: "running",
          input: "x".repeat(194) + "&amp;" + "y".repeat(50),
        }),
      ]),
    ]);
    const entityResult = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { fields: ["input"] },
      maxChars: 200,
    });
    const entity = entityResult.output.toolCalls[0].input as string;
    expect(entity.endsWith("&amp;…")).toBe(true);
    expect(entity).not.toContain("&am…");
  });

  test("renders text only for requested sections and renders every section", async () => {
    const h = await setup();
    await h.fireIdle("ses_child", [
      {
        kind: "shell",
        sessionID: "ses_child",
        shellID: "sh_1",
        command: "run",
      },
    ]);
    h.ctx.permission.list = async () => [
      {
        id: "perm_1",
        sessionID: "ses_child",
        action: "shell",
        resources: ["bash"],
        source: { type: "tool", messageID: "msg_1", id: "call_2" },
      },
    ];
    setContext(h, [
      compaction("completed", "earlier work"),
      assistant(
        [
          textPart("final answer"),
          toolPart(
            "call_1",
            "read",
            {
              status: "completed",
              input: { file: "a" },
              content: [textPart("contents"), filePart("file:///a.txt", "text/plain")],
            },
            { time: { created: 10, ran: 20, completed: 32 } },
          ),
          toolPart(
            "call_2",
            "bad",
            {
              status: "error",
              input: { file: "b" },
              error: { type: "ReadError", message: "missing" },
            },
            { time: { created: 40, ran: 50, completed: 60 } },
          ),
        ],
        { error: { type: "FinalError", message: "last failure" } },
      ),
    ]);

    const active = await activity(h, {
      sessionID: "ses_child",
      include: ["state"],
    });
    expect(active.content).toContain("State: finished");
    expect(active.content).not.toContain("Tool calls:");
    expect(active.content).not.toContain("Pending permissions:");
    expect(active.content).not.toContain("Last assistant text:");
    expect(active.content).not.toContain("Compaction summary:");
    expect(active.content).not.toContain("Scope:");

    const result = await activity(h, {
      sessionID: "ses_child",
      include: ["state", "background", "pendingPermissions", "toolCalls"],
      toolCalls: { scope: "recent", fields: ["input", "output", "error"] },
      maxChars: 4000,
    });
    expect(result.content).toContain("State: finished; last run succeeded");
    expect(result.content).toContain('Background: shell — sh_1 "run"');
    expect(result.content).toContain(
      "Pending permissions: shell [perm_1] resources=[bash] source=call_2",
    );
    expect(result.content).toContain("Tool calls (recent):");
    expect(result.content).toContain(
      '- read (completed, 12ms) [call_1]: {"file":"a"} => contents => [file: file:///a.txt (text/plain)]',
    );
    expect(result.content).toContain(
      '- bad (error, 10ms) [call_2]: {"file":"b"} => error: ReadError: missing',
    );

    const full = await jsonCall(h, {
      sessionID: "ses_child",
      include: [
        "state",
        "background",
        "pendingPermissions",
        "toolCalls",
        "lastText",
        "lastError",
        "compactionSummary",
      ],
      toolCalls: {
        scope: "recent",
        fields: ["input", "output", "error", "metadata"],
      },
    });
    expect(full.output.status).toBe("finished");
    expect(full.output.outcome).toBe("succeeded");
    expect(full.output.backgroundJob.kinds).toEqual(["shell"]);
    expect(full.output.pendingPermissions).toHaveLength(1);
    expect(full.output.toolCalls).toHaveLength(2);
    expect(full.output.lastText).toBe("final answer");
    expect(full.output.lastError).toEqual({
      source: "assistant",
      type: "FinalError",
      message: "last failure",
    });
    expect(full.output.compactionSummary).toBe("earlier work");
    expect(full.output.scope).toBe("since-last-compaction");
    expect(validateSchema(full.output, h.tools.get("activity").output)).toEqual([]);

    const fullText = await activity(h, {
      sessionID: "ses_child",
      include: [
        "lastText",
        "lastError",
        "compactionSummary",
        "toolCalls",
        "pendingPermissions",
      ],
      toolCalls: { scope: "all" },
      maxChars: 4000,
    });
    expect(fullText.content).toContain("Last assistant text:\nfinal answer");
    expect(fullText.content).toContain("Last error: FinalError: last failure");
    expect(fullText.content).toContain("Compaction summary:\nearlier work");
    expect(fullText.content).toContain("Scope: since last compaction");

    setContext(h, []);
    const none = await activity(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions", "toolCalls"],
    });
    expect(none.content).toContain("Pending permissions: shell [perm_1]");
    expect(none.content).toContain("Tool calls: none");

    h.ctx.permission.list = async () => [];
    const empty = await activity(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions", "toolCalls"],
    });
    expect(empty.content).toContain("Pending permissions: none");
    expect(empty.content).toContain("Tool calls: none");
  });

  test("renders metadata and truncation/warning lines in text output", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        toolPart("call_1", "done", {
          status: "completed",
          input: { payload: "I".repeat(200) },
          content: [textPart("ok")],
          metadata: { exitCode: 0 },
        }),
      ]),
    ]);

    const metadata = await activity(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent", fields: ["metadata"] },
      maxChars: 200,
    });
    expect(metadata.content).toContain('metadata: {"exitCode":0}');

    const cut = await activity(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "recent", fields: ["input"] },
      maxChars: 200,
    });
    expect(cut.content).toContain("Some text was truncated to fit maxChars.");

    h.ctx.permission.list = async () => {
      throw new Error("perm broken");
    };
    const warning = await activity(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions"],
      maxChars: 4000,
    });
    expect(warning.content).toContain(
      "Warning: pending permissions could not be read: perm broken",
    );
  });

  test("sanitizes session headings and permission fields in text output", async () => {
    const h = makeHarness();
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        agent: 'gen"eral\nX',
        title: 'Line one\nLine two "quoted"\u0007',
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    h.ctx.permission.list = async () => [
      {
        id: 'perm_1"',
        sessionID: "ses_child",
        action: "shell\nfake",
        resources: ['bash"x', "r\n2"],
        source: { type: "tool", messageID: "msg_1", id: "call_2\nx" },
      },
    ];
    cleanups.push(await h.setup());
    setContext(h, []);

    const result = await activity(h, {
      sessionID: "ses_child",
      include: ["pendingPermissions"],
    });
    expect(result.content).toContain(
      'Session ses_child (gen\\"eral X, "Line one Line two \\"quoted\\"")',
    );
    expect(result.content).toContain(
      'Pending permissions: shell fake [perm_1\\"] resources=[bash\\"x, r 2] source=call_2 x',
    );
    expect(result.content.split("\n")).toHaveLength(2);
  });

  test("renders tool error lines with tool name and id", async () => {
    const h = await setup();
    setContext(h, [
      assistant([
        textPart("x"),
        toolPart("call_2", "read", {
          status: "error",
          input: { file: "b" },
          error: { type: "ReadError", message: "missing" },
        }),
      ]),
    ]);
    const result = await activity(h, {
      sessionID: "ses_child",
      include: ["lastText", "lastError", "toolCalls"],
      toolCalls: { scope: "all", fields: ["input", "error"] },
      maxChars: 4000,
    });
    expect(result.content).not.toContain("Compaction summary:");
    expect(result.content).toContain("Tool calls (all):");
    expect(result.content).toContain(
      '- read (error) [call_2]: {"file":"b"} => error: ReadError: missing',
    );
    expect(result.content).toContain(
      "Last error: tool read [call_2]: ReadError: missing",
    );
  });

  test("runningForMs is returned only for active tools and durationMs for terminal ones", async () => {
    const h = await setup();
    const now = 1_000_000_000_000;
    h.setNow(now);
    setContext(h, [
      assistant([
        toolPart(
          "call_active",
          "active",
          { status: "running", input: {} },
          { time: { created: now - 50_000, ran: now - 45_000 } },
        ),
        toolPart(
          "call_done",
          "done",
          {
            status: "completed",
            input: {},
            content: [textPart("ok")],
          },
          { time: { created: now - 60_000, ran: now - 60_000, completed: now - 1_000 } },
        ),
        toolPart(
          "call_failed",
          "failed",
          {
            status: "error",
            input: {},
            error: { type: "E", message: "bad" },
          },
          { time: { created: now - 90_000, ran: now - 90_000, completed: now - 80_000 } },
        ),
      ]),
    ]);

    const result = await jsonCall(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      toolCalls: { scope: "all" },
    });
    const byId = Object.fromEntries(
      result.output.toolCalls.map((tool: any) => [tool.id, tool]),
    );
    expect(byId.call_active.runningForMs).toBe(45_000);
    expect(byId.call_active.durationMs).toBeUndefined();
    expect(byId.call_done.runningForMs).toBeUndefined();
    expect(byId.call_done.durationMs).toBe(59_000);
    expect(byId.call_failed.runningForMs).toBeUndefined();
    expect(byId.call_failed.durationMs).toBe(10_000);

    setContext(h, [
      assistant([
        toolPart(
          "call_seconds",
          "seconds",
          { status: "running", input: {} },
          { time: { ran: now - 45_000 } },
        ),
        toolPart(
          "call_minutes",
          "minutes",
          { status: "running", input: {} },
          { time: { ran: now - 252_000 } },
        ),
        toolPart(
          "call_hours",
          "hours",
          { status: "running", input: {} },
          { time: { ran: now - 7_500_000 } },
        ),
        toolPart(
          "call_days",
          "days",
          { status: "running", input: {} },
          { time: { ran: now - 273_600_000 } },
        ),
        toolPart(
          "call_millis",
          "millis",
          { status: "running", input: {} },
          { time: { ran: now - 500 } },
        ),
      ]),
    ]);
    const text = await activity(h, {
      sessionID: "ses_child",
      include: ["toolCalls"],
      maxChars: 4000,
    });
    expect(text.content).toContain("- seconds (running, 45s) [call_seconds]");
    expect(text.content).toContain("- minutes (running, 4m 12s) [call_minutes]");
    expect(text.content).toContain("- hours (running, 2h 5m) [call_hours]");
    expect(text.content).toContain("- days (running, 3d 4h) [call_days]");
    expect(text.content).toContain("- millis (running, 500ms) [call_millis]");
  });
});

describe("activity abort and safety", () => {
  test("aborts a transcript context read instead of returning a warning", async () => {
    const h = await setup();
    const controller = new AbortController();
    h.ctx.session.context = async () => {
      controller.abort();
      throw new Error("aborted");
    };

    await expect(
      jsonCall(
        h,
        { sessionID: "ses_child", include: ["toolCalls"] },
        { sessionID: "ses_parent", signal: controller.signal },
      ),
    ).rejects.toThrow("Aborted while reading context");
  });

  test("aborts an unverified background probe", async () => {
    const h = await setup();
    const controller = new AbortController();
    h.ctx.session.context = async () => {
      controller.abort();
      throw new Error("aborted");
    };

    await expect(
      jsonCall(
        h,
        { sessionID: "ses_child", include: ["state"] },
        { sessionID: "ses_parent", signal: controller.signal },
      ),
    ).rejects.toThrow("Aborted while reading background work");
  });

  test("passes the tool signal to permission.list", async () => {
    const h = await setup({
      permissionRequests: [
        {
          id: "perm_1",
          sessionID: "ses_child",
          action: "shell",
          resources: ["sh_1"],
        },
      ],
    });
    const controller = new AbortController();

    const result = await jsonCall(
      h,
      { sessionID: "ses_child", include: ["pendingPermissions"] },
      { sessionID: "ses_parent", signal: controller.signal },
    );
    expect(result.output.pendingPermissions).toEqual([
      { id: "perm_1", action: "shell", resources: ["sh_1"] },
    ]);
    expect(h.permissionListCalls).toHaveLength(1);
    expect(h.permissionListCalls[0].input).toEqual({ sessionID: "ses_child" });
    expect(h.permissionListCalls[0].options.signal).toBe(controller.signal);
  });

  test("aborts a pending permissions read after the request resolves", async () => {
    const h = await setup();
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    h.ctx.permission.list = async (_input: any, options?: any) => {
      received = options?.signal;
      controller.abort();
      return [];
    };

    await expect(
      jsonCall(
        h,
        { sessionID: "ses_child", include: ["pendingPermissions"] },
        { sessionID: "ses_parent", signal: controller.signal },
      ),
    ).rejects.toThrow("Aborted while reading pending permissions");
    expect(received).toBe(controller.signal);
  });

  test("aborts a pending permissions read when the request rejects", async () => {
    const h = await setup();
    const controller = new AbortController();
    h.ctx.permission.list = async (_input: any, options?: any) => {
      expect(options?.signal).toBe(controller.signal);
      controller.abort();
      throw new Error("aborted");
    };

    await expect(
      jsonCall(
        h,
        { sessionID: "ses_child", include: ["pendingPermissions"] },
        { sessionID: "ses_parent", signal: controller.signal },
      ),
    ).rejects.toThrow("Aborted while reading pending permissions");
  });

  test("denies a target outside readPolicy", async () => {
    const h = await setup();
    h.sessions.set("ses_foreign", {
      id: "ses_foreign",
      agent: "general",
      title: "Foreign",
      time: { created: 1, updated: 1, busy: 1 },
    });

    await expect(
      h.tools
        .get("activity")
        .execute(
          { sessionID: "ses_foreign", include: ["state"] },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("outside the caller's read scope");

    const disabled = await setup({ options: { readPolicy: "none" } });
    await expect(
      disabled.tools
        .get("activity")
        .execute(
          { sessionID: "ses_child", include: ["state"] },
          { sessionID: "ses_parent" },
        ),
    ).rejects.toThrow("reading sessions is disabled");
  });

  test("does not request subagent.control", async () => {
    const h = await setup();
    h.ctx.permission.list = async () => [
      {
        id: "perm_1",
        sessionID: "ses_child",
        action: "shell",
        resources: [],
      },
    ];
    setContext(h, [
      assistant([
        toolPart("call_1", "read", {
          status: "completed",
          input: { path: "a" },
          content: [textPart("x")],
        }),
      ]),
    ]);

    await jsonCall(h, {
      sessionID: "ses_child",
      include: [
        "state",
        "background",
        "pendingPermissions",
        "toolCalls",
        "lastText",
        "lastError",
        "compactionSummary",
      ],
      toolCalls: { fields: ["input", "output", "error", "metadata"] },
    });
    expect(h.calls.permission).toHaveLength(0);
  });
});
