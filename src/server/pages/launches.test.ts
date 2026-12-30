import { describe, expect, it, vi } from "vitest";
import type { PageAccess } from "@/server/security/page-guard";

const provider = { listBodycountLaunches: vi.fn() };
vi.mock("@/server/providers", () => ({ getTokenProvider: () => provider }));

import { launchesHref, loadLaunches, parseLaunchesQuery } from "./launches";

describe("parseLaunchesQuery", () => {
  it("accepts no parameters or one canonical offset", () => {
    expect(parseLaunchesQuery({})).toEqual({ ok: true, offset: 0 });
    expect(parseLaunchesQuery({ offset: "" })).toEqual({ ok: true, offset: 0 });
    expect(parseLaunchesQuery({ offset: "40" })).toEqual({ ok: true, offset: 40 });
  });
  it.each([
    { offset: "7" },
    { offset: "040" },
    { offset: "1020" },
    { offset: "-20" },
    { offset: ["20", "40"] },
    { page: "2" },
  ])("rejects %o", (sp) => {
    expect(parseLaunchesQuery(sp)).toEqual({ ok: false });
  });
});

describe("launchesHref and loadLaunches", () => {
  it("omits a zero offset", () => {
    expect(launchesHref(0)).toBe("/launches");
    expect(launchesHref(40)).toBe("/launches?offset=40");
  });
  it("passes the offset to the provider", async () => {
    provider.listBodycountLaunches.mockResolvedValue({ ok: false, error: { code: "x" } });
    await loadLaunches({} as PageAccess, 40);
    expect(provider.listBodycountLaunches).toHaveBeenCalledWith(40);
  });
});
