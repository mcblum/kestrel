import type { ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';

export function Warning({ children }: { children: ReactNode }) {
  return <span className="mcp-warning"><TriangleAlert aria-hidden /><span>{children}</span></span>;
}
