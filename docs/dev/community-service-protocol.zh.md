# 开放社区后端协议

[English](community-service-protocol.md) · [产品与服务边界](threebox-service-boundaries.md)

ThreeBox 可以无账号使用，也可以不连接官方后端。本契约描述可选的宿主 HTTP 服务，
不属于 ThreeJSON Core；不要求特定数据库、Worker 部署、Java 管理中心或官方设备指纹。

## 三种接入方式

1. **普通 AI 供应商**：沿用已有供应商适配器。OpenAI 兼容聊天服务无需额外实现设备、
   额度、能力查询或管理 API，不能因为没这些接口而拒绝其聊天能力。
2. **完整社区服务**：显式 base URL、声明能力、匿名凭据或用户 API Key；额度、
   纹理、模型、审核、通知、自托管同步分别可选，不隐式补连官方服务。
3. **自定义验证**：宿主以本地代码提供认证适配器，不从服务端能力 JSON 下载执行代码。

通用 ESM/类型位于 `@threejson/host-kit/js/communityServiceClient.js` / `.d.ts`；
原生静态宿主维护同源镜像，并有同步及一致性检查，不反向导入应用代码。

```js
import { createCommunityServiceClient } from "@threejson/host-kit/js/communityServiceClient.js";

const client = createCommunityServiceClient({
  baseUrl: "https://your-service.example/community",
  authentication: { mode: "anonymous", clientId: "host-owned-random-client-id" }
});
const capabilities = await client.discover();
if (capabilities.features?.quota === true) {
  const quota = await client.requestJson("/v1/quota");
  // 由宿主按服务返回的真实单位展示；缺失额度表示未知，不是无限或零。
}
```

也支持 `{mode:"none"}`、`{mode:"bearer",token}`，或
`{mode:"custom",issue,headers}`。`issue({request,signal})` 返回 `{apiKey}`；
`headers({url,method,signal})` 可异步生成自定义请求头。两个回调均可选，但 custom 模式应提供
所需的签发或头部能力。它们是宿主授权的本地代码，不是远端策略脚本。浏览器 cookie 始终省略。

## v2 端点

`GET /v1/capabilities` 示例：

```json
{
  "protocolVersion": 2,
  "authentication": {"modes":["anonymous"]},
  "features": {"chat":true,"quota":true,"textures":false,"models":false},
  "inputModalities": ["text"]
}
```

没有声明的可选能力不能视为启用；能力声明不授予权限。历史 `inputModalities` / `vision`
语义不变。匿名 v2 签发请求为 `POST /v1/auth/issue`，JSON 包含
`{protocolVersion:2,deviceId,ts,nonce}`，返回 `{apiKey,expiresAt,...}`。
deviceId 是宿主提供的不透明标识，不是自然人身份或可信设备证明。官方当前实现要求
8–160 位字母数字及 `_` / `-` / `.` / `:` 标识、毫秒时间戳和一次性 nonce；其他实现可声明自己的准入策略。

后续以 `Authorization: Bearer ...` 请求：

- `POST /v1/chat/completions`：兼容聊天/SSE，取消应传递；不因失败切换计费身份。
- `GET /v1/quota`：可选。轮数、货币额度与账户积分不能混为一谈。
- 纹理、模型、审核和通知等只在明确支持时调用；可选同步不是官方账户体系的强制依赖。

非 2xx 错误使用 `{error,message,details?}`。流式中断不能伪装成完成；通用客户端不自动重试
可能计费的请求，也不自动选择另一供应商。业务如需重试，应显式决定并保留幂等身份。

## 地址、凭据和版本隔离

`configure({baseUrl,authentication})` 会取消旧请求、丢弃旧凭据与能力缓存；异步签发/响应也有
版本检查。路径不能越过配置的 origin/base path，不跟随 HTTP 重定向，不携带旧 cookie/token。
同源不同 base path 也属于不同后端上下文。宿主持久化凭据须使用 backend-bound key，
不能把地址 A 的缓存授予地址 B。

v1 保留为显式兼容适配。公开 HMAC 常量没有保密性，不能证明请求来自官方客户端；
服务器限流、挑战、防重放和封禁策略仍然必要，但不能成为所有第三方的硬编码前提。
Cloud 账户/支付/官方同步属于独立扩展；社区不会调用 `/admin/*`、迁移接口或账户登录。

```powershell
node --test --test-isolation=none tools/dev/verify-community-service-client.mjs tools/dev/verify-backend-credential-scope.mjs
```

上述是独立模拟后端的传输/隔离测试，不代表 Worker 与 Java 已完成完整业务对等。
新 Java 当前只提供匿名凭据/额度基础，AI 与 Cloud 业务尚未完成，因此不能切换生产入口。
