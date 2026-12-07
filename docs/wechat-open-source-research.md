# 微信公众号与朋友圈自动浏览：开源项目证据调研

调研日期：2026-12-07（Asia/Shanghai）。目标环境：Windows 微信 **4.2.0.53**。目标：自动发现并浏览本人公众号文章与本人朋友圈，不要求逐篇手工提供链接。

## 结论

**本次没有找到已由独立运行证据证明、可在微信 4.2.0.53 上同时完成公众号身份发现、历史文章采集和本人朋友圈采集的现成开源方案。** 不应承诺安装某个项目即可完成。现阶段可落地的方向是：公众号优先复用本人已登录的官方公众号后台，通过页面确认账号身份并枚举可见历史；朋友圈另做当前客户端的只读界面可访问性验证，验证通过后才实现窄范围自动翻页与保存。两条采集路径应分开验收。

这是一份静态证据调研，**不是兼容性实测报告**。只通过 GitHub 公共 REST API 实际读取了 README、LICENSE、部分源码及 issue/PR；未安装、构建、运行任何第三方程序，未登录微信、未接触私人内容或凭据。raw.githubusercontent.com 的抓取被工具 SSRF 保护拒绝，随后改用公开 api.github.com 的内容接口成功读取；未通过搜索摘要替代原文。

## 证据边界

- “已核实”仅表示公开文件确实这样写、源码确有相应逻辑；不代表当前微信服务端接受请求。
- “项目声称/文档提供”表示维护者声明或 API 文档，不能等同本机验证。
- 客户端 UI 路径必须匹配精确版本；Web 公众号后台方案通常不依赖桌面微信版本，但仍依赖账号权限、登录和服务端接口。
- “本人公众号”可能指本人运营的号，也可能指本人关注的号。两个范围不同：运营身份可从后台账号确认；“已关注列表”不能从公众号搜索结果推断。本文分别说明。
- 不以名称、头像或文章作者显示名单独认定身份。公众号应核对后台账号、公众号 ID/原始 ID/稳定标识与文章归属；朋友圈应先确认当前微信账号，再进入本人主页/相册，不能把全体好友时间线直接当作本人历史。

## 项目对照

| 项目 | 已读取的能力证据 | 4.2.0.53 | 历史发现与身份 | 朋友圈 | 登录、解密与注入 | 许可 |
|---|---|---|---|---|---|---|
| cluic/wxauto | README 标注微信 3.9.X；源码 `VERSION = '3.9.11.17'`；UIAutomation 操作 | 无匹配支持证据，不能认定兼容 | `GetMyInfo()` 文档可取自身微信号；没有证据表明自动发现本人运营公众号或全部关注公众号历史 | 文档有 `Moments()`、`GetMoments(next_page=True)`、`SaveImages()`；不等于本人相册全量归档 | 依赖已登录桌面窗口；所查路径是 UI 自动化，无需本地微信数据库解密或 DLL 注入；不是全仓安全审计结论 | LICENSE Apache-2.0；README 另写禁止实际生产、非法和商业用途，存在文本冲突须确认 |
| wechat-article/wechat-article-exporter | README 有公众号关键词搜索、文章列表缓存、过滤和多格式导出；同时明确停止维护 | Web 路径，桌面版本不是主要依赖；当前完整同步已被作者声明失效 | 原理为公众号后台“写文章时搜索其他号文章”；扫码需有可登录公众号；不能因此自动获得个人微信关注列表 | 未见支持 | 公众号扫码会话；评论/阅读等扩展数据需抓包 credentials；主路径不要求微信本地数据库解密/注入 | MIT |
| rachelos/we-mp-rss（WeRSS） | README 有订阅、定时采集、RSS、导出；源码有搜索路由、公众号列表和分页历史端点 | Web/HTTP/Playwright 路径，不能用“不依赖桌面版本”冒充“4.2 已验证” | `/search/{kw}` 为关键词搜索；`GET mps` 读本系统订阅表；并非个人微信全部关注列表。历史接口存在但当前服务端可用性未知 | 未见支持 | 公众号后台扫码，持久化 token/cookies；微信读书替代模式需 Cookie；所查采集路径未要求本地微信数据库解密/进程注入 | LICENSE 正文 MIT；GitHub 元数据返回 NOASSERTION，优先看正文 |
| letuswerss/werss（另一个 WeRSS） | README 提供自托管、Playwright、web/api/app、RSS、定时任务 | 未见精确版本验证 | 具备订阅和文章列表管理声明；未独立验证自动身份发现及历史完整性 | README 未声称支持 | 后台本地用户认证与平台扫码授权是不同层；README 提到授权二维码过期通知；不能推断免登录。仅 README 不足以审计所有采集模式 | LICENSE 正文 MIT |

### wxauto：有朋友圈 API 文档，但版本不符合

已读取 [README](https://github.com/cluic/wxauto/blob/05e5a52379c99f401dc512acfdd811b3d701da8b/README.md)、[微信类文档](https://github.com/cluic/wxauto/blob/05e5a52379c99f401dc512acfdd811b3d701da8b/docs/class/WeChat.md)、[朋友圈类文档](https://github.com/cluic/wxauto/blob/05e5a52379c99f401dc512acfdd811b3d701da8b/docs/class/Moment.md)、[主源码](https://github.com/cluic/wxauto/blob/05e5a52379c99f401dc512acfdd811b3d701da8b/wxauto/wxauto.py)、[LICENSE](https://github.com/cluic/wxauto/blob/05e5a52379c99f401dc512acfdd811b3d701da8b/LICENSE)。

源码定位 `WeChatMainWndForPC`，并依赖窗口子控件结构；`_checkversion()` 调用还被注释掉，因此“没有报版本错误”也不能作为兼容证据。朋友圈文档返回 sender/content/time/img_count/comments/likes 等字段，支持翻页与图片保存，但没有据此证明本人相册入口、全部历史、视频下载、绝对时间解析、删除内容、可见性范围或翻页无遗漏。不能把文档里的朋友圈能力直接搬到 4.2.0.53，也不建议为此降级现有微信。

许可证文件是 Apache-2.0，但 README 额外限制用途；这属于需向维护者澄清的分发/使用文本冲突，不能简单写成“可自由商用”，也不能仅根据 README 否定 LICENSE 的全部授权效力。

### wechat-article-exporter：当前不能作为一键历史同步主方案

已读取 [README](https://github.com/wechat-article/wechat-article-exporter/blob/590710b3d3cb049d0a9d31e264b6d6607b82236b/README.md)、[LICENSE](https://github.com/wechat-article/wechat-article-exporter/blob/590710b3d3cb049d0a9d31e264b6d6607b82236b/LICENSE)、[停止维护说明 #200](https://github.com/wechat-article/wechat-article-exporter/issues/200)。

当前 README 写明 **2026-07-30 停止维护，2026 年 10 月在线网站下线**，原因是微信关闭上游核心接口。#200 还明确剩余 Credential 通道需要不少手工操作、从未真正接入主流程，作者不把它视作替代方案。此处确认的是作者公开报告，未自行调用服务端复现。旧版特性清单和 Docker/Cloudflare 部署文档不能反驳当前停维说明；“能部署旧代码”不等于“能取得历史列表”。它的导出和文章解析实现仍可作为开发参考，但不推荐承诺即装即用。

### WeRSS：先识别具体仓库，再看接口是否仍然有效

GitHub 仓库搜索确定常见项目是 `rachelos/we-mp-rss`，不是 `rachelos/WeRSS`（该路径 API 返回 404）；另有 `letuswerss/werss`。同名不代表相同维护者或兼容承诺。

读取 rachelos 项目的 [README](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/README.md)、[LICENSE](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/LICENSE)、[公众号路由](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/apis/mps.py)、[公众号扫码驱动](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/driver/wx.py)、[HTTP 登录驱动](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/driver/wx_api.py)。搜索需要关键词，已有订阅表不是自动读取微信关注列表。登录驱动访问 mp.weixin.qq.com 并保存 cookies/token；后者含打印 cookies/token 的代码，若今后评估运行，应先去除敏感日志，本文未获取真实值。

历史源码 [api.py](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/core/wx/model/api.py) 调 `/cgi-bin/appmsg`；[app.py](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/core/wx/model/app.py) 与 [web.py](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/core/wx/model/web.py) 调 `/cgi-bin/appmsgpublish`，使用 `fakeid`、`begin`、`count`、token。遇到接口错误会转 [free_publish.py](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/core/wx/model/free_publish.py)，依次探测 free_publish/publish/appmsgpublish/appmsg。**代码里有备用端点不证明这些端点现在能对目标账号列全历史，也不证明响应属于指定 fakeid。** 必须做账号归属、分页连续性和数量核对，防止取到登录号自己的发布列表而误当目标号列表。

尤其要注意 [微信读书采集文档](https://github.com/rachelos/we-mp-rss/blob/8fe5bf93874383b5956026f3747885e3674b1857/docs/weread-mp.md) 已明确：旧 `/web/mp/articles` 列表接口废弃；当前 `/api/mp/cover` **每次只返回最新一篇**，无法回补历史；Cookie 过期需重新获取。这里“旧接口实测错误 -2041”是项目作者的实测描述，本次未复现。该替代路径既不满足完整历史，也不满足完全无需手工会话处理，不推荐作为本需求的主路径。

另读取 [letuswerss README](https://github.com/letuswerss/werss/blob/0862aab90d7aea91e776bcdab4b495a727f12051/README.md)、[LICENSE](https://github.com/letuswerss/werss/blob/0862aab90d7aea91e776bcdab4b495a727f12051/LICENSE)。其自托管、定时与导出能力可以作后续文章库参考；本次仅对该变体核对 README/许可，未审计其采集源码，不把其多模式声明视为接口已恢复。

## 精确版本交叉检查

通过公开 GitHub issue 搜索检查 `repo:cluic/wxauto "4.2.0.53"` 与 `repo:rachelos/we-mp-rss "4.2.0.53"`，本次各返回 0 条。这只是检索结果，不能证明全网不存在支持。

全站检索找到 [WeChatAgent PR #55](https://github.com/sourcepro5/WeChatAgent/pull/55)，标题明确切换到 4.2.0.53；读取时为 **open、merged=false**。PR 声称 Node.js 测试 45 项通过，范围是桌面发送器、Reader、桥接及会话身份，未证明公众号历史或朋友圈采集。其 [当前 README](https://github.com/sourcepro5/WeChatAgent) 发行版仍写 4.2.0.12，包含数据库验证与默认 Hook 路径。因此不能把未合并 PR 的版本字符串当成本任务兼容验证，也不能把聊天读取/发送项目视作朋友圈归档工具。本次未深入核对其组件许可，未将其列入推荐安装方案。

## 建议的实施顺序（本次未实施）

1. **先用现有已登录官方页面完成身份发现。** 若为本人运营公众号，从公众号后台账号切换/资料页面读取稳定标识并核对；无需逐篇提供链接。若为本人关注的公众号，需另验证当前客户端是否能枚举关注列表，关键词搜索不能替代。
2. **公众号先做可见页面的小范围试采。** 自动导航后台已发表/内容管理历史列表，读取 2 页以上，核对账号标识、首尾时间、文章数、重复项与原文归属。账号无后台权限时，这条路径不能据此覆盖其关注的所有号。
3. **朋友圈先做 4.2.0.53 UI 可读性探针。** 在已登录微信中确认自身账号，定位本人朋友圈/相册，先读取少量本人条目，检查文字、时间与图片入口是否可访问。桌面原生窗口不能由普通网页 DOM 工具直接读出；需要当前环境具备原生 UIAutomation/截图能力，否则应如实报告工具缺口。
4. **验证通过后再实现增量只读采集。** 文章稳定 ID/原文 URL 去重；朋友圈优先真实条目 ID，否则明确使用内容、时间和媒体组合键的局限。记录每次覆盖范围与停止原因，不能把加载结束等同全部历史。
5. **复用开源中的局部实现。** wxauto 用作 UI 控件与朋友圈对象设计参考；WeRSS 用作文章存储、订阅调度和 RSS 输出参考；exporter 用作文章格式导出参考。当前没有充分证据支持直接安装这三者解决全部需求。

无需手工链接不等于免登录或免平台确认：首次扫码、登录失效、平台确认通常仍需账号本人完成。后续若确有必要使用抓包、读取数据库密钥或注入，须另行说明精确需求和授权；本推荐不以这些手段作为默认前提。

## 必须保留的未知项与验收条件

- 本机 4.2.0.53 的公众号入口、本人相册入口和 UIAutomation 树是否可读：未测。
- 本人是否拥有公众号后台运营权限；“本人公众号”实际范围：未获私人数据，未确认。
- 登录身份、目标公众号稳定 ID 的实际对应关系：未测，不能仅昵称匹配。
- WeRSS 历史端点当前对目标号的授权、可用性与返回归属：未测；备用端点不是成功证据。
- 历史可追溯范围、删除内容、好友可见权限、图片原图/视频、评论可见性、限流与验证码：均未测，不能承诺完整导出。
- wxauto 4.2.0.53 精确兼容性：没有证据；旧版 API 仅作参考。
- 许可证解释冲突及后续选用组件的传递依赖许可：安装前仍需逐项核对，本文没有做完整依赖法律审计。

验收时应分别报告：账号身份已确认、公众号历史覆盖到何时/多少页、朋友圈本人条目覆盖到何时/多少条、失败或权限边界、重复与缺失检查结果。只有真实环境的这些记录足够，才能称“已验证可用”。
