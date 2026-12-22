/** Load a content directory the way the server does, and refuse it if the
 *  server would not be able to serve it. Run before anything is pushed to
 *  the cluster, so production never sees content that will not load. */
import fs from 'fs';
import path from 'path';
import { PICTURE, countWorks, loadRooms, readPrice, readStatus, readText } from '../src/content';
import { hasGps } from '../src/exifgps';

/** Link previews are the one place a picture's own file matters beyond being
 *  readable: a crawler refuses one that is too big, and renders one that is
 *  too small as a thumbnail or not at all. Warnings, never errors — a picture
 *  that previews poorly is still a picture worth showing. */
const MAX_PREVIEW_MB = 5;   // Twitter's limit; Facebook allows 8
const MIN_PREVIEW_PX = 200; // below this Facebook drops the image entirely

const dir = path.resolve(process.argv[2] || 'assets');
const rooms = loadRooms(dir);   // throws on a malformed index.json

/** What index.json says that the loader cannot take as it was meant. The
 *  loader copes — it hides, skips or drops what it cannot read, so a slip
 *  never stops the site — which is exactly why it has to be said here, by
 *  reading the file itself rather than what the loader made of it. */
const TEXT = ['title', 'subtitle', 'date', 'artist', 'medium', 'dimensions',
  'edition', 'description', 'currency'];
const ids = new Map<string, string>();   // uid -> where it was first seen
let mistakes = 0;

function checkManifest(folder: string): void {
  const names = fs.readdirSync(path.join(dir, folder));
  if (!names.includes('index.json')) return;
  const { collection, works = [] } = JSON.parse(
    fs.readFileSync(path.join(dir, folder, 'index.json'), 'utf8'));

  const wrong = (what: string) => {
    console.error(`    ✗ ${folder}/${what}`);
    mistakes++;
  };
  const checkFile = (file: unknown) => {
    if (typeof file !== 'string') return;
    if (!PICTURE.test(file)) {
      wrong(`${file} is not a format the site serves — use JPEG, PNG or WebP`);
    }
    // Missing altogether is the loader's warning. Nearly there is a mistake:
    // it opens on a Mac and is gone on the server.
    const actual = names.includes(file)
      ? undefined
      : names.find((n) => n.toLowerCase() === file.toLowerCase());
    if (actual) wrong(`${file} is called ${actual} on disk — capitals count on the server`);
  };
  const checkEntry = (entry: any, name: string) => {
    for (const key of TEXT) {
      if (entry[key] != null && readText(entry[key]) === undefined) {
        wrong(`${name}: "${key}" must be text in quotes`);
      }
    }
    if (typeof entry.uid !== 'string' || !entry.uid) return;
    const first = ids.get(entry.uid);
    if (first) wrong(`${name}: uid "${entry.uid}" is already used by ${first}`);
    else ids.set(entry.uid, `${folder}/${name}`);
  };

  checkEntry(collection, 'collection');
  checkFile(collection.cover);
  for (const w of works) {
    checkEntry(w, w.file);
    checkFile(w.file);
    if (Array.isArray(w.views)) for (const v of w.views) checkFile(v?.file);
    if (!readStatus(w.status)) {
      wrong(`${w.file}: status ${JSON.stringify(w.status)} is not one of available, sold, reserved, nfs`);
    }
    if (w.price != null && readPrice(w.price) === undefined) {
      wrong(`${w.file}: price ${JSON.stringify(w.price)} must be a plain number, like 340`);
    }
  }
}

for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
  if (e.isDirectory()) checkManifest(e.name);
}

if (!rooms.length) {
  console.error(`check-assets: ${dir} has no rooms — refusing`);
  process.exit(1);
}

let broken = 0;
let located = 0;   // originals that still carry a camera GPS position
for (const room of rooms) {
  const label = room.type === 'about' ? 'about' : `${room.works.length} works`;
  console.log(`  ${room.dir.padEnd(10)} ${label}`);

  // Every URL the site builds for this room uses collection.id, but the files
  // live in the folder. If the two disagree, each picture 404s in production —
  // so this is an error, not a warning.
  if (room.id !== room.dir) {
    console.error(
      `    ✗ ${room.dir}/index.json says collection.id is "${room.id}" — it must ` +
        `match the folder name, or every picture in the room 404s`
    );
    broken++;
  }

  for (const w of room.works) {
    if (!w.uid) console.warn(`    ! ${w.slug} has no uid — its permalink will not work`);
    // The loader read this from the folder, so look there — never at room.id,
    // which may not be a directory at all.
    const file = path.join(dir, room.dir, w.file);
    let mb = 0;
    try {
      mb = fs.statSync(file).size / (1024 * 1024);
    } catch {
      // loadRooms skips a work whose file is missing, so this means it went
      // away underneath us. Say so rather than dying with a stack trace.
      console.warn(`    ! ${w.file} vanished while checking — skipped`);
      continue;
    }
    // Originals are downloadable, so a camera position in one is published.
    // scripts/strip-gps.ts removes them; this refuses any it missed.
    for (const f of [w.file, ...(w.views ?? []).map((v) => v.file)]) {
      try {
        if (hasGps(fs.readFileSync(path.join(dir, room.dir, f)))) {
          console.error(`    ✗ ${room.dir}/${f} still has a GPS position — run scripts/strip-gps.ts`);
          located++;
        }
      } catch {
        // a missing view is reported by the loader, not here
      }
    }
    if (mb > MAX_PREVIEW_MB) {
      console.warn(
        `    ! ${w.file} is ${mb.toFixed(1)}MB — over ${MAX_PREVIEW_MB}MB, ` +
          'so a shared link will show no preview image'
      );
    }
    if (w.widths.length && !w.webp) {
      console.warn(
        `    ! ${w.file} has smaller copies but no WebP — ` +
          'run scripts/make-derivatives.sh so browsers get the smaller format'
      );
    }
    if (w.width && w.width > 1400 && !w.widths.length) {
      console.warn(
        `    ! ${w.file} is ${w.width}px wide with no smaller copies — ` +
          'run scripts/make-derivatives.sh so a phone is not sent the original'
      );
    }
    if (w.width && w.height && Math.min(w.width, w.height) < MIN_PREVIEW_PX) {
      console.warn(
        `    ! ${w.file} is ${w.width}x${w.height} — under ${MIN_PREVIEW_PX}px, ` +
          'so a shared link will show no preview image'
      );
    }
  }
}
if (mistakes) {
  console.error(`check-assets: ${mistakes} mistake(s) in index.json — refusing`);
  process.exit(1);
}
if (broken) {
  console.error(`check-assets: ${broken} room(s) misnamed — refusing`);
  process.exit(1);
}
if (located) {
  console.error(`check-assets: ${located} picture(s) with a GPS position — refusing`);
  process.exit(1);
}
console.log(`check-assets: ${rooms.length} rooms, ${countWorks(rooms)} works — ok`);
