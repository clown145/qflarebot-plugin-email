import { extractManifest, meetsPermission, validateManifest, validateToolValue, type AnyPluginDefinition } from '@qqbot/sdk'
import { createMockContext, runCommand } from '@qqbot/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import plugin, { type EmailService } from './index.js'

const config = { fromAddress: 'bot@example.org', fromName: '课表机器人', testRecipient: 'admin@example.org' }
const manifest = extractManifest(plugin as AnyPluginDefinition, { version: '0.1.0' })
const tool = plugin.tools!.send!
const input = { to: 'student@example.org', subject: '上课提醒', text: '下一节课在九点开始。' }

describe('email.send', () => {
  it('框架可加载清单，并按 Bot 管理员身份限制命令和有外部写入的工具', () => {
    expect(validateManifest(manifest)).toEqual([])
    expect(manifest).toMatchObject({ name: 'email', apiVersion: 6, services: ['email'] })
    expect(manifest.tools).toMatchObject([
      { name: 'send', service: 'email', method: 'send', sideEffect: 'external_write', permission: 'bot_admin' },
    ])
    expect(manifest.commands).toMatchObject([{ name: '邮件测试', permission: 'bot_admin' }])
    for (const entry of [manifest.commands[0]!, manifest.tools![0]!]) {
      expect(meetsPermission({ isBotAdmin: false, memberRole: 'owner' }, entry.permission)).toBe(false)
      expect(meetsPermission({ isBotAdmin: true, memberRole: 'member' }, entry.permission)).toBe(true)
    }
  })

  it('接受单个地址和地址列表、两种正文和小附件，拒绝空收件人及覆盖发件人', () => {
    expect(validateToolValue(tool.inputSchema, input)).toBeNull()
    expect(validateToolValue(tool.inputSchema, {
      to: [input.to], cc: 'teacher@example.org', bcc: ['assistant@example.org'], replyTo: 'reply@example.org',
      subject: input.subject, html: '<p>提醒</p>',
      attachments: [{ filename: 'note.txt', type: 'text/plain', disposition: 'attachment', content: 'aGk=' }],
    })).toBeNull()
    expect(validateToolValue(tool.inputSchema, { ...input, to: [] })).not.toBeNull()
    expect(validateToolValue(tool.inputSchema, { ...input, from: 'elsewhere@example.org' })).not.toBeNull()
  })

  it('服务与工具共享一次发送，并只将邮件 ID 放入成功结果', async () => {
    const send = vi.fn().mockResolvedValue({ messageId: 'cf-1' })
    const ctx = createMockContext(plugin, { config, email: { send } })
    const service = plugin.services!.email!(ctx) as EmailService
    const result = await service.send(input)
    const mapped = await tool.mapOutput!(result)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({ ...input, from: { email: config.fromAddress, name: config.fromName } })
    expect(mapped).toEqual({ status: 'success', output: { messageId: 'cf-1' } })
    expect(validateToolValue(tool.outputSchema!, mapped.output)).toBeNull()
  })

  it.each(['failed', 'unknown'] as const)('保留服务的 %s 状态和重试语义', async status => {
    const result = { status, error: { code: 'test', message: '测试结果', retryable: false } }
    expect(await tool.mapOutput!(result)).toEqual(result)
  })
})

describe('/邮件测试', () => {
  it.each([
    ['', config.testRecipient],
    ['other@example.org', 'other@example.org'],
  ])('固定邮件内容，QQ 回执隐藏收件地址 (%s)', async (arg, expectedTo) => {
    const send = vi.fn().mockResolvedValue({ messageId: 'cf-test' })
    const session = await runCommand(plugin, '邮件测试', arg, { session: { isBotAdmin: true }, ctx: { config, email: { send } } })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      to: expectedTo, subject: 'QFlareBot 测试邮件', text: '这是一封由 QFlareBot 管理员触发的测试邮件。',
    }))
    expect(session.replies).toEqual(['Cloudflare 已受理测试邮件，请检查收件箱。'])
  })

  it('缺少收件人或附加自由文本时不发送', async () => {
    const send = vi.fn()
    const options = { session: { isBotAdmin: true }, ctx: { config: { ...config, testRecipient: '' }, email: { send } } }
    const empty = await runCommand(plugin, '邮件测试', '', options)
    expect(empty.replies[0]).toContain('默认测试收件邮箱')
    const extra = await runCommand(plugin, '邮件测试', 'test@example.org 自定义正文', options)
    expect(extra.replies[0]).toContain('用法')
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['c2c', 'guild_dm'] as const)('在 %s 私聊提供邮件 ID 供查询', async scene => {
    const send = vi.fn().mockResolvedValue({ messageId: 'private-receipt' })
    const session = await runCommand(plugin, '邮件测试', '', {
      session: { isBotAdmin: true, scene }, ctx: { config, email: { send } },
    })
    expect(session.replies).toEqual(['Cloudflare 已受理测试邮件，请检查收件箱。\n邮件 ID：private-receipt'])
  })

  it('发送结果不明确时给出核对提示，隐藏平台异常内容', async () => {
    const send = vi.fn().mockRejectedValue(new Error(`Timeout for ${config.testRecipient}`))
    const session = await runCommand(plugin, '邮件测试', '', { session: { isBotAdmin: true }, ctx: { config, email: { send } } })
    expect(session.replies).toEqual(['测试邮件的发送结果尚未确认，请先检查收件箱。'])
    expect(send).toHaveBeenCalledTimes(1)
  })
})
