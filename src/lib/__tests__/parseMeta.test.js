jest.mock('unfurl.js');
const { unfurl } = require('unfurl.js');
const parseMeta = require('../parseMeta');
const ResolveError = require('../ResolveError');
const { META_MAP } = require('../__fixtures__/parseMeta');

describe('parseMeta', () => {
  afterEach(() => {
    unfurl.mockClear();
  });

  it('emits ResolveError', () => {
    unfurl.mockImplementationOnce(() => Promise.reject('Some error'));

    expect(parseMeta('some url')).rejects.toThrow(ResolveError);
    expect(unfurl).toHaveBeenCalledTimes(1);
  });

  // e.g. node-fetch's FetchError, which copies `code` from the agent's error
  const blockedError = () => {
    const { UrlNotAllowedError } = require('../safeUrl');
    return Object.assign(new Error('request failed'), {
      code: new UrlNotAllowedError('').code,
    });
  };

  it('reports NOT_REACHABLE when the page itself is refused for its destination', async () => {
    const {
      ResolveError: ResolveErrorEnum,
      // eslint-disable-next-line node/no-unpublished-require
    } = require('../resolve_error_pb');
    unfurl
      .mockRejectedValueOnce(blockedError())
      .mockRejectedValueOnce(blockedError());
    await expect(parseMeta('https://example.test/')).rejects.toMatchObject({
      returnedError: ResolveErrorEnum.NOT_REACHABLE,
      code: 'ERR_URL_NOT_ALLOWED',
    });
  });

  it('reads the page without oEmbed when only the oEmbed URL is refused', async () => {
    unfurl
      .mockRejectedValueOnce(blockedError())
      .mockResolvedValueOnce({ open_graph: { title: 'Page title' } });
    const result = await parseMeta('https://example.test/');
    expect(result.title).toBe('Page title');
    expect(unfurl).toHaveBeenLastCalledWith('https://example.test/', {
      oembed: false,
    });
  });

  it('parses metadata', async () => {
    unfurl.mockImplementation(url => Promise.resolve(META_MAP[url]));

    const urls = Object.keys(META_MAP);
    for (const url of urls) {
      const result = await parseMeta(url);
      expect(result).toMatchSnapshot(url);
      expect(result.isIncomplete).toMatchSnapshot(`${url} incomplete?`);
    }

    expect(unfurl).toHaveBeenCalledTimes(urls.length);
  });
});
