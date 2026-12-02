/** Input the hook cannot inspect safely: the call is denied (fail closed). */
export class MalformedInput extends Error {
  override name = "MalformedInput";
}

/** A budget ran out: the call is too complex to inspect, so it is denied when it matters. */
export class BudgetExceeded extends MalformedInput {}

/** Time the hook may spend on one call before it denies (Claude Code's own timeout is longer). */
export const DEADLINE_MS = 5000;
let deadline = Number.POSITIVE_INFINITY;

export function startDeadline(ms = DEADLINE_MS): void {
  deadline = Date.now() + ms;
}

/** Throws BudgetExceeded once the call's time budget is spent. */
export function checkDeadline(): void {
  if (Date.now() > deadline) throw new BudgetExceeded("the call took too long to inspect");
}

/** A work budget for one inspection. Running out denies the call instead of truncating. */
export class Budget {
  constructor(
    private left: number,
    private readonly what: string,
  ) {}

  spend(amount = 1): void {
    this.left -= amount;
    if ((this.left & 63) === 0) checkDeadline();
    if (this.left < 0) throw new BudgetExceeded(`${this.what} is too complex to inspect`);
  }
}
