// Renders each voice-over line to recording/vo/<id>.wav with the local Kokoro voice and writes durations.json.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const helios = resolve(root, '..', '..');
const py = join(helios, 'tools', 'kokoro', '.venv', 'bin', 'python');
const tts = join(helios, 'scripts', 'tts.py');
const out = join(root, 'recording', 'vo');
mkdirSync(out, { recursive: true });
const lines = JSON.parse(readFileSync(join(root, 'scripts', 'video', 'voiceover.json'), 'utf8'));
const durations = {};
for (const l of lines) {
  const f = join(out, `${l.id}.wav`);
  execFileSync(py, [tts, l.text, f, '--voice', 'af_heart', '--speed', '1.0'], { stdio: 'inherit' });
  const d = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString().trim();
  durations[l.id] = parseFloat(d);
}
writeFileSync(join(out, 'durations.json'), JSON.stringify(durations, null, 2));
console.log(durations);
