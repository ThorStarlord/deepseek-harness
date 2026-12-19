/** The SDK app bundle's declared profile patch. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

describe('dsh-sdk-app bundle', () => {
  it('enables plugin management while keeping JSON-RPC dependencies stable until restart', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.dependencies).toHaveProperty('@deepseek-ai/dsh-sdk-jsonrpc-server')
    expect(manifest.dependencies).toHaveProperty('@deepseek-ai/dsh-schedule')
    const patches = parseEntryYaml(readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8')) as Array<{ id?: string; disabled?: boolean; insert?: Array<{ id?: string; inject?: string[]; name?: string }> }>
    expect(patches.find(patch => patch.id === 'hmr')).toMatchObject({ disabled: true })
    expect(patches.find(patch => patch.id === 'tool-plugin-manager')).toMatchObject({ disabled: false })
    expect(patches.find(patch => patch.id === 'session-title-llm')).toMatchObject({ disabled: true })
    expect(patches.find(patch => patch.id === 'system-prompt')).toMatchObject({
      config: { personaPrefix: 'You are a coding agent powered by the {{model}} model.' },
    })
    const rows = patches.flatMap(patch => patch.insert ?? [])
    expect(rows.find(row => row.id === 'sdk-app-startup')?.name).toBe('@deepseek-ai/dsh-sdk-app')
    expect(rows.find(row => row.id === 'sdk-jsonrpc-server')?.inject).toEqual(['sdkAppStartup', 'loader'])
    expect(rows.find(row => row.id === 'home-activity')?.name).toBe('@deepseek-ai/dsh-home-activity')
    expect(rows.find(row => row.id === 'home-activity-responsibilities')?.name).toBe('@deepseek-ai/dsh-home-activity/responsibilities')
    expect(rows.find(row => row.id === 'home-activity-delegations')?.name).toBe('@deepseek-ai/dsh-home-activity/delegations')
    expect(rows.find(row => row.id === 'home-activity-associations')?.name).toBe('@deepseek-ai/dsh-home-activity/associations')
    expect(rows.find(row => row.id === 'home-activity-artifacts')?.name).toBe('@deepseek-ai/dsh-home-activity/artifacts')
    expect(rows.find(row => row.id === 'home-activity-handoffs')?.name).toBe('@deepseek-ai/dsh-home-activity/handoffs')
    expect(rows.find(row => row.id === 'home-activity-reviews')?.name).toBe('@deepseek-ai/dsh-home-activity/reviews')
    expect(rows.find(row => row.id === 'home-activity-annotations')?.name).toBe('@deepseek-ai/dsh-home-activity/annotations')
    expect(rows.find(row => row.id === 'home-activity-strategic-episodes')?.name).toBe('@deepseek-ai/dsh-home-activity/strategic-episodes')
    expect(rows.find(row => row.id === 'session-controller')?.name).toBe('@deepseek-ai/dsh-api-session-controller')
    expect(rows.find(row => row.id === 'home-activity-strategic-deliberations')?.name).toBe('@deepseek-ai/dsh-home-activity/strategic-deliberations')
    expect(rows.find(row => row.id === 'command-home-activity')?.name).toBe('@deepseek-ai/dsh-command-home-activity')
  })
})
