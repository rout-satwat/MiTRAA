/*
 * MiTRAA app flow
 *   1. Intro: penguin only (no voice) -> "Hi" bubble from its beak
 *   2. Four language bubbles (English, हिन्दी, ଓଡ଼ିଆ, తెలుగు)
 *   3. Tap one -> happy + confirmation voice -> Product screen
 *   4. Product -> audio-guided walkthrough with Listen again + Mic
 */

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const icon = (name) => `<svg viewBox="0 0 24 24"><use href="#i-${name}"/></svg>`;

let mascot = null;          // Mascot instance, or a tiny stub if WebGL fails
let DATA = null;
let lang = null;            // current language code
let L = null;               // current language data
let step = 0;

/* ------------------------------------------------------------------ */
/* Mascot (3D, with a 2D fallback)                                    */
/* ------------------------------------------------------------------ */
async function initMascot() {
  const el = $('mascot');
  try {
    const { Mascot } = await import('./mascot3d.js');
    mascot = new Mascot(el);
    mascot.on(() => {                 // tap the penguin: quick happy hop
      if (mascot.state === 'idle' || mascot.state === 'curious') {
        const prev = mascot.state;
        mascot.setState('happy');
        setTimeout(() => mascot.state === 'happy' && mascot.setState(prev), 1100);
      }
    });
  } catch (err) {
    console.warn('3D unavailable, using 2D penguin', err);
    el.innerHTML = `<svg class="fallback-penguin" viewBox="0 0 100 120">
      <ellipse cx="50" cy="72" rx="34" ry="42" fill="#3F37C9"/><ellipse cx="50" cy="78" rx="24" ry="32" fill="#fff"/>
      <circle cx="50" cy="36" r="26" fill="#3F37C9"/><ellipse cx="42" cy="38" rx="11" ry="12" fill="#fff"/><ellipse cx="58" cy="38" rx="11" ry="12" fill="#fff"/>
      <circle cx="43" cy="38" r="5" fill="#15124F"/><circle cx="57" cy="38" r="5" fill="#15124F"/>
      <path d="M44 47 L56 47 L50 55 Z" fill="#6C66DC"/></svg>`;
    const box = () => el.getBoundingClientRect();
    mascot = {
      state: 'idle',
      setState(s) { this.state = s; },
      getMouthScreenPos() { const r = box(); return { x: r.width / 2 + 6, y: r.height * 0.42 }; },
    };
  }
}

/* keep the speech bubble attached to the beak */
function trackSpeech() {
  const sp = $('speech');
  const tick = () => {
    if (sp.classList.contains('show') && mascot) {
      const p = mascot.getMouthScreenPos();
      sp.style.left = `${p.x}px`;
      sp.style.top = `${p.y}px`;
      const r = sp.getBoundingClientRect();
      const barBottom = document.querySelector('.topbar').getBoundingClientRect().bottom + 6;
      const dx = Math.min(0, window.innerWidth - 10 - r.right) + Math.max(0, 10 - r.left);
      const dy = Math.max(0, barBottom - r.top);
      if (dx || dy) { sp.style.left = `${p.x + dx}px`; sp.style.top = `${p.y + dy}px`; }
    }
    requestAnimationFrame(tick);
  };
  tick();
}

function say(text) {
  $('speech-text').textContent = text;
  $('speech').classList.add('show');
}
function hush() { $('speech').classList.remove('show'); }

/* ------------------------------------------------------------------ */
/* Voice: your recording if present, else the phone's built-in voice  */
/* ------------------------------------------------------------------ */
/* Download a language's clips in the background so taps play instantly */
const AudioCache = {
  blobs: {}, busy: {},
  url(src) { return this.blobs[src] || src; },
  async get(src) {
    if (!src || this.blobs[src] || this.busy[src]) return;
    this.busy[src] = true;
    try {
      const r = await fetch(src);
      if (r.ok) this.blobs[src] = URL.createObjectURL(await r.blob());
    } catch (_) { /* offline / missing: falls back to normal streaming */ }
    delete this.busy[src];
  },
  async warm(Lx) {            // order = order the clips are heard
    const list = [Lx.confirm, Lx.product, ...Lx.steps, ...Lx.faq, Lx.fallback].map((x) => x && x.audio);
    for (const src of list) await this.get(src);
  },
};

/* Load the Hindi / Odia / Telugu lettering early, while the penguin says hi */
function warmFonts() {
  if (!document.fonts || !document.fonts.load) return;
  const samples = { 'Noto Sans Devanagari': 'अआकखगहिन्दीसेवाएँ', 'Noto Sans Oriya': 'ଅଆକଖଗଓଡ଼ିଆସେବା', 'Noto Sans Telugu': 'అఆకఖగతెలుగుసేవలు' };
  for (const [fam, txt] of Object.entries(samples))
    for (const w of [600, 800]) document.fonts.load(`${w} 24px "${fam}"`, txt).catch(() => {});
}

const Voice = {
  audio: null,
  token: 0,

  stop() {
    this.token++;
    this.speaking = false; this.setIcon();
    if (this.audio) { this.audio.pause(); this.audio = null; }
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  },

  /** item = { text, audio }  -> resolves when finished */
  speaking: false,
  setIcon() {
    const u = document.querySelector('#listen-btn use');
    if (u) u.setAttribute('href', this.speaking ? '#i-pause' : '#i-speaker');
  },

  async play(item, after = 'idle') {
    this.stop();
    const my = this.token;
    this.speaking = true; this.setIcon();
    mascot.setState('speaking');
    try {
      if (item.audio) await this._file(item.audio, my);
      else await this._tts(item.text, my);
    } catch (e) {
      // file missing / blocked -> try built-in voice
      if (my === this.token) await this._tts(item.text, my).catch(() => {});
    }
    if (my === this.token) { this.speaking = false; this.setIcon(); mascot.setState(after); }
  },

  _file(src, my) {
    return new Promise((resolve, reject) => {
      const a = new Audio(AudioCache.url(src));
      this.audio = a;
      a.onended = resolve;
      a.onerror = reject;
      a.play().catch(reject);
      const guard = setInterval(() => { if (my !== this.token) { clearInterval(guard); resolve(); } }, 200);
      a.addEventListener('ended', () => clearInterval(guard));
    });
  },

  _tts(text, my) {
    return new Promise((resolve) => {
      const fallbackMs = 900 + text.length * 60;     // keep the penguin "talking" even with no voice
      if (!('speechSynthesis' in window)) return setTimeout(resolve, fallbackMs);
      const u = new SpeechSynthesisUtterance(text);
      const code = (L && L.speechLang) || 'en-IN';
      u.lang = code;
      const voices = speechSynthesis.getVoices();
      const v = voices.find((x) => x.lang === code) || voices.find((x) => x.lang.startsWith(code.split('-')[0]));
      if (v) u.voice = v;
      u.rate = 0.92;
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      u.onend = finish;
      u.onerror = () => setTimeout(finish, fallbackMs);
      speechSynthesis.speak(u);
      setTimeout(finish, fallbackMs + 6000);          // safety net
      const guard = setInterval(() => { if (my !== this.token) { clearInterval(guard); finish(); } }, 200);
    });
  },
};
if ('speechSynthesis' in window) speechSynthesis.getVoices(); // warm up voice list

/* ------------------------------------------------------------------ */
/* Screens                                                            */
/* ------------------------------------------------------------------ */
/* Back / forward: the phone's back button and the arrows step through screens */
const Nav = { idx: 0, max: 0, restoring: false, cur: null };
function navUpdate() {
  $('nav-back').disabled = Nav.idx <= 0;
  $('nav-fwd').disabled = Nav.idx >= Nav.max;
}
function navRecord(screen) {
  const st = { screen, lang, idx: Nav.idx };
  if (Nav.cur === null) { history.replaceState(st, ''); }
  else if (!Nav.restoring && Nav.cur !== screen) {
    Nav.idx++; Nav.max = Nav.idx; st.idx = Nav.idx;
    history.pushState(st, '');
  }
  Nav.cur = screen;
  navUpdate();
}
function navRestore(st) {
  st = st || { screen: 'intro', idx: 0 };
  Nav.restoring = true;
  Nav.idx = st.idx || 0;
  Voice.stop(); walkToken++; stopListening(); hush();
  if (st.screen === 'intro' || !st.lang) { lang = null; intro(); }
  else {
    lang = st.lang; L = DATA.languages[lang]; document.documentElement.lang = lang;
    if (st.screen === 'walk') openWalk(); else openProduct();
  }
  Nav.restoring = false;
  navUpdate();
}

function show(screen) {
  navRecord(screen);
  document.body.className = `screen-${screen}`;
  $('product-screen').hidden = screen !== 'product';
  $('walk-screen').hidden = screen !== 'walk';
  $('lang-bubbles').hidden = screen !== 'intro';
}

async function intro() {
  show('intro');
  Voice.stop();
  const box = $('lang-bubbles');
  box.className = 'lang-bubbles';
  box.innerHTML = '';
  mascot.setState('waving');

  await sleep(DATA.intro.bubbleDelayMs ?? 700);
  say(DATA.intro.bubble || 'Hi!');

  await sleep(DATA.intro.languagesDelayMs ?? 2200);
  hush();
  mascot.setState('curious');
  document.body.classList.add('langs-visible');

  DATA.languageOrder.forEach((code, i) => {
    const l = DATA.languages[code];
    const b = document.createElement('button');
    b.className = 'lang-bubble';
    b.dataset.pos = i;
    b.lang = code;
    b.style.setProperty('--delay', `${i * 0.15}s`);
    b.setAttribute('aria-label', l.name);
    b.innerHTML = `<span class="sym">${l.symbol}</span><span class="name">${l.name}</span>`;
    b.addEventListener('click', () => chooseLanguage(code, b));
    box.appendChild(b);
  });
  requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('show')));
  setTimeout(() => box.querySelectorAll('.lang-bubble').forEach((b) => b.classList.add('float')), 1200);
}

async function chooseLanguage(code, btn) {
  if (lang === code && !$('lang-bubbles').classList.contains('show')) return;
  lang = code;
  L = DATA.languages[code];
  document.documentElement.lang = code;
  const box = $('lang-bubbles');
  box.querySelectorAll('.lang-bubble').forEach((b) => (b.disabled = true));
  btn.classList.add('chosen');
  box.classList.add('leaving');

  mascot.setState('happy');
  say(L.symbol);
  AudioCache.get(L.confirm.audio);
  await sleep(350);
  hush();
  AudioCache.warm(L);
  await Voice.play(L.confirm, 'happy');
  await sleep(150);
  if (lang !== code) return;          // user went back meanwhile
  openProduct();
}

function openProduct() {
  show('product');
  $('product-label').textContent = L.product.label;
  $('svc-preview').innerHTML = L.steps.map((s) => `<span title="${s.title}">${icon(s.icon)}</span>`).join('');
  $('change-lang').querySelector('span').textContent = L.ui.change;
  mascot.setState('curious');
  Voice.play(L.product, 'curious');
}

function openWalk() {
  show('walk');
  step = 0;
  $('home-btn').querySelector('span').textContent = L.ui.home;
  const C = DATA.contact || {};
  const val = (v) => (v && String(v).trim()) || 'xxx';
  $('contact-title').textContent = L.ui.contactTitle || 'Contact us';
  $('contact-line').textContent = [val(C.phone), val(C.email), val(C.website)].join('  ·  ');
  $('contact-call').href = `tel:${val(C.phone).replace(/[^+\d]/g, '')}`;
  $('contact-mail').href = `mailto:${val(C.email)}`;
  $('contact-call').querySelector('span').textContent = L.ui.call || 'Call';
  $('contact-mail').querySelector('span').textContent = L.ui.email || 'Email';
  $('contact-again').querySelector('span').textContent = L.ui.again || 'Watch again';
  $('listen-btn').setAttribute('aria-label', L.ui.listenAgain);
  $('mic-btn').setAttribute('aria-label', L.ui.ask);
  $('prev-btn').setAttribute('aria-label', L.ui.back);
  $('next-btn').setAttribute('aria-label', L.ui.next);

  $('faq').innerHTML = '';
  L.faq.forEach((q) => {
    const b = document.createElement('button');
    b.innerHTML = `${icon(q.icon)}<span>${q.question}</span>`;
    b.addEventListener('click', () => answer(q));
    $('faq').appendChild(b);
  });
  renderStep(true);
}

function renderStep(speak) {
  const s = L.steps[step];
  const card = document.querySelector('.card');
  card.classList.remove('swap'); void card.offsetWidth; card.classList.add('swap');
  $('step-icon').innerHTML = icon(s.icon);
  $('step-title').textContent = s.title;
  $('step-text').textContent = s.text;
  $('dots').innerHTML = L.steps.map((_, i) => `<i class="${i === step ? 'on' : ''}"></i>`).join('');
  $('prev-btn').disabled = step === 0;
  $('next-btn').disabled = step === L.steps.length - 1;
  const last = step === L.steps.length - 1;
  $('contact').hidden = !last;
  $('home-btn').hidden = last;               // top back arrow covers it here
  document.body.classList.toggle('last-step', last);
  $('faq').hidden = last;
  stopListening();
  if (speak) autoPlayFrom(step);
}

/* Auto-presentation: speak each service, then hop to the next one (~50 s total).
   Tapping Back / Next / Listen again / Home simply takes over. */
let walkToken = 0;
async function autoPlayFrom(i) {
  const my = ++walkToken;
  await Voice.play(L.steps[i], 'idle');
  if (my !== walkToken || step !== i || document.body.classList.contains('screen-walk') === false) return;
  if (i < L.steps.length - 1) {
    await sleep(400);
    if (my !== walkToken || step !== i) return;
    step++; mascot.setState('happy');
    setTimeout(() => { if (my === walkToken) renderStep(true); }, 250);
  } else {
    mascot.setState('waving');                       // finished: wave goodbye
    setTimeout(() => mascot.state === 'waving' && mascot.setState('idle'), 2500);
  }
}

async function answer(q) {
  stopListening();
  walkToken++;
  mascot.setState('thinking');
  await sleep(300);
  await Voice.play(q, 'idle');
}

/* ------------------------------------------------------------------ */
/* Mic: simple voice questions (keyword match against data.json faq)  */
/* ------------------------------------------------------------------ */
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

let currentRec = null;
function stopListening() {
  if (currentRec) { try { currentRec.abort(); } catch (_) {} currentRec = null; }
  if ($('mic-btn').classList.contains('live')) { $('mic-btn').classList.remove('live'); hush(); }
}

function listen() {
  if (currentRec) { stopListening(); mascot.setState('idle'); return; }   // tap again = cancel
  walkToken++;
  Voice.stop();
  const mic = $('mic-btn');
  if (!Recognition || !window.isSecureContext) {
    // No speech recognition here (e.g. plain http on a phone): point to the picture questions.
    mascot.setState('thinking');
    $('faq').classList.remove('flash'); void $('faq').offsetWidth; $('faq').classList.add('flash');
    setTimeout(() => Voice.play(L.fallback, 'idle'), 600);
    return;
  }
  const rec = new Recognition();
  currentRec = rec;
  rec.lang = L.speechLang;
  rec.interimResults = false;
  rec.maxAlternatives = 3;
  mic.classList.add('live');
  mascot.setState('curious');
  say(L.ui.listening);

  let heard = false;
  rec.onresult = (e) => {
    heard = true;
    const said = Array.from(e.results[0]).map((r) => r.transcript.toLowerCase()).join(' ');
    const match = L.faq.find((q) => q.keywords.some((k) => said.includes(k.toLowerCase())));
    hush();
    if (match) answer(match);
    else { mascot.setState('thinking'); setTimeout(() => Voice.play(L.fallback, 'idle'), 700); }
  };
  rec.onerror = () => {};
  rec.onend = () => {
    if (currentRec === rec) currentRec = null;
    mic.classList.remove('live');
    if (!heard) { hush(); mascot.setState('idle'); }
  };
  rec.start();
}

/* ------------------------------------------------------------------ */
/* QR modal                                                           */
/* ------------------------------------------------------------------ */
async function openQR() {
  $('qr-modal').hidden = false;
  $('qr-img').src = 'static/qr_code.png';
  $('qr-url').textContent = location.origin + location.pathname.replace(/index\.html$/, '');
}

/* ------------------------------------------------------------------ */
/* Boot                                                               */
/* ------------------------------------------------------------------ */
async function boot() {
  const [data] = await Promise.all([fetch('data.json', { cache: 'no-cache' }).then((r) => r.json()), initMascot()]);
  DATA = data;
  warmFonts();
  trackSpeech();

  $('product-btn').addEventListener('click', () => { mascot.setState('happy'); setTimeout(openWalk, 150); });
  $('change-lang').addEventListener('click', () => { lang = null; intro(); });
  $('home-btn').addEventListener('click', () => { walkToken++; openProduct(); });
  $('listen-btn').addEventListener('click', () => {
    stopListening();
    if (Voice.speaking) { walkToken++; Voice.stop(); mascot.setState('idle'); }   // pause
    else autoPlayFrom(step);                                                        // play / resume
  });
  $('contact-again').addEventListener('click', () => { step = 0; mascot.setState('happy'); renderStep(true); });
  $('prev-btn').addEventListener('click', () => { if (step > 0) { step--; renderStep(true); } });
  $('next-btn').addEventListener('click', () => {
    if (step < L.steps.length - 1) { step++; mascot.setState('happy'); setTimeout(() => renderStep(true), 150); }
  });
  $('mic-btn').addEventListener('click', listen);
  $('nav-back').addEventListener('click', () => history.back());
  $('nav-fwd').addEventListener('click', () => history.forward());
  window.addEventListener('popstate', (e) => navRestore(e.state));
  $('qr-btn').addEventListener('click', openQR);
  $('qr-close').addEventListener('click', () => ($('qr-modal').hidden = true));
  $('qr-modal').addEventListener('click', (e) => { if (e.target.id === 'qr-modal') $('qr-modal').hidden = true; });

  intro();
}

boot();
