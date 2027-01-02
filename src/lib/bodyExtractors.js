const { isYouTubeUrl, getVideoId } = require('./youtube');
const {
  readYouTubeDescription,
  readYouTubePageTitle,
  readYouTubePlayability,
} = require('./youtubeWatchPage');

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
 * Rendering a video page (about 1.4 MB of HTML plus the player's JS) drove
 * Chromium out of memory on prod (Dec 2026), while the served HTML already
 * embeds the title and description.
 *
 * @type {BodyExtractor['extract']}
 */
function extractYouTubeVideo({ url, status, html }) {
  if (status !== 200) {
    logServedYouTubePage(url, { fallback: true, httpStatus: status });
    return null;
  }
  const videoId = getVideoId(url);
  const title = readYouTubePageTitle(html, videoId);
  const description = readYouTubeDescription(html, videoId);
  const fallback = title === null || description === null;
  if (fallback || !description.trim()) {
    const { status: playability, reason } = readYouTubePlayability(html);
    logServedYouTubePage(url, {
      fallback,
      httpStatus: status,
      title: title === null ? 'missing' : 'ok',
      description:
        description === null ? 'missing' : description.trim() ? 'ok' : 'empty',
      playability,
      reason,
    });
  }
  if (fallback) return null;
  return {
    title,
    summary: description.trim(),
    topImageUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  };
}

/**
 * A site whose content is in the HTML it serves, but not in its meta tags.
 *
 * @typedef {object} BodyExtractor
 * @property {(url: string) => boolean} matches
 * @property {Object<string, string>} headers extra request headers
 * @property {(page: {url: string, status: number, html: string}) => ?{title: string, summary: string, topImageUrl: string}} extract
 *   returns null when the page lacks the content, so that the browser reads it
 */

/** @type {BodyExtractor[]} */
const bodyExtractors = [
  {
    matches: url => isYouTubeUrl(url) && getVideoId(url) !== null,
    // YouTube translates titles and descriptions by language.
    headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' },
    extract: extractYouTubeVideo,
  },
];

/**
 * @param {string} url
 * @returns {?BodyExtractor}
 */
function findBodyExtractor(url) {
  return bodyExtractors.find(({ matches }) => matches(url)) || null;
}

module.exports = { findBodyExtractor };
