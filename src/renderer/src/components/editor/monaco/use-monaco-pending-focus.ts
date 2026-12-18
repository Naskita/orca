import { useAppStore } from '@/store/index'
import { matchesPendingEditorFocusRequest } from '../commands/pending-editor-focus-request'
import { resolveMountedEditorAutoFocus } from './monaco-view-state-persistence'

/** Keep arrow-key previews in Explorer unless the user explicitly opened the editor. */
export function resolveMonacoMountFocus(
  args: Parameters<typeof resolveMountedEditorAutoFocus>[0]
): () => boolean {
  const explicit = matchesPendingEditorFocusRequest(
    useAppStore.getState().pendingEditorFocusRequest,
    args
  )
  const canFocus = resolveMountedEditorAutoFocus(args)
  return () =>
    canFocus() &&
    (explicit ||
      typeof document === 'undefined' ||
      !document.activeElement?.closest('[data-orca-explorer-shell]'))
}
