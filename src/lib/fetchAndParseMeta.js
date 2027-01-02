const parseMeta = require('./parseMeta');
const { cofactsBotFetch } = require('./cofactsBotFetch');
const ScrapeResult = require('./ScrapeResult');
const { findBodyExtractor } = require('./bodyExtractors');
const pickCanonical = require('./pickCanonical');
const { isThreadsGone, applyThreadsMetadata } = require('./threadsMetadata');
const { isFacebookUrl, isFacebookLoginUrl } = require('./resolveFacebookUrl');

function createAbortError() {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * @param {string} url
 * @param {?ArrayBuffer} body
 * @returns {boolean} whether a Facebook response body is the login page
 */
function isFacebookLoginPage(url, body) {
  return (
    isFacebookUrl(url) &&
    Boolean(body) &&
    Buffer.from(body)
      .toString('latin1')
      .includes('<form id="login_form"')
  );
}

/**
 * @param {BodyExtractor} extractor
 * @param {string} url
 * @param {number} status
 * @param {ArrayBuffer} body
 * @returns {?object} the page's content, or null when the browser has to read it
 */
function readBody(extractor, url, status, body) {
  const html = Buffer.from(body).toString('utf-8');
  try {
    const content = extractor.extract({ url, status, html });
    return content && { ...content, html };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[fetchAndParseMeta] body', url, e);
    return null;
  }
}

/**
 * Runs parseMeta with the CofactsBot User-Agent fetch (unfurl defaults to
 * `facebookexternalhit`), retaining the response URL/status for Threads rules.
 * Confirmed Threads deletions return 410; other parsing and network failures
 * propagate to the caller for browser fallback. For a site with a body
 * extractor, the content is read from the same response; the result is
 * incomplete when it cannot be.
 *
 * @param {string} url
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<ScrapeResult>}
 */
async function fetchAndParseMeta(url, { signal } = {}) {
  if (signal && signal.aborted) throw createAbortError();
  const startTime = Date.now();
  const extractor = findBodyExtractor(url);
  let response;
  let body;
  let result;
  let metaError;
  // In the observed responses (Nov 2026), some Facebook pages CofactsBot
  // cannot read (deleted or region-blocked content, dead reels and videos)
  // carried no Open Graph tags, only a placeholder <title> such as "Facebook"
  // or "影片", while readable posts carried Open Graph tags. So skip the plain
  // <title> / description fallbacks for Facebook; a page with a real <title>
  // but no Open Graph tags would come back without a title. The login page is
  // different: it has Open Graph tags of its own and is dropped below.
  const structuredOnly = isFacebookUrl(url);
  try {
    result = await parseMeta(
      url,
      async target => {
        response = await cofactsBotFetch(target, {
          signal,
          headers: extractor ? extractor.headers : {},
        });
        const read = response.arrayBuffer;
        // Keep the body for the body extractor and to recognize the Facebook
        // login page below.
        response.arrayBuffer = async () => {
          body = await read();
          return body;
        };
        return response;
      },
      { structuredOnly }
    );
  } catch (e) {
    if (signal && signal.aborted) throw e;
    // unfurl rejects non-200 responses. Preserve a confirmed Threads deletion
    // even when parsing fails; other failures still reach browser fallback.
    if (response && isThreadsGone(response.url, response.status)) {
      return new ScrapeResult({ canonical: response.url, status: 410 });
    }
    if (!extractor || !body) throw e;
    // The body may still have the content, e.g. when only oEmbed failed.
    metaError = e;
    result = new ScrapeResult({ canonical: url });
  }
  if (!response) return result;
  // Facebook's login page renders its own Open Graph tags. It is reached by a
  // redirect to /login, or served in place (e.g. by some /share/ links). The
  // in-place page is recognized by its login form element, a fixed id rather
  // than localized text; readable posts did not render it in the observed
  // responses (Nov 2026).
  if (isFacebookLoginUrl(response.url) || isFacebookLoginPage(url, body)) {
    return new ScrapeResult({ canonical: url, status: response.status });
  }
  result.status = response.status;
  result.canonical = pickCanonical(result.canonical, response.url);
  if (extractor) {
    const content = readBody(extractor, url, response.status, body);
    if (content) {
      // eslint-disable-next-line no-console
      console.info(
        `[GET] ${url} - ${content.html.length} - ${Date.now() -
          startTime}ms (no browser)`
      );
      return Object.assign(result, content);
    }
    if (metaError) throw metaError;
    // The meta description of such a site is not its content. Leave the result
    // incomplete, so that the browser reads the page.
    result.summary = undefined;
    return result;
  }
  return applyThreadsMetadata(result, response.url, response.status);
}

module.exports = fetchAndParseMeta;
