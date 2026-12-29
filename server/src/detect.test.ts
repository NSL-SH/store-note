import { describe, expect, it } from 'vitest'
import { classify } from './detect/classify.js'
import { appVersion, compareVersions, normalizeVersion, parseCompose, parseImageRef, tagOf } from './detect/compose.js'
import { appsTouched, classifyAgainst } from './detect/index.js'
import { compose } from './testing.js'

describe('image references', () => {
  it('reads registries, repositories, tags and digests', () => {
    expect(parseImageRef('nginx:1.31.11-alpine')).toMatchObject({ registry: 'docker.io', repository: 'library/nginx', tag: '1.31.11-alpine' })
    expect(parseImageRef('ghcr.io/immich-app/immich-server:v1.2.3')).toMatchObject({ registry: 'ghcr.io', repository: 'immich-app/immich-server', tag: 'v1.2.3' })
    expect(parseImageRef('ipcr-metastar.nsl.sh/ipns/metadec.eth/metadec.eth/meta-core:3.13.0')).toMatchObject({ registry: 'ipcr-metastar.nsl.sh', repository: 'ipns/metadec.eth/metadec.eth/meta-core', tag: '3.13.0' })
    expect(parseImageRef('localhost:5000/x/y:1@sha256:abc')).toMatchObject({ registry: 'localhost:5000', repository: 'x/y', tag: '1', digest: 'sha256:abc' })
    expect(parseImageRef('foo/bar@sha256:abc')).toMatchObject({ tag: null, digest: 'sha256:abc' })
  })

  it('normalises versions: a leading v only', () => {
    expect(normalizeVersion('v2.33.0')).toBe('2.33.0')
    expect(normalizeVersion('1.2.3-ls45')).toBe('1.2.3-ls45')
    expect(normalizeVersion('version-1')).toBe('version-1')
    expect(normalizeVersion('${TAG}')).toBeNull()
  })

  it('compares semver, loose versions, and gives up on words', () => {
    expect(compareVersions('1.2.3', '1.10.0')).toBe(-1)
    expect(compareVersions('2.0', '1.9.9')).toBe(1)
    expect(compareVersions('1.2.3-ls45', '1.2.3-ls46')).toBe(-1)
    expect(compareVersions('stable', 'edge')).toBeNull()
  })

  it('tags are <lowercase dir>-v<version>', () => {
    expect(tagOf('TelegramMCP', '1.1.21')).toBe('telegrammcp-v1.1.21')
  })
})

describe('app version', () => {
  it('prefers x-compose-app.version', () => {
    expect(appVersion(parseCompose(compose({ image: 'x/y:9.9.9', version: '1.5.8' })))).toMatchObject({ version: '1.5.8', from: 'x-compose-app.version' })
  })
  it('falls back to the main image tag', () => {
    expect(appVersion(parseCompose(compose({ image: 'x/y:v2.0.1' })))).toMatchObject({ version: '2.0.1', from: 'main-image', main: 'app' })
  })
  it('reads the app behind its own router, not the router (Rallly)', () => {
    const text = `services:\n  rallly:\n    image: lukevella/rallly:4.17.3\n  rallly-router:\n    image: nginx:1.31.11-alpine\n  rallly-db:\n    image: postgres:17.12-alpine\nx-compose-app:\n  id: rallly\nx-casaos:\n  main: rallly-router\n`
    expect(appVersion(parseCompose(text))).toMatchObject({ version: '4.17.3', from: 'main-image', main: 'rallly-router' })
  })
  it('reads the app behind its AppShield gate (GIMP)', () => {
    const text = `services:\n  gimp:\n    image: ghcr.io/nsl-sh/appshield:5.1.1\n  gimp-backend:\n    image: lscr.io/linuxserver/gimp:26b7628b-ls160\nx-compose-app:\n  id: gimp\nx-casaos:\n  main: gimp\n`
    expect(appVersion(parseCompose(text)).version).toBe('26b7628b-ls160')
  })
  it('has none for a digest-only image', () => {
    expect(appVersion(parseCompose(compose({ image: 'x/y@sha256:abc' })))).toMatchObject({ version: null })
  })
  it('reads YAML merge keys and anchors', () => {
    const text = `x-logging: &logging\n  driver: json-file\nservices:\n  app:\n    image: a/b:1.0.0\n    logging: *logging\n    <<: { restart: always }\n`
    expect(appVersion(parseCompose(text)).version).toBe('1.0.0')
  })
})

describe('merges', () => {
  const a = compose({ image: 'x/y:1.0.0' })
  const b = compose({ image: 'x/y:1.1.0' })
  it('an app only the merged side had is not new (445d9c93)', () => {
    expect(classifyAgainst([null, a], a)).toMatchObject({ kind: 'metadata' })
    expect(classifyAgainst([a, b], b)).toMatchObject({ kind: 'metadata' })
  })
  it('both sides changed the file: only a version neither had counts', () => {
    expect(classifyAgainst([a, b], b.replace('Demo', 'Demo app'))).toMatchObject({ kind: 'metadata' })
    expect(classifyAgainst([null, a], b)).toMatchObject({ kind: 'bump', old_version: '1.0.0', new_version: '1.1.0' })
    expect(classifyAgainst([null, null], a)).toMatchObject({ kind: 'new' })
  })
  it('one parent, or none, is an ordinary commit', () => {
    expect(classifyAgainst([null], a)).toMatchObject({ kind: 'new' })
    expect(classifyAgainst([], a)).toMatchObject({ kind: 'new' })
    expect(classifyAgainst([a], b)).toMatchObject({ kind: 'bump' })
  })
})

describe('classify (one fixture pair per kind, §5.2)', () => {
  const v1 = compose({ image: 'x/y:1.0.0', extra: { db: 'postgres:16.1' } })
  it('new', () => expect(classify(null, v1)).toMatchObject({ kind: 'new', new_version: '1.0.0' }))
  it('bump', () => expect(classify(v1, compose({ image: 'x/y:1.1.0', extra: { db: 'postgres:16.1' } }))).toMatchObject({ kind: 'bump', old_version: '1.0.0', new_version: '1.1.0' }))
  it('downgrade', () => expect(classify(compose({ image: 'x/y:1.1.0' }), compose({ image: 'x/y:1.0.0' }))).toMatchObject({ kind: 'downgrade' }))
  it('component: app version unchanged, another image moved (D15)', () => {
    const c = classify(compose({ image: 'x/y:1.0.0', version: '1.5.8', extra: { core: 'z/core:3.12.0' } }), compose({ image: 'x/y:1.0.0', version: '1.5.8', extra: { core: 'z/core:3.13.0' } }))
    expect(c.kind).toBe('component')
    expect(c.images).toEqual([expect.objectContaining({ service: 'core', tag_before: '3.12.0', tag_after: '3.13.0' })])
  })
  it('metadata', () => expect(classify(v1, v1.replace('Demo', 'Demo app'))).toMatchObject({ kind: 'metadata' }))
  it('removed', () => expect(classify(v1, null)).toMatchObject({ kind: 'removed' }))
  it('error: the new compose does not parse', () => expect(classify(v1, 'services: [::')).toMatchObject({ kind: 'error' }))
  it('error: a new app with no version', () => expect(classify(null, compose({ image: 'x/y@sha256:abc' }))).toMatchObject({ kind: 'error' }))
  it('a declared version bump counts even when no image moved', () => {
    expect(classify(compose({ image: 'x/y:1', version: '1.0.0' }), compose({ image: 'x/y:1', version: '1.0.1' }))).toMatchObject({ kind: 'bump' })
  })
})

describe('apps touched by a commit', () => {
  it('maps paths to apps and notes the compose', () => {
    const m = appsTouched(['Apps/A/docker-compose.yml', 'Apps/B/icon.png', 'README.md', 'Apps/x'], 'Apps')
    expect([...m.entries()]).toEqual([['A', { compose: true }], ['B', { compose: false }]])
  })
})
