// What a definition is, in a few characters: how one computer tells whether another has read a change yet (status.ts).
import { createHash } from 'node:crypto';
import { projectScopes, sameServerKey, type McpDefinition, type McpRecord, type McpServerDef } from '@kestrel/agent-contract/connect';

export const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
export const definitionKey = (def: McpServerDef | McpDefinition): string => digest(sameServerKey({ def, everyProject: true, projects: [] })).slice(0, 32);
/** The projects a record is for, in as few characters: the same on every computer that has read the same change. */
export const projectsKey = (record: Pick<McpRecord, 'everyProject' | 'projects'>, desk: string): string => digest(JSON.stringify(projectScopes(record, desk))).slice(0, 32);
/** A server as it was shown, its definition and its projects: what settling its copies is done for, here and on every other computer. */
export const pinOf = (record: McpRecord, desk: string): string => digest(`${definitionKey(record.def)} ${projectsKey(record, desk)}`).slice(0, 32);
