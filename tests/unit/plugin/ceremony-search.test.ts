// S-025 AC3 (exception X-007): during each ceremony skill, the explorer the main session starts
// can search the repository: its Grep and Glob calls succeed. The pinned CLI runs offline against
// a local stub API with a fake key and a fresh HOME; the stub plays both the main session (one
// Agent call to sprintloop:explorer) and the explorer (one Grep call, one Glob call).
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-025", "project");
const TIMEOUT = 120_000;
const MARK = "You are the explorer of a Sprintloop project";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

const shim = temp("spl-ceremony-bin-");
writeFileSync(
  join(shim, "spl"),
  `#!/bin/sh\nexec node ${JSON.stringify(join(ROOT, "dist", "cli.js"))} "$@"\n`,
);
chmodSync(join(shim, "spl"), 0o755);

function env(home: string, url: string): NodeJS.ProcessEnv {
  return {
    PATH: [shim, BIN_DIR, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: url,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}

function install(): string {
  const market = temp("spl-ceremony-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  const home = temp("spl-ceremony-home-");
  for (const args of [
    ["plugin", "marketplace", "add", market],
    ["plugin", "install", "sprintloop@sprintloop"],
  ]) {
    const r = spawnSync(CLAUDE, args, {
      cwd: home,
      env: env(home, "http://127.0.0.1:9"),
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  }
  return home;
}

type Call = { name: string; input: Record<string, unknown> };

function sse(n: number, model: string, call: Call | undefined): string {
  const block = call
    ? { type: "tool_use", id: `toolu_${n}`, name: call.name, input: {} }
    : { type: "text", text: "" };
  const delta = call
    ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
    : { type: "text_delta", text: "done" };
  const usage = { input_tokens: 10, output_tokens: 1 };
  const events: Array<[string, unknown]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: { id: `msg_${n}`, type: "message", role: "assistant", model, content: [], usage },
      },
    ],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: block }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

/** Runs `prompt`; returns the tool results the explorer got back, in order. */
function run(prompt: string): Promise<{ results: string[]; out: string }> {
  const home = install();
  const proj = temp("spl-ceremony-proj-");
  cpSync(PROJECT, proj, { recursive: true });
  const main: Call[] = [
    {
      name: "Agent",
      input: {
        description: "find the story",
        prompt: "Where is S-501?",
        subagent_type: "sprintloop:explorer",
        run_in_background: false,
      },
    },
  ];
  const sub: Call[] = [
    { name: "Grep", input: { pattern: "S-501", path: proj } },
    { name: "Glob", input: { pattern: "**/*.md", path: proj } },
  ];
  let mainTurns = 0;
  let subTurns = 0;
  let results: string[] = [];
  let n = 0;
  return new Promise((done, fail) => {
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (c: Buffer) => {
        data += c.toString();
      });
      req.on("end", () => {
        if (!(req.url ?? "").startsWith("/v1/messages") || (req.url ?? "").includes("count")) {
          res.writeHead(404).end("{}");
          return;
        }
        const body = JSON.parse(data) as { model: string; system?: unknown; messages?: unknown[] };
        const isSub = JSON.stringify(body.system ?? "").includes(MARK);
        if (isSub) {
          results = [];
          for (const m of (body.messages ?? []) as Array<{ content?: unknown }>) {
            if (!Array.isArray(m.content)) continue;
            for (const p of m.content as Array<{ type?: unknown; content?: unknown }>) {
              if (p.type === "tool_result") results.push(JSON.stringify(p.content));
            }
          }
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sse(++n, body.model, isSub ? sub[subTurns++] : main[mainTurns++]));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return fail(new Error("no port"));
      let out = "";
      const child = spawn(CLAUDE, ["-p", prompt, "--model", "model-a", "--output-format", "json"], {
        cwd: proj,
        env: env(home, `http://127.0.0.1:${address.port}`),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT);
      child.stdout?.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.stderr?.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.on("exit", () => {
        clearTimeout(timer);
        server.close();
        done({ results, out });
      });
    });
  });
}

describe("ceremony skills: the explorer can search", () => {
  for (const prompt of [
    "/sprintloop:standup",
    "/sprintloop:retro 1",
    "/sprintloop:plan-sprint 3",
  ]) {
    it(
      `${prompt}: the explorer's Grep and Glob calls succeed`,
      async () => {
        const r = await run(prompt);
        expect(r.results, r.out).toHaveLength(2);
        for (const result of r.results) expect(result).not.toMatch(/denied/i);
        expect(r.results[0]).toContain("S-501");
        expect(r.results[1]).toContain("S-501.md");
      },
      TIMEOUT,
    );
  }
});
