import { afterEach, describe, expect, it, vi } from "vitest";
import { announce, createFakeWallet, uuid } from "../../../tests/fake-wallet";
import {
  LEGACY_WALLET_ID,
  MAX_WALLETS,
  createDiscovery,
  legacyWallet,
  parseAnnouncement,
  type WalletWindow,
} from "./discovery";

const provider = () => createFakeWallet().provider;
const detail = (info: Record<string, unknown> = {}, p: unknown = provider()) => ({
  info: { uuid: uuid(), name: "Wallet", icon: "data:,", rdns: "com.example.wallet", ...info },
  provider: p,
});

describe("parseAnnouncement (EIP-6963 detail is untrusted)", () => {
  it("accepts a well-formed announcement and ignores the icon", () => {
    const w = parseAnnouncement(detail({ icon: "javascript:alert(1)" }));
    expect(w).toMatchObject({ name: "Wallet", rdns: "com.example.wallet" });
    expect(w).not.toHaveProperty("icon");
  });
  it("lower-cases uuid and rdns", () => {
    const id = uuid().toUpperCase();
    const w = parseAnnouncement(detail({ uuid: id, rdns: "Com.Example.Wallet" }));
    expect(w?.id).toBe(id.toLowerCase());
    expect(w?.rdns).toBe("com.example.wallet");
  });
  it.each([
    ["not a uuid", "abc"],
    ["a version 1 uuid", "350670db-19fa-1704-a166-e52e178b59d2"],
    ["a number", 5],
    ["missing", undefined],
  ])("rejects %s as uuid", (_n, v) => {
    expect(parseAnnouncement(detail({ uuid: v }))).toBeNull();
  });
  it.each([
    "wallet",
    "com..example",
    "com.example.",
    ".com.example",
    "com.exa mple",
    "com.example/evil",
    "<script>.alert",
    "-com.example",
    "com.example-.x",
    "a".repeat(300) + ".com",
    "",
    7,
    undefined,
  ])("rejects rdns %j", (rdns) => {
    expect(parseAnnouncement(detail({ rdns }))).toBeNull();
  });
  it.each([null, undefined, "x", 5, [], {}, { info: null }, { provider: provider() }])(
    "rejects detail %j",
    (d) => {
      expect(parseAnnouncement(d)).toBeNull();
    },
  );
  it("rejects a provider without request, on or removeListener", () => {
    const p = provider();
    for (const bad of [
      { ...p, request: undefined },
      { ...p, on: 1 },
      { ...p, removeListener: null },
      null,
      "p",
    ]) {
      expect(parseAnnouncement(detail({}, bad))).toBeNull();
    }
  });
  it("cleans and bounds the name; an empty name becomes a neutral one", () => {
    expect(parseAnnouncement(detail({ name: "Po‮ol​" }))?.name).toBe("Pool");
    expect(parseAnnouncement(detail({ name: "x".repeat(500) }))?.name).toHaveLength(40);
    expect(parseAnnouncement(detail({ name: "​‮" }))?.name).toBe("Unnamed wallet");
    expect(parseAnnouncement(detail({ name: 42 }))?.name).toBe("Unnamed wallet");
    expect(parseAnnouncement(detail({ name: "<img src=x onerror=alert(1)>" }))?.name).toBe(
      "<img src=x onerror=alert(1)>",
    ); // kept as inert text: React renders it as text, never as markup
  });
});

describe("createDiscovery", () => {
  const live: ReturnType<typeof createDiscovery>[] = [];
  const make = (win: WalletWindow = window) => {
    const d = createDiscovery(win);
    live.push(d);
    return d;
  };
  afterEach(() => {
    live.splice(0).forEach((d) => d.dispose());
    vi.restoreAllMocks();
  });

  it("listens first, then asks wallets to announce (so a wallet that already loaded is found)", () => {
    const order: string[] = [];
    const real = window;
    const win: WalletWindow = {
      addEventListener: (t, l) => {
        order.push(`add:${t}`);
        real.addEventListener(t, l);
      },
      removeEventListener: (t, l) => real.removeEventListener(t, l),
      dispatchEvent: (e) => {
        order.push(`dispatch:${e.type}`);
        return real.dispatchEvent(e);
      },
    };
    // A wallet that re-announces whenever asked, as EIP-6963 requires.
    const p = provider();
    const onRequest = () => announce(window, p);
    window.addEventListener("eip6963:requestProvider", onRequest);
    const d = make(win);
    window.removeEventListener("eip6963:requestProvider", onRequest);
    expect(order).toEqual(["add:eip6963:announceProvider", "dispatch:eip6963:requestProvider"]);
    expect(d.list()).toHaveLength(1);
  });

  it("collects announcements as they arrive, in order, and tells subscribers", () => {
    const d = make();
    const seen = vi.fn();
    d.subscribe(seen);
    announce(window, provider(), { name: "A" });
    announce(window, provider(), { name: "B" });
    expect(d.list().map((w) => w.name)).toEqual(["A", "B"]);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("the first announcement for a uuid wins: an impostor with the same uuid is ignored", () => {
    const d = make();
    const id = uuid();
    const real = provider();
    announce(window, real, { uuid: id, name: "Real" });
    announce(window, provider(), { uuid: id, name: "Impostor" });
    expect(d.list()).toHaveLength(1);
    expect(d.list()[0]).toMatchObject({ name: "Real", provider: real });
  });

  it("a wallet re-announcing the same provider is not listed twice", () => {
    const d = make();
    const id = uuid();
    const p = provider();
    announce(window, p, { uuid: id });
    announce(window, p, { uuid: id });
    expect(d.list()).toHaveLength(1);
  });

  it("ignores invalid announcements and caps the list", () => {
    const d = make();
    announce(window, provider(), { uuid: "bad" });
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: "x" }));
    window.dispatchEvent(new Event("eip6963:announceProvider"));
    expect(d.list()).toHaveLength(0);
    for (let i = 0; i < MAX_WALLETS + 5; i++) announce(window, provider());
    expect(d.list()).toHaveLength(MAX_WALLETS);
  });

  it("a subscriber can leave without removing the page listener", () => {
    const d = make();
    const cb = vi.fn();
    const off = d.subscribe(cb);
    off();
    announce(window, provider());
    expect(cb).not.toHaveBeenCalled();
    expect(d.list()).toHaveLength(1);
  });
});

describe("legacyWallet (window.ethereum fail-over)", () => {
  const win = (ethereum: unknown) => ({ ethereum }) as unknown as WalletWindow;
  it("wraps a provider-shaped window.ethereum under a neutral name", () => {
    const p = provider();
    expect(legacyWallet(win(p))).toMatchObject({
      id: LEGACY_WALLET_ID,
      name: "Browser wallet",
      rdns: null,
      provider: p,
    });
  });
  it("returns null for anything else", () => {
    for (const v of [undefined, null, {}, "x", { request() {} }])
      expect(legacyWallet(win(v))).toBeNull();
  });
});
