import path from 'node:path';
import { parseArgs } from 'node:util';
import { alleSpiele, ausSammlung, exportieren, fertigDatei, kennung, lineAnlegen, Eingabefehler } from './daten.mjs';

const HILFE = `Sprachaufnahmen für Spiele beauftragen und abholen

  voice add --spiel NAME --person NAME --text TEXT [--regie TEXT] [--szene TEXT] [--von NAME]
  voice list [--spiel NAME] [--status offen|fertig]
  voice fertig --spiel NAME --id ID --datei SOUND
  voice export --spiel NAME --ziel ORDNER`;

const befehle = {
  add(o) {
    const { spiel, id } = lineAnlegen({ von: 'Claude', ...o });
    console.log(`${id} angelegt in ${spiel}`);
  },
  list({ spiel, status }) {
    if (status && status !== 'offen' && status !== 'fertig') throw new Eingabefehler('--status ist offen oder fertig.');
    const spiele = alleSpiele();
    if (spiel && !spiele[kennung(spiel)]) throw new Eingabefehler(`Das Spiel „${spiel}“ gibt es nicht.`);
    for (const [k, daten] of Object.entries(spiele)) {
      if (spiel && k !== kennung(spiel)) continue;
      const lines = daten.lines.filter((l) => !status || l.fertig === (status === 'fertig'));
      console.log(`${daten.name} (${lines.length})`);
      for (const l of lines) console.log([l.fertig ? 'fertig' : 'offen', l.id, daten.personen[l.person].name, l.text, l.fertig ? fertigDatei(k, l) : ''].join('\t').trimEnd());
    }
  },
  async fertig(o) {
    const { inArbeit } = await ausSammlung(o);
    console.log(inArbeit ? `${o.id} wartet auf die Umwandlung der Stimme, die läuft bei offenem Studio` : `${o.id} ist fertig`);
  },
  export({ spiel, ziel }) {
    if (!ziel) throw new Eingabefehler('--ziel fehlt.');
    const dateien = exportieren(spiel, path.resolve(ziel));
    console.log([...dateien, `${dateien.length} fertige Lines exportiert`].join('\n'));
  },
};

try {
  const text = { type: 'string' };
  const { positionals: [befehl], values } = parseArgs({ allowPositionals: true, options: {
    spiel: text, person: text, text, regie: text, szene: text, von: text, id: text, datei: text, status: text, ziel: text } });
  if (Object.hasOwn(befehle, befehl ?? '')) await befehle[befehl](values);
  else { console.log(HILFE); process.exitCode = befehl ? 1 : 0; }
} catch (e) {
  if (!(e instanceof Eingabefehler) && !e.code?.startsWith('ERR_PARSE_ARGS')) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
