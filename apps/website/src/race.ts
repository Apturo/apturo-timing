/**
 * The picture at the top of How it works: one finish line seen from above, and a different sport
 * crossing it each time round (a skier, a mountain bike, a kayak). The page has the skier drawn on
 * the line, so it's complete without this; here it moves, unless it's stopped, off screen, or the
 * person asks their device for less motion.
 */
const $ = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;
const button = $<HTMLButtonElement>('still'), clock = $<SVGTextElement>('clock'), line = $<SVGPathElement>('line');
const course = $<SVGSVGElement>('course'), sport = $<SVGTextElement>('sport'), trail = $<SVGPathElement>('trail'), mover = $<SVGGElement>('mover');
const flow = [...$<SVGGElement>('flow').children].map((e, i) => ({ e, from: Number(e.getAttribute('stroke-dashoffset')), speed: 110 + (i * 37) % 90 }));

/** Each scene's class in the drawing, its name, its finish time, and how far its moving part (paddle, poles, handlebar) turns. */
const SPORTS = [
  { id: 'snow', name: 'Ski slalom', minute: '10:42:', second: 13.482, turn: 10, beat: 5, at: '' },
  { id: 'dirt', name: 'Mountain biking', minute: '14:07:', second: 51.306, turn: 9, beat: 6, at: 'translate(34 0) ' },
  { id: 'water', name: 'Canoe slalom', minute: '16:35:', second: 28.825, turn: 38, beat: 7, at: '' },
] as const;

/** Where the finish line is in the drawing, and how fast they go (drawing units a second). */
const LINE_X = 960, SPEED = 400;
const total = trail.getTotalLength();
// Where along its path the line is (the path only ever heads right).
let lo = 0, hi = total;
while (hi - lo > 0.1) { const mid = (lo + hi) / 2; if (trail.getPointAtLength(mid).x < LINE_X) lo = mid; else hi = mid; }
const crossing = lo / SPEED, HOLD = 0.6, lap = total / SPEED + HOLD;

let shown = -1;
function draw(time: number): void {
  const n = Math.floor(time / lap) % SPORTS.length, s = SPORTS[n]!, t = time % lap;
  if (n !== shown) { shown = n; course.dataset.sport = s.id; sport.textContent = s.name; }
  const at = Math.min(total, t * SPEED), p = trail.getPointAtLength(at);
  const a = trail.getPointAtLength(Math.max(0, at - 24)), b = trail.getPointAtLength(Math.min(total, at + 24));
  mover.setAttribute('transform', `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI).toFixed(1)})`);
  mover.querySelector(`.${s.id} .swing`)!.setAttribute('transform', `${s.at}rotate(${(s.turn * Math.sin(t * s.beat)).toFixed(1)})`);
  trail.setAttribute('stroke-dasharray', `${at.toFixed(1)} ${total.toFixed(1)}`);
  if (s.id === 'water') for (const f of flow) f.e.setAttribute('stroke-dashoffset', (f.from - t * f.speed).toFixed(1));
  const since = t - crossing;
  // Tenths while it runs, then the time exactly as the timer gave it.
  clock.textContent = s.minute + (since < 0 ? (s.second + since).toFixed(1) : s.second.toFixed(3)).padStart(since < 0 ? 4 : 6, '0');
  // The line flashes as it's crossed.
  line.style.strokeWidth = String(6 + (playing && since >= 0 ? 16 * Math.max(0, 1 - since / 0.5) : 0));
}

let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches, seen = false, t = crossing, last = 0, frame = 0;
function tick(now: number): void {
  // At most 0.1 s a frame, so a tab left in the background carries on from where it was.
  t = (t + Math.min(0.1, Math.max(0, now - last) / 1000)) % (lap * SPORTS.length);
  last = now;
  draw(t);
  frame = requestAnimationFrame(tick);
}
function follow(): void {
  cancelAnimationFrame(frame);
  if (playing && seen) { last = performance.now(); frame = requestAnimationFrame(tick); }
  button.textContent = playing ? 'Pause' : 'Play';
}
draw(t);
button.hidden = false;
button.addEventListener('click', () => { playing = !playing; follow(); });
new IntersectionObserver((entries) => { seen = !!entries.at(-1)?.isIntersecting; if (seen && playing) t = 0; follow(); }).observe(course);
follow();

export {};
