import { css, cx } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast.ts';
import { TechText } from './bidi-text';
import { TextValue } from './kv-list';

const identityClass = css({
  display: 'inline-flex',
  maxWidth: '100%',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  columnGap: '1',
  minWidth: '0',
});

const nameClass = css({ whiteSpace: 'normal', overflowWrap: 'anywhere' });

/**
 * The id stays on one line's worth of room: as a flex item it would otherwise
 * keep `min-width: auto` and push itself past the cell when a long id has no
 * break opportunity; the mono run may break anywhere instead.
 */
const idClass = css({
  minWidth: '0',
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
  fontFamily: 'mono',
  color: 'text-muted',
});

/**
 * A sender's name and id on one line, as plain text. The id is isolated from
 * the name's direction: a name stored in Arabic must not drag the parentheses
 * or the digits around it.
 */
export function IdentityText({
  name,
  value,
}: {
  readonly name: string | null;
  readonly value: string | null;
}): ReactElement {
  if (name === null || name.length === 0) {
    return <TextValue value={value} />;
  }
  return (
    <span className={identityClass}>
      <span dir="auto" className={nameClass}>
        {name}
      </span>
      {value === null || value.length === 0 ? null : <TechText className={idClass}>({value})</TechText>}
    </span>
  );
}

/**
 * The same identity as a copy control: the whole line copies the id, replacing
 * the label + icon-button pair that made the cell two lines tall and pushed the
 * id out of the column. It stays plain body text rather than a link or a filled
 * button: the id is already on screen, so the control is only a shortcut for
 * copying it (`cursor: copy`, a dotted underline on hover) and never competes
 * with the record link next to it.
 *
 * The visible name and id are the accessible name; the copy action is only the
 * description, so a screen reader announces the sender before the action.
 */
export function CopyableIdentity({
  name,
  value,
  label,
}: {
  readonly name: string | null;
  readonly value: string | null;
  readonly label: string;
}): ReactElement {
  const { t } = useTranslation();
  const descriptionId = useId();
  if (value === null || value.length === 0) {
    // Nothing to copy: the name stays plain text, so no control is offered.
    return <TextValue value={name} />;
  }
  const action = t('common.copyValue', { label, value });
  return (
    <>
      <button
        type="button"
        title={action}
        aria-describedby={descriptionId}
        className={cx(
          identityClass,
          css({
            padding: '0',
            border: '0',
            borderRadius: 'sm',
            bg: 'transparent',
            color: 'inherit',
            font: 'inherit',
            textAlign: 'start',
            cursor: 'copy',
            _hover: { textDecorationLine: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: '4px' },
            _focusVisible: { outline: '2px solid', outlineColor: 'focus-ring', outlineOffset: '2px' },
          }),
        )}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            toast.success(t('common.copied'));
          } catch {
            toast.error(t('common.copyFailed'));
          }
        }}
      >
        {name === null || name.length === 0 ? null : (
          <span dir="auto" className={nameClass}>
            {name}
          </span>
        )}
        <TechText className={idClass}>{name === null || name.length === 0 ? value : `(${value})`}</TechText>
      </button>
      <span id={descriptionId} className={css({ srOnly: true })}>
        {action}
      </span>
    </>
  );
}
