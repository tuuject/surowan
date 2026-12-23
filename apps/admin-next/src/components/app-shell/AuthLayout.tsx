import { Card } from '@tuuject/koi-react/card';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LanguageToggle } from '@/components/app-shell/LanguageToggle';
import {
  SAFE_BOTTOM,
  SAFE_LEFT,
  SAFE_RIGHT,
  SAFE_TOP,
  TITLEBAR_HEIGHT,
  TOP_ROW_CLEAR_RIGHT,
} from '@/components/app-shell/shared';
import { ThemeToggle } from '@/components/app-shell/ThemeToggle';

const pageClass = css({
  minHeight: '100%',
  display: 'grid',
  placeItems: 'center',
  paddingBlockStart: `max(token(spacing.4), ${SAFE_TOP})`,
  paddingInlineEnd: `max(token(spacing.4), ${SAFE_RIGHT})`,
  paddingBlockEnd: `max(token(spacing.4), ${SAFE_BOTTOM})`,
  paddingInlineStart: `max(token(spacing.4), ${SAFE_LEFT})`,
});

const cardClass = css({ width: 'min(400px, 100%)', boxSizing: 'border-box' });

const brandRow = css({ display: 'flex', alignItems: 'center', gap: '3', marginBlockEnd: '6' });
const logoClass = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 'control-lg',
  height: 'control-lg',
  borderRadius: 'xl',
  bg: 'secondary-solid',
  color: 'on-secondary-solid',
  textStyle: 'heading-3',
  fontWeight: 'bold',
  flexShrink: '0',
});

/**
 * The sign-in frame: the same safe-area and desktop-title-bar reservations
 * as the shell, with the language and theme switches available before sign-in.
 * Consent reuses it so authorize sits in the same card as login.
 */
export function AuthLayout({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <div className={pageClass}>
      <div
        aria-hidden="true"
        data-app-region="drag"
        className={css({ position: 'fixed', top: 0, insetInline: 0, height: TITLEBAR_HEIGHT })}
      />
      <div
        className={css({
          position: 'fixed',
          top: `max(token(spacing.4), ${SAFE_TOP})`,
          // physical: the clearance below is `TOP_ROW_CLEAR_RIGHT`, a physical window-controls/safe-area inset,
          // so the control sits on the same physical side it clears (and a macOS-style title bar keeps it visible).
          right: `max(token(spacing.4), ${TOP_ROW_CLEAR_RIGHT})`,
          display: 'flex',
          gap: '1',
        })}
      >
        <LanguageToggle />
        <ThemeToggle />
      </div>
      {/* The template's sign-in card: one Card, the product mark, then the form. */}
      <Card className={cardClass}>
        <div className={brandRow}>
          <span className={logoClass} aria-hidden="true">
            S
          </span>
          <div>
            <h1 className={css({ margin: '0', textStyle: 'heading-2', color: 'text' })}>{title}</h1>
            <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>{t('brand.name')}</p>
          </div>
        </div>
        {description === undefined ? null : (
          <p className={css({ margin: '0', marginBlockEnd: '5', color: 'text-muted', overflowWrap: 'anywhere' })}>
            {description}
          </p>
        )}
        {children}
      </Card>
    </div>
  );
}
