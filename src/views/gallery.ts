import { Room, Sized, Work, isOffered } from '../content';
import { escapeHtml, inlineMarkup, plainText } from '../markdown';
import { page } from './layout';
import { appVersion } from '../version';
import { REPO_URL } from '../site';
import { galleryImage, roomImage, workImage, workDescription } from '../share';
import { buyPath, permalinkPath, pictureTag } from '../urls';

const BLURB = 'Paintings and photographs by Klaus Hofrichter.';

/** What a permalink points at. The gallery is one page for every room and
 *  picture, so a crawler — which runs no JavaScript — would otherwise show
 *  the same preview for every share. The server resolves ?id= itself and
 *  renders a variant whose only difference is the head. */
export interface Focus {
  room: Room;
  work: Work | null;
}

/** A picture as the browser takes it: a filename, some numbers and a hex cache
 *  key — never a URL. The browser builds the path from a constant prefix. A
 *  work, a view and a cover all ship this same shape. */
const shipped = ({ file, widths, webp, v }: Sized) => ({ file, widths, webp, v });

/** What the browser needs. The images themselves stay on disk. */
function manifest(rooms: Room[]) {
  return rooms.map((r) => ({
    id: r.id,
    uid: r.uid,
    type: r.type,
    title: r.title,
    subtitle: r.subtitle,
    description: r.description,
    cover: r.cover && shipped(r.cover),
    about: r.about,
    // Identifiers, not URLs. The browser builds every src and href from a
    // constant prefix plus an encoded id, so a hand-edited index.json cannot
    // put "javascript:" behind a link or an image.
    works: r.works.map((w) => ({
      slug: w.slug,
      uid: w.uid,
      ...shipped(w),
      title: w.title,
      date: w.date,
      artist: w.artist,
      medium: w.medium,
      dimensions: w.dimensions,
      edition: w.edition,
      description: w.description,
      // A sold or not-for-sale picture ships no price at all, rather than a
      // price the page is trusted to hide.
      price: isOffered(w) ? w.price : undefined,
      currency: w.currency,
      status: w.status,
      includes: w.includes,
      // Omitted entirely when there are none, so the manifest does not grow
      // an empty array per work and the client can test the field itself.
      views: w.views.length
        ? w.views.map((v) => ({ ...shipped(v), caption: v.caption, kind: v.kind }))
        : undefined,
    })),
  }));
}

/** Readable without JavaScript. Inside <noscript>, so a browser that runs
 *  app.js never fetches these images — it used to request every picture in
 *  the gallery on first load. */
function fallback(rooms: Room[]): string {
  const sections = rooms.map((r) => {
    if (r.type === 'about' && r.about) {
      return `<section><h2>${escapeHtml(r.title)}</h2>` +
        r.about.body.map((p) => `<p>${inlineMarkup(p)}</p>`).join('') +
        (r.about.contact ? `<p><a href="mailto:${escapeHtml(r.about.contact.email)}">${escapeHtml(r.about.contact.email)}</a></p>` : '') +
        `</section>`;
    }
    const items = r.works.map((w) => {
      // Without JavaScript this is a plain grid of thumbnails, so the
      // smallest copy is the right one to offer first.
      return `<li><a href="${buyPath(r.id, w.slug)}">` +
        pictureTag(r.id, w, '(max-width: 700px) 45vw, 300px', w.title, 'loading="lazy"') +
        `<span class="t">${escapeHtml(w.title)}</span></a></li>`;
    }).join('');
    return `<section><h2>${escapeHtml(r.title)}</h2><ul>${items}</ul></section>`;
  }).join('');
  return `<noscript><div class="fallback"><h1>Art</h1>${sections}</div></noscript>`;
}

export function renderGallery(rooms: Room[], focus: Focus | null = null): string {
  const first = rooms.find((r) => r.type === 'pictures');
  // The picture a permalink names, or the room when it names a room.
  const subject = focus && (focus.work ?? focus.room);
  return page({
    title: subject ? `${subject.title} — Klaus Hofrichter` : 'Art — Klaus Hofrichter',
    description: focus?.work
      ? workDescription(focus.room, focus.work)
      : plainText(focus?.room.description) || plainText(first?.description) || BLURB,
    path: subject ? permalinkPath(subject.uid) : '/',
    image: !focus
      ? galleryImage(rooms)
      : focus.work
        ? workImage(focus.room, focus.work)
        : roomImage(focus.room),
    head: `<script type="application/json" id="manifest">${
      JSON.stringify(manifest(rooms)).replace(/</g, '\\u003c')
    }</script>`,
    body: `<div id="app" data-version="${escapeHtml(appVersion())}" data-repo="${REPO_URL}"></div>\n${fallback(rooms)}`,
    scripts: ['pending.js', 'app.js'],
  });
}
