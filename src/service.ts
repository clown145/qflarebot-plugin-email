import type { PluginContext } from '@qqbot/sdk'

export interface Config {
  fromAddress: string
  fromName: string
  testRecipient: string
}

export interface EmailInput {
  to: string | string[]
  cc?: string | string[]
  bcc?: string | string[]
  replyTo?: string
  subject: string
  text?: string
  html?: string
  attachments?: EmailAttachment[]
}

export type SendResult =
  | { status: 'success'; messageId: string }
  | { status: 'failed' | 'unknown'; error: { code: string; message: string; retryable: boolean } }

export interface EmailService {
  send(input: EmailInput): Promise<SendResult>
}

const inputKeys = new Set(['to', 'cc', 'bcc', 'replyTo', 'subject', 'text', 'html', 'attachments'])
const attachmentKeys = new Set(['filename', 'type', 'disposition', 'contentId', 'content'])
const headerControls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u
const maxMessageBytes = 25 * 1024 * 1024

function singleLine(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !headerControls.test(value)
}

// Only accept a single bare mailbox. Cloudflare checks the full address syntax.
function mailbox(value: unknown): value is string {
  return singleLine(value) && /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+$/u.test(value)
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Accept standard base64 with or without trailing padding. Never decode the
// payload here: this check also gives its byte length without a second buffer.
function contentBytes(content: unknown): number | undefined {
  if (content instanceof ArrayBuffer || ArrayBuffer.isView(content)) return content.byteLength
  if (typeof content !== 'string') return undefined
  const start = content.indexOf('=')
  const digits = start < 0 ? content.length : start
  if (digits % 4 === 1 || /[^A-Za-z0-9+/]/u.test(content.slice(0, digits))) return undefined
  if (start >= 0) {
    const padding = content.slice(start)
    if (content.length % 4 !== 0 || padding !== '=' && padding !== '==') return undefined
  }
  return Math.floor(digits * 3 / 4)
}

function attachmentError(attachments: unknown): string | undefined {
  if (!Array.isArray(attachments) || attachments.length > 32) return 'attachments 须为数组，最多 32 个附件。'
  let bytes = 0
  for (const file of attachments) {
    if (!record(file) || Object.keys(file).some(key => !attachmentKeys.has(key))) return '附件字段不符合要求。'
    if (!singleLine(file.filename)) return '附件文件名须为非空单行文本。'
    if (!singleLine(file.type) || !/^[\w!#$%&'*+.^_`|~-]+\/[\w!#$%&'*+.^_`|~-]+(?:\s*;.+)?$/u.test(file.type)) {
      return '附件须指定有效的单行 MIME 类型。'
    }
    if (file.disposition !== 'attachment' && file.disposition !== 'inline') return '附件须指定 attachment 或 inline。'
    if (file.disposition === 'inline' ? !singleLine(file.contentId) : file.contentId !== undefined) {
      return '只有 inline 附件需要填写单行 contentId。'
    }
    const size = contentBytes(file.content)
    if (size === undefined) return '附件内容须为标准 Base64 字符串、ArrayBuffer 或其视图。'
    bytes += size
    if (bytes > maxMessageBytes) return '附件内容已经超过整封邮件 25 MiB 的限制。'
  }
}

function inputError(input: EmailInput): string | undefined {
  if (!record(input) || Object.keys(input).some(key => !inputKeys.has(key))) return '邮件包含不支持的字段。'
  let count = 0
  for (const key of ['to', 'cc', 'bcc'] as const) {
    const value = input[key]
    if (value === undefined && key !== 'to') continue
    const addresses = Array.isArray(value) ? value : [value]
    if (key === 'to' && !addresses.length) return '请至少填写一个 to 收件地址。'
    count += addresses.length
    if (count > 50) return 'to、cc 和 bcc 合计最多可填写 50 个地址。'
    for (const address of addresses) {
      if (!mailbox(address)) return `${key} 须填写纯邮箱地址。`
    }
  }
  if (input.replyTo !== undefined && !mailbox(input.replyTo)) return 'replyTo 须为单个邮箱地址。'
  if (!singleLine(input.subject) || input.subject.length > 1996 || Array.from(input.subject).length > 998) {
    return '主题须为非空单行文本，最多 998 个字符。'
  }
  if ((input.text !== undefined && typeof input.text !== 'string') || (input.html !== undefined && typeof input.html !== 'string')) {
    return 'text 和 html 须为字符串。'
  }
  if (!input.text?.trim() && !input.html?.trim()) return '请填写 text 或 html 正文。'
  if (input.attachments !== undefined) return attachmentError(input.attachments)
}

function failed(code: string, message: string, retryable = false): SendResult {
  return { status: 'failed', error: { code, message, retryable } }
}

function unknown(code = 'SEND_OUTCOME_UNKNOWN'): SendResult {
  return { status: 'unknown', error: { code, message: '无法确认发送结果，请先在 Cloudflare 的邮件活动记录中核实，避免重复发送。', retryable: false } }
}

// Only known, explicit rejections are safe to report as failed. Provider
// messages may contain recipients or content; only expose our own messages.
const rejections = new Map<string, string>([
  ['E_SENDER_DOMAIN_NOT_AVAILABLE', '发件域名尚未在此账户启用。'],
  ['E_SENDER_DOMAIN_NOT_CONFIGURED', '请为发件域名配置 Cloudflare Email Service。'],
  ['E_SENDER_NOT_VERIFIED', '当前绑定不允许使用这个发件地址。'],
  ['E_RECIPIENT_NOT_ALLOWED', '当前绑定或发件域名不允许发送到这些收件地址。'],
  ['E_RECIPIENT_PLAN_RESTRICTED', '当前套餐只允许发送到账户中已验证的收件地址。'],
  ['E_RECIPIENT_SUPPRESSED', '邮箱地址位于 Cloudflare 的抑制列表中。'],
  ['E_ACCOUNT_SUSPENDED', 'Cloudflare 已暂停此账户的邮件发送。'],
  ['E_CONTENT_TOO_LARGE', '邮件大小超过 Cloudflare 的限制。'],
  ['E_VALIDATION_ERROR', 'Cloudflare 拒绝了邮件格式。'],
  ['E_FIELD_MISSING', '邮件缺少必填字段。'],
  ['E_TOO_MANY_RECIPIENTS', '收件地址数量超过 Cloudflare 的限制。'],
  ['E_TOO_MANY_ATTACHMENTS', '附件数量超过 Cloudflare 的限制。'],
  ['E_HEADER_NOT_ALLOWED', '邮件包含 Cloudflare 不允许的邮件头。'],
  ['E_HEADER_USE_API_FIELD', '邮件头字段设置不当。'],
  ['E_HEADER_VALUE_INVALID', '邮件头的值无效。'],
  ['E_HEADER_VALUE_TOO_LONG', '邮件头的值过长。'],
  ['E_HEADER_NAME_INVALID', '邮件头名称无效。'],
  ['E_HEADERS_TOO_LARGE', '邮件头总大小超过限制。'],
  ['E_HEADERS_TOO_MANY', '邮件头数量超过限制。'],
])

function providerError(error: unknown): SendResult {
  const code = record(error) && typeof error.code === 'string' ? error.code : ''
  switch (code) {
    case 'E_RATE_LIMIT_EXCEEDED': return failed(code, 'Cloudflare 的发送速率已达上限，请稍后再试。', true)
    case 'E_DAILY_LIMIT_EXCEEDED': return failed(code, 'Cloudflare 的每日发送配额已用尽，请等额度恢复。', true)
    case 'E_EMAIL_SENDING_NOT_READY': return failed(code, '发件域名配置仍在生效，请稍后再试。', true)
    case 'E_DELIVERY_FAILED': return failed(code, 'Cloudflare 报告邮件投递失败。')
    case 'E_INTERNAL_SERVER_ERROR': return unknown(code)
  }
  const reason = rejections.get(code)
  return reason ? failed(code, reason) : unknown()
}

export function createEmailService(ctx: Pick<PluginContext<Config>, 'config' | 'email'>): EmailService {
  return {
    async send(input) {
      if (!ctx.email) return failed('EMAIL_BINDING_MISSING', '请先为机器人启用 EMAIL 发件绑定。')
      const { fromAddress, fromName } = ctx.config
      if (!mailbox(fromAddress) || typeof fromName !== 'string' || headerControls.test(fromName)) {
        return failed('SENDER_NOT_CONFIGURED', '请在插件设置中填写有效的发件邮箱和单行发件人名称。')
      }
      const invalid = inputError(input)
      if (invalid) return failed('INVALID_INPUT', invalid)
      const from = fromName.trim() ? { email: fromAddress, name: fromName.trim() } : fromAddress
      try {
        const result = await ctx.email.send({ ...input, from })
        if (!result || typeof result.messageId !== 'string' || !result.messageId.trim()) return unknown()
        return { status: 'success', messageId: result.messageId }
      } catch (error) {
        return providerError(error)
      }
    },
  }
}
