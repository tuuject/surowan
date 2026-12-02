import type { Catalog } from '../../catalog.ts';
import type { mouthpiece as mouthpieceEn } from '../../en/pages/mouthpiece.ts';

/** Mirrors `en/pages/mouthpiece.ts` key for key. */
export const mouthpiece: Catalog<typeof mouthpieceEn> = {
  title: 'Sprachrohr',
  materialLabel: 'Referenzmaterial',
  intentLabel: 'Meine Aussage',
  generate: 'Generieren',
  generating: 'Wird generiert…',
  regenerate: 'Neu generieren',
  resultTitle: 'Entwurf',
  empty: 'Noch kein Entwurf.',
  copy: 'Kopieren',
  copyFailed: 'Kopieren fehlgeschlagen. Entwurf auswählen und manuell kopieren.',
  model: 'Modell',
  tokens: 'Tokens',
  tokenSplit: '{{input}} Eingabe, {{output}} Ausgabe',
  cost: 'Kosten',
  duration: 'Dauer',
};
