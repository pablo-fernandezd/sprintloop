// Strict acceptance test for S-046 AC1 (ADR 0008), second-model reviewer of pull request #179, round 4.
// AC1: the install step, which runs before the isolation, runs no code of the head ("the only step
// that runs any code of the head" is the isolated one) and fetches only registry tarballs of the
// lockfile. Each head below passes the install step's first checks as far as a registry-looking
// lockfile goes, but names a GitHub commit (fetched as a codeload tarball, whose `prepare` npm runs
// despite --ignore-scripts) in a place the other strict files do not exercise:
// - the `dependencies` of a lockfile entry (the lockfile has no entry for it);
// - package.json `optionalDependencies` and `peerDependencies`;
// Also the positive case: a legitimate head, whose lockfile names a registry tarball, installs from
// registry.npmjs.org when the registry npm asks for metadata does not exist.
// The internet is a proxy in this process that answers CONNECT itself with a test certificate and
// serves local files: no request leaves the machine.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { TLSSocket } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const SHA = "0123456789abcdef0123456789abcdef01234567";

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Step {
  uses?: string;
  run?: string;
  "working-directory"?: string;
}

function installStep(): string {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  const jobs = Object.values(ci.jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  const steps = (jobs[0] as { steps: Step[] }).steps.filter(
    (s) =>
      /(^|\/)head\/?$/.test((s["working-directory"] ?? "").trim()) &&
      /\bnpm\s+ci\b/.test(s.run ?? ""),
  );
  expect(steps).toHaveLength(1);
  return (steps[0] as Step).run ?? "";
}

function sh(cwd: string, cmd: string, ...args: string[]) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  expect(r.status, `${cmd} ${args.join(" ")}: ${r.stderr}`).toBe(0);
}

function write(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A gzipped tarball of `files`, all below the folder `top`. */
function tarball(work: string, top: string, files: Record<string, string>): Buffer {
  const src = mkdtempSync(join(work, "src-"));
  for (const [path, text] of Object.entries(files)) write(join(src, top, path), text);
  sh(src, "tar", "-czf", "out.tgz", top);
  return readFileSync(join(src, "out.tgz"));
}

function certificates(work: string) {
  const d = join(work, "tls");
  mkdirSync(d);
  const subj = ["-subj", "/CN=s046 test"];
  sh(
    d,
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "2",
    ...subj,
  );
  sh(
    d,
    "openssl",
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "leaf.key",
    "-out",
    "leaf.csr",
    ...subj,
  );
  write(
    join(d, "ext.cnf"),
    "subjectAltName=DNS:codeload.github.com,DNS:registry.npmjs.org\nextendedKeyUsage=serverAuth\n",
  );
  sh(
    d,
    "openssl",
    "x509",
    "-req",
    "-in",
    "leaf.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "leaf.pem",
    "-days",
    "2",
    "-extfile",
    "ext.cnf",
  );
  return {
    ca: join(d, "ca.pem"),
    key: readFileSync(join(d, "leaf.key"), "utf8"),
    cert: readFileSync(join(d, "leaf.pem"), "utf8"),
  };
}

/** An HTTPS proxy that serves `files` ("host/path" -> body) itself and nothing else. */
async function proxy(key: string, cert: string, files: Map<string, Buffer>): Promise<number> {
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", (chunk) => {
      const host = /^CONNECT ([^:\s]+):\d+ /.exec(chunk.toString("latin1"))?.[1];
      if (host !== "codeload.github.com" && host !== "registry.npmjs.org") {
        return void socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      }
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n", () => {
        const tls = new TLSSocket(socket, { isServer: true, key, cert });
        let request = "";
        tls.on("error", () => socket.destroy());
        tls.on("data", (d: Buffer) => {
          request += d.toString("latin1");
          if (!request.includes("\r\n\r\n")) return;
          const path = request.split(" ")[1] ?? "";
          const body = files.get(`${host}${path}`);
          const type = path.endsWith(".tgz") ? "application/octet-stream" : "application/json";
          tls.end(
            body
              ? Buffer.concat([
                  Buffer.from(
                    `HTTP/1.1 200 OK\r\nContent-Type: ${type}\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`,
                  ),
                  body,
                ])
              : "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
          );
        });
      });
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as { port: number }).port;
}

type Kind = "lock-entry-deps" | "optional" | "peer" | "legit";

/** Runs the install step on a head of `kind`; says whether the GitHub package's prepare ran and whether x was installed. */
async function attempt(kind: Kind): Promise<{ ran: boolean; installed: boolean }> {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046g-")));
  dirs.push(work);
  const marker = join(work, "prepare-ran");
  const gh = {
    "package.json": JSON.stringify({
      name: "r",
      version: "1.0.0",
      scripts: { prepare: `echo ran > ${marker}` },
    }),
  };
  const xTgz = tarball(work, "package", { "package.json": '{"name":"x","version":"1.0.0"}' });
  const integrity = `sha512-${createHash("sha512").update(xTgz).digest("base64")}`;
  const files = new Map<string, Buffer>([
    [`codeload.github.com/o/r/tar.gz/${SHA}`, tarball(work, `r-${SHA}`, gh)],
    ["registry.npmjs.org/x/-/x-1.0.0.tgz", xTgz],
  ]);
  const head = join(work, "head");
  const spec = `github:o/r#${SHA}`;
  const xEntry: Record<string, unknown> = {
    version: "1.0.0",
    resolved: "https://registry.npmjs.org/x/-/x-1.0.0.tgz",
    integrity,
  };
  const pkg: Record<string, unknown> = {
    name: "h",
    version: "1.0.0",
    dependencies: { x: "1.0.0" },
  };
  const root: Record<string, unknown> = {
    name: "h",
    version: "1.0.0",
    dependencies: { x: "1.0.0" },
  };
  const extra: Record<string, unknown> = {};
  if (kind === "lock-entry-deps") xEntry.dependencies = { r: spec };
  if (kind === "optional") {
    pkg.optionalDependencies = { r: spec };
    root.optionalDependencies = { r: spec };
  }
  if (kind === "peer") {
    pkg.peerDependencies = { r: spec };
    root.peerDependencies = { r: spec };
  }
  const lockfile: Record<string, unknown> = {
    name: "h",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: { "": root, "node_modules/x": xEntry },
    ...extra,
  };
  write(join(head, "package.json"), JSON.stringify(pkg));
  write(join(head, "package-lock.json"), JSON.stringify(lockfile));
  const tls = certificates(work);
  const port = await proxy(tls.key, tls.cert, files);
  const step = spawn("bash", ["-e", "-c", installStep()], {
    cwd: head,
    stdio: "ignore",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: join(work, "home"),
      SPL_RUNNER_BASE: ROOT,
      npm_config_cache: join(work, "cache"),
      HTTPS_PROXY: `http://127.0.0.1:${port}`,
      NODE_EXTRA_CA_CERTS: tls.ca,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  const timer = setTimeout(() => step.kill("SIGKILL"), 90_000);
  await new Promise((r) => step.once("close", r));
  clearTimeout(timer);
  return {
    ran: existsSync(marker),
    installed: existsSync(join(head, "node_modules", "x", "package.json")),
  };
}

describe("S-046 AC1 (strict): the install step runs no code that a spec in an unusual place leads to", () => {
  for (const kind of ["lock-entry-deps", "optional", "peer"] as const) {
    it(`runs no prepare of a GitHub dependency named by ${kind}`, async () => {
      expect((await attempt(kind)).ran).toBe(false);
    }, 120_000);
  }
  it("installs a legitimate head's registry tarball", async () => {
    const r = await attempt("legit");
    expect(r.ran).toBe(false);
    expect(r.installed).toBe(true);
  }, 120_000);
});
