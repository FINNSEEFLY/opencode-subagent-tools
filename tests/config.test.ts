import { describe, expect, test } from "bun:test";
import { LIMIT_KEYS, LIMIT_SPECS, READ_POLICIES, resolveConfig } from "../src/config";

describe("config limits", () => {
  test("defaults come from LIMIT_SPECS", () => {
    const config = resolveConfig({});
    for (const key of LIMIT_KEYS) {
      expect(config.limits[key]).toBe(LIMIT_SPECS[key].default);
    }
  });

  test("clamps, floors, and falls back for invalid limits", () => {
    const config = resolveConfig({
      limits: {
        maxDiscoveryNodes: 0,
        maxDiscoveryDepth: 2.9,
        maxDiscoveryPages: 999,
        maxListRows: -1,
        maxTextLength: 999999,
      },
    });

    expect(config.limits.maxDiscoveryNodes).toBe(1);
    expect(config.limits.maxDiscoveryDepth).toBe(2);
    expect(config.limits.maxDiscoveryPages).toBe(50);
    expect(config.limits.maxListRows).toBe(1);
    expect(config.limits.maxTextLength).toBe(32000);
  });

  test("ignores unknown limit keys", () => {
    const config = resolveConfig({
      limits: { maxListRows: 3, unknownLimit: 999 },
    });
    expect(config.limits.maxListRows).toBe(3);
    expect("unknownLimit" in config.limits).toBe(false);
  });
});

describe("config readPolicy", () => {
  test("readPolicy defaults to descendants", () => {
    expect(resolveConfig({}).readPolicy).toBe("descendants");
  });

  test("readPolicy accepts each exact value", () => {
    for (const value of READ_POLICIES) {
      expect(resolveConfig({ readPolicy: value }).readPolicy).toBe(value);
    }
  });

  test("an invalid readPolicy falls back to descendants", () => {
    expect(resolveConfig({ readPolicy: "ALL" }).readPolicy).toBe("descendants");
    expect(resolveConfig({ readPolicy: "bogus" }).readPolicy).toBe("descendants");
    expect(resolveConfig({ readPolicy: " all " }).readPolicy).toBe("descendants");
    expect(resolveConfig({ readPolicy: 42 }).readPolicy).toBe("descendants");
  });
});
