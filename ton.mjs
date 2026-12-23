import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const ffmpeg = (...args) => promisify(execFile)('ffmpeg', ['-v', 'error', '-y', ...args]);

const stilleVorne = 'silenceremove=start_periods=1:start_threshold=-38dB:start_silence=0.2';
const SAEUBERN = `highpass=f=80,afftdn=nr=12:nf=-40:tn=1,${stilleVorne},areverse,${stilleVorne},areverse`;
const LAUTSTAERKE = 'loudnorm=I=-16:TP=-1.5:LRA=11';

export async function rendern(quelle, ziel, saeubern, { start, ende }) {
  const eingang = ['-ss', String(start), ...(ende === null ? [] : ['-to', String(ende)]), '-i', quelle];
  const { stderr } = await ffmpeg('-v', 'info', '-nostats', ...eingang, '-af', 'volumedetect', '-f', 'null', '-');
  const spitze = Number(stderr.match(/max_volume: (\S+) dB/)?.[1] ?? -91);
  // Das Säubern erwartet normale Lautstärke, sonst schneidet es leise Wortenden ab. Unter -45 dB ist es nur Rauschen.
  const anheben = `volume=${spitze < -45 ? 0 : -3 - spitze}dB`;
  return ffmpeg(...eingang, '-af', [anheben, saeubern && SAEUBERN, LAUTSTAERKE].filter(Boolean).join(','), '-ac', '1', '-ar', '48000', ziel);
}
