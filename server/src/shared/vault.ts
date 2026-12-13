import { z } from 'zod';

export const vaultId = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
export const vaultRevision = z.number().int().safe().nonnegative();
export const vaultValue = z.string().min(1).max(16_384);
export const vaultAccess = z.array(vaultId).max(128);
export const vaultCreate = z.strictObject({
  name: z.string().trim().min(1).max(100),
  project: vaultId.nullable(),
  format: z.enum(['Text', 'JSON', 'YAML']),
  value: vaultValue,
});
export const vaultChange = z.strictObject({ revision: vaultRevision, access: vaultAccess });
export const vaultItem = vaultCreate.omit({ value: true }).extend({
  id: vaultId, revision: vaultRevision, access: vaultAccess,
});
export const vaultPoll = z.union([
  z.strictObject({ inventory: z.literal(true) }),
  z.strictObject({ id: vaultId, revision: vaultRevision }),
  vaultChange.extend({ id: vaultId }),
]);
export type VaultPoll = z.infer<typeof vaultPoll>;
export const vaultEntry = z.strictObject({ item: vaultItem, value: vaultValue.nullable() });
export const vaultInventory = z.array(vaultItem).max(128);
