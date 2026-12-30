import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyAddress } from "./copy-address";

const A = "0x268ca3484c95f9d2a79051ebeb7e3ce71a35cccc";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubClipboard(writeText: (t: string) => Promise<void>) {
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
}

describe("CopyAddress", () => {
  it("writes exactly the address and says it was copied", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard(writeText);
    render(<CopyAddress address={A} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    });
    expect(writeText).toHaveBeenCalledWith(A);
    expect(screen.getByRole("status")).toHaveTextContent("Address copied.");
  });
  it("says so when the browser refuses, instead of claiming success", async () => {
    stubClipboard(() => Promise.reject(new Error("denied")));
    render(<CopyAddress address={A} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    });
    expect(screen.getByRole("status")).toHaveTextContent("Could not copy");
  });
});
