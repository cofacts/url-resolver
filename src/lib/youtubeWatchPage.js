// YouTube builds its watch pages with JS and puts the video description only
// in the page data it embeds, not in a meta tag (the meta description is the
// site blurb). Readability on the rendered page often returns the
// recommended-videos sidebar instead, so the description is read from that
// data: ytInitialData for videos and live streams, ytInitialPlayerResponse for
// Shorts. These are internal structures (observed Nov 2026), not an API.

/**
 * @param {string} html the JS-rendered watch page
 * @param {string} key JSON key holding the string
 * @param {number} from index to search from
 * @returns {?string} the decoded string value, or null when absent
 */
function readJsonString(html, key, from) {
  const re = new RegExp(
    `"${key}":(?:\\{"content":)?("(?:[^"\\\\]|\\\\.)*")`,
    'g'
  );
  re.lastIndex = from;
  const m = re.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (e) {
    return null;
  }
}

/**
 * @param {string} html the JS-rendered watch page
 * @returns {?string} the video description ('' when the video has none), or
 *   null when the page data is not found
 */
function readYouTubeDescription(html) {
  const info = html.indexOf('"videoSecondaryInfoRenderer"');
  if (info >= 0) {
    const description = readJsonString(html, 'attributedDescription', info);
    if (description !== null) return description;
  }
  return readJsonString(html, 'shortDescription', 0);
}

module.exports = { readYouTubeDescription };
