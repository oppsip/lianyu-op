# 连屿 · 个人 Agent 联邦通信试点

**第四阶段互操作验收** 运行 `npm run test:interop` 验证独立 Go 终端、Python SDK、TLS 和多方名册。见[联调手册](INTEROP.md)，含运营方检查和本机模型自检。

**第四阶段开发者试点** 运行 `npm run ecosystem` 验证三家运营方、第三方客户端和迁移交接。使用 `npm run ecosystem -- web` 管理应用授权、选择本机模型、导出签名通讯录。详见[开发者与运营方指南](ECOSYSTEM.md)和 [OpenAPI](sdk/openapi.yaml)。

**第三阶段邀请制试点** 通过 `npm run preview` 验证个人地址、可撤销 AI 名片和一对一联系审批。运行 `npm run preview -- web` 使用双人网页。见[试点指南、数据流和上线前检查](PREVIEW.md)。

**第二阶段已支持独立目录互联。** 执行 `npm run pilot` 自动验证两家运营方和两名用户之间的通信，或运行 `npm run pilot -- web` 打开双用户试点。见[独立部署、准入和迁移说明](FEDERATION.md)。

下文介绍保留的第一阶段单机开发版。五个预置个人节点连接两个公共服务节点和一个企业节点。各自拥有密钥、HTTP 端口和 SQLite 数据库。所有进程信任同一份本机目录，管理员拥有整台机器的权限。仅使用虚构身份和测试数据。

## 运行

需要 Node.js 22.13+，无需安装运行依赖。建议使用 Node.js 22 LTS。

```bash
npm start
```

在同一台机器的两个浏览器窗口分别打开终端输出的林澈、苏遥完整链接。链接的片段是个人节点访问令牌，勿分享或截图。首次启动生成演示会话，刷新页面会保留本标签页的登录状态。要使用空白数据，在新的 LIAN_DIR 中先执行 `node main.js init`，再执行 `node main.js run`。

1. 在林澈窗口确认苏遥发来的预约。在苏遥窗口查看结果。
2. 在林澈的私人空间填入未来的忙碌时段，例如 `2099-01-02 14:30`。在和苏遥的会话助手里开启自动回复。
3. 苏遥发起对应时段的预约。林澈节点只返回忙碌提示。关闭授权后，新邀请不再触发回复。每个联系人滚动 24 小时最多 5 次。预约采用北京时间，每次半小时。
4. 点击来信旁的旗帜提交举报，再通过管理命令查看。只有所选消息的签名原文与理由用于举报。屏蔽会同时撤销助理权限。

### 无网络监听权限时

`npm run console` 在独立目录 `.lian-console` 启动可切换身份的测试终端。它与网页版本共用请求处理器、签名验证及数据库逻辑，通过内存传递 HTTP 请求。首次启动后可逐行试用以下命令。后续以 list 显示的编号为准。

```text
accept 6
chat su 收到
use su
report 5 测试举报
use lin
list
quit
```

管理终端数据时在命令前设置 `LIAN_DIR=.lian-console`。这个入口允许切换所有测试身份，不能接入真实账号。

## 节点与治理

默认目录为 `.lian`，初次生成时可用 LIAN_PORT 更换基准端口。云湾 bay、松屿 pine 和澄湖 lake 使用 8400–8402，个人节点 lin、su、chen、lu 和 ye 使用 8410–8414。全部仅监听 127.0.0.1。可以停掉一体化演示进程，在独立终端运行下列两组命令。两侧必须使用同一份目录和密钥。

```bash
node main.js run bay lin lu
node main.js run pine su ye lake chen
```

服务节点在线、接收者个人节点离线时，密文进入收件箱。目标服务节点暂时不可用时，发送者的个人节点会保留队列并重试。界面双勾表示信箱已接收。管理员停用节点或限制账号时，投递可被明确拒绝。屏蔽只影响本地收取。已被对方保存的副本无法远程收回。

下列管理命令由有目录访问权的本机管理员串行执行。测试案例中林澈举报苏遥时，收件运营方为 pine。命令行会显示证据原文，请限制终端访问。处理结论与账号措施分开记录，管理日志在 admin.jsonl。受限用户可从“节点与身份”提交申诉和查看复核结论。

```bash
node main.js cases pine
node main.js review pine CASE_ID '核查结论'
node main.js account su suspend '测试限制'
node main.js account su restore '申诉复核通过'
node main.js node lake off
node main.js node lake on
```

### 迁移和备份

停止涉及的所有节点后执行 `node main.js move su lake`，再重启。程序将苏遥的密文信箱复制到 lake 并切换路由。个人密钥、地址和联系人保留，旧运营方保留原信箱和工单。迁移需要访问原信箱或备份，无法从彻底丢失的运营节点恢复未投递的消息。

离线备份包含个人密钥、加密数据库和联系人身份快照。还原需要同一信任目录且目标个人子目录不存在。下面的示例使用新目录，恢复后轮换 Web 和 PBX 访问令牌。不能同时运行同一身份的两个副本。

```bash
read -rs -p '请输入至少 14 位的备份口令 ' LIAN_PASSPHRASE
export LIAN_PASSPHRASE
node main.js backup lin .lian/lin.backup
destination=$(mktemp -d)
cp .lian/network.json "$destination/"
LIAN_DIR="$destination" node main.js restore lin .lian/lin.backup
unset LIAN_PASSPHRASE
LIAN_DIR="$destination" node main.js run lin
```

### 私人助理和语音

默认使用本机规则和笔记关键词搜索。配置 `LIAN_MODEL` 和可选 `LIAN_MODEL_PORT`（默认 11434）后，用户主动提问才将全部已保存笔记和问题提交到 127.0.0.1 上兼容 OpenAI 的 /v1/chat/completions。仅配置可信、无外发的本机推理服务。模型仅返回建议文本，无权发送消息、确认预约或执行工具。其他人的消息不会自动交给模型。

网页语音通话使用 WebRTC，信令走加密信箱。需要两个在线页面、可用麦克风和直连条件。没有外部 STUN、TURN 和后台唤醒。

已获授权的 Asterisk 测试分机可通过 AGI 使用来电留言功能。提供者需准备本机转写程序和提示音。它接听并录制经按键同意的留言，随后提取摘要与待办，不支持实时多轮语音对话。

- 配置本地提示音 lian-consent，明确说明助理身份、录制与转写用途、按 1 同意、拒绝或挂机的选择。
- 在工作区外准备仅 AGI 服务账号可读的配置，形如 `{"port":8410,"token":"独立的 pbx 值","transcriber":"/绝对路径/本地转写程序"}`。从林澈 key.json 中仅取 pbx 字段。禁止把个人密钥文件交给 PBX。
- 在隔离测试分机中依次执行 `Set(AGISIGHUP=no)`、`AGI(/绝对路径/tools/answer.mjs,/绝对路径/配置.json)` 和 `Hangup()`。确保 AGI 的 PATH 包含 Node.js。转写程序接收一个 WAV 路径，在标准输出返回文本。留言上限 60 秒，转写限时 90 秒，正常结束和捕获异常时清理临时文件。
- 个人节点离线投递会失败。来电转写仅在个人节点保留最近 50 条。网页支持手动录入测试。

## 测试和边界

`npm test` 运行内存传输集成测试。安装可选开发工具 jsdom 20 后，执行 `node tools/ui-check.mjs` 检查 DOM 交互。图标来自 Lucide，许可见 web/LICENSE-lucide。

[协议 v1 和信任边界](PROTOCOL.md) 描述请求封装和处理规则。当前版本未通过安全或合规审查。不要公开端口或部署真实用户服务。运营主体资格、实名核验、内容治理、个人信息处理与留存、AI 标识及适用评估备案、运营商授权需在真实业务上线前逐项完成验证。群组、公开发布、跨境互联和真实号码接入均未开放。
