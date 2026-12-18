import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { VERSION } from './version.js'

const pkg = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8')).version

describe('version', () => {
  it('VERSION matches every package.json', () => {
    expect(pkg('../../package.json')).toBe(VERSION)
    expect(pkg('../package.json')).toBe(VERSION)
    expect(pkg('../../web/package.json')).toBe(VERSION)
  })
})
