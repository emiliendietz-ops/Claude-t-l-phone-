// Assistant vocal : reconnaissance vocale + synthèse vocale du navigateur,
// réponses de Claude reçues en flux et lues phrase par phrase.

const $ = id => document.getElementById(id);
const logEl = $('log'), statusEl = $('status'), micBtn = $('mic');
const voiceSel = $('voice'), rateInput = $('rate'), continuousChk = $('continuous');

const STORAGE_KEY = 'assistant-vocal-historique';
let history = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
let state = 'idle'; // idle | listening | thinking | speaking
let currentRequest = null;
let ttsQueue = 0;
let streamDone = true;

// ---------- Affichage ----------
function setState(s, text) {
  state = s;
  document.body.className = s;
  statusEl.textContent = text ?? {
    idle: 'Touchez le micro pour parler',
    listening: 'Je vous écoute…',
    thinking: 'Je réfléchis…',
    speaking: 'Touchez pour m’interrompre',
  }[s];
}
function addMsg(role, text, extra = '') {
  const div = document.createElement('div');
  div.className = `msg ${role} ${extra}`.trim();
  div.textContent = text;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
  return div;
}
function save() { localStorage.setItem(STORAGE_KEY, JSON.stringify(history.slice(-40))); }
history.forEach(m => addMsg(m.role, m.content));

// ---------- Synthèse vocale ----------
const synth = window.speechSynthesis;
let voices = [];
function loadVoices() {
  if (!synth) return;
  voices = synth.getVoices().filter(v => v.lang.toLowerCase().startsWith('fr'));
  const saved = localStorage.getItem('assistant-vocal-voix');
  voiceSel.innerHTML = '';
  voices.forEach((v, i) => {
    const o = new Option(`${v.name} (${v.lang})`, i);
    if (v.name === saved) o.selected = true;
    voiceSel.appendChild(o);
  });
  if (!voices.length) voiceSel.appendChild(new Option('Voix par défaut', ''));
}
if (synth) { loadVoices(); synth.onvoiceschanged = loadVoices; }
voiceSel.onchange = () => { const v = voices[voiceSel.value]; if (v) localStorage.setItem('assistant-vocal-voix', v.name); };

function speak(text) {
  text = text.replace(/[*_#`>]/g, '').trim();
  if (!synth || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'fr-FR';
  u.rate = parseFloat(rateInput.value);
  const v = voices[voiceSel.value]; if (v) u.voice = v;
  ttsQueue++;
  u.onend = u.onerror = () => { ttsQueue--; maybeFinished(); };
  if (state !== 'speaking') setState('speaking');
  synth.speak(u);
}
function stopSpeaking() { ttsQueue = 0; synth && synth.cancel(); }

function maybeFinished() {
  if (ttsQueue > 0 || !streamDone || state === 'listening') return;
  setState('idle');
  if (continuousChk.checked && recognition) setTimeout(() => state === 'idle' && startListening(), 300);
}

// ---------- Reconnaissance vocale ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
if (SR) {
  recognition = new SR();
  recognition.lang = 'fr-FR';
  recognition.interimResults = true;
  recognition.continuous = false;
  let interimEl = null, finalText = '';

  recognition.onstart = () => { finalText = ''; setState('listening'); };
  recognition.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
    }
    const shown = (finalText + interim).trim();
    if (!interimEl) interimEl = addMsg('user', shown, 'interim');
    else interimEl.textContent = shown;
  };
  recognition.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      addMsg('error', 'Accès au micro refusé. Autorisez le micro (la page doit être en HTTPS ou sur localhost).', 'error');
    } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
      addMsg('error', `Erreur micro : ${e.error}`, 'error');
    }
  };
  recognition.onend = () => {
    if (interimEl) { interimEl.remove(); interimEl = null; }
    const text = finalText.trim();
    if (text) ask(text);
    else if (state === 'listening') setState('idle');
  };
} else {
  setState('idle', 'Reconnaissance vocale non disponible ici (utilisez Chrome, Edge ou Safari) — vous pouvez écrire.');
}

function startListening() {
  if (!recognition) return;
  stopSpeaking();
  try { recognition.start(); } catch { /* déjà démarrée */ }
}

micBtn.onclick = () => {
  if (state === 'listening') { recognition.stop(); return; }
  if (state === 'speaking' || state === 'thinking') {
    // Interruption : on coupe la voix et la requête en cours, puis on réécoute.
    if (currentRequest) currentRequest.abort();
    stopSpeaking(); streamDone = true;
  }
  startListening();
};

// ---------- Dialogue avec Claude ----------
async function ask(text) {
  history.push({ role: 'user', content: text });
  addMsg('user', text);
  save();
  setState('thinking');

  const bubble = addMsg('assistant', '');
  let full = '', pending = '';
  streamDone = false;
  currentRequest = new AbortController();

  const flushSentences = (force) => {
    // Lit chaque phrase complète dès qu'elle arrive.
    const re = /[^.!?…:;\n]+[.!?…:;\n]+[\s"»)]*/g;
    let m, last = 0;
    while ((m = re.exec(pending))) { speak(m[0]); last = re.lastIndex; }
    pending = pending.slice(last);
    if (force && pending.trim()) { speak(pending); pending = ''; }
  };

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: history }),
      signal: currentRequest.signal,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const ev = /^event: (.*)$/m.exec(raw)?.[1];
        const data = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] || '{}');
        if (ev === 'delta') {
          full += data.text; pending += data.text;
          bubble.textContent = full; logEl.scrollTop = logEl.scrollHeight;
          flushSentences(false);
        } else if (ev === 'error') {
          addMsg('error', data.message, 'error');
          speak(data.message);
        }
      }
    }
    flushSentences(true);
  } catch (err) {
    if (err.name !== 'AbortError') addMsg('error', `Erreur : ${err.message}`, 'error');
  } finally {
    currentRequest = null;
    if (full.trim()) { history.push({ role: 'assistant', content: full }); save(); }
    else { bubble.remove(); if (history.at(-1)?.role === 'user') history.pop(); save(); }
    streamDone = true;
    if (state === 'thinking') setState('idle');
    maybeFinished();
  }
}

// ---------- Saisie texte & réglages ----------
$('text-form').onsubmit = e => {
  e.preventDefault();
  const t = $('text-input').value.trim();
  if (!t || state === 'thinking') return;
  $('text-input').value = '';
  stopSpeaking();
  ask(t);
};
$('btn-settings').onclick = () => { $('settings').hidden = !$('settings').hidden; };
$('btn-clear').onclick = () => { history = []; save(); logEl.innerHTML = ''; };
