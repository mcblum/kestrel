import { createContext } from 'react';
import type { WorkspaceSide } from '@kestrel/server/tabs';

export const WorkspaceSideContext = createContext<WorkspaceSide>('left');

export const WorkspaceViewContext = createContext('primary');
