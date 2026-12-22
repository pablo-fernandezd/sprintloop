/** Input the hook cannot inspect safely: the call is denied (fail closed). */
export class MalformedInput extends Error {
  override name = "MalformedInput";
}
/** A budget ran out: the call is too complex to inspect, so it is denied when it matters. */
export class BudgetExceeded extends MalformedInput {}

/** Time the hook may spend on one call (5 s) before it denies; Claude Code's timeout is longer. */
let deadline = Number.POSITIVE_INFINITY;
/** When every inspection ends, however late it began (S-086): an input that came late leaves less. */
let latest = Number.POSITIVE_INFINITY;
export const endBy = (ms: number) => {
  latest = ms;
};
export const startDeadline = (ms = 5000) => {
  deadline = Math.min(Date.now() + ms, latest);
};
export function checkDeadline(): void {
  if (Date.now() > deadline) throw new BudgetExceeded("the call took too long to inspect");
}

/** A work budget for one inspection: running out denies the call instead of truncating. */
export type Spend = (amount?: number) => void;
export function budget(left: number, what: string): Spend {
  return (amount = 1) => {
    left -= amount;
    checkDeadline();
    if (left < 0) throw new BudgetExceeded(`${what} is too complex to inspect`);
  };
}
