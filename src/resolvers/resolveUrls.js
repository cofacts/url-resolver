const pLimit = require('p-limit');
const { AbortController } = global;
const scrape = require('../lib/scrape');
const unshorten = require('../lib/unshorten');
const {
  isFacebookUrl,
  resolveFacebookUrl,
} = require('../lib/resolveFacebookUrl');
const { readFacebookEmbed } = require('../lib/facebookEmbed');
const {
  isYouTubeUrl,
  getVideoId,
  isPlaceholderTitle,
  readYouTubeTitle,
  toVideoPageUrl,
} = require('../lib/youtube');
const normalize = require('../lib/normalize');
const { assertHttpUrl, isUrlNotAllowedError } = require('../lib/safeUrl');
const fetchAndParseMeta = require('../lib/fetchAndParseMeta');
const { isThreadsUrl } = require('../lib/threadsMetadata');
const ResolveError = require('../lib/ResolveError');
const ScrapeResult = require('../lib/ScrapeResult');
const {
  ResolveError: ResolveErrorEnum,
  // eslint-disable-next-line node/no-unpublished-require
} = require('../lib/resolve_error_pb');

const SCRAPE_MAX_CONCURRENCY =
  parseInt(process.env.SCRAPE_MAX_CONCURRENCY, 10) || 3;

// Server-wide cap on concurrent scrape operations to bound puppeteer memory.
const limit = pLimit(SCRAPE_MAX_CONCURRENCY);

// One structured line per resolved URL. The URL DB only keeps the final
// fields (and an unreliable status), so this is the only place to audit the
// parse outcome per host and spot which sites extract poorly and may need a
// dedicated extractor. Title is truncated; summary is logged as a length so
// article bodies do not flood the logs.
function logResolution(url, result, error) {
  const r = result || {};
  let host = '';
  try {
    host = new URL(r.canonical || url).hostname;
  } catch (e) {
    host = '';
  }
  // eslint-disable-next-line no-console
  console.info(
    '[resolve]',
    JSON.stringify({
      url,
      canonical: r.canonical,
      host,
      title: (r.title || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80),
      summaryLen: (r.summary || '').length,
      image: Boolean(r.topImageUrl),
      status: r.status,
      error,
    })
  );
}

/**
 * Resolve the URL to fetch before choosing a metadata extractor.
 * Facebook needs share/login/photo URL recovery; other URLs follow redirects.
 *
 * @param {string} url normalized URL
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<string>} target URL for metadata extraction
 */
async function resolveTargetUrl(url, { signal } = {}) {
  let targetUrl;
  try {
    ({ url: targetUrl } = await unshorten(url, { signal }));
  } catch (e) {
    if (signal && signal.aborted) throw e;
    // Preserve the existing retry policy for explicitly supplied Facebook URLs.
    // For other inputs, a failed redirect lookup cannot establish a FB target.
    // A blocked redirect (e.g. from an l.facebook.com link) is never retried.
    if (isUrlNotAllowedError(e) || !isFacebookUrl(url)) throw e;
    targetUrl = url;
  }
  if (signal && signal.aborted) return targetUrl;
  if (isFacebookUrl(targetUrl)) {
    return resolveFacebookUrl(targetUrl, url, { signal });
  }
  // After unshorten, so short links to YouTube Music are covered too.
  return toVideoPageUrl(targetUrl);
}

function resolveUrls(call) {
  const { urls } = call.request;
  const abortController = new AbortController();
  const { signal } = abortController;
  const onCancelled = () => abortController.abort();
  const isCancelled = () => signal.aborted || Boolean(call.cancelled);
  if (call.cancelled) {
    abortController.abort();
  } else if (typeof call.on === 'function') {
    call.on('cancelled', onCancelled);
  }

  const cleanup = () => {
    if (typeof call.removeListener === 'function') {
      call.removeListener('cancelled', onCancelled);
    }
  };

  return Promise.all(
    urls.map(async url => {
      if (isCancelled()) return;
      let fetchResult;
      try {
        // Resolve the target URL before selecting a metadata extractor.
        const normalized = normalize(url);
        assertHttpUrl(normalized);
        fetchResult = new ScrapeResult({ canonical: normalized });

        const targetUrl = await resolveTargetUrl(normalized, { signal });
        if (isCancelled()) return;
        // Redirects may lead to other protocols, e.g. file:
        assertHttpUrl(targetUrl);
        fetchResult = new ScrapeResult({ canonical: targetUrl });

        try {
          fetchResult = await fetchAndParseMeta(targetUrl, { signal });
        } catch (e) {
          if (isCancelled()) return;
          // A redirect to a non-public address must not be retried in the browser.
          if (isUrlNotAllowedError(e)) throw e;
          // Metadata failures leave the target URL available for browser fallback.
          // eslint-disable-next-line no-console
          console.error('[fetchAndParseMeta]', targetUrl, e);
        }
        if (isCancelled()) return;

        const isGone =
          isThreadsUrl(fetchResult.canonical) && fetchResult.status === 410;
        // Facebook serves a login wall for both live and deleted posts, and
        // the browser hits the same wall; ask the embed instead.
        if (fetchResult.isIncomplete && isFacebookUrl(targetUrl)) {
          const embed = await readFacebookEmbed(targetUrl, { signal });
          if (isCancelled()) return;
          const hasMetadata = ['title', 'summary', 'topImageUrl'].some(
            field => fetchResult[field] !== undefined
          );
          if (embed.unavailable && !hasMetadata) {
            // The page gave no metadata and the embed has nothing to show.
            // Reported as 410, the contract used for a gone Threads post, so
            // callers skip it. Unlike Threads this covers deleted posts,
            // non-public posts and pages the embed does not support (it shows
            // one notice for all): 410 means "not readable by the resolver",
            // not a confirmed deletion. Reusing the status keeps the gRPC
            // contract unchanged.
            fetchResult = new ScrapeResult({
              canonical: fetchResult.canonical,
              status: 410,
            });
          } else if (embed.post) {
            // Only fill fields the page did not provide: Open Graph text is
            // better than the embed's author name.
            ['canonical', 'title', 'summary', 'topImageUrl'].forEach(field => {
              if (fetchResult[field] === undefined) {
                fetchResult[field] = embed.post[field];
              }
            });
          }
        }

        // YouTube can withhold the title and description from CofactsBot,
        // and its page description is always the site blurb, so every
        // YouTube video takes its title from oEmbed and goes through the
        // browser for the description, including Shorts, whose og:title and
        // image make the metadata look complete.
        const videoId = isYouTubeUrl(targetUrl) ? getVideoId(targetUrl) : null;
        // Runs alongside the scrape; it resolves to null on any failure.
        const youtubeTitlePromise = videoId
          ? readYouTubeTitle(videoId, { signal })
          : Promise.resolve(null);

        // In the full-pipeline check behind this rule (Nov 2026, see PR #80),
        // Puppeteer reached only Facebook's login wall or an error page for
        // every Facebook URL that metadata and the embed could not read, and
        // reported that text as the post, so Facebook is never scraped.
        const isFacebook = isFacebookUrl(targetUrl);
        const pageTitle = fetchResult.title;
        let scraped;
        if (videoId) {
          // A failed scrape leaves the title to oEmbed or the page metadata.
          try {
            scraped = await limit(() => {
              if (isCancelled()) return null;
              return scrape(targetUrl, { signal });
            });
          } catch (e) {
            if (isCancelled()) return;
            // eslint-disable-next-line no-console
            console.error('[scrape] YouTube', targetUrl, e);
            // The metadata fetch may have got a 200. Report the status of the
            // error page (e.g. 429), so that callers can tell this from a
            // video without a description.
            if (e.status) fetchResult.status = e.status;
          }
          if (isCancelled()) return;
          if (scraped) fetchResult.merge(scraped);
          // Only the scraped description is matched to the video ID; the page
          // metadata can carry the site blurb even when every field is set,
          // and merge() keeps the longer summary.
          fetchResult.summary = scraped ? scraped.summary : '';
        } else if (fetchResult.isIncomplete && !isGone && !isFacebook) {
          const scrapedResult = await limit(() => {
            if (isCancelled()) return null;
            return scrape(targetUrl, { signal });
          });
          if (isCancelled() || !scrapedResult) return;
          fetchResult.merge(scrapedResult);
        }

        if (videoId) {
          const oembedTitle = await youtubeTitlePromise;
          if (isCancelled()) return;
          // merge() keeps the longer title, which can be the " - YouTube"
          // placeholder over a short real one. Prefer oEmbed (the original
          // title), then a real title from the browser or the page.
          const title =
            oembedTitle ||
            [scraped && scraped.title, pageTitle].find(
              t => t && !isPlaceholderTitle(t)
            );
          // No source names the video: it is removed, private, or YouTube
          // served a degraded page.
          if (!title) {
            throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR);
          }
          fetchResult.title = title;
          // A degraded page can carry a generic og:image, which merge() keeps.
          fetchResult.topImageUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        }

        if (isCancelled()) return;
        logResolution(url, fetchResult);
        call.write({
          ...fetchResult,
          top_image_url: fetchResult.topImageUrl,
          url, // Provide the most original url
          successfully_resolved: true,
        });
      } catch (e) {
        if (isCancelled()) return;
        // eslint-disable-next-line no-console
        console.error('[resolvedUrls]', url, e);
        let errMsg;
        if (e instanceof ResolveError) {
          errMsg = e.returnedError;
        }
        logResolution(url, fetchResult, errMsg);
        call.write({
          ...fetchResult, // Still try return available fetch result
          url,
          error: errMsg,
        });
      }
    })
  ).then(
    () => {
      cleanup();
      if (!isCancelled()) call.end();
    },
    err => {
      cleanup();
      throw err;
    }
  );
}

module.exports = { resolveUrls };
module.exports.SCRAPE_MAX_CONCURRENCY = SCRAPE_MAX_CONCURRENCY;
