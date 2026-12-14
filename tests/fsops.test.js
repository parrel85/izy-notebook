'use strict';
// fsops.dirEmpty: un quaderno eliminato altrove va nel cestino solo se la cartella è vuota.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../fsops');

test('dirEmpty: vuota, con "allegati" vuota o solo file nascosti → vuota; altrimenti no', () => {
  const f = fs.mkdtempSync(path.join(os.tmpdir(), 'quaderno-'));
  try {
    assert.deepEqual(run('dirEmpty', f, 'Manca'), { ok: true, empty: true });
    fs.mkdirSync(path.join(f, 'Fisica', 'allegati'), { recursive: true });
    fs.writeFileSync(path.join(f, 'Fisica', '.DS_Store'), '');
    assert.equal(run('dirEmpty', f, 'Fisica').empty, true);
    fs.writeFileSync(path.join(f, 'Fisica', 'allegati', 'a.png'), 'x');
    assert.equal(run('dirEmpty', f, 'Fisica').empty, false);
    fs.unlinkSync(path.join(f, 'Fisica', 'allegati', 'a.png'));
    fs.writeFileSync(path.join(f, 'Fisica', 'appunti.pdf'), 'x');
    assert.equal(run('dirEmpty', f, 'Fisica').empty, false);
    assert.ok(run('dirEmpty', f, '../x').error, 'percorso non valido rifiutato');
  } finally { fs.rmSync(f, { recursive: true, force: true }); }
});
