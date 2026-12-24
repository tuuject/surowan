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

/**
 * A frame whose content can outgrow the viewport keeps the toggles in flow:
 * fixed toggles would sit over the top of a tall card once it scrolls. The
 * sign-in card is short and keeps them pinned, so its pixels do not move.
 */
const flowPageClass = css({
  minHeight: '100%',
  display: 'flex',
  flexDirection: 'column',
  // The fixed drag strip is painted above in-flow content, so start below it.
  paddingBlockStart: `max(${TITLEBAR_HEIGHT}, token(spacing.4), ${SAFE_TOP})`,
});

const flowToggleRowClass = css({
  display: 'flex',
  justifyContent: 'flex-end',
  gap: '1',
  paddingInlineEnd: `max(token(spacing.4), ${TOP_ROW_CLEAR_RIGHT})`,
  paddingInlineStart: `max(token(spacing.2), ${SAFE_LEFT})`,
});

const flowCardAreaClass = css({
  flex: '1',
  display: 'grid',
  placeItems: 'center',
  paddingBlockStart: '4',
  paddingBlockEnd: `max(token(spacing.4), ${SAFE_BOTTOM})`,
  paddingInlineEnd: `max(token(spacing.4), ${SAFE_RIGHT})`,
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

const dragClass = css({ position: 'fixed', top: 0, insetInline: 0, height: TITLEBAR_HEIGHT });
const toggleRowClass = css({
  position: 'fixed',
  top: `max(token(spacing.4), ${SAFE_TOP})`,
  // physical: the clearance below is `TOP_ROW_CLEAR_RIGHT`, a physical window-controls/safe-area inset,
  // so the control sits on the same physical side it clears (and a macOS-style title bar keeps it visible).
  right: `max(token(spacing.4), ${TOP_ROW_CLEAR_RIGHT})`,
  display: 'flex',
  gap: '1',
});

/**
 * The unauthenticated frame: the same safe-area and desktop-title-bar
 * reservations as the shell, with the language and theme switches available
 * before sign-in. `toggles="flow"` keeps them above a card that may scroll.
 */
export function AuthFrame({
  children,
  toggles = 'fixed',
}: {
  readonly children: ReactNode;
  readonly toggles?: 'fixed' | 'flow';
}): ReactElement {
  const drag = <div aria-hidden="true" data-app-region="drag" className={dragClass} />;
  if (toggles === 'flow') {
    return (
      <div className={flowPageClass}>
        {drag}
        <div className={flowToggleRowClass}>
          <LanguageToggle />
          <ThemeToggle />
        </div>
        <div className={flowCardAreaClass}>{children}</div>
      </div>
    );
  }
  return (
    <div className={pageClass}>
      {drag}
      <div className={toggleRowClass}>
        <LanguageToggle />
        <ThemeToggle />
      </div>
      {children}
    </div>
  );
}

/**
 * The sign-in card: one Card, the product mark, then the form. Consent reuses
 * `AuthFrame` with its own card instead of this one.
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
    <AuthFrame>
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
    </AuthFrame>
  );
}
