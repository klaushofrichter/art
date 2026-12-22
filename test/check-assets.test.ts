import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ASSETS, editRoom, tempAssets } from './setup';

/** Run the content gate the way sync-assets.sh does, and report what a
 *  maintainer would actually see. */
function check(dir: string): { code: number; out: string } {
  try {
    const out = execFileSync('npx', ['tsx', 'scripts/check-assets.ts', dir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (err: any) {
    return { code: err.status ?? 1, out: `${err.stdout || ''}${err.stderr || ''}` };
  }
}

describe('the content gate', () => {
  it('passes a healthy directory', () => {
    const r = check(ASSETS);
    expect(r.code).toBe(0);
    expect(r.out).toContain('3 rooms, 5 works — ok');
  });

  it('reports a room whose id does not match its folder, instead of crashing', () => {
    // It used to build the file path from collection.id, so a mismatch threw
    // an unhandled ENOENT out of statSync — the only gate content gets before
    // production died with a stack trace rather than naming the problem.
    const dir = tempAssets('art-gate');
    const file = path.join(dir, 'shapes', 'index.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    json.collection.id = 'not-shapes';
    fs.writeFileSync(file, JSON.stringify(json));

    const r = check(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('must match the folder name');
    expect(r.out).not.toContain('ENOENT');
    expect(r.out).not.toMatch(/at Object\.statSync|Node\.js v/);
  });

  it('survives a picture disappearing while it runs', () => {
    const dir = tempAssets('art-gate');
    // Loadable, then gone: the manifest still lists it.
    const gone = path.join(dir, 'shapes', 'wide.jpg');
    const keep = fs.readFileSync(gone);
    fs.writeFileSync(path.join(dir, 'shapes', '.keep'), keep);
    fs.rmSync(gone);
    const r = check(dir);
    expect(r.out).not.toContain('ENOENT');
  });

  /** What the gate says about the fixtures after one edit to "shapes". */
  const refusal = (edit: (json: any, dir: string) => void) => {
    const dir = tempAssets('art-gate');
    editRoom(dir, 'shapes', (json) => edit(json, path.join(dir, 'shapes')));
    const r = check(dir);
    expect(r.code).toBe(1);
    return r.out;
  };

  it('refuses a status it does not know', () => {
    expect(refusal((j) => { j.works[0].status = 'slod'; })).toContain('status "slod"');
  });

  it('refuses a price that is not a plain number', () => {
    expect(refusal((j) => { j.works[0].price = '$340'; })).toContain('price "$340"');
  });

  it('refuses a list where text belongs', () => {
    expect(refusal((j) => { j.works[0].description = ['a', 'b']; })).toContain('"description"');
  });

  it('refuses an id used twice, in one room or across two', () => {
    expect(refusal((j) => { j.works[0].uid = j.works[1].uid; })).toContain('uid "fixtall1"');
    expect(refusal((j) => { j.works[0].uid = 'fixprint'; })).toContain('uid "fixprint"');
  });

  it('refuses a format the site does not serve', () => {
    const heic = (dir: string) => fs.copyFileSync(path.join(dir, 'wide.jpg'), path.join(dir, 'new.heic'));
    expect(refusal((j, dir) => { heic(dir); j.works[0].file = 'new.heic'; })).toContain('new.heic');
    expect(refusal((j, dir) => { heic(dir); j.works[0].views = [{ file: 'new.heic' }]; })).toContain('new.heic');
    expect(refusal((j, dir) => { heic(dir); j.collection.cover = 'new.heic'; })).toContain('new.heic');
  });

  it('refuses a filename that is only right on a Mac', () => {
    expect(refusal((j) => { j.works[0].file = 'Wide.JPG'; })).toContain('is called wide.jpg');
  });
});
