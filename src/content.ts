import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { imageSize } from './imagesize';
import { SITE_URL } from './site';
import { buyPath, webpName } from './urls';

export type Status = 'available' | 'sold' | 'reserved' | 'nfs';
const STATUSES: Status[] = ['available', 'sold', 'reserved', 'nfs'];

/** Another photograph of the same work: the piece framed on a wall, or a
 *  close-up of the brushwork. Sized and served exactly like a picture,
 *  because that is what it is — but never a work in its own right. It has no
 *  slug, no price and no status, and it is deliberately absent from the
 *  lobby, the rail and the link preview, all of which speak for the work as
 *  a whole. */
export interface View extends Sized {
  /** What this view shows. Read aloud by the alt text and printed under the
   *  picture, because an unlabelled extra photograph is just clutter — the
   *  point is to say "this is the texture" or "this is it on a wall". */
  caption: string;
  kind: 'detail' | 'framed' | 'other';
}

export interface Work extends Sized {
  /** Stable 8-character id from index.json — the permalink never changes,
   *  even if the title (and therefore the slug) does. */
  uid: string;
  slug: string;
  title: string;
  date: string;
  artist?: string;
  medium?: string;
  dimensions?: string;
  /** "Original, one of one", "Archival print, edition of 25" — what the buyer
   *  is actually getting. A short phrase rather than a flag, because Colors is
   *  one-of-one paintings and Dogs and Food are prints, and the difference
   *  matters more to a buyer than anything else on the page. Free text: only
   *  the person who made the work knows what is true of it. */
  edition?: string;
  description?: string;
  price?: number;
  currency: string;
  status: Status;
  purchaseUrl: string;
  /** What a buyer gets beyond the picture itself — signing, extras. Merged
   *  from the collection's list and anything the work adds. */
  includes: string[];
  /** Further photographs of this same work, in the order they are shown.
   *  Empty for most works, and the client draws no extra navigation at all
   *  when it is — see `views` in public/app.js. */
  views: View[];
}

export interface AboutInfo {
  name: string;
  role?: string;
  body: string[];
  contact?: { email: string; note?: string };
}

export interface Room {
  id: string;
  /** The folder this room was read from. Normally the same as `id`, but the
   *  two are not enforced to match, and anything that wants to find a file on
   *  disk has to use this one. */
  dir: string;
  uid: string;
  type: 'pictures' | 'about';
  title: string;
  subtitle: string;
  description: string;
  /** The picture that fronts the room in the lobby. The same shape as a work
   *  or a view, rather than six parallel `cover*` scalars — the client had to
   *  reassemble those into this shape anyway before it could use any of the
   *  shared URL helpers on them. Null for a room with no cover on disk. */
  cover: Sized | null;
  order: number;
  about?: AboutInfo;
  works: Work[];
}

/** Whether the work can still be had. A reserved one can: it is spoken for,
 *  not gone, so it keeps its price and what comes with it. The one rule for
 *  what may be shown or sent about a price — a sold or not-for-sale work's
 *  never leaves the server. public/app.js asks the same in `showsIncludes`. */
export function isOffered(work: Work): boolean {
  return work.status === 'available' || work.status === 'reserved';
}

export const ASSETS_DIR =
  process.env.ASSETS_DIR || path.join(__dirname, '..', 'assets');

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled';
}

/** What the site will serve from a room's folder. The allowlist behind
 *  /assets in app.ts, and what check-assets.ts holds the content to. */
export const PICTURE = /\.(?:jpe?g|png|webp)$/i;

/* index.json is typed by hand, so each value is read for what was meant when
   that is plain, and for the harmless reading when it is not. None of these
   throws: scripts/check-assets.ts refuses what they cannot read before it is
   synced, and a slip that gets past it must not stop the site from starting. */

/** Text. A number is taken as its digits — a title may well be 1984. */
export function readText(v: unknown): string | undefined {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;
}

/** A sale status, whatever its capitals. None at all means available. One
 *  nobody recognises is undefined, and the loader takes that as not for sale:
 *  "Sold" used to put a picture back on the market with its price. */
export function readStatus(v: unknown): Status | undefined {
  if (v === undefined) return 'available';
  const word = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return STATUSES.find((s) => s === word);
}

/** A price, with or without quotes round it. "$340" and "1,200" are not
 *  guessed at. */
export function readPrice(v: unknown): number | undefined {
  if (typeof v === 'number') return v >= 0 ? v : undefined;
  return typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : undefined;
}

/** Somewhere other than this site to buy a work, if index.json names one.
 *  This site's own purchase page does not count, under any name: the content
 *  stores that path, which goes stale the moment the work is renamed. */
function readPaymentUrl(v: unknown): string | undefined {
  const url = typeof v === 'string' ? v.trim() : '';
  const here = url.startsWith(SITE_URL) ? url.slice(SITE_URL.length) : url;
  return here.startsWith('/buy/') ? undefined : url || undefined;
}

/** The strings in a hand-written list; anything else in it is dropped. */
function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function readRoom(dir: string, assetsDir: string): Room | null {
  const manifest = path.join(assetsDir, dir, 'index.json');
  if (!fs.existsSync(manifest)) return null;

  // A malformed manifest is a deploy mistake, not a runtime condition —
  // throwing here means the container fails its readiness probe rather than
  // serving a half-built gallery.
  const raw = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const c = raw.collection;
  if (!c || typeof c.id !== 'string') {
    throw new Error(`${dir}/index.json: missing collection.id`);
  }

  const roomIncludes = strings(c.includes);

  const roomDir = path.join(assetsDir, dir);
  const availableWidths = widthDirs(roomDir);
  const onDisk = diskCheck(roomDir, dir);

  const seen = new Set<string>();
  const works: Work[] = (raw.works || []).flatMap((w: any): Work[] => {
    if (!w || typeof w.file !== 'string') {
      throw new Error(`${dir}/index.json: a work is missing "file"`);
    }
    if (!onDisk(w.file, 'listed in index.json')) return [];
    const status = readStatus(w.status);
    if (!status) {
      console.warn(`content: ${dir}/${w.file} has an unknown status — shown as not for sale`);
    }
    const title = readText(w.title) || w.file;
    let slug = slugify(title);
    const base = slug;
    for (let n = 2; seen.has(slug); n++) slug = `${base}-${n}`;
    seen.add(slug);
    return [{
      ...sized(roomDir, w.file, availableWidths),
      uid: typeof w.uid === 'string' ? w.uid : '',
      slug,
      title,
      date: readText(w.date) || '',
      artist: readText(w.artist),
      medium: readText(w.medium),
      dimensions: readText(w.dimensions),
      edition: readText(w.edition),
      description: readText(w.description),
      price: readPrice(w.price),
      currency: readText(w.currency) || 'USD',
      status: status ?? 'nfs',
      purchaseUrl: readPaymentUrl(w.purchase_url) ?? buyPath(c.id, slug),
      includes: [...roomIncludes, ...strings(w.includes)],
      views: readViews(w.views, roomDir, onDisk, availableWidths),
    }];
  });

  const coverFile = typeof c.cover === 'string' ? c.cover : null;
  const cover = coverFile && onDisk(coverFile, 'named as the cover')
    ? sized(roomDir, coverFile, availableWidths)
    : null;

  return {
    id: c.id,
    dir,
    uid: typeof c.uid === 'string' ? c.uid : '',
    type: c.type === 'about' ? 'about' : 'pictures',
    title: readText(c.title) || c.id,
    subtitle: readText(c.subtitle) || '',
    description: readText(c.description) || '',
    cover,
    order: typeof c.order === 'number' ? c.order : 50,
    about: readAbout(raw.about),
    works,
  };
}

/** The About room's text, taken to the shape the rest of the code expects.
 *  It used to be passed through exactly as parsed, so `body` being a string
 *  rather than a list of them — an easy thing to write by hand — reached
 *  `about.body.map(...)` in the no-JavaScript fallback and threw a
 *  TypeError from the middle of rendering the page. At boot that is a
 *  readiness failure with a stack trace instead of a sentence, and on reload
 *  it costs the edit rather than the site, but neither is a good way to find
 *  out that a quotation mark is in the wrong place. */
function readAbout(raw: any): AboutInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  // One paragraph may be written without the brackets.
  const body = typeof raw.body === 'string' ? [raw.body] : strings(raw.body);
  const email = raw.contact && typeof raw.contact.email === 'string'
    ? raw.contact.email
    : null;
  return {
    name: typeof raw.name === 'string' ? raw.name : '',
    role: typeof raw.role === 'string' ? raw.role : undefined,
    body,
    // A contact with no address is not a contact; it would render a mailto:
    // link to the word "undefined".
    contact: email
      ? { email, note: typeof raw.contact.note === 'string' ? raw.contact.note : undefined }
      : undefined,
  };
}

/** The extra photographs of a work. A view that names a file which is not
 *  on disk is dropped with a warning rather than throwing: the same rule the
 *  works themselves follow, and for the same reason — a missing supporting
 *  photograph is not worth taking the gallery down for, and the work still
 *  has its own picture to show. */
function readViews(
  raw: any, roomDir: string, onDisk: OnDisk, availableWidths: number[],
): View[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v: any): View[] => {
    if (!v || typeof v.file !== 'string') return [];
    if (!onDisk(v.file, 'listed as a view')) return [];
    const kind = v.kind === 'detail' || v.kind === 'framed' ? v.kind : 'other';
    return [{
      ...sized(roomDir, v.file, availableWidths),
      caption: readText(v.caption) || '',
      kind,
    }];
  });
}

/** The width directories a room has, e.g. [640, 1024] from w640/ and w1024/.
 *  Read once per room rather than per picture. */
function widthDirs(roomDir: string): number[] {
  try {
    return fs
      .readdirSync(roomDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^w[0-9]+$/.test(e.name))
      .map((e) => Number(e.name.slice(1)))
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

type OnDisk = (file: string, listedAs: string) => boolean;

/** Whether a room's folder holds a picture that index.json names. Warn and
 *  skip one it does not rather than throwing: a missing file must never take
 *  down a gallery that is otherwise fine, and the same rule holds for a work,
 *  its views and the cover — which is why it is said once.
 *
 *  Asked of the folder's own list of names, not of existsSync: a Mac's disk
 *  finds IMG_1.jpg when asked for img_1.JPG, and the Linux one this is served
 *  from does not. */
function diskCheck(roomDir: string, dir: string): OnDisk {
  const names = new Set(fs.readdirSync(roomDir));
  return (file, listedAs) => {
    if (names.has(file)) return true;
    console.warn(`content: ${dir}/${file} ${listedAs} but not on disk — skipped`);
    return false;
  };
}

/** One picture file as everything else needs it — a work, one of its views
 *  and a room's cover all take this shape. */
export interface Sized {
  file: string;
  /** Widths of the smaller copies that exist beside this picture, ascending.
   *  The browser picks one; the original is always there as the fallback and
   *  is what the download link serves. See scripts/make-derivatives.sh. */
  widths: number[];
  /** Whether a WebP copy exists at every one of those widths. All or nothing:
   *  a half-generated set would have the browser asking for files that are not
   *  there. The original is never converted — it stays the file that was shot,
   *  and it is what the download link serves. */
  webp: boolean;
  /** The cache key every URL naming this file carries as `?v=`. */
  v: string;
  /** Pixel size, when it could be read from the file's header. Used only for
   *  the og:image hints a link preview lays itself out with. */
  width?: number;
  height?: number;
}

/** Everything the rest of the code needs to know about one picture file:
 *  which smaller copies exist, whether WebP covers all of them, and a token
 *  that changes when any of it does.
 *
 *  One pass, and one syscall per candidate file. This used to be three
 *  separate walks over the same paths — existsSync to find the widths,
 *  existsSync again for the WebP beside each, then statSync over the lot to
 *  build the version — which asked the filesystem the same questions twice
 *  and assembled the answers by hand at each of the three call sites.
 *
 *  The version is size and mtime rather than a hash of the contents: the
 *  originals here run to tens of megabytes and this is recomputed on every
 *  content reload, while the question being asked is only "did somebody
 *  replace this file", which a stat already answers. `tar` preserves mtimes,
 *  so a sync carries the same token to the volume rather than churning every
 *  URL on arrival.
 *
 *  Every derivative is folded in, not just the original, because they change
 *  on their own: a FORCE=1 rebuild or a different QUALITY rewrites the copies
 *  and leaves the original untouched. */
function sized(roomDir: string, file: string, dirs: number[]): Sized {
  const stamp = (p: string): string | null => {
    try {
      const st = fs.statSync(p);
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return null;      // not there; ENOENT is the answer, not an error
    }
  };
  const parts: string[] = [stamp(path.join(roomDir, file)) ?? ''];
  const name = webpName(file);
  const widths: number[] = [];
  let webpEverywhere = true;
  for (const w of dirs) {
    const jpeg = stamp(path.join(roomDir, `w${w}`, file));
    if (!jpeg) continue;              // this width was never made
    widths.push(w);
    parts.push(jpeg);
    const wp = stamp(path.join(roomDir, `w${w}`, name));
    // WebP is all or nothing, so the browser can switch format wholesale
    // rather than per width.
    if (wp) parts.push(wp);
    else webpEverywhere = false;
  }
  // The pixel size costs an open and a read; it is what a link preview lays
  // itself out with, and every picture here can be one.
  const size = imageSize(path.join(roomDir, file));
  return {
    file,
    widths,
    webp: widths.length > 0 && webpEverywhere,
    v: createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 10),
    width: size?.width,
    height: size?.height,
  };
}

export function loadRooms(assetsDir: string = ASSETS_DIR): Room[] {
  if (!fs.existsSync(assetsDir)) return [];
  return fs.readdirSync(assetsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => readRoom(e.name, assetsDir))
    .filter((r): r is Room => r !== null)
    // An empty picture room would be a dead end in the lobby; the About room
    // is allowed to have no works because its content is its text.
    .filter((r) => r.type === 'about' || r.works.length > 0)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export function findWork(rooms: Room[], roomId: string, slug: string) {
  const room = rooms.find((r) => r.id === roomId);
  if (!room) return null;
  const work = room.works.find((w) => w.slug === slug);
  return work ? { room, work } : null;
}

/** How many works the gallery holds — what /health and the logs report. */
export function countWorks(rooms: Room[]): number {
  return rooms.reduce((n, r) => n + r.works.length, 0);
}
