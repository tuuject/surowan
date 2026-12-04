import type { CompleteCatalog } from '../../catalog.ts';
import type { discord as discordEn } from '../../en/pages/discord.ts';

/** Mirrors `en/pages/discord.ts` key for key; plural keys add the CLDR Arabic categories. */
export const discord: CompleteCatalog<typeof discordEn> = {
  title: 'إعدادات Discord',
  description: 'ربط Surowan بـ Discord.',
  connectionTitle: 'الاتصال',
  fieldStatus: 'الحالة',
  fieldSince: 'منذ',
  fieldBot: 'الروبوت',
  reason: {
    unauthorized: 'رفض Discord الرمز.',
    token_unreadable: 'تعذّرت قراءة مصدر الرمز.',
    intent_missing: 'خيار Message Content Intent غير مفعّل.',
    gateway_refused: 'رفض Discord الاتصال.',
  },
  guide: {
    disabled: 'لم يُضبط أي رمز، لذا Discord متوقف. احفظ رمز الروبوت للاتصال.',
    networkErrorTitle: 'تعذّر الوصول إلى Discord',
    networkError: 'يواصل الروبوت المحاولة ويعيد الاتصال تلقائيًا عند عودة Discord إلى الإتاحة.',
    unauthorizedTitle: 'رفض Discord الرمز',
    unauthorized:
      'الرمز أُلغي أو غير صحيح. أعد تعيينه من صفحة Bot لتطبيقك في Discord Developer Portal، ثم احفظ الرمز الجديد أدناه.',
    token_unreadableTitle: 'تعذّرت قراءة الرمز',
    token_unreadable: 'تعذّرت قراءة الرمز المحفوظ أو متغير البيئة أو الأمر الذي يشير إليه. احفظ الرمز مرة أخرى أدناه.',
    intent_missingTitle: 'خيار Message Content Intent غير مفعّل',
    intent_missing:
      'بدونه لا يرسل Discord نص الرسائل إلى الروبوت. افتح تطبيقك في Discord Developer Portal، وفي صفحة Bot فعّل Message Content Intent ضمن Privileged Gateway Intents واحفظ. ثم احفظ الرمز أدناه مرة أخرى (يكفي اختيار الإدخال المستخدم حاليًا) لإعادة الاتصال.',
    gateway_refusedTitle: 'رفض Discord الاتصال',
    gateway_refused:
      'أغلق Discord الجلسة بسبب إعدادات التجزئة أو إصدار API أو الـ Intents، ولن تغيّر إعادة المحاولة ذلك. راجع التطبيق في Discord Developer Portal ثم احفظ الرمز أدناه مرة أخرى (يكفي اختيار الإدخال المستخدم حاليًا) لإعادة الاتصال.',
  },
  tokenTitle: 'رمز الروبوت',
  tokenConfigured: 'تم ضبط رمز.',
  tokenMissing: 'لم يُضبط أي رمز.',
  sectionMissing: 'لا توجد إعدادات Discord بعد. يؤدي حفظ الرمز إلى إنشائها.',
  tokenLabel: 'رمز روبوت جديد',
  save: 'حفظ الرمز',
  saving: 'جارٍ الحفظ…',
  saved: 'تم حفظ رمز Discord',
  clear: 'مسح الرمز',
  clearTitle: 'هل تريد مسح رمز روبوت Discord؟',
  clearDescription: 'يتوقف Discord ويُقطع الاتصال. تبقى إعدادات Discord الأخرى كما هي. لا يمكن التراجع عن ذلك.',
  clearConfirm: 'مسح الرمز',
  cleared: 'تم مسح رمز Discord',
  readFailed: 'تعذّرت قراءة إعدادات Discord',
  manageChats: 'إدارة قنوات Discord',
};
