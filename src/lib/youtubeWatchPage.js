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

// Observed pages have one script per object. An object that never closes is
// scanned to the end of the page, so only a few are tried.
const MAX_DATA_SCRIPTS = 5;

/**
 * Reads the objects YouTube assigns at the start of a script. The same text
 * inside a description or title is not matched: YouTube escapes its `<`.
 *
 * @param {string} html
 * @param {'ytInitialData' | 'ytInitialPlayerResponse'} name
 * @returns {object[]} every parseable object of that name
 */
function pageData(html, name) {
  const assignment = new RegExp(
    `<script[^<>]{0,200}>\\s{0,20}var ${name} = (?={)`,
    'g'
  );
  const found = [];
  for (let tries = 0; tries < MAX_DATA_SCRIPTS; tries++) {
    if (!assignment.exec(html)) break;
    const obj = parseObjectAt(html, assignment.lastIndex);
    if (obj) found.push(obj);
  }
  return found;
}

/**
 * @param {string} html
 * @param {string} videoId
 * @returns {object[]} content items of the watch pages of that video
 */
function watchPageItems(html, videoId) {
  const items = [];
  for (const data of pageData(html, 'ytInitialData')) {
    const endpoint = data.currentVideoEndpoint;
    const watched =
      endpoint && endpoint.watchEndpoint && endpoint.watchEndpoint.videoId;
    if (watched === videoId) items.push(...watchPageContents(data));
  }
  return items;
}

/**
 * @param {object} data a ytInitialData object
 * @returns {object[]} the items below its player
 */
function watchPageContents(data) {
  const contents =
    data.contents &&
    data.contents.twoColumnWatchNextResults &&
    data.contents.twoColumnWatchNextResults.results &&
    data.contents.twoColumnWatchNextResults.results.results &&
    data.contents.twoColumnWatchNextResults.results.results.contents;
  return contents || [];
}

/**
 * The page can carry player data for other videos (e.g. a preview), so only
 * the videoDetails of the watched one are read.
 *
 * @param {string} html
 * @param {string} videoId
 * @param {string} field
 * @returns {?string} the field when it is a string, or null
 */
function videoDetail(html, videoId, field) {
  for (const { videoDetails } of pageData(html, 'ytInitialPlayerResponse')) {
    if (
      videoDetails &&
      videoDetails.videoId === videoId &&
      typeof videoDetails[field] === 'string'
    ) {
      return videoDetails[field];
    }
  }
  return null;
}

/**
 * @param {string} html the watch page, as served or JS-rendered
 * @param {string} videoId the watched video
 * @returns {?string} the video description ('' when the video has none), or
 *   null when no page data of that video is found
 */
function readYouTubeDescription(html, videoId) {
  const items = watchPageItems(html, videoId);
  for (const item of items) {
    const info = item.videoSecondaryInfoRenderer;
    const description = info && info.attributedDescription;
    if (description && typeof description.content === 'string') {
      return description.content;
    }
  }
  const description = videoDetail(html, videoId, 'shortDescription');
  if (description !== null) return description;
  // YouTube marks a video without a description with a placeholder. Go by the
  // field, not its localized text. Without it the description may have moved,
  // so report it as unread instead of empty.
  return items.some(
    item =>
      item.videoSecondaryInfoRenderer &&
      item.videoSecondaryInfoRenderer.descriptionPlaceholder
  )
    ? ''
    : null;
}

/**
 * To data center IPs YouTube serves watch pages whose player data asks for a
 * login ("confirm you're not a bot") and has no title; the heading below the
 * player still has it.
 *
 * @param {string} html the watch page, as served or JS-rendered
 * @param {string} videoId the watched video
 * @returns {?string} the video title, or null when the page does not name it
 */
function readYouTubePageTitle(html, videoId) {
  const title = videoDetail(html, videoId, 'title');
  if (title) return title;
  for (const item of watchPageItems(html, videoId)) {
    const info = item.videoPrimaryInfoRenderer;
    const runs = (info && info.title && info.title.runs) || [];
    const heading = runs.map(run => run.text).join('');
    if (heading) return heading;
  }
  return null;
}

/**
 * Whether YouTube lets this client play the video. A bot check is
 * LOGIN_REQUIRED, but so are private and age-restricted videos: only the
 * (localized) reason tells them apart.
 *
 * @param {string} html the watch page, as served or JS-rendered
 * @returns {{status: ?string, reason: ?string}} of the page's first player
 */
function readYouTubePlayability(html) {
  const [player = {}] = pageData(html, 'ytInitialPlayerResponse');
  const playability = player.playabilityStatus || {};
  return {
    status: playability.status || null,
    reason: playability.reason || null,
  };
}

module.exports = {
  readYouTubeDescription,
  readYouTubePageTitle,
  readYouTubePlayability,
};
