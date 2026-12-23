import { createContext } from 'react';
import type { WorkspaceSide } from '@kestrel/agent-contract/sidebar';

export const WorkspaceSideContext = createContext<WorkspaceSide>('left');

export const WorkspaceViewContext = createContext('primary');
