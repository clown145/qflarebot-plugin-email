import { definePlugin } from '@qqbot/sdk'
import { createEmailService, type Config, type SendResult } from './service.js'
import { sendInputSchema } from './tool-schema.js'

export type { EmailService, EmailInput, SendResult } from './service.js'

export default definePlugin<Config>({
  name: 'email',
  apiVersion: 6,
  displayName: '邮件发送',
  description: '通过 Cloudflare 发送事务邮件，提供 email 服务和管理员工具 email.send。',
  defaultConfig: { fromAddress: '', fromName: '', testRecipient: '' },
  configSchema: {
    type: 'object',
    properties: {
      fromAddress: {
        type: 'string', title: '发件邮箱',
        description: '填写 Cloudflare Email Service 域名下的发件邮箱。仅启用 Email Routing 的域名可向已验证的目标地址发送。',
      },
      fromName: { type: 'string', title: '发件人显示名称', description: '可选，显示在收件人的邮箱中。' },
      testRecipient: {
        type: 'string', title: '默认测试收件邮箱',
        description: '可选。管理员直接使用 /邮件测试 时发到这里。Free 套餐请填写已验证的目标地址。',
      },
    },
    required: ['fromAddress'],
  },
  services: { email: createEmailService },
  tools: {
    send: {
      service: 'email',
      method: 'send',
      description: '从管理员配置的邮箱发送事务邮件。提供收件人、主题和正文，可带小附件。成功时返回 Cloudflare 的邮件 ID。',
      permission: 'bot_admin',
      sideEffect: 'external_write',
      inputSchema: sendInputSchema,
      outputSchema: {
        type: 'object', additionalProperties: false, required: ['messageId'],
        properties: { messageId: { type: 'string', minLength: 1 } },
      },
      mapOutput(value) {
        const result = value as SendResult
        if (result.status === 'success') return { status: 'success', output: { messageId: result.messageId } }
        return { status: result.status, error: result.error }
      },
    },
  },
  commands: {
    邮件测试: {
      permission: 'bot_admin',
      description: '发送测试邮件',
      usage: '/邮件测试 [收件地址]',
      async handler({ ctx, args, session }) {
        if (args.length > 1) return '用法：/邮件测试 [收件地址]'
        const to = args[0] ?? ctx.config.testRecipient
        if (!to) return '请在插件设置中填写默认测试收件邮箱，或使用 /邮件测试 收件地址。'
        const result = await createEmailService(ctx).send({
          to, subject: 'QFlareBot 测试邮件',
          text: '这是一封由 QFlareBot 管理员触发的测试邮件。',
        })
        if (result.status === 'success') {
          const receipt = 'Cloudflare 已受理测试邮件，请检查收件箱。'
          if (session.scene === 'c2c' || session.scene === 'guild_dm') return `${receipt}\n邮件 ID：${result.messageId}`
          return receipt
        }
        if (result.status === 'unknown') return '测试邮件的发送结果尚未确认，请先检查收件箱。'
        return `测试邮件发送失败。${result.error.message}`
      },
    },
  },
})
