// A fake of what the workflow runner asks of the rest of Kestrel (runner.ts `WorkflowHost`), for the runner's and the
// tools' tests: it records what was asked and answers as a test sets it up.
import type { StageDoes } from '@kestrel/agent-contract/shared/workflow';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { WorkflowHost, HandedClaims } from './runner.ts';

export class FakeHost implements WorkflowHost {
  t = 1_000;
  started: { lead: string; does: StageDoes; title: string; id: string }[] = [];
  turns: { session: string; text: string }[] = [];
  /** Each started stage's brief, by its session. */
  briefs = new Map<string, string>();
  commands: string[] = [];
  exits: number[] = [];
  gates: string[] = [];
  closed: string[] = [];
  told: string[] = [];
  claims = new Map<string, HandedClaims>();
  now = () => this.t;
  machine = () => 'm1';
  leadOf = async () => ({ project: 'p1', repositories: ['example.com/app'] });
  startStage = async (lead: string, stage: { does: StageDoes; brief: string; title: string }, started: (id: string) => void) => {
    const id = `s${this.started.length + 1}`;
    started(id);
    this.started.push({ lead, does: stage.does, title: stage.title, id });
    this.briefs.set(id, stage.brief);
    return id;
  };
  leads: { project: string; does: StageDoes; readOnly: boolean; id: string }[] = [];
  projects = new Map<string, string>([['example.com/app', 'p1']]);
  startLead = async (project: string, stage: { does: StageDoes; brief: string; title: string; readOnly: boolean }, started: (id: string) => void) => {
    const id = `lead${this.leads.length + 1}`;
    started(id);
    this.leads.push({ project, does: stage.does, readOnly: stage.readOnly, id });
    return id;
  };
  projectFor = async (repository: string) => this.projects.get(repository) ?? null;
  sendTurn = async (session: string, text: string) => void this.turns.push({ session, text });
  stopTurn = async () => undefined;
  working = () => false;
  folderOf = async () => '/work/tree';
  runCommand = async (_cwd: string, command: string) => {
    this.commands.push(command);
    return { code: this.exits.shift() ?? 0, output: '' };
  };
  raiseGate = async (_w: Run, stage: string) => void this.gates.push(stage);
  /** The runs that asked for their options, in order. */
  optionAsks: string[] = [];
  raiseOptions = async (w: Run) => void this.optionAsks.push(w.id);
  closeGates = async (_w: Run, line: string) => void this.closed.push(line);
  /** Set by a test of a restart: whether a waiting run's card is open. Absent, the host cannot say. */
  hasAskCard?: (run: Run) => Promise<boolean>;
  tellLead = async (_w: Run, text: string) => void this.told.push(text);
  takeClaims = (id: string) => {
    const c = this.claims.get(id) ?? null;
    this.claims.delete(id);
    return c;
  };
  isVerify = async (does: StageDoes) => 'agent' in does;
  /** What a stage's session waits on the user for when its turn ends, by session (the one rule's answer). */
  asks = new Map<string, string>();
  askOf = async (id: string) => this.asks.get(id) ?? null;
  /** Design stages whose turn shows a design card, by session; and the verify cards raised, with where they went. */
  designs = new Map<string, string | { line: string; drawings?: { total: number; revised: number } }>();
  showDesign = async (id: string) => {
    const d = this.designs.get(id);
    return d === undefined ? null : typeof d === 'string' ? { line: d } : d;
  };
  shown: { session: string; author: string | null; went: string | null }[] = [];
  showClaims = async (session: string, claims: HandedClaims, author: string | null, went: string | null) => {
    this.shown.push({ session, author, went });
    return `${claims.claims.filter((c) => c.result === 'fails').length} claims failed`;
  };
}
