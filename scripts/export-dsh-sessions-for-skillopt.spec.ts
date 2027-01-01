import { describe, expect, it } from 'vitest'
import { convertDshJsonlToSkillOpt, redactSecrets } from './export-dsh-sessions-for-skillopt.ts'

describe('export-dsh-sessions-for-skillopt', () => {
  it('exports v4 failed tool results and errored turns', () => {
    const raw = [
      JSON.stringify({ type: 'session', id: 'session-with-failures', cwd: '/workspace' }),
      JSON.stringify({ type: 'tool/call', data: { turn: 1, step: 1, callId: 'call-1', name: 'bash', arguments: '{}' } }),
      JSON.stringify({
        type: 'tool/result',
        data: {
          turn: 1,
          step: 1,
          message: {
            toolCallId: 'call-1',
            isError: true,
            content: [{ type: 'text', text: 'test failed with exit code 1' }],
          },
          error: { name: 'BashError', code: 'EXIT_1' },
        },
      }),
      JSON.stringify({
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'error', error: { message: 'provider overloaded', code: 'PROVIDER_OVERLOADED' } } },
      }),
    ].join('\n')

    const converted = convertDshJsonlToSkillOpt(raw, 'fallback')
    expect(converted.errorCount).toBe(2)
    expect(converted.toolNames).toEqual(['bash'])
    const records = converted.lines.map(line => JSON.parse(line) as Record<string, unknown>)
    expect(records[0]).toMatchObject({ type: 'session', sessionId: 'session-with-failures', errorCount: 2 })
    expect(records).toContainEqual(expect.objectContaining({
      type: 'tool_error',
      toolName: 'bash',
      content: 'test failed with exit code 1',
    }))
    expect(records).toContainEqual(expect.objectContaining({
      type: 'turn_error',
      reason: 'error',
      content: 'provider overloaded',
    }))
  })

  it.each([
    ['GitHub fine-grained token', `github_pat_${'A'.repeat(22)}`],
    ['AWS access key id', 'AKIAABCDEFGHIJKLMNOP'],
    ['PEM private key', '-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END RSA PRIVATE KEY-----'],
    ['password assignment', 'password=hunter2'],
    ['prefixed password assignment', 'DB_PASSWORD="correct horse battery staple"'],
  ])('redacts %s', (_label, secret) => {
    const out = redactSecrets(`before ${secret} after`)
    expect(out).not.toContain(secret)
    expect(out).toContain('[REDACTED]')
  })

  it('redacts exported message and failure text', () => {
    const githubToken = `github_pat_${'B'.repeat(22)}`
    const awsKey = 'AKIAABCDEFGHIJKLMNOP'
    const password = 'password=hunter2'
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END RSA PRIVATE KEY-----'
    const raw = [
      JSON.stringify({ type: 'session', id: 'session-with-secrets' }),
      JSON.stringify({
        type: 'user/message',
        data: { source: { kind: 'user' }, content: [{ type: 'text', text: `user ${githubToken}` }] },
      }),
      JSON.stringify({
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: `assistant ${awsKey}` }] } },
      }),
      JSON.stringify({
        type: 'tool/result',
        data: { message: { isError: true, toolCallId: 'missing-call', content: [{ type: 'text', text: password }] } },
      }),
      JSON.stringify({
        type: 'turn/end',
        data: { reason: { kind: 'error', error: { message: pem, code: 'E_PRIVATE' } } },
      }),
    ].join('\n')

    const exported = convertDshJsonlToSkillOpt(raw, 'fallback').lines.join('\n')
    expect(exported).not.toContain(githubToken)
    expect(exported).not.toContain(awsKey)
    expect(exported).not.toContain('hunter2')
    expect(exported).not.toContain('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC')
    expect(exported).toContain('[REDACTED]')
  })
})
