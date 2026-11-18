jest.mock('node-fetch', () => jest.fn());

const fetch = require('node-fetch');
const {
  isYouTubeUrl,
  getVideoId,
  readYouTubeVideo,
} = require('../youtubeDataApi');

const VIDEO = 'https://www.youtube.com/watch?v=CC-Eg2vK5gw';
const makeRes = ({ ok = true, json = {} } = {}) => ({
  ok,
  json: async () => json,
});

describe('isYouTubeUrl', () => {
  it.each([
    [VIDEO, true],
    ['https://youtu.be/CC-Eg2vK5gw', true],
    ['https://music.youtube.com/watch?v=x', true],
    ['https://m.youtube.com/shorts/x', true],
    ['https://notyoutube.com/watch?v=x', false],
    ['not a url', false],
  ])('%s -> %s', (url, expected) => {
    expect(isYouTubeUrl(url)).toBe(expected);
  });
});

describe('getVideoId', () => {
  it.each([
    [VIDEO, 'CC-Eg2vK5gw'],
    ['https://youtu.be/CC-Eg2vK5gw?si=x', 'CC-Eg2vK5gw'],
    ['https://www.youtube.com/shorts/WcKRv6YUHd0', 'WcKRv6YUHd0'],
    ['https://www.youtube.com/live/0YpKENi8W5Q?si=x', '0YpKENi8W5Q'],
    ['https://music.youtube.com/watch?v=Sffa6vrTqas&si=x', 'Sffa6vrTqas'],
    ['https://www.youtube.com/shorts/WcKRv6YUHd0?v=CC-Eg2vK5gw', 'WcKRv6YUHd0'],
    ['https://www.youtube.com/@channel?v=CC-Eg2vK5gw', null],
    ['https://www.youtube.com/playlist?list=PL123', null],
    ['https://www.youtube.com/@channel', null],
  ])('%s -> %s', (url, expected) => {
    expect(getVideoId(url)).toBe(expected);
  });
});

describe('readYouTubeVideo', () => {
  const ORIGINAL_KEY = process.env.YOUTUBE_API_KEY;
  beforeEach(() => {
    fetch.mockReset();
    process.env.YOUTUBE_API_KEY = 'test-key';
  });
  afterAll(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = ORIGINAL_KEY;
  });

  it('reads title, description and the largest thumbnail', async () => {
    fetch.mockResolvedValueOnce(
      makeRes({
        json: {
          items: [
            {
              snippet: {
                title: 'Video',
                description: 'About the video',
                thumbnails: {
                  high: { url: 'https://i/hq.jpg' },
                  maxres: { url: 'https://i/max.jpg' },
                },
              },
            },
          ],
        },
      })
    );
    expect(await readYouTubeVideo(VIDEO)).toEqual({
      title: 'Video',
      summary: 'About the video',
      topImageUrl: 'https://i/max.jpg',
    });
    const endpoint = new URL(fetch.mock.calls[0][0]);
    expect(endpoint.searchParams.get('id')).toBe('CC-Eg2vK5gw');
    expect(endpoint.searchParams.get('key')).toBe('test-key');
  });

  it('skips the request without a key or a video ID', async () => {
    delete process.env.YOUTUBE_API_KEY;
    expect(await readYouTubeVideo(VIDEO)).toBeNull();
    process.env.YOUTUBE_API_KEY = 'test-key';
    expect(
      await readYouTubeVideo('https://www.youtube.com/playlist?list=PL1')
    ).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns null for an unknown video, an API error, or a network error', async () => {
    fetch
      .mockResolvedValueOnce(makeRes({ json: { items: [] } }))
      .mockResolvedValueOnce(makeRes({ ok: false }))
      .mockRejectedValueOnce(new Error('network'));
    for (let i = 0; i < 3; i++) {
      expect(await readYouTubeVideo(VIDEO)).toBeNull();
    }
  });
});
