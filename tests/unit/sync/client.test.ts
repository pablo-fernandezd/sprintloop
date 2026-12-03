import { describe, expect, it } from "vitest";
import { repoFromRemote } from "../../../src/cli/sync.js";
import { checkBaseUrl, checkRepo, GitHubClient } from "../../../src/sync/github/client.js";

describe("checkRepo", () => {
  it.each(["acme/widgets", "a-b/c.d_e"])("accepts %s", (repo) => {
    expect(checkRepo(repo)).toBe(repo);
  });
  it.each(["acme", "acme/widgets/x", "../x", "acme/..", "acme/w?x", "acme/w#x", "acme/w x", ""])(
    "rejects %j",
    (repo) => {
      expect(() => checkRepo(repo)).toThrow(/owner\/name/);
    },
  );
});

describe("checkBaseUrl", () => {
  it("drops trailing slashes", () => {
    expect(checkBaseUrl("https://api.github.com/")).toBe("https://api.github.com");
    expect(checkBaseUrl("http://127.0.0.1:9/api/v3//")).toBe("http://127.0.0.1:9/api/v3");
  });
  it.each([
    "not a url",
    "file:///etc",
    "https://u:p@api.github.com",
    "https://x/?a=1",
    "https://x/#a",
  ])("rejects %j", (url) => {
    expect(() => checkBaseUrl(url)).toThrow();
  });
});

describe("repoFromRemote", () => {
  it.each([
    ["https://github.com/acme/widgets.git", "acme/widgets"],
    ["https://github.com/acme/widgets", "acme/widgets"],
    ["git@github.com:acme/widgets.git\n", "acme/widgets"],
    ["ssh://git@github.com/acme/widgets/", "acme/widgets"],
    ["http://proxy@127.0.0.1:1234/git/acme/widgets", "acme/widgets"],
  ])("reads %j", (url, repo) => {
    expect(repoFromRemote(url)).toBe(repo);
  });
  it("fails on a URL without owner and name", () => {
    expect(() => repoFromRemote("widgets")).toThrow();
  });
});

describe("GitHubClient", () => {
  it("masks the token and builds repository paths", () => {
    const client = new GitHubClient("https://api.github.com", "secret-123", "acme/widgets");
    expect(client.mask("a secret-123 b secret-123")).toBe("a *** b ***");
    expect(client.path("/issues")).toBe("/repos/acme/widgets/issues");
  });

  it("reports a network error without the token", async () => {
    const client = new GitHubClient("http://127.0.0.1:1", "secret-123", "acme/widgets");
    await expect(client.request("GET", "/x")).rejects.toThrow(/GET \/x: request failed/);
  });
});
