import { afterEach, describe, expect, it, vi } from "vitest";
import list from "./clanker/__fixtures__/list.json";
import {
  FIXTURE_ENV_VAR,
  FIXTURE_PRODUCTION_ACK_VAR,
  FixtureModeConfigError,
  assertFixtureModeAllowed,
  isFixtureMode,
} from "./fixture-mode";

vi.mock("server-only", () => ({}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("fixture mode switch", () => {
  it("is off by default", () => {
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    expect(isFixtureMode()).toBe(false);
  });

  it.each(["", "0", "true", "yes", "on", " 1", "1 "])(
    "is off for %j (only exactly '1' enables)",
    (v) => {
      vi.stubEnv(FIXTURE_ENV_VAR, v);
      expect(isFixtureMode()).toBe(false);
    },
  );

  it("is on only for exactly '1'", () => {
    vi.stubEnv(FIXTURE_ENV_VAR, "1");
    expect(isFixtureMode()).toBe(true);
  });

  it("is not enabled by NODE_ENV=production or by the live-test flag", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CLANKER_LIVE", "1");
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    expect(isFixtureMode()).toBe(false);
  });
});

describe("fixture mode on a production server", () => {
  const prod = { NODE_ENV: "production" };
  it("refuses to start: the switch alone is an error in production", () => {
    expect(() => assertFixtureModeAllowed({ ...prod, [FIXTURE_ENV_VAR]: "1" })).toThrow(
      FixtureModeConfigError,
    );
  });
  it("the error names the variable and says what to do, without any other detail", () => {
    expect(() => assertFixtureModeAllowed({ ...prod, [FIXTURE_ENV_VAR]: "1" })).toThrow(
      /BODYCOUNT_E2E_FIXTURES=1 is set on a production server.*Unset it\./,
    );
  });
  it.each(["", "0", "true", " 1", "2"])("the acknowledgement %j does not count (only '1')", (v) => {
    expect(() =>
      assertFixtureModeAllowed({
        ...prod,
        [FIXTURE_ENV_VAR]: "1",
        [FIXTURE_PRODUCTION_ACK_VAR]: v,
      }),
    ).toThrow(FixtureModeConfigError);
  });
  it("is allowed with the end-to-end acknowledgement (the test harness runs `next start`)", () => {
    expect(() =>
      assertFixtureModeAllowed({
        ...prod,
        [FIXTURE_ENV_VAR]: "1",
        [FIXTURE_PRODUCTION_ACK_VAR]: "1",
      }),
    ).not.toThrow();
  });
  it("is fine in development and test, and is fine in production when the switch is off", () => {
    for (const NODE_ENV of ["development", "test", undefined])
      expect(() => assertFixtureModeAllowed({ NODE_ENV, [FIXTURE_ENV_VAR]: "1" })).not.toThrow();
    for (const v of [undefined, "", "0", "true"])
      expect(() => assertFixtureModeAllowed({ ...prod, [FIXTURE_ENV_VAR]: v })).not.toThrow();
  });
  it("the acknowledgement alone does not turn fixtures on", () => {
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    vi.stubEnv(FIXTURE_PRODUCTION_ACK_VAR, "1");
    expect(isFixtureMode()).toBe(false);
  });
  it("isFixtureMode itself fails closed in production, so no page or API can serve recorded data", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(FIXTURE_ENV_VAR, "1");
    vi.stubEnv(FIXTURE_PRODUCTION_ACK_VAR, undefined as unknown as string);
    expect(() => isFixtureMode()).toThrow(FixtureModeConfigError);
  });
});

describe("startup hook (src/instrumentation.ts -> enforceStartupConfig)", () => {
  it("exits with a non-zero status and says why when the check fails", async () => {
    const { enforceStartupConfig } = await import("../startup");
    const exit = vi.fn();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(FIXTURE_ENV_VAR, "1");
    vi.stubEnv(FIXTURE_PRODUCTION_ACK_VAR, undefined as unknown as string);
    expect(() => enforceStartupConfig(exit)).toThrow(/BODYCOUNT_E2E_FIXTURES=1 is set/);
    expect(exit).toHaveBeenCalledWith(1);
    expect(log.mock.calls[0]?.[0]).toMatch(/^Refusing to start: /);
    log.mockRestore();
  });
  it("does nothing when the configuration is fine", async () => {
    const { enforceStartupConfig } = await import("../startup");
    const exit = vi.fn();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    expect(() => enforceStartupConfig(exit)).not.toThrow();
    expect(exit).not.toHaveBeenCalled();
  });
  it("register() runs the check: a bad configuration exits the process, a good one does not", async () => {
    const { register } = await import("../../instrumentation");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(FIXTURE_ENV_VAR, "1");
    vi.stubEnv(FIXTURE_PRODUCTION_ACK_VAR, undefined as unknown as string);
    await expect(register()).rejects.toThrow(/BODYCOUNT_E2E_FIXTURES=1 is set/);
    expect(exit).toHaveBeenCalledWith(1);
    exit.mockClear();
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    await expect(register()).resolves.toBeUndefined();
    expect(exit).not.toHaveBeenCalled();
    exit.mockRestore();
    log.mockRestore();
  });
});

describe("getTokenProvider", () => {
  it("serves recorded fixtures only when the switch is on, and live HTTP otherwise", async () => {
    const liveFetch = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", liveFetch);

    vi.stubEnv(FIXTURE_ENV_VAR, "1");
    const on = (await import("./index")).getTokenProvider();
    const r = await on.listTokens({ limit: 7 });
    expect(r.ok && r.data.tokens.length).toBe(list.data.length);
    expect(liveFetch).not.toHaveBeenCalled();

    vi.resetModules();
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    const off = (await import("./index")).getTokenProvider();
    await off.listTokens({ limit: 7 });
    expect(liveFetch).toHaveBeenCalled(); // the real client was used (and got the 500)
    vi.unstubAllGlobals();
  });
});
