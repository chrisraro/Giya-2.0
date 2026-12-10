import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShopImage } from "./shop-image";

const SUPABASE = "https://abcd1234.supabase.co";
const ON_HOST = `${SUPABASE}/storage/v1/object/public/business-media/b1/logo.webp`;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function img(container: HTMLElement): HTMLImageElement {
  const element = container.querySelector("img");
  if (!element) throw new Error("no <img> rendered");
  return element;
}

describe("ShopImage", () => {
  it("serves a public storage image through the Next optimizer, sized to its slot", () => {
    const { container } = render(<ShopImage src={ON_HOST} alt="" size={44} className="object-cover" />);

    const element = img(container);
    expect(element.getAttribute("src")).toContain("/_next/image?url=");
    expect(element.getAttribute("src")).toContain(encodeURIComponent(ON_HOST));
    expect(element.getAttribute("sizes")).toBe("44px");
    expect(element.getAttribute("width")).toBe("44");
    expect(element.getAttribute("height")).toBe("44");
    expect(element.className).toContain("object-cover");
  });

  it("keeps the alt text it is given, including a deliberate empty one", () => {
    const decorative = render(<ShopImage src={ON_HOST} alt="" size={44} />);
    expect(img(decorative.container).getAttribute("alt")).toBe("");

    const named = render(<ShopImage src={ON_HOST} alt="Kape Isarog logo" size={44} />);
    expect(img(named.container).getAttribute("alt")).toBe("Kape Isarog logo");
  });

  it("renders an image on a host outside remotePatterns as-is instead of throwing", () => {
    // Mutant: always optimizing. next/image throws at render for an
    // unconfigured host, so one off-platform logo would 500 the page.
    const external = "https://cdn.example.com/logo.png";

    const { container } = render(<ShopImage src={external} alt="" size={44} />);

    expect(img(container).getAttribute("src")).toBe(external);
  });

  it("fills its parent with the caller's sizes for a cover image", () => {
    const { container } = render(
      <ShopImage src={ON_HOST} alt="" fill sizes="(min-width: 448px) 448px, 100vw" />,
    );

    const element = img(container);
    expect(element.getAttribute("sizes")).toBe("(min-width: 448px) 448px, 100vw");
    expect(element.getAttribute("src")).toContain("/_next/image?url=");
  });

  it("loads lazily by default and eagerly when asked (above-the-fold shop header)", () => {
    const lazy = render(<ShopImage src={ON_HOST} alt="" size={44} />);
    expect(img(lazy.container).getAttribute("loading")).toBe("lazy");

    const eager = render(<ShopImage src={ON_HOST} alt="" size={80} eager />);
    expect(img(eager.container).getAttribute("loading")).toBe("eager");
  });
});
