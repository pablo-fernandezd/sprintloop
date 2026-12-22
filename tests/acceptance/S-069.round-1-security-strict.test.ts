// Reviewer-written acceptance tests for S-069 (ADR 0008), round 1: AC2 in the line of a pull
// request payload that cannot be read, and AC4 in the list of writes that `spl sync push` made
// before a failure and in the moves that `spl sync pull` reports.
// Locked oracle: do not edit after the strengthen commit.
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const BOARD = resolve("tests/fixtures/locked/S-016/board");
/** The mark that names a story in its issue. */
const MARK = "<!-- spl:id S-201 -->";

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((done) => s.close(done));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(name: string): string {
  const base = mkdtempSync(join(tmpdir(), "spl-s069-strict-"));
  dirs.push(base);
  mkdirSync(join(base, name));
  return join(base, name);
}

/** The board of S-016, in a folder whose name holds U+2067 and U+2029. */
function board(): string {
  const dir = temp("k\u2067l\u2029m");
  cpSync(BOARD, dir, { recursive: true });
  return dir;
}

function edit(file: string, from: RegExp, to: string) {
  const text = readFileSync(file, "utf8");
  expect(text).toMatch(from);
  writeFileSync(
    file,
    text.replace(from, () => to),
  );
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function spl(args: string[], url = "http://127.0.0.1:9"): Promise<Run> {
  const env = {
    PATH: process.env.PATH,
    GITHUB_TOKEN: "stubTokenForTheLocalServer01",
    GITHUB_API_URL: url,
  };
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (c) => {
      stdout += c;
    });
    child.stderr.setEncoding("utf8").on("data", (c) => {
      stderr += c;
    });
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

type Answer = (method: string, path: string) => [number, unknown];

/** A local stand-in for GitHub's API. */
async function stub(answer: Answer): Promise<string> {
  const server = createServer((req, res) => {
    req.resume();
    const [status, body] = answer(
      req.method ?? "GET",
      new URL(req.url ?? "/", "http://s").pathname,
    );
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const HIDDEN = /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

describe("S-069 AC2 (strict): spl check pr", () => {
  it("escapes the text it quotes from a payload that it cannot read", async () => {
    const event = join(temp("e"), "event.json");
    writeFileSync(event, "x\u202E##[y\u2028z");
    const r = await spl(["check", "pr", "--event", event]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr.slice(0, -1)).not.toContain("\n");
    expect(r.stderr).not.toContain("##[");
    // U+2060 may stand inside the `##[` that it breaks.
    const text = r.stderr.replaceAll("\u2060", "");
    expect(text).toContain("x\\u202e##[y\\u2028z");
    expect(text).not.toMatch(HIDDEN);
  });
});

describe("S-069 AC4 (strict): spl sync", () => {
  it("shows hidden characters as ? in the writes that push made before a failure", async () => {
    const dir = board();
    for (const name of ["S-201", "S-203", "S-205", "S-207", "S-209", "S-210"])
      edit(join(dir, `.sprint/stories/${name}.md`), /^issue: .*\n/m, "");
    // S-201's issue exists, so push writes its number to the story file; S-202's create fails.
    const known = {
      id: 911,
      number: 11,
      title: "S-201: Tide table reader",
      state: "open",
      body: MARK,
    };
    let created = 0;
    const url = await stub((method, path) => {
      if (method === "GET")
        return [
          200,
          path.endsWith("/issues") ? [{ ...known, labels: [], author_association: "OWNER" }] : [],
        ];
      if (method === "PATCH") return [200, {}];
      if (path.endsWith("/labels")) return [201, {}];
      if (path.endsWith("/milestones")) return [201, { number: 1, title: "Sprint 2" }];
      created++;
      if (created > 2) return [422, { message: "no more" }];
      return [201, { id: 900 + created, number: 90 + created, title: "t", labels: [] }];
    });
    const r = await spl(["sync", "push", "--repo", "acme/lighthouse", "--dir", dir], url);
    expect(r.status, r.stderr).toBe(1);
    const list = r.stderr.split("Writes made before the failure:\n")[1] ?? "";
    expect(list, r.stderr).toMatch(/k\?l\?m\/\.sprint\/stories\/S-201\.md/);
    expect(r.stdout + r.stderr).not.toMatch(HIDDEN);
  });

  it("shows hidden characters as ? in the move that pull reports", async () => {
    const dir = board();
    const at = "2026-11-30T10:00:00Z";
    edit(join(dir, ".sprint/workflow.yaml"), /- id: backlog\n/, '- id: "b\\u202Ec\\u2029d"\n');
    edit(join(dir, ".sprint/workflow.yaml"), /from: backlog/, 'from: "b\\u202Ec\\u2029d"');
    edit(join(dir, ".sprint/stories/S-201.md"), /^status: .*$/m, 'status: "b\\u202Ec\\u2029d"');
    const stories = join(dir, ".sprint/stories");
    for (const name of readdirSync(stories)) if (name !== "S-201.md") rmSync(join(stories, name));
    for (const id of ["E1", "E2"])
      writeFileSync(join(dir, `.sprint/epics/${id}.md`), `---\nid: ${id}\ntitle: "Epic"\n---\n`);
    const issue = { labels: [], state: "closed", state_reason: "completed", closed_at: at };
    const url = await stub((_method, path) => {
      if (path.endsWith("/pulls/12")) return [200, { base: { ref: "main" } }];
      if (!path.endsWith("/issues")) return [200, { default_branch: "main" }];
      const pull = { ...issue, id: 2, number: 12, title: "p", body: "Closes #11" };
      return [
        200,
        [
          { ...issue, id: 1, number: 11, title: "S-201: Tide table reader", body: MARK },
          { ...pull, pull_request: { merged_at: at } },
        ],
      ];
    });
    const r = await spl(["sync", "pull", "--repo", "acme/lighthouse", "--dir", dir], url);
    expect(r.stdout + r.stderr).toContain("b?c?d -> merged");
    expect(r.stdout + r.stderr).not.toMatch(HIDDEN);
  });
});
