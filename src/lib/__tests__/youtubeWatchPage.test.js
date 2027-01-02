const {
  readYouTubeDescription,
  readYouTubePageTitle,
  readYouTubePlayability,
} = require('../youtubeWatchPage');

const A = 'WcKRv6YUHd0';
const B = 'CC-Eg2vK5gw';

// ytInitialData of a watch page; `info` is its videoSecondaryInfoRenderer.
const watchData = (videoId, info) => ({
  currentVideoEndpoint: { watchEndpoint: { videoId } },
  contents: {
    twoColumnWatchNextResults: {
      results: {
        results: { contents: [{ videoSecondaryInfoRenderer: info }] },
      },
    },
  },
  engagementPanels: [{ attributedDescription: { content: 'panel text' } }],
});
const described = content => ({ attributedDescription: { content } });
const script = (name, data) => `var ${name} = ${JSON.stringify(data)};`;
// YouTube puts each object in its own script and escapes `<` inside it.
const page = (...scripts) =>
  scripts
    .map(js => `<script nonce="x-1">${js.replace(/</g, '\\u003c')}</script>`)
    .join('');
const player = (videoId, shortDescription) =>
  script('ytInitialPlayerResponse', {
    videoDetails: { videoId, shortDescription },
  });

describe('readYouTubeDescription', () => {
  it("reads the watched video's renderer, escapes included", () => {
    const text = '每周五精彩上线！\n● "MORE" \\ http://bit.ly/x';
    const html = page(script('ytInitialData', watchData(A, described(text))));
    expect(readYouTubeDescription(html, A)).toBe(text);
  });

  it('falls back to videoDetails when the renderer has no description', () => {
    const html = page(
      script('ytInitialData', watchData(A, { owner: {} })),
      player(A, 'this video')
    );
    expect(readYouTubeDescription(html, A)).toBe('this video');
  });

  it("ignores another video's renderer and uses this video's player", () => {
    const html = page(
      script('ytInitialData', watchData(B, described('other video'))),
      player(A, 'this video')
    );
    expect(readYouTubeDescription(html, A)).toBe('this video');
  });

  it("skips another video's player data", () => {
    const html = page(player(B, 'other'), player(A, 'this'));
    expect(readYouTubeDescription(html, A)).toBe('this');
  });

  it.each([
    '創作者未新增影片說明。',
    'No description has been added to this video.',
  ])('returns an empty description when YouTube says "%s"', text => {
    const info = { owner: {}, descriptionPlaceholder: { runs: [{ text }] } };
    const html = page(script('ytInitialData', watchData(A, info)));
    expect(readYouTubeDescription(html, A)).toBe('');
    expect(readYouTubeDescription(html, B)).toBeNull();
  });

  it('returns null when there is neither a description nor the placeholder', () => {
    const html = page(script('ytInitialData', watchData(A, { owner: {} })));
    expect(readYouTubeDescription(html, A)).toBeNull();
  });

  it('keeps an empty description, and returns null without data of the video', () => {
    expect(readYouTubeDescription(page(player(A, '')), A)).toBe('');
    expect(readYouTubeDescription(page(player(B, 'other')), A)).toBeNull();
    expect(readYouTubeDescription('<html><body></body></html>', A)).toBeNull();
  });
});

describe('readYouTubePageTitle', () => {
  const details = videoDetails =>
    page(script('ytInitialPlayerResponse', { videoDetails }));

  it("reads the watched video's title only", () => {
    const html =
      details({ videoId: B, title: 'other' }) +
      details({ videoId: A, title: 'this "video"' });
    expect(readYouTubePageTitle(html, A)).toBe('this "video"');
  });

  it("reads the watched video's heading when the player has no title", () => {
    const heading = (videoId, ...texts) => {
      const data = watchData(videoId, described('text'));
      data.contents.twoColumnWatchNextResults.results.results.contents.unshift({
        videoPrimaryInfoRenderer: {
          title: { runs: texts.map(text => ({ text })) },
        },
      });
      return page(script('ytInitialData', data));
    };
    const player = details({ videoId: A });
    expect(
      readYouTubePageTitle(player + heading(A, 'this ', '#video'), A)
    ).toBe('this #video');
    expect(readYouTubePageTitle(player + heading(B, 'other'), A)).toBeNull();
  });

  it('returns null without a title of the video', () => {
    expect(readYouTubePageTitle(details({ videoId: A }), A)).toBeNull();
    expect(
      readYouTubePageTitle(details({ videoId: A, title: '' }), A)
    ).toBeNull();
    expect(
      readYouTubePageTitle(details({ videoId: B, title: 'x' }), A)
    ).toBeNull();
  });
});

// Only the first few data scripts of a page are tried, so the page's own data
// is missed when text that looks like one counts as a try.
describe('text that looks like page data', () => {
  const data = description =>
    script('ytInitialData', watchData(A, described(description)));
  const playerOf = shortDescription =>
    script('ytInitialPlayerResponse', {
      playabilityStatus: { status: 'OK' },
      videoDetails: { videoId: A, title: 'Title', shortDescription },
    });
  const readAll = html => [
    readYouTubeDescription(html, A),
    readYouTubePageTitle(html, A),
    readYouTubePlayability(html).status,
  ];

  it.each([
    'ytInitialData = {',
    'ytInitialPlayerResponse = {',
    '<script>var ytInitialData = {',
    '<script>var ytInitialPlayerResponse = {',
    '"videoDetails":{',
  ])('is not tried in a description: %s', text => {
    const fake = text.repeat(100);
    expect(readAll(page(data(fake), playerOf(fake)))).toEqual([
      fake,
      'Title',
      'OK',
    ]);
    expect(readAll(page(playerOf(fake), data('About')))).toEqual([
      'About',
      'Title',
      'OK',
    ]);
  });

  it('is tried a limited number of times elsewhere in the page', () => {
    const unclosed = count => '<script>var ytInitialData = {'.repeat(count);
    const html = page(data('About'));
    expect(readYouTubeDescription(unclosed(2) + html, A)).toBe('About');
    expect(readYouTubeDescription(unclosed(100) + html, A)).toBeNull();
  });
});
