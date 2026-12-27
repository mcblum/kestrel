// The command every live post has at the end of its header: Hide, and beside it the menu, the same items in the same order
// and words, those that apply. Right-click opens the same menu. Dismiss is never the feed's own: it is the cancel of the
// card the post is of, under that card's words, and Hide is always apart from it, since it ends nothing.
import { useRef, type MouseEvent, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { copySessionId, type MenuItem } from '@kestrel/agent-contract/core';
import { runMenuAction } from '../commands.ts';
import type { CardEnd } from '../components/InlineCard.tsx';
import { SplitButton } from '../components/SplitButton.tsx';
import { contextMenu } from '../menuState.ts';
import { isTypedText } from '../typed-text.ts';

export interface PostMenu {
  headline: string;
  sessionId: string;
  open: () => void;
  unread: boolean;
  /** Mark it read (true) or unread. */
  read: (on: boolean) => void;
  hide: { hidden: boolean; effect: string; press: () => void };
  /** The cancel of its card, read as the menu opens. */
  end: () => CardEnd | null;
}

export function postMenuItems(menu: PostMenu): { items: MenuItem[]; pick: (item: MenuItem) => void } {
  const end = menu.end();
  const copyId = copySessionId(menu.sessionId);
  const all: [MenuItem, () => void][] = [
    [{ id: 'read', label: menu.unread ? 'Mark as read' : 'Mark as unread' }, () => menu.read(menu.unread)],
    [{ id: 'open', label: 'Open session' }, menu.open],
    [copyId, () => void runMenuAction(copyId.action!)],
    ...(end ? [[{ id: 'end', label: end.label, separatorBefore: true, ...(end.busy ? { disabled: true } : {}) }, end.run] as [MenuItem, () => void]] : []),
  ];
  return { items: all.map(([item]) => item), pick: (picked) => all.find(([item]) => item.id === picked.id)?.[1]() };
}

/** The button, and what the post's own element does on a right-click. */
export function usePostMenu(menu: PostMenu): { control: ReactNode; onContextMenu: (event: MouseEvent) => void } {
  const tools = useRef<HTMLSpanElement>(null);
  // What the open menu offered is what a pick runs, whatever the post has become since.
  const opened = useRef<ReturnType<typeof postMenuItems>>(null);
  const read = () => (opened.current = postMenuItems(menu)).items;
  const pick = (item: MenuItem) => opened.current?.pick(item);
  const { hidden, effect, press } = menu.hide;
  const word = hidden ? 'Show' : 'Hide';
  return {
    control: (
      <span ref={tools} className="feed-tools">
        <SplitButton onClick={press} data-feed-command="hide" aria-label={`${word}: ${menu.headline}`} title={effect}
          menu={{ label: `More for ${menu.headline}`, icon: <Ellipsis aria-hidden />, items: read, onPick: pick }}>{word}</SplitButton>
      </span>
    ),
    onContextMenu: (event) => {
      if (event.defaultPrevented || isTypedText(event.target) || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
      event.preventDefault();
      contextMenu.open(event.clientX, event.clientY, read(), { onPick: pick, returnFocus: tools.current?.querySelector<HTMLElement>('[aria-haspopup]') ?? null });
    },
  };
}
