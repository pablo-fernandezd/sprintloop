// Stricter acceptance tests for S-015 (third strengthening), written by the pull request's
// clean-context reviewer in review round 3 under ADR 0008
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC5 and AC4
// already require, for an input the locked and strict stubs never send: an `author_association`
// on the issues (an outsider, a first-time contributor, or a bot token such as GitHub Actions',
// whose issues are never OWNER, MEMBER or COLLABORATOR).
//   - AC5 "adopted instead of creating a duplicate": whoever opened the issue that carries an
//     epic's or story's marker, a run never creates a second issue with that marker, and a number
//     written back is the existing issue's. Both outcomes the story allows pass: the issue is
//     adopted (exit 0, its number written back), or the run stops with a non-zero exit and a
//     message that names the story and the issue. The tests do not decide which authors are
//     trusted.
//   - AC4: with a bot token, a second run that keeps the numbers the first one wrote back makes
//     no write call and succeeds.
//
// Same set-up as the locked tests: the locked board fixture, the CLI in dist/ and a local HTTP
// stub of the GitHub REST API seeded like the locked one. No test reaches GitHub.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-015/board";
const TOKEN = "ghs_strict3StubToken0123456789abcdef";
const OWNER = "acme";
const REPO = "widgets";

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
  author_association?: string;
}
interface Recorded {
  method: string;
  path: string;
  body: unknown;
}

const idOf = (n: number) => 900_000 + n * 17;

/**
 * An in-memory GitHub like the locked one. It also sends `author_association` when an issue has
 * one, and `createdAs` is the association of the issues the token creates (a bot token: NONE).
 */
class StubGitHub {
  issues: Issue[] = [];
  labels: string[] = [];
  milestones: Milestone[] = [];
  requests: Recorded[] = [];
  createdAs: string | undefined;
  url = "";
  private server: Server | undefined;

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
    const labels = i.labels;
    return {
      id: i.id,
      number: i.number,
      title: i.title,
      body: i.body,
      state: i.state,
      labels: labels.map((name) => ({ id: name.length, name, color: "ededed" })),
      milestone: ms ? { number: ms.number, title: ms.title, state: ms.state } : null,
      ...(i.pull_request ? { pull_request: i.pull_request } : {}),
      ...(i.author_association ? { author_association: i.author_association } : {}),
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
    this.requests.push({ method, path: url.pathname, body });
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const auth = req.headers.authorization ?? "";
    if (auth !== `Bearer ${TOKEN}` && auth !== `token ${TOKEN}`) {
      return send(401, { message: "Bad credentials" });
    }
    const prefix = `/repos/${OWNER}/${REPO}`;
    if (!url.pathname.startsWith(`${prefix}/`)) return send(404, { message: "Not Found" });
    const rest = url.pathname.slice(prefix.length);
    const input = (body ?? {}) as Record<string, unknown>;
    const knownLabels = (names: string[]) => names.filter((l) => !this.labels.includes(l));
    const knownMilestone = (n: number | null) =>
      n === null || this.milestones.some((x) => x.number === n);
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
      if (knownLabels(labels).length > 0) return send(422, { message: "unknown labels" });
      const milestone = (input.milestone as number | null | undefined) ?? null;
      if (!knownMilestone(milestone)) return send(422, { message: "unknown milestone" });
      const number = Math.max(0, ...this.issues.map((i) => i.number)) + 1;
      const created: Issue = {
        id: idOf(number),
        number,
        title: input.title,
        body: (input.body as string | undefined) ?? null,
        state: "open",
        labels: [...labels],
        milestone,
        ...(this.createdAs ? { author_association: this.createdAs } : {}),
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
          if (knownLabels(labels).length > 0) return send(422, { message: "unknown labels" });
          target.labels = [...labels];
        }
        if ("milestone" in input) {
          const milestone = input.milestone as number | null;
          if (!knownMilestone(milestone)) return send(422, { message: "unknown milestone" });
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
        if (!child || child.pull_request) return send(404, { message: "Not Found" });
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
      return send(
        200,
        this.page(
          this.labels.map((name) => ({ name })),
          url.searchParams,
        ),
      );
    }
    if (rest === "/labels" && method === "POST") {
      const name = input.name as string;
      if (this.labels.includes(name)) return send(422, { message: "label already exists" });
      this.labels.push(name);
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

/** The same GitHub as the locked tests before the first sync (see S-015.sync.test.ts). */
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
  ];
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
  env.GITHUB_TOKEN = TOKEN;
  return env;
}

function spl(args: string[]) {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, ["dist/cli.js", ...args, "--dir", dir], {
      env: baseEnv(),
    });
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

function snapshot(): Map<string, string> {
  const files = new Map<string, string>();
  for (const kind of ["epics", "stories"]) {
    for (const name of readdirSync(join(dir, ".sprint", kind))) {
      files.set(`${kind}/${name}`, readFileSync(join(dir, ".sprint", kind, name), "utf8"));
    }
  }
  return files;
}

const ITEMS: [string, string][] = [
  ["E1", "epics/E1.md"],
  ["E2", "epics/E2.md"],
  ["S-101", "stories/S-101.md"],
  ["S-102", "stories/S-102.md"],
  ["S-103", "stories/S-103.md"],
  ["S-104", "stories/S-104.md"],
];

/** The `issue:` number in a file's front matter, if any. */
function issueField(text: string | undefined): number | undefined {
  const front = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text ?? "")?.[1] ?? "";
  const m = /^issue:\s*(\d+)\s*$/m.exec(front);
  return m ? Number(m[1]) : undefined;
}

/** Issue-creating write requests whose body carries the marker of `id`. */
const creates = (id: string) =>
  stub
    .writes()
    .filter((w) => w.method === "POST" && w.path === `/repos/${OWNER}/${REPO}/issues`)
    .filter((w) => String((w.body as { body?: unknown }).body ?? "").includes(`spl:id ${id} `));

/** A dry-run line that plans a new issue for `id`. */
const plansCreate = (out: string, id: string) =>
  new RegExp(`POST\\s+\\S*/repos/${OWNER}/${REPO}/issues\\s[^\\n]*\\b${id}\\b`).test(out);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "spl-s015-strict3-"));
  cpSync(FIXTURE, dir, { recursive: true });
  stub = new StubGitHub();
  seed(stub);
  await stub.start();
});

afterEach(async () => {
  await stub.stop();
  rmSync(dir, { recursive: true, force: true });
});

const AUTHORS = [
  "NONE",
  "CONTRIBUTOR",
  "FIRST_TIME_CONTRIBUTOR",
  "FIRST_TIMER",
  "MANNEQUIN",
  "COLLABORATOR",
  "MEMBER",
  "OWNER",
];

describe("S-015 AC5 (strict-3): the issue with the marker is never duplicated, whoever opened it", () => {
  it.each(AUTHORS)("creates no second issue for S-104 when #77 was opened by %s", async (a) => {
    stub.issue(77).author_association = a;
    const before = snapshot();
    const r = await push();
    expect(
      stub.byMarker("S-104").map((i) => i.number),
      r.out,
    ).toEqual([77]);
    expect(creates("S-104")).toEqual([]);
    const after = snapshot().get("stories/S-104.md");
    if (r.code === 0) {
      expect(issueField(after), r.out).toBe(77);
    } else {
      expect(r.out).toContain("S-104");
      expect(r.out).toMatch(/#77\b/);
      expect([undefined, 77]).toContain(issueField(after));
      if (issueField(after) === undefined) expect(after).toBe(before.get("stories/S-104.md"));
    }
  });

  it.each(["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"])(
    "plans no second issue for S-104 under --dry-run when #77 was opened by %s",
    async (a) => {
      stub.issue(77).author_association = a;
      const before = snapshot();
      const r = await push("--dry-run");
      expect(stub.writes()).toEqual([]);
      expect(snapshot()).toEqual(before);
      expect(plansCreate(r.out, "S-104"), r.out).toBe(false);
    },
  );

  it("creates no second issue on a fresh checkout after a run with a bot token", async () => {
    stub.createdAs = "NONE";
    const first = await push();
    expect(first.code, first.out).toBe(0);
    const made = stub.issues.filter((i) => i.number > 120);
    expect(made.length).toBeGreaterThan(0);
    for (const [id] of ITEMS) expect(stub.byMarker(id), id).toHaveLength(1);

    // The `issue:` numbers written back were not committed: the next run starts from the fixture.
    cpSync(FIXTURE, dir, { recursive: true, force: true });
    const before = snapshot();
    const written = stub.writes().length;
    const dry = await push("--dry-run");
    expect(stub.writes().length).toBe(written);
    expect(snapshot()).toEqual(before);
    for (const [id] of ITEMS) expect(plansCreate(dry.out, id), `${id}\n${dry.out}`).toBe(false);

    const count = stub.issues.length;
    const second = await push();
    expect(stub.issues.length, second.out).toBe(count);
    for (const [id, file] of ITEMS) {
      const marked = stub.byMarker(id);
      expect(marked, `${id}\n${second.out}`).toHaveLength(1);
      const n = issueField(snapshot().get(file));
      if (n !== undefined) expect(n, id).toBe(marked[0]?.number);
    }
    if (second.code !== 0) expect(second.out).toMatch(/#\d+/);
  });
});

describe("S-015 AC4 (strict-3): a second run with a bot token", () => {
  it("makes no write call and changes no file when the numbers were kept", async () => {
    stub.createdAs = "NONE";
    const first = await push();
    expect(first.code, first.out).toBe(0);
    const after = snapshot();
    const issues = JSON.stringify(stub.issues);
    stub.requests = [];
    const r = await push();
    expect(r.code, r.out).toBe(0);
    expect(stub.writes()).toEqual([]);
    expect(snapshot()).toEqual(after);
    expect(JSON.stringify(stub.issues)).toBe(issues);
  });
});
