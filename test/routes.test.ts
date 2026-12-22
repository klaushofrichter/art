import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { ASSETS, app, appAt, editRoom, rooms, manifestOf, tempAssets, withWork } from './setup';

describe('GET /health', () => {
  it('reports ok with the content it loaded', async () => {
    const res = await request(app()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('art');
    expect(res.body.version).toBe('dev');
    expect(res.body.rooms).toBe(3);
    expect(res.body.works).toBeGreaterThan(0);
  });
});

describe('GET /', () => {
  it('serves the gallery shell', async () => {
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    expect(res.type).toBe('text/html');
    expect(res.text).toContain('id="app"');
    expect(res.text).toContain('/app.js');
    expect(res.text).toContain('/app.css');
  });

  it('embeds a manifest the browser can parse', async () => {
    const res = await request(app()).get('/');
    expect(res.text).toContain('<script type="application/json" id="manifest">');
    const data = manifestOf(res.text);
    expect(data).toHaveLength(3);
    expect(data.map((r: any) => r.id)).toEqual(['shapes', 'prints', 'about']);
  });

  it('never ships a price for a sold picture', async () => {
    const res = await request(app()).get('/');
    const data = manifestOf(res.text);
    const works = data.flatMap((r: any) => r.works);
    const sold = works.filter((w: any) => w.status === 'sold');
    expect(sold.length).toBeGreaterThan(0);
    for (const w of sold) expect(w.price).toBeUndefined();
    for (const w of works.filter((x: any) => x.status === 'nfs')) expect(w.price).toBeUndefined();
  });

  it('is readable without JavaScript', async () => {
    const res = await request(app()).get('/');
    expect(res.text).toContain('<noscript>');
    expect(res.text).toContain('Wide');
  });

  it('keeps the fallback inside <noscript> so a browser never fetches it', async () => {
    // It used to sit in the document, which meant a first visit requested
    // every picture in the gallery before the script could remove it.
    const res = await request(app()).get('/');
    const noscript = res.text.match(/<noscript>([\s\S]*?)<\/noscript>/);
    expect(noscript).toBeTruthy();
    const outside = res.text.replace((noscript as RegExpMatchArray)[0], '');
    expect(outside).not.toContain('<img');
  });

  it('closes the manifest script tag safely', async () => {
    // A "</script>" inside the JSON would end the tag early; "<" is escaped.
    const res = await request(app()).get('/');
    const inner = (res.text.match(/id="manifest">([\s\S]*?)<\/script>/) as RegExpMatchArray)[1];
    expect(inner).not.toContain('<');
  });
});

describe('GET /buy/:room/:slug', () => {
  it('serves a purchase page for an available work', async () => {
    const res = await request(app()).get('/buy/shapes/wide');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Wide');
    expect(res.text).toContain('$100');
    expect(res.text).toContain('Enquire about this picture');
  });

  it('shows no price for a sold work', async () => {
    const res = await request(app()).get('/buy/shapes/tall');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Sold');
    expect(res.text).not.toContain('$150');
    expect(res.text).not.toContain('Enquire about this picture');
  });

  it('shows a reserved work\'s price, but offers no enquiry', async () => {
    // Spoken for, not gone: the room shows the price, and so does this page.
    const res = await request(app()).get('/buy/shapes/square');
    expect(res.status).toBe(200);
    expect(res.text).toContain('$200');
    expect(res.text).toContain('Reserved');
    expect(res.text).not.toContain('Enquire about this picture');
    expect(res.text).not.toContain('data-enquire-uid');
  });

  describe('with a purchase_url', () => {
    const PAY = 'https://pay.example/abc';
    const buy = (patch: Record<string, unknown>, slug = 'wide') => {
      const dir = tempAssets('art-buy');
      editRoom(dir, 'shapes', (json) => Object.assign(json.works[0], patch));
      return request(appAt(dir)).get(`/buy/shapes/${slug}`);
    };

    it('sends a buyer to a payment page elsewhere', async () => {
      const res = await buy({ purchase_url: PAY });
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(PAY);
    });

    it('never does once the work is not available', async () => {
      for (const status of ['sold', 'reserved', 'nfs']) {
        expect((await buy({ purchase_url: PAY, status })).status, status).toBe(200);
      }
    });

    it('serves a renamed work, whose purchase_url still holds the old path', async () => {
      for (const site of ['', 'https://art.klaushofrichter.net']) {
        const res = await buy({ title: 'Broad', purchase_url: `${site}/buy/shapes/wide` }, 'broad');
        expect(res.status, site).toBe(200);
        expect(res.text).toContain('Broad');
      }
    });
  });

  it('404s on an unknown picture', async () => {
    expect((await request(app()).get('/buy/shapes/nope')).status).toBe(404);
    expect((await request(app()).get('/buy/nope/wide')).status).toBe(404);
  });
});

describe('static files', () => {
  it('serves a picture', async () => {
    const res = await request(app()).get('/assets/shapes/wide.jpg');
    expect(res.status).toBe(200);
    expect(res.type).toBe('image/jpeg');
  });
  it('serves the favicon, the stylesheet and the script', async () => {
    expect((await request(app()).get('/app.css')).status).toBe(200);
    expect((await request(app()).get('/app.js')).status).toBe(200);
    expect((await request(app()).get('/palette.png')).status).toBe(200);
  });

  it('takes the favicon from the site, not from the content directory', async () => {
    // The pictures live on a volume that is synced separately. If the favicon
    // were one of them, a content sync could take the site's icon away.
    const res = await request(app()).get('/');
    expect(res.text).toMatch(/href="\/palette\.png\?v=/);
    expect(res.text).not.toContain('/assets/palette.png');
  });

  it('fingerprints the favicon too, so a new icon reaches an old visitor', async () => {
    // It is served immutable for a year like the other client files, so a
    // changed icon behind an unchanged URL would never be fetched again.
    const res = await request(app()).get('/');
    expect(res.text).toMatch(/href="\/palette\.png\?v=[a-f0-9]{10}"/);
  });
});

describe('date formatting on the purchase page', () => {
  it('renders a human month rather than the raw ISO value', async () => {
    const res = await request(app()).get('/buy/shapes/wide');
    expect(res.text).toContain('March 2024');
    expect(res.text).not.toContain('2024-03');
  });
});

describe('caching', () => {
  // A page names the fingerprinted assets it needs. If a stale page is served
  // it points at stale assets, and those are immutable for a year — the
  // visitor is stuck on an old build with no way to reload out of it.
  it('makes pages revalidate', async () => {
    for (const path of ['/', '/buy/shapes/wide']) {
      const res = await request(app()).get(path);
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers.etag).toBeTruthy();
    }
  });

  it('answers an unchanged page with an empty 304', async () => {
    const first = await request(app()).get('/');
    const again = await request(app()).get('/').set('If-None-Match', first.headers.etag);
    expect(again.status).toBe(304);
    expect(again.text).toBeFalsy();
  });

  it('does not put no-cache on the assets', async () => {
    const res = await request(app()).get('/assets/shapes/wide.jpg');
    expect(res.headers['cache-control']).not.toContain('no-cache');
  });
});

describe('client assets are cacheable and versioned', () => {
  it('fingerprints the stylesheet and the script', async () => {
    const res = await request(app()).get('/');
    // They are served immutable for a year, so the URL must change with the
    // file — otherwise a deploy never reaches a returning visitor.
    expect(res.text).toMatch(/\/app\.css\?v=[a-f0-9]{10}/);
    expect(res.text).toMatch(/\/app\.js\?v=[a-f0-9]{10}/);
  });
});

describe('the manifest ships identifiers, not URLs', () => {
  // The browser builds every src and href from a literal prefix plus an
  // encoded id. If a URL from content reached the page, a hand-edited
  // index.json could put "javascript:" behind a link.
  it('sends a bare filename and no URL fields', async () => {
    const res = await request(app()).get('/');
    const data = manifestOf(res.text);
    const works = data.flatMap((r: any) => r.works);
    expect(works.length).toBeGreaterThan(0);
    for (const w of works) {
      expect(w.file).toBeTruthy();
      expect(w.src).toBeUndefined();
      expect(w.purchaseUrl).toBeUndefined();
    }
    for (const r of data) {
      // The cover ships as identifiers now, the same shape as a work — so
      // check it carries no URL rather than that it is absent, and that the
      // ready-made URL the server keeps for link previews stays server-side.
      expect(r.coverUrl).toBeUndefined();
      if (r.cover) {
        expect(r.cover.file).toBeTruthy();
        expect(JSON.stringify(r.cover)).not.toContain('/assets/');
      }
    }
  });
});

describe('the enquiry email', () => {
  function mailto(html: string) {
    const raw = (html.match(/href="(mailto:[^"]*)"/) as RegExpMatchArray)[1]
      .replace(/&amp;/g, '&');
    const q = new URL(raw).search;
    return Object.fromEntries(new URLSearchParams(q));
  }

  it('says what is wanted, asks for the hold, and links to the picture', async () => {
    const res = await request(app()).get('/buy/shapes/wide');
    const { subject, body } = mailto(res.text);
    expect(subject).toBe('Interested in "Wide"');
    expect(body).toContain('I am interested in "Wide" (Shapes).');
    expect(body).toContain('Can you reserve it for 48 hours and connect with me?');
    // the permalink, so a reply can be about this picture and no other
    expect(body).toContain('https://art.klaushofrichter.net/?id=fixwide1');
  });

  it('carries the id of the work it is on, for the pending mark', async () => {
    const res = await request(app()).get('/buy/prints/first-print');
    expect(res.text).toContain('data-enquire-uid="fixone01"');
  });

  it('offers no enquiry for work that cannot be bought', async () => {
    const res = await request(app()).get('/buy/shapes/tall');
    expect(res.text).not.toContain('mailto:');
    expect(res.text).toContain('Sold');
  });
});

describe('what a purchase includes', () => {
  it('lists it on the purchase page for work that can be bought', async () => {
    const res = await request(app()).get('/buy/prints/first-print');
    expect(res.text).toContain('Signed by the artist');
    expect(res.text).toContain('Comes with a note');
  });

  it('lists it for a reserved work too, as the room does', async () => {
    const reserved = withWork('prints', 'first-print', { status: 'reserved' });
    const res = await request(createApp(reserved, ASSETS)).get('/buy/prints/first-print');
    expect(res.text).toContain('Signed by the artist');
    expect(res.text).toContain('$50');
    expect(res.text).not.toContain('Enquire about this picture');
  });

  it('promises nothing for work that is sold', async () => {
    const sold = withWork('prints', 'first-print', { status: 'sold' });
    const res = await request(createApp(sold, ASSETS)).get('/buy/prints/first-print');
    expect(res.text).toContain('Sold');
    expect(res.text).not.toContain('Signed by the artist');
    expect(res.text).not.toContain('recipe and cooking instructions');
  });

  it('merges the room list with anything a work adds', async () => {
    const room = rooms.find((r) => r.id === 'prints');
    for (const w of room!.works) {
      expect(w.includes).toEqual(['Signed by the artist', 'Comes with a note']);
    }
    expect(rooms.find((r) => r.id === 'shapes')?.works[0].includes).toEqual([]);
  });
});

describe('the no-JavaScript fallback derives its URLs too', () => {
  it('never puts a URL from content into an href or a src', async () => {
    // purchase_url is copied verbatim out of index.json, so interpolating it
    // would let a hand-edited file put "javascript:" behind a link.
    const poisoned = withWork('shapes', 'wide', {
      purchaseUrl: 'javascript:alert(1)', file: '" onerror="alert(1).jpg',
    });
    const res = await request(createApp(poisoned, ASSETS)).get('/');
    expect(res.text).not.toContain('javascript:alert(1)');
    // The markup only: the manifest carries the filename as JSON, where a
    // quote is escaped and nothing reads it as an attribute.
    expect(res.text.split('<noscript>')[1]).not.toContain('" onerror=');
    // and it still links to the right place
    expect(res.text).toContain('href="/buy/shapes/wide"');
    const wide = poisoned.find((r) => r.id === 'shapes')!.works[0];
    expect(res.text).toContain(`src="/assets/shapes/%22%20onerror%3D%22alert(1).jpg?v=${wide.v}"`);
  });
});

describe('a custom purchase_url is honoured server-side', () => {
  it('redirects the canonical page to wherever the JSON points', async () => {
    const custom = withWork('shapes', 'wide', { purchaseUrl: 'https://example.com/shop/wide' });
    const res = await request(createApp(custom, ASSETS)).get('/buy/shapes/wide');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('https://example.com/shop/wide');
  });

  it('serves the page directly when the URL is the canonical one', async () => {
    const res = await request(app()).get('/buy/shapes/wide');
    expect(res.status).toBe(200);
  });
});

describe('the text is compressed', () => {
  // 72KB of HTML, CSS and script were going out raw on every cold visit.
  it('compresses a page when the browser offers to accept it', async () => {
    const res = await request(app()).get('/').set('Accept-Encoding', 'gzip');
    expect(res.headers['content-encoding']).toBe('gzip');
  });

  it('compresses the stylesheet and the script', async () => {
    for (const p of ['/app.css', '/app.js']) {
      const res = await request(app()).get(p).set('Accept-Encoding', 'gzip');
      expect(res.headers['content-encoding'], p).toBe('gzip');
    }
  });

  it('leaves the pictures alone — they are already compressed', async () => {
    const res = await request(app())
      .get('/assets/shapes/wide.jpg')
      .set('Accept-Encoding', 'gzip');
    expect(res.headers['content-encoding']).toBeUndefined();
  });

  it('still serves a browser that asks for no encoding', async () => {
    const res = await request(app()).get('/').set('Accept-Encoding', '');
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.text).toContain('id="app"');
  });
});

describe('the typefaces are served from here', () => {
  // They used to come from fonts.googleapis.com: a render-blocking request on
  // a third origin, and every visitor's address handed to Google.
  it('asks Google for nothing', async () => {
    for (const p of ['/', '/terms', '/buy/shapes/wide']) {
      const res = await request(app()).get(p);
      expect(res.text, p).not.toContain('fonts.googleapis.com');
      expect(res.text, p).not.toContain('fonts.gstatic.com');
    }
  });

  it('preloads only fonts that exist and that the stylesheet asks for', async () => {
    const res = await request(app()).get('/');
    const preloaded = [...res.text.matchAll(/<link rel="preload" href="([^"]+)"/g)].map(
      (m) => m[1]
    );
    expect(preloaded.length).toBeGreaterThan(0);
    const css = (await request(app()).get('/app.css')).text;
    for (const href of preloaded) {
      // A preload that does not match the stylesheet's URL exactly downloads
      // the font a second time instead of saving a round trip.
      expect(css, href).toContain(`url('${href}')`);
      expect((await request(app()).get(href)).status, href).toBe(200);
    }
  });

  it('declares every weight the stylesheet sets, so none is faked', async () => {
    const css = (await request(app()).get('/app.css')).text;
    const faces = [...css.matchAll(/@font-face\s*\{[^}]*?font-family:\s*'([^']+)'[^}]*?font-weight:\s*(\d+)[^}]*?\}/g)]
      .map((m) => `${m[1]}/${m[2]}`);
    for (const need of ['Archivo/400', 'Archivo/600', 'Bodoni Moda/400', 'IBM Plex Mono/400', 'IBM Plex Mono/500']) {
      expect(faces, need).toContain(need);
    }
  });
});

describe('the Demo badge', () => {
  // It is in the shell rather than in app.js, so it cannot be missing from a
  // page someone might act on — and the pages most likely to mislead are the
  // ones with a price on them.
  it.each(['/', '/buy/shapes/wide', '/terms', '/privacy'])(
    'is on %s',
    async (path) => {
      const res = await request(app()).get(path);
      expect(res.status).toBe(200);
      expect(res.text).toContain('class="demobadge"');
      expect(res.text).toContain('<span>Demo</span>');
    },
  );

  it('says what it means for anyone who stops on it', async () => {
    const res = await request(app()).get('/');
    expect(res.text).toContain('Nothing here can actually be bought yet');
  });

  it('reaches a reader with no JavaScript, being in the markup', async () => {
    const res = await request(app()).get('/');
    // Before the <div id="app"> the client would otherwise fill in.
    expect(res.text.indexOf('demobadge')).toBeLessThan(res.text.indexOf('id="app"'));
  });
});
