// Model and effort per role (S-025): the PreToolUse hook rewrites an Agent call to a plugin role
// with the model of the role's tier and the role's effort. Role to tier and effort comes from
// `roles` in `.sprint/workflow.yaml`; tier to model only from the environment.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { ROLES, type Roles, type Route, rolesSchema } from "../../model/schema.js";
import { ownedProject, shown } from "../owner.js";

/** The plugin's name: its agents are `sprintloop:<role>`. */
const PLUGIN = "sprintloop";
const AGENT_TOOLS = new Set(["Agent", "Task"]);
/** A plain model identifier: what a variable may hold (AC2). */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,99}$/;

export type Answer =
  | { kind: "none" }
  | { kind: "rewrite"; input: Record<string, unknown> }
  | { kind: "deny"; reason: string };

/** The environment variable that names a tier's model, such as `SPRINTLOOP_MODEL_LIGHT`. */
export const tierVariable = (tier: string) => `SPRINTLOOP_MODEL_${tier.toUpperCase()}`;

/** The plugin role an agent type names (`sprintloop:<role>` or `<role>`), or undefined. */
export function roleOf(agentType: unknown): string | undefined {
  if (typeof agentType !== "string") return undefined;
  const name = agentType.startsWith(`${PLUGIN}:`) ? agentType.slice(PLUGIN.length + 1) : agentType;
  return (ROLES as readonly string[]).includes(name) ? name : undefined;
}

/** The canonical path of `dir`, or undefined when it cannot be resolved (it counts as none). */
function realPath(dir: string): string | undefined {
  try {
    return realpathSync.native(dir);
  } catch {
    return undefined;
  }
}

/**
 * The nearest folder at or above `start` that holds a `.sprint/` the user or root owns, as its
 * canonical path, checked again there so that the roles are read from the folder checked.
 */
export function findRoot(start: string): string | undefined {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const real = ownedProject(dir) ? realPath(dir) : undefined;
    if (real !== undefined && ownedProject(real)) return real;
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * The `roles` of `<root>/.sprint/workflow.yaml`: empty when there is no file or no `roles`.
 * Throws when the file cannot be read or `roles` is invalid.
 */
export function readRoles(root: string): Roles {
  const file = join(root, ".sprint", "workflow.yaml");
  if (!existsSync(file)) return {};
  if (!statSync(file).isFile()) throw new Error(`${file} is not a regular file`);
  const data = parse(readFileSync(file, "utf8"), { logLevel: "error" }) as {
    roles?: unknown;
  } | null;
  if (data === null || typeof data !== "object" || data.roles === undefined) return {};
  const result = rolesSchema.safeParse(data.roles);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`${file}: roles.${issue?.path.join(".") ?? ""}: ${issue?.message}`);
  }
  return result.data;
}

/** What the routing sets for `route`: `model` from the tier's variable, `effort`; may throw. */
export function routeFields(route: Route, env: NodeJS.ProcessEnv): Record<string, string> {
  const fields: Record<string, string> = {};
  if (route.tier !== "inherit") {
    const name = tierVariable(route.tier);
    const value = env[name] ?? "";
    // Unset or empty inherits; white space, alone or around a name, fails closed.
    if (value !== "") {
      if (!MODEL_ID.test(value)) throw new Error(`${name} is not a plain model identifier`);
      fields.model = value;
    }
  }
  if (route.effort !== "inherit") fields.effort = route.effort;
  return fields;
}

/** The routing's answer to one PreToolUse input. */
export function routeCall(input: Record<string, unknown>, env = process.env): Answer {
  const toolInput = input.tool_input;
  if (!AGENT_TOOLS.has(String(input.tool_name)) || toolInput === null) return { kind: "none" };
  if (typeof toolInput !== "object" || Array.isArray(toolInput)) return { kind: "none" };
  const role = roleOf((toolInput as Record<string, unknown>).subagent_type);
  if (role === undefined) return { kind: "none" };
  try {
    const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
    const root = findRoot(env.CLAUDE_PROJECT_DIR || cwd);
    const route = root === undefined ? undefined : readRoles(root)[role as keyof Roles];
    const fields = route === undefined ? {} : routeFields(route, env);
    if (Object.keys(fields).length === 0) return { kind: "none" };
    return { kind: "rewrite", input: { ...toolInput, ...fields } };
  } catch (err) {
    const reason = `Sprintloop model routing denied the call to ${role} (fail closed): ${shown((err as Error).message)}`;
    return { kind: "deny", reason };
  }
}
