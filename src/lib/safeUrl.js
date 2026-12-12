/**
 * Keeps url-resolver's own requests from reaching internal destinations (SSRF).
 *
 * URLs come from users, so node-fetch requests (unshorten, cofactsBotFetch,
 * facebookEmbed, and unfurl.js's own oEmbed fetch) use agents from
 * request-filtering-agent. They check the resolved address when connecting and connect
 * to that same address, so DNS rebinding cannot swap it, and they apply to every
 * redirect hop. `installGlobalAgents()` also makes them the default agents, which
 * covers requests we cannot pass an agent to. Our own requests still pass `safeAgent`
 * explicitly, so they are checked even where the default agents are not installed.
 *
 * Puppeteer is not covered: with BROWSER_BACKEND=local, Chrome makes its own requests
 * from this machine. Use BROWSER_BACKEND=cloudflare in production; see README.
 *
 * Ref: https://github.com/cofacts/url-resolver/issues/76
 */
const http = require('http');
const https = require('https');
const {
  RequestFilteringHttpAgent,
  RequestFilteringHttpsAgent,
} = require('request-filtering-agent');
const ResolveError = require('./ResolveError');
// eslint-disable-next-line node/no-unpublished-require
const { ResolveError: ResolveErrorEnum } = require('./resolve_error_pb');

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
 * Callers get NOT_REACHABLE, the same as for a host that cannot be reached, so that
 * they cannot tell a blocked internal address from a public host that is down. The log
 * still shows the reason, and isUrlNotAllowedError() still recognizes the returned error.
 *
 * Limit: a name that does not resolve still ends in NAME_NOT_RESOLVED, so callers can
 * tell whether a name exists in our DNS (e.g. a docker compose service name). Those
 * names are already public in cofacts/rumors-deploy, and mapping ENOTFOUND to
 * NOT_REACHABLE would give every mistyped domain the wrong error.
 *
 * @param {Error} e
 * @returns {ResolveError}
 */
function toBlockedResolveError(e) {
  const error = new ResolveError(ResolveErrorEnum.NOT_REACHABLE, e);
  error.code = URL_NOT_ALLOWED;
  return error;
}

/**
 * Only http(s) URLs are fetched; the agents check where they point.
 *
 * @param {string} url
 * @throws {ResolveError} NOT_REACHABLE for other protocols, e.g. file:
 */
function assertHttpUrl(url) {
  const { protocol } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw toBlockedResolveError(
      new UrlNotAllowedError(`protocol ${protocol} is not allowed`)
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
  // Same as Node's default agents, which installGlobalAgents() replaces
  keepAlive: true,
  scheduling: 'lifo',
  timeout: 5000,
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
  assertHttpUrl,
  isUrlNotAllowedError,
  toBlockedResolveError,
  UrlNotAllowedError,
};
