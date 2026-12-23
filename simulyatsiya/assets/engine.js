/* The exercise: step 1, choose the place; step 2, bring the needle in at the right angle and depth.
   Every decision is judged at once and counted. A simulation calls Simulation.start({...}):

   model, data   the anatomy model (models/*.js)
   view          the first look: center [x, y, z], width and height (mm) that must fit, turn/tilt limits
   zones         [{id, at: [x, y], size: [rx, ry] or box: [x0, y0, x1, y1], ok: true or why: 'text',
                   danger: {part: [x, y] of its label}, reach: mm of needle that go in after a wrong answer}];
                 millimetres on the skin, seen from the front
   right         said after the right zone
   labels        {layer: {part: [x, y] or [x, y, landmark]}} names shown in that layer (see names.js)
   floor         zones are drawn only on skin in front of this z (mm)
   syringe       see syringe.js
   technique     step 2: toward [x, y] (where the needle advances), tissue (see tissue.js), start {angle, depth},
                 fold (mm, optional), check({angle, depth, deep, place, fold}) → '' or what is wrong,
                 right, draw: true when blood is drawn (otherwise medicine is given) */
import { Stage } from './stage.js';

const PLACES = {
  teri: 'terining ichida', yog: "yog' qavatida", mushak: 'mushakda', suyak: 'suyakka tegdi', vena: 'vena ichida', arteriya: 'arteriyada',
};
const BLOOD = '#8e1022';

function start(config) {
  const $ = id => document.getElementById(id), show = (id, on) => { $(id).hidden = !on; };
  const { technique } = config, score = { ok: 0, bad: 0 };
  let step = 1, answered = false, miss;

  const stage = new Stage($('stage'), config, {
    zone: choose,
    miss() {
      $('stage').classList.add('missed');
      clearTimeout(miss);
      miss = setTimeout(() => $('stage').classList.remove('missed'), 2200);
    },
    needle: move,
    layer(name) { for (const button of $('layers').querySelectorAll('[data-layer]')) button.setAttribute('aria-pressed', button.dataset.layer === name); },
  });

  function judge(ok, text) {
    answered = true;
    score[ok ? 'ok' : 'bad']++;
    const total = score.ok + score.bad;
    $('score-ok').textContent = score.ok;
    $('score-bad').textContent = score.bad;
    $('score-pct').textContent = `${Math.round(score.ok / total * 100)}%`;
    const box = $('feedback'), words = document.createElement('span');
    box.className = `feedback ${ok ? 'ok' : 'bad'}`;
    words.append(Object.assign(document.createElement('strong'), { textContent: ok ? "To'g'ri! " : "Noto'g'ri. " }), text);
    box.replaceChildren(Object.assign(document.createElement('span'), { className: 'mark', textContent: ok ? '✓' : '✗', ariaHidden: 'true' }), words);
    show('feedback', true);
    const more = ok && step === 1 && !!technique;
    show('next', more);
    show('reset', true);
    $('reset').textContent = ok && step === 2 ? 'Yana mashq qilish' : 'Qayta urinish';
    $('reset').classList.toggle('btn-primary', !more);
    (more ? $('next') : $('reset')).focus({ preventScroll: true });
  }

  function mark() {                                   // the current step in the heading
    for (const n of [1, 2]) if (n === step) $(`step-${n}`).setAttribute('aria-current', 'step'); else $(`step-${n}`).removeAttribute('aria-current');
  }

  function quiet() {                                  // no answer on the screen, waiting for one
    answered = false;
    for (const id of ['feedback', 'next', 'reset']) show(id, false);
  }

  /* Step 1 */
  function choose(zone) {
    if (step !== 1 || answered) return;
    judge(!!zone.ok, zone.ok ? config.right : zone.why);
    stage.approach(zone, !!zone.ok);
  }

  /* Step 2 */
  function move({ angle, depth }) {
    if (step !== 2 || answered) return;
    const a = Math.min(90, Math.max(10, Math.round(angle))), most = Math.min(config.syringe.needle, stage.tissue.limit(a));
    const d = Math.min(most, Math.max(0, Math.round(depth * 2) / 2));
    $('angle').value = a; $('angle-now').textContent = `${a}°`;
    $('depth').value = d; $('depth-now').textContent = `${Math.round(d * 10) / 10} mm`.replace('.', ',');
    stage.pose({ angle: a, depth: d });
    const { place, deep } = stage.tissue.tip;
    $('tip').textContent = d ? `Igna uchi: ${PLACES[place]}, teridan ${Math.round(deep)} mm chuqurda` : 'Igna uchi: teri ustida';
    $('act').disabled = !d;
  }
  const slide = () => move({ angle: +$('angle').value, depth: +$('depth').value });

  function fold(on) {
    const { tissue } = stage;                         // made when step 2 opens for the first time
    if (!technique?.fold || !tissue) return;
    $('fold').setAttribute('aria-pressed', on);
    const from = tissue.fold, to = on ? technique.fold : 0;
    stage.moves.delete(stage.folding);
    if (from !== to) stage.animate(350, t => { stage.pinch(from + (to - from) * t); if (!answered) slide(); }, 'folding');
  }

  function begin() {
    step = 2;
    quiet();
    show('tech', true); show('task-1', false); show('task-2', true); show('hint', false);
    $('hint-toggle').setAttribute('aria-expanded', 'false');
    mark();
    if (technique.draw) band(true);
    stage.enter(technique.start);
    fold(false);
    move(technique.start);
    $('angle').focus({ preventScroll: true });
  }

  function act() {
    const { angle, depth } = stage.needle, { place, deep } = stage.tissue.tip;
    const wrong = technique.check({ angle, depth, deep, place, fold: $('fold').getAttribute('aria-pressed') === 'true' });
    judge(!wrong, wrong || technique.right);
    lock(true);
    const blood = place === 'vena' || place === 'arteriya';
    if (technique.draw) stage.act(wrong ? { from: 0, to: blood ? .2 : 0, color: BLOOD, spill: blood || deep > 6 ? 3.4 : 0, drop: BLOOD } : { from: 0, to: .75, color: BLOOD });
    else stage.act({ from: config.syringe.full, to: 0, spill: technique.tissue.width * (wrong ? .055 : .075), drop: wrong ? '#e0705a' : config.syringe.fluid });
  }

  function lock(on) { for (const id of ['angle', 'depth', 'act', 'fold']) $(id).disabled = on; }

  function reset() {
    const again = step === 2 && $('feedback').classList.contains('bad');
    quiet();
    lock(false);
    if (again) {                                      // the place is right already: only the needle is repeated
      stage.restart(technique.start);
      move(technique.start);
      $('angle').focus({ preventScroll: true });
      return;
    }
    step = 1;
    show('tech', false); show('task-1', true); show('task-2', false); show('hint', false);
    $('hint-toggle').setAttribute('aria-expanded', 'false');
    mark();
    fold(false);
    band(false);
    stage.leave();
  }

  function band(on) {
    $('band').setAttribute('aria-pressed', on);
    stage.band(on);
  }

  $('next').addEventListener('click', begin);
  $('reset').addEventListener('click', reset);
  $('act').addEventListener('click', act);
  for (const id of ['angle', 'depth']) $(id).addEventListener('input', slide);
  $('fold').addEventListener('click', () => fold($('fold').getAttribute('aria-pressed') !== 'true'));
  $('band').addEventListener('click', () => band($('band').getAttribute('aria-pressed') !== 'true'));
  $('layers').addEventListener('click', event => {
    const layer = event.target.closest('button')?.dataset.layer;
    if (layer) stage.show(layer);
  });
  $('hint-toggle').addEventListener('click', () => {
    show('hint', $('hint').hidden);
    $('hint-toggle').setAttribute('aria-expanded', !$('hint').hidden);
    for (const n of [1, 2]) show(`hint-${n}`, n === step);
  });

  show('band', !!stage.kinds.band);
  show('fold', !!technique?.fold);
  if (technique) { $('depth').max = config.syringe.needle; $('act').textContent = technique.action; }
  show('steps', !!technique);
  document.body.classList.add('ready');
  sizes();
}

/* The page around the frame makes it as tall as its content, and tells how tall the screen is,
   so that the stage and the controls fit on it (also on phones in landscape). */
function sizes() {
  const main = document.querySelector('.sim'), stage = document.getElementById('stage');
  const report = () => parent.postMessage({ type: 'sim-height', height: Math.ceil(main.getBoundingClientRect().bottom + window.scrollY) }, '*');
  window.addEventListener('message', ({ source, data }) => {
    if (source !== parent || data?.type !== 'sim-viewport') return;
    const screen = Number(data.height) || 0, top = Number(data.top) || 0;
    if (screen <= 0) return;
    const above = stage.getBoundingClientRect().top + window.scrollY;
    let room = screen - top - above - 24;
    if (room < screen * .55) room = screen - above - 24;     // a short screen: the page is scrolled to the frame first
    main.style.setProperty('--room', `${Math.round(Math.min(720, Math.max(280, room)))}px`);
    main.style.setProperty('--screen', `${Math.round(screen)}px`);
    report();
  });
  new ResizeObserver(report).observe(main);
  report();
}

export const Simulation = { start };
