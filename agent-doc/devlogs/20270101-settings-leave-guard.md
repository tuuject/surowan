# Surowan - 20270101 会话选项页的离开确认与保存提示的位置

## 背景

#243 的 QA 报告了会话选项页两个原有的问题，维护者要求修复：

- 有未保存的修改时，点链接、后退或刷新页面都不提醒，修改直接丢失。会话选项页上线时（`20261225-admin-group-options.md`）把这一条记为已知限制。
- 手机宽度下，保存后的提示会盖住整个保存栏约 4 秒。桌面宽度也会盖住保存栏左侧的状态文字。

## 主要变更

### 1. 离开前确认

新组件 `UnsavedChangesGuard`（`apps/admin-next/src/components/business/unsaved-changes-guard.tsx`）用 TanStack Router 的 `useBlocker` 拦住离开当前路径的导航，弹出确认框；刷新和关闭标签页由浏览器自带的提示处理。会话选项页在有修改或有待修正的字段时启用它。

- 正在保存时点了离开：保存成功后导航自动继续，失败则继续询问。
- 写入成功、只差重新读取（recovery）时不询问，因为修改已经在文件里。
- 登出时的跳转带 `ignoreBlocker`（`src/routes/__root.tsx`），会话已经失效，不能被确认框拦住。

没有用 `useBlocker` 的 `withResolver`，而是自己保存待回答的导航。浏览器后退时地址先变，路由库在用户选择留下后用 `history.go` 补回。如果弹框开着时用户自己按前进回到了本页，这一步就无处可走，路由库会因此忽略下一次后退，地址和页面对不上。现在回到本页时弹框自动关闭，那次后退按「未拦截」结束：

```tsx
if (current.pathname === next.pathname) {
  // ...
  answer(false);
  return false;
}
```

目前只有会话选项页有这个确认，其他设置页没有改。

### 2. 提示让开保存栏

`ActionBar` 本来就会测量自己的高度，写成 `--app-action-bar-clearance`。这个变量原来写在页面根元素上，现在写在文档根元素上，页面之外的 `Toaster` 用它抬高提示。保存栏换行或带错误信息变高时，提示跟着上移；没有保存栏的页面位置不变。所有带保存栏的设置页都生效。

### 3. skills-lock.json

#243 改了两个产品知识 skill 的 `provenance.md`，没有更新 `skills-lock.json`，每次安装依赖都会让它变成已修改。这里补上新的哈希。

## 验证

```bash
pnpm run lint                 # exit 0
pnpm run check                # exit 0
pnpm test                     # 701 files，3970 passed，2 skipped
pnpm --filter surowan-admin-next run build   # exit 0
playwright test（除 30-dev-mock）             # 76 passed，含新增的 8 个
playwright test 30-dev-mock --workers=1      # 4 passed
```

独立 QA 走了两轮。第一轮发现了上面的「后退再前进」问题，第二轮确认修好。七个设置页在 1440、390、320 宽度下，提示与保存栏的间距是 8–16px。QA 提到、没有处理的情况：

- 「模型正在使用」确认框开着时按后退，离开确认会叠在它上面。
- 844×390 横屏同时出现四条提示时，最上面一条会超出屏幕。
- 脚本在同一瞬间触发「继续编辑」和后退时不会询问，间隔 1 毫秒以上就正常。

未执行：Firefox、Safari 和真机；浏览器自己的后退按钮（用 `history.back()` 代替）。

## 提交

```txt
75ce13f2 Guard unsaved chat options and keep toasts off the save bar
8b0e9b22 chore: add leave guard capture scenes
2812f910 chore: refresh the product knowledge hashes in skills-lock.json
```
