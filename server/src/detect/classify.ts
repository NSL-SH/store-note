import { appVersion, compareVersions, ComposeError, imagesOf, parseCompose, type Compose } from './compose.js'

/** What one commit did to one app (architecture §5.2). */
export type ChangeKind = 'new' | 'bump' | 'downgrade' | 'component' | 'metadata' | 'removed' | 'error'

export interface ImageChange {
  service: string
  repository: string
  registry: string
  ref_before: string | null
  ref_after: string | null
  tag_before: string | null
  tag_after: string | null
}

export interface Classified {
  kind: ChangeKind
  old_version: string | null
  new_version: string | null
  images: ImageChange[]
  reason: string
}

function parse(text: string | null): { compose: Compose | null; error?: string } {
  if (text === null) return { compose: null }
  try {
    return { compose: parseCompose(text) }
  } catch (err) {
    return { compose: null, error: err instanceof ComposeError ? err.message : String(err) }
  }
}

/** Every service image before and after; only those whose reference moved. */
export function imageChanges(before: Compose | null, after: Compose | null): ImageChange[] {
  const b = new Map((before ? imagesOf(before) : []).map((s) => [s.service, s.image]))
  const a = new Map((after ? imagesOf(after) : []).map((s) => [s.service, s.image]))
  const out: ImageChange[] = []
  for (const service of new Set([...b.keys(), ...a.keys()])) {
    const x = b.get(service)
    const y = a.get(service)
    if (x?.ref === y?.ref) continue
    const img = y ?? x!
    out.push({
      service,
      repository: img.repository,
      registry: img.registry,
      ref_before: x?.ref ?? null,
      ref_after: y?.ref ?? null,
      tag_before: x?.tag ?? null,
      tag_after: y?.tag ?? null,
    })
  }
  return out
}

/** Every service image of a compose, as a "change" from nothing (a first release's components). */
export function allImages(c: Compose): ImageChange[] {
  return imagesOf(c).map(({ service, image }) => ({
    service,
    repository: image.repository,
    registry: image.registry,
    ref_before: null,
    ref_after: image.ref,
    tag_before: null,
    tag_after: image.tag,
  }))
}

export function classify(beforeText: string | null, afterText: string | null): Classified {
  const before = parse(beforeText)
  const after = parse(afterText)
  const none = { old_version: null, new_version: null, images: [] as ImageChange[] }
  if (afterText === null && beforeText === null) return { kind: 'metadata', ...none, reason: 'no compose before or after' }
  if (afterText === null) {
    const v = before.compose ? appVersion(before.compose).version : null
    return { kind: 'removed', ...none, old_version: v, reason: 'the app was removed from the store' }
  }
  if (after.error) return { kind: 'error', ...none, reason: after.error }
  const nv = appVersion(after.compose!)
  if (beforeText === null) {
    if (!nv.version) return { kind: 'error', ...none, images: allImages(after.compose!), reason: `new app, but no version to release: ${nv.why}` }
    return { kind: 'new', old_version: null, new_version: nv.version, images: allImages(after.compose!), reason: `new app, first release v${nv.version} (from ${nv.from})` }
  }
  // An unparsable *previous* compose: compare against nothing, but say so.
  const prev = before.compose
  const ov = prev ? appVersion(prev) : { version: null, from: 'none' as const, main: null }
  const images = imageChanges(prev, after.compose)
  if (!nv.version) return { kind: 'error', old_version: ov.version, new_version: null, images, reason: `no version to release: ${nv.why}` }
  if (!ov.version) {
    return {
      kind: 'bump',
      old_version: null,
      new_version: nv.version,
      images,
      reason: before.error ? `previous compose did not parse (${before.error}); treated as v${nv.version}` : `the previous compose had no version; now v${nv.version}`,
    }
  }
  if (ov.version !== nv.version) {
    const cmp = compareVersions(ov.version, nv.version)
    if (cmp !== null && cmp > 0) return { kind: 'downgrade', old_version: ov.version, new_version: nv.version, images, reason: `v${ov.version} → v${nv.version} is a downgrade (a revert): no release` }
    return { kind: 'bump', old_version: ov.version, new_version: nv.version, images, reason: `v${ov.version} → v${nv.version} (from ${nv.from})` }
  }
  if (images.length) {
    const list = images.map((i) => `${i.service} ${i.tag_before ?? '∅'} → ${i.tag_after ?? '∅'}`).join(', ')
    return { kind: 'component', old_version: ov.version, new_version: nv.version, images, reason: `app version unchanged at v${nv.version}; components moved (${list}): carried into the next release (D15)` }
  }
  return { kind: 'metadata', old_version: ov.version, new_version: nv.version, images, reason: `app version unchanged at v${nv.version}; no image moved` }
}
