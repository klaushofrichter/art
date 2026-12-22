import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { loadRooms, findWork } from '../src/content';
import { pictureUrl } from '../src/urls';
import { ASSETS, editRoom, rooms, tempAssets, tempDir } from './setup';

describe('loadRooms', () => {
  it('finds every room folder that has an index.json', () => {
    expect(rooms.map((r) => r.id).sort()).toEqual(['about', 'prints', 'shapes']);
  });

  it('orders rooms by the collection order field', () => {
    expect(rooms.map((r) => r.id)).toEqual(['shapes', 'prints', 'about']);
  });

  it('keeps the About room even though it has no works', () => {
    const about = rooms.find((r) => r.id === 'about');
    expect(about?.type).toBe('about');
    expect(about?.works).toHaveLength(0);
    expect(about?.about?.body.length).toBeGreaterThan(0);
  });

  it('builds a URL and a slug for each work', () => {
    const wide = rooms.find((r) => r.id === 'shapes')?.works[0];
    expect(wide?.slug).toBe('wide');
    // Versioned, so the year-long cache on /assets cannot strand a picture
    // that was replaced under the same filename.
    expect(wide?.v).toMatch(/^[a-f0-9]{10}$/);
    expect(pictureUrl('shapes', wide!)).toBe(`/assets/shapes/wide.jpg?v=${wide?.v}`);
    expect(wide?.purchaseUrl).toBe('/buy/shapes/wide');
  });

  it('defaults currency and status', () => {
    for (const room of rooms) {
      for (const work of room.works) {
        expect(work.currency).toBeTruthy();
        expect(['available', 'sold', 'reserved', 'nfs']).toContain(work.status);
      }
    }
  });

  it('only lists works whose image is actually on disk', () => {
    const files = rooms.flatMap((r) => r.works.map((w) => `${r.id}/${w.file}`));
    expect(files.length).toBeGreaterThan(0);
    for (const room of rooms) {
      for (const work of room.works) {
        expect(fs.existsSync(path.join(ASSETS, room.dir, work.file))).toBe(true);
      }
    }
  });

  it('returns nothing for a directory that does not exist', () => {
    expect(loadRooms('/no/such/place')).toEqual([]);
  });
});

describe('slug collisions', () => {
  it('counts rather than piling up suffixes', () => {
    const dir = tempDir('art-slug');
    const room = path.join(dir, 'dup');
    fs.mkdirSync(room);
    for (const f of ['a.jpg', 'b.jpg', 'c.jpg']) fs.writeFileSync(path.join(room, f), 'x');
    fs.writeFileSync(path.join(room, 'index.json'), JSON.stringify({
      collection: { id: 'dup', title: 'Dup' },
      works: [
        { file: 'a.jpg', title: 'Untitled' },
        { file: 'b.jpg', title: 'Untitled' },
        { file: 'c.jpg', title: 'Untitled' },
      ],
    }));
    const [loaded] = loadRooms(dir);
    expect(loaded.works.map((w) => w.slug)).toEqual(['untitled', 'untitled-2', 'untitled-3']);
  });
});

describe('hand-typed values', () => {
  /** The fixture's first work as it loads after `patch` is typed over it. */
  const typed = (patch: Record<string, unknown>) => {
    const dir = tempAssets('art-typed');
    editRoom(dir, 'shapes', (json) => Object.assign(json.works[0], patch));
    return loadRooms(dir).find((r) => r.id === 'shapes')!.works[0];
  };

  it('reads a status whatever its capitals', () => {
    expect(typed({ status: 'Sold' }).status).toBe('sold');
    expect(typed({ status: ' RESERVED ' }).status).toBe('reserved');
  });

  it('never offers a work whose status it does not understand', () => {
    for (const status of ['slod', 'gone', '', null, 1]) {
      expect(typed({ status }).status, String(status)).toBe('nfs');
    }
  });

  it('still offers a work with no status at all', () => {
    expect(typed({ status: undefined }).status).toBe('available');
  });

  it('reads a price written in quotes', () => {
    expect(typed({ price: '340' }).price).toBe(340);
    expect(typed({ price: '99.50' }).price).toBe(99.5);
  });

  it('does not guess at a price that is not a plain number', () => {
    for (const price of ['$340', '1,200', 'ask', '', -5, null, true]) {
      expect(typed({ price }).price, String(price)).toBeUndefined();
    }
  });

  it('takes a number where text belongs, and drops anything else', () => {
    const w = typed({ title: 1984, description: 7, medium: 3, artist: ['a'], dimensions: {} });
    expect(w.title).toBe('1984');
    expect(w.slug).toBe('1984');
    expect(w.description).toBe('7');
    expect(w.medium).toBe('3');
    expect(w.artist).toBeUndefined();
    expect(w.dimensions).toBeUndefined();
  });

  it('does the same for the room itself', () => {
    const dir = tempAssets('art-typed');
    editRoom(dir, 'shapes', (json) => {
      Object.assign(json.collection, { title: 2024, subtitle: 5, description: 6 });
    });
    const room = loadRooms(dir).find((r) => r.id === 'shapes')!;
    expect([room.title, room.subtitle, room.description]).toEqual(['2024', '5', '6']);
  });

  it('matches a filename exactly, as the server\'s disk does', () => {
    // A Mac finds wide.jpg when asked for Wide.JPG; Linux, where this is
    // served, does not. Dropping it here too means it is noticed here.
    const dir = tempAssets('art-typed');
    editRoom(dir, 'shapes', (json) => {
      json.works[0].file = 'Wide.JPG';
      json.collection.cover = 'Wide.JPG';
    });
    const room = loadRooms(dir).find((r) => r.id === 'shapes')!;
    expect(room.works.map((w) => w.file)).not.toContain('Wide.JPG');
    expect(room.cover).toBeNull();
  });
});

describe('findWork', () => {
  it('finds a work by room and slug', () => {
    expect(findWork(rooms, 'shapes', 'wide')?.work.title).toBe('Wide');
  });
  it('returns null for an unknown room or slug', () => {
    expect(findWork(rooms, 'nope', 'wide')).toBeNull();
    expect(findWork(rooms, 'shapes', 'nope')).toBeNull();
  });
});

describe('the assets fixture itself', () => {
  it('marks at least one work sold, so the sold path is exercised', () => {
    const sold = rooms.flatMap((r) => r.works).filter((w) => w.status === 'sold');
    expect(sold.length).toBeGreaterThan(0);
  });
  it('reads from the fixtures, never the gallery content', () => {
    expect(ASSETS).toContain(path.join('test', 'fixtures', 'assets'));
  });
});
