/**
 * Reports the mounted desktop shell to the Electron repair loop, which retries the document when a
 * load, preload, or renderer failure leaves it without a mounted interface. Renders nothing.
 */
import { useEffect } from 'react'

/** The one status a mounted shell reports about itself. */
interface RendererHealthBridge {
  report(status: 'healthy'): Promise<void>
}

/**
 * Read the shell's health bridge from the page carrier.
 * @returns the bridge when this copy of the shell exposes it.
 */
function readRendererBridge(): RendererHealthBridge | undefined {
  const bridge = (globalThis as typeof globalThis & {
    dshDesktop?: { readonly protocolVersion?: number; readonly renderer?: Partial<RendererHealthBridge> }
  }).dshDesktop
  const renderer = bridge?.renderer
  if (bridge?.protocolVersion !== 1 || typeof renderer?.report !== 'function') return undefined
  return { report: renderer.report }
}

/** Null component whose mount is the shell's readiness signal. */
export function RendererHealth(): null {
  useEffect(() => {
    const bridge = readRendererBridge()
    if (bridge === undefined) return
    void bridge.report('healthy').catch((error: unknown) => { console.error('[renderer-health] report failed', error) })
  }, [])
  return null
}
