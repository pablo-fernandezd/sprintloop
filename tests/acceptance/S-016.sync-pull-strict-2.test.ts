// Stricter acceptance tests for S-016 (second strengthening), written by the pull request's
// clean-context reviewer in review round 2 under ADR 0008
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC1, AC3 and AC7
// already require, for inputs that the locked and earlier strict stubs never send: a merged
// pull request that says `Closes #N` but did not close the issue, and the repository and pull
// request answers that tell where a pull request merged.
//   - AC1: a story moves when its issue was closed by a pull request merged into the default
//     branch, whatever that branch is called, also when another pull request that names the
//     issue merged into another branch in the same minute (a backport).
//   - AC3: the issue was closed by hand, so the story does not move: shortly after a pull
//     request merged into another branch (GitHub ignores keywords there), shortly after a pull
//     request with the keyword in its title only (GitHub reads the description), or minutes
//     after the merge once the issue was reopened.
//   - AC7: when an answer about the repository or a pull request fails or has the wrong shape,
//     and the run asked for it, the run stops with a non-zero exit, changes no file and does not
//     print the token.
//
// Same set-up as S-016.sync-pull-strict: the locked board fixture, the CLI in dist/ and a local
// HTTP stub of the GitHub REST API with GitHub's shapes. No test reaches GitHub.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-016/board";
const TOKEN = "ghs_pullStrict2Token0123456789abcdefXY";
const OWNER = "acme";
const REPO = "lighthouse";
const CONFIRM_ALL = ["ci_gates", "clean_context_review", "human_approval"].flatMap((g) => [
  "--confirm",
  g,
]);

const MERGE = "2026-11-30T10:00:00Z";
const at = (seconds: number) => new Date(Date.parse(MERGE) + seconds * 1000).toISOString();

interface Issue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason: "completed" | "not_planned" | "reopened" | null;
  closed_at: string | null;
  author_association: string;
  pull_request?: { merged_at: string | null; base: string };
}
interface Event {
  event: string;
  created_at: string;
  commit_id: string | null;
}
interface Failure {
  path: RegExp;
  status: number;
  raw: string;
}

/** An in-memory GitHub that records issues, pull requests and events as GitHub does. */
class StubGitHub {
  issues: Issue[] = [];
  events = new Map<number, Event[]>();
  requests: { method: string; path: string }[] = [];
  failures: Failure[] = [];
  defaultBranch = "main";
  private server: Server | undefined;
  url = "";

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      req.resume();
      req.on("end", () => this.handle(req, res));
    });
    const server = this.server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  private page<T>(items: T[], query: URLSearchParams): T[] {
    const per = Math.min(Number(query.get("per_page") ?? "30"), 100);
    const page = Number(query.get("page") ?? "1");
    return items.slice((page - 1) * per, page * per);
  }

  private item(i: Issue) {
    const html = `https://github.example/${OWNER}/${REPO}`;
    return {
      id: 700_000 + i.number,
      number: i.number,
      title: i.title,
      body: i.body,
      user: { login: "keeper" },
      state: i.state,
      state_reason: i.state_reason,
      closed_at: i.closed_at,
      created_at: "2026-11-20T08:00:00Z",
      labels: [],
      milestone: null,
      author_association: i.author_association,
      ...(i.pull_request
        ? {
            pull_request: {
              url: `${this.url}/repos/${OWNER}/${REPO}/pulls/${i.number}`,
              html_url: `${html}/pull/${i.number}`,
              merged_at: i.pull_request.merged_at,
            },
          }
        : {}),
    };
  }

  private eventsOf(n: number) {
    return (this.events.get(n) ?? []).map((e, k) => ({
      id: n * 1000 + k,
      actor: { login: "keeper" },
      commit_url: null,
      ...e,
    }));
  }

  private handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://stub");
    const method = req.method ?? "GET";
    this.requests.push({ method, path: url.pathname });
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const failure = this.failures.find((f) => f.path.test(url.pathname));
    if (failure) {
      res.writeHead(failure.status, { "content-type": "application/json" });
      res.end(failure.raw);
      return;
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return send(401, { message: "Bad credentials" });
    }
    if (method !== "GET") return send(405, { message: "the pull must not write" });
    const prefix = `/repos/${OWNER}/${REPO}`;
    if (url.pathname === prefix) {
      return send(200, { full_name: `${OWNER}/${REPO}`, default_branch: this.defaultBranch });
    }
    if (!url.pathname.startsWith(`${prefix}/`)) return send(404, { message: "Not Found" });
    const rest = url.pathname.slice(prefix.length);
    if (rest === "/issues") {
      const state = url.searchParams.get("state") ?? "open";
      const all = this.issues
        .filter((i) => state === "all" || i.state === state)
        .sort((a, b) => b.number - a.number)
        .map((i) => this.item(i));
      return send(200, this.page(all, url.searchParams));
    }
    let m = /^\/issues\/(\d+)\/(events|timeline)$/.exec(rest);
    if (m) {
      const n = Number(m[1]);
      if (!this.issues.some((i) => i.number === n)) return send(404, { message: "Not Found" });
      const list: unknown[] = this.eventsOf(n);
      if (m[2] === "timeline") {
        for (const p of this.issues.filter((i) => i.pull_request && i.body?.includes(`#${n}`))) {
          list.unshift({
            event: "cross-referenced",
            created_at: "2026-11-29T08:00:00Z",
            source: { type: "issue", issue: this.item(p) },
          });
        }
      }
      return send(200, this.page(list, url.searchParams));
    }
    m = /^\/pulls\/(\d+)$/.exec(rest);
    if (m) {
      const p = this.issues.find((i) => i.number === Number(m?.[1]) && i.pull_request);
      if (!p?.pull_request) return send(404, { message: "Not Found" });
      return send(200, {
        number: p.number,
        title: p.title,
        body: p.body,
        state: p.state,
        merged: p.pull_request.merged_at !== null,
        merged_at: p.pull_request.merged_at,
        closed_at: p.closed_at,
        merge_commit_sha: "f".repeat(40),
        base: { ref: p.pull_request.base },
        head: { ref: `topic-${p.number}` },
      });
    }
    if (/^\/commits\/[0-9a-f]{40}\/pulls$/.test(rest)) return send(200, []);
    return send(404, { message: "Not Found" });
  }
}

const marker = (id: string) => `<!-- spl:id ${id} -->\nMirrored from .sprint/.`;
/** Stories of the board that name an issue with `issue:`; each needs its issue in the list. */
const NUMBERED: [number, string][] = [
  [11, "S-201"],
  [31, "S-203"],
  [51, "S-205"],
  [71, "S-207"],
  [91, "S-209"],
  [102, "S-210"],
];

function openIssue(n: number, id: string): Issue {
  return {
    number: n,
    title: `${id}: story`,
    body: marker(id),
    state: "open",
    state_reason: null,
    closed_at: null,
    author_association: "OWNER",
  };
}

/** Closes issue `n` of the stub at `closedAt`, with a `closed` event that names no commit. */
function close(n: number, closedAt: string, reason: "completed" | "not_planned" = "completed") {
  const issue = stub.issues.find((i) => i.number === n) as Issue;
  Object.assign(issue, { state: "closed", state_reason: reason, closed_at: closedAt });
  stub.events.set(n, [{ event: "closed", created_at: closedAt, commit_id: null }]);
}

/** Adds a pull request to the issue list, merged at `merged` (null: closed without merging). */
function pullRequest(n: number, body: string, merged: string | null, closed = merged) {
  stub.issues.push({
    number: n,
    title: `Pull request ${n}`,
    body,
    state: "closed",
    state_reason: null,
    closed_at: closed,
    author_association: "OWNER",
    pull_request: { merged_at: merged, base: "main" },
  });
}

let dir = "";
let stub: StubGitHub;
let before: Map<string, string>;

function spl(args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_API_URL", "GITHUB_REPOSITORY"]) {
    delete env[key];
  }
  Object.assign(env, {
    GITHUB_API_URL: stub.url,
    GITHUB_TOKEN: TOKEN,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  });
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      ["dist/cli.js", "sync", "pull", "--repo", `${OWNER}/${REPO}`, ...args, "--dir", dir],
      { env },
    );
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      out += chunk;
    });
    child.on("close", (code) => resolve({ code, out }));
  });
}

const story = (id: string) => readFileSync(join(dir, ".sprint/stories", `${id}.md`), "utf8");
const original = (id: string) => readFileSync(join(FIXTURE, ".sprint/stories", `${id}.md`), "utf8");
const withStatus = (id: string, from: string, to: string) => {
  const text = original(id);
  const updated = text.replace(new RegExp(`^status: ${from}`, "m"), `status: ${to}`);
  expect(updated).not.toBe(text);
  return updated;
};
function snapshot(): Map<string, string> {
  const files = new Map<string, string>();
  for (const kind of ["epics", "stories"]) {
    for (const name of readdirSync(join(dir, ".sprint", kind))) {
      files.set(`${kind}/${name}`, readFileSync(join(dir, ".sprint", kind, name), "utf8"));
    }
  }
  return files;
}
const lineWith = (out: string, ...parts: string[]) =>
  out.split("\n").some((l) => parts.every((p) => l.includes(p)));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "spl-s016-strict2-"));
  cpSync(FIXTURE, dir, { recursive: true });
  stub = new StubGitHub();
  for (const [n, id] of NUMBERED) stub.issues.push(openIssue(n, id));
  await stub.start();
  before = snapshot();
});

afterEach(async () => {
  expect(stub.requests.filter((r) => r.method !== "GET")).toEqual([]);
  await stub.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** Sets the base branch of pull request `n` in the stub. */
function baseOf(n: number, branch: string) {
  const pr = stub.issues.find((i) => i.number === n);
  if (!pr?.pull_request) throw new Error(`no pull request #${n}`);
  pr.pull_request.base = branch;
}

describe("S-016 AC1 (strict-2): a PR merged into the default branch closed the issue", () => {
  it("moves S-201 on a repository whose default branch is trunk", async () => {
    stub.defaultBranch = "trunk";
    pullRequest(12, "Reads the tide table.\n\nCloses #11", MERGE);
    baseOf(12, "trunk");
    close(11, at(2));
    const r = await spl(["S-201", ...CONFIRM_ALL]);
    expect(r.code, r.out).toBe(0);
    expect(story("S-201")).toBe(withStatus("S-201", "in_review", "merged"));
    expect(lineWith(r.out, "S-201", "in_review -> merged"), r.out).toBe(true);
  });

  it("moves S-201 when a backport PR that names #11 merged into another branch too", async () => {
    pullRequest(12, "Closes #11", MERGE);
    pullRequest(13, "Backport of #12.\n\nCloses #11", at(1));
    baseOf(13, "release-1");
    close(11, at(2));
    const r = await spl(["S-201", ...CONFIRM_ALL]);
    expect(r.code, r.out).toBe(0);
    expect(story("S-201")).toBe(withStatus("S-201", "in_review", "merged"));
  });
});

describe("S-016 AC3 (strict-2): an issue closed by hand near a keyword PR is not merged", () => {
  const notMerged = async () => {
    const r = await spl(["S-205", ...CONFIRM_ALL]);
    expect(snapshot()).toEqual(before);
    expect(r.code, r.out).toBe(0);
    expect(lineWith(r.out, "S-205", "#51"), r.out).toBe(true);
    expect(lineWith(r.out, "S-205", "-> merged"), r.out).toBe(false);
  };

  it("ignores a PR that says Closes #51 but merged into another branch", async () => {
    pullRequest(52, "Closes #51", MERGE);
    baseOf(52, "develop");
    close(51, at(10));
    await notMerged();
  });

  it("ignores a PR whose title alone has the keyword", async () => {
    pullRequest(52, "Tide table work.", MERGE);
    const pr = stub.issues.find((i) => i.number === 52) as Issue;
    pr.title = "Fixes #51: tide table";
    close(51, at(10));
    await notMerged();
  });

  it("ignores a close by hand ten minutes after the merge, once the issue was reopened", async () => {
    pullRequest(52, "Closes #51", MERGE);
    close(51, at(600));
    stub.events.set(51, [
      { event: "closed", created_at: at(2), commit_id: null },
      { event: "reopened", created_at: at(60), commit_id: null },
      { event: "closed", created_at: at(600), commit_id: null },
    ]);
    await notMerged();
  });
});

describe("S-016 AC7 (strict-2): a failed answer about the merge stops the run", () => {
  const repo = new RegExp(`^/repos/${OWNER}/${REPO}$`);
  const pull = /\/pulls\/12$/;
  it.each([
    ["the pull request answers 500", pull, 500, JSON.stringify({ message: `boom ${TOKEN}` })],
    ["the pull request answers 404", pull, 404, JSON.stringify({ message: "Not Found" })],
    ["the pull request has no base", pull, 200, JSON.stringify({ number: 12 })],
    ["the repository answers 500", repo, 500, JSON.stringify({ message: TOKEN })],
    ["the repository has no default branch", repo, 200, JSON.stringify({ full_name: "x" })],
    ["the repository answers malformed JSON", repo, 200, "{"],
  ])("stops when %s, if the run asked for it", async (_name, path, status, raw) => {
    pullRequest(12, "Closes #11", MERGE);
    close(11, at(2));
    stub.failures.push({ path, status, raw });
    const r = await spl(["S-201", ...CONFIRM_ALL]);
    expect(r.out).not.toContain(TOKEN);
    expect(r.out).not.toContain(encodeURIComponent(TOKEN));
    if (stub.requests.some((q) => path.test(q.path))) {
      expect(r.code, r.out).toBe(1);
      expect(snapshot()).toEqual(before);
    }
  });
});
