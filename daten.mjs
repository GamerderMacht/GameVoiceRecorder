import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg, rendern } from './ton.mjs';

export const ORDNER = process.env.VOICE_DATEN ?? path.join(import.meta.dirname, 'Aufnahmen');

// Fehler, die der Nutzer selbst beheben kann. Alles andere ist ein Programmfehler.
export class Eingabefehler extends Error {}

export function kennung(name) {
  const k = String(name ?? '').normalize('NFC').toLowerCase()
    .replaceAll('ä', 'ae').replaceAll('ö', 'oe').replaceAll('ü', 'ue').replaceAll('ß', 'ss')
    .normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!k) throw new Eingabefehler('Spiel und Person brauchen einen Namen mit Buchstaben oder Zahlen.');
  // Windows erlaubt keine Ordner mit diesen Namen.
  return /^(con|prn|aux|nul|com\d|lpt\d)$/.test(k) ? `${k}_` : k;
}

const listendatei = (spiel) => path.join(ORDNER, spiel, 'lines.json');
export const takeDatei = (spiel, line, nr) => path.join(ORDNER, spiel, line.person, 'takes', `${line.id}_${nr}.wav`);
export const fertigDatei = (spiel, line) => path.join(ORDNER, spiel, line.person, `${line.id}.wav`);

// Studio und CLI schreiben gleichzeitig in dieselben Listen, deshalb immer nur einer.
function mitSperre(tun) {
  const sperre = path.join(ORDNER, '.sperre');
  fs.mkdirSync(ORDNER, { recursive: true });
  for (let versuch = 0; ; versuch++) {
    try { fs.mkdirSync(sperre); break; } catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e;
      // Gehalten wird sie nur Millisekunden. Nach 5 s ist sie von einem Absturz übrig.
      if (versuch === 250) fs.rmSync(sperre, { recursive: true, force: true });
      if (versuch > 260) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try { return tun(); } finally { fs.rmdirSync(sperre); }
}

const lesen = (spiel) => {
  try { return JSON.parse(fs.readFileSync(listendatei(spiel), 'utf8')); } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`${listendatei(spiel)} ist beschädigt: ${e.message}`);
    throw e;
  }
};

export const alleSpiele = () => mitSperre(() => Object.fromEntries(
  fs.readdirSync(ORDNER).filter((s) => fs.existsSync(listendatei(s))).map((s) => [s, lesen(s)])));

function aendern(spiel, tun, neu) {
  return mitSperre(() => {
    const datei = listendatei(spiel);
    if (!neu && !fs.existsSync(datei)) throw new Eingabefehler(`Das Spiel „${spiel}“ gibt es nicht.`);
    const daten = fs.existsSync(datei) ? lesen(spiel) : neu;
    const ergebnis = tun(daten);
    fs.mkdirSync(path.dirname(datei), { recursive: true });
    fs.writeFileSync(`${datei}.neu`, JSON.stringify(daten, null, 2));
    fs.renameSync(`${datei}.neu`, datei);
    return ergebnis;
  });
}

function finden(daten, id) {
  const line = daten.lines.find((l) => l.id === id);
  if (!line) throw new Eingabefehler(`Die Line „${id}“ gibt es nicht.`);
  return line;
}

function holen(spielName, id) {
  const spiel = kennung(spielName);
  const daten = alleSpiele()[spiel];
  if (!daten) throw new Eingabefehler(`Das Spiel „${spielName}“ gibt es nicht.`);
  const line = finden(daten, id);
  return { spiel, daten, line, person: daten.personen[line.person] };
}

const texte = ({ text, regie, szene }) => {
  if (!String(text ?? '').trim()) throw new Eingabefehler('Der Text fehlt.');
  return { text: String(text).trim(), regie: String(regie ?? '').trim(), szene: String(szene ?? '').trim() };
};

export function lineAnlegen({ spiel: spielName, person: personName, von = 'dir', ...rest }) {
  const spiel = kennung(spielName), person = kennung(personName);
  const inhalt = texte(rest);
  return aendern(spiel, (daten) => {
    if (!Object.hasOwn(daten.personen, person)) daten.personen[person] = { name: String(personName).trim(), saeubern: true };
    const nr = Math.max(0, ...daten.lines.filter((l) => l.person === person).map((l) => Number(l.id.slice(person.length + 1)))) + 1;
    const line = { id: `${person}_${String(nr).padStart(3, '0')}`, person, ...inhalt, von, takes: [], take: 0, fertig: false };
    daten.lines.push(line);
    return { spiel, id: line.id };
  }, { name: String(spielName).trim(), personen: {}, lines: [] });
}

export function lineAendern({ spiel, id, ...rest }) {
  const inhalt = texte(rest);
  aendern(kennung(spiel), (daten) => {
    const line = finden(daten, id);
    if (line.text !== inhalt.text) line.fertig = false;
    Object.assign(line, inhalt);
  });
}

export function takeWaehlen({ spiel, id, take, start, ende }) {
  aendern(kennung(spiel), (daten) => {
    const line = finden(daten, id);
    if (!line.takes[take - 1]) throw new Eingabefehler('Diesen Take gibt es nicht.');
    if (!(start >= 0) || !(ende === null || ende > start)) throw new Eingabefehler('Das Ende muss nach dem Anfang liegen.');
    line.takes[take - 1] = { start, ende };
    Object.assign(line, { take, fertig: false });
  });
}

const istLeer = (datei) => !fs.existsSync(datei) || fs.statSync(datei).size < 1000;

export async function takeHinzufuegen(spielName, id, quelle, schnitt = { start: 0, ende: null }) {
  const { spiel, line } = holen(spielName, id);
  const nr = line.takes.length + 1;
  const ziel = takeDatei(spiel, line, nr);
  fs.mkdirSync(path.dirname(ziel), { recursive: true });
  await ffmpeg('-i', quelle, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s24le', ziel);
  if (istLeer(ziel)) throw new Eingabefehler('Die Aufnahme ist leer. Nimm sie nochmal auf.');
  aendern(spiel, (daten) => {
    const l = finden(daten, id);
    l.takes.push(schnitt);
    Object.assign(l, { take: nr, fertig: false });
  });
  return ziel;
}

export async function takeKopieren({ spiel: spielName, id }) {
  const { spiel, line } = holen(spielName, id);
  if (!line.take) throw new Eingabefehler('Nimm zuerst einen Take auf.');
  return takeHinzufuegen(spiel, id, takeDatei(spiel, line, line.take), line.takes[line.take - 1]);
}

export async function vorschau(spielName, id, ziel) {
  const { spiel, line, person } = holen(spielName, id);
  if (!line.take) throw new Eingabefehler('Nimm zuerst einen Take auf.');
  await rendern(takeDatei(spiel, line, line.take), ziel, person.saeubern, line.takes[line.take - 1]);
  if (istLeer(ziel)) throw new Eingabefehler('In diesem Take ist nichts zu hören. Nimm ihn nochmal auf oder schalte das Säubern aus.');
}

export async function fertigstellen({ spiel: spielName, id }) {
  const { spiel, line } = holen(spielName, id);
  const ziel = fertigDatei(spiel, line);
  // Erst daneben rendern, damit eine gute fertige Datei nie durch eine kaputte ersetzt wird.
  const neu = ziel.replace(/\.wav$/, '.neu.wav');
  try {
    await vorschau(spiel, id, neu);
    fs.renameSync(neu, ziel);
  } finally { fs.rmSync(neu, { force: true }); }
  aendern(spiel, (daten) => { finden(daten, id).fertig = true; });
}

export async function saeubernSetzen({ spiel: spielName, person, saeubern }) {
  const spiel = kennung(spielName);
  const fertige = aendern(spiel, (daten) => {
    if (!Object.hasOwn(daten.personen, person)) throw new Eingabefehler('Diese Person gibt es nicht.');
    daten.personen[person].saeubern = Boolean(saeubern);
    return daten.lines.filter((l) => l.person === person && l.fertig);
  });
  // shortcut: rendert alle fertigen Lines der Person nacheinander, ab etwa 100 Lines im Hintergrund machen
  for (const line of fertige) await fertigstellen({ spiel, id: line.id });
}

export function exportieren(spielName, ziel) {
  const spiel = kennung(spielName);
  const daten = alleSpiele()[spiel];
  if (!daten) throw new Eingabefehler(`Das Spiel „${spielName}“ gibt es nicht.`);
  return daten.lines.filter((l) => l.fertig).map((line) => {
    const datei = path.join(ziel, line.person, `${line.id}.wav`);
    fs.mkdirSync(path.dirname(datei), { recursive: true });
    fs.copyFileSync(fertigDatei(spiel, line), datei);
    return datei;
  });
}
