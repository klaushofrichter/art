import fs from 'fs';
import os from 'os';
import path from 'path';
import { onTestFinished } from 'vitest';
import { createApp } from '../src/app';
import { Room, Work, loadRooms } from '../src/content';

/** Tests run against fixtures they own, not against the gallery's real
 *  content — so a change of price or title is never a test failure, and the
 *  pictures the tests need can be published safely. */
export const ASSETS = path.join(__dirname, 'fixtures', 'assets');
export const rooms = loadRooms(ASSETS);

/** A disposable copy of the fixtures, for a test that needs to edit content:
 *  break an index.json, delete a room, replace a picture. Removed when the
 *  test ends, whether it passed or not, so no test has to remember to.
 *
 *  Seven files were each spelling out the same mkdtemp/cpSync/rmSync three
 *  lines at a time, and had already drifted — some cleaning up in afterEach,
 *  one inline at the end of a single test where a failure earlier in the test
 *  leaked the directory. */
export function tempAssets(label = 'art'): string {
  const dir = tempDir(label);
  fs.cpSync(ASSETS, dir, { recursive: true });
  return dir;
}

/** An empty one, for a test that builds its own content rather than editing
 *  a copy of the fixtures. Same cleanup. */
export function tempDir(label = 'art'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A fresh app on the fixtures. A new one each call, because the rate
 *  limiter's counters live in the app. */
export const app = () => createApp(rooms, ASSETS);

/** The fixture rooms with one work's fields replaced, for a test about a
 *  status or a URL no fixture has. */
export function withWork(roomId: string, slug: string, patch: Partial<Work>): Room[] {
  return rooms.map((r) => r.id !== roomId ? r : {
    ...r, works: r.works.map((w) => (w.slug === slug ? { ...w, ...patch } : w)),
  });
}

/** Edit one room's index.json in a copy made by tempAssets. */
export function editRoom(dir: string, room: string, edit: (json: any) => void): void {
  const file = path.join(dir, room, 'index.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  edit(json);
  fs.writeFileSync(file, JSON.stringify(json));
}

/** A live app serving whatever is in `dir` — the usual partner of
 *  tempAssets. createApp loads the rooms itself when it is given none. */
export function appAt(dir: string) {
  return createApp(undefined, dir);
}

/** The manifest the gallery page embeds, as the browser would parse it: the
 *  `<` the server escapes inside the script tag put back. Six tests each had
 *  their own copy of this, and they had drifted on whether they unescaped. */
export function manifestOf(html: string) {
  const inner = (html.match(/id="manifest">([\s\S]*?)<\/script>/) as RegExpMatchArray)[1];
  return JSON.parse(inner.replace(/\\u003c/g, '<'));
}
