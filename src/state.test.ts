import { describe, it, expect } from "vitest";
import { emptyState, ensurePolicy, MIN_PANE_WIDTH } from "./state.js";

describe("ensurePolicy layout floor", () => {
  it("seeds the column floor at the default", () => {
    const state = emptyState();
    ensurePolicy(state);
    expect(state.layout?.minPaneWidth).toBe(MIN_PANE_WIDTH);
  });

  it("moves the old 384 default to the new one", () => {
    const state = { ...emptyState(), layout: { minPaneWidth: 384, minPaneHeight: 440 } };
    ensurePolicy(state);
    expect(state.layout.minPaneWidth).toBe(MIN_PANE_WIDTH);
  });

  it("leaves any other floor alone", () => {
    const state = { ...emptyState(), layout: { minPaneWidth: 500, minPaneHeight: 440 } };
    ensurePolicy(state);
    expect(state.layout.minPaneWidth).toBe(500);
  });
});
