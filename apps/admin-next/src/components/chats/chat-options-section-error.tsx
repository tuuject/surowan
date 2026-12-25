import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';

/** What blocks a section as a whole; an error that belongs to one field goes on that `Field` instead. */
export function SectionError({ message }: { readonly message: string | undefined }): ReactElement | null {
  if (message === undefined) {
    return null;
  }
  return (
    <p role="alert" className={css({ margin: '0', marginBlockStart: '4', textStyle: 'body', color: 'error-text' })}>
      {message}
    </p>
  );
}
