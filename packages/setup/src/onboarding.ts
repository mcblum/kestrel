/** Setup progress belongs to the workspace, shared by the desktop app and browser. */
export const ONBOARDING_STEPS = ['welcome', 'appearance', 'agents', 'projects', 'notifications', 'ready', 'complete'] as const;
export type OnboardingStep = typeof ONBOARDING_STEPS[number];
export interface OnboardingState {
  step: OnboardingStep;
  /** Only returned to the window that created the guide, so later launches respect saved folds. */
  newGuideId?: string;
}
export const isOnboardingStep = (value: unknown): value is OnboardingStep =>
  typeof value === 'string' && ONBOARDING_STEPS.some((step) => step === value);

export const ROLE_REQUEST = 'Recommend a model from each connected provider for each role and explain your choices. Let me review the setup before applying it.';
