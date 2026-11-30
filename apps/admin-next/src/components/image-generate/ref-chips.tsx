import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { Extension } from '@uiw/react-codemirror';
import { type RefKind, scanRefs } from './prompt-refs.ts';

/**
 * Renders every `{{prompt:<id>}}` and `{{image:<id>}}` token in the editor as
 * an atomic inline chip, so a reference is readable where it sits instead of a
 * UUID in running text. The document keeps the raw token — copy, the caret and
 * the server all still see `{{image:<id>}}`; only the drawing changes.
 *
 * Names come from the page: it knows the prompt assets it lists and the ones it
 * resolved for the strips under the editor, and it passes the loading or
 * missing label for an id that has neither yet.
 */

export interface RefChipLabel {
  readonly kind: RefKind;
  readonly name: string;
  /** First-appearance ordinal among image references; 0 for prompt references. */
  readonly ordinal: number;
}

export interface RefChipOptions {
  /** Resolved display name per referenced id, already falling back to the loading/missing label. */
  readonly names: { readonly prompt: ReadonlyMap<string, string>; readonly image: ReadonlyMap<string, string> };
  readonly loading: string;
  readonly label: (chip: RefChipLabel) => string;
}

const chipClass = css({
  display: 'inline-flex',
  alignItems: 'center',
  maxWidth: '100%',
  borderWidth: '1px',
  borderColor: 'border',
  borderRadius: 'full',
  bg: 'surface-muted',
  color: 'text',
  fontFamily: 'sans',
  textStyle: 'small',
  paddingInline: '2',
  verticalAlign: 'baseline',
});

class ChipWidget extends WidgetType {
  private readonly text: string;

  constructor(text: string) {
    super();
    this.text = text;
  }

  override eq(other: ChipWidget): boolean {
    return other.text === this.text;
  }

  override toDOM(): HTMLElement {
    const chip = document.createElement('span');
    chip.className = chipClass;
    chip.textContent = this.text;
    return chip;
  }
}

/** One decoration per token, whole-document: chips must not shift their ordinal while scrolling. */
function buildDecorations(view: EditorView, options: RefChipOptions): DecorationSet {
  const ordinals = new Map<string, number>();
  const ranges = scanRefs(view.state.doc.toString()).map((span) => {
    const names = span.kind === 'prompt' ? options.names.prompt : options.names.image;
    const seen = ordinals.get(span.id);
    const ordinal = span.kind === 'prompt' ? 0 : (seen ?? ordinals.size + 1);
    if (span.kind === 'image' && seen === undefined) {
      ordinals.set(span.id, ordinal);
    }
    const name = names.get(span.id) ?? options.loading;
    const widget = new ChipWidget(options.label({ kind: span.kind, name, ordinal }));
    return Decoration.replace({ widget }).range(span.start, span.end);
  });
  return Decoration.set(ranges);
}

/**
 * The chip extension. Build a fresh one whenever the names or the label change;
 * the editor reconfigures in place and keeps focus, the selection and the text.
 */
export function refChips(options: RefChipOptions): Extension[] {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, options);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged) {
          this.decorations = buildDecorations(update.view, options);
        }
      }
    },
    { decorations: (value) => value.decorations },
  );
  return [plugin, EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none)];
}
