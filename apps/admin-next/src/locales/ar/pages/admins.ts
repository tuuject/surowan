import type { CompleteCatalog } from '../../catalog.ts';
import type { admins as adminsEn } from '../../en/pages/admins.ts';

/** Mirrors `en/pages/admins.ts` key for key. */
export const admins: CompleteCatalog<typeof adminsEn> = {
  adminAdded: 'أُضيف مشرف البوت',
  adminRemoved: 'أُزيل مشرف البوت',
  colActions: 'الإجراءات',
  hostSwitch: 'المنصة',
  telegram: {
    invalidUserId: 'أدخل معرّف مستخدم Telegram من 1 إلى 15 رقمًا.',
    addDescription: 'أدخل معرّف مستخدم Telegram الرقمي للحساب الذي يجب أن يتحكم بالبوت.',
    userIdPlaceholder: 'مثال: 123456789',
  },
  discord: {
    invalidUserId: 'أدخل معرّف مستخدم Discord من 17 إلى 19 رقمًا.',
    addDescription: 'أدخل معرّف مستخدم Discord للحساب الذي يجب أن يتحكم بالبوت.',
    userIdPlaceholder: 'مثال: 123456789012345678',
  },
  addAdmin: 'إضافة مشرف بوت',
  loadingAdmins: 'جارٍ تحميل مشرفي البوت…',
  emptyAdmins: 'لا يوجد مشرفو بوت مُعدّون.',
  addTitle: 'إضافة مشرف بوت',
  adding: 'جارٍ الإضافة…',
  add: 'إضافة',
  remove: 'إزالة',
  removeTitle: 'إزالة المشرف {{id}}؟',
  removeDescription: 'لن يتمكن بعد الآن من تنفيذ أوامر البوت. يسري هذا فورًا.',
  removeConfirm: 'إزالة المشرف',
};
