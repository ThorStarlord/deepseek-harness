/**
 * Dev-only supervisor loop for `pnpm dsh web`.
 * Sets `DSH_DEV_RESTART=1` and automatically respawns the server whenever it exits with code 42.
 *
 * Usage:
 *   node scripts/dev-web-loop.mjs --patch packages/experimental/client-ui-superagent/cordis.patch.yml
 */

import { spawn } from 'node:child_process'

const RESTART_EXIT_CODE = 42
const extraArgs = process.argv.slice(2)
const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

function runOnce() {
  return new Promise((resolve) => {
    const child = spawn(pnpmCmd, ['dsh', 'web', ...extraArgs], {
      stdio: 'inherit',
      env: { ...process.env, DSH_DEV_RESTART: '1' },
      shell: process.platform === 'win32',
    })
    child.on('exit', (code) => resolve(code ?? 0))
  })
}

for (;;) {
  const code = await runOnce()
  if (code !== RESTART_EXIT_CODE) {
    process.exit(code)
  }
  console.log('\n[dev-web-loop] Restarting DSH Web host...\n')
}
