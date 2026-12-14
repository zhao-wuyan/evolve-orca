import { agyHooks, listAgySessions } from './agy'
import {
  inspectOmpBridgeInstall, installOmpBridge, uninstallOmpBridge, listOmpBridgeSessions,
  queueOmpBridgeMessage, readOmpBridgeReceipt, readOmpRichAsset,
} from './omp/host'
import type { RemoteIntegrationRequest, RemoteIntegrationResponse } from './protocol'

// Runs on the workspace host. The transport supplies the confirmed root separately
// from the panel request, including for WSL and media reads.
export function projectIntegration(root: string, request: RemoteIntegrationRequest): RemoteIntegrationResponse {
  switch (request.action) {
    case 'install':
    case 'uninstall': {
      const enable = request.action === 'install'
      if (request.target === 'agy') return agyHooks(root, enable)
      return enable ? installOmpBridge(root, request.target) : uninstallOmpBridge(root, request.target)
    }
    case 'sessions': {
      if (request.target === 'agy') {
        const install = agyHooks(root)
        return { install, sessions: install.installed ? listAgySessions(root, request.selected) : [] }
      }
      const install = inspectOmpBridgeInstall(root)
      const piInstall = inspectOmpBridgeInstall(root, 'pi')
      const sessions = []
      for (const provider of ['omp', 'pi'] as const) {
        const status = provider === 'pi' ? piInstall : install
        if (!status.installed) continue
        try { sessions.push(...listOmpBridgeSessions(root, request.selected, provider)) }
        catch { status.error = `Cannot read the ${provider} bridge.` }
      }
      return { supported: true, install, piInstall, sessions }
    }
    case 'queue': return queueOmpBridgeMessage(root, request.target, request.text)
    case 'receipt': return readOmpBridgeReceipt(root, request.target, request.requestId)
    case 'asset': {
      const { source } = request.input
      return source.kind === 'omp' ? readOmpRichAsset(root, source, request.input) : { ok: false, reason: 'unsupported' }
    }
    default: throw new Error('Unknown project operation')
  }
}
