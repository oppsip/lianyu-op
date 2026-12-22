# 第四阶段 · 开发者与多运营方试点

本阶段提供可复制到独立项目的客户端、应用授权界面、签名通讯录和多方路由交接。接口版本为 **Client API v1**，目前是试点规范草案。三家运营方均为本地测试实例，未接入实际运营商或发布到软件仓库。

## 快速验收

新增[独立 Go 终端、运营方联调和模型自检](INTEROP.md)。完整互操作套件运行 `npm run test:interop`。

| 命令 | 验证内容 |
| --- | --- |
| `npm run ecosystem` | 生成临时的三家运营方和三个个人节点，用内存传输验证 SDK、签名通讯录、预约、拒绝越权和跨运营方迁移 |
| `npm run ecosystem -- live` | 在可监听回环端口的机器上通过 HTTP 执行同一流程 |
| `npm run ecosystem -- web` | 在 .lian-ecosystem 保留六个测试实例，打印三名用户各自的登录链接 |
| `npm test` | 四个阶段的后端回归测试 |
| `npm run test:python` | 使用 Python 3 和进程管道验证跨语言请求、中文内容、重试、分页和权限拒绝 |
| `node tools/preview-ui-check.mjs` | 安装可选的 jsdom 20 后，验证名片、联系和应用授权界面 |

开发者网页演示采用 bay、pine、lake 三个服务端口 9000–9002，林澈、苏遥、陈之南的个人端口为 9010–9012。新建的测试账号需要先按[第三阶段流程](PREVIEW.md)通过名片建立联系。已有邀请制个人节点也可以使用「应用与数据」，无需切换到演示目录。

### 向本机应用授权

1. 打开个人登录页，从左侧「应用与数据」或「节点与身份」进入授权管理。
2. 点「授权新应用」，填写应用名，选择一名已同意联系的人。权限默认不勾选，可单独授予读取私信、发送私信、读取预约邀请或发起预约。有效期可选 1、7 或 30 天。
3. 复制仅展示一次的应用令牌。不要交出个人登录链接、PBX 令牌、key.json 或数据库。每个应用与联系人的组合使用独立授权。
4. 管理页显示最近访问时间、读取请求数、实际入队数、期限与状态。撤销后不能再请求，投递前还会复查权限。已经读走的数据、已发出的信件与投递中的请求无法收回。

读取范围从签发时个人数据库的最后一条记录之后开始，含双方在该关系中的新消息。授权后才从离线信箱取回的旧信也属于新记录。读取邀请仅返回邀请本身，不返回私人日程。发起预约会检查冲突，因此应用可能推断所提时段有无冲突。需要本人确认的操作仍由个人界面处理。

应用无权查询其他联系人、授权新应用、修改模型或调用笔记、读取通话及报告、确认预约或批准联系人。屏蔽会撤销对应授权，解除联系后重建关系需要重新授权。本人迁移或恢复备份也需重新发放令牌。对方正常迁移且密钥、关系不变时，原授权继续生效。

### 接入 SDK

[OpenAPI 3.1 文件](sdk/openapi.yaml)描述四个个人节点接口。SDK 只向 127.0.0.1 上配置的个人端口发请求。复制 sdk 目录即可运行，无需服务端源代码、第三方包或访问文件密钥。以下为 Bash 示例，端口应使用签发授权的个人节点端口。

```bash
export LIAN_PORT=9012
read -rs -p '应用令牌 ' LIAN_APP_TOKEN
export LIAN_APP_TOKEN
node sdk/cli.mjs session
python3 -B sdk/lian.py events 0
node sdk/cli.mjs chat request-1 '下午好'
python3 -B sdk/lian.py status request-1
node sdk/cli.mjs invite meeting-1 '原型评审' 2099-06-03T14:30
unset LIAN_APP_TOKEN LIAN_PORT
```

按需授予示例使用的权限。令牌放在专用进程环境中，避免在命令历史、错误日志和截图中披露。Python 和 Node.js 示例可以使用同一授权验证相同请求的处理结果。

```js
import { createClient } from './sdk/index.js'
const client = createClient({
  port: Number(process.env.LIAN_PORT),
  token: process.env.LIAN_APP_TOKEN
})
const { peer, scopes } = await client.session()
if (scopes.includes('chat:read')) {
  const page = await client.events(0)
  console.log(peer.name, page.items.length, page.next)
}
```

- 一次业务操作生成一个 requestId。重试必须保留同一编号和内容，服务端返回原事件 ID。同一授权内改用其他内容重放该编号会返回 409。每个授权每分钟最多提交 20 个新事件。
- 私信与预约的应用标识由个人节点加到正文开头，计入长度。该标识是一项披露措施，不证明厂商身份。接收者可沿用举报、屏蔽和申诉流程。
- 事件游标按当前授权内可见记录计数，每页最多 100 条。保存 next 只用于同一授权。more 为 true 时继续拉取。状态变更不产生新事件，可用 status 查询本应用提交的投递。sent 表示目标信箱接收。
- 401 表示令牌缺失或无效，403 表示授权失效或权限不足，404 表示找不到对应请求，409 表示内容或日程冲突，429 表示限流。客户端遇到失效授权应停止轮询。

### 个人模型与通讯录

在启动个人节点前配置本机模型列表，例如 `LIAN_MODELS=model-a,model-b npm run ecosystem -- web`。个人可分别选择模型或仅关键词搜索。保留原来的 LIAN_MODEL 默认值和 LIAN_MODEL_PORT 端口配置。仅使用可信的本机推理服务，应用令牌不提供访问模型的权限。

在「应用与数据」导出签名通讯录。文件包含本人和未屏蔽的已建立联系者的名称、标识、地址、签名公钥及当时所属节点。它不包含会话正文、密钥私有部分、令牌或授权状态。文件可读，请妥善保管。

```js
import { readFileSync } from 'node:fs'
import { verifyAddressBook } from './sdk/address-book.js'
const packet = JSON.parse(readFileSync('lian-contacts.json', 'utf8'))
const book = verifyAddressBook(packet, process.env.EXPECTED_LIAN_ADDRESS)
console.log(book.contacts.length)
```

预期地址应通过独立可信渠道核对。验签仅证明通讯录的来源和完整性，不自动建立联系或授予权限。身份恢复继续使用[加密备份](README.md)，迁移按下文签收。

## 多运营方协作

### 发布运营规则

各方可通过本地管理员配置公开的责任主体、申诉邮箱、反馈时限和 HTTPS 规则地址。以下为格式示例，请使用经过核实的信息。

```json
{
  "operator": "示例机构",
  "contact": "review@example.org",
  "hours": 48,
  "terms": "https://example.org/policy"
}
```

```bash
LIAN_DIR=.lian-ecosystem/pine node main.js policy notice.json
LIAN_DIR=.lian-ecosystem/pine node main.js publish pine-new.card
```

依[互信手册](FEDERATION.md)由合作方核对原指纹并重新导入签名名册。用户可从「节点与身份 → 互联运营方」查看。该声明由运营方提供，系统不自动核验资质或执行外部机构的时限。账号申诉、举报记录及工单复核仍由原责任节点处理。

### 让第三家运营方继续路由

示例将苏遥从 pine 转至 bay，陈之南所属的 lake 已分别与双方建立直接互信。三方使用邀请制、拥有相同的原用户标识和公钥，先停止相关实例并备份。以下命令适用于已建立的测试目录，文件使用未占用的路径。

```bash
LIAN_DIR=.lian-ecosystem/pine node main.js transfer su bay su.mail
LIAN_DIR=.lian-ecosystem/bay node main.js accept-transfer su.mail CHECK-SU
LIAN_DIR=.lian-ecosystem/bay node main.js receipt su su.ack
LIAN_DIR=.lian-ecosystem/pine node main.js finish-transfer su.ack
LIAN_DIR=.lian-ecosystem/pine node main.js route-export su su.route
LIAN_DIR=.lian-ecosystem/lake node main.js route-import su.route
LIAN_DIR=.lian-ecosystem/bay node main.js directory bay.after
LIAN_DIR=.lian-ecosystem/su node main.js bind bay.after BAY_PIN 9000
```

BAY_PIN 取独立核对的目标节点指纹。CHECK-SU 为示例核验工单。仅向第三方交付 su.route。第三方分别验证迁出方签名和迁入方签收凭据，校验原归属、目标准入、账号密钥和连续的迁移代数。成功后更新本地路由，所属个人节点按名册版本自动刷新。先完成路由交接，再分别更新双方成员名册，最后恢复服务。

对每个直接互信方重复路由导入。暂不支持跳代更新、无原节点配合的接管或全网广播。旧版签收凭据缺少密钥绑定，仍可用于原双边流程，无法作为第三方路由凭据。

## 兼容与上线边界

建议使用 SDK 与公开接口做自动化互操作验收。当前 v1 只增加可选字段。若变更字段含义、放宽权限或删除操作，应先提供新版本与兼容测试。旧客户端不能识别的权限不应自动授予。沙箱测试使用内存或管道传输，不能替代跨机器 TLS、真实浏览器、负载和实际机构联调。尚未完成行业标准认定、真实厂商接入、生产安全审计或开放运营所需的适用评估。
