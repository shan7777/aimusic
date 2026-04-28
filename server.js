// server.js — HTTP + WebSocket server
import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { join, dirname, basename } from 'path';
import { readdirSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';

import { search, getSongUrl, getPlaylistAllTracks } from './src/ncm.js';
import { buildContext } from './src/context.js';
import { askClaudio } from './src/claude.js';
import { route } from './src/router.js';
import { synthesize } from './src/tts.js';
import { getWeather } from './src/weather.js';
import { savePlay, saveMessage, getPref, getRecentPlays } from './src/state.js';
import { startScheduler } from './src/scheduler.js';
import { analyzePlaylists, getTasteProfile, matchFromPlaylists } from './src/analyzer.js';
// UPnP helpers loaded dynamically to avoid crash if module is missing
async function _getNaimDevice() {
  try { const m = await import('./src/upnp.js'); return m.getNaimDevice(); } catch { return null; }
}
async function _playOnDevice(device, url) {
  try { const m = await import('./src/upnp.js'); return m.playOnDevice(device, url); } catch { return false; }
}
async function _discoverDevices() {
  try { const m = await import('./src/upnp.js'); return m.discoverDevices(); } catch { return []; }
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8080;

const app = express();
const httpServer = createServer(app);

// JSON body parsing
app.use(express.json());

// Static files
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.use('/pwa', express.static(join(__dirname, 'pwa')));
app.use('/tts', express.static(join(__dirname, 'cache', 'tts')));

// WebSocket
const wss = new WebSocketServer({ server: httpServer, path: '/stream' });
const clients = new Set();

export function broadcast(event, data) {
  const msg = JSON.stringify({ event, data, ts: Date.now() });
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({ event: 'connected', data: { version: '0.1.0' }, ts: Date.now() }));

  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
});

// --- Routes ---

// POST /api/chat
app.post('/api/chat', async (req, res) => {
  try {
    const { message } = req.body;
    if (!message) return res.json({ ok: false, error: 'message required' });

    const intent = route(message);

    if (intent === 'music') {
      // Direct music search + play
      const results = await search(message, 3);
      if (results.length === 0) {
        broadcast('error', { text: 'No results found' });
        return res.json({ ok: true, say: '没找到这首歌', play: [], reason: 'search_empty' });
      }

      const song = results[0];
      const url = await getSongUrl(song.id);
      broadcast('now-playing', { name: song.name, artist: song.artist, url, id: song.id });
      savePlay(song.name, song.artist, String(song.id), 'direct_search');
      saveMessage('user', message);
      saveMessage('assistant', `播放 ${song.name} - ${song.artist}`);

      return res.json({ ok: true, say: `播放 ${song.name}`, play: [`${song.name} - ${song.artist}`], reason: 'direct_search' });
    }

    if (intent === 'direct') {
      saveMessage('user', message);

      // Weather query
      if (/天气/.test(message)) {
        const w = await getWeather();
        const say = `现在天气：${w.text}，温度 ${w.temp}°C，湿度 ${w.humidity}%，风向 ${w.windDir}。更新于 ${w.updateTime}`;
        saveMessage('assistant', say);
        return res.json({ ok: true, say, play: [], reason: 'weather' });
      }

      // Calendar / today query
      if (/日历|今天有什么/.test(message)) {
        let events = [];
        try { events = JSON.parse(getPref('today_events') || '[]'); } catch {}
        if (events.length === 0) {
          const say = '今天没有日程安排。';
          saveMessage('assistant', say);
          return res.json({ ok: true, say, play: [], reason: 'calendar' });
        }
        const say = '今日日程：\n' + events.map(e => `- ${e}`).join('\n');
        saveMessage('assistant', say);
        return res.json({ ok: true, say, play: [], reason: 'calendar' });
      }

      // Time query
      const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
      const say = `现在是 ${now}`;
      saveMessage('assistant', say);
      return res.json({ ok: true, say, play: [], reason: 'time' });
    }

    // Claude route
    const now = new Date().toLocaleString('zh-CN');

    // Fetch weather and calendar in parallel
    const [weatherResult, eventsRaw] = await Promise.all([
      getWeather(),
      Promise.resolve().then(() => {
        try { return JSON.parse(getPref('today_events') || '[]'); }
        catch { return []; }
      })
    ]);

    const weather = `${weatherResult.text} ${weatherResult.temp}°C`;

    const ctx = buildContext({
      userInput: message,
      env: { now, weather, events: eventsRaw },
      trace: ''
    });

    const result = await askClaudio(ctx.user, ctx.system);

    // Synthesize DJ speech
    let ttsFile = null;
    try {
      ttsFile = await synthesize(result.say);
    } catch (e) {
      console.warn('[server] TTS failed:', e.message);
    }

    broadcast('say', {
      text: result.say,
      audio: ttsFile ? '/tts/' + basename(ttsFile) : null
    });

    // Process play list — try playlist matching first, fall back to search
    let playedCount = 0;
    for (const songStr of result.play) {
      let song = null;
      let url = null;

      // First: try matching from user's own playlists
      const matches = matchFromPlaylists(songStr);
      if (matches.length > 0) {
        song = matches[0];
        url = await getSongUrl(song.id);
      }

      // Fallback: global search
      if (!song || !url) {
        const results = await search(songStr, 1);
        if (results.length > 0) {
          song = results[0];
          url = await getSongUrl(song.id);
        }
      }

      if (song) {
        broadcast('now-playing', { name: song.name, artist: song.artist, url, id: song.id });
        savePlay(song.name, song.artist, String(song.id), result.reason);
        playedCount++;

        // Fire-and-forget Naim push
        if (url) {
          _getNaimDevice().then(device => {
            if (device) _playOnDevice(device, url).catch(() => {});
          }).catch(() => {});
        }
      }
    }

    if (result.segue) {
      broadcast('segue', { text: result.segue });
    }

    saveMessage('user', message);
    saveMessage('assistant', result.say);

    res.json({ ok: true, say: result.say, play: result.play, reason: result.reason });
  } catch (e) {
    console.error('[server] /api/chat error:', e);
    broadcast('error', { text: e.message });
    res.json({ ok: false, error: e.message });
  }
});

// GET /api/now
app.get('/api/now', (req, res) => {
  try {
    const plays = getRecentPlays(1);
    res.json(plays[0] || {});
  } catch (e) {
    res.json({});
  }
});

// GET /api/next
app.get('/api/next', (req, res) => {
  try {
    const plan = JSON.parse(getPref('today_plan') || '{}');
    res.json(plan.play?.[0] || null);
  } catch {
    res.json(null);
  }
});

// GET /api/taste
app.get('/api/taste', (req, res) => {
  try {
    const userDir = join(__dirname, 'user');
    const files = readdirSync(userDir)
      .filter(f => f.endsWith('.md'))
      .map(f => ({ name: f, content: readFileSync(join(userDir, f), 'utf-8') }));
    res.json({ files });
  } catch (e) {
    res.json({ files: [] });
  }
});

// GET /api/plan/today
app.get('/api/plan/today', (req, res) => {
  try {
    const plan = JSON.parse(getPref('today_plan') || '{}');
    res.json(plan);
  } catch {
    res.json({});
  }
});

// GET /api/health
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// GET /api/playlists — list configured playlists with track counts
app.get('/api/playlists', async (req, res) => {
  try {
    const path = join(__dirname, 'user', 'playlists.json');
    const config = JSON.parse(readFileSync(path, 'utf-8'));
    const { uid, playlists } = config;

    if (!playlists || playlists.length === 0) {
      return res.json({ uid: uid || '', playlists: [], message: '请在 user/playlists.json 中添加歌单 ID' });
    }

    // Enrich with track counts (fetch if needed)
    const enriched = [];
    for (const pl of playlists) {
      try {
        const tracks = await getPlaylistAllTracks(pl.id);
        enriched.push({ ...pl, trackCount: tracks.length });
      } catch {
        enriched.push(pl);
      }
    }

    res.json({ uid: uid || '', playlists: enriched });
  } catch (e) {
    res.json({ uid: '', playlists: [], error: e.message });
  }
});

// POST /api/analyze — trigger playlist analysis manually
app.post('/api/analyze', async (req, res) => {
  try {
    const result = await analyzePlaylists();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

// GET /api/analysis — get cached analysis result
app.get('/api/analysis', (req, res) => {
  try {
    const profile = getTasteProfile();
    const topArtists = JSON.parse(getPref('taste_top_artists') || '[]');
    const songs = JSON.parse(getPref('playlist_songs') || '[]');
    res.json({ profile, topArtists, songCount: songs.length });
  } catch (e) {
    res.json({ profile: null, topArtists: [], songCount: 0 });
  }
});

// UPnP routes
app.get('/api/upnp/devices', async (req, res) => {
  try {
    const devices = await _discoverDevices();
    res.json({ devices });
  } catch (e) {
    res.json({ devices: [] });
  }
});

app.post('/api/upnp/play', async (req, res) => {
  try {
    const { url, deviceName } = req.body;
    if (!url) return res.json({ ok: false, error: 'url required' });

    let device = null;
    if (deviceName) {
      const devices = await _discoverDevices();
      device = devices.find(d => d.friendlyName.includes(deviceName));
    } else {
      device = await _getNaimDevice();
    }

    if (!device) return res.json({ ok: false, error: 'device not found' });

    const ok = await _playOnDevice(device, url);
    res.json({ ok, device: device.friendlyName });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

// Start
httpServer.listen(PORT, '0.0.0.0', async () => {
  console.log(`Claudio running on http://localhost:${PORT}`);
  try { startScheduler(); } catch {}

  // Run initial playlist analysis (non-blocking, fire-and-forget)
  analyzePlaylists().then(r => {
    console.log(`[server] Initial playlist analysis: ${r.totalSongs} songs`);
  }).catch(e => {
    console.warn('[server] Initial playlist analysis skipped:', e.message);
  });
});
