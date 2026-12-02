import type { CompleteCatalog } from '../../catalog.ts';
import type { mouthpiece as mouthpieceEn } from '../../en/pages/mouthpiece.ts';

/** Mirrors `en/pages/mouthpiece.ts` key for key. */
export const mouthpiece: CompleteCatalog<typeof mouthpieceEn> = {
  title: 'الناطق بالنيابة',
  materialLabel: 'المادة المرجعية',
  intentLabel: 'ما أقصده',
  generate: 'توليد',
  generating: 'جارٍ التوليد…',
  regenerate: 'إعادة التوليد',
  resultTitle: 'المسودة',
  empty: 'لا توجد مسودة بعد.',
  copy: 'نسخ',
  copyFailed: 'فشل النسخ. حدّد المسودة وانسخها يدويًا.',
  model: 'النموذج',
  tokens: 'الرموز',
  tokenSplit: '{{input}} إدخال، {{output}} إخراج',
  cost: 'التكلفة',
  duration: 'المدة',
};
