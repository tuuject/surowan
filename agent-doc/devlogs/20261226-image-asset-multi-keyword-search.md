# Surowan - 20261226 生图素材搜索支持多关键词

## 背景

[#227](https://github.com/tuuject/surowan/issues/227)：用户要「雪乃碗和蓝色大肥鱼拥抱」的图。素材库里已有对 Agent 可见的「蓝色大肥鱼」三视图，关键词是 `whale girl`、`whale tail` 等英文。Agent 搜了 `蓝色大肥鱼 deepseek` 和 `鲸鱼 fish whale`，都没有结果，最后只用了雪乃碗的参考图。

原因有两处：

- `packages/image-service/src/assets.ts` 的 `imageAssetSearch` 把整段 `q` 当作一个 `LIKE '%…%'`，不按空白拆词。`雪乃 碗` 对不上名称「雪乃碗」。
- `search_image_assets` 的工具说明和生图 skill 只写了匹配哪些字段，没写整段必须连续出现。

生图记录列表在 #212 里已经按空白拆词并做 AND。素材搜索如果只做 AND，`蓝色大肥鱼 deepseek` 仍然找不到，因为素材里没有 `deepseek`。

## 主要变更

### 1. 列表搜索

`list` 与 `listAgentVisible` 共用新的列表搜索：

- 按空白拆词，重复词去掉。只有空白等于不搜索。
- 每个词是名称、描述、分类或关键词中的字面子串，不同词可以命中不同字段。
- 先返回命中全部词的素材，仍按创建时间从新到旧。
- 一个都没有时，回退到命中任意词的素材，按命中词数从多到少排，同分再按创建时间。

`imageAssetSearch` 仍是单词语匹配。生图记录列表自己拆词并做 AND，继续调用它，行为不变。

回放里的 `search_image_assets` 用同一套拆词、AND 优先和回退排序，避免回放结果和线上搜索不一致。

### 2. 说明

`search_image_assets` 的工具说明、生图 skill、素材列表的 MCP/CLI `q` 参数说明，以及中英文的图片生成指南和 HTTP 文档，都写明了上述规则。工具说明和 skill 还建议没有结果时改用单个角色名或更短的关键词再搜。

提示词素材搜索没有改，仍按整段子串匹配。

## 验证

```bash
pnpm run lint
# Checked 2157 files，No fixes applied.
pnpm run check
# 退出码 0
pnpm test
# Test Files 705 passed (705)，Tests 3915 passed (3915)
```

前两次完整 `pnpm test` 各有一条与本次改动无关的失败：`test/discord/sdk-lifecycle.test.ts` 的重连计数，以及 `test/cli/media-limits.test.ts` 的请求次数。单独重跑这两份文件都通过，第三次完整套件全部通过。

## 提交

```txt
a4ad8b70 Split image asset search on whitespace and fall back to any term
```
