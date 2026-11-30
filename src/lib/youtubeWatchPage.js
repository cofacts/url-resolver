// YouTube builds its watch pages with JS and puts the video description only
// in the page data it embeds, not in a meta tag (the meta description is the
// site blurb). Readability on the rendered page often returns the
// recommended-videos sidebar instead, so the description is read from that
// data: videoSecondaryInfoRenderer in the ytInitialData whose
// currentVideoEndpoint is the requested video, or the videoDetails with that
// videoId (Shorts). These are internal
// structures (observed Nov 2026), not an API.

/**
 * @param {string} text
 * @param {number} start index of an opening `{`
 * @returns {?object} the JSON object starting there, or null
 */
function parseObjectAt(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === '{') {
      depth++;
    } else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch (e) {
        return null;
      }
    }
  }
  return null;
}

/**
 * @param {string} html
 * @param {string} prefix text right before an object, e.g. `"videoDetails":`
 * @returns {object[]} every parseable object following `prefix`
 */
function objectsAfter(html, prefix) {
  const needle = `${prefix}{`;
  const found = [];
  let at = -1;
  while ((at = html.indexOf(needle, at + 1)) >= 0) {
    const obj = parseObjectAt(html, at + needle.length - 1);
    if (obj) found.push(obj);
  }
  return found;
}

/**
 * @param {object} data a ytInitialData object
 * @returns {?string} its watch page's description, or null
 */
function rendererDescription(data) {
  const contents =
    data.contents &&
    data.contents.twoColumnWatchNextResults &&
    data.contents.twoColumnWatchNextResults.results &&
    data.contents.twoColumnWatchNextResults.results.results &&
    data.contents.twoColumnWatchNextResults.results.results.contents;
  for (const item of contents || []) {
    const info = item.videoSecondaryInfoRenderer;
    const description = info && info.attributedDescription;
    if (description && typeof description.content === 'string') {
      return description.content;
    }
  }
  return null;
}

/**
 * @param {string} html the JS-rendered watch page
 * @param {string} videoId the watched video
 * @returns {?string} the video description ('' when the video has none), or
 *   null when no page data of that video is found
 */
function readYouTubeDescription(html, videoId) {
  for (const data of objectsAfter(html, 'ytInitialData = ')) {
    const endpoint = data.currentVideoEndpoint;
    const watched =
      endpoint && endpoint.watchEndpoint && endpoint.watchEndpoint.videoId;
    if (watched === videoId) {
      const description = rendererDescription(data);
      if (description !== null) return description;
    }
  }
  // The page can carry player data for other videos (e.g. a preview).
  for (const details of objectsAfter(html, '"videoDetails":')) {
    if (
      details.videoId === videoId &&
      typeof details.shortDescription === 'string'
    ) {
      return details.shortDescription;
    }
  }
  return null;
}

module.exports = { readYouTubeDescription };
