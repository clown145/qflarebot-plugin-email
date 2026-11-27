# qflarebot-plugin-email

给 QFlareBot 发事务邮件用的插件。管理员可以从 QQ 发送一封测试邮件，其他插件和 Agent 可以用同一发件邮箱发送通知、日报或附件。邮件由机器人自己的 Cloudflare 账户通过 Worker 的 `EMAIL` 绑定发送。[QFlareBot 框架](https://github.com/QFlareBot/QFlareBot)

## 安装

机器人需要 **QFlareBot v0.8.0** 或更高版本（SDK 契约 v6 起）。使用框架自带的种子应用时，构建部署会自动给 Worker 加上 `EMAIL` 发件绑定。[QFlareBot v0.8.0](https://github.com/QFlareBot/QFlareBot/releases/tag/v0.8.0)

发件地址须属于本账户已接入 Cloudflare Email Service 的域名。Workers Free 只能向本账户已验证的收件地址发送，Workers Paid 配合发件域名可以向其他地址发送。仅配置 Email Routing 的域名也可向已验证地址发信。[发件域名配置](https://developers.cloudflare.com/email-service/configuration/domains/) · [已验证收件地址](https://developers.cloudflare.com/email-service/configuration/destination-addresses/)

在机器人面板打开「插件 → 添加插件 → 插件市场」，搜索 `email`，在「邮件发送」条目点击「安装」。预检通过后，确认安装并等待构建上线。

也可以在「添加插件 → 仓库链接」粘贴本插件的公开仓库地址，点击「预检」，再点击「确认安装并构建」。

```text
https://github.com/clown145/qflarebot-plugin-email
```

## 配置和测试

构建上线后，打开「插件 → 邮件发送」，填写并保存配置。

| 面板字段 | 用途 |
| --- | --- |
| 发件邮箱（`fromAddress`） | 必填，例如 `bot@example.com`。所有邮件都使用这里配置的发件地址。 |
| 发件人显示名称（`fromName`） | 可选，例如「课程提醒」。 |
| 默认测试收件邮箱（`testRecipient`） | 可选，供不带参数的 `/邮件测试` 使用。 |

将自己的 QQ OpenID 加入机器人的管理员名单，然后在 QQ 私聊中发送 `/邮件测试 you@example.com`。已保存默认测试地址时，直接发 `/邮件测试` 即可。Cloudflare 受理后，私聊回执会附上邮件 ID，可用来在 Cloudflare 的邮件活动记录里核对投递状态。

## 在其他插件中发信

在调用方的 `definePlugin` 中声明 `depends: { email: '*' }`，用 `ctx.service('email')` 取到发信服务。调用方决定哪些用户或事件可以触发发送。下面的管理员命令使用插件导出的 `EmailService` 类型，同一入口还导出 `EmailInput` 和 `SendResult`。要复用这些类型，在调用方运行 `npm install --save-dev github:clown145/qflarebot-plugin-email`。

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
| `subject` | 非空的单行主题，最多 998 个字符。 |
| `text`、`html` | 至少提供一个非空正文，也可同时提供纯文本和 HTML。 |
| `replyTo` | 可选的回复邮箱。发件地址始终取自插件配置。 |
| `attachments` | 最多 32 个。每项包含 `filename`、MIME `type`、`disposition` 和 `content`。普通附件使用 `attachment`，内嵌附件使用 `inline` 并提供 `contentId`。服务接受 Base64 字符串、`ArrayBuffer` 或其视图。 |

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

开发环境使用 Node.js 22。将支持契约 v6 的框架源码放在插件旁的 `../QFlareBot`，CI 使用的框架仓库和提交见 [CI 配置](./.github/workflows/ci.yml)。在插件目录执行以下命令。

```sh
(cd ../QFlareBot && pnpm install --frozen-lockfile --filter '@qqbot/plugin-cli...' && pnpm --filter '@qqbot/plugin-cli...' build)
npm ci
npm run typecheck
npm test
npm run sync
```

单元测试使用模拟绑定。构建生成 `dist/plugin.js`，`npm run sync` 同步根目录的 `manifest.json`。发布插件源码时一并提交该清单，供面板安装和 Workers Builds 校验。

## 许可证

[MIT](./LICENSE)
