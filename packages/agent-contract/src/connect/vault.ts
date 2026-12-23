import { z } from 'zod';

export const vaultId = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
export const vaultRevision = z.number().int().safe().nonnegative();
export const vaultValue = z.string().min(1).max(16_384);
export const vaultAccess = z.array(vaultId).max(128);
const projectId = z.union([vaultId, z.string().regex(/^account\|[^/\s|]+\/[^\s|]+$/).max(508),
  z.string().regex(/^machine\|[A-Za-z0-9._:-]{1,200}\|[A-Za-z0-9._:-]{1,200}$/)]);
const vaultProjects = z.array(projectId).max(128).transform((ids) => [...new Set(ids)].sort());
export const VAULT_AGENT_ACCESS = ['never', 'any', 'projects', 'approval'] as const;
export type VaultAgentAccess = (typeof VAULT_AGENT_ACCESS)[number];
const agentAccess = z.enum(VAULT_AGENT_ACCESS);
const displayName = z.string().trim().min(1).max(100);
const description = z.string().trim().min(1).max(500);
const details = z.strictObject({
  name: z.string().trim().min(1).max(100),
  format: z.enum(['Text', 'JSON', 'YAML']),
});
const create = details.extend({
  value: vaultValue,
});
const legacyScope = { project: vaultId.nullable() };
const projectScope = { projects: vaultProjects };
const projectsOf = <T extends { project: string | null }>({ project, ...record }: T) =>
  ({ ...record, projects: project === null ? [] : [project], agentAccess: 'never' as const, displayName: undefined, description: undefined });
const metadata = { agentAccess: agentAccess.default('never'), displayName: displayName.optional(), description: description.optional() };
export const vaultCreate = z.union([create.extend({ ...projectScope, ...metadata }), create.extend(legacyScope).transform(projectsOf)]);
const accessChange = z.strictObject({ revision: vaultRevision, access: vaultAccess, projects: vaultProjects.optional(), agentAccess: agentAccess.optional() });
const editChange = z.strictObject({
  revision: vaultRevision,
  edit: z.strictObject({
    name: details.shape.name.optional(),
    displayName: displayName.nullable().optional(),
    description: description.nullable().optional(),
    replacement: create.omit({ name: true }).optional(),
    agentAccess: agentAccess.optional(),
  }).refine((edit) => Object.values(edit).some((value) => value !== undefined)),
});
/**
 * A new value and the computers that may read it, in one write at the source: a credential handed to more computers is
 * the one just entered, never the one before it (a notification channel's secret, notify-channels/service.ts).
 */
const rotateChange = z.strictObject({
  revision: vaultRevision,
  rotate: z.strictObject({ replacement: create.omit({ name: true }), access: vaultAccess }),
});
export const vaultChange = z.union([accessChange, editChange, rotateChange]);
const item = details.extend({
  id: vaultId, revision: vaultRevision, access: vaultAccess,
});
export const vaultItem = z.union([item.extend({ ...projectScope, ...metadata }), item.extend(legacyScope).transform(projectsOf)]);
export type VaultItem = z.infer<typeof vaultItem>;
export const vaultPoll = z.union([
  z.strictObject({ inventory: z.union([z.literal(true), z.literal('projects')]) }),
  z.strictObject({ id: vaultId, revision: vaultRevision }),
  z.strictObject({ id: vaultId, revision: vaultRevision, remove: z.literal(true) }),
  accessChange.extend({ id: vaultId }),
  editChange.extend({ id: vaultId }),
  rotateChange.extend({ id: vaultId }),
]);
export type VaultPoll = z.infer<typeof vaultPoll>;
export const vaultEntry = z.strictObject({ item: vaultItem, value: vaultValue.nullable() });
export const vaultInventory = z.array(vaultItem).max(128);
