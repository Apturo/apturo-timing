/**
 * The picture at the top of How it works, in the style of the film's opening: a kayak crosses the
 * finish line and the clock stops at the time the page then follows. The page has it drawn on the
 * line, so it's complete without this; here it moves, unless it's stopped, off screen, or the
 * person asks their device for less motion.
 */
const $ = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;
const button = $<HTMLButtonElement>('still'), clock = $<SVGTextElement>('clock'), line = $<SVGPathElement>('line');
const trail = $<SVGPathElement>('trail'), kayak = $<SVGGElement>('kayak'), paddle = $<SVGGElement>('paddle');
const flow = [...$<SVGGElement>('flow').children].map((e, i) => ({ e, from: Number(e.getAttribute('stroke-dashoffset')), speed: 110 + (i * 37) % 90 }));

/** Where the finish line is in the drawing, and how fast the kayak goes (drawing units a second). */
const LINE_X = 960, SPEED = 330;
const total = trail.getTotalLength();
// Where along its path the kayak meets the line (the path only ever heads right).
let lo = 0, hi = total;
while (hi - lo > 0.1) { const mid = (lo + hi) / 2; if (trail.getPointAtLength(mid).x < LINE_X) lo = mid; else hi = mid; }
const crossing = lo / SPEED, HOLD = 1.5, lap = total / SPEED + HOLD;

function draw(t: number): void {
  const at = Math.min(total, t * SPEED), p = trail.getPointAtLength(at);
  const a = trail.getPointAtLength(Math.max(0, at - 24)), b = trail.getPointAtLength(Math.min(total, at + 24));
  kayak.setAttribute('transform', `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI).toFixed(1)})`);
  paddle.setAttribute('transform', `rotate(${(38 * Math.sin(t * 7)).toFixed(1)})`);
  trail.setAttribute('stroke-dasharray', `${at.toFixed(1)} ${total.toFixed(1)}`);
  for (const f of flow) f.e.setAttribute('stroke-dashoffset', (f.from - t * f.speed).toFixed(1));
  const since = t - crossing;
  // Seconds of 16:35: tenths while it runs, then the time exactly as the ledger has it.
  clock.textContent = `16:35:${since < 0 ? (28.825 + since).toFixed(1) : '28.825'}`;
  // The line flashes as it's crossed.
  line.style.strokeWidth = String(6 + (playing && since >= 0 ? 16 * Math.max(0, 1 - since / 0.5) : 0));
}

let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches, seen = false, t = crossing, last = 0, frame = 0;
function tick(now: number): void {
  // At most 0.1 s a frame, so a tab left in the background carries on from where it was.
  t = (t + Math.min(0.1, Math.max(0, now - last) / 1000)) % lap;
  last = now;
  draw(t);
  frame = requestAnimationFrame(tick);
}
function follow(): void {
  cancelAnimationFrame(frame);
  if (playing && seen) { last = performance.now(); frame = requestAnimationFrame(tick); }
  button.textContent = playing ? 'Stop the picture moving' : 'Move the picture';
}
draw(t);
button.hidden = false;
button.addEventListener('click', () => { playing = !playing; follow(); });
new IntersectionObserver((entries) => { seen = !!entries.at(-1)?.isIntersecting; if (seen && playing) t = 0; follow(); }).observe(kayak.ownerSVGElement!);
follow();

export {};
