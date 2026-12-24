// In a benchmark run (S-091) the Stop hook lists the projects first and compares the workspace's
// files with the runner's afterwards: a workspace that was no project at the first look is refused,
// although its files are in their place at the second one.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ cwd: "", beforeCheck: () => {} }));
vi.mock("../../../src/hooks/input.js", async (original) => ({
  ...(await original<typeof import("../../../src/hooks/input.js")>()),
  readHookInput: async () => JSON.stringify({ hook_event_name: "Stop", cwd: hoisted.cwd }),
}));
vi.mock("../../../src/bench/expect.js", async (original) => {
  const real = await original<typeof import("../../../src/bench/expect.js")>();
  return {
    ...real,
    benchStopProblem: (root: string) => {
      hoisted.beforeCheck();
      return real.benchStopProblem(root);
    },
  };
});

const { sprintHashes } = await import("../../../src/bench/expect.js");
const { stopHook } = await import("../../../src/cli/hook.js");

const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-stop-bench-")));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

it("refuses a workspace that was away when the projects were listed", async () => {
  const [workspace, away] = [join(base, "workspace"), join(base, "away")];
  mkdirSync(join(workspace, ".sprint"), { recursive: true });
  writeFileSync(join(workspace, ".sprint", "workflow.yaml"), "oracle:\n  protected_paths: [a]\n");
  writeFileSync(join(base, "expect.json"), JSON.stringify(sprintHashes(workspace)));
  vi.stubEnv("CLAUDE_PROJECT_DIR", workspace);
  vi.stubEnv("SPL_BENCH_EXPECT", join(base, "expect.json"));
  const written: string[] = [];
  vi.spyOn(console, "error").mockImplementation((line) => void written.push(String(line)));
  hoisted.cwd = workspace;
  expect(await stopHook()).toBe(0);
  renameSync(join(workspace, ".sprint"), away);
  hoisted.beforeCheck = () => {
    hoisted.beforeCheck = () => {};
    renameSync(away, join(workspace, ".sprint"));
  };
  expect(await stopHook()).toBe(2);
  expect(written.join("")).toContain("the workspace was no project of the user");
  expect(await stopHook()).toBe(0);
});
