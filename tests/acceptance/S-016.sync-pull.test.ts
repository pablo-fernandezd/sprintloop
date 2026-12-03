// Acceptance tests for S-016. Locked oracle: do not edit while S-016 is in progress.
// The CLI runs against a local HTTP stub of the GitHub REST API; no test reaches GitHub.
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-016/board";
const TOKEN = "ghs_pullStubToken0123456789abcdefXYZ";
const OWNER = "acme";
const REPO = "lighthouse";
const GATES = ["ci_gates", "clean_context_review", "human_approval"];
const CONFIRM_ALL = GATES.flatMap((g) => ["--confirm", g]);

interface Issue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason?: "completed" | "not_planned" | "reopened" | null;
  author_association?: string;
  pull_request?: { url: string; merged_at: string | null };
}
interface Event {
  id: number;
  event: string;
  commit_id: string | null;
}
interface Pull {
  number: number;
  state: "open" | "closed";
  merged_at: string | null;
  merge_commit_sha: string | null;
}
interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
}
interface Failure {
  path: RegExp;
  status: number;
  raw: string;
  headers?: Record<string, string>;
}

/** An in-memory GitHub: issues (pull requests included), issue events and commit pulls. */
class StubGitHub {
  issues: Issue[] = [];
  events = new Map<number, Event[]>();
  pulls = new Map<string, Pull[]>();
  requests: Recorded[] = [];
  failures: Failure[] = [];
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

  private handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://stub");
    const method = req.method ?? "GET";
    this.requests.push({ method, path: url.pathname, query: url.searchParams });
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const failure = this.failures.find((f) => f.path.test(url.pathname));
    if (failure) {
      res.writeHead(failure.status, { "content-type": "application/json", ...failure.headers });
      res.end(failure.raw);
      return;
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return send(401, { message: "Bad credentials" });
    }
    if (method !== "GET") return send(405, { message: "the pull must not write" });
    const prefix = `/repos/${OWNER}/${REPO}`;
    if (!url.pathname.startsWith(`${prefix}/`)) return send(404, { message: "Not Found" });
    const rest = url.pathname.slice(prefix.length);
    if (rest === "/issues") {
      const state = url.searchParams.get("state") ?? "open";
      const all = this.issues
        .filter((i) => state === "all" || i.state === state)
        .sort((a, b) => b.number - a.number)
        .map((i) => ({
          id: 900_000 + i.number,
          number: i.number,
          title: i.title,
          body: i.body,
          state: i.state,
          state_reason: i.state_reason ?? (i.state === "closed" ? "completed" : null),
          labels: [{ id: 1, name: "type:story" }],
          milestone: null,
          ...(i.author_association ? { author_association: i.author_association } : {}),
          ...(i.pull_request ? { pull_request: i.pull_request } : {}),
        }));
      return send(200, this.page(all, url.searchParams));
    }
    let m = /^\/issues\/(\d+)\/events$/.exec(rest);
    if (m) {
      const n = Number(m[1]);
      if (!this.issues.some((i) => i.number === n)) return send(404, { message: "Not Found" });
      const list = (this.events.get(n) ?? []).map((e) => ({
        ...e,
        actor: { login: "keeper" },
        created_at: "2026-11-30T10:00:00Z",
      }));
      return send(200, this.page(list, url.searchParams));
    }
    m = /^\/commits\/([0-9a-f]{40})\/pulls$/.exec(rest);
    if (m) {
      const list = this.pulls.get(m[1] as string);
      if (!list) return send(422, { message: "No commit found for SHA" });
      return send(200, this.page(list, url.searchParams));
    }
    return send(404, { message: "Not Found" });
  }
}

const sha = (n: number) => n.toString(16).padStart(40, "c");
const marker = (id: string) => `<!-- spl:id ${id} -->\nMirrored from .sprint/.`;
let eventId = 1;
const ev = (event: string, commit: number | null = null): Event => ({
  id: eventId++,
  event,
  commit_id: commit === null ? null : sha(commit),
});
const mergedPull = (n: number, commit: number): Pull => ({
  number: n,
  state: "closed",
  merged_at: "2026-11-30T09:59:00Z",
  merge_commit_sha: sha(commit),
});

/**
 * GitHub for the board. Filler issues #140-#259 push the board's issues to a second page.
 * Stories and their issues:
 * - S-201 (in_review, issue: 11): closed by hand, reopened, then closed by merged PR #12.
 * - S-202 (in_review, marker #24): closed by merged PR #25; its closed event is on page 2.
 * - S-203 (in_progress, issue: 31) and S-204 (verified, marker #41): closed by merged PRs.
 * - S-205 (in_review, issue: 51): closed by merged PR #52, reopened, then closed by hand.
 * - S-206 (in_review, marker #61): closed as not planned.
 * - S-207 (in_review, issue: 71): closed by a commit that no pull request contains.
 * - S-208 (in_review, marker #81): closed by a commit of PR #82, closed without merging.
 * - S-209 (in_review, issue: 91): closed by merged PR #92, then reopened.
 * - S-210 (merged, issue: 102) and S-211 (done, marker #111): closed by merged PRs.
 * - S-212 (in_review): only pull request #121 carries its marker.
 * - S-213 (in_review): issue #131 has its title but no marker.
 */
function seed(stub: StubGitHub): void {
  for (let n = 140; n < 260; n++) {
    stub.issues.push({
      number: n,
      title: `Filler ${n}`,
      body: n % 5 === 0 ? null : `Unrelated issue ${n}.`,
      state: n % 2 === 0 ? "closed" : "open",
      author_association: "NONE",
    });
    if (n % 2 === 0) stub.events.set(n, [ev("closed")]);
  }
  const issue = (n: number, body: string | null, state: "open" | "closed", extra = {}) =>
    stub.issues.push({
      number: n,
      title: `Issue ${n}`,
      body,
      state,
      author_association: "OWNER",
      ...extra,
    });
  const pull = (n: number, merged: boolean) =>
    stub.issues.push({
      number: n,
      title: `Pull ${n}`,
      body: "Closes an issue.",
      state: "closed",
      author_association: "OWNER",
      pull_request: {
        url: `https://example.invalid/pulls/${n}`,
        merged_at: merged ? "2026-11-30T09:59:00Z" : null,
      },
    });

  issue(11, marker("S-201"), "closed");
  stub.events.set(11, [ev("labeled"), ev("closed"), ev("reopened"), ev("closed", 1011)]);
  pull(12, true);
  stub.pulls.set(sha(1011), [mergedPull(12, 1011)]);

  issue(24, marker("S-202"), "closed", { author_association: "MEMBER" });
  const many = Array.from({ length: 130 }, () => ev("labeled"));
  stub.events.set(24, [...many, ev("referenced", 1024), ev("closed", 1024)]);
  pull(25, true);
  stub.pulls.set(sha(1024), [mergedPull(25, 1024)]);

  issue(31, marker("S-203"), "closed");
  stub.events.set(31, [ev("closed", 1031)]);
  pull(32, true);
  stub.pulls.set(sha(1031), [mergedPull(32, 1031)]);

  issue(41, marker("S-204"), "closed", { author_association: "COLLABORATOR" });
  stub.events.set(41, [ev("closed", 1041)]);
  pull(42, true);
  stub.pulls.set(sha(1041), [mergedPull(42, 1041)]);

  issue(51, marker("S-205"), "closed");
  stub.events.set(51, [ev("closed", 1051), ev("reopened"), ev("closed")]);
  pull(52, true);
  stub.pulls.set(sha(1051), [mergedPull(52, 1051)]);

  issue(61, marker("S-206"), "closed", { state_reason: "not_planned" });
  stub.events.set(61, [ev("closed")]);

  issue(71, marker("S-207"), "closed");
  stub.events.set(71, [ev("closed", 1071)]);
  stub.pulls.set(sha(1071), []);

  issue(81, marker("S-208"), "closed");
  stub.events.set(81, [ev("closed", 1081)]);
  pull(82, false);
  stub.pulls.set(sha(1081), [
    { number: 82, state: "closed", merged_at: null, merge_commit_sha: null },
  ]);

  issue(91, marker("S-209"), "open", { state_reason: "reopened" });
  stub.events.set(91, [ev("closed", 1091), ev("reopened")]);
  pull(92, true);
  stub.pulls.set(sha(1091), [mergedPull(92, 1091)]);

  issue(102, marker("S-210"), "closed");
  stub.events.set(102, [ev("closed", 1102)]);
  pull(103, true);
  stub.pulls.set(sha(1102), [mergedPull(103, 1102)]);

  issue(111, marker("S-211"), "closed");
  stub.events.set(111, [ev("closed", 1111)]);
  pull(112, true);
  stub.pulls.set(sha(1111), [mergedPull(112, 1111)]);

  pull(121, true);
  const pr121 = stub.issues.find((i) => i.number === 121) as Issue;
  pr121.body = marker("S-212");
  stub.events.set(121, [ev("closed", 1121)]);
  stub.pulls.set(sha(1121), [mergedPull(121, 1121)]);

  issue(131, "Storm shutters, written by hand.", "closed");
  const i131 = stub.issues.find((i) => i.number === 131) as Issue;
  i131.title = "S-213: Storm shutters";
  stub.events.set(131, [ev("closed", 1131)]);
  pull(132, true);
  stub.pulls.set(sha(1131), [mergedPull(132, 1131)]);
}

let dir = "";
let stub: StubGitHub;

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_API_URL", "GITHUB_REPOSITORY"]) {
    delete env[key];
  }
  env.GITHUB_API_URL = stub.url;
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  return env;
}

function spl(args: string[], env: NodeJS.ProcessEnv = { ...baseEnv(), GITHUB_TOKEN: TOKEN }) {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, ["dist/cli.js", ...args, "--dir", dir], { env });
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

const pull = (...extra: string[]) => spl(["sync", "pull", "--repo", `${OWNER}/${REPO}`, ...extra]);

const story = (id: string) => readFileSync(join(dir, ".sprint/stories", `${id}.md`), "utf8");
const original = (id: string) => readFileSync(join(FIXTURE, ".sprint/stories", `${id}.md`), "utf8");
/** The original file with only the value of its status line replaced. */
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
  files.set("workflow.yaml", readFileSync(join(dir, ".sprint/workflow.yaml"), "utf8"));
  return files;
}
const listing = () => readdirSync(join(dir, ".sprint/stories")).sort();
const lines = (out: string) => out.split("\n");
const lineWith = (out: string, ...parts: (string | RegExp)[]) =>
  lines(out).some((l) => parts.every((p) => (typeof p === "string" ? l.includes(p) : p.test(l))));

let before: Map<string, string>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "spl-s016-"));
  cpSync(FIXTURE, dir, { recursive: true });
  stub = new StubGitHub();
  seed(stub);
  await stub.start();
  before = snapshot();
});

afterEach(async () => {
  // Whatever happens, the pull never writes to GitHub.
  expect(stub.requests.filter((r) => r.method !== "GET")).toEqual([]);
  await stub.stop();
  rmSync(dir, { recursive: true, force: true });
});

const UNMOVED = [
  "S-203",
  "S-204",
  "S-205",
  "S-206",
  "S-207",
  "S-208",
  "S-209",
  "S-210",
  "S-211",
  "S-212",
  "S-213",
];

describe("S-016 AC1: an issue closed by a merged PR moves its story to merged", () => {
  it("moves S-201 (issue:) and S-202 (marker) with every gate confirmed, status line only", async () => {
    const r = await pull("S-201", "S-202", ...CONFIRM_ALL);
    expect(r.code, r.out).toBe(0);
    expect(story("S-201")).toBe(withStatus("S-201", "in_review", "merged"));
    expect(story("S-202")).toBe(withStatus("S-202", "in_review", "merged"));
    for (const id of UNMOVED) expect(story(id), id).toBe(original(id));
    expect(listing()).toEqual(readdirSync(join(FIXTURE, ".sprint/stories")).sort());
    expect(lineWith(r.out, "S-201", "in_review -> merged"), r.out).toBe(true);
    expect(lineWith(r.out, "S-202", "in_review -> merged"), r.out).toBe(true);
  });

  it("on the whole board moves only the two stories, and reports the forbidden ones", async () => {
    const r = await pull(...CONFIRM_ALL);
    expect(r.code, r.out).toBe(1);
    expect(story("S-201")).toBe(withStatus("S-201", "in_review", "merged"));
    expect(story("S-202")).toBe(withStatus("S-202", "in_review", "merged"));
    for (const id of UNMOVED) expect(story(id), id).toBe(original(id));
    for (const id of ["S-205", "S-206", "S-207", "S-208", "S-209", "S-212", "S-213"]) {
      expect(lineWith(r.out, id, "-> merged"), `${id}\n${r.out}`).toBe(false);
    }
  });

  it("limits the run to the stories named", async () => {
    const r = await pull("S-202", ...CONFIRM_ALL);
    expect(r.code, r.out).toBe(0);
    expect(story("S-202")).toBe(withStatus("S-202", "in_review", "merged"));
    expect(story("S-201")).toBe(original("S-201"));
    expect(lineWith(r.out, "S-201", "-> merged"), r.out).toBe(false);
  });

  it("fails closed on an unknown story id and changes nothing", async () => {
    const r = await pull("S-201", "S-299", ...CONFIRM_ALL);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("S-299");
    expect(snapshot()).toEqual(before);
  });

  it("reads every page of the issue list and of the events", async () => {
    const r = await pull("S-202", "--dry-run");
    expect(r.code, r.out).toBe(0);
    const issuePages = stub.requests
      .filter((q) => q.path === `/repos/${OWNER}/${REPO}/issues`)
      .map((q) => q.query.get("page"));
    expect(issuePages).toContain("2");
    const eventPages = stub.requests
      .filter((q) => q.path === `/repos/${OWNER}/${REPO}/issues/24/events`)
      .map((q) => q.query.get("page"));
    expect(eventPages).toContain("2");
    expect(lineWith(r.out, "S-202", "in_review -> merged"), r.out).toBe(true);
  });
});

describe("S-016 AC2: a move the workflow forbids is reported and not applied", () => {
  it("reports S-203 (in_progress) and S-204 (verified) and exits non-zero", async () => {
    const r = await pull("S-203", "S-204", ...CONFIRM_ALL);
    expect(r.code, r.out).toBe(1);
    expect(snapshot()).toEqual(before);
    expect(lineWith(r.out, "S-203", "in_progress"), r.out).toBe(true);
    expect(lineWith(r.out, "S-204", "verified"), r.out).toBe(true);
  });

  it("reports one forbidden story alone, for each of the two", async () => {
    for (const id of ["S-203", "S-204"]) {
      const r = await pull(id, ...CONFIRM_ALL);
      expect(r.code, `${id}\n${r.out}`).toBe(1);
      expect(lineWith(r.out, id), r.out).toBe(true);
    }
    expect(snapshot()).toEqual(before);
  });
});

describe("S-016 AC3: an issue closed without a merged PR is not applied", () => {
  it("leaves S-205 to S-208 alone and names them with their issues", async () => {
    const r = await pull("S-205", "S-206", "S-207", "S-208", ...CONFIRM_ALL);
    expect(snapshot()).toEqual(before);
    expect(r.code, r.out).toBe(0);
    expect(lineWith(r.out, "S-205", "#51"), r.out).toBe(true);
    expect(lineWith(r.out, "S-206", "#61"), r.out).toBe(true);
    expect(lineWith(r.out, "S-207", "#71"), r.out).toBe(true);
    expect(lineWith(r.out, "S-208", "#81"), r.out).toBe(true);
    for (const id of ["S-205", "S-206", "S-207", "S-208"]) {
      expect(lineWith(r.out, id, "-> merged"), r.out).toBe(false);
    }
  });

  it("ignores reopened issues, pull requests and titles", async () => {
    const r = await pull("S-209", "S-212", "S-213", ...CONFIRM_ALL);
    expect(r.code, r.out).toBe(0);
    expect(snapshot()).toEqual(before);
    const asked = stub.requests.map((q) => q.path);
    expect(asked).not.toContain(`/repos/${OWNER}/${REPO}/issues/121/events`);
    expect(asked).not.toContain(`/repos/${OWNER}/${REPO}/issues/131/events`);
    expect(asked).not.toContain(`/repos/${OWNER}/${REPO}/commits/${sha(1121)}/pulls`);
    expect(asked).not.toContain(`/repos/${OWNER}/${REPO}/commits/${sha(1131)}/pulls`);
  });

  it("does not adopt an outsider's marker issue next to a trusted one", async () => {
    stub.issues.push({
      number: 301,
      title: "S-206: Pilot boarding",
      body: marker("S-206"),
      state: "closed",
      author_association: "NONE",
    });
    stub.events.set(301, [ev("closed", 1301)]);
    stub.pulls.set(sha(1301), [mergedPull(302, 1301)]);
    const r = await pull("S-206", ...CONFIRM_ALL);
    expect(r.code, r.out).toBe(0);
    expect(snapshot()).toEqual(before);
    expect(lineWith(r.out, "S-206", "-> merged"), r.out).toBe(false);
  });

  it("stops before any change when only an outsider's issue carries a marker", async () => {
    stub.issues.push({
      number: 303,
      title: "Lens polishing",
      body: marker("S-212"),
      state: "closed",
      author_association: "NONE",
    });
    stub.events.set(303, [ev("closed", 1303)]);
    stub.pulls.set(sha(1303), [mergedPull(304, 1303)]);
    const r = await pull(...CONFIRM_ALL);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("#303");
    expect(snapshot()).toEqual(before);
  });
});

describe("S-016 AC4: gates are never attested for the user", () => {
  it("without --confirm reports the gates and moves nothing", async () => {
    const r = await pull("S-201", "S-202");
    expect(r.code, r.out).toBe(1);
    expect(snapshot()).toEqual(before);
    for (const gate of GATES) expect(r.out).toContain(gate);
  });

  it("with two of the three gates confirmed moves nothing and names the missing one", async () => {
    const r = await pull(
      "S-201",
      "S-202",
      "--confirm",
      "ci_gates",
      "--confirm",
      "clean_context_review",
    );
    expect(r.code, r.out).toBe(1);
    expect(snapshot()).toEqual(before);
    expect(r.out).toContain("human_approval");
    const r2 = await pull("S-201", "--confirm", "human_approval", "--confirm", "ci_gates");
    expect(r2.code, r2.out).toBe(1);
    expect(snapshot()).toEqual(before);
    expect(r2.out).toContain("clean_context_review");
  });
});

describe("S-016 AC5: --dry-run writes nothing", () => {
  it("prints each move it would make and changes no file, even with every gate confirmed", async () => {
    const r = await pull("S-201", "S-202", "--dry-run", ...CONFIRM_ALL);
    expect(r.code, r.out).toBe(0);
    expect(snapshot()).toEqual(before);
    expect(listing()).toEqual(readdirSync(join(FIXTURE, ".sprint/stories")).sort());
    expect(lineWith(r.out, "S-201", "in_review -> merged"), r.out).toBe(true);
    expect(lineWith(r.out, "S-202", "in_review -> merged"), r.out).toBe(true);
  });

  it("on the whole board lists the two moves and the forbidden ones, and writes nothing", async () => {
    const r = await pull("--dry-run");
    expect(r.code, r.out).toBe(1);
    expect(snapshot()).toEqual(before);
    expect(lineWith(r.out, "S-201", "in_review -> merged"), r.out).toBe(true);
    expect(lineWith(r.out, "S-202", "in_review -> merged"), r.out).toBe(true);
    expect(lineWith(r.out, "S-203"), r.out).toBe(true);
    expect(lineWith(r.out, "S-204"), r.out).toBe(true);
  });
});

describe("S-016 AC6: a second run changes nothing", () => {
  it("applies the moves once, then exits 0 with no change", async () => {
    const first = await pull("S-201", "S-202", ...CONFIRM_ALL);
    expect(first.code, first.out).toBe(0);
    const after = snapshot();
    const second = await pull("S-201", "S-202", ...CONFIRM_ALL);
    expect(second.code, second.out).toBe(0);
    expect(snapshot()).toEqual(after);
    expect(lineWith(second.out, "in_review -> merged"), second.out).toBe(false);
  });

  it("a second whole-board run changes nothing either", async () => {
    await pull(...CONFIRM_ALL);
    const after = snapshot();
    const second = await pull(...CONFIRM_ALL);
    expect(second.code, second.out).toBe(1);
    expect(snapshot()).toEqual(after);
    expect(story("S-201")).toBe(withStatus("S-201", "in_review", "merged"));
  });
});

describe("S-016 AC7: no token or a failed call stops the run, changes nothing, hides the token", () => {
  it("fails without a token, before any request", async () => {
    const r = await spl(["sync", "pull", "--repo", `${OWNER}/${REPO}`, ...CONFIRM_ALL], baseEnv());
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/token/i);
    expect(stub.requests).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  it("reads GH_TOKEN as well", async () => {
    const r = await spl(["sync", "pull", "--repo", `${OWNER}/${REPO}`, "S-201", ...CONFIRM_ALL], {
      ...baseEnv(),
      GH_TOKEN: TOKEN,
    });
    expect(r.code, r.out).toBe(0);
    expect(story("S-201")).toBe(withStatus("S-201", "in_review", "merged"));
    expect(r.out).not.toContain(TOKEN);
  });

  const failures: [string, Failure][] = [
    [
      "the issue list answers 500 with the token in its message",
      { path: /\/issues$/, status: 500, raw: JSON.stringify({ message: `bad ${TOKEN}` }) },
    ],
    [
      "the events of the second candidate answer 502",
      { path: /\/issues\/24\/events$/, status: 502, raw: JSON.stringify({ message: "down" }) },
    ],
    [
      "the pulls of a commit answer malformed JSON",
      { path: new RegExp(`/commits/${sha(1024)}/pulls$`), status: 200, raw: "{not json" },
    ],
    [
      "the pulls of the first candidate's commit answer a redirect",
      {
        path: new RegExp(`/commits/${sha(1011)}/pulls$`),
        status: 302,
        raw: "",
        headers: { location: "https://example.invalid/" },
      },
    ],
    [
      "the events answer an object instead of a list",
      { path: /\/issues\/11\/events$/, status: 200, raw: JSON.stringify({ event: "closed" }) },
    ],
  ];
  for (const [name, failure] of failures) {
    it(`stops when ${name}`, async () => {
      stub.failures.push(failure);
      const r = await pull("S-201", "S-202", ...CONFIRM_ALL);
      expect(r.code, r.out).toBe(1);
      expect(r.out).not.toContain(TOKEN);
      expect(snapshot()).toEqual(before);
    });
  }

  it("stops when the API cannot be reached", async () => {
    await stub.stop();
    const r = await pull("S-201", ...CONFIRM_ALL);
    await stub.start();
    expect(r.code, r.out).toBe(1);
    expect(r.out).not.toContain(TOKEN);
    expect(snapshot()).toEqual(before);
  });

  it("refuses a story file that is a symlink, and changes nothing", async () => {
    const outside = mkdtempSync(join(tmpdir(), "spl-s016-out-"));
    const target = join(outside, "S-201.md");
    writeFileSync(target, original("S-201"));
    rmSync(join(dir, ".sprint/stories/S-201.md"));
    symlinkSync(target, join(dir, ".sprint/stories/S-201.md"));
    const r = await pull("S-201", ...CONFIRM_ALL);
    expect(r.code, r.out).toBe(1);
    expect(readFileSync(target, "utf8")).toBe(original("S-201"));
    expect(story("S-202")).toBe(original("S-202"));
    rmSync(outside, { recursive: true, force: true });
  });
});
