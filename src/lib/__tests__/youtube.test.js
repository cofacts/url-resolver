jest.mock('node-fetch', () => jest.fn());

const fetch = require('node-fetch');
const {
  isYouTubeUrl,
  getVideoId,
  isPlaceholderTitle,
  readYouTubeTitle,
  toVideoPageUrl,
} = require('../youtube');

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

describe('toVideoPageUrl', () => {
  it('opens a YouTube Music track as its YouTube video, keeping playlists', () => {
    expect(
      toVideoPageUrl(
        'https://music.youtube.com/watch?v=TdVUMSbRdMM&si=G5C456hvdpf9yzTb&drli=1'
      )
    ).toBe('https://www.youtube.com/watch?v=TdVUMSbRdMM');
    expect(
      toVideoPageUrl('https://music.youtube.com/playlist?list=OLAK5uy_k')
    ).toBe('https://music.youtube.com/playlist?list=OLAK5uy_k');
  });
});

describe('isPlaceholderTitle', () => {
  it.each([
    [' - YouTube', true],
    ['YouTube', true],
    [undefined, false],
    ['Some video - YouTube', false],
  ])('%s -> %s', (title, expected) => {
    expect(isPlaceholderTitle(title)).toBe(expected);
  });
});

describe('readYouTubeTitle', () => {
  beforeEach(() => fetch.mockReset());

  it('reads the title for the video ID', async () => {
    fetch.mockResolvedValueOnce(makeRes({ json: { title: 'Video' } }));
    expect(await readYouTubeTitle('CC-Eg2vK5gw')).toBe('Video');
    expect(fetch.mock.calls[0][0]).toBe(
      'https://www.youtube.com/oembed?url=' +
        encodeURIComponent(VIDEO) +
        '&format=json'
    );
  });

  it('returns null for a rejected video, a missing title, or a network error', async () => {
    fetch
      .mockResolvedValueOnce(makeRes({ ok: false }))
      .mockResolvedValueOnce(makeRes({ json: {} }))
      .mockRejectedValueOnce(new Error('network'));
    for (let i = 0; i < 3; i++) {
      expect(await readYouTubeTitle('CC-Eg2vK5gw')).toBeNull();
    }
  });

  it('returns null without fetching when signal is already aborted', async () => {
    const controller = new global.AbortController();
    controller.abort();
    expect(
      await readYouTubeTitle('CC-Eg2vK5gw', { signal: controller.signal })
    ).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('aborts the in-flight oEmbed fetch when signal aborts', async () => {
    const controller = new global.AbortController();
    let seenSignal;
    fetch.mockImplementationOnce((url, opts) => {
      seenSignal = opts.signal;
      return new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () =>
          reject(new Error('aborted'))
        );
      });
    });

    const promise = readYouTubeTitle('CC-Eg2vK5gw', {
      signal: controller.signal,
    });
    controller.abort();
    expect(seenSignal.aborted).toBe(true);
    expect(await promise).toBeNull();
  });
});
