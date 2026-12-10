// Tv-scherm (#tv): draait op de iPad, ingelogd als beheerder.
import {
  sb, h, mount, toast, load, save, LETTERS, syncClock, secondsLeft,
  fetchQuestions, fetchGame, errorText, liveSync, syncRealtimeAuth, qrSvg, joinUrl, loginForm,
  keepScreenOn, fullscreenButton, spotifyPlayer, hiddenSpotifyPlayer, loopingSpotifyPlayer, APP_VERSION,
  brandTitle, ornament, deckPlayer, inScarePhase, serverNow, SCARE_SECONDS,
} from './common.js?v=140';
import { testPlayers, stopTestMode, answerAsTestPlayers } from './proef.js?v=140';
import { scheduleScare, prepareScareAudio } from './schrik.js?v=140';
import { flightMap } from './vlucht.js?v=140';
import {
  judgeOpen, estimateWinners, choiceWinners, formatNumber, scoreboard, treeRanking, interimTop, finalRanking, fastestWinners,
} from './scoring.js?v=140';

const TV_GAME_KEY = 'kerstquiz_tv_game';
const SIGNED_URL_SECONDS = 3 * 60 * 60; // ongeveer 3 uur

const state = {
  game: null,
  questions: [],
  players: [],
  answered: 0,
  stopSync: null,
  tick: null,
  busy: false,
  reveal: null,   // antwoordenronde: { qid, answers, key, overrides: Map }
  tiebreaks: [],  // schiftingsvragen (niet in de gewone quiz)
  finalInfo: null, // laatste eindstand: { rows, pending, winners }
  schiftingResult: false, // uitslag van de schiftingsvraag tonen
};

let requestedGameId = null;
let previewId = null;
let previewMode = 'vraag';  // terug uit beheer: 'antwoord' als je bij het antwoord was

export async function startTv(params) {
  document.body.className = 'tv';
  requestedGameId = params?.get('spel') || null;
  previewId = params?.get('voorbeeld') || null;
  previewMode = params?.get('modus') === 'antwoord' ? 'antwoord' : 'vraag';
  keepScreenOn();
  // Meteen iets laten zien, en een uitweg als het laden blijft hangen.
  loadingScreen(previewId ? 'Voorbeeld laden…' : 'Laden…');
  const watchdog = setTimeout(() => slowLoading(), 8000);
  try {
    const { data } = await sb.auth.getSession();
    if (!data.session) { clearTimeout(watchdog); return renderLogin(); }
    await afterLogin();
  } finally {
    clearTimeout(watchdog);
  }
}

/** Het laden duurt te lang: uitleg en knoppen in plaats van een zwart scherm. */
function slowLoading() {
  mount(stage('screen-free', heroLayout(h('div', { class: 'stack' },
    brandTitle(),
    h('p', { class: 'lead' }, 'Het laden duurt langer dan normaal. Controleer de internetverbinding.'),
    h('div', { class: 'home-buttons' },
      h('button', { class: 'btn btn-gold btn-lg', onclick: () => location.reload() }, '↻ Opnieuw proberen'),
      previewId && h('a', { class: 'btn btn-ghost btn-lg', href: '#beheer' }, '← Terug naar beheer'),
    ),
  ))));
}

// ---------------------------------------------------------------- inloggen

function renderLogin(message) {
  mount(stage('screen-free', heroLayout(h('div', { class: 'home-center' }, brandTitle(), ornament(), loginForm(afterLogin, message)))));
}

async function afterLogin() {
  await syncRealtimeAuth();
  syncClock();
  try {
    // in het voorbeeld (vanuit beheer) ook uitgezette vragen, zodat je die toch kunt bekijken
    const all = await fetchQuestions({ all: Boolean(previewId) });
    state.questions = all.filter((q) => !q.tiebreak);
    state.tiebreaks = all.filter((q) => q.tiebreak);
    prepareScareAudio(state.questions);  // alleen als er een schrik in de quiz zit
    // Muziek bij de start en het einde (Beheer → Spelinstellingen); ontbreekt de tabel/kolom, dan geen muziek.
    const { data: settings } = await sb.from('settings').select('*').eq('id', 1).maybeSingle();
    state.music = { start: settings?.start_music || null, end: settings?.end_music || null, countdown: settings?.countdown_music || null, pause: settings?.pause_music || null };
    state.countdownSecs = settings?.countdown_seconds || 0;  // 0 = geen aftelscherm
    state.countdownStart = settings?.countdown_music_start || 0;
    state.countdownBpm = settings?.countdown_bpm || 0;
    state.endVideo = settings?.end_video_path ? { path: settings.end_video_path, end: settings.end_video_end || null } : null;
    state.prank = settings && 'prank_enabled' in settings ? Boolean(settings.prank_enabled) : undefined;  // undefined = 027 nog niet uitgevoerd
    state.egg = eggFrom(settings);
    state.pausePhoto = pausePhotoFrom(settings);
    preloadMusic();
  } catch (e) {
    return renderLogin(errorText(e));
  }
  // Vanuit beheer: voorbeeld van één vraag (zonder spel).
  if (previewId) return startPreview(previewId);
  // Vanuit beheer ("Start quiz op dit scherm") komt een spel-id mee.
  if (requestedGameId) {
    const requested = await fetchGame(requestedGameId).catch(() => null);
    requestedGameId = null;
    history.replaceState(null, '', '#tv');
    if (requested) return openGame(requested);
  }
  const savedId = load(TV_GAME_KEY);
  const saved = savedId ? await fetchGame(savedId).catch(() => null) : null;
  renderHome(saved);
}

// ---------------------------------------------------------------- startscherm

/** Beginscherm van de quizmaster: werkt op iPad én telefoon. */
function renderHome(savedGame) {
  stopLive();
  bgMusic(null);
  setTimeout(refreshPlayers, 500);  // na de pauze; daarna zijn ze weer vers
  const n = state.questions.length;
  const running = savedGame && savedGame.status !== 'tree' ? savedGame : null;
  const content = h('div', { class: 'home-center home' },
    brandTitle(),
    ornament(),
    n === 0 && h('p', { class: 'lead' }, 'Er staan nog geen vragen klaar. Voeg ze toe via Beheer.'),
    h('div', { class: 'home-buttons' },
      h('button', { class: 'btn btn-gold btn-lg', onclick: newGame, disabled: n === 0 }, '▶ Start quiz'),
      running && h('button', { class: 'btn btn-ghost btn-lg', onclick: () => { if (running.status === 'lobby') playMusic(state.music?.start); openGame(running); } },
        `Verder met ${running.code}`),
      h('a', { class: 'btn btn-ghost btn-lg', href: '#beheer' }, '✎ Beheer'),
    ),
    h('div', { class: 'row home-links' },
      fullscreenButton(),
      h('button', { class: 'link', onclick: showRemoteQr }, '📱 Afstandsbediening'),
      h('button', { class: 'link', onclick: logout }, 'Uitloggen'),
      h('span', { class: 'version' }, `versie ${APP_VERSION}`),
    ),
  );
  mount(stage('screen-free', heroLayout(content)));
}

/** QR-code om de afstandsbediening (#afstand) op je telefoon te openen. */
function showRemoteQr() {
  const url = `${location.href.split('#')[0]}#afstand`;
  const close = () => box.remove();
  const box = h('div', { class: 'remote-qr', onclick: close },
    h('div', { class: 'remote-qr-card', onclick: (e) => e.stopPropagation() },
      h('h2', { class: 'serif' }, '📱 Afstandsbediening'),
      h('div', { class: 'qr' }, qrSvg(url)),
      h('p', {}, 'Scan met je telefoon en log in met je beheer-account. Start daarna hier de quiz; met ◀ en ▶ op je telefoon bedien je de tablet.'),
      h('p', { class: 'muted small' }, url),
      h('button', { class: 'btn btn-gold', onclick: close }, 'Sluiten')));
  document.body.append(box);
}

async function newGame() {
  playMusic(state.music?.start); // binnen de tik starten
  state.welcome = 'borrel';      // eerst "B&S Kerstborrel" (mag lang blijven staan), na een tik "B&S Kerstquiz", na nog een tik de QR-code
  const { data, error } = await sb.rpc('create_game');
  if (error) return toast(errorText(error));
  openGame(data);
}

async function logout() {
  stopLive();
  save(TV_GAME_KEY, null);
  await sb.auth.signOut();
  renderLogin();
}

// ---------------------------------------------------------------- spel volgen

async function openGame(game) {
  stopLive();
  state.game = game;
  save(TV_GAME_KEY, game.id);
  await Promise.all([loadPlayers(), loadAnswered(), loadKeys(), reloadQuestions()]);
  preloadDeck();
  render();

  let debounce;
  let needPlayers = false, needAnswers = false;
  state.stopSync = liveSync(
    `tv-${game.id}`,
    [
      { event: '*', table: 'games', filter: `id=eq.${game.id}` },
      { event: '*', table: 'players', filter: `game_id=eq.${game.id}` },
      { event: '*', table: 'answers', filter: `game_id=eq.${game.id}` },
      { event: 'INSERT', table: 'remote_commands', filter: `game_id=eq.${game.id}` },
    ],
    (payload) => {
      if (payload.table === 'remote_commands') { handleRemote(payload.new); return; }
      if (payload.table === 'games' && payload.new?.id) {
        timing.heard(payload.new);
        if (state.switching) return;  // de tv wisselt al; het opslaan zet straks de echte stand
        const changedScreen = screenKey(payload.new) !== screenKey(state.game);
        state.game = payload.new;
        if (changedScreen) { loadAnswered().then(render); return; }
      }
      // Alleen ophalen wat veranderd is (een nieuw antwoord: alleen de antwoorden; een nieuwe speler: alleen de spelers)
      if (payload.table === 'players') needPlayers = true; else if (payload.table === 'answers') needAnswers = true;
      else { needPlayers = true; needAnswers = true; }
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        const p = needPlayers, a = needAnswers;
        needPlayers = false; needAnswers = false;
        refreshCounts(p, a);
      }, 250);
    },
    refreshAll,
  );

  state.tick = setInterval(updateTimer, 250);
}

/**
 * Opdracht van de afstandsbediening (#afstand op de telefoon van de quizmaster):
 * tik op dezelfde knop als de quizmaster zou doen. Oude opdrachten (na herladen) negeren.
 */
function handleRemote(cmd) {
  if (!cmd || serverNow() - new Date(cmd.created_at).getTime() > 20000) return;
  if (cmd.action === 'next') {
    const welcome = document.querySelector('.welcome-tap');
    if (welcome) return welcome.click();
    const btn = [...document.querySelectorAll('#app .btn-gold')].filter((b) => !b.disabled).pop();
    if (btn) btn.click(); else toast('Nog even wachten: de tijd loopt nog');
  } else if (cmd.action === 'prev') {
    document.querySelector('#app .q-foot .btn-ghost, #app .btn-ghost')?.click();
  } else if (cmd.action === 'judged') {
    reloadOverrides();
  } else if (cmd.action === 'egg') {
    // Geheim in de kerstbol: start pas na 5 s (telefoon kan weg, dan lijkt het magie). Loopt het al, of wacht het nog: meteen stoppen.
    if (eggDelay) { clearTimeout(eggDelay); eggDelay = null; return; }
    if (eggRemote?.running?.()) return eggRemote();
    eggDelay = setTimeout(() => { eggDelay = null; eggRemote?.(); }, EGG_DELAY_MS);
  } else if (cmd.action === 'replay') {
    document.querySelector('#app .intro-again')?.click();  // intro of geluidsfragment nog een keer
  } else if (cmd.action === 'home') {
    showBorrelScreen();
  }
}

function stopLive() {
  stopMedia();
  if (state.stopSync) state.stopSync();
  state.stopSync = null;
  clearInterval(state.tick);
}

async function refreshAll() {
  if (!state.game) return;
  const fresh = await fetchGame(state.game.id).catch(() => null);
  if (!fresh) return;
  const changedScreen = screenKey(fresh) !== screenKey(state.game);
  state.game = fresh;
  await Promise.all([loadPlayers(), loadAnswered()]);
  if (changedScreen) render(); else updateCounts();
}

async function refreshCounts(players = true, answers = true) {
  await Promise.all([players && loadPlayers(), answers && loadAnswered()]);
  updateCounts();
}

async function loadPlayers() {
  const { data } = await sb.from('players').select('id, name, created_at')
    .eq('game_id', state.game.id).order('created_at');
  if (data) state.players = data;
}

async function loadAnswered() {
  const g = state.game;
  if (!['question', 'schifting'].includes(g.status) || !g.current_question_id) { state.answered = 0; return; }
  // Alleen echte antwoorden tellen; alleen een cijfer voor de boom telt niet als "geantwoord".
  const { data } = await sb.from('answers').select('choice, text_answer, number_answer')
    .eq('game_id', g.id).eq('question_id', g.current_question_id);
  if (data) state.answered = data.filter((a) => a.choice != null || a.text_answer || a.number_answer != null).length;
}

const screenKey = (g) => `${g?.status}|${g?.current_question_id}|${g?.question_started_at}`;
const currentIndex = () => state.questions.findIndex((q) => q.id === state.game.current_question_id);
const currentTiebreak = () => state.tiebreaks.find((q) => q.id === state.game.current_question_id) || null;
const nextTiebreak = () => state.tiebreaks.find((q) => !(state.game.tiebreak_done || []).includes(q.id)) || null;
const INTERIM_EVERY = 10;

// ---------------------------------------------------------------- spelstappen

/** Naar vraag `index` in de vragenronde ('question') of de antwoordenronde ('answers'). */
async function goTo(status, index) {
  if (state.busy) return;
  const q = state.questions[index];
  if (!q) return;
  // Muziek van het volgende scherm meteen starten, nog binnen de tik op de knop.
  const link = mediaLinkFor(status, q);
  if (link) playMedia(link, { seconds: introSeconds(status, q), start: mediaStartFor(status, q) }); else stopMedia();
  const vpath = videoPathFor(status, q);
  // Filmpje dat al op de klap van de overgang is gestart: laten doorlopen (niet opnieuw beginnen)
  const early = earlyVideo; earlyVideo = null;
  if (vpath && vpath === early) { /* speelt al, verschijnt nu in zijn vak */ }
  else if (vpath) playVideo(vpath); else stopVideos();
  const clip = clipFor(status, q);
  if (clip) playClip(clip.path, clip.reverse); else stopClip();
  state.answerShownFor = null;  // onthul-effect van de antwoordfoto opnieuw laten beginnen
  state.busy = true;
  const before = state.game;
  timing.tap(q.id);
  // Vraagronde: de tv toont de nieuwe vraag meteen bij de tik, en wacht niet tot het opslaan klaar is
  // (anders zien de telefoons hem soms eerder). De klok loopt vanaf nu; het opslaan zet straks de exacte starttijd.
  if (status === 'question') {
    const cached = !vpath && q.photo_path ? photoCache.get(q.photo_path)?.url : null;
    state.switching = true;
    state.game = { ...before, status, current_question_id: q.id, question_started_at: new Date(serverNow()).toISOString(), photo_url: cached || null };
    state.answered = 0;
    render();
    timing.shown(q.id);
  }
  try {
    // In de antwoordenronde: de foto bij het antwoord, als die er is.
    let path = q.photo_path;
    if (status === 'answers') {
      const { data: k } = await sb.from('question_answers').select('answer_photo_path').eq('question_id', q.id).maybeSingle();
      if (k?.answer_photo_path) path = k.answer_photo_path;
    }
    const photoUrl = path ? await signedPhoto(path) : null;
    // Filmpje: tijdelijke link voor de telefoons (vóór de vraag start)
    const videoUrl = vpath ? await videoUrlFor(vpath) : null;
    if ((videoUrl || null) !== (state.game.video_url || null)) {
      await sb.from('games').update({ video_url: videoUrl }).eq('id', state.game.id);
      state.game = { ...state.game, video_url: videoUrl };
    }
    // Schrikbeeld: tijdelijke link klaarzetten voor de telefoons (vóór de vraag start)
    if (status === 'question' && q.scare_after && q.scare_path) {
      const url = await scareUrlFor(q);
      if (url && url !== state.game.scare_url) await sb.from('games').update({ scare_url: url }).eq('id', state.game.id);
    }
    const ok = await setState(status, q.id, photoUrl);
    if (!ok && state.switching) { state.game = before; state.switching = false; render(); }  // opslaan mislukt: terug
  } finally {
    state.switching = false;
    state.busy = false;
  }
}

/** Tijdelijke fotolinks onthouden, zodat de tv bij de tik meteen dezelfde foto kan tonen. */
const photoCache = new Map();  // pad → { url, at }
async function signedPhoto(path) {
  const c = photoCache.get(path);
  if (c?.url && Date.now() - c.at < (SIGNED_URL_SECONDS - 600) * 1000) return c.url;
  const { data } = await sb.storage.from('fotos').createSignedUrl(path, SIGNED_URL_SECONDS);
  const url = data?.signedUrl || null;
  if (url) {
    photoCache.set(path, { url, at: Date.now() });
    const img = new Image(); img.src = url; img.decode?.().catch(() => {});  // alvast downloaden
  }
  return url;
}
/** Foto van de volgende vraag alvast klaarzetten. */
function prefetchNextPhoto() {
  const g = state.game;
  if (!g || !['lobby', 'question', 'tussenstand'].includes(g.status)) return;
  const q = state.questions[currentIndex() + 1];
  if (q?.photo_path && !q.video_path) signedPhoto(q.photo_path).catch(() => {});
}

/**
 * Meting (alleen met ?debug=1): hoe snel de tv na de tik wisselt, hoe lang het opslaan duurt,
 * en wanneer de wissel via internet binnenkomt (ongeveer het moment waarop de telefoons wisselen).
 */
const timing = (() => {
  const on = /[?&]debug=1/.test(location.hash) || /[?&]debug=1/.test(location.search);
  let cur = null, box = null;
  const ms = (v) => (v == null ? '…' : `${(v / 1000).toFixed(1)} s`);
  const show = () => {
    if (!on || !cur) return;
    if (!box || !box.isConnected) { box = h('div', { class: 'timing-debug' }); document.body.append(box); }
    box.textContent = `tik → tv ${ms(cur.shown)} · opgeslagen na ${ms(cur.saved)} · telefoons ≈ ${ms(cur.heard)}`;
  };
  return {
    tap(id) { if (on) { cur = { id, t: performance.now(), shown: null, saved: null, heard: null }; show(); } },
    shown(id) { if (cur?.id === id && cur.shown == null) { cur.shown = performance.now() - cur.t; show(); } },
    saved(id) { if (cur?.id === id && cur.saved == null) { cur.saved = performance.now() - cur.t; show(); } },
    heard(g) { if (cur?.id === g?.current_question_id && cur.heard == null && g.question_started_at) { cur.heard = performance.now() - cur.t; show(); } },
  };
})();
const goToQuestion = (index) => goTo('question', index);

/** Tijdelijke link naar het schrikbeeld van een vraag (onthouden). */
const scareUrls = new Map();
async function scareUrlFor(q) {
  if (!q?.scare_path) return null;
  if (!scareUrls.has(q.scare_path)) {
    const { data } = await sb.storage.from('fotos').createSignedUrl(q.scare_path, SIGNED_URL_SECONDS);
    if (data?.signedUrl) scareUrls.set(q.scare_path, data.signedUrl);
  }
  return scareUrls.get(q.scare_path) || null;
}

async function setState(status, questionId = null, photoUrl = null) {
  if (status !== 'question' && status !== 'answers') { stopMedia(); stopVideos(); stopClip(); }
  else if (!questionId) { stopMedia(); stopVideos(); stopClip(); }
  const { data, error } = await sb.rpc('set_game_state', {
    p_game_id: state.game.id, p_status: status, p_question_id: questionId, p_photo_url: photoUrl,
  });
  if (error) { toast(errorText(error)); return false; }
  state.game = data;
  timing.saved(questionId);
  timing.shown(questionId);
  // Meteen het nieuwe scherm tonen (de telefoons zijn het ook al); het aantal antwoorden komt er direct achteraan.
  state.answered = 0;
  render();
  loadAnswered().then(updateCounts).catch(() => {});
  // spelers/filmpjes van het vorige scherm meteen weghalen (niet wachten op de controle elke seconde)
  requestAnimationFrame(() => { placeDeck(); placeVideos(); });
  return true;
}

// Volgorde: wachtruimte → vragen → "De antwoorden" → antwoorden → einde.
// Volgorde: wachtruimte → uitleg → vragen (om de 10 een tussenstand) → "De antwoorden"
// → antwoorden → eindstand (→ schiftingsvraag → eindstand) → mooiste kerstboom.
async function next() {
  const g = state.game;
  const i = currentIndex();
  const last = state.questions.length - 1;
  if (g.status === 'question') {
    if (i >= 0 && i < last && (i + 1) % INTERIM_EVERY === 0) return setState('tussenstand', state.questions[i].id);
    if (i < last) return goTo('question', i + 1);
    playMusic(state.music?.pause);  // pauze: binnen de tik starten
    return setState('answers');
  }
  if (g.status === 'tussenstand') return goTo('question', i + 1);
  if (g.status === 'answers') {
    const n = answerIndex(g.current_question_id ? i + 1 : 0, 1);
    if (n != null) return goTo('answers', n);
    // Na het laatste antwoord: eerst het slotfilmpje (als dat is ingesteld), dan de eindstand.
    if (state.endVideo && g.current_question_id && !state.endFilm) return showEndFilm();
    state.endFilm = false;
    return setState('final');
  }
  if (g.status === 'final') {
    if (state.finalInfo?.pending.length && nextTiebreak()) return startSchifting();
    if (hasTrees()) return setState('tree');
  }
  if (g.status === 'schifting') return setState('final');
}

const hasTrees = () => state.questions.some((q) => q.rate_tree);

/** Vraagnummer `from` als dat bestaat (anders null). */
function answerIndex(from, step) {
  return from >= 0 && from < state.questions.length ? from : null;
}

async function previous() {
  const g = state.game;
  const i = currentIndex();
  const last = state.questions.length - 1;
  if (g.status === 'tree') return setState('final');
  if (g.status === 'schifting') {
    // Niemand heeft geantwoord? Dan telt deze schiftingsvraag niet als gesteld.
    if (state.answered === 0) {
      await sb.from('games').update({ tiebreak_done: (g.tiebreak_done || []).filter((id) => id !== g.current_question_id) }).eq('id', g.id);
    }
    return setState('final');
  }
  if (g.status === 'final') {
    const n = answerIndex(last, -1);
    return n != null ? goTo('answers', n) : setState('answers');
  }
  if (g.status === 'answers' && state.endFilm) {
    state.endFilm = false;
    stopVideos();
    return render();
  }
  if (g.status === 'answers') {
    if (!g.current_question_id) return goTo('question', last);
    const n = answerIndex(i - 1, -1);
    if (n != null) return goTo('answers', n);
    playMusic(state.music?.pause);  // terug naar de pauze
    return setState('answers');
  }
  if (g.status === 'tussenstand') return goTo('question', i);
  if (i > 0 && i % INTERIM_EVERY === 0) return setState('tussenstand', state.questions[i - 1].id);
  if (i > 0) return goTo('question', i - 1);
  if (i === 0) return setState('question'); // terug naar de uitleg
  return setState('lobby');
}

/** Schiftingsvraag starten voor de spelers die gelijk staan in de top 3. */
async function startSchifting() {
  const g = state.game;
  const q = nextTiebreak();
  if (!q || state.busy) return;
  state.busy = true;
  try {
    const { error } = await sb.from('games').update({
      tiebreak_names: state.finalInfo.pending,
      tiebreak_done: [...(g.tiebreak_done || []), q.id],
      winners: null,
    }).eq('id', g.id);
    if (error) { toast(errorText(error)); return; }
    state.game = { ...g, tiebreak_names: state.finalInfo.pending, tiebreak_done: [...(g.tiebreak_done || []), q.id], winners: null };
    state.schiftingResult = false;
    await setState('schifting', q.id);
  } finally {
    state.busy = false;
  }
}

// ---------------------------------------------------------------- weergaven

function render() {
  const g = state.game;
  if (!g) return;
  // Achtergrondmuziek: start in de wachtruimte en bij "Zo werkt het", einde vanaf de definitieve eindstand.
  if (g.status === 'question' && !g.current_question_id && state.countdown) bgMusic(state.music?.countdown || null);
  else if (g.status === 'lobby' || (g.status === 'question' && !g.current_question_id)) bgMusic(state.music?.start);
  else if (g.status === 'tree') bgMusic(state.music?.end);
  else if (g.status === 'answers' && !g.current_question_id) bgMusic(state.music?.pause || null);  // pauze: "De antwoorden"
  else if (g.status !== 'final') bgMusic(null); // bij de eindstand beslist renderScoreboard
  setTimeout(syncPlayers, 1500);  // na de wissel: volgende spelers laden, oude opruimen
  setTimeout(prefetchNextPhoto, 1000);
  setTimeout(warmFrost, 2500);
  if (g.status === 'lobby') return renderLobby();
  if (g.status !== 'answers') state.reveal = null; // bij terugkomen opnieuw laden
  if (g.status === 'question') return g.current_question_id ? renderQuestion() : renderRules();
  if (g.status === 'tussenstand') return renderInterim();
  if (g.status === 'schifting') return renderSchifting();
  if (g.status !== 'answers' || currentIndex() !== state.questions.length - 1) state.endFilm = false;
  if (g.status === 'answers' && state.endFilm) return renderEndFilm();
  if (g.status === 'answers') return g.current_question_id ? renderReveal() : renderAnswersIntro();
  if (g.status === 'tree') return renderTree();
  return renderScoreboard();
}

/** Slotfilmpje starten (binnen de tik op ▶ na het laatste antwoord). */
function showEndFilm() {
  stopMedia();
  stopClip();
  state.endFilm = true;
  playVideo(state.endVideo.path);
  render();
}

/** Slotfilmpje: schermvullend, met alleen ◀ en ▶ (naar de eindstand). */
function renderEndFilm() {
  const slot = videoSlot(state.endVideo.path);
  slot.classList.add('end-film-slot');
  mount(stage('screen-plain end-film', slot,
    h('footer', { class: 'q-foot end-film-foot' },
      h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
      h('button', {
        class: 'btn btn-gold btn-lg btn-arrow', onclick: () => { playMusic(state.music?.end); next(); },
        'aria-label': 'Naar de eindstand', title: 'Naar de eindstand',
      }, '▶'),
    )));
}

/**
 * Afstandsbediening → terug naar het eerste scherm ("B&S Kerstborrel"), ook tijdens of na de quiz.
 * Het spel zelf verandert niet: met ▶ (of een tik) gaat de tv terug naar waar hij was.
 */
function showBorrelScreen() {
  if (document.querySelector('.welcome-tap') && state.welcome === 'borrel') return;
  if (state.countdown) stopCountdown();
  stopMedia(); stopVideos(); stopClip();
  state.welcome = 'borrel';
  bgMusic(state.music?.start);
  const p = musicPlayer(state.music?.start);
  if (p && !p.isPlaying()) p.play();
  renderWelcome();
}

/** Welkomstscherm: alleen de naam, de sfeerfoto en de muziek. Tik ergens → wachtruimte met QR-code. */
function renderWelcome() {
  const borrel = state.welcome === 'borrel';
  const go = () => {
    // Tijdens of na de quiz (via de afstandsbediening hierheen): terug naar waar de tv was
    if (state.game && state.game.status !== 'lobby') { state.welcome = false; reportScreen(null); return render(); }
    if (state.welcome === 'borrel') { state.welcome = 'quiz'; return renderWelcome(); }  // tweede welkomstscherm
    state.welcome = false;
    // Muziek laten doorlopen; alleen starten als er (nog) niets speelt
    const p = musicPlayer(state.music?.start);
    if (p && !p.isPlaying()) p.play();
    renderLobby();
  };
  // Geheim: houd 1 seconde vast op de kerstbol → alle tekst weg, de bol schudt en er verschijnt een foto in (Beheer)
  const egg = safeFx(globeEgg, { el: null, consume: () => false, attach: () => {} });
  const tap = h('button', { class: 'welcome-tap', 'aria-label': borrel ? 'Verder naar de Kerstquiz' : 'Verder naar de kamercode', onclick: () => { if (!egg.consume()) go(); } },
    h('div', { class: 'welcome-brand' }, withSparkles(h('span', { class: 'welcome-bs', 'aria-hidden': 'true' }, h('span', { class: 'bs-text' }, 'B&S'))),
      brandTitle(`brand-welcome${borrel ? ' brand-borrel' : ''}`, borrel ? 'Kerstborrel' : undefined), ornament()));
  safeFx(() => egg.attach(tap));
  reportScreen(borrel ? 'borrel' : 'quiz');
  mount(stage('screen-hero welcome',
    heroLayout(),
    safeFx(globePhotos),
    egg.el,
    safeFx(() => snowLayer({ flakes: true, density: 5500 })),  // echte sneeuwvlokken op het welkomstscherm
    safeFx(shootingStars),
    safeFx(sleighLayer),
    safeFx(titleSnow),
    tap));
  // Alleen de naam in beeld: geen menu, geen knoppen. Na de tik verschijnt het menu weer (wachtruimte).
}

/** Vallende sneeuw (canvas achter de naam). Stopt vanzelf zodra het scherm weg is. */
function snowLayer({ cls = 'snow', density = 7000, speed = 1, alpha = 1, flakes: real = false } = {}) {
  if (real) return snowFlakes({ cls, density });
  const c = h('canvas', { class: cls, 'aria-hidden': 'true' });
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return c;
  const ctx = c.getContext('2d');
  let w = 0, ht = 0, flakes = [], last = 0, shown = false;
  const flake = (top) => ({
    x: Math.random() * w, y: top ? -6 : Math.random() * ht,
    r: 0.8 + Math.random() * 2.6, v: (18 + Math.random() * 40) * speed, phase: Math.random() * 6.3, a: (0.45 + Math.random() * 0.5) * alpha,
  });
  const size = () => {
    const d = Math.min(window.devicePixelRatio || 1, 2);
    w = c.clientWidth; ht = c.clientHeight;
    c.width = Math.round(w * d); c.height = Math.round(ht * d);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const n = Math.round((w * ht) / density);
    flakes = Array.from({ length: n }, () => flake(false));
  };
  const frame = (t) => {
    if (!c.isConnected) { if (shown) return; requestAnimationFrame(frame); return; }
    if (!shown) { shown = true; size(); last = t; }
    if (c.clientWidth !== w || c.clientHeight !== ht) size();
    const dt = Math.min(0.05, (t - last) / 1000); last = t;
    ctx.clearRect(0, 0, w, ht);
    ctx.fillStyle = '#fff';
    for (const f of flakes) {
      f.y += f.v * f.r * 0.5 * dt;
      f.x += Math.sin(t / 1600 + f.phase) * 12 * dt;
      if (f.y > ht + 6) Object.assign(f, flake(true));
      ctx.globalAlpha = f.a;
      ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.2832); ctx.fill();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return c;
}

/**
 * Sneeuwvlokjes zoals echte sneeuw: zachte, wazige vlokjes, klontjes en hier en daar een kristal met
 * zes armen dat langzaam draait. Diepte: ver weg klein, vaag en traag; dichtbij groter en sneller.
 * Ze dwarrelen heen en weer en waaien mee met een rustige wind die af en toe aanzwelt.
 * De vormen worden één keer vooraf getekend (plaatjes), zodat het licht blijft voor de tablet.
 */
let snowSprites = null;
let snowGust = 0;  // starttijd (performance.now) van de windvlaag waarmee de titel verstuift; de vallende sneeuw waait mee
function makeSnowSprites() {
  if (snowSprites) return snowSprites;
  const sheet = (n, paint) => { const k = document.createElement('canvas'); k.width = k.height = n; paint(k.getContext('2d'), n); return k; };
  const soft = sheet(64, (x, n) => {
    const g = x.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,.85)');
    g.addColorStop(0.7, 'rgba(240,246,255,.25)'); g.addColorStop(1, 'rgba(240,246,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, n, n);
  });
  const clump = () => sheet(64, (x, n) => {
    for (let k = 0; k < 6; k++) {
      const cx = n / 2 + (Math.random() - 0.5) * n * 0.36, cy = n / 2 + (Math.random() - 0.5) * n * 0.36, r = n * (0.13 + Math.random() * 0.13);
      const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(0.6, 'rgba(250,252,255,.6)'); g.addColorStop(1, 'rgba(250,252,255,0)');
      x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r, 0, 6.2832); x.fill();
    }
  });
  const crystal = () => sheet(64, (x, n) => {
    x.translate(n / 2, n / 2);
    x.strokeStyle = 'rgba(255,255,255,.95)'; x.lineCap = 'round';
    x.shadowColor = 'rgba(210,230,255,.9)'; x.shadowBlur = 3;
    const R = n * 0.42, side = 0.3 + Math.random() * 0.25;
    for (let k = 0; k < 6; k++) {
      x.rotate(Math.PI / 3);
      x.lineWidth = 2.4; x.beginPath(); x.moveTo(0, 0); x.lineTo(0, -R); x.stroke();
      x.lineWidth = 1.6;
      for (const f of [0.45, 0.7]) {
        const L = R * side * (f === 0.45 ? 1 : 0.7);
        x.beginPath(); x.moveTo(0, -R * f); x.lineTo(-L * 0.8, -R * f - L * 0.6);
        x.moveTo(0, -R * f); x.lineTo(L * 0.8, -R * f - L * 0.6); x.stroke();
      }
    }
    const g = x.createRadialGradient(0, 0, 0, 0, 0, R * 0.25);
    g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.beginPath(); x.arc(0, 0, R * 0.25, 0, 6.2832); x.fill();
  });
  snowSprites = { soft, clumps: [clump(), clump(), clump()], crystals: [crystal(), crystal(), crystal()] };
  return snowSprites;
}

function snowFlakes({ cls = 'snow', density = 7000 } = {}) {
  const c = h('canvas', { class: cls, 'aria-hidden': 'true' });
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return c;
  const ctx = c.getContext('2d');
  const sp = makeSnowSprites();
  let w = 0, ht = 0, d = 1, list = [], last = 0, shown = false;
  const flake = (top) => {
    const z = Math.random() ** 1.25;  // meeste vlokjes ver weg, een paar dichtbij
    const kind = z > 0.4 && Math.random() < 0.3 ? 'crystal' : Math.random() < 0.22 ? 'clump' : 'soft';
    const s = kind === 'crystal' ? 11 + z * 20 : kind === 'clump' ? 7 + z * 14 : 3.5 + z * 11;
    const v = 14 + z * 48 + Math.random() * 10;                // valsnelheid (px/s)
    // De wind duwt de sneeuw naar rechts. Vlokjes beginnen daarom ook links buiten beeld (zo ver als ze
    // tijdens het vallen opschuiven), zodat er links net zo veel sneeuw valt als rechts.
    const drift = (0.4 + z) * 18 * (ht / v);
    return {
      z, kind, s,
      img: kind === 'crystal' ? sp.crystals[Math.floor(Math.random() * 3)] : kind === 'clump' ? sp.clumps[Math.floor(Math.random() * 3)] : sp.soft,
      x: Math.random() * (w + drift + 40) - drift - 20, y: top ? -s * 2 : Math.random() * ht,
      v,
      sway: 6 + Math.random() * 18, swayT: 2.5 + Math.random() * 3.5, phase: Math.random() * 6.3,
      rot: Math.random() * 6.3, spin: (Math.random() - 0.5) * (kind === 'crystal' ? 1.2 : 0.4),
      a: 0.35 + z * 0.6,
    };
  };
  const size = () => {
    d = Math.min(window.devicePixelRatio || 1, 2);
    w = c.clientWidth; ht = c.clientHeight;
    c.width = Math.round(w * d); c.height = Math.round(ht * d);
    list = Array.from({ length: Math.round((w * ht) / density) }, () => flake(false));
  };
  const frame = (t) => {
    if (!c.isConnected) { if (shown) return; requestAnimationFrame(frame); return; }
    if (!shown) { shown = true; size(); last = t; }
    if (c.clientWidth !== w || c.clientHeight !== ht) size();
    const dt = Math.min(0.05, (t - last) / 1000); last = t;
    const sec = t / 1000;
    // rustige wind die af en toe aanzwelt
    const wind = 10 + Math.sin(sec / 7) * 14 + Math.max(0, Math.sin(sec / 23)) ** 3 * 30;
    // windvlaag (titel verstuift): trekt van links naar rechts over het scherm, net zo snel als door de letters
    const ge = snowGust ? t - snowGust : -1;
    const gusting = ge >= 0 && ge < 7000;
    const front = gusting ? (ge / 1600) * (w + 200) - 100 : -1e9;
    const k = Math.max(0.6, w / 1280);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    for (const f of list) {
      f.y += f.v * dt;
      let gx = 0, gy = 0;
      if (gusting && f.x < front) {
        // hoe lang geleden de vlaag dit vlokje bereikte: snel aanzwellen, langzaam uitwaaien
        const since = (front - f.x) / (w + 200) * 1600;
        const g = Math.min(1, since / 350) * Math.exp(-since / 2200);
        gx = g * 520 * k * (0.45 + f.z);
        gy = -g * 70 * k * Math.sin(f.phase + since / 300);       // wervelend op en neer
        f.rot += g * 6 * dt * (f.kind === 'soft' ? 0 : 1);         // kristallen tollen mee
      }
      f.y += gy * dt;
      f.x += (wind * (0.4 + f.z) + gx + Math.cos(sec * 6.2832 / f.swayT + f.phase) * f.sway) * dt;
      f.rot += f.spin * dt;
      if (f.y > ht + f.s * 2) Object.assign(f, flake(true));
      else if (f.x > w + 60) {
        // rechts uit beeld gewaaid: komt links weer binnen (zoals sneeuw die van buiten beeld aanwaait)
        Object.assign(f, flake(false));
        f.x = -f.s * 2 - Math.random() * 40;
      }
      const px = f.x * d, py = f.y * d, ps = f.s * d;
      ctx.globalAlpha = f.a;
      if (f.kind === 'soft') { ctx.setTransform(1, 0, 0, 1, px, py); }
      else { const co = Math.cos(f.rot), si = Math.sin(f.rot); ctx.setTransform(co, si, -si, co, px, py); }
      ctx.drawImage(f.img, -ps / 2, -ps / 2, ps, ps);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return c;
}

/**
 * Om de 1,5 minuut verstuift de titel (B&S en Kerstquiz) tot sneeuw: een windvlaag waait van links
 * naar rechts, de letters vallen uiteen in vlokjes die wegwaaien. Na een korte pauze waait de sneeuw
 * terug, vormt de letters en verschijnen ze weer. Terwijl de titel weg is, verschijnt er een foto in de sneeuwbol. Bij het wegwaaien klinkt een windvlaag, bij het terugkomen klinkt een zacht hoog tingeling, als sterrenstof. Stopt vanzelf zodra het scherm weg is.
 */
function titleSnow() {
  const c = h('canvas', { class: 'title-snow', 'aria-hidden': 'true' });
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return c;
  let shown = false;
  const later = () => setTimeout(go, 90000);
  const go = () => {
    if (!c.isConnected) { if (shown) return; setTimeout(go, 500); return; }
    if (!shown) { shown = true; later(); return; }
    if (document.hidden || c.parentElement?.classList.contains('egg-on')) { setTimeout(go, 5000); return; }
    const stage = c.parentElement;
    const targets = [stage.querySelector('.welcome-bs .bs-text'), stage.querySelector('.brand-welcome .brand-script')].filter(Boolean);
    if (!targets.length) { later(); return; }
    stage.classList.add('title-snowing');  // fonkelingen even uit zolang de letters weg zijn
    // foto in de sneeuwbol, op zijn helderst als de titel helemaal weg is
    setTimeout(() => stage.querySelector('.globe-photos')?.dispatchEvent(new Event('show-photo')), 3400);
    runTitleSnow(c, stage, targets).then(() => { stage.classList.remove('title-snowing'); twinkleOrnament(stage); later(); });
  };
  go();
  return c;
}

/** Het gouden sterretje tussen de twee lijnen onder de titel twinkelt één keer, als de letters na een windvlaag weer terug zijn. */
function twinkleOrnament(stage) {
  const star = stage.querySelector('.welcome-brand .orn-star') || stage.querySelector('.orn-star');
  if (!star) return;
  star.classList.remove('twinkle'); void star.offsetWidth;
  star.classList.add('twinkle');
  star.addEventListener('animationend', () => star.classList.remove('twinkle'), { once: true });
}

/** Windvlaag, in de browser gemaakt: ruis die aanzwelt en wegsterft, met een gierende fluittoon en laag gerommel; waait in stereo mee met de sneeuw. */
function windGust(ac, dest, t0, dur, { gain = 0.5, panFrom = -0.8, panTo = 0.8, pitch = 1, tail = 0 } = {}) {
  const end = t0 + dur + tail;  // tail: langer naklinken
  const len = Math.ceil((dur + tail + 0.2) * ac.sampleRate);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  // roze-achtige ruis
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; b0 = 0.997 * b0 + w * 0.029; b1 = 0.985 * b1 + w * 0.032; b2 = 0.95 * b2 + w * 0.048; d[i] = (b0 + b1 + b2 + w * 0.02) * 1.6; }
  const src = ac.createBufferSource(); src.buffer = buf;
  const pan = ac.createStereoPanner ? ac.createStereoPanner() : null;
  const out = ac.createGain(); out.gain.value = 0;
  // ruisende hoofdvlaag
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.9;
  // gierende fluittoon
  const wh = ac.createBiquadFilter(); wh.type = 'bandpass'; wh.Q.value = 14;
  const whg = ac.createGain(); whg.gain.value = 0.55;
  // laag gerommel
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 220;
  const lpg = ac.createGain(); lpg.gain.value = 0.7;
  src.connect(bp); bp.connect(out);
  src.connect(wh); wh.connect(whg); whg.connect(out);
  src.connect(lp); lp.connect(lpg); lpg.connect(out);
  if (pan) { out.connect(pan); pan.connect(dest); } else out.connect(dest);
  const T = (f) => t0 + f * dur;
  // aanzwellen, piek, wat nagolven, uitsterven
  const g = out.gain;
  g.setValueAtTime(0.0001, t0);
  g.exponentialRampToValueAtTime(gain * 0.5, T(0.18));
  g.linearRampToValueAtTime(gain, T(0.38));
  g.linearRampToValueAtTime(gain * 0.7, T(0.52));
  g.linearRampToValueAtTime(gain * 0.85, T(0.62));
  g.exponentialRampToValueAtTime(0.0001, end);
  const f = bp.frequency;
  f.setValueAtTime(320 * pitch, t0); f.exponentialRampToValueAtTime(950 * pitch, T(0.38)); f.exponentialRampToValueAtTime(620 * pitch, T(0.6)); f.exponentialRampToValueAtTime(300 * pitch, end);
  const w = wh.frequency;
  w.setValueAtTime(520 * pitch, t0); w.exponentialRampToValueAtTime(1150 * pitch, T(0.4)); w.exponentialRampToValueAtTime(880 * pitch, T(0.55)); w.exponentialRampToValueAtTime(1020 * pitch, T(0.66)); w.exponentialRampToValueAtTime(480 * pitch, end);
  if (pan) { pan.pan.setValueAtTime(panFrom, t0); pan.pan.linearRampToValueAtTime(panTo, end); }
  src.start(t0); src.stop(end + 0.2);
}

/** Sterrenstof: een opdwarrelend loopje van piepkleine hoge tingeltjes met een glinsterende staart, in galm. */
function stardust(ac, dest, t0, { gain = 1 } = {}) {
  const master = ac.createGain(); master.gain.value = gain; master.connect(dest);
  // galm: kort, luchtig
  const len = Math.floor(ac.sampleRate * 2.6), ir = ac.createBuffer(2, len, ac.sampleRate);
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2); }
  const verb = ac.createConvolver(); verb.buffer = ir;
  const wet = ac.createGain(); wet.gain.value = 0.55; verb.connect(wet); wet.connect(master);
  const dry = ac.createGain(); dry.gain.value = 0.6; dry.connect(master);
  const ting = (t, f, g, pan) => {
    const p = ac.createStereoPanner ? ac.createStereoPanner() : null;
    const out = ac.createGain(); out.gain.value = g;
    if (p) { p.pan.value = pan; out.connect(p); p.connect(dry); p.connect(verb); } else { out.connect(dry); out.connect(verb); }
    for (const [r, a, dec] of [[1, 1, 0.7], [1.003, 0.6, 0.9], [2.76, 0.18, 0.25]]) {  // twee bijna gelijke tonen geven glinstering
      const fr = f * r; if (fr > 14000) continue;
      const o = ac.createOscillator(); o.type = 'sine'; o.frequency.value = fr;
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(a, t + 0.002); e.gain.exponentialRampToValueAtTime(0.0001, t + dec);
      o.connect(e); e.connect(out); o.start(t); o.stop(t + dec + 0.05);
    }
  };
  const scale = [4699, 5274, 5920, 7040, 7902, 9398, 10548];  // hoog beginnen, nog hoger eindigen
  // opdwarrelend loopje
  const n = 22;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    const k = Math.min(scale.length - 1, Math.round(u * (scale.length - 1) + (Math.random() - 0.5) * 2));
    ting(t0 + 2.2 * Math.pow(u, 0.9) + Math.random() * 0.04, scale[Math.max(0, k)], 0.03 * (0.6 + 0.4 * Math.sin(Math.PI * (0.2 + 0.8 * u))), -0.6 + 1.2 * u);
  }
  // glinsterende staart
  for (let i = 0; i < 14; i++) {
    const u = i / 13;
    ting(t0 + 2.2 + u * 2.6 + Math.random() * 0.15, scale[Math.floor(Math.random() * scale.length)], 0.018 * (1 - u * 0.8), -0.3 + Math.random() * 1.0);
  }
}

/** Sneeuwvlokje als kleine zachte stip (één keer getekend, daarna snel te kopiëren). */
let snowDot = null;
function snowSprite() {
  if (snowDot) return snowDot;
  snowDot = document.createElement('canvas');
  snowDot.width = snowDot.height = 16;
  const g = snowDot.getContext('2d');
  const r = g.createRadialGradient(8, 8, 0, 8, 8, 8);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.45, 'rgba(255,255,255,.85)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 16, 16);
  return snowDot;
}

function runTitleSnow(c, stage, targets) {
  return new Promise((resolve) => {
    let finished = false;
    const done = () => { if (!finished) { finished = true; resolve(); } };
    // Noodstop: bij een fout de letters altijd weer tonen, het canvas leegmaken en het effect overslaan
    const bail = (e) => {
      console.warn('Titel-sneeuw overgeslagen:', e);
      for (const el of targets) { el.style.webkitMaskImage = ''; el.style.maskImage = ''; }
      try { c.width = c.height = 0; } catch { /* */ }
      done();
    };
    try {
    const sr = stage.getBoundingClientRect();
    const W = Math.round(sr.width), H = Math.round(sr.height);
    // 1. Vorm van de letters bepalen: tekst onzichtbaar natekenen in hetzelfde lettertype op dezelfde plek
    const off = document.createElement('canvas'); off.width = W; off.height = H;
    const o = off.getContext('2d');
    o.fillStyle = o.strokeStyle = '#000';
    const boxes = [];
    for (const el of targets) {
      const cs = getComputedStyle(el);
      const range = document.createRange(); range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      boxes.push({ el, r });
      o.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      if ('letterSpacing' in o && cs.letterSpacing !== 'normal') o.letterSpacing = cs.letterSpacing;
      o.textBaseline = 'alphabetic'; o.textAlign = 'left';
      const m = o.measureText(el.textContent);
      const x = r.left - sr.left, y = r.top - sr.top + (m.fontBoundingBoxAscent || parseFloat(cs.fontSize) * 0.8);
      o.fillText(el.textContent, x, y);
      const sw = parseFloat(cs.webkitTextStrokeWidth) || 0;
      if (sw) { o.lineWidth = sw; o.strokeText(el.textContent, x, y); }
    }
    const img = o.getImageData(0, 0, W, H).data;
    let pts = [];
    const step = 3;
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (img[(y * W + x) * 4 + 3] > 120) pts.push([x, y]);
    const MAX = 3600;
    if (pts.length > MAX) pts = pts.sort(() => Math.random() - 0.5).slice(0, MAX);
    if (!pts.length) { done(); return; }
    const minX = Math.min(...boxes.map((b) => b.r.left - sr.left)) - 40;
    const maxX = Math.max(...boxes.map((b) => b.r.right - sr.left)) + 40;
    const span = maxX - minX;
    const k = Math.max(0.6, W / 1280);  // windkracht schaalt mee met het scherm
    const P = pts.map(([x, y]) => {
      const f = (x - minX) / span;
      return {
        hx: x, hy: y, sz: (1.6 + Math.random() * 2.2) * Math.max(0.8, k * 0.9),
        // verstuiven
        tr: f * 1500 + Math.random() * 220, vx: (50 + Math.random() * 150) * k, vy: (-35 + Math.random() * 55) * k,
        life: 1300 + Math.random() * 1200, ph: Math.random() * 6.28,
        // terugkomen
        ta: 900 + f * 1300 + Math.random() * 180, dur: 800 + Math.random() * 500,
        sx: x - (110 + Math.random() * 220) * k, sy: y + (-90 + Math.random() * 180) * k,
      };
    });
    const d = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.round(W * d); c.height = Math.round(H * d);
    const ctx = c.getContext('2d'); ctx.setTransform(d, 0, 0, d, 0, 0);
    const dot = snowSprite();
    // Letters zichtbaar/onzichtbaar maken met een zachte rand die meeloopt met de wind
    const mask = (p, hideLeft) => {
      for (const { el } of boxes) {
        const left = el.getBoundingClientRect().left - sr.left;
        const a = p - left - 70, b = p - left;
        const g = hideLeft ? `linear-gradient(90deg, transparent ${a}px, #000 ${b}px)` : `linear-gradient(90deg, #000 ${a}px, transparent ${b}px)`;
        el.style.webkitMaskImage = g; el.style.maskImage = g;
      }
    };
    const unmask = () => { for (const { el } of boxes) { el.style.webkitMaskImage = ''; el.style.maskImage = ''; } };
    const OUT = 4200, GAP = 6000, IN = 3400;  // GAP: titel even helemaal weg, zodat de sneeuwbol en de sneeuw goed te zien zijn
    // Geluid: windvlaag bij het wegwaaien (lang naklinkend), sterrenstof-tingeling bij het terugkomen
    const ac = fxAudio();
    const tStart = performance.now();
    const blow = () => {
      if (!ac || ac.state !== 'running') return;
      const late = (performance.now() - tStart) / 1000;
      try {
        if (late < 1) windGust(ac, ac.destination, ac.currentTime + 0.05, 4.4 - late, { gain: 0.3, panFrom: -0.8, panTo: 0.8, tail: 2 });
        // bij het weer verschijnen van de letters: zacht hoog tingeling, als sterrenstof
        stardust(ac, ac.destination, ac.currentTime + Math.max(0.05, (OUT + GAP + 900) / 1000 - late), { gain: 3 });
      } catch { /* geen geluid */ }
    };
    if (ac?.state === 'running') blow(); else ac?.resume?.().then(blow).catch(() => {});
    const ease = (u) => 1 - Math.pow(1 - u, 3);
    let t0 = 0;
    const frame = (now) => { try { stepFrame(now); } catch (e) { bail(e); } };
    const stepFrame = (now) => {
      if (!c.isConnected) { unmask(); done(); return; }
      if (!t0) { t0 = now; snowGust = now; }  // de vallende sneeuw waait mee
      const t = now - t0;
      ctx.clearRect(0, 0, W, H);
      if (t < OUT) {
        mask(minX + (t / 1500) * span, true);
        for (const q of P) {
          const a = t - q.tr; if (a < 0) continue;
          const al = 1 - a / q.life; if (al <= 0) continue;
          const s = a / 1000;
          const x = q.hx + q.vx * s * (1 + s * 0.9) + Math.sin(q.ph + s * 3) * 6 * k;
          const y = q.hy + q.vy * s + Math.cos(q.ph + s * 2.4) * 5 * k;
          ctx.globalAlpha = al * 0.95;
          ctx.drawImage(dot, x - q.sz, y - q.sz, q.sz * 2, q.sz * 2);
        }
      } else if (t < OUT + GAP) {
        mask(maxX + 100, true);
      } else if (t < OUT + GAP + IN) {
        const u = t - OUT - GAP;
        mask(minX + ((u - 900) / 1300) * span, false);
        for (const q of P) {
          const st = q.ta - q.dur; if (u < st) continue;
          if (u < q.ta) {
            const v = ease((u - st) / q.dur);
            const w = (1 - v) * 10 * k;
            ctx.globalAlpha = 0.9 * Math.min(1, v * 1.6);
            ctx.drawImage(dot, q.sx + (q.hx - q.sx) * v + Math.sin(q.ph + u / 260) * w - q.sz, q.sy + (q.hy - q.sy) * v + Math.cos(q.ph + u / 300) * w - q.sz, q.sz * 2, q.sz * 2);
          } else {
            const al = 1 - (u - q.ta) / 600; if (al <= 0) continue;
            ctx.globalAlpha = 0.9 * al;
            ctx.drawImage(dot, q.hx - q.sz, q.hy - q.sz, q.sz * 2, q.sz * 2);
          }
        }
      } else {
        unmask(); ctx.clearRect(0, 0, W, H); c.width = c.height = 0; done(); return;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    } catch (e) { bail(e); }
  });
}

/**
 * Af en toe (± elke 35–75 s) schiet er links in beeld een vallende ster in een lange baan schuin door de nachtlucht, met een glinsterend
 * staartje en een heel zacht "ting". Wacht even als de kerstman vliegt of de titel verstuift.
 */
function shootingStars() {
  const c = h('canvas', { class: 'shooting-stars', 'aria-hidden': 'true' });
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return c;
  let shown = false;
  const go = () => {
    if (!c.isConnected) { if (shown) return; setTimeout(go, 500); return; }
    if (!shown) { shown = true; setTimeout(go, 18000 + Math.random() * 6000); return; }
    const stage = c.parentElement;
    if (document.hidden || stage.querySelector('.sleigh-fly') || stage.classList.contains('title-snowing')) { setTimeout(go, 4000); return; }
    shootStar(c);
    setTimeout(go, 35000 + Math.random() * 40000);
  };
  go();
  return c;
}

function shootStar(c) {
  const W = c.clientWidth, H = c.clientHeight;
  if (!W || !H) return;
  const d = Math.min(window.devicePixelRatio || 1, 2);
  c.width = Math.round(W * d); c.height = Math.round(H * d);
  const ctx = c.getContext('2d'); ctx.setTransform(d, 0, 0, d, 0, 0);
  const left = Math.random() < 0.5;                       // naar links of naar rechts omlaag
  const ang = (18 + Math.random() * 16) * Math.PI / 180;  // 18–34° omlaag
  const dist = W * (0.3 + Math.random() * 0.1);           // lange baan
  // links in beeld, in de donkere lucht naast de sneeuwbol
  const x0 = W * (left ? 0.3 + Math.random() * 0.1 : 0.02 + Math.random() * 0.08);
  const y0 = H * (0.03 + Math.random() * 0.14);
  const dx = Math.cos(ang) * (left ? -1 : 1), dy = Math.sin(ang);
  const tail = W * 0.11, DUR = 1400 + Math.random() * 400;
  const sparks = [];
  // zacht ting, als een sterretje dat valt
  try {
    const ac = fxAudio();
    if (ac?.state === 'running') {
      const t = ac.currentTime + 0.05;
      [[6272, 0], [4699, 0.09], [3951, 0.2]].forEach(([f, dt], i) => {
        const o = ac.createOscillator(); o.type = 'sine'; o.frequency.value = f;
        const g = ac.createGain(); const p = ac.createStereoPanner ? ac.createStereoPanner() : null;
        g.gain.setValueAtTime(0.0001, t + dt); g.gain.exponentialRampToValueAtTime(0.03 - i * 0.006, t + dt + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.9);
        o.connect(g);
        if (p) { p.pan.value = (x0 / W) * 1.4 - 0.7; g.connect(p); p.connect(ac.destination); } else g.connect(ac.destination);
        o.start(t + dt); o.stop(t + dt + 1);
      });
    }
  } catch { /* geen geluid */ }
  let t0 = 0, last = 0;
  const frame = (now) => {
    if (!c.isConnected) return;
    if (!t0) { t0 = now; last = now; }
    const t = now - t0, dt = Math.min(50, now - last); last = now;
    ctx.clearRect(0, 0, W, H);
    const u = Math.min(1, t / DUR);
    const e = 1 - Math.pow(1 - u, 2);                 // snel, dan iets afremmend
    const hx = x0 + dx * dist * e, hy = y0 + dy * dist * e;
    const fade = u < 0.12 ? u / 0.12 : u > 0.7 ? Math.max(0, 1 - (u - 0.7) / 0.3) : 1;
    if (u < 1) {
      // staart
      const len = tail * (0.4 + 0.6 * Math.min(1, u * 3)) * (0.5 + 0.5 * fade);
      const g = ctx.createLinearGradient(hx, hy, hx - dx * len, hy - dy * len);
      g.addColorStop(0, `rgba(255,255,255,${0.9 * fade})`); g.addColorStop(0.3, `rgba(220,235,255,${0.45 * fade})`); g.addColorStop(1, 'rgba(200,220,255,0)');
      ctx.strokeStyle = g; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx - dx * len, hy - dy * len); ctx.stroke();
      // kop met gloed
      const r = ctx.createRadialGradient(hx, hy, 0, hx, hy, 7);
      r.addColorStop(0, `rgba(255,255,255,${fade})`); r.addColorStop(0.35, `rgba(235,242,255,${0.5 * fade})`); r.addColorStop(1, 'rgba(220,230,255,0)');
      ctx.fillStyle = r; ctx.beginPath(); ctx.arc(hx, hy, 7, 0, 6.2832); ctx.fill();
      // glinsters die achterblijven
      if (Math.random() < dt / 22) sparks.push({ x: hx - dx * Math.random() * 10, y: hy - dy * Math.random() * 10, vy: 6 + Math.random() * 14, a: 0.9 * fade, l: 500 + Math.random() * 500, b: 0 });
    }
    for (const s of sparks) {
      s.b += dt; s.y += s.vy * dt / 1000;
      const al = s.a * (1 - s.b / s.l); if (al <= 0) continue;
      ctx.globalAlpha = al; ctx.fillStyle = '#fff';
      ctx.fillRect(s.x - 0.8, s.y - 0.8, 1.6, 1.6);
      ctx.globalAlpha = 1;
    }
    if (u >= 1 && sparks.every((s) => s.b >= s.l)) { ctx.clearRect(0, 0, W, H); c.width = c.height = 0; return; }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/**
 * Af en toe vliegt de kerstman met zijn slee en rendieren door de lucht (achter de naam).
 * Eerste na ± 8 s, daarna om de 1 à 1⅔ minuut; soms ver weg, soms dichterbij. Stopt vanzelf zodra het scherm weg is.
 */
function sleighLayer() {
  const box = h('div', { class: 'sleigh-layer', 'aria-hidden': 'true' });
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return box;
  let shown = false;
  const fly = () => {
    if (!box.isConnected) { if (shown) return; setTimeout(fly, 500); return; }
    if (!shown) { shown = true; setTimeout(fly, 8000); return; }
    // Nooit twee tegelijk: in een achtergrondtabblad staan animaties stil terwijl de timer doorloopt.
    if (document.hidden || box.querySelector('.sleigh-fly')) { setTimeout(fly, 3000); return; }
    const g = document.createElement('div');
    // soort vlucht: gewoon, ver weg, uit de verte naderbij, of de verte in
    const r = Math.random();
    const depth = r < 0.3 ? '' : r < 0.5 ? ' far' : r < 0.75 ? ' come' : ' go';
    g.className = `sleigh-fly${Math.random() < 0.5 ? ' from-right' : ''}${depth}`;
    g.style.top = `${2.5 + Math.random() * 2.5}%`;  // bovenin, boven de naam langs (ruimte voor het op en neer zweven)
    g.innerHTML = waveSleighSvg();
    if (depth === ' come' || depth === ' go') {
      // in een bocht: schuin gekanteld, soms van onder en soms van boven gezien
      g.style.setProperty('--ax', ((Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.random() * 0.4)).toFixed(2));
      g.style.setProperty('--ay', Math.random() < 0.5 ? '-1' : '1');
    }
    g.addEventListener('animationend', (e) => { if (e.target === g) g.remove(); });
    box.append(g);
    setTimeout(fly, 60000 + Math.random() * 40000);  // om de 1 à 1⅔ minuut
  };
  fly();
  return box;
}

/**
 * De slee met een golvende beweging: elk onderdeel (rendierpaar, teugels, slee) krijgt een eigen
 * vertraging (--d), oplopend van het voorste rendier naar de slee, zodat er een golf doorheen loopt.
 */
function waveSleighSvg() {
  if (waveSleighSvg.html) return waveSleighSvg.html;
  const t = document.createElement('div');
  t.innerHTML = SLEIGH_SVG;
  const svg = t.querySelector('svg');
  for (const el of [...svg.children]) {
    if (el.tagName.toLowerCase() === 'defs') continue;
    const tr = /translate\(\s*(-?[\d.]+)/.exec(el.getAttribute('transform') || '');
    const mv = /M\s*(-?[\d.]+)/.exec(el.getAttribute('d') || '');
    const x = tr ? Number(tr[1]) : mv ? Number(mv[1]) : -4;   // zonder positie: het sterrenstof achter de slee
    const w = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    w.setAttribute('class', 'sw');
    w.setAttribute('style', `--d:${Math.max(0, (414 - x) / 78).toFixed(2)}`);
    el.replaceWith(w);
    w.append(el);
  }
  waveSleighSvg.html = t.innerHTML;
  return waveSleighSvg.html;
}

/** Kerstman in een glanzende rode slee met gouden ijzers en cadeauzak, met vier paar rendieren (met schaduw en kleurverloop, zonder omlijning) met rood tuig en gouden belletjes. De rendieren galopperen met buigende knieën (strekken, afzetten, opvouwen) en een meekantelend lijf, elk paar in een eigen ritme. */
const SLEIGH_SVG = `<svg viewBox="-16 0 500 112" xmlns="http://www.w3.org/2000/svg" stroke-linecap="round" stroke-linejoin="round">
 <defs>
<linearGradient id="dg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a381c"/><stop offset=".5" stop-color="#875a33"/><stop offset="1" stop-color="#c9a275"/></linearGradient>
<linearGradient id="dn" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7b5130"/><stop offset="1" stop-color="#9b6d43"/></linearGradient>
<linearGradient id="sr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ec3346"/><stop offset=".45" stop-color="#b90f25"/><stop offset="1" stop-color="#5e0613"/></linearGradient>
<linearGradient id="gd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff0b8"/><stop offset=".5" stop-color="#e2ae45"/><stop offset="1" stop-color="#9a6a1c"/></linearGradient>
<linearGradient id="coat" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e8283c"/><stop offset="1" stop-color="#8c0a1c"/></linearGradient>
<radialGradient id="fur" cx=".4" cy=".35" r=".7"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#d9dde4"/></radialGradient>
<radialGradient id="sack" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#b88a55"/><stop offset="1" stop-color="#6a4522"/></radialGradient>
</defs>
 <g transform="translate(188 66) scale(0.9)" style="filter:brightness(.62) saturate(.85)"><g><animateTransform attributeName="transform" type="translate" values="0 -2.5;0 0;0 2;0 -2.5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/><g><g><path d="M-20 0L-31 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-20 0L-31 5;M-20 0L-13 8;M-20 0L-22 12;M-20 0L-31 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.16s" repeatCount="indefinite"/></path><path d="M-31 5L-44 6" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-31 5L-44 6;M-13 8L-19 17;M-22 12L-26 24;M-31 5L-44 6" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.16s" repeatCount="indefinite"/></path><path d="M-44 6L-47 5" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-44 6L-47 5;M-19 17L-17 20;M-26 24L-27 27;M-44 6L-47 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.16s" repeatCount="indefinite"/></path></g><g><path d="M14 0L25 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M14 0L25 5;M14 0L13 11;M14 0L22 9;M14 0L25 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.16s" repeatCount="indefinite"/></path><path d="M25 5L37 7" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M25 5L37 7;M13 11L10 23;M22 9L12 12;M25 5L37 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.16s" repeatCount="indefinite"/></path><path d="M37 7L40 8" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M37 7L40 8;M10 23L9 26;M12 12L9 12;M37 7L40 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.16s" repeatCount="indefinite"/></path></g><path d="M-31-4C-31-12-20-14-8-13C4-12 12-15 18-13C25-11 27-4 25 2C23 8 15 10 4 10C-8 11-20 10-26 6C-30 4-32 0-31-4Z" fill="url(#dg)"/><path d="M-24 5C-14 9 2 9 14 7C20 6 23 3 24-1C20 4 10 6-2 6C-12 6-20 5-24 5Z" fill="#e6cfa8" opacity=".75"/><path d="M-31-6C-36-9-38-4-34-1Z" fill="#f3ead8"/><path d="M13-12C18-20 22-28 27-33L35-30C31-23 28-13 25-3C21-6 16-9 13-12Z" fill="url(#dn)"/><path d="M25-4C27-13 30-21 34-28L35-27C32-19 30-11 27-2Z" fill="#ead8b8" opacity=".8"/><g class="rd-head"><path d="M25-33C28-39 35-40 39-36L47-30C49-28 48-25 45-25L38-25C34-25 29-27 27-29Z" fill="#7d5230"/><path d="M40-28C43-27 46-27 47-29C48-27 47-25 45-25L39-25Z" fill="#3a2414"/><path d="M29-36L22-40L24-37L28-34Z" fill="#6a4426"/><circle cx="35" cy="-33.5" r="1.2" fill="#120a05"/><path d="M29-38C27-46 23-52 17-56M25-48L29-55M21-53L20-60M32-38C34-45 34-51 31-57M33-47L38-51M32-52L35-58" stroke="#d6c09a" stroke-width="1.7" fill="none"/><animateTransform attributeName="transform" type="rotate" values="-6 27 -29;7 27 -29;2 27 -29;-6 27 -29" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/></g><path d="M18-13C15-5 17 3 22 8" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M4-12C3-4 3 4 4 10" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M-26-11C-14-14 4-13 18-13" stroke="#a50e22" stroke-width="1.6" fill="none"/><circle cx="4" cy="1" r="1.9" fill="url(#gd)"/><circle cx="17.5" cy="-4" r="1.7" fill="url(#gd)"/><circle cx="19.5" cy="3" r="1.7" fill="url(#gd)"/><g><path d="M-24 2L-35 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-24 2L-35 7;M-24 2L-17 10;M-24 2L-26 14;M-24 2L-35 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/></path><path d="M-35 7L-48 8" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-35 7L-48 8;M-17 10L-23 19;M-26 14L-30 26;M-35 7L-48 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/></path><path d="M-48 8L-51 7" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-48 8L-51 7;M-23 19L-21 22;M-30 26L-31 29;M-48 8L-51 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/></path></g><g><path d="M10 2L21 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M10 2L21 7;M10 2L9 13;M10 2L18 11;M10 2L21 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/></path><path d="M21 7L33 9" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M21 7L33 9;M9 13L6 25;M18 11L8 14;M21 7L33 9" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/></path><path d="M33 9L36 10" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M33 9L36 10;M6 25L5 28;M8 14L5 14;M33 9L36 10" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/></path></g><animateTransform attributeName="transform" type="rotate" values="-4 0 0;3 0 0;1 0 0;-4 0 0" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.09s" repeatCount="indefinite"/></g></g></g><g transform="translate(266 66) scale(0.9)" style="filter:brightness(.62) saturate(.85)"><g><animateTransform attributeName="transform" type="translate" values="0 -2.5;0 0;0 2;0 -2.5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/><g><g><path d="M-20 0L-31 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-20 0L-31 5;M-20 0L-13 8;M-20 0L-22 12;M-20 0L-31 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.22s" repeatCount="indefinite"/></path><path d="M-31 5L-44 6" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-31 5L-44 6;M-13 8L-19 17;M-22 12L-26 24;M-31 5L-44 6" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.22s" repeatCount="indefinite"/></path><path d="M-44 6L-47 5" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-44 6L-47 5;M-19 17L-17 20;M-26 24L-27 27;M-44 6L-47 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.22s" repeatCount="indefinite"/></path></g><g><path d="M14 0L25 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M14 0L25 5;M14 0L13 11;M14 0L22 9;M14 0L25 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.22s" repeatCount="indefinite"/></path><path d="M25 5L37 7" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M25 5L37 7;M13 11L10 23;M22 9L12 12;M25 5L37 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.22s" repeatCount="indefinite"/></path><path d="M37 7L40 8" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M37 7L40 8;M10 23L9 26;M12 12L9 12;M37 7L40 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.22s" repeatCount="indefinite"/></path></g><path d="M-31-4C-31-12-20-14-8-13C4-12 12-15 18-13C25-11 27-4 25 2C23 8 15 10 4 10C-8 11-20 10-26 6C-30 4-32 0-31-4Z" fill="url(#dg)"/><path d="M-24 5C-14 9 2 9 14 7C20 6 23 3 24-1C20 4 10 6-2 6C-12 6-20 5-24 5Z" fill="#e6cfa8" opacity=".75"/><path d="M-31-6C-36-9-38-4-34-1Z" fill="#f3ead8"/><path d="M13-12C18-20 22-28 27-33L35-30C31-23 28-13 25-3C21-6 16-9 13-12Z" fill="url(#dn)"/><path d="M25-4C27-13 30-21 34-28L35-27C32-19 30-11 27-2Z" fill="#ead8b8" opacity=".8"/><g class="rd-head"><path d="M25-33C28-39 35-40 39-36L47-30C49-28 48-25 45-25L38-25C34-25 29-27 27-29Z" fill="#7d5230"/><path d="M40-28C43-27 46-27 47-29C48-27 47-25 45-25L39-25Z" fill="#3a2414"/><path d="M29-36L22-40L24-37L28-34Z" fill="#6a4426"/><circle cx="35" cy="-33.5" r="1.2" fill="#120a05"/><path d="M29-38C27-46 23-52 17-56M25-48L29-55M21-53L20-60M32-38C34-45 34-51 31-57M33-47L38-51M32-52L35-58" stroke="#d6c09a" stroke-width="1.7" fill="none"/><animateTransform attributeName="transform" type="rotate" values="-6 27 -29;7 27 -29;2 27 -29;-6 27 -29" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/></g><path d="M18-13C15-5 17 3 22 8" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M4-12C3-4 3 4 4 10" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M-26-11C-14-14 4-13 18-13" stroke="#a50e22" stroke-width="1.6" fill="none"/><circle cx="4" cy="1" r="1.9" fill="url(#gd)"/><circle cx="17.5" cy="-4" r="1.7" fill="url(#gd)"/><circle cx="19.5" cy="3" r="1.7" fill="url(#gd)"/><g><path d="M-24 2L-35 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-24 2L-35 7;M-24 2L-17 10;M-24 2L-26 14;M-24 2L-35 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/></path><path d="M-35 7L-48 8" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-35 7L-48 8;M-17 10L-23 19;M-26 14L-30 26;M-35 7L-48 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/></path><path d="M-48 8L-51 7" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-48 8L-51 7;M-23 19L-21 22;M-30 26L-31 29;M-48 8L-51 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/></path></g><g><path d="M10 2L21 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M10 2L21 7;M10 2L9 13;M10 2L18 11;M10 2L21 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/></path><path d="M21 7L33 9" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M21 7L33 9;M9 13L6 25;M18 11L8 14;M21 7L33 9" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/></path><path d="M33 9L36 10" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M33 9L36 10;M6 25L5 28;M8 14L5 14;M33 9L36 10" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/></path></g><animateTransform attributeName="transform" type="rotate" values="-4 0 0;3 0 0;1 0 0;-4 0 0" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.15s" repeatCount="indefinite"/></g></g></g><g transform="translate(344 66) scale(0.9)" style="filter:brightness(.62) saturate(.85)"><g><animateTransform attributeName="transform" type="translate" values="0 -2.5;0 0;0 2;0 -2.5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/><g><g><path d="M-20 0L-31 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-20 0L-31 5;M-20 0L-13 8;M-20 0L-22 12;M-20 0L-31 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.28s" repeatCount="indefinite"/></path><path d="M-31 5L-44 6" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-31 5L-44 6;M-13 8L-19 17;M-22 12L-26 24;M-31 5L-44 6" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.28s" repeatCount="indefinite"/></path><path d="M-44 6L-47 5" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-44 6L-47 5;M-19 17L-17 20;M-26 24L-27 27;M-44 6L-47 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.28s" repeatCount="indefinite"/></path></g><g><path d="M14 0L25 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M14 0L25 5;M14 0L13 11;M14 0L22 9;M14 0L25 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.28s" repeatCount="indefinite"/></path><path d="M25 5L37 7" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M25 5L37 7;M13 11L10 23;M22 9L12 12;M25 5L37 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.28s" repeatCount="indefinite"/></path><path d="M37 7L40 8" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M37 7L40 8;M10 23L9 26;M12 12L9 12;M37 7L40 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.28s" repeatCount="indefinite"/></path></g><path d="M-31-4C-31-12-20-14-8-13C4-12 12-15 18-13C25-11 27-4 25 2C23 8 15 10 4 10C-8 11-20 10-26 6C-30 4-32 0-31-4Z" fill="url(#dg)"/><path d="M-24 5C-14 9 2 9 14 7C20 6 23 3 24-1C20 4 10 6-2 6C-12 6-20 5-24 5Z" fill="#e6cfa8" opacity=".75"/><path d="M-31-6C-36-9-38-4-34-1Z" fill="#f3ead8"/><path d="M13-12C18-20 22-28 27-33L35-30C31-23 28-13 25-3C21-6 16-9 13-12Z" fill="url(#dn)"/><path d="M25-4C27-13 30-21 34-28L35-27C32-19 30-11 27-2Z" fill="#ead8b8" opacity=".8"/><g class="rd-head"><path d="M25-33C28-39 35-40 39-36L47-30C49-28 48-25 45-25L38-25C34-25 29-27 27-29Z" fill="#7d5230"/><path d="M40-28C43-27 46-27 47-29C48-27 47-25 45-25L39-25Z" fill="#3a2414"/><path d="M29-36L22-40L24-37L28-34Z" fill="#6a4426"/><circle cx="35" cy="-33.5" r="1.2" fill="#120a05"/><path d="M29-38C27-46 23-52 17-56M25-48L29-55M21-53L20-60M32-38C34-45 34-51 31-57M33-47L38-51M32-52L35-58" stroke="#d6c09a" stroke-width="1.7" fill="none"/><animateTransform attributeName="transform" type="rotate" values="-6 27 -29;7 27 -29;2 27 -29;-6 27 -29" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/></g><path d="M18-13C15-5 17 3 22 8" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M4-12C3-4 3 4 4 10" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M-26-11C-14-14 4-13 18-13" stroke="#a50e22" stroke-width="1.6" fill="none"/><circle cx="4" cy="1" r="1.9" fill="url(#gd)"/><circle cx="17.5" cy="-4" r="1.7" fill="url(#gd)"/><circle cx="19.5" cy="3" r="1.7" fill="url(#gd)"/><g><path d="M-24 2L-35 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-24 2L-35 7;M-24 2L-17 10;M-24 2L-26 14;M-24 2L-35 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/></path><path d="M-35 7L-48 8" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-35 7L-48 8;M-17 10L-23 19;M-26 14L-30 26;M-35 7L-48 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/></path><path d="M-48 8L-51 7" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-48 8L-51 7;M-23 19L-21 22;M-30 26L-31 29;M-48 8L-51 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/></path></g><g><path d="M10 2L21 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M10 2L21 7;M10 2L9 13;M10 2L18 11;M10 2L21 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/></path><path d="M21 7L33 9" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M21 7L33 9;M9 13L6 25;M18 11L8 14;M21 7L33 9" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/></path><path d="M33 9L36 10" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M33 9L36 10;M6 25L5 28;M8 14L5 14;M33 9L36 10" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/></path></g><animateTransform attributeName="transform" type="rotate" values="-4 0 0;3 0 0;1 0 0;-4 0 0" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.21s" repeatCount="indefinite"/></g></g></g><g transform="translate(422 66) scale(0.9)" style="filter:brightness(.62) saturate(.85)"><g><animateTransform attributeName="transform" type="translate" values="0 -2.5;0 0;0 2;0 -2.5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/><g><g><path d="M-20 0L-31 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-20 0L-31 5;M-20 0L-13 8;M-20 0L-22 12;M-20 0L-31 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.34s" repeatCount="indefinite"/></path><path d="M-31 5L-44 6" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-31 5L-44 6;M-13 8L-19 17;M-22 12L-26 24;M-31 5L-44 6" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.34s" repeatCount="indefinite"/></path><path d="M-44 6L-47 5" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-44 6L-47 5;M-19 17L-17 20;M-26 24L-27 27;M-44 6L-47 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.34s" repeatCount="indefinite"/></path></g><g><path d="M14 0L25 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M14 0L25 5;M14 0L13 11;M14 0L22 9;M14 0L25 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.34s" repeatCount="indefinite"/></path><path d="M25 5L37 7" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M25 5L37 7;M13 11L10 23;M22 9L12 12;M25 5L37 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.34s" repeatCount="indefinite"/></path><path d="M37 7L40 8" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M37 7L40 8;M10 23L9 26;M12 12L9 12;M37 7L40 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.34s" repeatCount="indefinite"/></path></g><path d="M-31-4C-31-12-20-14-8-13C4-12 12-15 18-13C25-11 27-4 25 2C23 8 15 10 4 10C-8 11-20 10-26 6C-30 4-32 0-31-4Z" fill="url(#dg)"/><path d="M-24 5C-14 9 2 9 14 7C20 6 23 3 24-1C20 4 10 6-2 6C-12 6-20 5-24 5Z" fill="#e6cfa8" opacity=".75"/><path d="M-31-6C-36-9-38-4-34-1Z" fill="#f3ead8"/><path d="M13-12C18-20 22-28 27-33L35-30C31-23 28-13 25-3C21-6 16-9 13-12Z" fill="url(#dn)"/><path d="M25-4C27-13 30-21 34-28L35-27C32-19 30-11 27-2Z" fill="#ead8b8" opacity=".8"/><g class="rd-head"><path d="M25-33C28-39 35-40 39-36L47-30C49-28 48-25 45-25L38-25C34-25 29-27 27-29Z" fill="#7d5230"/><path d="M40-28C43-27 46-27 47-29C48-27 47-25 45-25L39-25Z" fill="#3a2414"/><path d="M29-36L22-40L24-37L28-34Z" fill="#6a4426"/><circle cx="35" cy="-33.5" r="1.2" fill="#120a05"/><path d="M29-38C27-46 23-52 17-56M25-48L29-55M21-53L20-60M32-38C34-45 34-51 31-57M33-47L38-51M32-52L35-58" stroke="#d6c09a" stroke-width="1.7" fill="none"/><animateTransform attributeName="transform" type="rotate" values="-6 27 -29;7 27 -29;2 27 -29;-6 27 -29" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/></g><path d="M18-13C15-5 17 3 22 8" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M4-12C3-4 3 4 4 10" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M-26-11C-14-14 4-13 18-13" stroke="#a50e22" stroke-width="1.6" fill="none"/><circle cx="4" cy="1" r="1.9" fill="url(#gd)"/><circle cx="17.5" cy="-4" r="1.7" fill="url(#gd)"/><circle cx="19.5" cy="3" r="1.7" fill="url(#gd)"/><g><path d="M-24 2L-35 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-24 2L-35 7;M-24 2L-17 10;M-24 2L-26 14;M-24 2L-35 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/></path><path d="M-35 7L-48 8" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-35 7L-48 8;M-17 10L-23 19;M-26 14L-30 26;M-35 7L-48 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/></path><path d="M-48 8L-51 7" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-48 8L-51 7;M-23 19L-21 22;M-30 26L-31 29;M-48 8L-51 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/></path></g><g><path d="M10 2L21 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M10 2L21 7;M10 2L9 13;M10 2L18 11;M10 2L21 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/></path><path d="M21 7L33 9" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M21 7L33 9;M9 13L6 25;M18 11L8 14;M21 7L33 9" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/></path><path d="M33 9L36 10" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M33 9L36 10;M6 25L5 28;M8 14L5 14;M33 9L36 10" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/></path></g><animateTransform attributeName="transform" type="rotate" values="-4 0 0;3 0 0;1 0 0;-4 0 0" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.27s" repeatCount="indefinite"/></g></g></g>
 <path d="M95 64C120 64 150 66 185 70" stroke="#5a0c16" stroke-width="1.3" fill="none"/><path d="M200 71L230 70" stroke="#a50e22" stroke-width="1.6" fill="none"/><path d="M278 71L308 70" stroke="#a50e22" stroke-width="1.6" fill="none"/><path d="M356 71L386 70" stroke="#a50e22" stroke-width="1.6" fill="none"/><path d="M95 62C130 60 170 60 193 64" stroke="#5a0c16" stroke-width="1.1" fill="none" opacity=".7"/>
 <g transform="translate(4 100)"><g class="sl-tilt">
 <path d="M18-26C12-46 26-62 40-57C49-54 50-42 47-28Z" fill="url(#sack)"/>
 <path d="M26-58L28-68L40-66L38-56Z" fill="#2f7a3d"/><path d="M33-67L32-57M27-62L39-61" stroke="#e8b84a" stroke-width="1.6"/>
 <g class="sl-body">
 <path d="M44-22C40-38 46-50 58-51C69-51 76-43 76-33L74-20Z" fill="url(#coat)"/>
 <g class="sl-arm">
 <path d="M66-44C72-43 80-40 87-37" stroke="url(#coat)" stroke-width="7" fill="none"/>
 <path d="M84-38.5L88-36.5" stroke="#f4f4f4" stroke-width="7.5" fill="none"/>
 <circle cx="91" cy="-35.5" r="3" fill="#1a1a1a"/>
 </g>
 <path d="M45-32C55-29 66-29 76-32" stroke="#1d1d1d" stroke-width="3.4" fill="none"/><rect x="57" y="-33.5" width="5.5" height="4.2" rx=".8" fill="none" stroke="url(#gd)" stroke-width="1.3"/>
 <g class="sl-head">
 <circle cx="64" cy="-58" r="6.8" fill="#f2c2a0"/>
 <path d="M57-56C55-46 63-40 72-46C75-49 74-53 71-55C67-53 61-53 57-56Z" fill="url(#fur)"/>
 <path d="M64-55C67-56 70-56 72-54" stroke="#fff" stroke-width="2.4" fill="none"/>
 <circle cx="70" cy="-57" r="1.4" fill="#e89a8a"/><circle cx="66.5" cy="-60" r=".9" fill="#2a1a10"/>
 <path d="M56-62C57-72 66-75 72-66L71-62Z" fill="url(#coat)"/>
 <path d="M58-69C52-74 46-71 45-65" stroke="#c4142b" stroke-width="4" fill="none"/><circle cx="44.5" cy="-64" r="3.4" fill="url(#fur)"/>
 <path d="M55-62.5L72-62.5" stroke="url(#fur)" stroke-width="4" fill="none"/>
 </g>
 </g>
 <path d="M4-56C-2-60-8-52-3-47C0-44 5-46 7-49L12-20C14-12 20-10 30-10L96-10C110-10 117-19 119-32C120-39 112-43 108-37C105-33 109-28 113-30C110-21 104-19 94-20L48-20L42-30L22-28L16-52C15-56 9-59 4-56Z" fill="url(#sr)"/>
 <path d="M7-50C5-48 2-48 1-50M16-50C18-42 20-34 22-28M22-28L42-30L48-20L94-20" stroke="url(#gd)" stroke-width="1.6" fill="none"/>
 <path d="M18-15C22-13 28-13 32-13L94-13C102-13 108-17 111-24" stroke="url(#gd)" stroke-width="2" fill="none"/>
 <path d="M60-16C64-20 70-20 74-16C70-12 64-12 60-16Z" fill="none" stroke="url(#gd)" stroke-width="1.4"/>
 <path d="M26-10L23 0M86-10L89 0M56-10L56 0" stroke="url(#gd)" stroke-width="2.6" fill="none"/>
 <path d="M-8 0L102 0C116 0 124-7 122-17C121-23 114-23 114-17C114-14 117-13 119-15" stroke="url(#gd)" stroke-width="3.4" fill="none"/>
 <path d="M-8 0C-14 0-16-6-12-8" stroke="url(#gd)" stroke-width="3.4" fill="none"/>
</g></g>
 <g transform="translate(180 72) scale(1)"><g><animateTransform attributeName="transform" type="translate" values="0 -2.5;0 0;0 2;0 -2.5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/><g><g><path d="M-20 0L-31 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-20 0L-31 5;M-20 0L-13 8;M-20 0L-22 12;M-20 0L-31 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.07s" repeatCount="indefinite"/></path><path d="M-31 5L-44 6" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-31 5L-44 6;M-13 8L-19 17;M-22 12L-26 24;M-31 5L-44 6" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.07s" repeatCount="indefinite"/></path><path d="M-44 6L-47 5" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-44 6L-47 5;M-19 17L-17 20;M-26 24L-27 27;M-44 6L-47 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.07s" repeatCount="indefinite"/></path></g><g><path d="M14 0L25 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M14 0L25 5;M14 0L13 11;M14 0L22 9;M14 0L25 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.07s" repeatCount="indefinite"/></path><path d="M25 5L37 7" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M25 5L37 7;M13 11L10 23;M22 9L12 12;M25 5L37 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.07s" repeatCount="indefinite"/></path><path d="M37 7L40 8" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M37 7L40 8;M10 23L9 26;M12 12L9 12;M37 7L40 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.07s" repeatCount="indefinite"/></path></g><path d="M-31-4C-31-12-20-14-8-13C4-12 12-15 18-13C25-11 27-4 25 2C23 8 15 10 4 10C-8 11-20 10-26 6C-30 4-32 0-31-4Z" fill="url(#dg)"/><path d="M-24 5C-14 9 2 9 14 7C20 6 23 3 24-1C20 4 10 6-2 6C-12 6-20 5-24 5Z" fill="#e6cfa8" opacity=".75"/><path d="M-31-6C-36-9-38-4-34-1Z" fill="#f3ead8"/><path d="M13-12C18-20 22-28 27-33L35-30C31-23 28-13 25-3C21-6 16-9 13-12Z" fill="url(#dn)"/><path d="M25-4C27-13 30-21 34-28L35-27C32-19 30-11 27-2Z" fill="#ead8b8" opacity=".8"/><g class="rd-head"><path d="M25-33C28-39 35-40 39-36L47-30C49-28 48-25 45-25L38-25C34-25 29-27 27-29Z" fill="#7d5230"/><path d="M40-28C43-27 46-27 47-29C48-27 47-25 45-25L39-25Z" fill="#3a2414"/><path d="M29-36L22-40L24-37L28-34Z" fill="#6a4426"/><circle cx="35" cy="-33.5" r="1.2" fill="#120a05"/><path d="M29-38C27-46 23-52 17-56M25-48L29-55M21-53L20-60M32-38C34-45 34-51 31-57M33-47L38-51M32-52L35-58" stroke="#d6c09a" stroke-width="1.7" fill="none"/><animateTransform attributeName="transform" type="rotate" values="-6 27 -29;7 27 -29;2 27 -29;-6 27 -29" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/></g><path d="M18-13C15-5 17 3 22 8" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M4-12C3-4 3 4 4 10" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M-26-11C-14-14 4-13 18-13" stroke="#a50e22" stroke-width="1.6" fill="none"/><circle cx="4" cy="1" r="1.9" fill="url(#gd)"/><circle cx="17.5" cy="-4" r="1.7" fill="url(#gd)"/><circle cx="19.5" cy="3" r="1.7" fill="url(#gd)"/><g><path d="M-24 2L-35 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-24 2L-35 7;M-24 2L-17 10;M-24 2L-26 14;M-24 2L-35 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/></path><path d="M-35 7L-48 8" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-35 7L-48 8;M-17 10L-23 19;M-26 14L-30 26;M-35 7L-48 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/></path><path d="M-48 8L-51 7" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-48 8L-51 7;M-23 19L-21 22;M-30 26L-31 29;M-48 8L-51 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/></path></g><g><path d="M10 2L21 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M10 2L21 7;M10 2L9 13;M10 2L18 11;M10 2L21 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/></path><path d="M21 7L33 9" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M21 7L33 9;M9 13L6 25;M18 11L8 14;M21 7L33 9" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/></path><path d="M33 9L36 10" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M33 9L36 10;M6 25L5 28;M8 14L5 14;M33 9L36 10" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/></path></g><animateTransform attributeName="transform" type="rotate" values="-4 0 0;3 0 0;1 0 0;-4 0 0" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.00s" repeatCount="indefinite"/></g></g></g><g transform="translate(258 72) scale(1)"><g><animateTransform attributeName="transform" type="translate" values="0 -2.5;0 0;0 2;0 -2.5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/><g><g><path d="M-20 0L-31 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-20 0L-31 5;M-20 0L-13 8;M-20 0L-22 12;M-20 0L-31 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.13s" repeatCount="indefinite"/></path><path d="M-31 5L-44 6" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-31 5L-44 6;M-13 8L-19 17;M-22 12L-26 24;M-31 5L-44 6" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.13s" repeatCount="indefinite"/></path><path d="M-44 6L-47 5" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-44 6L-47 5;M-19 17L-17 20;M-26 24L-27 27;M-44 6L-47 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.13s" repeatCount="indefinite"/></path></g><g><path d="M14 0L25 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M14 0L25 5;M14 0L13 11;M14 0L22 9;M14 0L25 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.13s" repeatCount="indefinite"/></path><path d="M25 5L37 7" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M25 5L37 7;M13 11L10 23;M22 9L12 12;M25 5L37 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.13s" repeatCount="indefinite"/></path><path d="M37 7L40 8" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M37 7L40 8;M10 23L9 26;M12 12L9 12;M37 7L40 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.13s" repeatCount="indefinite"/></path></g><path d="M-31-4C-31-12-20-14-8-13C4-12 12-15 18-13C25-11 27-4 25 2C23 8 15 10 4 10C-8 11-20 10-26 6C-30 4-32 0-31-4Z" fill="url(#dg)"/><path d="M-24 5C-14 9 2 9 14 7C20 6 23 3 24-1C20 4 10 6-2 6C-12 6-20 5-24 5Z" fill="#e6cfa8" opacity=".75"/><path d="M-31-6C-36-9-38-4-34-1Z" fill="#f3ead8"/><path d="M13-12C18-20 22-28 27-33L35-30C31-23 28-13 25-3C21-6 16-9 13-12Z" fill="url(#dn)"/><path d="M25-4C27-13 30-21 34-28L35-27C32-19 30-11 27-2Z" fill="#ead8b8" opacity=".8"/><g class="rd-head"><path d="M25-33C28-39 35-40 39-36L47-30C49-28 48-25 45-25L38-25C34-25 29-27 27-29Z" fill="#7d5230"/><path d="M40-28C43-27 46-27 47-29C48-27 47-25 45-25L39-25Z" fill="#3a2414"/><path d="M29-36L22-40L24-37L28-34Z" fill="#6a4426"/><circle cx="35" cy="-33.5" r="1.2" fill="#120a05"/><path d="M29-38C27-46 23-52 17-56M25-48L29-55M21-53L20-60M32-38C34-45 34-51 31-57M33-47L38-51M32-52L35-58" stroke="#d6c09a" stroke-width="1.7" fill="none"/><animateTransform attributeName="transform" type="rotate" values="-6 27 -29;7 27 -29;2 27 -29;-6 27 -29" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/></g><path d="M18-13C15-5 17 3 22 8" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M4-12C3-4 3 4 4 10" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M-26-11C-14-14 4-13 18-13" stroke="#a50e22" stroke-width="1.6" fill="none"/><circle cx="4" cy="1" r="1.9" fill="url(#gd)"/><circle cx="17.5" cy="-4" r="1.7" fill="url(#gd)"/><circle cx="19.5" cy="3" r="1.7" fill="url(#gd)"/><g><path d="M-24 2L-35 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-24 2L-35 7;M-24 2L-17 10;M-24 2L-26 14;M-24 2L-35 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/></path><path d="M-35 7L-48 8" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-35 7L-48 8;M-17 10L-23 19;M-26 14L-30 26;M-35 7L-48 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/></path><path d="M-48 8L-51 7" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-48 8L-51 7;M-23 19L-21 22;M-30 26L-31 29;M-48 8L-51 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/></path></g><g><path d="M10 2L21 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M10 2L21 7;M10 2L9 13;M10 2L18 11;M10 2L21 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/></path><path d="M21 7L33 9" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M21 7L33 9;M9 13L6 25;M18 11L8 14;M21 7L33 9" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/></path><path d="M33 9L36 10" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M33 9L36 10;M6 25L5 28;M8 14L5 14;M33 9L36 10" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/></path></g><animateTransform attributeName="transform" type="rotate" values="-4 0 0;3 0 0;1 0 0;-4 0 0" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.06s" repeatCount="indefinite"/></g></g></g><g transform="translate(336 72) scale(1)"><g><animateTransform attributeName="transform" type="translate" values="0 -2.5;0 0;0 2;0 -2.5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/><g><g><path d="M-20 0L-31 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-20 0L-31 5;M-20 0L-13 8;M-20 0L-22 12;M-20 0L-31 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.19s" repeatCount="indefinite"/></path><path d="M-31 5L-44 6" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-31 5L-44 6;M-13 8L-19 17;M-22 12L-26 24;M-31 5L-44 6" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.19s" repeatCount="indefinite"/></path><path d="M-44 6L-47 5" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-44 6L-47 5;M-19 17L-17 20;M-26 24L-27 27;M-44 6L-47 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.19s" repeatCount="indefinite"/></path></g><g><path d="M14 0L25 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M14 0L25 5;M14 0L13 11;M14 0L22 9;M14 0L25 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.19s" repeatCount="indefinite"/></path><path d="M25 5L37 7" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M25 5L37 7;M13 11L10 23;M22 9L12 12;M25 5L37 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.19s" repeatCount="indefinite"/></path><path d="M37 7L40 8" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M37 7L40 8;M10 23L9 26;M12 12L9 12;M37 7L40 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.19s" repeatCount="indefinite"/></path></g><path d="M-31-4C-31-12-20-14-8-13C4-12 12-15 18-13C25-11 27-4 25 2C23 8 15 10 4 10C-8 11-20 10-26 6C-30 4-32 0-31-4Z" fill="url(#dg)"/><path d="M-24 5C-14 9 2 9 14 7C20 6 23 3 24-1C20 4 10 6-2 6C-12 6-20 5-24 5Z" fill="#e6cfa8" opacity=".75"/><path d="M-31-6C-36-9-38-4-34-1Z" fill="#f3ead8"/><path d="M13-12C18-20 22-28 27-33L35-30C31-23 28-13 25-3C21-6 16-9 13-12Z" fill="url(#dn)"/><path d="M25-4C27-13 30-21 34-28L35-27C32-19 30-11 27-2Z" fill="#ead8b8" opacity=".8"/><g class="rd-head"><path d="M25-33C28-39 35-40 39-36L47-30C49-28 48-25 45-25L38-25C34-25 29-27 27-29Z" fill="#7d5230"/><path d="M40-28C43-27 46-27 47-29C48-27 47-25 45-25L39-25Z" fill="#3a2414"/><path d="M29-36L22-40L24-37L28-34Z" fill="#6a4426"/><circle cx="35" cy="-33.5" r="1.2" fill="#120a05"/><path d="M29-38C27-46 23-52 17-56M25-48L29-55M21-53L20-60M32-38C34-45 34-51 31-57M33-47L38-51M32-52L35-58" stroke="#d6c09a" stroke-width="1.7" fill="none"/><animateTransform attributeName="transform" type="rotate" values="-6 27 -29;7 27 -29;2 27 -29;-6 27 -29" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/></g><path d="M18-13C15-5 17 3 22 8" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M4-12C3-4 3 4 4 10" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M-26-11C-14-14 4-13 18-13" stroke="#a50e22" stroke-width="1.6" fill="none"/><circle cx="4" cy="1" r="1.9" fill="url(#gd)"/><circle cx="17.5" cy="-4" r="1.7" fill="url(#gd)"/><circle cx="19.5" cy="3" r="1.7" fill="url(#gd)"/><g><path d="M-24 2L-35 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-24 2L-35 7;M-24 2L-17 10;M-24 2L-26 14;M-24 2L-35 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/></path><path d="M-35 7L-48 8" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-35 7L-48 8;M-17 10L-23 19;M-26 14L-30 26;M-35 7L-48 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/></path><path d="M-48 8L-51 7" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-48 8L-51 7;M-23 19L-21 22;M-30 26L-31 29;M-48 8L-51 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/></path></g><g><path d="M10 2L21 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M10 2L21 7;M10 2L9 13;M10 2L18 11;M10 2L21 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/></path><path d="M21 7L33 9" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M21 7L33 9;M9 13L6 25;M18 11L8 14;M21 7L33 9" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/></path><path d="M33 9L36 10" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M33 9L36 10;M6 25L5 28;M8 14L5 14;M33 9L36 10" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/></path></g><animateTransform attributeName="transform" type="rotate" values="-4 0 0;3 0 0;1 0 0;-4 0 0" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.12s" repeatCount="indefinite"/></g></g></g><g transform="translate(414 72) scale(1)"><g><animateTransform attributeName="transform" type="translate" values="0 -2.5;0 0;0 2;0 -2.5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/><g><g><path d="M-20 0L-31 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-20 0L-31 5;M-20 0L-13 8;M-20 0L-22 12;M-20 0L-31 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.25s" repeatCount="indefinite"/></path><path d="M-31 5L-44 6" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-31 5L-44 6;M-13 8L-19 17;M-22 12L-26 24;M-31 5L-44 6" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.25s" repeatCount="indefinite"/></path><path d="M-44 6L-47 5" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-44 6L-47 5;M-19 17L-17 20;M-26 24L-27 27;M-44 6L-47 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.25s" repeatCount="indefinite"/></path></g><g><path d="M14 0L25 5" stroke="#5e3c20" stroke-width="6.5" fill="none"><animate attributeName="d" values="M14 0L25 5;M14 0L13 11;M14 0L22 9;M14 0L25 5" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.25s" repeatCount="indefinite"/></path><path d="M25 5L37 7" stroke="#3a2413" stroke-width="3.3" fill="none"><animate attributeName="d" values="M25 5L37 7;M13 11L10 23;M22 9L12 12;M25 5L37 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.25s" repeatCount="indefinite"/></path><path d="M37 7L40 8" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M37 7L40 8;M10 23L9 26;M12 12L9 12;M37 7L40 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.25s" repeatCount="indefinite"/></path></g><path d="M-31-4C-31-12-20-14-8-13C4-12 12-15 18-13C25-11 27-4 25 2C23 8 15 10 4 10C-8 11-20 10-26 6C-30 4-32 0-31-4Z" fill="url(#dg)"/><path d="M-24 5C-14 9 2 9 14 7C20 6 23 3 24-1C20 4 10 6-2 6C-12 6-20 5-24 5Z" fill="#e6cfa8" opacity=".75"/><path d="M-31-6C-36-9-38-4-34-1Z" fill="#f3ead8"/><path d="M13-12C18-20 22-28 27-33L35-30C31-23 28-13 25-3C21-6 16-9 13-12Z" fill="url(#dn)"/><path d="M25-4C27-13 30-21 34-28L35-27C32-19 30-11 27-2Z" fill="#ead8b8" opacity=".8"/><g class="rd-head"><path d="M25-33C28-39 35-40 39-36L47-30C49-28 48-25 45-25L38-25C34-25 29-27 27-29Z" fill="#7d5230"/><path d="M40-28C43-27 46-27 47-29C48-27 47-25 45-25L39-25Z" fill="#3a2414"/><path d="M29-36L22-40L24-37L28-34Z" fill="#6a4426"/><circle cx="35" cy="-33.5" r="1.2" fill="#120a05"/><path d="M29-38C27-46 23-52 17-56M25-48L29-55M21-53L20-60M32-38C34-45 34-51 31-57M33-47L38-51M32-52L35-58" stroke="#d6c09a" stroke-width="1.7" fill="none"/><circle cx="46.5" cy="-27.5" r="2" fill="#e8262f"/><animateTransform attributeName="transform" type="rotate" values="-6 27 -29;7 27 -29;2 27 -29;-6 27 -29" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/></g><path d="M18-13C15-5 17 3 22 8" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M4-12C3-4 3 4 4 10" stroke="#a50e22" stroke-width="3" fill="none"/><path d="M-26-11C-14-14 4-13 18-13" stroke="#a50e22" stroke-width="1.6" fill="none"/><circle cx="4" cy="1" r="1.9" fill="url(#gd)"/><circle cx="17.5" cy="-4" r="1.7" fill="url(#gd)"/><circle cx="19.5" cy="3" r="1.7" fill="url(#gd)"/><g><path d="M-24 2L-35 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M-24 2L-35 7;M-24 2L-17 10;M-24 2L-26 14;M-24 2L-35 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/></path><path d="M-35 7L-48 8" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M-35 7L-48 8;M-17 10L-23 19;M-26 14L-30 26;M-35 7L-48 8" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/></path><path d="M-48 8L-51 7" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M-48 8L-51 7;M-23 19L-21 22;M-30 26L-31 29;M-48 8L-51 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/></path></g><g><path d="M10 2L21 7" stroke="url(#dn)" stroke-width="6.5" fill="none"><animate attributeName="d" values="M10 2L21 7;M10 2L9 13;M10 2L18 11;M10 2L21 7" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/></path><path d="M21 7L33 9" stroke="#4b2f19" stroke-width="3.3" fill="none"><animate attributeName="d" values="M21 7L33 9;M9 13L6 25;M18 11L8 14;M21 7L33 9" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/></path><path d="M33 9L36 10" stroke="#1c120a" stroke-width="3.6" fill="none"><animate attributeName="d" values="M33 9L36 10;M6 25L5 28;M8 14L5 14;M33 9L36 10" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/></path></g><animateTransform attributeName="transform" type="rotate" values="-4 0 0;3 0 0;1 0 0;-4 0 0" keyTimes="0;.35;.7;1" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1" dur="0.66s" begin="-0.18s" repeatCount="indefinite"/></g></g></g>
 <g fill="#fff6d8" opacity=".85"><circle cx="-4" cy="94" r="1.8"/><circle cx="-12" cy="88" r="1.3"/></g>
</svg>`;

/**
 * De foto's van de "Wie is dit?"-vragen verschijnen om de beurt vaag in de sneeuwbol op het plein
 * en faden weer uit. De bol staat in assets/hero.jpg (1600×900) op (807, 470) met straal ± 305 px;
 * die plek wordt omgerekend naar het scherm (achtergrond: cover, 75% horizontaal, midden verticaal).
 */
const HERO = { w: 1600, h: 900, cx: 807, cy: 470, r: 305, posX: 0.75, posY: 0.5 };
/** Midden (x, y) en doorsnede (d = straal × f) van de kerstbol op het scherm, in px binnen het podium. */
function globeBox(stageEl, f) {
  const W = stageEl.clientWidth; const H = stageEl.clientHeight;
  const k = Math.max(W / HERO.w, H / HERO.h);
  return { x: (W - HERO.w * k) * HERO.posX + HERO.cx * k, y: (H - HERO.h * k) * HERO.posY + HERO.cy * k, d: HERO.r * k * f, W, H };
}
function globePhotos() {
  const box = h('div', { class: 'globe-photos', 'aria-hidden': 'true' });
  const paths = [...new Set(state.questions
    .filter((q) => q.photo_path && /wie is dit/i.test(`${q.category || ''} ${q.text || ''}`))
    .map((q) => q.photo_path))];
  if (!paths.length) return box;
  const place = () => {
    const stageEl = box.parentElement;
    if (!stageEl) return;
    const { x, y, d } = globeBox(stageEl, 1.7);  // iets kleiner dan de bol, zodat de rand van het glas zichtbaar blijft
    Object.assign(box.style, { left: `${x - d / 2}px`, top: `${y - d / 2}px`, width: `${d}px`, height: `${d}px` });
  };
  let urls = [];
  let shown = false;
  let order = [];
  let timer = 0;
  const next = () => {
    if (!box.isConnected) { if (shown) return; timer = setTimeout(next, 300); return; }
    if (!shown) { shown = true; place(); window.addEventListener('resize', place); }
    if (!urls.length) return;
    if (!order.length) order = [...urls].sort(() => Math.random() - 0.5);  // elke ronde een andere volgorde
    const img = h('img', { class: 'globe-photo', alt: '', src: order.pop() });
    img.addEventListener('animationend', () => img.remove());
    box.append(img);
    timer = setTimeout(next, 20000);  // 8 s in beeld, daarna ± 12 s niets
  };
  // Op verzoek (als de titel verstuift) meteen een foto: een foto die al in beeld is dooft eerst zacht uit
  box.addEventListener('show-photo', () => {
    if (!shown || !urls.length || !box.isConnected) return;
    clearTimeout(timer);
    for (const old of box.querySelectorAll('.globe-photo')) {
      old.style.opacity = getComputedStyle(old).opacity;
      old.style.animation = 'none';
      void old.offsetWidth;
      old.style.transition = 'opacity .8s ease';
      old.style.opacity = '0';
      setTimeout(() => old.remove(), 900);
    }
    next();
  });
  sb.storage.from('fotos').createSignedUrls(paths, SIGNED_URL_SECONDS).then(({ data }) => {
    urls = (data || []).map((r) => r.signedUrl).filter(Boolean);
    setTimeout(next, 1500);
  }).catch(() => {});
  return box;
}

// ---------------------------------------------------------------- geheim in de kerstbol

/** Foto en geluid voor het geheim (Beheer → 028); de foto en het geluid worden vooraf geladen. */
function eggFrom(st) {
  const e = { photo: st?.egg_photo_path || null, sound: st?.egg_sound_path || null, start: st?.egg_sound_start || 0, end: st?.egg_sound_end || null, url: null };
  if (e.photo) {
    sb.storage.from('fotos').createSignedUrl(e.photo, SIGNED_URL_SECONDS).then(({ data }) => {
      if (!data?.signedUrl) return;
      e.url = data.signedUrl;
      const img = new Image(); img.src = e.url; img.decode?.().catch(() => {});
    }).catch(() => {});
  }
  if (e.sound) loadClip(e.sound);
  return e;
}

const EGG_HOLD_MS = 1000;
let eggRemote = null;   // starten/stoppen vanaf de afstandsbediening (alleen zolang het welkomstscherm er staat)
let eggDelay = null;    // afstandsbediening: het geheim start pas na een paar seconden
const EGG_DELAY_MS = 5000;

/** Laat de afstandsbediening weten welk welkomstscherm de tv toont (null = geen); alleen na 028. */
function reportScreen(v) {
  const g = state.game;
  if (!g || !('tv_screen' in g) || (g.tv_screen || null) === v) return;
  state.game = { ...g, tv_screen: v };
  sb.from('games').update({ tv_screen: v }).eq('id', g.id).then(({ error }) => { if (error) console.warn(error); });
}
/**
 * Houd 1 seconde vast op de kerstbol: alle tekst verdwijnt, het hele beeld schudt, in de bol waait een
 * sneeuwstorm die langzaam gaat liggen en daarachter verschijnt de foto; het eigen geluid speelt.
 * Daarna (of bij een tik) komt alles terug. Een gewone korte tik gaat zoals altijd verder.
 * Geeft { el, attach(knop), consume() } terug; consume() = deze tik hoort bij het geheim (niet verder gaan).
 */
function globeEgg() {
  const box = h('div', { class: 'globe-egg', 'aria-hidden': 'true' });
  const soft = h('div', { class: 'ge-photo ge-photo-soft' });
  const photo = h('div', { class: 'ge-photo ge-photo-sharp' });
  const canvas = h('canvas', { class: 'ge-snow' });
  box.append(soft, photo, h('div', { class: 'ge-fog' }), canvas, h('div', { class: 'ge-glass' }));
  // foto alvast klaarzetten (niet pas bij het starten), zodat hij niet midden in het schudden geladen wordt
  const setPhoto = () => { const u = state.egg?.url; if (u && photo.dataset.url !== u) { photo.style.backgroundImage = soft.style.backgroundImage = `url("${u}")`; photo.dataset.url = u; } };
  setTimeout(setPhoto, 1500); setTimeout(setPhoto, 6000);
  let hold = 0, from = null, swallow = false, running = null, storm = null;

  const place = () => {
    const s = box.parentElement;
    if (!s) return;
    const { x, y, d, W, H } = globeBox(s, 1.86);
    const left = x - d / 2, top = y - d / 2;
    // zelfde draaipunt als de achtergrond, zodat de bol precies met de foto mee schudt
    Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${d}px`, height: `${d}px`, transformOrigin: `${W / 2 - left}px ${H / 2 - top}px` });
  };
  const inGlobe = (e) => {
    const s = box.parentElement;
    if (!s) return false;
    const r = s.getBoundingClientRect();
    const { x, y, d } = globeBox(s, 2);
    return Math.hypot(e.clientX - r.left - x, e.clientY - r.top - y) <= d / 2;
  };

  const start = () => {
    const s = box.parentElement;
    if (!s || running) return;
    place();
    const egg = state.egg || {};
    if (egg.url && photo.dataset.url !== egg.url) setPhoto();
    // Spotify even stil, anders klinkt het door elkaar
    const music = [...musicPlayers.values()].find((p) => p.isPlaying?.());
    try { music?.pause(); } catch { /* */ }
    s.classList.remove('egg-shake', 'egg-on');
    box.classList.remove('ge-run', 'ge-out');
    void box.offsetWidth;
    s.classList.add('egg-on', 'egg-shake');
    box.classList.add('ge-run');
    setTimeout(() => s.classList.remove('egg-shake'), 1800);
    storm?.stop();
    storm = snowStorm(canvas);
    if (egg.sound) playClip(egg.sound, false, { start: egg.start, end: egg.end });
    let timer = setTimeout(() => stop(), 12000);   // zonder geluid: 12 s
    const stop = () => {
      if (running !== run) return;
      running = null;
      clearTimeout(timer);
      if (egg.sound) stopClip();
      s.classList.remove('egg-on');
      box.classList.add('ge-out');
      setTimeout(() => { if (!running) { storm?.stop(); box.classList.remove('ge-run', 'ge-out'); } }, 1400);
      try { if (music && box.isConnected) (music.resume || music.play).call(music); } catch { /* */ }  // verder waar hij was
    };
    const run = { stop };
    running = run;
    // met geluid: zo lang als het fragment (6 s tot 90 s)
    if (egg.sound) {
      clips.get(egg.sound)?.ready.then(({ fwd }) => {
        if (running !== run) return;
        const st = Math.min(egg.start || 0, fwd.duration);
        const len = Math.max(6, Math.min(90, (egg.end && egg.end > st ? Math.min(egg.end, fwd.duration) : fwd.duration) - st));
        clearTimeout(timer);
        timer = setTimeout(() => stop(), len * 1000 + 400);
      }).catch(() => {});
    }
    // scherm weg (bijv. de quiz start): meteen stoppen
    const watch = setInterval(() => { if (!box.isConnected) { clearInterval(watch); if (running === run) { stop(); } storm?.stop(); } else if (running !== run) clearInterval(watch); }, 500);
  };

  const cancel = () => { clearTimeout(hold); hold = 0; };
  const attach = (btn) => {
    btn.addEventListener('pointerdown', (e) => {
      if (running || !inGlobe(e)) return;
      from = [e.clientX, e.clientY];
      cancel();
      hold = setTimeout(() => { hold = 0; swallow = true; start(); }, EGG_HOLD_MS);
    });
    btn.addEventListener('pointermove', (e) => { if (hold && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 24) cancel(); });
    btn.addEventListener('pointerup', () => { cancel(); if (swallow) setTimeout(() => { swallow = false; }, 450); });
    btn.addEventListener('pointercancel', () => { cancel(); swallow = false; });
    btn.addEventListener('pointerleave', cancel);
    btn.addEventListener('contextmenu', (e) => { if (hold || running || swallow) e.preventDefault(); });  // geen menu bij lang vasthouden
  };
  const consume = () => {
    if (swallow) { swallow = false; return true; }        // de tik waarmee je losliet
    if (running) { running.stop(); return true; }          // tik tijdens het geheim: terug naar het gewone scherm
    return false;
  };
  window.addEventListener('resize', () => { if (box.isConnected) place(); });
  eggRemote = () => { if (!box.isConnected) return; if (running) running.stop(); else start(); };
  eggRemote.running = () => Boolean(running) && box.isConnected;
  return { el: box, attach, consume };
}

/** Sneeuwstorm in de bol: wervelt hard rond en gaat in ± 6 s liggen tot zacht dwarrelen. */
function snowStorm(c) {
  const ctx = c.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let R = 0, flakes = [], raf = 0, last = 0, t0 = 0, stopped = false;
  const size = () => {
    const w = c.clientWidth || 300;
    c.width = Math.round(w * dpr); c.height = Math.round(w * dpr);
    R = w / 2;
  };
  const spawn = (anywhere) => {
    const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * R * 0.95;
    return { x: R + Math.cos(a) * r, y: anywhere ? R + Math.sin(a) * r : R - Math.sqrt(Math.max(0, R * R * 0.9 - (Math.cos(a) * r) ** 2)),
      vx: 0, vy: 0, s: 0.8 + Math.random() * 2.6, o: 0.5 + Math.random() * 0.5, ph: Math.random() * 6.3 };
  };
  size();
  flakes = Array.from({ length: 320 }, () => spawn(true));
  const frame = (now) => {
    if (stopped) return;
    if (!t0) { t0 = now; last = now; }
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const t = (now - t0) / 1000;
    const storm = Math.max(0, 1 - t / 6) ** 1.5;          // 1 → 0 in 6 s
    for (const f of flakes) {
      const dx = f.x - R, dy = f.y - R, dist = Math.hypot(dx, dy) || 1;
      // rondwervelen (tegen de klok in) + wat onrust, en daarna langzaam zakken
      f.vx += (-dy / dist * 900 * storm + (Math.random() - 0.5) * 600 * storm) * dt;
      f.vy += (dx / dist * 900 * storm + (Math.random() - 0.5) * 600 * storm + 14) * dt;
      const damp = Math.pow(0.25, dt);
      f.vx *= damp; f.vy *= damp;
      f.x += (f.vx + Math.sin(t * 1.3 + f.ph) * 6) * dt;
      f.y += (f.vy + 10 + f.s * 4) * dt;
      if (Math.hypot(f.x - R, f.y - R) > R * 0.97) Object.assign(f, storm > 0.2 ? spawn(true) : spawn(false));
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, R * 2, R * 2);
    ctx.fillStyle = '#fff';
    for (const f of flakes) {
      ctx.globalAlpha = f.o * (0.55 + 0.45 * storm);
      ctx.beginPath(); ctx.arc(f.x, f.y, f.s, 0, Math.PI * 2); ctx.fill();
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return { stop: () => { stopped = true; cancelAnimationFrame(raf); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); } };
}

/** Plekken (in % van het B&S-vak) die op de letters liggen: daar kan een lensflits oplichten. */
const BS_SPOTS = [[20, 24], [34, 30], [26, 50], [36, 62], [12, 74], [22, 80], [49, 46], [52, 30], [55, 68],
  [84, 22], [90, 18], [75, 45], [82, 62], [70, 78]];

/**
 * Fonkeling op "B&S": op willekeurige momenten (0,25–1,1 s ertussen) een lensflits op een
 * willekeurige plek op de letters, met wisselende grootte en duur. Stopt als het scherm weg is.
 */
function sparkleBs(box) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return box;
  let shown = false;
  let last = -1;
  const tick = () => {
    if (!box.isConnected) { if (shown) return; setTimeout(tick, 300); return; }
    shown = true;
    let k;
    do { k = Math.floor(Math.random() * BS_SPOTS.length); } while (k === last);
    last = k;
    const [x, y] = BS_SPOTS[k];
    const f = document.createElement('span');
    f.className = 'bs-flare';
    f.style.left = `${x + (Math.random() * 6 - 3)}%`;
    f.style.top = `${y + (Math.random() * 6 - 3)}%`;
    f.style.setProperty('--s', (0.5 + Math.random() * 0.9).toFixed(2));
    f.style.setProperty('--r', `${Math.round(Math.random() * 40)}deg`);
    f.style.animationDuration = `${(1.4 + Math.random() * 1.0).toFixed(2)}s`;  // rustig opkomen en wegsterven
    f.addEventListener('animationend', () => f.remove());
    box.append(f);
    setTimeout(tick, 900 + Math.random() * 1500);
  };
  tick();
  return box;
}

function renderLobby() {
  if (state.welcome) return renderWelcome();
  reportScreen(null);
  const g = state.game;
  const url = joinUrl(g.code);
  const noQuestions = state.questions.length === 0;

  const content = h('div', { class: 'lobby' },
    h('div', { class: 'lobby-head' },
      h('p', { class: 'lead' }, 'Pak je telefoon en doe mee!'),
    ),
    h('div', { class: 'join' },
      h('div', { class: 'qr' }, qrSvg(url)),
      h('div', { class: 'join-text' },
        h('div', { class: 'muted small-caps' }, 'Kamercode'),
        h('div', { class: 'room-code', 'aria-label': `Kamercode ${g.code.split('').join(' ')}` }, g.code),
      ),
    ),
    h('div', { class: 'players-block' },
      h('div', { class: 'players-count', id: 'players-count' }, playersCountText()),
    ),
    h('div', { class: 'row' },
      h('button', {
        class: 'btn btn-gold btn-lg', disabled: noQuestions,
        onclick: () => setState('question'), // eerst het uitlegscherm
      }, 'Start de quiz'),
      noQuestions && h('span', { class: 'muted' }, 'Er staan nog geen vragen klaar.'),
    ),
  );

  // Naam groot en gecentreerd bovenaan; geen namenlijst (loopt vol bij veel spelers)
  // De quiz gaat ook over B&S: in de wachtruimte "B&S- en Kerstquiz" op één regel
  mount(stage('screen-hero', heroLayout(content), h('div', { class: 'lobby-brand' }, brandTitle('brand-lobby brand-lobby-long', 'B&S- en Kerstquiz')), cornerMenu()));
}

// ---------------------------------------------------------------- uitleg na de start

// ---------------------------------------------------------------- aftellen vóór de eerste vraag

/** Na de uitleg: eerst aftellen (Beheer → Spelinstellingen), dan de eerste vraag. Zonder instelling meteen. */
function beginQuiz() {
  const secs = state.countdownSecs;
  if (!secs) return next();
  fxAudio();  // geluid voor de overgang alvast vrijgeven (binnen deze tik)
  new Image().src = SANTA_IMG;  // kerstman alvast inladen voor de flits
  // Met een BPM tikt de klok op de beat (bijv. 126 bpm: elke 2 tellen = 0,95 s) in plaats van elke seconde.
  const tick = countdownTickMs(state.countdownBpm);
  const total = secs * tick;
  const cd = { until: null, total, tick, count: secs };
  state.countdown = cd;
  const begin = (offsetMs = 0) => { if (state.countdown === cd && cd.until == null) cd.until = Date.now() + total - offsetMs; };
  stopMedia(); stopVideos(); stopClip();  // niets anders mag doorspelen tijdens het aftellen
  if (state.music?.countdown) {
    bgMusic(state.music.countdown);
    // De klok start pas als de muziek echt speelt, zodat beat en getal gelijk lopen (anders na 3 s toch).
    musicPlayer(state.music.countdown)?.play({ start: state.countdownStart, playing: (off) => begin(Math.max(0, Math.min(off, 1500))) }); // binnen de tik
    setTimeout(() => begin(0), 3000);
  } else { bgMusic(null); begin(0); }
  renderCountdown();
}

/** Lengte van één "seconde" van het aftellen: zonder BPM 1 s, met BPM het aantal tellen dat het dichtst bij 1 s ligt. */
function countdownTickMs(bpm) {
  if (!bpm) return 1000;
  const beat = 60000 / bpm;
  const k = Math.max(1, Math.round(1000 / beat));
  return beat * k;
}

function stopCountdown() {
  clearInterval(state.countdownTimer);
  state.countdown = null;
}

function finishCountdown() {
  if (!state.countdown) return;
  stopCountdown();
  const santa = playTransition();
  // Eerste vraag pas tonen als de flits het scherm bedekt (de muziek van het aftellen stopt daar vanzelf);
  // met de kerstman in beeld wat later, zodat hij eerst even blijft staan.
  setTimeout(next, 650 + (santa ? SANTA_HOLD : 0));
}

// ---------------------------------------------------------------- overgang aftellen → eerste vraag

let fxCtx = null;
/** Geluidskanaal voor de overgang; binnen een tik aanroepen, dan mag het later geluid maken. */
function fxAudio() {
  try {
    if (!fxCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      fxCtx = new AC();
    }
    if (fxCtx.state === 'suspended') fxCtx.resume();
  } catch { /* geen geluid */ }
  return fxCtx;
}

/** Witte ruis (voor klap, rommel en nagalm). */
function noiseBuffer(ctx, secs, channels = 1) {
  const len = Math.floor(ctx.sampleRate * secs);
  const buf = ctx.createBuffer(channels, len, ctx.sampleRate);
  for (let c = 0; c < channels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }
  return buf;
}

/**
 * Zware, lange ontploffing (zelf opgebouwd, geen geluidsbestand nodig):
 * aanzwellende woosh → harde klap → diepe dreun → rommel die ~4 s wegrolt, met nagalm.
 */
function boomSound() {
  const ctx = fxAudio();
  if (!ctx) return;
  try {
    const t = ctx.currentTime + 0.03;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.4;
    const master = ctx.createGain(); master.gain.value = 1.0;
    comp.connect(master); master.connect(ctx.destination);

    // nagalm: zelfgemaakte "grote ruimte" van 3 s
    const ir = noiseBuffer(ctx, 3, 2);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] *= Math.pow(1 - i / d.length, 3.2);
    }
    const verb = ctx.createConvolver(); verb.buffer = ir;
    const wet = ctx.createGain(); wet.gain.value = 0.45;
    verb.connect(wet); wet.connect(comp);

    // vervorming voor een rauwe klap
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; curve[i] = Math.tanh(3 * x); }
    shaper.curve = curve;
    shaper.connect(comp); shaper.connect(verb);

    // 1. woosh: ruis die aanzwelt tot de inslag
    const whoosh = ctx.createBufferSource(); whoosh.buffer = noiseBuffer(ctx, 1.2);
    const wlp = ctx.createBiquadFilter(); wlp.type = 'lowpass'; wlp.Q.value = 1.5;
    wlp.frequency.setValueAtTime(200, t); wlp.frequency.exponentialRampToValueAtTime(3000, t + 0.5); wlp.frequency.exponentialRampToValueAtTime(200, t + 1.1);
    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.0001, t); wg.gain.exponentialRampToValueAtTime(0.3, t + 0.45); wg.gain.exponentialRampToValueAtTime(0.0001, t + 1.15);
    whoosh.connect(wlp); wlp.connect(wg); wg.connect(comp); whoosh.start(t); whoosh.stop(t + 1.2);

    // de inslag valt samen met de witte flits
    const hit = t + 0.55;

    // 2. harde klap
    const crack = ctx.createBufferSource(); crack.buffer = noiseBuffer(ctx, 0.5);
    const cbp = ctx.createBiquadFilter(); cbp.type = 'bandpass'; cbp.frequency.value = 1100; cbp.Q.value = 0.6;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.0001, hit); cg.gain.exponentialRampToValueAtTime(1.0, hit + 0.005); cg.gain.exponentialRampToValueAtTime(0.0001, hit + 0.35);
    crack.connect(cbp); cbp.connect(cg); cg.connect(shaper); crack.start(hit); crack.stop(hit + 0.5);

    // 3. diepe dreun (sub) en een "lijf" erboven
    [[72, 22, 1.0, 'sine', 3.8], [130, 32, 0.55, 'triangle', 1.6]].forEach(([f0, f1, vol, type, dur]) => {
      const o = ctx.createOscillator(); o.type = type;
      o.frequency.setValueAtTime(f0, hit); o.frequency.exponentialRampToValueAtTime(f1, hit + dur * 0.8);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, hit); g.gain.exponentialRampToValueAtTime(vol, hit + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, hit + dur);
      o.connect(g); g.connect(type === 'sine' ? comp : shaper); o.start(hit); o.stop(hit + dur + 0.05);
    });

    // 4. rommel: lage ruis die ~4 s naklinkt en rollend wegsterft
    const rumble = ctx.createBufferSource(); rumble.buffer = noiseBuffer(ctx, 4.5);
    const rlp = ctx.createBiquadFilter(); rlp.type = 'lowpass'; rlp.Q.value = 0.9;
    rlp.frequency.setValueAtTime(600, hit); rlp.frequency.exponentialRampToValueAtTime(70, hit + 4.2);
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0.0001, hit); rg.gain.exponentialRampToValueAtTime(0.9, hit + 0.06);
    rg.gain.exponentialRampToValueAtTime(0.35, hit + 1.5); rg.gain.exponentialRampToValueAtTime(0.0001, hit + 4.4);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 5.5;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.25;
    const roll = ctx.createGain(); roll.gain.value = 1;
    lfo.connect(lfoGain); lfoGain.connect(roll.gain);
    rumble.connect(rlp); rlp.connect(rg); rg.connect(roll); roll.connect(comp); roll.connect(verb);
    rumble.start(hit); rumble.stop(hit + 4.5); lfo.start(hit); lfo.stop(hit + 4.5);

    // daarna het geluidskanaal weer dicht (laat Spotify ongestoord), pas na de nagalm
    setTimeout(() => { try { ctx.suspend(); } catch { /* */ } }, 6200);
  } catch { /* geen geluid */ }
}

/** Filmpje van de eerste vraag dat al tijdens de overgang speelt. */
let earlyVideo = null;

const SANTA_IMG = 'assets/kerstman-flits.jpg?v=140';
/** Zo lang blijft de kerstman extra in beeld voordat de eerste vraag eronder klaarstaat. */
const SANTA_HOLD = 1300;

/** Gouden flits; in het licht verschijnt de kerstman, die daarna oplost in het donker; dan komt de eerste vraag. */
function playTransition() {
  boomSound();
  // Begint de eerste vraag met een filmpje? Dan geen kerstmanfoto (het filmpje begint zelf al met hem).
  // Het filmpje start (onzichtbaar) al op de klap, zodat het geluid tijdens de dreun begint;
  // in beeld komt het in zijn eigen vak bij de eerste vraag.
  const q0 = state.questions[0];
  const vp0 = q0 ? videoPathFor('question', q0) : null;
  const santa = !vp0;
  // 1. het laatste getal vliegt naar je toe en lost op in licht; het beeld eromheen wordt donker
  document.querySelector('.countdown-num')?.classList.add('morph-out');
  document.querySelector('.countdown')?.classList.add('countdown-collapse');
  // 2. gouden licht zwelt aan tot een witte flits (met de kerstman erin, als er geen filmpje volgt)
  const fx = h('div', { class: santa ? 'morph' : 'morph morph-short', 'aria-hidden': 'true' },
    h('div', { class: 'morph-veil' }), h('div', { class: 'morph-burst' }),
    santa && h('img', { class: 'morph-santa', src: SANTA_IMG, alt: '' }),
    h('div', { class: 'morph-flash' }));
  document.body.append(fx);
  if (vp0) setTimeout(() => { if (state.game?.status === 'question' && currentIndex() < 0) { earlyVideo = vp0; playVideo(vp0); } }, 580);
  // 3. de vraag komt daarna uit het donker tevoorschijn, onderdeel voor onderdeel
  document.body.classList.add('morph-enter');
  setTimeout(() => fx.remove(), santa ? 3800 : 2300);
  setTimeout(() => document.body.classList.remove('morph-enter'), 3600 + (santa ? SANTA_HOLD : 0));
  return santa;
}

function renderCountdown() {
  const cd = state.countdown;
  // Tot de muziek echt speelt (until nog leeg) staat de klok stil op het beginaantal.
  const msLeft = () => (cd.until == null ? cd.total : Math.max(0, cd.until - Date.now()));
  const left = () => Math.ceil(msLeft() / cd.tick);
  const elapsed = (cd.total - msLeft()) / 1000;
  const num = h('div', { class: 'countdown-num', 'aria-live': 'polite' }, String(left()));
  const grow = h('div', { class: 'countdown-grow' }, num);
  // "Quiz begint in" en het sierlijntje verdwijnen na een paar seconden; daarna alleen het getal
  const fadeDelay = `${Math.min(3, cd.total / 3000) - elapsed + (cd.until == null ? 0.5 : 0)}s`;
  const title = h('p', { class: 'countdown-title', style: { animationDelay: fadeDelay } }, 'Quiz begint in');
  const orn = ornament(); orn.classList.add('countdown-orn'); orn.style.animationDelay = fadeDelay;
  const view = h('div', { class: 'countdown' },
    h('div', { class: 'countdown-center' }, title, grow, orn),
    h('footer', { class: 'q-foot countdown-foot', style: { animationDelay: fadeDelay } },
      h('button', { class: 'btn btn-ghost', onclick: () => { stopCountdown(); bgMusic(state.music?.start); renderRules(); } }, '◀ Terug'),
      h('button', { class: 'btn btn-gold btn-lg btn-arrow', onclick: finishCountdown, 'aria-label': 'Nu beginnen', title: 'Nu beginnen' }, '▶'),
    ),
  );
  mount(stage('screen-hero', heroLayout(), view));
  const update = () => {
    if (!state.countdown) return clearInterval(state.countdownTimer);
    // het getal wordt steeds groter
    const progress = 1 - msLeft() / cd.total;
    grow.style.transform = `scale(${(0.45 + progress * 0.95).toFixed(3)})`;
    const n = left();
    // Bij 0 geen "0" tonen: het laatste getal lost op in de overgang
    if (n <= 0 && cd.until != null) { finishCountdown(); return; }
    if (num.textContent !== String(n)) {
      num.textContent = String(n);
      const final = n > 0 && n <= 5;
      view.classList.toggle('countdown-final', final);
      // laatste seconden: harde hartslag (beeld en geluid), daarvoor een rustige tik
      num.classList.remove('tick', 'beat'); void num.offsetWidth; num.classList.add(final ? 'beat' : 'tick');
      if (final) heartbeat(n);
    }
    if (n <= 0 && cd.until != null) finishCountdown();
  };
  clearInterval(state.countdownTimer);
  state.countdownTimer = setInterval(update, 20);  // vaak kijken, zodat elke tel precies op tijd valt
  update();
}

/** Doffe hartslag (twee slagen) in de laatste seconden van het aftellen; hoe dichter bij 0, hoe harder. */
function heartbeat(n) {
  const ctx = fxAudio();
  if (!ctx) return;
  try {
    const vol = 0.5 + (5 - n) * 0.15;  // iets harder, zodat hij boven de muziek uitkomt
    [0, 0.17].forEach((dt, k) => {
      const t = ctx.currentTime + 0.02 + dt;
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.22);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol * (k ? 0.7 : 1), t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      const comp = ctx.createDynamicsCompressor();
      o.connect(g); g.connect(comp); comp.connect(ctx.destination); o.start(t); o.stop(t + 0.3);
    });
  } catch { /* geen geluid */ }
}

function renderRules() {
  if (state.countdown) return renderCountdown();
  // Aftelmuziek: een Spotify-speler die lang heeft stilgestaan (tv lang op het welkomstscherm) start traag,
  // waardoor het getal bleef staan. Tijdens de uitleg vers laden, dan staat hij klaar bij de tik op ▶.
  setTimeout(() => musicPlayer(state.music?.countdown)?.refreshIfOld(3 * 60 * 1000), 300);
  const qs = state.questions;
  const has = (fn) => qs.some(fn);
  const tiles = [
    ['📱', 'Antwoord op je telefoon', 'Wijzigen mag tot de tijd om is'],
    ['⭐', '1 punt per goed antwoord', has((q) => q.kind === 'open') ? 'Een tikfout is niet erg' : 'Hoe meer goed, hoe beter'],
    has((q) => q.kind === 'schatting') && ['🎯', 'Schatten', 'De 3 dichtstbij krijgen een punt'],
    has((q) => q.rate_tree) && ['🎄', 'Kerstbomen', 'Geef elke boom een cijfer'],
    ['🏆', 'Uitslag aan het eind', state.tiebreaks.length ? 'Gelijk? Extra vraag!' : 'Eerst alle vragen, dan de antwoorden'],
  ].filter(Boolean);

  const view = h('div', { class: 'rules' },
    h('div', { class: 'rules-top' },
      h('h1', { class: 'rules-title' }, 'Zo werkt het'),
      ornament(),
    ),
    h('ul', { class: 'rules-tiles' }, tiles.map(([icon, title, sub]) => h('li', { class: 'rules-tile' },
      h('span', { class: 'rules-tile-icon', 'aria-hidden': 'true' }, icon),
      h('strong', {}, title),
      h('span', { class: 'muted' }, sub),
    ))),
    h('footer', { class: 'q-foot' },
      h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
      h('span', { class: 'muted rules-count' }, `${qs.length} vragen · ${playersCountText().toLowerCase()}`),
      h('button', { class: 'btn btn-gold btn-lg btn-arrow', onclick: beginQuiz, 'aria-label': state.countdownSecs ? 'Aftellen' : 'Eerste vraag', title: state.countdownSecs ? 'Aftellen' : 'Eerste vraag' }, '▶'),
    ),
  );
  mount(stage('screen-plain', view));
}

function playersCountText() {
  const n = state.players.length;
  return n === 0 ? 'Nog geen spelers' : `${n} ${n === 1 ? 'speler' : 'spelers'}`;
}

function playerChips() {
  return state.players.map((p) => h('span', { class: 'chip' }, p.name));
}

/** Toon zoveel namen als er passen (nieuwste eerst zichtbaar), de rest als "+N". */
function fitChips() {
  const box = document.getElementById('player-chips');
  if (!box) return;
  box.replaceChildren(...playerChips());
  if (box.scrollHeight <= box.clientHeight + 1) return;
  const more = h('span', { class: 'chip chip-more' });
  box.prepend(more);
  let hidden = 0;
  while (box.scrollHeight > box.clientHeight + 1 && box.children.length > 1) {
    box.children[1].remove();
    hidden++;
    more.textContent = `+${hidden}`;
  }
}

function renderQuestion() {
  const i = currentIndex();
  const q = state.questions[i];
  if (!q) {
    // vraag bestaat niet meer (verwijderd?) – terug naar het begin
    return mount(stage('screen-plain', h('div', { class: 'center stack' },
      h('p', { class: 'lead' }, 'Deze vraag bestaat niet meer.'),
      h('button', { class: 'btn btn-gold btn-lg', onclick: () => setState('lobby') }, 'Terug naar de wachtruimte'),
    )));
  }
  if (inScarePhase(state.game, q)) return renderScareQuestion(q, i);
  const vpath = q.video_path || null;
  const photo = vpath ? null : state.game.photo_url;
  const isLast = i === state.questions.length - 1;

  const options = (q.options || []).map((text, k) =>
    h('div', { class: `option opt-${LETTERS[k].toLowerCase()}` },
      h('span', { class: 'letter', 'aria-hidden': 'true' }, LETTERS[k]),
      h('span', { class: 'option-text' }, h('span', { class: 'sr-only' }, `${LETTERS[k]}: `), text),
    ));

  const intro = q.media_url && q.media_seconds;
  const view = h('div', { class: `question ${photo || vpath ? 'has-photo' : ''}` },
    h('header', { class: 'q-head' },
      h('div', { class: 'q-meta' },
        h('span', { class: 'muted q-count' }, `Vraag ${i + 1} van ${state.questions.length}`),
        q.fastest_count && q.kind !== 'schatting' && h('span', { class: 'fast-badge' }, `⚡ Alleen de ${q.fastest_count} snelsten krijgen een punt`),
      ),
      h('div', { class: 'q-status' },
        h('span', { class: 'answered', id: 'answered' }, answeredText()),
        h('div', { class: 'timer', id: 'timer', role: 'timer' }, ''),
      ),
    ),
    h('div', { class: 'q-body' },
      photo && photoBox(q, photo),
      vpath && videoSlot(vpath),
      h('div', { class: 'q-main' },
        h('h2', { class: 'q-text' }, q.text),
        // Spotify alleen op de tv: speler in beeld, of alleen geluid (ook voor oude "afgedekt"-vragen)
        q.media_url && !['alleen_geluid', 'verbergen'].includes(q.media_mode) && !intro && mediaSlot(q.media_url, 'tonen'),
        q.kind === 'meerkeuze' && h('div', { class: 'options' }, options),
      ),
    ),
    h('footer', { class: 'q-foot' },
      h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
      proefEdit(),
      q.rate_tree && h('p', { class: 'rate-hint' }, '★ Geef deze boom ook een cijfer op je telefoon'),
      intro && h('button', {
        class: 'btn btn-ghost intro-again', onclick: () => playMedia(q.media_url, { seconds: q.media_seconds, start: q.media_start || 0 }),
      }, `♪ Nog een keer (${q.media_seconds} s)`),
      q.audio_path && h('button', {
        class: 'btn btn-ghost intro-again', onclick: () => playClip(q.audio_path, Boolean(q.audio_reverse)),
      }, q.audio_reverse ? '⏪ Nog een keer' : '🔊 Nog een keer'),
      h('button', { class: 'btn btn-gold btn-lg btn-arrow', id: 'next-btn', onclick: next, 'aria-label': isLast ? 'Einde vragenronde' : 'Volgende vraag', title: isLast ? 'Einde vragenronde' : 'Volgende vraag' }, '▶'),
    ),
  );

  mount(stage('screen-plain', bgLayer(i, Boolean(photo)),
    safeFx(() => snowLayer({ cls: 'snow q-snow', density: 28000, speed: 0.6, alpha: 0.55 })),  // dunne sneeuw achter de vraag
    view, q.kind === 'meerkeuze' && safeFx(frostLayer)));  // ijsbloemen alleen bij meerkeuze
  fitQuestion();
  updateTimer();

  const startedAt = state.game.question_started_at;
  armScare(q);
  answerAsTestPlayers(state.game, q, () => state.game.status === 'question'
    && state.game.current_question_id === q.id && state.game.question_started_at === startedAt
    && secondsLeft(state.game, q) > 0);
}

/** Schrik voor deze vraag klaarzetten (of een oude annuleren). */
function armScare(q) {
  const startedAt = state.game.question_started_at;
  if (!q.scare_after) return scheduleScare(state.game, q);
  const still = () => state.game.status === 'question'
    && state.game.current_question_id === q.id && state.game.question_started_at === startedAt;
  if (q.scare_path) scareUrlFor(q).then((url) => scheduleScare(state.game, q, still, url));
  else scheduleScare(state.game, q, still);
}

/** Schrikvraag: alleen de tekst ("Kijk goed…"), alsof er een vraag komt. */
function renderScareQuestion(q, i) {
  const photo = state.game.photo_url;
  const view = h('div', { class: `question scare-q ${photo ? 'has-photo' : ''}` },
    h('header', { class: 'q-head' },
      h('div', { class: 'q-meta' },
        h('span', { class: 'muted q-count' }, `Vraag ${i + 1} van ${state.questions.length}`),
      ),
    ),
    h('div', { class: 'q-body' },
      photo && h('div', { class: 'photo' }, h('img', { src: photo, alt: '' })),
      h('div', { class: 'q-main scare-main' }, h('h2', { class: 'q-text scare-text' }, q.scare_text || 'Kijk goed…')),
    ),
    h('footer', { class: 'q-foot' },
      h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
      proefEdit(),
      h('button', { class: 'btn btn-gold btn-lg btn-arrow', id: 'next-btn', onclick: next, 'aria-label': 'Volgende vraag', title: 'Volgende vraag' }, '▶'),
    ),
  );
  mount(stage('screen-plain', bgLayer(i, Boolean(photo)), view));
  armScare(q);
  // Na de schrik de echte vraag tonen
  const startedAt = state.game.question_started_at;
  const end = new Date(startedAt).getTime() + ((q.scare_after || 0) + SCARE_SECONDS) * 1000;
  clearTimeout(state.scareTimer);
  state.scareTimer = setTimeout(() => {
    if (state.game.status === 'question' && state.game.current_question_id === q.id && state.game.question_started_at === startedAt) render();
  }, Math.max(0, end - serverNow()) + 50);
}

/** Foto voor het pauzescherm "De antwoorden" (Beheer → 031); wordt vooraf geladen. */
function pausePhotoFrom(st) {
  const p = { path: st?.pause_photo_path || null, url: null };
  if (p.path) {
    sb.storage.from('fotos').createSignedUrl(p.path, SIGNED_URL_SECONDS).then(({ data }) => {
      if (!data?.signedUrl) return;
      p.url = data.signedUrl;
      const img = new Image(); img.src = p.url; img.decode?.().catch(() => {});
      if (state.game?.status === 'answers' && !state.game.current_question_id) render();  // scherm stond er al
    }).catch(() => {});
  }
  return p;
}

function renderAnswersIntro() {
  const photo = state.pausePhoto?.url;
  const content = h('div', { class: 'stack' },
    h('h1', { class: 'title' }, 'De antwoorden'),
    h('p', { class: 'lead' }, 'Alle vragen nog een keer, nu met het goede antwoord.'),
    photo ? h('div', { class: 'pause-photo' }, h('img', { src: photo, alt: '' })) : null,
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-ghost btn-lg', onclick: previous }, '◀ Terug naar de laatste vraag'),
      h('button', { class: 'btn btn-gold btn-lg btn-arrow', onclick: next, 'aria-label': 'Toon de antwoorden', title: 'Toon de antwoorden' }, '▶'),
    ),
  );
  mount(stage('screen-hero', heroLayout(content), cornerMenu()));
  // Antwoorden (en antwoordmuziek/-filmpjes) opnieuw ophalen: misschien is er in beheer
  // nog iets aangepast nadat de quiz is geopend. Spelers alvast laden, zodat ze bij de tik starten.
  loadKeys().then(preloadDeck).catch(() => {});
  setTimeout(refreshPlayers, 500);
}

// ---------------------------------------------------------------- eindstand en mooiste boom

/** Alle rijen ophalen (Supabase geeft er standaard maximaal 1000 per keer). */
async function fetchAll(build) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

async function loadResults() {
  const g = state.game;
  const [answers, keys, overrides] = await Promise.all([
    fetchAll(() => sb.from('answers').select('player_id, question_id, choice, text_answer, number_answer, rating, answered_at')
      .eq('game_id', g.id).order('id')),
    fetchAll(() => sb.from('question_answers').select('*').order('question_id')),
    fetchAll(() => sb.from('overrides').select('question_id, normalized, correct').eq('game_id', g.id).order('normalized')),
  ]);
  await loadPlayers();
  return { answers, keys: new Map(keys.map((k) => [k.question_id, k])), overrides };
}

function loadingScreen(text) {
  mount(stage('screen-plain', h('div', { class: 'center stack', style: { height: '100%', display: 'flex' } }, h('p', { class: 'lead muted' }, text))));
}

async function renderScoreboard() {
  const status = state.game.status;
  loadingScreen('Eindstand berekenen…');
  let info = { rows: [], pending: [], winners: [] };
  try {
    const r = await loadResults();
    const board = scoreboard(state.players, state.questions, r.keys, r.answers, r.overrides);
    const tbValues = new Map(state.tiebreaks
      .filter((q) => r.keys.get(q.id)?.correct_value != null)
      .map((q) => [q.id, r.keys.get(q.id).correct_value]));
    info = finalRanking(board, state.game.tiebreak_done || [], tbValues, r.answers, state.tiebreaks.length > 0);
  } catch (e) {
    toast(errorText(e));
  }
  if (state.game.status !== status) return;
  state.finalInfo = info;

  const tb = nextTiebreak();
  const needsSchifting = info.pending.length > 0 && tb;
  bgMusic(needsSchifting ? null : state.music?.end);
  // Definitief? Dan de winnaars doorgeven aan de telefoons (die gaan groen knipperen).
  // Grap (Beheer → Grap bij de uitslag): alleen meesturen als de kolom bestaat (027), anders mislukt de hele update.
  const winners = needsSchifting ? null : info.winners;
  const upd = { winners };
  if (state.prank !== undefined) upd.prank = Boolean(winners) && state.prank;
  // Eigen score op elke telefoon (029): naam, punten en plaats van iedereen, pas als de uitslag vaststaat
  if ('ranking' in state.game) upd.ranking = winners ? info.rows.map((r) => ({ name: r.name, score: r.points, place: r.place })) : null;
  if (Object.keys(upd).some((k) => JSON.stringify(upd[k] ?? null) !== JSON.stringify(state.game[k] ?? null))) {
    sb.from('games').update(upd).eq('id', state.game.id).then(({ error }) => { if (!error) Object.assign(state.game, upd); });
  }

  const pts = (n) => `${n} ${n === 1 ? 'punt' : 'punten'}`;
  const winnerNames = new Set(info.winners.map((w) => w.name));
  // Schiftingsvraag nodig: alleen wie bovenaan staat (plek 1 t/m 3, met iedereen die gelijk staat); anders de rest van de top 10
  const rest = needsSchifting
    ? info.rows.filter((r) => r.place <= 3).slice(0, 12)
    : info.rows.filter((r) => !winnerNames.has(r.name) && r.place <= 10).slice(0, 8);
  const restList = rest.length > 0 && h('ol', {
    class: `ranks ${rest.length > 4 ? 'ranks-two' : ''} ${needsSchifting ? '' : 'ranks-small'}`,
    style: rest.length > 4 ? { gridTemplateRows: `repeat(${Math.ceil(rest.length / 2)}, minmax(0, auto))` } : null,
  }, rest.map((row) => h('li', { class: `rank ${needsSchifting && info.pending.includes(row.name) ? 'rank-tied' : ''}` },
    h('span', { class: 'rank-place' }, `${row.place}`),
    h('span', { class: 'rank-name' }, row.name),
    h('span', { class: 'rank-points' }, pts(row.points)),
  )));

  let main;
  if (!info.rows.length) {
    main = h('p', { class: 'lead muted' }, 'Er hebben geen spelers meegedaan.');
  } else if (needsSchifting) {
    main = h('div', { class: 'stack' },
      h('p', { class: 'tie-banner' }, '⚖️ Gelijke stand in de top 3! Schiftingsvraag voor: ', h('strong', {}, info.pending.join(', '))),
      restList,
    );
  } else {
    main = h('div', { class: 'final-body' }, podium(info, pts), restList);
  }

  const footerNext = needsSchifting
    ? h('button', { class: 'btn btn-gold btn-lg', onclick: next }, 'Schiftingsvraag ▶')
    : hasTrees()
      ? h('button', { class: 'btn btn-gold btn-lg', onclick: next }, 'Mooiste kerstboom ▶')
      : h('button', { class: 'btn btn-ghost', onclick: () => { stopLive(); renderHome(state.game); } }, 'Menu');

  const view = h('div', { class: 'scoreboard' },
    h('header', { class: 'sb-head' },
      h('h1', { class: 'title' }, needsSchifting ? 'Eindstand – nog niet beslist' : 'Eindstand'),
      h('span', { class: 'muted' }, info.pending.length && !tb
        ? 'Nog steeds gelijk; er zijn geen schiftingsvragen meer.'
        : `${state.questions.length} vragen · ${state.players.length} spelers`),
    ),
    main,
    h('footer', { class: 'q-foot' },
      h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
      footerNext,
    ),
  );
  mount(stage('screen-plain', view));
}

/** Podium met de top 3 groot in beeld (2 – 1 – 3). Bij gelijke stand meerdere namen per plek. */
function podium(info, pts) {
  const rowsByPlace = new Map();
  for (const w of info.winners) {
    const row = info.rows.find((r) => r.name === w.name);
    if (!rowsByPlace.has(w.place)) rowsByPlace.set(w.place, []);
    rowsByPlace.get(w.place).push(row);
  }
  const places = [...rowsByPlace.keys()].sort((a, b) => a - b);
  const order = places.length === 3 ? [places[1], places[0], places[2]] : places;
  return h('div', { class: 'podium' }, order.map((place) => {
    const rows = rowsByPlace.get(place);
    return h('div', { class: `podium-step podium-${Math.min(place, 3)}` },
      h('div', { class: 'podium-place' }, place === 1 ? '🏆' : `${place}`),
      h('div', { class: 'podium-names' }, rows.map((r) => h('span', {}, r.name))),
      h('div', { class: 'podium-points' }, pts(rows[0].points)),
    );
  }));
}

// ---------------------------------------------------------------- tussenstand

async function renderInterim() {
  setTimeout(refreshPlayers, 500);
  const i = currentIndex();
  loadingScreen('Tussenstand berekenen…');
  let top = [];
  try {
    const r = await loadResults();
    top = interimTop(state.players, state.questions.slice(0, i + 1), r.keys, r.answers, 5);
  } catch (e) {
    toast(errorText(e));
  }
  if (state.game.status !== 'tussenstand') return;
  const max = Math.max(1, ...top.map((t) => t.points));
  const view = h('div', { class: 'scoreboard interim' },
    h('header', { class: 'sb-head' },
      h('h1', { class: 'title' }, 'Tussenstand'),
      h('span', { class: 'muted' }, `na ${i + 1} van ${state.questions.length} vragen · zonder namen`),
    ),
    h('ol', { class: 'interim-list' }, top.map((t) => h('li', { class: `interim-row ${t.place === 1 ? 'interim-first' : ''}` },
      h('span', { class: 'rank-place' }, `${t.place}`),
      h('span', { class: 'interim-bar' }, h('span', { style: { width: `${Math.max(4, (t.points / max) * 100)}%` } })),
      h('span', { class: 'rank-points' }, `${t.points} ${t.points === 1 ? 'punt' : 'punten'}`),
    ))),
    h('p', { class: 'muted small' }, 'Open vragen tellen hier met het automatische oordeel; de eindstand kan nog iets anders uitvallen.'),
    h('footer', { class: 'q-foot' },
      h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
      h('button', { class: 'btn btn-gold btn-lg btn-arrow', onclick: next, 'aria-label': 'Volgende vraag', title: 'Volgende vraag' }, '▶'),
    ),
  );
  mount(stage('screen-plain', view));
}

// ---------------------------------------------------------------- schiftingsvraag

function renderSchifting() {
  const g = state.game;
  const q = currentTiebreak();
  if (!q) return renderScoreboard();
  if (state.schiftingResult) return renderSchiftingResult(q);
  const names = g.tiebreak_names || [];

  const view = h('div', { class: 'question' },
    h('header', { class: 'q-head' },
      h('div', { class: 'q-meta' },
        h('span', { class: 'label' }, '⚖️ Schiftingsvraag'),
        h('span', { class: 'muted q-count' }, 'Gelijke stand in de top 3'),
      ),
      h('div', { class: 'q-status' },
        h('span', { class: 'answered', id: 'answered' }, answeredText()),
        h('div', { class: 'timer', id: 'timer', role: 'timer' }, ''),
      ),
    ),
    h('div', { class: 'q-body' },
      h('div', { class: 'q-main' },
        h('div', { class: 'chips tie-chips' }, names.map((n) => h('span', { class: 'chip chip-gold' }, n))),
        h('h2', { class: 'q-text' }, q.text),
        h('p', { class: 'q-hint' }, `✎ Alleen deze spelers vullen hun schatting in${q.unit ? ` (in ${q.unit})` : ''}. Wie het dichtst zit, wint.`),
      ),
    ),
    h('footer', { class: 'q-foot' },
      h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
      proefEdit(),
      h('button', { class: 'btn btn-gold btn-lg', id: 'next-btn', onclick: () => { state.schiftingResult = true; renderSchifting(); } }, 'Toon uitslag ▶'),
    ),
  );
  mount(stage('screen-plain', view));
  updateTimer();

  const ids = state.players.filter((p) => names.some((n) => n.toLowerCase() === p.name.toLowerCase())).map((p) => p.id);
  const startedAt = g.question_started_at;
  answerAsTestPlayers(g, q, () => state.game.status === 'schifting' && state.game.current_question_id === q.id
    && state.game.question_started_at === startedAt && secondsLeft(state.game, q) > 0, ids);
}

async function renderSchiftingResult(q) {
  const g = state.game;
  const [{ data: ans }, { data: key }] = await Promise.all([
    sb.from('answers').select('player_id, number_answer').eq('game_id', g.id).eq('question_id', q.id),
    sb.from('question_answers').select('correct_value').eq('question_id', q.id).maybeSingle(),
  ]);
  if (state.game.status !== 'schifting') return;
  const target = Number(key?.correct_value);
  const byId = new Map((ans || []).map((a) => [a.player_id, a.number_answer]));
  const list = (g.tiebreak_names || []).map((name) => {
    const p = state.players.find((x) => x.name.toLowerCase() === name.toLowerCase());
    const v = p ? byId.get(p.id) : null;
    return { name, v, d: v == null ? Infinity : Math.abs(Number(v) - target) };
  }).sort((a, b) => a.d - b.d);
  const unit = q.unit ? ` ${q.unit}` : '';

  const view = h('div', { class: 'question reveal' },
    h('header', { class: 'q-head' },
      h('div', { class: 'q-meta' }, h('span', { class: 'label' }, '⚖️ Schiftingsvraag'), h('span', { class: 'muted q-count' }, 'Uitslag')),
    ),
    h('div', { class: 'q-body' },
      h('div', { class: 'q-main' },
        h('h2', { class: 'q-text q-text-small' }, q.text),
        h('p', { class: 'correct-value' }, h('span', { class: 'mark mark-good' }, '✓'), ` ${formatNumber(target)}${unit}`),
        h('ol', { class: 'tie-results' }, list.map((x, k) => h('li', { class: k === 0 && x.d < Infinity ? 'tie-best' : '' },
          h('span', { class: 'rank-name' }, x.name),
          h('span', {}, x.v == null ? 'geen antwoord' : `${formatNumber(x.v)}${unit}`),
          h('span', { class: 'muted' }, x.d === Infinity ? '' : x.d === 0 ? 'precies goed!' : `${formatNumber(x.d)} ernaast`),
        ))),
      ),
    ),
    h('footer', { class: 'q-foot' },
      h('button', { class: 'btn btn-ghost', onclick: () => { state.schiftingResult = false; renderSchifting(); } }, '◀ Terug'),
      h('button', { class: 'btn btn-gold btn-lg', onclick: () => { playMusic(state.music?.end); next(); } }, 'Naar de eindstand ▶'),
    ),
  );
  mount(stage('screen-plain', view));
}

async function renderTree() {
  loadingScreen('Stemmen tellen…');
  let ranking = { ranked: [], tooFew: [] };
  const photos = new Map();
  try {
    const r = await loadResults();
    ranking = treeRanking(state.questions, r.keys, r.answers, state.game.min_votes);
    const paths = ranking.ranked.slice(0, 3).map((t) => t.question.photo_path).filter(Boolean);
    if (paths.length) {
      const { data } = await sb.storage.from('fotos').createSignedUrls(paths, SIGNED_URL_SECONDS);
      for (const row of data || []) if (row.signedUrl) photos.set(row.path, row.signedUrl);
    }
  } catch (e) {
    toast(errorText(e));
  }
  if (state.game.status !== 'tree') return;

  const [first, ...rest] = ranking.ranked;
  const stats = (t) => `gemiddeld ${formatNumber(Math.round(t.average * 10) / 10)} · ${t.votes} ${t.votes === 1 ? 'stem' : 'stemmen'}`;
  const photoOf = (t) => (t.question.photo_path ? photos.get(t.question.photo_path) : null);

  const footer = h('footer', { class: 'q-foot' },
    h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
    h('button', { class: 'btn btn-ghost', onclick: () => { stopLive(); renderHome(state.game); } }, 'Menu'),
  );

  if (!first) {
    mount(stage('screen-plain', h('div', { class: 'tree-final tree-empty' },
      h('div', { class: 'center stack', style: { display: 'flex', flex: '1' } },
        h('h1', { class: 'title' }, 'Mooiste kerstboom'),
        h('p', { class: 'lead' }, `Geen enkele boom heeft genoeg stemmen (minimaal ${state.game.min_votes}).`),
      ),
      footer,
    )));
    return;
  }

  const view = h('div', { class: 'tree-final' },
    h('div', { class: 'tree-main' },
      photoOf(first) && h('div', { class: 'tree-photo' }, h('img', { src: photoOf(first), alt: `Kerstboom van ${first.owner}` })),
      h('div', { class: 'tree-text' },
        h('p', { class: 'small-caps gold' }, '★ Mooiste kerstboom'),
        h('h1', { class: 'tree-owner' }, first.owner || 'Onbekend'),
        h('p', { class: 'tree-stats' }, stats(first)),
        rest.length > 0 && h('ol', { class: 'tree-runners', start: '2' }, rest.slice(0, 2).map((t, k) => h('li', { class: 'tree-runner' },
          h('span', { class: 'runner-place' }, `${k + 2}`),
          photoOf(t) ? h('img', { src: photoOf(t), alt: '' }) : h('span', { class: 'runner-noimg' }),
          h('span', { class: 'runner-text' }, h('strong', {}, t.owner || 'Onbekend'), h('span', { class: 'muted' }, stats(t))),
        ))),
      ),
    ),
    footer,
  );
  mount(stage('screen-plain', view));
}

// ---------------------------------------------------------------- antwoordenronde

async function loadReveal(qid) {
  const g = state.game;
  const [ans, key, ov] = await Promise.all([
    sb.from('answers').select('player_id, choice, text_answer, number_answer, answered_at').eq('game_id', g.id).eq('question_id', qid),
    sb.from('question_answers').select('*').eq('question_id', qid).maybeSingle(),
    sb.from('overrides').select('normalized, correct').eq('game_id', g.id).eq('question_id', qid),
  ]);
  const err = ans.error || key.error || ov.error;
  if (err) toast(errorText(err));
  state.reveal = {
    qid,
    answers: ans.data || [],
    key: key.data || null,
    overrides: new Map((ov.data || []).map((o) => [o.normalized, o.correct])),
  };
}

async function renderReveal() {
  const qid = state.game.current_question_id;
  if (state.reveal?.qid !== qid) {
    mount(stage('screen-plain', h('div', { class: 'center stack', style: { height: '100%' } }, h('p', { class: 'lead muted' }, 'Antwoorden laden…'))));
    await loadReveal(qid);
    if (state.game.current_question_id !== qid || state.game.status !== 'answers') return;
  }
  const i = currentIndex();
  const q = state.questions[i];
  if (!q) return renderAnswersIntro();
  const r = state.reveal;
  const vpath = r.key?.answer_video_path || (q.audio_reverse && isVideoClip(q) ? q.audio_path : null);
  const photo = vpath ? null : state.game.photo_url;
  const isLast = answerIndex(i + 1, 1) == null;

  let body;
  let winners;
  // Alleen de antwoordfoto/-filmpje tonen, zonder antwoordtekst (in beheer aangevinkt)
  const photoOnly = Boolean(r.key?.hide_answer_text && (photo || vpath) && q.kind !== 'schatting');
  if (!r.key) {
    winners = new Set();
    body = h('p', { class: 'lead muted' }, 'Bij deze vraag is nog geen goed antwoord ingevuld in beheer.');
  } else if (q.kind === 'meerkeuze') {
    winners = fastestWinners(q, choiceWinners(r.answers, r.key.correct_option), r.answers);
    body = photoOnly ? null : revealChoice(q, r.key.correct_option);
  } else if (q.kind === 'open') {
    const groups = judgeOpen(r.answers, r.key.correct_texts, r.overrides);
    winners = fastestWinners(q, new Set(groups.filter((g) => g.correct).flatMap((g) => g.playerIds)), r.answers);
    body = revealOpen(q, r.key, groups, photoOnly);
  } else {
    winners = estimateWinners(r.answers, r.key.correct_value);
    body = revealEstimate(q, r.key, r.answers, winners);
  }

  const n = state.players.length;
  if (q.fastest_count && r.key && q.kind !== 'schatting') {
    const names = new Map(state.players.map((p) => [p.id, p.name]));
    const order = r.answers.filter((a) => winners.has(a.player_id))
      .sort((a, b) => new Date(a.answered_at) - new Date(b.answered_at)).map((a) => names.get(a.player_id)).filter(Boolean);
    body = [body, h('p', { class: 'fast-list' }, `⚡ Punt voor de ${q.fastest_count} snelsten: `,
      order.length ? order.join(' · ') : 'niemand had het goed')];
  }
  const mediaLink = r.key?.answer_media_url || null;  // alleen het nummer dat bij het antwoord is ingevuld
  // Vlucht over de kaart (antwoorden zijn plaatsen): alleen de kaart, zonder de antwoorden ernaast;
  // bij een fout gewoon de antwoorden zonder kaart
  // Staan bij het antwoord plaatsen (flight_places, net zoveel als antwoorden), dan zijn de antwoorden namen:
  // de tv vliegt langs die plaatsen en toont bij aankomst de naam van het goede antwoord groot.
  const places = Array.isArray(r.key?.flight_places) && r.key.flight_places.length === q.options?.length ? r.key.flight_places : null;
  const who = places && r.key.correct_option != null ? { name: q.options[r.key.correct_option], idx: r.key.correct_option } : null;
  const flight = r.key?.answer_reveal_effect === 'vlucht' && q.kind === 'meerkeuze' && !vpath ? safeFx(() => flightMap(places || q.options, who), null) : null;
  if (flight && Array.isArray(body)) body[0] = null;
  else if (flight) body = null;
  const view = h('div', { class: `question reveal reveal-${q.kind} ${flight ? 'has-flight' : photo || vpath ? 'has-photo' : q.kind === 'open' ? 'reveal-center' : ''} ${photoOnly ? 'photo-only' : ''}` },
    h('header', { class: 'q-head' },
      h('div', { class: 'q-meta' },
        h('span', { class: 'muted q-count' }, `Antwoord ${i + 1} van ${state.questions.length}`),
      ),
      h('div', { class: 'q-status' },
        h('span', { class: 'score-pill' }, `✓ ${winners.size} van ${n} ${n === 1 ? 'speler' : 'spelers'} goed`),
      ),
    ),
    h('div', { class: 'q-body' },
      flight || (photo && answerPhotoBox(q, r.key, photo)),
      vpath && videoSlot(vpath),
      h('div', { class: 'q-main' },
        h('h2', { class: 'q-text q-text-small' }, q.text),
        body,
      ),
    ),
    h('footer', { class: 'q-foot' },
      h('button', { class: 'btn btn-ghost', onclick: previous }, '◀ Vorige'),
      proefEdit(),
      mediaLink && !r.key?.answer_media_hidden && mediaSlot(mediaLink, 'tonen', 'media-foot'),
      clipFor('answers', q) && h('button', {
        class: 'btn btn-ghost intro-again', onclick: () => playClip(q.audio_path, false),
      }, '▶ Vooruit afspelen'),
      h('button', { class: 'btn btn-gold btn-lg btn-arrow', onclick: () => { if (isLast && !state.endVideo) playMusic(state.music?.end); next(); }, 'aria-label': isLast ? 'Einde antwoordenronde' : 'Volgende antwoord', title: isLast ? 'Einde antwoordenronde' : 'Volgende antwoord' }, '▶'),
    ),
  );
  mount(stage('screen-plain', bgLayer(i, Boolean(photo)), view));
  fitQuestion();
  safeFx(shineCorrect);
}

/**
 * Vraag en antwoorden kleiner maken als ze niet in het vak passen (lange vraag met
 * vier lange antwoorden naast een foto); anders valt de tekst boven en onder weg.
 */
function fitQuestion() {
  const run = () => {
    const main = document.querySelector('.stage .q-main');
    if (!main) return;
    const els = [...main.querySelectorAll('.q-text, .option')];
    els.forEach((el) => { el.style.fontSize = ''; });
    const base = els.map((el) => parseFloat(getComputedStyle(el).fontSize));
    for (let scale = 0.95; main.scrollHeight > main.clientHeight + 1 && scale >= 0.5; scale -= 0.05) {
      els.forEach((el, k) => { el.style.fontSize = `${base[k] * scale}px`; });
    }
  };
  run();
  requestAnimationFrame(run);
  document.fonts?.ready.then(run);
}
window.addEventListener('resize', () => fitQuestion());

function revealChoice(q, correct) {
  return h('div', { class: 'options' }, (q.options || []).map((text, k) => {
    const ok = k === correct;
    return h('div', { class: `option opt-${LETTERS[k].toLowerCase()} ${ok ? 'is-correct' : 'is-wrong'}` },
      h('span', { class: 'letter', 'aria-hidden': 'true' }, LETTERS[k]),
      h('span', { class: 'option-text' }, h('span', { class: 'sr-only' }, `${LETTERS[k]}: `), text),
      ok && h('span', { class: 'mark mark-good', 'aria-label': 'goed' }, '✓'),
    );
  }));
}

function revealOpen(q, key, groups, hideCard = false) {
  // De ingezonden antwoorden staan niet op de tv: die beoordeelt de quizmaster op de afstandsbediening (#afstand).
  return h('div', { class: 'open-answer' },
    !hideCard && h('div', { class: 'answer-card' },
      h('span', { class: 'mark mark-good', 'aria-hidden': 'true' }, '✓'),
      h('span', { class: 'answer-card-text' }, (key.correct_texts || [])[0] || ''),
    ),
  );
}

/** Afstandsbediening heeft een antwoord goed/fout gezet: de omzettingen opnieuw ophalen en het scherm bijwerken. */
async function reloadOverrides() {
  const r = state.reveal;
  if (state.game?.status !== 'answers' || !r) return;
  const { data, error } = await sb.from('overrides').select('normalized, correct').eq('game_id', state.game.id).eq('question_id', r.qid);
  if (error || state.reveal !== r || state.game.status !== 'answers') return;
  r.overrides = new Map((data || []).map((o) => [o.normalized, o.correct]));
  renderReveal();
}

const fmt = formatNumber;

function revealEstimate(q, key, answers, winners) {
  const unit = q.unit ? ` ${q.unit}` : '';
  const target = Number(key.correct_value);
  const names = new Map(state.players.map((p) => [p.id, p.name]));
  const est = answers.filter((a) => a.number_answer != null).map((a) => ({ id: a.player_id, v: Number(a.number_answer) }));
  const winnerList = est.filter((e) => winners.has(e.id)).sort((a, b) => Math.abs(a.v - target) - Math.abs(b.v - target));

  return h('div', { class: 'reveal-estimate' },
    h('p', { class: 'correct-value' }, h('span', { class: 'mark mark-good' }, '✓'), ` ${fmt(target)}${unit}`),
    numberLine(est, target, winners),
    h('div', { class: 'winners' },
      h('span', { class: 'muted' }, winnerList.length ? 'Punt voor:' : 'Niemand heeft een schatting ingestuurd.'),
      winnerList.map((w) => h('span', { class: 'chip chip-good' }, `✓ ${names.get(w.id) || '?'} · ${fmt(w.v)}`)),
    ),
  );
}

/** Getallenlijn als SVG: alle schattingen als stippen, de puntwinnaars in groen, het juiste antwoord in goud. */
function numberLine(est, target, winners) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 1000, H = 230, PAD = 40, AXIS = 170, R = 9;
  const values = [target, ...est.map((e) => e.v)];
  let min = Math.min(...values), max = Math.max(...values);
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  min -= span * 0.04; max += span * 0.04;
  const x = (v) => PAD + ((v - min) / (max - min)) * (W - 2 * PAD);

  const el = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'number-line', role: 'img', 'aria-label': `Getallenlijn met ${est.length} schattingen` });
  svg.append(el('line', { x1: PAD, x2: W - PAD, y1: AXIS, y2: AXIS, class: 'nl-axis' }));

  // stippen stapelen als ze (bijna) op dezelfde plek vallen
  const stacks = new Map();
  const sorted = [...est].sort((a, b) => Number(winners.has(a.id)) - Number(winners.has(b.id)));
  for (const e of sorted) {
    const bucket = Math.round(x(e.v) / (R * 2));
    const level = stacks.get(bucket) || 0;
    stacks.set(bucket, level + 1);
    const cy = AXIS - R - 4 - level * (R * 2 + 2);
    if (cy < R) continue;
    svg.append(el('circle', { cx: x(e.v), cy, r: R, class: winners.has(e.id) ? 'nl-dot nl-win' : 'nl-dot' }));
  }

  const tx = x(target);
  svg.append(el('line', { x1: tx, x2: tx, y1: 8, y2: AXIS + 12, class: 'nl-target' }));
  const label = (v, cls, anchor) => el('text', { x: x(v), y: AXIS + 42, class: cls, 'text-anchor': anchor }, fmt(v));
  const lo = Math.min(...est.map((e) => e.v), target);
  const hi = Math.max(...est.map((e) => e.v), target);
  if (lo !== target) svg.append(label(lo, 'nl-label', 'start'));
  if (hi !== target) svg.append(label(hi, 'nl-label', 'end'));
  svg.append(label(target, 'nl-label nl-label-target', 'middle'));
  return svg;
}

// ---------------------------------------------------------------- live bijwerken

function answeredText() {
  const total = state.game?.status === 'schifting' ? (state.game.tiebreak_names || []).length : state.players.length;
  return `${state.answered} van ${total} geantwoord`;
}

function updateCounts() {
  const g = state.game;
  if (g.status === 'lobby') {
    const c = document.getElementById('players-count');
    const chips = document.getElementById('player-chips');
    if (c) c.textContent = playersCountText();
    if (chips) fitChips();
  }
  const a = document.getElementById('answered');
  if (a) a.textContent = answeredText();
  updateTimer();
}

function updateTimer() {
  const g = state.game;
  if (!g || !['question', 'schifting'].includes(g.status)) return;
  const q = g.status === 'schifting' ? currentTiebreak() : state.questions[currentIndex()];
  const left = Math.max(0, Math.ceil(secondsLeft(g, q)));
  const timer = document.getElementById('timer');
  if (timer) {
    timer.textContent = left > 0 ? String(left) : 'Tijd is om';
    timer.classList.toggle('timer-done', left <= 0);
    timer.classList.toggle('timer-low', left > 0 && left <= 5);
  }
  const total = g.status === 'schifting' ? (g.tiebreak_names || []).length : state.players.length;
  const everyone = total > 0 && state.answered >= total;
  // Proefmodus (testspelers): altijd meteen door kunnen naar het volgende scherm
  const proef = testPlayers(g.id).length > 0;
  const btn = document.getElementById('next-btn');
  if (btn) btn.disabled = state.busy || !(left <= 0 || everyone || proef);
  // Effecten pas ná de knop, elk met een veiligheidsnet: een fout in een effect mag de bediening nooit blokkeren.
  // IJsbloemen groeien in de laatste 10 seconden vanuit de hoeken (stoppen als iedereen al heeft geantwoord)
  safeFx(() => {
    const frost = document.querySelector('.stage .frost');
    if (!frost) return;
    const f = everyone ? 0 : Math.max(0, Math.min(1, (FROST_SECS - secondsLeft(g, q)) / FROST_SECS));
    frost.style.setProperty('--frost', (Number.isFinite(f) ? f : 0).toFixed(3));
  });
  // Iedereen heeft geantwoord: één keer per vraag een gouden fonkeling met sterrenstof-tingeling
  const key = `${g.status}:${g.status === 'schifting' ? g.tiebreak_index ?? '' : g.current_question_id}`;
  if (everyone && state.everyoneFor !== key) { state.everyoneFor = key; safeFx(celebrateAnswered); }
}

/**
 * Veiligheidsnet voor effecten: voert `make` uit; gaat er iets mis, dan valt alleen dat effect weg
 * (er komt `fallback` voor in de plaats) en werkt de quiz gewoon door.
 */
function safeFx(make, fallback = null) {
  try { return make() ?? fallback; } catch (e) { console.warn('Effect overgeslagen:', e); return fallback; }
}

/** B&S met fonkelingen; lukt dat niet, dan gewoon B&S zonder fonkelingen. */
function withSparkles(el) {
  return safeFx(() => sparkleBs(el), el);
}

// ---------------------------------------------------------------- effecten op het vraag- en antwoordscherm

/** IJsbloemen: vertakte ijskristallen in de vier hoeken; zichtbaar naar mate --frost (0–1) oploopt. */
const FROST_SECS = 15;  // ijsbloemen groeien in de laatste 15 seconden

function frostLayer() {
  const c = h('canvas', { class: 'frost', 'aria-hidden': 'true' });
  let tries = 0;
  const draw = () => {
    if (!c.isConnected) { if (tries++ < 120) requestAnimationFrame(draw); return; }
    const W = c.clientWidth, H = c.clientHeight;
    if (!W || !H) return;
    const art = frostArt(W, H);
    c.width = art.width; c.height = art.height;
    const ctx = c.getContext('2d');
    // elke vraag net anders: willekeurig gespiegeld
    const fx = Math.random() < 0.5, fy = Math.random() < 0.5;
    ctx.setTransform(fx ? -1 : 1, 0, 0, fy ? -1 : 1, fx ? art.width : 0, fy ? art.height : 0);
    ctx.drawImage(art, 0, 0);
  };
  requestAnimationFrame(draw);
  return c;
}

/**
 * De ijsbloemen zelf, één keer getekend en daarna hergebruikt. Eerder werden ze bij elke
 * meerkeuzevraag opnieuw getekend (tienduizenden lijntjes, elk met een eigen gloed); op de tablet
 * hield dat het scherm seconden vast, zodat de tv achterliep op de telefoons.
 * Nu: lijntjes zonder gloed op een los vel, en de gloed één keer over het geheel.
 */
let frostCache = null;  // { key, canvas }
function frostArt(W, H) {
  const d = Math.min(window.devicePixelRatio || 1, 2);
  const key = `${W}x${H}@${d}`;
  if (frostCache?.key === key) return frostCache.canvas;
  const make = () => { const k = document.createElement('canvas'); k.width = Math.round(W * d); k.height = Math.round(H * d); return k; };
  const out = make(), lines = make();
  const o = out.getContext('2d'), l = lines.getContext('2d');
  o.setTransform(d, 0, 0, d, 0, 0); l.setTransform(d, 0, 0, d, 0, 0);
  l.lineCap = 'round';
  const R = Math.min(W, H) * 0.5;
  const branch = (x, y, ang, len, w, depth) => {
    if (depth > 4 || len < 4) return;
    const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
    l.lineWidth = w; l.strokeStyle = `rgba(235, 245, 255, ${0.5 - depth * 0.07})`;
    l.beginPath(); l.moveTo(x, y); l.lineTo(x2, y2); l.stroke();
    const n = 3 + Math.floor(Math.random() * 3);
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1), bx = x + (x2 - x) * t, by = y + (y2 - y) * t, bl = len * (0.38 - t * 0.18) * (0.7 + Math.random() * 0.5);
      branch(bx, by, ang - 1.05 + (Math.random() - 0.5) * 0.2, bl, w * 0.62, depth + 1);
      branch(bx, by, ang + 1.05 + (Math.random() - 0.5) * 0.2, bl, w * 0.62, depth + 1);
    }
    branch(x2, y2, ang + (Math.random() - 0.5) * 0.4, len * 0.5, w * 0.7, depth + 1);
  };
  for (const [cx, cy, a0] of [[0, 0, 0], [W, 0, Math.PI / 2], [W, H, Math.PI], [0, H, Math.PI * 1.5]]) {
    // ijswaas in de hoek
    const g = o.createRadialGradient(cx, cy, 0, cx, cy, R * 0.9);
    g.addColorStop(0, 'rgba(225, 238, 255, .32)'); g.addColorStop(1, 'rgba(225, 238, 255, 0)');
    o.fillStyle = g; o.fillRect(0, 0, W, H);
    for (let k = 0; k < 9; k++) {
      const ang = a0 + 0.08 + (k / 8) * (Math.PI / 2 - 0.16) + (Math.random() - 0.5) * 0.15;
      branch(cx, cy, ang, R * (0.45 + Math.random() * 0.35), 2.6, 0);
    }
  }
  // langs de randen: waas en kristallen die naar het midden groeien
  for (const [x0, y0, x1, y1, ang] of [[0, 0, W, 0, Math.PI / 2], [0, H, W, H, -Math.PI / 2], [0, 0, 0, H, 0], [W, 0, W, H, Math.PI]]) {
    const len = x0 === x1 ? W : H;
    const g = o.createLinearGradient(x0 === x1 ? x0 : 0, y0 === y1 ? y0 : 0, x0 === x1 ? (x0 ? W - len * 0.3 : len * 0.3) : 0, y0 === y1 ? (y0 ? H - len * 0.3 : len * 0.3) : 0);
    g.addColorStop(0, 'rgba(225, 238, 255, .22)'); g.addColorStop(1, 'rgba(225, 238, 255, 0)');
    o.fillStyle = g; o.fillRect(0, 0, W, H);
    const n = Math.round(Math.hypot(x1 - x0, y1 - y0) / (R * 0.32));
    for (let k = 1; k < n; k++) {
      const t = (k + (Math.random() - 0.5) * 0.6) / n;
      branch(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, ang + (Math.random() - 0.5) * 0.7, R * (0.22 + Math.random() * 0.3), 2.2, 0);
    }
  }
  // gloed: één keer over alle lijntjes samen
  o.setTransform(1, 0, 0, 1, 0, 0);
  o.shadowColor = 'rgba(190, 220, 255, .8)'; o.shadowBlur = 4;
  o.drawImage(lines, 0, 0);
  o.shadowBlur = 0;
  frostCache = { key, canvas: out };
  return out;
}

/** IJsbloemen alvast tekenen als er rust is (wachtruimte, uitleg, tussenstand), zodat een meerkeuzevraag meteen verschijnt. */
function warmFrost() {
  const g = state.game;
  if (!g || (g.status === 'question' && g.current_question_id)) return;  // niet midden in een vraag
  const st = document.querySelector('.stage');
  if (st?.clientWidth && st.clientHeight) safeFx(() => frostArt(st.clientWidth, st.clientHeight));
}

/** Gouden fonkelingen (lensflitsen) rond een element, gespreid over een paar seconden. */
function sparkleAround(el, { count = 10, spread = 1500, size = 64, pad = 0.15 } = {}) {
  const st = el?.closest('.stage');
  if (!st || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const sr = st.getBoundingClientRect(), r = el.getBoundingClientRect();
  const box = h('div', { class: 'fx-sparkles', 'aria-hidden': 'true', style: { fontSize: `${size}px` } });
  st.append(box);
  for (let k = 0; k < count; k++) {
    setTimeout(() => {
      if (!box.isConnected) return;
      const f = document.createElement('span');
      f.className = 'bs-flare';
      const x = r.left - sr.left + (-pad + Math.random() * (1 + 2 * pad)) * r.width;
      const y = r.top - sr.top + (-pad + Math.random() * (1 + 2 * pad)) * r.height;
      f.style.left = `${x}px`; f.style.top = `${y}px`;
      f.style.setProperty('--s', (0.5 + Math.random() * 0.8).toFixed(2));
      f.style.setProperty('--r', `${Math.round(Math.random() * 40)}deg`);
      f.style.animationDuration = `${(1.1 + Math.random() * 0.9).toFixed(2)}s`;
      f.addEventListener('animationend', () => f.remove());
      box.append(f);
    }, (k / count) * spread + Math.random() * 150);
  }
  setTimeout(() => box.remove(), spread + 2600);
}

/** Iedereen heeft geantwoord: gouden lichtveeg over het scherm, fonkelingen bij de teller en zacht sterrenstof-tingeling. */
function celebrateAnswered() {
  const st = document.querySelector('.stage');
  if (!st || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const sweep = h('div', { class: 'gold-sweep', 'aria-hidden': 'true' });
  sweep.addEventListener('animationend', () => sweep.remove());
  st.append(sweep);
  const status = st.querySelector('.q-status');
  if (status) sparkleAround(status, { count: 9, spread: 1200, size: 70, pad: 0.25 });
  const btn = st.querySelector('#next-btn');
  if (btn) sparkleAround(btn, { count: 4, spread: 1000, size: 56, pad: 0.3 });
  try {
    const ac = fxAudio();
    const play = () => { if (ac?.state === 'running') stardust(ac, ac.destination, ac.currentTime + 0.05, { gain: 3 }); };
    if (ac?.state === 'running') play(); else ac?.resume?.().then(play).catch(() => {});
  } catch { /* geen geluid */ }
}

/** Antwoordscherm: het goede antwoord krijgt een gouden glans en er fonkelt sterrenstof omheen. */
function shineCorrect() {
  const el = document.querySelector('.stage .option.is-correct, .stage .answer-card, .stage .correct-value');
  if (!el) return;
  setTimeout(() => {
    if (!el.isConnected) return;
    el.classList.add('gold-shine');
    sparkleAround(el, { count: 12, spread: 2600, size: 72, pad: 0.08 });
  }, 500);
}

// ---------------------------------------------------------------- opmaak

/** 16:9-podium; op een iPad komen er zwarte randen omheen. */
function stage(kind, ...children) {
  return h('div', { class: 'tv-frame' }, h('main', { class: `stage ${kind}` }, children));
}

function heroLayout(...children) {
  return [h('div', { class: 'hero-bg', 'aria-hidden': 'true' }), poleStar(), h('div', { class: 'hero-content' }, children)];
}

/** Fonkelende poolster precies op de grote ster in de sfeerfoto (glans, kruisstralen en schuine stralen die los van elkaar ademen). */
function poleStar() {
  return h('div', { class: 'polestar', 'aria-hidden': 'true' },
    h('div', { class: 'ps-glow' }),
    h('div', { class: 'ps-cross' }, h('i', { class: 'ps-ray' }), h('i', { class: 'ps-ray v' })),
    h('div', { class: 'ps-diag' }, h('i', { class: 'ps-ray d1' }), h('i', { class: 'ps-ray d2' })),
    h('div', { class: 'ps-flash' }));
}

// ---------------------------------------------------------------- achtergrondmuziek

/**
 * Muziek bij de start en het einde: kleine Spotify-spelers buiten het podium,
 * zodat de muziek doorspeelt terwijl de schermen wisselen. Er staat er steeds
 * hoogstens één in beeld; de andere is gepauzeerd.
 */
const musicPlayers = new Map(); // link → loopingSpotifyPlayer

function musicPlayer(link) {
  if (!link) return null;
  let p = musicPlayers.get(link);
  if (!p) {
    p = loopingSpotifyPlayer(link);
    if (!p) return null;
    musicPlayers.set(link, p);
    document.body.append(p.el);
  }
  return p;
}

/** Laat de speler voor `link` zien (null = geen muziek); andere spelers pauzeren. */
function bgMusic(link) {
  musicPlayer(link);
  for (const [l, p] of musicPlayers) {
    const on = l === link;
    p.el.classList.toggle('bg-music-on', on);
    if (!on) p.pause();
  }
}

/** Start muziek direct vanuit een tik (anders houdt de browser het tegen). */
function playMusic(link) {
  const p = musicPlayer(link);
  if (p) p.play();
}

/**
 * Spotify-spelers die al lang bestaan en nu niet spelen, vernieuwen (op een rustig moment).
 * Een speler die lang heeft stilgestaan, reageert soms niet meer tot je de pagina ververst.
 */
function refreshPlayers() {
  for (const p of deck.values()) p.refreshIfOld?.();
  for (const p of musicPlayers.values()) p.refreshIfOld?.();
}

/** Spelers alvast laden, zodat ze bij een tik meteen kunnen starten. */
function preloadMusic() {
  // Start en aftellen meteen; de eindmuziek pas bij de antwoorden (zie syncPlayers)
  if (previewId) return;
  musicPlayer(state.music?.start);
  musicPlayer(state.music?.countdown);
}

// ---------------------------------------------------------------- voorbeeld (vanuit beheer)

/**
 * Voorbeeld van een vraag zoals de tv hem toont, zonder spel en zonder spelers:
 * er wordt niets opgeslagen. Met een balk bovenin om te bladeren, het antwoord
 * te bekijken en de telefoonweergave ernaast te zetten.
 */
const preview = { list: [], index: 0, mode: 'vraag', phone: false, keys: new Map() };

async function startPreview(id) {
  preview.list = [...state.questions, ...state.tiebreaks];
  preview.index = Math.max(0, preview.list.findIndex((q) => q.id === id));
  preview.mode = previewMode;
  const { data } = await sb.from('question_answers').select('*');
  preview.keys = new Map((data || []).map((k) => [k.question_id, k]));
  state.keys = preview.keys;
  preloadDeck();
  state.players = [];
  clearInterval(state.tick);
  state.tick = setInterval(updateTimer, 250);
  // Muziek en filmpje van de eerste vraag meteen starten (de tik op 👁 Voorbeeld telt als tik)
  const first = preview.list[preview.index];
  const fm = preview.mode === 'antwoord' ? 'answers' : 'question';
  const link = first && !first.tiebreak ? mediaLinkFor(fm, first) : null;
  if (link) playMedia(link, { seconds: introSeconds(fm, first), start: mediaStartFor(fm, first) });
  const vp = first && !first.tiebreak ? videoPathFor(fm, first) : null;
  if (vp) playVideo(vp);
  const clip = first && !first.tiebreak ? clipFor(fm, first) : null;
  if (clip) playClip(clip.path, clip.reverse);
  await showPreview();
}

async function showPreview() {
  try {
    await showPreviewInner();
  } catch (e) {
    console.error(e);
    toast(`Dit voorbeeld kon niet worden getoond: ${errorText(e)}`);
    previewChrome(preview.list[preview.index] || {});
  }
}

async function showPreviewInner() {
  const q = preview.list[preview.index];
  if (!q) return;
  setTimeout(syncPlayers, 1500);  // spelers voor deze en de volgende vraag; oude opruimen
  history.replaceState(null, '', `#tv?voorbeeld=${q.id}`);
  const answers = preview.mode === 'antwoord' && !q.tiebreak;
  const path = (answers && preview.keys.get(q.id)?.answer_photo_path) || q.photo_path;
  let photoUrl = null;
  if (path) {
    const { data } = await sb.storage.from('fotos').createSignedUrl(path, 60 * 60);
    photoUrl = data?.signedUrl || null;
  }
  state.game = {
    id: 'voorbeeld',
    status: q.tiebreak ? 'schifting' : answers ? 'answers' : 'question',
    current_question_id: q.id,
    question_started_at: new Date(Date.now()).toISOString(),
    photo_url: photoUrl,
    tiebreak_names: q.tiebreak ? ['Speler 1', 'Speler 2'] : null,
    tiebreak_done: [],
    winners: null,
  };
  state.answered = 0;
  state.schiftingResult = false;
  if (answers) {
    state.reveal = { qid: q.id, answers: [], key: preview.keys.get(q.id) || null, overrides: new Map() };
    await renderReveal();
  } else if (q.tiebreak) {
    renderSchifting();
  } else {
    renderQuestion();
  }
  previewChrome(q);
}

/** Knoppen van het spel vervangen door de voorbeeldbalk (niets mag het spel aansturen). */
function previewChrome(q) {
  const foot = document.querySelector('.q-foot');
  if (foot) foot.replaceChildren();
  document.querySelectorAll('#answered, .score-pill').forEach((el) => el.remove());
  const showPhone = preview.phone && !q.tiebreak && preview.mode === 'vraag';
  document.body.classList.add('pv-on');
  document.body.classList.toggle('pv-with-phone', showPhone);
  document.getElementById('preview-bar')?.remove();
  const n = preview.list.length;
  const previewMedia = () => {
    const t = preview.list[preview.index];
    const mode = preview.mode === 'antwoord' ? 'answers' : 'question';
    state.answerShownFor = null;
    const link = t && !t.tiebreak ? mediaLinkFor(mode, t) : null;
    if (link) playMedia(link, { seconds: introSeconds(mode, t), start: mediaStartFor(mode, t) }); else stopMedia();
    const vp = t && !t.tiebreak ? videoPathFor(preview.mode === 'antwoord' ? 'answers' : 'question', t) : null;
    if (vp) playVideo(vp); else stopVideos();
    const clip = t && !t.tiebreak ? clipFor(mode, t) : null;
    if (clip) playClip(clip.path, clip.reverse); else stopClip();
  };
  const go = (d) => { preview.index = (preview.index + d + n) % n; previewMedia(); showPreview(); };
  const normal = state.questions.length;
  const count = q.tiebreak ? `Schifting ${preview.index - normal + 1}/${state.tiebreaks.length}` : `Vraag ${preview.index + 1}/${normal}`;
  const setMode = (m) => { preview.mode = m; previewMedia(); showPreview(); };
  const bar = h('div', { id: 'preview-bar', class: 'preview-bar' },
    h('strong', { title: 'Er wordt niets opgeslagen' }, '👁 Voorbeeld'),
    h('button', { class: 'pv-btn', onclick: () => go(-1), 'aria-label': 'Vorige vraag' }, '◀'),
    h('span', { class: 'pv-count' }, count),
    h('button', { class: 'pv-btn', onclick: () => go(1), 'aria-label': 'Volgende vraag' }, '▶'),
    !q.tiebreak && h('span', { class: 'pv-seg' },
      h('button', { class: 'pv-btn', 'aria-pressed': String(preview.mode === 'vraag'), onclick: () => setMode('vraag') }, 'Vraag'),
      h('button', { class: 'pv-btn', 'aria-pressed': String(preview.mode === 'antwoord'), onclick: () => setMode('antwoord') }, 'Antwoord'),
    ),
    h('button', { class: 'pv-btn', 'aria-pressed': String(preview.phone), onclick: () => { preview.phone = !preview.phone; showPreview(); } }, '📱 Telefoon'),
    h('button', { class: 'pv-btn', onclick: () => { preview.phone = false; startQuestion(q); } }, '↻ Timer'),
    h('a', {
      class: 'pv-btn', title: 'Deze vraag bewerken; na Opslaan kom je hier terug',
      href: editLink(q.id, `#tv?voorbeeld=${q.id}${preview.mode === 'antwoord' && !q.tiebreak ? '&modus=antwoord' : ''}`),
    }, '✏️ Bewerken'),
    h('a', { class: 'pv-btn pv-close', href: '#beheer' }, '✕ Sluiten'),
  );
  document.body.append(bar);

  document.getElementById('preview-phone')?.remove();
  if (showPhone) {
    document.body.append(h('div', { id: 'preview-phone', class: 'preview-phone' },
      h('iframe', { src: `${location.pathname}#speler?voorbeeld=${q.id}`, title: 'Telefoon-voorbeeld' })));
  }
}

/** Timer (en telefoon) opnieuw laten beginnen. */
function startQuestion() { showPreview(); }

// ---------------------------------------------------------------- muziek bij vraag en antwoord

/**
 * Alle Spotify-spelers van de vragen en antwoorden worden bij het openen van een
 * spel alvast (onzichtbaar) geladen. Een tik op "Volgende vraag" e.d. start dan
 * meteen het nummer van het volgende scherm. Op het scherm staat een vak
 * (.media-slot); de speler wordt daar precies overheen gelegd, zodat hij niet
 * opnieuw hoeft te laden (en de muziek doorloopt).
 */
const deck = new Map(); // link → deckPlayer
let deckBox = null;

/** Vragen en spelinstellingen opnieuw ophalen (misschien is er in beheer iets aangepast sinds het inloggen). */
async function reloadQuestions() {
  try {
    const { data: st } = await sb.from('settings').select('*').eq('id', 1).maybeSingle();
    if (st) {
      state.music = { start: st.start_music || null, end: st.end_music || null, countdown: st.countdown_music || null, pause: st.pause_music || null };
      state.countdownSecs = st.countdown_seconds || 0;
      state.countdownStart = st.countdown_music_start || 0;
      state.countdownBpm = st.countdown_bpm || 0;
      state.endVideo = st.end_video_path ? { path: st.end_video_path, end: st.end_video_end || null } : null;
      state.prank = 'prank_enabled' in st ? Boolean(st.prank_enabled) : undefined;
      state.egg = eggFrom(st);
      state.pausePhoto = pausePhotoFrom(st);
      preloadMusic();
    }
  } catch { /* oude instellingen houden */ }
  try {
    const all = await fetchQuestions();
    state.questions = all.filter((q) => !q.tiebreak);
    state.tiebreaks = all.filter((q) => q.tiebreak);
    prepareScareAudio(state.questions);
  } catch { /* oude lijst houden */ }
}

async function loadKeys() {
  const { data } = await sb.from('question_answers').select('*');
  state.keys = new Map((data || []).map((k) => [k.question_id, k]));
}

function mediaLinkFor(status, q) {
  if (!q) return null;
  if (status === 'answers') return state.keys?.get(q.id)?.answer_media_url || null;
  if (status === 'question') return q.media_url || null;
  return null;
}

function deckFor(link) {
  if (!link) return null;
  let p = deck.get(link);
  if (!p) {
    p = deckPlayer(link);
    if (!p) return null;
    if (!deckBox) { deckBox = h('div', { id: 'media-deck', 'aria-hidden': 'true' }); document.body.append(deckBox); }
    deck.set(link, p);
    deckBox.append(p.el);
  }
  return p;
}

/** Filmpjes en geluidsfragmenten alvast laden, en de Spotify-spelers die nu en straks nodig zijn. */
function preloadDeck() {
  preloadVideos();
  for (const q of state.questions) if (q.audio_path) loadClip(q.audio_path);
  syncPlayers();
}

/**
 * Spotify-nummers die nu of op het volgende scherm nodig zijn. Alleen die spelers blijven geladen:
 * elke Spotify-speler is een kleine Spotify-website met een eigen verbinding, en met tientallen
 * tegelijk reageerde Spotify op de tablet soms niet (of te laat) op "speel af".
 */
function neededDeckLinks() {
  const links = new Set();
  const add = (status, q) => { const l = mediaLinkFor(status, q); if (l) links.add(l); };
  if (previewId) {
    for (const k of [preview.index, preview.index + 1]) {
      const q = preview.list[k];
      if (q && !q.tiebreak) { add('question', q); add('answers', q); }
    }
    return links;
  }
  const g = state.game;
  if (!g) return links;
  const qs = state.questions;
  const i = currentIndex();
  if (g.status === 'answers') {
    if (i >= 0) add('answers', qs[i]);
    add('answers', qs[i + 1]);  // volgend antwoord (of het eerste na "De antwoorden")
  } else if (g.status === 'question' || g.status === 'tussenstand' || g.status === 'lobby') {
    if (g.status === 'question' && i >= 0) add('question', qs[i]);
    add('question', qs[i + 1]);  // volgende vraag (of de eerste, vanuit wachtruimte, uitleg en aftellen)
    if (i + 1 >= qs.length - 1) add('answers', qs[0]);  // na de laatste vraag: het eerste antwoord
  }
  if (activeLink) links.add(activeLink);
  return links;
}

let activeLink = null;  // het nummer dat de app als laatste liet spelen

/** Nodige spelers alvast laden, de rest opruimen (behalve een speler die nog speelt). */
function syncPlayers() {
  const need = neededDeckLinks();
  for (const l of need) deckFor(l);
  for (const [l, p] of deck) {
    if (need.has(l) || p.isBusy?.()) continue;
    p.destroy?.();
    deck.delete(l);
  }
  // Muziek van start, aftellen en einde: alleen laden waar die past
  const g = state.game;
  const st = g?.status;
  const early = !g || st === 'lobby' || (st === 'question' && !g.current_question_id);
  const late = st === 'answers' || st === 'final' || st === 'schifting' || st === 'tree';
  const keepMusic = new Set([
    early && state.music?.start, early && state.music?.countdown,
    late && state.music?.end,
    (st === 'question' || st === 'tussenstand' || st === 'answers') && state.music?.pause,
  ].filter(Boolean));
  if (previewId) return;
  for (const l of keepMusic) musicPlayer(l);
  for (const [l, p] of musicPlayers) {
    if (keepMusic.has(l) || p.isPlaying?.() || p.el.classList.contains('bg-music-on')) continue;
    p.destroy?.();
    musicPlayers.delete(l);
  }
}

function playMedia(link, opts = {}) {
  activeLink = link;
  for (const [l, p] of deck) if (l !== link) p.pause();
  deckFor(link)?.play(opts);
}

/** Intro raden: hoeveel seconden van het nummer bij deze vraag (alleen tijdens de vraag). */
const introSeconds = (status, q) => (status === 'question' && q?.media_seconds) || null;

/** Beginpunt (seconden) van het nummer bij de vraag of bij het antwoord (beheer). */
const mediaStartFor = (status, q) => (status === 'answers' ? state.keys?.get(q?.id)?.answer_media_start : q?.media_start) || 0;

function stopMedia() {
  for (const p of deck.values()) p.pause();
}

/** Vak voor de speler op het scherm. Afgedekt: eigen ▶/⏸-knop, speler onzichtbaar. */
function mediaSlot(link, mode, extraClass = '') {
  const covered = mode === 'verbergen';
  const slot = h('div', { class: `media-slot ${covered ? 'media-covered' : ''} ${extraClass}`, 'data-link': link, 'data-covered': String(covered) });
  if (covered) {
    const p = deckFor(link);
    const btn = h('button', { type: 'button', class: 'music-play', 'aria-label': 'Afspelen', onclick: () => p?.toggle() }, '▶');
    const wrap = h('div', { class: 'music-wrap' },
      h('div', { class: 'music-cover' },
        h('span', { class: 'music-bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
        h('span', { class: 'music-cover-text' }, 'Luister goed…'),
        btn));
    p?.onChange((playing) => {
      btn.textContent = playing ? '⏸' : '▶';
      btn.setAttribute('aria-label', playing ? 'Pauzeren' : 'Afspelen');
      wrap.classList.toggle('is-playing', playing);
    });
    slot.append(wrap);
  }
  requestAnimationFrame(placeDeck);
  return slot;
}

/** Leg de speler van het zichtbare vak over dat vak; de rest buiten beeld. */
function placeDeck() {
  const slot = document.querySelector('.media-slot');
  const showLink = slot && slot.dataset.covered !== 'true' ? slot.dataset.link : null;
  const r = showLink ? slot.getBoundingClientRect() : null;
  for (const [l, p] of deck) {
    const on = l === showLink && r && r.width > 0;
    p.el.classList.toggle('deck-show', Boolean(on));
    if (on) Object.assign(p.el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    else Object.assign(p.el.style, { left: '', top: '', width: '', height: '' });
  }
}
window.addEventListener('resize', () => requestAnimationFrame(placeDeck));
document.addEventListener('fullscreenchange', () => setTimeout(placeDeck, 300));
setInterval(placeDeck, 1000);

// ---------------------------------------------------------------- geluidsfragment (ook achterstevoren)

/**
 * Eigen geluidsfragment bij een vraag (beheer). De tv laadt en decodeert het vooraf en kan
 * het achterstevoren afspelen (bij de vraag) en vooruit (bij het antwoord). Alleen op de tv.
 */
const clips = new Map();   // pad → { ready: Promise<{ fwd, rev }> }
let clipCtx = null;
let clipSrc = null;

function clipFor(status, q) {
  if (!q?.audio_path) return null;
  if (status === 'question') return { path: q.audio_path, reverse: Boolean(q.audio_reverse) };
  // Bij het antwoord vooruit, tenzij er dan een filmpje speelt (anders klinkt het dubbel)
  if (status === 'answers' && q.audio_reverse && !videoPathFor('answers', q)) return { path: q.audio_path, reverse: false };
  return null;
}

function clipContext() {
  if (!clipCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    clipCtx = new AC();
  }
  return clipCtx;
}

function loadClip(path) {
  let c = clips.get(path);
  if (c) return c;
  const ctx = clipContext();
  if (!ctx) return null;
  c = {
    ready: sb.storage.from('fotos').createSignedUrl(path, SIGNED_URL_SECONDS)
      .then(({ data }) => fetch(data.signedUrl))
      .then((r) => r.arrayBuffer())
      .then((ab) => new Promise((ok, fail) => ctx.decodeAudioData(ab, ok, fail)))
      .then((fwd) => {
        // omgekeerde kopie maken
        const rev = ctx.createBuffer(fwd.numberOfChannels, fwd.length, fwd.sampleRate);
        for (let ch = 0; ch < fwd.numberOfChannels; ch++) {
          const src = fwd.getChannelData(ch);
          const dst = rev.getChannelData(ch);
          for (let i = 0, n = src.length; i < n; i++) dst[i] = src[n - 1 - i];
        }
        return { fwd, rev };
      }),
  };
  c.ready.catch(() => clips.delete(path));  // mislukt: later opnieuw proberen
  clips.set(path, c);
  return c;
}

/** Afspelen; moet binnen een tik worden aangeroepen (dan mag de browser geluid maken). Eventueel een stuk: { start, end } in seconden. */
function playClip(path, reverse, { start = 0, end = null } = {}) {
  const ctx = clipContext();
  if (!ctx) return;
  stopClip();
  if (ctx.state === 'suspended') ctx.resume();   // binnen de tik: geluid vrijgeven
  const c = loadClip(path);
  const token = {};
  clipSrc = token;
  c?.ready.then(({ fwd, rev }) => {
    if (clipSrc !== token) return;                // intussen alweer gestopt of iets anders gestart
    const src = ctx.createBufferSource();
    src.buffer = reverse ? rev : fwd;
    // zacht in- en uitfaden: beginnen of stoppen midden in het geluid geeft anders een tik
    const gain = ctx.createGain();
    src.connect(gain); gain.connect(ctx.destination);
    token.gain = gain;
    src.onended = () => {
      if (clipSrc !== token) return;
      clipSrc = null;
      try { ctx.suspend(); } catch { /* */ }       // geluidskanaal weer dicht (laat Spotify ongestoord)
    };
    if (ctx.state === 'suspended') ctx.resume();
    const from = reverse ? 0 : Math.min(start || 0, Math.max(0, src.buffer.duration - 0.05));
    const len = !reverse && end && end > from ? Math.min(end, src.buffer.duration) - from : src.buffer.duration - from;
    const t0 = ctx.currentTime + 0.03;
    const fadeIn = from > 0 ? 0.06 : 0.015, fadeOut = Math.min(0.35, len / 4);
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(1, t0 + fadeIn);
    gain.gain.setValueAtTime(1, Math.max(t0 + fadeIn, t0 + len - fadeOut));
    gain.gain.linearRampToValueAtTime(0, t0 + len);
    src.start(t0, from, len);
    token.src = src;
  }).catch(() => toast('Het geluidsfragment kon niet worden geladen.'));
}

function stopClip() {
  const t = clipSrc;
  clipSrc = null;
  if (!t) return;
  const ctx = clipCtx;
  // kort uitfaden in plaats van hard afkappen (geen tik)
  try {
    if (t.gain && ctx && ctx.state === 'running') {
      const now = ctx.currentTime;
      t.gain.gain.cancelScheduledValues(now);
      t.gain.gain.setValueAtTime(t.gain.gain.value, now);
      t.gain.gain.linearRampToValueAtTime(0, now + 0.2);
      t.src?.stop(now + 0.22);
    } else t.src?.stop();
  } catch { try { t.src?.stop(); } catch { /* */ } }
  // geluidskanaal pas dicht na het uitfaden, en alleen als er intussen niets nieuws speelt
  setTimeout(() => { if (!clipSrc && clipCtx) { try { clipCtx.suspend(); } catch { /* */ } } }, 300);
}

// ---------------------------------------------------------------- foto langzaam onthullen

/**
 * Vraagfoto, eventueel met een onthul-effect: langzaam scherper, langzaam uitzoomen of
 * puzzelstukjes die wegvallen. Het effect loopt mee met de tijd van de vraag (ook na herladen).
 */
function photoBox(q, photo) {
  if (!q.reveal_effect || state.game.status !== 'question') return h('div', { class: 'photo' }, h('img', { src: photo, alt: '' }));
  const total = Math.max(4, (q.time_limit || 20) * 0.85);       // na 85% van de tijd helemaal zichtbaar
  const elapsed = Math.max(0, (serverNow() - new Date(state.game.question_started_at).getTime()) / 1000);
  return fxPhoto(q.reveal_effect, photo, total, elapsed, q.id);
}

/** Antwoordfoto langzaam onthullen (in beheer ingesteld): in een vaste tijd vanaf het moment dat het antwoord verschijnt. */
const ANSWER_REVEAL_SECONDS = 8;
function answerPhotoBox(q, key, photo) {
  const fx = key?.answer_reveal_effect;
  if (!fx || !key.answer_photo_path) return h('div', { class: 'photo' }, h('img', { src: photo, alt: '' }));
  const mark = `${q.id}|${state.game.id}`;
  if (state.answerShownFor !== mark) { state.answerShownFor = mark; state.answerShownAt = Date.now(); }
  const elapsed = (Date.now() - state.answerShownAt) / 1000;
  return fxPhoto(fx, photo, ANSWER_REVEAL_SECONDS, elapsed, `${q.id}-antwoord`);
}

/** Foto met onthul-effect: wazig → scherp, uitzoomen of puzzelstukjes die wegvallen. */
function fxPhoto(fx, photo, total, elapsed, seedText) {
  const img = h('img', { src: photo, alt: '' });
  // Lijst in de verhouding van de foto (zo blijft de hele foto in beeld); het vak eromheen is onzichtbaar.
  const frame = h('div', { class: 'fx-frame' }, img);
  const box = h('div', { class: `photo photo-fx fx-${fx}` }, frame);
  img.addEventListener('load', () => fitFxFrame(frame));
  requestAnimationFrame(() => fitFxFrame(frame));
  img.style.animationDuration = `${total}s`;
  img.style.animationDelay = `${-elapsed}s`;
  if (fx === 'puzzel') {
    const cols = 6; const rows = 4; const n = cols * rows;
    // vaste, maar door elkaar gegooide volgorde per vraag
    let seed = [...String(seedText)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
    const order = Array.from({ length: n }, (_, k) => k);
    for (let k = n - 1; k > 0; k--) { seed = (seed * 1103515245 + 12345) >>> 0; const j = seed % (k + 1); [order[k], order[j]] = [order[j], order[k]]; }
    const tiles = Array.from({ length: n }, (_, k) => {
      const at = ((order.indexOf(k) + 1) / n) * total;              // moment waarop dit stukje wegvalt
      return h('span', { class: 'fx-tile', style: { animationDelay: `${at - elapsed}s` } });
    });
    frame.append(h('div', { class: 'fx-tiles', 'aria-hidden': 'true', style: { gridTemplateColumns: `repeat(${cols}, 1fr)` } }, tiles));
  }
  return box;
}

/** De lijst zo groot mogelijk maken in het vak, in de verhouding van de foto. */
function fitFxFrame(frame) {
  const img = frame.querySelector('img');
  const box = frame.parentElement;
  if (!img?.naturalWidth || !box) return;
  const W = box.clientWidth; const H = box.clientHeight;
  if (!W || !H) return;
  const r = img.naturalWidth / img.naturalHeight;
  const w = W / H > r ? H * r : W;
  frame.style.width = `${Math.floor(w)}px`;
  frame.style.height = `${Math.floor(w / r)}px`;
}
window.addEventListener('resize', () => requestAnimationFrame(() => document.querySelectorAll('.fx-frame').forEach(fitFxFrame)));

// ---------------------------------------------------------------- filmpjes

/** Filmpjes vooraf geladen (pad → <video>), zodat ze binnen de tik op "Volgende" kunnen starten. */
const videos = new Map();
let videoBox = null;

/** Is het geluidsfragment eigenlijk een filmpje (bijv. uit de galerij)? */
const isVideoClip = (q) => /\.(mp4|webm)$/i.test(q?.audio_path || '');

function videoPathFor(status, q) {
  if (!q || q.scare_only) return null;
  // Bij het antwoord: het antwoordfilmpje, of anders het hele filmpje dat bij de vraag achterstevoren klonk.
  if (status === 'answers') return state.keys?.get(q.id)?.answer_video_path || (q.audio_reverse && isVideoClip(q) ? q.audio_path : null);
  if (status === 'question') return q.video_path || null;
  return null;
}

function videoFor(path) {
  if (!path) return null;
  let v = videos.get(path);
  if (!v) {
    if (!videoBox) { videoBox = h('div', { id: 'video-deck' }); document.body.append(videoBox); }
    const el = h('video', { class: 'deck-video', playsinline: true, controls: true, preload: 'auto', 'data-path': path });
    v = { el, url: null, ready: null };
    v.ready = sb.storage.from('fotos').createSignedUrl(path, SIGNED_URL_SECONDS).then(({ data }) => {
      v.url = data?.signedUrl || null;
      if (v.url) el.src = v.url;
      return v.url;
    }).catch(() => null);
    videos.set(path, v);
    videoBox.append(el);
  }
  return v;
}

async function videoUrlFor(path) {
  const v = videoFor(path);
  return v ? (v.url || await v.ready) : null;
}

function preloadVideos() {
  videoFor(state.endVideo?.path);
  for (const q of state.questions) {
    videoFor(q.video_path);
    videoFor(videoPathFor('answers', q));
  }
}

/** Starten met geluid (binnen een tik); lukt dat niet, dan zonder geluid (via de knop aanzetten). */
function playVideo(path) {
  for (const [p, v] of videos) if (p !== path) v.el.pause();
  const v = videoFor(path);
  if (!v) return;
  const el = v.el;
  el.muted = false;
  try { el.currentTime = 0; } catch { /* nog niet geladen */ }
  fadeOutAt(el, videoEndFor(path));
  const go = () => el.play()?.catch(() => { el.muted = true; el.play()?.catch(() => {}); });
  if (el.src) go(); else v.ready.then(go);
}

/** Ingesteld uitfaadmoment (seconden) van een filmpje bij de vraag of bij het antwoord. */
function videoEndFor(path) {
  if (state.endVideo && path === state.endVideo.path) return state.endVideo.end ? Number(state.endVideo.end) : null;
  const qs = [...(state.questions || []), ...(preview?.list || [])];
  const q = qs.find((x) => x.video_path === path);
  if (q?.video_end) return Number(q.video_end);
  for (const k of (state.keys?.values?.() || [])) if (k.answer_video_path === path && k.answer_video_end) return Number(k.answer_video_end);
  return null;
}

const VIDEO_FADE = 3;  // seconden uitfaden (geluid en beeld)
/** Filmpje vanaf `end - 3 s` zachter en donkerder laten worden en op `end` stoppen. */
function fadeOutAt(el, end) {
  clearInterval(el._fade);
  try { el.volume = 1; } catch { /* */ }
  el.style.filter = '';
  if (!end) return;
  el._fade = setInterval(() => {
    const left = end - el.currentTime;
    if (left > VIDEO_FADE) return;
    if (left <= 0) {
      el.pause();
      el.style.filter = 'brightness(0)';
      clearInterval(el._fade);
      return;
    }
    const k = left / VIDEO_FADE;
    try { el.volume = Math.max(0, Math.min(1, k * k)); } catch { /* volume niet regelbaar (iPad): alleen stoppen */ }
    el.style.filter = `brightness(${k.toFixed(3)})`;
  }, 50);
}

function stopVideos() {
  for (const v of videos.values()) v.el.pause();
}

/** Vak voor het filmpje (op de plek van de foto); het filmpje zelf wordt erboven gelegd. */
function videoSlot(path) {
  videoFor(path);
  requestAnimationFrame(placeVideos);
  return h('div', { class: 'photo video-slot', 'data-path': path });
}

function placeVideos() {
  const slot = document.querySelector('.video-slot');
  const r = slot ? slot.getBoundingClientRect() : null;
  for (const [p, v] of videos) {
    const on = slot && slot.dataset.path === p && r.width > 0;
    v.el.classList.toggle('video-show', Boolean(on));
    v.el.classList.toggle('video-full', Boolean(on && slot.classList.contains('end-film-slot')));
    if (on) Object.assign(v.el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    else Object.assign(v.el.style, { left: '', top: '', width: '', height: '' });
  }
}
window.addEventListener('resize', () => requestAnimationFrame(placeVideos));
document.addEventListener('fullscreenchange', () => setTimeout(placeVideos, 300));
setInterval(placeVideos, 1000);

// ---------------------------------------------------------------- achtergronden

/** Sfeerbeelden achter de vragen (assets/achtergronden), om en om. */
const BACKGROUNDS = ['kerstbal', 'slee', 'lantaarns', 'ski', 'woonkamer', 'bergen'];

/** Achtergrond voor vraag `i`; bij een vraag met foto extra gedempt. */
function bgLayer(i, withPhoto) {
  const name = BACKGROUNDS[((i % BACKGROUNDS.length) + BACKGROUNDS.length) % BACKGROUNDS.length];
  return h('div', {
    class: `q-bg ${withPhoto ? 'q-bg-soft' : ''}`,
    'aria-hidden': 'true',
    style: { backgroundImage: `url('assets/achtergronden/${name}.jpg')` },
  });
}

/** Link naar het bewerkformulier in beheer; na Opslaan (of Annuleren) terug naar `back`. */
const editLink = (id, back) => `#beheer?bewerk=${id}&terug=${encodeURIComponent(back)}`;

/** Proefmodus: knop om de vraag van dit scherm te bewerken; na Opslaan terug op dit scherm. */
function proefEdit() {
  const g = state.game;
  if (!g?.current_question_id || !testPlayers(g.id).length) return null;
  return h('a', {
    class: 'btn btn-ghost proef-edit', href: editLink(g.current_question_id, `#tv?spel=${g.id}`),
    title: 'Deze vraag bewerken; na Opslaan kom je terug op dit scherm',
  }, '✏️ Bewerken');
}

function cornerMenu() {
  const proef = state.game && testPlayers(state.game.id).length > 0;
  return h('div', { class: 'corner' },
    proef && h('button', {
      class: 'proef-badge', title: 'Proefmodus uitzetten',
      onclick: () => {
        if (!confirm('Proefmodus uitzetten? De testspelers blijven in dit spel, maar antwoorden niet meer.')) return;
        stopTestMode(state.game.id);
        render();
      },
    }, 'Proefmodus'),
    fullscreenButton(),
    h('button', { class: 'link', onclick: () => { stopLive(); renderHome(state.game); } }, 'Menu'),
  );
}
