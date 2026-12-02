const http = require('http');
const https = require('https');
// Real requests to a local server; src/lib/__mocks__/node-fetch.js would replace it.
const fetch = jest.requireActual('node-fetch/lib/index.js');
const {
  isPublicAddress,
  assertPublicUrl,
  assertPublicDestination,
  createSafeAgents,
  installGlobalAgents,
  isUrlNotAllowedError,
} = require('../safeUrl');
const {
  ResolveError: ResolveErrorEnum,
  // eslint-disable-next-line node/no-unpublished-require
} = require('../resolve_error_pb');

// isPublicAddress is our own copy of request-filtering-agent's rules, for Puppeteer.
describe('isPublicAddress', () => {
  it.each([
    '8.8.8.8',
    '172.32.0.1', // just outside 172.16.0.0/12
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8', // IPv4-mapped public address
  ])('allows %s', address => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata
    '100.64.0.1', // carrier-grade NAT
    '0.0.0.0',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd00:ec2::254', // AWS metadata over IPv6
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1', // IPv4-mapped 127.0.0.1 in hex
    '::127.0.0.1', // IPv4-compatible
    '::7f00:1', // IPv4-compatible in hex
    '64:ff9b::7f00:1', // NAT64
    '2002:7f00:1::', // 6to4
    '2001::1', // Teredo
    '100::1', // discard-only, outside 2000::/3
    'not-an-ip',
  ])('rejects %s', address => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe('assertPublicUrl', () => {
  it.each([
    'https://example.com/a',
    'http://8.8.8.8/',
    'http://[2001:4860:4860::8888]/',
  ])('allows %s', url => {
    expect(assertPublicUrl(url)).toBeInstanceOf(URL);
  });

  it.each([
    'file:///etc/passwd',
    'ftp://example.com/',
    'http://localhost:4000/',
    'http://LOCALHOST../',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://127.0.0.1/',
    'http://2130706433/', // decimal 127.0.0.1
    'http://0x7f.1/', // hex 127.0.0.1
    'http://[::ffff:7f00:1]/',
  ])('blocks %s', url => {
    expect(() => assertPublicUrl(url)).toThrow(
      expect.objectContaining({ returnedError: ResolveErrorEnum.BLOCKED_URL })
    );
  });

  it('reports an unparsable URL as INVALID_URL', () => {
    expect(() => assertPublicUrl('http://')).toThrow(
      expect.objectContaining({ returnedError: ResolveErrorEnum.INVALID_URL })
    );
  });
});

describe('assertPublicDestination', () => {
  const lookup = jest.fn(async hostname => {
    const addresses = {
      'public.test': ['93.184.216.34'],
      'mixed.test': ['93.184.216.34', '10.0.0.1'],
    }[hostname];
    if (!addresses) throw new Error('getaddrinfo ENOTFOUND');
    return addresses.map(address => ({ address, family: 4 }));
  });

  it('allows a hostname that only resolves to public addresses', async () => {
    await expect(
      assertPublicDestination('https://public.test/', { lookup })
    ).resolves.toBeUndefined();
  });

  it('blocks a hostname if any address is not public', async () => {
    await expect(
      assertPublicDestination('https://mixed.test/', { lookup })
    ).rejects.toMatchObject({ returnedError: ResolveErrorEnum.BLOCKED_URL });
  });

  it('reports a failed lookup as NAME_NOT_RESOLVED', async () => {
    await expect(
      assertPublicDestination('https://nx.test/', { lookup })
    ).rejects.toMatchObject({
      returnedError: ResolveErrorEnum.NAME_NOT_RESOLVED,
    });
  });

  it('reuses lookups in the cache', async () => {
    const cache = new Map();
    lookup.mockClear();
    await assertPublicDestination('https://public.test/a', { lookup, cache });
    await assertPublicDestination('https://public.test/b', { lookup, cache });
    expect(lookup).toHaveBeenCalledTimes(1);
  });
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
