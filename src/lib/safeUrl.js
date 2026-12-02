/**
 * Keeps url-resolver from fetching internal destinations (SSRF).
 *
 * URLs come from users, so every request url-resolver makes must only reach public
 * unicast addresses. There are two kinds of requests:
 *
 * - node-fetch (unshorten, cofactsBotFetch, facebookEmbed, and unfurl.js's own oEmbed
 *   fetch): use the agents from request-filtering-agent. They check the resolved
 *   address when connecting and connect to that same address, so DNS rebinding cannot
 *   swap it, and they apply to every redirect hop. `installGlobalAgents()` also makes
 *   them the default agents, which covers requests we cannot pass an agent to.
 * - Puppeteer (local backend): Chrome resolves hostnames itself, so each request is
 *   checked with `assertPublicDestination()` in request interception. This cannot
 *   pin the address Chrome connects to.
 *
 * Ref: https://github.com/cofacts/url-resolver/issues/76
 */
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const ipaddr = require('ipaddr.js');
const {
  RequestFilteringHttpAgent,
  RequestFilteringHttpsAgent,
} = require('request-filtering-agent');
const ResolveError = require('./ResolveError');
// eslint-disable-next-line node/no-unpublished-require
const { ResolveError: ResolveErrorEnum } = require('./resolve_error_pb');

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Hostnames rejected before any lookup. The address checks are what actually protect
 * us; this only rejects well-known internal names early.
 */
const BLOCKED_HOSTNAME_PATTERNS = [
  /^localhost$/,
  /\.localhost$/,
  /^metadata$/,
  /\.internal$/,
  /\.local$/,
];

const URL_NOT_ALLOWED = 'ERR_URL_NOT_ALLOWED';

class UrlNotAllowedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UrlNotAllowedError';
    this.code = URL_NOT_ALLOWED;
  }
}

/**
 * @param {Error} e - an error thrown by node-fetch or by this module
 * @returns {boolean} whether the request was refused because of its destination
 */
function isUrlNotAllowedError(e) {
  return Boolean(e) && e.code === URL_NOT_ALLOWED;
}

/**
 * @param {Error} e
 * @returns {ResolveError}
 */
function toBlockedResolveError(e) {
  return new ResolveError(ResolveErrorEnum.BLOCKED_URL, e);
}

// The same rules as request-filtering-agent, which classifies addresses with ipaddr.js:
// - "unicast" is the only public range.
// - ipaddr.js calls any IPv6 address outside its special ranges "unicast", but only
//   2000::/3 is allocated as global unicast.
// - ipaddr.js reads "::a.b.c.d" as IPv4-mapped (::ffff:a.b.c.d), while the OS reads it
//   as IPv4-compatible (::/96), so rewrite it to a notation both read the same way.
const IPV6_GLOBAL_UNICAST = ipaddr.parseCIDR('2000::/3');
const IPV4_COMPATIBLE_DOTTED = /^::(?=\d+\.\d+\.\d+\.\d+$)/;

/**
 * @param {string} address - an IP address
 * @returns {boolean} true only if `address` is a public unicast address
 */
function isPublicAddress(address) {
  if (!net.isIP(address)) return false;
  const parsed = ipaddr.process(
    address.replace(IPV4_COMPATIBLE_DOTTED, '0:0:0:0:0:0:')
  );
  if (parsed.range() !== 'unicast') return false;
  return parsed.kind() === 'ipv4' || parsed.match(IPV6_GLOBAL_UNICAST);
}

function bareHostname(url) {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

/**
 * Checks what can be checked on the URL alone: syntax, protocol, hostname and
 * literal IP addresses.
 *
 * @param {string} url
 * @returns {URL}
 * @throws {ResolveError} BLOCKED_URL, or INVALID_URL if `url` cannot be parsed
 */
function assertPublicUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    throw new ResolveError(ResolveErrorEnum.INVALID_URL, e);
  }

  const hostname = bareHostname(parsed);
  let reason;
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    reason = `protocol ${parsed.protocol} is not allowed`;
  } else if (BLOCKED_HOSTNAME_PATTERNS.some(re => re.test(hostname))) {
    reason = `${hostname} is an internal host`;
  } else if (net.isIP(hostname) && !isPublicAddress(hostname)) {
    reason = `${hostname} is not a public address`;
  }
  if (reason) throw toBlockedResolveError(new UrlNotAllowedError(reason));
  return parsed;
}

/**
 * Checks the URL, and the addresses its hostname resolves to now.
 *
 * @param {string} url
 * @param {object} [options]
 * @param {Map<string, Promise>} [options.cache] - lookups to reuse, e.g. within a page
 * @param {Function} [options.lookup] - defaults to dns.promises.lookup
 * @throws {ResolveError} BLOCKED_URL, INVALID_URL, or NAME_NOT_RESOLVED
 */
async function assertPublicDestination(
  url,
  { cache, lookup = (...args) => dns.promises.lookup(...args) } = {}
) {
  const hostname = bareHostname(assertPublicUrl(url));
  if (net.isIP(hostname)) return;

  let addressesPromise = cache && cache.get(hostname);
  if (!addressesPromise) {
    addressesPromise = lookup(hostname, { all: true });
    if (cache) cache.set(hostname, addressesPromise);
  }

  let addresses;
  try {
    addresses = await addressesPromise;
  } catch (e) {
    throw new ResolveError(ResolveErrorEnum.NAME_NOT_RESOLVED, e);
  }
  const blocked = addresses.find(({ address }) => !isPublicAddress(address));
  if (blocked) {
    throw toBlockedResolveError(
      new UrlNotAllowedError(
        `${hostname} resolves to non-public address ${blocked.address}`
      )
    );
  }
}

/**
 * request-filtering-agent filter. Its built-in check is turned off below so that every
 * address reaches this filter, which throws an error that isUrlNotAllowedError() can
 * recognize. `range` is the one its built-in check uses.
 */
function allowOnlyPublicAddress(address, { host, range }) {
  if (range === 'unicast') return true;
  throw new UrlNotAllowedError(
    `${host || address} resolves to non-public address ${address}`
  );
}

const DEFAULT_AGENT_OPTIONS = {
  allowPrivateIPAddress: true,
  allowMetaIPAddress: true,
  filter: allowOnlyPublicAddress,
};

/**
 * @param {object} [agentOptions] - overrides request-filtering-agent options; for testing.
 * @returns {{httpAgent: http.Agent, httpsAgent: https.Agent, agent: (parsedURL: URL) => http.Agent}}
 *   `agent` is for node-fetch's `agent` option, picking the agent for each URL / redirect hop.
 */
function createSafeAgents(agentOptions = {}) {
  const options = { ...DEFAULT_AGENT_OPTIONS, ...agentOptions };
  const httpAgent = new RequestFilteringHttpAgent(options);
  const httpsAgent = new RequestFilteringHttpsAgent(options);
  return {
    httpAgent,
    httpsAgent,
    agent: parsedURL =>
      parsedURL.protocol === 'https:' ? httpsAgent : httpAgent,
  };
}

const defaultAgents = createSafeAgents();

/**
 * Makes the safe agents Node's default http / https agents, so that requests made
 * without an agent (e.g. unfurl.js's oEmbed fetch) are checked too.
 * Only for the server process; Puppeteer's connection to Chrome passes its own
 * `createConnection`, so it does not use the default agent.
 */
function installGlobalAgents() {
  http.globalAgent = defaultAgents.httpAgent;
  https.globalAgent = defaultAgents.httpsAgent;
}

module.exports = {
  safeAgent: defaultAgents.agent,
  createSafeAgents,
  installGlobalAgents,
  isPublicAddress,
  assertPublicUrl,
  assertPublicDestination,
  isUrlNotAllowedError,
  toBlockedResolveError,
  UrlNotAllowedError,
};
