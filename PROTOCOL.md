# 连屿试点协议 v1

## 第四阶段客户端与路由扩展

[Client API v1](sdk/openapi.yaml) 使用独立应用令牌。个人登录接口 app-issue 接收 name、peer、days 和 scopes，返回仅显示一次的 token 与 app。app-revoke 按授权 id 撤销。model 只允许本机配置的模型或 null，address-book 返回签名通讯录。应用接口无权访问个人登录接口。[操作说明与兼容边界](ECOSYSTEM.md)提供独立客户端示例。

- 应用的 session 返回本人和指定联系人的公开身份、权限及期限。events 只提供授权范围内的新增私聊或邀请。send 不接受客户端指定的 to 字段，目标由授权决定。status 按授权与 requestId 查询。
- 签名通讯录使用 address-book 类型，包含 v、created、owner 和 contacts。个人记录由 id、name、home、address 和 signingKey 构成。签名覆盖原始 body 的 UTF-8 字节。导入前核对来自可信渠道的本人地址。
- 运营方名册的可选 policy 包含 operator、contact、hours 和 terms。transfer-receipt 新增 binding，值为对紧凑 JSON 数组 [签名公钥 PEM, 消息公钥 PEM] 的 UTF-8 字节计算 SHA-256 小写十六进制。route 包由迁出节点签署，包含 v、type、issuer、target、user、inviteOnly 和原始签名 receipt。第三方只采纳直接互信的双签名和连续代数。路由凭据不授予新的信任。

## 第三阶段邀请制扩展

- 签名的 identity、members、directory 均携带 inviteOnly。未设置的旧版本按 false 处理。准入、互信和绑定检查配置一致性。邀请制有独立初始化流程，参见[第三阶段试点说明](PREVIEW.md)。
- 个人地址为 `lian:<签名公钥指纹>`。名片链接使用运营方的 `/card#<个人地址>.<令牌>`。令牌由个人节点生成，长度 32 个随机字节，编码为 base64url。访客页面把片段作为 code 提交到 POST /v1/card，无需个人登录。签名操作 card-publish、card-revoke 用于更新和撤销资料。card-preview 通过签名的 send / relay 定向核对。
- 个人 API 的 card-publish 接受 bio 和 service，后者取 message、meeting 或 both，表示偏好。card-preview 接受 code，返回 to 和 info。connect 提交 code、to、text。approve-contact、decline-contact 和 disconnect 需要 to 与对应申请的 ref。
- connect 的加密事件携带申请说明和基于邀请令牌、发送人标识的 HMAC-SHA256 校验值。个人节点校验解密后的请求，匹配有效邀请后仅进入待处理状态。双方同时申请时，保留标识按字符串比较较小的一方发出的申请，仍需对方确认。
- 申请的事件 ID 是关系编号。联系获批后，后续普通事件必须携带与当前关系匹配的 session。解除联系后禁止继续投递旧关系的普通事件。个人端对入站消息和出站队列都执行检查。助理的空闲查询授权另行管理。

## 独立节点扩展

[第二阶段](FEDERATION.md)使用独立信任目录。单机预置模式仍兼容原有接口。新模式使用以下扩展。

- 管理文件复用下文的 Ed25519 签名结构。指纹为规范 SPKI PEM 字符串（包含末尾换行）的 SHA-256 小写十六进制。identity 证明个人持有签名密钥并绑定消息公钥。members 声明运营方直接成员，directory 供本方个人节点绑定。导入方独立选择连接地址。成员名册只接受版本递增的更新，已有联系人公钥不能静默替换。
- 每个运营方持有独立 revision。个人节点在 pull 的 value 中携带上次值。此时签名回复的 value 为 {messages,directory}，版本相同时 directory 为空值。probe 为运营节点间的签名探测。所有这些回复都与请求 nonce 绑定。
- probe 的 value 可携带 `{"membership":1}`。支持此扩展的对端在签名回执的 value 中增加 membership，内容为下述 JSON 的 UTF-8 字节的 SHA-256 小写十六进制摘要。缺少此字段表示未确认兼容。旧 probe 的请求和回复保持原样。
- 摘要输入为 `[1, id, inviteOnly, site, users]`，使用紧凑 JSON.stringify 编码。id 为被探测方标识，inviteOnly 为布尔值。site 字段按 label、role、pub、active、可选 policy 排列，policy 依次为 operator、contact、hours、terms。users 只含 home 等于 id 的直接成员，按 ASCII 标识升序排列为 `[[uid,member],...]`。member 依次含 name、pub、box、home、suspended、epoch。采用已校验的名册字段值，排除本机路由、其他节点和全局版本。对端版本低于已接受版本时单独报告回退。
- send / relay 支持 kind 为 case-status 的请求，包含 from、to 和 caseId。目标运营方仅按举报人、被举报人、工单号三者共同匹配，返回 id、created、decision。复核结论是面向举报人的反馈。
- transfer 绑定原运营方、目标标识与公钥、用户、公钥不变的下一代成员记录和密文信箱。transfer-receipt 由目标方签署，包含双方标识、账号、迁移代数以及 transfer 签名明文的 SHA-256 摘要。迁移工具只在停机维护时执行。
- 远程请求仅支持管理员配置的 HTTPS 源，连接由受控代理终止。个人登录令牌与 PBX 令牌只在本机使用。机构仍需独立核验主体身份，管理员必须保护各方名册、工单和密钥。

## 兼容单机模式

协议参考实现为 lib/base.js 和 lib/operator.js。单机封闭目录只允许预置主体。同一标识只配置一次，用户地址为 @ 加标识，目录的 home 指向当前运营节点。企业节点与服务节点共享投递逻辑。更换运营商需要管理员协调更新目录。信任锚为本机 network.json，当前不支持任意公网节点发现或独立信任根。

## 个人客户端

向个人节点发送 Bearer 令牌。所有 POST 使用 application/json。GET /api/state 返回本人视图，包含笔记、事件、预约、来电、授权、操作记录与联系人。POST /api/action 的 op 如下。

| op | 其他字段 | 行为 |
|---|---|---|
| chat | to, text | 发送文字，最多 1500 个 UTF-16 码元 |
| invite | to, text, slot | 主题、北京时间 YYYY-MM-DDTHH:mm |
| accept / decline / cancel | to, ref | 收件人确认、拒绝，发起人撤回待定邀请 |
| grant / block | to, on | 设置单个联系人的布尔权限 |
| notes | text, busy | 替换本机笔记和忙碌时段数组 |
| ask / call | text，call 还需 caller | 查询笔记或导入来电转写 |
| report | to, ref, text | 仅举报该发送者实际发给本人的消息 |
| appeal / decisions | appeal 需 text | 受限账号申诉或查询本运营方复核记录 |
| offer / answer / hangup | to, ref, text | 通话标识和信令文本 |

POST /v1/voicemail 仅使用独立 PBX 令牌，只接收 caller 与 text。接口错误返回非 2xx 及 error。用户提交消息后返回 id，初始状态 queued。首次写入即持久化，投递完成更新 sent，明确拒绝更新 failed。消息没有已读状态。

## 运营节点

POST /v1 的封装为 `{actor, packet:{body,sig}}`。body 是 UTF-8 JSON 字符串，sig 是对其原始字节的 Ed25519 签名。二进制字段统一为 base64url。密钥格式为 PEM SPKI 和 PKCS8。签名明文示意如下。

```json
{"v":1,"node":"bay","action":"pull","value":{"after":0},"nonce":"fresh-random-token","at":1797890400000}
```

- 时间单位为毫秒，允许偏差小于 60 秒。节点校验目录公钥、归属、目标签名域和一次性 nonce。成功返回运营节点签名的 `{nonce,value}` 包。错误响应未签名，限可信回环环境。
- pull 按本人信箱序号递增返回最多 16 个 `{seq,env}`。游标按运营方在个人节点保存，事件按发送者与消息 ID 去重。个人节点验证并解密，隔离无效信件，事务提交接收结果及游标。
- send 由个人提交，relay 仅接受发送方所属运营节点。value 为 `{kind:"message",from,to,env}`。目标节点核验归属和限制状态后持久化，返回 `{id}`。停用或受限与连接故障的处理不同。
- env 为 `{id,from,to,wrapped,data}`。事件包含 id、from、to、at、type 和按需出现的 text、slot、ref。发送者先签名事件，再用每封信独立生成的 32 字节密钥执行 AES-256-GCM。data 依次为 12 字节 IV、16 字节认证标签、密文。wrapped 使用收件人 RSA-OAEP SHA-256 封装消息密钥。收件人校验签名并核对内外层身份和事件 ID。
- available / busy 为个人节点受限规则生成的时段提示，只能作用于对应双方的待定预约。不会直接触发确认。并发确认与撤销以发起人的有效撤销为准。
- report 通过 send / relay 提交 `{kind:"report",from,to,proof,reason}`。proof 为用户选定的原始签名包。检查消息发送者、接收者与举报方向，保存至被举报方所属节点。appeal 和 decisions 由个人直接发给所属节点。
- 参考调用可使用 `request(reg, creds, 'bay', 'pull', {after:0})`。调用方仅加载自己的凭据，勿把私钥放入请求。

## 试点限制

所有参与方由本机预置，测试管理员可读取各节点文件。密钥文件有文件权限保护，未接入硬件密钥库。该应用层加密尚未接受独立审计，不具备前向保密、多设备密钥管理或恶意目录防护。运营方可观察路由、时间、密文大小、用户主动举报的内容和申诉。通话直连可能暴露网络地址。

试点使用单机 HTTP、轮询和全量会话视图。普通信箱与历史记录未设置自动过期，举报材料及管理日志为本机明文。缺少跨机器传输认证、反滥用容量控制、独立管理员权限、监管工单对接、留存清理、灾备和生产监控。公开互联前需完成以上工程及安全、法律、运营评估。
