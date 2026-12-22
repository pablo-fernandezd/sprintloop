// Reviewer-written acceptance tests for S-089 AC3 (ADR 0008), round 1, security review.
//
// The two sync commands, on a run that reaches a stub of GitHub on the loopback interface and that
// moves a story or creates its issue: with any of the modules of that run missing, the command says
// so in one line and exits with 1.
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = realpathSync(resolve("."));
const TOKEN = "x".repeat(20);
const TIMEOUT = 120_000;
const WORKERS = 4;

const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s089-strict-")));
let made = 0;
function temp(): string {
  const dir = join(base, `t${made++}`);
  mkdirSync(dir);
  return dir;
}

/** GitHub with one closed issue, which the merged pull request #2 closed. It accepts each write. */
let server: Server;
beforeAll(async () => {
  let number = 100;
  const issue = { id: 1, number: 1, title: "S-001: One", labels: [], state: "closed" };
  server = createServer((req, res) => {
    const path = (req.url ?? "").replace(/\?.*/, "");
    req.resume();
    req.on("end", () => {
      let answer: unknown = [];
      if (req.method !== "GET") {
        number += 1;
        answer = { id: number, number, title: "Created", name: "created", labels: [] };
      } else if (path.endsWith("/issues"))
        answer = [{ ...issue, body: "<!-- spl:id S-001 -->", closed_at: "2026-12-01T00:00:00Z" }];
      else if (path.endsWith("/events")) answer = [{ event: "closed", commit_id: "a".repeat(40) }];
      else if (path.endsWith("/pulls")) answer = [{ number: 2, merged_at: "2026-12-01T00:00:00Z" }];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(async () => {
  await new Promise((done) => server.close(done));
  rmSync(base, { recursive: true, force: true });
}, TIMEOUT);

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}
/** Runs `node <args>` against the stub. */
function start(args: string[], env = {}): Promise<Run> {
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, {
      cwd: base,
      env: { PATH: process.env.PATH, HOME: base, GITHUB_TOKEN: TOKEN, GITHUB_API_URL: url, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = { stdout: "", stderr: "" };
    for (const stream of ["stdout", "stderr"] as const)
      child[stream].setEncoding("utf8").on("data", (part: string) => {
        out[stream] += part;
      });
    child.on("error", fail);
    child.on("close", (status) => done({ status, ...out }));
  });
}

const RECORDER = join(temp(), "recorder.mjs");
writeFileSync(
  RECORDER,
  `import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, next) {
    appendFileSync(process.env.S089_LOADED, url + "\\n");
    return next(url, context);
  },
});
`,
);
/** Runs `spl <args>` of the build in `copy`, and gives the files of its `dist/` that it loaded. */
async function record(copy: string, args: string[]) {
  const list = join(temp(), "loaded");
  writeFileSync(list, "");
  const cli = join(copy, "dist/cli.js");
  const run = await start(["--import", RECORDER, cli, ...args], { S089_LOADED: list });
  const urls = readFileSync(list, "utf8").split("\n");
  const paths = urls.filter((url) => url.startsWith("file:")).map((url) => fileURLToPath(url));
  const files = paths.filter((path) => path.startsWith(`${copy}/dist/`));
  return { ...run, files: [...new Set(files.map((path) => path.slice(copy.length + 1)))] };
}

function project(issue: string): string {
  const dir = temp();
  const files = {
    "workflow.yaml": JSON.stringify({
      version: 1,
      states: ["verified", "merged"].map((id) => ({ id })),
      transitions: [{ from: "verified", to: "merged", gates: ["look"] }],
      gates: { look: { description: "a person looks" } },
    }),
    "epics/E1.md": "---\nid: E1\ntitle: Epic\n---\n",
    "stories/S-001.md": `---\nid: S-001\ntitle: One\nepic: E1\nstatus: verified\nrisk: low\nsprint: 1\nscope:\n  include: ["src/**"]\n${issue}---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n`,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, ".sprint", name)), { recursive: true });
    writeFileSync(join(dir, ".sprint", name), text);
  }
  return dir;
}

describe("S-089 AC3: a sync that writes, with one of its own modules missing", () => {
  const copies: string[] = [];
  let shared: string[] = [];
  beforeAll(async () => {
    const filter = (path: string) => !/\.(map|d\.ts)$/.test(path);
    for (let i = 0; i < WORKERS; i++) {
      const copy = join(temp(), "spl");
      cpSync(join(ROOT, "dist"), join(copy, "dist"), { recursive: true, filter });
      cpSync(join(ROOT, "package.json"), join(copy, "package.json"));
      symlinkSync(join(ROOT, "node_modules"), join(copy, "node_modules"));
      copies.push(copy);
    }
    shared = (await record(copies[0] as string, ["--version"])).files;
  }, TIMEOUT);

  for (const { name, args, issue, says } of [
    {
      name: "sync pull",
      args: ["sync", "pull", "--confirm", "look"],
      issue: "issue: 1\n",
      says: /S-001: verified -> merged\n$/,
    },
    { name: "sync push", args: ["sync", "push"], issue: "", says: /issue: \d+ written to / },
  ])
    it(
      `spl ${name} prints one line on stderr and exits with 1`,
      async () => {
        const on = (dir: string) => [...args, "--repo", "a/b", "--dir", dir];
        const good = await record(copies[0] as string, on(project(issue)));
        expect(good.status, good.stderr).toBe(0);
        expect(good.stdout).toMatch(says);

        const todo = good.files.filter((file) => !shared.includes(file));
        expect(todo.length).toBeGreaterThan(0);
        const work = async (copy: string) => {
          for (let file = todo.shift(); file !== undefined; file = todo.shift()) {
            renameSync(join(copy, file), join(copy, `${file}.away`));
            const r = await start([join(copy, "dist/cli.js"), ...on(project(issue))]);
            renameSync(join(copy, `${file}.away`), join(copy, file));
            const about = `without ${file}: ${JSON.stringify(r)}`;
            expect(r.status, about).toBe(1);
            expect(r.stderr, about).toMatch(/^[^\n]+\n$/);
            expect(r.stderr.startsWith(`✗ spl ${name}: `), about).toBe(true);
            expect(r.stderr, about).toContain(basename(file));
          }
        };
        // Each copy ends whole, also when a check fails, for the next test.
        const ends = await Promise.allSettled(copies.map(work));
        for (const end of ends) if (end.status === "rejected") throw end.reason;
      },
      TIMEOUT,
    );
});
