import { createContext } from 'react';
import type { WorkspaceSide } from '@kestrel/agent-contract/shared/tabs';

export const WorkspaceSideContext = createContext<WorkspaceSide>('left');

export const WorkspaceViewContext = createContext('primary');
