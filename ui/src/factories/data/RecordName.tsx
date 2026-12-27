import { Fragment } from 'react';

/** A record's id, which may break after its own separators, so a long one wraps where it reads best. */
export function RecordName({ id }: { id: string }) {
  return id.split(/(?<=[-_.])/).map((part, at) => <Fragment key={at}>{at > 0 && <wbr />}{part}</Fragment>);
}
