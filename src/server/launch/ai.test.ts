import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  aiCredential,
  aiCredentialSource,
  conceptFromReply,
  generateConcept,
  generateLogo,
} from "./ai";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const req = (headers: Record<string, string> = {}) =>
  new Request("https://example.test/api", { headers });

// A 1x1 JPEG header is enough for the magic-byte check.
const JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1,
]).toString("base64");
const CONCEPT = {
  name: "Moon Toast",
  symbol: "TOAST",
  description: "A slice of bread that dreams of orbit.",
  tagline: "Butter side up",
  logoPrompt: "a cartoon toast with tiny rocket boosters",
  vibes: ["breakfast", "space"],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const k of [
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_AI_TEXT_MODEL",
    "CLOUDFLARE_AI_IMAGE_MODEL",
    "AI_GATEWAY_API_KEY",
    "VERCEL_OIDC_TOKEN",
  ]) {
    vi.stubEnv(k, "");
  }
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("aiCredential", () => {
  it("is off with no settings", () => {
    expect(aiCredential(req())).toBeNull();
    expect(aiCredentialSource(req())).toBe("none");
  });

  it("uses Cloudflare when both settings are set, ahead of the gateway", () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", ACCOUNT.toUpperCase());
    vi.stubEnv("CLOUDFLARE_API_TOKEN", " cf-token ");
    vi.stubEnv("AI_GATEWAY_API_KEY", "gw-key");
    expect(aiCredential(req())).toEqual({
      provider: "cloudflare",
      accountId: ACCOUNT,
      token: "cf-token",
    });
    expect(aiCredentialSource(req())).toBe("cloudflare");
  });

  it.each([
    ["only the account ID", ACCOUNT, ""],
    ["only the token", "", "cf-token"],
    ["a malformed account ID", "../../zones", "cf-token"],
  ])("turns AI off with %s, without falling back to the gateway", (_label, id, token) => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", id);
    vi.stubEnv("CLOUDFLARE_API_TOKEN", token);
    vi.stubEnv("AI_GATEWAY_API_KEY", "gw-key");
    expect(aiCredential(req())).toBeNull();
    expect(aiCredentialSource(req())).toBe("cloudflare_settings_invalid");
  });

  it("keeps the gateway key and OIDC token when Cloudflare is not set", () => {
    vi.stubEnv("AI_GATEWAY_API_KEY", "gw-key");
    expect(aiCredential(req())).toEqual({ provider: "gateway", token: "gw-key" });
    vi.stubEnv("AI_GATEWAY_API_KEY", "");
    expect(aiCredential(req({ "x-vercel-oidc-token": "oidc" }))).toEqual({
      provider: "gateway",
      token: "oidc",
    });
    expect(aiCredentialSource(req({ "x-vercel-oidc-token": "oidc" }))).toBe("oidc_header");
  });
});

const cf = { provider: "cloudflare" as const, accountId: ACCOUNT, token: "cf-token" };

describe("Cloudflare Workers AI", () => {
  it("asks Workers AI's run endpoint in JSON mode with the default model and the token", async () => {
    fetchMock.mockResolvedValue(json({ result: { response: CONCEPT }, success: true }));
    const result = await generateConcept(cf, "toast in space");
    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast`,
    );
    expect(init.headers.authorization).toBe("Bearer cf-token");
    const body = JSON.parse(init.body);
    expect(body.model).toBeUndefined();
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.required).toContain("logoPrompt");
    expect(body.messages[1].content).toContain("toast in space");
  });

  it("reads a JSON-mode answer given as a string, with raw line breaks inside", async () => {
    const text = JSON.stringify(CONCEPT).replace(
      '"description":"',
      '"description":"line one\nline two ',
    );
    fetchMock.mockResolvedValue(json({ result: { response: text }, success: true }));
    expect(text).toContain("\n");
    const result = await generateConcept(cf, "toast");
    expect(result.ok).toBe(true);
  });

  it("takes a valid text model setting and ignores a malformed one", async () => {
    fetchMock.mockImplementation(async () =>
      json({ choices: [{ message: { content: JSON.stringify(CONCEPT) } }] }),
    );
    vi.stubEnv("CLOUDFLARE_AI_TEXT_MODEL", "@cf/meta/llama-3.1-8b-instruct");
    await generateConcept(cf, "toast");
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/ai\/run\/@cf\/meta\/llama-3\.1-8b-instruct$/);
    vi.stubEnv("CLOUDFLARE_AI_TEXT_MODEL", "../evil");
    await generateConcept(cf, "toast");
    expect(fetchMock.mock.calls[1][0]).toMatch(
      /\/ai\/run\/@cf\/meta\/llama-3\.3-70b-instruct-fp8-fast$/,
    );
  });

  it("draws a logo through the run endpoint and reads result.image", async () => {
    fetchMock.mockResolvedValue(json({ result: { image: JPEG_B64 }, success: true }));
    const result = await generateLogo(cf, "a toast mascot");
    expect(result).toEqual({ ok: true, dataUrl: `data:image/jpeg;base64,${JPEG_B64}` });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
    );
    const body = JSON.parse(init.body);
    expect(body.steps).toBe(4);
    expect(body.prompt).toContain("a toast mascot");
    expect(body.prompt.length).toBeLessThanOrEqual(2048);
  });

  it("refuses an image that is not a picture", async () => {
    fetchMock.mockResolvedValue(
      json({ result: { image: Buffer.from("not an image").toString("base64") } }),
    );
    expect(await generateLogo(cf, "a toast mascot")).toEqual({ ok: false, failure: "ai_unusable" });
  });

  it("names Cloudflare's status and error code, never the token", async () => {
    fetchMock.mockResolvedValue(
      json({ success: false, errors: [{ code: 4006, message: "daily limit" }] }, 429),
    );
    const result = await generateConcept(cf, "toast");
    expect(result).toEqual({ ok: false, failure: "ai_unavailable", detail: "cloudflare_429_4006" });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("cf-token");
  });

  it("reports a rejected token as a set-up problem code", async () => {
    fetchMock.mockResolvedValue(json({ success: false, errors: [{ code: 10000 }] }, 401));
    expect(await generateLogo(cf, "a toast mascot")).toEqual({
      ok: false,
      failure: "ai_unavailable",
      detail: "cloudflare_401_10000",
    });
  });
});

describe("Vercel AI Gateway (unchanged)", () => {
  const gw = { provider: "gateway" as const, token: "gw-key" };

  it("still calls the gateway with its own paths and models", async () => {
    fetchMock.mockResolvedValue(json({ data: [{ b64_json: JPEG_B64 }] }));
    const result = await generateLogo(gw, "a toast mascot");
    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://ai-gateway.vercel.sh/v1/images/generations");
    expect(JSON.parse(init.body).model).toBe("bfl/flux-3-image-klein");
  });

  it("keeps the gateway error code shape", async () => {
    fetchMock.mockResolvedValue(json({ error: { type: "customer_verification_required" } }, 403));
    expect(await generateConcept(gw, "toast")).toEqual({
      ok: false,
      failure: "ai_unavailable",
      detail: "gateway_403_customer_verification_required",
    });
  });
});

describe("conceptFromReply", () => {
  const chat = (content: unknown) => ({ choices: [{ message: { content } }] });
  it("reads a JSON string, a fenced block, an already-parsed object and the native shape", () => {
    expect(conceptFromReply(chat(JSON.stringify(CONCEPT))).ok).toBe(true);
    expect(conceptFromReply(chat("```json\n" + JSON.stringify(CONCEPT) + "\n```")).ok).toBe(true);
    expect(conceptFromReply(chat(CONCEPT)).ok).toBe(true);
    expect(conceptFromReply({ result: { response: CONCEPT } }).ok).toBe(true);
  });
  it("repairs only a trailing comma, and accepts logo_prompt", () => {
    const text = JSON.stringify(CONCEPT).replace(/}$/, ",}");
    expect(conceptFromReply(chat(text)).ok).toBe(true);
    const { logoPrompt, ...rest } = CONCEPT;
    expect(conceptFromReply(chat({ ...rest, logo_prompt: logoPrompt })).ok).toBe(true);
  });
  it("names the failing step without the reply text", async () => {
    expect(conceptFromReply(chat("no braces here"))).toEqual({ ok: false, detail: "no_json" });
    expect(conceptFromReply(chat("{ not json }"))).toEqual({ ok: false, detail: "bad_json" });
    expect(conceptFromReply({})).toEqual({ ok: false, detail: "no_text" });
    expect(conceptFromReply(chat({ name: "x" }))).toEqual({
      ok: false,
      detail: "concept_rejected",
    });
    fetchMock.mockResolvedValue(json(chat("no braces here")));
    expect(await generateConcept(cf, "toast")).toEqual({
      ok: false,
      failure: "ai_unusable",
      detail: "cloudflare_no_json",
    });
  });
});

describe("Workers AI binding", () => {
  it("is used first, with no key, whenever the Worker has one", () => {
    const binding = { run: vi.fn() };
    vi.stubEnv("AI_GATEWAY_API_KEY", "gw-key");
    expect(aiCredential(req(), binding)).toEqual({ provider: "cloudflare", binding });
    expect(aiCredentialSource(req(), binding)).toBe("cloudflare_binding");
    expect(aiCredential(req(), null)).toEqual({ provider: "gateway", token: "gw-key" });
  });

  it("writes a concept and draws a logo through the binding, never fetch", async () => {
    const run = vi.fn(async (model: string, _input: unknown) =>
      model.includes("flux") ? { image: JPEG_B64 } : { response: CONCEPT },
    );
    const credential = aiCredential(req(), { run })!;
    const concept = await generateConcept(credential, "toast in space");
    expect(concept).toMatchObject({ ok: true, concept: { name: "Moon Toast", symbol: "TOAST" } });
    expect(run.mock.calls[0]![0]).toBe("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    expect(run.mock.calls[0]![1]).toMatchObject({ response_format: { type: "json_schema" } });
    const logo = await generateLogo(credential, "a cartoon toast");
    expect(logo).toEqual({ ok: true, dataUrl: `data:image/jpeg;base64,${JPEG_B64}` });
    expect(run.mock.calls[1]![0]).toBe("@cf/black-forest-labs/flux-1-schnell");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the free daily limit and hides every other error message", async () => {
    const limited = aiCredential(req(), {
      run: async () => {
        throw new Error("4006: you have used up your daily free allocation of 10,000 neurons");
      },
    })!;
    expect(await generateLogo(limited, "x y z")).toEqual({
      ok: false,
      failure: "ai_unavailable",
      detail: "cloudflare_429_4006",
    });
    const broken = aiCredential(req(), {
      run: async () => {
        throw new Error("secret-ish internal message");
      },
    })!;
    expect(await generateConcept(broken, "toast")).toEqual({
      ok: false,
      failure: "ai_unavailable",
      detail: "cloudflare_binding_error",
    });
  });
});
