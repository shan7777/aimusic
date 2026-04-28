// app.js — Claudio FM frontend
// ============================================================

// ---- DOM refs ----
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// Clock
const clockEl = $('#clock');
const weekdayEl = $('#weekday');
const dateEl = $('#date');
const onAirDot = $('#on-air-dot');
const chatDot = $('#chat-dot');

// Player
const eqBars = $('#eq-bars');
const trackName = $('#track-name');
const trackStatus = $('#track-status');
const btnPrev = $('#btn-prev');
const btnPlay = $('#btn-play');
const iconPlay = $('#icon-play');
const iconPause = $('#icon-pause');
const btnNext = $('#btn-next');
const btnStop = $('#btn-stop');
const btnHideVol = $('#btn-hide-vol');
const volWrap = $('#vol-wrap');
const volSlider = $('#vol-slider');
const timeElapsed = $('#time-elapsed');
const timeTotal = $('#time-total');
const progressTrack = $('#progress-track');
const progressFill = $('#progress-fill');

// Queue
const queueList = $('#queue-list');
const queueCount = $('#queue-count');

// Chat
const chatMessages = $('#chat-messages');
const chatWelcome = $('#chat-welcome');
const chatInput = $('#chat-input');
const btnSend = $('#btn-send');
const connectedBadge = $('#connected-badge');
const connBanner = $('#conn-banner');

// Settings
const overlayBackdrop = $('#overlay-backdrop');
const settingsPanel = $('#settings-panel');
const settingsStatus = $('#settings-status');
const settingsUptime = $('#settings-uptime');
const tasteFiles = $('#taste-files');
const tasteLoading = $('#taste-loading');
const btnInstall = $('#btn-install');

// Audio
const audioMain = $('#audio-main');
const audioTts = $('#audio-tts');

// ---- State ----
let ws = null;
let reconnectTimer = null;
let isSending = false;
let welcomeHidden = false;
let playlist = [];
let playlistIndex = -1;
let volume = 0.8;
let duration = 0;
let showVolume = true;
let isPlaying = false;

// ---- Utility ----
function esc(str) {
  if (!str) return '';
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

function fmtTime(secs) {
  if (!secs || !isFinite(secs) || secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ---- Theme Toggle ----
const themeToggle = $('#theme-toggle');
themeToggle.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const theme = btn.dataset.theme;
  document.documentElement.setAttribute('data-theme', theme);
  themeToggle.querySelectorAll('button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  // Update meta theme-color
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'light' ? '#f0f0f4' : '#0a0a0f';
  localStorage.setItem('claudio-theme', theme);
});

// Restore theme
const savedTheme = localStorage.getItem('claudio-theme');
if (savedTheme) {
  document.documentElement.setAttribute('data-theme', savedTheme);
  themeToggle.querySelectorAll('button').forEach(b => {
    b.classList.toggle('active', b.dataset.theme === savedTheme);
  });
}

// ---- Settings Overlay ----
function openSettings() {
  overlayBackdrop.classList.add('open');
  settingsPanel.classList.add('open');
  loadTaste();
  fetchHealth();
}

function closeSettings() {
  overlayBackdrop.classList.remove('open');
  settingsPanel.classList.remove('open');
}

$('#btn-settings').addEventListener('click', openSettings);
$('#btn-settings-close').addEventListener('click', closeSettings);
overlayBackdrop.addEventListener('click', closeSettings);

// ---- Clock ----
function updateClock() {
  const now = new Date();
  const HH = String(now.getHours()).padStart(2, '0');
  const MM = String(now.getMinutes()).padStart(2, '0');
  if (clockEl) clockEl.textContent = `${HH}:${MM}`;

  const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  if (weekdayEl) weekdayEl.textContent = days[now.getDay()];
  if (dateEl) dateEl.textContent =
    `${String(now.getDate()).padStart(2,'0')} ${months[now.getMonth()]} ${now.getFullYear()}`;
}

updateClock();
setInterval(updateClock, 30000);

// ---- WebSocket ----
function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/stream`);

  ws.onopen = () => {
    connBanner.classList.add('hidden');
    if (connectedBadge) {
      connectedBadge.textContent = 'CONNECTED';
      connectedBadge.style.color = 'var(--accent)';
      connectedBadge.style.borderColor = 'var(--accent)';
    }
    if (onAirDot) onAirDot.classList.remove('paused');
    if (chatDot) chatDot.classList.remove('paused');
    updateSettingsStatus(true);
    fetchHealth();
  };

  ws.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      handleWSEvent(msg.event, msg.data);
    } catch {}
  };

  ws.onclose = () => {
    updateSettingsStatus(false);
    if (connectedBadge) {
      connectedBadge.textContent = 'OFFLINE';
      connectedBadge.style.color = 'var(--text-muted)';
      connectedBadge.style.borderColor = 'var(--border)';
    }
    if (onAirDot) onAirDot.classList.add('paused');
    if (chatDot) chatDot.classList.add('paused');
    connBanner.classList.remove('hidden');
    scheduleReconnect();
  };

  ws.onerror = () => ws.close();
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWS();
  }, 3000);
}

function handleWSEvent(event, data) {
  switch (event) {
    case 'connected':
      console.log('[WS] Connected v' + data?.version);
      break;

    case 'say':
      if (data?.text) addDJBubble(data.text);
      if (data?.audio) playTTS(data.audio);
      break;

    case 'now-playing':
      if (data?.name) {
        addSongCard(data.name, data.artist || '', data.url, data.id);
        addToPlaylist({
          name: data.name,
          artist: data.artist || 'Unknown',
          url: data.url || '',
          id: data.id || ''
        });
      }
      break;

    case 'segue':
      if (data?.text) addSegueBubble(data.text);
      break;

    case 'plan-update':
      console.log('[WS] Plan update:', data);
      break;

    case 'error':
      toast(data?.text || 'Something went wrong', true);
      break;
  }
}

// ---- Playlist Queue ----
function addToPlaylist(track) {
  if (playlist.length > 0) {
    const last = playlist[playlist.length - 1];
    if (last.name === track.name && last.artist === track.artist) return;
  }

  playlist.push(track);
  renderQueue();

  if (playlistIndex < 0) {
    playlistIndex = 0;
    playCurrentTrack();
  }

  updateQueueButtons();
}

function playCurrentTrack() {
  if (playlistIndex < 0 || playlistIndex >= playlist.length) return;
  const track = playlist[playlistIndex];
  playAudio(track.url, track.name, track.artist);
  renderQueue();
  updateQueueButtons();
}

function playNext() {
  if (playlistIndex < playlist.length - 1) {
    playlistIndex++;
    playCurrentTrack();
  }
}

function playPrev() {
  // If elapsed > 3s, restart current track
  if (audioMain.currentTime > 3) {
    audioMain.currentTime = 0;
    audioMain.play().catch(() => {});
    return;
  }
  if (playlistIndex > 0) {
    playlistIndex--;
    playCurrentTrack();
  } else {
    audioMain.currentTime = 0;
    audioMain.play().catch(() => {});
  }
}

function removeFromPlaylist(index) {
  if (index < 0 || index >= playlist.length) return;
  const wasCurrent = index === playlistIndex;
  playlist.splice(index, 1);

  if (playlist.length === 0) {
    playlistIndex = -1;
    resetPlayer();
  } else if (wasCurrent) {
    if (playlistIndex >= playlist.length) playlistIndex = playlist.length - 1;
    playCurrentTrack();
  } else if (index < playlistIndex) {
    playlistIndex--;
  }

  renderQueue();
  updateQueueButtons();
}

function updateQueueButtons() {
  btnPrev.disabled = playlist.length === 0;
  btnNext.disabled = playlistIndex >= playlist.length - 1;
}

function resetPlayer() {
  audioMain.pause();
  audioMain.src = '';
  audioMain.removeAttribute('src');
  updateTrackInfo('Claudio', false);
  setPlayingState(false);
  updateProgress(0, 0);
}

function renderQueue() {
  if (!queueList || !queueCount) return;

  queueCount.textContent = `${playlist.length} TRACKS`;

  queueList.innerHTML = playlist.map((t, i) => {
    const cls = i === playlistIndex ? 'queue-item current' : 'queue-item';
    const idxHtml = i === playlistIndex
      ? '<span class="queue-idx">▶</span>'
      : `<span class="queue-idx">${i + 1}</span>`;
    return `
      <li class="${cls}" data-index="${i}">
        ${idxHtml}
        <span class="queue-name">${esc(t.name)}</span>
        <span class="queue-artist">${esc(t.artist)}</span>
        <button class="queue-remove" data-rm="${i}" aria-label="Remove">&times;</button>
      </li>
    `;
  }).join('');

  // Click handlers
  queueList.querySelectorAll('.queue-item').forEach(el => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('.queue-remove')) return;
      const idx = parseInt(el.dataset.index);
      if (idx >= 0 && idx < playlist.length) {
        playlistIndex = idx;
        playCurrentTrack();
      }
    });
  });

  queueList.querySelectorAll('.queue-remove').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.rm);
      removeFromPlaylist(idx);
    });
  });
}

// ---- Player Controls ----
function setPlayingState(playing) {
  isPlaying = playing;
  if (playing) {
    btnPlay.classList.add('playing');
    iconPlay.style.display = 'none';
    iconPause.style.display = '';
    trackStatus.textContent = 'PLAYING';
    trackStatus.classList.remove('muted');
    eqBars.classList.remove('paused');
  } else {
    btnPlay.classList.remove('playing');
    iconPlay.style.display = '';
    iconPause.style.display = 'none';
    trackStatus.textContent = 'PAUSED';
    trackStatus.classList.add('muted');
    eqBars.classList.add('paused');
  }
}

function updateTrackInfo(name, playing) {
  trackName.textContent = name || 'Claudio';
}

btnPlay.addEventListener('click', () => {
  if (playlist.length === 0) return;
  if (audioMain.paused) {
    if (audioMain.src) {
      audioMain.play().catch(() => {});
    } else {
      playCurrentTrack();
    }
  } else {
    audioMain.pause();
  }
});

btnPrev.addEventListener('click', playPrev);
btnNext.addEventListener('click', playNext);

btnStop.addEventListener('click', () => {
  audioMain.pause();
  audioMain.currentTime = 0;
  updateProgress(0, duration);
  setPlayingState(false);
});

// Volume
volSlider.addEventListener('input', () => {
  volume = volSlider.value / 100;
  audioMain.volume = volume;
  audioTts.volume = volume;
  localStorage.setItem('claudio-volume', volSlider.value);
});

// Restore volume
const savedVol = localStorage.getItem('claudio-volume');
if (savedVol) {
  volSlider.value = savedVol;
  volume = savedVol / 100;
  audioMain.volume = volume;
  audioTts.volume = volume;
}

// Volume hide/show toggle
btnHideVol.addEventListener('click', () => {
  showVolume = !showVolume;
  volWrap.style.display = showVolume ? 'flex' : 'none';
  btnHideVol.textContent = showVolume ? 'HIDE' : 'VOL';
});

// ---- Progress Bar ----
function updateProgress(current, dur) {
  duration = dur;
  timeElapsed.textContent = fmtTime(current);
  timeTotal.textContent = fmtTime(dur);
  const pct = dur > 0 ? (current / dur) * 100 : 0;
  progressFill.style.width = pct + '%';
}

progressTrack.addEventListener('click', (e) => {
  if (!duration || playlist.length === 0) return;
  const rect = progressTrack.getBoundingClientRect();
  const pct = (e.clientX - rect.left) / rect.width;
  const seekTime = pct * duration;
  audioMain.currentTime = seekTime;
  updateProgress(seekTime, duration);
});

// ---- Audio Events ----
audioMain.addEventListener('timeupdate', () => {
  if (audioMain.duration && isFinite(audioMain.duration)) {
    updateProgress(audioMain.currentTime, audioMain.duration);
  }
});

audioMain.addEventListener('ended', () => {
  if (playlistIndex < playlist.length - 1) {
    playlistIndex++;
    playCurrentTrack();
  } else {
    setPlayingState(false);
    updateProgress(0, duration);
  }
});

audioMain.addEventListener('play', () => setPlayingState(true));
audioMain.addEventListener('pause', () => setPlayingState(false));

audioMain.addEventListener('loadedmetadata', () => {
  updateProgress(audioMain.currentTime, audioMain.duration);
});

// ---- Audio Playback ----
function playAudio(url, name, artist) {
  if (!url) return;

  audioMain.src = url;
  audioMain.play().catch(() => {});

  updateTrackInfo(name, true);
  updateProgress(0, 0);

  // Prefetch for SW cache
  if (navigator.serviceWorker && navigator.serviceWorker.controller) {
    navigator.serviceWorker.controller.postMessage({ type: 'PREFETCH', url });
  }
}

function playTTS(url) {
  if (!url) return;
  audioTts.src = url;
  audioTts.volume = volume;
  audioTts.play().catch(() => {});
}

// ---- Chat Messages ----
function hideWelcome() {
  if (!welcomeHidden && chatWelcome) {
    chatWelcome.classList.add('hidden');
    welcomeHidden = true;
  }
}

function scrollChatToBottom() {
  requestAnimationFrame(() => {
    if (chatMessages) chatMessages.scrollTop = chatMessages.scrollHeight;
  });
}

function addDJBubble(text) {
  hideWelcome();
  const row = document.createElement('div');
  row.className = 'msg-row';
  row.innerHTML = `
    <div class="msg-avatar msg-avatar--dj">DJ</div>
    <div class="msg-body">
      <div class="msg-sender">CLAUDIO</div>
      <div class="msg-text"></div>
    </div>
  `;
  chatMessages.appendChild(row);

  const textEl = row.querySelector('.msg-text');
  typewriterEffect(textEl, text, 0);
  scrollChatToBottom();
}

function addUserBubble(text) {
  hideWelcome();
  const row = document.createElement('div');
  row.className = 'msg-row';
  row.innerHTML = `
    <div class="msg-avatar msg-avatar--user">YOU</div>
    <div class="msg-body">
      <div class="msg-sender">YOU</div>
      <div class="msg-text">${esc(text)}</div>
    </div>
  `;
  chatMessages.appendChild(row);
  scrollChatToBottom();
}

function typewriterEffect(el, text, cursorDelay) {
  let i = 0;
  const cursor = document.createElement('span');
  cursor.className = 'typewriter-cursor';

  function type() {
    if (i < text.length) {
      el.textContent += text.charAt(i);
      i++;
      const delay = 20 + Math.random() * 40;
      setTimeout(type, delay);
    } else {
      if (cursorDelay > 0) {
        el.appendChild(cursor);
        setTimeout(() => {
          if (cursor.parentNode) cursor.remove();
        }, cursorDelay);
      }
    }
  }

  type();
}

function addSongCard(name, artist, url, id) {
  hideWelcome();
  const row = document.createElement('div');
  row.className = 'msg-row';
  row.innerHTML = `
    <div class="msg-avatar msg-avatar--dj">DJ</div>
    <div class="msg-body">
      <div class="msg-sender">CLAUDIO</div>
      <div class="msg-text">
        <span style="color:var(--accent)">♪</span> ${esc(name)} — ${esc(artist || 'Unknown')}
      </div>
    </div>
  `;
  row.style.cursor = 'pointer';
  row.addEventListener('click', () => {
    if (url) {
      addToPlaylist({ name, artist: artist || 'Unknown', url, id: id || '' });
    }
  });
  chatMessages.appendChild(row);
  scrollChatToBottom();
}

function addSegueBubble(text) {
  hideWelcome();
  const row = document.createElement('div');
  row.className = 'msg-row';
  row.innerHTML = `
    <div class="msg-avatar msg-avatar--dj" style="opacity:.5">DJ</div>
    <div class="msg-body">
      <div class="msg-sender">CLAUDIO</div>
      <div class="msg-text" style="font-style:italic;color:var(--text-muted)">${esc(text)}</div>
    </div>
  `;
  chatMessages.appendChild(row);
  scrollChatToBottom();

  setTimeout(() => {
    if (row.parentNode) {
      row.style.opacity = '0';
      row.style.transition = 'opacity .5s';
      setTimeout(() => { if (row.parentNode) row.remove(); }, 500);
    }
  }, 3000);
}

// ---- Typing Indicator ----
function showTyping(show) {
  const existing = chatMessages.querySelector('.typing-indicator');
  if (show && !existing) {
    const el = document.createElement('div');
    el.className = 'typing-indicator';
    el.innerHTML = '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>';
    chatMessages.appendChild(el);
    scrollChatToBottom();
  } else if (!show && existing) {
    existing.remove();
  }
}

// ---- Send Message ----
async function sendMessage(text) {
  if (isSending || !text.trim()) return;
  isSending = true;
  btnSend.disabled = true;
  chatInput.disabled = true;
  showTyping(true);

  const msg = text.trim();
  addUserBubble(msg);
  chatInput.value = '';

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg })
    });

    const data = await res.json();
    if (!data.ok) {
      addDJBubble(data.error || 'Sorry, something went wrong.');
    }
  } catch (err) {
    toast('Network error', true);
    addDJBubble('Signal is weak, please try again.');
  } finally {
    showTyping(false);
    isSending = false;
    btnSend.disabled = false;
    chatInput.disabled = false;
    chatInput.focus();
  }
}

// ---- Chat Input Events ----
btnSend.addEventListener('click', () => sendMessage(chatInput.value));
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage(chatInput.value);
  }
});

// Suggestion chips
document.addEventListener('click', (e) => {
  if (e.target.classList.contains('chat-chip')) {
    sendMessage(e.target.textContent);
  }
});

// ---- Settings Data ----
function updateSettingsStatus(online) {
  if (!settingsStatus) return;
  if (online) {
    settingsStatus.textContent = 'ONLINE';
    settingsStatus.className = 'status-badge status-online';
  } else {
    settingsStatus.textContent = 'OFFLINE';
    settingsStatus.className = 'status-badge status-offline';
  }
}

async function fetchHealth() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (settingsUptime) settingsUptime.textContent = formatUptime(data.uptime || 0);
    updateSettingsStatus(true);
  } catch {
    updateSettingsStatus(false);
  }
}

function formatUptime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

async function loadTaste() {
  if (!tasteFiles) return;
  if (tasteLoading) tasteLoading.style.display = 'block';

  try {
    const res = await fetch('/api/taste');
    const data = await res.json();

    if (tasteLoading) tasteLoading.style.display = 'none';

    if (!data.files || data.files.length === 0) {
      tasteFiles.innerHTML = '<p style="color:var(--text-muted);font-size:12px;">No taste files found in user/ directory</p>';
      return;
    }

    tasteFiles.innerHTML = data.files.map(file => `
      <div class="taste-card">
        <div class="taste-card-head">${esc(file.name)}</div>
        <div class="taste-card-body">${esc(file.content)}</div>
      </div>
    `).join('');
  } catch {
    if (tasteLoading) tasteLoading.style.display = 'none';
    tasteFiles.innerHTML = '<p style="color:var(--text-muted);font-size:12px;">Failed to load taste files</p>';
  }
}

// ---- Toast ----
function toast(text, isError = false) {
  const container = $('#toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' toast--error' : '');
  el.textContent = text;
  container.appendChild(el);

  setTimeout(() => { if (el.parentNode) el.remove(); }, 3000);
}

// ---- PWA Install ----
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  if (btnInstall) btnInstall.classList.remove('hidden');
});

if (btnInstall) {
  btnInstall.addEventListener('click', () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    installPrompt.userChoice.then(() => {
      btnInstall.classList.add('hidden');
      installPrompt = null;
    });
  });
}

// ---- Keyboard Shortcuts ----
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space') {
    e.preventDefault();
    btnPlay.click();
  }
});

// ---- Init ----
updateClock();
connectWS();
fetchHealth();

// Register Service Worker
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/pwa/sw.js').catch(() => {});
}

console.log('📻 Claudio FM ready');
