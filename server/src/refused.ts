/** A refusal that is returned to the caller (agent or UI) as a plain reason. */
export class Refused extends Error {
  readonly field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
  }
}
