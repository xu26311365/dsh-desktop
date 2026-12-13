/** Resolver installation for packaged Office and Linux `sharp` payloads. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installOfficeEngineResolution, runtimeArchivePath } from '../src/office-engine.ts'
import { installSharpWasmResolution, SHARP_WASM_PACKAGE } from '../src/sharp-wasm.ts'

let directory: string | undefined

function preparedRuntime(): string {
  directory = mkdtempSync(join(tmpdir(), 'dsh-office-resolution-'))
  return join(directory, 'dsh')
}

afterEach(() => {
  if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
  directory = undefined
})

describe('runtimeArchivePath', () => {
  it('returns the archive containing a packaged runtime', () => {
    const runtimeDir = ['D:', 'app', 'resources', 'app.asar', 'dsh'].join(sep)
    expect(runtimeArchivePath(runtimeDir)).toBe(['D:', 'app', 'resources', 'app.asar'].join(sep))
  })

  it('returns undefined for a prepared runtime directory', () => {
    expect(runtimeArchivePath(join(tmpdir(), 'dsh'))).toBeUndefined()
  })
})

describe('installOfficeEngineResolution', () => {
  it('installs no resolver for a prepared runtime directory', () => {
    expect(installOfficeEngineResolution(preparedRuntime())).toBeUndefined()
  })
})

describe('installSharpWasmResolution', () => {
  it('names the WebAssembly build of sharp', () => {
    expect(SHARP_WASM_PACKAGE).toBe('@img/sharp-wasm32')
  })

  it('installs no resolver away from Linux', () => {
    expect(installSharpWasmResolution(preparedRuntime(), 'win32')).toBeUndefined()
    expect(installSharpWasmResolution(preparedRuntime(), 'darwin')).toBeUndefined()
  })
})
