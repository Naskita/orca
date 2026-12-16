import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'

export function isDurableDispatch(launch: {
  ephemeral?: boolean
  commandEnv?: Record<string, string>
}): boolean {
  return !launch.ephemeral && isStructuredWorkerHandle(launch.commandEnv?.ORCA_TERMINAL_HANDLE)
}

// An Orca opened from a Codex shell can inherit the outer app's identity. Let the
// worker's own app-server handshake identify both the parent and its children.
export function withDispatchOriginator(launch: CodexStructuredLaunch): CodexStructuredLaunch {
  if (!isDurableDispatch(launch)) {
    return launch
  }
  const env = { ...launch.env }
  delete env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE
  return {
    ...launch,
    env,
    envToDelete: [...new Set([...(launch.envToDelete ?? []), 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE'])]
  }
}
