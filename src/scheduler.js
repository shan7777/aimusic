// src/scheduler.js — Cron-based scheduler
import schedule from 'node-schedule';
import { getWeather } from './weather.js';
import { getTodayEvents } from './calendar.js';
import { buildContext } from './context.js';
import { askClaudio } from './claude.js';
import { synthesize } from './tts.js';
import { push as larkPush } from './lark.js';
import { savePref, getPref, getRecentPlays } from './state.js';
import { analyzePlaylists } from './analyzer.js';

async function planDay(label = '早报', prompt = '今天是新的一天，请生成今日播单计划') {
  try {
    const now = new Date().toLocaleString('zh-CN');
    const weatherResult = await getWeather();
    const weather = `${weatherResult.text} ${weatherResult.temp}°C`;
    let events = [];
    try {
      events = JSON.parse(getPref('today_events') || '[]');
    } catch {}

    const ctx = buildContext({ userInput: prompt, env: { now, weather, events }, trace: `${label}触发` });
    const result = await askClaudio(ctx.user, ctx.system);

    if (label === '早报') {
      savePref('today_plan', JSON.stringify(result));
    }

    // Synthesize TTS
    let ttsFile = null;
    try {
      ttsFile = await synthesize(result.say);
    } catch {}

    // Push to Feishu
    const msg = `📻 Claudio ${label}\n${result.say}\n今日歌单：${result.play.join('、')}`;
    await larkPush(msg);

    // Broadcast via dynamic import to avoid circular dependency
    if (result.play.length > 0) {
      try {
        const { broadcast } = await import('../server.js');
        broadcast('say', { text: result.say, audio: ttsFile ? '/tts/' + ttsFile.split(/[/\\]/).pop() : null });
        for (const song of result.play) {
          broadcast('now-playing', { name: song, artist: '', url: null, id: null });
        }
      } catch {}
    }
  } catch (e) {
    console.error('[scheduler] planDay error:', e);
  }
}

// 06:30 daily — playlist analysis (before morning plan)
schedule.scheduleJob('30 6 * * *', async () => {
  try {
    console.log('[scheduler] Starting playlist analysis...');
    const result = await analyzePlaylists();
    console.log(`[scheduler] Playlist analysis done: ${result.totalSongs} songs, top artist: ${result.topArtists[0]?.[0] || 'N/A'}`);
  } catch (e) {
    console.error('[scheduler] Playlist analysis error:', e);
  }
});

// Pre-fetch calendar at 06:55 daily
const j06_55 = schedule.scheduleJob('55 6 * * *', async () => {
  try {
    const events = await getTodayEvents();
    savePref('today_events', JSON.stringify(events));
    console.log('[scheduler] Calendar pre-fetched:', events.length, 'events');
  } catch (e) {
    console.error('[scheduler] Calendar pre-fetch error:', e);
  }
});

// 07:00 morning plan
const j07_00 = schedule.scheduleJob('0 7 * * *', () => planDay('早报', '今天是新的一天，请生成今日播单计划'));

// 09:00 work start
const j09_00 = schedule.scheduleJob('0 9 * * *', () => planDay('上午', '现在是上午九点，工作开始了，来首合适的歌'));

// Every hour except 7 and 9 — mood check
const moodCheck = schedule.scheduleJob('0 * * * *', async () => {
  const hour = new Date().getHours();
  if (hour === 7 || hour === 9) return;

  try {
    const recent = getRecentPlays(3);
    if (recent.length === 0) return;

    const recentStr = recent.map(p => `${p.song_name} - ${p.artist}`).join(', ');
    const ctx = buildContext({
      userInput: `根据最近播放（${recentStr}），现在适合换个风格吗？如果是，推荐一首`,
      env: { now: new Date().toLocaleString('zh-CN'), weather: '未知', events: [] },
      trace: '整点心情检测'
    });
    const result = await askClaudio(ctx.user, ctx.system);

    if (result.play && result.play.length > 0) {
      try {
        const { broadcast } = await import('../server.js');
        broadcast('say', { text: result.say });
        for (const song of result.play) {
          broadcast('now-playing', { name: song });
        }
      } catch {}
    }
  } catch (e) {
    console.error('[scheduler] moodCheck error:', e);
  }
});

export function startScheduler() {
  console.log('[scheduler] Scheduled: 06:30 playlist analysis, 06:55 calendar pre-fetch, 07:00 morning plan, 09:00 broadcast, hourly mood check');
}
