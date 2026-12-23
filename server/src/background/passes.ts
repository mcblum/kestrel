// Whether a pass that began after now went through. A runner (runner.ts) logs a pass that failed and resolves either way,
// and a request made during a pass is answered by the pass under way, which may have read before it: enough for what is
// drawn, not for a decision taken on what the account says now.
export class Passes {
  private begun = 0;
  private through = 0;

  /** At the start of a pass; what it answers is called at its end, only when it read and wrote all it should. */
  begin(): () => void {
    const pass = ++this.begun;
    return () => { this.through = Math.max(this.through, pass); };
  }

  /** Asks for a pass with `run` and says whether one that began after this call went through. */
  async fresh(run: () => Promise<void>): Promise<boolean> {
    const asked = this.begun;
    // The first may be answered by the pass under way; the second is then the one queued after it.
    for (let tries = 0; tries < 2 && this.through <= asked; tries++) await run();
    return this.through > asked;
  }
}
