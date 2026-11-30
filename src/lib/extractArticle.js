/* istanbul ignore file */
// Serialized with toString() and evaluated inside the page, so it must stay
// self-contained, and coverage counters must not be injected into it.

/**
 * Run Readability on the page and pick the summary text.
 *
 * @param {Document} document the page, modified in place
 * @param {Function} Readability the @mozilla/readability constructor
 * @returns {?object} Readability's article, or null
 */
function extractArticle(document, Readability) {
  const metaDescription =
    document.querySelector('meta[property="og:description"]') ||
    document.querySelector('meta[name="description"]');
  const description = metaDescription && metaDescription.content.trim();

  // Article headers can hold widgets whose labels Readability keeps as text,
  // e.g. CommonHealth's view counter and text-to-speech player
  // ("瀏覽數 … 調整語速 1x播放語速0.25x…"). Drop form controls and elements
  // named like such widgets.
  document
    .querySelectorAll(
      'select, button, audio, video, input, textarea, ' +
        '[class*="view-count"], [class*="tts-"], [class*="audio-player"]'
    )
    .forEach(el => el.remove());

  // _attempts is a private Readability field (checked on 0.6.x): it records
  // an attempt each time the first pass finds less than 500 characters of
  // content, then Readability retries with looser filters and keeps the
  // longest result.
  const parse = doc => {
    const reader = new Readability(doc);
    const article = reader.parse();
    return { article, fellBack: reader._attempts.length > 0 };
  };

  // When the page marks a single <article>, read only it: around it,
  // Readability also takes in sibling blocks such as UDN's breaking-news
  // ticker and related stories. <head> is kept for the metadata.
  let result;
  if (document.querySelectorAll('article').length === 1) {
    const doc = document.cloneNode(true);
    const article = doc.querySelector('article');
    while (doc.body.firstChild) doc.body.removeChild(doc.body.firstChild);
    doc.body.appendChild(article);
    result = parse(doc);
  }
  if (!result || !result.article || result.fellBack) {
    result = parse(document);
  }

  const { article, fellBack } = result;
  if (!article || !fellBack || !description) return article;

  // A retried result can be a real short text (an announcement) or a link
  // list such as YouTube's recommended videos. Only a result made mostly of
  // link text is replaced by the page description.
  const container = document.createElement('div');
  container.innerHTML = article.content;
  const textLength = el => el.textContent.replace(/\s+/g, '').length;
  const total = textLength(container);
  const linked = Array.from(container.querySelectorAll('a')).reduce(
    (sum, a) => sum + textLength(a),
    0
  );
  if (total > 0 && linked / total > 0.5) {
    article.textContent = description;
  }
  return article;
}

module.exports = extractArticle;
