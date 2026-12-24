/**
 * An archived event's race sheets: read-only, from what was saved when it was
 * archived (each boat's start, finish and elapsed time). Its impulses may be
 * gone, so nothing here replays them.
 */
import { archivedCopyAll, type ArchivedRun, type ArchivedSet, type ArchivedTime, type EventDetail } from '@apturo-timing/race-sheet';
import { esc } from './ui.js';

const KIND_TITLE = { primary: 'Main', backup: 'Backup', button: 'Manual (a button or a tap)', hand: 'Keyed in by hand' } as const;
const SOURCE: Record<string, string> = { backup: 'backup', button: 'manual', hand: 'keyed in' };

const cell = (t: ArchivedTime | null, empty = '') =>
  t ? `<td class="c k-${t.kind}" title="${KIND_TITLE[t.kind]}"><span class="tm">${esc(t.time)}${t.day > 0 ? `<span class="dtag" title="Day ${t.day + 1} of this set">+${t.day}d</span>` : ''}</span>${SOURCE[t.kind] ? ` <span class="src">${SOURCE[t.kind]}</span>` : ''}</td>`
    : `<td class="c">${empty}</td>`;

function elapsedCell(r: ArchivedRun): string {
  if (r.elapsed) return `<td class="elc"><span class="el">${esc(r.elapsed)}</span> <button data-acopy="${esc(r.rowId)}">Copy</button></td>`;
  if (r.note === 'CHECK') return '<td class="elc"><span class="wtxt" title="The finish was earlier than the start, so there was no elapsed time.">finish before start</span></td>';
  if (r.note === 'no start') return '<td class="elc"><span class="wtxt" title="There was a finish but no start.">no start</span></td>';
  return `<td class="elc">${r.status === 'DNF' ? '<span class="q">DNF</span>' : ''}</td>`;
}

function table(set: ArchivedSet): string {
  const named = set.rows.some((r) => r.name), runs = set.rows.some((r) => r.run);
  const head = `<thead><tr><th>Bib</th>${named ? '<th class="nmc">Name</th>' : ''}${runs ? '<th class="runc">Run</th>' : ''}<th></th><th class="sch">Sched.</th><th>Start</th><th>Finish</th><th>Elapsed</th></tr></thead>`;
  const cols = 6 + (named ? 1 : 0) + (runs ? 1 : 0);
  const body = set.rows.length ? set.rows.map((r) => {
    const out = r.status === 'DNS' || r.status === 'DNF';
    return `<tr class="${out ? 'out' : ''}"><td class="bibc"><b>${esc(r.bib)}</b></td>${named ? `<td class="nmc" title="${esc(r.name)}">${esc(r.name)}</td>` : ''}${runs ? `<td class="runc">${esc(r.run.replace(/^run /, ''))}</td>` : ''}<td class="stc">${esc(r.status)}</td><td class="sch">${esc(r.sched)}</td>${cell(r.start, r.status === 'DNS' ? '<span class="q">DNS</span>' : '')}${cell(r.finish, r.status === 'DNF' ? '<span class="q">DNF</span>' : '')}${elapsedCell(r)}</tr>`;
  }).join('') : `<tr><td colspan="${cols}" class="empty">No boats in this set.</td></tr>`;
  return head + `<tbody>${body}</tbody>`;
}

/**
 * Show an archived event in `app`. `copy` puts text on the clipboard and says
 * what was copied. The set shown is remembered per event for this tab.
 */
export function showArchived(app: HTMLElement, d: EventDetail, crumbs: string, copy: (text: string, label: string) => void): void {
  const a = d.archive!;
  const key = 'console.view.' + d.event.id;
  let view = a.sets.find((s) => s.id === sessionStorage.getItem(key)) ?? a.sets[0];
  const on = new Date(a.archivedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

  const render = () => {
    document.title = `${d.event.name} · ${view?.name ?? 'Race sheet'}`;
    let h = `<div class="rshead">${crumbs}<div class="top"><h1>Race sheet</h1></div></div>
      <div class="banner"><b>Archived on ${esc(on)}.</b> Only each boat's start, finish and elapsed time are kept: splits and the raw times from the uploaders were removed. It can't be changed or reopened.</div>`;
    if (!view) {
      h += '<div class="sheet empty">This event had no sets.</div>';
    } else {
      h += `<div class="sets">${a.sets.map((s) => `<button class="tab${s.id === view!.id ? ' view' : ''}" data-aset="${esc(s.id)}">${esc(s.name)} <span class="q">${s.rows.length}</span></button>`).join('')}</div>
        <div class="panel"><div class="grp"><button id="acopyall">Copy all</button></div></div>
        <div class="sheet scroll"><table id="t">${table(view)}</table></div>
        <p class="legend">A time from a backup channel says <span class="src">backup</span>, from a button or a tap <span class="src">manual</span>, typed in <span class="src">keyed in</span>.</p>`;
    }
    app.innerHTML = `<div id="archived">${h}</div>`;
    app.querySelector<HTMLElement>('#archived')!.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('button');
      if (!t || !view) return;
      if (t.dataset.aset) {
        view = a.sets.find((s) => s.id === t.dataset.aset) ?? view;
        sessionStorage.setItem(key, view.id);
        render();
      } else if (t.id === 'acopyall') {
        copy(archivedCopyAll(view), `${view.rows.length} rows`);
      } else if (t.dataset.acopy) {
        const r = view.rows.find((x) => x.rowId === t.dataset.acopy);
        if (r?.elapsed) copy(r.elapsed, `bib ${r.bib}'s time`);
      }
    });
  };
  render();
}
