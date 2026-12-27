/* eslint-env browser */
const fs = require('fs');
const { TimeoutError } = require('puppeteer');
const launchOrConnect = require('./launchOrConnect');
const ResolveError = require('./ResolveError');
const { cofactsBotFetch } = require('./cofactsBotFetch');
const extractArticle = require('./extractArticle');
const ScrapeResult = require('./ScrapeResult');
const { isYouTubeUrl, getVideoId } = require('./youtube');
const {
  readYouTubeDescription,
  readYouTubePageTitle,
  readYouTubePlayability,
} = require('./youtubeWatchPage');
const rollbar = require('./rollbar');

// eslint-disable-next-line node/no-unpublished-require
const { ResolveError: ResolveErrorEnum } = require('./resolve_error_pb');

const FETCHING_TIMEOUT = 5000;
const PROCESSING_TIMEOUT = 1000;
const ACCEPT_LANGUAGE = 'zh-TW,zh;q=0.9';

const SCRAPE_BLOCK_RESOURCES = (process.env.SCRAPE_BLOCK_RESOURCES === undefined
  ? 'image,media,font'
  : process.env.SCRAPE_BLOCK_RESOURCES
)
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

let browserPromise;
let isBrowserClosing = false;

const isCloudflare = (process.env.BROWSER_BACKEND || 'local') === 'cloudflare';

// Headless Chrome's UA contains "HeadlessChrome/<ver>", a token many anti-bot
// systems block. Strip it from the browser's own UA so the version always
// matches the real binary. SCRAPE_USER_AGENT overrides with a custom string.
const USER_AGENT_OVERRIDE = process.env.SCRAPE_USER_AGENT;
let cachedUserAgent;
async function resolveUserAgent(browser) {
  if (USER_AGENT_OVERRIDE) return USER_AGENT_OVERRIDE;
  if (cachedUserAgent) return cachedUserAgent;
  const raw = await browser.userAgent();
  cachedUserAgent = raw.replace('HeadlessChrome', 'Chrome');
  return cachedUserAgent;
}

/**
 * Launch Google Chrome and sets browserPromise
 */
function launchBrowser() {
  browserPromise = launchOrConnect();
  browserPromise
    .then(browser => {
      // eslint-disable-next-line no-console
      console.log(`Browser launched successfully.`);

      // Some page may use window.open() to open extra pages.
      // We should close them when such page is detected.
      //
      browser.on('targetcreated', async target => {
        const opener = target.opener();
        if (opener) {
          // eslint-disable-next-line no-console
          console.info(
            `[targetcreated] Extra page "${target.url()}" opened by "${opener.url()}". Closing.`
          );

          const page = await target.page();
          if (page) page.close();
        }
      });

      browser.on('disconnected', () => {
        // Ignore the case when close() is invoked
        if (isBrowserClosing) return;

        if (isCloudflare) {
          // Cloudflare auto-closes the remote session after keep_alive
          // inactivity. Reset so the next scrape() reconnects on demand
          // instead of burning a fresh session per idle timeout cycle.
          browserPromise = undefined;
          return;
        }

        // Local Chrome sometimes crashes; reconnect eagerly.
        // https://github.com/cofacts/url-resolver/issues/9
        rollbar.warn('Puppeteer disconnected from Chrome');
        launchBrowser();
      });
    })
    .catch(err => {
      rollbar.error(err, '[scrape] launchOrConnect failed');
      browserPromise = undefined;
    });
}

function getBrowser() {
  if (!browserPromise) launchBrowser();
  return browserPromise;
}

// Local backend eagerly launches so the first request does not pay chromium
// startup latency. Cloudflare backend connects lazily on demand because each
// session is billed and auto-closes on idle.
if (!isCloudflare) launchBrowser();

// Evaluated inside the page, so the source is read rather than required.
const readabilityJsStr = fs.readFileSync(
  require.resolve('@mozilla/readability/Readability.js'),
  { encoding: 'utf-8' }
);

/**
 * Stops page navigation; equal to pressing "stop" button in browser.
 * We put this to prevent other evaluation throws "context was destroyed, most likely because of a navigation"
 *
 * @param {Page} page
 */
async function stop(page) {
  try {
    /* istanbul ignore next */
    await page.evaluate(() => {
      window.stop();
    });
  } catch (e) {
    // Probably "Execution context was destroyed, most likely because of a navigation"
    // but window.stop() will still do its job. Don't throw here.
  }
}

function createAbortError() {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Logs why a served YouTube page needs the browser or has no description, so
 * that rate limiting (httpStatus 429) and bot checks (playability
 * LOGIN_REQUIRED with its reason) can be told apart from videos that have no
 * description.
 *
 * @param {string} url
 * @param {object} details
 */
function logServedYouTubePage(url, details) {
  // eslint-disable-next-line no-console
  console.info(
    '[scrape] served YouTube page',
    JSON.stringify({ url, ...details })
  );
}

/**
 * Reads a YouTube video from the HTML YouTube serves, without the browser. The
 * document already embeds the title and description, while rendering it (about
 * 1.4 MB of HTML plus the player's JS) drove Chromium out of memory on prod
 * (Dec 2026).
 *
 * @param {string} url
 * @param {string} videoId
 * @param {AbortSignal} [signal]
 * @returns {Promise<?ScrapeResult>} null when the page cannot be fetched or
 *   lacks either field, so that the browser has to read it
 */
async function readServedYouTubeVideo(url, videoId, signal) {
  const startTime = Date.now();
  try {
    const response = await cofactsBotFetch(url, {
      signal,
      headers: { 'Accept-Language': ACCEPT_LANGUAGE },
    });
    if (response.status !== 200) {
      logServedYouTubePage(url, {
        fallback: true,
        httpStatus: response.status,
      });
      // An unread body can keep its connection open.
      await response.arrayBuffer();
      return null;
    }
    const html = Buffer.from(await response.arrayBuffer()).toString('utf-8');
    const title = readYouTubePageTitle(html, videoId);
    const description = readYouTubeDescription(html, videoId);
    const fallback = title === null || description === null;
    if (fallback || !description.trim()) {
      const { status: playability, reason } = readYouTubePlayability(html);
      logServedYouTubePage(url, {
        fallback,
        httpStatus: response.status,
        title: title === null ? 'missing' : 'ok',
        description:
          description === null
            ? 'missing'
            : description.trim()
            ? 'ok'
            : 'empty',
        playability,
        reason,
      });
    }
    if (fallback) return null;

    // eslint-disable-next-line no-console
    console.info(
      `[GET] ${url} - ${html.length} - ${Date.now() - startTime}ms (no browser)`
    );
    // Same as the page's <link rel=canonical>.
    const path = new URL(url).pathname.startsWith('/shorts/')
      ? `shorts/${videoId}`
      : `watch?v=${videoId}`;
    return new ScrapeResult({
      canonical: `https://www.youtube.com/${path}`,
      title,
      summary: description.trim(),
      topImageUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      html,
      status: response.status,
    });
  } catch (e) {
    // Cancelled by the caller: do not go on to the browser.
    if (signal && signal.aborted) throw createAbortError();
    // eslint-disable-next-line no-console
    console.error('[scrape] served YouTube page', url, e);
    return null;
  }
}

/**
 * Fetches the given url
 * @param {string} url - The URL to scrape
 * @param {{ signal?: AbortSignal }} [options]
 * @return {Promise<ScrapeResult>}
 */
async function scrape(url, { signal } = {}) {
  if (signal && signal.aborted) throw createAbortError();
  const videoId = isYouTubeUrl(url) ? getVideoId(url) : null;
  if (videoId) {
    const video = await readServedYouTubeVideo(url, videoId, signal);
    if (video) return video;
  }

  const browser = await getBrowser();
  if (signal && signal.aborted) throw createAbortError();
  const userAgent = await resolveUserAgent(browser);
  if (signal && signal.aborted) throw createAbortError();
  const page = await browser.newPage();
  if (signal && signal.aborted) {
    await page.close().catch(() => {});
    throw createAbortError();
  }
  // When the page's process dies (e.g. out of memory), pending calls get no
  // reply and only reject after Puppeteer's 180 s protocol timeout.
  const crashed = new Promise((_, reject) => {
    page.on('error', e =>
      reject(new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR, e))
    );
  });
  const racers = [crashed, setUpAndScrape(url, page, userAgent, signal)];
  let onAbort;
  if (signal) {
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(createAbortError());
      signal.addEventListener('abort', onAbort, { once: true });
    });
    racers.push(aborted);
  }
  try {
    return await Promise.race(racers);
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    // Cleanup must cover setup failures too, without masking the scrape error
    // when the browser has already disconnected.
    await page.close().catch(() => {});
  }
}

async function setUpAndScrape(url, page, userAgent, signal) {
  await page.setUserAgent(userAgent);
  // A Trusted Types CSP (e.g. YouTube) rejects the string HTML that
  // setContent() and Readability assign, leaving only the JS-disabled DOM.
  await page.setBypassCSP(true);
  // Chromium asks for en-US by default, and sites that localize by
  // Accept-Language then serve English: YouTube translates titles and
  // descriptions of zh-Hant videos into English. With zh-TW, Taiwanese
  // content stays as written; YouTube still converts zh-CN videos to
  // Traditional Chinese.
  await page.setExtraHTTPHeaders({ 'Accept-Language': ACCEPT_LANGUAGE });
  return scrapePage(url, page, signal);
}

async function scrapePage(url, page, signal) {
  if (SCRAPE_BLOCK_RESOURCES.length > 0) {
    await page.setRequestInterception(true);
    page.on('request', req => {
      // abort()/continue() reject if the page closes mid-flight; swallow.
      if (SCRAPE_BLOCK_RESOURCES.includes(req.resourceType())) {
        req.abort().catch(() => {});
      } else {
        req.continue().catch(() => {});
      }
    });
  }

  // Automaticaly accept all alert() or confirm()
  page.on('dialog', async dialog => {
    // eslint-disable-next-line no-console
    console.info(`[Dialog(${dialog.type()})]`, dialog.message());
    await dialog.accept();
  });

  let response;
  // page.goto() returns no response when it times out, so keep the status of
  // the page itself (not its frames) as soon as it arrives.
  let pageStatus;
  page.on('response', res => {
    if (
      res.request().isNavigationRequest() &&
      res.frame() === page.mainFrame()
    ) {
      pageStatus = res.status();
    }
  });

  const startTime = Date.now();
  try {
    response = await page.goto(url, {
      waitUntil: 'networkidle0',
      timeout: FETCHING_TIMEOUT,
    });
  } catch (e) {
    if (signal && signal.aborted) throw createAbortError();
    const errorStr = e.toString();

    switch (true) {
      case e instanceof TimeoutError:
        break; // Timeout is not a big deal, keep processing

      case errorStr.startsWith('Error: Protocol error'):
        throw new ResolveError(ResolveErrorEnum.INVALID_URL, e);

      case errorStr.startsWith('Error: net::ERR_NAME_NOT_RESOLVED'):
        throw new ResolveError(ResolveErrorEnum.NAME_NOT_RESOLVED, e);

      case errorStr.startsWith('Error: net::ERR_ABORTED'):
        // See: https://github.com/GoogleChrome/puppeteer/issues/2794#issuecomment-400512765
        throw new ResolveError(ResolveErrorEnum.UNSUPPORTED, e);

      default:
        rollbar.error(e, '[scrape] page.goto() Error', { url });

        // unkown error, directly return
        throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR, e);
    }
  }
  // Only video pages have a description, matched to the video ID.
  // music.youtube.com tracks are rewritten to www.youtube.com by normalize().
  const videoId = isYouTubeUrl(url) ? getVideoId(url) : null;
  if (videoId && pageStatus >= 400) {
    // e.g. 429: the error page's text would pass for the video's description.
    const error = new ResolveError(
      ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR,
      new Error(`YouTube responded with ${pageStatus}`)
    );
    error.status = pageStatus;
    throw error;
  }
  if (response) {
    const contentType = response.headers()['content-type'];
    if (contentType && !contentType.toLowerCase().startsWith('text/html')) {
      // Fixes: https://rollbar.com/mrorz/url-resolver/items/16/
      throw new ResolveError(
        ResolveErrorEnum.UNSUPPORTED,
        new Error(`Unsupported content type: ${contentType}`)
      );
    }
  }

  const msSpent = Date.now() - startTime;

  let html;

  await stop(page);

  try {
    html = await page.content();
  } catch (e) {
    if (signal && signal.aborted) throw createAbortError();
    // Maybe context destroyed error (caused by JS / HTML redirects)
    throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR, e);
  }

  // eslint-disable-next-line no-console
  console.info(`[GET] ${url} - ${html.length} - ${msSpent}ms`);

  // Reload the page with Javascript disabled to provide a clear JS environment under the current
  // location, so that readability.js can be run under a polyfill-free environment.
  //
  // Ref: https://github.com/cofacts/url-resolver/issues/4
  //

  await page.setJavaScriptEnabled(false);
  try {
    await page.reload({
      waitUntil: 'networkidle0',
      timeout: PROCESSING_TIMEOUT,
    });
  } catch (e) {
    if (signal && signal.aborted) throw createAbortError();
    if (!(e instanceof TimeoutError)) {
      throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR, e);
    }
  }

  await stop(page);

  // Set content to the HTML that was loaded by JS before
  //
  let setContentFailed = false;
  try {
    await page.setContent(html);
    await page.waitForNavigation({
      waitUntil: 'networkidle2',
      timeout: PROCESSING_TIMEOUT,
    });
  } catch (e) {
    if (signal && signal.aborted) throw createAbortError();
    // TimeoutError means the re-injected DOM never settled but is still set.
    if (!(e instanceof TimeoutError)) {
      // setContent runs document.open() then document.write(); a Trusted-Types
      // CSP (e.g. YouTube) rejects the write AFTER open() has already emptied
      // the document, so the reloaded DOM above is gone. Reload once more (JS
      // still disabled) to restore the SSR DOM before extracting.
      setContentFailed = true;
      rollbar.warn('[scrape] setContent failed; restoring SSR DOM', {
        url,
        error: e.toString(),
      });
      try {
        await page.reload({
          waitUntil: 'networkidle0',
          timeout: PROCESSING_TIMEOUT,
        });
      } catch (reloadError) {
        if (signal && signal.aborted) throw createAbortError();
        if (!(reloadError instanceof TimeoutError)) {
          throw new ResolveError(
            ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR,
            reloadError
          );
        }
      }
    }
  }

  await stop(page);

  let canonical;
  try {
    // Don't instrument page.evaluate callbacks, or instrumented vars cov_xxxx will cause error!
    /* istanbul ignore next */
    canonical = await page.evaluate(() => {
      const canonicalLink = document.querySelector('link[rel=canonical]');
      const ogType = document.querySelector('meta[property="og:type"]');
      const isVideo = ogType && ogType.content.startsWith('video');
      const ogUrlMeta = document.querySelector('meta[property="og:url"]');
      const declared = canonicalLink
        ? canonicalLink.href
        : !isVideo && ogUrlMeta && ogUrlMeta.content;
      if (!declared) return window.location.href;

      // Same rule as lib/pickCanonical.js, inlined because this runs in the page.
      const isSiteRoot = u =>
        /^\/(?:index\.(?:html?|php))?$/i.test(u.pathname) &&
        [...new URLSearchParams(u.search).keys()].every(key =>
          /^(?:utm_\w+|fbclid|gclid)$/i.test(key)
        );
      try {
        if (
          isSiteRoot(new URL(declared, window.location.href)) &&
          !isSiteRoot(window.location)
        ) {
          return window.location.href;
        }
      } catch (e) {
        return window.location.href;
      }
      return declared;
    });
  } catch (e) {
    if (signal && signal.aborted) throw createAbortError();
    // Maybe context destroyed error (caused by JS / HTML redirects)
    throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR, e);
  }

  // For URLs that cannot navigate properly
  if (canonical === 'about:blank') {
    throw new ResolveError(
      ResolveErrorEnum.UNSUPPORTED,
      new Error(`Cannot navigate to ${url}`)
    );
  }

  // A navigation that ended on Chromium's internal error page (e.g. the restore
  // reload was disconnected) exposes a non-empty error-page title such as the
  // bare host name, which would otherwise pass the empty-content check below.
  // It carries no real content, so report it as a scrape failure.
  if (canonical.startsWith('chrome-error://')) {
    throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR);
  }

  let topImageUrl = '';
  try {
    // Don't instrument page.evaluate callbacks, or instrumented vars cov_xxxx will cause error!
    /* istanbul ignore next */
    topImageUrl = await page.evaluate(() => {
      const ogImageMeta = document.querySelector(
        'meta[property="og:image"], meta[property="og:image:url"]'
      );
      if (ogImageMeta) return ogImageMeta.content;

      // An <img> without src (lazy-loaded, e.g. YouTube) would resolve to the
      // page URL itself.
      const contentImgs = Array.from(
        document.querySelectorAll('img')
      ).filter(img => img.getAttribute('src'));
      if (contentImgs.length === 0) return '';

      const largestImg = contentImgs.slice(1).reduce((largestImage, img) => {
        return largestImage.width * largestImage.height >=
          img.width * img.height
          ? largestImage
          : img;
      }, contentImgs[0]);

      // src may be relative URL, resolve with current location.
      return new URL(largestImg.src, location.href).href;
    });
  } catch (e) {
    if (signal && signal.aborted) throw createAbortError();
    // Cannot get top image URL is not a big deal, just log error

    rollbar.error(e, '[scrape] topImageUrl error', { url });
  }

  // Returns article object by readibility.parse()
  // https://github.com/mozilla/readability#usage
  let resultArticle;
  try {
    resultArticle = await page.evaluate(
      (readabilityJsStr, extractArticleStr) => {
        /* eslint-disable no-eval, no-undef */
        eval(readabilityJsStr);
        return eval(`(${extractArticleStr})`)(document, Readability);
        /* eslint-enable no-eval, no-undef */
      },
      readabilityJsStr,
      extractArticle.toString()
    );
  } catch (e) {
    if (signal && signal.aborted) throw createAbortError();
    rollbar.error(e, '[scrape] executor error', { url });
  }

  // Try a second time, using simpler approach
  if (!resultArticle) {
    try {
      // Returns simple rule data if readability.js fails
      /* istanbul ignore next */
      resultArticle = await page.evaluate(() => {
        const meta = document.querySelector('meta[name=description]');
        return {
          title: document.title,
          textContent: meta && meta.content,
        };
      });
    } catch (e) {
      if (signal && signal.aborted) throw createAbortError();
      rollbar.error(e, '[scrape] executor-fallback', { url });
    }
  }

  // If we still cannot get resultArticle, throw
  if (!resultArticle) {
    throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR);
  }

  // A setContent failure that left an empty restored DOM must not surface as a
  // status:200 complete-but-empty result: report it as a scrape failure like
  // the pre-tolerance behavior did, so the caller never persists a phantom
  // success.
  if (
    setContentFailed &&
    !resultArticle.title &&
    !(resultArticle.textContent || '').trim()
  ) {
    throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR);
  }

  const youtubeDescription = videoId
    ? readYouTubeDescription(html, videoId)
    : null;

  return new ScrapeResult({
    canonical,
    title: resultArticle.title,
    summary:
      youtubeDescription !== null
        ? youtubeDescription.trim()
        : (resultArticle.textContent || '').trim(),
    topImageUrl,
    html,
    status: response ? response.status() : 0, // when timeout, response would be undefined
  });
}

module.exports = scrape;
module.exports.SCRAPE_BLOCK_RESOURCES = SCRAPE_BLOCK_RESOURCES;

scrape.getBrowserPromise = () => browserPromise;

/**
 * Closing browser. After closing, the url-resolver can never be used again.
 * Should only use after unit tests.
 */
scrape.closeBrowser = async () => {
  isBrowserClosing = true;
  if (!browserPromise) return;
  const browser = await browserPromise;
  browser.close();
};
