const fetch = require('node-fetch');
const { AbortController } = global;
const ResolveError = require('./ResolveError');
const {
  safeAgent,
  isUrlNotAllowedError,
  toBlockedResolveError,
} = require('./safeUrl');
// eslint-disable-next-line node/no-unpublished-require
const { ResolveError: ResolveErrorEnum } = require('./resolve_error_pb');

const TIMEOUT = 2000; // ms
const MAX_HOPS = 5;
const { USER_AGENT } = require('./cofactsBotFetch');
const {
  isFacebookLoginUrl,
  outboundLinkTarget,
} = require('./resolveFacebookUrl');

const FETCH_OPTS = {
  redirect: 'manual',
  timeout: TIMEOUT,
  agent: safeAgent,
  headers: { 'User-Agent': USER_AGENT },
};

function mapFetchError(e) {
  const errorStr = e.toString();
  switch (true) {
    case errorStr.startsWith('FetchError: network timeout at:'):
    case errorStr.endsWith('reason: socket hang up'):
    case errorStr.includes('reason: connect ECONNREFUSED'):
      return new ResolveError(ResolveErrorEnum.NOT_REACHABLE, e);

    case errorStr.includes(
      "reason: Hostname/IP doesn't match certificate's altnames"
    ):
      return new ResolveError(ResolveErrorEnum.HTTPS_ERROR, e);

    default:
      return null;
  }
}

/**
 * @param {string} url
 * @returns {?string} `url` with the https scheme, or null when not http
 */
function httpsUpgrade(url) {
  return /^http:\/\//i.test(url) ? url.replace(/^http:/i, 'https:') : null;
}

/**
 * Follow up to MAX_HOPS redirects starting at `url`. HEAD is preferred; falls
 * back to GET when the server rejects HEAD with 405 or 501.
 *
 * @param {string} url
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ url: string, status: number }>} final URL and the last
 *   response status. `status` is 0 when no response was obtained.
 */
async function unshorten(url, { signal } = {}) {
  let current = url;
  let lastStatus = 0;
  const seen = new Set([current]);

  for (let hop = 0; hop < MAX_HOPS; hop++) {
    if (signal && signal.aborted) return { url: current, status: lastStatus };

    // Any hop (the input, a shortener target, a login `next`) may be a
    // Facebook outbound wrapper; continue from its target without fetching it.
    const outbound = outboundLinkTarget(current);
    if (outbound) {
      if (seen.has(outbound)) return { url: outbound, status: lastStatus };
      seen.add(outbound);
      current = outbound;
      continue;
    }

    let res;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) return { url: current, status: lastStatus };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const options = { ...FETCH_OPTS, signal: controller.signal };
    try {
      res = await fetch(current, { method: 'HEAD', ...options });
      if (res.status === 405 || res.status === 501) {
        if (res.body) res.body.destroy();
        res = await fetch(current, { method: 'GET', ...options });
      }
      // Only headers are needed. Cancel GET fallback bodies instead of
      // downloading potentially large files in the background.
      if (res.body) res.body.destroy();
    } catch (e) {
      if (signal && signal.aborted) return { url: current, status: lastStatus };
      // A hop to a non-public address must not be handed on to other fetchers.
      if (isUrlNotAllowedError(e)) throw toBlockedResolveError(e);
      const mapped = mapFetchError(e);
      // Some sites no longer listen on port 80; browsers upgrade such links to
      // https, so retry the same hop over https once.
      const httpsUrl = httpsUpgrade(current);
      const unreachable =
        mapped && mapped.returnedError === ResolveErrorEnum.NOT_REACHABLE;
      if (unreachable && httpsUrl && !seen.has(httpsUrl)) {
        seen.add(httpsUrl);
        current = httpsUrl;
        continue;
      }
      // Once a redirect target is known, let metadata/browser fetching try it.
      if (mapped && lastStatus === 0) throw mapped;
      // eslint-disable-next-line no-console
      console.error('[unshorten]', current, e);
      return { url: current, status: lastStatus };
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      // node-fetch v2 exposes a piped body; destroying that stream alone
      // does not reliably close the underlying HTTP request.
      controller.abort();
    }

    lastStatus = res.status;
    const location = res.headers.get('location');
    if (!location) return { url: current, status: lastStatus };

    let next;
    try {
      next = new URL(location, current).toString();
    } catch (e) {
      return { url: current, status: lastStatus };
    }

    // Following a Facebook login wall only led to further login walls in the
    // observed chains (fb.watch nests `next` on every hop), so stop here;
    // resolveFacebookUrl reads its `next`.
    if (isFacebookLoginUrl(next) && !outboundLinkTarget(next)) {
      return { url: next, status: lastStatus };
    }

    if (seen.has(next)) return { url: next, status: lastStatus };
    seen.add(next);
    current = next;
  }

  return { url: current, status: lastStatus };
}

module.exports = unshorten;
module.exports.MAX_HOPS = MAX_HOPS;
