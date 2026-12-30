import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TokenAvatar } from "./token-avatar";

const LOGO =
  "https://clankerworld.mypinata.cloud/ipfs/bafkreib3deh2tbw44khkxizojdqzz33sjgvdwue4fcgbblbc7tpnflaghm";

describe("TokenAvatar", () => {
  it("shows the logo in the same fixed box, decorative and without a referrer", () => {
    const { container } = render(<TokenAvatar symbol="BLUE" imageUrl={LOGO} />);
    const box = container.firstElementChild!;
    expect(box).toHaveAttribute("aria-hidden", "true");
    expect(box).toHaveAttribute("data-token-avatar", "logo");
    expect(box.className).toContain("h-10 w-10 rounded-xl");
    expect(box.className).toContain("overflow-hidden");
    const img = box.querySelector("img")!;
    expect(img).toHaveAttribute("src", LOGO);
    expect(img).toHaveAttribute("alt", "");
    expect(img).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(img).toHaveAttribute("width", "40");
    expect(img).toHaveAttribute("height", "40");
    expect(img.className).toBe("h-full w-full object-cover");
    expect(container.querySelector("[style]")).toBeNull();
    expect(box.textContent).toBe(""); // no initials behind a transparent logo
  });

  it.each([
    ["sm", "h-6 w-6 rounded-full", "24"],
    ["md", "h-10 w-10 rounded-xl", "40"],
    ["lg", "h-14 w-14 rounded-2xl", "56"],
  ] as const)("keeps the %s box size whether or not there is a logo", (size, cls, px) => {
    const withLogo = render(<TokenAvatar symbol="X" imageUrl={LOGO} size={size} />).container;
    const without = render(<TokenAvatar symbol="X" size={size} />).container;
    expect(withLogo.firstElementChild!.className).toContain(cls);
    expect(without.firstElementChild!.className).toContain(cls);
    expect(withLogo.querySelector("img")).toHaveAttribute("width", px);
  });

  it("shows a neutral placeholder with the symbol's initials when there is no logo", () => {
    const { container } = render(<TokenAvatar symbol="clanker" imageUrl={null} />);
    const box = container.firstElementChild!;
    expect(box).toHaveAttribute("data-token-avatar", "placeholder");
    expect(box.textContent).toBe("CL");
    expect(box.className).toContain("bg-ink-800");
    expect(box.className).not.toMatch(/from-|to-|gradient/);
    expect(container.querySelector("img")).toBeNull();
  });

  it("falls back to the placeholder when the logo fails to load", () => {
    const { container } = render(<TokenAvatar symbol="BU" imageUrl={LOGO} />);
    act(() => {
      fireEvent.error(container.querySelector("img")!);
    });
    expect(container.querySelector("img")).toBeNull();
    expect(container.firstElementChild).toHaveAttribute("data-token-avatar", "placeholder");
    expect(container.textContent).toBe("BU");
  });

  it("gives a new logo URL its own try after an earlier one failed", () => {
    const { container, rerender } = render(<TokenAvatar symbol="BU" imageUrl={LOGO} />);
    act(() => {
      fireEvent.error(container.querySelector("img")!);
    });
    rerender(<TokenAvatar symbol="BU" imageUrl={`${LOGO}x`} />);
    expect(container.querySelector("img")).toHaveAttribute("src", `${LOGO}x`);
  });

  it("renders a hostile symbol as inert text", () => {
    const { container } = render(<TokenAvatar symbol="<img src=x onerror=1>" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("IM");
  });
});
