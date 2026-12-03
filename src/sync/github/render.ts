import { basename } from "node:path";
import type { Epic, Story } from "../../model/schema.js";

/** Label prefixes that the sync owns; any other label on an issue is left alone. */
export const MANAGED_PREFIXES = ["type:", "epic:", "risk:", "status:"] as const;

const MARKER = /^<!-- spl:id (\S+) -->(?:\r?\n|$)/;
const FOOTER =
  "_Mirrored from `.sprint/`, which is the source of truth. Edit the file, not this issue._";

/** What an epic or story issue should look like. */
export interface Desired {
  id: string;
  file: string;
  issue: number | undefined;
  title: string;
  body: string;
  labels: string[];
  /** Milestone title, or undefined when the sync leaves the milestone alone. */
  milestone: string | undefined;
  /** For a story, the id of its epic. */
  parent: string | undefined;
}

/** The id in the marker line that starts an issue body, if any. */
export function markerOf(body: string | null | undefined): string | undefined {
  return MARKER.exec(body ?? "")?.[1];
}

export const milestoneTitle = (sprint: number) => `Sprint ${sprint}`;

export const isManaged = (label: string) => MANAGED_PREFIXES.some((p) => label.startsWith(p));

function source(server: string, repo: string, kind: string, file: string): string {
  const path = `.sprint/${kind}/${basename(file)}`;
  return `source [\`${path}\`](${server}/${repo}/blob/HEAD/${path})`;
}

function body(id: string, meta: string[], text: string): string {
  return `<!-- spl:id ${id} -->\n${meta.join(" · ")}\n\n${text.trim()}\n\n---\n${FOOTER}`;
}

export function desiredEpic(epic: Epic, repo: string, server: string): Desired {
  const meta = [
    ...(epic.release ? [`Release ${epic.release}`] : []),
    ...(epic.first_sprint === undefined ? [] : [`first sprint ${epic.first_sprint}`]),
    source(server, repo, "epics", epic.file),
  ];
  return {
    id: epic.id,
    file: epic.file,
    issue: epic.issue,
    title: `${epic.id}: ${epic.title}`,
    body: body(epic.id, meta, epic.body),
    labels: ["type:epic", `epic:${epic.id}`],
    milestone: undefined,
    parent: undefined,
  };
}

export function desiredStory(story: Story, repo: string, server: string): Desired {
  const meta = [
    `Epic ${story.epic}`,
    `risk ${story.risk}`,
    `sprint ${story.sprint}`,
    ...(story.depends_on.length > 0 ? [`depends on ${story.depends_on.join(", ")}`] : []),
    source(server, repo, "stories", story.file),
  ];
  return {
    id: story.id,
    file: story.file,
    issue: story.issue,
    title: `${story.id}: ${story.title}`,
    body: body(story.id, meta, story.body),
    labels: ["type:story", `epic:${story.epic}`, `risk:${story.risk}`, `status:${story.status}`],
    milestone: milestoneTitle(story.sprint),
    parent: story.epic,
  };
}
