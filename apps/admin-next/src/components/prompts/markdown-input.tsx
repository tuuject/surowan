import { Field as BaseField } from '@base-ui/react/field';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { Extension } from '@uiw/react-codemirror';
import CodeMirror from '@uiw/react-codemirror';
import { type ComponentProps, type Ref, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { useTheme } from '@/components/themes/theme-provider';

/** Imperative insertion into the editor; reached through `insertRef`. */
export interface MarkdownInsertHandle {
  /**
   * Inserts text at the caret, replacing the selection. When the editor was
   * never focused (it has no caret yet), the text lands at the end instead.
   */
  insertAtCursor(text: string): void;
}

type MarkdownInputProps = Pick<
  ComponentProps<typeof BaseField.Control>,
  'id' | 'disabled' | 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'aria-invalid'
> & {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly minHeight?: string;
  /** Receives the insertion handle; picking a reference inserts at the caret. */
  readonly insertRef?: Ref<MarkdownInsertHandle | null> | undefined;
  /** Extra editor extensions, appended after markdown; the input stays unaware of what they draw. */
  readonly extensions?: readonly Extension[] | undefined;
};

// `perLineTextDirection`: each line's first strong character decides its direction, so an Arabic
// prompt and an English URL inside it both read the right way round.
const markdownExtensions = [markdown(), EditorView.lineWrapping, EditorView.perLineTextDirection.of(true)];
const basicSetup = {
  autocompletion: false,
  highlightActiveLine: false,
  highlightActiveLineGutter: false,
};

function MarkdownControl({
  ref,
  id,
  value,
  onChange,
  placeholder,
  minHeight = '160px',
  disabled,
  insertRef,
  extensions: extraExtensions,
  'aria-label': label,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
}: MarkdownInputProps & { readonly ref?: Ref<HTMLElement | null> | undefined }) {
  const { resolved } = useTheme();
  const [view, setView] = useState<EditorView | null>(null);
  // Whether the editor ever held a caret: before the first focus the doc has no
  // meaningful selection, so an insert belongs at the end, not at position 0.
  const [touched, setTouched] = useState(false);
  // Field labels and descriptions must target the editable DOM, not its wrapper.
  useImperativeHandle<HTMLElement | null, HTMLElement | null>(ref, () => view?.contentDOM ?? null, [view]);
  useImperativeHandle<MarkdownInsertHandle | null, MarkdownInsertHandle | null>(
    insertRef,
    () => ({
      insertAtCursor: (text: string) => {
        if (view === null) {
          return;
        }
        // Scroll to the caret: an append to a long prompt lands below the editor's scroll viewport.
        if (touched || view.hasFocus) {
          view.dispatch({ ...view.state.replaceSelection(text), scrollIntoView: true });
        } else {
          const end = view.state.doc.length;
          view.dispatch({
            changes: { from: end, insert: text },
            selection: { anchor: end + text.length },
            scrollIntoView: true,
          });
        }
        view.focus();
        // A menu item focuses itself right after `onSelect` returns, so reassert
        // focus on the next microtask to keep the caret in the editor.
        queueMicrotask(() => view.focus());
        setTouched(true);
      },
    }),
    [view, touched],
  );
  useEffect(() => {
    if (view === null || labelledBy === undefined) {
      return;
    }
    // Contenteditable has no native label-click focus behavior.
    const labels = labelledBy.split(/\s+/).map((labelId) => view.dom.ownerDocument.getElementById(labelId));
    const focus = () => view.focus();
    for (const element of labels) {
      element?.addEventListener('click', focus);
    }
    return () => {
      for (const element of labels) {
        element?.removeEventListener('click', focus);
      }
    };
  }, [view, labelledBy]);
  const extensions = useMemo(
    () => [
      ...markdownExtensions,
      ...(extraExtensions ?? []),
      EditorView.contentAttributes.of({
        id: id ?? '',
        'aria-label': label ?? '',
        'aria-labelledby': labelledBy ?? '',
        'aria-describedby': describedBy ?? '',
        'aria-invalid': String(invalid ?? false),
        'aria-multiline': 'true',
        spellcheck: 'false',
      }),
    ],
    [id, label, labelledBy, describedBy, invalid, extraExtensions],
  );
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      onCreateEditor={setView}
      onFocus={() => setTouched(true)}
      theme={resolved}
      extensions={extensions}
      basicSetup={basicSetup}
      indentWithTab={false}
      editable={!disabled}
      readOnly={disabled === true}
      placeholder={placeholder ?? ''}
      minHeight={minHeight}
      maxHeight="640px"
      className={css({
        width: '100%',
        minWidth: '0',
        overflow: 'hidden',
        borderWidth: '1px',
        borderColor: 'border',
        borderRadius: 'xl',
        _focusWithin: {
          borderColor: 'focus-ring',
          outline: '2px solid token(colors.focus-ring)',
          outlineOffset: '2px',
        },
        '& .cm-editor': { bg: 'surface', color: 'text' },
        '& .cm-editor.cm-focused': { outline: 'none' },
        '& .cm-scroller': { fontFamily: 'mono', textStyle: 'small' },
        '& .cm-content': { paddingBlock: '3', caretColor: 'text' },
        // Each line takes its own direction from its first strong character, so an Arabic paragraph and an
        // English URL inside it both read the right way round (the extension above keeps selection in step).
        '& .cm-line': { unicodeBidi: 'plaintext' },
        '& .cm-cursor': { borderLeftColor: 'text' },
        '& .cm-gutters': { bg: 'surface-muted', color: 'text-muted', borderColor: 'border' },
        '& .cm-placeholder': { color: 'text-muted' },
      })}
    />
  );
}

export function MarkdownInput({
  value,
  onChange,
  placeholder,
  minHeight,
  insertRef,
  extensions,
  ...props
}: MarkdownInputProps) {
  return (
    <BaseField.Control
      {...props}
      value={value}
      render={(controlProps) => (
        <MarkdownControl
          {...controlProps}
          value={value}
          onChange={onChange}
          {...(placeholder === undefined ? {} : { placeholder })}
          {...(minHeight === undefined ? {} : { minHeight })}
          {...(insertRef === undefined ? {} : { insertRef })}
          {...(extensions === undefined ? {} : { extensions })}
        />
      )}
    />
  );
}
