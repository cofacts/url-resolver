const http = require('http');
const https = require('https');
// Real requests to a local server; src/lib/__mocks__/node-fetch.js would replace it.
const fetch = jest.requireActual('node-fetch/lib/index.js');
const {
  assertHttpUrl,
  createSafeAgents,
  installGlobalAgents,
  isUrlNotAllowedError,
} = require('../safeUrl');
const {
  ResolveError: ResolveErrorEnum,
  // eslint-disable-next-line node/no-unpublished-require
} = require('../resolve_error_pb');

describe('assertHttpUrl', () => {
  it('allows http and https', () => {
    expect(() => assertHttpUrl('https://example.com/')).not.toThrow();
    expect(() => assertHttpUrl('http://example.com/')).not.toThrow();
  });

  it.each(['file:///etc/passwd', 'ftp://example.com/', 'data:text/html,hi'])(
    'blocks %s',
    url => {
      expect(() => assertHttpUrl(url)).toThrow(
        expect.objectContaining({
          returnedError: ResolveErrorEnum.NOT_REACHABLE,
          code: 'ERR_URL_NOT_ALLOWED',
        })
      );
    }
  );
});

describe('agents', () => {
  let server;
  let port;
  const requestedPaths = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      requestedPaths.push(req.url);
      const to = new URL(req.url, 'http://x').searchParams.get('to');
      if (to) {
        res.writeHead(302, { Location: to });
        return res.end();
      }
      res.end('ok');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  afterAll(() => new Promise(resolve => server.close(resolve)));
  beforeEach(() => {
    requestedPaths.length = 0;
  });

  it('refuse loopback by default with an error isUrlNotAllowedError() recognizes', async () => {
    const error = await fetch(`http://127.0.0.1:${port}/`, {
      agent: createSafeAgents().agent,
    }).catch(e => e);
    expect(isUrlNotAllowedError(error)).toBe(true);
    expect(requestedPaths).toEqual([]);
  });

  it('check every redirect hop', async () => {
    // Treat the test server's 127.0.0.1 as public; 127.0.0.2 stays blocked.
    const { agent } = createSafeAgents({
      filter: address => address === '127.0.0.1',
    });
    const to = encodeURIComponent(`http://127.0.0.2:${port}/secret`);
    const error = await fetch(`http://127.0.0.1:${port}/r?to=${to}`, {
      agent,
    }).catch(e => e);
    expect(error.message).toMatch(/is not allowed/);
    expect(requestedPaths).toEqual([`/r?to=${to}`]);
  });

  it('installGlobalAgents() covers requests made without an agent', async () => {
    const original = [http.globalAgent, https.globalAgent];
    try {
      installGlobalAgents();
      const error = await fetch(`http://127.0.0.1:${port}/`).catch(e => e);
      expect(isUrlNotAllowedError(error)).toBe(true);
      expect(requestedPaths).toEqual([]);
    } finally {
      [http.globalAgent, https.globalAgent] = original;
    }
  });
});
