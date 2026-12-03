// Stricter acceptance tests for S-015, written by the pull request's clean-context reviewer
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what
// AC1, AC4, AC5 and AC7 already require, as the locked S-015.sync.test.ts reads them, for inputs
// the locked tests do not try:
//   - AC5 "fails closed": a duplicated marker, a recorded issue that carries another marker, does
//     not exist or is a pull request stops the run before any write (the locked tests only check
//     that the conflicting issue and file are untouched);
//   - AC4: a second run makes no write when the API returns an issue's labels in its own order;
//   - AC7: the writes made before a failure are all reported, labels and patches included; an
//     unknown repository named with `..` segments fails closed; the token is never printed, even
//     when it sits in the origin remote's URL;
//   - AC1: the number is written back byte for byte in a file with a BOM, CRLF line endings and no
//     final newline, and in a file whose closing fence ends the file.
//
// Same set-up as the locked tests: the locked board fixture, the CLI in dist/ and a local HTTP
// stub of the GitHub REST API seeded like the locked one. No test reaches GitHub.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-015/board";
const TOKEN = "ghs_strictStubToken9876543210fedcba";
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
        res.writeHead(failure.status, { "content-type": "application/json" });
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

const storyPath = (id: string) => join(dir, ".sprint", "stories", `${id}.md`);

function snapshot(): Map<string, string> {
  const files = new Map<string, string>();
  for (const kind of ["epics", "stories"]) {
    for (const name of readdirSync(join(dir, ".sprint", kind))) {
      files.set(`${kind}/${name}`, readFileSync(join(dir, ".sprint", kind, name), "utf8"));
    }
  }
  return files;
}

function only(issues: Issue[]): Issue {
  expect(issues).toHaveLength(1);
  return issues[0] as Issue;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "spl-s015-strict-"));
  cpSync(FIXTURE, dir, { recursive: true });
  stub = new StubGitHub();
  seed(stub);
  await stub.start();
});

afterEach(async () => {
  await stub.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("S-015 AC5 (strict): a conflict fails closed before any write", () => {
  /** Runs the sync after `arrange`, and checks it stopped with no write and no file changed. */
  async function expectClosed(arrange: () => void, id: string, numbers: number[]) {
    arrange();
    const before = snapshot();
    const issues = JSON.stringify(stub.issues);
    const r = await push();
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toContain(id);
    for (const n of numbers) expect(r.out).toMatch(new RegExp(`#${n}\\b`));
    expect(stub.writes()).toEqual([]);
    expect(JSON.stringify(stub.issues)).toBe(issues);
    expect(stub.labels).not.toContain("epic:E2");
    expect(stub.milestones.map((x) => x.title)).not.toContain("Sprint 2");
    expect(snapshot()).toEqual(before);
  }

  it("two issues carry the same marker", async () => {
    await expectClosed(
      () => {
        stub.issue(99).body = "<!-- spl:id S-104 -->\nA second copy.";
      },
      "S-104",
      [77, 99],
    );
  });

  it("the recorded issue carries another epic's or story's marker", async () => {
    await expectClosed(
      () => {
        const path = storyPath("S-103");
        writeFileSync(path, readFileSync(path, "utf8").replace("issue: 5", "issue: 42"));
      },
      "S-103",
      [42],
    );
  });

  it("the recorded issue does not exist", async () => {
    await expectClosed(
      () => {
        const path = storyPath("S-103");
        writeFileSync(path, readFileSync(path, "utf8").replace("issue: 5", "issue: 999"));
      },
      "S-103",
      [999],
    );
    expect(only(stub.byMarker("S-103")).number).toBe(5);
  });

  it("the recorded issue is a pull request, even one with the right marker", async () => {
    await expectClosed(
      () => {
        const path = storyPath("S-101");
        writeFileSync(path, readFileSync(path, "utf8").replace("\n---\n", "\nissue: 3\n---\n"));
      },
      "S-101",
      [3],
    );
    expect(stub.issue(3).body).toBe("<!-- spl:id S-101 -->\nA pull request, not an issue.");
  });
});

describe("S-015 AC4 (strict): a second run without changes", () => {
  it("makes no write when the API returns labels in its own order", async () => {
    stub.sortLabels = true;
    const first = await push();
    expect(first.code, first.out).toBe(0);
    const after = snapshot();
    stub.requests = [];
    const r = await push();
    expect(r.code, r.out).toBe(0);
    expect(stub.writes()).toEqual([]);
    expect(snapshot()).toEqual(after);
  });
});

describe("S-015 AC7 (strict): failures", () => {
  it("reports every write made before the failure: labels, milestones, patches and issues", async () => {
    stub.failures.push({
      method: "POST",
      path: /\/issues$/,
      skip: 1,
      status: 500,
      raw: JSON.stringify({ message: "upstream broke" }),
    });
    const r = await push();
    expect(r.code).not.toBe(0);
    const made = stub.writes().slice(0, -1);
    const labels = made
      .filter((x) => x.path.endsWith("/labels"))
      .map((x) => (x.body as { name: string }).name);
    expect(labels.length).toBeGreaterThan(0);
    for (const name of labels) expect(r.out).toContain(name);
    for (const x of made.filter((w) => w.path.endsWith("/milestones"))) {
      expect(r.out).toContain((x.body as { title: string }).title);
    }
    const patched = made.filter((x) => x.method === "PATCH");
    expect(patched.length).toBeGreaterThan(0);
    for (const x of patched) {
      expect(r.out).toMatch(new RegExp(`\\b${x.path.split("/").pop()}\\b`));
    }
    for (const i of stub.issues.filter((x) => x.number > 120)) {
      expect(r.out).toMatch(new RegExp(`#${i.number}\\b`));
    }
    expect(r.out).not.toContain(TOKEN);
  });

  it.each(["acme/nope/../widgets", "acme/widgets/../../acme/widgets"])(
    "fails closed for --repo %s, an unknown repository, and writes nothing",
    async (repo) => {
      const before = snapshot();
      const r = await push(repo);
      expect(r.code, r.out).not.toBe(0);
      expect(stub.writes()).toEqual([]);
      expect(stub.issues.filter((i) => i.number > 120)).toEqual([]);
      expect(snapshot()).toEqual(before);
    },
  );

  it("never prints the token when it sits in the origin remote's URL", async () => {
    spawnSync("git", ["init", "-q", dir]);
    spawnSync("git", [
      "-C",
      dir,
      "remote",
      "add",
      "origin",
      `https://x-access-token:${TOKEN}@github.com/widgets`,
    ]);
    const bad = await spl(["sync", "push"]);
    expect(bad.code).not.toBe(0);
    expect(bad.out).not.toContain(TOKEN);
    expect(stub.writes()).toEqual([]);

    spawnSync("git", [
      "-C",
      dir,
      "remote",
      "set-url",
      "origin",
      `https://x-access-token:${TOKEN}@github.com/${OWNER}/${REPO}.git`,
    ]);
    const good = await spl(["sync", "push"]);
    expect(good.code, good.out).toBe(0);
    expect(good.out).not.toContain(TOKEN);
  });
});

describe("S-015 AC1 (strict): the number is written back byte for byte", () => {
  it("keeps a BOM, CRLF line endings, a missing final newline and a fence that ends the file", async () => {
    const crlf = [
      "﻿---",
      "id: S-105",
      'title: "Buoy colours"',
      "epic: E1",
      "status: refined",
      "risk: low",
      "sprint: 1",
      "depends_on: []",
      "scope:",
      '  include: ["src/buoys/**"]  # buoys only',
      "# end of front matter",
      "---",
      "",
      "## Story",
      "",
      "As a pilot, I want buoy colours, so that I keep to the channel.",
      "",
      "---",
      "issue: 9 is not front matter",
    ].join("\r\n");
    const bare = [
      "---",
      "id: S-106",
      "title: Pier lights",
      "epic: E2",
      "status: backlog",
      "risk: low",
      "sprint: 9",
      "depends_on: []",
      "scope:",
      "  include: []",
      "---",
    ].join("\n");
    writeFileSync(storyPath("S-105"), crlf);
    writeFileSync(storyPath("S-106"), bare);

    const r = await push();
    expect(r.code, r.out).toBe(0);
    const s105 = only(stub.byMarker("S-105"));
    const s106 = only(stub.byMarker("S-106"));
    expect(readFileSync(storyPath("S-105"), "utf8")).toBe(
      crlf.replace("\r\n---\r\n", `\r\nissue: ${s105.number}\r\n---\r\n`),
    );
    expect(readFileSync(storyPath("S-106"), "utf8")).toBe(
      bare.replace(/\n---$/, `\nissue: ${s106.number}\n---`),
    );

    const after = snapshot();
    stub.requests = [];
    const again = await push();
    expect(again.code, again.out).toBe(0);
    expect(stub.writes()).toEqual([]);
    expect(snapshot()).toEqual(after);
  });
});
