import { useState } from 'react';
import { PERMISSION_LEVELS } from '@kestrel/agent-contract/shared/permissions';
import { reviewStartPermission } from '@kestrel/agent-contract/shared/review-requests';
import { useResource } from '../data/resources.ts';
import { asReviewSettings, REVIEW_SETTINGS_PATH } from '../reviewSettings.ts';
import { openView } from '../route.ts';

export function useReviewPermissionChoice(request?: string) {
  const { value } = useResource(request ? REVIEW_SETTINGS_PATH : null, asReviewSettings);
  const [selection, setSelection] = useState<{ request: string; checked: boolean }>();
  const configured = value.state === 'ready' ? reviewStartPermission(value.value.permission) : undefined;
  const defaultChecked = configured === 'auto';
  const selected = selection?.request === request ? selection?.checked : undefined;
  const override = configured && selected !== defaultChecked ? selected : undefined;
  const mode = configured && reviewStartPermission(configured, override);
  return {
    override, mode, checked: mode === 'auto',
    change: (checked: boolean) => setSelection(request && checked !== defaultChecked ? { request, checked } : undefined),
  };
}

/**
 * The one switch for the mode a review starts in. The label says the mode, so nothing repeats it. `settingsLink`
 * adds the way to the default, which a dialog has room for; a card's footer keeps to the switch beside its buttons.
 */
export function ReviewPermissionChoice({ choice, disabled, settingsLink = true }: {
  choice: ReturnType<typeof useReviewPermissionChoice>; disabled?: boolean; settingsLink?: boolean;
}) {
  const mode = PERMISSION_LEVELS.find(level => level.id === choice.mode);
  return <div className="review-permission-choice">
    <label><input type="checkbox" checked={choice.checked} disabled={disabled || !mode} onChange={e => choice.change(e.target.checked)} /> Run with auto permissions</label>
    {settingsLink && <small>
      <a href="#/settings/code-reviews" onClick={e => {
        e.preventDefault();
        openView({ kind: 'settings', section: 'code-reviews' }, true);
      }}>Code reviews settings</a>
    </small>}
  </div>;
}
