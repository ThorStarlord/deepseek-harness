/** A real dsh server process that can be stopped and started again on the same port and world. */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { REPO_ROOT } from '../support.ts'
export class RestartableServer {
  private child: ChildProcess | undefined
  private closed: Promise<void> | undefined
  private output = ''
  readonly startupBlocked = Promise.withResolvers<undefined>()

  constructor(
    private readonly world: string,
    private readonly modelUrl: string,
    private readonly extraPatches: readonly string[] = [],
  ) {}

  async start(port: number, holdStartup = false): Promise<string> {
    if (this.child !== undefined) throw new Error('Server is already running')
    this.output = ''
    const ready = Promise.withResolvers<string>()
    const child = spawn(process.execPath, [
      join(REPO_ROOT, 'apps/cli/lib/bin.js'), '--profile', 'web',
      '--patch', fileURLToPath(new URL('../pin-browse-picker.overlay.yml', import.meta.url)),
      '--patch', fileURLToPath(new URL('../fixtures/restart-startup.overlay.yml', import.meta.url)),
      ...this.extraPatches.flatMap(patch => ['--patch', patch]),
      '--no-open', '--port', String(port),
    ], {
      cwd: this.world,
      env: {
        ...process.env, NODE_OPTIONS: '',
        DSH_HOME: join(this.world, 'home'), DSH_AGENTS_HOME: join(this.world, 'agents'),
        DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'keyless-server-restart-fixture',
        DEEPSEEK_BASE_URL: this.modelUrl,
        DSH_WEB_RESTART_HOLD_STARTUP: holdStartup ? '1' : '0',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    this.child = child
    const receive = (data: Buffer): void => {
      this.output += data.toString()
      const url = /dsh web: (http:\/\/[^\s]+)/u.exec(this.output)?.[1]
      if (url !== undefined) ready.resolve(url)
    }
    child.stdout?.on('data', receive)
    child.stderr?.on('data', receive)
    child.on('message', (message) => {
      if (message === 'startup-blocked') this.startupBlocked.resolve(undefined)
    })
    child.once('error', (error) => { ready.reject(error) })
    this.closed = new Promise((resolve) => {
      child.once('close', (code, signal) => {
        ready.reject(new Error('Server exited before readiness: ' + JSON.stringify({ code, signal }) + '\n' + this.logs()))
        resolve()
      })
    })
    const timer = setTimeout(() => { console.error('SERVER_LOGS', this.logs().slice(-3000)); ready.reject(new Error('Server readiness timed out')) }, 30_000)
    try { return await ready.promise }
    finally { clearTimeout(timer) }
  }

  async stop(): Promise<void> {
    const child = this.child
    if (child === undefined) return
    this.resumeStartup()
    let forced = false
    const timer = setTimeout(() => { forced = true; child.kill('SIGKILL') }, 15_000)
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      await this.closed
    } finally {
      clearTimeout(timer)
      this.child = undefined
    }
    if (forced) throw new Error('Server did not stop after SIGTERM\n' + this.logs())
  }

  resumeStartup(): void {
    if (this.child?.connected) this.child.send('resume-startup')
  }

  processState(): string {
    const child = this.child
    if (child === undefined) return 'no-child'
    return `pid:${child.pid ?? 'none'},exit:${child.exitCode ?? 'running'},signal:${child.signalCode ?? 'none'}`
  }

  logs(): string { return this.output.replace(/([?&]token=)[A-Za-z0-9_-]+/gu, '$1<redacted>') }
}

export type HostRpc = <T>(endpoint: string, args: object) => Promise<T>

/** Run a user-invoked command through the authenticated Host RPC. */
export async function executeActivityCommand(rpc: HostRpc, agentId: string, line: string): Promise<{ result: { kind: string; text?: string } }> {
  return await rpc('commands/execute', { agentId, line, submittedAttachments: [] })
}

/** Authenticate against one server process and return its Host RPC caller. */
export async function hostRpc(url: string): Promise<HostRpc> {
  const authenticated = await fetch(url, { redirect: 'manual' })
  const cookie = authenticated.headers.get('set-cookie')?.split(';', 1)[0]
  if (cookie === undefined) throw new Error('Server did not issue an authentication cookie')
  return async <T>(endpoint: string, args: object): Promise<T> => {
    const response = await fetch(new URL('/api/' + endpoint, url), {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args } }),
    })
    const body = await response.text()
    if (!response.ok) throw new Error(`${endpoint}: HTTP ${String(response.status)} ${body.slice(0, 120)}`)
    const result = JSON.parse(body) as { result: { ok: boolean; value: T; error?: { message: string } } }
    if (!result.result.ok) throw new Error(`${endpoint}: ${String(result.result.error?.message)}`)
    return result.result.value
  }
}
