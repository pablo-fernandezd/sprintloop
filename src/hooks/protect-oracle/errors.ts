/** Input the hook cannot inspect safely: the call is denied (fail closed). */
export class MalformedInput extends Error {
  override name = "MalformedInput";
}

/** A budget ran out: the call is too complex to inspect, so it is denied when it matters. */
export class BudgetExceeded extends MalformedInput {}

/** A work budget for one inspection. Running out denies the call instead of truncating. */
export class Budget {
  constructor(
    private left: number,
    private readonly what: string,
  ) {}

  spend(amount = 1): void {
    this.left -= amount;
    if (this.left < 0) throw new BudgetExceeded(`${this.what} is too complex to inspect`);
  }
}
