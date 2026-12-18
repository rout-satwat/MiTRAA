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
    const { Mascot } = await import('./mascot3d.js?v=20261218f');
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
      if (r.ok) {
        const buf = await r.arrayBuffer();
        this.blobs[src] = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
      }
    } catch (_) { /* offline / missing: falls back to normal streaming */ }
    delete this.busy[src];
  },
  async warm(Lx) {            // order = order the clips are heard
    const prods = Lx.products || [];
    const list = [Lx.confirm, Lx.product, ...Lx.steps, ...(Lx.faq || []), ...prods, Lx.fallback].map((x) => x && x.audio);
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
  player: null,
  token: 0,

  _getPlayer() {
    if (!this.player) this.player = new Audio();
    return this.player;
  },

  stop() {
    this.token++;
    this.speaking = false; this.setIcon();
    if (this.audio) {
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.pause();
      this.audio = null;
    }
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
      const a = this._getPlayer();
      this.audio = a;
      let done = false;
      const finish = (fn, arg) => {
        if (done) return;
        done = true;
        clearInterval(guard);
        a.onended = null;
        a.onerror = null;
        fn(arg);
      };
      a.muted = false;
      a.volume = 1;
      a.onended = () => finish(resolve);
      a.onerror = () => {
        // If cached blob failed to play, retry once with the direct URL before falling back to TTS
        if (a.src.startsWith('blob:')) {
          a.onerror = (err) => finish(reject, err);
          a.src = src;
          const p2 = a.play();
          if (p2 && p2.catch) p2.catch((err) => finish(reject, err));
        } else {
          finish(reject, new Error('Audio playback failed'));
        }
      };
      a.src = AudioCache.url(src);
      const p = a.play();
      if (p && p.catch) p.catch((err) => finish(reject, err));
      const guard = setInterval(() => { if (my !== this.token) finish(resolve); }, 150);
    });
  },

  _tts(text, my) {
    return new Promise((resolve) => {
      const fallbackMs = 900 + text.length * 45;
      if (!('speechSynthesis' in window)) return setTimeout(resolve, fallbackMs);
      const u = new SpeechSynthesisUtterance(text);
      const code = (L && L.speechLang) || 'en-IN';
      u.lang = code;
      const voices = speechSynthesis.getVoices();
      const v = voices.find((x) => x.lang === code) || voices.find((x) => x.lang.startsWith(code.split('-')[0]));
      if (v) u.voice = v;
      u.rate = 0.96;
      let done = false, started = false;
      const finish = () => { if (!done) { done = true; clearInterval(guard); resolve(); } };
      u.onstart = () => { started = true; };
      u.onend = finish;
      u.onerror = finish;
      speechSynthesis.speak(u);
      // If browser TTS never starts within 1.2s (e.g. muted/no voice engine), don't hang in silence
      setTimeout(() => { if (!started) finish(); }, 1200);
      setTimeout(finish, fallbackMs + 1500);
      const guard = setInterval(() => { if (my !== this.token) finish(); }, 150);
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
  Voice.stop(); walkToken++; stopListening(true); hush();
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
  if (screen === 'intro' && $('voice-drawer')) $('voice-drawer').hidden = true;
}

let introToken = 0;
async function intro() {
  const myIntro = ++introToken;
  show('intro');
  Voice.stop();
  const box = $('lang-bubbles');
  box.className = 'lang-bubbles';
  box.innerHTML = '';
  mascot.setState('waving');

  await sleep(DATA.intro.bubbleDelayMs ?? 700);
  if (myIntro !== introToken || !document.body.classList.contains('screen-intro')) return;
  say(DATA.intro.bubble || 'Hi!');

  await sleep(DATA.intro.languagesDelayMs ?? 2200);
  if (myIntro !== introToken || !document.body.classList.contains('screen-intro')) return;
  hush();
  mascot.setState('curious');
  document.body.classList.add('langs-visible');

  DATA.languageOrder.forEach((code, i) => {
    const l = DATA.languages[code];
    if (l.confirm && l.confirm.audio) AudioCache.get(l.confirm.audio); // preload confirm clips for instant tap response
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
  setTimeout(hush, 420);

  // Play confirmation IMMEDIATELY on tap + preload product intro first
  const confirmToken = Voice.token + 1;
  const confirmPromise = Voice.play(L.confirm, 'happy');
  if (L.product && L.product.audio) AudioCache.get(L.product.audio);
  AudioCache.warm(L);

  // Show the Product ("Our Services") screen right away after the snappy bubble-pop (no blank wait!)
  await sleep(450);
  if (lang !== code) return;
  openProduct(true);

  // As soon as confirmation finishes, seamlessly speak the product intro (if user hasn't tapped ahead)
  await confirmPromise;
  if (lang !== code || document.body.className !== 'screen-product' || Voice.token !== confirmToken) return;
  Voice.play(L.product, 'curious');
}

function openProduct(silent = false) {
  show('product');
  $('brand-tagline').textContent = L.tagline || '';
  $('product-label').textContent = L.product.label;
  const pv = $('svc-preview');
  pv.innerHTML = '';
  L.steps.forEach((s, idx) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'svc-tile';
    b.title = s.title;
    b.setAttribute('aria-label', s.title);
    b.innerHTML = icon(s.icon);
    b.addEventListener('click', () => { mascot.setState('happy'); openWalk(idx); });
    pv.appendChild(b);
  });
  $('products-open-btn').querySelector('span').textContent = L.ui.productsBtn || 'Our Products';
  if ($('hub-mic-btn')) {
    $('hub-mic-btn').setAttribute('aria-label', L.ui.ask || 'Ask');
    $('hub-mic-btn').querySelector('span').textContent = L.ui.ask || 'Ask';
  }
  if ($('hub-voice-out')) { $('hub-voice-out').hidden = true; $('hub-voice-out').innerHTML = ''; }
  $('change-lang').querySelector('span').textContent = L.ui.change;
  if (!silent) {
    mascot.setState('curious');
    Voice.play(L.product, 'curious');
  }
}

function openWalk(startIdx = 0) {
  show('walk');
  step = typeof startIdx === 'number' ? startIdx : 0;
  $('home-btn').querySelector('span').textContent = L.ui.home;
  const C = DATA.contact || {};
  const val = (v) => (v && String(v).trim()) || '';
  $('contact-title').textContent = L.ui.contactTitle || 'Contact us';
  $('contact-line').textContent = [val(C.phone), val(C.phoneCA), val(C.email)].filter(Boolean).join('  ·  ');
  $('contact-addrs').innerHTML = (C.offices || [])
    .map((o) => `<span><strong>${o.zone.split('·').pop().trim()}:</strong> ${o.addr}</span>`)
    .join('');
  $('contact-call').href = `tel:${val(C.phone).replace(/[^+\d]/g, '')}`;
  $('contact-mail').href = `mailto:${val(C.email)}`;
  $('contact-site').href = val(C.websiteUrl) || 'https://mitratechgroup.com/';
  $('contact-call').querySelector('span').textContent = L.ui.call || 'Call';
  $('contact-mail').querySelector('span').textContent = L.ui.email || 'Email';
  $('contact-site').querySelector('span').textContent = L.ui.visitSite || 'Website';
  $('contact-again').querySelector('span').textContent = L.ui.again || 'Watch again';
  $('listen-btn').setAttribute('aria-label', L.ui.listenAgain);
  $('mic-btn').setAttribute('aria-label', L.ui.ask);
  $('prev-btn').setAttribute('aria-label', L.ui.back);
  $('next-btn').setAttribute('aria-label', L.ui.next);

  $('faq').innerHTML = '';
  if ($('faq-info')) { $('faq-info').hidden = true; $('faq-info').innerHTML = ''; }
  L.faq.forEach((q) => {
    const b = document.createElement('button');
    b.dataset.faqId = q.id;
    b.innerHTML = `${icon(q.icon)}<span>${q.question}</span>`;
    b.addEventListener('click', () => answer(q, b));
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
  $('step-tags').innerHTML = (s.tags || []).map((t) => `<span class="step-tag">${t}</span>`).join('');
  const dotsEl = $('dots');
  dotsEl.innerHTML = '';
  L.steps.forEach((st, i) => {
    const d = document.createElement('i');
    if (i === step) d.className = 'on';
    d.title = st.title;
    d.addEventListener('click', () => { if (i !== step) { step = i; renderStep(true); } });
    dotsEl.appendChild(d);
  });
  $('prev-btn').disabled = step === 0;
  $('next-btn').disabled = step === L.steps.length - 1;
  const last = step === L.steps.length - 1;
  $('contact').hidden = !last;
  $('home-btn').hidden = last;               // top back arrow covers it here
  document.body.classList.toggle('last-step', last);
  $('faq').hidden = last;
  if ($('faq-info')) { $('faq-info').hidden = true; }
  $('faq').querySelectorAll('button').forEach((b) => b.classList.remove('active'));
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

function renderFaqInfo(q, userQuery = '') {
  const C = DATA.contact || {};
  if (q.id === 'help') {
    const addrs = (C.offices || [])
      .map((o) => `<div class="faq-addr"><strong>${o.zone.split('·').pop().trim()}:</strong> ${o.addr}</div>`)
      .join('');
    showVoiceOutput(`
      <div class="faq-direct">
        <a href="tel:${(C.phone || '').replace(/[^+\d]/g, '')}">🇮🇳 ${C.phone || ''}</a>
        ${C.phoneCA ? `<a href="tel:${C.phoneCA.replace(/[^+\d]/g, '')}">🇨🇦 ${C.phoneCA}</a>` : ''}
        <a href="mailto:${C.email || ''}">✉️ ${C.email || ''}</a>
      </div>
      <div class="faq-addrs">${addrs}</div>
    `, userQuery);
  } else if (q.id === 'price') {
    showVoiceOutput(`
      <p class="faq-note">${q.text}</p>
      <div class="faq-direct">
        <a href="mailto:${C.email || ''}">✉️ ${C.email || ''}</a>
        <a href="tel:${(C.phone || '').replace(/[^+\d]/g, '')}">🇮🇳 ${C.phone || ''}</a>
      </div>
    `, userQuery);
  } else if (q.id === 'products') {
    const chips = (L.products || []).map((p) => `<span class="step-tag">${p.name}</span>`).join('');
    showVoiceOutput(`
      <p class="faq-note">${q.text}</p>
      <div class="faq-prod-row">${chips}</div>
      <button type="button" class="faq-open-prods">${L.ui.productsBtn || 'Our Products'} →</button>
    `, userQuery);
  }
}

async function answer(q, btn) {
  stopListening();
  walkToken++;
  $('faq').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn || b.dataset.faqId === q.id));
  renderFaqInfo(q);
  mascot.setState('thinking');
  await sleep(180);
  await Voice.play(q, 'idle');
}

/* ------------------------------------------------------------------ */
/* Voice Input + Live Transcript + Smart Visual & Audio Output Engine */
/* ------------------------------------------------------------------ */
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let currentRec = null;

function activeOutputBox() {
  return document.body.classList.contains('screen-product') ? $('hub-voice-out') : $('faq-info');
}

function showVoiceOutput(html, userQuery = '') {
  const box = activeOutputBox();
  if (!box) return;
  // On Step 6 (#walk-screen.last-step), make sure #faq-info is still allowed to display voice answers
  const safeQ = userQuery
    ? `<div class="voice-heard">🎤 <span>“${userQuery.replace(/[<>&"]/g, '')}”</span></div>`
    : '';
  box.innerHTML = `
    <button type="button" class="faq-info-close" aria-label="Close">×</button>
    ${safeQ}
    ${html}
  `;
  box.hidden = false;
  const closeBtn = box.querySelector('.faq-info-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      box.hidden = true;
      $('faq').querySelectorAll('button').forEach((b) => b.classList.remove('active'));
    });
  }
  const openProds = box.querySelector('.faq-open-prods');
  if (openProds) openProds.addEventListener('click', openProductsModal);
  box.querySelectorAll('[data-quick-faq]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const q = (L.faq || []).find((x) => x.id === chip.dataset.quickFaq);
      if (q) answer(q);
    });
  });
}

function stopListening(closeDrawer = false) {
  if (currentRec) {
    const r = currentRec;
    currentRec = null;
    try { r.abort(); } catch (_) {}
  }
  ['mic-btn', 'hub-mic-btn', 'voice-mic-toggle'].forEach((id) => {
    if ($(id)) $(id).classList.remove('live');
  });
  hush();
  if (closeDrawer && $('voice-drawer')) $('voice-drawer').hidden = true;
}

function openVoiceDrawer(statusText) {
  const dr = $('voice-drawer');
  if (!dr) return;
  dr.hidden = false;
  const ph = {
    en: 'Speak or type a question (e.g. Price, Feelzy, AI, Contact)…',
    hi: 'बोलें या लिखें (जैसे: कीमत, उत्पाद, संपर्क, AI)…',
    or: 'କୁହନ୍ତୁ ବା ଲେଖନ୍ତୁ (ଯଥା: ଦାମ, ଉତ୍ପାଦ, ଯୋଗାଯୋଗ, AI)…',
    te: 'మాట్లాడండి లేదా టైప్ చేయండి (ఉదా: ధర, ఉత్పత్తులు, సంప్రదించండి)…',
  };
  $('voice-input').placeholder = ph[lang] || ph.en;
  $('voice-live-text').textContent = statusText || (L && L.ui.listening) || 'Listening…';
}

function listen(fallbackLocale = null) {
  // Tapping mic while already recording stops recording (keeps drawer open to type if desired)
  if (currentRec && !fallbackLocale) {
    stopListening(false);
    $('voice-live-text').textContent = 'Tap mic to speak or type below';
    mascot.setState('idle');
    return;
  }
  walkToken++;
  Voice.stop();
  openVoiceDrawer((L && L.ui.listening) || 'Listening…');

  if (!Recognition || !window.isSecureContext) {
    $('voice-live-text').textContent = 'Type your question below:';
    $('voice-input').focus();
    return;
  }

  const rec = new Recognition();
  currentRec = rec;
  rec.lang = fallbackLocale || (L && L.speechLang) || 'en-IN';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 3;

  ['mic-btn', 'hub-mic-btn', 'voice-mic-toggle'].forEach((id) => {
    if ($(id)) $(id).classList.add('live');
  });
  mascot.setState('curious');

  let finalTranscript = '';
  let handled = false;

  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const txt = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalTranscript += ' ' + txt;
      else interim += txt;
    }
    const live = (finalTranscript + ' ' + interim).trim();
    if (live) {
      $('voice-live-text').textContent = `🎤 “${live}”`;
      $('voice-input').value = live;
    }
  };

  rec.onerror = (ev) => {
    const err = ev && ev.error;
    // Chrome/Android often lacks 'or-IN' STT -> automatically retry with 'en-IN'
    if (err === 'language-not-supported' && rec.lang !== 'en-IN') {
      currentRec = null;
      listen('en-IN');
      return;
    }
    if (err === 'not-allowed' || err === 'service-not-allowed') {
      handled = true;
      stopListening(false);
      $('voice-live-text').textContent = 'Mic blocked by browser — type your question below:';
      $('voice-input').focus();
    } else if (err === 'no-speech') {
      handled = true;
      stopListening(false);
      $('voice-live-text').textContent = 'Didn’t catch that — tap mic again or type below:';
      mascot.setState('idle');
    }
  };

  rec.onend = () => {
    if (currentRec === rec) currentRec = null;
    ['mic-btn', 'hub-mic-btn', 'voice-mic-toggle'].forEach((id) => {
      if ($(id)) $(id).classList.remove('live');
    });
    if (handled) return;
    const query = (finalTranscript || $('voice-input').value || '').trim();
    if (query) {
      handled = true;
      $('voice-input').value = '';
      stopListening(true);
      handleUserQuery(query);
    } else {
      $('voice-live-text').textContent = 'Tap mic to speak or type below:';
      mascot.setState('idle');
    }
  };

  try {
    rec.start();
  } catch (_) {
    stopListening(false);
    $('voice-live-text').textContent = 'Type your question below:';
    $('voice-input').focus();
  }
}

/* Match spoken/typed query across Products, 6 Services, FAQs, and Navigation */
async function handleUserQuery(raw) {
  if (!L || !raw) return;
  const qText = raw.trim();
  const s = qText.toLowerCase();
  walkToken++;
  Voice.stop();

  const hasAny = (words) => words.some((w) => s.includes(w));

  // 1) Language switch by voice ("Hindi", "English", "Odia", "Telugu")
  const langSwitch = [
    { code: 'en', kw: ['switch to english', 'in english', 'अंग्रेजी', 'ଇଂରାଜୀ', 'ఇంగ్లీష్'] },
    { code: 'hi', kw: ['in hindi', 'hindi mein', 'हिन्दी', 'हिंदी', 'ହିନ୍ଦୀ', 'హిందీ'] },
    { code: 'or', kw: ['in odia', 'odia', 'oriya', 'ଓଡ଼ିଆ', 'ओड़िया', 'ఒడియా'] },
    { code: 'te', kw: ['in telugu', 'telugu', 'తెలుగు', 'तेलुगु', 'ତେଲୁଗୁ'] },
  ].find((x) => x.code !== lang && hasAny(x.kw));
  if (langSwitch && DATA.languages[langSwitch.code]) {
    lang = langSwitch.code;
    L = DATA.languages[lang];
    document.documentElement.lang = lang;
    openProduct(true);
    showVoiceOutput(`<p class="faq-note">${L.confirm.text}</p>`, qText);
    await Voice.play(L.confirm, 'happy');
    return;
  }

  // 2) Specific Flagship Products (Feelzy, JARViiS AI, SeekMITra, Talent On Demand)
  const prodMatchers = [
    { id: 'feelzy', kw: ['feelzy', 'feelz', 'wellness', 'emotional', 'mental', 'stress', 'lonely', 'फ़ील्ज़ी', 'फील्जी', 'ఫీల్జీ'] },
    { id: 'jarviis', kw: ['jarviis', 'jarvis', 'qa ', 'testing', 'test automation', 'जार्विस', 'जर्विस', 'జార్విస్', 'ଟେଷ୍ଟିଂ', 'टेस्टिंग'] },
    { id: 'seekmitra', kw: ['seekmitra', 'seek mitra', 'travel', 'journey', 'story', 'stories', 'mobility', 'सीकमित्र', 'यात्रा', 'ଯାତ୍ରା', 'ప్రయాణ'] },
    { id: 'staffing', kw: ['staffing', 'augment', 'hire', 'hiring', 'talent', 'developers', 'engineers', '48 hour', 'रिसोर्स', 'टीम', 'ରିସୋର୍ସ', 'రిసోర్స్'] },
  ];
  const matchedProd = prodMatchers.find((m) => hasAny(m.kw));
  if (matchedProd) {
    const p = (L.products || []).find((x) => x.id === matchedProd.id);
    if (p) {
      showVoiceOutput(`
        <div class="prod-top" style="justify-content:center;gap:8px;margin-bottom:4px">
          <span class="prod-name">${p.name}</span>
          <span class="prod-badge">${p.badge}</span>
        </div>
        <div class="prod-head">${p.headline}</div>
        <p class="faq-note" style="margin-top:4px">${p.desc}</p>
        ${p.url ? `<a class="prod-link" style="display:inline-block;margin-top:4px" href="${p.url}" target="_blank" rel="noopener noreferrer">${L.ui.visitSite || 'Website'} →</a>` : ''}
      `, qText);
      mascot.setState('happy');
      await Voice.play({ text: p.speech || p.desc, audio: p.audio || null }, 'idle');
      return;
    }
  }

  // 3) Match any of the 6 Core Services (jumps straight to that card & speaks it!)
  const svcMatchers = [
    { idx: 0, kw: ['generative ai', 'gen ai', 'chatbot', 'copilot', 'llm', 'rag', 'ai assistant', 'artificial intelligence', 'चैटबॉट', 'जनरेटिव', 'ଜେନେରେଟିଭ୍', 'జనరేటివ్'] },
    { idx: 1, kw: ['website', 'web app', 'mobile app', 'android', 'iphone', 'ios', 'ui ux', 'वेबसाइट', 'मोबाइल', 'ୱେବସାଇଟ୍', 'ମୋବାଇଲ୍', 'వెబ్', 'మొబైల్'] },
    { idx: 2, kw: ['blockchain', 'web3', 'web 3', 'smart contract', 'crypto', 'wallet', 'dapp', 'ब्लॉकचेन', 'ବ୍ଲକଚେନ୍', 'బ్లాక్‌చెయిన్'] },
    { idx: 3, kw: ['agile', 'scrum', 'devops', 'ci/cd', 'cicd', 'sprint', 'एजाइल', 'ଏଜାଇଲ୍', 'ఎజైల్'] },
    { idx: 4, kw: ['cyber', 'security', 'hacker', 'zero trust', 'soc', 'penetration', 'iso', 'साइबर', 'सुरक्षा', 'ସାଇବର', 'సైబర్', 'భద్రత'] },
    { idx: 5, kw: ['cloud', 'performance', 'moderni', 'observability', 'database', 'latency', 'enterprise tech', 'क्लाउड', 'परफ़ॉर्मेंस', 'କ୍ଲାଉଡ୍', 'క్లౌడ్'] },
  ];
  let svcIdx = (svcMatchers.find((m) => hasAny(m.kw)) || {}).idx;
  if (svcIdx === undefined) {
    // Also check exact title words in current language + English
    const sets = [L.steps, (DATA.languages.en || L).steps];
    outer: for (const stList of sets) {
      for (let i = 0; i < stList.length; i++) {
        const words = stList[i].title.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length > 3);
        if (words.some((w) => !['solutions', 'services', 'development', 'enterprise'].includes(w) && s.includes(w))) {
          svcIdx = i;
          break outer;
        }
      }
    }
  }
  if (svcIdx !== undefined && L.steps[svcIdx]) {
    if (!document.body.classList.contains('screen-walk')) {
      show('walk');
      openWalk(svcIdx);
      walkToken++; // prevent auto-advance right after a targeted voice question
      Voice.stop();
    } else {
      step = svcIdx;
      renderStep(false);
    }
    const stObj = L.steps[svcIdx];
    showVoiceOutput(`<p class="faq-note"><strong>${stObj.title}:</strong> ${stObj.text}</p>`, qText);
    mascot.setState('happy');
    await Voice.play(stObj, 'idle');
    return;
  }

  // 4) Match FAQs (Contact/Offices, Price/Quote, Products list)
  const extraFaqKw = {
    help: ['contact', 'phone', 'number', 'call', 'email', 'mail', 'address', 'office', 'location', 'where', 'hyderabad', 'ambala', 'kerala', 'canada', 'helpline', 'support', 'संपर्क', 'फ़ोन', 'फोन', 'नंबर', 'पता', 'ऑफ़िस', 'हैदराबाद', 'ଯୋଗାଯୋଗ', 'ଫୋନ୍', 'ଠିକଣା', 'సంప్రదిం', 'ఫోన్', 'చిరునామా'],
    price: ['price', 'pricing', 'cost', 'quote', 'budget', 'charge', 'fee', 'rate', 'how much', 'कीमत', 'दाम', 'पैसा', 'खर्च', 'ଦାମ', 'ଟଙ୍କା', 'ମୂଲ୍ୟ', 'ధర', 'ఎంత', 'ఖర్చు'],
    products: ['product', 'portfolio', 'built', 'apps', 'showcase', 'उत्पाद', 'प्रोडक्ट', 'ଉତ୍ପାଦ', 'ఉత్పత్తులు', 'ప్రొడక్ట్'],
  };
  const matchedFaq = (L.faq || []).find((q) => {
    const kws = [...(q.keywords || []), ...(extraFaqKw[q.id] || [])];
    return kws.some((k) => s.includes(k.toLowerCase()));
  });
  if (matchedFaq) {
    if (document.body.classList.contains('screen-walk')) {
      $('faq').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.faqId === matchedFaq.id));
    }
    renderFaqInfo(matchedFaq, qText);
    mascot.setState('thinking');
    await sleep(150);
    await Voice.play(matchedFaq, 'idle');
    return;
  }

  // 5) Voice Navigation Commands (Next, Back, Repeat, Home)
  const onWalk = document.body.classList.contains('screen-walk');
  if (hasAny(['next', 'forward', 'आगे', 'अगला', 'ଆଗକୁ', 'తర్వాత'])) {
    const nextIdx = onWalk ? Math.min(L.steps.length - 1, step + 1) : 0;
    if (!onWalk) openWalk(nextIdx);
    else { step = nextIdx; renderStep(true); }
    return;
  }
  if (hasAny(['previous', 'go back', 'पीछे', 'पिछला', 'ପଛକୁ', 'వెనుకకు']) && onWalk) {
    step = Math.max(0, step - 1);
    renderStep(true);
    return;
  }
  if (hasAny(['repeat', 'again', 'फिर से', 'दोबारा', 'ପୁଣି', 'మళ్ళీ'])) {
    if (onWalk) Voice.play(L.steps[step], 'idle');
    else Voice.play(L.product, 'curious');
    return;
  }
  if (hasAny(['home', 'main menu', 'होम', 'ହୋମ୍', 'హోమ్']) && onWalk) {
    openProduct(false);
    return;
  }

  // 6) General greeting / About MiTRAA / Services overview
  if (hasAny(['hello', 'hi', 'hey', 'namaste', 'who are you', 'about', 'mitra', 'services', 'what do you do', 'नमस्ते', 'क्या करते', 'सेवा', 'ସେବା', 'సేవలు', 'నమస్తే'])) {
    const svcNames = L.steps.map((x) => `<span class="step-tag">${x.title}</span>`).join('');
    showVoiceOutput(`
      <p class="faq-note"><strong>MY MiTRAA Technology</strong> — ${L.tagline || ''}</p>
      <div class="faq-prod-row">${svcNames}</div>
    `, qText);
    mascot.setState('waving');
    await Voice.play(L.product, 'idle');
    return;
  }

  // 7) Helpful fallback with clickable topic chips + spoken fallback clip
  showVoiceOutput(`
    <p class="faq-note">${L.fallback.text}</p>
    <div class="faq-direct">
      <button type="button" class="step-tag" style="cursor:pointer" data-quick-faq="products">${(L.faq[0] && L.faq[0].question) || 'Products?'}</button>
      <button type="button" class="step-tag" style="cursor:pointer" data-quick-faq="price">${(L.faq[1] && L.faq[1].question) || 'Price?'}</button>
      <button type="button" class="step-tag" style="cursor:pointer" data-quick-faq="help">${(L.faq[2] && L.faq[2].question) || 'Contact?'}</button>
    </div>
  `, qText);
  mascot.setState('thinking');
  await Voice.play(L.fallback, 'idle');
}

/* ------------------------------------------------------------------ */
/* Flagship Products & Offices modal (from mitratechgroup.com)        */
/* ------------------------------------------------------------------ */
function openProductsModal() {
  if (!L) return;
  walkToken++;
  $('products-title').textContent = L.ui.productsTitle || 'Flagship Products & Solutions';
  $('products-sub').textContent = L.ui.tapToHear || '';
  const list = $('products-list');
  list.innerHTML = '';
  (L.products || []).forEach((p) => {
    const item = document.createElement('div');
    item.className = 'prod-card';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.innerHTML = `
      <div class="prod-top">
        <span class="prod-name">${p.name}</span>
        <span class="prod-badge">${p.badge}</span>
      </div>
      <div class="prod-head">${p.headline}</div>
      <p class="prod-desc">${p.desc}</p>
      <div class="prod-foot">
        <span class="prod-speak">${icon('speaker')}</span>
        ${p.url ? `<a class="prod-link" href="${p.url}" target="_blank" rel="noopener noreferrer">${L.ui.visitSite || 'Visit'} →</a>` : ''}
      </div>
    `;
    item.addEventListener('click', (e) => {
      if (e.target.closest('.prod-link')) return;
      list.querySelectorAll('.prod-card').forEach((c) => c.classList.remove('active'));
      item.classList.add('active');
      mascot.setState('happy');
      Voice.play({ text: p.speech || p.desc, audio: p.audio || null }, 'curious');
    });
    list.appendChild(item);
  });

  const C = DATA.contact || {};
  const offices = (C.offices || []).map((o) => `<div class="office-item"><strong>${o.zone}</strong><span>${o.addr}</span></div>`).join('');
  $('offices-box').innerHTML = `
    <h4>${L.ui.officesTitle || 'Our Offices'}</h4>
    <div class="offices-grid">${offices}</div>
    <div class="offices-links">
      <a href="tel:${(C.phone || '').replace(/[^+\d]/g, '')}">🇮🇳 ${C.phone || ''}</a>
      ${C.phoneCA ? `<a href="tel:${C.phoneCA.replace(/[^+\d]/g, '')}">🇨🇦 ${C.phoneCA}</a>` : ''}
      <a href="mailto:${C.email || ''}">✉️ ${C.email || ''}</a>
      <a href="${C.websiteUrl || 'https://mitratechgroup.com/'}" target="_blank" rel="noopener noreferrer">🌐 ${C.website || 'mitratechgroup.com'}</a>
    </div>
  `;
  $('products-modal').hidden = false;
}

function closeProductsModal() {
  $('products-modal').hidden = true;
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

  const goFirstPage = () => {
    walkToken++;
    stopListening(true);
    Voice.stop();
    hush();
    if ($('products-modal')) $('products-modal').hidden = true;
    if ($('qr-modal')) $('qr-modal').hidden = true;
    lang = null;
    intro();
  };
  const brandHome = $('brand-home') || document.querySelector('.brand');
  if (brandHome) {
    brandHome.addEventListener('click', goFirstPage);
    brandHome.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goFirstPage(); }
    });
  }

  $('product-btn').addEventListener('click', () => { mascot.setState('happy'); setTimeout(() => openWalk(0), 150); });
  $('products-open-btn').addEventListener('click', openProductsModal);
  $('products-close').addEventListener('click', closeProductsModal);
  $('products-modal').addEventListener('click', (e) => { if (e.target.id === 'products-modal') closeProductsModal(); });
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
  $('mic-btn').addEventListener('click', () => listen());
  if ($('hub-mic-btn')) $('hub-mic-btn').addEventListener('click', () => listen());
  if ($('voice-mic-toggle')) $('voice-mic-toggle').addEventListener('click', () => listen());
  if ($('voice-close')) $('voice-close').addEventListener('click', () => { stopListening(true); mascot.setState('idle'); });
  if ($('voice-form')) {
    $('voice-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const txt = ($('voice-input').value || '').trim();
      if (!txt) return;
      $('voice-input').value = '';
      stopListening(true);
      handleUserQuery(txt);
    });
  }
  $('nav-back').addEventListener('click', () => history.back());
  $('nav-fwd').addEventListener('click', () => history.forward());
  window.addEventListener('popstate', (e) => navRestore(e.state));
  $('qr-btn').addEventListener('click', openQR);
  $('qr-close').addEventListener('click', () => ($('qr-modal').hidden = true));
  $('qr-modal').addEventListener('click', (e) => { if (e.target.id === 'qr-modal') $('qr-modal').hidden = true; });

  intro();
}

boot();
