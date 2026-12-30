import { redirect } from "next/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ENV_VAR } from "@/server/providers/fixture-mode";
import { postRefusal, protectedGet } from "./api";

const req = () => new Request("http://localhost/api/x");
const opts = { limit: 5, windowMs: 60_000 };

afterEach(() => vi.restoreAllMocks());

describe("protectedGet", () => {
  it("passes through the handler response and adds rate-limit headers", async () => {
    const GET = protectedGet(() => Response.json({ ok: true }), { limit: 2, windowMs: 60_000 });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("RateLimit-Limit")).toBe("2");
    expect(res.headers.get("RateLimit-Remaining")).toBe("1");
  });

  it("returns 429 with Retry-After once the limit is exceeded, without running the handler", async () => {
    const handler = vi.fn(() => Response.json({ ok: true }));
    const GET = protectedGet(handler, { limit: 1, windowMs: 60_000 });
    await GET(req());
    const res = await GET(req());
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(await res.json()).toMatchObject({ error: "rate_limited" });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("hides internal error details from clients", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const GET = protectedGet(() => {
      throw new Error("db password is hunter2");
    }, opts);
    const res = await GET(req());
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain("internal_error");
    expect(text).not.toContain("hunter2");
  });

  it("supports handlers that return responses with immutable headers (e.g. Response.redirect)", async () => {
    const GET = protectedGet(() => Response.redirect("http://localhost/elsewhere", 302), opts);
    const res = await GET(req());
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("http://localhost/elsewhere");
    expect(res.headers.get("RateLimit-Limit")).toBe("5");
  });

  it("preserves status, status text, custom headers and a streamed body", async () => {
    const GET = protectedGet(
      () =>
        new Response("hello", {
          status: 201,
          statusText: "Created",
          headers: { "X-Custom": "1", "Content-Type": "text/plain" },
        }),
      opts,
    );
    const res = await GET(req());
    expect(res.status).toBe(201);
    expect(res.statusText).toBe("Created");
    expect(res.headers.get("X-Custom")).toBe("1");
    expect(await res.text()).toBe("hello");
  });

  it("re-throws Next.js control-flow errors instead of turning them into a 500", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const GET = protectedGet(() => redirect("/somewhere"), opts);
    await expect(GET(req())).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT"),
    });
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe("protectedGet in fixture mode", () => {
  const get = () => new Request("http://localhost/api/x");

  afterEach(() => vi.unstubAllEnvs());

  it("marks success, rate-limited and error responses with X-Fixture-Data: 1", async () => {
    vi.stubEnv(FIXTURE_ENV_VAR, "1");
    const ok = protectedGet(() => Response.json({ ok: true }), { limit: 1, windowMs: 60_000 });
    expect((await ok(get())).headers.get("x-fixture-data")).toBe("1");
    const limited = await ok(get());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("x-fixture-data")).toBe("1");
    const boom = protectedGet(
      () => {
        throw new Error("x");
      },
      { limit: 5, windowMs: 60_000 },
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await boom(get());
    expect(failed.status).toBe(500);
    expect(failed.headers.get("x-fixture-data")).toBe("1");
  });

  it.each([undefined, "", "0", "true"])("adds no marker when the switch is %j", async (v) => {
    vi.stubEnv(FIXTURE_ENV_VAR, v as string);
    const route = protectedGet(() => Response.json({ ok: true }), { limit: 5, windowMs: 60_000 });
    expect((await route(get())).headers.has("x-fixture-data")).toBe(false);
  });
});

describe("postRefusal", () => {
  const post = (url: string, headers: Record<string, string>) =>
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: "{}",
    });

  it("accepts the request's own origin from its URL", () => {
    expect(
      postRefusal(post("https://bodycountai.lol/api/x", { origin: "https://bodycountai.lol" })),
    ).toBe(null);
  });

  it("accepts the origin named by the Host header (a dev server reports localhost)", () => {
    const r = post("http://localhost:3000/api/x", {
      origin: "http://127.0.0.1:3000",
      host: "127.0.0.1:3000",
      "sec-fetch-site": "same-origin",
    });
    expect(postRefusal(r)).toBe(null);
  });

  it("refuses another origin, a missing origin, a cross-site fetch and a scheme change", () => {
    expect(postRefusal(post("https://a.example/api/x", { origin: "https://evil.example" }))).toBe(
      "forbidden",
    );
    expect(postRefusal(post("https://a.example/api/x", {}))).toBe("forbidden");
    expect(
      postRefusal(
        post("https://a.example/api/x", {
          origin: "https://a.example",
          "sec-fetch-site": "cross-site",
        }),
      ),
    ).toBe("forbidden");
    expect(
      postRefusal(
        post("https://a.example/api/x", { origin: "http://a.example", host: "a.example" }),
      ),
    ).toBe("forbidden");
    expect(
      postRefusal(
        post("https://a.example/api/x", { origin: "https://b.example", host: "b.example/x" }),
      ),
    ).toBe("forbidden");
  });

  it("refuses a body that is not JSON", () => {
    const r = new Request("https://a.example/api/x", {
      method: "POST",
      headers: { origin: "https://a.example", "content-type": "text/plain" },
      body: "{}",
    });
    expect(postRefusal(r)).toBe("unsupported_media_type");
  });
});
