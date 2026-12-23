import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-'));
process.env.VOICE_DATEN = path.join(tmp, 'Aufnahmen');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { rendern } = await import('./ton.mjs');
const daten = await import('./daten.mjs');
const cli = (...args) => promisify(execFile)(process.execPath, [path.join(import.meta.dirname, 'voice.mjs'), ...args]);

// 1 s Stille, 2 s Ton, 1 s Stille
const quelle = path.join(tmp, 'quelle.wav'), stille = path.join(tmp, 'stille.wav');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
  "aevalsrc='between(t,1,3)*0.3*(sin(2*PI*150*t)+sin(2*PI*900*t)*0.5)':d=4:s=48000", quelle]);
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '2', stille]);

const messen = (datei) => {
  const { stderr } = spawnSync('ffmpeg', ['-i', datei, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  return { max: Number(stderr.match(/max_volume: (\S+) dB/)[1]), dauer: Number(stderr.match(/Duration: 00:00:([\d.]+)/)[1]) };
};
const line = (spiel, id) => daten.alleSpiele()[spiel].lines.find((l) => l.id === id);

test('Säubern liefert guten Pegel, schneidet Stille am Rand weg und behält leise Wortenden', async () => {
  const leise = path.join(tmp, 'leise.wav'), ziel = path.join(tmp, 'ziel.wav');
  // Spitze etwa -18 dB wie bei einem leisen Mikrofon, die letzte halbe Sekunde ist nochmal 25 dB leiser.
  execFileSync('ffmpeg', ['-v', 'error', '-i', quelle, '-af', "volume='if(gt(t,2.5),0.018,0.32)':eval=frame", leise]);
  for (const datei of [quelle, leise]) {
    await rendern(datei, ziel, true, { start: 0, ende: null });
    const { max, dauer } = messen(ziel);
    assert.ok(max > -20 && max <= -0.5, `Spitze ${max} dB`);
    assert.ok(dauer > 2 && dauer < 2.6, `${dauer} s`);
  }
});

test('Kennungen sind sichere Ordnernamen', () => {
  assert.equal(daten.kennung(' Händler  Größe '), 'haendler_groesse');
  assert.equal(daten.kennung('Hélène'), 'helene');
  assert.equal(daten.kennung('../../Windows'), 'windows');
  assert.equal(daten.kennung('Aux'), 'aux_');
  assert.throws(() => daten.kennung('!!!'), daten.Eingabefehler);
});

test('von der Line bis zum Export', async () => {
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Dungeon Quest', person: 'Händler', text: 'Hallo' });
  assert.equal(id, 'haendler_001');
  await assert.rejects(daten.fertigstellen({ spiel, id }), daten.Eingabefehler);

  await daten.takeHinzufuegen(spiel, id, quelle);
  await daten.takeHinzufuegen(spiel, id, quelle);
  daten.takeWaehlen({ spiel, id, take: 1, start: 1, ende: 2 });
  await daten.fertigstellen({ spiel, id });
  const datei = daten.fertigDatei(spiel, line(spiel, id));
  assert.ok(messen(datei).dauer < 1.3, 'Schnitt wirkt');

  const original = fs.readFileSync(daten.takeDatei(spiel, line(spiel, id), 1));
  const vorher = fs.readFileSync(datei);
  await daten.personSetzen({ spiel, person: 'haendler', saeubern: false, stimme: 'original' });
  assert.notDeepEqual(fs.readFileSync(datei), vorher, 'fertige Lines werden neu berechnet');
  assert.deepEqual(fs.readFileSync(daten.takeDatei(spiel, line(spiel, id), 1)), original, 'Original bleibt');

  const { stdout } = await cli('export', '--spiel', 'Dungeon Quest', '--ziel', path.join(tmp, 'spiel'));
  assert.match(stdout, /1 fertige Lines/);
  assert.ok(fs.existsSync(path.join(tmp, 'spiel', 'haendler_001.wav')));

  daten.lineAendern({ spiel, id, text: 'Guten Tag' });
  assert.equal(line(spiel, id).fertig, false, 'neuer Text muss neu gesprochen werden');
});

test('ein stummer Take wird nicht fertig', async () => {
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Stumm', person: 'Geist', text: 'Buh' });
  await daten.takeHinzufuegen(spiel, id, stille);
  await assert.rejects(daten.fertigstellen({ spiel, id }), daten.Eingabefehler);
  assert.equal(line(spiel, id).fertig, false);
});

test('Umwandeln läuft im Hintergrund und verwirft Veraltetes', async () => {
  const sofort = (tun) => tun();
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Wandel', person: 'Radio', text: 'Hallo' });
  await daten.takeHinzufuegen(spiel, id, quelle);
  await assert.rejects(daten.personSetzen({ spiel, person: 'radio', saeubern: true, stimme: 'ich' }), daten.Eingabefehler, 'ohne Stimmprobe');
  await assert.rejects(daten.stimmprobeSetzen({ spiel, id }), daten.Eingabefehler, 'zu kurz');
  await daten.fertigstellen({ spiel, id });
  await daten.personSetzen({ spiel, person: 'radio', saeubern: true, stimme: 'beispiel' });
  assert.deepEqual([line(spiel, id).fertig, line(spiel, id).inArbeit], [false, true]);

  const datei = daten.fertigDatei(spiel, line(spiel, id));
  const kopie = async (von, nach) => fs.writeFileSync(nach, 'umgewandelt');
  // Während des Umwandelns kommt ein neuer Take: das alte Ergebnis darf nicht als fertig gelten.
  await daten.naechsteUmwandeln(sofort, async (...a) => { await kopie(...a); await daten.takeHinzufuegen(spiel, id, quelle); });
  assert.equal(line(spiel, id).fertig, false);
  assert.notEqual(fs.readFileSync(datei, 'utf8'), 'umgewandelt');
  assert.equal(await daten.naechsteUmwandeln(sofort, kopie), false, 'der neue Take wartet auf „Fertig“');

  await daten.fertigstellen({ spiel, id });
  await assert.rejects(daten.naechsteUmwandeln(sofort, async () => { throw new Error('kaputt'); }));
  assert.equal(line(spiel, id).fehler, true);
  assert.equal(await daten.naechsteUmwandeln(sofort, kopie), false, 'kein endloses Wiederholen');

  await daten.fertigstellen({ spiel, id });
  assert.equal(await daten.naechsteUmwandeln(sofort, kopie), true);
  assert.equal(line(spiel, id).fertig, true);
  assert.equal(fs.readFileSync(datei, 'utf8'), 'umgewandelt');
  assert.deepEqual(fs.readdirSync(path.dirname(datei)).sort(), [`${id}.wav`, 'takes']);
});

test('jede auswählbare Stimme wird mit ihrer eigenen Probe umgewandelt', async () => {
  const auswahl = fs.readFileSync(path.join(import.meta.dirname, 'index.html'), 'utf8').match(/<select id="stimme">.*?<\/select>/s)[0];
  const namen = [...auswahl.matchAll(/value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(namen.slice(3).sort(), [...daten.FREMDE_STIMMEN].sort());
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Stimmen', person: 'Mom', text: 'Sam?' });
  await daten.takeHinzufuegen(spiel, id, quelle);
  await daten.fertigstellen({ spiel, id });
  for (const stimme of daten.FREMDE_STIMMEN) {
    await daten.personSetzen({ spiel, person: 'mom', saeubern: true, stimme });
    await daten.naechsteUmwandeln((tun) => tun(), async (von, nach, probe) => {
      assert.equal(path.basename(probe), `${stimme}.flac`);
      assert.ok(fs.existsSync(probe));
      fs.writeFileSync(nach, 'x');
    });
    assert.equal(line(spiel, id).fertig, true);
  }
});

test('gelöschte Lines bleiben im Papierkorb, ihre Nummer kommt nicht wieder', async () => {
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Weg', person: 'Wache', text: 'Halt' });
  await daten.takeHinzufuegen(spiel, id, quelle);
  await daten.fertigstellen({ spiel, id });
  daten.lineLoeschen({ spiel, id });
  assert.equal(daten.alleSpiele()[spiel].lines.length, 0);
  assert.deepEqual(fs.readdirSync(path.join(process.env.VOICE_DATEN, spiel, 'geloescht')).sort(), ['wache_001.json', 'wache_001.wav', 'wache_001_1.wav']);
  assert.equal(daten.lineAnlegen({ spiel, person: 'Wache', text: 'Wer da?' }).id, 'wache_002');
  assert.throws(() => daten.lineLoeschen({ spiel, id }), daten.Eingabefehler);
});

test('ein gelöschter Take lässt die anderen unberührt', async () => {
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Takes', person: 'Wache', text: 'Halt' });
  for (let i = 0; i < 3; i++) await daten.takeHinzufuegen(spiel, id, quelle);
  await daten.fertigstellen({ spiel, id });
  daten.takeLoeschen({ spiel, id, take: 1 });
  assert.deepEqual([line(spiel, id).take, line(spiel, id).fertig], [3, true], 'nicht der gewählte: Line bleibt fertig');
  daten.takeLoeschen({ spiel, id, take: 3 });
  assert.deepEqual([line(spiel, id).take, line(spiel, id).fertig], [2, false]);
  assert.throws(() => daten.takeWaehlen({ spiel, id, take: 3, start: 0, ende: null }), daten.Eingabefehler);
  await daten.takeHinzufuegen(spiel, id, quelle);
  assert.equal(line(spiel, id).take, 4, 'Nummern kommen nicht wieder');
  for (const take of [2, 4]) daten.takeLoeschen({ spiel, id, take });
  assert.equal(line(spiel, id).take, 0);
  await assert.rejects(daten.fertigstellen({ spiel, id }), daten.Eingabefehler);
  assert.equal(fs.readdirSync(path.join(process.env.VOICE_DATEN, spiel, 'geloescht')).length, 4);
});

test('fertige Lines landen von selbst im verknüpften Ordner', async () => {
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Unity', person: 'Wache', text: 'Halt' });
  const ordner = path.join(tmp, 'Voice'), kopie = path.join(ordner, `${id}.wav`);
  const gleich = () => fs.readFileSync(kopie).equals(fs.readFileSync(daten.fertigDatei(spiel, line(spiel, id))));
  await assert.rejects(cli('export', '--spiel', 'Unity'), /verknüpft/);
  for (const falsch of ['Assets/Voice', path.join(tmp, 'fehlt', 'Voice'), quelle])
    assert.throws(() => daten.projektSetzen({ spiel, ordner: falsch }), daten.Eingabefehler);
  daten.projektSetzen({ spiel, ordner: `"${ordner}"` });
  await daten.takeHinzufuegen(spiel, id, quelle);
  daten.stand();
  assert.equal(fs.existsSync(kopie), false, 'erst nach „Fertig“');
  await daten.fertigstellen({ spiel, id });
  assert.equal(daten.stand()[spiel].imSpiel, 1);
  assert.ok(gleich());

  daten.takeWaehlen({ spiel, id, take: 1, start: 1, ende: 2 });
  daten.stand();
  assert.ok(fs.existsSync(kopie), 'bis zum neuen „Fertig“ bleibt die alte Fassung im Spiel');
  await daten.fertigstellen({ spiel, id });
  daten.stand();
  assert.ok(gleich(), 'neue Fassung ersetzt die alte');

  fs.rmSync(ordner, { recursive: true });
  assert.match(daten.stand()[spiel].projektFehler, /nicht mehr da/);
  assert.equal(fs.existsSync(ordner), false);
  daten.projektSetzen({ spiel, ordner: '' });
  assert.equal(daten.stand()[spiel].projekt, undefined);
});

test('Agenten haken mit einem Sound ab, aber nie über eine Aufnahme', async () => {
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Sammlung', person: 'Radio', text: 'Hallo' });
  const fertig = (datei) => cli('fertig', '--spiel', 'Sammlung', '--id', id, '--datei', datei);
  await assert.rejects(fertig(path.join(tmp, 'fehlt.wav')));
  await fertig(quelle);
  assert.equal(line(spiel, id).fertig, true);
  assert.equal(line(spiel, id).takes[0].sammlung, 'quelle.wav');
  assert.ok(fs.existsSync(daten.fertigDatei(spiel, line(spiel, id))));
  await assert.rejects(fertig(quelle), /schon eine Aufnahme/);
  assert.equal(line(spiel, id).takes.length, 1);
});

test('ungültige Eingaben ändern nichts', async () => {
  const { spiel, id } = daten.lineAnlegen({ spiel: 'Prüfung', person: 'Wache', text: 'Halt' });
  await assert.rejects(daten.personSetzen({ spiel, person: 'constructor', saeubern: true, stimme: 'original' }), daten.Eingabefehler);
  assert.throws(() => daten.takeWaehlen({ spiel, id, take: 1, start: 0, ende: null }), daten.Eingabefehler);
  assert.throws(() => daten.lineAnlegen({ spiel, person: 'Wache', text: ' ' }), daten.Eingabefehler);
  await assert.rejects(cli('add', '--spiel', 'Prüfung', '--person', 'Neu', '--text', 'x', '--stimme', 'gibtsnicht'));
  assert.equal(daten.alleSpiele()[spiel].lines.length, 1);
});

test('gleichzeitige Aufträge gehen nicht verloren', async () => {
  await Promise.all(Array.from({ length: 12 }, (_, i) => cli('add', '--spiel', 'Viele', '--person', 'Wache', '--text', `Satz ${i}`, '--von', 'Astra')));
  const ids = daten.alleSpiele().viele.lines.map((l) => l.id);
  assert.equal(new Set(ids).size, 12);
  assert.equal(daten.alleSpiele().viele.lines[0].von, 'Astra');
});
