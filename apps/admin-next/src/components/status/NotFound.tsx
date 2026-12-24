import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ButtonLink } from '@/components/router-links';

/**
 * The 404 state for an unknown URL, rendered inside the shell's outlet. The
 * numeral is the page's one hero mark, so it is a literal size no token reaches.
 */
export function NotFound(): ReactElement {
  const { t } = useTranslation();
  return (
    <div
      className={css({
        minHeight: '60vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
      })}
    >
      <p
        className={css({
          margin: '0',
          marginBlockEnd: '6',
          fontSize: '4rem',
          lineHeight: 1,
          fontWeight: 'bold',
          color: 'text-brand',
        })}
      >
        404
      </p>
      <h1 className={css({ margin: '0', marginBlockEnd: '4', textStyle: 'body', color: 'text-muted' })}>
        {t('common.notFound.message')}
      </h1>
      <ButtonLink to="/">{t('common.notFound.backHome')}</ButtonLink>
    </div>
  );
}
