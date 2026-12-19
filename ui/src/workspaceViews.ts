// Window-local identity for mounted workspaces and the views their tabs own. Joining combines
// tab strips, so two tabs for the same session can keep different documents in a single strip.
import { paneTabs, sideOf, type TabsState, type WorkspaceSide } from '@kestrel/agent-contract/shared/tabs';

export class WorkspaceViews {
  private left = 'primary';
  private right: string | null = null;
  private tabs = new Map<string, string>();

  pane(side: WorkspaceSide): string {
    return side === 'right' && this.right !== null ? this.right : this.left;
  }

  tab(id: string, side: WorkspaceSide): string {
    return this.tabs.get(id) ?? this.pane(side);
  }

  session(state: TabsState, sessionId: string, side = sideOf(state)): string {
    return JSON.stringify([this.owner(state, sessionId, side), sessionId]);
  }

  /** The view a session is drawn in on `side`: the tab showing it there, else the pane's, which a new tab takes. */
  owner(state: TabsState, sessionId: string, side = sideOf(state)): string {
    const pane = paneTabs(state, side);
    const open = pane.tabs.filter(t => t.kind === 'session' && t.sessionId === sessionId);
    const tab = open.find(t => t.id === pane.activeId) ?? open[0];
    return tab ? this.tab(tab.id, side) : this.pane(side);
  }

  update(before: TabsState, next: TabsState): void {
    if (before === next) return;
    if (next.split && this.right === null) this.right = next.tabs[next.split.at]!.id;
    if (before.split && !next.split) {
      this.left = this.pane(sideOf(before, next.activeId));
      this.right = null;
    }
    const owners = new Map<string, string>();
    for (const tab of next.tabs) owners.set(tab.id, this.tab(tab.id, sideOf(next, tab.id)));
    this.tabs = owners;
  }
}
