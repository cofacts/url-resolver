/** @jest-environment jsdom */
/* eslint-env browser */
const { Readability } = require('@mozilla/readability');
const extractArticle = require('../extractArticle');

const SITE_BLURB = '本站提供最新消息與服務資訊，歡迎多加利用。';
const page = body => {
  const doc = document.implementation.createHTMLDocument('Page');
  doc.head.innerHTML = `<meta property="og:description" content="${SITE_BLURB}">`;
  doc.body.innerHTML = body;
  return doc;
};

describe('extractArticle', () => {
  it('keeps a short article over the site-wide description', () => {
    const notice =
      '本會訂於十二月一日起調整服務時間，週一至週五上午九時至下午五時受理臨櫃申請，' +
      '週六暫停服務。民眾如需辦理相關業務，請先於網站預約，並攜帶身分證明文件。' +
      '線上申辦系統維持全天開放，如有疑問請於上班時間來電洽詢，造成不便敬請見諒。';
    const article = extractArticle(
      page(`<article><h1>公告</h1><p>${notice}</p></article>`),
      Readability
    );
    expect(article.textContent).toContain('本會訂於十二月一日起調整服務時間');
    expect(article.textContent).not.toBe(SITE_BLURB);
  });

  it('replaces a link list with the page description', () => {
    const links = Array.from(
      { length: 12 },
      (_, i) =>
        `<li><a href="/v/${i}">推薦影片第 ${i} 集完整版精彩片段</a></li>`
    ).join('');
    const article = extractArticle(
      page(`<div><ul>${links}</ul></div>`),
      Readability
    );
    expect(article.textContent).toBe(SITE_BLURB);
  });

  it('tolerates a meta description without content', () => {
    const doc = page(
      `<article><p>${'正文內容說明。'.repeat(90)}</p></article>`
    );
    doc.head.innerHTML = '<meta name="description">';
    expect(extractArticle(doc, Readability).textContent).toContain(
      '正文內容說明'
    );
  });

  it('drops form controls and player widgets from the text', () => {
    const body =
      '<article><div class="view-count">瀏覽數 12,441</div>' +
      '<div class="tts-block">這篇文章可以用聽的<select><option>0.25x</option></select></div>' +
      `<p>${'正文內容說明。'.repeat(90)}</p></article>`;
    const { textContent } = extractArticle(page(body), Readability);
    expect(textContent).not.toMatch(/瀏覽數|用聽的|0\.25x/);
    expect(textContent).toContain('正文內容說明');
  });
});
