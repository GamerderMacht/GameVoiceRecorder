import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export const ffmpeg = (...args) => promisify(execFile)('ffmpeg', ['-v', 'error', '-y', ...args]);

const stilleVorne = 'silenceremove=start_periods=1:start_threshold=-38dB:start_silence=0.2';
const SAEUBERN = `highpass=f=80,afftdn=nr=12:nf=-40:tn=1,${stilleVorne},areverse,${stilleVorne},areverse`;
const LAUTSTAERKE = 'loudnorm=I=-16:TP=-1.5:LRA=11';

const PYTHON = path.join(import.meta.dirname, '.venv', 'Scripts', 'python.exe');
export const chatterboxDa = () => fs.existsSync(PYTHON) && fs.existsSync(path.join(import.meta.dirname, 'checkpoints', 's3gen.safetensors'));

export async function umwandeln(quelle, ziel, stimmprobe) {
  const roh = `${ziel}.roh.wav`;
  const lauf = promisify(execFile)(PYTHON, [path.join(import.meta.dirname, 'umwandeln.py'), quelle, roh, ...(stimmprobe ? [stimmprobe] : [])],
    { env: { ...process.env, OMP_NUM_THREADS: '4', MKL_NUM_THREADS: '4' }, maxBuffer: 2 ** 26 });
  // Spiel und Aufnahme sollen nebenher flüssig laufen.
  try { os.setPriority(lauf.child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* schon beendet */ }
  const beenden = () => lauf.child.kill();
  process.once('exit', beenden);
  try {
    await lauf;
    await ffmpeg('-i', roh, '-af', LAUTSTAERKE, '-ac', '1', '-ar', '48000', ziel);
  } finally {
    process.off('exit', beenden);
    fs.rmSync(roh, { force: true });
  }
}

export async function rendern(quelle, ziel, saeubern, { start, ende }) {
  const eingang = ['-ss', String(start), ...(ende === null ? [] : ['-to', String(ende)]), '-i', quelle];
  const { stderr } = await ffmpeg('-v', 'info', '-nostats', ...eingang, '-af', 'volumedetect', '-f', 'null', '-');
  const spitze = Number(stderr.match(/max_volume: (\S+) dB/)?.[1] ?? -91);
  // Das Säubern erwartet normale Lautstärke, sonst schneidet es leise Wortenden ab. Unter -45 dB ist es nur Rauschen.
  const anheben = `volume=${spitze < -45 ? 0 : -3 - spitze}dB`;
  return ffmpeg(...eingang, '-af', [anheben, saeubern && SAEUBERN, LAUTSTAERKE].filter(Boolean).join(','), '-ac', '1', '-ar', '48000', ziel);
}
