jest.mock('node-fetch', () => jest.fn());

const fetch = require('node-fetch');
const fetchAndParseMeta = require('../fetchAndParseMeta');

const POST = 'https://www.threads.com/@user/post/CODE';
function response(url, html, status = 200, contentType = 'text/html') {
  return {
    url,
    status,
    arrayBuffer: async () => Buffer.from(html),
    headers: {
      get: name => (name.toLowerCase() === 'content-type' ? contentType : null),
    },
  };
}

describe('shared metadata fetch', () => {
  beforeEach(() => fetch.mockReset());

  it('keeps legacy charset decoding in unfurl for Threads', async () => {
    const html = Buffer.concat([
      Buffer.from('<meta property="og:title" content="'),
      Buffer.from([0xa4, 0xa4, 0xa4, 0xe5]),
      Buffer.from('">'),
    ]);
    fetch.mockResolvedValueOnce(
      response(POST, html, 200, 'text/html; charset=big5')
    );
    expect((await fetchAndParseMeta(POST)).title).toBe('中文');
  });

  it('parses Threads using unfurl and preserves the response URL and status', async () => {
    fetch.mockResolvedValueOnce(
      response(
        POST,
        '<meta property="og:url" content="https://www.threads.com/"><meta property="og:title" content="Name (@user) on Threads"><meta property="og:description" content="Post body"><meta property="og:image" content="https://example.com/image.jpg">'
      )
    );
    const result = await fetchAndParseMeta(POST);
    expect(result.canonical).toBe(POST);
    expect(result.title).toBe('Name (@user) on Threads');
    expect(result.summary).toBe('Post body');
    expect(result.status).toBe(200);
    expect(result.isIncomplete).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].headers['User-Agent']).toMatch(/CofactsBot/);
  });

  it.each([
    // share link redirect with a per-share token
    ['https://www.threads.com/@user/post/CODE?xmt=TOKEN'],
    // /media and slug suffixes declare the bare post URL
    ['https://www.threads.com/@user/post/CODE/media'],
    ['https://www.threads.com/@user/post/CODE/%E7%BE%8E%E4%B8%AD'],
  ])('uses the declared Threads post URL when served from %s', async served => {
    fetch.mockResolvedValueOnce(
      response(
        served,
        '<meta property="og:url" content="https://www.threads.com/&#064;user/post/CODE"><meta property="og:title" content="Name (@user) on Threads"><meta property="og:description" content="Post body">'
      )
    );
    expect((await fetchAndParseMeta(served)).canonical).toBe(POST);
  });

  it('ignores a homepage og:url declared on an article page', async () => {
    const article = 'https://news.test/article/1';
    fetch.mockResolvedValueOnce(
      response(
        article,
        '<meta property="og:url" content="https://news.test/"><meta property="og:title" content="Article">'
      )
    );
    expect((await fetchAndParseMeta(article)).canonical).toBe(article);
  });

  it('maps a deleted-post redirect to 410 even if the response is not HTML', async () => {
    fetch.mockResolvedValueOnce(
      response(
        'https://www.threads.com/?error=invalid_post',
        '',
        200,
        'application/json'
      )
    );
    const result = await fetchAndParseMeta(POST);
    expect(result.status).toBe(410);
    expect(result.title).toBeUndefined();
  });

  it('preserves an actual Threads 410 despite unfurl rejecting the HTTP status', async () => {
    fetch.mockResolvedValueOnce(response(POST, '', 410));
    expect((await fetchAndParseMeta(POST)).status).toBe(410);
  });

  it('filters login metadata but does not classify other error values as gone', async () => {
    fetch.mockResolvedValueOnce(
      response(
        'https://www.threads.com/?error=rate_limited',
        '<meta property="og:title" content="Threads • Log in"><meta property="og:description" content="Join Threads to share ideas"><meta property="og:image" content="https://example.com/login.jpg">'
      )
    );
    const result = await fetchAndParseMeta(POST);
    expect(result.status).toBe(200);
    expect(result.title).toBeUndefined();
    expect(result.summary).toBeUndefined();
    expect(result.topImageUrl).toBeUndefined();
    expect(result.isIncomplete).toBe(true);
  });

  it('still rejects a non-Threads 410 or a Threads 403 for browser fallback', async () => {
    fetch.mockResolvedValueOnce(response('https://example.com/', '', 410));
    await expect(fetchAndParseMeta('https://example.com/')).rejects.toThrow();
    fetch.mockResolvedValueOnce(response(POST, '', 403));
    await expect(fetchAndParseMeta(POST)).rejects.toThrow();
  });
});

describe('Facebook metadata', () => {
  beforeEach(() => fetch.mockReset());
  const PAGE = 'https://www.facebook.com/chunyileefans/';

  it('ignores the placeholder <title> of a page without Open Graph tags', async () => {
    fetch.mockResolvedValueOnce(
      response(
        'https://www.facebook.com/reel/176623204907030/',
        '<title>Facebook</title><meta name="description" content="x">'
      )
    );
    const result = await fetchAndParseMeta(
      'https://www.facebook.com/reel/176623204907030/'
    );
    expect(result.title).toBeUndefined();
    expect(result.summary).toBeUndefined();
    expect(result.isIncomplete).toBe(true);
  });

  it('drops the metadata of the login page a request was redirected to', async () => {
    fetch.mockResolvedValueOnce(
      response(
        `https://m.facebook.com/login.php?next=${encodeURIComponent(PAGE)}`,
        '<meta property="og:title" content="登入或註冊即可查看"><meta property="og:description" content="到 Facebook 上查看貼文"><meta property="og:image" content="https://static.xx.fbcdn.net/logo.png">'
      )
    );
    const result = await fetchAndParseMeta(PAGE);
    expect(result.canonical).toBe(PAGE);
    expect(result.title).toBeUndefined();
    expect(result.status).toBe(200);
    expect(result.isIncomplete).toBe(true);
  });

  it('drops the metadata of a login page served without a redirect', async () => {
    const share = 'https://www.facebook.com/share/r/3QpmU2QPhtKevWDw/';
    fetch.mockResolvedValueOnce(
      response(
        share,
        '<meta property="og:title" content="登入或註冊即可查看"><meta property="og:description" content="到 Facebook 上查看貼文"><form id="login_form" action="https://www.facebook.com/login/device-based/regular/login/" method="post"></form>'
      )
    );
    const result = await fetchAndParseMeta(share);
    expect(result.title).toBeUndefined();
    expect(result.summary).toBeUndefined();
    expect(result.isIncomplete).toBe(true);
  });

  it('keeps Open Graph metadata of a readable post', async () => {
    const post =
      'https://www.facebook.com/liu.chia.chan/posts/2800732396625767';
    fetch.mockResolvedValueOnce(
      response(
        post,
        '<title>ignored</title><meta property="og:title" content="劉家昌"><meta property="og:description" content="body"><meta property="og:image" content="https://scontent.xx.fbcdn.net/i.jpg">'
      )
    );
    const result = await fetchAndParseMeta(post);
    expect(result.title).toBe('劉家昌');
    expect(result.summary).toBe('body');
    expect(result.isIncomplete).toBe(false);
  });

  it('still falls back to <title> for other sites', async () => {
    fetch.mockResolvedValueOnce(
      response('https://example.com/', '<title>Example</title>')
    );
    expect((await fetchAndParseMeta('https://example.com/')).title).toBe(
      'Example'
    );
  });

  it('rejects without fetching when signal is already aborted', async () => {
    const controller = new global.AbortController();
    controller.abort();
    await expect(
      fetchAndParseMeta('https://example.com/', { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('forwards signal to fetch and does not map abort on Threads 410', async () => {
    const controller = new global.AbortController();
    fetch.mockImplementationOnce(async (url, opts) => {
      expect(opts.signal).toBe(controller.signal);
      controller.abort();
      throw new Error('aborted');
    });
    await expect(
      fetchAndParseMeta('https://www.threads.com/@user/post/CODE', {
        signal: controller.signal,
      })
    ).rejects.toThrow('aborted');
  });
});

describe('YouTube video', () => {
  const ID = 'WcKRv6YUHd0';
  const WATCH = `https://www.youtube.com/watch?v=${ID}`;
  const login = {
    status: 'LOGIN_REQUIRED',
    reason: '登入帳戶以確認你不是機器人',
  };
  const complete = {
    videoId: ID,
    title: '標題',
    shortDescription: ' About it\n',
  };
  const page = (videoDetails, { head = '', ...player } = {}) =>
    `<head><title> - YouTube</title><meta name="description" content="site blurb"><meta property="og:image" content="https://www.youtube.com/logo.png">${head}</head><script>var ytInitialPlayerResponse = ${JSON.stringify(
      { ...player, videoDetails }
    )};</script>`;
  let info;
  const logged = () =>
    info.mock.calls
      .filter(([label]) => label === '[scrape] served YouTube page')
      .map(([, json]) => JSON.parse(json));

  beforeEach(() => {
    fetch.mockReset();
    info = jest.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => info.mockRestore());

  it('reads the title and description with a single page request', async () => {
    const html = page(complete);
    fetch.mockResolvedValueOnce(response(WATCH, html));
    const result = await fetchAndParseMeta(WATCH);

    expect(result).toMatchObject({
      canonical: WATCH,
      title: '標題',
      summary: 'About it',
      topImageUrl: `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`,
      html,
      status: 200,
    });
    expect(result.isIncomplete).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].headers['Accept-Language']).toBe(
      'zh-TW,zh;q=0.9'
    );
    expect(logged()).toEqual([]);
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/^\[GET\] .* \(no browser\)$/)
    );
  });

  it('keeps the canonical of a Short', async () => {
    const short = `https://www.youtube.com/shorts/${ID}`;
    fetch.mockResolvedValueOnce(response(short, page(complete)));
    expect(await fetchAndParseMeta(short)).toMatchObject({
      canonical: short,
      summary: 'About it',
    });
  });

  it('reads the page even when its oEmbed request fails', async () => {
    fetch
      .mockResolvedValueOnce(
        response(
          WATCH,
          page(complete, {
            head:
              '<link type="application/json+oembed" href="https://www.youtube.com/oembed?x">',
          })
        )
      )
      .mockRejectedValueOnce(new Error('oEmbed is down'));
    const result = await fetchAndParseMeta(WATCH);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ canonical: WATCH, summary: 'About it' });
  });

  it('accepts a video without a description', async () => {
    fetch.mockResolvedValueOnce(
      response(WATCH, page({ ...complete, shortDescription: '' }))
    );
    const result = await fetchAndParseMeta(WATCH);
    expect(result.summary).toBe('');
    expect(result.isIncomplete).toBe(false);
    expect(logged()).toEqual([
      {
        url: WATCH,
        fallback: false,
        httpStatus: 200,
        title: 'ok',
        description: 'empty',
        playability: null,
        reason: null,
      },
    ]);
  });

  it.each([
    ['lacks the title', { ...complete, title: undefined }],
    ['lacks the description', { ...complete, shortDescription: undefined }],
    ['is about another video', { ...complete, videoId: 'CC-Eg2vK5gw' }],
  ])(
    'leaves the result to the browser when the page %s',
    async (_, details) => {
      fetch.mockResolvedValueOnce(response(WATCH, page(details)));
      const result = await fetchAndParseMeta(WATCH);
      expect(result.summary).toBeUndefined();
      expect(result.isIncomplete).toBe(true);
    }
  );

  it('logs a bot check and the missing fields', async () => {
    fetch.mockResolvedValueOnce(
      response(WATCH, page({ videoId: ID }, { playabilityStatus: login }))
    );
    await fetchAndParseMeta(WATCH);
    expect(logged()).toEqual([
      {
        url: WATCH,
        fallback: true,
        httpStatus: 200,
        title: 'missing',
        description: 'missing',
        playability: login.status,
        reason: login.reason,
      },
    ]);
  });

  it('rejects and logs the status when rate limited', async () => {
    fetch.mockResolvedValueOnce(response(WATCH, page(complete), 429));
    await expect(fetchAndParseMeta(WATCH)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logged()).toEqual([{ url: WATCH, fallback: true, httpStatus: 429 }]);
  });

  it('does not read the page when cancelled', async () => {
    const controller = new global.AbortController();
    const { signal } = controller;
    fetch.mockImplementationOnce(async () => ({
      ...response(WATCH, ''),
      arrayBuffer: async () => {
        controller.abort();
        throw new Error('The user aborted a request.');
      },
    }));
    await expect(fetchAndParseMeta(WATCH, { signal })).rejects.toThrow(
      'aborted'
    );
    expect(fetch.mock.calls[0][1].signal).toBe(signal);
    expect(logged()).toEqual([]);
  });

  it('keeps the page metadata of channels and other sites', async () => {
    const channel = 'https://www.youtube.com/@YouTube';
    fetch.mockResolvedValueOnce(response(channel, page(complete)));
    expect((await fetchAndParseMeta(channel)).summary).toBe('site blurb');
    expect(fetch.mock.calls[0][1].headers).not.toHaveProperty(
      'Accept-Language'
    );
  });
});
