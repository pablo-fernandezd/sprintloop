import { describe, expect, it } from "vitest";
import { BudgetExceeded, budget } from "../../../../src/hooks/protect-oracle/errors.js";
import { parse, unknown } from "../../../../src/hooks/protect-oracle/shell.js";

const run = (text: string) => parse(text, budget(100_000, "test"));
const words = (text: string) => run(text).map((c) => c.words);
const dynamic = (text: string) => run(text).map((c) => c.dynamic);

describe("parse", () => {
  it("keeps quoted words whole and splits command lists", () => {
    expect(words(`echo "a b" 'c;d' e\\ f; ls | wc -l && true || (false)`)).toEqual([
      ["echo", "a b", "c;d", "e f"],
      ["ls"],
      ["wc", "-l"],
      ["true"],
      ["false"],
    ]);
  });

  it("skips comments and leading shell keywords", () => {
    expect(words("ls # rm x\nif true; then cat a; fi")).toEqual([["ls"], ["true"], ["cat", "a"]]);
  });

  it("reads write redirections but not input or descriptor duplication", () => {
    const writes = (text: string) => run(text).flatMap((c) => c.writes);
    expect(writes("cmd > a 2>&1 >>b < c 2>/dev/null >&2")).toEqual(["a", "b", "/dev/null"]);
    expect(writes("cmd &> a; cmd >| b; cmd >& c; cmd <> d")).toEqual(["a", "b", "c", "d"]);
  });

  it("reads here-document lines and substitutions as commands of their own", () => {
    expect(words("cat > out <<'EOF'\nrm -rf x\nEOF")).toEqual([
      ["cat"],
      ["rm", "-rf", "x"],
      ["EOF"],
    ]);
    expect(words("echo $(rm z)")).toEqual([
      ["echo", "$"],
      ["rm", "z"],
    ]);
  });

  it("marks variables, substitutions, assignments in front and unreadable text as dynamic", () => {
    expect(dynamic("cat a; cat $x; cat \"${y}\"; X=1 cat a; cat 'lit$'; cat $'\\x61'")).toEqual([
      false,
      true,
      true,
      true,
      false,
      true,
    ]);
    expect(dynamic('cat "a\\"b"; cat `x`; cat <(x); ((x <<1))')).toContain(true);
    for (const text of ["echo 'a", 'echo "a', "echo >", "cat < > x"]) {
      expect(dynamic(text), text).toEqual([true]);
    }
  });

  it("reads no comment inside an extglob pattern, nor right after it (S-078)", () => {
    expect(words("echo @(#|x); rm a")).toContainEqual(["rm", "a"]);
    expect(words("echo a+(x|#y (z) #w); rm a")).toContainEqual(["rm", "a"]);
    expect(words("echo !(x)#; rm a")).toContainEqual(["rm", "a"]);
    expect(words("echo @(x) # y; rm a")).not.toContainEqual(["rm", "a"]);
    expect(words("(echo x) # y; rm a")).toEqual([["echo", "x"]]);
    expect(words("a=(1 # it's\n2); rm a")).toContainEqual(["rm", "a"]);
    expect(dynamic("echo @(x)")).toContain(true);
    expect(dynamic("echo x; (ls)")).toEqual([false, false]);
  });

  it("spends the budget per character", () => {
    expect(() => parse("x".repeat(200), budget(100, "test"))).toThrow(BudgetExceeded);
  });
});

describe("unknown", () => {
  it("names paths that depend on run-time state", () => {
    for (const path of [
      "~+/a",
      "~-",
      "~2/a",
      "~user/a",
      "/proc/self/cwd",
      "//dev/fd/3",
      "/dev/stdout",
    ]) {
      expect(unknown(path), path).toBe(true);
    }
    for (const path of ["~/a", "~", "/tmp/x", "a/~+/b", "/dev/null"]) {
      expect(unknown(path), path).toBe(false);
    }
  });
});
