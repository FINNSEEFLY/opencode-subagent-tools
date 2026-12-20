import { describe, expect, test } from "bun:test";
import { createAccess } from "../src/access";
import { makeHarness, createChild, listOf, cleanups } from "./harness";

const addRoot = (h: ReturnType<typeof makeHarness>, id: string) => {
  h.sessions.set(id, {
    id,
    agent: "general",
    title: id,
    time: { created: 1, updated: 2, busy: 1 },
  });
};

const setupTree = (h: ReturnType<typeof makeHarness>) => {
  addRoot(h, "ses_root");
  h.addSession("ses_parent", "ses_root");
  createChild(h, "ses_child", "ses_parent");
  createChild(h, "ses_sibling", "ses_parent");
  h.addSession("ses_other_parent", "ses_root");
  createChild(h, "ses_foreign", "ses_other_parent");
};

const sendSteer = (h: ReturnType<typeof makeHarness>, target: string, caller: string) =>
  h.tools
    .get("send")
    .execute({ sessionID: target, text: "go", mode: "steer" }, { sessionID: caller });

describe("sessionControlPolicy", () => {
  test("descendants is the default and refuses ancestors and foreign sessions", async () => {
    const h = makeHarness();
    setupTree(h);
    cleanups.push(await h.setup());

    await expect(sendSteer(h, "ses_parent", "ses_child")).rejects.toThrow(
      "not a descendant",
    );
    await expect(sendSteer(h, "ses_foreign", "ses_child")).rejects.toThrow(
      "not a descendant",
    );
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("all-except-ancestors allows foreign sessions but refuses ancestors", async () => {
    const h = makeHarness({ options: { sessionControlPolicy: "all-except-ancestors" } });
    setupTree(h);
    cleanups.push(await h.setup());

    await expect(sendSteer(h, "ses_parent", "ses_child")).rejects.toThrow(
      "is an ancestor",
    );
    await expect(sendSteer(h, "ses_child", "ses_child")).rejects.toThrow(
      "cannot control itself",
    );

    const result = await sendSteer(h, "ses_foreign", "ses_child");
    expect(h.calls.prompt).toHaveLength(1);
    expect(h.calls.prompt[0].sessionID).toBe("ses_foreign");
    expect(result.content).toContain("Steering message sent to ses_foreign");
  });

  test("all allows ancestors but still refuses self", async () => {
    const h = makeHarness({ options: { sessionControlPolicy: "all" } });
    setupTree(h);
    cleanups.push(await h.setup());

    const result = await sendSteer(h, "ses_parent", "ses_child");
    expect(h.calls.prompt).toHaveLength(1);
    expect(h.calls.prompt[0].sessionID).toBe("ses_parent");
    expect(result.content).toContain("Steering message sent to ses_parent");

    await expect(sendSteer(h, "ses_child", "ses_child")).rejects.toThrow(
      "cannot control itself",
    );
    expect(h.calls.prompt).toHaveLength(1);
  });

  test("all-except-ancestors fails closed when the chain is too deep", async () => {
    const h = makeHarness({
      options: {
        sessionControlPolicy: "all-except-ancestors",
        limits: { maxDiscoveryDepth: 1 },
      },
    });
    setupTree(h);
    cleanups.push(await h.setup());

    await expect(sendSteer(h, "ses_root", "ses_child")).rejects.toThrow(
      "could not be verified",
    );
    await expect(sendSteer(h, "ses_parent", "ses_child")).rejects.toThrow(
      "is an ancestor",
    );
    await expect(sendSteer(h, "ses_foreign", "ses_child")).rejects.toThrow(
      "could not be verified",
    );
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("an invalid policy falls back to descendants", async () => {
    const h = makeHarness({ options: { sessionControlPolicy: "bogus" } });
    setupTree(h);
    cleanups.push(await h.setup());

    await expect(sendSteer(h, "ses_foreign", "ses_child")).rejects.toThrow(
      "not a descendant",
    );
    expect(h.calls.prompt).toHaveLength(0);
  });

  test("an unknown policy is denied instead of allowed", async () => {
    const reads: string[] = [];
    const access = createAccess({
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          reads.push(sessionID);
          return { id: sessionID };
        },
      } as never,
      limits: { maxDiscoveryDepth: 8 },
      policy: "future-policy" as never,
      readPolicy: "descendants",
      namespace: "subagent",
    });

    await expect(
      access.authorize("ses_foreign", { sessionID: "ses_parent" }),
    ).rejects.toThrow("unknown sessionControlPolicy");
    expect(reads).toEqual([]);
  });
});

describe("readPolicy", () => {
  test("none denies list, usage, and the caller's own usage", async () => {
    const h = makeHarness({ options: { readPolicy: "none" } });
    setupTree(h);
    cleanups.push(await h.setup());

    await expect(
      h.tools.get("list").execute({}, { sessionID: "ses_parent" }),
    ).rejects.toThrow("reading sessions is disabled by readPolicy: none");
    await expect(
      h.tools.get("list").execute({ parentID: "ses_child" }, { sessionID: "ses_parent" }),
    ).rejects.toThrow("reading sessions is disabled by readPolicy: none");
    await expect(
      h.tools
        .get("usage")
        .execute({ sessionID: "ses_child" }, { sessionID: "ses_parent" }),
    ).rejects.toThrow("reading sessions is disabled by readPolicy: none");
    await expect(
      h.tools
        .get("usage")
        .execute({ sessionID: "ses_parent" }, { sessionID: "ses_parent" }),
    ).rejects.toThrow("reading sessions is disabled by readPolicy: none");
  });

  test("descendants allows the caller and a descendant", async () => {
    const h = makeHarness();
    setupTree(h);
    createChild(h, "ses_grandchild", "ses_child");
    cleanups.push(await h.setup());

    const self = await h.tools
      .get("usage")
      .execute({ sessionID: "ses_parent" }, { sessionID: "ses_parent" });
    expect(self.output.sessionID).toBe("ses_parent");

    const descendant = await h.tools
      .get("usage")
      .execute({ sessionID: "ses_child" }, { sessionID: "ses_parent" });
    expect(descendant.output.sessionID).toBe("ses_child");

    const listed = await h.tools
      .get("list")
      .execute({ parentID: "ses_child" }, { sessionID: "ses_parent" });
    expect(listOf(listed, "ses_grandchild")).toBeDefined();
  });

  test("descendants denies an ancestor, a sibling, and a foreign session", async () => {
    const h = makeHarness();
    setupTree(h);
    cleanups.push(await h.setup());

    for (const target of ["ses_parent", "ses_sibling", "ses_foreign"]) {
      await expect(
        h.tools.get("usage").execute({ sessionID: target }, { sessionID: "ses_child" }),
      ).rejects.toThrow("outside the caller's read scope");
    }
  });

  test("all allows any readable session", async () => {
    const h = makeHarness({ options: { readPolicy: "all" } });
    setupTree(h);
    cleanups.push(await h.setup());

    const usage = await h.tools
      .get("usage")
      .execute({ sessionID: "ses_foreign" }, { sessionID: "ses_child" });
    expect(usage.output.sessionID).toBe("ses_foreign");

    const listed = await h.tools
      .get("list")
      .execute({ parentID: "ses_other_parent" }, { sessionID: "ses_child" });
    expect(listOf(listed, "ses_foreign")).toBeDefined();
  });

  test("list without parentID uses the caller as root", async () => {
    const h = makeHarness();
    setupTree(h);
    cleanups.push(await h.setup());

    const listed = await h.tools.get("list").execute({}, { sessionID: "ses_parent" });
    expect(listed.output.root).toBe("ses_parent");
    expect(listOf(listed, "ses_child")).toBeDefined();
    expect(listOf(listed, "ses_sibling")).toBeDefined();
    expect(listOf(listed, "ses_foreign")).toBeUndefined();
  });

  test("list with parentID authorizes the parent before discovery", async () => {
    const denied = makeHarness();
    setupTree(denied);
    cleanups.push(await denied.setup());

    await expect(
      denied.tools
        .get("list")
        .execute({ parentID: "ses_other_parent" }, { sessionID: "ses_child" }),
    ).rejects.toThrow("outside the caller's read scope");
    expect(denied.sessionListCalls).toHaveLength(0);

    const allowed = makeHarness({ options: { readPolicy: "all" } });
    setupTree(allowed);
    cleanups.push(await allowed.setup());

    const result = await allowed.tools
      .get("list")
      .execute({ parentID: "ses_other_parent" }, { sessionID: "ses_child" });
    expect(result.output.root).toBe("ses_other_parent");
    expect(allowed.sessionListCalls.length).toBeGreaterThan(0);
  });

  test("usage resolves the target through readTarget and has no fallback", async () => {
    const h = makeHarness({ options: { readPolicy: "all" } });
    h.addSession("ses_target", "ses_parent");
    const original = h.ctx.session.get;
    let reads = 0;
    h.ctx.session.get = async (value: { sessionID: string }) => {
      reads++;
      // A fallback would retry and succeed; readTarget must fail on the first read.
      return reads === 1 ? undefined : original(value);
    };
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("usage")
        .execute({ sessionID: "ses_target" }, { sessionID: "ses_parent" }),
    ).rejects.toThrow("could not be read from the server");
    expect(reads).toBe(1);
  });

  test("an invalid readPolicy falls back to descendants", async () => {
    const h = makeHarness({ options: { readPolicy: "ALL" } });
    setupTree(h);
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("usage")
        .execute({ sessionID: "ses_foreign" }, { sessionID: "ses_child" }),
    ).rejects.toThrow("outside the caller's read scope");

    const own = await h.tools
      .get("usage")
      .execute({ sessionID: "ses_child" }, { sessionID: "ses_parent" });
    expect(own.output.sessionID).toBe("ses_child");
  });

  test("an unverifiable parent chain is denied", async () => {
    const h = makeHarness();
    setupTree(h);
    h.addSession("ses_orphan", "ses_gone");
    cleanups.push(await h.setup());

    await expect(
      h.tools
        .get("usage")
        .execute({ sessionID: "ses_orphan" }, { sessionID: "ses_parent" }),
    ).rejects.toThrow("could not be verified through the server's session tree");
  });

  test("send still works under readPolicy none", async () => {
    const h = makeHarness({ options: { readPolicy: "none" } });
    setupTree(h);
    cleanups.push(await h.setup());

    const result = await sendSteer(h, "ses_child", "ses_parent");
    expect(h.calls.prompt).toHaveLength(1);
    expect(h.calls.prompt[0].sessionID).toBe("ses_child");
    expect(result.content).toContain("Steering message sent to ses_child");
  });

  test("readTarget rejects an aborted context", async () => {
    const reads: string[] = [];
    const access = createAccess({
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          reads.push(sessionID);
          return { id: sessionID };
        },
      } as never,
      limits: { maxDiscoveryDepth: 8 },
      policy: "descendants",
      readPolicy: "descendants",
      namespace: "subagent",
    });

    await expect(
      access.readTarget("ses_child", {
        sessionID: "ses_parent",
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow("Aborted before the target could be read");
    expect(reads).toEqual([]);
  });
});
