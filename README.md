# QFlareBot Email 插件

把机器人的 Cloudflare Email Sending 绑定提供给其他插件和 Agent。其他插件调用 `email` 服务，Agent 调用 `email.send` 工具，两者使用本插件配置的发件地址。要求 QFlareBot SDK 契约 v6 和 Worker 的 `EMAIL` 绑定。

## 配置和测试

1. 在框架面板安装这个外置插件，启用后打开它的配置。面板的 Git 安装入口需要能访问插件源码和根目录 `manifest.json` 的仓库地址。
2. 填写发件地址 `fromAddress`，例如 `bot@example.com`。可选填写发件人名称 `fromName`、默认测试收件地址 `testRecipient`。配置保存在插件面板里，发送时无需 API Token。
3. 将自己的 QQ OpenID 加到框架的 Bot 管理员名单。从 QQ 发送 `/邮件测试`，插件会给配置的测试地址发一封固定内容的邮件。也可以在私聊里用 `/邮件测试 you@example.com` 指定本次的收件邮箱。成功时私聊回执会附上 Cloudflare 的消息 ID。
4. 到收件箱核对实际投递。Cloudflare 接受发送请求后返回 `messageId`，最终投递状态可在 Cloudflare 邮件活动中查询。

发件地址须属于已接入 Cloudflare Email Service 的域名。Workers Free 只能向同一 Cloudflare 账户内已验证的目标地址发信，已有 Email Routing 域名也支持向这些地址发信。[Cloudflare 收件地址说明](https://developers.cloudflare.com/email-service/configuration/destination-addresses/)

## 在其他插件中发信

在消费插件的 `definePlugin` 中声明 `depends: { email: '*' }`。本插件导出 `EmailService`、`EmailInput` 和 `SendResult` 类型。要复用类型，可将本插件作为消费方的开发依赖并使用 `import type`。发送发生在消费方调用时，由消费方决定哪些用户或事件可以触发。

```ts
import { definePlugin } from '@qqbot/sdk'
import type { EmailService } from 'qflarebot-plugin-email'

export default definePlugin({
  name: 'reports',
  depends: { email: '*' },
  commands: {
    发送日报: {
      permission: 'bot_admin',
      async handler({ ctx }) {
        const email = ctx.service<EmailService>('email')
        const result = await email.send({
          to: 'ops@example.com',
          subject: '运行日报',
          text: '今日任务已完成。',
        })
        if (result.status === 'success') return `Cloudflare 已接受邮件，ID 为 ${result.messageId}`
        return result.error.message
      },
    },
  },
})
```

| 参数 | 用法 |
| --- | --- |
| `to`、`cc`、`bcc` | `to` 必填。每项接受一个邮箱字符串或邮箱数组，所有收件人合计最多 50 个。 |
| `subject` | 非空的单行主题。 |
| `text`、`html` | 至少提供一个非空正文，也可同时提供纯文本和 HTML。 |
| `replyTo` | 可选的回复邮箱。发件地址始终取自插件配置。 |
| `attachments` | 可选附件数组。每项包含 `filename`、MIME `type`、`disposition` 和 `content`。普通附件使用 `attachment`，内联图片使用 `inline` 并提供 `contentId`。服务接受 base64、ArrayBuffer 或二进制视图。 |

## 让 Agent 调用

在 QFlareBot Agent 的管理页打开「工具」，启用 `plugin.email.send`。使用了工具白名单的人格还需要把它选进去。框架工具 ID 是 `email.send`，权限为 `bot_admin`，副作用为 `external_write`。当前 Agent 将它映射到权限等级 3，发起会话的用户和 Agent 自身策略都要允许这次调用。

可以在管理员私聊中测试：“给 ops@example.com 发一封邮件，主题是连通测试，正文是今天的首次测试。” 工具成功返回 `output.messageId`。Agent 的附件内容用 base64；框架对整个工具输入的限制为 64 KiB，较大附件可以从其他插件直接调用服务发送。

## 发送结果

| 状态 | 含义 |
| --- | --- |
| `success` | Cloudflare 已接受，返回 `messageId`。 |
| `failed` | 配置或输入不符合要求，或 Cloudflare 明确拒绝发送。`error` 包含 `code`、`message` 和 `retryable`。例如 `E_RECIPIENT_PLAN_RESTRICTED` 表示 Free 账户需要先验证收件邮箱。 |
| `unknown` | 调用已发出，结果无法确认。请核对邮件活动后再决定是否重发，避免重复投递。 |

每次调用最多向绑定提交一次。定时任务或队列若会重放同一业务事件，可在消费插件记录它的执行状态和 `messageId`。[Cloudflare Workers 发信接口与错误码](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/)

## 本地开发

使用 Node.js 22 或更新版本，将包含 Email 接口的框架源码放在相邻的 `../QFlareBot`，先在框架目录运行 `pnpm install --frozen-lockfile` 和 `pnpm --filter '@qqbot/plugin-cli...' build`。再在本目录运行：

```sh
npm ci
npm run typecheck
npm test
npm run sync
```

单元测试使用模拟绑定。构建生成 `dist/plugin.js`，`npm run sync` 同步根目录的 `manifest.json`。发布插件源码时一并提交该清单，供面板安装和 Workers Builds 校验。
