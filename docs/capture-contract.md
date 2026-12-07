# 可见页面采集核心契约

本模块是无驱动、无 I/O 的内存采集核心。它不能打开微信、浏览朋友圈或公众号，也没有接入桌面、OCR、可访问性服务或模型。未来本机驱动负责在用户授权范围内智能浏览本人账号页面并提供可见观测，无需手工上传；本实现只定义和测试驱动与核心之间的边界。网页不可见内容、历史权限限制和未展开内容不得推断为已采集。

## 会话与观测

```js
import { CaptureSession } from '../lib/capture.mjs';
const capture = new CaptureSession({ accountId: 'explicit-self-account', maxPages: 100, maxItems: 500, maxNoNewPages: 3 });
const state = capture.observePage({
  accountId: 'explicit-self-account',
  fingerprint: 'stable-visible-page-fingerprint',
  items: [{
    accountId: 'explicit-self-account', // 当前浏览账号，不等于文章作者
    authorId: 'explicit-self-account', authorVerified: true,
    sourceType: 'moments', // moments 或 wechat
    title: '页面标题', body: '完整原文',
    publishedAt: '2026-12-01', datePrecision: 'day',
    textComplete: true, truncated: false, expanded: true,
    sourceUrl: '', topics: [],
    evidenceRefs: ['evidence/session-1/page-001.png']
  }]
});
```

必须显式绑定本人 `accountId`。核心不能自行证明账号属于本人；未来驱动/用户负责核实。页面和每一条观测必须与会话账号完全一致。错误账号、非法证据路径会使整页拒绝，不产生部分写入。`authorId` 表示实际作者，必须已经核实且与会话 `accountId` 完全一致；即使 `authorVerified: true`，其他作者也会被标为 `author-account-mismatch`，不可确认或导出。当前契约仅归档本人发布内容；不能将账号绑定当作作者确认。

证据引用只能是非空本地相对路径，不允许绝对路径、URL、Windows 盘符、反斜杠、空路径段、`.`、`..`、百分号编码或查询/片段。引用仅保存，不访问或验证文件存在，也不能替代驱动侧的安全文件解析与符号链接控制。`sourceUrl` 是独立来源元数据，允许现有入库契约接受的不含凭据 HTTP(S) URL。

页面原始观测以结构化克隆保存，保留未知字段和所有证据引用，包括重复页与预算截断页。外部修改输入、快照或导出值不会修改会话。输入应为可结构化克隆的 JSON 风格值；核心不修改原始 OCR 文本。

## 核对与导出

缺失/不精确/无效日期、正文不完整、截断、未展开、作者未核实或入库字段不合法都成为 `needs-review`。日期必须是有效且精确的 `YYYY-MM-DD`，`datePrecision` 必须为 `day`；“昨天”、月级日期、非法日历日期不能自动补齐。完整观测最初也只为 `awaiting-confirmation`。

调用方必须在实际人工核对原文、日期、作者和完整性之后调用：

```js
capture.confirm(state.items[0].id, {
  accountId: 'explicit-self-account', by: 'human', reviewer: '本人'
});
const payload = capture.toImportPayload(); // { entries: [...] }
```

当前采用逐条显式确认的保守接口；未来可由真实用户批量审核多个完整候选，批量审核仍必须逐项满足相同账号、作者、精确日期及完整性门槛，不能让 OCR 自动确认。

OCR 或模型产生的 `humanConfirmed` 等字段没有任何效力。`by: 'human'` 是可信应用层接口声明，不是人工身份认证机制；未来 UI/驱动必须保证其来自真实用户核对，不能由 OCR 自动调用。待核对项不能直接确认；之后同身份的完整观测可补足候选项，但原始观测仍保留，且仍需人工确认。会话不写入数据库。

导出只包含已确认、完整、精确日期条目的 `title/body/sourceType/sourceUrl/publishedAt/topics`，可交给现有 JSON 导入预览。证据、原始观测、核对记录保存在会话快照，不伪装成现有条目字段。现有导入器要求 1..500 条，空导出应展示为无可导入项，不提交；超过 500 个已确认项会报 `import-batch-limit`。默认 `maxItems=500`。

**入库去重：** `LibraryStore` 对 moments 使用来源类型、发布日期及归一化正文共同去重，因此不同日期同文可分别入库；同一天同文仍合并。相同非空来源 URL 始终视为同一项目。note/wechat 保持正文或 URL 去重。日期未知或同一天两次完全同文，目前缺少稳定发布 ID，仍可能合并，不能据此宣称完整覆盖。单所有者库尚未持久保存采集账号字段，多个本人账号同日同文也可能合并。

## 跨页身份与停止

候选身份由账号、来源类型、作者、原始日期值、日期精度、NFC/空白归一化正文、来源 URL 组成 SHA-256。相同身份跨页合并候选，保留每次原始观测；日期不同的相同正文保留为不同候选。日期未知值不同或截断正文变化不强行合并，以免误合；未来驱动可提供额外证据供人工核对。页面 fingerprint 必须由驱动稳定生成，不能随时间戳随机变化；任何曾见 fingerprint 再现都会停止。

`maxItems` 计入所有独立候选，包括待核对项；达到预算时不再提取该页其余候选，但仍保留整页原始观测。连续无新候选页达到 `maxNoNewPages` 停止。`maxPages` 计已接受原始页面，包括重复停止页。

状态为 `running`、`paused`、`stopped`、`cancelled`。`pause()` 保留进度并禁止继续观测；仅 `paused` 可 `resume()`。`cancel()` 终止观测、确认和导出，保留快照供审计。预算/重复/可见历史末尾停止不能用恢复绕过。停止 reason 为 `max-items`、`max-pages`、`no-new-items`、`repeated-fingerprint`、`visible-history-end`；暂停/取消分别为 `paused`/`cancelled`，运行中为 `null`。同页触发多个条件时依次优先：重复 fingerprint、条目预算、可见历史末尾、页预算、连续无新项。

`coverage.complete` 始终为 `false`，scope 始终为 `observed-visible-pages-only`。即使驱动报告 `endOfVisibleHistory: true`，也只证明已到当前可见范围末尾，不证明本人全部朋友圈、全部公众号文章或全部经历被覆盖。

## 验证

无需安装依赖：`node --test test/capture.test.mjs`。测试覆盖账号隔离、日期/完整性门槛、OCR 不等于人工确认、兼容导入字段、原始证据保存与隔离、跨页重复、不同日期同文、预算、重复 fingerprint、暂停/恢复/取消及覆盖边界。
