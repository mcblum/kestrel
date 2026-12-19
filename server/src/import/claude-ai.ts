// claude.ai's chats and Projects, brought in from the export (docs/designs/import.md, sections 7 and 8),
// as parts of the one import (imports.ts): what the picked zips hold, listed for the page; a chat in as
// an imported session of agent `claude` with no project, its pasted text kept as files of the session;
// a Claude Project into a new project or merged into a registered one by the one plan
// (shared/claude-project-merge.ts); and Undo of exactly what a Project brought.
import { createHash, randomUUID } from 'node:crypto';
import type { AttachmentStore } from '../attachments/store.ts';
import type { Attachment, ChatMessage, ImportedCard, Session } from '@kestrel/agent-contract/model';
import type { ProjectFileStore } from '../project-material/files.ts';
import { createProject } from '../project-store.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import type { StoredDetail } from '../persistence/types.ts';
import { CLAUDE_AI_ORIGIN, offeredProjects, type ClaudeChat, type ClaudeExportAnswer, type ClaudeProject } from '@kestrel/agent-contract/shared/claude-ai-export';
import { claudeProjectMerge, newProjectName, type MergeFile, type MergePlan } from '../shared/claude-project-merge.ts';
import { claudeChatImport, type TimedAction } from '@kestrel/agent-contract/shared/imported-conversation';
import { applyToTranscript } from '../transcript.ts';
import type { Workspace } from '../workspace.ts';
import { IMPORTED_CARD_ID } from './imports.ts';
import type { ClaudeExport } from './claude-ai-zip.ts';

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const mergeFile = (name: string, text: string): MergeFile => ({ name, size: Buffer.byteLength(text, 'utf8'), sha256: sha256(text) });

/** What the page lists of a read export: chats newest first, each with the session it was imported as; the Projects offered. */
export function exportAnswer(read: ClaudeExport, importedAs: ReadonlyMap<string, string>): ClaudeExportAnswer {
  return {
    files: read.files,
    chats: read.chats.map((c) => ({ id: c.id, title: chatTitle(c), summary: c.summary, createdAt: c.createdAt, updatedAt: c.updatedAt, messages: c.messages.length, importedAs: importedAs.get(c.id) ?? null })).sort((a, b) => b.updatedAt - a.updatedAt),
    projects: offeredProjects(read.projects).map((p) => ({ id: p.id, name: p.name, description: p.description, instructions: p.instructions, docs: p.docs.map((d) => mergeFile(d.name, d.content)), createdAt: p.createdAt, updatedAt: p.updatedAt })),
    refused: read.refused.map((r) => ({ file: r.file, reason: r.chat?.title ? `“${r.chat.title}”: ${r.reason}` : r.reason })),
  };
}

/** A chat's title: its name, else its summary's start, else "Untitled chat". */
export const chatTitle = (chat: Pick<ClaudeChat, 'title' | 'summary'>): string => chat.title || chat.summary.split('\n')[0]!.slice(0, 80).trim() || 'Untitled chat';

/**
 * A chat's stored conversation (design section 8): each action at its own time (the user's messages carry
 * when they were sent and when their turn ended), the pasted files on the message they came with, and the
 * import card last.
 */
export function chatMessages(timed: readonly TimedAction[], files: ReadonlyMap<string, Attachment[]>, card: ImportedCard): ChatMessage[] {
  let messages: ChatMessage[] = [];
  let turn = -1;
  for (const { action, at } of timed) {
    const withFiles = action.type === 'user' && files.get(action.id)?.length ? { ...action, attachments: files.get(action.id)! } : action;
    messages = applyToTranscript(messages, withFiles, '', action.type === 'user' ? at : undefined).messages;
    if (action.type === 'user') turn = messages.length - 1;
    else if (turn >= 0 && action.type !== 'settled') messages = messages.map((m, i) => (i === turn ? { ...m, turnEndedAt: at } : m));
  }
  return applyToTranscript(messages, { type: 'card', id: IMPORTED_CARD_ID, imported: card }, '').messages;
}

export interface ChatDeps {
  workspace: Workspace;
  attachments?: AttachmentStore;
}

/** One chat in, as an imported session of agent `claude` with no project (Matt, 2026-11-28). Null when it is in already. */
export async function addChat(deps: ChatDeps, runId: string, chat: ClaudeChat, at: number): Promise<Session | null> {
  const id = randomUUID();
  const mapped = claudeChatImport(chat);
  // Pasted text is kept as files of the session, on the message it was pasted into.
  const files = new Map<string, Attachment[]>();
  if (mapped.pasted.length > 0 && deps.attachments) {
    const draftId = `import-${id}`;
    for (const p of mapped.pasted) {
      const saved = deps.attachments.saveDraft(draftId, { name: p.name, mediaType: 'text/plain' }, Buffer.from(p.text, 'utf8'));
      files.set(p.actionId, [...(files.get(p.actionId) ?? []), saved]);
    }
    deps.attachments.claim(id, { draftId, ids: [...files.values()].flat().map((a) => a.id) });
  }
  const { pictures, files: uploads, versions } = mapped.notCarried;
  const card: ImportedCard = { origin: CLAUDE_AI_ORIGIN, importedAt: at, startedAt: chat.createdAt, ...(pictures + uploads + versions > 0 ? { notCarried: mapped.notCarried } : {}) };
  const detail: StoredDetail = { messages: chatMessages(mapped.actions, files, card), files: [], agentOutput: '', kestrelTools: 'unknown' };
  try {
    const session = await deps.workspace.addImported({
      id,
      agent: 'claude',
      title: chatTitle(chat),
      startedIn: null,
      startedFolderId: null,
      createdAt: chat.createdAt,
      lastActivityAt: chat.updatedAt,
      importedFrom: { origin: CLAUDE_AI_ORIGIN, id: chat.id, at, importId: runId },
      archived: false,
      detail,
    });
    if (!session) deps.attachments?.removeSession(id);
    return session;
  } catch (error) {
    deps.attachments?.removeSession(id);
    throw error;
  }
}

// ---- Claude Projects --------------------------------------------------------------------------

export interface ProjectDeps {
  workspace: Workspace;
  projectFiles: ProjectFileStore;
}

/** What a Claude Project brought into a project, so Undo takes back exactly that (design section 7). */
export interface ProjectBrought {
  projectId: string;
  name: string;
  /** The import made the project: Undo keeps it (Matt, 2026-11-28). */
  made: boolean;
  fileIds: string[];
  /** The instructions it set or added to: what they were before, and what they were after. */
  instructions: { before: string | null; after: string } | null;
}

/** The plan for a Claude Project going into `projectId`, from what that project has now. */
export async function planFor(deps: ProjectDeps, project: ClaudeProject, projectId: string, projectName?: string): Promise<MergePlan> {
  const material = deps.workspace.projectMaterial;
  const [instructions, files] = await Promise.all([material.instructions(projectId), material.files(projectId)]);
  const docs = project.docs.map((d) => mergeFile(d.name, d.content));
  return claudeProjectMerge({ name: project.name, instructions: project.instructions, docs }, { ...(projectName ? { name: projectName } : {}), instructions: instructions?.text ?? null, files }, (text) => mergeFile('', text));
}

/**
 * A Claude Project in: into a new project with no folder (`into` null; its name, " (Claude)" after it
 * when that is in use) or merged into a registered one, by the plan. A Project brings no chats. What
 * could not be added is said in `notAdded`; what was added is answered for Undo.
 */
export async function addProject(deps: ProjectDeps, project: ClaudeProject, into: string | null): Promise<{ brought: ProjectBrought; notAdded: string[] }> {
  const state = await deps.workspace.state();
  const target = into === null ? await createProject(deps.workspace, { name: newProjectName(project.name, state.projects), folders: [] }) : state.projects.find((p) => p.id === into);
  if (!target) throw new Refused(`No such project to bring “${project.name}” into. Choose another, or New project.`);
  const brought: ProjectBrought = { projectId: target.id, name: target.name, made: into === null, fileIds: [], instructions: null };
  try {
    const plan = await planFor(deps, project, target.id, target.name);
    const content = new Map(project.docs.map((d) => [d.name, d.content]));
    const step = plan.instructions;
    if (step.kind === 'file') content.set(step.name, step.text);
    const notAdded = plan.files.filter((f) => f.action === 'no-room' || f.action === 'refused').map((f) => f.from);
    for (const file of plan.files.filter((f) => f.action === 'add' || f.action === 'renamed')) {
      const added = await deps.projectFiles.add(target.id, { name: file.name, bytes: Buffer.from(content.get(file.from) ?? '', 'utf8') }).catch(() => null);
      if (added) brought.fileIds.push(added.id);
      else notAdded.push(file.from);
    }
    if (step.kind === 'set' || step.kind === 'append') {
      const before = (await deps.workspace.projectMaterial.instructions(target.id))?.text ?? null;
      await deps.workspace.projectMaterial.setInstructions(target.id, step.text);
      brought.instructions = { before, after: step.text };
    }
    return { brought, notAdded };
  } catch (error) {
    // Part-way: take back what it added, so a failed Project leaves nothing half-merged.
    await undoProject(deps, brought);
    throw error;
  }
}

/**
 * Undo of what a Claude Project brought: the files it added, and the instructions it set or added to,
 * when the user has not edited them since (answers false when they have, and leaves them). A project the
 * import made is kept (Matt, 2026-11-28).
 */
export async function undoProject(deps: ProjectDeps, brought: ProjectBrought): Promise<{ instructionsKept: boolean }> {
  for (const id of brought.fileIds) await deps.projectFiles.remove(brought.projectId, id).catch(() => undefined);
  if (!brought.instructions) return { instructionsKept: false };
  const now = (await deps.workspace.projectMaterial.instructions(brought.projectId).catch(() => null))?.text ?? null;
  if (now !== brought.instructions.after) return { instructionsKept: true };
  await deps.workspace.projectMaterial.setInstructions(brought.projectId, brought.instructions.before ?? '');
  return { instructionsKept: false };
}

