const {
  readYouTubeDescription,
  readYouTubePageTitle,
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
const page = (...scripts) => `<script>${scripts.join('')}</script>`;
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
