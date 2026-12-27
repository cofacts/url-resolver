jest.mock(
  'puppeteer',
  () => ({
    TimeoutError: class TimeoutError extends Error {},
    launch: jest.fn(),
  }),
  { virtual: true }
);
jest.mock('puppeteer-core', () => ({ connect: jest.fn() }), { virtual: true });
jest.mock('../launchOrConnect', () => jest.fn());
jest.mock('../cofactsBotFetch', () => ({ cofactsBotFetch: jest.fn() }));
jest.mock('../rollbar', () => ({ warn: jest.fn(), error: jest.fn() }));
// eslint-disable-next-line node/no-unpublished-require
const { ResolveError: ResolveErrorEnum } = require('../resolve_error_pb');

describe('scrape request interception', () => {
  const ORIGINAL_ENV = process.env;
  let launchOrConnect;
  let mockPage;
  let mockBrowser;
  let requestHandler;

  function setupMocks() {
    requestHandler = undefined;
    mockPage = {
      setRequestInterception: jest.fn().mockResolvedValue(),
      setUserAgent: jest.fn().mockResolvedValue(),
      setBypassCSP: jest.fn().mockResolvedValue(),
      setExtraHTTPHeaders: jest.fn().mockResolvedValue(),
      on: jest.fn((event, handler) => {
        if (event === 'request') requestHandler = handler;
      }),
      goto: jest.fn().mockResolvedValue({
        headers: () => ({ 'content-type': 'text/html' }),
        status: () => 200,
      }),
      content: jest.fn().mockResolvedValue('<html><body></body></html>'),
      setJavaScriptEnabled: jest.fn().mockResolvedValue(),
      reload: jest.fn().mockResolvedValue(),
      setContent: jest.fn().mockResolvedValue(),
      waitForNavigation: jest.fn().mockResolvedValue(),
      evaluate: jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce('https://canonical.test/')
        .mockResolvedValueOnce('https://image.test/img.jpg')
        .mockResolvedValueOnce({ title: 'T', textContent: 'Body' }),
      close: jest.fn().mockResolvedValue(),
    };
    mockBrowser = {
      newPage: jest.fn().mockResolvedValue(mockPage),
      userAgent: jest
        .fn()
        .mockResolvedValue(
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/148.0.0.0 Safari/537.36'
        ),
      on: jest.fn(),
    };
  }

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.SCRAPE_BLOCK_RESOURCES;
    setupMocks();
    launchOrConnect = require('../launchOrConnect');
    launchOrConnect.mockReturnValue(Promise.resolve(mockBrowser));
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('blocks image, media, font by default and continues other types', async () => {
    const scrape = require('../scrape');
    await scrape('https://example.test/');

    expect(mockPage.setRequestInterception).toHaveBeenCalledWith(true);
    expect(requestHandler).toBeDefined();

    ['image', 'media', 'font'].forEach(type => {
      const req = {
        resourceType: () => type,
        abort: jest.fn().mockResolvedValue(),
        continue: jest.fn().mockResolvedValue(),
      };
      requestHandler(req);
      expect(req.abort).toHaveBeenCalledTimes(1);
      expect(req.continue).not.toHaveBeenCalled();
    });

    ['document', 'stylesheet', 'script', 'xhr', 'fetch'].forEach(type => {
      const req = {
        resourceType: () => type,
        abort: jest.fn().mockResolvedValue(),
        continue: jest.fn().mockResolvedValue(),
      };
      requestHandler(req);
      expect(req.continue).toHaveBeenCalledTimes(1);
      expect(req.abort).not.toHaveBeenCalled();
    });
  });

  it('honors SCRAPE_BLOCK_RESOURCES override', async () => {
    process.env.SCRAPE_BLOCK_RESOURCES = 'script, xhr';
    const scrape = require('../scrape');
    await scrape('https://example.test/');

    expect(mockPage.setRequestInterception).toHaveBeenCalledWith(true);

    const reqImage = {
      resourceType: () => 'image',
      abort: jest.fn().mockResolvedValue(),
      continue: jest.fn().mockResolvedValue(),
    };
    requestHandler(reqImage);
    expect(reqImage.continue).toHaveBeenCalled();

    const reqScript = {
      resourceType: () => 'script',
      abort: jest.fn().mockResolvedValue(),
      continue: jest.fn().mockResolvedValue(),
    };
    requestHandler(reqScript);
    expect(reqScript.abort).toHaveBeenCalled();
  });

  it('skips interception when SCRAPE_BLOCK_RESOURCES is empty', async () => {
    process.env.SCRAPE_BLOCK_RESOURCES = '';
    const scrape = require('../scrape');
    await scrape('https://example.test/');

    expect(mockPage.setRequestInterception).not.toHaveBeenCalled();
    expect(requestHandler).toBeUndefined();
  });

  it('swallows abort/continue rejection when page closes mid-flight', async () => {
    const scrape = require('../scrape');
    await scrape('https://example.test/');

    const rejectedAbort = {
      resourceType: () => 'image',
      abort: jest.fn().mockRejectedValue(new Error('Target closed')),
      continue: jest.fn().mockResolvedValue(),
    };
    const rejectedContinue = {
      resourceType: () => 'document',
      abort: jest.fn().mockResolvedValue(),
      continue: jest.fn().mockRejectedValue(new Error('Target closed')),
    };

    expect(() => requestHandler(rejectedAbort)).not.toThrow();
    expect(() => requestHandler(rejectedContinue)).not.toThrow();

    await new Promise(r => setImmediate(r));
  });

  it('sets a desktop Chrome UA with the Headless token stripped', async () => {
    const scrape = require('../scrape');
    await scrape('https://example.test/');

    expect(mockPage.setUserAgent).toHaveBeenCalledTimes(1);
    expect(mockPage.setBypassCSP).toHaveBeenCalledWith(true);
    expect(mockPage.setExtraHTTPHeaders).toHaveBeenCalledWith({
      'Accept-Language': 'zh-TW,zh;q=0.9',
    });
    const ua = mockPage.setUserAgent.mock.calls[0][0];
    expect(ua).toContain('Chrome/148.0.0.0');
    expect(ua).not.toContain('HeadlessChrome');
  });

  it('honors SCRAPE_USER_AGENT override', async () => {
    process.env.SCRAPE_USER_AGENT = 'MyBot/9.9';
    const scrape = require('../scrape');
    await scrape('https://example.test/');

    expect(mockPage.setUserAgent).toHaveBeenCalledWith('MyBot/9.9');
    expect(mockBrowser.userAgent).not.toHaveBeenCalled();
  });

  it('does not create a page if resolving the browser UA fails', async () => {
    delete process.env.SCRAPE_USER_AGENT;
    const error = new Error('browser disconnected');
    mockBrowser.userAgent.mockRejectedValueOnce(error);
    await expect(require('../scrape')('https://example.test/')).rejects.toBe(
      error
    );
    expect(mockBrowser.newPage).not.toHaveBeenCalled();
  });

  it.each(['setUserAgent', 'setRequestInterception', 'setJavaScriptEnabled'])(
    'closes the page when %s fails',
    async method => {
      const error = new Error('browser disconnected');
      mockPage[method].mockRejectedValueOnce(error);
      await expect(require('../scrape')('https://example.test/')).rejects.toBe(
        error
      );
      expect(mockPage.close).toHaveBeenCalledTimes(1);
    }
  );

  it('does not mask the original failure when closing also fails', async () => {
    const error = new Error('UA failure');
    mockPage.setUserAgent.mockRejectedValueOnce(error);
    mockPage.close.mockRejectedValueOnce(new Error('Target closed'));
    await expect(require('../scrape')('https://example.test/')).rejects.toBe(
      error
    );
    expect(mockPage.close).toHaveBeenCalledTimes(1);
  });

  it('fails and closes the page as soon as the page crashes', async () => {
    // Like a real crash: the pending call never gets a reply.
    mockPage.goto.mockReturnValue(new Promise(() => {}));
    mockPage.on.mockImplementation((event, handler) => {
      if (event === 'error') {
        setTimeout(() => handler(new Error('Page crashed!')), 0);
      }
    });
    await expect(
      require('../scrape')('https://example.test/')
    ).rejects.toMatchObject({
      returnedError: ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR,
      message: expect.stringContaining('Page crashed!'),
    });
    expect(mockPage.close).toHaveBeenCalledTimes(1);
  });

  it('reloads the SSR DOM and extracts it when setContent fails (Trusted-Types CSP)', async () => {
    // setContent's document.open() empties the DOM before document.write() is
    // rejected, so the earlier reloaded DOM is gone. scrape must reload once
    // more to restore the SSR DOM (the first reload is the JS-disabled one).
    mockPage.setContent.mockRejectedValueOnce(
      new Error("Failed to execute 'write' on 'Document': requires TrustedHTML")
    );
    const scrape = require('../scrape');
    const result = await scrape('https://example.test/');

    expect(mockPage.reload).toHaveBeenCalledTimes(2);
    expect(result.title).toBe('T');
    expect(result.canonical).toBe('https://canonical.test/');
    expect(mockPage.close).toHaveBeenCalledTimes(1);
  });

  it('throws when setContent fails and the restored DOM is empty (no phantom success)', async () => {
    mockPage.setContent.mockRejectedValueOnce(
      new Error("Failed to execute 'write' on 'Document': requires TrustedHTML")
    );
    mockPage.evaluate = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('https://example.test/')
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce({ title: '', textContent: '' });
    const scrape = require('../scrape');
    const ResolveError = require('../ResolveError');

    await expect(scrape('https://example.test/')).rejects.toBeInstanceOf(
      ResolveError
    );
    expect(mockPage.reload).toHaveBeenCalledTimes(2);
  });

  it('throws when the restore lands on a Chromium internal error page', async () => {
    mockPage.setContent.mockRejectedValueOnce(
      new Error("Failed to execute 'write' on 'Document': requires TrustedHTML")
    );
    // The restore reload disconnects and Chrome shows chrome-error://, whose
    // title is the bare host name (non-empty) — must not become a success.
    mockPage.evaluate = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('chrome-error://chromewebdata/');
    const scrape = require('../scrape');
    const ResolveError = require('../ResolveError');

    await expect(scrape('https://example.test/')).rejects.toBeInstanceOf(
      ResolveError
    );
  });

  it('rejects immediately without launching browser when signal is already aborted', async () => {
    process.env.BROWSER_BACKEND = 'cloudflare';
    const controller = new global.AbortController();
    controller.abort();
    const scrape = require('../scrape');

    await expect(
      scrape('https://example.test/', { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(launchOrConnect).not.toHaveBeenCalled();
    expect(mockBrowser.newPage).not.toHaveBeenCalled();
  });

  it('closes the page, rejects, and skips rollbar.error when aborted mid-navigation', async () => {
    const controller = new global.AbortController();
    const rollbar = require('../rollbar');
    const removeSpy = jest.spyOn(controller.signal, 'removeEventListener');
    let rejectGoto;
    mockPage.goto.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectGoto = reject;
        })
    );

    const scrape = require('../scrape');
    const promise = scrape('https://example.test/', {
      signal: controller.signal,
    });
    for (let i = 0; i < 10 && !rejectGoto; i++) {
      await new Promise(r => setImmediate(r));
    }

    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    // Simulate Puppeteer rejecting the in-flight goto after page.close().
    rejectGoto(new Error('Target closed'));
    await new Promise(r => setImmediate(r));

    expect(mockPage.close).toHaveBeenCalledTimes(1);
    expect(rollbar.error).not.toHaveBeenCalled();
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('scrape of a YouTube video', () => {
  const ID = 'WcKRv6YUHd0';
  const WATCH = `https://www.youtube.com/watch?v=${ID}`;
  const servedHtml = videoDetails =>
    `<script>var ytInitialPlayerResponse = ${JSON.stringify({
      videoDetails,
    })};</script>`;
  let page;
  let browser;
  let cofactsBotFetch;

  const serve = (html, status = 200) =>
    cofactsBotFetch.mockResolvedValue({
      status,
      arrayBuffer: async () => Buffer.from(html),
    });

  beforeEach(() => {
    jest.resetModules();
    page = {
      setRequestInterception: jest.fn().mockResolvedValue(),
      setUserAgent: jest.fn().mockResolvedValue(),
      setBypassCSP: jest.fn().mockResolvedValue(),
      setExtraHTTPHeaders: jest.fn().mockResolvedValue(),
      on: jest.fn(),
      goto: jest.fn().mockResolvedValue({
        headers: () => ({ 'content-type': 'text/html' }),
        status: () => 200,
      }),
      content: jest.fn().mockResolvedValue('<html></html>'),
      setJavaScriptEnabled: jest.fn().mockResolvedValue(),
      reload: jest.fn().mockResolvedValue(),
      setContent: jest.fn().mockResolvedValue(),
      waitForNavigation: jest.fn().mockResolvedValue(),
      evaluate: jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(WATCH)
        .mockResolvedValueOnce('https://image.test/img.jpg')
        .mockResolvedValueOnce({ title: 'Rendered', textContent: 'Body' }),
      close: jest.fn().mockResolvedValue(),
    };
    browser = {
      newPage: jest.fn().mockResolvedValue(page),
      userAgent: jest.fn().mockResolvedValue('HeadlessChrome/148'),
      on: jest.fn(),
    };
    require('../launchOrConnect').mockReturnValue(Promise.resolve(browser));
    ({ cofactsBotFetch } = require('../cofactsBotFetch'));
  });

  it('reads the served document without opening a browser page', async () => {
    const html = servedHtml({
      videoId: ID,
      title: '標題',
      shortDescription: ' About it\n',
    });
    serve(html);
    const result = await require('../scrape')(WATCH);

    expect(result).toMatchObject({
      canonical: WATCH,
      title: '標題',
      summary: 'About it',
      topImageUrl: `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`,
      html,
      status: 200,
    });
    expect(cofactsBotFetch).toHaveBeenCalledWith(WATCH, {
      headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' },
    });
    expect(browser.newPage).not.toHaveBeenCalled();
  });

  it('accepts an empty description and keeps the Shorts canonical', async () => {
    serve(servedHtml({ videoId: ID, title: 'Title', shortDescription: '' }));
    const url = `https://www.youtube.com/shorts/${ID}`;
    const result = await require('../scrape')(`${url}?si=x`);

    expect(result.summary).toBe('');
    expect(result.canonical).toBe(url);
    expect(browser.newPage).not.toHaveBeenCalled();
  });

  const complete = { videoId: ID, title: 'Title', shortDescription: 'About' };
  it.each([
    ['lacks the title', { ...complete, title: undefined }, 200],
    [
      'lacks the description',
      { ...complete, shortDescription: undefined },
      200,
    ],
    ['is about another video', { ...complete, videoId: 'CC-Eg2vK5gw' }, 200],
    ['is an error page', complete, 429],
  ])('uses the browser when the document %s', async (_, details, status) => {
    serve(servedHtml(details), status);
    expect((await require('../scrape')(WATCH)).title).toBe('Rendered');
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  describe('when the browser gets a response', () => {
    const mainFrame = {};
    // Emits the responses while loading, then times out: page.goto() rejects
    // and never returns the page's response.
    const respondThenTimeOut = responses => {
      const { TimeoutError } = require('puppeteer');
      page.mainFrame = () => mainFrame;
      page.goto.mockImplementation(async () => {
        const [, onResponse] = page.on.mock.calls.find(
          ([event]) => event === 'response'
        );
        responses.forEach(([status, frame = mainFrame, isNavigation = true]) =>
          onResponse({
            status: () => status,
            frame: () => frame,
            request: () => ({ isNavigationRequest: () => isNavigation }),
          })
        );
        throw new TimeoutError('5000 ms exceeded');
      });
    };

    beforeEach(() => serve('Too many requests', 429));

    it('fails on an error page, even one that never finishes loading', async () => {
      respondThenTimeOut([[302], [429]]);
      const error = await require('../scrape')(WATCH).catch(e => e);
      expect(error.message).toContain('429');
      expect(error.status).toBe(429);
      expect(page.close).toHaveBeenCalledTimes(1);
    });

    it('ignores errors of frames and other resources', async () => {
      respondThenTimeOut([[200], [403, {}], [404, mainFrame, false]]);
      expect((await require('../scrape')(WATCH)).title).toBe('Rendered');
    });
  });

  it('does not go on to the browser when the fetch is cancelled', async () => {
    const controller = new global.AbortController();
    const { signal } = controller;
    cofactsBotFetch.mockImplementation(async () => {
      controller.abort();
      throw new Error('The user aborted a request.');
    });
    await expect(
      require('../scrape')(WATCH, { signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(cofactsBotFetch.mock.calls[0][1].signal).toBe(signal);
    expect(browser.newPage).not.toHaveBeenCalled();
  });

  it('uses the browser when the document cannot be fetched', async () => {
    cofactsBotFetch.mockRejectedValue(new Error('timeout'));
    expect((await require('../scrape')(WATCH)).title).toBe('Rendered');
  });

  describe('logs', () => {
    const login = {
      status: 'LOGIN_REQUIRED',
      reason: '登入帳戶以確認你不是機器人',
    };
    const botChecked = videoDetails =>
      `<script>var ytInitialPlayerResponse = ${JSON.stringify({
        playabilityStatus: login,
        videoDetails,
      })};</script>`;
    let info;
    const logged = () =>
      info.mock.calls
        .filter(([label]) => label === '[scrape] served YouTube page')
        .map(([, json]) => JSON.parse(json));

    beforeEach(() => {
      info = jest.spyOn(console, 'info').mockImplementation(() => {});
    });
    afterEach(() => info.mockRestore());

    it('the HTTP status when rate limited', async () => {
      serve('Too many requests', 429);
      await require('../scrape')(WATCH);
      expect(logged()).toEqual([
        { url: WATCH, fallback: true, httpStatus: 429 },
      ]);
    });

    it('the bot check and the missing fields', async () => {
      serve(botChecked({ videoId: ID }));
      await require('../scrape')(WATCH);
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

    it('an empty description, and nothing for a complete page', async () => {
      serve(servedHtml({ ...complete, shortDescription: '' }));
      await require('../scrape')(WATCH);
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

      info.mockClear();
      serve(servedHtml(complete));
      await require('../scrape')(WATCH);
      expect(logged()).toEqual([]);
    });
  });

  it('does not fetch other pages itself', async () => {
    await require('../scrape')('https://www.youtube.com/@YouTube');
    expect(cofactsBotFetch).not.toHaveBeenCalled();
    expect(browser.newPage).toHaveBeenCalledTimes(1);
  });
});

describe('scrape backend lifecycle', () => {
  const ORIGINAL_ENV = process.env;
  let launchOrConnect;
  let mockBrowser;

  function buildMockBrowser() {
    return {
      newPage: jest.fn().mockResolvedValue({
        setRequestInterception: jest.fn().mockResolvedValue(),
        setUserAgent: jest.fn().mockResolvedValue(),
        setBypassCSP: jest.fn().mockResolvedValue(),
        setExtraHTTPHeaders: jest.fn().mockResolvedValue(),
        on: jest.fn(),
        goto: jest.fn().mockResolvedValue({
          headers: () => ({ 'content-type': 'text/html' }),
          status: () => 200,
        }),
        content: jest.fn().mockResolvedValue('<html><body></body></html>'),
        setJavaScriptEnabled: jest.fn().mockResolvedValue(),
        reload: jest.fn().mockResolvedValue(),
        setContent: jest.fn().mockResolvedValue(),
        waitForNavigation: jest.fn().mockResolvedValue(),
        evaluate: jest
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce('https://canonical.test/')
          .mockResolvedValueOnce('https://image.test/img.jpg')
          .mockResolvedValueOnce({ title: 'T', textContent: 'Body' }),
        close: jest.fn().mockResolvedValue(),
      }),
      userAgent: jest
        .fn()
        .mockResolvedValue(
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/148.0.0.0 Safari/537.36'
        ),
      on: jest.fn(),
    };
  }

  function getDisconnectHandler(browser) {
    const call = browser.on.mock.calls.find(
      ([event]) => event === 'disconnected'
    );
    return call && call[1];
  }

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.BROWSER_BACKEND;
    delete process.env.SCRAPE_BLOCK_RESOURCES;
    mockBrowser = buildMockBrowser();
    launchOrConnect = require('../launchOrConnect');
    launchOrConnect.mockReturnValue(Promise.resolve(mockBrowser));
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('eagerly launches at module load when BROWSER_BACKEND is local (default)', () => {
    require('../scrape');
    expect(launchOrConnect).toHaveBeenCalledTimes(1);
  });

  it('does not launch at module load when BROWSER_BACKEND=cloudflare', () => {
    process.env.BROWSER_BACKEND = 'cloudflare';
    require('../scrape');
    expect(launchOrConnect).not.toHaveBeenCalled();
  });

  it('lazily connects on first scrape() when BROWSER_BACKEND=cloudflare', async () => {
    process.env.BROWSER_BACKEND = 'cloudflare';
    const scrape = require('../scrape');
    expect(launchOrConnect).not.toHaveBeenCalled();

    await scrape('https://example.test/');
    expect(launchOrConnect).toHaveBeenCalledTimes(1);
  });

  it('does not reconnect on disconnect when BROWSER_BACKEND=cloudflare', async () => {
    process.env.BROWSER_BACKEND = 'cloudflare';
    const scrape = require('../scrape');
    await scrape('https://example.test/');
    expect(launchOrConnect).toHaveBeenCalledTimes(1);

    const disconnect = getDisconnectHandler(mockBrowser);
    expect(disconnect).toBeDefined();
    disconnect();

    expect(launchOrConnect).toHaveBeenCalledTimes(1);
    expect(scrape.getBrowserPromise()).toBeUndefined();
  });

  it('reconnects on demand after cloudflare disconnect', async () => {
    process.env.BROWSER_BACKEND = 'cloudflare';
    const scrape = require('../scrape');
    await scrape('https://example.test/');

    getDisconnectHandler(mockBrowser)();
    expect(scrape.getBrowserPromise()).toBeUndefined();

    mockBrowser = buildMockBrowser();
    launchOrConnect.mockReturnValue(Promise.resolve(mockBrowser));

    await scrape('https://example.test/');
    expect(launchOrConnect).toHaveBeenCalledTimes(2);
  });

  it('reconnects immediately on disconnect when BROWSER_BACKEND=local', async () => {
    const scrape = require('../scrape');
    await scrape('https://example.test/');
    expect(launchOrConnect).toHaveBeenCalledTimes(1);

    getDisconnectHandler(mockBrowser)();

    expect(launchOrConnect).toHaveBeenCalledTimes(2);
  });
});
