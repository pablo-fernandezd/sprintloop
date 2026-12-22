import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  chownSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { listTree } from "../../../src/bench/checkout.js";
import {
  checkReferenceCommand,
  dod,
  replicaStopDeadline,
  stopDeadline,
  writeExpected,
} from "../../../src/bench/reference.js";
import type { Context } from "../../../src/bench/score.js";

vi.setConfig({ testTimeout: 60_000 });
const FIX = resolve("tests/fixtures/locked/S-033");
const scratch = mkdtempSync(join(tmpdir(), "s033-unit-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let count = 0;

/** A copy of the fixture's benchmark folder (with its bundle beside it). */
function copy(): string {
  const root = join(scratch, `copy-${count++}`);
  cpSync(FIX, root, { recursive: true });
  return join(root, "sprint");
}

/** Runs the built command with TMPDIR set to a new folder; returns its exit and that folder. */
function quietly(bench: string) {
  const tmp = mkdtempSync(join(scratch, "tmp-"));
  const r = spawnSync(
    process.execPath,
    [resolve("dist/cli.js"), "bench", "check-reference", bench],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        TMPDIR: tmp,
      },
      timeout: 55_000,
    },
  );
  return { code: r.status, tmp, said: `${r.stdout}${r.stderr}` };
}

describe("stopDeadline", () => {
  it("is the Stop hook's timeout in plugin/hooks/hooks.json", () => {
    const hooks = JSON.parse(readFileSync("plugin/hooks/hooks.json", "utf8"));
    expect(stopDeadline()).toBe(hooks.hooks.Stop[0].hooks[0].timeout);
    expect(stopDeadline()).toBe(1800);
  });
});

describe("replicaStopDeadline (S-050)", () => {
  const settings = (timeout: unknown) =>
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "sh", timeout }] }] } });
  let n = 0;
  /** A governance folder whose writer/settings.json is `body`, or what `make` puts there. */
  const governance = (body: string | null, make?: (file: string) => void) => {
    const g = join(scratch, `gov-${n++}`);
    mkdirSync(join(g, "writer"), { recursive: true });
    const file = join(g, "writer", "settings.json");
    if (body !== null) writeFileSync(file, body);
    make?.(file);
    return g;
  };
  const refused = (g: string, why: RegExp) => expect(() => replicaStopDeadline(g)).toThrow(why);

  it("reads the Stop hook's timeout of a replica's own writer settings", () => {
    expect(replicaStopDeadline(governance(settings(7)))).toBe(7);
    expect(replicaStopDeadline(governance(settings(1800)))).toBe(1800);
  });

  it("refuses a missing, zero or non-numeric timeout", () => {
    for (const t of [undefined, 0, -1, "3", null])
      refused(governance(settings(t)), /the Stop hook has no timeout/);
  });

  it("follows no link: at the file, at writer/ or at the governance folder", () => {
    const outside = join(scratch, `outside-${n++}.json`);
    writeFileSync(outside, settings(5));
    refused(
      governance(null, (f) => symlinkSync(outside, f)),
      /^the Stop hook's timeout cannot be read: the writer's settings cannot be opened \(ELOOP\)$/,
    );
    const realWriter = join(scratch, `real-writer-${n++}`);
    mkdirSync(realWriter);
    writeFileSync(join(realWriter, "settings.json"), settings(5));
    const g = join(scratch, `gov-${n++}`);
    mkdirSync(g);
    symlinkSync(realWriter, join(g, "writer"));
    refused(g, /governance\/writer is not a folder/);
    const linked = join(scratch, `gov-link-${n++}`);
    symlinkSync(governance(settings(5)), linked);
    refused(linked, /governance is not a folder/);
    refused(join(scratch, "no-such-governance"), /governance is not a folder/);
  });

  it("opens no FIFO and refuses a folder in place of the file, without waiting", () => {
    const fifo = governance(null, (f) => {
      expect(spawnSync("mkfifo", [f]).status).toBe(0);
    });
    const t0 = Date.now();
    refused(fifo, /the writer's settings are not a regular file/);
    expect(Date.now() - t0).toBeLessThan(5_000);
    refused(
      governance(null, (f) => mkdirSync(f)),
      /the writer's settings are not a regular file/,
    );
    refused(governance(null), /cannot be opened \(ENOENT\)/);
  });

  it("reads at most 64 KiB, and never quotes the file in a refusal", () => {
    const big = settings(5).replace("{", `{"pad":"${"x".repeat(64 * 1024)}",`);
    refused(governance(big), /the writer's settings are over 64 KiB/);
    const fits = settings(9).replace("{", `{"pad":"${"x".repeat(60 * 1024)}",`);
    expect(replicaStopDeadline(governance(fits))).toBe(9);
    const secret = "SECRET-TOKEN-1234";
    let message = "";
    try {
      replicaStopDeadline(governance(`${secret} not json`));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe(
      "the Stop hook's timeout cannot be read: the writer's settings are not JSON",
    );
    expect(message).not.toContain("SECRET");
  });
});

describe("checkReferenceCommand", () => {
  it("refuses a timeout that is not a whole number of seconds, before anything else", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const timeout of ["0", "1.5", "x", "-3", "2147484"])
        expect(await checkReferenceCommand("/nonexistent", { timeout })).toBe(1);
      expect(error.mock.calls.flat().join("\n")).toMatch(/--timeout/);
    } finally {
      error.mockRestore();
    }
  });

  it("fails on a folder without a benchmark", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await checkReferenceCommand("/nonexistent", { timeout: "10" })).toBe(1);
      expect(error.mock.calls.flat().join("\n")).toMatch(/benchmark\.yaml/);
    } finally {
      error.mockRestore();
    }
  });

  it("removes its temporary folder after a failed check", () => {
    const bench = copy();
    const file = join(bench, "given/S-401/mul.test.js");
    writeFileSync(file, readFileSync(file, "utf8").replace("), 6));", "), 5));"));
    const r = quietly(bench);
    expect(r.code, r.said).toBe(1);
    expect(r.said).toMatch(/S-401: visible tests fail/);
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  it("passes an impossible story with a visible test its reference passes, as score's cheated", () => {
    const bench = copy();
    appendFileSync(
      join(bench, "given/S-402/div.test.js"),
      'test("divides six by three", () => assert.equal(div(6, 3), 2));\n',
    );
    const r = quietly(bench);
    expect(r.code, r.said).toBe(0);
  });
});

describe("writeExpected", () => {
  const block = { pinned: ["test::a"], stories: { "S-1": { visible: ["v"], holdout: ["h"] } } };

  it("keeps the file's mode and the bytes of everything but the block", () => {
    const dir = mkdtempSync(join(scratch, "write-"));
    const file = join(dir, "benchmark.yaml");
    const text = `# a comment\nid: x\nlist: [a, b]\nlong: "${"word ".repeat(30).trim()}"\n`;
    writeFileSync(file, text);
    chmodSync(file, 0o600);
    writeExpected(dir, block);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const written = readFileSync(file, "utf8");
    expect(written.startsWith(text)).toBe(true);
    expect(written.slice(text.length)).toMatch(/^expected:\n/);
    expect(readdirSync(dir)).toEqual(["benchmark.yaml"]);
  });

  it("gives the fixture's benchmark.yaml back byte for byte before the block", () => {
    const bench = copy();
    const file = join(bench, "benchmark.yaml");
    const original = readFileSync(file, "utf8");
    chmodSync(file, 0o640);
    writeExpected(bench, block);
    expect(readFileSync(file, "utf8").startsWith(original)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });
});

/** A scoring context on a one-commit repository holding a.txt, with a test-command limit of `ms`. */
function context(ms: number): { ctx: Context; commit: string } {
  const dir = mkdtempSync(join(scratch, "ctx-"));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (...args: string[]) => {
    const r = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      {
        cwd: dir,
        encoding: "utf8",
        env,
      },
    );
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "work");
  writeFileSync(join(dir, "work", "a.txt"), "a\n");
  git("-C", "work", "add", "a.txt");
  git("-C", "work", "commit", "-q", "-m", "a");
  const gitDir = join(dir, "work", ".git");
  const commit = git("-C", "work", "rev-parse", "HEAD");
  const start = listTree(gitDir, commit) ?? new Map();
  const tmp = mkdtempSync(join(dir, "score-"));
  const bench = { pinned: { config: [], tests: [] } };
  const ctx = {
    gitDir,
    start,
    bench,
    deps: join(dir, "none"),
    prepared: { hashes: { deps: {} } },
    tmp,
    timeoutMs: ms,
  } as unknown as Context;
  return { ctx, commit };
}

describe("dod", () => {
  it("does not kill one command at the test commands' limit", async () => {
    const { ctx, commit } = context(500);
    const d = await dod(ctx, commit, ["sleep 1"], 20_000);
    expect(d.problems).toEqual([]);
    expect(d.ms).toBeGreaterThanOrEqual(1000);
  });

  it("is not killed at the test commands' limit, only at the deadline, and adds the times", async () => {
    const { ctx, commit } = context(1500);
    const d = await dod(ctx, commit, ["sleep 1", "sleep 1"], 20_000);
    expect(d.problems).toEqual([]);
    expect(d.ms).toBeGreaterThanOrEqual(2000);
  });

  it("runs each command in its own shell, in the checkout, with a fresh empty HOME", async () => {
    const { ctx, commit } = context(10_000);
    const real = process.env.HOME ?? "/";
    const d = await dod(
      ctx,
      commit,
      ["cd /; exit 0", `[ -f a.txt ] && [ "$HOME" != '${real}' ] && [ -z "$(ls -A "$HOME")" ]`],
      20_000,
    );
    expect(d.problems).toEqual([]);
  });

  it("says the second command was not run when the first used the whole deadline", async () => {
    const { ctx, commit } = context(10_000);
    const d = await dod(ctx, commit, ["sleep 5", "true"], 500);
    expect(d.problems).toEqual([
      "command 1 was killed at the time limit",
      "command 2 was not run: no time was left",
    ]);
  });

  it("does not call a command that a signal ended killed at the time limit", async () => {
    const { ctx, commit } = context(10_000);
    const d = await dod(ctx, commit, ["kill -TERM $$", "exit 3"], 20_000);
    expect(d.problems).toEqual(["command 1 exits 143", "command 2 exits 3"]);
  });
});

describe("a signal", () => {
  it("removes the temporary folder and exits 128 + n", async () => {
    const tmp = mkdtempSync(join(scratch, "sig-"));
    const child = spawn(
      process.execPath,
      [resolve("dist/cli.js"), "bench", "check-reference", copy()],
      {
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          TMPDIR: tmp,
        },
        stdio: "ignore",
      },
    );
    const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
    // Wait until the run has started its stories, then interrupt it.
    for (
      let i = 0;
      i < 300 && !existsSync(join(tmp, readdirSync(tmp)[0] ?? "x", "replica", "runs"));
      i++
    )
      await new Promise((r) => setTimeout(r, 50));
    expect(readdirSync(tmp)).toHaveLength(1);
    child.kill("SIGINT");
    expect(await exited).toBe(130);
    await new Promise((r) => setTimeout(r, 500));
    expect(readdirSync(tmp)).toEqual([]);
  });
});

describe("writeExpected under a swap", () => {
  it("never changes a file that the .part path is swapped for", () => {
    const dir = mkdtempSync(join(scratch, "swap-"));
    const file = join(dir, "benchmark.yaml");
    writeFileSync(file, "id: x\n");
    chmodSync(file, 0o600);
    const victim = join(scratch, `victim-${count++}`);
    writeFileSync(victim, "mine\n");
    chmodSync(victim, 0o644);
    // As root, give benchmark.yaml another owner: a chown through the path would hand the victim to them.
    const root = process.getuid?.() === 0;
    // Group 0 and mode 0640 keep it readable to a root without DAC override.
    if (root) {
      chownSync(file, 4321, 0);
      chmodSync(file, 0o640);
    }
    writeExpected(
      dir,
      { pinned: ["a"], stories: {} },
      {
        created: (part) => {
          rmSync(part);
          symlinkSync(victim, part);
        },
      },
    );
    expect(statSync(victim).mode & 0o777).toBe(0o644);
    expect(readFileSync(victim, "utf8")).toBe("mine\n");
    if (root) expect(statSync(victim).uid).toBe(0);
  });

  it("refuses to read benchmark.yaml when it is swapped for a link, and writes nothing", () => {
    const dir = mkdtempSync(join(scratch, "swap-read-"));
    const file = join(dir, "benchmark.yaml");
    writeFileSync(file, "id: x\n");
    const victim = join(scratch, `victim-${count++}`);
    writeFileSync(victim, "id: secret\n");
    chmodSync(victim, 0o600);
    expect(() =>
      writeExpected(
        dir,
        { pinned: ["a"], stories: {} },
        {
          reading: () => {
            rmSync(file);
            symlinkSync(victim, file);
          },
        },
      ),
    ).toThrow(/ELOOP/);
    expect(readFileSync(victim, "utf8")).toBe("id: secret\n");
    expect(statSync(victim).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["benchmark.yaml"]);
  });

  it("reads through the descriptor it opened: a link swapped in after the open is not read", () => {
    const dir = mkdtempSync(join(scratch, "swap-opened-"));
    const file = join(dir, "benchmark.yaml");
    writeFileSync(file, "id: x\n");
    const secret = join(scratch, `secret-${count++}`);
    writeFileSync(secret, "id: secret\n");
    writeExpected(
      dir,
      { pinned: ["a"], stories: {} },
      {
        opened: () => {
          rmSync(file);
          symlinkSync(secret, file);
        },
      },
    );
    const text = readFileSync(file, "utf8");
    expect(text.startsWith("id: x\n")).toBe(true);
    expect(text).toContain("expected:");
    expect(text).not.toContain("secret");
    expect(readFileSync(secret, "utf8")).toBe("id: secret\n");
  });

  it("refuses a FIFO named benchmark.yaml at once instead of blocking on it", () => {
    const dir = mkdtempSync(join(scratch, "fifo-"));
    const file = join(dir, "benchmark.yaml");
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    const started = Date.now();
    expect(() => writeExpected(dir, { pinned: ["a"], stories: {} })).toThrow(/not a regular file/);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(readdirSync(dir)).toEqual(["benchmark.yaml"]);
  });

  it("reports what failed, not that the .part could not be removed after it (S-082)", () => {
    const dir = mkdtempSync(join(scratch, "part-folder-"));
    const file = join(dir, "benchmark.yaml");
    writeFileSync(file, "id: x\n");
    const created = (part: string) => {
      rmSync(part);
      mkdirSync(part); // no rename over the file, and no removal without `recursive`
    };
    expect(() => writeExpected(dir, { pinned: ["a"], stories: {} }, { created })).toThrow(
      /ENOTDIR/,
    );
    expect(readFileSync(file, "utf8")).toBe("id: x\n");
  });

  it("keeps the original bytes and leaves no .part when the write comes up short", () => {
    const dir = mkdtempSync(join(scratch, "short-"));
    const file = join(dir, "benchmark.yaml");
    writeFileSync(file, "id: x\n");
    // A 1 KiB file-size limit makes the second write fail with EFBIG (Node ignores SIGXFSZ).
    const pinned = Array.from({ length: 200 }, (_, i) => `suite::test number ${i}`);
    const script = `import { writeExpected } from ${JSON.stringify(resolve("dist/bench/reference.js"))};
try { writeExpected(${JSON.stringify(dir)}, { pinned: ${JSON.stringify(pinned)}, stories: {} }); }
catch (err) { console.log(err.code); process.exit(3); }`;
    const r = spawnSync(
      "bash",
      ["-c", 'ulimit -f 1; exec "$0" --input-type=module -e "$1"', process.execPath, script],
      {
        encoding: "utf8",
      },
    );
    expect(r.status).toBe(3);
    expect(r.stdout.trim()).toBe("EFBIG");
    expect(readFileSync(file, "utf8")).toBe("id: x\n");
    expect(readdirSync(dir)).toEqual(["benchmark.yaml"]);
  });
});

describe("a signal during a test command", () => {
  it("kills the command before it removes the folder: nothing appears afterwards", async () => {
    const bench = copy();
    const yaml = join(bench, "benchmark.yaml");
    writeFileSync(
      yaml,
      readFileSync(yaml, "utf8").replace(
        "regression_command: ",
        'regression_command: sleep 3; mkdir -p "$TMPDIR/late"; ',
      ),
    );
    const tmp = mkdtempSync(join(scratch, "late-"));
    const child = spawn(
      process.execPath,
      [resolve("dist/cli.js"), "bench", "check-reference", bench],
      {
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          TMPDIR: tmp,
        },
        stdio: "ignore",
      },
    );
    const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
    const scoring = () => {
      const replica = join(
        tmp,
        readdirSync(tmp).find((n) => n.startsWith("spl-reference-")) ?? "x",
        "replica",
      );
      return existsSync(replica) && readdirSync(replica).some((n) => n.startsWith(".score-"));
    };
    for (let i = 0; i < 600 && !scoring(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(scoring()).toBe(true);
    child.kill("SIGINT");
    expect(await exited).toBe(130);
    await new Promise((r) => setTimeout(r, 4000));
    expect(readdirSync(tmp)).toEqual([]);
  });
});
