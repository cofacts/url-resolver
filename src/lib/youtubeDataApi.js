const fetch = require('node-fetch');
const { AbortController } = global;

const FETCH_TIMEOUT = 5000; // ms
const THUMBNAIL_SIZES = ['maxres', 'standard', 'high', 'medium', 'default'];

// Since Nov 2026 YouTube serves video pages without Open Graph tags and with
// the title "<blank> - YouTube" to clients outside its crawler allowlist
// (facebookexternalhit, Twitterbot, Googlebot... get them; CofactsBot and a
// desktop Chrome UA do not). The video title, description and thumbnail are
// read from the Data API instead (videos.list, 1 quota unit per call); oEmbed
// has no description. Disabled when YOUTUBE_API_KEY is unset.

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
 * @param {string} url YouTube URL
 * @returns {Promise<?{title: string, summary: string, topImageUrl: ?string}>}
 *   null when no API key is set, the URL is not a video, the video is not
 *   found (removed or private), or the request fails
 */
async function readYouTubeVideo(url) {
  const key = process.env.YOUTUBE_API_KEY;
  const id = getVideoId(url);
  if (!key || !id) return null;

  const endpoint =
    'https://www.googleapis.com/youtube/v3/videos?' +
    new URLSearchParams({ part: 'snippet', id, key }).toString();

  const controller = new AbortController();
  try {
    const res = await fetch(endpoint, {
      signal: controller.signal,
      timeout: FETCH_TIMEOUT,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const snippet =
      data && data.items && data.items[0] && data.items[0].snippet;
    if (!snippet || !snippet.title) return null;
    const thumbnails = snippet.thumbnails || {};
    const size = THUMBNAIL_SIZES.find(name => thumbnails[name]);
    return {
      title: snippet.title,
      summary: snippet.description || '',
      topImageUrl: size ? thumbnails[size].url : undefined,
    };
  } catch (e) {
    return null;
  } finally {
    controller.abort();
  }
}

module.exports = {
  isYouTubeUrl,
  getVideoId,
  readYouTubeVideo,
};
