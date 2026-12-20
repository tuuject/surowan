import type { connection as connectionEn } from '../en/connection.ts';

export const connection: typeof connectionEn = {
  save: '保存并应用',
  saving: '保存中…',
  discard: '放弃修改',
  unchanged: '没有未保存的修改',
  pending_one: '{{count}} 项未保存修改',
  pending_other: '{{count}} 项未保存修改',
  invalid: '请先修正标出的字段再保存。',
  conflict: '保存前，配置已在别处被修改。点「放弃修改」载入最新设置后再编辑。',
  sections: {
    navigation: '表单分区',
    jump: '跳转到分区',
    invalid: '，有待修正项',
    changed: '，有未保存修改',
  },
  token: {
    removePlanned: '保存后会将 Token 移除。',
    undoRemove: '撤销移除',
    invalid: 'Token 不能为空，也不能包含空白或换行（最多 4096 个字符）。',
  },
};
