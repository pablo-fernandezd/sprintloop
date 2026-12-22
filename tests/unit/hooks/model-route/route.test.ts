import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MODEL_ID,
  readRoles,
  roleOf,
  routeCall,
  routeFields,
  tierVariable,
} from "../../../../src/hooks/model-route/route.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(workflow: string | undefined): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-route-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".sprint"));
  if (workflow !== undefined) writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflow);
  return dir;
}

describe("roleOf", () => {
  it("reads a plugin role with or without the plugin prefix, and nothing else", () => {
    expect(roleOf("sprintloop:explorer")).toBe("explorer");
    expect(roleOf("test-author")).toBe("test-author");
    for (const other of ["other:explorer", "sprintloop:", "Explorer", "", undefined, 3]) {
      expect(roleOf(other)).toBeUndefined();
    }
  });
});

describe("routeFields", () => {
  it("names a tier's variable and reads only that one", () => {
    expect(tierVariable("standard")).toBe("SPRINTLOOP_MODEL_STANDARD");
    const env = { SPRINTLOOP_MODEL_LIGHT: "model-b", SPRINTLOOP_MODEL_STRONG: "model-c" };
    expect(routeFields({ tier: "light", effort: "inherit" }, env)).toEqual({ model: "model-b" });
    expect(routeFields({ tier: "standard", effort: "max" }, env)).toEqual({ effort: "max" });
    expect(routeFields({ tier: "inherit", effort: "inherit" }, env)).toEqual({});
  });

  it("refuses a value that is not a plain model identifier", () => {
    expect(() =>
      routeFields({ tier: "light", effort: "low" }, { SPRINTLOOP_MODEL_LIGHT: "a b" }),
    ).toThrow(/SPRINTLOOP_MODEL_LIGHT/);
    for (const blank of [" ", "\t", "  \n", " model-b", "model-b\n", "model-b\u00a0"]) {
      expect(() =>
        routeFields({ tier: "light", effort: "low" }, { SPRINTLOOP_MODEL_LIGHT: blank }),
      ).toThrow(/SPRINTLOOP_MODEL_LIGHT/);
    }
    expect(routeFields({ tier: "light", effort: "low" }, { SPRINTLOOP_MODEL_LIGHT: "" })).toEqual({
      effort: "low",
    });
    expect(MODEL_ID.test("model-b[1m]")).toBe(true);
    expect(MODEL_ID.test("_model")).toBe(false);
  });
});

describe("readRoles and routeCall", () => {
  it("is empty without a workflow or without roles", () => {
    expect(readRoles(project(undefined))).toEqual({});
    expect(readRoles(project("version: 1\n"))).toEqual({});
  });

  it("rewrites a role's call and leaves other calls alone", () => {
    const dir = project("roles:\n  explorer: { tier: light, effort: low }\n");
    const env = { CLAUDE_PROJECT_DIR: dir, SPRINTLOOP_MODEL_LIGHT: "model-b" };
    const input = { tool_name: "Agent", tool_input: { subagent_type: "explorer", prompt: "p" } };
    expect(routeCall(input, env)).toEqual({
      kind: "rewrite",
      input: { subagent_type: "explorer", prompt: "p", model: "model-b", effort: "low" },
    });
    expect(routeCall({ ...input, tool_name: "Bash" }, env)).toEqual({ kind: "none" });
    expect(routeCall({ tool_name: "Agent", tool_input: null }, env)).toEqual({ kind: "none" });
    expect(routeCall({ tool_name: "Agent", tool_input: ["explorer"] }, env)).toEqual({
      kind: "none",
    });
  });

  it("denies a role's call when the roles cannot be read", () => {
    const dir = project("roles:\n  explorer: { tier: huge }\n");
    const input = { tool_name: "Task", tool_input: { subagent_type: "sprintloop:explorer" } };
    const answer = routeCall(input, { CLAUDE_PROJECT_DIR: dir });
    expect(answer.kind).toBe("deny");
    expect(answer.kind === "deny" && answer.reason).toMatch(/roles\.explorer\.tier/);
  });
});
