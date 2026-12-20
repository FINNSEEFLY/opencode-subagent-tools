import { describe, expect, test } from "bun:test";
import { BACKGROUND_JOB_SCHEMA } from "../src/background";
import { cleanups, createChild, makeHarness, sessionInfo } from "./harness";
import { validateSchema } from "./schema";

const activityMessages = [
  {
    id: "msg_compaction",
    type: "compaction",
    status: "completed",
    summary: "earlier work",
  },
  {
    id: "msg_schema",
    type: "assistant",
    model: { providerID: "test", id: "test" },
    tokens: {
      input: 10,
      output: 5,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    error: {
      type: "AssistantError",
      message: "assistant error",
      status: 429,
      response: { body: "slow down" },
      retryAfterMs: 100,
    },
    content: [
      { type: "text", text: "Schema check" },
      {
        type: "tool",
        id: "tool_schema",
        name: "read",
        executed: true,
        state: {
          status: "completed",
          input: { file: "src/index.ts" },
          content: [
            { type: "text", text: "file contents" },
            {
              type: "file",
              uri: "file:///a.txt",
              mime: "text/plain",
              name: "a.txt",
            },
          ],
          metadata: { bytes: 13 },
        },
        time: { created: 1, ran: 2, completed: 3 },
      },
      {
        type: "tool",
        id: "tool_bad",
        name: "shell",
        state: {
          status: "error",
          input: { command: "bad" },
          error: {
            type: "RuntimeError",
            message: "failed",
            status: 500,
            response: { body: "nope" },
            retryAfterMs: 5,
          },
          content: [{ type: "text", text: "error output" }],
          metadata: { attempt: 1 },
        },
        time: { created: 4, ran: 5, completed: 6 },
      },
    ],
  },
];

const activityContext = (input: any) =>
  input?.sessionID === "ses_child" ? activityMessages : [];

const activityInclude = [
  "state",
  "background",
  "pendingPermissions",
  "toolCalls",
  "lastText",
  "lastError",
  "compactionSummary",
];

const calls: Array<[string, Record<string, unknown>]> = [
  ["list", {}],
  ["usage", { sessionID: "ses_child", includeDescendants: true }],
  [
    "activity",
    {
      sessionID: "ses_child",
      include: activityInclude,
      toolCalls: {
        scope: "all",
        fields: ["input", "output", "error", "metadata"],
      },
      format: "json",
    },
  ],
  ["send", { sessionID: "ses_child", text: "go", mode: "steer" }],
  ["send", { sessionID: "ses_child", text: "next", mode: "queue" }],
  ["send", { sessionID: "ses_child", text: "note", mode: "context" }],
];

describe("tool output schemas", () => {
  test("representative outputs match the registered schemas", async () => {
    const h = makeHarness({
      contextMessages: activityContext,
      permissionRequests: [
        {
          id: "perm_schema",
          sessionID: "ses_child",
          action: "shell",
          resources: ["sh_1"],
          metadata: { command: "run" },
          message: "allow?",
          source: { type: "tool", messageID: "msg_schema", id: "tool_schema" },
        },
      ],
    });
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    createChild(h, "ses_grand", "ses_child");
    cleanups.push(await h.setup());
    await h.fireIdle("ses_child", [
      {
        kind: "shell",
        sessionID: "ses_child",
        shellID: "sh_1",
        command: "run",
      },
      {
        kind: "video",
        sessionID: "ses_child",
        path: "out.mp4",
      },
      {
        kind: "codemode",
        sessionID: "ses_child",
        jobID: "cm_1",
      },
    ]);

    const context = { sessionID: "ses_parent" };
    for (const [name, input] of calls) {
      const tool = h.tools.get(name);
      const result = await tool.execute({ ...input, format: "json" }, context);
      expect(result.output).toBeDefined();
      expect(validateSchema(result.output, tool.output)).toEqual([]);
    }
  });

  test("validates an unknown background state", async () => {
    const h = makeHarness();
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    cleanups.push(await h.setup());
    await h.fireIdle("ses_child", [{ kind: "future-kind", sessionID: "ses_child" }]);

    const tool = h.tools.get("list");
    const result = await tool.execute({ format: "json" }, { sessionID: "ses_parent" });
    expect(result.output.rows[0].backgroundJob).toEqual({
      kinds: [],
      stateUnknown: true,
    });
    expect(validateSchema(result.output, tool.output)).toEqual([]);
  });

  test("background schema accepts video and rejects an unknown kind", () => {
    expect(BACKGROUND_JOB_SCHEMA.properties.kinds.items.enum).toContain("video");
    expect(validateSchema({ kinds: ["video"] }, BACKGROUND_JOB_SCHEMA)).toEqual([]);
    expect(validateSchema({ kinds: ["future-kind"] }, BACKGROUND_JOB_SCHEMA)).not.toEqual(
      [],
    );
  });

  test("background schema validates job details and rejects malformed details", () => {
    expect(
      validateSchema(
        {
          kinds: ["shell", "subagent"],
          jobs: [
            {
              kind: "shell",
              shellID: "sh_1",
              command: "run",
              observedAt: 10,
            },
            {
              kind: "subagent",
              childSessionID: "ses_child",
              agent: "general",
              description: "task",
            },
          ],
        },
        BACKGROUND_JOB_SCHEMA,
      ),
    ).toEqual([]);
    expect(
      validateSchema(
        {
          kinds: ["shell"],
          jobs: [{ kind: "shell", shellID: "sh_1" }],
        },
        BACKGROUND_JOB_SCHEMA,
      ),
    ).not.toEqual([]);
  });

  test("validates the direct schema in json-only mode", async () => {
    const h = makeHarness({
      options: { allowedOutputFormats: ["json"] },
      contextMessages: activityContext,
      permissionRequests: [
        {
          id: "perm_schema",
          sessionID: "ses_child",
          action: "shell",
          resources: ["sh_1"],
          metadata: { command: "run" },
          message: "allow?",
          source: { type: "tool", messageID: "msg_schema", id: "tool_schema" },
        },
      ],
    });
    h.sessions.set(
      "ses_child",
      sessionInfo("ses_child", "ses_parent", {
        outcome: "succeeded",
        time: { created: 1, updated: 2, idle: 2 },
      }),
    );
    createChild(h, "ses_grand", "ses_child");
    cleanups.push(await h.setup());
    await h.fireIdle("ses_child", [
      {
        kind: "shell",
        sessionID: "ses_child",
        shellID: "sh_1",
        command: "run",
      },
      {
        kind: "video",
        sessionID: "ses_child",
        path: "out.mp4",
      },
      {
        kind: "codemode",
        sessionID: "ses_child",
        jobID: "cm_1",
      },
    ]);

    const context = { sessionID: "ses_parent" };
    for (const [name, input] of calls) {
      const tool = h.tools.get(name);
      expect(tool.output.anyOf).toBeUndefined();
      const result = await tool.execute(input, context);
      expect(validateSchema(result.output, tool.output)).toEqual([]);
    }
  });

  test("the validator catches missing, wrong, and extra fields", () => {
    const schema = {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    };
    expect(validateSchema({ id: "x" }, schema)).toEqual([]);
    expect(validateSchema({}, schema)).not.toEqual([]);
    expect(validateSchema({ id: 1 }, schema)).not.toEqual([]);
    expect(validateSchema({ id: "x", extra: true }, schema)).not.toEqual([]);
  });
});
