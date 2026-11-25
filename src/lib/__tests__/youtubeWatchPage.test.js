const { readYouTubeDescription } = require('../youtubeWatchPage');

const page = data =>
  `<html><body><script>var ytInitialData = ${JSON.stringify(
    data
  )};</script></body></html>`;

describe('readYouTubeDescription', () => {
  it('reads the description of the watched video, not other renderers', () => {
    const html = page({
      engagementPanels: [
        { attributedDescription: { content: 'another video' } },
      ],
      contents: {
        twoColumnWatchNextResults: {
          results: {
            results: {
              contents: [
                {
                  videoSecondaryInfoRenderer: {
                    attributedDescription: {
                      content: '每周五精彩上线！\n● "MORE" \\ http://bit.ly/x',
                    },
                  },
                },
              ],
            },
          },
        },
      },
    });
    expect(readYouTubeDescription(html)).toBe(
      '每周五精彩上线！\n● "MORE" \\ http://bit.ly/x'
    );
  });

  it('reads a Short from the player response, including an empty one', () => {
    const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify({
      videoDetails: { videoId: 'WcKRv6YUHd0', shortDescription: '' },
    })};</script>`;
    expect(readYouTubeDescription(html)).toBe('');
  });

  it('returns null when the page has no video data', () => {
    expect(readYouTubeDescription('<html><body></body></html>')).toBeNull();
  });
});
