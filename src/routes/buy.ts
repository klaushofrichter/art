import { Router, Request, Response } from 'express';
import { Room, findWork } from '../content';
import { buyPath } from '../urls';
import { renderBuy } from '../views/buy';
import { renderNotFound } from '../views/notFound';

export function buyRouter(rooms: () => Room[]): Router {
  const router = Router();
  router.get('/buy/:room/:slug', (req: Request, res: Response) => {
    // Express 5 types a route parameter as string | string[], so take only the
    // single-string case — the same shape of guard as `?id=` in routes/index.
    const one = (v: unknown): string => (typeof v === 'string' ? v : '');
    const found = findWork(rooms(), one(req.params.room), one(req.params.slug));
    if (!found) {
      res.status(404).type('html').send(renderNotFound(
        'That picture is not here.',
        'It may have been taken down or moved to another room. Every picture on show is in the gallery.',
      ));
      return;
    }
    // index.json may point a work at a payment page somewhere else. The
    // gallery always links to this canonical path, so the redirect lives here
    // rather than in the browser — the client never handles a URL from
    // content. Without one, content.ts fills in this same path, built by the
    // same buyPath, which is why this is a comparison: when the two drifted,
    // every work in the room redirected to itself for ever.
    //
    // Only while it can be bought. A sold work's payment link still takes
    // money, and marking it sold has to be enough to stop that.
    const { purchaseUrl, slug, status } = found.work;
    if (status === 'available' && purchaseUrl !== buyPath(found.room.id, slug)) {
      res.redirect(302, purchaseUrl);
      return;
    }
    res.status(200).type('html').send(renderBuy(found.room, found.work));
  });
  return router;
}
