import assert from 'node:assert/strict'
import test from 'node:test'

// Inert contract fixture. Nothing in this module is wired to the release workflow.
const packageName = '@neuradesk/cli'
const repository = 'lqjack/neura-cli'
const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?![\s\S])/

export function evaluateStableReleaseFixture(input) {
  const deny = reason => ({ matchesStableRelease: false, reason })
  const { eventName, ref, event, manifest, lock } = input ?? {}
  if (eventName !== 'release' || event?.action !== 'published') return deny('release-event')
  if (event.repository?.full_name !== repository) return deny('repository')
  const release = event.release
  if (release?.draft !== false || release.prerelease !== false) return deny('stable-release-flags')
  if (manifest?.name !== packageName || (manifest.private !== undefined && manifest.private !== false)) {
    return deny('public-package-identity')
  }
  if (manifest.publishConfig !== undefined && (
    manifest.publishConfig === null || typeof manifest.publishConfig !== 'object' ||
    Array.isArray(manifest.publishConfig) || Object.hasOwn(manifest.publishConfig, 'tag')
  )) return deny('unexpected-channel-override')
  const version = manifest.version
  if (typeof version !== 'string' || !stableVersion.test(version) ||
      !version.split('.').every(part => Number.isSafeInteger(Number(part)))) return deny('stable-package-version')
  const root = lock?.packages?.['']
  if (lock?.lockfileVersion !== 3 || lock.name !== packageName || lock.version !== version ||
      root?.name !== packageName || root.version !== version) return deny('locked-package-identity')
  const tag = 'v' + version
  if (release.tag_name !== tag) return deny('release-tag')
  if (ref !== 'refs/tags/' + tag) return deny('release-ref')
  return { matchesStableRelease: true, packageName, version, tag }
}

const version = '3.4.5'
const tag = 'v' + version
function fixture() {
  return {
    eventName: 'release',
    ref: 'refs/tags/' + tag,
    event: { action: 'published', repository: { full_name: repository }, release: { draft: false, prerelease: false, tag_name: tag } },
    manifest: { name: packageName, version, publishConfig: { access: 'public' } },
    lock: { name: packageName, version, lockfileVersion: 3, packages: { '': { name: packageName, version } } },
  }
}

test('only matches the approved stable tag and matching npm lock identity', () => {
  assert.deepEqual(evaluateStableReleaseFixture(fixture()), {
    matchesStableRelease: true, packageName, version, tag,
  })
})

for (const [label, reason, edit] of [
  ['not a release event', 'release-event', v => { v.eventName = 'pull_request' }],
  ['wrong action', 'release-event', v => { v.event.action = 'created' }],
  ['wrong repository', 'repository', v => { v.event.repository.full_name = 'fixture/other' }],
  ['missing release payload', 'stable-release-flags', v => { delete v.event.release }],
  ['GitHub prerelease with stable package', 'stable-release-flags', v => { v.event.release.prerelease = true }],
  ['draft release', 'stable-release-flags', v => { v.event.release.draft = true }],
  ['untyped prerelease flag', 'stable-release-flags', v => { v.event.release.prerelease = 'false' }],
  ['missing prerelease flag', 'stable-release-flags', v => { delete v.event.release.prerelease }],
  ['different stable tag', 'release-tag', v => { v.event.release.tag_name = 'v3.4.6'; v.ref = 'refs/tags/v3.4.6' }],
  ['RC tag with stable package', 'release-tag', v => { v.event.release.tag_name += '-rc.1'; v.ref += '-rc.1' }],
  ['SemVer prerelease manifest', 'stable-package-version', v => { v.manifest.version += '-rc.1'; v.event.release.tag_name += '-rc.1'; v.ref += '-rc.1' }],
  ['malformed stable manifest newline', 'stable-package-version', v => {
    v.manifest.version += '\n'
    v.lock.version = v.lock.packages[''].version = v.manifest.version
    v.event.release.tag_name = 'v' + v.manifest.version
    v.ref = 'refs/tags/' + v.event.release.tag_name
  }],
  ['wrong Git ref despite correct event tag', 'release-ref', v => { v.ref = 'refs/heads/main' }],
  ['tag comparison is byte-exact', 'release-tag', v => { v.event.release.tag_name = tag + ' ' }],
  ['missing Git ref', 'release-ref', v => { delete v.ref }],
  ['wrong package name', 'public-package-identity', v => { v.manifest.name = '@fixture/not-neura' }],
  ['private package', 'public-package-identity', v => { v.manifest.private = true }],
  ['unexpected explicit channel override', 'unexpected-channel-override', v => { v.manifest.publishConfig.tag = 'latest' }],
  ['top-level npm lock version mismatch', 'locked-package-identity', v => { v.lock.version = '3.4.6' }],
  ['root npm lock version mismatch', 'locked-package-identity', v => { v.lock.packages[''].version = '3.4.6' }],
  ['wrong root npm lock package', 'locked-package-identity', v => { v.lock.packages[''].name = '@fixture/not-neura' }],
  ['missing root npm lock entry', 'locked-package-identity', v => { delete v.lock.packages[''] }],
]) {
  test('does not match when ' + label, () => {
    const input = fixture()
    edit(input)
    assert.deepEqual(evaluateStableReleaseFixture(input), { matchesStableRelease: false, reason })
  })
}

test('missing input denies rather than inferring release state', () => {
  assert.deepEqual(evaluateStableReleaseFixture(null), { matchesStableRelease: false, reason: 'release-event' })
})
