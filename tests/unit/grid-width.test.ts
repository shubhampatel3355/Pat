import { describe, expect, it } from "vitest";
import { gridMinWidth } from "@/lib/grid-width";

describe("gridMinWidth", () => {
  it("adds fixed widths, minimums, gaps and padding", () => {
    // 44 + 170 + 130 + 90 = 434, three 12 px gaps, 24 px padding
    expect(gridMinWidth("44px minmax(170px,1.2fr) minmax(130px, 1fr) 90px", 12, 24)).toBe(434 + 36 + 24);
  });
  it("counts flexible columns without a minimum as nothing", () => {
    expect(gridMinWidth("1fr 100px minmax(0,1fr) auto", 10, 0)).toBe(100 + 30);
  });
  it("handles a single column and stray spaces", () => {
    expect(gridMinWidth("  200px  ", 12, 24)).toBe(224);
  });
});
