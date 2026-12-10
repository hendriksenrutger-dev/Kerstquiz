// Afstandsbediening (#afstand): de telefoon van de quizmaster bedient de tv (tablet).
// Ingelogd als beheerder. Een tik zet "volgende" of "vorige" in remote_commands;
// de tv ziet dat direct en tikt zelf op zijn ▶- of ◀-knop.
import { sb, h, mount, toast, loginForm, errorText, fetchQuestions, liveSync } from './common.js?v=139';
import { judgeOpen } from './scoring.js?v=139';

const state = { game: null, questions: [], stop: null, judge: null };

export async function startRemote() {
  document.body.className = 'phone remote-page';
  const { data } = await sb.auth.getSession();
  if (!data.session || data.session.user?.is_anonymous) return renderLogin();
  await afterLogin();
}

function renderLogin(message) {
  mount(h('div', { class: 'phone-page' },
    h('div', { class: 'phone-body stack' },
      h('h1', { class: 'serif' }, 'Afstandsbediening'),
      h('p', { class: 'muted' }, 'Log in met je beheer-account.'),
      loginForm(afterLogin, message))));
}

async function afterLogin() {
  mount(h('div', { class: 'phone-page' }, h('p', { class: 'muted center' }, 'Laden…')));
  try {
    const all = await fetchQuestions();
    state.questions = all.filter((q) => !q.tiebreak);
    // het nieuwste spel dat nog loopt
    const { data, error } = await sb.from('games').select('*').neq('status', 'tree').order('created_at', { ascending: false }).limit(1);
    if (error) throw error;
    state.game = data?.[0] || null;
  } catch (e) {
    return renderLogin(errorText(e));
  }
  if (!state.game) return renderNoGame();
  render();
  state.stop?.();
  state.stop = liveSync(`afstand-${state.game.id}`,
    [{ event: '*', table: 'games', filter: `id=eq.${state.game.id}` }],
    (payload) => { if (payload.new?.id) { state.game = payload.new; updateStatus(); } },
    async () => {
      const { data } = await sb.from('games').select('*').eq('id', state.game.id).maybeSingle();
      if (data) { state.game = data; updateStatus(); }
    });
}

function renderNoGame() {
  mount(h('div', { class: 'phone-page' },
    h('div', { class: 'phone-body center stack' },
      h('p', { class: 'big' }, 'Er loopt nog geen quiz'),
      h('p', { class: 'muted' }, 'Tik op de tablet op "Start quiz" en daarna hier op Vernieuwen.'),
      h('button', { class: 'btn btn-gold btn-lg', onclick: afterLogin }, 'Vernieuwen'))));
}

function statusText() {
  const g = state.game;
  if (!g) return '';
  if (g.tv_screen === 'borrel') return 'Startscherm: Kerstborrel';
  const i = state.questions.findIndex((q) => q.id === g.current_question_id);
  const n = state.questions.length;
  switch (g.status) {
    case 'lobby':
      if (g.tv_screen === 'borrel') return 'Startscherm: Kerstborrel';
      if (g.tv_screen === 'quiz') return 'Startscherm: Kerstquiz';
      return 'tv_screen' in g ? 'Wachtruimte' : 'Welkom / wachtruimte';
    case 'question': return i >= 0 ? `Vraag ${i + 1} van ${n}` : 'Uitleg / aftellen';
    case 'tussenstand': return 'Tussenstand';
    case 'answers': return i >= 0 ? `Antwoord ${i + 1} van ${n}` : 'De antwoorden';
    case 'final': return 'Eindstand';
    case 'schifting': return 'Schiftingsvraag';
    case 'tree': return 'Mooiste kerstboom';
    default: return g.status;
  }
}

/** Heeft de huidige vraag iets om nog een keer af te spelen (intro raden of eigen geluid)? */
function canReplay() {
  const g = state.game;
  if (!g || g.status !== 'question') return false;
  const q = state.questions.find((x) => x.id === g.current_question_id);
  return Boolean(q && ((q.media_url && q.media_seconds) || q.audio_path));
}

/** Staat de tv op een welkomstscherm? Dan kan het geheim in de kerstbol. */
const onWelcome = () => Boolean(state.game?.tv_screen);
/** Staat de tv al op het eerste scherm (Kerstborrel)? Dan is de knop ernaartoe niet nodig. */
const onBorrel = () => state.game?.tv_screen === 'borrel';

function updateStatus() {
  const el = document.getElementById('remote-status');
  if (el) el.textContent = statusText();
  const egg = document.getElementById('remote-egg');
  if (egg) egg.hidden = !onWelcome();
  const home = document.getElementById('remote-home');
  if (home) home.hidden = onBorrel();
  refreshJudge();
  const r = document.getElementById('remote-replay');
  if (r) r.hidden = !canReplay();
}

async function send(action, btn) {
  btn.disabled = true;
  if (navigator.vibrate) { try { navigator.vibrate(30); } catch { /* */ } }
  const { error } = await sb.from('remote_commands').insert({ game_id: state.game.id, action });
  btn.disabled = false;
  if (error) toast(errorText(error));
}

function render() {
  const prev = h('button', { class: 'remote-btn remote-prev', 'aria-label': 'Vorige' }, '◀');
  const nxt = h('button', { class: 'remote-btn remote-next', 'aria-label': 'Volgende' }, '▶');
  const again = h('button', { class: 'remote-again', id: 'remote-replay', hidden: !canReplay() }, '♪ Nog een keer');
  const egg = h('button', { class: 'remote-again remote-egg', id: 'remote-egg', hidden: !onWelcome() }, '🔮 Geheim in de kerstbol');
  egg.addEventListener('click', () => send('egg', egg));
  const home = h('button', { class: 'remote-again remote-home', id: 'remote-home', hidden: onBorrel() }, '🎄 Naar het Kerstborrel-scherm');
  home.addEventListener('click', () => {
    // Tijdens of na de quiz even vragen: een vraag of antwoord staat dan niet meer op de tv (met ▶ terug)
    if (state.game.status !== 'lobby' && !confirm('Het Kerstborrel-scherm op de tv zetten? Met ▶ ga je terug naar waar de quiz was.')) return;
    send('home', home);
  });
  const judge = h('section', { class: 'rj', id: 'remote-judge', hidden: true });
  prev.addEventListener('click', () => send('prev', prev));
  nxt.addEventListener('click', () => send('next', nxt));
  again.addEventListener('click', () => send('replay', again));
  mount(h('div', { class: 'phone-page remote' },
    h('header', { class: 'remote-head' },
      h('span', { class: 'muted' }, `Kamercode ${state.game.code}`),
      h('button', { class: 'link', onclick: afterLogin }, 'Vernieuwen')),
    h('p', { class: 'remote-status', id: 'remote-status' }, statusText()),
    again,
    egg,
    h('div', { class: 'remote-buttons' }, nxt, prev),
    home,
    judge,  // ingezonden antwoorden onder de knoppen
    h('p', { class: 'muted small center' }, '▶ doet hetzelfde als de gouden knop op de tablet, ◀ hetzelfde als "Vorige". Op het startscherm start 🔮 het geheim in de kerstbol na 5 seconden (nog een keer tikken = niet starten of stoppen). 🎄 zet de tv terug op het eerste scherm (Kerstborrel).'),
  ));
  state.judge = null;
  refreshJudge();
}

// ---------------------------------------------------------------- ingezonden antwoorden beoordelen

/** Open vraag in de antwoordenronde? Dan de ingezonden antwoorden laden en tonen (tik = goed/fout omzetten). */
async function refreshJudge(force = false) {
  const el = document.getElementById('remote-judge');
  if (!el) return;
  const g = state.game;
  const q = g?.status === 'answers' ? state.questions.find((x) => x.id === g.current_question_id) : null;
  if (!q || q.kind !== 'open') { state.judge = null; el.hidden = true; el.replaceChildren(); return; }
  if (!force && state.judge?.qid === q.id) return;
  const qid = q.id;
  state.judge = { qid, loading: true };
  el.hidden = false;
  el.replaceChildren(h('p', { class: 'muted center' }, 'Antwoorden laden…'));
  const [ans, key, ov] = await Promise.all([
    sb.from('answers').select('player_id, text_answer').eq('game_id', g.id).eq('question_id', qid),
    sb.from('question_answers').select('correct_texts').eq('question_id', qid).maybeSingle(),
    sb.from('overrides').select('normalized, correct').eq('game_id', g.id).eq('question_id', qid),
  ]);
  if (state.judge?.qid !== qid) return;
  const err = ans.error || key.error || ov.error;
  if (err) { el.replaceChildren(h('p', { class: 'muted center' }, errorText(err))); return; }
  state.judge = {
    qid, q,
    answers: ans.data || [],
    correct: key.data?.correct_texts || [],
    overrides: new Map((ov.data || []).map((o) => [o.normalized, o.correct])),
  };
  drawJudge();
}

function drawJudge() {
  const el = document.getElementById('remote-judge');
  const j = state.judge;
  if (!el || !j?.q) return;
  const groups = judgeOpen(j.answers, j.correct, j.overrides);
  const good = groups.filter((g) => g.correct).reduce((n, g) => n + g.count, 0);
  el.replaceChildren(
    h('h2', { class: 'rj-title' }, 'Ingezonden antwoorden'),
    h('p', { class: 'rj-key' }, '✓ ', j.correct[0] || '(geen goed antwoord ingevuld)'),
    h('p', { class: 'muted small center' }, groups.length ? `${good} goed · tik op een antwoord om het goed of fout te rekenen` : 'Niemand heeft deze vraag beantwoord.'),
    h('div', { class: 'rj-list' }, groups.map((g) => h('button', {
      class: `rj-item ${g.correct ? 'rj-good' : 'rj-bad'} ${g.overridden ? 'rj-changed' : ''}`,
      'aria-pressed': String(g.correct),
      onclick: (e) => toggleGroup(g, e.currentTarget),
    },
      h('span', { class: 'rj-mark', 'aria-hidden': 'true' }, g.correct ? '✓' : '✗'),
      h('span', { class: 'rj-text' }, g.display),
      h('span', { class: 'rj-count' }, `×${g.count}`),
      h('span', { class: 'rj-reason' }, g.overridden ? 'door jou omgezet' : g.reasonText),
    ))),
  );
}

async function toggleGroup(g, btn) {
  const j = state.judge;
  btn.disabled = true;
  const value = !g.correct;
  // gelijk aan het automatische oordeel → omzetting weghalen
  const { error } = value === g.auto
    ? await sb.from('overrides').delete()
      .eq('game_id', state.game.id).eq('question_id', j.qid).eq('normalized', g.normalized)
    : await sb.from('overrides').upsert(
      { game_id: state.game.id, question_id: j.qid, normalized: g.normalized, correct: value },
      { onConflict: 'game_id,question_id,normalized' },
    );
  btn.disabled = false;
  if (error) return toast(errorText(error));
  if (state.judge !== j) return;
  if (value === g.auto) j.overrides.delete(g.normalized); else j.overrides.set(g.normalized, value);
  drawJudge();
  // de tv werkt zijn scherm bij ("✓ … spelers goed")
  const { error: e2 } = await sb.from('remote_commands').insert({ game_id: state.game.id, action: 'judged' });
  if (e2) toast('Opgeslagen, maar de tv kreeg geen seintje: ' + errorText(e2));
}
