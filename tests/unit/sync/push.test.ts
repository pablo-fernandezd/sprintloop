import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "../../../src/model/load.js";
import { GitHubClient } from "../../../src/sync/github/client.js";
import { pushProject } from "../../../src/sync/github/push.js";

let root = "";
let server: Server;
let base = "";
let issues: unknown[] = [];
let redirect = false;

const issue = (number: number, association: string | undefined) => ({
  id: 1000 + number,
  number,
  title: "x",
  body: "<!-- spl:id E1 -->\nby someone",
  labels: [],
  milestone: null,
  ...(association ? { author_association: association } : {}),
});

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "spl-sync-push-"));
  mkdirSync(join(root, ".sprint/epics"), { recursive: true });
  writeFileSync(join(root, ".sprint/epics/E1.md"), "---\nid: E1\ntitle: One\n---\n\nGoal.\n");
  redirect = false;
  server = createServer((req, res) => {
    if (redirect) {
      res.writeHead(302, { location: "http://127.0.0.1:9/elsewhere" });
      res.end();
      return;
    }
    const path = new URL(req.url ?? "/", "http://x").pathname;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(path.endsWith("/issues") ? issues : []));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

async function plan(): Promise<string[]> {
  const lines: string[] = [];
  const client = new GitHubClient(base, "ghp_0123456789abcdefghij", "o/r");
  await pushProject(loadProject(root), {
    client,
    server: "https://github.com",
    dryRun: true,
    log: (l) => lines.push(l),
    done: [],
  });
  return lines;
}

describe("adopting issues by marker", () => {
  it.each(["OWNER", "MEMBER", "COLLABORATOR", undefined])("adopts an issue by %s", async (a) => {
    issues = [issue(7, a)];
    const lines = await plan();
    expect(lines.some((l) => l.includes("adopts #7"))).toBe(true);
    expect(lines.some((l) => l.includes("(create"))).toBe(false);
  });

  it.each(["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"])(
    "stops before any write when only an issue by %s carries the marker",
    async (a) => {
      issues = [issue(7, a)];
      await expect(plan()).rejects.toThrow(new RegExp(`E1: #7 \\(${a}\\).*issue: in .* by hand`));
    },
  );

  it("names every untrusted issue when several carry the marker", async () => {
    issues = [issue(7, "NONE"), issue(9, "CONTRIBUTOR")];
    await expect(plan()).rejects.toThrow(/#7 \(NONE\), #9 \(CONTRIBUTOR\)/);
  });

  it("stops when two trusted issues carry the marker", async () => {
    issues = [issue(7, "OWNER"), issue(8, "MEMBER"), issue(9, "NONE")];
    await expect(plan()).rejects.toThrow(/: #7 \(OWNER\), #8 \(MEMBER\) carry/);
  });

  it("adopts the trusted issue when outsiders also carry the marker", async () => {
    issues = [issue(7, "MEMBER"), issue(8, "NONE")];
    const lines = await plan();
    expect(lines.some((l) => l.includes("adopts #7"))).toBe(true);
  });
});

describe("redirects", () => {
  it("refuses a 3xx answer instead of following it", async () => {
    redirect = true;
    await expect(plan()).rejects.toThrow(/HTTP 302/);
  });
});
