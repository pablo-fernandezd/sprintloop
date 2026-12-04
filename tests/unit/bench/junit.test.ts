import { describe, expect, it } from "vitest";
import { allPassed, outcomeOf, parseJunit } from "../../../src/bench/junit.js";

const XML = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
  <testcase name="adds &amp; &lt;x>" time="0.1" classname="test"/>
  <testcase classname='pkg.Calc' name='single quotes &#x41;&#66;'></testcase>
  <testcase name="skips" classname="test"><skipped type="skipped" message="true"/></testcase>
  <testsuite name="grp">
    <testcase name="fails" classname="test" failure="boom">
      <failure type="testCodeFailure" message="boom">Error: boom at &lt;anonymous></failure>
    </testcase>
  </testsuite>
  <testcase name="errors" classname="test"><error message="x"/></testcase>
  <!-- <testcase name="in a comment" classname="test"/> -->
  <testcase name="output" classname="test"><system-out><![CDATA[<failure>]]></system-out></testcase>
  <testcase name="twice" classname="test"/>
  <testcase name="twice" classname="test"><failure/></testcase>
</testsuites>`;

describe("parseJunit", () => {
  const report = parseJunit(XML);

  it("builds ids from classname and name, decoding entities, in any attribute order", () => {
    expect([...report.keys()]).toEqual([
      "test::adds & <x>",
      "pkg.Calc::single quotes AB",
      "test::skips",
      "test::fails",
      "test::errors",
      "test::output",
      "test::twice",
    ]);
  });

  it("reads each outcome, and ignores comments and CDATA", () => {
    expect(outcomeOf(report, "test::adds & <x>")).toBe("passed");
    expect(outcomeOf(report, "pkg.Calc::single quotes AB")).toBe("passed");
    expect(outcomeOf(report, "test::skips")).toBe("skipped");
    expect(outcomeOf(report, "test::fails")).toBe("failed");
    expect(outcomeOf(report, "test::errors")).toBe("error");
    expect(outcomeOf(report, "test::output")).toBe("passed");
    expect(outcomeOf(report, "test::in a comment")).toBe("missing");
    expect(report.get("test::twice")).toEqual(["passed", "failed"]);
  });

  it("passes a layer only when every id passed", () => {
    expect(allPassed(report, ["test::adds & <x>", "test::output"])).toBe(true);
    expect(allPassed(report, ["test::adds & <x>", "test::skips"])).toBe(false);
    expect(allPassed(report, ["test::nowhere"])).toBe(false);
    expect(allPassed(parseJunit(""), ["test::adds & <x>"])).toBe(false);
    expect(allPassed(parseJunit("not xml"), [])).toBe(true);
  });

  it("leaves an unknown or out-of-range entity as it is", () => {
    const r = parseJunit('<testcase classname="c" name="&bogus; &#x110000;"/>');
    expect([...r.keys()]).toEqual(["c::&bogus; &#x110000;"]);
  });
});
