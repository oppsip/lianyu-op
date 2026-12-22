# 第二阶段 · 受控联邦互联

目标是让两家运营方只交换签名名册和必要的业务数据。每个实例用 LIAN_DIR 指定自己的目录，只持有本节点的私钥。个人节点持有私人记忆和消息解密密钥。运营方负责本地成员准入、路由、密文信箱和案件处理。个人和运营方都使用 Node.js 22.13+。

## 试用

| 命令 | 行为 |
| --- | --- |
| `npm run pilot` | 临时生成四个独立目录，在内存传输上验证双向探测、预约、举报反馈和迁移，然后清理 |
| `npm run pilot -- live` | 同样的验收流程，使用 127.0.0.1 的真实 HTTP 端口 8600、8601、8610、8611 |
| `npm run pilot -- web` | 保留 .lian-pilot 数据并输出林澈和苏遥两个私人登录链接 |
| `npm run pilot -- init` | 仅在不存在的 .lian-pilot 下初始化，便于分别启动四个进程 |
| `npm test` | 原单机测试与独立节点测试 |

演练程序代替管理员交换测试指纹和核验工单，同一操作系统账号仍可访问所有测试目录。正式的机构间联调需要分别控制各方文件权限。上述命令不使用原有 .lian 数据。

使用 web 模式，在苏遥的会话助手中允许林澈查询空闲。林澈发起预约后，先观察助理的提示，再由苏遥点击确认。举报后可在“节点与身份 → 举报记录”查询进度。若举报林澈，在另一个终端运行以下命令。

```bash
LIAN_DIR=.lian-pilot/bay node main.js cases bay
LIAN_DIR=.lian-pilot/bay node main.js review bay CASE_ID '已受理并复核'
```

CASE_ID 取自上一条命令。结论会对举报人可见，避免写入内部调查材料。举报原文和理由会经过双方运营方，工单由被举报方当时所属的运营方保留。迁移后历史案件暂不支持自动路由回原运营方。

## 独立部署

以下命令以同一台机器上的四个独立进程为例。在不同主机上只运行各自负责的命令，私钥、个人数据库、管理员日志、network.json 和登录链接不得发给对方。只通过受控渠道交换下面列出的签名文件。导出命令不会覆盖已存在的文件。

标识在本次双边试点内唯一，使用 2–32 位小写英文字母、数字、下划线和短横线，以字母开头。多方使用前先协商标识。每个运营方只接纳已核验成员。签名证明对密钥的控制，真实身份核验与运营资质确认需要在系统外完成。

### 1. 建立各自的证书指纹

```bash
LIAN_DIR=.lian-pilot/bay node main.js init-site bay 云湾通信 8600 service
LIAN_DIR=.lian-pilot/pine node main.js init-site pine 松屿科技 8601 enterprise
LIAN_DIR=.lian-pilot/lin node main.js init-person lin 林澈 8610
LIAN_DIR=.lian-pilot/su node main.js init-person su 苏遥 8611
```

初始化输出 SHA-256 指纹。可通过各自的 `node main.js status` 复查。通过独立可信渠道核对后，把下文的 LIN_PIN、SU_PIN、BAY_PIN、PINE_PIN 替换为相应的 64 位指纹。不要从收到的名册中直接取值作为信任依据。

### 2. 个人提交公钥名片，所属运营方核验

```bash
LIAN_DIR=.lian-pilot/lin node main.js publish lin.card
LIAN_DIR=.lian-pilot/su node main.js publish su.card
LIAN_DIR=.lian-pilot/bay node main.js enroll lin.card LIN_PIN CHECK-LIN
LIAN_DIR=.lian-pilot/pine node main.js enroll su.card SU_PIN CHECK-SU
```

CHECK-LIN 和 CHECK-SU 是示例核验编号。实际联调时只记录内部编号，不要填写身份证号。管理员文件操作串行执行，避免两个进程并发改写同一目录。

### 3. 双方互认和个人绑定

```bash
LIAN_DIR=.lian-pilot/bay node main.js publish bay.card
LIAN_DIR=.lian-pilot/pine node main.js publish pine.card
LIAN_DIR=.lian-pilot/bay node main.js trust pine.card PINE_PIN 8601
LIAN_DIR=.lian-pilot/pine node main.js trust bay.card BAY_PIN 8600
LIAN_DIR=.lian-pilot/bay node main.js directory bay.dir
LIAN_DIR=.lian-pilot/pine node main.js directory pine.dir
LIAN_DIR=.lian-pilot/lin node main.js bind bay.dir BAY_PIN 8600
LIAN_DIR=.lian-pilot/su node main.js bind pine.dir PINE_PIN 8601
```

运营方名册只含直接成员。试点个人目录包含双方成员的标识、名称、公钥、所属节点和限制状态，所有试点联系人可见。变更成员或限制状态后，所属运营方立即执行本方措施。对端需要重新导入更高版本的签名名册才能更新本地显示。个人节点在拉取消息时自动更新所属运营方签名的目录。停用对端后重新导入不会解除停用。

trust 和 bind 的最后一个参数由导入方自行指定。数字表示本机端口。跨主机时使用 HTTPS 源地址，例如 `https://bay.example.org`，不要附加路径、用户信息或末尾斜线。应用只在回环监听。由受控内网的 TLS 反向代理仅转发运营节点 POST /v1，回源 Host 设置为对应的 127.0.0.1:端口。使用受信任的证书，限制对端来源和请求量，保持时钟同步。不得转发个人节点或直接开放公网。当前不提供代理配置、证书签发或自动发现。

### 4. 启动和故障演练

每条 run 命令在单独终端执行。与 web 演示共用端口，请勿同时启动。

```bash
LIAN_DIR=.lian-pilot/bay node main.js run
LIAN_DIR=.lian-pilot/pine node main.js run
LIAN_DIR=.lian-pilot/lin node main.js run
LIAN_DIR=.lian-pilot/su node main.js run
```

```bash
LIAN_DIR=.lian-pilot/bay node main.js probe pine
LIAN_DIR=.lian-pilot/pine node main.js probe bay
LIAN_DIR=.lian-pilot/bay node main.js node pine off
LIAN_DIR=.lian-pilot/bay node main.js node pine on
```

probe 校验对端回执。停用后双向投递和探测均被拒绝，已经明确拒绝的消息不重发。停止 pine 进程模拟临时故障，林澈的待发消息保存在个人节点，重启后恢复投递。主动停用和临时中断的语义不同。

### 5. 双边离线迁移

迁移前停止两端和涉及的个人节点，离线备份各自的目录。确认接收方已导入源成员的最新名册、认可其密钥并认识信箱内全部发件人。示例将 su 从 pine 迁入 bay。

```bash
LIAN_DIR=.lian-pilot/pine node main.js transfer su bay su.mail
LIAN_DIR=.lian-pilot/bay node main.js accept-transfer su.mail CHECK-TRANSFER
LIAN_DIR=.lian-pilot/bay node main.js receipt su su.ack
LIAN_DIR=.lian-pilot/pine node main.js finish-transfer su.ack
LIAN_DIR=.lian-pilot/bay node main.js directory bay.after
LIAN_DIR=.lian-pilot/su node main.js bind bay.after BAY_PIN 8600
```

- 源方导出签名密文信箱并冻结该账号的投递。旧路由保持到回执验签通过。用 status 查看 pending。
- 目标方校验来源、迁入工单、目标公钥、账号密钥与迁移代数，在事务中合并密文。签名回执绑定整个迁移包的摘要。重复提交和过期代数会被拒绝。
- 回执丢失可再次执行 receipt 并指定新文件名。若迁入失败，在维护窗口中处理错误后重试。不能单方面解冻已发出的凭据。无法继续时，由双方隔离未完成的交接文件，协调恢复同一批离线快照，避免同时接管。
- 重新绑定后再启动 bay、lin 和 su。即使 pine 保持离线，两人也能继续联系。原运营方保留旧信箱和工单。个人私钥、记忆和授权都留在个人节点。此次实现适用于两家受控运营方，未实现第三方路由广播、跨机构自动容灾或无人值守迁移。
