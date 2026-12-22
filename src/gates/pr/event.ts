// The pull request fields the gates read from a GitHub `pull_request` event payload.
import { readFileSync } from "node:fs";

export interface PullRequest {
  number: number | undefined;
  title: string;
  body: string;
  labels: string[];
  /** The base branch commit the event names; the gates diff from its merge base with HEAD. */
  baseSha: string;
  /** The base branch's name, when the event gives one (S-068). */
  baseRef?: string;
  /** The head commit the event names; HEAD must be this commit. */
  headSha: string;
}

/** Reads the payload at `path`; throws a short message when it is not a usable pull request. */
export function readPullRequest(path: string | undefined): PullRequest {
  if (!path) throw new Error("no event payload: set GITHUB_EVENT_PATH or pass --event");
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`cannot read the event payload: ${(err as Error).message.split("\n")[0]}`);
  }
  const pr = Object(Object(payload).pull_request);
  const bad = (what: string) => new Error(`the event is not a pull_request event: ${what}`);
  if (typeof Object(payload).pull_request !== "object") throw bad("no pull_request object");
  if (typeof pr.title !== "string") throw bad("no title");
  if (pr.body !== null && pr.body !== undefined && typeof pr.body !== "string") throw bad("body");
  const labels: unknown = pr.labels ?? [];
  if (!Array.isArray(labels) || !labels.every((l) => typeof Object(l).name === "string")) {
    throw bad("labels");
  }
  const baseSha: unknown = Object(pr.base).sha;
  if (typeof baseSha !== "string" || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(baseSha)) {
    throw bad("no base sha");
  }
  const baseRef: unknown = Object(pr.base).ref;
  const headSha: unknown = Object(pr.head).sha;
  if (typeof headSha !== "string" || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(headSha)) {
    throw bad("no head sha");
  }
  return {
    number: typeof pr.number === "number" ? pr.number : undefined,
    title: pr.title,
    body: pr.body ?? "",
    labels: labels.map((l) => Object(l).name as string),
    baseSha,
    ...(typeof baseRef === "string" && baseRef !== "" ? { baseRef } : {}),
    headSha,
  };
}
