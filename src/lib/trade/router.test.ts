import { describe, expect, it } from "vitest";

import { PERMIT2_APPROVAL_SECONDS as SERVER_PERMIT2_SECONDS } from "@/server/trade/config";
import { QUOTE_POLICY_CEILINGS } from "@/server/trade/config";
import { REGISTRY } from "@/server/trade/registry";
import { BUY_CALLDATA_BYTES, EXECUTE_SELECTOR } from "@/server/trade/swap-encode";
import {
  BUY_CALLDATA_HEX_LENGTH,
  MAX_BUY_VALUE_WEI,
  PERMIT2_APPROVAL_SECONDS,
  PERMIT2_APPROVE_SELECTOR,
  PINNED_PERMIT2_ADDRESS,
  PINNED_ROUTER_ADDRESS,
  ROUTER_EXECUTE_SELECTOR,
  TOKEN_APPROVE_SELECTOR,
} from "./router";
import {
  PERMIT2_APPROVE_SELECTOR as SERVER_PERMIT2_SELECTOR,
  TOKEN_APPROVE_SELECTOR as SERVER_TOKEN_SELECTOR,
} from "@/server/trade/tx-status";

describe("the browser's copy of the pinned buy target", () => {
  it("is the server registry's router, lower-cased", () => {
    expect(PINNED_ROUTER_ADDRESS).toBe(REGISTRY.universalRouter.address.toLowerCase());
  });

  it("uses the server's execute selector and calldata length", () => {
    expect(ROUTER_EXECUTE_SELECTOR).toBe(EXECUTE_SELECTOR);
    expect(BUY_CALLDATA_HEX_LENGTH).toBe(2 + BUY_CALLDATA_BYTES * 2);
  });

  it("caps a buy's value at the server policy's ceiling", () => {
    expect(MAX_BUY_VALUE_WEI).toBe(QUOTE_POLICY_CEILINGS.maxAmountInWei);
  });
});

describe("the browser's copy of the sell's pinned values (Phase 4.5b PR C)", () => {
  it("is the server registry's Permit2, lower-cased", () => {
    expect(PINNED_PERMIT2_ADDRESS).toBe(REGISTRY.permit2.address.toLowerCase());
  });

  it("uses the server's approval selectors and Permit2 approval lifetime", () => {
    expect(TOKEN_APPROVE_SELECTOR).toBe(SERVER_TOKEN_SELECTOR);
    expect(PERMIT2_APPROVE_SELECTOR).toBe(SERVER_PERMIT2_SELECTOR);
    expect(PERMIT2_APPROVAL_SECONDS).toBe(SERVER_PERMIT2_SECONDS);
  });
});
