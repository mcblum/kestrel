// What a definition is, in a few characters: how one computer tells whether another has read a change yet (status.ts).
import { createHash } from 'node:crypto';
import { sameServerKey, type McpDefinition, type McpServerDef } from '@kestrel/agent-contract/connect';

export const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
export const definitionKey = (def: McpServerDef | McpDefinition): string => digest(sameServerKey({ def, everyProject: true, projects: [] })).slice(0, 32);
