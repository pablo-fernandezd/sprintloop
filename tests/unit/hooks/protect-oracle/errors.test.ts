import { beforeEach, describe, expect, it, vi } from "vitest";

type Errors = typeof import("../../../../src/hooks/protect-oracle/errors.js");
let errors: Errors;
beforeEach(async () => {
  vi.resetModules();
  errors = await import("../../../../src/hooks/protect-oracle/errors.js");
});

describe("the time of an inspection", () => {
  it("is 5 s from its start", () => {
    errors.startDeadline();
    expect(errors.checkDeadline).not.toThrow();
    errors.startDeadline(-1);
    expect(errors.checkDeadline).toThrow("took too long");
  });

  it("ends at endBy's time when that comes first, the second inspection too", () => {
    errors.endBy(Date.now() - 1);
    for (let i = 0; i < 2; i += 1) {
      errors.startDeadline();
      expect(errors.checkDeadline).toThrow(errors.BudgetExceeded);
    }
    errors.endBy(Date.now() + 60_000);
    errors.startDeadline(-1);
    expect(errors.checkDeadline).toThrow(errors.BudgetExceeded);
  });
});
