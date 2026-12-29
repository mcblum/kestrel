// Apart from the scripted agent (scripted.ts), which loads much of the server: the title providers need only this.

/** The scripted title: no model, "Scripted: " and the prompt's first three words, so the rename can be seen. */
export const scriptedTitle = async (prompt: string): Promise<string> => `Scripted: ${prompt.trim().split(/\s+/).slice(0, 3).join(' ')}`;
