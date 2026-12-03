// action/locked-tests.sh, run with stubs: what it trusts is settled before the head's code runs.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("action/locked-tests.sh");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A stub spl: `check tests --help` prints `help`; `check tests` logs "judged" and exits 0. */
const cli = (help: string) =>
  `const a = process.argv.slice(2);
if (a.includes("--help")) { process.stdout.write(${JSON.stringify(help)}); process.exit(0); }
console.log("judged by " + import.meta.filename);`;

/** Runs the script; the head's `npm run build` runs `onBuild` (head code). */
function run(options: { runnerFile: boolean; help?: string; onBuild?: string }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-lt-")));
  dirs.push(root);
  const trusted = join(root, "trusted");
  const head = join(root, "head");
  const bin = join(root, "bin");
  write(trusted, {
    "package.json": '{ "type": "module" }',
    "dist/cli.js": cli(options.help ?? "Usage: spl check tests [options]\n"),
    ...(options.runnerFile ? { "action/vitest-locked.config.mjs": "export default {};\n" } : {}),
  });
  write(head, {
    "package.json": '{ "type": "module" }',
    "dist/cli.js": cli(""),
    "node_modules/.bin/vitest": "#!/usr/bin/env bash\nexit 0\n",
  });
  chmodSync(join(head, "node_modules/.bin/vitest"), 0o755);
  write(bin, {
    npm: `#!/usr/bin/env bash\nif [ "$1" = run ]; then ${options.onBuild ?? "true"}; fi\n`,
  });
  chmodSync(join(bin, "npm"), 0o755);
  const r = spawnSync("bash", [SCRIPT], {
    cwd: head,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      SPL_SOURCE: trusted,
      SPL_DIR: ".",
      SPL_RUNNER_BASE: trusted,
      SPL_BASE_SHA: "b".repeat(40),
      SPL_REPORT: join(root, "report.json"),
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, trusted, head };
}

describe("locked-tests.sh", () => {
  it("judges with the trusted spl when nothing touches it", () => {
    const r = run({ runnerFile: true });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`judged by ${join(r.trusted, "dist/cli.js")}`);
    expect(r.out).not.toMatch(/::warning/);
  });

  it.each([
    ["blanks the trusted cli", `: > "$SPL_SOURCE/dist/cli.js"`],
    ["edits the runner file", `echo x >> "$SPL_SOURCE/action/vitest-locked.config.mjs"`],
    ["deletes the runner file", `rm "$SPL_SOURCE/action/vitest-locked.config.mjs"`],
    ["adds a file to dist", `echo x > "$SPL_SOURCE/dist/extra.js"`],
    ["adds an empty folder to dist", `mkdir "$SPL_SOURCE/dist/extra"`],
    ["adds a FIFO to dist", `mkfifo "$SPL_SOURCE/dist/pipe"`],
  ])("fails when the head's build %s", (_, onBuild) => {
    const r = run({ runnerFile: true, onBuild });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/changed while the head's code ran/);
    expect(r.out).not.toMatch(/judged by/);
  });

  it("fails closed when a base with the runner file has no working check tests", () => {
    const r = run({ runnerFile: true, help: "Usage: spl check [options] [command]\n" });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/::error/);
    expect(r.out).not.toMatch(/judged by/);
  });

  it("falls back, with a warning, only for a base without the runner file", () => {
    const r = run({ runnerFile: false });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/::warning.*check tests/);
    expect(r.out).toContain(`judged by ${join(r.head, "dist/cli.js")}`);
  });
});
