// S-044: the `security_review` block in a sprint file's front matter (ADR 12, level 3). The format
// is in docs/security/sprint-reviews.md. Anything this file cannot judge fails (fail closed).
import { isMap, isNode, parseDocument, visit } from "yaml";
import { locateFrontMatter } from "../../model/frontmatter.js";
import { CheckError, isObject } from "../../security/common.js";
import { refuseHidden } from "../release/disclosure.js";
import { httpsUrl, isRealDate, onlyKeys, text } from "../release/pentest.js";

export const BLOCK = "security_review";
/** From the worst to the least; `hardening` is a finding with no weakness to use today. */
export const SEVERITIES = ["critical", "high", "medium", "low", "hardening"] as const;
/** The three parts of docs/security/threat-model.md. */
export const SURFACES = ["ci", "plugin", "harness"] as const;
const BLOCKING: readonly string[] = ["critical", "high"];

const RANGE = /^[0-9a-f]{7,40}\.\.[0-9a-f]{7,40}$/;
const FINDING_ID = /^F(0|[1-9]\d*)-[1-9]\d*$/;
const PULL = /^\/[^/]+\/[^/]+\/pull\/[1-9]\d*$/;
const MAX_FRONT_MATTER = 256 * 1024;
const PRIVATE_KEYS = ["id", "severity", "status", "exploitable"];
const PUBLIC_KEYS = [...PRIVATE_KEYS, "title", "surface", "issue"];
const FIXED_KEYS = [...PUBLIC_KEYS, "fixed_in", "fixed_sprint"];

export type Severity = (typeof SEVERITIES)[number];

export interface Finding {
  id: string;
  severity: Severity;
  exploitable: boolean;
  issue?: number;
  /** Set when, and only when, the finding is fixed. */
  fixed?: { in: string; sprint: number };
}

export interface SecurityReview {
  range: string;
  findings: Finding[];
  /** Ids of the findings that the maintainer approved carrying past the sprint. */
  carried: Set<string>;
}

/** Recorded privately until its fix merges (ADR 12, Disclosure). */
const isPrivate = (f: Finding) =>
  f.fixed === undefined && (f.exploitable || BLOCKING.includes(f.severity));

function oneOf<T extends string>(value: string, allowed: readonly T[], what: string): T {
  const found = allowed.find((a) => a === value);
  if (found === undefined) throw new CheckError(`${what} must be one of ${allowed.join(", ")}.`);
  return found;
}

function wholeNumber(value: unknown, least: number, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < least)
    throw new CheckError(`${what} must be a whole number from ${least} up.`);
  return value;
}

function parseFinding(value: unknown, index: number, sprint: number): Finding {
  const where = `Finding ${index + 1}`;
  if (!isObject(value)) throw new CheckError(`${where} is not a mapping.`);
  const id = text(value, "id", where);
  if (Number(FINDING_ID.exec(id)?.[1] ?? Number.NaN) !== sprint)
    throw new CheckError(`${where}: id must look like F${sprint}-1.`);
  const at = `Finding ${id}`;
  const severity = oneOf(text(value, "severity", at), SEVERITIES, `${at}: severity`);
  const status = oneOf(text(value, "status", at), ["open", "fixed"], `${at}: status`);
  const { exploitable } = value;
  if (typeof exploitable !== "boolean")
    throw new CheckError(`${at} needs exploitable, true or false.`);
  const finding: Finding = { id, severity, exploitable };
  if (status === "fixed") {
    onlyKeys(value, FIXED_KEYS, at);
    const link = text(value, "fixed_in", at);
    const url = httpsUrl(link);
    if (url?.host !== "github.com" || !PULL.test(url.pathname) || url.search || url.hash)
      throw new CheckError(`${at}: fixed_in must link the fixing pull request.`);
    finding.fixed = {
      in: link,
      sprint: wholeNumber(value.fixed_sprint, sprint, `${at}: fixed_sprint`),
    };
  } else if (isPrivate(finding)) {
    onlyKeys(value, PRIVATE_KEYS, `${at} is open and must stay private (ADR 12): it`);
  } else {
    onlyKeys(value, PUBLIC_KEYS, `${at} is open: it`);
  }
  if (value.title !== undefined) refuseHidden(text(value, "title", at), `${at}: title`);
  if (value.surface !== undefined) oneOf(text(value, "surface", at), SURFACES, `${at}: surface`);
  if (value.issue !== undefined) finding.issue = wholeNumber(value.issue, 1, `${at}: issue`);
  return finding;
}

/** One entry of `carried`: the maintainer's approval to close the sprint with a finding open. */
function parseCarried(value: unknown, index: number, ids: Set<string>): string {
  const where = `Entry ${index + 1} of carried`;
  if (!isObject(value)) throw new CheckError(`${where} is not a mapping.`);
  onlyKeys(value, ["id", "by", "on", "in"], where);
  const id = text(value, "id", where);
  if (!ids.has(id)) throw new CheckError(`${where}: id is not one of the findings.`);
  const at = `The approval to carry ${id}`;
  const by = text(value, "by", at);
  refuseHidden(by, `${at}: by`);
  if (!/\p{L}/u.test(by)) throw new CheckError(`${at}: by must name the person.`);
  if (!isRealDate(text(value, "on", at)))
    throw new CheckError(`${at}: on must be a real YYYY-MM-DD date.`);
  if (!httpsUrl(text(value, "in", at)))
    throw new CheckError(`${at}: in must be an https:// link to the person's own message.`);
  return id;
}

function unique(ids: string[], where: string): Set<string> {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new CheckError(`${id} is listed twice in ${where}.`);
    seen.add(id);
  }
  return seen;
}

/**
 * Reads the block from the text of sprint `sprint`'s file; undefined when the front matter has
 * none. Throws a CheckError that says what is wrong, without quoting a value.
 */
export function parseSecurityReview(source: string, sprint: number): SecurityReview | undefined {
  const range = locateFrontMatter(source);
  if (!range) throw new CheckError("The file does not start with a --- front matter block.");
  const yaml = source.slice(range.start, range.end);
  if (Buffer.byteLength(yaml) > MAX_FRONT_MATTER)
    throw new CheckError("The front matter is over 256 KiB.");
  const doc = parseDocument(yaml, { logLevel: "error" });
  const problem = [...doc.errors, ...doc.warnings][0];
  if (problem !== undefined) {
    const p = problem.linePos?.[0];
    const at = p ? ` at line ${p.line + 1}, column ${p.col}` : ""; // line 1 is the --- fence
    throw new CheckError(`The front matter is not valid YAML${at}.`);
  }
  if (!isMap(doc.contents)) throw new CheckError("The front matter is not a mapping.");
  if (!doc.has(BLOCK)) return undefined;
  // A comment could say what a private finding is about, and no reader of the block would see it.
  let marked = Boolean(doc.comment || doc.commentBefore);
  visit(doc, (_key, node) => {
    if (isNode(node) && (node.tag || node.anchor || node.comment || node.commentBefore))
      marked = true;
  });
  if (marked) throw new CheckError("The front matter may not hold a comment, an anchor or a tag.");
  let block: unknown;
  try {
    block = (doc.toJS({ maxAliasCount: 0 }) as Record<string, unknown>)[BLOCK];
  } catch {
    throw new CheckError("The front matter could not be read.");
  }
  if (!isObject(block)) throw new CheckError(`${BLOCK} is not a mapping.`);
  onlyKeys(block, ["range", "findings", "carried"], BLOCK);
  const commits = text(block, "range", BLOCK);
  if (!RANGE.test(commits))
    throw new CheckError(`${BLOCK}: range must be two commits, such as 75d1494..ecb6e55.`);
  const { findings: listed, carried = [] } = block;
  if (!Array.isArray(listed)) throw new CheckError(`${BLOCK} needs findings, a list.`);
  if (!Array.isArray(carried)) throw new CheckError(`${BLOCK}: carried must be a list.`);
  const findings = listed.map((f, i) => parseFinding(f, i, sprint));
  const ids = unique(
    findings.map((f) => f.id),
    "findings",
  );
  const approved = carried.map((c, i) => parseCarried(c, i, ids));
  return { range: commits, findings, carried: unique(approved, "carried") };
}

function line(f: Finding, carried: boolean): string {
  if (f.fixed) return `${f.id}: ${f.severity}, fixed in ${f.fixed.in} (sprint ${f.fixed.sprint})`;
  const notes = [
    ...(isPrivate(f) ? ["recorded privately"] : []),
    ...(f.issue === undefined ? [] : [`#${f.issue}`]),
    ...(carried ? ["carried with the maintainer's approval"] : []),
  ];
  return `${f.id}: ${f.severity}, open${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
}

/** Whether a sprint may close with this review, and the lines to print. */
export function judgeReview(review: SecurityReview): { ok: boolean; lines: string[] } {
  const { findings, carried, range } = review;
  const lines = findings.map((f) => line(f, carried.has(f.id)));
  const open = findings.filter((f) => !f.fixed && BLOCKING.includes(f.severity));
  const stuck = open.filter((f) => !carried.has(f.id));
  if (stuck.length > 0) {
    const ids = stuck.map((f) => `${f.id} (${f.severity})`).join(", ");
    const why = "open high or critical, and not carried with the maintainer's approval";
    return { ok: false, lines: [`${why}: ${ids}`, ...lines] };
  }
  const n = `${findings.length} finding${findings.length === 1 ? "" : "s"}`;
  const left = open.length === 0 ? "no high or critical one open" : `${open.length} carried`;
  return { ok: true, lines: [`${n} in ${range}, ${left}`, ...lines] };
}
