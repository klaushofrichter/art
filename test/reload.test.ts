import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { tempAssets, appAt } from './setup';

let dir: string;

beforeEach(() => {
  dir = tempAssets('art-reload');
});

describe('reloading content under a running server', () => {
  it('picks up a change without a restart', async () => {
    const app = appAt(dir);
    expect((await request(app).get('/health')).body.rooms).toBe(3);

    fs.rmSync(path.join(dir, 'prints'), { recursive: true });
    expect(app.reloadContent()).toBe(true);

    const res = await request(app).get('/health');
    expect(res.body.rooms).toBe(2);
    expect(res.body.works).toBe(3);
  });

  it('re-renders the page, not just the counts', async () => {
    const app = appAt(dir);
    expect((await request(app).get('/')).text).toContain('First Print');
    fs.rmSync(path.join(dir, 'prints'), { recursive: true });
    app.reloadContent();
    expect((await request(app).get('/')).text).not.toContain('First Print');
  });

  it('keeps the gallery it has when the new content will not parse', async () => {
    const app = appAt(dir);
    fs.writeFileSync(path.join(dir, 'shapes', 'index.json'), '{ not json');

    expect(app.reloadContent()).toBe(false);
    const res = await request(app).get('/health');
    expect(res.body.rooms).toBe(3);        // unchanged
    expect((await request(app).get('/')).status).toBe(200);
  });

  it('keeps all of what it has when the new content loads but will not render', async () => {
    const app = appAt(dir);
    const before = app.rooms();
    // Parses, and gets past the loader; rendering it is what throws.
    const file = path.join(dir, 'prints', 'index.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    json.works[0].description = 5;
    fs.writeFileSync(file, JSON.stringify(json));

    expect(app.reloadContent()).toBe(false);
    // Not only the page: /buy and /health read the rooms themselves.
    expect(app.rooms()).toBe(before);
  });

  it('keeps the gallery it has when the content disappears', async () => {
    // a half-finished sync, or a volume that failed to mount
    const app = appAt(dir);
    for (const room of fs.readdirSync(dir)) {
      fs.rmSync(path.join(dir, room), { recursive: true });
    }
    expect(app.reloadContent()).toBe(false);
    expect((await request(app).get('/health')).body.rooms).toBe(3);
  });
});
