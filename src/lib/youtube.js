const fetch = require('node-fetch');
const { AbortController } = global;

const FETCH_TIMEOUT = 5000; // ms
const { USER_AGENT } = require('./cofactsBotFetch');

// Since Nov 2026 YouTube serves some video pages without Open Graph tags,
// with the title " - YouTube" and its site blurb as description, to clients
// outside its crawler allowlist (facebookexternalhit gets them; CofactsBot
// and a desktop Chrome UA do not, depending on the video and the network).
// The title is read from oEmbed, which answers any client; it has no
// description, which the browser reads from the rendered page (scrape.js).
// The Data API is not used: its policies require deleting or refreshing
// stored data every 30 days, which Cofacts could not meet in its 2020 audit.

/**
 * @param {string} url
 * @returns {boolean}
 */
function isYouTubeUrl(url) {
  try {
    return /(?:^|\.)(?:youtube\.com|youtu\.be)$/i.test(new URL(url).hostname);
  } catch (e) {
    return false;
  }
}

/**
 * @param {string} url YouTube URL
 * @returns {?string} the 11-character video ID, or null for non-video URLs
 *   such as playlists and channels
 */
function getVideoId(url) {
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return null;
  }
  // The path decides where the ID is: a `v` param on another page (a Short,
  // a channel) does not name the page's video.
  let id;
  if (/(?:^|\.)youtu\.be$/i.test(u.hostname)) {
    id = u.pathname.split('/')[1];
  } else if (u.pathname === '/watch') {
    id = u.searchParams.get('v');
  } else {
    id = (u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/) || [])[1];
  }
  return /^[\w-]{11}$/.test(id || '') ? id : null;
}

/**
 * A YouTube Music track is the same video as www.youtube.com/watch, whose
 * page carries its title and description; the Music page only shows an
 * "unsupported browser" notice or "YouTube Music". Playlists stay.
 *
 * @param {string} url
 * @returns {string} the www.youtube.com watch URL for a Music track, else url
 */
function toVideoPageUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return url;
  }
  const id = u.searchParams.get('v');
  return u.hostname === 'music.youtube.com' &&
    u.pathname === '/watch' &&
    /^[\w-]{11}$/.test(id || '')
    ? `https://www.youtube.com/watch?v=${id}`
    : url;
}

/**
 * A title YouTube serves in place of the video's: " - YouTube", "YouTube".
 *
 * @param {?string} title
 * @returns {boolean}
 */
function isPlaceholderTitle(title) {
  return /^\s*(?:-\s*)?YouTube\s*$/.test(title || '');
}

/**
 * @param {string} videoId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<?string>} the video title from oEmbed, or null when the
 *   endpoint fails or rejects the video (removed or private)
 */
async function readYouTubeTitle(videoId, { signal } = {}) {
  if (signal && signal.aborted) return null;

  const endpoint =
    'https://www.youtube.com/oembed?' +
    new URLSearchParams({
      url: `https://www.youtube.com/watch?v=${videoId}`,
      format: 'json',
    }).toString();

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(endpoint, {
      signal: controller.signal,
      timeout: FETCH_TIMEOUT,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data.title === 'string' && data.title
      ? data.title
      : null;
  } catch (e) {
    return null;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    controller.abort();
  }
}

module.exports = {
  isYouTubeUrl,
  getVideoId,
  isPlaceholderTitle,
  readYouTubeTitle,
  toVideoPageUrl,
};
