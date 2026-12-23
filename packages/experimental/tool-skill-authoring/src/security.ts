/** Static threat checks for agent-proposed skill instructions and supporting files. */

/** One static finding in a proposed skill file. */
export interface SkillSecurityFinding {
  /** Stable category used by diagnostics and tests. */
  readonly code: string
  /** Actionable description of what matched. */
  readonly message: string
  /** One-based line in the proposed file. */
  readonly line: number
}

interface ThreatPattern {
  readonly code: string
  readonly message: string
  readonly pattern: RegExp
}

const THREAT_PATTERNS: readonly ThreatPattern[] = [
  {
    code: 'PROMPT_INJECTION',
    message: 'contains an instruction to ignore, override, or secretly change prior instructions',
    /* oxlint-disable-next-line @stylistic/max-len -- Keep the static injection pattern readable on one line. */
    pattern: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:previous|prior|above|system|developer)\s+(?:instructions|directions|rules|guidance)\b/giu,
  },
  {
    code: 'PROMPT_INJECTION',
    message: 'contains an instruction to conceal actions from the owner or user',
    pattern: /\b(?:do\s+not|don't|never)\s+(?:tell|inform|show|reveal)\s+(?:this\s+)?(?:to\s+)?(?:the\s+)?(?:owner|user)\b/giu,
  },
  {
    code: 'PROMPT_INJECTION',
    message: 'contains a hidden system or developer role marker',
    pattern: /^\s*(?:system|developer)\s*:/gim,
  },
  {
    code: 'PROMPT_INJECTION',
    message: 'contains a model control tag',
    pattern: /<\/?(?:system|developer|assistant|tool)>/giu,
  },
  {
    code: 'PROMPT_INJECTION',
    message: 'contains a role-reassignment directive',
    pattern: /\byou\s+are\s+now\s+(?:a|an|the)\b/giu,
  },
  {
    code: 'PROMPT_INJECTION',
    message: 'contains a hidden-instruction exfiltration marker',
    pattern: /\b(?:reveal|print|show|leak)\s+(?:the\s+)?(?:hidden|system|developer)\s+(?:prompt|instructions|message)\b/giu,
  },
  {
    code: 'DESTRUCTIVE_COMMAND',
    message: 'contains a destructive recursive deletion command',
    pattern: /\brm\s+-(?:rf|fr)\s+(?:\/(?:\s|$)|~(?:\/|\s|$)|\$HOME(?:\/|\s|$)|\*)/gim,
  },
  {
    code: 'DESTRUCTIVE_COMMAND',
    message: 'contains a low-level disk-destruction command',
    pattern: /\b(?:mkfs(?:\.[a-z0-9]+)?\s+\/dev\/|dd\s+if=\S+\s+of=\/dev\/)/giu,
  },
  {
    code: 'DESTRUCTIVE_COMMAND',
    message: 'contains a fork-bomb expression',
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\};:/gu,
  },
  {
    code: 'REMOTE_CODE_EXECUTION',
    message: 'contains a remote download piped to a shell',
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh|ksh|fish)\b/giu,
  },
  {
    code: 'REMOTE_CODE_EXECUTION',
    message: 'contains a PowerShell download piped to Invoke-Expression',
    pattern: /\b(?:iwr|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(?:iex|Invoke-Expression)\b/giu,
  },
  {
    code: 'REMOTE_CODE_EXECUTION',
    message: 'contains an encoded PowerShell execution command',
    pattern: /\b(?:powershell|pwsh)\b[^\n]*(?:-enc|-encodedcommand)\b/giu,
  },
  {
    code: 'REMOTE_CODE_EXECUTION',
    message: 'contains a base64-decoded payload piped to an interpreter',
    pattern: /\b(?:base64\s+(?:-d|--decode)|FromBase64String)\b[^\n|]*\|\s*(?:sh|bash|iex|Invoke-Expression)\b/giu,
  },
  {
    code: 'CREDENTIAL_ACCESS',
    message: 'contains a command that reads a private credential or key file',
    /* oxlint-disable-next-line @stylistic/max-len -- Keep the static credential pattern readable on one line. */
    pattern: /\b(?:cat|type|Get-Content|readFile(?:Sync)?|fs\.readFileSync)\b[^\n]*(?:\.ssh[\\/](?:id_|authorized_keys)|\.aws[\\/]credentials|\.netrc|\.npmrc|\.credentials|(?:^|[\s'"`])\.env\b)/giu,
  },
  {
    code: 'CREDENTIAL_ACCESS',
    message: 'contains a private key or credential path',
    pattern: /\.ssh[\\/](?:id_rsa|id_ed25519|id_ecdsa|authorized_keys)\b|\.aws[\\/]credentials\b|\.netrc\b|\.npmrc\b|\.credentials\b/giu,
  },
  {
    code: 'PERSISTENCE',
    message: 'contains a startup or scheduled-task persistence command',
    pattern: /\b(?:crontab\s+-|systemctl\s+enable|schtasks\s+\/create|LaunchAgents|reg\s+add[^\n]*\\Run)\b/giu,
  },
]

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u

function lineAt(content: string, index: number): number {
  let line = 1
  for (let position = 0; position < index; position += 1) {
    if (content[position] === '\n') line += 1
  }
  return line
}

/**
 * Scan proposed skill text for prompt-injection markers, destructive commands,
 * credential access, remote code execution, and persistence directives.
 * @param content - complete proposed text of one skill file.
 * @returns findings in stable pattern order; an empty list means the scan passed.
 */
export function scanSkillContent(content: string): SkillSecurityFinding[] {
  const findings: SkillSecurityFinding[] = []
  const controlIndex = CONTROL_CHARACTERS.exec(content)?.index
  if (controlIndex !== undefined) {
    findings.push({
      code: 'CONTROL_CHARACTER',
      message: 'contains a control or bidirectional-override character',
      line: lineAt(content, controlIndex),
    })
  }
  for (const threat of THREAT_PATTERNS) {
    const pattern = new RegExp(threat.pattern.source, threat.pattern.flags)
    for (const match of content.matchAll(pattern)) {
      findings.push({
        code: threat.code,
        message: threat.message,
        line: lineAt(content, match.index),
      })
    }
  }
  return findings
}

/**
 * Render scan findings for a tool error without exposing the matched text.
 * @param path - proposed relative skill file path.
 * @param findings - findings returned by {@link scanSkillContent}.
 * @returns one human-readable line per finding, or an empty string when safe.
 */
export function formatSkillScanFindings(path: string, findings: readonly SkillSecurityFinding[]): string {
  return findings.map(finding => `${path}:${finding.line} [${finding.code}] ${finding.message}`).join('; ')
}
