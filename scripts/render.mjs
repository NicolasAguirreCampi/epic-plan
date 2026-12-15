#!/usr/bin/env node
// epic-plan render: epic.json → execution-plan.md + status.json → status.html (via visual-plan's pack).
// Usage: node render.mjs <dir containing epic.json> [--pack <path to visual-plan/runtime/pack.mjs>]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
if (!args[0]) { console.error('usage: node render.mjs <dir> [--pack <pack.mjs>]'); process.exit(2); }
const dir = resolve(args[0]);
const packIdx = args.indexOf('--pack');
const pack = packIdx >= 0 ? resolve(args[packIdx + 1]) : join(homedir(), '.claude/skills/visual-plan/runtime/pack.mjs');
const todayIdx = args.indexOf('--today');
const localDate = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = todayIdx >= 0 ? args[todayIdx + 1] : localDate(new Date());
const E = JSON.parse(readFileSync(join(dir, 'epic.json'), 'utf8'));

const errors = [];
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const browse = (key) => E.jira + key;

// ---------- model
const T = E.tickets;
const byKey = Object.fromEntries(T.map((t) => [t.key, t]));
const Q = Object.fromEntries((E.questions || []).map((q) => [q.id, q]));
const waveIdx = Object.fromEntries(E.waves.map((w, i) => [w.id, i]));
const group = Object.fromEntries((E.groups || []).map((g) => [g.id, g]));
const DROPPED = E.dropped || [];
const dropped = Object.fromEntries(DROPPED.map((d) => [d.key, d]));

const STATUS = {
  done: { label: 'Done', cls: 'code', badge: 'keep' },
  in_review: { label: 'In review', cls: 'ext', badge: 'exists' },
  in_progress: { label: 'In progress', cls: 'ext', badge: 'exists' },
  waiting: { label: 'Waiting on product', cls: 'ai', badge: 'open' },
  todo: { label: 'To do', cls: 'data', badge: 'new' },
};
const openQs = (t) => (t.waiting || []).filter((id) => Q[id] && Q[id].status !== 'answered');
const statusOf = (t) => (t.status === 'todo' && openQs(t).length ? 'waiting' : t.status);
const isDone = (t) => t.status === 'done';

for (const t of T) {
  if (!STATUS[t.status] || t.status === 'waiting') errors.push(t.key + ': status must be todo, in_progress, in_review or done (waiting is computed)');
  if (waveIdx[t.wave] == null) errors.push(t.key + ': unknown wave ' + t.wave);
  if (t.group && !group[t.group]) errors.push(t.key + ': unknown group ' + t.group);
  if (dropped[t.key]) errors.push(t.key + ': listed both in tickets and in dropped');
  for (const d of t.deps || []) {
    if (dropped[d]) errors.push(t.key + ': depends on dropped ' + d + '; remove the dependency or bring the ticket back');
    else if (!byKey[d]) errors.push(t.key + ': depends on unknown ' + d);
    else if (waveIdx[byKey[d].wave] >= waveIdx[t.wave]) errors.push(t.key + ' (' + t.wave + ') depends on ' + d + ' (' + byKey[d].wave + '), which is not in an earlier wave');
  }
  for (const q of t.waiting || []) if (!Q[q]) errors.push(t.key + ': waits on unknown question ' + q);
}
for (const q of E.questions || []) for (const k of q.blocks || []) if (!byKey[k]) errors.push('question ' + q.id + ' blocks unknown ' + k);
if (errors.length) { errors.forEach((e) => console.log('error ' + e)); process.exit(1); }

const pts = (list) => list.reduce((s, t) => s + (t.points || 0), 0);
const created = T.filter((t) => t.created !== false);
const totalPts = pts(created), donePts = pts(created.filter(isDone));
const counts = Object.fromEntries(Object.keys(STATUS).map((s) => [s, T.filter((t) => statusOf(t) === s).length]));
const unpointed = created.filter((t) => t.points == null);
const nextUp = T.filter((t) => statusOf(t) === 'todo' && t.created !== false && (t.deps || []).every((d) => isDone(byKey[d])));
const blocksOf = (key) => T.filter((t) => (t.deps || []).includes(key)).map((t) => t.key);

// critical path: longest chain of not-done tickets, by points; by ticket count while any open ticket is unpointed
const byCount = created.some((t) => !isDone(t) && t.points == null);
const better = (a, b) => (byCount ? a.open - b.open || a.pts - b.pts : a.pts - b.pts || a.open - b.open) > 0;
const memo = {};
const longest = (key) => {
  if (memo[key]) return memo[key];
  const t = byKey[key];
  const own = isDone(t) ? 0 : (t.points || 0);
  const openOwn = isDone(t) ? 0 : 1;
  let best = { pts: own, open: openOwn, path: [key] };
  for (const k of blocksOf(key)) {
    const r = longest(k);
    const cand = { pts: own + r.pts, open: openOwn + r.open, path: [key, ...r.path] };
    if (better(cand, best)) best = cand;
  }
  return (memo[key] = best);
};
const roots = T.filter((t) => !(t.deps || []).length);
const critical = roots.map((t) => longest(t.key)).sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0))[0] || { pts: 0, open: 0, path: [] };
const criticalUnpointed = critical.path.filter((k) => byKey[k].points == null && !isDone(byKey[k])).length;

// schedule: the pace needed to finish by schedule.due, and what to tackle today at that pace
const S = E.schedule || null;
let pace = null, tackleToday = [], tackleExtra = [];
if (S && S.due) {
  const holidays = new Set(S.holidays || []);
  let workdays = 0;
  for (let d = new Date(today + 'T12:00:00'); localDate(d) <= S.due; d.setDate(d.getDate() + 1)) {
    if (d.getDay() !== 0 && d.getDay() !== 6 && !holidays.has(localDate(d))) workdays++;
  }
  const left = pts(created.filter((t) => !isDone(t)));
  const perDay = workdays ? left / workdays : left;
  pace = { workdays, left, perDay, target: Math.max(1, Math.ceil(perDay)) };
  const priority = (t) => [-(longest(t.key).pts), String(t.seq)];
  const byPriority = (a, b) => { const [pa, sa] = priority(a), [pb, sb] = priority(b); return pa - pb || sa.localeCompare(sb, undefined, { numeric: true }); };
  const workable = (t) => t.created !== false && t.points != null && !isDone(t) && t.status !== 'in_review' && statusOf(t) !== 'waiting';
  const ready = (t, doneSet) => (t.deps || []).every((d) => isDone(byKey[d]) || doneSet.has(d));
  // Pick in critical-path order. A ticket a pick unblocks becomes eligible the same day. Skip a ticket that
  // overshoots the budget, except the first pick of an empty day.
  const fill = (budget, doneSet, mustPick) => {
    const picked = [];
    let sum = 0;
    while (sum < budget) {
      const pool = T.filter((t) => workable(t) && t.status === 'todo' && !doneSet.has(t.key) && ready(t, doneSet)).sort(byPriority);
      const next = pool.find((t) => (mustPick && !picked.length) || sum + t.points <= budget);
      if (!next) break;
      picked.push(next); sum += next.points; doneSet.add(next.key);
    }
    return picked;
  };
  const doneSet = new Set();
  const inProgress = T.filter((t) => workable(t) && t.status === 'in_progress').sort(byPriority);
  inProgress.forEach((t) => doneSet.add(t.key));
  tackleToday = [...inProgress, ...fill(pace.target - pts(inProgress), doneSet, !inProgress.length)];
  tackleExtra = fill(pace.target, doneSet, true);
}
const unlockedBy = (t) => (t.deps || []).filter((d) => !isDone(byKey[d]));

// parallel execution: every ticket goes in the round after the last of its dependencies, so a ticket is only
// started once everything it builds on is done, and the tickets of a round are finished side by side. Done tickets
// keep their round and lane, so the plan stays put as work finishes.
const chainMemo = {};
const fullChain = (k) => (chainMemo[k] ??= (byKey[k].points || 0) + Math.max(0, ...blocksOf(k).map(fullChain)));
const roundOf = {};
const rOf = (k) => (roundOf[k] ??= 1 + Math.max(0, ...(byKey[k].deps || []).map(rOf)));
const byChain = (a, b) => fullChain(b.key) - fullChain(a.key) || String(a.seq).localeCompare(String(b.seq), undefined, { numeric: true });
const rounds = [];
for (const t of T) (rounds[rOf(t.key) - 1] ||= []).push(t);
rounds.forEach((r) => r.sort(byChain));
// lanes: one per person working in parallel. A ticket continues the lane that just finished one of its dependencies,
// preferring the dependency with the longest chain; otherwise it opens a new lane.
const lanes = [], laneOf = {};
for (const r of rounds) for (const t of [...r].sort((x, y) => (x.deps || []).length - (y.deps || []).length || byChain(x, y))) {
  const free = (t.deps || []).filter((d) => lanes[laneOf[d]].at(-1) === d).sort((x, y) => fullChain(y) - fullChain(x));
  const lane = free.length ? laneOf[free[0]] : lanes.push([]) - 1;
  lanes[lane].push(t.key);
  laneOf[t.key] = lane;
}
const crossDeps = (t) => (t.deps || []).filter((d) => laneOf[d] !== laneOf[t.key]);
const laneStep = (k, j, link) => link(k) + (crossDeps(byKey[k]).length ? ' (' + (j ? 'also after ' : 'after ') + crossDeps(byKey[k]).map(link).join(', ') + ')' : '');
const widest = rounds.reduce((m, r, i) => (r.length > m.n ? { n: r.length, i } : m), { n: 0, i: -1 });
const ticketTag = (t) => {
  const st = statusOf(t);
  const extra = st === 'waiting' ? 'waiting on ' + openQs(t).join(', ') : st === 'todo' ? '' : STATUS[st].label.toLowerCase();
  return (t.points ?? '?') + ' pts' + (extra ? ', ' + extra : '');
};

// ---------- markdown
const mdKey = (k) => (byKey[k] && byKey[k].created === false ? k : '[' + k + '](' + browse(k) + ')');
const mdQ = (id) => '[' + id + '](' + Q[id].link + ')';
const L = [];
L.push('# ' + E.epic.key + ' — ' + E.epic.title + ': execution plan', '');
L.push('[Epic](' + browse(E.epic.key) + ')' + (E.epic.prd ? ' · [PRD](' + E.epic.prd + ')' : '') + (E.epic.prototype ? ' · [Prototype](' + E.epic.prototype + ')' : '') + (E.epic.spec ? ' · Project spec: `' + E.epic.spec + '`' : '') + (E.epic.pm ? ' · PM: ' + E.epic.pm : '') + (E.epic.builder ? ' · Builder: ' + E.epic.builder : ''));
L.push('', '**Synced:** ' + E.synced + ' · **Progress:** ' + donePts + ' / ' + totalPts + ' points done · ' + counts.done + ' of ' + created.length + ' tickets done · ' + counts.waiting + ' waiting on product' + (unpointed.length ? ' · unpointed: ' + unpointed.map((t) => t.key).join(', ') : ''), '');
L.push('> Generated by `/epic-plan` from `epic.json` in this folder. Edit `epic.json` (or run `/epic-plan ' + E.epic.key + '` to sync), never this file. Visual page: `status.html`.', '');
L.push('## How to resume in a fresh session', '', ...(E.resume || []).map((s, i) => (i + 1) + '. ' + s), '');
if ((E.rules || []).length) L.push('## Working rules', '', ...E.rules.map((s) => '- ' + s), '');
L.push('## Next up', '', ...(nextUp.length ? nextUp.map((t) => '- ' + mdKey(t.key) + ' — ' + t.title + ' (' + (t.points ?? '?') + ' pts, ' + t.wave + ')') : ['- Nothing is unblocked right now.']), '');
if (pace) {
  const mdTackle = (t) => '- ' + mdKey(t.key) + ' — ' + t.title + ' (' + t.points + ' pts' + (t.status === 'in_progress' ? ', in progress' : '') + (unlockedBy(t).length ? ', after ' + unlockedBy(t).map(mdKey).join(', ') : '') + ')';
  L.push('## Tackle today', '', 'Target ' + S.due + ' · ' + pace.workdays + ' workdays left from ' + today + ' · ' + pace.left + ' points left → ' + pace.perDay.toFixed(1) + ' points a day.', '');
  L.push(...(tackleToday.length ? tackleToday.map(mdTackle) : ['- Nothing is workable today: every open ticket is blocked, waiting on product, in review or not estimated.']), '');
  L.push('## Tackle if feeling ANASHEH today', '', 'One more day of pace, for a fast day. Some of these open only once today\'s list is done.', '');
  L.push(...(tackleExtra.length ? tackleExtra.map(mdTackle) : ['- Nothing more is reachable today.']), '');
}
L.push('## Parallel execution', '', 'Tickets in the same round are built and finished side by side, each to 100%: a ticket starts only once every ticket it depends on is done, so nothing is started early. Each lane is one person (or session) working in parallel; a ticket can start as soon as the tickets named after it are done, without waiting for the rest of the previous round.', '');
if (rounds.length) {
  L.push('| Round | In parallel | Each starts after | Points (largest · total) |', '|---|---|---|---|');
  rounds.forEach((r, i) => L.push('| ' + (i + 1) + (r.every(isDone) ? ' (done)' : '') + ' | ' + r.map((t) => mdKey(t.key) + ' (' + ticketTag(t) + ')').join('<br>') + ' | ' + r.map((t) => mdKey(t.key) + ': ' + (isDone(t) ? 'done' : unlockedBy(t).map(mdKey).join(', ') || 'nothing open')).join('<br>') + ' | ' + Math.max(...r.map((t) => t.points || 0)) + ' · ' + pts(r) + ' |'));
  L.push('', 'Lanes:', '', ...lanes.map((l, i) => '- Lane ' + (i + 1) + ': ' + l.map((k, j) => laneStep(k, j, mdKey)).join(' → ')));
  L.push('', 'At most ' + widest.n + ' tickets run at once (round ' + (widest.i + 1) + ').');
  if ((E.parallel || []).length) L.push('', 'Watch when running in parallel:', '', ...E.parallel.map((s) => '- ' + s));
} else L.push('Every ticket is done.');
L.push('');
L.push('## Waves', '', 'Run a wave once the tickets it depends on are done. Tickets inside a wave can run in parallel.', '', '| Wave | Tickets | Points | Done | Waiting |', '|---|---|---|---|---|');
for (const w of E.waves) {
  const ws = T.filter((t) => t.wave === w.id);
  L.push('| ' + w.id + ' · ' + w.title + ' | ' + ws.map((t) => mdKey(t.key)).join(', ') + ' | ' + pts(ws) + ' | ' + ws.filter(isDone).length + '/' + ws.length + ' | ' + ws.filter((t) => statusOf(t) === 'waiting').length + ' |');
}
L.push('', '## Status board', '', '| Seq | Ticket | Title | Pts | Wave | Group | Depends on | Status | Branch / PR |', '|---|---|---|---|---|---|---|---|---|');
for (const t of [...T].sort((a, b) => waveIdx[a.wave] - waveIdx[b.wave] || String(a.seq).localeCompare(String(b.seq), undefined, { numeric: true }))) {
  const st = statusOf(t);
  const wait = openQs(t).length ? ' (' + openQs(t).map(mdQ).join(', ') + ')' : '';
  L.push('| ' + (t.seq ?? '') + ' | ' + mdKey(t.key) + ' | ' + t.title + ' | ' + (t.points ?? '—') + ' | ' + t.wave + ' | ' + (group[t.group] ? group[t.group].title : '') + ' | ' + ((t.deps || []).map(mdKey).join(', ') || '—') + ' | ' + STATUS[st].label + wait + ' | ' + [t.branch ? '`' + t.branch + '`' : '', t.pr ? '[PR](' + t.pr + ')' : ''].filter(Boolean).join(' ') + ' |');
}
if (DROPPED.length) L.push('', '## Dropped', '', 'Out of the epic. Not counted in points, waves or the schedule.', '', ...DROPPED.map((d) => '- ' + mdKey(d.key) + ' — ' + d.title + (d.reason ? ' (' + d.reason + ')' : '')));
L.push('', '## Critical path', '', 'The longest chain of open work, by ' + (byCount ? 'tickets while some are not estimated' : 'points') + ': ' + critical.path.map(mdKey).join(' → ') + ' (' + critical.pts + ' points' + (criticalUnpointed ? '; ' + criticalUnpointed + ' not estimated' : '') + ').', '');
L.push('## Groups', '');
for (const g of E.groups || []) L.push('- **' + g.title + ':** ' + T.filter((t) => t.group === g.id).map((t) => mdKey(t.key)).join(', '));
L.push('', '## Open questions', '');
for (const q of E.questions || []) L.push('- **' + mdQ(q.id) + ' · ' + q.title + '** — ' + (q.status === 'answered' ? 'answered: ' + (q.answer || '') : 'open') + (q.blocks && q.blocks.length ? '. Blocks: ' + q.blocks.map(mdKey).join(', ') : '. Blocks no ticket.'));
if ((E.traps || []).length) L.push('', '## Traps', '', ...E.traps.map((t) => '- ' + t.text + (t.ref ? ' (' + t.ref + ')' : '')));
writeFileSync(join(dir, 'execution-plan.md'), L.join('\n') + '\n');

// ---------- visual page (visual-plan, status profile)
const a = (k, label) => (byKey[k] && byKey[k].created === false ? esc(label || k) : '<a href="' + browse(k) + '" target="_blank" rel="noopener">' + esc(label || k) + '</a>');
const aq = (id) => '<a href="' + Q[id].link + '" target="_blank" rel="noopener">' + esc(id) + '</a>';
const QS = E.questions || [];
const openQCount = QS.filter((q) => q.status !== 'answered').length;
const tackleLine = (t) => a(t.key) + ' · ' + esc(t.title) + ' (' + t.points + ' pts' + (t.status === 'in_progress' ? ', in progress' : '') + ')' + (unlockedBy(t).length ? ', after ' + unlockedBy(t).map((k) => a(k)).join(', ') : '') + '.';

const card = (title, html) => ({ title: esc(title), html });
const muted = (html) => '<span style="color:var(--muted)">' + html + '</span>';
const aStruck = (k) => (isDone(byKey[k]) ? '<s>' + a(k) + '</s>' : a(k));
const roundLine = (t) => {
  const tag = '<span class="tag ' + STATUS[statusOf(t)].badge + '">' + STATUS[statusOf(t)].label + '</span> ';
  if (isDone(t)) return tag + muted('<s>' + a(t.key) + ' · ' + esc(t.title) + '</s> (' + (t.points ?? '?') + ' pts).');
  return tag + a(t.key) + ' · ' + esc(t.title) + ' (' + esc(ticketTag(t)) + ')' + (unlockedBy(t).length ? ', after ' + unlockedBy(t).map((k) => a(k)).join(', ') : '') + '.';
};
const page = {
  profile: 'status',
  title: E.epic.pageTitle || E.epic.key,
  shortTitle: E.epic.key + ' status',
  status: { badge: counts.done === created.length ? 'keep' : 'open', text: counts.done + '/' + created.length + ' done · ' + counts.waiting + ' waiting' },
  opening: esc(E.epic.title) + '\n' + donePts + ' of ' + totalPts + ' points done. Synced ' + esc(E.synced) + '.',
  blocks: [
    { kind: 'section', id: 'parallel', title: 'Parallel execution', sub: 'Tickets in a round are finished side by side, each to 100%. A ticket starts once the tickets it depends on are done.', wide: true, cards: [
      ...rounds.map((r, i) => ({ title: (r.every(isDone) ? '<span class="tag keep">Done</span>' : '') + esc('Round ' + (i + 1) + ' · ' + r.length + ' in parallel'), html: r.map(roundLine).join('<br>') })),
      ...(lanes.length ? [card('Lanes', lanes.map((l, i) => '<b>Lane ' + (i + 1) + ':</b> ' + l.map((k, j) => laneStep(k, j, aStruck)).join(' → ')).join('<br>') + '<br>At most ' + widest.n + ' at once (round ' + (widest.i + 1) + ').')] : []),
      ...((E.parallel || []).length ? [card('Watch when running in parallel', '<ul>' + E.parallel.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ul>')] : []),
    ] },
    ...(pace ? [{ kind: 'section', id: 'today', title: 'Tackle today', sub: pace.perDay.toFixed(1) + ' points a day to finish by ' + S.due + ' (' + pace.left + ' points, ' + pace.workdays + ' workdays).', cards: [
      card('Today', tackleToday.length ? tackleToday.map(tackleLine).join('<br>') : 'Nothing is workable today.'),
      card('If feeling ANASHEH today', tackleExtra.length ? tackleExtra.map(tackleLine).join('<br>') : 'Nothing more is reachable today.'),
    ] }] : []),
    { kind: 'section', id: 'progress', title: 'Progress', sub: 'Where the epic stands today.', cards: [
      card('Points', '<b>' + donePts + '</b> of <b>' + totalPts + '</b> points done' + (unpointed.length ? '<br>Not estimated: ' + unpointed.map((t) => a(t.key)).join(', ') : '')),
      card('Tickets', Object.keys(STATUS).map((s) => '<span class="tag ' + STATUS[s].badge + '">' + STATUS[s].label + '</span> ' + counts[s]).join('<br>')),
      card('Next up', nextUp.length ? nextUp.map((t) => a(t.key) + ' · ' + esc(t.title) + ' (' + (t.points ?? '?') + ' pts)').join('<br>') : 'Nothing is unblocked right now.'),
      card('Critical path', critical.path.map((k) => a(k)).join(' → ') + '<br>' + critical.pts + ' points of open work' + (criticalUnpointed ? ', ' + criticalUnpointed + ' tickets not estimated' : '')),
    ] },
    ...(QS.length ? [{ kind: 'section', id: 'questions', title: 'Product questions · ' + openQCount + ' open', sub: openQCount + ' open, ' + (QS.length - openQCount) + ' answered. Open ones come first; the link opens the comment where each was asked.', wide: true, cards: [...QS].sort((x, y) => (x.status === 'answered') - (y.status === 'answered')).map((q) => (q.status === 'answered' ? {
      badge: 'answered',
      title: '<s>' + aq(q.id) + ' · ' + esc(q.title) + '</s>',
      html: '<span style="color:var(--muted)">' + esc(q.answer || '') + '<br>Blocked: ' + ((q.blocks || []).map((k) => a(k)).join(', ') || 'no ticket') + '</span>',
    } : {
      badge: 'open',
      title: aq(q.id) + ' · ' + esc(q.title),
      html: 'Blocks: ' + ((q.blocks || []).map((k) => a(k)).join(', ') || 'no ticket'),
    })) }] : []),
    { kind: 'section', id: 'groups', title: 'Groups', wide: true, cards: (E.groups || []).map((g) => card(g.title, T.filter((t) => t.group === g.id).map((t) => '<span class="tag ' + STATUS[statusOf(t)].badge + '">' + STATUS[statusOf(t)].label + '</span> ' + a(t.key) + ' · ' + esc(t.title) + '.').join('<br>'))) },
    { kind: 'section', id: 'resume', title: 'How to resume', cards: [
      card('Steps', '<ol>' + (E.resume || []).map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>'),
      ...((E.rules || []).length ? [card('Working rules', '<ul>' + E.rules.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ul>')] : []),
      ...((E.traps || []).length ? [card('Traps', '<ul>' + E.traps.map((t) => '<li>' + esc(t.text) + '</li>').join('') + '</ul>')] : []),
    ] },
    ...(DROPPED.length ? [{ kind: 'section', id: 'dropped', title: 'Dropped', sub: 'Out of the epic. Not counted in points, waves or the schedule.', cards: [
      card('Dropped', DROPPED.map((d) => a(d.key) + ' · ' + esc(d.title) + (d.reason ? ' (' + esc(d.reason) + ')' : '') + '.').join('<br>')),
    ] }] : []),
  ],
};
writeFileSync(join(dir, 'status.json'), JSON.stringify(page, null, 2));
console.log('wrote execution-plan.md and status.json');
if (!existsSync(pack)) { console.error('error: visual-plan pack not found at ' + pack); process.exit(1); }
execFileSync('node', [pack, join(dir, 'status.json'), '--out', join(dir, 'status.html')], { stdio: 'inherit' });
