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
  reloadFailed: '无法读取最新设置：{{message}}',
  recoveryNeeded: '设置已写入，但无法读回最新配置。请重新载入或放弃更改以载入已保存的设置，之后再保存。',
  sections: {
    navigation: '表单分区',
    jump: '跳转到分区',
    invalid: '，有待修正项',
    changed: '，有未保存修改',
  },
  token: {
    removePlanned: '保存后会将 Token 移除。',
    undoRemove: '撤销移除',
    clearWithChanges_one: '连接会停止并断开，此操作无法撤销。同时会移除 Token 并保存其余 {{count}} 项改动。',
    clearWithChanges_other: '连接会停止并断开，此操作无法撤销。同时会移除 Token 并保存其余 {{count}} 项改动。',
    invalid: 'Token 不能为空，也不能包含空白或控制字符（最多 4096 个字符）。',
    nameReserved: '条目名不能使用 __proto__、constructor 或 prototype。',
    entryMissing: '选中的钥匙链条目已不存在，请选择其他条目或输入新的 Token。',
  },
};
