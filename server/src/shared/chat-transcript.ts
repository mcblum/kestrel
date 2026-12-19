// The earlier conversation of an imported claude.ai chat, as the one file a new session carrying it on is
// given (docs/designs/import.md, section 8, "Continuing one"): Markdown written by Kestrel from the stored
// conversation, with the chat's title and dates, then who said what, in order, each with its time. It is
// an attachment the agent reads, never text pasted into the prompt. A chat too long for one file is cut
// from the front, and the count of what was left out is answered for the card. Pure.
import type { ChatMessage } from '@kestrel/agent-contract/model';

/** Most a carried conversation's file may be: what one attachment may be. */
export { ATTACHMENT_MAX_FILE_BYTES as CARRIED_CHAT_MAX } from '@kestrel/agent-contract/shared/attachments';

/** The name of the attached file. */
export const carriedFileName = (title: string): string => `Earlier conversation - ${title.replace(/[/\\\n\r\t]/g, ' ').trim().slice(0, 80) || 'chat'}.md`;

/** What the agent is told with that first message, besides the user's words. One wording, for every provider. */
export const carriedForAgent = (fileName: string, title: string): string =>
  `This conversation carries on “${title}”, a chat the user had on claude.ai and imported into Kestrel. The attached file “${fileName}” is that earlier conversation. Read it before you answer: the user's message below follows on from it.`;

/** A time as the file writes it, the same on every computer: 2026-05-02 09:00 UTC. */
const when = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export interface CarriedChat {
  title: string;
  createdAt: number;
  updatedAt: number;
}

/** One message as a section of the file, or null for what is not anyone speaking (cards, Kestrel's notices). */
function section(m: ChatMessage, attachmentText: (m: ChatMessage, index: number) => string | null, at: number | null): string | null {
  if (m.notice || m.imported || m.compacted || m.started || m.scope || m.review || m.widget || m.file || m.artifact || m.artifactReceipt || m.input) return null;
  const parts: string[] = [];
  if (m.text.trim()) parts.push(m.text.trim());
  (m.attachments ?? []).forEach((a, i) => {
    const text = attachmentText(m, i);
    parts.push(text === null ? `(Attached: ${a.name}, not carried here.)` : `Attached, ${a.name}:\n\n\`\`\`\`text\n${text}\n\`\`\`\``);
  });
  for (const tool of m.activity ?? []) parts.push(`- Tool call: ${tool.text}${tool.status === 'failed' ? ' (failed)' : ''}${tool.detail ? `\n\n  \`\`\`\`text\n${tool.detail.split('\n').map((l) => `  ${l}`).join('\n')}\n  \`\`\`\`` : ''}`);
  if (parts.length === 0) return null;
  const who = m.author === 'you' ? 'The user' : 'Claude';
  return `## ${who}${at !== null ? ` · ${when(at)}` : ''}\n\n${parts.join('\n\n')}`;
}

/**
 * The file: a head with the title and dates, then the conversation. When it would pass `max` bytes, the
 * oldest messages are left out until it fits, and the head says so; `cut` counts them.
 */
export function chatMarkdown(chat: CarriedChat, messages: readonly ChatMessage[], max: number, attachmentText: (m: ChatMessage, index: number) => string | null = () => null): { text: string; cut: number } {
  // A reply's time is when its turn ended, or the user's message it answers was sent.
  let lastAt: number | null = null;
  const sections = messages.flatMap((m) => {
    if (m.sentAt !== undefined) lastAt = m.sentAt;
    const s = section(m, attachmentText, m.author === 'you' ? (m.sentAt ?? null) : lastAt);
    return s ? [s] : [];
  });
  const head = (cut: number) => [
    `# ${chat.title}`,
    '',
    `A chat from claude.ai, imported into Kestrel. Started ${when(chat.createdAt)}; last message ${when(chat.updatedAt)}.`,
    ...(cut > 0 ? ['', `The chat was too long for one file: its first ${cut} ${cut === 1 ? 'message is' : 'messages are'} left out, and it starts part-way.`] : []),
    '',
  ].join('\n');
  const encoder = new TextEncoder();
  const size = (text: string) => encoder.encode(text).length;
  // Each section's size once; the oldest dropped until the rest and the head fit.
  const sizes = sections.map((s) => size(s) + 2);
  let total = sizes.reduce((n, x) => n + x, 0);
  let cut = 0;
  while (cut < sections.length && size(head(cut)) + total + 1 > max) total -= sizes[cut++]!;
  let text = `${head(cut)}\n${sections.slice(cut).join('\n\n')}\n`;
  // One message alone past the limit: its end is kept.
  if (size(text) > max) text = text.slice(text.length - Math.floor(max / 4));
  return { text, cut };
}
