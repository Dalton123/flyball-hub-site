import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const escape = (s:string) => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
export async function generateCover(title:string) {
  const words = title.trim().split(/\s+/); if (!title.trim()) throw new Error('Cover title required');
  const lines:string[] = []; let line = '';
  for (const word of words) {
    if (word.length > 30) throw new Error('Cover title contains a word too long to render');
    if (line && (line + ' ' + word).length > 25) { lines.push(line); line = word; } else line += (line ? ' ' : '') + word;
  }
  if (line) lines.push(line);
  if (lines.length > 4) throw new Error('Cover title is too long to render');
  const size = lines.length > 2 ? 64 : 76;
  const text = lines.map((l,i) => `<text x="65" y="${125+i*(size+12)}" font-family="Arial, sans-serif" font-size="${size}" font-weight="bold" ${l.length * size * 0.8 > 1050 ? 'textLength="1050" lengthAdjust="spacingAndGlyphs"' : ''} fill="white">${escape(l)}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#102b32"/><rect x="65" y="450" width="690" height="110" rx="30" fill="#23474e"/><circle cx="220" cy="505" r="30" fill="#f0b942"/><circle cx="400" cy="505" r="30" fill="#f0b942"/><circle cx="580" cy="505" r="30" fill="#60d7b0"/><path d="M925 400V565" stroke="white" stroke-width="14"/><path d="M810 465l55 40-55 40z" fill="#60d7b0"/>${text}<text x="65" y="600" font-family="Arial, sans-serif" font-size="22" fill="#60d7b0">FLYBALL HUB</text></svg>`;
  const dir = join(homedir(), '.cache/flyball-pipeline/covers'); await mkdir(dir,{recursive:true});
  const path = join(dir, `${createHash('sha256').update(title).digest('hex').slice(0,16)}.png`);
  await sharp(Buffer.from(svg)).png().toFile(path); return path;
}
