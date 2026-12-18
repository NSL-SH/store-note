import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseImageRef } from './detect/compose.js'
import { githubRepoOf, imageLabels } from './gather/registry.js'
import { heuristic, imageKey, resolveSource, sameProject, SourcesFile } from './gather/sources.js'
import { imageTagVersion, inRange, tagVersion, upstreamInRange } from './gather/upstream.js'
import type { GitHubClient, GhRepoRelease } from './github/client.js'
import { testApp } from './testing.js'

/** A fake registry: 401 + challenge without a token, an index → manifest → config with labels. */
function registry(labels: Record<string, string> | null, status = 200): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const auth = (init?.headers as Record<string, string> | undefined)?.authorization
    if (url.startsWith('https://auth.example/token')) return Response.json({ token: 't0k', expires_in: 300 })
    if (!auth) return new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://auth.example/token",service="reg",scope="repository:x:pull"' } })
    if (status !== 200) return new Response('', { status })
    if (url.endsWith('/manifests/1.0')) return Response.json({ manifests: [{ digest: 'sha256:arm', platform: { os: 'linux', architecture: 'arm64' } }, { digest: 'sha256:amd', platform: { os: 'linux', architecture: 'amd64' } }] })
    if (url.endsWith('/manifests/sha256:amd')) return Response.json({ config: { digest: 'sha256:cfg' } })
    if (url.endsWith('/blobs/sha256:cfg')) return Response.json({ config: { Labels: labels } })
    return new Response('', { status: 404 })
  }) as typeof fetch
}

describe('registry labels', () => {
  it('follows the token challenge and an index to the amd64 config', async () => {
    expect(await imageLabels('ghcr.io', 'a/b', '1.0', registry({ 'org.opencontainers.image.source': 'https://github.com/a/b' }))).toEqual({ 'org.opencontainers.image.source': 'https://github.com/a/b' })
  })
  it('a 5xx is infrastructure, a 404 is "unknown"', async () => {
    await expect(imageLabels('ghcr.io', 'a/b', '1.0', registry({}, 503))).rejects.toMatchObject({ infra: true })
    expect(await imageLabels('ghcr.io', 'a/b', '9.9', registry({}))).toBeNull()
  })
  it('reads GitHub repositories out of source URLs', () => {
    expect(githubRepoOf('https://github.com/immich-app/immich')).toBe('immich-app/immich')
    expect(githubRepoOf('https://github.com/linuxserver/docker-gimp.git')).toBe('linuxserver/docker-gimp')
    expect(githubRepoOf('git@github.com:a/b.git')).toBe('a/b')
    expect(githubRepoOf('https://gitea-metastar.nsl.sh/metastar/meta-core')).toBeNull()
  })
})

describe('source resolution order (§5.3)', () => {
  const ghcr = parseImageRef('ghcr.io/immich-app/immich-server:1.0')
  it('keys images the way sources.yaml names them', () => {
    expect(imageKey(parseImageRef('nextcloud:33'))).toBe('nextcloud')
    expect(imageKey(parseImageRef('portainer/portainer-ce:2'))).toBe('portainer/portainer-ce')
    expect(imageKey(ghcr)).toBe('ghcr.io/immich-app/immich-server')
  })
  it('heuristics: ghcr namespace/repo, linuxserver docker-*, hub namespace/repo, never library', () => {
    expect(heuristic(ghcr)).toBe('immich-app/immich-server')
    expect(heuristic(parseImageRef('lscr.io/linuxserver/gimp:1'))).toBe('linuxserver/docker-gimp')
    expect(heuristic(parseImageRef('jellyfin/jellyfin:1'))).toBe('jellyfin/jellyfin')
    expect(heuristic(parseImageRef('nextcloud:1'))).toBeNull()
  })
  it('sources.yaml wins, the label comes next, then the heuristic, then none', async () => {
    const app = testApp({ repoExists: async (r: string) => r === 'immich-app/immich-server' })
    const label = registry({ 'org.opencontainers.image.source': 'https://github.com/immich-app/immich' })
    expect(await resolveSource(app, ghcr, { fetchImpl: label })).toMatchObject({ repo: 'immich-app/immich', via: 'oci-label' })
    expect(await resolveSource(app, ghcr, { fresh: true, fetchImpl: registry({}) })).toMatchObject({ repo: 'immich-app/immich-server', via: 'heuristic' })
    writeFileSync(join(app.dir, 'sources.yaml'), 'ghcr.io/immich-app/immich-server:\n  repo: immich-app/immich\n  note: monorepo\n')
    expect(await resolveSource(app, ghcr, { fetchImpl: registry({}) })).toMatchObject({ repo: 'immich-app/immich', via: 'sources.yaml', detail: 'monorepo' })
    expect(await resolveSource(app, parseImageRef('nextcloud:1'), { fetchImpl: registry({}) })).toMatchObject({ repo: null, via: 'none' })
  })
  it('a registry outage is infrastructure, not "no source"', async () => {
    const app = testApp({ repoExists: async () => false })
    await expect(resolveSource(app, ghcr, { fetchImpl: registry({}, 502) })).rejects.toMatchObject({ infra: true })
  })
  it('sources.yaml refuses what it cannot use', () => {
    const f = SourcesFile.in(testApp().dir)
    expect(() => f.save('a: [')).toThrow(/does not parse/)
    expect(() => f.save('a:\n  repo: not a repo\n')).toThrow(/owner\/name/)
    expect(() => f.save('a:\n  repo: o/n\n  tag_pattern: "v1"\n')).toThrow(/capture group/)
    f.save('a:\n  repo: o/n\n  tag_pattern: "^GIMP_(\\\\d+)_(\\\\d+)$"\n')
    expect(f.entries().a).toMatchObject({ repo: 'o/n' })
  })
})

describe('upstream range', () => {
  it('extracts versions from tags, with or without a pattern', () => {
    expect(tagVersion('v1.2.3')).toBe('1.2.3')
    expect(tagVersion('server-v2.0')).toBe('2.0')
    expect(tagVersion('GIMP_2_10_38', '^GIMP_(\\d+)_(\\d+)_(\\d+)$')).toBe('2.10.38')
  })
  it('compares image tags on their core: a variant is not a pre-release', () => {
    expect(inRange(tagVersion('2.8.0')!, imageTagVersion('2.8.0-worker-mails'), imageTagVersion('2.8.1-worker-mails')!)).toBe(false)
    expect(inRange(tagVersion('2.8.1')!, imageTagVersion('2.8.0-worker-mails'), imageTagVersion('2.8.1-worker-mails')!)).toBe(true)
    expect(imageTagVersion('2.0.0-rc.1')).toBe('2.0.0-rc.1')
    expect(imageTagVersion('17.12-alpine')).toBe('17.12')
  })
  it('flags a label that names another project (a base image)', () => {
    expect(sameProject('appwrite/new', 'oven-sh/bun')).toBe(false)
    expect(sameProject('immich-app/immich-server', 'immich-app/immich')).toBe(true)
    expect(sameProject('linuxserver/vlc', 'linuxserver/docker-vlc')).toBe(true)
  })
  it('(old, new]', () => {
    expect(inRange('1.2.0', '1.1.0', '1.3.0')).toBe(true)
    expect(inRange('1.1.0', '1.1.0', '1.3.0')).toBe(false)
    expect(inRange('1.3.0', '1.1.0', '1.3.0')).toBe(true)
    expect(inRange('1.4.0', '1.1.0', '1.3.0')).toBe(false)
    expect(inRange('1.3.0', null, '1.3.0')).toBe(true)
    expect(inRange('1.2.0', null, '1.3.0')).toBe(false)
  })
  const rel = (tag: string, body = `notes of ${tag}`, prerelease = false): GhRepoRelease => ({ tag_name: tag, name: tag, body, html_url: `https://github.com/o/r/releases/tag/${tag}`, published_at: null, prerelease, draft: false })
  it('picks the releases in range, newest first, leaves pre-releases out, cuts to the budget', async () => {
    const gh = { releases: async () => [rel('v1.4.0'), rel('v1.3.0', 'x'.repeat(5000)), rel('v1.3.0-rc1', 'rc', true), rel('v1.2.0'), rel('v1.1.0')], tags: async () => [] } as unknown as GitHubClient
    const u = await upstreamInRange(gh, 'o/r', 'v1.1.0', 'v1.3.0', 3000)
    expect(u.releases.map((r) => r.tag)).toEqual(['v1.3.0', 'v1.2.0'])
    expect(u.releases[0]).toMatchObject({ truncated: true })
  })
  it('matches linuxserver tags literally and falls back to tags and a compare link', async () => {
    const gh = { releases: async () => [], tags: async () => ['3.0.24-ls56', '3.0.23-ls55', '3.0.21-ls50'] } as unknown as GitHubClient
    const u = await upstreamInRange(gh, 'linuxserver/docker-vlc', '3.0.21-ls50', '3.0.24-ls56', 3000)
    expect(u.tags).toEqual(['3.0.24-ls56', '3.0.23-ls55'])
    expect(u.compare_url).toBe('https://github.com/linuxserver/docker-vlc/compare/3.0.21-ls50...3.0.24-ls56')
  })
})
