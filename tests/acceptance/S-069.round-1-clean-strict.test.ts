// Stricter tests for S-069, from the clean-context review of round 1 (ADR 0008).
//
// Every test runs the built CLI (`dist/cli.js`) on files in a temp folder. Hidden characters are
// written as escapes, never as themselves.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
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
const WJ = "\u2060";

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((done) => s.close(done));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(name = "p"): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s069-strict-")));
  dirs.push(base);
  const dir = join(base, name);
  mkdirSync(dir);
  return dir;
}

const ENV: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
for (const key of [
  "GITHUB_ACTIONS",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_API_URL",
  "GITHUB_SERVER_URL",
])
  delete ENV[key];

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function spl(args: string[]): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: ENV,
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** The hidden characters of `text`, but for line feeds and U+2060 inside `::` and `##[`. */
function hidden(text: string): string[] {
  const rest = text.replace(/(?<=:)\u2060(?=:)|(?<=#)\u2060(?=#\[)|\n/g, "");
  return Array.from(rest.match(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu) ?? [], (c) =>
    (c.codePointAt(0) ?? 0).toString(16),
  );
}

describe("S-069 AC1: every line of spl security", () => {
  it("shows an advisory's title without hidden characters, on one line", () => {
    const dir = temp();
    const report = {
      auditReportVersion: 2,
      vulnerabilities: {
        pkg: {
          severity: "high",
          via: [
            {
              name: "pkg",
              severity: "high",
              url: "https://github.com/advisories/GHSA-2222-3333-4444",
              title: "t\u202Eu\u2028v\nw::x##[y",
            },
          ],
        },
      },
    };
    writeFileSync(join(dir, "audit.json"), JSON.stringify(report));
    writeFileSync(join(dir, "allow.yaml"), "allow: []\n");
    const args = ["--report", join(dir, "audit.json"), "--allowlist", join(dir, "allow.yaml")];
    const r = spl(["security", "audit", ...args]);
    expect(r.status, r.stderr).toBe(1);
    expect(r.stdout.split("\n")).toHaveLength(2);
    expect(r.stdout).toContain(`t?u?v?w:${WJ}:x#${WJ}#[y`);
    expect(hidden(r.stdout)).toEqual([]);
  });

  it("shows U+200C and U+200D as ? next to a combining mark, which is no letter", () => {
    const dir = temp();
    for (const joiner of ["\u200C", "\u200D"]) {
      const path = join(dir, `n\u0301${joiner}o${joiner}\u0301p`);
      const r = spl(["security", "secrets", "--diff", path]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("n\u0301?o?\u0301p");
    }
  });
});

describe("S-069 AC2: spl check pr on an event it cannot read", () => {
  it("escapes what the error quotes from the event, and breaks ##[", () => {
    const event = join(temp(), "event.json");
    writeFileSync(event, "\u202E##[a\u2028b");
    const r = spl(["check", "pr", "--event", event]);
    expect(r.status).toBe(1);
    expect(r.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("\\u202e");
    expect(r.stderr).not.toContain("##[");
    expect(hidden(r.stderr)).toEqual([]);
  });
});

describe("S-069 AC4: spl sync push that stops after some writes", () => {
  it("shows the paths among the writes it made without hidden characters", async () => {
    const dir = temp("k\u2067l\u2029m");
    cpSync(BOARD, dir, { recursive: true });
    for (const folder of ["epics", "stories"])
      for (const name of readdirSync(join(dir, ".sprint", folder))) {
        const path = join(dir, ".sprint", folder, name);
        writeFileSync(path, readFileSync(path, "utf8").replace(/^issue: .*\n/m, ""));
      }
    // The first epic has an issue that push adopts; creating any other issue fails.
    const issue = {
      number: 5,
      id: 5,
      title: "x",
      body: "<!-- spl:id E1 -->",
      labels: [],
      author_association: "OWNER",
    };
    const server = createServer((req, res) => {
      req.resume();
      const path = new URL(req.url ?? "/", "http://stub").pathname;
      const list = path.endsWith("/issues") ? [issue] : [];
      const fails = req.method === "POST" && path.endsWith("/issues");
      const body = req.method === "GET" ? list : { ...issue, name: "x" };
      res.writeHead(fails ? 422 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(fails ? { message: "no" } : body));
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const env = { ...ENV, GITHUB_TOKEN: "stubTokenForTheLocalServer01", GITHUB_API_URL: url };
    const args = [CLI, "sync", "push", "--repo", "acme/lighthouse", "--dir", dir];
    const r = await new Promise<Run>((done) => {
      const child = spawn(process.execPath, args, { env });
      const out = { stdout: "", stderr: "" };
      child.stdout.setEncoding("utf8").on("data", (c) => {
        out.stdout += c;
      });
      child.stderr.setEncoding("utf8").on("data", (c) => {
        out.stderr += c;
      });
      child.on("close", (status) => done({ status, ...out }));
    });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain("Writes made before the failure:");
    expect(r.stderr).toMatch(/write issue: 5 to .*k\?l\?m.*E1\.md/);
    expect(hidden(r.stdout + r.stderr)).toEqual([]);
  });
});
