import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as daten from './daten.mjs';

const PORT = 4173;
const HOST = `localhost:${PORT}`;
const AUDACITY = 'C:\\Program Files\\Audacity\\Audacity.exe';
const MAX_BYTES = 200 * 1024 * 1024;

const aktionen = {
  'line-neu': daten.lineAnlegen,
  'line-aendern': daten.lineAendern,
  'line-loeschen': daten.lineLoeschen,
  take: daten.takeWaehlen,
  'take-loeschen': daten.takeLoeschen,
  person: daten.personSetzen,
  stimmprobe: daten.stimmprobeSetzen,
  fertig: daten.fertigstellen,
  projekt: daten.projektSetzen,
  'projekt-zeigen'({ spiel }) {
    const ordner = daten.alleSpiele()[spiel]?.projekt;
    if (!ordner || !fs.existsSync(ordner)) throw new daten.Eingabefehler('Der Ordner ist nicht mehr da.');
    spawn('explorer.exe', [ordner], { detached: true, stdio: 'ignore' }).unref();
  },
  // Audacity bekommt eine Kopie als neuen Take, das Original bleibt unberührt.
  async audacity(auftrag) {
    if (!fs.existsSync(AUDACITY)) throw new daten.Eingabefehler('Audacity ist nicht installiert. Du bekommst es kostenlos auf audacityteam.org.');
    spawn(AUDACITY, [await daten.takeKopieren(auftrag)], { detached: true, stdio: 'ignore' }).unref();
  },
};

const tempdatei = async (tun) => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'));
  try { return await tun(path.join(ordner, 'ton.wav')); } finally { fs.rmSync(ordner, { recursive: true, force: true }); }
};

async function koerper(req) {
  const teile = [];
  let groesse = 0;
  for await (const teil of req) {
    if ((groesse += teil.length) > MAX_BYTES) throw new daten.Eingabefehler('Die Aufnahme ist zu lang.');
    teile.push(teil);
  }
  return Buffer.concat(teile);
}

// Änderungen laufen nacheinander, damit nie zwei FFmpeg dieselbe Datei schreiben.
let schlange = Promise.resolve();
const nacheinander = (tun) => (schlange = schlange.catch(() => {}).then(tun));

const protokoll = (e) => {
  console.error(e);
  fs.appendFileSync(path.join(import.meta.dirname, 'fehler.log'), `${new Date().toLocaleString('de')} ${e.stack}\n`);
};

let wandeltUm = false;
async function wartendeUmwandeln() {
  if (wandeltUm) return;
  wandeltUm = true;
  try { while (await daten.naechsteUmwandeln(nacheinander)); } catch (e) { protokoll(e); } finally { wandeltUm = false; }
}

// Als Programm endet der Server, sobald das letzte Fenster zu ist. Laufende Änderungen werden noch fertig, das Umwandeln geht beim nächsten Start weiter.
const FENSTER = process.argv.includes('--fenster');
const offeneFenster = new Set();
let ende;
const endeIn = (sekunden) => {
  clearTimeout(ende);
  if (FENSTER) ende = setTimeout(() => {
    server.close();
    schlange.catch(() => {}).then(() => process.exit());
  }, sekunden * 1000);
};

const server = http.createServer(async (req, res) => {
  const antwort = (code, typ, inhalt) => res.writeHead(code, { 'Content-Type': typ, 'Cache-Control': 'no-store' }).end(inhalt);
  try {
    // Andere Webseiten im Browser dürfen den lokalen Server nicht ansprechen.
    if (req.headers.host !== HOST || (req.headers.origin && req.headers.origin !== `http://${HOST}`))
      return antwort(403, 'text/plain; charset=utf-8', 'Nicht erlaubt');

    const url = new URL(req.url, `http://${HOST}`);
    const spiel = url.searchParams.get('spiel'), id = url.searchParams.get('id');
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /':
        return antwort(200, 'text/html; charset=utf-8', fs.readFileSync(path.join(import.meta.dirname, 'index.html')));
      case 'GET /symbol.ico':
        return antwort(200, 'image/x-icon', fs.readFileSync(path.join(import.meta.dirname, 'symbol.ico')));
      case 'GET /offen':
        clearTimeout(ende);
        offeneFenster.add(res);
        res.on('close', () => offeneFenster.delete(res) && !offeneFenster.size && endeIn(5));
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }).flushHeaders();
        return;
      case 'GET /stand':
        wartendeUmwandeln(); // das Fenster fragt alle 2 s, so geht es auch nach Neustart und Fehlern weiter
        return antwort(200, 'application/json', JSON.stringify({ spiele: daten.stand() }));
      case 'GET /take': {
        const line = daten.alleSpiele()[spiel]?.lines.find((l) => l.id === id);
        if (!line?.take) return antwort(404, 'text/plain; charset=utf-8', 'Diesen Take gibt es nicht.');
        return antwort(200, 'audio/wav', fs.readFileSync(daten.takeDatei(spiel, line, line.take)));
      }
      case 'GET /hoeren':
        return antwort(200, 'audio/wav', await nacheinander(() => tempdatei(async (datei) => {
          const line = daten.alleSpiele()[spiel]?.lines.find((l) => l.id === id);
          if (line?.fertig) return fs.readFileSync(daten.fertigDatei(spiel, line));
          await daten.vorschau(spiel, id, datei);
          return fs.readFileSync(datei);
        })));
      case 'GET /probe': {
        const datei = daten.stimmprobe(url.searchParams.get('stimme'));
        if (!datei || !fs.existsSync(datei)) throw new daten.Eingabefehler('Von dieser Stimme gibt es keine Probe.');
        return antwort(200, datei.endsWith('.flac') ? 'audio/flac' : 'audio/wav', fs.readFileSync(datei));
      }
      case 'POST /take': {
        const ton = await koerper(req);
        await nacheinander(() => tempdatei((datei) => {
          fs.writeFileSync(datei, ton);
          return daten.takeHinzufuegen(spiel, id, datei);
        }));
        return antwort(200, 'application/json', '{}');
      }
      case 'POST /aktion': {
        const { tu, ...auftrag } = JSON.parse(await koerper(req));
        if (!Object.hasOwn(aktionen, tu)) throw new daten.Eingabefehler('Unbekannte Aktion.');
        return antwort(200, 'application/json', JSON.stringify(await nacheinander(() => aktionen[tu](auftrag)) ?? {}));
      }
    }
    antwort(404, 'text/plain; charset=utf-8', 'Nicht gefunden');
  } catch (e) {
    if (e instanceof daten.Eingabefehler) return antwort(400, 'text/plain; charset=utf-8', e.message);
    protokoll(e);
    antwort(500, 'text/plain; charset=utf-8', e.code === 'ENOENT' && e.syscall?.startsWith('spawn')
      ? 'FFmpeg fehlt. Installiere es im Terminal mit: winget install Gyan.FFmpeg.Essentials'
      : 'Das hat nicht geklappt. Details stehen in der Datei fehler.log.');
  }
});

server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log('Das Studio läuft schon.');
});
server.listen(PORT, 'localhost', () => {
  console.log(`Studio: http://${HOST}`);
  endeIn(60);
});
