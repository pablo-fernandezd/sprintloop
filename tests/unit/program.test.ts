import { describe, expect, it } from "vitest";
import { createProgram } from "../../src/program.js";
import { packageVersion } from "../../src/version.js";

describe("createProgram", () => {
  it("is named spl", () => {
    expect(createProgram().name()).toBe("spl");
  });

  it("reports the package version", () => {
    expect(createProgram().version()).toBe(packageVersion());
  });
});
