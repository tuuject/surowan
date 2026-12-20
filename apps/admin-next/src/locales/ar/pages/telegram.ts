import type { CompleteCatalog } from '../../catalog.ts';
import type { telegram as telegramEn } from '../../en/pages/telegram.ts';

/** Mirrors `en/pages/telegram.ts` key for key; plural keys add the CLDR Arabic categories. */
export const telegram: CompleteCatalog<typeof telegramEn> = {
  title: 'إعدادات Telegram',
  description: 'اربط Surowan بـ Telegram.',
  connectionTitle: 'الاتصال',
  fieldStatus: 'الحالة',
  fieldSince: 'منذ',
  fieldBot: 'البوت',
  noBot: 'لا هوية بعد',
  status: {
    disabled: 'معطّل',
    connected: 'متصل',
    network_error: 'خطأ في الشبكة',
    config_error: 'خطأ في الإعدادات',
  },
  reason: {
    unauthorized: 'رُفض الرمز.',
    conflict: 'الرمز قيد الاستخدام من عملية أخرى.',
    token_unreadable: 'تعذّرت قراءة مصدر الرمز.',
  },
  tokenTitle: 'رمز البوت',
  tokenConfigured: 'يوجد رمز مُعدّ.',
  tokenMissing: 'لا يوجد رمز مُعدّ.',
  sectionMissing: 'لا إعدادات Telegram بعد. حفظ رمز ينشئها.',
  tokenLabel: 'رمز بوت جديد',
  clear: 'مسح الرمز',
  clearTitle: 'مسح رمز بوت Telegram؟',
  clearDescription: 'يتوقف Telegram وينقطع الاتصال. تُحتفظ بإعدادات Telegram الأخرى. لا يمكن التراجع عن هذا.',
  clearConfirm: 'مسح الرمز',
  readFailed: 'تعذّرت قراءة إعدادات Telegram',
  bucketTitle: 'دفعات الرسائل',
  bucketDescription: 'الحفظ يسري من الدفعة التالية. الدفعة التي بدأت بالتجميع تحتفظ بتوقيتها.',
  bucketFields: {
    window: {
      label: 'أدنى مدة انتظار (ثانية)',
      help: 'تستمر الدفعة في التجميع هذه المدة على الأقل.',
    },
    max: {
      label: 'أقصى مدة انتظار (ثانية)',
      help: 'تُحتسب من أول رسالة في الدفعة. لا تتجاوزها التمديدات أبدًا.',
    },
    bump: {
      label: 'تمديد لكل رسالة (ثانية)',
      help: 'كل رسالة جديدة تُبقي الدفعة في التجميع هذه المدة على الأقل بعد وصولها. 0 يعني بلا تمديد.',
    },
  },
  bucketMaxFollowsWindow: 'مثل أدنى مدة الانتظار',
  bucketErrors: {
    integer: 'أدخل عددًا صحيحًا من الثواني',
    range: 'يجب ألا يتجاوز {{max}}',
    belowWindow: 'يجب ألا يقل عن أدنى مدة انتظار',
  },
  bucketRunning: 'قيد التشغيل: {{value}}',
  triggerKeywordsTitle: 'الكلمات المفتاحية المشغّلة',
  triggerKeywordsDescription:
    'الحفظ يسري فورًا. تطابق الكلمات نص الرسالة أو التسمية التوضيحية دون حساسية لحالة الأحرف. المحادثات في وضع «فقط /ask» لا تستخدم الكلمات المفتاحية.',
  triggerKeywordsDescriptionDiscord:
    'الحفظ يسري فورًا. تطابق الكلمات نص الرسالة دون حساسية لحالة الأحرف. القنوات في وضع «الإشارات @ فقط» لا تستخدم الكلمات المفتاحية.',
  triggerKeywordsLabel: 'الكلمات المفتاحية المشغّلة العامة',
  triggerKeywordsHelp: 'اضغط Enter أو «إضافة»؛ تُتجاهل الإدخالات الفارغة والتكرارات غير الحساسة لحالة الأحرف.',
  triggerKeywordsPlaceholder: 'أدخل كلمة مفتاحية',
  triggerKeywordsAdd: 'إضافة',
  triggerKeywordsEmpty: 'لا توجد كلمات مفتاحية عامة مُعدّة.',
  triggerKeywordsNone: 'لا شيء',
  botMessagesTitle: 'البوتات الأخرى',
  botMessagesDescription: 'تغيير هذا الإعداد يوقف عمليات التشغيل الجارية.',
  botMessagesLabel: {
    telegram: 'معالجة رسائل البوتات الأخرى',
    discord: 'معالجة رسائل البوتات الأخرى وخطافات الويب',
  },
  botMessagesOn: 'تُحفظ هذه الرسائل، لكنها لا تبدأ ردًا بمفردها.',
  botMessagesOff: 'تُتجاهل هذه الرسائل.',
};
