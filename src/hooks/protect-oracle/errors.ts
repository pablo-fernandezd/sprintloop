/** Input the hook cannot inspect safely: the call is denied (fail closed). */
export class MalformedInput extends Error {
  override name = "MalformedInput";
}

/** A work budget for one inspection. Running out denies the call instead of truncating. */
export class Budget {
  constructor(
    private left: number,
    private readonly what: string,
  ) {}

  spend(amount = 1): void {
    this.left -= amount;
    if (this.left < 0) throw new MalformedInput(`${this.what} is too complex to inspect`);
  }
}
