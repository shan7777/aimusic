// src/tts.js — TTS synthesis with Edge TTS + Fish Audio dual engine
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { join, dirname } from 'path';
import { existsSync, unlinkSync, readdirSync, statSync } from 'fs';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(__dirname, '..', 'cache', 'tts');

function hash(text, engine) {
  return createHash('md5').update(text + engine).digest('hex');
}

function outPath(text, engine) {
  return join(CACHE_DIR, `${hash(text, engine)}.mp3`);
}

// -- Edge TTS ----------------------------------------------------------------
async function synthesizeEdge(text, outFile) {
  // Escape double quotes in text for command line
  const safeText = text.replace(/"/g, '\\"');
  return new Promise((resolve, reject) => {
    // Try edge-tts directly first, then python -m edge_tts
    const cmd = 'edge-tts';
    const args = [
      '--text', safeText,
      '--voice', 'zh-CN-XiaoxiaoNeural',
      '--write-media', outFile
    ];

    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';

    child.stderr.on('data', (chunk) => { stderr += chunk; });

    child.on('close', (code) => {
      if (code === 0 && existsSync(outFile)) {
        resolve();
      } else {
        // Try python -m edge_tts as fallback
        const child2 = spawn('python', ['-m', 'edge_tts', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr2 = '';
        child2.stderr.on('data', (chunk) => { stderr2 += chunk; });
        child2.on('close', (code2) => {
          if (code2 === 0 && existsSync(outFile)) resolve();
          else reject(new Error(`edge-tts failed (${code}/${code2}): ${stderr || stderr2}`));
        });
        child2.on('error', () => reject(new Error(`edge-tts unavailable: ${stderr}`)));
      }
    });

    child.on('error', () => {
      // Direct spawn failed, try python -m
      const child2 = spawn('python', ['-m', 'edge_tts', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr2 = '';
      child2.stderr.on('data', (chunk) => { stderr2 += chunk; });
      child2.on('close', (code2) => {
        if (code2 === 0 && existsSync(outFile)) resolve();
        else reject(new Error(`edge-tts unavailable (python): ${stderr2}`));
      });
      child2.on('error', () => reject(new Error(`edge-tts command not found`)));
    });
  });
}

// -- Fish Audio ----------------------------------------------------------------
async function synthesizeFish(text, outFile) {
  const apiKey = process.env.FISH_API_KEY;
  const voiceId = process.env.FISH_VOICE_ID;
  if (!apiKey) throw new Error('FISH_API_KEY not configured');

  const res = await fetch('https://api.fish.audio/v1/tts', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      text,
      reference_id: voiceId,
      format: 'mp3',
      latency: 'normal'
    })
  });

  if (!res.ok) throw new Error(`Fish Audio HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const { writeFileSync } = await import('fs');
  writeFileSync(outFile, buffer);
}

// -- Main API ----------------------------------------------------------------
export async function synthesize(text, engine = 'edge') {
  const file = outPath(text, engine);

  // Cache hit
  if (existsSync(file)) return file;

  if (engine === 'fish') {
    await synthesizeFish(text, file);
  } else {
    await synthesizeEdge(text, file);
  }

  return file;
}

// -- Cache management ---------------------------------------------------------
export function clearCache(olderThanDays = 7) {
  const now = Date.now();
  const cutoff = now - olderThanDays * 86400000;
  let deleted = 0;

  try {
    const files = readdirSync(CACHE_DIR).filter(f => f.endsWith('.mp3'));
    for (const f of files) {
      const full = join(CACHE_DIR, f);
      if (statSync(full).mtimeMs < cutoff) {
        unlinkSync(full);
        deleted++;
      }
    }
  } catch {}

  return deleted;
}

// TEST: node src/tts.js
if (process.argv[1]?.endsWith('/src/tts.js') || process.argv[1]?.endsWith('\\src\\tts.js')) {
  console.log('[tts] Self-test: synthesizing "今天是个好天气" with edge...');
  synthesize('今天是个好天气', 'edge')
    .then(path => {
      console.log('[tts] Output:', path);
      const stat = statSync(path);
      console.log('[tts] Size:', stat.size, 'bytes');
    })
    .catch(e => console.error('[tts] Test failed:', e.message));
}
