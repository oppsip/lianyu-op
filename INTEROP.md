# 第四阶段联调手册

这套检查用于开发者和互信运营方的试点验收。测试数据全部临时创建。实际机构参与时，各自在自己的主机上执行检查，只交换必要的结果。

## 一次运行互操作测试

```bash
npm test
npm run test:interop
```

核心回归依赖 Node.js 22.13+。互操作套件另需 Go 1.21+、Python 3 和支持 req -addext 的 OpenSSL 命令。Go 测试使用类 Unix 系统的进程文件描述符，默认在临时目录编译，可设置 GOCACHE 复用已有的可写缓存。

| 命令 | 所覆盖的路径 |
| --- | --- |
| npm run test:go | Go 标准库 HTTP 客户端通过子进程管道连接 Node.js HTTP 服务器，检查鉴权、私聊、预约、重试、冲突、游标和撤销 |
| npm run test:python | Python SDK 经 JSON 管道调用个人节点处理器 |
| npm run test:peers | 临时证书和内存流上的 TLS 握手、HTTPS 报文、签名回执、名册差异、停用及拒绝 |
| npm run ecosystem | 三个本地运营节点六个方向的探测、预约授权与路由迁移 |

在允许监听端口的机器上另跑 `npm run ecosystem -- live`，验证回环 TCP。该命令使用临时目录，需独占 9000–9002 和 9010–9012 端口。外部代理、跨机器网络和实际机构的验收单独进行。

## 独立的 Go 消息终端

复制 [clients/go](clients/go) 即可独立编译。终端只使用 Go 标准库和 [Client API v1](sdk/openapi.yaml)。它固定连接 127.0.0.1，不使用环境代理，不跟随重定向。运行时只需可执行文件。

1. 运行 `npm run ecosystem -- web`。在个人网页建立联系，按[授权说明](ECOSYSTEM.md)签发应用令牌。需要哪些操作就单独勾选哪些权限。
2. 在另一个终端执行以下 Bash 命令。示例使用陈之南的个人端口，替换为实际签发令牌的端口。令牌从隐藏输入读取。

```bash
(
  cd clients/go || exit 1
  go build -buildvcs=false -o ./lian-terminal . || exit 1
  read -rs -p '应用令牌 ' LIAN_APP_TOKEN
  echo
  LIAN_PORT=9012 LIAN_APP_TOKEN="$LIAN_APP_TOKEN" ./lian-terminal
)
```

3. 首行显示授权应用、双方地址和权限。核对联系人后按需逐行输入。以下示例需要私聊读写和发起预约权限。

```text
read
chat msg-1 下午好
status msg-1
invite plan-1 2099-06-12T10:30 项目评审
read
quit
```

每条命令返回一行 JSON。read 使用本进程上次成功读取的 next，more 为 true 时继续输入 read。重启后可以用 `read 12` 指定之前保存的游标。终端不自动轮询，也不在本地写入会话历史。消息和回执会留在终端滚动记录中。

重试使用相同编号和内容。编号重复但内容改变会得到 409。遇到 401 或 403 时终端退出，请检查授权、联系人和有效期。撤销在下一次请求时可见。本人确认预约仍在网页进行。

## 运营方核对互联状态

先按[独立部署流程](FEDERATION.md)互认公钥，并在各方独立管理的内网代理上仅转发运营节点的 POST /v1。跨主机的 trust 参数使用 HTTPS 源地址。各方先校准时钟、核对域名与证书链，并检查代理回源 Host。个人节点端口保持本机访问。

在每家运营方自己的目录运行。下面第一条适用于本机演示，第二条用于严格要求 HTTPS 的联调。

```bash
LIAN_DIR=.lian-ecosystem/bay node main.js check-peers
LIAN_DIR=/srv/lian/bay node main.js check-peers https
```

命令仅检查已有直接互信关系，不导入名册，不修改信任配置。对端按常规记录防重放随机数。结果列出对端标识、传输方式、本地已接收版本、可验证的远端版本和检查状态。至少一家启用且所有启用方均为 ok 时退出码为 0。已停用的合作方跳过，验收时仍需逐个核对参与方名单。

| 状态 | 处理方式 |
| --- | --- |
| ok | 当前方向的签名、回执随机数和名册摘要校验通过，请对端独立检查反向连接 |
| roster-mismatch | 核实近期的成员、限制状态、迁移和规则变更。迁移先交接签名路由，再通过 publish 和 trust 导入新名册 |
| revision-rollback | 对端版本低于本方已接收版本，暂停交接并由双方排查备份恢复和实例配置 |
| unsupported | 对端没有返回摘要，核实协议版本，旧版 probe 可验证基本连通性 |
| disabled / denied | 本方已停用或对端拒绝准入，交由双方管理员核对 |
| https-required | 严格模式遇到本机端口配置，未向该节点发送请求 |
| tls-error / tls-verification-disabled | 核对证书链、域名、有效期和受信 CA 配置，保持证书验证开启 |
| invalid-receipt | 回执签名或随机数不匹配，独立复核公钥指纹和代理指向 |
| unavailable | 核对 DNS、时钟、代理路由、超时以及服务日志 |

各方在试点前分别发布[运营规则](ECOSYSTEM.md#发布运营规则)，核对申诉联系人、承诺时限与责任主体。签名摘要一致只能证明双方持有相同内容。验收时仍需使用虚构账号执行跨方消息、举报、人工复核和结果查询，并在隔离环境中演练迁移与旧节点下线。记录双方节点标识、检查时间、状态、问题负责人和复测结论。避免转发登录链接、聊天正文、证据材料、信箱或私钥。

## 本机模型自检

在个人节点所在机器执行。模型名改为本机推理服务已加载的名称。此命令可在初始化账号前运行。

```bash
LIAN_MODELS=model-a,model-b LIAN_MODEL_PORT=11434 node main.js check-models
```

每个模型使用与本人提问相同的本机接口，超时 30 秒。命令只提交随机生成的虚构笔记和固定问题，不读取个人数据库，不输出回答正文。结果包含模型名、耗时和状态。只有所有模型原样返回随机签到码时退出码才为 0。

- unexpected-answer 表示返回了文本但与预期格式不一致，包括附加解释的情况。
- invalid-response 表示缺少可用文本或返回格式错误。
- unavailable 表示请求失败、超时或服务返回非成功状态。invalid-config 表示端口等配置无效。

自检通过只说明该次接口调用与简单问答成功。实际使用前仍需核实本地服务的数据处理方式。真实提问会提交全部已保存的私人笔记和问题。
