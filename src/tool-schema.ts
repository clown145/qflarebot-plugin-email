import type { JsonSchema } from '@qqbot/sdk'

const address = { type: 'string', minLength: 1, description: '单个邮箱地址' }
const recipients = { anyOf: [address, { type: 'array', minItems: 1, maxItems: 50, items: address }] }

export const sendInputSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['to', 'subject'],
  // 模型侧使用普通对象结构，text / html 至少一项由发送服务统一校验。
  properties: {
    to: { ...recipients, description: '主要收件人。to、cc、bcc 合计最多 50 个地址。' },
    cc: { ...recipients, description: '抄送地址' },
    bcc: { ...recipients, description: '密送地址' },
    replyTo: { ...address, description: '收件人回复时使用的地址' },
    subject: { type: 'string', minLength: 1, maxLength: 998, description: '单行邮件主题' },
    text: { type: 'string', description: '纯文本正文。text 和 html 至少填写一项。' },
    html: { type: 'string', description: 'HTML 正文' },
    attachments: {
      type: 'array', maxItems: 32, description: '小附件。工具调用的整个 JSON 输入最多 64 KiB。',
      items: {
        type: 'object', additionalProperties: false, required: ['filename', 'type', 'disposition', 'content'],
        properties: {
          filename: { type: 'string', minLength: 1 },
          type: { type: 'string', minLength: 1, description: 'MIME 类型' },
          disposition: { type: 'string', enum: ['attachment', 'inline'] },
          contentId: { type: 'string', minLength: 1, description: '内嵌附件必填，用于 HTML 中的 cid 引用。' },
          content: { type: 'string', description: '附件的 Base64 编码内容' },
        },
      },
    },
  },
}
