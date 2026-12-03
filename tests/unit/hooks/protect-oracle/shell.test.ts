import { describe, expect, it } from "vitest";
import { budget, MalformedInput } from "../../../../src/hooks/protect-oracle/errors.js";
import { parse } from "../../../../src/hooks/protect-oracle/shell.js";

const run = (text: string, cwd = "/p") => parse(text, cwd, "/h", budget(100_000, "test"));
const words = (text: string) => run(text).commands.map((c) => c.words);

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
    const writes = (text: string) => run(text).commands.flatMap((c) => c.writes);
    expect(writes("cmd > a 2>&1 >>b < c 2>/dev/null >&2")).toEqual(["a", "b", "/dev/null"]);
    expect(writes("cmd &> a; cmd >| b; cmd >& c; cmd <> d")).toEqual(["a", "b", "c", "d"]);
  });

  it("collects here-documents, here-strings and substitutions as bodies", () => {
    const s = run("cat > out <<'EOF'\nrm -rf x\nEOF\nsh <<< 'rm y'; echo $(rm z) `rm w` <(rm v)");
    expect(s.bodies).toEqual(["rm -rf x", "rm y", "rm z", "rm w", "rm v"]);
    expect(s.commands.map((c) => c.words[0])).toEqual(["cat", "sh", "echo"]);
    expect(run("cat <<-EOF\n\tx\n\tEOF\nrm y").commands.map((c) => c.words)).toEqual([
      ["cat"],
      ["rm", "y"],
    ]);
  });

  it("marks variables, substitutions and assignments in front as dynamic", () => {
    const dynamic = (text: string) => run(text).commands.map((c) => c.dynamic);
    expect(dynamic("cat a; cat $x; cat \"${y}\"; X=1 cat a; cat 'lit$'; cat $'\\x61'")).toEqual([
      false,
      true,
      true,
      true,
      false,
      true,
    ]);
  });

  it("tracks every directory cd, pushd and -C-style options can enter", () => {
    // Each directory as written (links are followed before `..` later) and as bash names it.
    expect(run("cd a && rm b; cd .. ; pushd /x; git -C sub status; env --chdir=c ls").dirs).toEqual(
      ["/p", "/p/a", "/p/a/..", "/x", "/x/sub", "/x/c"],
    );
    expect(run("cd; cd ~/y").dirs).toEqual(["/p", "/h", "/h/y"]);
    // Directories known only at run time are not tracked; the paths are checked from every one.
    expect(run("cd $X; cd ~+/a; cd ~-; cd ~0; cd /proc/self/cwd; cd /dev/fd/3").dirs).toEqual([
      "/p",
    ]);
    const cd = run("cd -P -- dir && git -C sub diff").commands;
    expect(cd.map((c) => c.operands)).toEqual([[], ["git", "diff"]]);
  });

  it("fails closed on unterminated quotes, substitutions and redirections", () => {
    for (const text of ["echo 'a", 'echo "a', "echo $(a", "echo `a", "echo >", "cat < > x"]) {
      expect(() => run(text), text).toThrow(MalformedInput);
    }
  });

  it("spends the budget per character", () => {
    expect(() => parse("x".repeat(200), "/p", "/h", budget(100, "test"))).toThrow(MalformedInput);
  });
});
