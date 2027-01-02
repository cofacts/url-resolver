jest.mock('../../lib/resolveFacebookUrl', () => ({
  ...jest.requireActual('../../lib/resolveFacebookUrl'),
  resolveFacebookUrl: jest.fn(),
}));
jest.mock('../../lib/facebookEmbed', () => ({
  ...jest.requireActual('../../lib/facebookEmbed'),
  readFacebookEmbed: jest.fn(),
}));
const { resolveFacebookUrl } = require('../../lib/resolveFacebookUrl');
const { readFacebookEmbed } = require('../../lib/facebookEmbed');
jest.mock('../../lib/youtube', () => ({
  ...jest.requireActual('../../lib/youtube'),
  readYouTubeTitle: jest.fn(),
}));
const { readYouTubeTitle } = require('../../lib/youtube');
jest.mock('../../lib/unshorten');
jest.mock('../../lib/normalize');
jest.mock('../../lib/fetchAndParseMeta');
jest.mock('../../lib/scrape');
jest.mock('../../lib/safeUrl', () => ({
  ...jest.requireActual('../../lib/safeUrl'),
  assertHttpUrl: jest.fn(),
}));

const ScrapeResult = require('../../lib/ScrapeResult');
const unshorten = require('../../lib/unshorten');
const normalize = require('../../lib/normalize');
const fetchAndParseMeta = require('../../lib/fetchAndParseMeta');

const scrape = require('../../lib/scrape');
const { resolveUrls } = require('../resolveUrls');
const ResolveError = require('../../lib/ResolveError');
const {
  ResolveError: ResolveErrorEnum,
  // eslint-disable-next-line node/no-unpublished-require
} = require('../../lib/resolve_error_pb');

describe('resolveUrls', () => {
  it('reports the browser error, not UNKNOWN_UNFURL_ERROR, when both stages fail', async () => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    fetchAndParseMeta.mockRejectedValue(
      new ResolveError(ResolveErrorEnum.UNKNOWN_UNFURL_ERROR)
    );
    scrape.mockRejectedValue(
      new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR)
    );
    const call = {
      request: { urls: ['https://example.test/'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    await resolveUrls(call);
    expect(call.write.mock.calls[0][0].error).toBe(
      ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR
    );
    expect(call.write.mock.calls[0][0].successfully_resolved).toBeUndefined();
    expect(scrape).toHaveBeenCalledTimes(1);
  });
  afterEach(() => {
    normalize.mockClear();
    unshorten.mockClear();
    fetchAndParseMeta.mockClear();
    scrape.mockClear();
  });

  it('reports NOT_REACHABLE for a non-http URL without fetching it', async () => {
    const {
      assertHttpUrl,
      toBlockedResolveError,
    } = require('../../lib/safeUrl');
    normalize.mockImplementation(url => url);
    assertHttpUrl.mockImplementationOnce(() => {
      throw toBlockedResolveError(new Error('protocol file: is not allowed'));
    });
    const call = {
      request: { urls: ['file:///etc/passwd'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    await resolveUrls(call);
    expect(unshorten).not.toHaveBeenCalled();
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'file:///etc/passwd',
        error: ResolveErrorEnum.NOT_REACHABLE,
      })
    );
  });

  it('does not fall back to the browser when metadata fetching is blocked', async () => {
    const { toBlockedResolveError } = require('../../lib/safeUrl');
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    fetchAndParseMeta.mockRejectedValueOnce(
      toBlockedResolveError(new Error('resolves to non-public address'))
    );
    const call = {
      request: { urls: ['https://redirects-to-internal.test/'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    await resolveUrls(call);
    expect(scrape).not.toHaveBeenCalled();
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({ error: ResolveErrorEnum.NOT_REACHABLE })
    );
  });

  it('reports NOT_REACHABLE when a redirect leads to a non-http URL', async () => {
    const {
      assertHttpUrl,
      toBlockedResolveError,
    } = require('../../lib/safeUrl');
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async () => ({
      url: 'file:///etc/passwd',
      status: 302,
    }));
    assertHttpUrl
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw toBlockedResolveError(new Error('protocol file: is not allowed'));
      });
    const call = {
      request: { urls: ['https://redirects-to-file.test/'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    await resolveUrls(call);
    expect(assertHttpUrl).toHaveBeenLastCalledWith('file:///etc/passwd');
    expect(fetchAndParseMeta).not.toHaveBeenCalled();
    expect(scrape).not.toHaveBeenCalled();
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({ error: ResolveErrorEnum.NOT_REACHABLE })
    );
  });

  it('does not fall back to Facebook recovery when a redirect is blocked', async () => {
    const { toBlockedResolveError } = require('../../lib/safeUrl');
    normalize.mockImplementation(url => url);
    unshorten.mockRejectedValueOnce(
      toBlockedResolveError(new Error('resolves to non-public address'))
    );
    const url = 'https://l.facebook.com/l.php?u=http%3A%2F%2F127.0.0.1%2F';
    const call = { request: { urls: [url] }, write: jest.fn(), end: jest.fn() };
    await resolveUrls(call);
    expect(resolveFacebookUrl).not.toHaveBeenCalled();
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({ url, error: ResolveErrorEnum.NOT_REACHABLE })
    );
  });

  it('should resolve multiple valid urls', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    fetchAndParseMeta.mockImplementation(async url => scrape.getResult(url));

    const urls = [
      'some url with complete meta',
      'another url with complete meta',
      'the other url with complete meta',
    ];
    const call = {
      request: {
        urls,
      },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(normalize).toHaveBeenCalledTimes(urls.length);
        expect(unshorten).toHaveBeenCalledTimes(urls.length);
        expect(fetchAndParseMeta).toHaveBeenCalledTimes(urls.length);
        expect(scrape).toHaveBeenCalledTimes(0); // No need to scrape
        expect(call.write).toHaveBeenCalledTimes(urls.length);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('falls back to puppeteer when fetchAndParseMeta rejects with a plain error', done => {
    // A metadata-fetch failure (bad status, wrong content-type, network
    // error) can be a bot-detection artifact a real browser gets past, so
    // this must NOT skip puppeteer — see the resolveGeneric comment.
    const badUrl = 'bad youtube url';
    const customErrorMsg = 'some error';

    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({
      url: `unshortened ${url}`,
      status: 200,
    }));
    fetchAndParseMeta.mockImplementation(url => {
      if (url === `unshortened ${badUrl}`) {
        return Promise.reject(new Error(customErrorMsg));
      }
      return Promise.resolve(scrape.getResult(url));
    });
    scrape.mockImplementation(async url => scrape.getResult(url));

    const urls = ['some youtube url', badUrl, 'the other youtube url'];
    const call = {
      request: {
        urls,
      },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(normalize).toHaveBeenCalledTimes(urls.length);
        expect(unshorten).toHaveBeenCalledTimes(urls.length);
        expect(fetchAndParseMeta).toHaveBeenCalledTimes(urls.length);
        // Only the failed URL needs the puppeteer fallback.
        expect(scrape).toHaveBeenCalledTimes(1);
        expect(scrape).toHaveBeenCalledWith(`unshortened ${badUrl}`, {
          signal: expect.any(global.AbortSignal),
        });
        expect(call.write).toHaveBeenCalledTimes(urls.length);

        // The URL still resolves successfully via puppeteer, despite the
        // metadata-fetch failure.
        expect(
          call.write.mock.calls.find(
            ([scrapResult]) => scrapResult.url === badUrl
          )
        ).toMatchInlineSnapshot(`
Array [
  Object {
    "canonical": "unshortened bad youtube url",
    "html": undefined,
    "status": undefined,
    "successfully_resolved": true,
    "summary": "s",
    "title": "t",
    "topImageUrl": "t",
    "top_image_url": "t",
    "url": "bad youtube url",
  },
]
`);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('should resolve multiple urls with some invalid ones and error type ResolveError', done => {
    const badUrl = 'bad youtube url';
    normalize.mockImplementation(url => `normalized ${url}`);
    unshorten.mockImplementation(async url => {
      if (url === `normalized ${badUrl}`) {
        throw new ResolveError(ResolveErrorEnum.NOT_REACHABLE);
      }

      return { url, status: 200 };
    });
    fetchAndParseMeta.mockImplementation(url =>
      Promise.resolve(scrape.getResult(url))
    );

    const urls = ['some youtube url', badUrl, 'the other youtube url'];
    const call = {
      request: {
        urls,
      },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(normalize).toHaveBeenCalledTimes(urls.length);
        expect(unshorten).toHaveBeenCalledTimes(urls.length);
        expect(fetchAndParseMeta).toHaveBeenCalledTimes(
          urls.length - 1 /* skips not reachable error */
        );
        expect(call.write).toHaveBeenCalledTimes(urls.length);
        expect(scrape).toHaveBeenCalledTimes(0); // No need to scrape

        // Expect erros populated with ResolveErrorEnum.NOT_REACHABLE,
        // while canonical still showing normalized URL
        // Expect:
        // - "error" key exist with ResolveErrorEnum.NOT_REACHABLE
        // - canonical URL is still updated by normalize()
        expect(
          call.write.mock.calls.find(
            ([scrapResult]) => scrapResult.url === badUrl
          )
        ).toMatchInlineSnapshot(`
Array [
  Object {
    "canonical": "normalized bad youtube url",
    "error": 3,
    "html": undefined,
    "status": undefined,
    "summary": undefined,
    "title": undefined,
    "topImageUrl": undefined,
    "url": "bad youtube url",
  },
]
`);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('should resolve multiple urls with incomplete meta', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));

    // fetchAndParseMeta returning an incomplete result, but with canonical
    fetchAndParseMeta.mockImplementation(() =>
      Promise.resolve(
        new ScrapeResult({ canonical: 'canonical from parseMeta' })
      )
    );

    const emptySummaryUrl = 'url that has no summary';
    const scrapFailUrl = 'url that triggers scrape fail';
    scrape.mockImplementation(async url => {
      switch (url) {
        case emptySummaryUrl:
          return { ...scrape.getResult(url), summary: undefined };
        case scrapFailUrl:
          throw new ResolveError(ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR);
        default:
          return scrape.getResult(url);
      }
    });

    const urls = ['some url', emptySummaryUrl, scrapFailUrl];
    const call = {
      request: {
        urls,
      },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(normalize).toHaveBeenCalledTimes(urls.length);
        expect(unshorten).toHaveBeenCalledTimes(urls.length);
        expect(fetchAndParseMeta).toHaveBeenCalledTimes(urls.length);
        expect(scrape).toHaveBeenCalledTimes(urls.length);
        expect(call.write).toHaveBeenCalledTimes(urls.length);

        expect(
          call.write.mock.calls.find(
            ([scrapResult]) => scrapResult.url === emptySummaryUrl
          )
        ).toMatchInlineSnapshot(`
Array [
  Object {
    "canonical": "canonical from parseMeta",
    "html": undefined,
    "status": undefined,
    "successfully_resolved": true,
    "summary": undefined,
    "title": "t",
    "topImageUrl": "t",
    "top_image_url": "t",
    "url": "url that has no summary",
  },
]
`);

        // Expects failed scrapResult still contain data fetched from
        // fetchAndParseMeta mock
        expect(
          call.write.mock.calls.find(
            ([scrapResult]) => scrapResult.url === scrapFailUrl
          )
        ).toMatchInlineSnapshot(`
Array [
  Object {
    "canonical": "canonical from parseMeta",
    "error": 6,
    "html": undefined,
    "status": undefined,
    "summary": undefined,
    "title": undefined,
    "topImageUrl": undefined,
    "url": "url that triggers scrape fail",
  },
]
`);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('caps concurrent scrape() at SCRAPE_MAX_CONCURRENCY without limiting fetchAndParseMeta', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));

    let fetchActive = 0;
    let fetchMax = 0;
    fetchAndParseMeta.mockImplementation(async () => {
      fetchActive++;
      if (fetchActive > fetchMax) fetchMax = fetchActive;
      await new Promise(r => setImmediate(r));
      fetchActive--;
      return new ScrapeResult({ canonical: 'partial' });
    });

    let scrapActive = 0;
    let scrapMax = 0;
    scrape.mockImplementation(async url => {
      scrapActive++;
      if (scrapActive > scrapMax) scrapMax = scrapActive;
      await new Promise(r => setImmediate(r));
      await new Promise(r => setImmediate(r));
      scrapActive--;
      return scrape.getResult(url);
    });

    const urls = ['u1', 'u2', 'u3', 'u4', 'u5'];
    const call = {
      request: { urls },
      write: jest.fn(),
      end: jest.fn(),
    };

    resolveUrls(call)
      .then(() => {
        expect(scrapMax).toBe(3);
        expect(fetchMax).toBe(urls.length);
        expect(scrape).toHaveBeenCalledTimes(urls.length);
        expect(call.write).toHaveBeenCalledTimes(urls.length);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('falls through to puppeteer when the generic parseMeta result is incomplete', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    fetchAndParseMeta.mockImplementation(
      async () => new ScrapeResult({ canonical: 'canonical from parseMeta' })
    );
    scrape.mockImplementation(async url => scrape.getResult(url));

    const call = {
      request: { urls: ['generic-incomplete'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(scrape).toHaveBeenCalledTimes(1);
        const written = call.write.mock.calls[0][0];
        expect(written.successfully_resolved).toBe(true);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('uses the shared metadata path for Threads', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    fetchAndParseMeta.mockImplementation(
      async url =>
        new ScrapeResult({
          canonical: url,
          title: '颱風今日動態',
          summary: '颱風今日動態：侵襲本島機率不足一成',
          topImageUrl: 'https://cdn.example/img.jpg',
          status: 200,
        })
    );

    const call = {
      request: {
        urls: ['https://www.threads.com/@nownews/post/DW72xFwE7p6'],
      },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(fetchAndParseMeta).toHaveBeenCalledTimes(1);
        expect(scrape).toHaveBeenCalledTimes(0);
        const written = call.write.mock.calls[0][0];
        expect(written.title).toBe('颱風今日動態');
        expect(written.successfully_resolved).toBe(true);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('skips puppeteer only when platform extraction reports 410 Gone', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    fetchAndParseMeta.mockImplementation(
      async url => new ScrapeResult({ canonical: url, status: 410 })
    );

    const call = {
      request: { urls: ['https://www.threads.com/@user/post/CODE'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(scrape).toHaveBeenCalledTimes(0);
        const written = call.write.mock.calls[0][0];
        expect(written.status).toBe(410);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('falls through to puppeteer on 403/5xx from platform extraction', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    fetchAndParseMeta.mockImplementation(
      // A CofactsBot-blocked or rate-limited GET (403/5xx) is not terminal:
      // a real browser may still succeed, so puppeteer must be tried.
      async url => new ScrapeResult({ canonical: url, status: 403 })
    );
    scrape.mockImplementation(async url => scrape.getResult(url));

    const call = {
      request: { urls: ['https://www.threads.com/@user/post/CODE'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(scrape).toHaveBeenCalledTimes(1);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('falls through to puppeteer when platform extraction throws (status unknown)', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    fetchAndParseMeta.mockImplementation(async () => {
      throw new ResolveError(ResolveErrorEnum.NOT_REACHABLE);
    });
    scrape.mockImplementation(async url => scrape.getResult(url));

    const call = {
      request: { urls: ['https://www.threads.com/@user/post/CODE2'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(scrape).toHaveBeenCalledTimes(1);
        done();
      })
      .catch(err => done.fail(err));
  });

  it('falls through to puppeteer on filtered Threads login metadata', done => {
    normalize.mockImplementation(url => url);
    unshorten.mockImplementation(async url => ({ url, status: 200 }));
    // Filtered metadata is incomplete and must allow browser fallback.
    fetchAndParseMeta.mockImplementation(
      async url =>
        new ScrapeResult({
          canonical: url,
          status: 200,
          title: undefined,
          summary: undefined,
          topImageUrl: undefined,
        })
    );

    scrape.mockImplementation(async url => scrape.getResult(url));
    const call = {
      request: { urls: ['https://www.threads.com/@user/post/CODE3'] },
      write: jest.fn(),
      end: jest.fn(),
    };
    resolveUrls(call)
      .then(() => {
        expect(scrape).toHaveBeenCalledTimes(1);
        done();
      })
      .catch(err => done.fail(err));
  });
});

describe('target resolution through resolveUrls', () => {
  const share = 'https://www.facebook.com/share/example/';
  const login =
    'https://www.facebook.com/login/?next=%2Fphoto.php%3Ffbid%3D123';
  const post = 'https://www.facebook.com/example/posts/456';
  const makeCall = url => ({
    request: { urls: [url] },
    write: jest.fn(),
    end: jest.fn(),
  });

  beforeEach(() => {
    normalize.mockReset().mockImplementation(url => url);
    unshorten.mockReset();
    resolveFacebookUrl.mockReset();
    readFacebookEmbed
      .mockReset()
      .mockResolvedValue({ unavailable: false, post: null });
    fetchAndParseMeta.mockReset().mockImplementation(
      async url =>
        new ScrapeResult({
          canonical: url,
          title: 'title',
          summary: 'summary',
          topImageUrl: 'image',
        })
    );
    scrape.mockReset().mockImplementation(async url => scrape.getResult(url));
  });

  it.each([share, 'https://bit.ly/example', 'https://fb.me/example'])(
    'recovers a Facebook target reached through %s',
    async input => {
      const normalized = input + '?normalized=1';
      normalize.mockReturnValue(normalized);
      unshorten.mockResolvedValue({ url: login, status: 200 });
      resolveFacebookUrl.mockResolvedValue(post);
      const call = makeCall(input);
      await resolveUrls(call);
      expect(unshorten).toHaveBeenCalledTimes(1);
      expect(unshorten).toHaveBeenCalledWith(normalized, {
        signal: expect.any(global.AbortSignal),
      });
      expect(resolveFacebookUrl).toHaveBeenCalledWith(login, normalized, {
        signal: expect.any(global.AbortSignal),
      });
      expect(fetchAndParseMeta).toHaveBeenCalledWith(post, {
        signal: expect.any(global.AbortSignal),
      });
      expect(scrape).not.toHaveBeenCalled();
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({
          url: input,
          canonical: post,
          successfully_resolved: true,
        })
      );
    }
  );

  it('uses non-Facebook redirect targets without Facebook recovery', async () => {
    const target = 'https://www.threads.com/@user/post/CODE';
    unshorten.mockResolvedValue({ url: target, status: 200 });
    const call = makeCall('https://example.com/short');
    await resolveUrls(call);
    expect(resolveFacebookUrl).not.toHaveBeenCalled();
    expect(fetchAndParseMeta).toHaveBeenCalledWith(target, {
      signal: expect.any(global.AbortSignal),
    });
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({
        canonical: target,
        successfully_resolved: true,
      })
    );
  });

  it('continues with the original short URL when Facebook recovery returns it', async () => {
    const input = 'https://bit.ly/example';
    unshorten.mockResolvedValue({ url: login, status: 200 });
    resolveFacebookUrl.mockResolvedValue(input);
    const call = makeCall(input);
    await resolveUrls(call);
    expect(resolveFacebookUrl).toHaveBeenCalledWith(login, input, {
      signal: expect.any(global.AbortSignal),
    });
    expect(fetchAndParseMeta).toHaveBeenCalledWith(input, {
      signal: expect.any(global.AbortSignal),
    });
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({
        canonical: input,
        successfully_resolved: true,
      })
    );
  });

  it('reports 410 when the page has no metadata and the embed is unavailable', async () => {
    unshorten.mockResolvedValue({ url: post, status: 200 });
    resolveFacebookUrl.mockResolvedValue(post);
    fetchAndParseMeta.mockResolvedValue(
      new ScrapeResult({ canonical: post, status: 200 })
    );
    readFacebookEmbed.mockResolvedValue({ unavailable: true, post: null });
    const call = makeCall(post);
    await resolveUrls(call);
    expect(readFacebookEmbed).toHaveBeenCalledWith(post, {
      signal: expect.any(global.AbortSignal),
    });
    expect(scrape).not.toHaveBeenCalled();
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({
        url: post,
        canonical: post,
        status: 410,
        successfully_resolved: true,
      })
    );
  });

  it('keeps partial page metadata when the embed is unavailable', async () => {
    unshorten.mockResolvedValue({ url: post, status: 200 });
    resolveFacebookUrl.mockResolvedValue(post);
    fetchAndParseMeta.mockResolvedValue(
      new ScrapeResult({
        canonical: post,
        title: 'Group | Facebook',
        status: 200,
      })
    );
    readFacebookEmbed.mockResolvedValue({ unavailable: true, post: null });
    const call = makeCall(post);
    await resolveUrls(call);
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Group | Facebook', status: 200 })
    );
  });

  it('uses the post read from the embed instead of scraping the login wall', async () => {
    const photo = 'https://www.facebook.com/photo/?fbid=1&set=gm.2';
    unshorten.mockResolvedValue({ url: photo, status: 200 });
    resolveFacebookUrl.mockResolvedValue(photo);
    fetchAndParseMeta.mockResolvedValue(
      new ScrapeResult({ canonical: photo, status: 200 })
    );
    readFacebookEmbed.mockResolvedValue({
      unavailable: false,
      post: new ScrapeResult({
        canonical: photo,
        title: 'author',
        summary: 'message',
        topImageUrl: 'image',
      }),
    });
    const call = makeCall(photo);
    await resolveUrls(call);
    expect(scrape).not.toHaveBeenCalled();
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'author',
        summary: 'message',
        top_image_url: 'image',
        status: 200,
        successfully_resolved: true,
      })
    );
  });

  it('fills only missing fields from the embed', async () => {
    unshorten.mockResolvedValue({ url: post, status: 200 });
    resolveFacebookUrl.mockResolvedValue(post);
    fetchAndParseMeta.mockResolvedValue(
      new ScrapeResult({
        canonical: post,
        title: 'OG title',
        summary: 'OG description',
        status: 200,
      })
    );
    readFacebookEmbed.mockResolvedValue({
      unavailable: false,
      post: new ScrapeResult({
        canonical: post,
        title: 'author',
        summary: '',
        topImageUrl: 'image',
      }),
    });
    const call = makeCall(post);
    await resolveUrls(call);
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'OG title',
        summary: 'OG description',
        top_image_url: 'image',
        status: 200,
      })
    );
  });

  it('does not check availability for complete or non-Facebook results', async () => {
    unshorten.mockResolvedValue({ url: post, status: 200 });
    resolveFacebookUrl.mockResolvedValue(post);
    await resolveUrls(makeCall(post));
    expect(readFacebookEmbed).not.toHaveBeenCalled();
  });

  it('reports NOT_REACHABLE for a failed non-Facebook redirect lookup', async () => {
    unshorten.mockRejectedValue(
      new ResolveError(ResolveErrorEnum.NOT_REACHABLE)
    );
    const call = makeCall('https://example.com/short');
    await resolveUrls(call);
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({
        error: ResolveErrorEnum.NOT_REACHABLE,
      })
    );
    expect(fetchAndParseMeta).not.toHaveBeenCalled();
    expect(scrape).not.toHaveBeenCalled();
    expect(resolveFacebookUrl).not.toHaveBeenCalled();
  });

  it('continues metadata but not browser fallback for Facebook when unshorten fails', async () => {
    unshorten.mockRejectedValue(
      new ResolveError(ResolveErrorEnum.NOT_REACHABLE)
    );
    resolveFacebookUrl.mockResolvedValue(share);
    fetchAndParseMeta.mockResolvedValue(new ScrapeResult({ canonical: share }));
    const call = makeCall(share);
    await resolveUrls(call);
    expect(resolveFacebookUrl).toHaveBeenCalledWith(share, share, {
      signal: expect.any(global.AbortSignal),
    });
    expect(fetchAndParseMeta).toHaveBeenCalledWith(share, {
      signal: expect.any(global.AbortSignal),
    });
    expect(readFacebookEmbed).toHaveBeenCalledWith(share, {
      signal: expect.any(global.AbortSignal),
    });
    expect(scrape).not.toHaveBeenCalled();
    expect(call.write).toHaveBeenCalledWith(
      expect.objectContaining({
        successfully_resolved: true,
      })
    );
  });

  describe('YouTube', () => {
    const video = 'https://www.youtube.com/watch?v=CC-Eg2vK5gw';
    const short = 'https://www.youtube.com/shorts/WcKRv6YUHd0';
    const placeholderPage = () =>
      new ScrapeResult({
        canonical: video,
        title: ' - YouTube',
        status: 200,
      });

    beforeEach(() => {
      unshorten.mockResolvedValue({ url: video, status: 200 });
      readYouTubeTitle.mockReset().mockResolvedValue('oEmbed title');
      scrape.mockResolvedValue(
        new ScrapeResult({
          canonical: video,
          title: 'Page title - YouTube',
          summary: 'Video description',
          topImageUrl: 'https://i.ytimg.com/vi/CC-Eg2vK5gw/hqdefault.jpg',
        })
      );
    });

    it('takes the oEmbed title and the scraped description', async () => {
      fetchAndParseMeta.mockResolvedValue(placeholderPage());
      const call = makeCall('https://youtu.be/CC-Eg2vK5gw');
      await resolveUrls(call);
      expect(readYouTubeTitle).toHaveBeenCalledWith('CC-Eg2vK5gw', {
        signal: expect.any(global.AbortSignal),
      });
      expect(scrape).toHaveBeenCalledWith(video, {
        signal: expect.any(global.AbortSignal),
      });
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'oEmbed title',
          summary: 'Video description',
          top_image_url: 'https://i.ytimg.com/vi/CC-Eg2vK5gw/hqdefault.jpg',
          successfully_resolved: true,
        })
      );
    });

    it('keeps the oEmbed title when the scrape of a degraded page fails', async () => {
      fetchAndParseMeta.mockResolvedValue(placeholderPage());
      scrape.mockRejectedValue(new Error('timeout'));
      const call = makeCall(video);
      await resolveUrls(call);
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'oEmbed title',
          summary: '',
          top_image_url: 'https://i.ytimg.com/vi/CC-Eg2vK5gw/hqdefault.jpg',
          successfully_resolved: true,
        })
      );
    });

    it('reports the status of an error page over that of the metadata', async () => {
      fetchAndParseMeta.mockResolvedValue(
        Object.assign(placeholderPage(), { status: 200 })
      );
      scrape.mockRejectedValue(
        Object.assign(new Error('YouTube responded with 429'), { status: 429 })
      );
      const call = makeCall(video);
      await resolveUrls(call);
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'oEmbed title',
          summary: '',
          status: 429,
          successfully_resolved: true,
        })
      );
    });

    it('opens a short link to a YouTube Music track as the video', async () => {
      unshorten.mockResolvedValue({
        url: 'https://music.youtube.com/watch?v=CC-Eg2vK5gw&si=x',
        status: 200,
      });
      fetchAndParseMeta.mockResolvedValue(placeholderPage());
      await resolveUrls(makeCall('https://bit.ly/song'));
      expect(fetchAndParseMeta).toHaveBeenCalledWith(video, {
        signal: expect.any(global.AbortSignal),
      });
      expect(scrape).toHaveBeenCalledWith(video, {
        signal: expect.any(global.AbortSignal),
      });
    });

    it('keeps the page title when oEmbed fails', async () => {
      readYouTubeTitle.mockResolvedValue(null);
      fetchAndParseMeta.mockResolvedValue(placeholderPage());
      const call = makeCall(video);
      await resolveUrls(call);
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Page title - YouTube' })
      );
    });

    it('keeps a short scraped title over the longer placeholder', async () => {
      readYouTubeTitle.mockResolvedValue(null);
      fetchAndParseMeta.mockResolvedValue(placeholderPage());
      scrape.mockResolvedValue(
        new ScrapeResult({ canonical: video, title: '晚安', summary: 'd' })
      );
      const call = makeCall(video);
      await resolveUrls(call);
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({ title: '晚安', successfully_resolved: true })
      );
    });

    it('accepts an oEmbed title that reads like the placeholder', async () => {
      readYouTubeTitle.mockResolvedValue('YouTube');
      fetchAndParseMeta.mockResolvedValue(placeholderPage());
      const call = makeCall(video);
      await resolveUrls(call);
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'YouTube',
          successfully_resolved: true,
        })
      );
    });

    it('reports a failure when no title names the video', async () => {
      readYouTubeTitle.mockResolvedValue(null);
      fetchAndParseMeta.mockResolvedValue(placeholderPage());
      scrape.mockResolvedValue(
        new ScrapeResult({ canonical: video, title: ' - YouTube', summary: '' })
      );
      const call = makeCall(video);
      await resolveUrls(call);
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({
          error: ResolveErrorEnum.UNKNOWN_SCRAPE_ERROR,
        })
      );
    });

    it('does not scrape a video whose page was read', async () => {
      fetchAndParseMeta.mockResolvedValue(
        new ScrapeResult({
          canonical: video,
          title: 'Served title',
          summary: '',
          topImageUrl: 'https://i.ytimg.com/vi/CC-Eg2vK5gw/hqdefault.jpg',
          status: 200,
        })
      );
      const call = makeCall(video);
      await resolveUrls(call);
      expect(scrape).not.toHaveBeenCalled();
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'oEmbed title',
          summary: '',
          status: 200,
          successfully_resolved: true,
        })
      );
    });

    it('scrapes a Short whose description is missing', async () => {
      unshorten.mockResolvedValue({ url: short, status: 200 });
      fetchAndParseMeta.mockResolvedValue(
        new ScrapeResult({
          canonical: short,
          title: 'Short title',
          topImageUrl: 'image',
          status: 200,
        })
      );
      scrape.mockResolvedValue(
        new ScrapeResult({ canonical: short, title: 't', summary: '' })
      );
      const call = makeCall(short);
      await resolveUrls(call);
      expect(readYouTubeTitle).toHaveBeenCalledWith('WcKRv6YUHd0', {
        signal: expect.any(global.AbortSignal),
      });
      expect(scrape).toHaveBeenCalledWith(short, {
        signal: expect.any(global.AbortSignal),
      });
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'oEmbed title', summary: '' })
      );
    });

    it("keeps a Short's title when the scrape fails", async () => {
      unshorten.mockResolvedValue({ url: short, status: 200 });
      readYouTubeTitle.mockResolvedValue(null);
      fetchAndParseMeta.mockResolvedValue(
        new ScrapeResult({
          canonical: short,
          title: 'Short title',
          topImageUrl: 'https://i.ytimg.com/vi/WcKRv6YUHd0/oar2.jpg',
          status: 200,
        })
      );
      scrape.mockRejectedValue(new Error('timeout'));
      const call = makeCall(short);
      await resolveUrls(call);
      expect(call.write).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Short title',
          summary: '',
          top_image_url: 'https://i.ytimg.com/vi/WcKRv6YUHd0/hqdefault.jpg',
          successfully_resolved: true,
        })
      );
    });

    it('leaves other hosts and YouTube playlists alone', async () => {
      for (const page of [
        'https://example.com/a',
        'https://www.youtube.com/playlist?list=PL1',
      ]) {
        unshorten.mockResolvedValue({ url: page, status: 200 });
        await resolveUrls(makeCall(page));
      }
      expect(readYouTubeTitle).not.toHaveBeenCalled();
      expect(scrape).not.toHaveBeenCalled();
    });
  });
});

describe('cancellation handling', () => {
  const EventEmitter = require('events');

  function makeCancellableCall(urls, { cancelled = false } = {}) {
    const call = new EventEmitter();
    call.request = { urls };
    call.cancelled = cancelled;
    call.write = jest.fn();
    call.end = jest.fn();
    call.cancel = () => {
      call.cancelled = true;
      call.emit('cancelled', 'cancelled');
    };
    return call;
  }

  beforeEach(() => {
    normalize.mockReset().mockImplementation(url => url);
    unshorten.mockReset().mockImplementation(async url => ({
      url,
      status: 200,
    }));
    resolveFacebookUrl.mockReset().mockImplementation(async url => url);
    readFacebookEmbed
      .mockReset()
      .mockResolvedValue({ unavailable: false, post: null });
    readYouTubeTitle.mockReset().mockResolvedValue('oEmbed title');
    fetchAndParseMeta
      .mockReset()
      .mockImplementation(async url => new ScrapeResult({ canonical: url }));
    scrape.mockReset().mockImplementation(async url => scrape.getResult(url));
  });

  it('skips all work when the call is already cancelled', async () => {
    const call = makeCancellableCall(['https://example.test/1'], {
      cancelled: true,
    });
    await resolveUrls(call);

    expect(unshorten).not.toHaveBeenCalled();
    expect(fetchAndParseMeta).not.toHaveBeenCalled();
    expect(scrape).not.toHaveBeenCalled();
    expect(call.write).not.toHaveBeenCalled();
    expect(call.end).not.toHaveBeenCalled();
    expect(call.listenerCount('cancelled')).toBe(0);
  });

  it('aborts in-flight scrapes, skips queued URLs, and stops writing on cancellation', async () => {
    const receivedSignals = [];
    const resolvers = [];
    scrape.mockImplementation(
      (url, { signal }) =>
        new Promise(resolve => {
          receivedSignals.push(signal);
          resolvers.push(() => resolve(scrape.getResult(url)));
        })
    );

    const call = makeCancellableCall(['u1', 'u2', 'u3', 'u4', 'u5']);
    const done = resolveUrls(call);

    // Wait until the 3 concurrency slots are filled.
    for (let i = 0; i < 10 && receivedSignals.length < 3; i++) {
      await new Promise(r => setImmediate(r));
    }
    expect(scrape).toHaveBeenCalledTimes(3);

    call.cancel();
    expect(receivedSignals.every(s => s.aborted)).toBe(true);

    // Release the in-flight scrapes so queued p-limit callbacks execute.
    resolvers.forEach(fn => fn());
    await done;

    // Queued URLs u4 and u5 must never start scraping.
    expect(scrape).toHaveBeenCalledTimes(3);
    expect(call.write).not.toHaveBeenCalled();
    expect(call.end).not.toHaveBeenCalled();
    expect(call.listenerCount('cancelled')).toBe(0);
  });

  it('does not fall back to scrape or write when cancelled during fetchAndParseMeta', async () => {
    let seenSignal;
    let rejectFetch;
    fetchAndParseMeta.mockImplementation(
      (url, { signal }) =>
        new Promise((_, reject) => {
          seenSignal = signal;
          rejectFetch = reject;
        })
    );

    const call = makeCancellableCall(['https://example.test/slow']);
    const done = resolveUrls(call);

    await new Promise(r => setImmediate(r));
    call.cancel();
    expect(seenSignal.aborted).toBe(true);
    rejectFetch(new Error('aborted'));
    await done;

    expect(scrape).not.toHaveBeenCalled();
    expect(call.write).not.toHaveBeenCalled();
    expect(call.end).not.toHaveBeenCalled();
  });

  it('does not fall back to Facebook recovery or write when cancelled during unshorten', async () => {
    let rejectUnshorten;
    unshorten.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectUnshorten = reject;
        })
    );

    const call = makeCancellableCall([
      'https://www.facebook.com/share/example/',
    ]);
    const done = resolveUrls(call);

    await new Promise(r => setImmediate(r));
    call.cancel();
    rejectUnshorten(new Error('aborted'));
    await done;

    expect(resolveFacebookUrl).not.toHaveBeenCalled();
    expect(fetchAndParseMeta).not.toHaveBeenCalled();
    expect(call.write).not.toHaveBeenCalled();
    expect(call.end).not.toHaveBeenCalled();
  });

  it('passes signal to YouTube helpers and skips write/error when cancelled', async () => {
    const video = 'https://www.youtube.com/watch?v=CC-Eg2vK5gw';
    let titleSignal;
    let scrapeSignal;
    let resolveScrape;
    readYouTubeTitle.mockImplementation(async (id, { signal }) => {
      titleSignal = signal;
      return null;
    });
    scrape.mockImplementation(
      (url, { signal }) =>
        new Promise(resolve => {
          scrapeSignal = signal;
          resolveScrape = resolve;
        })
    );

    const call = makeCancellableCall([video]);
    const done = resolveUrls(call);

    for (let i = 0; i < 10 && !scrapeSignal; i++) {
      await new Promise(r => setImmediate(r));
    }
    call.cancel();
    expect(titleSignal.aborted).toBe(true);
    expect(scrapeSignal.aborted).toBe(true);
    resolveScrape(null);
    await done;

    expect(call.write).not.toHaveBeenCalled();
    expect(call.end).not.toHaveBeenCalled();
  });

  it('passes signal to readFacebookEmbed and skips write when cancelled', async () => {
    const post = 'https://www.facebook.com/example/posts/456';
    let embedSignal;
    let resolveEmbed;
    readFacebookEmbed.mockImplementation(
      (url, { signal }) =>
        new Promise(resolve => {
          embedSignal = signal;
          resolveEmbed = resolve;
        })
    );

    const call = makeCancellableCall([post]);
    const done = resolveUrls(call);

    for (let i = 0; i < 10 && !embedSignal; i++) {
      await new Promise(r => setImmediate(r));
    }
    call.cancel();
    expect(embedSignal.aborted).toBe(true);
    resolveEmbed({ unavailable: true, post: null });
    await done;

    expect(call.write).not.toHaveBeenCalled();
    expect(call.end).not.toHaveBeenCalled();
  });
});
