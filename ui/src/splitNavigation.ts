import type { MouseEvent } from 'react';
import type { MenuItem } from '@kestrel/agent-contract/shared/menu';
import { MAX_TABS } from '@kestrel/agent-contract/shared/tabs';
import { contextMenu } from './menuState.ts';
import { isMac } from './shortcuts.ts';
import { tabActions, tabsView } from './tabsStore.ts';
import { isTypedText } from './typed-text.ts';

export type OpenDestination = (newTab: boolean) => void;

// Capture runs from outer to inner, so a link inside a row supplies its own destination.
const destinations = new WeakMap<Event, OpenDestination>();
export const captureDestination = (event: MouseEvent, open: OpenDestination) => {
  if (!isTypedText(event.target)) destinations.set(event.nativeEvent, open);
};
export const destinationOf = (event: MouseEvent) => destinations.get(event.nativeEvent);

export function splitGesture(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.shiftKey && (isMac() ? event.altKey && !event.ctrlKey : event.ctrlKey && !event.altKey);
}

export function splitItem(): MenuItem {
  const { state } = tabsView();
  const full = !state.split && state.tabs.length >= MAX_TABS;
  return { id: 'open-split', label: 'Open in split view', disabled: full,
    hint: full ? 'Tab limit reached' : isMac() ? '⌥ click' : 'Ctrl click' };
}

export function openDestinationMenu(event: MouseEvent): boolean {
  const open = destinationOf(event);
  if (!open) return false;
  event.preventDefault();
  contextMenu.open(event.clientX, event.clientY, [splitItem()], { onPick: () => tabActions.openInSplit(open) });
  return true;
}
