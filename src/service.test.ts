import { describe, expect, it, vi } from 'vitest'
import { createEmailService, type Config, type EmailInput } from './service.js'

const config: Config = { fromAddress: 'bot@example.org', fromName: '通知机器人', testRecipient: '' }
const input: EmailInput = { to: 'member@example.org', subject: '周报', text: '本周内容\n第二行。' }
const attachment: EmailAttachment = { filename: 'report.txt', type: 'text/plain', disposition: 'attachment', content: 'YQ==' }

function setup(overrides: Partial<Config> = {}) {
  const send = vi.fn(async (_message: unknown) => ({ messageId: 'message-1' }))
  const service = createEmailService({ config: { ...config, ...overrides }, email: { send } })
  return { send, service }
}

describe('email service', () => {
  it('sends once with the configured sender and preserves the envelope and bodies', async () => {
    const { send, service } = setup()
    const message = {
      ...input, to: ['one@example.org', 'two@example.org'],
      cc: 'cc@example.org', bcc: ['blind@example.org'], replyTo: 'reply@example.org', html: '<p>周报</p>',
    }
    await expect(service.send(message)).resolves.toEqual({ status: 'success', messageId: 'message-1' })
    expect(send).toHaveBeenCalledExactlyOnceWith({ ...message, from: { email: config.fromAddress, name: config.fromName } })
  })

  it('allows HTML-only mail and a sender without a display name', async () => {
    const { send, service } = setup({ fromName: '' })
    const message = { to: input.to, subject: '🚀'.repeat(998), html: '<b>你好</b>' }
    await expect(service.send(message)).resolves.toHaveProperty('status', 'success')
    expect(send).toHaveBeenCalledExactlyOnceWith({ ...message, from: config.fromAddress })
  })

  it('passes binary views, buffers and base64 inline files to the binding', async () => {
    const { send, service } = setup()
    const view = new Uint8Array([0, 1, 2, 3]).subarray(1, 3)
    const files: EmailAttachment[] = [
      attachment, { ...attachment, content: view.buffer }, { ...attachment, content: view },
      { filename: 'logo.png', type: 'image/png', disposition: 'inline', contentId: 'logo', content: 'AA' },
    ]
    await expect(service.send({ ...input, attachments: files })).resolves.toHaveProperty('status', 'success')
    expect(send.mock.calls[0]?.[0]).toMatchObject({ attachments: files })
  })

  it.each([
    ['missing to', { to: undefined }], ['empty to', { to: [] }], ['malformed address', { to: 'no-mailbox' }],
    ['multiple in one string', { to: 'a@example.org,b@example.org' }], ['invalid cc item', { cc: [false] }],
    ['extra sender', { from: 'someone@example.org' }], ['raw headers', { headers: {} }],
    ['too many combined recipients', { cc: Array(50).fill('a@example.org') }],
    ['empty subject', { subject: '  ' }], ['long subject', { subject: '文'.repeat(999) }],
    ['injected subject', { subject: 'notice\r\nbcc: hidden@example.org' }], ['control in reply address', { replyTo: 'a@b\n' }],
    ['blank text and html', { text: ' ', html: '\n' }], ['non-string body', { html: 1 }],
    ['invalid attachment list', { attachments: {} }], ['too many attachments', { attachments: Array(33).fill(attachment) }],
    ['injected filename', { attachments: [{ ...attachment, filename: 'name\nextra' }] }],
    ['malformed MIME type', { attachments: [{ ...attachment, type: 'invalid' }] }],
    ['malformed base64', { attachments: [{ ...attachment, content: 'a=b=' }] }],
    ['unexpected attachment field', { attachments: [{ ...attachment, url: 'https://example.org/' }] }],
    ['missing inline id', { attachments: [{ ...attachment, disposition: 'inline' }] }],
    ['invalid inline id', { attachments: [{ ...attachment, disposition: 'inline', contentId: 'img\n' }] }],
    ['extra inline id', { attachments: [{ ...attachment, contentId: 'unused' }] }],
  ])('rejects %s before contacting Cloudflare', async (_case, patch) => {
    const { send, service } = setup()
    await expect(service.send(Object.assign({}, input, patch) as EmailInput)).resolves.toMatchObject({
      status: 'failed', error: { code: 'INVALID_INPUT', retryable: false },
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('handles missing binding and invalid sender configuration', async () => {
    const withoutEmail = createEmailService({ config })
    await expect(withoutEmail.send(input)).resolves.toMatchObject({ status: 'failed', error: { code: 'EMAIL_BINDING_MISSING' } })
    for (const cfg of [{ fromAddress: '' }, { fromAddress: 'spoof\n@example.org' }, { fromName: 'name\nbcc: leak' }]) {
      const { send, service } = setup(cfg)
      await expect(service.send(input)).resolves.toMatchObject({ status: 'failed', error: { code: 'SENDER_NOT_CONFIGURED' } })
      expect(send).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['E_RECIPIENT_PLAN_RESTRICTED', 'failed', false], ['E_SENDER_DOMAIN_NOT_CONFIGURED', 'failed', false],
    ['E_RATE_LIMIT_EXCEEDED', 'failed', true], ['E_DAILY_LIMIT_EXCEEDED', 'failed', true],
    ['E_EMAIL_SENDING_NOT_READY', 'failed', true], ['E_INTERNAL_SERVER_ERROR', 'unknown', false],
  ])('classifies %s and withholds sensitive provider messages', async (code, status, retryable) => {
    const { send, service } = setup()
    send.mockRejectedValue(Object.assign(new Error('server echoed private@example.org'), { code }))
    const result = await service.send(input)
    expect(result).toMatchObject({ status, error: { code, retryable } })
    expect(JSON.stringify(result)).not.toContain('private@example.org')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each([new TypeError('Connection lost'), { code: 'FUTURE_PRIVATE_CODE' }, 'invalid'])('treats an unconfirmed rejection as unknown', async error => {
    const { send, service } = setup()
    send.mockRejectedValue(error)
    await expect(service.send(input)).resolves.toMatchObject({ status: 'unknown', error: { code: 'SEND_OUTCOME_UNKNOWN', retryable: false } })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('does not resend when the platform returns no message ID', async () => {
    const { send, service } = setup()
    send.mockResolvedValue({ messageId: '' })
    await expect(service.send(input)).resolves.toMatchObject({ status: 'unknown', error: { retryable: false } })
    expect(send).toHaveBeenCalledTimes(1)
  })
})
