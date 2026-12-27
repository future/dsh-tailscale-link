/**
 * `/api` fence cooperation for DSH 0.3.
 *
 * The browser-trust fence (`client-connection/src/api-request-trust.ts`) admits a
 * request only when its `Host` is loopback, the listener's bind IP literal, or an
 * authority listed in the live `connection.trustedHosts` array. DSH 0.3 seeds
 * that array from the `connection` row's `config.trustedHosts` when the row
 * activates and re-reads `this.trustedHosts` on every request, so pushing an
 * entry onto the live array takes effect immediately — no Connection reload and
 * no profile edit.
 *
 * The array is not part of the published `connection` service contract (0.3
 * exposes `fetch`, `authentication`, `rpc`, `admit`, `createPeer`,
 * `allowsRemoteAuthorities`). When a host stops exposing it this module reports
 * that instead of letting the plugin publish a URL the fence answers 403 to.
 */

/**
 * Read the live trusted-host list from the Connection service.
 *
 * `strict` makes a missing `connection` service throw (used when the caller has
 * already declared the dependency); otherwise a missing service or field yields
 * `undefined` so callers can degrade with a diagnostic.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 * @param {boolean} [strict] - Whether a missing service is an error.
 * @returns {string[]|undefined} The mutable array, when the host exposes it.
 */
export function trustedHostsOf(ctx, strict = false) {
  const connection = ctx.get('connection', strict)
  const trusted = connection?.trustedHosts
  return Array.isArray(trusted) ? trusted : undefined
}

/**
 * Canonical bare authority, or `undefined` when the entry is not one.
 *
 * Mirrors the host's own `assertTrustedAuthority`: an accepted entry must
 * survive WHATWG parsing unchanged, so paths, userinfo, whitespace, zero-padded
 * ports, percent-encoding and non-canonical IP spellings are refused here too —
 * a typo becomes a diagnostic instead of a silently broadened grant.
 * @param {unknown} entry - Candidate authority text.
 * @returns {string|undefined} Lower-case `host` or `host:port`.
 */
export function canonicalAuthority(entry) {
  if (typeof entry !== 'string' || entry === '') return undefined
  if (entry !== entry.trim() || /\s/.test(entry)) return undefined
  if (/[/@?#\\]/.test(entry)) return undefined
  let url
  try {
    url = new URL(`http://${entry}`)
  } catch {
    return undefined
  }
  if (url.username !== '' || url.password !== '') return undefined
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return undefined
  const canonical = url.port === '' ? url.hostname : `${url.hostname}:${url.port}`
  return canonical === entry.toLowerCase() ? canonical : undefined
}

/**
 * Whether one entry is present in the live list (case-insensitively).
 * @param {readonly string[]} list - Live trusted hosts.
 * @param {string} canonical - Canonical authority.
 * @returns {boolean} True when already listed.
 */
function listed(list, canonical) {
  return list.some((entry) => typeof entry === 'string' && entry.toLowerCase() === canonical)
}

/**
 * Describe which of `entries` the fence currently trusts.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 * @param {string[]} entries - Authorities this run needs.
 * @returns {{ok: boolean, trusted: string[], missing: string[], reason: string|null}} Trust state.
 */
export function describeTrust(ctx, entries) {
  const list = trustedHostsOf(ctx, false)
  if (list === undefined) {
    return { ok: false, trusted: [], missing: [...entries], reason: 'no-trusted-hosts-array' }
  }
  const trusted = []
  const missing = []
  for (const entry of entries) {
    const canonical = canonicalAuthority(entry)
    if (canonical !== undefined && listed(list, canonical)) trusted.push(canonical)
    else missing.push(entry)
  }
  return { ok: missing.length === 0, trusted, missing, reason: null }
}

/**
 * Add the authorities this instance needs, returning what was added so teardown
 * can remove exactly those entries again.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 * @param {string[]} entries - Authorities to trust (`host:port`, or port-less `host`).
 * @returns {{ok: boolean, added: string[], missing: string[], reason: string|null}} Outcome.
 */
export function ensureTrusted(ctx, entries) {
  const list = trustedHostsOf(ctx, false)
  if (list === undefined) {
    return { ok: false, added: [], missing: [...entries], reason: 'no-trusted-hosts-array' }
  }
  const added = []
  for (const entry of entries) {
    const canonical = canonicalAuthority(entry)
    if (canonical === undefined) {
      return { ok: false, added, missing: [...entries], reason: `invalid-authority:${entry}` }
    }
    if (listed(list, canonical)) continue
    try {
      // The field is typed readonly but is a plain array at runtime; a frozen
      // copy would throw here (module code is strict mode).
      list.push(canonical)
    } catch {
      return { ok: false, added, missing: [...entries], reason: 'trusted-hosts-frozen' }
    }
    if (!listed(list, canonical)) {
      return { ok: false, added, missing: [...entries], reason: 'trusted-hosts-not-mutable' }
    }
    added.push(canonical)
  }
  const missing = entries.filter((entry) => {
    const canonical = canonicalAuthority(entry)
    return canonical === undefined || !listed(list, canonical)
  })
  return { ok: missing.length === 0, added, missing, reason: null }
}

/**
 * Remove only the authorities a previous {@link ensureTrusted} added.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 * @param {string[]} entries - Canonical authorities to drop.
 * @returns {void}
 */
export function releaseTrusted(ctx, entries) {
  const list = trustedHostsOf(ctx, false)
  if (list === undefined) return
  for (const entry of entries) {
    let index = list.findIndex((existing) => typeof existing === 'string' && existing.toLowerCase() === entry)
    while (index !== -1) {
      try {
        list.splice(index, 1)
      } catch {
        return
      }
      index = list.findIndex((existing) => typeof existing === 'string' && existing.toLowerCase() === entry)
    }
  }
}

/**
 * Config snippet a user can paste into the `connection` row when a host no
 * longer exposes a mutable array.
 * @param {string} entry - Authority that must be trusted.
 * @returns {string} YAML fragment.
 */
export function trustedHostsSnippet(entry) {
  return [
    ' # profile cordis.patch.yml — patch replaces the whole config, restate it',
    '- id: connection',
    '  config:',
    `    trustedHosts: ['${entry}']`,
  ].join('\n')
}
