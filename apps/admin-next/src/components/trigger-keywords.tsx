import { Button } from '@tuuject/koi-react/button';
import { Field } from '@tuuject/koi-react/field';
import { PlusIcon } from '@tuuject/koi-react/icons';
import { Input } from '@tuuject/koi-react/input';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Tag } from '@tuuject/koi-react/tag';
import { type ReactElement, useId } from 'react';
import { keywordsWithPending } from '@/lib/trigger-keywords';

const CHIP_LIST = css({ display: 'flex', flexWrap: 'wrap', gap: '2', margin: '0', padding: '0', listStyle: 'none' });
const CHIP_ITEM = css({ minWidth: '0', maxWidth: '100%' });
const CHIP_TAG = css({
  minWidth: '0',
  maxWidth: '100%',
  '& > span': { minWidth: '0', overflowWrap: 'anywhere' },
  '& > button': { flexShrink: '0' },
});
const EMPTY_TEXT = css({ margin: '0', textStyle: 'small', color: 'text-muted' });
const INPUT_ROW = css({ display: 'flex', alignItems: 'center', gap: '2', minWidth: '0' });
const INPUT_GROW = css({ flex: '1', minWidth: '0' });
const ADD_BUTTON = css({ flexShrink: '0', whiteSpace: 'nowrap' });

/** Stable chip keys even if a hand-edited file carries two spellings of one keyword. */
function keyedKeywords(keywords: readonly string[]): readonly { readonly key: string; readonly keyword: string }[] {
  const seen = new Map<string, number>();
  return keywords.map((keyword) => {
    const base = keyword.toLowerCase();
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return { key: JSON.stringify([base, occurrence]), keyword };
  });
}

/** Read-only keyword pills, for inherited global keywords. */
export function TriggerKeywordTags({
  keywords,
  emptyText,
}: {
  readonly keywords: readonly string[];
  readonly emptyText: string;
}): ReactElement {
  if (keywords.length === 0) {
    return <p className={EMPTY_TEXT}>{emptyText}</p>;
  }
  return (
    <ul className={CHIP_LIST}>
      {keyedKeywords(keywords).map(({ key, keyword }) => (
        <li key={key} className={CHIP_ITEM}>
          <Tag className={CHIP_TAG}>{keyword}</Tag>
        </li>
      ))}
    </ul>
  );
}

/**
 * Editable trigger keyword list: Enter or the add button appends a trimmed
 * keyword, empty input and case-insensitive duplicates are ignored, and each
 * chip can be removed. Purely controlled; the parent owns the saved payload
 * and the pending input so saving can include it.
 */
export function TriggerKeywordsEditor({
  label,
  help,
  keywords,
  draft,
  placeholder,
  addLabel,
  emptyText,
  disabled,
  onDraftChange,
  onChange,
}: {
  readonly label: string;
  readonly help?: string;
  readonly keywords: readonly string[];
  readonly draft: string;
  readonly placeholder: string;
  readonly addLabel: string;
  readonly emptyText: string;
  readonly disabled: boolean;
  readonly onDraftChange: (draft: string) => void;
  readonly onChange: (keywords: readonly string[]) => void;
}): ReactElement {
  const inputId = useId();
  const add = (): void => {
    const next = keywordsWithPending(keywords, draft);
    onDraftChange('');
    if (next !== keywords) {
      onChange(next);
    }
  };
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '3', minWidth: '0' })}>
      <Field label={label} help={help} id={inputId}>
        <div className={INPUT_ROW}>
          <Input
            id={inputId}
            className={INPUT_GROW}
            value={draft}
            placeholder={placeholder}
            disabled={disabled}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={(event) => {
              // Safari can report isComposing as false while confirming an IME
              // candidate; keyCode 229 is the fallback the playground composer uses.
              if (event.key === 'Enter' && !(event.nativeEvent.isComposing || event.keyCode === 229)) {
                event.preventDefault();
                add();
              }
            }}
            dir="auto"
          />
          <Button
            type="button"
            variant="outline"
            color="secondary"
            className={ADD_BUTTON}
            disabled={disabled || draft.trim() === ''}
            iconStart={<PlusIcon />}
            onClick={add}
          >
            {addLabel}
          </Button>
        </div>
      </Field>
      {keywords.length === 0 ? (
        <p className={EMPTY_TEXT}>{emptyText}</p>
      ) : (
        <ul className={CHIP_LIST}>
          {keyedKeywords(keywords).map(({ key, keyword }, position) => (
            <li key={key} className={CHIP_ITEM}>
              <Tag
                className={CHIP_TAG}
                {...(disabled
                  ? {}
                  : {
                      onRemove: () => onChange(keywords.filter((_, current) => current !== position)),
                    })}
              >
                {keyword}
              </Tag>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
