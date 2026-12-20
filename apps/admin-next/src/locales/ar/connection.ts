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
  pending_two: 'تغييران لم يُحفَظا',
  pending_few: '{{count}} تغييرات غير محفوظة',
  pending_many: '{{count}} تغييرًا غير محفوظ',
  pending_other: '{{count}} تغيير غير محفوظ',
  invalid: 'أصلح الحقول المميّزة قبل الحفظ.',
  conflict: 'عُدّلت الإعدادات في مكان آخر قبل الحفظ. اختر «تجاهل التغييرات» لتحميل أحدث الإعدادات ثم عدّل مرة أخرى.',
  reloadFailed: 'تعذّرت قراءة أحدث الإعدادات: {{message}}',
  recoveryNeeded:
    'حُفظت الإعدادات لكن تعذّرت قراءة أحدث نسخة. أعد التحميل أو تجاهل التغييرات لتحميل الإعدادات المحفوظة قبل الحفظ مرة أخرى.',
  sections: {
    navigation: 'أقسام النموذج',
    jump: 'الانتقال إلى القسم',
    invalid: '، يحتاج إلى تصحيح',
    changed: '، تغييرات غير محفوظة',
  },
  token: {
    removePlanned: 'سيُزال رمز البوت عند الحفظ.',
    undoRemove: 'التراجع عن الإزالة',
    clearWithChanges_zero:
      'سيتم قطع الاتصال ولا يمكن التراجع عن ذلك. سيؤدي هذا إلى إزالة الرمز وحفظ {{count}} تغيير آخر معلّق.',
    clearWithChanges_one:
      'سيتم قطع الاتصال ولا يمكن التراجع عن ذلك. سيؤدي هذا إلى إزالة الرمز وحفظ تغيير واحد آخر معلّق.',
    clearWithChanges_two:
      'سيتم قطع الاتصال ولا يمكن التراجع عن ذلك. سيؤدي هذا إلى إزالة الرمز وحفظ تغييرين آخرين معلّقين.',
    clearWithChanges_few:
      'سيتم قطع الاتصال ولا يمكن التراجع عن ذلك. سيؤدي هذا إلى إزالة الرمز وحفظ {{count}} تغييرات أخرى معلّقة.',
    clearWithChanges_many:
      'سيتم قطع الاتصال ولا يمكن التراجع عن ذلك. سيؤدي هذا إلى إزالة الرمز وحفظ {{count}} تغييرًا آخر معلّقًا.',
    clearWithChanges_other:
      'سيتم قطع الاتصال ولا يمكن التراجع عن ذلك. سيؤدي هذا إلى إزالة الرمز وحفظ {{count}} تغيير آخر معلّق.',
    invalid: 'يجب أن يكون رمز البوت نصًا غير فارغ بلا مسافات أو محارف تحكم (حتى 4096 حرفًا).',
    nameReserved: 'لا يُسمح باسم الإدخال __proto__ أو constructor أو prototype.',
    entryMissing: 'إدخال سلسلة المفاتيح المحدد لم يعد موجودًا. اختر إدخالًا آخر أو أدخل رمزًا جديدًا.',
  },
};
