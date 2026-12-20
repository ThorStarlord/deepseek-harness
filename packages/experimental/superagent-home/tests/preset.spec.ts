import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadCordisYaml, presetDefinitions } from '../../../../scripts/cordis-yaml.ts'

function entries(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value as Array<Record<string, unknown>> : []
}

describe('superagent home preset', () => {
  const source = readFileSync(new URL('../presets/superagent-home.patch.yml', import.meta.url), 'utf8')
  const rootRows = entries(loadCordisYaml(source))
  const presets = presetDefinitions(rootRows)

  it('adds exactly one optional preset with the standard roster, memory, and isolated recall', () => {
    expect(presets.map(preset => preset.id)).toEqual(['superagent-home'])
    const plugins = entries(presets[0]?.plugins)
    expect(plugins.find(plugin => plugin.id === 'persona')?.name).toBe('@deepseek-ai/dsh-persona')
    expect(plugins.find(plugin => plugin.id === 'superagent-memory')).toMatchObject({
      name: '@deepseek-ai/dsh-superagent-memory',
      isolate: { superagentMemoryProposals: true },
      config: { proposals: true },
    })
    expect(plugins.find(plugin => plugin.id === 'tool-skill-authoring')).toMatchObject({
      name: '@deepseek-ai/dsh-tool-skill-authoring',
      isolate: { superagentSkillProposals: true },
    })
    const recall = plugins.find(plugin => plugin.id === 'superagent-recall')
    expect(recall).toMatchObject({ name: 'cordis:group', group: true, isolate: { sessionQuery: true } })
    expect(entries(recall?.config).map(plugin => plugin.name)).toEqual([
      '@deepseek-ai/dsh-session-query-sqlite',
      '@deepseek-ai/dsh-tool-session-query',
      '@deepseek-ai/dsh-tool-activity-recall',
    ])
    expect(plugins.some(plugin => plugin.name === '@deepseek-ai/dsh-tool-session-query')).toBe(false)
    expect(plugins.some(plugin => plugin.id === 'superagent-curator')).toBe(false)
    expect(rootRows.flatMap(row => entries(row.insert)).find(row => row.id === 'superagent-curator')).toEqual({
      id: 'superagent-curator',
      name: '@deepseek-ai/dsh-superagent-home/curator',
      config: { enabled: false },
    })
  })

  it('keeps the optional bundle path and default-off declaration in the manifest', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      dsh?: { bundle?: { patch?: string; listedByDefault?: boolean } }
    }
    expect(manifest.dsh?.bundle).toEqual({
      patch: './presets/superagent-home.patch.yml',
      listedByDefault: false,
    })
  })
})
