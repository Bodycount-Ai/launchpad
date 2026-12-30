import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TAX_NOTE } from "@/lib/site";
import { QuotePreview } from "./quote-preview";

const TOKEN = "0x" + "ab".repeat(20);
/** The server's clock (unix seconds) when the quote was made. */
const SERVER_S = 1_800_000_000;
const policy = {
  maxTaxBps: 500,
  maxSurchargeBps: 0,
  maxPriceImpactBps: 1500,
  warnPriceImpactBps: 300,
  maxAmountInWei: "1000000000000000000",
};
const fees = { combinedBps: 100, quoteBps: 100, burnBps: 0, surchargeBps: 0 };
// Shape-only test input, not market data.
const quoted = {
  status: "quoted",
  token: TOKEN,
  block: { number: 1234, hash: "0x" + "00".repeat(32), timestamp: 1 },
  validForSeconds: 15,
  quotedAt: SERVER_S,
  expiresAt: SERVER_S + 15,
  amountIn: "100000000000000000",
  expectedOut: "2500000000000000000000",
  minReceived: "2475000000000000000000",
  spotOut: "2600000000000000000000",
  slippageBps: 100,
  totalShortfallBps: 384.62,
  priceImpactBps: 285.7,
  fees,
  policy,
  warnings: [],
};

/** Mirrors the route: 200 wraps the result in { data, fetchedAt }; 503 and 400 do not. */
/** Pass as `fetchedAt` to leave the field out of the answer altogether. */
const OMIT = Symbol("omit");
function respond(
  status: number,
  body: unknown,
  // The server stamps this just after the quote; default: 0.5 s after it.
  fetchedAt: unknown = new Date(SERVER_S * 1000 + 500).toISOString(),
) {
  const payload =
    status === 200 ? { data: body, ...(fetchedAt === OMIT ? {} : { fetchedAt }) } : body;
  const fn = vi.fn(async () => new Response(JSON.stringify(payload), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const type = (label: RegExp, v: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
/** The card's one main button, whatever it says now (get, refresh, enter an amount, loading). */
const QUOTE_BUTTON = /^(get quote|refresh quote|enter an amount|getting a quote…)$/i;
/** Opens "Max slippage" and types a percentage into the custom field. */
const typeSlippagePercent = (v: string) => {
  if (screen.queryByLabelText(/Custom slippage/) === null) {
    fireEvent.click(screen.getByRole("button", { name: /Max slippage/ }));
  }
  type(/Custom slippage/, v);
};
const press = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: QUOTE_BUTTON }));
  });
};

beforeEach(() => vi.useRealTimers());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("QuotePreview", () => {
  it("says quote only, has no trade button, and fetches nothing until pressed", () => {
    const fn = respond(200, quoted);
    render(<QuotePreview address={TOKEN} symbol="TST" />);
    expect(screen.getByText(/Quote only\. Nothing can be bought/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /buy|swap|trade|approve|sign|connect/i }),
    ).toBeNull();
    expect(fn).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: QUOTE_BUTTON }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("rejects bad input without calling the server", () => {
    const fn = respond(200, quoted);
    render(<QuotePreview address={TOKEN} symbol="TST" />);
    for (const bad of ["abc", "-1", "0", "1e3", "0x1"]) {
      type(/ETH to spend/, bad);
      expect(
        (screen.getByRole("button", { name: QUOTE_BUTTON }) as HTMLButtonElement).disabled,
      ).toBe(true);
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it("sends a GET with the exact wei amount and slippage, and shows the quote with the tax note", async () => {
    const fn = respond(200, quoted);
    render(<QuotePreview address={TOKEN} symbol="TST" />);
    type(/ETH to spend/, "0.1");
    await press();
    await waitFor(() => expect(screen.getByText(/Expected to receive/)).toBeTruthy());
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/tokens/${TOKEN}/quote?amountIn=100000000000000000&slippageBps=100`);
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(screen.getByText("0.1 ETH")).toBeTruthy();
    expect(screen.getByText("2,500 TST")).toBeTruthy();
    expect(screen.getByText("2,475 TST")).toBeTruthy();
    expect(screen.getByText("1.00%")).toBeTruthy();
    expect(screen.getByText("2.86%")).toBeTruthy();
    expect(screen.getByText(TAX_NOTE)).toBeTruthy();
    expect(screen.getByText(/Valid for about 15 more seconds/)).toBeTruthy();
  });

  describe("expiry follows the server's expiresAt; network delay never gives time back", () => {
    const figures = [/Expected to receive/, /2,500 TST/, /2,475 TST/, /Minimum received/];
    const noFigures = () => {
      for (const f of figures) expect(screen.queryByText(f)).toBeNull();
      expect(screen.queryByText(/You spend/)).toBeNull();
      expect(screen.queryByText(/Effective buy tax now/)).toBeNull();
      expect(screen.queryByText(/Price impact/)).toBeNull();
    };
    const FAKE = ["Date", "setTimeout", "setInterval", "clearInterval", "performance"] as const;
    const SEND_S = SERVER_S * 1000; // server time (ms) when the request leaves the browser
    const advance = (ms: number) =>
      act(async () => {
        vi.advanceTimersByTime(ms);
      });
    interface Net {
      skew?: number;
      up?: number;
      proc?: number;
      down?: number;
    }
    /**
     * One request on a modelled network. The device's wall clock is `skew` ms away from the
     * server's. The request takes `up` ms to arrive, the server works `proc` ms and stamps
     * fetchedAt, and the answer takes `down` ms to come back; all of it in fake time. The server's
     * own deadline is SERVER_S + 15 s, i.e. 15 s after the request left.
     */
    const open = async ({ skew = 0, up = 0, proc = 500, down = 0 }: Net = {}) => {
      vi.useFakeTimers({ toFake: [...FAKE] });
      vi.setSystemTime(SEND_S + skew);
      const fetchedAt = new Date(SEND_S + up + proc).toISOString();
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Promise<Response>((resolve) =>
              setTimeout(
                () =>
                  resolve(
                    new Response(JSON.stringify({ data: quoted, fetchedAt }), { status: 200 }),
                  ),
                up + proc + down,
              ),
            ),
        ),
      );
      render(<QuotePreview address={TOKEN} symbol="TST" />);
      type(/ETH to spend/, "0.1");
      await press();
      await advance(up + proc + down);
    };

    it.each([
      ["a correct", 0],
      ["a device clock 10 minutes ahead", 600_000],
      ["a device clock 10 minutes behind", -600_000],
      ["a device clock a day ahead", 86_400_000],
    ])("%s: valid until the server's expiry, then every figure is gone", async (_n, skew) => {
      await open({ skew });
      expect(screen.getByText(/Expected to receive/)).toBeTruthy();
      // bound = fetchedAt (500) + round trip (500): the server's deadline is 14 s away
      expect(screen.getByText(/Valid for about 14 more seconds/)).toBeTruthy();
      await advance(13_000);
      expect(screen.getByText(/Expected to receive/)).toBeTruthy();
      expect(screen.getByText(/Valid for about 1 more second,/)).toBeTruthy();
      await advance(900);
      expect(screen.getByText(/Expected to receive/)).toBeTruthy();
      await advance(200);
      expect(screen.getByText(/has expired and its figures have been removed/)).toBeTruthy();
      noFigures();
      await advance(60_000);
      noFigures();
    });

    it.each<[string, Net]>([
      ["a slow answer leg", { down: 8_000 }],
      ["a slow request leg", { up: 8_000 }],
      ["a slow server", { proc: 8_000 }],
      ["a slow answer and a device clock 10 minutes ahead", { skew: 600_000, down: 8_000 }],
      ["a slow answer and a device clock 10 minutes behind", { skew: -600_000, down: 8_000 }],
      ["a slow answer and a device clock a day ahead", { skew: 86_400_000, down: 8_000 }],
      ["delay on every leg and a skewed clock", { skew: -86_400_000, up: 3_000, down: 4_000 }],
    ])("%s: never valid past the server's own deadline", async (_n, net) => {
      await open(net);
      // The server's deadline is 15 s after the request left. Walk forward in 100 ms steps from
      // receipt: the figures must be gone at or before it.
      let elapsed = (net.up ?? 0) + (net.proc ?? 500) + (net.down ?? 0);
      expect(elapsed).toBeLessThan(15_000);
      let hiddenAt: number | null = null;
      for (; elapsed <= 20_000; elapsed += 100) {
        if (screen.queryByText(/Expected to receive/) === null) {
          hiddenAt = elapsed;
          break;
        }
        await advance(100);
      }
      expect(hiddenAt, "figures were still shown after the deadline").not.toBeNull();
      expect(hiddenAt as number).toBeLessThanOrEqual(15_000);
      noFigures();
    });

    it("an 8 s answer leg is not handed back: about 6 s left, not about 14", async () => {
      await open({ skew: 600_000, down: 8_000 });
      // true time left on the server = 15 s - 8.5 s = 6.5 s; the bound is 6 s
      expect(screen.getByText(/Valid for about 6 more seconds/)).toBeTruthy();
      expect(screen.queryByText(/Valid for about (1[0-9]|[7-9]) more/)).toBeNull();
      await advance(5_900);
      expect(screen.getByText(/Expected to receive/)).toBeTruthy();
      await advance(200);
      expect(screen.getByText(/has expired/)).toBeTruthy();
      noFigures();
    });

    it("an answer whose total delay already used the window never shows a figure", async () => {
      await open({ down: 15_100, skew: 600_000 });
      expect(screen.getByText(/has expired/)).toBeTruthy();
      noFigures();
      cleanup();
      await open({ proc: 15_100, skew: -600_000 });
      expect(screen.getByText(/has expired/)).toBeTruthy();
      noFigures();
    });

    it("setting the device clock backward after receipt cannot extend the quote", async () => {
      await open({ down: 8_000 });
      expect(screen.getByText(/Expected to receive/)).toBeTruthy();
      vi.setSystemTime(Date.now() - 600_000);
      await advance(6_100);
      expect(screen.getByText(/has expired/)).toBeTruthy();
      noFigures();
    });

    it("setting the device clock forward (or waking from sleep) expires it at once", async () => {
      await open({});
      expect(screen.getByText(/Expected to receive/)).toBeTruthy();
      vi.setSystemTime(Date.now() + 60_000);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(screen.getByText(/has expired/)).toBeTruthy();
      noFigures();
    });

    it.each([
      ["missing", OMIT],
      ["null", null],
      ["a number", 12345],
      ["empty", ""],
      ["not a date", "tomorrow"],
      ["no milliseconds", "2027-01-15T08:00:00Z"],
      ["earlier than the quote it came with", new Date((SERVER_S - 60) * 1000).toISOString()],
    ])("a server clock reading that is %s means no quote", async (_n, bad) => {
      vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
      respond(200, quoted, bad);
      render(<QuotePreview address={TOKEN} symbol="TST" />);
      type(/ETH to spend/, "0.1");
      await press();
      expect(screen.getByText(/not in the expected form/)).toBeTruthy();
      noFigures();
    });
  });

  describe("the answer must be the one that was asked for", () => {
    const ask = async () => {
      render(<QuotePreview address={TOKEN} symbol="TST" />);
      type(/ETH to spend/, "0.1");
      await press();
    };
    it.each([
      ["another token", { token: "0x" + "cd".repeat(20) }],
      ["another amount", { amountIn: "100000000000000001" }],
      ["another slippage", { slippageBps: 500 }],
    ])("shows nothing from a quote for %s", async (_n, change) => {
      respond(200, { ...quoted, ...change });
      await ask();
      await waitFor(() => expect(screen.getByText(/not in the expected form/)).toBeTruthy());
      expect(screen.queryByText(/Expected to receive/)).toBeNull();
      expect(screen.queryByText(/2,500 TST/)).toBeNull();
    });
    it("rejects a refusal or an unsupported verdict for another token", async () => {
      respond(200, {
        status: "refused",
        token: "0x" + "cd".repeat(20),
        reasons: ["tax_too_high"],
        policy,
      });
      await ask();
      await waitFor(() => expect(screen.getByText(/not in the expected form/)).toBeTruthy());
      expect(screen.queryByText(/refused by the limits/)).toBeNull();
    });
    it("sends the slippage that was typed and checks the answer against it", async () => {
      const fn = respond(200, { ...quoted, slippageBps: 250 });
      render(<QuotePreview address={TOKEN} symbol="TST" />);
      type(/ETH to spend/, "0.1");
      typeSlippagePercent("2.5");
      await press();
      const [url] = fn.mock.calls[0] as unknown as [string];
      expect(url).toContain("slippageBps=250");
      await waitFor(() => expect(screen.getByText(/Expected to receive/)).toBeTruthy());
      expect(screen.getByText(/250 bps slippage/)).toBeTruthy();
    });
  });

  describe("the token address is checked before a request is built", () => {
    it.each([
      ["upper-case hex", "0x" + "AB".repeat(20)],
      ["too short", "0xabc"],
      ["a path traversal", TOKEN + "/../health"],
      ["a query string", TOKEN + "?x=1"],
      ["empty", ""],
    ])("%s: no request is ever made", async (_n, bad) => {
      const fn = respond(200, quoted);
      render(<QuotePreview address={bad} symbol="TST" />);
      expect(screen.getByText(/not in a form that can be previewed/)).toBeTruthy();
      type(/ETH to spend/, "0.1");
      const button = screen.getByRole("button", { name: QUOTE_BUTTON }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      // even a forced submit builds nothing
      await act(async () => {
        fireEvent.submit(button.closest("form") as HTMLFormElement);
      });
      expect(fn).not.toHaveBeenCalled();
    });
  });

  describe("labels", () => {
    it("calls the figure the effective buy tax, with the surcharge named when there is one", async () => {
      respond(200, {
        ...quoted,
        fees: { combinedBps: 9600, quoteBps: 9600, burnBps: 0, surchargeBps: 9000 },
      });
      render(<QuotePreview address={TOKEN} symbol="TST" />);
      type(/ETH to spend/, "0.1");
      await press();
      await waitFor(() => expect(screen.getByText("Effective buy tax now")).toBeTruthy());
      expect(screen.getByText("of which launch surcharge")).toBeTruthy();
      expect(screen.getByText("96.00%")).toBeTruthy();
      expect(screen.queryByText(/creator-set/i)).toBeNull();
      expect(
        screen.getByText(/includes the anti-snipe surcharge whenever that is non-zero/),
      ).toBeTruthy();
    });
    it("uses the same label on a refusal", async () => {
      respond(200, {
        status: "refused",
        token: TOKEN,
        reasons: ["surcharge_active"],
        fees: { combinedBps: 9600, quoteBps: 9600, burnBps: 0, surchargeBps: 9000 },
        policy,
      });
      render(<QuotePreview address={TOKEN} symbol="TST" />);
      type(/ETH to spend/, "0.1");
      await press();
      await waitFor(() => expect(screen.getByText(/Effective buy tax now: 96.00%/)).toBeTruthy());
      expect(screen.queryByText(/Buy tax now/)).toBeNull();
    });
  });

  it("shows the warning above the impact threshold", async () => {
    respond(200, { ...quoted, warnings: ["price_impact_above_warning"] });
    render(<QuotePreview address={TOKEN} symbol="TST" />);
    type(/ETH to spend/, "0.1");
    await press();
    await waitFor(() => expect(screen.getByText(/High price impact: above 3.00%/)).toBeTruthy());
  });

  it("shows refusals with fixed text and no quote figures", async () => {
    respond(200, {
      status: "refused",
      token: TOKEN,
      reasons: ["surcharge_active", "tax_too_high"],
      fees: { combinedBps: 9600, quoteBps: 9600, burnBps: 0, surchargeBps: 9000 },
      policy,
    });
    render(<QuotePreview address={TOKEN} symbol="TST" />);
    type(/ETH to spend/, "0.1");
    await press();
    await waitFor(() => expect(screen.getByText(/refused by the limits/)).toBeTruthy());
    expect(screen.getByText(/anti-snipe surcharge is in force right now/)).toBeTruthy();
    expect(screen.getByText(/combined buy tax/)).toBeTruthy();
    expect(screen.queryByText(/Minimum received/)).toBeNull();
    expect(screen.getByText(TAX_NOTE)).toBeTruthy();
  });

  it("shows unverifiable (503) as unverified with no figures", async () => {
    respond(503, { error: "unverifiable", reason: "price_impact_unverified", retryAfter: 5 });
    render(<QuotePreview address={TOKEN} symbol="TST" />);
    type(/ETH to spend/, "0.1");
    await press();
    await waitFor(() =>
      expect(
        screen.getByText(/Unverified: The price impact could not be independently verified/),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(/Expected to receive/)).toBeNull();
  });

  it("never shows a figure from a malformed or hostile answer", async () => {
    respond(200, { ...quoted, expectedOut: "<img src=x onerror=alert(1)>" });
    render(<QuotePreview address={TOKEN} symbol="TST" />);
    type(/ETH to spend/, "0.1");
    await press();
    await waitFor(() => expect(screen.getByText(/not in the expected form/)).toBeTruthy());
    expect(document.querySelector("img")).toBeNull();
  });

  it("handles 429, 400 and network failure with fixed messages", async () => {
    for (const [status, text] of [
      [429, /Too many requests/],
      [400, /not accepted/],
    ] as const) {
      respond(status, { error: "x" });
      const { unmount } = render(<QuotePreview address={TOKEN} symbol="TST" />);
      type(/ETH to spend/, "0.1");
      await press();
      await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
      unmount();
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("secret detail"))),
    );
    render(<QuotePreview address={TOKEN} symbol="TST" />);
    type(/ETH to spend/, "0.1");
    await press();
    await waitFor(() => expect(screen.getByText(/could not be loaded/)).toBeTruthy());
    expect(screen.queryByText(/secret detail/)).toBeNull();
  });
});
