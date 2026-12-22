import express, { Express } from 'express';
import compression from 'compression';
import { ASSETS_DIR, Room, loadRooms } from './content';
import { PUBLIC_DIR } from './fingerprint';
import { renderGallery } from './views/gallery';
import { shareVariants } from './views/shares';
import { healthRouter } from './routes/health';
import { indexRouter } from './routes/index';
import { buyRouter } from './routes/buy';
import { legalRouter } from './routes/legal';
import { renderNotFound } from './views/notFound';
import { TRUSTED_PROXIES, galleryLimiter } from './ratelimit';

export type GalleryApp = Express & {
  /** Re-read the content from disk. Returns false and keeps what it has if
   *  the new content will not load — a bad edit must never blank a gallery
   *  that is already serving. Unlike at boot, where throwing is right because
   *  there is nothing to fall back to. */
  reloadContent(): boolean;
  /** What the app is serving right now. The watcher used to answer that by
   *  reading the directory a second time, which put a `loadRooms` outside
   *  the try/catch above — the one place a bad edit was guaranteed to be
   *  caught — and threw for its trouble if the content changed again in
   *  between. */
  rooms(): Room[];
};

export function createApp(
  rooms?: Room[],
  assetsDir: string = ASSETS_DIR,
): GalleryApp {
  // Defaulting to loadRooms() would read ASSETS_DIR even when a caller named
  // a different directory, and then the pages and the /assets route would
  // disagree about which content they are serving.
  //
  // The rooms and the pages rendered from them are one value, replaced whole.
  // Assigned one at a time, content that loaded but would not render left the
  // new rooms in place behind the old pages, while the log said the old
  // content had been kept.
  const build = (from: Room[]) => ({
    rooms: from,
    html: renderGallery(from),
    // One pre-rendered page per permalink, so a shared ?id= previews the
    // picture it names. Built with the content, never per request.
    shares: shareVariants(from),
  });
  let live = build(rooms ?? loadRooms(assetsDir));

  const app = express() as GalleryApp;
  app.disable('x-powered-by');

  // Nothing reaches this process directly: Traefik hands to Kourier, Kourier
  // to the queue-proxy sidecar, and only then to us. Without this, `req.ip`
  // is that sidecar — one in-cluster address shared by every visitor on the
  // site. See ratelimit.ts for why the list is CIDRs and not a hop count.
  app.set('trust proxy', TRUSTED_PROXIES);

  // The pages, the stylesheet and the script are text and were going out raw —
  // about 72KB on a cold visit. `compression` skips types that are already
  // compressed, so the pictures are left alone.
  app.use(compression());

  app.rooms = () => live.rooms;

  app.reloadContent = () => {
    try {
      const next = loadRooms(assetsDir);
      if (!next.length) {
        console.warn('content: reload found no rooms — keeping what is loaded');
        return false;
      }
      live = build(next);
      return true;
    } catch (err) {
      console.warn(`content: reload failed, keeping what is loaded — ${err}`);
      return false;
    }
  };

  // Ahead of the limiter on purpose. The readiness probe polls /health from
  // inside the cluster for the life of the pod; a 429 there marks the pod
  // unready and Knative restarts it, so the probe must not share a budget
  // with anything. Being mounted first, it never reaches the limiter at all.
  app.use(healthRouter(app.rooms));

  const production = process.env.NODE_ENV === 'production';

  // A room directory holds more than pictures. `index.json` sits in it — the
  // whole manifest, including every uid and purchase_url, the contact
  // address, and the prices of sold work that views/gallery.ts deliberately
  // never serialises into the page. Serving the pictures out of that
  // directory was serving all of that with them.
  //
  // An allowlist rather than a rule about index.json, because the directory
  // is filled by a content sync rather than by this repository: an editor
  // backup, a stray note, a spreadsheet of prices, anything that happens to
  // be in the folder when someone runs the script. None of it becomes public
  // by being copied next to a picture.
  const PICTURE = /\.(?:jpe?g|png|webp)$/i;
  app.use('/assets', (req, res, next) => {
    if (PICTURE.test(req.path)) return next();
    // 404 rather than 403: whether a particular file is there is not
    // something a refusal should confirm.
    res.status(404).type('txt').send('Not found');
  });

  // Everything served from here carries a version in its URL — the client
  // bundle a content hash (src/fingerprint.ts), the pictures a token built
  // from their own size and mtime (`sized` in content.ts). So a file that
  // changes is a URL that changes, and a URL that does not change can be
  // pinned for as long as we like.
  //
  // That last part is not decoration. The pictures are replaced by a content
  // sync rather than a deploy and always land under the same filename, so
  // before they were versioned this cache meant a re-shot picture never
  // reached anyone who had already seen the old one. Do not cache /assets
  // hard again without checking the URLs still move.
  const forever = production
    ? ({ maxAge: '365d', immutable: true } as const)
    : ({ maxAge: 0, etag: true } as const);
  app.use('/assets', express.static(assetsDir, forever));
  app.use(express.static(PUBLIC_DIR, forever));

  // Pages are counted; the files above are not. Every picture, the bundle and
  // the fonts used to count too, so one visit to the lobby cost about 28 of
  // the 300, and a household sharing one address could be refused after ten
  // page views. A static file is a read from disk with nothing to amplify,
  // and the pictures are the bulk of every visit. Everything below this line
  // is counted: the pages, the purchase pages, and the 404 page, which is
  // also what a static file that does not exist falls through to, so asking
  // for missing files is not a way round the limit.
  app.use(galleryLimiter());

  // A page carries the fingerprinted URLs of the assets it needs, so it must
  // never be served from cache without checking first. A stale page points at
  // stale assets, and those are immutable for a year — a visitor would be
  // stuck on an old build with no way to reload out of it. "no-cache" still
  // caches; it just requires revalidation, which the ETag makes a cheap 304.
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-cache');
    next();
  });

  app.use(legalRouter());
  app.use(buyRouter(app.rooms));
  app.use(indexRouter((uid) => (uid && live.shares.get(uid)) || live.html));
  // Last: anything no route above answered gets the site's own 404 page
  // rather than Express's bare "Cannot GET". A missing picture under /assets
  // lands here too; a non-picture there was already refused above.
  const notFound = renderNotFound();
  app.use((_req, res) => {
    res.status(404).type('html').send(notFound);
  });
  return app;
}
