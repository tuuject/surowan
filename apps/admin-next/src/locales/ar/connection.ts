import type { CompleteCatalog } from '../catalog.ts';
import type { connection as connectionEn } from '../en/connection.ts';

/** Mirrors `en/connection.ts` key for key; plural keys add the CLDR Arabic categories. */
export const connection: CompleteCatalog<typeof connectionEn> = {
  save: 'حفظ وتطبيق',
  saving: 'جارٍ الحفظ…',
  discard: 'تجاهل التغييرات',
  unchanged: 'لا تغييرات غير محفوظة',
  pending_zero: 'لا تغييرات غير محفوظة',
  pending_one: 'تغيير واحد غير محفوظ',
  pending_two: 'تغييران غير محفوظان',
  pending_few: '{{count}} تغييرات غير محفوظة',
  pending_many: '{{count}} تغييرًا غير محفوظ',
  pending_other: '{{count}} تغيير غير محفوظ',
  invalid: 'أصلح الحقول المميّزة قبل الحفظ.',
  conflict: 'عُدّلت الإعدادات في مكان آخر قبل الحفظ. اختر «تجاهل التغييرات» لتحميل أحدث الإعدادات ثم عدّل مرة أخرى.',
  sections: {
    navigation: 'أقسام النموذج',
    jump: 'الانتقال إلى القسم',
    invalid: '، يحتاج إلى تصحيح',
    changed: '، تغييرات غير محفوظة',
  },
  token: {
    removePlanned: 'ستُزال الكلمة عند الحفظ.',
    undoRemove: 'التراجع عن الإزالة',
    invalid: 'يجب أن يكون رمز البوت نصًا غير فارغ بلا مسافات أو أسطر جديدة (حتى 4096 حرفًا).',
  },
};
