// Stricter acceptance tests for S-015 (second strengthening), written by the pull request's
// clean-context reviewer in review round 2 under ADR 0008
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC7 already
// requires, as the story's Notes define a failed call ("any non-2xx answer"), for an input that
// S-015.sync.test.ts and S-015.sync-strict.test.ts do not try: a 3xx answer. A redirect is a call
// that failed: the run stops with a non-zero exit, follows no redirect (the token is never sent to
// the redirect target), makes no later write and reports the writes it already made.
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
const TOKEN = "ghs_strict2StubToken0123456789abcdef";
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
}
interface Recorded {
  method: string;
  path: string;
  body: unknown;
}
interface Failure {
  method: string;
  path: RegExp;
  skip: number;
  status: number;
  raw: string;
  headers?: Record<string, string>;
}

const idOf = (n: number) => 900_000 + n * 17;

/** An in-memory GitHub like the locked one; `sortLabels` returns labels sorted by name. */
class StubGitHub {
  issues: Issue[] = [];
  labels: string[] = [];
  milestones: Milestone[] = [];
  requests: Recorded[] = [];
  failures: Failure[] = [];
  sortLabels = false;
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
    const labels = this.sortLabels ? [...i.labels].sort() : i.labels;
    return {
      id: i.id,
      number: i.number,
      title: i.title,
      body: i.body,
      state: i.state,
      labels: labels.map((name) => ({ id: name.length, name, color: "ededed" })),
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
    this.requests.push({ method, path: url.pathname, body });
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

const push = (repo = `${OWNER}/${REPO}`) => spl(["sync", "push", "--repo", repo]);

function snapshot(): Map<string, string> {
  const files = new Map<string, string>();
  for (const kind of ["epics", "stories"]) {
    for (const name of readdirSync(join(dir, ".sprint", kind))) {
      files.set(`${kind}/${name}`, readFileSync(join(dir, ".sprint", kind, name), "utf8"));
    }
  }
  return files;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "spl-s015-strict2-"));
  cpSync(FIXTURE, dir, { recursive: true });
  stub = new StubGitHub();
  seed(stub);
  await stub.start();
});

afterEach(async () => {
  await stub.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** A second server, the target of the redirects: it records what reaches it and accepts it. */
async function elsewhere() {
  const seen: { method: string; auth: string | undefined }[] = [];
  const server = createServer((req, res) => {
    seen.push({ method: req.method ?? "GET", auth: req.headers.authorization });
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const stop = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { seen, url, stop };
}

describe("S-015 AC7 (strict-2): a redirect is a failed call", () => {
  it.each([
    [301, JSON.stringify({ message: "Moved Permanently" })],
    [302, ""],
    [307, ""],
    [308, JSON.stringify({ message: "Permanent Redirect" })],
  ])("stops on a %i answer to a write (body %j) and follows nothing", async (status, raw) => {
    const target = await elsewhere();
    try {
      stub.failures.push({
        method: "PATCH",
        path: /\/issues\/42$/,
        skip: 0,
        status,
        raw,
        headers: { location: `${target.url}/repos/${OWNER}/${REPO}/issues/42` },
      });
      const r = await push();
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toContain(String(status));
      expect(r.out).not.toContain(TOKEN);
      expect(target.seen).toEqual([]);
      const writes = stub.writes().map((x) => `${x.method} ${x.path}`);
      expect(writes.at(-1)).toBe(`PATCH /repos/${OWNER}/${REPO}/issues/42`);
      expect(stub.issues.filter((i) => i.number > 120)).toEqual([]);
      for (const x of stub.writes().filter((w) => w.path.endsWith("/labels"))) {
        expect(r.out).toContain((x.body as { name: string }).name);
      }
      expect(stub.issue(42).body).toBe("<!-- spl:id E1 -->\nWritten by hand.");
    } finally {
      await target.stop();
    }
  });

  it("stops on a 3xx answer to a read and writes nothing", async () => {
    const target = await elsewhere();
    try {
      stub.failures.push({
        method: "GET",
        path: /\/labels$/,
        skip: 0,
        status: 301,
        raw: JSON.stringify({ message: "Moved Permanently" }),
        headers: { location: `${target.url}/repos/${OWNER}/${REPO}/labels` },
      });
      const before = snapshot();
      const r = await push();
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toContain("301");
      expect(target.seen).toEqual([]);
      expect(stub.writes()).toEqual([]);
      expect(snapshot()).toEqual(before);
    } finally {
      await target.stop();
    }
  });
});
