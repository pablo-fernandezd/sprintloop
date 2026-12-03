// Acceptance tests for S-015. Locked oracle: do not edit while S-015 is in progress.
// The CLI runs against a local HTTP stub of the GitHub REST API; no test reaches GitHub.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-015/board";
const TOKEN = "ghs_stubTokenValue0123456789abcdef";
const OWNER = "acme";
const REPO = "widgets";

interface Label {
  name: string;
}
interface Milestone {
  number: number;
  title: string;
  state: "open" | "closed";
}
interface Issue {
  id: number;
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  labels: string[];
  milestone: number | null;
  pull_request?: { url: string };
  parent?: number;
}
interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  auth: string | undefined;
}
interface Failure {
  method: string;
  path: RegExp;
  skip: number;
  status: number;
  raw: string;
  headers?: Record<string, string>;
}

const idOf = (n: number) => 700_000 + n * 13;

/** An in-memory GitHub: issues (pull requests included), labels, milestones and sub-issues. */
class StubGitHub {
  issues: Issue[] = [];
  labels: Label[] = [];
  milestones: Milestone[] = [];
  requests: Recorded[] = [];
  failures: Failure[] = [];
  private server: Server | undefined;
  url = "";

  constructor(
    readonly owner: string,
    readonly repo: string,
  ) {}

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      let data = "";
      req.on("data", (chunk) => {
        data += chunk;
      });
      req.on("end", () => this.handle(req, res, data));
    });
    const server = this.server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  issue(n: number): Issue {
    const found = this.issues.find((i) => i.number === n);
    if (!found) throw new Error(`stub has no issue #${n}`);
    return found;
  }

  byMarker(id: string): Issue[] {
    return this.issues.filter(
      (i) => !i.pull_request && (i.body ?? "").startsWith(`<!-- spl:id ${id} -->\n`),
    );
  }

  writes(): Recorded[] {
    return this.requests.filter((r) => r.method !== "GET");
  }

  private view(i: Issue) {
    const ms = this.milestones.find((m) => m.number === i.milestone);
    return {
      id: i.id,
      number: i.number,
      title: i.title,
      body: i.body,
      state: i.state,
      labels: i.labels.map((name) => ({ id: name.length, name, color: "ededed" })),
      milestone: ms ? { number: ms.number, title: ms.title, state: ms.state } : null,
      ...(i.pull_request ? { pull_request: i.pull_request } : {}),
    };
  }

  private page<T>(items: T[], query: URLSearchParams): T[] {
    const per = Math.min(Number(query.get("per_page") ?? "30"), 100);
    const page = Number(query.get("page") ?? "1");
    return items.slice((page - 1) * per, page * per);
  }

  private handle(req: IncomingMessage, res: ServerResponse, raw: string) {
    const url = new URL(req.url ?? "/", "http://stub");
    const method = req.method ?? "GET";
    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    this.requests.push({
      method,
      path: url.pathname,
      query: url.searchParams,
      body,
      auth: req.headers.authorization,
    });
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const failure = this.failures.find((f) => f.method === method && f.path.test(url.pathname));
    if (failure) {
      if (failure.skip > 0) {
        failure.skip -= 1;
      } else {
        this.failures = this.failures.filter((f) => f !== failure);
        res.writeHead(failure.status, { "content-type": "application/json", ...failure.headers });
        res.end(failure.raw);
        return;
      }
    }
    const auth = req.headers.authorization ?? "";
    if (auth !== `Bearer ${TOKEN}` && auth !== `token ${TOKEN}`) {
      return send(401, { message: "Bad credentials" });
    }
    const prefix = `/repos/${this.owner}/${this.repo}`;
    if (!url.pathname.startsWith(`${prefix}/`)) return send(404, { message: "Not Found" });
    const rest = url.pathname.slice(prefix.length);
    const input = (body ?? {}) as Record<string, unknown>;
    let m: RegExpExecArray | null;

    if (rest === "/issues" && method === "GET") {
      const state = url.searchParams.get("state") ?? "open";
      const all = this.issues
        .filter((i) => state === "all" || i.state === state)
        .sort((a, b) => b.number - a.number);
      return send(
        200,
        this.page(all, url.searchParams).map((i) => this.view(i)),
      );
    }
    if (rest === "/issues" && method === "POST") {
      const labels = (input.labels as string[] | undefined) ?? [];
      if (typeof input.title !== "string" || !input.title) {
        return send(422, { message: "title is missing" });
      }
      const unknown = labels.filter((l) => !this.labels.some((x) => x.name === l));
      if (unknown.length > 0) return send(422, { message: `unknown labels: ${unknown}` });
      const milestone = (input.milestone as number | null | undefined) ?? null;
      if (milestone !== null && !this.milestones.some((x) => x.number === milestone)) {
        return send(422, { message: "unknown milestone" });
      }
      const number = Math.max(0, ...this.issues.map((i) => i.number)) + 1;
      const created: Issue = {
        id: idOf(number),
        number,
        title: input.title,
        body: (input.body as string | undefined) ?? null,
        state: "open",
        labels: [...labels],
        milestone,
      };
      this.issues.push(created);
      return send(201, this.view(created));
    }
    m = /^\/issues\/(\d+)$/.exec(rest);
    if (m) {
      const target = this.issues.find((i) => i.number === Number(m?.[1]));
      if (!target) return send(404, { message: "Not Found" });
      if (method === "GET") return send(200, this.view(target));
      if (method === "PATCH") {
        if ("labels" in input) {
          const labels = input.labels as string[];
          const unknown = labels.filter((l) => !this.labels.some((x) => x.name === l));
          if (unknown.length > 0) return send(422, { message: `unknown labels: ${unknown}` });
          target.labels = [...labels];
        }
        if ("milestone" in input) {
          const milestone = input.milestone as number | null;
          if (milestone !== null && !this.milestones.some((x) => x.number === milestone)) {
            return send(422, { message: "unknown milestone" });
          }
          target.milestone = milestone;
        }
        if ("title" in input) target.title = input.title as string;
        if ("body" in input) target.body = input.body as string;
        if ("state" in input) target.state = input.state as "open" | "closed";
        return send(200, this.view(target));
      }
    }
    m = /^\/issues\/(\d+)\/sub_issues$/.exec(rest);
    if (m) {
      const parent = this.issues.find((i) => i.number === Number(m?.[1]));
      if (!parent) return send(404, { message: "Not Found" });
      if (method === "GET") {
        const children = this.issues.filter((i) => i.parent === parent.number);
        return send(
          200,
          this.page(children, url.searchParams).map((i) => this.view(i)),
        );
      }
      if (method === "POST") {
        const child = this.issues.find((i) => i.id === input.sub_issue_id);
        if (!child) return send(404, { message: "sub_issue_id is not an issue id" });
        if (child.parent === parent.number) {
          return send(422, { message: "already a sub-issue of this issue" });
        }
        if (child.parent !== undefined && input.replace_parent !== true) {
          return send(422, { message: "issue already has a parent" });
        }
        child.parent = parent.number;
        return send(201, this.view(parent));
      }
    }
    if (rest === "/labels" && method === "GET") {
      return send(200, this.page(this.labels, url.searchParams));
    }
    if (rest === "/labels" && method === "POST") {
      const name = input.name as string;
      if (this.labels.some((l) => l.name === name)) {
        return send(422, { message: "label already exists" });
      }
      this.labels.push({ name });
      return send(201, { name, color: input.color ?? "ededed" });
    }
    if (rest === "/milestones" && method === "GET") {
      const state = url.searchParams.get("state") ?? "open";
      const list = this.milestones.filter((x) => state === "all" || x.state === state);
      return send(200, this.page(list, url.searchParams));
    }
    if (rest === "/milestones" && method === "POST") {
      const title = input.title as string;
      if (this.milestones.some((x) => x.title === title)) {
        return send(422, { message: "milestone title already exists" });
      }
      const created: Milestone = {
        number: Math.max(0, ...this.milestones.map((x) => x.number)) + 1,
        title,
        state: "open",
      };
      this.milestones.push(created);
      return send(201, created);
    }
    return send(404, { message: "Not Found" });
  }
}

/**
 * GitHub before the first sync. Issues #1-#120 are filler (a page of 100 is not enough).
 * #3 is a pull request carrying S-101's marker, #5 is S-103's issue (stale status label, an
 * unmanaged `bug` label), #42 is E1's issue created by hand, #77 is S-104's closed issue,
 * still under E1. #110 names S-102's marker mid-body and #115 carries the marker of S-1010.
 */
function seed(stub: StubGitHub): void {
  for (let n = 1; n <= 120; n++) {
    stub.issues.push({
      id: idOf(n),
      number: n,
      title: `Filler ${n}`,
      body: n % 7 === 0 ? null : `Unrelated issue ${n}.`,
      state: n % 3 === 0 ? "closed" : "open",
      labels: [],
      milestone: null,
    });
  }
  Object.assign(stub.issue(3), {
    title: "Add the tide table reader",
    body: "<!-- spl:id S-101 -->\nA pull request, not an issue.",
    pull_request: { url: "https://example.invalid/pulls/3" },
  });
  Object.assign(stub.issue(5), {
    title: "S-103: Chart symbols",
    body: "<!-- spl:id S-103 -->\nAn older body.",
    state: "open",
    labels: ["type:story", "epic:E1", "risk:medium", "status:refined", "bug"],
    milestone: 7,
    parent: 42,
  });
  Object.assign(stub.issue(42), {
    title: "E1: Harbour charts",
    body: "<!-- spl:id E1 -->\nWritten by hand.",
    state: "open",
    labels: ["type:epic", "epic:E1"],
  });
  Object.assign(stub.issue(77), {
    title: "S-104: Fog signal schedule",
    body: "<!-- spl:id S-104 -->\nWritten by hand.",
    state: "closed",
    labels: ["type:story", "epic:E1", "risk:medium", "status:backlog"],
    milestone: 7,
    parent: 42,
  });
  Object.assign(stub.issue(110), { body: "Notes about <!-- spl:id S-102 --> for later." });
  Object.assign(stub.issue(115), { body: "<!-- spl:id S-1010 -->\nAnother project." });
  stub.labels = [
    "type:story",
    "type:epic",
    "epic:E1",
    "risk:low",
    "risk:medium",
    "status:backlog",
    "status:refined",
    "status:specified",
    "bug",
  ].map((name) => ({ name }));
  stub.milestones = [
    { number: 7, title: "Sprint 1", state: "closed" },
    { number: 8, title: "Sprint 9", state: "open" },
  ];
}

let dir = "";
let stub: StubGitHub;

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_API_URL", "GITHUB_REPOSITORY"]) {
    delete env[key];
  }
  env.GITHUB_API_URL = stub.url;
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

const push = (...extra: string[]) => spl(["sync", "push", "--repo", `${OWNER}/${REPO}`, ...extra]);

const file = (kind: "epics" | "stories", id: string) =>
  readFileSync(join(dir, ".sprint", kind, `${id}.md`), "utf8");
const original = (kind: "epics" | "stories", id: string) =>
  readFileSync(join(FIXTURE, ".sprint", kind, `${id}.md`), "utf8");
/** The original file with `issue: N` added as the last front matter line. */
const withIssue = (kind: "epics" | "stories", id: string, n: number) =>
  original(kind, id).replace("\n---\n", `\nissue: ${n}\n---\n`);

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

const only = (issues: Issue[]): Issue => {
  expect(issues).toHaveLength(1);
  return issues[0] as Issue;
};
const sorted = (xs: string[]) => [...xs].sort();
const posts = (path: string) =>
  stub.requests.filter((r) => r.method === "POST" && r.path === `/repos/${OWNER}/${REPO}${path}`);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "spl-s015-"));
  cpSync(FIXTURE, dir, { recursive: true });
  stub = new StubGitHub(OWNER, REPO);
  seed(stub);
  await stub.start();
});

afterEach(async () => {
  await stub.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("S-015 AC1: a story without an issue", () => {
  it("creates the issue with body, labels and milestone, and writes the number back", async () => {
    const r = await push();
    expect(r.code, r.out).toBe(0);

    const s101 = only(stub.byMarker("S-101"));
    expect(s101.number).toBeGreaterThan(120);
    expect(s101.title).toBe("S-101: Tide table reader");
    expect(s101.body).toContain(
      "As a skipper, I want the tide table, so that I leave port on time.",
    );
    expect(s101.body).toContain("- **AC1.** Given a port, When I ask, Then I see high water.");
    expect(sorted(s101.labels)).toEqual(["epic:E1", "risk:low", "status:refined", "type:story"]);
    expect(s101.milestone).toBe(7);
    expect(stub.issue(3).body).toBe("<!-- spl:id S-101 -->\nA pull request, not an issue.");

    const s102 = only(stub.byMarker("S-102"));
    expect(s102.number).toBeGreaterThan(120);
    expect(s102.title).toBe("S-102: Lamp keeper roster");
    expect(s102.body).toContain("As a keeper, I want the roster, so that I know my night.");
    expect(sorted(s102.labels)).toEqual([
      "epic:E2",
      "risk:high",
      "status:in_progress",
      "type:story",
    ]);
    const sprint2 = stub.milestones.find((x) => x.title === "Sprint 2");
    expect(sprint2).toBeDefined();
    expect(s102.milestone).toBe(sprint2?.number);
    expect(stub.issue(110).body).toBe("Notes about <!-- spl:id S-102 --> for later.");

    const e2 = only(stub.byMarker("E2"));
    expect(e2.title).toBe("E2: Lighthouse rota");
    expect(sorted(e2.labels)).toEqual(["epic:E2", "type:epic"]);
    expect(e2.body).toContain("Every lamp is lit at dusk.");

    expect(file("stories", "S-101")).toBe(withIssue("stories", "S-101", s101.number));
    expect(file("stories", "S-102")).toBe(withIssue("stories", "S-102", s102.number));
    expect(file("epics", "E2")).toBe(withIssue("epics", "E2", e2.number));
    expect(file("stories", "S-103")).toBe(original("stories", "S-103"));
  });

  it("creates only the issues, labels and milestones that are missing", async () => {
    const r = await push();
    expect(r.code, r.out).toBe(0);
    expect(posts("/issues")).toHaveLength(3);
    expect(sorted(posts("/labels").map((x) => (x.body as { name: string }).name))).toEqual([
      "epic:E2",
      "risk:high",
      "status:in_progress",
    ]);
    expect(posts("/milestones").map((x) => (x.body as { title: string }).title)).toEqual([
      "Sprint 2",
    ]);
    expect(stub.milestones.filter((x) => x.title === "Sprint 1")).toHaveLength(1);
    expect(stub.issues.filter((i) => i.pull_request)).toHaveLength(1);
    expect(stub.requests.every((x) => x.auth?.endsWith(TOKEN))).toBe(true);
  });
});

describe("S-015 AC2: a story under an epic", () => {
  it("links each story issue under its epic issue by id, moving it when the epic changed", async () => {
    const r = await push();
    expect(r.code, r.out).toBe(0);
    const e2 = only(stub.byMarker("E2"));
    const s101 = only(stub.byMarker("S-101"));
    const s102 = only(stub.byMarker("S-102"));
    expect(s101.parent).toBe(42);
    expect(s102.parent).toBe(e2.number);
    expect(stub.issue(77).parent).toBe(e2.number);
    expect(stub.issue(5).parent).toBe(42);
    const links = stub.requests.filter(
      (x) => x.method === "POST" && x.path.endsWith("/sub_issues"),
    );
    expect(links).toHaveLength(3);
    for (const link of links) {
      const id = (link.body as { sub_issue_id: unknown }).sub_issue_id;
      expect([s101.id, s102.id, idOf(77)]).toContain(id);
    }
  });
});

describe("S-015 AC3: --dry-run", () => {
  it("prints the planned calls, sends no write request and changes no file", async () => {
    const before = snapshot();
    const r = await push("--dry-run");
    expect(r.code, r.out).toBe(0);
    expect(stub.writes()).toEqual([]);
    expect(snapshot()).toEqual(before);
    expect(r.out).toMatch(/POST\s+\S*\/repos\/acme\/widgets\/issues\b/);
    expect(r.out).toMatch(/PATCH\s+\S*\/repos\/acme\/widgets\/issues\/5\b/);
    expect(r.out).toMatch(/POST\s+\S*\/repos\/acme\/widgets\/labels\b/);
    expect(r.out).toMatch(/POST\s+\S*\/repos\/acme\/widgets\/milestones\b/);
    expect(r.out).toMatch(/POST\s+\S*\/repos\/acme\/widgets\/issues\/42\/sub_issues\b/);
    expect(r.out).toContain("S-102");
    expect(r.out).not.toContain(TOKEN);
  });

  it("plans nothing when everything is already in sync", async () => {
    expect((await push()).code).toBe(0);
    stub.requests = [];
    const r = await push("--dry-run");
    expect(r.code, r.out).toBe(0);
    expect(stub.writes()).toEqual([]);
    expect(r.out).not.toMatch(/\b(POST|PATCH|PUT|DELETE)\b/);
  });
});

describe("S-015 AC4: a second run without changes", () => {
  it("makes no write call and changes no file", async () => {
    expect((await push()).code).toBe(0);
    const after = snapshot();
    const issues = JSON.stringify(stub.issues);
    stub.requests = [];
    const r = await push();
    expect(r.code, r.out).toBe(0);
    expect(stub.writes()).toEqual([]);
    expect(stub.requests.length).toBeGreaterThan(0);
    expect(snapshot()).toEqual(after);
    expect(JSON.stringify(stub.issues)).toBe(issues);
  });

  it("reads the repository from the origin remote when --repo is not given", async () => {
    stub.requests = [];
    const gadgets = new StubGitHub("acme", "gadgets");
    seed(gadgets);
    await gadgets.start();
    try {
      spawnSync("git", ["init", "-q", dir]);
      spawnSync("git", [
        "-C",
        dir,
        "remote",
        "add",
        "origin",
        "https://github.com/acme/gadgets.git",
      ]);
      const env = { ...baseEnv(), GITHUB_TOKEN: TOKEN, GITHUB_API_URL: gadgets.url };
      expect((await spl(["sync", "push"], env)).code).toBe(0);
      gadgets.requests = [];
      const r = await spl(["sync", "push"], env);
      expect(r.code, r.out).toBe(0);
      expect(gadgets.requests.length).toBeGreaterThan(0);
      expect(gadgets.requests.every((x) => x.path.startsWith("/repos/acme/gadgets/"))).toBe(true);
      expect(gadgets.writes()).toEqual([]);
      expect(only(gadgets.byMarker("S-102")).parent).toBe(only(gadgets.byMarker("E2")).number);
    } finally {
      await gadgets.stop();
    }
    expect(stub.requests).toEqual([]);
  });
});

describe("S-015 AC5: issues created by hand", () => {
  it("adopts the issue with the marker, open or closed, instead of creating a duplicate", async () => {
    const r = await push();
    expect(r.code, r.out).toBe(0);
    expect(only(stub.byMarker("E1")).number).toBe(42);
    expect(only(stub.byMarker("S-104")).number).toBe(77);
    expect(file("epics", "E1")).toBe(withIssue("epics", "E1", 42));
    expect(file("stories", "S-104")).toBe(withIssue("stories", "S-104", 77));
    expect(stub.issue(42).title).toBe("E1: Harbour charts");
    expect(sorted(stub.issue(77).labels)).toEqual([
      "epic:E2",
      "risk:medium",
      "status:backlog",
      "type:story",
    ]);
    expect(stub.issue(77).state).toBe("closed");
    expect(stub.issue(115).body).toBe("<!-- spl:id S-1010 -->\nAnother project.");
  });

  it("fails closed when two issues carry the same marker", async () => {
    stub.issue(99).body = "<!-- spl:id S-104 -->\nA second copy.";
    const before = snapshot();
    const r = await push();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("S-104");
    expect(r.out).toMatch(/#77\b/);
    expect(r.out).toMatch(/#99\b/);
    expect(stub.byMarker("S-104")).toHaveLength(2);
    expect(file("stories", "S-104")).toBe(before.get("stories/S-104.md"));
  });

  it("fails closed when the recorded issue carries another marker", async () => {
    const path = join(dir, ".sprint/stories/S-103.md");
    writeFileSync(path, readFileSync(path, "utf8").replace("issue: 5", "issue: 42"));
    const r = await push();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("S-103");
    expect(r.out).toMatch(/#42\b/);
    expect(stub.issue(42).body).toBe("<!-- spl:id E1 -->\nWritten by hand.");
  });
});

describe("S-015 AC6: a status change", () => {
  it("swaps the status label and keeps labels Sprintloop does not manage", async () => {
    const r = await push();
    expect(r.code, r.out).toBe(0);
    expect(sorted(stub.issue(5).labels)).toEqual([
      "bug",
      "epic:E1",
      "risk:medium",
      "status:specified",
      "type:story",
    ]);
    expect(stub.issue(5).title).toBe("S-103: Chart symbols");
    expect(stub.issue(5).body?.startsWith("<!-- spl:id S-103 -->\n")).toBe(true);
    expect(stub.issue(5).body).toContain("As a navigator, I want chart symbols explained");
  });

  it("patches only the story that changed on a later run", async () => {
    expect((await push()).code).toBe(0);
    const s101 = only(stub.byMarker("S-101"));
    const path = join(dir, ".sprint/stories/S-101.md");
    writeFileSync(path, readFileSync(path, "utf8").replace("status: refined", "status: done"));
    stub.labels.push({ name: "status:done" });
    stub.requests = [];
    const r = await push();
    expect(r.code, r.out).toBe(0);
    const writes = stub.writes();
    expect(writes.map((x) => `${x.method} ${x.path}`)).toEqual([
      `PATCH /repos/acme/widgets/issues/${s101.number}`,
    ]);
    expect(sorted(stub.issue(s101.number).labels)).toEqual([
      "epic:E1",
      "risk:low",
      "status:done",
      "type:story",
    ]);
  });
});

describe("S-015 AC7: failures", () => {
  it("fails closed without a token, before any request", async () => {
    const before = snapshot();
    const r = await spl(["sync", "push", "--repo", "acme/widgets"], baseEnv());
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/GITHUB_TOKEN/);
    expect(stub.requests).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  it("accepts GH_TOKEN when GITHUB_TOKEN is not set", async () => {
    const r = await spl(["sync", "push", "--repo", "acme/widgets"], {
      ...baseEnv(),
      GH_TOKEN: TOKEN,
    });
    expect(r.code, r.out).toBe(0);
    expect(only(stub.byMarker("S-101")).number).toBeGreaterThan(120);
  });

  it("stops on a failed write, reports what it wrote, keeps the numbers, and can re-run", async () => {
    stub.failures.push({
      method: "POST",
      path: /\/issues$/,
      skip: 1,
      status: 500,
      raw: JSON.stringify({ message: `upstream broke while using ${TOKEN}` }),
    });
    const r = await push();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("500");
    expect(r.out).not.toContain(TOKEN);
    expect(posts("/issues")).toHaveLength(2);
    const created = stub.issues.filter((i) => i.number > 120);
    const first = only(created);
    const id = /^<!-- spl:id (\S+) -->/.exec(first.body ?? "")?.[1] ?? "";
    expect(r.out).toMatch(new RegExp(`#${first.number}\\b`));
    const kind = id.startsWith("E") ? "epics" : "stories";
    expect(file(kind, id)).toBe(withIssue(kind, id, first.number));

    const again = await push();
    expect(again.code, again.out).toBe(0);
    for (const x of ["E1", "E2", "S-101", "S-102", "S-103", "S-104"]) {
      expect(stub.byMarker(x)).toHaveLength(1);
    }
  });

  it("stops on malformed JSON from a read and writes nothing", async () => {
    stub.failures.push({ method: "GET", path: /\/labels$/, skip: 0, status: 200, raw: "[{oops" });
    const before = snapshot();
    const r = await push();
    expect(r.code).not.toBe(0);
    expect(stub.writes()).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  it("stops on a rate limit answer in the middle of a paged list", async () => {
    stub.failures.push({
      method: "GET",
      path: /\/issues$/,
      skip: 1,
      status: 403,
      raw: JSON.stringify({ message: "API rate limit exceeded" }),
      headers: { "x-ratelimit-remaining": "0" },
    });
    const before = snapshot();
    const r = await push();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("403");
    expect(stub.writes()).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  it("fails closed for a repository the API does not know", async () => {
    const r = await spl(["sync", "push", "--repo", "acme/unknown"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("404");
    expect(stub.writes()).toEqual([]);
  });
});
