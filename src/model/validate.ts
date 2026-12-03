import type { Problem, SprintProject } from "./load.js";

/** Finds every dependency cycle, each reported once as the ids that form it. */
export function findCycles(graph: Map<string, string[]>): string[][] {
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  const visit = (node: string) => {
    state.set(node, "visiting");
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue;
      if (state.get(next) === "visiting") {
        const cycle = stack.slice(stack.indexOf(next));
        const key = [...cycle].sort().join(",");
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, "done");
  };

  for (const node of [...graph.keys()].sort()) {
    if (!state.has(node)) visit(node);
  }
  return cycles;
}

/** Cross-file checks: duplicate ids, unknown epics, unknown dependencies and cycles. */
export function crossCheck(project: SprintProject): Problem[] {
  const problems: Problem[] = [];
  const storyIds = new Map<string, string>();
  for (const story of project.stories) {
    const other = storyIds.get(story.id);
    if (other)
      problems.push({
        file: story.file,
        field: "id",
        message: `${story.id} is also used by ${other}`,
      });
    else storyIds.set(story.id, story.file);
  }
  const epicIds = new Set(project.epics.map((e) => e.id));

  const known = (ids: { has(id: string): boolean }, id: string) =>
    ids.has(id) || project.brokenIds.has(id);

  for (const story of project.stories) {
    if (!known(epicIds, story.epic)) {
      problems.push({
        file: story.file,
        field: "epic",
        message: `${story.id} refers to unknown epic ${story.epic}`,
      });
    }
    for (const dep of story.depends_on) {
      if (!known(storyIds, dep)) {
        problems.push({
          file: story.file,
          field: "depends_on",
          message: `${story.id} depends on unknown story ${dep}`,
        });
      }
    }
  }
  for (const epic of project.epics) {
    for (const id of epic.stories) {
      if (!known(storyIds, id)) {
        problems.push({
          file: epic.file,
          field: "stories",
          message: `${epic.id} lists unknown story ${id}`,
        });
      }
    }
  }

  for (const x of project.exceptions) {
    if (!known(storyIds, x.story)) {
      problems.push({
        file: x.file,
        field: "story",
        message: `${x.id} names unknown story ${x.story}`,
      });
    }
  }

  // First occurrence wins, matching storyIds, so a duplicate id cannot rewrite the graph.
  const graph = new Map<string, string[]>();
  for (const s of project.stories) if (!graph.has(s.id)) graph.set(s.id, s.depends_on);
  for (const cycle of findCycles(graph)) {
    const first = cycle[0] ?? "";
    problems.push({
      file: storyIds.get(first) ?? project.root,
      field: "depends_on",
      message: `dependency cycle: ${[...cycle, first].join(" -> ")}`,
    });
  }
  return problems;
}
