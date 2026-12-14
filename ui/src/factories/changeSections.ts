// The sections of Change factory (design/new-factory, "change-*"): their names, the one open (the address's, else the
// one last open for that factory, remembered), and the page's heading as drawn.
import { useRemembered } from './remembered.ts';

export const CHANGE_SECTIONS = { projects: 'Projects', agents: 'Agents', workflows: 'Workflows', inputs: 'Inputs', foreman: 'Foreman' } as const;
export type ChangeSection = keyof typeof CHANGE_SECTIONS;
export const isSection = (v: string | null | undefined): v is ChangeSection => !!v && v in CHANGE_SECTIONS;

/** The change section open: the address's, else the one last open for this factory, else Projects. */
export function useChangeSection(factory: string, item?: string | null): [ChangeSection, (s: ChangeSection) => void] {
  const [last, remember] = useRemembered(`change.${factory}.section`, 'projects', isSection);
  return [isSection(item) ? item : isSection(last) ? last : 'projects', remember];
}

/** The page's heading, as drawn: "Manage projects", "Manage agents" … */
export const changeTitle = (section: ChangeSection): string => `Manage ${CHANGE_SECTIONS[section].toLowerCase()}`;

