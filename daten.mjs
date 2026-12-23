import fs from 'node:fs';
import path from 'node:path';
import { chatterboxDa, ffmpeg, rendern, umwandeln } from './ton.mjs';

export const ORDNER = process.env.VOICE_DATEN ?? path.join(import.meta.dirname, 'Aufnahmen');

const STIMMPROBE = path.join(ORDNER, 'meine-stimme.wav');
const FREMDE = path.join(import.meta.dirname, 'stimmen');
export const FREMDE_STIMMEN = fs.readdirSync(FREMDE).filter((f) => f.endsWith('.flac')).map((f) => path.parse(f).name);
const STIMMEN = ['original', 'ich', 'beispiel', ...FREMDE_STIMMEN];
export const stimmprobe = (stimme) => stimme === 'ich' ? STIMMPROBE : FREMDE_STIMMEN.includes(stimme) ? path.join(FREMDE, `${stimme}.flac`) : undefined;
const istUmgewandelt = (person) => (person.stimme ?? 'original') !== 'original';
const OFFEN = { fertig: false, inArbeit: undefined, fehler: undefined };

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
    // letzteNr: Nummern gelöschter Lines kommen nie wieder, das Spiel könnte sie noch benutzen.
    const nr = Math.max(daten.personen[person].letzteNr ?? 0, ...daten.lines.filter((l) => l.person === person).map((l) => Number(l.id.slice(person.length + 1)))) + 1;
    const line = { id: `${person}_${String(nr).padStart(3, '0')}`, person, ...inhalt, von, takes: [], take: 0, fertig: false };
    daten.lines.push(line);
    return { spiel, id: line.id };
  }, { name: String(spielName).trim(), personen: {}, lines: [] });
}

export function lineAendern({ spiel, id, ...rest }) {
  const inhalt = texte(rest);
  aendern(kennung(spiel), (daten) => {
    const line = finden(daten, id);
    if (line.text !== inhalt.text) Object.assign(line, OFFEN);
    Object.assign(line, inhalt);
  });
}

// Nichts geht verloren: Dateien und Text wandern in den Ordner „geloescht“ des Spiels.
export function lineLoeschen({ spiel: spielName, id }) {
  const spiel = kennung(spielName);
  aendern(spiel, (daten) => {
    const line = finden(daten, id), person = daten.personen[line.person];
    const korb = path.join(ORDNER, spiel, 'geloescht');
    fs.mkdirSync(korb, { recursive: true });
    fs.writeFileSync(path.join(korb, `${id}.json`), JSON.stringify(line, null, 2));
    for (const datei of [fertigDatei(spiel, line), ...line.takes.map((_, i) => takeDatei(spiel, line, i + 1))])
      if (fs.existsSync(datei)) fs.renameSync(datei, path.join(korb, path.basename(datei)));
    person.letzteNr = Math.max(person.letzteNr ?? 0, Number(id.slice(line.person.length + 1)));
    daten.lines = daten.lines.filter((l) => l !== line);
  });
}

// Der Platz bleibt als null stehen, damit die anderen Takes ihre Nummer und Datei behalten.
export function takeLoeschen({ spiel: spielName, id, take }) {
  const spiel = kennung(spielName);
  aendern(spiel, (daten) => {
    const line = finden(daten, id);
    if (!line.takes[take - 1]) throw new Eingabefehler('Diesen Take gibt es nicht.');
    const datei = takeDatei(spiel, line, take), korb = path.join(ORDNER, spiel, 'geloescht');
    fs.mkdirSync(korb, { recursive: true });
    if (fs.existsSync(datei)) fs.renameSync(datei, path.join(korb, path.basename(datei)));
    line.takes[take - 1] = null;
    if (line.take === take) Object.assign(line, OFFEN, { take: line.takes.findLastIndex(Boolean) + 1 });
  });
}

// Für Agenten: hakt eine Line mit einem Sound aus der Sammlung des Nutzers ab. Eigene Aufnahmen haben immer Vorrang.
export async function ausSammlung({ spiel, id, datei }) {
  if (!datei || !fs.existsSync(datei)) throw new Eingabefehler(`Die Datei „${datei ?? ''}“ gibt es nicht.`);
  if (holen(spiel, id).line.takes.some(Boolean)) throw new Eingabefehler(`„${id}“ hat schon eine Aufnahme. Darüber entscheidet der Nutzer im Studio.`);
  await takeHinzufuegen(spiel, id, datei, { start: 0, ende: null, sammlung: path.basename(datei) });
  await fertigstellen({ spiel, id });
  return holen(spiel, id).line;
}

export function takeWaehlen({ spiel, id, take, start, ende }) {
  aendern(kennung(spiel), (daten) => {
    const line = finden(daten, id);
    if (!line.takes[take - 1]) throw new Eingabefehler('Diesen Take gibt es nicht.');
    if (!(start >= 0) || !(ende === null || ende > start)) throw new Eingabefehler('Das Ende muss nach dem Anfang liegen.');
    Object.assign(line.takes[take - 1], { start, ende });
    Object.assign(line, OFFEN, { take });
  });
}

const istLeer = (datei) => !fs.existsSync(datei) || fs.statSync(datei).size < 1000;

export async function takeHinzufuegen(spielName, id, quelle, schnitt = { start: 0, ende: null }) {
  const { spiel, line } = holen(spielName, id);
  // Die Nummer steht erst unter der Sperre fest, sonst könnten Studio und CLI denselben Take überschreiben.
  const neu = takeDatei(spiel, line, `neu_${process.pid}`);
  fs.mkdirSync(path.dirname(neu), { recursive: true });
  try {
    await ffmpeg('-i', quelle, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s24le', neu);
    if (istLeer(neu)) throw new Eingabefehler('Die Aufnahme ist leer. Nimm sie nochmal auf.');
    return aendern(spiel, (daten) => {
      const l = finden(daten, id);
      const ziel = takeDatei(spiel, l, l.takes.length + 1);
      fs.renameSync(neu, ziel);
      l.takes.push(schnitt);
      Object.assign(l, OFFEN, { take: l.takes.length });
      return ziel;
    });
  } finally { fs.rmSync(neu, { force: true }); }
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
  const { spiel, line, person } = holen(spielName, id);
  if (!line.take) throw new Eingabefehler('Nimm zuerst einen Take auf.');
  // Umwandeln dauert etwa eine halbe Minute, das macht naechsteUmwandeln() im Hintergrund.
  if (istUmgewandelt(person)) return aendern(spiel, (daten) => { Object.assign(finden(daten, id), OFFEN, { inArbeit: true }); });
  const ziel = fertigDatei(spiel, line);
  // Erst daneben rendern, damit eine gute fertige Datei nie durch eine kaputte ersetzt wird.
  const neu = ziel.replace(/\.wav$/, '.neu.wav');
  try {
    await vorschau(spiel, id, neu);
    fs.renameSync(neu, ziel);
  } finally { fs.rmSync(neu, { force: true }); }
  aendern(spiel, (daten) => { Object.assign(finden(daten, id), OFFEN, { fertig: true }); });
}

// Gibt false zurück, wenn nichts wartet. nacheinander reiht kurze Schritte ein, das lange Umwandeln blockiert niemanden.
export async function naechsteUmwandeln(nacheinander, umwandelnMit = umwandeln) {
  const [spiel, daten] = Object.entries(alleSpiele()).find(([, d]) => d.lines.some((l) => l.inArbeit)) ?? [];
  if (!spiel) return false;
  const line = daten.lines.find((l) => l.inArbeit);
  const zustand = (d) => { const l = d.lines.find((x) => x.id === line.id); return l && JSON.stringify([l.inArbeit, l.take, l.takes[l.take - 1], d.personen[l.person]]); };
  const vorher = zustand(daten), ziel = fertigDatei(spiel, line);
  const quelle = ziel.replace(/\.wav$/, '.quelle.wav'), neu = ziel.replace(/\.wav$/, '.stimme.wav');
  try {
    await nacheinander(() => vorschau(spiel, line.id, quelle));
    await umwandelnMit(quelle, neu, stimmprobe(daten.personen[line.person].stimme));
    await nacheinander(() => aendern(spiel, (d) => {
      // Inzwischen geändert: verwerfen. Wartet die Line noch, kommt sie im nächsten Durchgang neu dran.
      if (zustand(d) !== vorher) return;
      fs.renameSync(neu, ziel);
      Object.assign(finden(d, line.id), OFFEN, { fertig: true });
    }));
  } catch (e) {
    aendern(spiel, (d) => { if (zustand(d) === vorher) Object.assign(finden(d, line.id), OFFEN, { fehler: true }); });
    throw e;
  } finally { for (const datei of [quelle, neu]) fs.rmSync(datei, { force: true }); }
  return true;
}

export async function personSetzen({ spiel: spielName, person, saeubern, stimme }) {
  const spiel = kennung(spielName);
  if (!STIMMEN.includes(stimme)) throw new Eingabefehler('Diese Stimme gibt es nicht.');
  if (stimme !== 'original' && !chatterboxDa()) throw new Eingabefehler('Chatterbox ist nicht eingerichtet. Die Anleitung steht in der README.');
  if (stimme === 'ich' && !fs.existsSync(STIMMPROBE)) throw new Eingabefehler('Such dir zuerst einen guten Take aus und klick auf „Als meine Stimme merken“.');
  const betroffen = aendern(spiel, (daten) => {
    if (!Object.hasOwn(daten.personen, person)) throw new Eingabefehler('Diese Person gibt es nicht.');
    Object.assign(daten.personen[person], { saeubern: Boolean(saeubern), stimme });
    return daten.lines.filter((l) => l.person === person && (l.fertig || l.inArbeit));
  });
  // shortcut: rendert alle fertigen Lines der Person nacheinander, ab etwa 100 Lines im Hintergrund machen
  for (const line of betroffen) await fertigstellen({ spiel, id: line.id });
}

// Gilt für alle Spiele, aber nur für Lines, die danach fertig werden.
export async function stimmprobeSetzen({ spiel: spielName, id }) {
  const { spiel, line } = holen(spielName, id);
  if (!line.take) throw new Eingabefehler('Nimm zuerst einen Take auf.');
  const neu = path.join(ORDNER, 'meine-stimme.neu.wav');
  try {
    // Ohne Säubern, denn das nimmt der Stimme Höhen.
    await rendern(takeDatei(spiel, line, line.take), neu, false, line.takes[line.take - 1]);
    if (fs.statSync(neu).size < 5 * 48000 * 2) throw new Eingabefehler('Die Stimmprobe ist zu kurz. Nimm einen Take mit mindestens 5 Sekunden.');
    fs.renameSync(neu, STIMMPROBE);
  } finally { fs.rmSync(neu, { force: true }); }
}

// Flach nach ID, weil Unity mit Resources.Load genau „<ordner>/<id>“ sucht. IDs sind im Spiel eindeutig.
const fertigeKopieren = (spiel, daten, ordner) => daten.lines.filter((l) => l.fertig).map((line) => {
  const quelle = fertigDatei(spiel, line), ziel = path.join(ordner, `${line.id}.wav`);
  const alt = fs.statSync(ziel, { throwIfNoEntry: false }), neu = fs.statSync(quelle);
  // Kopien behalten unter Windows das Änderungsdatum, exFAT rundet es auf 10 ms.
  if (alt?.size !== neu.size || Math.abs(alt.mtimeMs - neu.mtimeMs) > 20) fs.copyFileSync(quelle, ziel);
  return ziel;
});

export function exportieren(spielName, ziel) {
  const spiel = kennung(spielName);
  const daten = alleSpiele()[spiel];
  if (!daten) throw new Eingabefehler(`Das Spiel „${spielName}“ gibt es nicht.`);
  if (ziel) fs.mkdirSync(ziel, { recursive: true });
  else if (!daten.projekt) throw new Eingabefehler('Das Spiel ist noch mit keinem Ordner verknüpft. Gib --ziel an oder verknüpf es im Studio.');
  return fertigeKopieren(spiel, daten, ziel ?? daten.projekt);
}

export function projektSetzen({ spiel, ordner }) {
  const ziel = String(ordner ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (ziel) {
    if (!path.isAbsolute(ziel) || !fs.existsSync(path.dirname(ziel))) throw new Eingabefehler('Diesen Ordner gibt es nicht.');
    if (fs.existsSync(ziel) && !fs.statSync(ziel).isDirectory()) throw new Eingabefehler('Das ist eine Datei und kein Ordner.');
    fs.mkdirSync(ziel, { recursive: true });
  }
  aendern(kennung(spiel), (daten) => { daten.projekt = ziel || undefined; });
}

// Das Studio fragt alle 2 s. So kommt jede fertige Line ins Spiel, auch nach einem Fehler oder von der CLI.
export function stand() {
  const spiele = alleSpiele();
  for (const [spiel, daten] of Object.entries(spiele)) {
    if (!daten.projekt) continue;
    try {
      if (!fs.existsSync(daten.projekt)) throw new Eingabefehler('Der Ordner ist nicht mehr da.');
      daten.imSpiel = fertigeKopieren(spiel, daten, daten.projekt).length;
    } catch (e) { daten.projektFehler = e instanceof Eingabefehler ? e.message : `Kopieren klappt gerade nicht (${e.code ?? e.message}).`; }
  }
  return spiele;
}
