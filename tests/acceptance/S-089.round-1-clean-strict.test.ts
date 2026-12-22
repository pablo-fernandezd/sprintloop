// Stricter acceptance tests for S-089, written by the pull request's clean-context reviewer in
// review round 1 under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert
// only what AC3 already requires, for two runs that the locked file does not make: `spl validate` on
// a project with problems, and `spl sync pull` that has a story to move. With any one of the
// command's own modules missing, each prints one line on stderr, nothing on stdout, changes no file
// and exits with 1: a command loads its code before it prints or changes anything.
//
// The runs use the built CLI from a copy of `dist/`, and a stub of the GitHub API on 127.0.0.1.
import { spawn } from "node:child_process";
import {
  appendFileSync,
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
const TIMEOUT = 240_000;
const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s089-strict-")));
const COPY = join(base, "spl");
const CLI = join(COPY, "dist/cli.js");
const RECORDER = join(base, "recorder.mjs");

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function start(args: string[], env: NodeJS.ProcessEnv = {}): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, {
      cwd: base,
      env: { PATH: process.env.PATH, HOME: base, NO_COLOR: "1", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const)
      child[name].setEncoding("utf8").on("data", (part: string) => {
        out[name] += part;
      });
    child.on("error", fail);
    child.on("close", (status) => done({ status, ...out }));
  });
}

let lists = 0;
/** Runs `spl <args>` and also gives the files of the build that it loaded. */
async function loaded(args: string[], env?: NodeJS.ProcessEnv): Promise<Run & { files: string[] }> {
  const list = join(base, `loaded-${lists++}`);
  appendFileSync(list, "");
  const run = await start(["--import", RECORDER, CLI, ...args], { ...env, S089_LOADED: list });
  const files = readFileSync(list, "utf8")
    .split("\n")
    .filter((url) => url.startsWith("file:"))
    .map((url) => fileURLToPath(url))
    .filter((path) => path.startsWith(`${COPY}/dist/`));
  return { ...run, files: [...new Set(files)] };
}

/** A project whose story S-001 is verified; its workflow file is `workflow`. */
function project(name: string, workflow: string, extra: Record<string, string> = {}): string {
  const dir = join(base, name);
  const files = {
    ".sprint/workflow.yaml": workflow,
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Epic\n---\n",
    ".sprint/stories/S-001.md":
      '---\nid: S-001\ntitle: "One"\nepic: E1\nstatus: verified\nrisk: low\nsprint: 1\nscope:\n  include: ["src/**"]\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n',
    ...extra,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

const WORKFLOW = `${JSON.stringify({
  version: 1,
  states: ["verified", "merged"].map((id) => ({ id })),
  transitions: [{ from: "verified", to: "merged", gates: ["look"] }],
  gates: { look: { description: "a person looks" } },
  oracle: { protected_paths: ["tests/acceptance/**"] },
  limits: { max_pr_changed_lines: 600 },
})}\n`;

const TOKEN = "x".repeat(30);
const COMMIT = "a".repeat(40);
let server: Server;
let github: NodeJS.ProcessEnv = {};
let version: string[] = [];

beforeAll(async () => {
  const filter = (path: string) => !/\.(map|d\.ts)$/.test(path);
  cpSync(join(ROOT, "dist"), join(COPY, "dist"), { recursive: true, filter });
  cpSync(join(ROOT, "package.json"), join(COPY, "package.json"));
  symlinkSync(join(ROOT, "node_modules"), join(COPY, "node_modules"));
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
  // Issue 7 is S-001's, and a commit of the merged pull request 9 closed it.
  const issue = {
    id: 1,
    number: 7,
    title: "S-001: One",
    body: "<!-- spl:id S-001 -->",
    state: "closed",
    state_reason: "completed",
    closed_at: "2026-12-01T00:00:00Z",
    author_association: "OWNER",
    labels: [],
    milestone: null,
  };
  const answers: Record<string, unknown> = {
    "/repos/a/b/issues": [issue],
    "/repos/a/b/issues/7/events": [{ event: "closed", commit_id: COMMIT }],
    [`/repos/a/b/commits/${COMMIT}/pulls`]: [{ number: 9, merged_at: "2026-12-01T00:00:00Z" }],
  };
  server = createServer((request, response) => {
    const answer = answers[new URL(request.url ?? "/", "http://stub").pathname];
    response.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(answer ?? { message: "Not Found" }));
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  github = { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: `http://127.0.0.1:${port}` };
  version = (await loaded(["--version"])).files;
}, TIMEOUT);
afterAll(async () => {
  await new Promise((closed) => server.close(closed));
  rmSync(base, { recursive: true, force: true });
});

/** Runs the command once without each module that it loads and `spl --version` does not. */
async function withoutEach(command: string, files: string[], args: string[], story: string) {
  const own = files.filter((file) => !version.includes(file));
  expect(own).not.toEqual([]);
  const before = readFileSync(story, "utf8");
  for (const file of own) {
    renameSync(file, `${file}.away`);
    const r = await start([CLI, ...args], github);
    renameSync(`${file}.away`, file);
    const about = `${command}, without ${basename(file)}: ${JSON.stringify(r)}`;
    expect(r.status, about).toBe(1);
    expect(r.stdout, about).toBe("");
    expect(r.stderr, about).toMatch(/^[^\n]+\n$/);
    expect(readFileSync(story, "utf8"), about).toBe(before);
  }
}

describe("S-089 AC3: one line and exit status 1 when a module is missing", () => {
  it(
    "spl validate, on a project with problems",
    async () => {
      const broken = { ".sprint/stories/S-002.md": "---\nid: S-002\n---\n" };
      const dir = project("problems", WORKFLOW, broken);
      const args = ["validate", "--dir", dir];
      const whole = await loaded(args);
      expect(whole.status).toBe(1);
      expect(whole.stderr).toMatch(/S-002\.md: title: /);
      expect(whole.stderr).toMatch(/problems found\.\n$/);
      await withoutEach("validate", whole.files, args, join(dir, ".sprint/stories/S-001.md"));
    },
    TIMEOUT,
  );

  it(
    "spl sync pull, with a story to move",
    async () => {
      const line = (dir: string) => ["sync", "pull", "--dir", dir, "--repo", "a/b"];
      const confirm = ["--confirm", "look"];
      const moved = project("moved", WORKFLOW);
      const whole = await loaded([...line(moved), ...confirm], github);
      expect(whole.status, whole.stderr).toBe(0);
      expect(whole.stdout).toMatch(/S-001: verified -> merged\n$/);
      expect(readFileSync(join(moved, ".sprint/stories/S-001.md"), "utf8")).toMatch(
        /^status: merged$/m,
      );
      const dir = project("to-move", WORKFLOW);
      const story = join(dir, ".sprint/stories/S-001.md");
      await withoutEach("sync pull", whole.files, [...line(dir), ...confirm], story);
    },
    TIMEOUT,
  );
});
