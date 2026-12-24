import { SuccessIcon } from '@tuuject/koi-react/icons';
import { css } from '@tuuject/koi-react/styled-system/css';
import { sizes } from '@tuuject/koi-tokens/dimensions';
import type { ReactElement } from 'react';

/**
 * One granted scope: a tick, its label and its description. Read is always
 * granted on the consent screen, so it reads like a settled fact rather than a
 * control the administrator can turn off.
 */
export function ScopeRow({
  label,
  description,
}: {
  readonly label: string;
  readonly description: string;
}): ReactElement {
  return (
    <div className={css({ display: 'flex', alignItems: 'flex-start', gap: '2' })}>
      <SuccessIcon size={sizes.icon} className={css({ flex: 'none', marginBlockStart: '1', color: 'text-brand' })} />
      <div className={css({ display: 'flex', flexDirection: 'column', gap: '1', minWidth: '0' })}>
        <span className={css({ textStyle: 'body', color: 'text' })}>{label}</span>
        <span className={css({ textStyle: 'small', color: 'text-muted' })}>{description}</span>
      </div>
    </div>
  );
}
