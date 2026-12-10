export type JobNoticeCause = 'failed' | 'expired' | 'unclaimed';

export function jobNotice(name: string, cause: JobNoticeCause, holder: string, summary = '', successor?: string): string {
  const failure = cause === 'expired' ? `${name} did not finish on ${holder}.`
    : cause === 'unclaimed' ? `${name} did not run.`
    : `${name} failed on ${holder}.${summary ? `\n${summary}` : ''}`;
  return successor ? `${failure} ${successor} is running it now.` : failure;
}
