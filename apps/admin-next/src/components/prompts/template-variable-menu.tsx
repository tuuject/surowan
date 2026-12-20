import { Button } from '@tuuject/koi-react/button';
import { Menu } from '@tuuject/koi-react/menu';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { CodeIcon } from '@/components/icons';
import type { MarkdownInsertHandle } from './markdown-input.tsx';
import {
  TEMPLATE_VARIABLE_GROUPS,
  TEMPLATE_VARIABLES,
  type TemplateVariableInsertion,
  templateVariableInsertion,
  templateVariableLabel,
} from './template-variables.ts';

/** Applies one menu insertion to the editor handle, keeping the caret rules in one place. */
export function insertTemplateVariable(
  handle: MarkdownInsertHandle | null,
  insertion: TemplateVariableInsertion,
): void {
  if (insertion.kind === 'wrap') {
    handle?.wrapSelection(insertion.before, insertion.after, { bracePadding: true });
    return;
  }
  handle?.insertAtCursor(insertion.text, { bracePadding: true });
}

/**
 * The editor panel's "Insert variable" menu: the template variables grouped by
 * what they resolve to, each shown as its token with a short description.
 * Picking one hands the insertion to `onInsert`, which owns the caret.
 */
export function TemplateVariableMenu({
  disabled,
  onInsert,
}: {
  readonly disabled: boolean;
  readonly onInsert: (insertion: TemplateVariableInsertion) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Menu
      placement="bottom-end"
      // The insertion focuses the editor itself; not trapping focus lets
      // that survive the close instead of returning to the trigger.
      modal={false}
      trigger={
        <Button size="sm" variant="ghost" color="secondary" iconStart={<CodeIcon />} disabled={disabled}>
          {t('pages.prompts.insertVariable')}
        </Button>
      }
      items={TEMPLATE_VARIABLE_GROUPS.map((group) => ({
        label: t(group.labelKey),
        items: TEMPLATE_VARIABLES.filter((variable) => variable.group === group.id).map((variable) => ({
          value: variable.key,
          // Typeahead matches from the start of this text; every token starts with `{{ `.
          textValue: variable.key,
          label: (
            <span className={css({ display: 'flex', flexDirection: 'column', gap: '0.5', minWidth: '0' })}>
              <code className={css({ fontFamily: 'mono' })} dir="ltr">
                {templateVariableLabel(variable)}
              </code>
              <span className={css({ textStyle: 'small', color: 'text-muted' })}>{t(variable.descriptionKey)}</span>
            </span>
          ),
        })),
      }))}
      onSelect={(value) => {
        const variable = TEMPLATE_VARIABLES.find((candidate) => candidate.key === value);
        if (variable !== undefined) {
          onInsert(templateVariableInsertion(variable));
        }
      }}
    />
  );
}
