import { relative } from "node:path";
import type { SprintProject } from "../../model/load.js";
import {
  type GitHubClient,
  type GitHubIssue,
  issueShape,
  labelShape,
  milestoneShape,
  SyncError,
} from "./client.js";
import { type Desired, desiredEpic, desiredStory, isManaged, markerOf } from "./render.js";
import { checkProjectFile, writeIssueNumber } from "./writeback.js";

export interface PushOptions {
  client: GitHubClient;
  server: string; // base URL of the web pages, for the source links in issue bodies
  dryRun: boolean;
  log: (line: string) => void;
  done: string[]; // each write as it completes, so that a failure can report them
}

interface Step {
  plan: string;
  run: () => Promise<string | undefined>; // undefined: the step logged itself
}

type Ref = { number: number; id: number };

const labelNames = (issue: GitHubIssue) =>
  issue.labels.map((l) => (typeof l === "string" ? l : l.name));
// Only issues opened by the repository's people are adopted (none given: a stub or an old API).
const trusted = (a?: string) => !a || ["OWNER", "MEMBER", "COLLABORATOR"].includes(a);
const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/** Finds the issue of an epic or story: by its `issue` field, else by the marker in its body. */
export function findIssue<T extends GitHubIssue>(
  d: Pick<Desired, "id" | "file" | "issue">,
  issues: T[],
): T | undefined {
  const where = relative(process.cwd(), d.file) || d.file;
  if (d.issue !== undefined) {
    const issue = issues.find((i) => i.number === d.issue);
    const marker = markerOf(issue?.body);
    if (issue && marker === d.id) return issue;
    const has = marker ? `carries the marker of ${marker}` : "has no spl:id marker";
    throw new SyncError(`${d.id}: issue #${d.issue} (${where}) ${issue ? has : "not found"}`);
  }
  // Two trusted issues, or only untrusted ones, with the marker: a person picks (never a duplicate).
  const marked = issues.filter((i) => markerOf(i.body) === d.id);
  const matches = marked.filter((i) => trusted(i.author_association));
  const bad = matches.length > 1 ? matches : matches.length === 0 ? marked : [];
  if (bad.length > 0) {
    const numbers = bad.map((i) => `#${i.number} (${i.author_association ?? "?"})`).join(", ");
    throw new SyncError(`${d.id}: ${numbers} carry its marker; set issue: in ${where} by hand`);
  }
  return matches[0];
}

/** Mirrors the project's epics and stories as issues; see S-015 for the rules. */
export async function pushProject(project: SprintProject, options: PushOptions): Promise<void> {
  const { client, log } = options;
  for (const item of [...project.epics, ...project.stories])
    checkProjectFile(item.file, project.root);
  const all = await client.list("/issues?state=all", issueShape);
  const issues = all.filter((i) => i.pull_request == null);
  const labels = new Set((await client.list("/labels", labelShape)).map((l) => l.name));
  const milestones = new Map(
    (await client.list("/milestones?state=all", milestoneShape)).map((m) => [m.title, m.number]),
  );
  const desired = [
    ...project.epics.map((e) => desiredEpic(e, client.repo, options.server)),
    ...project.stories.map((s) => desiredStory(s, client.repo, options.server)),
  ];
  const found = new Map(desired.map((d) => [d.id, findIssue(d, issues)]));

  // Sub-issues already linked under each existing epic issue, by child id.
  const children = new Map<string, Set<number>>();
  for (const epic of project.epics) {
    const issue = found.get(epic.id);
    if (!issue || !project.stories.some((s) => s.epic === epic.id)) continue;
    const list = await client.list(`/issues/${issue.number}/sub_issues`, issueShape);
    children.set(epic.id, new Set(list.map((i) => i.id)));
  }

  const steps: Step[] = [];
  for (const name of new Set(desired.flatMap((d) => d.labels))) {
    if (labels.has(name)) continue;
    steps.push({
      plan: `POST ${client.path("/labels")} (label ${name})`,
      run: async () => {
        await client.write("POST", "/labels", { name, color: "ededed" });
        return "";
      },
    });
  }
  for (const title of new Set(desired.flatMap((d) => (d.milestone ? [d.milestone] : [])))) {
    if (milestones.has(title)) continue;
    steps.push({
      plan: `POST ${client.path("/milestones")} (milestone ${title})`,
      run: async () => {
        const created = await client.write("POST", "/milestones", { title }, milestoneShape);
        milestones.set(title, created?.number ?? 0);
        return `-> milestone ${created?.number}`;
      },
    });
  }

  const refs = new Map<string, Ref>();
  const writeBack = (d: Desired, n: number) => {
    try {
      writeIssueNumber(d.file, project.root, n);
    } catch (err) {
      throw new SyncError(`${d.id}: writing issue: ${n} to ${d.file} failed: ${String(err)}`);
    }
  };
  const milestoneOf = (d: Desired) =>
    d.milestone === undefined ? {} : { milestone: milestones.get(d.milestone) ?? null };
  for (const d of desired) {
    const issue = found.get(d.id);
    const where = relative(process.cwd(), d.file) || d.file;
    if (!issue) {
      steps.push({
        plan: `POST ${client.path("/issues")} (create ${d.title}) and write issue: to ${where}`,
        run: async () => {
          const created = await client.write(
            "POST",
            "/issues",
            { title: d.title, body: d.body, labels: d.labels, ...milestoneOf(d) },
            issueShape,
          );
          if (!created) throw new SyncError(`${d.id}: empty answer to the create`);
          const n = created.number;
          refs.set(d.id, { number: n, id: created.id });
          options.done.push(`POST ${client.path("/issues")} -> #${n} (${d.id})`);
          log(options.done.at(-1) ?? "");
          writeBack(d, n);
          log(`issue: ${n} written to ${where}`);
          return undefined;
        },
      });
      continue;
    }
    refs.set(d.id, { number: issue.number, id: issue.id });
    const current = labelNames(issue);
    const wanted = [...current.filter((l) => !isManaged(l)), ...d.labels];
    const milestone = d.milestone === undefined ? undefined : milestones.get(d.milestone);
    const changes = [
      ...(issue.title === d.title ? [] : ["title"]),
      ...((issue.body ?? "") === d.body ? [] : ["body"]),
      ...(sameSet(current, wanted) ? [] : ["labels"]),
      ...(d.milestone === undefined ||
      (milestone !== undefined && issue.milestone?.number === milestone)
        ? []
        : ["milestone"]),
    ];
    if (changes.length > 0) {
      steps.push({
        plan: `PATCH ${client.path(`/issues/${issue.number}`)} (${d.id}: ${changes.join(", ")})`,
        run: async () => {
          const patch = {
            ...(changes.includes("title") ? { title: d.title } : {}),
            ...(changes.includes("body") ? { body: d.body } : {}),
            ...(changes.includes("labels") ? { labels: wanted } : {}),
            ...(changes.includes("milestone") ? milestoneOf(d) : {}),
          };
          await client.write("PATCH", `/issues/${issue.number}`, patch);
          return "";
        },
      });
    }
    if (d.issue === undefined) {
      steps.push({
        plan: `write issue: ${issue.number} to ${where} (adopts #${issue.number})`,
        run: async () => {
          writeBack(d, issue.number);
          return "";
        },
      });
    }
  }

  for (const d of desired) {
    if (d.parent === undefined) continue;
    const parent = d.parent;
    const parentIssue = found.get(parent);
    const child = found.get(d.id);
    if (child && children.get(parent)?.has(child.id)) continue;
    const at = parentIssue ? `${parentIssue.number}` : `<${parent}>`;
    steps.push({
      plan: `POST ${client.path(`/issues/${at}/sub_issues`)} (${d.id} under ${parent})`,
      run: async () => {
        const p = refs.get(parent);
        const c = refs.get(d.id);
        if (!p || !c) throw new SyncError(`${d.id}: issue numbers missing for the link`);
        const body = { sub_issue_id: c.id, replace_parent: true };
        await client.write("POST", `/issues/${p.number}/sub_issues`, body);
        return `-> #${c.number} under #${p.number}`;
      },
    });
  }

  if (steps.length === 0) {
    log(`Nothing to change: ${desired.length} issues in ${client.repo} are in sync.`);
    return;
  }
  for (const step of steps) {
    if (options.dryRun) {
      log(`[dry run] ${step.plan}`);
      continue;
    }
    const note = await step.run();
    if (note === undefined) continue;
    const line = note ? `${step.plan} ${note}` : step.plan;
    options.done.push(line);
    log(line);
  }
}
