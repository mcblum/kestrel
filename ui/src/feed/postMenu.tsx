// The menu every post has, whatever it asks: the same items in the same order and words, those that apply. It opens from
// the button in the post's header and on right-click. Dismiss is never the feed's own: it is the cancel of the card the
// post is of, under that card's words, and Hide is always another item, since it ends nothing.
import { useRef, type MouseEvent, type RefObject } from 'react';
import type { MenuItem } from '@kestrel/agent-contract/core';
import { InboxRowMenu } from '../components/InboxList.tsx';
import { menuOpenFrom, openFrom } from '../components/controls/anchor.ts';
import type { CardEnd } from '../components/InlineCard.tsx';
import { contextMenu } from '../menuState.ts';
import { isTypedText } from '../typed-text.ts';
import '../styles/inbox-list.css';

export interface PostMenu {
  headline: string;
  open: () => void;
  unread: boolean;
  /** Mark it read (true) or unread. */
  read: (on: boolean) => void;
  /** Absent on a post handled already: it is on its way out. */
  hide?: { hidden: boolean; press: () => void };
  /** The cancel of its card, read as the menu opens. */
  end?: () => CardEnd | null;
}

export function postMenuItems(menu: PostMenu): { items: MenuItem[]; pick: (item: MenuItem) => void } {
  const end = menu.end?.() ?? null;
  const all: [MenuItem, () => void][] = [
    [{ id: 'open', label: 'Open session' }, menu.open],
    [{ id: 'read', label: menu.unread ? 'Mark as read' : 'Mark as unread' }, () => menu.read(menu.unread)],
    ...(menu.hide ? [[{ id: 'hide', label: menu.hide.hidden ? 'Show in feed' : 'Hide' }, menu.hide.press] as [MenuItem, () => void]] : []),
    ...(end ? [[{ id: 'end', label: end.label, separatorBefore: true, ...(end.busy ? { disabled: true } : {}) }, end.run] as [MenuItem, () => void]] : []),
  ];
  return { items: all.map(([item]) => item), pick: (picked) => all.find(([item]) => item.id === picked.id)?.[1]() };
}

/** The button, and what the post's own element does on a right-click. */
export function usePostMenu(menu: PostMenu): { button: RefObject<HTMLSpanElement | null>; control: React.ReactNode; onContextMenu: (event: MouseEvent) => void } {
  const button = useRef<HTMLSpanElement>(null);
  const control = (
    <span ref={button} className="feed-menu">
      <InboxRowMenu label={`More for ${menu.headline}`} onClick={(event) => {
        if (menuOpenFrom(event.currentTarget)) return contextMenu.close();
        const { items, pick } = postMenuItems(menu);
        openFrom(event.currentTarget, items, pick);
      }} />
    </span>
  );
  return {
    button, control,
    onContextMenu: (event) => {
      if (event.defaultPrevented || isTypedText(event.target)) return;
      event.preventDefault();
      const { items, pick } = postMenuItems(menu);
      contextMenu.open(event.clientX, event.clientY, items, { onPick: pick, returnFocus: button.current?.querySelector('button') ?? null });
    },
  };
}
