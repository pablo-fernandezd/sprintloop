import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkDod } from "../../../src/cli/check.js";
import { runStopChecks, STOP_DEADLINE_S, stopDeadlineMs } from "../../../src/cli/hook.js";

const CLI = resolve("dist/cli.js");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-hook-unit-"));
  dirs.push(dir);
  cpSync(PROJECT, dir, { recursive: true });
  return dir;
}

function hook(event: string, dir: string, input: string) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir };
  return spawnSync(process.execPath, [CLI, "hook", event], {
    cwd: dir,
    env,
    input,
    encoding: "utf8",
  });
}

describe("spl hook stop", () => {
  it("fails closed (2) on input that is not a JSON object", () => {
    const dir = project();
    for (const input of ["", "[]", "nope"]) expect(hook("stop", dir, input).status).toBe(2);
  });

  it("fails closed (2) when a story file cannot be read, since it may be in progress", () => {
    const dir = project();
    writeFileSync(join(dir, ".sprint", "stories", "S-303.md"), "---\nid: S-303\nstatus: [\n---\n");
    const r = hook("stop", dir, "{}");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("S-303");
  });

  it("lets the agent stop (0) when no story is in progress", () => {
    expect(hook("stop", project(), "{}").status).toBe(0);
  });

  it("prints what it checked by the rule of messages when every check passes", () => {
    const dir = project();
    const git = (...args: string[]) => {
      const user = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid"];
      const r = spawnSync("git", [...user, ...args], { cwd: dir, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    };
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    // The default branch, whose name holds a format character.
    git("update-ref", "refs/remotes/origin/ma\u202ein", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/ma\u202ein");
    const story = join(dir, ".sprint/stories/S-301.md");
    const text = readFileSync(story, "utf8").replace("status: specified", "status: in_progress");
    writeFileSync(story, text);
    git("add", "-A");
    git("commit", "-q", "-m", "feat(S-301): start");
    const r = hook("stop", dir, "{}");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(
      /^no locked file of another story changed since origin\/ma\?in at [0-9a-f]{7}$/m,
    );
  });
});

describe("a warning while a hook runs", () => {
  it("is dropped when the YAML library gives it, and reaches stderr otherwise", () => {
    const dir = project();
    const workflow = join(dir, ".sprint", "workflow.yaml");
    writeFileSync(workflow, `${readFileSync(workflow, "utf8")}note: !odd text\n`);
    // Gives a warning of its own the first time the hook reads the workflow.
    const preload = `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const read = fs.readFileSync;
let given = false;
fs.readFileSync = (file, ...rest) => {
  if (!given && String(file).endsWith("workflow.yaml")) {
    given = true;
    process.emitWarning("another library's notice", "DeprecationWarning", "UNIT01");
  }
  return read(file, ...rest);
};
syncBuiltinESMExports();`;
    const url = `data:text/javascript,${encodeURIComponent(preload)}`;
    const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, NODE_NO_WARNINGS: "" };
    const r = spawnSync(process.execPath, ["--import", url, CLI, "hook", "stop"], {
      cwd: dir,
      env,
      input: "{}",
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain("[UNIT01] DeprecationWarning: another library's notice");
    expect(r.stderr).not.toContain("!odd");
    expect(r.stderr).not.toContain("YAMLWarning");
  });
});

describe("a FIFO among the story files", () => {
  for (const where of ["epics/E2.md", "workflow.yaml"]) {
    it(`blocks the stop at once when .sprint/${where} is a FIFO`, () => {
      const dir = project();
      const fifo = join(dir, ".sprint", where);
      rmSync(fifo, { force: true });
      expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
      const started = Date.now();
      expect(hook("stop", dir, "{}").status).toBe(2);
      expect(Date.now() - started).toBeLessThan(10_000);
    });
  }

  it("blocks the stop at once instead of hanging, and the ledger records a null story", () => {
    const dir = project();
    const fifo = join(dir, ".sprint", "stories", "S-304.md");
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    const started = Date.now();
    const stop = hook("stop", dir, "{}");
    expect(stop.status).toBe(2);
    expect(Date.now() - started).toBeLessThan(10_000);
    const end = hook("session-end", dir, JSON.stringify({ session_id: "s", cwd: dir }));
    expect(end.status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, ".sprint", "ledger.jsonl"), "utf8")).story).toBeNull();
  });
});

describe("spl hook session-end", () => {
  it("writes nothing and exits 1 without a session id", () => {
    const dir = project();
    const r = hook("session-end", dir, JSON.stringify({ cwd: dir }));
    expect(r.status).toBe(1);
    expect(() => readFileSync(join(dir, ".sprint", "ledger.jsonl"))).toThrow();
  });

  it("records the session with a null story when a story file is broken", () => {
    const dir = project();
    writeFileSync(join(dir, ".sprint", "stories", "S-303.md"), "---\nid: S-303\nstatus: [\n---\n");
    const r = hook("session-end", dir, JSON.stringify({ session_id: "s", cwd: dir }));
    expect(r.status).toBe(0);
    const line = JSON.parse(readFileSync(join(dir, ".sprint", "ledger.jsonl"), "utf8"));
    expect(line.story).toBeNull();
    expect(line.session_id).toBe("s");
  });
});

describe("the Stop hook's deadline", () => {
  it("is at least a minute under the Stop hook's timeout in hooks.json", () => {
    const hooks = JSON.parse(readFileSync(resolve("plugin/hooks/hooks.json"), "utf8"));
    const timeouts = hooks.hooks.Stop.flatMap((e: { hooks: Array<{ timeout: number }> }) =>
      e.hooks.map((h) => h.timeout),
    );
    expect(timeouts.length).toBeGreaterThan(0);
    for (const t of timeouts) expect(STOP_DEADLINE_S).toBeLessThanOrEqual(t - 60);
  });

  it("is STOP_DEADLINE_S after the hook starts", () => {
    expect(stopDeadlineMs(1_000)).toBe(1_000 + STOP_DEADLINE_S * 1000);
    expect(stopDeadlineMs(0)).toBe(1_700_000);
  });

  it("checkDod with a deadline in the past fails without running a command", async () => {
    const dir = project();
    const code = await checkDod("S-301", {
      dir,
      timeout: "60",
      stopHook: true,
      deadlineMs: Date.now() - 1,
    });
    expect(code).toBe(2);
    expect(() => readFileSync(join(dir, "run.log"))).toThrow();
  });

  it("runStopChecks blocks without running a command once the deadline has passed", async () => {
    const dir = project();
    expect(await runStopChecks(dir, ["S-301", "S-302"], Date.now() - 1)).toBe(2);
    expect(() => readFileSync(join(dir, "run.log"))).toThrow();
  });

  it("runStopChecks passes the deadline on to each command", async () => {
    const dir = project();
    const file = join(dir, ".sprint", "workflow.yaml");
    const text = readFileSync(file, "utf8").replace(
      "node tools/step.mjs amber 0",
      'node -e "setTimeout(() => {}, 20000)"',
    );
    writeFileSync(file, text);
    const started = Date.now();
    expect(await runStopChecks(dir, ["S-301"], started + 1000)).toBe(2);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
