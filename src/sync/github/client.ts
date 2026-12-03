import { z } from "zod";

/** An error that stops a sync. Its message never contains the token. */
export class SyncError extends Error {}

const PER_PAGE = 100;
const MAX_PAGES = 500;
const MAX_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const issueShape = z.object({
  id: z.number().int(),
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().optional(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
  milestone: z.object({ number: z.number().int() }).nullable().optional(),
  pull_request: z.unknown().optional(),
});
export type GitHubIssue = z.infer<typeof issueShape>;
export const labelShape = z.object({ name: z.string() });
export const milestoneShape = z.object({ number: z.number().int(), title: z.string() });

/** Checks `owner/name`, so that it cannot change the path of a request. */
export function checkRepo(repo: string): string {
  const [owner, name] = repo.split("/");
  if (!REPO.test(repo) || [owner, name].some((part) => part === "." || part === "..")) {
    throw new SyncError(`invalid repository "${repo}": expected owner/name`);
  }
  return repo;
}

/** Checks the API base URL and drops trailing slashes. */
export function checkBaseUrl(base: string): string {
  const url = URL.parse(base);
  if (!url) throw new SyncError(`GITHUB_API_URL is not a URL: ${base}`);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.test(url.hostname))) {
    throw new SyncError(`GITHUB_API_URL must be https (http only for loopback): ${base}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new SyncError("GITHUB_API_URL must not carry credentials, a query or a fragment");
  }
  return url.href.replace(/\/+$/, "");
}

/** A small GitHub REST client over `fetch`, scoped to one repository. */
export class GitHubClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    readonly repo: string,
  ) {}

  /** The API path of `suffix` in this repository. */
  path(suffix: string): string {
    return `/repos/${this.repo}${suffix}`;
  }

  /** Replaces the token in `text`, for any message that leaves the process. */
  mask(text: string): string {
    const forms = [this.token, encodeURIComponent(this.token)].filter((f) => f.length > 0);
    return forms.reduce((out, form) => out.split(form).join("***"), text);
  }

  async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const where = `${method} ${path}`;
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${this.token}`,
          "user-agent": "sprintloop",
          "x-github-api-version": "2022-11-28",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) {
        throw new Error("too large", { cause: { code: `more than ${MAX_BYTES} bytes` } });
      }
      text = await response.text();
    } catch (err) {
      const e = err as Error & { cause?: { code?: unknown } };
      const reason = typeof e.cause?.code === "string" ? e.cause.code : e.name;
      throw new SyncError(`${where}: request failed (${reason}); a write may have been sent`);
    }
    if (!response.ok) {
      let detail = "";
      try {
        const message = (JSON.parse(text) as { message?: unknown } | null)?.message;
        if (typeof message === "string") detail = `: ${message}`;
      } catch {
        // The status alone is reported.
      }
      throw new SyncError(this.mask(`${where}: HTTP ${response.status}${detail}`));
    }
    try {
      return text === "" ? null : (JSON.parse(text) as unknown);
    } catch {
      throw new SyncError(`${where}: malformed JSON in the answer (a write's outcome is unknown)`);
    }
  }

  /** Reads every page of a list, `per_page=100&page=N`, and checks each item. */
  async list<T>(suffix: string, shape: z.ZodType<T>): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const separator = suffix.includes("?") ? "&" : "?";
      const path = this.path(`${suffix}${separator}per_page=${PER_PAGE}&page=${page}`);
      const result = z.array(shape).safeParse(await this.request("GET", path));
      if (!result.success) throw new SyncError(`GET ${path}: unexpected response`);
      items.push(...result.data);
      if (result.data.length < PER_PAGE) return items;
    }
    throw new SyncError(`GET ${this.path(suffix)}: more than ${MAX_PAGES} pages`);
  }

  /** Sends a write and checks the answer's shape when one is given. */
  async write<T>(method: string, suffix: string, body: unknown, shape?: z.ZodType<T>) {
    const path = this.path(suffix);
    const answer = await this.request(method, path, body);
    if (!shape) return undefined;
    const result = shape.safeParse(answer);
    if (!result.success)
      throw new SyncError(`${method} ${path}: sent, unexpected answer, outcome unknown`);
    return result.data;
  }
}
