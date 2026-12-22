// Stricter acceptance test for S-086 AC3, written by a reviewer (docs/adr/0008): an input that holds
// a whole object and then something else is not a JSON object, so no event judges the object. The
// locked file has this case for pre-tool-use.
import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const FIXTURE = resolve("tests/fixtures/locked/S-014/project");

const temp = realpathSync(mkdtempSync(join(tmpdir(), "spl-s086-strict-")));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

// The fixture project, with no story in progress: every hook passes a whole object there.
const dir = join(temp, "project");
cpSync(FIXTURE, dir, { recursive: true });
const bin = join(temp, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "spl"), `#!/bin/sh\nexec '${process.execPath}' '${CLI}' "$@"\n`);
chmodSync(join(bin, "spl"), 0o755);

const env: NodeJS.ProcessEnv = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^(SPRINTLOOP_|SPL_|CLAUDE_|GIT_)/.test(name)) delete env[name];
}
env.PATH = [bin, dirname(process.execPath), process.env.PATH ?? ""].join(delimiter);
env.CLAUDE_PROJECT_DIR = dir;

/** Runs the hook with `parts` written to its input 0.3 s apart. */
async function run(event: string, launcher: boolean, parts: string[]) {
  const args = launcher ? [LAUNCHER, event] : [CLI, "hook", event];
  const child = spawn(launcher ? "/bin/sh" : process.execPath, args, { cwd: dir, env });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (part: string) => {
    stderr += part;
  });
  child.stdout.resume();
  child.stdin.on("error", () => {}); // the hook may end before it has read everything
  const closed = new Promise<number | null>((done) => child.on("close", done));
  for (const [i, part] of parts.entries()) {
    if (i > 0) await new Promise((done) => setTimeout(done, 300));
    child.stdin.write(part);
  }
  child.stdin.end();
  return { code: await closed, stderr };
}

const call = JSON.stringify({
  cwd: dir,
  session_id: "s086-strict",
  tool_name: "Write",
  tool_input: { file_path: join(dir, "src/app.txt"), content: "x" },
});
const LEDGER = join(dir, ".sprint", "ledger.jsonl");
const ledger = () => (existsSync(LEDGER) ? readFileSync(LEDGER, "utf8") : "");

describe("S-086 AC3: a whole object followed by something else", () => {
  for (const event of ["post-tool-use", "stop", "session-end"]) {
    it(`${event} does not judge the object, and says that the input is malformed`, async () => {
      const whole = await run(event, false, [call]);
      expect(whole.code, whole.stderr).toBe(0); // the object alone passes
      const before = ledger();
      const cases: [string, boolean][] = [
        [`\n${call}`, false],
        [`\n${call}`, true],
        ["x", false],
        ["\0", false],
      ];
      await Promise.all(
        cases.map(async ([rest, launcher]) => {
          const r = await run(event, launcher, [call, rest]);
          const label = `${JSON.stringify(rest.slice(0, 12))}, launcher: ${launcher}\n${r.stderr}`;
          expect(r.stderr, label).toMatch(/input.*malformed/i);
          if (event !== "session-end") expect(r.code, label).toBe(2);
        }),
      );
      expect(ledger()).toBe(before);
    }, 60_000);
  }
});
