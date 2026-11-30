const { readYouTubeDescription } = require('../youtubeWatchPage');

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

  it('keeps an empty description, and returns null without data of the video', () => {
    expect(readYouTubeDescription(page(player(A, '')), A)).toBe('');
    expect(readYouTubeDescription(page(player(B, 'other')), A)).toBeNull();
    expect(readYouTubeDescription('<html><body></body></html>', A)).toBeNull();
  });
});
