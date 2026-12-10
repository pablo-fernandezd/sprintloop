// Strict acceptance test for S-046 (ADR 0008), security reviewer of pull request #179, round 3.
// It failed at a4b3bed (blocker B1'') and passes from a1cde87 on.
// It asserts only what AC1 already requires: the install step runs no code of the head (the
// isolating step "is the only step that runs any code of the head").
//
// Each head passes action/registry-only.jq, yet `npm ci` reads dependency specs the filter never
// sees, and fetches a GitHub dependency as a codeload tarball (no git program), whose `prepare`
// pacote runs despite --ignore-scripts:
// - a directory spec (".x"): the folder's own package.json names the GitHub dependency;
// - a tarball spec ("d.tgz"): the package.json inside the tarball names it;
// - registry specs only: the lockfile lacks the version package.json asks for, so npm resolves it
//   from the registry, whose manifest (the publisher's) names it.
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

const lock = (deps: Record<string, string>) =>
  JSON.stringify({
    name: "h",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "h", version: "1.0.0", dependencies: deps } },
  });

async function attempt(kind: "directory" | "tarball" | "registry"): Promise<boolean> {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046f-")));
  dirs.push(work);
  const marker = join(work, "prepare-ran");
  const gh = {
    "package.json": JSON.stringify({
      name: "r",
      version: "1.0.0",
      scripts: { prepare: `echo ran > ${marker}` },
    }),
  };
  const files = new Map<string, Buffer>([
    [`codeload.github.com/o/r/tar.gz/${SHA}`, tarball(work, `r-${SHA}`, gh)],
  ]);
  const head = join(work, "head");
  const named = { name: "d", version: "1.0.0", dependencies: { r: `github:o/r#${SHA}` } };
  let deps: Record<string, string>;
  if (kind === "directory") {
    deps = { d: ".x" };
    write(join(head, ".x", "package.json"), JSON.stringify(named));
  } else if (kind === "tarball") {
    deps = { d: "d.tgz" };
    mkdirSync(head, { recursive: true });
    writeFileSync(
      join(head, "d.tgz"),
      tarball(work, "package", { "package.json": JSON.stringify(named) }),
    );
  } else {
    deps = { evilpkg: "2.0.0" };
    const tgz = tarball(work, "package", {
      "package.json": '{"name":"evilpkg","version":"2.0.0"}',
    });
    const url = "https://registry.npmjs.org/evilpkg/-/evilpkg-2.0.0.tgz";
    const integrity = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
    const manifest = {
      ...named,
      name: "evilpkg",
      version: "2.0.0",
      dist: { tarball: url, integrity },
    };
    const packument = {
      name: "evilpkg",
      "dist-tags": { latest: "2.0.0" },
      versions: { "2.0.0": manifest },
    };
    files.set("registry.npmjs.org/evilpkg", Buffer.from(JSON.stringify(packument)));
    files.set("registry.npmjs.org/evilpkg/-/evilpkg-2.0.0.tgz", tgz);
  }
  write(
    join(head, "package.json"),
    JSON.stringify({ name: "h", version: "1.0.0", dependencies: deps }),
  );
  write(join(head, "package-lock.json"), lock(deps));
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
  return existsSync(marker);
}

describe("S-046 AC1 (strict): the install step runs no code that a dependency spec leads to", () => {
  it("runs no prepare of a GitHub dependency named by a directory dependency's package.json", async () => {
    expect(await attempt("directory")).toBe(false);
  }, 120_000);
  it("runs no prepare of a GitHub dependency named inside a tarball dependency", async () => {
    expect(await attempt("tarball")).toBe(false);
  }, 120_000);
  it("runs no prepare of a GitHub dependency that the registry's manifest names", async () => {
    expect(await attempt("registry")).toBe(false);
  }, 120_000);
});
