import { CloseIcon } from '@tuuject/koi-react/icons';
import { css } from '@tuuject/koi-react/styled-system/css';

/** The remove control both referenced strips share: one asset, every token of it. */
export function RemoveRefButton({ label, onClick }: { readonly label: string; readonly onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={css({
        display: 'flex',
        flexShrink: '0',
        alignItems: 'center',
        justifyContent: 'center',
        height: 'control-sm',
        width: 'control-sm',
        padding: '0',
        border: 'none',
        bg: 'transparent',
        color: 'text-muted',
        borderRadius: 'lg',
        cursor: 'pointer',
        transitionProperty: 'outline-color',
        transitionDuration: 'fast',
        outline: '2px solid transparent',
        outlineOffset: '2px',
        _hover: { outlineColor: 'action', color: 'text' },
        _focusVisible: { outlineColor: 'focus-ring' },
      })}
      onClick={onClick}
    >
      <CloseIcon />
    </button>
  );
}
