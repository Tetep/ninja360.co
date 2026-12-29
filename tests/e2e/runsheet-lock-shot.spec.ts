import { test, expect, Page } from '@playwright/test';

// The run sheet (public/verizon.html — ninja360.org). Two acts that used to be one button:
//   LOCK PLAN  commits a day's date and stop list. Stops become PLANNED; nothing is banked and
//              the drive/clock math stays live.
//   SHOT       a stop is done. It banks the points, leaves the live route, and is dated by the
//              day it sits on — or by today, after a confirm, if that day has not come yet.
// The saved state is seeded straight into localStorage, the way the app itself writes it.

const LSKEY = 'ninja360-runsheet-v2';
const ROUTE = '/verizon.html';
// The three fixture stops follow the book in verizon.html (the DATA line). Topeka, Marysville and Salina,
// the September fixtures, were shot and invoiced 10/13 — there is nothing left to plan or go back to on them.
// (Stockton, MO was the first fixture until 11/9, when it was shot and taken off the run sheet with the weekend's stops; Bolivar
// takes its place — the same MO-13 run, Open, no onsite date. Buffalo was the second until 12/4, Perryville until 12/11: see LEBANON.)
const BOLIVAR = '2026-7587';    // Cellular Sales 108862 — Bolivar, MO (Open, no onsite date, not loaded in IDS Capture)
const LEBANON = '2026-1546';    // TCC 99252 — Lebanon, MO (Open, not loaded, store hours 10–19). Perryville held this place until 12/11, when Cody shot it with eight others and they came off the run sheet; Buffalo held it until 12/4
const OPKS = '2026-5565';       // TCC 131969 — Overland Park, KS (Return Owed: shot 10/1, INV-000099, one item owed — the VDS loop). Park City held this place until 12/23, when IDS had it Resolved

const iso = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const mdy = (s: string) => s.slice(5, 7) + '/' + s.slice(8, 10) + '/' + s.slice(0, 4);
const shift = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const today = () => shift(0);
const tomorrow = () => shift(1);
const yesterday = () => shift(-1);
// "Thursday 9/24" — the way the IDS email names a day
const dayLabel = (s: string) => { const d = new Date(s + 'T12:00:00'); return d.toLocaleDateString('en-US', { weekday: 'long' }) + ' ' + (d.getMonth() + 1) + '/' + d.getDate(); };

const day = (over: Record<string, unknown> = {}) => ({
  id: 'dtest', date: tomorrow(), startKey: 'home', startTime: 8, endKey: 'home', ids: [BOLIVAR, LEBANON],
  startCharge: 100, crew: null, pace: 'split', ...over,
});

// Every one-time migration the app knows today (migrate() in verizon.html), marked applied: a flag the app
// looks for and does not find makes it rewrite the seeded plan — run1020 alone would clear every lock on the
// MO-13 stops. A test that wants one of them to run leaves that flag out.
const MIG = {
  cameron0915: 1, lincoln0925: 1, notshot98172: 1, shoot98172: 1, notsun98172: 1, notshot4049: 1,
  plan1007: 1, vehicle1007: 1, run1008: 1, run1013: 1, run1016: 1, run1020: 1,
  pastruns0926: 12, logmi0926: 1, logmi1006: 1, manhattan0910: 1, manhattan0909: 1, planlock0923: 1, sheetdates1003: 1, sync1021: 1, stl1027: 1, stl1029: 2,
  newton1107: 1, ovn1106: 1, ovn1110: 1, qb1110: 1, sheetsync1110: 1, cody1116: 1, cody1116b: 1, ids1118: 1, cody1118plan: 1, rm1130: 1, rm1202: 1, shot1204: 1, shot1207: 1, inv155dates: 1, loaded1207: 1, dup84120: 1, back1224: 1, cody1209run: 1, west1209: 1, shot1211: 1, inv157dates: 1, ids1221: 1, ks1215: 1, cody1210home: 1, ids1223: 1,
};
const migBut = (...skip: string[]) => Object.fromEntries(Object.entries(MIG).filter(([k]) => !skip.includes(k)));

function state(extra: Record<string, unknown> = {}) {
  return {
    days: [day()],
    active: 0, activeDate: tomorrow(),
    sv: {}, loaded: {}, status: {}, notes: {}, timers: {}, punch: {}, locks: {}, showBanked: false,
    here: { key: 'home', time: 8 }, nav: 'plan', custom: [], places: {}, lastRequest: null, evRange: 260, chargeAt: {},
    who: 'tim', by: {}, oath: { who: 'tim', at: 1 },           // signed in and past the Philosophy gate
    idsSync: '2026-09-17', sync: { key: '', v: 0, at: 0 }, geo: {},
    mig: MIG,                                                   // every migration already applied — the plan is exactly what is seeded
    binds: [], checkin: {}, report: { to: '', cc: '', sent: {} },
    ...extra,
  };
}

// the number under a strip label ("Miles", "Finish", …) — the label is the first line of the cell
const cell = async (page: Page, scope: string, label: string) => {
  const cells = await page.locator(scope + ' .mcell').allInnerTexts();
  const hit = cells.find(t => t.split('\n')[0].trim().toLowerCase() === label.toLowerCase());
  expect(hit, 'a "' + label + '" cell in ' + scope).toBeTruthy();
  return hit!.split('\n').slice(1).join(' ').trim();
};

async function open(page: Page, seed: Record<string, unknown>, tab = '#s-plan', route = ROUTE) {
  // the app geocodes rows, loads tiles and chargers, and fetches fonts on start: none of it is under test,
  // and any of it can re-render the page mid-click
  await page.route(/nominatim\.openstreetmap\.org|tile\.openstreetmap\.org|api\.openchargemap\.io|fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  // seed once: a reload must find what the app saved, not the seed again
  await page.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify(v)); }, [LSKEY, seed] as const);
  const res = await page.goto(route, { waitUntil: 'domcontentloaded' });
  expect(res?.status(), 'the run sheet should resolve').toBeLessThan(400);
  await expect(page.locator(tab)).toBeVisible();
}

const saved = (page: Page) => page.evaluate(k => JSON.parse(localStorage.getItem(k) || '{}'), LSKEY);

const milesOnPlan = async (page: Page) => parseInt((await cell(page, '#s-plan', 'Miles')).split(' ')[0].replace(/[^0-9]/g, ''), 10);
// "Banked · N shot" counts every shot stop in the book, IDS-banked ones included — so assert deltas
const shotCount = async (page: Page) => {
  const t = await page.locator('#counters').innerText();
  const m = /(\d+) shot/.exec(t);
  expect(m, 'the Banked counter should say how many stops are shot').toBeTruthy();
  return parseInt(m![1], 10);
};

async function noSidewaysScroll(page: Page, what: string) {
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(m.sw - m.cw, what + ' must not overflow sideways').toBeLessThanOrEqual(1);
}

test.describe('run sheet — lock the plan, then shoot the stop', () => {
  test('locking a plan keeps the route live; SHOT banks the stop and dates it', async ({ page }) => {
    await open(page, state());
    await noSidewaysScroll(page, 'Plan tab');

    // two live stops (the "Arrive home" tail is a .stop card too), real miles, nothing planned or shot yet
    await expect(page.locator('#stops [data-shot]')).toHaveCount(2);
    await expect.poll(() => milesOnPlan(page)).toBeGreaterThan(0);   // the strip paints its miles a beat after the page
    const milesBefore = await milesOnPlan(page);
    await expect(page.locator('#stops .badge.pl')).toHaveCount(0);
    await expect(page.locator('#lockbar')).toHaveCount(0);
    const shotBefore = await shotCount(page);

    // LOCK PLAN: planned badges, frozen list, miles unchanged
    await page.locator('#bLock').click();
    await expect(page.locator('#lockbar')).toContainText('PLAN LOCKED');
    await expect(page.locator('#stops .badge.pl')).toHaveCount(2);
    await expect(page.locator('#fDate')).toBeDisabled();
    await expect(page.locator('#bDel')).toHaveCount(0);
    await expect(page.locator('#stops [data-rm]')).toHaveCount(0);
    expect(await milesOnPlan(page)).toBe(milesBefore);
    expect(await cell(page, '#s-plan', 'Finish')).not.toBe('08:00');   // the leave time — a route with no live stops would finish where it started
    await expect(page.locator('#stops .stop.done')).toHaveCount(0);
    expect(await shotCount(page)).toBe(shotBefore);

    // SHOT on a stop parked on tomorrow: the app asks, and dates it today when told yes
    let asked = '';
    page.once('dialog', d => { asked = d.message(); d.accept(); });
    await page.locator('#stops [data-shot]').first().click();
    await expect.poll(() => asked).toContain('is planned for');
    expect(asked).toContain('Cellular Sales 108862');   // it names the store, not just the city
    await expect(page.locator('#stops .stop.done')).toHaveCount(1);
    await expect(page.locator('#stops .badge.pl')).toHaveCount(1);
    expect(await shotCount(page)).toBe(shotBefore + 1);
    let s = await saved(page);
    expect(Object.keys(s.locks)).toHaveLength(1);
    expect(s.locks[BOLIVAR].d).toBe(today());
    expect(s.days[0].locked).toBeTruthy();

    // the IDS tab now has one onsite date to report, and the email says so — under the day it was shot
    await page.locator('#nav button[data-s="app"]').click();
    await expect(page.locator('#s-app')).toBeVisible();
    await noSidewaysScroll(page, 'IDS tab');
    await expect(page.locator('#s-app .idsrow', { hasText: BOLIVAR })).toContainText(mdy(today()));
    const msg = await page.locator('#idsMsg').innerText(), lines = msg.split('\n');
    expect(msg).toContain('COMPLETED — ' + dayLabel(today()).toUpperCase());
    expect(lines.find(l => l.includes('(Loc ' + BOLIVAR + ')'))).toBeTruthy();       // the shot stop is reported…
    expect(lines.find(l => l.startsWith(BOLIVAR))).toBeUndefined();                  // …not asked for
    expect(msg).toContain('PLEASE LOAD IN IDS CAPTURE');
    expect(lines.find(l => l.startsWith(LEBANON))).toContain('Lebanon');          // the unshot one is asked for, under its day
    expect(msg).toContain('Tim Petet');

    // undo puts back exactly what was there — no confirm, no re-dating
    await page.locator('#nav button[data-s="plan"]').click();
    await page.locator('#stops [data-shot]', { hasText: 'undo' }).click();
    await expect(page.locator('#stops .stop.done')).toHaveCount(0);
    expect(await shotCount(page)).toBe(shotBefore);
    await page.locator('.toast button').click();   // Undo the undo: back to shot, dated today — not the planned day
    await expect(page.locator('#stops .stop.done')).toHaveCount(1);
    s = await saved(page);
    expect(s.locks[BOLIVAR].d).toBe(today());
    await page.locator('#stops [data-shot]', { hasText: 'undo' }).click();   // and off again for the rest

    // the lock survives a reload; the unlock is kept as a fact
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#lockbar')).toContainText('PLAN LOCKED');
    await page.locator('#bUnlock').click();
    await expect(page.locator('#lockbar')).toHaveCount(0);
    await expect(page.locator('#bLock')).toBeVisible();
    s = await saved(page);
    expect(s.days[0].locked).toBeNull();
    expect(s.days[0].unlocked.by).toBe('tim');
    expect(s.days[0].unlocked.at).toBeGreaterThan(0);
  });

  test('cancelling the future-date question banks nothing', async ({ page }) => {
    await open(page, state());
    await page.locator('#bLock').click();
    const shotBefore = await shotCount(page);
    page.once('dialog', d => d.dismiss());
    await page.locator('#stops [data-shot]').first().click();
    await expect(page.locator('#stops .stop.done')).toHaveCount(0);
    expect(await shotCount(page)).toBe(shotBefore);
    await expect(page.locator('.toast')).not.toContainText('SHOT —');
    expect(Object.keys((await saved(page)).locks)).toHaveLength(0);
  });

  test('a stop locked before its day becomes a locked plan, not a shot — and stays converted', async ({ page }) => {
    const AT = Date.now() - 60_000;
    // what the old LOCK button did to tomorrow's plan: a lock stamped today for tomorrow's date
    await open(page, state({
      locks: { [BOLIVAR]: { d: tomorrow(), pts: 100, by: 'tim', with: '', at: AT } },
      status: { [BOLIVAR]: 'captured' }, by: { [BOLIVAR]: 'tim' },
      mig: migBut('planlock0923'),   // everything but planlock0923 — that one must run
    }));
    await expect(page.locator('.toast')).toContainText('now PLANNED');   // first thing after load — the toast is short-lived
    await expect(page.locator('#lockbar')).toContainText('PLAN LOCKED');
    await expect(page.locator('#stops .stop.done')).toHaveCount(0);
    await expect(page.locator('#stops .badge.pl')).toHaveCount(2);
    await expect(page.locator('#stops [data-shot]', { hasText: 'undo' })).toHaveCount(0);
    const s = await saved(page);
    expect(s.locks[BOLIVAR]).toBeUndefined();
    expect(s.status[BOLIVAR]).toBeUndefined();
    expect(s.by[BOLIVAR]).toBeUndefined();
    expect(s.days[0].locked).toMatchObject({ at: AT, by: 'tim' });   // the plan lock carries the old lock's stamp
    expect(s.mig.planlock0923).toBe(1);
  });

  test('a real shot from yesterday stays a shot', async ({ page }) => {
    const AT = new Date(yesterday() + 'T15:00:00').getTime();
    await open(page, state({
      days: [day({ date: yesterday(), ids: [BOLIVAR] })], activeDate: yesterday(),
      locks: { [BOLIVAR]: { d: yesterday(), pts: 100, by: 'tim', with: '', at: AT } },
      status: { [BOLIVAR]: 'captured' }, by: { [BOLIVAR]: 'tim' },
    }));
    // yesterday is History's now — off the Plan rail — and the shot is still a shot, not turned into a plan lock
    await expect(page.locator('#s-plan .dchip[data-i]')).toHaveCount(1);   // the fresh day Plan opened on, not yesterday
    const s0 = await saved(page);
    expect(s0.locks[BOLIVAR].d).toBe(yesterday());
    expect(s0.days.find((d: any) => d.date === yesterday()).locked).toBeFalsy();
    // History costs the day as it was driven, not the (empty) run still ahead
    await page.locator('#nav button[data-s="history"]').click();
    await page.locator('#s-history [data-hrow]').first().click();   // newest day first — yesterday; rows open on tap
    const route = page.locator('#s-history .hroute').first();
    await expect(route).toHaveText(/[1-9]\d* mi/);   // retried until the row has painted its route line
  });

  test('↑/↓ move the stop on the row, and Undo of a SHOT puts the stop back where it was', async ({ page }) => {
    const t = today(), AT = Date.now() - 60_000;
    await open(page, state({
      days: [day({ date: t, ids: [BOLIVAR, LEBANON, OPKS] })], activeDate: t,
      locks: { [BOLIVAR]: { d: t, pts: 100, by: 'tim', with: '', at: AT, sd: t } },
      status: { [BOLIVAR]: 'captured' }, by: { [BOLIVAR]: 'tim' },
    }));
    // a shot stop that is NOT at the bottom of the list (a stop added after it, a list cleared…)
    await page.evaluate(ids => { const w = window as any; w.eval('S.days[0].ids=' + JSON.stringify(ids)); w.render(); }, [BOLIVAR, LEBANON, OPKS]);
    await page.locator('#stops [data-dn="' + LEBANON + '"]').click();
    expect((await saved(page)).days[0].ids).toEqual([OPKS, LEBANON, BOLIVAR]);
    await page.locator('#stops [data-up="' + LEBANON + '"]').click();
    expect((await saved(page)).days[0].ids).toEqual([LEBANON, OPKS, BOLIVAR]);
    // the shot row cannot be moved up into the live ones, and the last live row cannot be moved under it
    await expect(page.locator('#stops [data-up="' + BOLIVAR + '"]')).toBeDisabled();
    await expect(page.locator('#stops [data-dn="' + OPKS + '"]')).toBeDisabled();
    // SHOT sinks Lebanon under the live stops; Undo brings it back to the top, not to "after Overland Park"
    await page.locator('#stops [data-shot="' + LEBANON + '"]').click();
    expect((await saved(page)).days[0].ids).toEqual([OPKS, LEBANON, BOLIVAR]);
    await page.locator('.toast button').click();
    expect((await saved(page)).days[0].ids).toEqual([LEBANON, OPKS, BOLIVAR]);
    expect((await saved(page)).locks[LEBANON]).toBeUndefined();
  });

  test('a locked plan cannot be edited through the back doors', async ({ page }) => {
    const B = shift(2);
    await open(page, state({
      days: [day({ id: 'dA', date: tomorrow(), ids: [BOLIVAR] }), day({ id: 'dB', date: B, ids: [LEBANON], locked: { at: 1, by: 'tim' } })],
    }));
    await page.locator('#stops [data-mv]').first().click();        // move Bolivar onto the locked day
    await page.locator('.sheet [data-day="1"]').click();
    await expect(page.locator('.toast')).toContainText('locked');
    const s = await saved(page);
    expect(s.days.find((d: any) => d.date === B).ids).toEqual([LEBANON]);
    expect(s.days.find((d: any) => d.date === tomorrow()).ids).toEqual([BOLIVAR]);
  });

  test('a go-back is shot only when its list is clear, and the revisit is dated', async ({ page }) => {
    await open(page, state({ days: [day({ date: today(), ids: [OPKS] })], activeDate: today() }));
    // list open: no SHOT button, a go-back list button instead — and no way round it from the Score table or the status dropdown
    await expect(page.locator('#stops [data-shot]')).toHaveCount(0);
    await expect(page.locator('#stops [data-note="' + OPKS + '"]').filter({ hasText: '1 left' })).toBeVisible();
    await page.locator('#nav button[data-s="board"]').click();
    await page.locator('#sbMoreWrap > summary').click();   // the list lives behind Score's "more" disclosure now
    await page.locator('#s-board [data-bf="returns"]').click();
    await expect(page.locator('#s-board [data-shot="' + OPKS + '"]')).toHaveCount(0);
    await expect(page.locator('#s-board [data-note="' + OPKS + '"]')).toBeVisible();
    expect(await page.evaluate(id => (window as any).markShot(id, true), OPKS)).toBe(false);
    expect((await saved(page)).locks[OPKS]).toBeUndefined();
    await page.locator('#nav button[data-s="plan"]').click();
    await page.locator('#stops [data-note="' + OPKS + '"]').filter({ hasText: '1 left' }).click();
    await expect(page.locator('.sheet #jsShot')).toHaveCount(0);
    await expect(page.locator('.sheet [data-pl]')).toHaveCount(1);   // the one thing owed: the VDS video
    await page.locator('.sheet [data-pl]').first().check();
    // the last box re-opens the sheet so MARK SHOT is there
    await expect(page.locator('.sheet #jsShot')).toBeVisible();
    await page.locator('.sheet #jsShot').click();
    const s = await saved(page);
    expect(s.locks[OPKS].d).toBe(today());
    // IDS keeps the first visit as the sheet's Onsite Date: 10/1, not the revisit — so nothing "completed" today
    await page.locator('#nav button[data-s="app"]').click();
    const msg = await page.locator('#idsMsg').innerText();
    expect(msg).not.toContain('COMPLETED — ' + dayLabel(today()).toUpperCase());
    const goBacks = (msg.split('GO-BACKS')[1] || '').split('\n\n')[0];
    expect(goBacks).not.toContain(OPKS);   // and the list is cleared, so Overland Park is no longer under GO-BACKS either
  });

  test('IDS tab: dates to report shrink when sent, come back on undo, and survive a merge', async ({ page }) => {
    const y = yesterday(), AT = new Date(y + 'T15:00:00').getTime();
    await open(page, state({
      days: [day({ date: y, ids: [BOLIVAR] })], activeDate: y,
      locks: { [BOLIVAR]: { d: y, pts: 100, by: 'tim', with: '', at: AT } },
      status: { [BOLIVAR]: 'captured' }, by: { [BOLIVAR]: 'tim' },
      nav: 'app', mig: migBut('sheetdates1003'),   // the 10/3 sheet-dates fix runs on top of the seed, as on a fresh device
    }), '#s-app');
    await noSidewaysScroll(page, 'IDS tab');
    const row = page.locator('#s-app .idsrow', { hasText: BOLIVAR });
    await expect(row).toContainText(mdy(y));
    // the first-run seed: everything on the sheet at the 9/24 read is "sent" — date AND invoice, stamped before
    // any real send — and what it is missing or has wrong is not, so that is what the list opens at, plus Bolivar
    let s = await saved(page);
    expect(s.report.seeded).toBe('0928');
    expect(s.report.sent['2026-0000']).toMatchObject({ d: '2026-09-10', seed: 1, at: 0 });   // Target 1821 Manhattan: the sheet's 9/10, over the book's 9/9
    expect(typeof s.report.sent['2026-0000'].inv).toBe('string');
    expect(s.report.sent['2026-5178']).toMatchObject({ d: '2026-09-16', seed: 1 });   // Chillicothe: on the sheet since the 9/23 cleanup
    expect(s.report.sent['2026-1388']).toMatchObject({ d: '2026-08-21', seed: 1 });   // seeded with the sheet's wrong date, so it lists as a fix
    expect(s.report.sent['2026-3142']).toBeUndefined();                               // Gap 1211 is on neither tab
    expect(s.report.sent['2026-7106']).toBeUndefined();
    // only Bolivar (shot yesterday) is news. Every stop IDS closed carries the date the sheet has (the 11/10 sync onward), so the old
    // 9/24-read fixes — Manhattan's 9/10, Park City's 9/19, 84120's 8/21, Gap, Lansing, Osage City — are not asked for again (Tim, 12/7)
    const n = await page.evaluate(() => (window as any).datesToReport().length);
    expect(n).toBe(1);
    await expect(page.locator('#s-app .badge', { hasText: 'invoice # new' })).toHaveCount(0);
    await expect(page.locator('#s-app .badge', { hasText: 'sheet has' })).toHaveCount(0);
    for (const id of ['2026-0000', '2026-1388', '2026-3142', '2026-4479', '2026-4522'])
      await expect(page.locator('#s-app .idsrow', { hasText: id }), id).toHaveCount(0);

    await page.locator('#datesSent').click();
    await expect(row).toHaveCount(0);
    s = await saved(page);
    expect(s.report.sent[BOLIVAR]).toMatchObject({ d: y });

    await page.locator('.toast button').click();   // Undo
    await expect(row).toContainText(mdy(y));
    s = await saved(page);
    expect(s.report.sent[BOLIVAR].d).toBe('');       // a tombstone, not a deletion — a crew merge cannot resurrect the old entry

    // a reload keeps the seed flag, so the seed does not run again and the tombstone stands
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#s-app')).toBeVisible();
    s = await saved(page);
    expect(s.report.seeded).toBe('0928');
    expect(s.report.sent[BOLIVAR].d).toBe('');
    expect(await page.evaluate(() => (window as any).datesToReport().length)).toBe(n);
  });

  test('crew merge: a lock is kept, the later unlock wins, a stale build\'s future lock is converted', async ({ page }) => {
    await open(page, state());
    const r = await page.evaluate(([tm, stop, td]) => {
      const clone = () => JSON.parse(JSON.stringify((window as any).eval('S.days[0]')));
      const G: any = window;
      const out: any = {};
      // a) this device locked at t=200; the crew copy has an older unlock at t=100 → the lock stays
      G.eval('S.days[0].locked={at:200,by:"tim"}; S.days[0].unlocked=null');
      G.mergeShared({ days: [Object.assign(clone(), { id: 'x', locked: null, unlocked: { at: 100, by: 'gabe' } })] });
      out.a = !!G.eval('S.days[0].locked');
      // b) this device locked at t=100; the crew copy unlocked at t=300 → the unlock wins
      G.eval('S.days[0].locked={at:100,by:"tim"}; S.days[0].unlocked=null');
      G.mergeShared({ days: [Object.assign(clone(), { id: 'x', locked: null, unlocked: { at: 300, by: 'gabe' } })] });
      out.b = !!G.eval('S.days[0].locked');
      // c) a phone on the old build hands back a lock dated tomorrow, stamped today → converted again
      G.eval('S.days[0].locked=null; S.days[0].unlocked=null');
      G.mergeShared({ days: [clone()], locks: { [stop]: { d: tm, pts: 100, by: 'gabe', with: '', at: Date.now() } } });
      out.c = { lockGone: !G.eval('S.locks["' + stop + '"]'), planLocked: !!G.eval('S.days[0].locked') };
      // d) this device shot it for real today (t=500); the crew copy still carries the old build's future
      //    lock, stamped EARLIER (t=400) — the real shot wins, and nothing gets converted away
      G.eval('S.days[0].locked=null; S.days[0].unlocked=null; S.locks={"' + stop + '":{d:"' + td + '",pts:100,by:"tim",with:"",at:500,sd:"' + td + '"}}; S.status["' + stop + '"]="captured"');
      G.mergeShared({ days: [clone()], locks: { [stop]: { d: tm, pts: 100, by: 'gabe', with: '', at: 400 } } });
      const isShot = () => G.eval('shot("' + stop + '")');
      out.d = { d: G.eval('S.locks["' + stop + '"]&&S.locks["' + stop + '"].d'), shot: isShot() };
      // e) the other phone un-shot it AFTER this one shot it → the un-shot wins, points come off the board
      G.mergeShared({ days: [clone()], locks: { [stop]: { d: td, pts: 100, by: 'tim', with: '', at: 500, sd: td } }, status: { [stop]: 'captured' }, unshot: { [stop]: { at: 600, by: 'gabe' } } });
      out.e = { lockGone: !G.eval('S.locks["' + stop + '"]'), shot: isShot(), status: G.eval('S.status["' + stop + '"]') };
      // f) …and a re-shot stamped after the tombstone beats it
      G.eval('S.locks["' + stop + '"]={d:"' + td + '",pts:100,by:"tim",with:"",at:700,sd:"' + td + '"}');
      G.mergeShared({ days: [clone()], locks: {}, status: {}, unshot: { [stop]: { at: 600, by: 'gabe' } } });
      out.f = isShot();
      return out;
    }, [tomorrow(), BOLIVAR, today()] as const);
    expect(r.a).toBe(true);
    expect(r.b).toBe(false);
    expect(r.c).toEqual({ lockGone: true, planLocked: true });
    expect(r.d).toEqual({ d: today(), shot: true });
    expect(r.e).toEqual({ lockGone: true, shot: false, status: undefined });
    expect(r.f).toBe(true);
  });

  test('un-shot on one phone survives a pull on the other', async ({ page }) => {
    const t = today(), AT = Date.now() - 60_000;   // stamped a minute ago — "09:00 today" is in the future on an early CI run
    await open(page, state({
      days: [day({ date: t, ids: [BOLIVAR] })], activeDate: t,
      locks: { [BOLIVAR]: { d: t, pts: 100, by: 'tim', with: '', at: AT, sd: t } },
      status: { [BOLIVAR]: 'captured' }, by: { [BOLIVAR]: 'tim' },
    }));
    // this phone un-shoots: a tombstone is written, and it rides the crew sync
    await page.locator('#stops [data-shot="' + BOLIVAR + '"]').click();
    const s = await saved(page);
    expect(s.locks[BOLIVAR]).toBeUndefined();
    expect(s.unshot[BOLIVAR].at).toBeGreaterThan(AT);
    // the crew copy still holds the lock (pushed before the un-shot) → the pull does NOT bring it back
    const back = await page.evaluate(([id, at, d]) => {
      const G: any = window;
      G.mergeShared({ locks: { [id]: { d, pts: 100, by: 'tim', with: '', at, sd: d } }, status: { [id]: 'captured' }, by: { [id]: 'tim' }, unshot: {} });
      return { lock: !!G.eval('S.locks["' + id + '"]'), shot: G.eval('shot("' + id + '")') };
    }, [BOLIVAR, AT, t] as const);
    expect(back).toEqual({ lock: false, shot: false });
  });

  test('the Manhattan / Salina run goes back to 9/9 on a phone that still has the 9/10 day', async ({ page }) => {
    // what the 9/28 migration left on Tim's phone: the run moved to 9/10 under its own stamp. Tim, 10/3: the GPS
    // log has it on Wed 9/9 — the log is the truth — so the 10/3 migration moves it back. (The sheet's 9/10 is
    // the date to fix, which is the IDS tab's job: the 'sheet has 09/10' badges above.)
    const MAN = ['2026-0000', '2026-0938', '2026-1896', '2026-6911', '2026-8093'];   // Target 1821, Verizon 99246, Victra 118415 in Manhattan; Verizon 99240, Victra 109861 in Salina
    const ten = { ...day({ id: 'dMan', date: '2026-09-10', ids: MAN, crew: 'gabe' }),
      locked: { at: Date.parse('2026-09-10T23:00:00Z'), by: 'tim' }, logMi: 448 };
    await open(page, state({ days: [ten, day()], active: 1, activeDate: tomorrow(), mig: migBut('manhattan0909') }));
    const s = await saved(page);
    const run = s.days.filter((d: any) => d.date === '2026-09-09' || d.date === '2026-09-10');
    expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ date: '2026-09-09', crew: 'gabe', logMi: 448, locked: { at: Date.parse('2026-09-09T23:00:00Z'), by: 'tim' } });
    expect(run[0].ids).toEqual(expect.arrayContaining(MAN));   // every stop rode along, Salina's Victra included
    expect(s.mig.manhattan0909).toBe(1);
  });

  test('Score: the Verizon running total adds up, and moves when a stop is shot', async ({ page }) => {
    const y = yesterday();
    await open(page, state({ days: [day({ date: y, ids: [BOLIVAR] })], activeDate: y, nav: 'board' }), '#s-board');
    await noSidewaysScroll(page, 'Score tab');
    await expect(page.locator('#vzTotal')).toBeVisible();
    const read = async () => ({
      done: +(await page.locator('#vzDone').innerText()),
      all: +(await page.locator('#vzAll').innerText()),
      left: +(await page.locator('#vzLeft').innerText()),
      hold: (await page.locator('#vzHold').count()) ? +(await page.locator('#vzHold').innerText()) : 0,
    });
    const before = await read();
    // every Verizon-channel stop on the board, counted from the app's own data — a stop taken off the run sheet that is banked still counts
    const total = await page.evaluate(() => (window as any).eval("ledgerRows().filter(j=>!j.wp&&j.ch==='Verizon'&&j.st!=='Removed').length"));
    expect(before.all).toBe(total);
    expect(before.all).toBeGreaterThan(100);
    expect(before.done + before.left + before.hold).toBe(before.all);   // the three always add up
    // shooting one Verizon stop moves exactly one from left to done
    await page.evaluate(id => { const w = window as any; w.markShot(id, true); w.render(); }, BOLIVAR);
    const after = await read();
    expect(after.all).toBe(before.all);
    expect(after.done).toBe(before.done + 1);
    expect(after.left).toBe(before.left - 1);
    await expect(page.locator('#vzTotal .vzpie')).toHaveAttribute('aria-label', new RegExp(after.done + ' of ' + after.all));
    // the pie is the ninja under a fog: the "left" cover is there while stops remain, with the red count on it
    await expect(page.locator('#vzTotal .vzpie image')).toHaveCount(1);
    await expect(page.locator('#vzTotal .vzpie [data-cover="left"]')).toHaveCount(1);
    // the red count sits on the fog while a quarter or more of the ninja is still covered; below that (34 of 175 after the 11/10 sync) the
    // numbers under the pie carry it and the pie has no label
    if (after.left / after.all >= 0.25) await expect(page.locator('#vzTotal .vzpie text')).toContainText(String(after.left));
    else await expect(page.locator('#vzTotal .vzpie text')).toHaveCount(0);
    await expect(page.locator('#vzLeft')).toHaveText(String(after.left));
  });

  test('Plan starts from today: past days, finished trips and stale route names are gone, and a stop left on a past day is back in the pool', async ({ page }) => {
    await open(page, state({
      days: [day({ id: 'dPast', date: yesterday(), ids: [BOLIVAR] }), day({ id: 'dNow', date: today(), ids: [LEBANON] })],
      active: 1, activeDate: today(),
      binds: [{ id: '2026-09-25:06:00:W/Cody', date: '2026-09-25', ids: [LEBANON], stops: 1, shot: 0, pay: 100, net: 100, at: 1 }],
    }));
    await expect(page.locator('#s-plan .dchip[data-i]')).toHaveCount(1);                       // today only — yesterday is History's
    await expect(page.locator('#s-plan')).not.toContainText('Route bindings');
    await expect(page.locator('#s-plan')).not.toContainText('Route names');
    await expect(page.locator('#s-plan [data-run]', { hasText: 'Wichita' })).toHaveCount(0);     // a finished trip is not a run to load
    const r = await page.evaluate(([tp, ms]) => { const G: any = window;
      return {
        pool: G.eval('unscheduled().map(j=>j.id)').includes(tp),
        planned: G.eval('PLANNED("' + tp + '")'),
        map: G.eval('(()=>{const v=mapVisible(day()); return [BY["' + tp + '"],BY["' + ms + '"],BY["2026-4522"]].map(v)})()'),
      }; }, [BOLIVAR, LEBANON] as const);
    expect(r.pool).toBe(true);                    // Bolivar was never shot yesterday — it is back to be picked
    expect(r.planned).toBe(false);
    expect(r.map).toEqual([true, true, false]);   // Bolivar to pick, Lebanon on the day, Osage City shot 9/24 — not on the map
  });

  test('Now: the clock, this device, and the stop in hand — the GPS says you are there, start, stop, complete, on to the next', async ({ page }) => {
    const t = today();
    await page.context().grantPermissions(['geolocation']);
    await page.context().setGeolocation({ latitude: 37.6054, longitude: -93.40684 });   // standing at Cellular Sales 108862, Bolivar (the book's lat/lon)
    await open(page, state({ days: [day({ date: t, ids: [BOLIVAR, LEBANON], locked: { at: 1, by: 'tim' } })], activeDate: t, nav: 'today' }), '#s-today');
    const card = page.locator('#s-today .nowcard');
    await expect(card.locator('[data-clock]')).toHaveText(/\d{1,2}:\d{2}/);
    const dev = await page.evaluate(() => JSON.parse(localStorage.getItem('ninja360-device') || '{}'));
    expect(dev.id).toMatch(/^dev-/);
    await expect(page.locator('#devChip')).toContainText(dev.name);
    await expect(card).toContainText('At the stop');          // the GPS put him there — nothing to tap, nothing typed
    await expect(card).toContainText('You are here');
    await expect(card).toContainText('Bolivar');
    await page.locator('#nowStart').click();
    await expect(card).toContainText('Shooting');
    let s = await saved(page);
    expect(s.timers[BOLIVAR].startedAt).toBeTruthy();
    expect(s.checkin[BOLIVAR].dev).toBe(dev.id);
    await page.locator('#nowStop').click();
    await expect(card).toContainText('Shot — confirm');
    await page.locator('#nowDone').click();
    await expect(card).toContainText('Heading to');             // on to the next
    await expect(card).toContainText('2 of 2');
    await expect(card).toContainText('Lebanon');
    await expect(card).toContainText('mi away');
    s = await saved(page);
    expect(s.locks[BOLIVAR]).toMatchObject({ d: t, dev: dev.id });
    expect(s.timers[BOLIVAR].startedAt).toBeUndefined();
    expect(s.devices[dev.id]).toMatchObject({ name: dev.name });
    // one tap names the device, and it stays named
    await page.locator('#devChip').click();
    await page.locator('.sheet [data-devname="iPhone"]').click();
    await page.locator('.sheet #devSave').click();
    await expect(page.locator('#devChip')).toContainText('iPhone');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('ninja360-device') || '{}').name)).toBe('iPhone');
  });

  test('Time check: a device clock minutes off says so on Now', async ({ page }) => {
    await page.route('**/verizon.html', r => r.request().method() === 'HEAD'
      ? r.fulfill({ status: 200, headers: { date: new Date(Date.now() - 10 * 60_000).toUTCString() }, body: '' })
      : r.continue());
    const t = today();
    await open(page, state({ days: [day({ date: t, ids: [BOLIVAR] })], activeDate: t, nav: 'today' }), '#s-today');
    await expect(page.locator('#s-today .nowcard')).toContainText('10 min fast');
  });

  test('GO LIVE waits for a date: an undated day says so instead of offering to publish', async ({ page }) => {
    await open(page, state({ days: [day({ date: '', ids: [BOLIVAR] })], activeDate: '', nav: 'today' }), '#s-today');
    await expect(page.locator('#tGoLive')).toHaveCount(0);
    await expect(page.locator('#s-today .golivecard')).toContainText('no date yet');
  });

  test('Today: the day in drive order with SHOT; GO LIVE writes the journal and marks sent only on a yes', async ({ page }) => {
    const t = today(), AT = Date.now() - 3600_000;
    const posted: any[] = [];
    // the crew copy and the journal, stubbed: an empty crew copy, and a journal that says yes
    await page.route('**/api/state', r => r.request().method() === 'GET'
      ? r.fulfill({ contentType: 'application/json', body: JSON.stringify({ v: 0, updatedAt: 0, state: null }) })
      : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ v: 1, updatedAt: Date.now() }) }));
    await page.route('**/api/journal', r => { posted.push(JSON.parse(r.request().postData() || '{}'));
      r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, id: 'x' + posted.length, at: Date.now() }) }); });
    await open(page, state({
      days: [day({ date: t, ids: [BOLIVAR, LEBANON], locked: { at: 1, by: 'tim' } })], activeDate: t,
      locks: { [BOLIVAR]: { d: t, pts: 100, by: 'tim', with: '', at: AT, sd: t } }, status: { [BOLIVAR]: 'captured' }, by: { [BOLIVAR]: 'tim' },
      sync: { key: 'test-crew-key-0925', v: 0, at: 0 },
      nav: 'now',                                            // an old build's tab lands on Today
    }), '#s-today');
    await noSidewaysScroll(page, 'Today tab');
    await expect(page.locator('#nav button[data-s="run"]')).toHaveCount(0);
    await expect(page.locator('#s-today .runrow')).toHaveCount(2);
    await expect(page.locator('#s-today .runrow.done')).toHaveCount(1);
    await expect(page.locator('#s-today .runrow').first()).toContainText('Lebanon');   // the live stop leads, the shot one sinks
    await expect(page.locator('#s-today [data-shot="' + LEBANON + '"]')).toBeVisible();
    await expect(page.locator('#crewChip')).toContainText('Crew ✓');
    // GO LIVE: Bolivar shot, Lebanon carried — the journal gets the day, the email is confirmed, the date is marked sent
    await page.locator('#tGoLive').click();
    await expect(page.locator('.sheet #glGo')).toBeVisible();
    await expect(page.locator('.sheet input[name="gl-' + LEBANON + '"][value="carry"]')).toBeChecked();
    page.once('dialog', d => d.accept());
    await page.locator('.sheet #glGo').click();
    await expect(page.locator('#s-today .golivecard')).toContainText('email ✓ sent');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ date: t, carried: [LEBANON], skipped: [] });
    expect(posted[0].shot.map((x: any) => x.id)).toEqual([BOLIVAR]);
    let s = await saved(page);
    expect(s.nav).toBe('today');
    expect(s.published[t]).toMatchObject({ shot: [BOLIVAR], carried: [LEBANON], email: 'sent', entry: 'x1' });
    expect(s.report.sent[BOLIVAR]).toMatchObject({ d: t });
    // the server refuses → nothing re-published, the first receipt stands, nothing else marked sent
    await page.unroute('**/api/journal');
    await page.route('**/api/journal', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"no-store"}' }));
    await page.locator('#tGoLive').click();
    await page.locator('.sheet input[name="gl-' + LEBANON + '"][value="skip"]').check();
    await page.locator('.sheet #glGo').click();
    await expect(page.locator('.sheet #glStatus')).toContainText('nothing published');
    s = await saved(page);
    expect(s.published[t].skipped).toEqual([]);
  });

  test('sign-in offers only Tim and Cody; the rest of the crew stays in the book', async ({ page }) => {
    // Tim, 11/7: "everyone but me and Brandon". CREW still holds Gabe, Pavan and Erik — History, Score and the
    // crew-mate picker name them on old runs — but nobody can sign in as them, by tap or by an Access name-match.
    await open(page, state());
    await page.locator('#whoChip').click();
    const names = page.locator('.sheet .shbtn.who');
    await expect(names).toHaveCount(2);
    await expect(names.nth(0)).toContainText('Tim Petet');
    await expect(names.nth(1)).toContainText('Cody Petet');
    const offered = await page.evaluate(() => (window as any).eval('signable().map(x=>x[0])'));
    expect(offered).toEqual(['tim', 'cody']);
    const matched = await page.evaluate(() => {
      const w = window as any;
      return [w.matchCrew('', 'Gabriel Miller'), w.matchCrew('', 'Pavan Ganta'), w.matchCrew('', 'Erik Juergensen'), w.matchCrew('', 'Cody Petet'), w.matchCrew('', 'Tim Petet')];
    });
    expect(matched).toEqual([null, null, null, 'cody', 'tim']);
    const kept = await page.evaluate(() => Object.keys((window as any).eval('CREW')));
    expect(kept).toEqual(['tim', 'gabe', 'cody', 'pavan', 'erik']);
  });

  test('a link made for Cody signs a fresh phone in as Cody, and never overrides a phone that already has somebody', async ({ page, browser }) => {
    // fresh phone (nobody asked yet) opened from Cody's link
    await open(page, state({ who: null, oath: null }), '#s-plan', ROUTE + '?who=cody');
    await expect(page.locator('#whoChip img')).toHaveAttribute('alt', 'Cody');
    expect((await saved(page)).who).toBe('cody');
    // ?who= for somebody the sign-in no longer offers is ignored: a fresh phone starts as Tim
    const p2 = await (await browser.newContext()).newPage();
    await open(p2, state({ who: null, oath: null }), '#s-plan', ROUTE + '?who=gabe');
    expect((await saved(p2)).who).toBe('tim');
    // a phone that is already Tim stays Tim when it opens Cody's link
    const p3 = await (await browser.newContext()).newPage();
    await open(p3, state(), '#s-plan', ROUTE + '?who=cody');
    expect((await saved(p3)).who).toBe('tim');
  });

  test('crew sync: each person gets their own link, ?who= before the # and the key after it', async ({ page }) => {
    await open(page, state({ sync: { key: 'test-crew-key-0925', v: 0, at: 0 }, nav: 'now' }), '#s-today');
    await page.locator('#crewChip').click();
    const cody = page.locator('.sheet #liveLink-cody'), tim = page.locator('.sheet #liveLink-tim');
    await expect(cody).toHaveText(/\/verizon\.html\?who=cody#crew=test-crew-key-0925$/);
    await expect(tim).toHaveText(/\/verizon\.html\?who=tim#crew=test-crew-key-0925$/);
    // the other person's link leads (it is the one you send); your own follows
    await expect(page.locator('.sheet .lab').filter({ hasText: /link$/ })).toHaveText(['Cody’s link', 'Your link']);
    await expect(page.locator('.sheet [data-lcopy="cody"]')).toHaveClass(/prim/);
    await expect(page.locator('.sheet [data-lcopy="tim"]')).toHaveClass(/ghost/);
  });

  // Sign out: the end of the day from the phone in the field — where, miles, room — to the journal, with a text to Tim as the second channel.
  const codyDay = (t: string, AT: number) => state({
    who: 'cody', oath: { who: 'cody', at: 1 }, nav: 'today', activeDate: t,
    sync: { key: 'test-crew-key-0925', v: 0, at: 0 },
    report: { to: '', cc: '', sms: '+1 (555) 010-2030', sent: {} },
    days: [day({ date: t, ids: [BOLIVAR, LEBANON], driver: 'cody', vehicle: 'own', locked: { at: 1, by: 'tim' } })],
    locks: { [BOLIVAR]: { d: t, pts: 100, by: 'cody', with: '', at: AT, sd: t } }, status: { [BOLIVAR]: 'captured' }, by: { [BOLIVAR]: 'cody' },
  });
  const stubCrewCopy = (page: Page) => page.route('**/api/state', r => r.request().method() === 'GET'
    ? r.fulfill({ contentType: 'application/json', body: JSON.stringify({ v: 0, updatedAt: 0, state: null }) })
    : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ v: 1, updatedAt: Date.now() }) }));

  test('sign out: location, miles and room go to the journal, and the text to Tim opens already written', async ({ page }) => {
    const t = today(), AT = Date.now() - 3600_000, posted: any[] = [];
    await page.context().grantPermissions(['geolocation']);
    await page.context().setGeolocation({ latitude: 37.8175, longitude: -96.8829 });   // standing at Victra 118409, El Dorado, KS
    await stubCrewCopy(page);
    await page.route('**/api/journal', r => { posted.push(JSON.parse(r.request().postData() || '{}'));
      r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, id: 'so1', at: Date.now() }) }); });
    await open(page, codyDay(t, AT), '#s-today');
    // Cody gets the one end-of-day button: no GO LIVE, no IDS email
    await expect(page.locator('#tGoLive')).toHaveCount(0);
    await page.locator('#tSignOut').click();
    await expect(page.locator('.sheet #soLoc')).toContainText('Near El Dorado, KS');
    await expect(page.locator('.sheet #soPlace')).toHaveValue('El Dorado, KS');
    expect(parseInt(await page.locator('.sheet #soMiles').inputValue(), 10)).toBeGreaterThan(50);   // worked out from the stop he shot
    await page.locator('.sheet [data-room="hotel"]').click();
    await page.locator('.sheet #soCost').fill('90');
    await page.locator('.sheet #soGo').click();
    await expect(page.locator('.sheet #soStatus')).toContainText('Saved to the crew journal');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: 'signout', by: 'cody', date: t, milesSrc: 'est',
      loc: { place: 'El Dorado, KS' }, room: { type: 'hotel', cost: 90, place: 'El Dorado, KS' }, carried: [], skipped: [] });
    expect(posted[0].loc.lat).toBeCloseTo(37.8175, 3);
    expect(posted[0].shot.map((x: any) => x.id)).toEqual([BOLIVAR]);
    expect(posted[0].cid).toMatch(/^so-[a-z0-9]+$/);
    // the second channel: a text to the saved number, already written
    const href = await page.locator('.sheet #soText').getAttribute('href');
    expect(href).toMatch(/^sms:\+15550102030\?&body=/);
    const body = decodeURIComponent(href!.split('&body=')[1]);
    expect(body).toContain('Cody signed out');
    expect(body).toContain('El Dorado, KS');
    expect(body).toContain('Hotel / motel $90');
    expect(body).toContain('1 shot in the app');
    await page.locator('.sheet #soClose').click();
    await expect(page.locator('#soCard')).toContainText('journal ✓');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('ninja360-runsheet-outbox') || '[]'))).toEqual([]);
  });

  test('sign out: a journal that says no keeps the report on the phone, the text still works, and it goes out later', async ({ page }) => {
    const t = today(), AT = Date.now() - 3600_000, posted: any[] = []; let up = false;
    await page.context().grantPermissions(['geolocation']);
    await page.context().setGeolocation({ latitude: 37.8175, longitude: -96.8829 });
    await stubCrewCopy(page);
    await page.route('**/api/journal', r => up
      ? (posted.push(JSON.parse(r.request().postData() || '{}')), r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, id: 'so2', at: Date.now() }) }))
      : r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"no-store"}' }));
    await open(page, codyDay(t, AT), '#s-today');
    await page.locator('#tSignOut').click();
    await expect(page.locator('.sheet #soPlace')).toHaveValue('El Dorado, KS');
    await page.locator('.sheet #soMiles').fill('312');                       // typed: the odometer wins over the estimate
    await page.locator('.sheet #soGo').click();
    await expect(page.locator('.sheet #soStatus')).toContainText('journal refused');
    await expect(page.locator('.sheet #soStatus')).toContainText('Kept on this phone');
    await expect(page.locator('.sheet #soText')).toBeVisible();              // the backup channel is right there
    let box = await page.evaluate(() => JSON.parse(localStorage.getItem('ninja360-runsheet-outbox') || '[]'));
    expect(box).toHaveLength(1);
    expect(box[0]).toMatchObject({ kind: 'signout', miles: 312, milesSrc: 'typed' });
    await page.locator('.sheet #soClose').click();
    await expect(page.locator('#soCard')).toContainText('not sent yet');
    await expect(page.locator('#soCard')).toContainText('1 report waiting');
    // the journal comes back: the saved report goes out once, and the outbox empties
    up = true;
    expect(await page.evaluate(() => (window as any).flushOutbox())).toBe(1);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: 'signout', miles: 312, by: 'cody' });
    box = await page.evaluate(() => JSON.parse(localStorage.getItem('ninja360-runsheet-outbox') || '[]'));
    expect(box).toEqual([]);
    expect(await page.evaluate(() => (window as any).flushOutbox())).toBe(0);   // nothing left to send twice
  });

  test('Crew journal lists what the phones reported, and the text number rides the crew sync', async ({ page }) => {
    const t = today(), now = Date.now();
    await stubCrewCopy(page);
    await page.route('**/api/journal', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ n: 2, entries: [
      { kind: 'signout', by: 'cody', date: t, at: now - 60_000, miles: 312, milesSrc: 'est', shot: [{ id: BOLIVAR, at: 1, d: t }],
        loc: { lat: 37.8175, lon: -96.8829, acc: 30, place: 'El Dorado, KS' }, room: { type: 'hotel', cost: 90, place: 'El Dorado, KS' } },
      { kind: 'golive', by: 'tim', date: t, at: now - 3600_000, miles: 120, shot: [{ id: BOLIVAR, at: 1, d: t }, { id: LEBANON, at: 1, d: t }] },
    ] }) }));
    await open(page, state({ sync: { key: 'test-crew-key-0925', v: 0, at: 0 }, nav: 'now' }), '#s-today');
    await page.locator('#crewChip').click();
    await page.locator('.sheet #liveSmsTo').fill('816 555 0100');
    await page.locator('.sheet #liveSmsSave').click();
    expect((await saved(page)).report.sms).toBe('816 555 0100');
    await page.evaluate(() => (window as any).closeSheet());
    await page.locator('#crewChip').click();
    await page.locator('.sheet #liveJournal').click();
    const rows = page.locator('.sheet #jrList .idsrow');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Cody');
    await expect(rows.nth(0)).toContainText('signed out');
    await expect(rows.nth(0)).toContainText('El Dorado, KS');
    await expect(rows.nth(0)).toContainText('312 mi (est.)');
    await expect(rows.nth(0)).toContainText('Hotel / motel $90');
    await expect(rows.nth(0).locator('a')).toHaveAttribute('href', /maps\.google\.com\/\?q=37\.8175,-96\.8829/);
    await expect(rows.nth(1)).toContainText('GO LIVE');
    await expect(rows.nth(1)).toContainText('2 shot');
  });

  // ── Tim, 11/7: the newer Cody badge, Newton tagged, and the overnight for the books ──────────────────────────────
  const ev = (page: Page, code: string) => page.evaluate(c => (window as any).eval(c), code);

  test('Cody’s badge is the newer one on the header chip, the who sheet and the banner, and the files load', async ({ page }) => {
    await open(page, state({ who: 'cody', oath: { who: 'cody', at: 1 } }));
    expect(await ev(page, '[CREW.cody.emblem, CREW.cody.badge, CREW.cody.banner].join("|")'))
      .toBe('/assets/crew/web/crew-cody-badge-96.webp|/assets/crew/web/crew-cody-badge-320.webp|/assets/crew/web/crew-cody-badge-320.webp');
    const chip = page.locator('#whoChip img');
    await expect(chip).toHaveAttribute('src', '/assets/crew/web/crew-cody-badge-96.webp');
    await expect.poll(() => chip.evaluate((i: HTMLImageElement) => i.complete ? i.naturalWidth : 0)).toBe(96);
    // the sheet that offers the badge at 320 — fetched for real, a webp with a clear background
    const res = await page.request.get('/assets/crew/web/crew-cody-badge-320.webp');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('image/webp');
  });

  const NEWTON = '2026-5976';   // Victra 118416 — Newton, KS

  test('Newton is tagged "Need to discuss with Tim" once, and its status and ledger do not move', async ({ page }) => {
    await open(page, state({ mig: migBut('newton1107'), notes: {} }));
    const note = () => ev(page, 'S.notes["' + NEWTON + '"]') as Promise<string>;
    expect(await note()).toContain('Need to discuss with Tim');
    expect(await note()).toContain('no 360');
    expect(await ev(page, 'S.mig.newton1107')).toBe(1);
    expect(await ev(page, 'JSON.stringify([S.status["' + NEWTON + '"]||null, S.locks["' + NEWTON + '"]||null])')).toBe('[null,null]');
    await page.reload();
    expect(((await note()).match(/Need to discuss with Tim/g) || []).length).toBe(1);
  });

  test('Newton: a note somebody already wrote on the stop stays, and the tag follows it', async ({ page }) => {
    await open(page, state({ mig: migBut('newton1107'), notes: { [NEWTON]: 'Gate code 4411' } }));
    const n = await ev(page, 'S.notes["' + NEWTON + '"]') as string;
    expect(n.startsWith('Gate code 4411 · Need to discuss with Tim')).toBe(true);
  });

  // Tim, 11/7: Cody's Kansas day pays 150, not 125 — it was an overnight, and the motel receipt is covered. Tim, 11/10: the room in
  // El Dorado was THURSDAY night (11/5). The 150 follows the room: Cody's Thursday if the phone has one, else the Friday route day.
  test('Cody’s overnight: the room was Thursday night 11/5, so Thursday pays 150 and carries the receipt note; Friday and every other day stay at 125', async ({ page }) => {
    const fri = day({ id: 'dfri', date: '2026-11-06', driver: 'cody', vehicle: 'own', ids: [BOLIVAR], note: 'Kansas run.' });
    const thu = day({ id: 'dthu', date: '2026-11-05', driver: 'cody', vehicle: 'own', ids: [LEBANON], note: 'Topeka.' });
    const timThu = day({ id: 'dtim', date: '2026-11-05', ids: [OPKS] });
    await open(page, state({ days: [thu, fri, timThu], mig: migBut('ovn1110') }));
    const d = (id: string) => 'S.days.find(x=>x.id==="' + id + '")';
    // the numbers: a table of Tim's rulings, so they hold with or without the day's note — and only one day gets the 150
    expect(JSON.parse(await ev(page, 'JSON.stringify([dayCosts(' + d('dthu') + ').crew, dayCosts(' + d('dfri') + ').crew, dayCosts(' + d('dtim') + ').crew])')))
      .toEqual([150, 125, 0]);
    // the words: Thursday's day carries the ruling and the receipt, once; Friday's note is untouched
    const note = () => ev(page, d('dthu') + '.note') as Promise<string>;
    expect((await note()).startsWith('Topeka. · Overnight in El Dorado: the room was Thursday night 11/5 (Tim, 11/10), so this day pays 150 pts, not 125.')).toBe(true);
    expect(await note()).toContain('Motel receipt covered');
    expect(await note()).toContain('photo still owed');
    expect(await ev(page, d('dfri') + '.note')).toBe('Kansas run.');
    expect(await ev(page, 'S.mig.ovn1110')).toBe(1);
    await page.reload();
    expect(((await note()).match(/Overnight in El Dorado/g) || []).length).toBe(1);
  });

  test('11/16 West KS run: Cody solo, not Tim — the day’s driver and each stop’s shooter become Cody, and nothing else moves', async ({ page }) => {
    const RUN = ['2026-6638', '2026-6830', '2026-7727', '2026-7860', '2026-8402', '2026-8633', '2026-8981'];
    const mon = day({ id: 'd1116', date: '2026-11-16', ids: RUN, note: 'West KS.' });
    const other = day({ id: 'dother', date: '2026-11-17', ids: [BOLIVAR] });
    const by = Object.fromEntries([...RUN.map(id => [id, 'tim']), [BOLIVAR, 'tim']]);
    await open(page, state({ days: [mon, other], by, mig: migBut('cody1116') }));
    const d = (id: string) => 'S.days.find(x=>x.id==="' + id + '")';
    expect(await ev(page, 'driverOf(' + d('d1116') + ')')).toBe('cody');
    // the six that IDS has not banked stay on the day; Pratt does not — IDS has it captured 10/13, and a plan on 11/16 that still carries a stop
    // shot before it reads as a return drive (fixRun1116, every boot)
    expect(await ev(page, 'JSON.stringify(' + d('d1116') + '.ids)')).toBe(JSON.stringify(RUN.slice(1)));
    expect(await ev(page, d('d1116') + '.note')).toBe('West KS.');
    expect(await ev(page, 'JSON.stringify(RUN_1116.map(i=>S.by[i]))')).toBe(JSON.stringify(RUN.map(() => 'cody')));
    expect(await ev(page, 'RUN_1116.reduce((t,i)=>t+BY[i].p,0)')).toBe(700);
    expect(await ev(page, 'driverOf(' + d('dother') + ')')).toBe('tim');
    expect(await ev(page, 'S.by["' + BOLIVAR + '"]')).toBe('tim');
    expect(await ev(page, 'S.mig.cody1116')).toBe(1);
  });

  test('11/16 West KS run: a phone without the day yet leaves the flag unset, so it still corrects the day later', async ({ page }) => {
    await open(page, state({ mig: migBut('cody1116') }));
    expect(await ev(page, '!!S.mig.cody1116')).toBe(false);
  });

  test('11/16 West KS: the six IDS does not carry yet are SHOT on 11/16 by Cody, Pratt is IDS’s from 10/13, and nothing else moves', async ({ page }) => {
    const PRATT = '2026-6638', SIX = ['2026-6830', '2026-7727', '2026-7860', '2026-8402', '2026-8633', '2026-8981'], RUN = [PRATT, ...SIX];
    const mon = day({ id: 'd1116', date: '2026-11-16', ids: RUN, note: 'West KS.' });
    const other = day({ id: 'dother', date: '2026-11-17', ids: [BOLIVAR] });
    await open(page, state({ days: [mon, other], active: 1, activeDate: '2026-11-17', by: Object.fromEntries(RUN.map(id => [id, 'tim'])), mig: migBut('cody1116', 'cody1116b') }));
    // the red pins of Tim's screenshot: each of the six is a field lock now — 11/16, Cody, 100 pts, not an IDS lock — and owes no visit
    for (const id of SIX) {
      expect(await ev(page, 'JSON.stringify((()=>{const l=lockOf("' + id + '");return [l.d,l.by,l.pts,!!l.ids]})())'), id).toBe('["2026-11-16","cody",100,false]');
      expect(await ev(page, 'NEEDSVISIT(BY["' + id + '"])'), id + ' no longer owes a visit').toBe(false);
      expect(await ev(page, 'S.by["' + id + '"]'), id + ' shooter').toBe('cody');
      expect(await ev(page, 'mapVisible(day())(BY["' + id + '"])'), id + ' is off the map on another day (Great Bend is back on it, orange: its VDS video is owed, 12/23)').toBe(id === '2026-7727');
    }
    // Pratt: the book mirrors the IDS Completed tab (captured 10/13, invoiced 11/14), and IDS already has it, so the IDS tab does not ask again
    expect(await ev(page, 'JSON.stringify((()=>{const l=lockOf("2026-6638");return [l.d,l.by,!!l.ids]})())')).toBe('["2026-10-13","IDS",true]');
    expect(await ev(page, 'BY["2026-6638"].inv')).toBe('INV-000151');
    expect(await ev(page, 'datesToReport().some(l=>l.id==="2026-6638")')).toBe(false);
    // History: 11/16 is six stops and 600 pts — Pratt’s 100 stay on 10/13, where IDS banked them
    expect(await ev(page, 'JSON.stringify(historyDays().filter(d=>d.d==="2026-11-16").map(d=>[d.d,d.n,d.pts]))')).toBe('[["2026-11-16",6,600]]');
    expect(await ev(page, 'JSON.stringify(historyDays().filter(d=>d.d==="2026-10-13").map(d=>d.rows.some(r=>r.id==="2026-6638")))')).toBe('[true]');
    // the six are now what the IDS tab asks Tim to report, under 11/16
    expect(await ev(page, 'JSON.stringify(datesToReport().filter(l=>l.d==="2026-11-16").map(l=>l.id).sort())')).toBe(JSON.stringify([...SIX].sort()));
    // nothing else moved: another open stop still owes its visit, the flag is set, the day keeps its stops and its Cody driver
    expect(await ev(page, 'LOCKED("' + BOLIVAR + '")')).toBe(false);
    expect(await ev(page, 'S.mig.cody1116b')).toBe(1);
    expect(await ev(page, 'JSON.stringify(S.days.find(d=>d.id==="d1116").ids)'), 'Pratt comes off the 11/16 plan: IDS has it from 10/13').toBe(JSON.stringify(SIX));
    expect(await ev(page, 'driverOf(S.days.find(d=>d.id==="d1116"))')).toBe('cody');
  });

  test('11/16 West KS: a tap in the field stays (Tim’s tap on Cody’s run becomes Cody’s), an un-shot after that night wins, and another day is left alone', async ({ page }) => {
    const [A, B, C] = ['2026-6830', '2026-7727', '2026-7860'];
    const tap = Date.parse('2026-11-17T01:00:00Z'), unshotAt = Date.parse('2026-11-17T12:00:00Z');
    const locks = { [A]: { d: '2026-11-16', pts: 100, by: 'tim', with: '', at: tap, sd: '2026-11-16' }, [C]: { d: '2026-11-17', pts: 100, by: 'tim', with: '', at: tap, sd: '2026-11-17' } };
    await open(page, state({ locks, unshot: { [B]: { at: unshotAt, by: 'tim' } }, mig: migBut('cody1116b') }));
    expect(await ev(page, 'JSON.stringify([S.locks["' + A + '"].d,S.locks["' + A + '"].by,S.locks["' + A + '"].at])')).toBe(JSON.stringify(['2026-11-16', 'cody', tap]));   // re-attributed; its date and time kept
    expect(await ev(page, 'LOCKED("' + B + '")'), 'un-shot after that night: it stays to shoot').toBe(false);
    expect(await ev(page, 'JSON.stringify([S.locks["' + C + '"].d,S.locks["' + C + '"].by])'), 'dated another day: not part of the 11/16 run').toBe('["2026-11-17","tim"]');
  });

  test('11/16 West KS: a device that has already applied it does not lock the six again', async ({ page }) => {
    await open(page, state());   // every flag applied, cody1116b and ids1118 included
    for (const id of ['2026-6830', '2026-7727', '2026-7860', '2026-8402', '2026-8633', '2026-8981']) expect(await ev(page, 'NEEDSVISIT(BY["' + id + '"])'), id).toBe(true);
    for (const id of ['2026-7702', '2026-8145']) expect(await ev(page, 'NEEDSVISIT(BY["' + id + '"])'), id + ' (Wellington, Winfield)').toBe(true);
  });

  // ---- 11/18: the IDS Master tab gives nine of Cody's stops an onsite date, each confirmed by the Theta card's GPS ----
  const IDS9: [string, string][] = [['2026-5976', '2026-11-06'], ['2026-7702', '2026-11-07'], ['2026-8145', '2026-11-07'],
    ['2026-8633', '2026-11-13'], ['2026-8402', '2026-11-13'], ['2026-7727', '2026-11-13'], ['2026-7860', '2026-11-14'], ['2026-8981', '2026-11-14'], ['2026-6830', '2026-11-14']];
  const SIX9 = IDS9.slice(3).map(([id]) => id);
  const IDS9IDS = IDS9.map(([id]) => id);
  const at2300 = (d: string) => Date.parse(d + 'T23:00:00Z');
  const lockRow = (id: string) => 'JSON.stringify((()=>{const l=lockOf("' + id + '");return [l.d,l.by,l.pts,l.sd,l.at,!!l.ids,S.by["' + id + '"],S.status["' + id + '"]]})())';

  test('IDS Master 11/18: the nine Cody stops are SHOT on the days IDS has them — the West KS six leave 11/16, Newton, Wellington and Winfield join, nothing is dated 11/16', async ({ page }) => {
    const RUN = ['2026-6638', ...SIX9];
    const mon = day({ id: 'd1116', date: '2026-11-16', driver: 'cody', vehicle: 'own', ids: RUN, note: 'West KS.', locked: { at: 1, by: 'tim' } });
    const other = day({ id: 'dother', date: tomorrow(), ids: [BOLIVAR] });
    // a phone that ran cody1116b last night: the six are locks on Monday 11/16
    const old = Object.fromEntries(SIX9.map(id => [id, { d: '2026-11-16', pts: 100, by: 'cody', with: '', at: at2300('2026-11-16'), sd: '2026-11-16' }]));
    await open(page, state({ days: [mon, other], active: 1, activeDate: tomorrow(), locks: old,
      by: Object.fromEntries(SIX9.map(id => [id, 'cody'])), status: Object.fromEntries(SIX9.map(id => [id, 'captured'])), mig: migBut('ids1118') }));
    // each of the nine: a field lock on IDS's day, Cody, 100 pts, stamped at the end of that day (so a crew merge prefers it to the 11/16 one)
    for (const [id, date] of IDS9) {
      expect(await ev(page, lockRow(id)), id).toBe(JSON.stringify([date, 'cody', 100, date, at2300(date), false, 'cody', 'captured']));
      expect(await ev(page, 'NEEDSVISIT(BY["' + id + '"])'), id + ' owes no visit').toBe(false);
    }
    expect(await ev(page, 'S.mig.ids1118')).toBe(1);
    // History: the days IDS has them on — Newton joins Friday’s Kansas four, Wellington and Winfield join Saturday’s three Ozark stops — and nothing on Monday 11/16
    expect(await ev(page, 'JSON.stringify(historyDays().filter(d=>d.d>="2026-11-06"&&d.d<="2026-11-16").map(d=>[d.d,d.n,d.pts,d.rows.filter(r=>r.ret).length]))'))
      .toBe('[["2026-11-14",3,300,0],["2026-11-13",3,300,0],["2026-11-07",5,500,0],["2026-11-06",5,500,0]]');
    // the Monday plan day is gone and the day you were on stays the active one (it shifted two places in the list)
    expect(await ev(page, 'S.days.some(d=>d.date==="2026-11-16")')).toBe(false);
    expect(await ev(page, 'S.days[S.active].id')).toBe('dother');
    // Cody’s two West KS days are plan days now — a Cody day each, the stops in the Theta card’s frame order
    expect(await ev(page, 'JSON.stringify(S.days.filter(d=>d.date==="2026-11-13"||d.date==="2026-11-14").map(d=>[d.date,driverOf(d),d.vehicle,!!d.locked,d.startKey,d.endKey,d.ids]))'))
      .toBe(JSON.stringify([['2026-11-13', 'cody', 'own', true, 'home', 'job:2026-7727', ['2026-8633', '2026-8402', '2026-7727']],
        ['2026-11-14', 'cody', 'own', true, 'job:2026-7727', 'home', ['2026-7860', '2026-8981', '2026-6830']]]));
    // IDS already has these dates: the IDS tab does not ask Tim to report them, and says what it was told
    expect(await ev(page, 'JSON.stringify(datesToReport().map(l=>l.id).filter(i=>' + JSON.stringify(IDS9IDS) + '.includes(i)))')).toBe('[]');
    for (const [id, date] of IDS9) expect(await ev(page, 'idsSent()["' + id + '"].d'), id + ' sent date').toBe(date);
    // the book carries IDS’s note on each; Pratt is untouched
    for (const [id] of IDS9) expect(await ev(page, 'BY["' + id + '"].hs'), id).toMatch(/IDS Master tab \(read 11\/18\): shot \d\d\/\d\d by Cody, confirmed by Theta card GPS 11\/18 \(R00\d+-\d+\)/);
    expect(await ev(page, 'lockOf("2026-6638").d')).toBe('2026-10-13');
    // the points: 900 for the nine, on top of whatever else is banked
    expect(await ev(page, JSON.stringify(IDS9IDS) + '.reduce((t,i)=>t+lockOf(i).pts,0)')).toBe(900);
  });

  test('IDS Master 11/18: the drive reads Cody solo on 11/13 and 11/14, Cody’s Kansas Friday with Newton, and two runs on Saturday 11/7 — Tim’s three and Cody’s two', async ({ page }) => {
    await open(page, state({ mig: migBut('ids1118') }));
    const rec = async (date: string) => JSON.parse(await ev(page, 'JSON.stringify(drivenDays().filter(d=>d.date==="' + date + '").map(d=>({who:d.driver,mi:d.miles,logged:d.logged,stops:d.ids.length})))'));
    expect(await rec('2026-11-13')).toMatchObject([{ who: 'cody', logged: false, stops: 3 }]);
    expect(await rec('2026-11-14')).toMatchObject([{ who: 'cody', logged: false, stops: 3 }]);
    expect(await rec('2026-11-06')).toMatchObject([{ who: 'cody', logged: false, stops: 5 }]);          // the Kansas four and Newton
    const sat = await rec('2026-11-07');
    expect(sat.map(r => [r.who, r.stops])).toEqual([['cody', 2], ['tim', 3]]);                          // Wellington, Winfield — and Stockton, Branson West, Ava (the other driver’s run is listed first)
    expect(sat[1]).toMatchObject({ mi: 365.2, logged: true });                                          // QuickBooks is Tim’s car only
    expect(sat[0].logged, 'Cody’s count is not in').toBe(false);
    expect(await rec('2026-11-16'), 'no drive on Monday 11/16').toEqual([]);
    // the History row for Saturday names the two runs
    const row = JSON.parse(await ev(page, 'JSON.stringify((()=>{const d=historyDays().find(x=>x.d==="2026-11-07");return [d.n,d.solo,d.runs.map(r=>[r.who,r.n])]})())'));
    expect(row).toEqual([5, null, [['cody', 2], ['tim', 3]]]);
    await page.locator('nav button[data-s="history"]').click();
    await expect(page.locator('#s-history')).toContainText('Cody 2 & Tim 3 on separate runs');
  });

  test('IDS Master 11/18: with a Tim plan day on Saturday 11/7 the drive still splits Cody’s two from Tim’s three', async ({ page }) => {
    const sat = day({ id: 'dsat', date: '2026-11-07', ids: ['2026-4909', '2026-5726', '2026-7375'], locked: { at: 1, by: 'tim' } });
    await open(page, state({ days: [sat], mig: migBut('ids1118') }));
    const rec = JSON.parse(await ev(page, 'JSON.stringify(drivenDays().filter(d=>d.date==="2026-11-07").map(d=>[d.driver,d.ids.length,d.day.id==="dsat"]))'));
    expect(rec).toEqual([['cody', 2, false], ['tim', 3, true]]);
  });

  test('IDS Master 11/18: a device that has run none of the 11/16 corrections ends in the same place — no lock is ever dated 11/16', async ({ page }) => {
    const mon = day({ id: 'd1116', date: '2026-11-16', ids: ['2026-6638', ...SIX9], note: 'West KS.' });
    const other = day({ id: 'dother', date: '2026-11-17', ids: [BOLIVAR] });
    await open(page, state({ days: [mon, other], active: 1, activeDate: '2026-11-17', mig: migBut('cody1116', 'cody1116b', 'ids1118') }));
    for (const [id, date] of IDS9) expect(await ev(page, 'lockOf("' + id + '").d'), id).toBe(date);
    expect(await ev(page, 'Object.values(S.locks).some(l=>l.d==="2026-11-16")')).toBe(false);
    expect(await ev(page, 'S.days.some(d=>d.date==="2026-11-16")')).toBe(false);
    expect(await ev(page, 'JSON.stringify(historyDays().map(d=>d.d).filter(d=>d>="2026-11-13"))')).toBe('["2026-12-15","2026-12-11","2026-12-10","2026-12-09","2026-11-30","2026-11-19","2026-11-18","2026-11-14","2026-11-13"]');   // 12/11: Tim's full scan of 92531 (IDS Completed tab, read 12/21);   // 12/09: Cody’s five on INV-000157 (IDS Completed tab, 12/11);   // 11/30: Old Navy 6708 (in the book since 12/7);   // 11/19: Rolla and Saint Robert, 11/18: Sullivan — banked by IDS, off the run sheet   // 12/10: Perryville, Cape Girardeau, Dexter and Poplar Bluff on INV-000157 (IDS Completed tab, 12/11)
  });

  test('IDS Master 11/18: a tap on IDS’s day stays (Tim’s tap on Cody’s stop becomes Cody’s), a tap on another day takes IDS’s date, and an un-shot after the shoot day wins', async ({ page }) => {
    const [HAYS, GB, DODGE, LIB] = ['2026-8402', '2026-7727', '2026-7860', '2026-6830'];
    const tapOn = Date.parse('2026-11-14T20:00:00Z'), tapLate = Date.parse('2026-11-18T14:00:00Z'), unshotAt = Date.parse('2026-11-15T12:00:00Z');
    const locks = {
      [DODGE]: { d: '2026-11-14', pts: 100, by: 'tim', with: '', at: tapOn, sd: '2026-11-14' },     // on the day, by Tim on Cody’s stop
      [LIB]: { d: '2026-11-18', pts: 100, by: 'cody', with: '', at: tapLate, sd: '2026-11-18' },     // at the desk on the 18th
    };
    await open(page, state({ locks, unshot: { [GB]: { at: unshotAt, by: 'tim' } }, mig: migBut('ids1118') }));
    expect(await ev(page, 'JSON.stringify([S.locks["' + DODGE + '"].d,S.locks["' + DODGE + '"].by,S.locks["' + DODGE + '"].at])')).toBe(JSON.stringify(['2026-11-14', 'cody', tapOn]));   // re-attributed; its day and time kept
    expect(await ev(page, 'JSON.stringify([S.locks["' + LIB + '"].d,S.locks["' + LIB + '"].sd,S.locks["' + LIB + '"].by,S.locks["' + LIB + '"].at])')).toBe(JSON.stringify(['2026-11-14', '2026-11-14', 'cody', at2300('2026-11-14')]));
    expect(await ev(page, 'LOCKED("' + GB + '")'), 'un-shot after the shoot day: it stays to shoot').toBe(false);
    expect(await ev(page, 'lockOf("' + HAYS + '").d')).toBe('2026-11-13');
    // the Friday plan day carries only what the ledger has on that day
    expect(await ev(page, 'JSON.stringify(S.days.find(d=>d.date==="2026-11-13").ids)')).toBe(JSON.stringify(['2026-8633', HAYS]));
  });

  test('IDS Master 11/18: a crew copy from a phone still on 11/16 does not bring the old dates or the Monday plan back', async ({ page }) => {
    await open(page, state({ mig: migBut('ids1118') }));
    const remote = {
      locks: Object.fromEntries(SIX9.map(id => [id, { d: '2026-11-16', pts: 100, by: 'cody', with: '', at: at2300('2026-11-16'), sd: '2026-11-16' }])),
      days: [day({ id: 'd1116', date: '2026-11-16', driver: 'cody', vehicle: 'own', ids: ['2026-6638', ...SIX9], locked: { at: 1, by: 'tim' } })],
      mig: migBut('ids1118'), by: Object.fromEntries(SIX9.map(id => [id, 'cody'])), status: Object.fromEntries(SIX9.map(id => [id, 'captured'])),
    };
    await ev(page, 'mergeShared(' + JSON.stringify(remote) + '); dirtyLocal()');
    for (const id of SIX9) expect(await ev(page, 'lockOf("' + id + '").d'), id + ' keeps IDS’s day through the merge').toBe(IDS9.find(([i]) => i === id)![1]);
    expect(await ev(page, 'S.days.some(d=>d.date==="2026-11-16")'), 'the Monday plan day does not come back').toBe(false);
    // the merge took the old copy’s days and flags; the next boot puts Cody’s two days back without touching a lock
    await page.reload();
    expect(await ev(page, 'S.days.filter(d=>d.date==="2026-11-13"||d.date==="2026-11-14").length')).toBe(2);
    expect(await ev(page, 'S.days.some(d=>d.date==="2026-11-16")')).toBe(false);
    for (const [id, date] of IDS9) expect(await ev(page, 'lockOf("' + id + '").d'), id).toBe(date);
  });

  test('IDS Master 11/18: the Monday 11/16 plan day is cleaned on every boot, keeps what is not part of the run, and Newton’s follow-up stays on its card', async ({ page }) => {
    const locks = Object.fromEntries(IDS9.map(([id, d]) => [id, { d, pts: 100, by: 'cody', with: '', at: at2300(d), sd: d }]));
    const mon = day({ id: 'd1116', date: '2026-11-16', driver: 'cody', vehicle: 'own', ids: ['2026-6638', ...SIX9, BOLIVAR], locked: { at: 1, by: 'tim' } });
    await open(page, state({ days: [mon], locks }));   // every flag applied: this is the every-boot clean-up, not the migration
    expect(await ev(page, 'JSON.stringify(S.days.find(d=>d.id==="d1116").ids)'), 'only the run comes off').toBe(JSON.stringify([BOLIVAR]));
    // IDS’s note does not say Newton’s upload is finished, so the “images incomplete” follow-up stays
    expect(await ev(page, 'LOCKED("2026-5976")')).toBe(true);
    expect(await ev(page, 'followRows().some(j=>j.id==="2026-5976")')).toBe(true);
  });

  // ---- 11/18: Cody is on the road. Tim: "Sullivan and Rolla" today, "the rest hypothetically tomorrow" ----
  const SULLIVAN = '2026-6841', ROLLA = '2026-4877', DEXTER = '2026-5804';
  // Potosi, Desloge, Farmington, Poplar Bluff, West Plains, Mountain Grove, Houston, Saint Robert — the shortest order from Rolla home
  const REST = ['2026-4622', '2026-6970', '2026-5006', '2026-8820', '2026-8615', '2026-5941', '2026-7036', '2026-4576'];
  const NINE = [SULLIVAN, '2026-4576', '2026-7036', '2026-5941', '2026-8615', '2026-4622', '2026-6970', '2026-5006', '2026-8820'];   // the one-day plan Tim pasted
  // Rolla and Saint Robert (11/30), Sullivan (12/2) and Houston, Mountain Grove and West Plains (12/4: Tim shot those three 12/2) are shot and off the run sheet (RETIRED): a plan day never carries them, so today's day is empty and the draft has four
  const STROBERT = '2026-4576';
  const SHOT_12_2 = ['2026-7036', '2026-5941', '2026-8615'];   // Houston, Mountain Grove, West Plains: Tim, Wed 12/2
  const SHOT_12_11 = ['2026-4622', '2026-6970', '2026-5006', '2026-8820'];   // Potosi, Desloge, Farmington (Cody, Wed 12/9) and Poplar Bluff (Cody, Thu 12/10)
  // since 12/11 every one of the eight is shot and off the run sheet, so the draft for 11/19 comes up empty
  const REST_LIVE = REST.filter(id => id !== STROBERT && !SHOT_12_2.includes(id) && !SHOT_12_11.includes(id));
  const noon1118 = (page: Page) => page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
  const twoDays = 'JSON.stringify(S.days.filter(d=>d.date==="2026-11-18"||d.date==="2026-11-19").map(d=>[d.date,driverOf(d),d.vehicle,!!d.locked,d.startKey,d.endKey,d.ids]))';

  test('Cody’s trip 11/18: today’s locked plan and the draft for tomorrow — the nine-stop one-day plan is gone, and Sullivan, Rolla, Saint Robert, Houston, Mountain Grove and West Plains (shot, off the run sheet) are not on either day', async ({ page }) => {
    await noon1118(page);
    const nine = day({ id: 'dnine', date: '2026-11-18', driver: 'cody', vehicle: 'own', ids: NINE, locked: { at: 1, by: 'tim' } });
    const later = day({ id: 'dlater', date: '2026-11-25', ids: [BOLIVAR] });   // somebody else’s later plan stays as it is
    await open(page, state({ days: [nine, later], active: 0, activeDate: '2026-11-18', mig: migBut('cody1118plan') }));
    expect(await ev(page, twoDays)).toBe(JSON.stringify([
      ['2026-11-18', 'cody', 'own', true, 'home', 'job:2026-4877', []],
      ['2026-11-19', 'cody', 'own', false, 'job:2026-4877', 'home', REST_LIVE]]));
    expect(await ev(page, 'S.days.some(d=>d.id==="dnine")'), 'the one-day nine-stop plan comes apart').toBe(false);
    expect(await ev(page, 'JSON.stringify(S.days.find(d=>d.id==="dlater").ids)')).toBe(JSON.stringify([BOLIVAR]));
    expect(await ev(page, 'S.days[S.active].date'), 'the app opens on today’s day').toBe('2026-11-18');
    // Sullivan and Rolla are shot and gone, so nothing is PLANNED today and the IDS update asks for nothing; tomorrow's four are a draft — unplanned, and IDS is not told
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify([SULLIVAN, ROLLA, ...REST_LIVE]) + '.map(i=>PLANNED(i)))')).toBe(JSON.stringify([false, false, ...REST_LIVE.map(() => false)]));
    expect(await ev(page, 'JSON.stringify(idsNamedNeeds().filter(i=>' + JSON.stringify([SULLIVAN, ROLLA, ...REST]) + '.includes(i)).sort())')).toBe('[]');
    // the ones that came off are remembered on the days that named them
    expect(await ev(page, 'JSON.stringify([S.days.find(d=>d.date==="2026-11-18").retired.slice().sort(),S.days.find(d=>d.date==="2026-11-19").retired])')).toBe(JSON.stringify([[ROLLA, SULLIVAN].sort(), REST.filter(id => !REST_LIVE.includes(id))]));   // the draft remembers West Plains, Mountain Grove, Houston and Saint Robert, in the plan's order
    // the draft says so, and no stop is on two live days
    expect(await ev(page, 'S.days.find(d=>d.date==="2026-11-19").note')).toMatch(/^HYPOTHETICAL/);
    expect(await ev(page, 'JSON.stringify(Object.values(assigned()).length)')).toBe(await ev(page, 'JSON.stringify(Object.keys(assigned()).length)'));
    expect(await ev(page, 'S.mig.cody1118plan')).toBe(1);
    await page.reload();
    expect(await ev(page, twoDays), 'a second boot does not run it again').toBe(JSON.stringify([
      ['2026-11-18', 'cody', 'own', true, 'home', 'job:2026-4877', []],
      ['2026-11-19', 'cody', 'own', false, 'job:2026-4877', 'home', REST_LIVE]]));
  });

  test('Cody’s trip 11/18: with nothing on those dates yet the two days are simply made', async ({ page }) => {
    await noon1118(page);
    await open(page, state({ days: [day({ id: 'dfar', date: '2026-12-01' })], activeDate: '2026-12-01', mig: migBut('cody1118plan') }));
    expect(await ev(page, twoDays)).toBe(JSON.stringify([
      ['2026-11-18', 'cody', 'own', true, 'home', 'job:2026-4877', []],
      ['2026-11-19', 'cody', 'own', false, 'job:2026-4877', 'home', REST_LIVE]]));
    expect(await ev(page, 'JSON.stringify(S.days.find(d=>d.id==="dfar").ids)'), 'another day is untouched').toBe(JSON.stringify([BOLIVAR, LEBANON]));
  });

  test('Cody’s trip 11/18: a Cody day already on 11/19 that carries another stop keeps its note and the stop, and gains the four', async ({ page }) => {
    await noon1118(page);
    const thu = day({ id: 'dthu', date: '2026-11-19', driver: 'cody', vehicle: 'own', ids: [BOLIVAR], note: 'Mine.' });   // Dexter held this place until Cody shot it 12/11
    await open(page, state({ days: [thu], active: 0, activeDate: '2026-11-19', mig: migBut('cody1118plan') }));
    expect(await ev(page, 'JSON.stringify(S.days.filter(d=>d.date==="2026-11-19").map(d=>[d.id,d.note,d.ids]))')).toBe(JSON.stringify([['dthu', 'Mine.', [...REST_LIVE, BOLIVAR]]]));
    expect(await ev(page, 'JSON.stringify(S.days.find(d=>d.date==="2026-11-18").ids)')).toBe(JSON.stringify([]));
  });

  test('Cody’s trip 11/18: a device that has already applied it leaves the plan as Tim set it', async ({ page }) => {
    await noon1118(page);
    const nine = day({ id: 'dnine', date: '2026-11-18', driver: 'cody', vehicle: 'own', ids: NINE });
    await open(page, state({ days: [nine], active: 0, activeDate: '2026-11-18' }));   // every flag applied
    expect(await ev(page, 'JSON.stringify(S.days.map(d=>[d.id,d.ids.length]))'), 'all nine are shot and off the run sheet (Potosi, Desloge, Farmington and Poplar Bluff since Cody’s 12/9–12/11), so they come off the day like they do on any day').toBe('[["dnine",0]]');
  });

  test('Cody’s overnight: with no Thursday on the phone the Friday route day carries the 150, and the 11/7 note that named Friday night is replaced', async ({ page }) => {
    const old = 'Overnight in El Dorado: the day pays 150 pts, not 125 (Tim, 11/7). Motel receipt covered — Cody says 90 pts; booked at what the receipt says, photo still owed.';
    const fri = day({ id: 'dfri', date: '2026-11-06', driver: 'cody', vehicle: 'own', ids: [BOLIVAR], note: 'Kansas run. · ' + old });
    await open(page, state({ days: [fri], mig: migBut('ovn1110') }));
    expect(await ev(page, 'dayCosts(S.days.find(x=>x.id==="dfri")).crew')).toBe(150);
    const note = (await ev(page, 'S.days.find(x=>x.id==="dfri").note')) as string;
    expect(note.startsWith('Kansas run. · Overnight in El Dorado: the room was Thursday night 11/5')).toBe(true);
    expect(note).not.toContain('(Tim, 11/7)');
    expect((note.match(/Overnight in El Dorado/g) || []).length).toBe(1);
    // and the moment the phone gets a Cody Thursday the 150 moves to it — never both
    await page.evaluate(() => { const G = window as any; G.eval('S.days.push(Object.assign(blankDay("2026-11-05"),{id:"dlate",driver:"cody",vehicle:"own"}))'); });
    expect(JSON.parse(await ev(page, 'JSON.stringify([dayCosts(S.days.find(x=>x.id==="dlate")).crew, dayCosts(S.days.find(x=>x.id==="dfri")).crew])'))).toEqual([150, 125]);
  });

  test('Cody’s overnight note waits for the day: no Thursday or Friday on the phone sets no flag, and the 125 stands elsewhere', async ({ page }) => {
    await open(page, state({ days: [day({ id: 'dwed', date: '2026-11-04', driver: 'cody', vehicle: 'own', ids: [LEBANON] })], mig: migBut('ovn1110') }));
    expect(await ev(page, '!!S.mig.ovn1110')).toBe(false);
    expect(await ev(page, 'dayCosts(S.days.find(x=>x.id==="dwed")).crew')).toBe(125);
  });

  // ── phone widths (Tim, 11/7: "check mobile responsiveness") ────────────────────────────────────────────────────
  // A phone that is handed a page wider than itself grows its layout viewport to fit, so clientWidth follows the overflow and
  // noSidewaysScroll() cannot see it: these compare the page against the width the phone really is.
  const TABS = ['today', 'plan', 'clusters', 'app', 'board', 'history', 'oct'];
  const showTab = (page: Page, tab: string) => page.evaluate(t => (document.querySelector('#nav button[data-s="' + t + '"]') as HTMLElement).click(), tab);

  test('phone widths: no tab scrolls sideways at 320, 360 or 390 px', async ({ page }) => {
    await open(page, state());
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      for (const tab of TABS) {
        await showTab(page, tab);
        await page.waitForTimeout(200);
        const sw = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
        expect(sw, tab + ' tab at ' + width + ' px must fit the screen').toBeLessThanOrEqual(width);
      }
    }
  });

  test('phone widths: the header keeps its title and its buttons apart, and stays readable in the light theme', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await open(page, state());
    for (const width of [320, 360, 390, 412]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(100);
      const g = await page.evaluate(() => {
        const rect = (e: Element) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
        const text = (sel: string) => { const rg = document.createRange(); rg.selectNodeContents(document.querySelector(sel)!); return rect(rg as unknown as Element); };
        const rgb = (getComputedStyle(document.querySelector('header .hrow')!).backgroundColor.match(/\d+/g) || ['255', '255', '255']).map(Number);
        return { words: [text('.hbrand h1'), text('.hbrand .sub')], btns: [...document.querySelectorAll('.hbtns button')].map(rect),
          lum: (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 };
      });
      const hit = g.btns.some(b => g.words.some(w => b.l < w.r && b.r > w.l && b.t < w.b && b.b > w.t));
      expect(hit, 'title or tagline under a button at ' + width + ' px').toBe(false);
      expect(g.lum, 'a dark box behind the header\'s light text at ' + width + ' px').toBeLessThan(0.3);
    }
  });

  test('phone sheets: fields are 16 px so the page does not zoom, the number field is styled, and the journal map link is a real target', async ({ page }) => {
    const t = today();
    await stubCrewCopy(page);
    await page.route('**/api/journal', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ n: 1, entries: [
      { kind: 'signout', by: 'cody', date: t, at: Date.now() - 60_000, miles: 312, milesSrc: 'est', shot: [],
        loc: { lat: 37.8175, lon: -96.8829, acc: 30, place: 'El Dorado, KS' }, room: { type: 'hotel', cost: 90, place: 'El Dorado, KS' } }] }) }));
    await open(page, state({ who: 'cody', oath: { who: 'cody', at: 1 }, sync: { key: 'test-crew-key-0925', v: 0, at: 0 }, nav: 'now' }), '#s-today');
    await page.setViewportSize({ width: 360, height: 740 });
    const metrics = (sel: string) => page.locator(sel).evaluate((e: Element) => ({ font: parseFloat(getComputedStyle(e).fontSize), h: e.getBoundingClientRect().height, w: e.getBoundingClientRect().width, border: getComputedStyle(e).borderTopWidth }));
    await page.locator('#tSignOut').click();
    for (const id of ['#soPlace', '#soMiles']) {
      const m = await metrics('.sheet ' + id);
      expect(m.font, id + ' font size').toBeGreaterThanOrEqual(16);
      expect(m.h, id + ' height').toBeGreaterThanOrEqual(36);
    }
    await page.evaluate(() => (window as any).closeSheet());
    await page.locator('#crewChip').click();
    const sms = await metrics('.sheet #liveSmsTo');
    expect(sms.font, 'number field font size').toBeGreaterThanOrEqual(16);
    expect(sms.h, 'number field height').toBeGreaterThanOrEqual(36);
    expect(sms.border, 'number field is styled like the others, not the browser default').toBe('1px');
    await page.locator('.sheet #liveJournal').click();
    const link = await metrics('.sheet #jrList a');
    expect(link.w, 'map link width').toBeGreaterThanOrEqual(36);
    expect(link.h, 'map link height').toBeGreaterThanOrEqual(30);
  });

  // ── 11/9: the weekend's stops come off the run sheet ─────────────────────────────────────────────────────────────
  // Tim: remove the ten stops shot this weekend; keep Lawrence TCC 74630 and Newton Victra 118416 in an "Open follow-up" section;
  // log what came off and when; touch nothing else. The IDS Master Sheet is not touched (this is the run sheet only).
  const WEEKEND = ['2026-1224', '2026-7983', '2026-1376', '2026-5976', '2026-7106', '2026-7375', '2026-4909', '2026-5726', '2026-1339'];
  const LAWRENCE_132065 = '2026-5092';   // TCC 132065 — Lawrence, KS: a different store, an outstanding go-back, stays
  const TOPEKA_RUSSELL = '2026-4049';    // Russell 131502 — Topeka, KS: same city as Verizon 74651, different retailer, stays

  test('weekend removal: the ten stops are off the book and the counts, nothing else moved, and the log is on the Plan', async ({ page }) => {
    await open(page, state());
    expect(await ev(page, 'J.length')).toBe(162);                                 // 162 since 12/23: Farmington is back for a return visit. 161 since 12/21: Tim's 12/11 full scan of 92531 is a new billable stop. 160 since 12/11: Cody’s nine (12/9–12/11) are shot and off the run sheet. 169 since 12/8: Junction City 99241 is back on the run sheet (missed), Highland IL is removed (not doing it). 169 on 12/7 (the 84120 duplicate is gone): Old Navy 6708 and Kwik Shop 350711 joined for their touch-ups. 191 in the book before the weekend's ten; Rolla and Saint Robert (11/30), Sullivan (12/2) and the eleven Tim shot himself (12/4) came off after
    expect(await ev(page, 'RETIRED_ROWS.length')).toBe(31);                       // Cody’s nine (12/11) less Farmington, back for a return visit (12/23), Highland IL (removed, Tim 12/8), eight of the ten (Lawrence TCC 74630 is back: never shot, live and billable — Tim, 12/7; Junction City 99241 is back: missed — Tim, 12/8), Rolla, Saint Robert and Sullivan, and the eleven
    for (const id of WEEKEND) expect(await ev(page, 'J.some(j=>j.id==="' + id + '")'), id + ' is off the book').toBe(id === '2026-1224');   // Junction City is back (12/8)
    expect(await ev(page, 'J.some(j=>j.id==="' + LAWRENCE_132065 + '")'), 'TCC 132065 Lawrence stays').toBe(true);
    expect(await ev(page, 'J.some(j=>j.id==="' + TOPEKA_RUSSELL + '")'), 'Russell 131502 Topeka stays').toBe(true);
    // 33 stops, 3,300 pts: the book carries the STL run and the weekend banked since the 11/10 sync (the fixture has no field locks, so it read 60 before), and Pratt, which IDS has captured 10/13 (it was the 34th, 3,400 pts)
    await expect(page.locator('#counters')).toContainText(/LEFT TO SHOOT\s*1,200 pts\s*12 stops/i);   // Derby and Lawrence shot 12/15, on INV-000160 (12/22); Cody’s nine are off the run sheet (12/11): the five on INV-000157 are banked, and the fixture has no field locks, so the other four read as neither banked nor left;   // Highland IL removed (12/8);   // was 33 stops, 3,300 pts: Rolla and Saint Robert are shot (11/30), and Sullivan (12/2); the fixture has no field locks, so the eleven Tim shot (12/4) read as neither banked nor left
    // the follow-up section: the two that still need work, in Tim's words
    const fu = page.locator('#followUp');
    await expect(fu).toBeVisible();
    await expect(fu.locator('.furow')).toHaveCount(2);   // Newton, and McPherson since 12/7 (no VDS uploaded); Lawrence TCC 74630 is back on the run sheet
    await expect(fu).toContainText('No VDS uploaded to the assignment');
    await expect(fu).toContainText('Victra 118416 - Newton, KS');
    await expect(fu).toContainText('Images incomplete');
    // the log: what came off, with the date
    await fu.locator('.rmlog summary').click();
    await expect(fu.locator('.rmlog .idsrow')).toHaveCount(31);
    for (const id of WEEKEND.filter(i => i !== '2026-1224')) await expect(fu.locator('.rmlog')).toContainText(id);
    await expect(fu.locator('.rmlog .idsrow').first()).toContainText('11/9');
  });

  test('weekend removal: a saved plan that still names a removed stop comes back without it, and a SHOT tap on one still counts', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const t = today(), AT = new Date(yesterday() + 'T15:00:00').getTime();
    await open(page, state({
      days: [day({ date: t, ids: ['2026-7375', BOLIVAR, '2026-5976', LEBANON, '2026-1376'] })], activeDate: t,
      locks: { '2026-7375': { d: yesterday(), pts: 100, by: 'cody', with: '', at: AT, sd: yesterday() } },
      notes: { '2026-5976': 'Gate code 4411' },
    }));
    expect(await ev(page, 'S.days[0].ids.join()')).toBe([BOLIVAR, LEBANON].join());                  // order kept, the three taken out
    expect(await ev(page, 'S.days[0].retired.join()')).toBe(['2026-7375', '2026-5976', '2026-1376'].join());   // and remembered on the day
    expect(await ev(page, 'S.locks["2026-7375"].by'), 'the SHOT tap is kept').toBe('cody');
    expect(await ev(page, 'allLocks().some(l=>l.id==="2026-7375")'), 'and still counted').toBe(true);
    expect(await ev(page, 'S.notes["2026-5976"]'), 'notes stay in the saved state').toBe('Gate code 4411');
    for (const tab of TABS) { await showTab(page, tab); await page.waitForTimeout(150); }   // every screen still draws
    await page.reload();
    expect(await ev(page, 'S.days[0].retired.length'), 'a second boot does not add them twice').toBe(3);
    expect(errors, 'no page errors with removed stops in the saved state').toEqual([]);
  });

  // ── 11/30: Rolla and Saint Robert are shot — Tim: "Remove from the site" ─────────────────────────────────────────────
  // Off the run sheet like the weekend's ten (RETIRED), and banked as the IDS Completed tab (read 11/30) has them: onsite 11/19, INV-000154 and INV-000153.
  test('Rolla and Saint Robert (11/30): off the run sheet, banked as the IDS Completed tab has them, still counted, and in the removal log', async ({ page }) => {
    await open(page, state({ mig: migBut('rm1130') }));   // rm1130 runs: it is what tells the IDS tab that IDS already has them
    for (const [id, inv] of [[ROLLA, 'INV-000154'], [STROBERT, 'INV-000153']]) {
      expect(await ev(page, 'J.some(j=>j.id==="' + id + '")'), id + ' is off the run sheet').toBe(false);
      expect(await ev(page, 'RETIRED_ROWS.some(j=>j.id==="' + id + '")'), id + ' is in the removal table').toBe(true);
      expect(await ev(page, 'JSON.stringify([BY["' + id + '"].st,BY["' + id + '"].dt,BY["' + id + '"].inv])'), id).toBe('["Invoiced","2026-11-19","' + inv + '"]');
      expect(await ev(page, 'JSON.stringify((()=>{const l=lockOf("' + id + '");return [l.d,l.by,l.pts,!!l.ids]})())'), id).toBe('["2026-11-19","IDS",100,true]');
      expect(await ev(page, 'ledgerRows().some(j=>j.id==="' + id + '")&&!counters().openJobs.some(j=>j.id==="' + id + '")'), id + ' is banked and counted, not left to shoot').toBe(true);
    }
    // History: 11/19 is the two of them, 200 pts
    expect(await ev(page, 'JSON.stringify((()=>{const d=historyDays().find(x=>x.d==="2026-11-19");return [d.n,d.pts,d.rows.map(r=>r.id).sort()]})())')).toBe(JSON.stringify([2, 200, [ROLLA, STROBERT].sort()]));
    // IDS already has the date and the invoice: the IDS tab does not ask Tim to report them, and says what it was told
    expect(await ev(page, 'datesToReport().some(l=>["2026-4877","2026-4576"].includes(l.id))')).toBe(false);
    expect(await ev(page, 'JSON.stringify([idsSent()["2026-4877"].d,idsSent()["2026-4877"].inv,idsSent()["2026-4576"].d,idsSent()["2026-4576"].inv])')).toBe('["2026-11-19","INV-000154","2026-11-19","INV-000153"]');
    // the removal log: what came off, dated 11/30, with the sheet's invoice
    const fu = page.locator('#followUp');
    await fu.locator('.rmlog summary').click();
    await expect(fu.locator('.rmlog .idsrow').filter({ hasText: 'TCC 122172 - Rolla, MO' })).toContainText('11/30');
    await expect(fu.locator('.rmlog .idsrow').filter({ hasText: 'TCC 122172 - Rolla, MO' })).toContainText('INV-000154');
    await expect(fu.locator('.rmlog .idsrow').filter({ hasText: 'TCC 119743 - Saint Robert, MO' })).toContainText('INV-000153');
    // Houston, Mountain Grove and West Plains are not Cody's (Tim, 12/2): the Completed tab still has them as shot 11/19, so the book keeps them Open — and since 12/4 they are off the run sheet, shot by Tim on 12/2
    for (const id of ['2026-7036', '2026-5941', '2026-8615']) expect(await ev(page, 'BY["' + id + '"].st==="Open"&&RETIRED_ROWS.some(j=>j.id==="' + id + '")'), id).toBe(true);
  });

  test('Rolla and Saint Robert (11/30): a saved plan that still names them comes back without them, and a send made after the read stands', async ({ page }) => {
    const t = today(), later = Date.parse('2026-12-01T00:00:00Z');
    await open(page, state({
      days: [day({ date: t, ids: [ROLLA, BOLIVAR, STROBERT] })], activeDate: t,
      report: { to: '', cc: '', sent: { [ROLLA]: { d: '2026-11-20', inv: '', at: later } } }, mig: migBut('rm1130'),
    }));
    expect(await ev(page, 'S.days[0].ids.join()')).toBe([BOLIVAR].join());
    expect(await ev(page, 'S.days[0].retired.join()'), 'remembered on the day').toBe([ROLLA, STROBERT].join());
    expect(await ev(page, 'S.report.sent["' + ROLLA + '"].d'), 'a send made after the read stands').toBe('2026-11-20');
    expect(await ev(page, 'JSON.stringify([S.report.sent["' + STROBERT + '"].d,S.report.sent["' + STROBERT + '"].inv,!!S.report.sent["' + STROBERT + '"].seed])')).toBe('["2026-11-19","INV-000153",true]');
    expect(await ev(page, 'S.mig.rm1130')).toBe(1);
    await page.reload();
    expect(await ev(page, 'S.days[0].retired.length'), 'a second boot does not add them twice').toBe(2);
  });

  // ── 12/2: Sullivan is shot; Houston, Mountain Grove and West Plains are not (Tim) ─────────────────────────────────────────
  // IDS's Completed tab (read 12/2) has all four shot and invoiced INV-000153; QuickBooks INV-000153 carries a line for each. Tim says only Sullivan was shot, so only Sullivan
  // comes off the run sheet and is banked (onsite 11/18). The other three stay open — the book does not follow the sheet there.
  test('Sullivan (12/2): off the run sheet, banked as the IDS Completed tab has it; Houston, Mountain Grove and West Plains stay open and left to shoot', async ({ page }) => {
    await open(page, state({ mig: migBut('rm1202') }));   // rm1202 runs: it is what tells the IDS tab that IDS already has Sullivan
    expect(await ev(page, 'J.some(j=>j.id==="' + SULLIVAN + '")'), 'Sullivan is off the run sheet').toBe(false);
    expect(await ev(page, 'RETIRED_ROWS.some(j=>j.id==="' + SULLIVAN + '")')).toBe(true);
    expect(await ev(page, 'JSON.stringify([BY["' + SULLIVAN + '"].st,BY["' + SULLIVAN + '"].dt,BY["' + SULLIVAN + '"].inv])')).toBe('["Invoiced","2026-11-18","INV-000153"]');
    expect(await ev(page, 'JSON.stringify((()=>{const l=lockOf("' + SULLIVAN + '");return [l.d,l.by,l.pts,!!l.ids]})())')).toBe('["2026-11-18","IDS",100,true]');
    expect(await ev(page, 'ledgerRows().some(j=>j.id==="' + SULLIVAN + '")&&!counters().openJobs.some(j=>j.id==="' + SULLIVAN + '")'), 'banked and counted, not left to shoot').toBe(true);
    expect(await ev(page, 'JSON.stringify((()=>{const d=historyDays().find(x=>x.d==="2026-11-18");return [d.n,d.pts,d.rows.map(r=>r.id)]})())')).toBe(JSON.stringify([1, 100, [SULLIVAN]]));
    // IDS has the date and the invoice: the IDS tab does not ask, and says what it was told
    expect(await ev(page, 'datesToReport().some(l=>l.id==="' + SULLIVAN + '")')).toBe(false);
    expect(await ev(page, 'JSON.stringify([idsSent()["' + SULLIVAN + '"].d,idsSent()["' + SULLIVAN + '"].inv])')).toBe('["2026-11-18","INV-000153"]');
    const fu = page.locator('#followUp');
    await fu.locator('.rmlog summary').click();
    await expect(fu.locator('.rmlog .idsrow').filter({ hasText: 'Russell 131454 - Sullivan, MO' })).toContainText('12/2');
    await expect(fu.locator('.rmlog .idsrow').filter({ hasText: 'Russell 131454 - Sullivan, MO' })).toContainText('INV-000153');
    // Houston, Mountain Grove and West Plains: not Cody's, so the book does not follow the sheet (still Open, not IDS-banked). Tim shot them himself on 12/2 and they came off the run sheet on 12/4 (see that test)
    for (const id of ['2026-7036', '2026-5941', '2026-8615']) {
      expect(await ev(page, 'BY["' + id + '"].st==="Open"&&!IDSLOCK(BY["' + id + '"])'), id).toBe(true);
      expect(await ev(page, 'RETIRED_ROWS.some(j=>j.id==="' + id + '")'), id + ' is off the run sheet since 12/4').toBe(true);
    }
  });

  test('Sullivan (12/2): a saved plan that still names it comes back without it, and a send made after the read stands', async ({ page }) => {
    const t = today(), later = Date.parse('2026-12-05T00:00:00Z');
    await open(page, state({
      days: [day({ date: t, ids: [SULLIVAN, BOLIVAR] })], activeDate: t,
      report: { to: '', cc: '', sent: { [SULLIVAN]: { d: '2026-11-17', inv: '', at: later } } }, mig: migBut('rm1202'),
    }));
    expect(await ev(page, 'S.days[0].ids.join()')).toBe([BOLIVAR].join());
    expect(await ev(page, 'S.days[0].retired.join()'), 'remembered on the day').toBe(SULLIVAN);
    expect(await ev(page, 'S.report.sent["' + SULLIVAN + '"].d'), 'a send made after the read stands').toBe('2026-11-17');
    expect(await ev(page, 'S.mig.rm1202')).toBe(1);
  });

  // ── 12/4: Tim shot eleven stops himself, Tue 12/1 to Thu 12/3 — "I want to update the Run sheet. I spent three days clearing out these." ─────────────────────
  // Off the run sheet like the weekend's ten (RETIRED). IDS has none of them as shot, so the book cannot bank them: the migration shot1204 lays a field lock on each, dated the day it
  // was shot, by Tim. He named 12/1 (the first three) and 12/2 (the next four) himself, and on 12/7 gave the rest: "Buffalo and Bolivar were 12/2, Cassville and Carthage 12/3".
  const SHOT_DAY: Record<string, string> = {
    // since 12/7 the invoices' days: INV-000155's, and INV-000153's 11/19 for Mountain Grove, West Plains and Houston (Tim, 12/7)
    '2026-7264': '2026-12-01', '2026-6188': '2026-12-01', '2026-6322': '2026-12-01',                              // Independence KS, Coffeyville, Carthage
    '2026-7301': '2026-12-02', '2026-5511': '2026-12-02', '2026-5167': '2026-12-02',                              // Neosho, Cassville, Bolivar (Russell 102759)
    '2026-5941': '2026-11-19', '2026-8615': '2026-11-19', '2026-7036': '2026-11-19',                              // Mountain Grove, West Plains, Houston
    '2026-6607': '2026-12-03', '2026-6230': '2026-12-03' };                                                       // Buffalo, Marshfield
  const ELEVEN = Object.keys(SHOT_DAY);
  const noon1204 = (page: Page) => page.clock.setFixedTime(new Date('2026-12-04T18:00:00Z'));

  test('the eleven (12/4): off the run sheet, banked as Tim’s shots on the days he shot them, counted once, and in the removal log', async ({ page }) => {
    await noon1204(page);
    await open(page, state({ mig: migBut('shot1204') }));   // shot1204 runs: it is what banks them
    expect(await ev(page, 'J.length')).toBe(162);   // plus Farmington, back for a return visit (12/23); plus Tim's 12/11 full scan of 92531 (12/21); less Cody’s nine (12/11); 167, plus Old Navy 6708 and Kwik Shop 350711 for their touch-ups, less the 84120 duplicate (12/7), plus Junction City back and less Highland IL (12/8)
    expect(await ev(page, 'RETIRED_ROWS.length')).toBe(31);   // less Farmington (12/23); plus Cody’s nine (12/11); less Junction City, back on the run sheet, plus Highland IL, removed (12/8)
    for (const [id, d] of Object.entries(SHOT_DAY)) {
      expect(await ev(page, 'J.some(j=>j.id==="' + id + '")'), id + ' is off the run sheet').toBe(false);
      expect(await ev(page, 'RETIRED_ROWS.some(j=>j.id==="' + id + '")'), id + ' is in the removal table').toBe(true);
      expect(await ev(page, 'BY["' + id + '"].st'), id + ': IDS has not banked it, so the book still says Open').toBe('Open');
      expect(await ev(page, 'JSON.stringify((()=>{const l=lockOf("' + id + '");return [l.d,l.by,l.pts,!!l.ids,S.by["' + id + '"]]})())'), id).toBe('["' + d + '","tim",100,false,"tim"]');
      expect(await ev(page, 'ledgerRows().some(j=>j.id==="' + id + '")&&!counters().openJobs.some(j=>j.id==="' + id + '")'), id + ' is banked and counted, not left to shoot').toBe(true);
    }
    // counted once: the fixture's 152 banked and 30 left (no field locks in it) become 163 and 19
    expect(await ev(page, 'JSON.stringify([counters().bankedJobs.length,counters().bankedPay,allLocks().length,counters().openJobs.length,counters().openPay])')).toBe('[176,27775,176,12,1200]');   // +2 banked, 2 fewer left (12/22): Derby and Lawrence, shot 12/15, INV-000160. +1 (12/21): Tim's 12/11 full scan of 92531.   // +5 banked, 9 fewer left (12/11): Cody’s five on INV-000157, and his other four off the run sheet (no field lock in this fixture).   // Highland IL removed (12/8).   // 164 since the 84120 duplicate came out (12/7). 24 left: the five Tim put back live 12/7 (Springfield, Branson, Lebanon, Derby, Lawrence 74630)   // 163 / 26,400 plus Old Navy 6708 (275) and Kwik Shop 350711 (0), in the book since 12/7   // +4 (12/11): Perryville, Cape Girardeau, Dexter and Poplar Bluff are on INV-000157 and the Completed tab, banked by IDS.
    // History: the three days
    expect(await ev(page, 'JSON.stringify(historyDays().filter(d=>d.d>="2026-11-19").map(d=>[d.d,d.n,d.pts]))')).toBe('[["2026-12-15",2,200],["2026-12-11",1,100],["2026-12-10",4,400],["2026-12-09",5,500],["2026-12-03",2,200],["2026-12-02",3,300],["2026-12-01",3,300],["2026-11-30",1,275],["2026-11-19",5,500]]');   // 11/30: Old Navy 6708; 11/19: Rolla, Saint Robert and the three on INV-000153
    // Bolivar Cellular Sales 108862 is not one of the eleven: still on the run sheet, open, left to shoot
    expect(await ev(page, 'J.some(j=>j.id==="' + BOLIVAR + '")&&NEEDSVISIT(BY["' + BOLIVAR + '"])&&!LOCKED("' + BOLIVAR + '")')).toBe(true);
    // the removal log: each one dated 12/4 with the day it was shot; the three the Completed tab credits to Cody say so
    const fu = page.locator('#followUp');
    await fu.locator('.rmlog summary').click();
    await expect(fu.locator('.rmlog .idsrow')).toHaveCount(31);
    const row = (n: string) => fu.locator('.rmlog .idsrow').filter({ hasText: n });
    await expect(row('Russell 106954 - Neosho, MO')).toContainText('12/4');
    await expect(row('Russell 106954 - Neosho, MO')).toContainText('Shot 12/2 by Tim');
    await expect(row('Victra 120034 - Marshfield, MO')).toContainText('Shot 12/3 by Tim');
    await expect(row('Russell 102763 - Buffalo, MO')).toContainText('Shot 12/3 by Tim');
    await expect(row('Russell 132204 - Carthage, MO')).toContainText('Shot 12/1 by Tim');
    for (const n of ['Russell 102765 - Houston, MO', 'Russell 102757 - Mountain Grove, MO', 'Cellular Sales 108861 - West Plains, MO']) await expect(row(n)).toContainText('Onsite 11/19 on INV-000153');
    await expect(row('Victra 120034 - Marshfield, MO')).not.toContainText('Cody');
  });

  test('the eleven (12/4): IDS has none of them — nothing is marked sent, the IDS tab lists every date, and the update names the three days', async ({ page }) => {
    await noon1204(page);
    await open(page, state({ mig: migBut('shot1204') }));
    expect(await ev(page, 'JSON.stringify(datesToReport().filter(l=>l.d>="2026-12-01").map(l=>[l.d,l.id]).sort())')).toBe(JSON.stringify(Object.entries(SHOT_DAY).filter(([, d]) => d >= '2026-12-01').map(([id, d]) => [d, id]).sort()));
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify(ELEVEN) + '.filter(i=>idsSent()[i]))'), 'nothing is seeded as sent').toBe('[]');
    const txt: string = await ev(page, 'idsUpdateText()');
    for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) expect(txt).toContain('COMPLETED — ' + dayLabel(d).toUpperCase());
    for (const id of ELEVEN.filter(i => SHOT_DAY[i] >= '2026-12-01')) expect(txt).toContain('(Loc ' + id + ')');
    // Houston: the Completed tab says Cody, 11/19 — the book does not borrow the sheet's date, it reports Tim's 12/2
    expect(await ev(page, 'onsiteOf("2026-7036")'), 'Houston: INV-000153’s day (Tim, 12/7)').toBe('2026-11-19');
  });

  test('the eleven (12/4): a lock tapped on another day takes the day he shot it; an un-shot made before he said so is beaten, and one made after stands', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-08T18:00:00Z'));
    const NEOSHO = '2026-6322', COFFEYVILLE = '2026-6188', INDEPENDENCE = '2026-7264', MARSHFIELD = '2026-6230';
    const tapped = Date.parse('2026-12-02T15:00:00Z'), before = Date.parse('2026-12-03T20:00:00Z'), after = Date.parse('2026-12-07T20:00:00Z');   // he said so on 12/4 and gave the last days 12/7 13:15Z
    await open(page, state({
      mig: migBut('shot1204'),
      locks: { [NEOSHO]: { d: '2026-12-02', pts: 100, by: 'tim', with: '', at: tapped, sd: '2026-12-02' } },   // tapped on the 2nd for a stop he shot on the 1st
      unshot: { [COFFEYVILLE]: { at: before, by: 'tim' }, [MARSHFIELD]: { at: after, by: 'tim' } },
    }));
    // tapped on another day: it takes the shoot day, and the stamp comes down to the end of that day so it beats a stale copy
    expect(await ev(page, 'JSON.stringify([S.locks["' + NEOSHO + '"].d,S.locks["' + NEOSHO + '"].sd,S.locks["' + NEOSHO + '"].at<=Date.parse("2026-12-01T23:00:00Z")])')).toBe('["2026-12-01","2026-12-01",true]');
    // undone before he said so: his word is the later fact, so the lock goes in just after the un-shot — and a crew copy that carries the un-shot cannot take it off again
    expect(await ev(page, 'S.locks["' + COFFEYVILLE + '"].at')).toBe(before + 1);
    await page.evaluate(([id, at]) => (window as any).eval('mergeShared({unshot:{"' + id + '":{at:' + at + ',by:"tim"}}})'), [COFFEYVILLE, before] as const);
    expect(await ev(page, 'LOCKED("' + COFFEYVILLE + '")&&lockOf("' + COFFEYVILLE + '").d')).toBe('2026-12-01');
    // undone after he said so: that stands — no lock, so the stop is off the run sheet and not counted
    expect(await ev(page, 'LOCKED("' + MARSHFIELD + '")')).toBe(false);
    // nothing else in the way: Independence is simply banked on the 1st
    expect(await ev(page, 'lockOf("' + INDEPENDENCE + '").d')).toBe('2026-12-01');
    expect(await ev(page, 'S.mig.shot1204')).toBe(1);
  });

  test('the eleven (12/4): a saved plan that names them comes back without them, remembered on the day; every tab draws; a second boot adds nothing', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await noon1204(page);
    await open(page, state({ days: [day({ date: '2026-12-04', ids: ['2026-7301', BOLIVAR, '2026-6322', LEBANON] })], activeDate: '2026-12-04', mig: migBut('shot1204') }));
    expect(await ev(page, 'S.days[0].ids.join()')).toBe([BOLIVAR, LEBANON].join());
    expect(await ev(page, 'S.days[0].retired.join()'), 'remembered on the day').toBe(['2026-7301', '2026-6322'].join());
    expect(await ev(page, 'lockOf("2026-7301").d')).toBe('2026-12-02');   // Neosho: INV-000155's day (Tim, 12/7)
    for (const tab of TABS) { await showTab(page, tab); await page.waitForTimeout(150); }   // every screen still draws
    await page.reload();
    expect(await ev(page, 'S.days[0].retired.length'), 'a second boot does not add them twice').toBe(2);
    expect(await ev(page, 'Object.keys(S.locks).filter(i=>' + JSON.stringify(ELEVEN) + '.includes(i)).length'), 'and lays no second lock').toBe(11);
    expect(errors, 'no page errors with the eleven in the saved state').toEqual([]);
  });

  test('Score (12/7): Gabe is off the board — no card and no "with Gabe" — while his days stay in History', async ({ page }) => {
    await open(page, state({ nav: 'board', days: [day({ id: 'dg', date: '2026-09-09', crew: 'gabe', ids: ['2026-0938'] })], mig: migBut('pastruns0926') }), '#s-board');
    await expect(page.locator('#s-board .plyr')).not.toContainText(['Gabe']);
    await expect(page.locator('#s-board')).not.toContainText('with Gabe');
    await expect(page.locator('#s-board .plyr', { hasText: 'Cody' })).toHaveCount(1);
    expect(await ev(page, 'drivenDays().some(d=>d.mates.has("gabe"))'), 'History still has the day he rode').toBe(true);
  });

  test('touch-ups (12/7): the five on the Missing Imagery tab are orange on the map, owed, and first — Target 1757 on the first day', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-07T18:00:00Z'));
    await openMap(page, state({ days: [day({ date: '2026-12-21', ids: [BOLIVAR] })], activeDate: '2026-12-21' }));
    const five = ['2026-3842', '2026-9995', '2026-5740', '2026-8299', '2026-0052'];
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify(five) + '.map(i=>[!!BY[i],TOUCHUP(i),mapVisible(day())(BY[i])]))')).toBe(JSON.stringify(five.map(() => [true, true, true])));
    // orange, whatever else they are (Target and Old Navy are banked, and would be green)
    await ev(page, 'LMAP.setView([38.9071,-94.6668],13,{animate:false})');
    await page.waitForTimeout(300);
    const orange = await page.locator('#lmap .npin, #lmap .ndot').evaluateAll(els => els.filter(e => (e as HTMLElement).style.getPropertyValue('--b').trim() === '#F26B0F').length);
    expect(orange, 'Target and Old Navy in Overland Park are orange').toBeGreaterThanOrEqual(2);
    // Old Navy 6708 is in the book as QuickBooks has it: INV-000155, $275, shot 11/30
    expect(await ev(page, 'JSON.stringify([BY["2026-9995"].inv,BY["2026-9995"].p,lockOf("2026-9995").d])')).toBe('["INV-000155",275,"2026-11-30"]');
    // first: a touch-up day that carries Target
    await page.locator('[data-run="final-p0"]').click();
    expect(await ev(page, 'S.days.find(d=>d.date==="2026-12-08").ids.includes("2026-3842")')).toBe(true);
    // a cleared punch list ends the orange
    await ev(page, 'S.punch["2026-9995"]={0:true}');
    expect(await ev(page, 'TOUCHUP("2026-9995")')).toBe(false);
  });

  // 12/7 Tim made Independence MO Cellular Sales 98172 (missing 360s) a red priority pin; he revisited it on the west loop 12/9 (west1209), so it is no longer a pin to drive to
  test('priority (12/7 → 12/9): Independence MO 98172 rode the touch-ups day as a red priority, and after the 12/9 revisit it is off the map', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-09T23:00:00Z'));
    await openMap(page, state({ days: [day({ date: '2026-12-21', ids: [BOLIVAR] })], activeDate: '2026-12-21', mig: migBut('west1209') }));
    expect(await ev(page, 'JSON.stringify([REDPRI("2026-6674"),mapVisible(day())(BY["2026-6674"])])')).toBe('[false,false]');
    expect(await ev(page, 'RUNS.find(r=>r.id==="final-p0").days[0].ids.includes("2026-6674")'), 'the 12/8 touch-ups run still records it').toBe(true);
  });

  test('IDS badge (12/7): a date the sheet already has is not news; every stop is in IDS Capture', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-07T22:00:00Z'));
    await open(page, state({ mig: migBut('loaded1207') }));
    expect(await ev(page, 'datesToReport().filter(l=>IDSLOCK(l.j)&&l.j.dt===l.d).length'), 'nothing IDS already carries').toBe(0);
    expect(await ev(page, 'J.filter(j=>!j.wp&&!S.loaded[j.id]).length'), 'no stop reads "not in app"').toBe(0);
    // a field date IDS does not have is still news
    await ev(page, 'S.locks["' + LEBANON + '"]={d:"2026-12-06",pts:100,by:"tim",with:"",at:Date.parse("2026-12-06T20:00:00Z"),sd:"2026-12-06"}');
    expect(await ev(page, 'datesToReport().some(l=>l.id==="' + LEBANON + '")')).toBe(true);
  });

  test('Plan (12/7): the Crew mate and Driver menus offer only Tim and Cody', async ({ page }) => {
    await open(page, state());
    const crew = await page.locator('#fCrew option').evaluateAll(o => o.map(x => (x as HTMLOptionElement).value));
    const drv = await page.locator('#fDrv option').evaluateAll(o => o.map(x => (x as HTMLOptionElement).value));
    expect(crew).toEqual(['', 'cody']);   // signed in as Tim: Solo or Cody
    expect(drv).toEqual(['tim', 'cody']);
  });

  // ── 12/7: the final leg — the book follows the IDS sheet read today ─────────────────────────────────────────────────────────
  test('final leg (12/7): Bolivar CS is banked on Tim’s 12/2 and stays on the sheet; the IDS tab knows INV-000155 and lists only where Tim’s day differs', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-07T18:00:00Z'));
    await open(page, state({ mig: migBut('shot1204', 'shot1207', 'inv155dates') }));
    expect(await ev(page, 'JSON.stringify([lockOf("' + BOLIVAR + '").d,lockOf("' + BOLIVAR + '").by,J.some(j=>j.id==="' + BOLIVAR + '"),BY["' + BOLIVAR + '"].inv])')).toBe('["2026-12-02","tim",true,"INV-000155"]');
    expect(await ev(page, 'counters().openJobs.length'), 'the fixture’s 14 left (Cody’s nine off the run sheet 12/11, Highland IL removed 12/8), less Bolivar CS, less Derby and Lawrence (shot 12/15)').toBe(11);
    // the IDS tab: agreeing days are not asked again; Tim's day against the sheet's is a fix; the three on INV-000153 are a fix, never a new completion
    const fixes = JSON.parse(await ev(page, 'JSON.stringify(datesToReport().filter(l=>IDS_1207.some(r=>r[0]===l.id)).map(l=>[l.id,l.d,(idsSent()[l.id]||{}).d||""]).sort())'));
    expect(fixes, 'the days are INV-000155’s and INV-000153 is left as is (Tim, 12/7): nothing to fix').toEqual([]);
    expect(await ev(page, 'idsUpdateText()')).not.toContain('COMPLETED — WEDNESDAY 12/2');
    // the go-backs read 12/7: Kearney and Butler from the Missing Imagery tab; McPherson on the follow-up card
    expect(await ev(page, 'JSON.stringify([GOBACKS.asOf,GOBACK("2026-5740"),GOBACK("2026-8299"),followRows().some(j=>j.id==="2026-7983")])')).toBe('["2026-12-23",true,true,true]');   // Butler is clear only once west1209 runs; this fixture marks it applied (see the west loop test)
  });

  test('Tim’s answers (12/7): a phone that laid his earlier days moves them to the invoices’ days — INV-000155’s, and 11/19 for the three on INV-000153', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-07T21:00:00Z'));
    const at = Date.parse('2026-12-04T23:00:00Z');
    const old = { '2026-6322': '2026-12-03', '2026-7301': '2026-12-01', '2026-5511': '2026-12-03', '2026-6607': '2026-12-02', '2026-6230': '2026-12-02', '2026-7036': '2026-12-02', '2026-5941': '2026-12-02', '2026-8615': '2026-12-02' };
    await open(page, state({ mig: migBut('inv155dates'), locks: Object.fromEntries(Object.entries(old).map(([id, d]) => [id, { d, pts: 100, by: 'tim', with: '', at, sd: d }])) }));
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify(Object.keys(old)) + '.map(i=>S.locks[i].d))')).toBe('["2026-12-01","2026-12-02","2026-12-02","2026-12-03","2026-12-03","2026-11-19","2026-11-19","2026-11-19"]');
  });

  test('final leg (12/11): Priority 1 loads the Ozarks day — the three left there — since Cody shot the other nine 12/9–12/11, Priority 2 the go-backs; nothing is locked', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-11T18:00:00Z'));
    await open(page, state({ days: [day({ date: '2026-12-21', ids: [BOLIVAR] })], activeDate: '2026-12-21' }));
    await expect(page.locator('[data-run="final-p1"]')).toBeVisible();
    await expect(page.locator('[data-run="final-p2"]')).toBeVisible();
    await page.locator('[data-run="final-p1"]').click();
    const p1 = JSON.parse(await ev(page, 'JSON.stringify(S.days.filter(d=>d.date>="2026-12-09"&&d.date<="2026-12-12").map(d=>[d.date,d.ids.slice().sort(),!!d.locked]))'));
    expect(p1).toEqual([['2026-12-12', ['2026-1546', '2026-1616', '2026-1823'], false]]);   // Lebanon, Springfield Victra 97909, Branson; no day for 12/9–12/11 — Cody shot those nine
    const left = JSON.parse(await ev(page, 'JSON.stringify(counters().openJobs.filter(j=>j.ch==="Verizon").map(j=>j.id))'));
    for (const id of ['2026-4622', '2026-6970', '2026-5006', '2026-5855', '2026-8272', '2026-5804', '2026-8820', '2026-8161', '2026-7681'])
      expect(left, id + ' is shot, not left to shoot').not.toContain(id);
    expect(left).toEqual(expect.arrayContaining(['2026-1546', '2026-1616', '2026-1823']));
    await page.locator('[data-run="final-p2"]').click();
    expect(await ev(page, 'S.days.filter(d=>d.date>="2026-12-14"&&d.date<="2026-12-17").reduce((t,d)=>t+d.ids.length,0)')).toBe(8);   // less Columbia, Marshall and Park City, cleared on IDS (12/23); less Derby, shot 12/15 (12/22); less Overland Park 92531 and Kwik Shop 350711, cleared on IDS (12/21);   // less the west-central MO four, done 12/9   // and Derby; less Clay Center (not owed) and Independence MO (moved to the first day as a red priority) — 12/7; plus the three Tim missed
    expect(await ev(page, 'S.days.find(d=>d.date==="2026-12-21").ids.join()'), 'a day outside the runs stays as it was').toBe(BOLIVAR);
  });

  test('missed (12/7): Junction City 99241, Wichita 74652 and Overland Park 92531 are back on the map as red priority pins, still counted done', async ({ page }) => {
    await open(page, state());
    const MISSED = ['2026-1224', '2026-1225', '2026-1001'];
    const r = JSON.parse(await ev(page, 'JSON.stringify(' + JSON.stringify(MISSED) + '.map(id=>[REDPRI(id),TOUCHUP(id),GOBACK(id),mapVisible(day())(BY[id]),BY[id].st]))'));
    expect(r).toEqual([[true, true, true, true, 'Invoiced'], [true, true, true, true, 'Invoiced'], [true, true, true, true, 'Invoiced']]);   // the money side is unchanged — IDS has them invoiced/paid
    const p2 = JSON.parse(await ev(page, 'JSON.stringify(RUNS.find(r=>r.id==="final-p2").days.map(d=>[d.date,d.ids]))'));
    expect(p2.find((d: any) => d[0] === '2026-12-14')[1]).not.toContain('2026-1001');   // Overland Park 92531 was re-shot 12/11 and is Resolved on IDS (12/21): off the run
    expect(p2.find((d: any) => d[0] === '2026-12-17')[1]).toEqual(expect.arrayContaining(['2026-1224', '2026-1225']));
  });

  test('Junction City (12/8): back on the run sheet — a red pin actually drawn on the map, on the 12/17 day, and a phone that had it set aside gets it back', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-08T15:00:00Z'));
    const X = '2026-1224';
    await openMap(page, state({ days: [day({ date: '2026-12-17', ids: ['2026-8317', '2026-1237'], retired: [X] }), day({ date: '2026-12-21', ids: [BOLIVAR] })],
      activeDate: '2026-12-21', mig: migBut('back1224') }));
    expect(await ev(page, 'JSON.stringify([J.some(j=>j.id==="' + X + '"),!!RETIRED["' + X + '"],RETIRED_ROWS.some(j=>j.id==="' + X + '")])')).toBe('[true,false,false]');
    expect(JSON.parse(await ev(page, 'JSON.stringify(S.days.find(d=>d.date==="2026-12-17").ids)')).sort()).toEqual([X, '2026-8317', '2026-1237'].sort());   // back on the day (the route sets the order)
    expect(await ev(page, 'JSON.stringify(S.days.find(d=>d.date==="2026-12-17").retired||[])')).toBe('[]');
    // all three missed stores: a red pin is on the map at each, not just flagged
    for (const id of [X, '2026-1225', '2026-1001']) {
      await ev(page, 'LMAP.setView([BY["' + id + '"].lat,BY["' + id + '"].lon],15,{animate:false})');
      await page.waitForTimeout(300);
      const red = await page.locator('#lmap .npin, #lmap .ndot').evaluateAll(els => els.filter(e => (e as HTMLElement).style.getPropertyValue('--b').trim() === '#D91E18').length);
      expect(red, id + ' has a red pin').toBeGreaterThanOrEqual(1);
    }
    // loading Priority 2 lays it on Thursday 12/17
    await page.locator('[data-run="final-p2"]').click();
    expect(await ev(page, 'S.days.find(d=>d.date==="2026-12-17").ids.includes("' + X + '")')).toBe(true);
  });

  test('Highland IL (12/8): removed — off the book, the map, every plan day and the runs; in the removal log', async ({ page }) => {
    const X = '2026-7168';
    await open(page, state({ days: [day({ date: '2026-12-12', ids: ['2026-1546', X, '2026-1616'] })], activeDate: '2026-12-12' }));   // Fenton and Arnold held these places until Cody shot them 12/9
    expect(await ev(page, 'JSON.stringify([J.some(j=>j.id==="' + X + '"),!!RETIRED["' + X + '"],LOCKED("' + X + '"),ledgerRows().some(j=>j.id==="' + X + '")])')).toBe('[false,true,false,false]');
    expect(await ev(page, 'S.days[0].ids.join()')).toBe('2026-1546,2026-1616');
    expect(await ev(page, 'RUNS.some(r=>r.days.some(d=>d.ids.includes("' + X + '")))')).toBe(false);
    expect(await ev(page, 'datesToReport().some(l=>l.id==="' + X + '")||counters().openJobs.some(j=>j.id==="' + X + '")')).toBe(false);
  });

  test('Cody’s nine (12/11): banked as Cody’s on the days he shot them, off the run sheet and every plan day, and all nine are on INV-000157 so the IDS tab asks for none', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-11T20:00:00Z'));
    const SHOT: Record<string, string> = {
      '2026-7681': '2026-12-09', '2026-8161': '2026-12-09', '2026-4622': '2026-12-09', '2026-6970': '2026-12-09', '2026-5006': '2026-12-09',   // Fenton, Arnold, Potosi, Desloge, Farmington — INV-000157
      '2026-5855': '2026-12-10', '2026-8272': '2026-12-10',   // Perryville, Cape Girardeau
      '2026-5804': '2026-12-10', '2026-8820': '2026-12-10' }; // Dexter, Poplar Bluff — Thu 12/10 (Tim, 12/11)
    await open(page, state({ days: [day({ date: '2026-12-10', ids: ['2026-5855', LEBANON, '2026-8272'] })], activeDate: '2026-12-10', mig: migBut('shot1211') }));
    for (const [id, d] of Object.entries(SHOT)) {
      expect(await ev(page, 'JSON.stringify([J.some(j=>j.id==="' + id + '"),RETIRED_ROWS.some(j=>j.id==="' + id + '"),LOCKED("' + id + '"),lockOf("' + id + '").d,lockOf("' + id + '").by,S.by["' + id + '"]])'), id)
        .toBe((id === '2026-5006' ? '[true,false' : '[false,true') + ',true,"' + d + '","cody","cody"]');   // Farmington is back on the run sheet for a return visit (12/23), and still banked
      expect(await ev(page, 'ledgerRows().some(j=>j.id==="' + id + '")&&!counters().openJobs.some(j=>j.id==="' + id + '")'), id + ' is banked and counted, not left to shoot').toBe(true);
      expect(await ev(page, 'JSON.stringify([BY["' + id + '"].st,BY["' + id + '"].inv])'), id).toBe('["Invoiced","INV-000157"]');
    }
    // the IDS tab: all nine are on the Completed tab with INV-000157 (written 12/11), so none is asked for
    const asked = JSON.parse(await ev(page, 'JSON.stringify(datesToReport().filter(l=>' + JSON.stringify(Object.keys(SHOT)) + '.includes(l.id)).map(l=>[l.id,l.d]).sort())'));
    expect(asked).toEqual([]);
    // a plan day that names them keeps only what is left, and remembers them
    expect(await ev(page, 'S.days[0].ids.join()')).toBe(LEBANON);
    expect(await ev(page, 'S.days[0].retired.slice().sort().join()')).toBe(['2026-5855', '2026-8272'].join());
    await page.reload();
    expect(await ev(page, 'JSON.stringify([S.mig.shot1211,S.locks["2026-5855"].d,S.days[0].retired.length])'), 'a second boot changes nothing').toBe('[1,"2026-12-10",2]');
  });

  test('inv157dates (12/11): a phone that laid Dexter and Poplar Bluff on Fri 12/11 moves them to Thu 12/10; a lock on any other day is left alone', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-11T20:00:00Z'));
    const at = Date.parse('2026-12-11T23:00:00Z');
    await open(page, state({ days: [day({ date: '2026-12-12', ids: [LEBANON] })], activeDate: '2026-12-12',
      locks: { '2026-5804': { d: '2026-12-11', sd: '2026-12-11', pts: 100, by: 'cody', with: '', at }, '2026-8820': { d: '2026-12-09', sd: '2026-12-09', pts: 100, by: 'cody', with: '', at: 5 } },
      mig: migBut('inv157dates') }));
    expect(await ev(page, 'JSON.stringify([S.locks["2026-5804"].d,S.locks["2026-5804"].sd,S.locks["2026-5804"].at<=Date.parse("2026-12-10T23:00:00Z"),S.locks["2026-8820"].d,S.mig.inv157dates])'))
      .toBe('["2026-12-10","2026-12-10",true,"2026-12-09",1]');
  });

  test('go-backs (12/14): a go-back still owed costs the drive and the clock on its day, even when IDS has it invoiced; once its list is clear, or it is shot that day, it is banked', async ({ page }) => {
    const JC = '2026-1224', WICHITA = '2026-1225', DERBY = LEBANON;   // Junction City and Wichita: missed, invoiced, owed (Tim, 12/7); an open stop (Derby until it was shot 12/15; Lebanon since 12/22)
    const t = '2026-12-17';
    await open(page, state({ days: [day({ date: t, ids: [JC, WICHITA, DERBY] })], activeDate: t }));
    const sim = 'JSON.stringify((s=>[s.live,s.past,Math.round(s.miles)])(simulate(S.days[0])))';
    const all = 'JSON.stringify((s=>[s.live,s.past,Math.round(s.miles)])(simulate(Object.assign({},S.days[0],{allLive:true}))))';
    expect(await ev(page, 'JSON.stringify([shot("' + JC + '"),GOBACK("' + JC + '"),onRoute("' + JC + '",S.days[0])])'), 'banked by IDS, but the go-back is owed').toBe('[true,true,true]');
    expect(await ev(page, sim), 'all three are driven').toBe(await ev(page, all));
    expect(JSON.parse(await ev(page, sim))[0]).toBe(3);
    // Junction City's list is cleared: it is done and drops out of the drive
    await ev(page, 'S.punch["' + JC + '"]=BY["' + JC + '"].pl.map(()=>true)');
    expect(JSON.parse(await ev(page, sim)).slice(0, 2)).toEqual([2, 1]);
    // Wichita tapped SHOT on this day: banked for the day too
    await ev(page, 'S.locks["' + WICHITA + '"]={d:"' + t + '",pts:100,by:"tim",with:"",at:Date.parse("' + t + 'T20:00:00Z"),sd:"' + t + '"}');
    expect(JSON.parse(await ev(page, sim)).slice(0, 2)).toEqual([1, 2]);
    expect(await ev(page, 'JSON.stringify(autoOrder(S.days[0]))'), 'what is left leads, the banked follow').toBe(JSON.stringify([DERBY, JC, WICHITA]));
  });

  test('IDS clears (12/21): Target 1757, Old Navy 6708, Kwik Shop 350711, Kearney and Overland Park 92531 are done — no orange or red pin, no drive, off later plan days, still invoiced', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-21T16:00:00Z'));
    const FIVE = ['2026-3842', '2026-9995', '2026-0052', '2026-5740', '2026-1001'];
    const STILL = ['2026-5952', '2026-5479', '2026-1224', '2026-1225'];   // Kirksville, Moberly, Junction City, Wichita: not cleared on IDS
    await open(page, state({ days: [day({ date: '2026-12-15', ids: ['2026-1001', '2026-5479'] }), day({ date: '2026-12-22', ids: ['2026-0052', '2026-1224', '2026-3842'] })],
      active: 1, activeDate: '2026-12-22', mig: migBut('ids1221') }));
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify(FIVE) + '.map(i=>[GOBACK(i),TOUCHUP(i),REDPRI(i),LOCKED(i)]))')).toBe(JSON.stringify(FIVE.map(() => [false, false, false, true])));
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify(STILL) + '.map(i=>GOBACK(i)))'), 'what IDS has not cleared stays owed').toBe(JSON.stringify(STILL.map(() => true)));
    expect(await ev(page, 'S.days.find(d=>d.date==="2026-12-22").ids.join()'), 'a later day keeps only what is still owed').toBe('2026-1224');
    expect(await ev(page, 'S.days.find(d=>d.date==="2026-12-15").ids.slice().sort().join()'), 'a past day is history: untouched').toBe(['2026-1001', '2026-5479'].join());
    expect(await ev(page, 'JSON.stringify((s=>[s.live,s.past])(simulate(S.days.find(d=>d.date==="2026-12-15"))))'), 'a cleared stop costs no drive').toBe('[1,1]');
    expect(await ev(page, 'GOBACKS.rows.filter(r=>["2026-5740","2026-1001"].includes(r.id)).map(r=>r.status).join()')).toBe('Resolved,Resolved');
    await page.reload();
    expect(await ev(page, 'JSON.stringify([S.mig.ids1221,S.days.find(d=>d.date==="2026-12-22").ids])'), 'a second boot changes nothing').toBe('[1,["2026-1224"]]');
  });
  test('Kansas 12/15 (12/22): Derby and Lawrence are shot, on INV-000160 and the IDS sheet — banked as IDS’s, off later plan days, one Tim drive day', async ({ page }) => {
    const KS = ['2026-1237', '2026-0747'];
    await open(page, state({ days: [day({ date: '2026-12-17', ids: ['2026-1224', '2026-1237'] }), day({ date: '2026-12-23', ids: ['2026-0747'] })],
      active: 0, activeDate: '2026-12-17', mig: migBut('ks1215') }));
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify(KS) + '.map(i=>{const j=BY[i],l=lockOf(i);return [j.st,j.dt,j.inv,l.d,!!l.ids,LOCKED(i)]}))'))
      .toBe(JSON.stringify(KS.map(() => ['Invoiced', '2026-12-15', 'INV-000160', '2026-12-15', true, true])));
    expect(await ev(page, 'datesToReport().some(l=>["2026-1237","2026-0747"].includes(l.id))'), 'IDS has both: nothing to report').toBe(false);
    expect(await ev(page, 'counters().openJobs.some(j=>["2026-1237","2026-0747"].includes(j.id))'), 'not left to shoot').toBe(false);
    // later plan days give them up; a day they empty is dropped
    expect(await ev(page, 'JSON.stringify(S.days.filter(d=>d.date).map(d=>[d.date,d.ids]))')).toBe('[["2026-12-17",["2026-1224"]]]');
    expect(await ev(page, 'JSON.stringify(drivenDays().filter(d=>d.date==="2026-12-15").map(d=>[d.driver,d.ids.slice().sort()]))'))
      .toBe('[["tim",["2026-0747","2026-1237"]]]');
    await page.reload();
    expect(await ev(page, 'JSON.stringify([S.mig.ks1215,S.days.filter(d=>d.date).map(d=>d.ids)])'), 'a second boot changes nothing').toBe('[1,[["2026-1224"]]]');
  });

  test('IDS clears (12/23): Columbia, Marshall and Park City are done — off the owed lists and later plan days, still invoiced, past days untouched', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-23T18:00:00Z'));
    const THREE = ['2026-8947', '2026-5264', '2026-8317'], KIRKSVILLE = '2026-5952';
    await open(page, state({ days: [day({ id: 'dpast', date: '2026-12-18', ids: ['2026-5264', '2026-8947'] }), day({ id: 'dmix', date: '2026-12-28', ids: ['2026-8947', KIRKSVILLE] }), day({ id: 'dgone', date: '2026-12-29', ids: ['2026-8317'] })],
      active: 1, activeDate: '2026-12-28', mig: migBut('ids1223') }));
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify(THREE) + '.map(i=>[GOBACK(i),NEEDSVISIT(BY[i]),revisitsOwed().some(j=>j.id===i),LOCKED(i),BY[i].st,!!BY[i].inv]))'))
      .toBe(JSON.stringify(THREE.map(() => [false, false, false, true, 'Invoiced', true])));
    expect(await ev(page, 'JSON.stringify([GOBACK("' + KIRKSVILLE + '"),revisitsOwed().some(j=>j.id==="' + KIRKSVILLE + '")])'), 'what IDS has not cleared stays owed').toBe('[true,true]');
    expect(await ev(page, 'JSON.stringify(GOBACKS.rows.filter(r=>' + JSON.stringify(THREE) + '.includes(r.id)).map(r=>[r.status,gbFlags(r)]))')).toBe(JSON.stringify(THREE.map(() => ['Resolved', []])));
    const days = 'JSON.stringify(S.days.map(d=>[d.id,d.ids]))';
    const WANT = JSON.stringify([['dpast', ['2026-5264', '2026-8947']], ['dmix', [KIRKSVILLE]]]);
    expect(await ev(page, days), 'the day they empty goes; 12/18 is history').toBe(WANT);
    expect(await ev(page, 'simulate(S.days.find(d=>d.id==="dpast")).live'), 'a cleared stop costs no drive').toBe(0);
    await page.reload();
    expect(await ev(page, days), 'a second boot changes nothing').toBe(WANT);
  });

  test('Farmington and Great Bend (12/23): owed on the map, the Go Backs page and the IDS email, still banked, and Farmington can be planned again', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-23T18:00:00Z'));
    const FARM = '2026-5006', GB = '2026-7727';
    const lock = (d: string) => ({ d, pts: 100, by: 'cody', with: '', at: Date.parse(d + 'T23:00:00Z'), sd: d });
    // Cody's 12/10 as a phone holds it, and a return visit put on a day ahead
    const cody = day({ id: 'dcody', date: '2026-12-10', driver: 'cody', vehicle: 'own', ids: [FARM], retired: ['2026-4622', '2026-6970'] });
    await openMap(page, state({ days: [cody, day({ id: 'dnext', date: '2026-12-29', ids: [FARM] })], active: 1, activeDate: '2026-12-29', locks: { [FARM]: lock('2026-12-09'), [GB]: lock('2026-11-13') } }));
    expect(await ev(page, 'JSON.stringify([J.some(j=>j.id==="' + FARM + '"),!!RETIRED["' + FARM + '"]])'), 'back on the run sheet').toBe('[true,false]');
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify([FARM, GB]) + '.map(i=>[GOBACK(i),TOUCHUP(i),REDPRI(i),mapVisible(day())(BY[i]),LOCKED(i),ledgerRows().filter(j=>j.id===i).length,counters().openJobs.some(j=>j.id===i)]))'), 'orange, owed, banked once, not left to shoot')
      .toBe(JSON.stringify([FARM, GB].map(() => [true, true, false, true, true, 1, false])));
    const days = 'JSON.stringify(S.days.map(d=>[d.id,d.ids,d.retired||[]]))';
    const WANT = JSON.stringify([['dcody', [], ['2026-4622', '2026-6970', FARM]], ['dnext', [FARM], []]]);
    expect(await ev(page, days), 'the first shoot stays history; the return visit stays planned').toBe(WANT);
    expect(await ev(page, 'JSON.stringify(S.days.map(d=>simulate(d).live))'), 'only the return visit is driven').toBe('[0,1]');
    expect(await ev(page, 'JSON.stringify(drivenDays().filter(d=>d.date==="2026-12-09").map(d=>d.ids))'), 'Cody’s 12/9 keeps its order: Farmington stays between Potosi and Desloge').toBe('[["2026-4622","2026-5006","2026-6970","2026-7681","2026-8161"]]');
    const msg = await ev(page, 'idsUpdateText()') as string;
    expect(msg).toContain('Farmington'); expect(msg).toContain('Great Bend');
    await page.getByRole('button', { name: 'Go Backs' }).click();
    await expect(page.locator('.gpcard[data-gp="' + FARM + '"]')).toContainText('360s were blurry');
    await expect(page.locator('.gpcard[data-gp="' + FARM + '"] .gpvisit')).toContainText('Scheduled');
    await expect(page.locator('.gpcard[data-gp="' + GB + '"]')).toContainText('Missing VDS');
    await expect(page.locator('.gpcard[data-gp="' + GB + '"] .gpflag')).toHaveCount(0);
    await page.reload();
    expect(await ev(page, days), 'a second boot changes nothing').toBe(WANT);
  });

  test('92531 (12/21): Tim’s 12/11 full scan is a new billable stop — banked as IDS’s, 100 pts, its own drive day, apart from the 8/26 shoot', async ({ page }) => {
    await open(page, state());
    expect(await ev(page, 'JSON.stringify((()=>{const j=BY["2026-1001-2"],l=lockOf("2026-1001-2");return [j.st,j.p,j.site,j.inv,l.d,!!l.ids,LOCKED(j.id),GOBACK(j.id)]})())'))
      .toBe('["Invoiced",100,"92531","INV-000160","2026-12-11",true,true,false]');
    // the 8/26 shoot is untouched: still its own invoiced row
    expect(await ev(page, 'JSON.stringify([BY["2026-1001"].dt,BY["2026-1001"].inv])')).toBe('["2026-08-26","INV-000054"]');
    // counted once in the ledger and History, and never asked of IDS (the sheet already has it)
    expect(await ev(page, 'ledgerRows().filter(j=>j.id==="2026-1001-2").length')).toBe(1);
    expect(await ev(page, 'datesToReport().some(l=>l.id==="2026-1001-2")')).toBe(false);
    // the drive: Tim's own Overland Park day, one stop and a short drive — never lumped into Cody's Dexter and Poplar Bluff run
    // (his two have no field lock in this fixture, so his day is not in it)
    expect(await ev(page, 'RAN_BY["2026-1001-2"]')).toBe('tim');
    expect(await ev(page, 'JSON.stringify(drivenDays().filter(d=>d.date==="2026-12-11").map(d=>[d.driver,d.ids,d.miles<100]))'))
      .toBe('[["tim",["2026-1001-2"],true]]');
  });

  test('84120 (12/7): the 2nd-capture copy is gone from the book, and a phone that still holds it drops it', async ({ page }) => {
    const X = '2026-1388-2';
    await open(page, state({ days: [day({ date: '2026-12-21', ids: [BOLIVAR, X] })], activeDate: '2026-12-21',
      locks: { [X]: { d: '2026-09-30', pts: 100, by: 'cody', with: '', at: 1 } }, status: { [X]: 'captured' }, mig: migBut('dup84120') }));
    expect(await ev(page, 'JSON.stringify([!!BY["' + X + '"],J.filter(j=>j.site==="84120").map(j=>j.id)])')).toBe('[false,["2026-1388"]]');
    const s = await saved(page);
    expect(s.mig.dup84120).toBe(1);
    expect(s.locks[X]).toBeUndefined();
    expect(s.status[X]).toBeUndefined();
    expect(s.days.find((d: any) => d.date === '2026-12-21').ids).toEqual([BOLIVAR]);
  });

  // ── 11/10: the book is synced to the IDS Completed tab and to QuickBooks ─────────────────────────────────────────────
  // Tim: "OK, sync". The baked book had last been read from the sheet on 10/22. Missing or on field locks only: the STL run (10/27-29), the
  // weekend's eight. Stale: three 10/20 stops still named INV-000143 to 145, which QuickBooks voided and replaced with INV-000146.
  const STL_1029 = ['2026-6662', '2026-8213', '2026-6046', '2026-7464', '2026-6238', '2026-1430'];   // Arnold, Saint Louis ×3, Washington, Kirkwood
  const WEEKEND_BANKED: Record<string, string> = {                                                    // the eight on the Completed tab, with the book's onsite dates
    '2026-1339': '2026-11-04', '2026-7375': '2026-11-07', '2026-4909': '2026-11-07', '2026-5726': '2026-11-07',
    // the Kansas four: Friday 11/6 (Tim, 11/10: "Friday I believe"); the sheet has Sunday 11/08, which the IDS tab lists as a date to correct
    '2026-1224': '2026-11-06', '2026-7983': '2026-11-06', '2026-1376': '2026-11-06', '2026-7106': '2026-11-06' };

  test('sync 11/10: the book carries the Completed tab — the 10/29 six, the weekend’s eight, INV-000146 on the three 10/20 stops, INV-000150 on the weekend', async ({ page }) => {
    await noon1204(page);
    await open(page, state({ mig: migBut('shot1204') }));   // the eleven Tim shot (12/4) are banked by shot1204
    for (const id of STL_1029)
      expect(await ev(page, 'JSON.stringify([BY["' + id + '"].st,BY["' + id + '"].dt,BY["' + id + '"].inv])'), id).toBe('["Invoiced","2026-10-29","INV-000146"]');
    for (const [id, dt] of Object.entries(WEEKEND_BANKED)) {
      expect(await ev(page, 'JSON.stringify([BY["' + id + '"].st,BY["' + id + '"].dt,BY["' + id + '"].inv])'), id).toBe('["Invoiced","' + dt + '","INV-000150"]');
      expect(await ev(page, 'J.some(j=>j.id==="' + id + '")'), id + ' is still off the run sheet').toBe(id === '2026-1224');   // Junction City is back on (missed, 12/8)
      expect(await ev(page, 'LOCKED("' + id + '")&&ledgerRows().some(j=>j.id==="' + id + '")'), id + ' is banked and counted').toBe(true);
    }
    for (const id of ['2026-6557', '2026-8597', '2026-6398']) expect(await ev(page, 'BY["' + id + '"].inv'), id).toBe('INV-000146');
    expect(await ev(page, 'BY["2026-8597"].hs.includes("INV-000144")'), 'the note on the stop no longer names the voided invoice').toBe(false);
    // Lawrence TCC 74630: back on the run sheet 12/7 (never shot then), shot 12/15 by Tim and on INV-000160 (12/22): banked, not left to shoot
    expect(await ev(page, 'J.some(j=>j.id==="2026-0747")&&LOCKED("2026-0747")&&!counters().openJobs.some(j=>j.id==="2026-0747")&&BY["2026-0747"].inv==="INV-000160"')).toBe(true);
    // Newton is not on the Completed tab in this fixture: off the run sheet, not banked, not "left to shoot"
    for (const id of ['2026-5976']) {
      expect(await ev(page, 'LOCKED("' + id + '")'), id + ' is not banked').toBe(false);
      expect(await ev(page, 'ledgerRows().some(j=>j.id==="' + id + '")||counters().openJobs.some(j=>j.id==="' + id + '")'), id + ' is in neither count').toBe(false);
    }
    // the ledger: Banked (Plan counters), History's points and Score all say the same thing
    expect(await ev(page, 'JSON.stringify([counters().bankedJobs.length,counters().bankedPay,allLocks().length,allLocks().reduce((t,l)=>t+l.pts,0),counters().openJobs.length])'))
      .toBe('[176,27775,176,27775,12]');   // +2 / +200 and 12 left on 12/22: Derby and Lawrence, shot 12/15, on INV-000160. +1 / +100 on 12/21: Tim's 12/11 full scan of 92531, Completed on the IDS tab.   // +5 / +500 and 14 left on 12/11: Cody’s five on INV-000157 (12/9) are banked; his other four are off the run sheet with no field lock in this fixture.   // 23 left: Highland IL is removed (12/8).   // −1 on 12/7: the 2nd-capture copy of 84120 (100 pts) is gone — IDS has 84120 once. +2 on 12/7: Old Navy 6708 (INV-000155, 275) and Kwik Shop 350711 (0 pts) joined the book for their touch-ups. 152 / 25,300 / 30 before the eleven Tim shot 12/1–12/3 (12/4): +11 banked, +1,100 pts, 19 left. 149 / 25,000 / 33 before Rolla, Saint Robert and Sullivan (shot 11/18–19, INV-000154 and INV-000153; off the run sheet 11/30 and 12/2); 148 / 24,900 / 34 until Pratt   // +4 / +400 (12/11): the four 12/10 stops are on INV-000157, banked by IDS.
  });

  test('sync 11/10, Pratt, Rolla, Saint Robert, Sullivan and the eleven: Score reads 163 done, 12 left, none on hold, of 175 — the weekend’s eight are done, Pratt is IDS’s from 10/13, Rolla and Saint Robert from 11/19, Sullivan from 11/18, the eleven are Tim’s from 12/1–12/3, and Kirkwood is no longer on hold', async ({ page }) => {
    await noon1204(page);
    await open(page, state({ nav: 'board', mig: migBut('shot1204') }), '#s-board');
    await expect(page.locator('#vzDone')).toHaveText('163');   // plus Derby and Lawrence, shot 12/15 (12/22); plus Tim's 12/11 full scan of 92531 (12/21); plus Cody’s five on INV-000157 (12/11); less the 84120 duplicate (12/7); 137 on 11/10, plus Pratt (captured 10/13, invoiced 11/14), plus Rolla, Saint Robert and Sullivan (shot 11/18–19, invoiced), plus the eleven Tim shot himself 12/1–12/3 (12/4)   // +4 (12/11): the four 12/10 stops are on INV-000157, banked by IDS.
    await expect(page.locator('#vzLeft')).toHaveText('12');   // Derby and Lawrence are shot (12/22); Cody’s nine are off the run sheet (12/11); Highland IL removed (12/8);   // the five on hold are live since 12/7, and Lawrence TCC 74630 is back on the run sheet
    expect(await page.locator('#vzHold').count() ? await page.locator('#vzHold').innerText() : '0').toBe('0');
    await expect(page.locator('#vzAll')).toHaveText('175');   // plus 92531's 12/11 full scan (12/21); the four Cody shot 12/10 are on INV-000157 (12/11), so IDS banks them even with no field lock; Highland IL removed (12/8)
    expect(await ev(page, 'HOLD(BY["2026-1430"])||counters().heldJobs.some(j=>j.id==="2026-1430")'), 'Kirkwood TCC 74639 was shot 10/29, so it is not on hold').toBe(false);
    // History shows the days the book had missed
    expect(await ev(page, 'JSON.stringify(historyDays().filter(d=>d.d>="2026-10-29").map(d=>[d.d,d.n,d.pts]))'))
      .toBe('[["2026-12-15",2,200],["2026-12-11",1,100],["2026-12-10",4,400],["2026-12-09",5,500],["2026-12-03",2,200],["2026-12-02",3,300],["2026-12-01",3,300],["2026-11-30",1,275],["2026-11-19",5,500],["2026-11-18",1,100],["2026-11-07",3,300],["2026-11-06",4,400],["2026-11-04",1,100],["2026-10-29",6,600]]');
  });

  test('sync 11/10: the IDS tab asks only for what the sheet lacks — INV-000150 on the weekend’s eight, and the Kansas four’s Friday date', async ({ page }) => {
    await open(page, state({ mig: migBut('sheetsync1110') }));
    const ids = JSON.parse(await ev(page, 'JSON.stringify(datesToReport().map(l=>l.id))')) as string[];
    // the STL run and the three 10/20 stops are on the sheet as the book has them: not asked for again
    for (const id of [...STL_1029, '2026-0853', '2026-8514', '2026-6557', '2026-8597', '2026-6398']) expect(ids, id).not.toContain(id);
    // the weekend's eight: the sheet has their onsite dates, so they are not asked for (Tim, 12/7: "only lights up for real news")
    for (const id of Object.keys(WEEKEND_BANKED)) expect(ids, id).not.toContain(id);
    // the Kansas four: onsite Friday 11/6 here, Sunday 11/8 on the sheet — a date to correct
    for (const id of ['2026-1224', '2026-7983', '2026-1376', '2026-7106'])
      expect(await ev(page, 'JSON.stringify([onsiteOf("' + id + '"),idsSent()["' + id + '"].d])'), id).toBe('["2026-11-06","2026-11-08"]');
    // the other four: the date matches the sheet and only the invoice is new
    for (const id of ['2026-1339', '2026-7375', '2026-4909', '2026-5726'])
      expect(await ev(page, 'idsSent()["' + id + '"].d===onsiteOf("' + id + '")&&!idsSent()["' + id + '"].inv'), id).toBe(true);
    expect(await ev(page, 'S.mig.sheetsync1110')).toBe(1);
  });

  test('sync 11/10: a send Tim made after the sheet was read stands, and an older one that names the voided invoice is replaced', async ({ page }) => {
    const later = Date.parse('2026-11-10T20:00:00Z'), earlier = Date.parse('2026-10-31T12:00:00Z');
    await open(page, state({ mig: migBut('sheetsync1110'), report: { to: '', cc: '', sent: {
      '2026-0853': { d: '2026-10-27', inv: '', at: later },                    // sent after the read
      '2026-6557': { d: '2026-10-20', inv: 'INV-000143', at: earlier } } } }));  // sent when the book still had the voided number
    expect(await ev(page, 'JSON.stringify(idsSent()["2026-0853"])')).toBe(JSON.stringify({ d: '2026-10-27', inv: '', at: later }));
    expect(await ev(page, 'JSON.stringify([idsSent()["2026-6557"].inv,idsSent()["2026-6557"].d])')).toBe('["INV-000146","2026-10-20"]');
  });

  // QuickBooks is Tim's car only — Cody's miles are the count Cody gives, typed in (Tim, 11/10). Where QuickBooks has Tim's day it wins over
  // a number typed or baked earlier ("qb": 9/17 is 610 not 810, 9/30 is 29.5 not 205). A day it has no trips for stays the map's estimate.
  test('QuickBooks miles: qb1110 puts the log on Tim’s days, 9/17 and 9/30 take QuickBooks over the old number, and Cody’s day on the same date is untouched', async ({ page }) => {
    const t = (id: string, date: string, extra: Record<string, unknown> = {}) => day({ id, date, ids: [], ...extra });
    await open(page, state({ days: [
      t('d917', '2026-09-17', { logMi: 810 }), t('d930', '2026-09-30', { logMi: 205 }),
      t('dcody', '2026-10-13', { driver: 'cody', vehicle: 'own' }), t('dtim', '2026-10-13'), t('d1020', '2026-10-20'),
    ], mig: migBut('qb1110') }));
    const mi = (id: string) => ev(page, 'S.days.find(x=>x.id==="' + id + '").logMi');
    expect(await mi('d917')).toBe(610);
    expect(await mi('d930')).toBe(29.5);
    expect(await mi('dtim')).toBe(45.1);
    expect(await mi('dcody'), 'Cody’s miles are never QuickBooks’').toBeFalsy();
    expect(await mi('d1020'), '10/20: QuickBooks tracked nothing, so the estimate stands').toBeFalsy();
    expect(await ev(page, 'S.mig.qb1110')).toBe(1);
    await page.reload();
    expect(await mi('d917'), 'a second boot does not run it again').toBe(610);
  });

  test('QuickBooks miles on the Score: Tim’s days read the log, the drive down and back are their own lines, the weekend’s drivers are the ones Tim named', async ({ page }) => {
    await open(page, state());
    const rec = async (date: string) => JSON.parse(await ev(page, 'JSON.stringify(drivenDays().filter(d=>d.date==="' + date + '").map(d=>({who:d.driver,mi:d.miles,logged:d.logged,stops:d.ids.length})))'));
    expect(await rec('2026-10-28')).toEqual([{ who: 'tim', mi: 183.8, logged: true, stops: 13 }]);       // no plan day on this phone: read from the table
    expect(await rec('2026-10-29')).toEqual([{ who: 'tim', mi: 305.4, logged: true, stops: 6 }]);
    expect(await rec('2026-11-07')).toEqual([{ who: 'tim', mi: 365.2, logged: true, stops: 3 }]);         // Stockton, Branson West, Ava
    expect(await rec('2026-10-12')).toEqual([{ who: 'tim', mi: 184, logged: true, stops: 0 }]);           // the drive down to Springfield
    expect(await rec('2026-10-18')).toEqual([{ who: 'tim', mi: 203.1, logged: true, stops: 0 }]);         // and the drive back
    const kansas = await rec('2026-11-06');
    expect(kansas).toHaveLength(1);
    expect(kansas[0]).toMatchObject({ who: 'cody', logged: false, stops: 4 });                           // the Kansas four, Friday (Tim, 11/10): Cody’s route, Cody’s count is typed in
    expect(await rec('2026-11-08'), 'the sheet’s Sunday for them is not a drive').toEqual([]);
    expect(await rec('2026-11-04')).toMatchObject([{ who: 'cody', logged: false, stops: 1 }]);            // Topeka was Cody’s (Tim, 11/10)
    expect(await rec('2026-10-20')).toMatchObject([{ who: 'tim', logged: false }]);                       // QuickBooks has nothing for 10/20: still the estimate
  });

  test('QuickBooks import lands on Tim’s day, never on Cody’s plan for the same date', async ({ page }) => {
    const cody = day({ id: 'dcody', date: '2026-10-14', driver: 'cody', vehicle: 'own', ids: [LEBANON], locked: { at: 1, by: 'tim' } });   // Cody’s plan comes FIRST in the list
    const tim = day({ id: 'dtim', date: '2026-10-14', ids: [BOLIVAR], locked: { at: 1, by: 'tim' } });
    await open(page, state({ days: [cody, tim] }));
    const n = await ev(page, 'qbApply(qbCompare("Date,Type,Trip Purpose,Distance\\n2026-10-14,BUSINESS,x,50.04\\n2026-10-14,UNREVIEWED,y,10\\n2026-10-14,PERSONAL,z,9\\n").rows)');
    expect(n).toBe(1);
    expect(await ev(page, 'S.days.find(x=>x.id==="dtim").logMi')).toBe(60);
    expect(await ev(page, 'S.days.find(x=>x.id==="dcody").logMi'), 'Cody’s plan keeps no QuickBooks number').toBeFalsy();
  });

  // The 2/5 Kwik Shop job is in the book only for its touch-up. Its old onsite date is not a run; everything else about it stands.
  test('Score miles: the 2/5 Park City job adds no miles, and keeps its place in the ledger', async ({ page }) => {
    await open(page, state());
    expect(await ev(page, 'drivenDays().some(d=>d.date==="2026-02-05")')).toBe(false);
    expect(await ev(page, 'JSON.stringify([lockOf("2026-0052").d,lockOf("2026-0052").pts,allLocks().some(l=>l.id==="2026-0052")])')).toBe('["2026-02-05",0,true]');
    // shot on another day, it is a drive like any other
    await ev(page, 'S.locks["2026-0052"]={d:"2026-12-09",pts:0,by:"tim",at:1}');
    expect(await ev(page, 'drivenDays().filter(d=>d.ids.includes("2026-0052")).map(d=>d.date).join()')).toBe('2026-12-09');
  });

  test('Score miles: every day says where its number comes from, and 10/13 is flagged, not changed', async ({ page }) => {
    await open(page, state({ nav: 'board', days: [
      day({ id: 'dold', date: '2026-08-11', ids: ['2026-1388', '2026-1752'], logMi: 47, locked: { at: 1, by: 'tim' } }),   // the log’s 47.3, rounded on an old device
      day({ id: 'dtyped', date: '2026-10-20', ids: ['2026-6557', '2026-8597', '2026-6398'], logMi: 260, locked: { at: 1, by: 'tim' } }),
      day({ id: 'dcody', date: '2026-10-08', driver: 'cody', vehicle: 'van', ids: ['2026-5952', '2026-5995', '2026-5479'], logMi: 500, locked: { at: 1, by: 'tim' } }),
    ] }), '#s-board');
    const src = (date: string) => ev(page, 'drivenDays().filter(d=>d.date==="' + date + '").map(d=>d.driver+":"+d.src).join()');
    expect(await src('2026-08-11')).toBe('tim:qb');
    expect(await src('2026-10-28')).toBe('tim:qb');
    expect(await src('2026-10-12'), 'a travel leg').toBe('tim:qb');
    expect(await src('2026-10-20')).toBe('tim:typed');
    expect(await src('2026-10-08')).toBe('cody:count');
    expect(await src('2026-08-25')).toBe('tim:est');
    await page.locator('#miDays summary').click();
    const row = (k: string) => page.locator('#miDays [data-md="' + k + '"]');
    await expect(row('2026-10-28|tim')).toContainText('QuickBooks');
    await expect(row('2026-08-25|tim')).toContainText('estimate');
    await expect(row('2026-10-13|tim')).toContainText('45.1');
    await expect(row('2026-10-13|tim')).toContainText('Tim shot Pratt, KS that day');
    expect(await ev(page, 'JSON.stringify([RAN_BY["2026-6638"],drivenDays().filter(d=>d.ids.includes("2026-6638")).map(d=>[d.date,d.driver,d.miles])])'), 'the driver is on record and the miles are not touched').toBe('["tim",[["2026-10-13","tim",45.1]]]');
    // the parts on the player card add up to its total
    expect(await ev(page, 'JSON.stringify((()=>{const t=drivenDays().filter(d=>d.driver==="tim"),s=srcMiles(t);return Math.abs(Object.values(s).reduce((a,b)=>a+b,0)-t.reduce((a,d)=>a+d.miles,0))<0.001})())')).toBe('true');
  });

  // Made-up trips. The column names are what we expect of QuickBooks’ export; confirm them against Tim’s real file.
  const TRIPS = ['Date,Type,Trip Purpose,Distance',
    '2026-10-27,BUSINESS,"IL, day 1",296.4',          // the same as the app has
    '2026-10-28,BUSINESS,,150', '2026-10-28,UNREVIEWED,,40.5', '2026-10-28,PERSONAL,,99',   // replaces the log’s 183.8
    '2026-08-25,BUSINESS,,"1,001.2"',                 // an estimate day
    '2026-08-27,BUSINESS,,12',                        // far under the map
    '2026-12-05,BUSINESS,,33',                        // no run in the app
    'Total,,,1534.1'].join('\n');

  test('QuickBooks CSV: the comparison is shown first and changes nothing; only the ticked days are written', async ({ page }) => {
    await open(page, state());
    const snap = () => ev(page, 'JSON.stringify([S.qbLog,S.days,drivenDays().map(d=>[d.date,d.driver,d.miles])])');
    const keep = () => ev(page, 'JSON.stringify([allLocks().map(l=>[l.id,l.d,l.pts]),J.map(j=>[j.id,j.st,j.inv,j.p])])');
    const before = await snap(), book = await keep();
    await page.locator('#fQbCsv').setInputFiles({ name: 'trips.csv', mimeType: 'text/csv', buffer: Buffer.from(TRIPS) });
    const row = (d: string) => page.locator('#qbCmp tr[data-qd="' + d + '"]');
    await expect(row('2026-10-27')).toContainText('same');
    await expect(row('2026-10-28')).toContainText('+6.7');
    await expect(row('2026-10-28')).toContainText('40.5 unreviewed');
    await expect(row('2026-10-29')).toContainText('not in the file, stays QuickBooks');
    await expect(row('2026-08-27')).toContainText('check: map says');
    await expect(row('2026-08-27').locator('input'), 'a number far off the map starts unticked').not.toBeChecked();
    await expect(row('2026-12-05')).toContainText('no run in the app');
    await expect(page.locator('.sheet')).toContainText('1 line had no readable date');
    expect(await snap(), 'looking changes nothing').toBe(before);
    await expect(page.locator('#qbUse')).toHaveText('Use QuickBooks for 2 of 3 days');
    await page.locator('#qbUse').click();
    const mi = (d: string) => ev(page, 'JSON.stringify(drivenDays().filter(x=>x.date==="' + d + '"&&x.driver==="tim").map(x=>[x.miles,x.src]))');
    expect(await mi('2026-10-28')).toBe('[[190.5,"qb"]]');
    expect(await mi('2026-08-25')).toBe('[[1001.2,"qb"]]');
    expect(await mi('2026-08-27')).toContain('"est"');
    expect(await mi('2026-12-05'), 'a trip never makes a run').toBe('[]');
    expect(await keep(), 'points, stops and invoices are untouched').toBe(book);
    await page.reload();
    expect(await mi('2026-08-25'), 'it is saved').toBe('[[1001.2,"qb"]]');
    // the crew copy: the later import of a date wins
    await ev(page, 'mergeShared({days:S.days,qbLog:{"2026-08-25":{mi:5,at:1},"2026-10-29":{mi:300,at:9}}})');
    expect(await ev(page, '[S.qbLog["2026-08-25"].mi,S.qbLog["2026-10-29"].mi].join()')).toBe('1001.2,300');
  });

  test('QuickBooks miles: two Tim runs on one date share the day’s total, from the table and from a CSV', async ({ page }) => {
    const two = [['a', ['2026-8571', '2026-0785']], ['b', ['2026-5487', '2026-4326']]].map(([id, ids]) => day({ id, date: '2026-10-28', ids, locked: { at: 1, by: 'tim' } }));
    await open(page, state({ days: two }));
    const sum = () => ev(page, 'JSON.stringify((d=>[d.length,r1(d.reduce((t,x)=>t+x.miles,0)),d.every(x=>x.src==="qb"&&x.miles>0)])(drivenDays().filter(x=>x.date==="2026-10-28"&&x.driver==="tim")))');
    expect(await sum()).toBe('[2,183.8,true]');
    await ev(page, 'qbApply(qbCompare("Date,Type,Distance\\n2026-10-28,BUSINESS,100\\n").rows)');
    expect(await sum(), 'the total the comparison showed').toBe('[2,100,true]');
  });

  test('QuickBooks CSV: other date styles and a title line read; a file without the columns is refused and nothing changes', async ({ page }) => {
    await open(page, state());
    const by = (t: string) => ev(page, 'JSON.stringify(Object.entries(qbTrips(' + JSON.stringify(t) + ').by).map(([d,b])=>[d,b.mi]))');
    expect(await by('Mileage report\r\nIDS, July\r\nTrip date,Trip type,Miles\r\n7/27/2026,Business,76.5 mi\r\n02/30/2026,Business,5\r\n')).toBe('[["2026-07-27",76.5]]');
    const before = await ev(page, 'JSON.stringify([S.qbLog,S.days])');
    await page.locator('#fQbCsv').setInputFiles({ name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Distance (km)\n2026-10-27,500\n') });
    await expect(page.locator('#qbErr')).toContainText('Date, Distance (km)');
    await expect(page.locator('#qbUse')).toHaveCount(0);
    expect(await ev(page, 'JSON.stringify([S.qbLog,S.days])')).toBe(before);
  });

  test('the Logged miles box says whose number it is: QuickBooks for Tim, Cody’s count for Cody', async ({ page }) => {
    const cody = day({ id: 'dcody', date: tomorrow(), driver: 'cody', vehicle: 'own', ids: [LEBANON] });
    await open(page, state({ days: [cody, day({ id: 'dtim', date: shift(2) })], active: 0, activeDate: tomorrow() }));
    await expect(page.locator('#fLogMi')).toHaveAttribute('placeholder', 'Cody’s count');
    await page.evaluate(() => (window as any).eval('setDay(1);render()'));
    await expect(page.locator('#fLogMi')).toHaveAttribute('placeholder', 'from QuickBooks');
  });

  // ── 11/9: the Go Backs page ──────────────────────────────────────────────────────────────────────────────────────
  // The IDS Master Sheet's "Verizon Feedback" tab on a page of its own: off until the purple button on the Plan opens it, Outstanding
  // only until the filter says otherwise, read-only, and the known data problems on the page rather than behind it.
  const gpCards = (page: Page) => page.locator('#gpList .gpcard');

  test('Go Backs: off by default, a purple button on the Plan opens its own page, and a reload does not keep it open', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await open(page, state());
    await expect(page.locator('#s-gobacks')).toBeHidden();
    await expect(page.locator('#s-plan')).toBeVisible();
    expect(await page.locator('#nav button').count(), 'it is not a tab').toBe(7);
    const btn = page.getByRole('button', { name: 'Go Backs' });
    await expect(btn).toBeVisible();
    await expect(btn).toHaveCSS('background-color', 'rgb(139, 47, 201)');
    await expect(page.locator('#s-plan [data-gp]')).toHaveCount(0);             // not a list on the main plan
    await btn.click();
    await expect(page.locator('#s-gobacks')).toBeVisible();
    await expect(page.locator('#s-plan')).toBeHidden();
    await expect(page.locator('#s-gobacks h2')).toHaveText('Go Backs');
    await page.reload();
    await expect(page.locator('#s-plan')).toBeVisible();
    await expect(page.locator('#s-gobacks')).toBeHidden();
    await page.getByRole('button', { name: 'Go Backs' }).click();
    await page.locator('#gpBack').click();
    await expect(page.locator('#s-plan')).toBeVisible();
    await expect(page.locator('#s-gobacks')).toBeHidden();
  });

  test('Go Backs: Outstanding only by default, and the filter shows Resolved, No status and All', async ({ page }) => {
    await open(page, state());
    await page.getByRole('button', { name: 'Go Backs' }).click();
    const chip = (k: string) => page.locator('#s-gobacks [data-gpf="' + k + '"]');
    await expect(chip('out')).toHaveAttribute('aria-pressed', 'true');
    await expect(gpCards(page)).toHaveCount(11);   // 7 Outstanding on the Feedback tab, Farmington and Great Bend from the Missing Imagery tab (12/23), and Junction City and Wichita, which Tim missed (12/7)
    await expect(page.locator('#gpList .gppill.out')).toHaveCount(11);
    const lawrence = page.locator('.gpcard[data-gp="' + LAWRENCE_132065 + '"]');
    await expect(lawrence).toContainText('TCC 132065 - Lawrence, KS');
    await expect(lawrence).toContainText('Missed the Sidewalk sign');
    await expect(lawrence).toContainText('Outstanding');
    await expect(lawrence).toContainText('No return visit scheduled');
    await chip('res').click();
    await expect(gpCards(page)).toHaveCount(11);   // Salina, the west-loop five Tim revisited 12/9, Kearney and Overland Park 92531 (12/21), and Columbia, Marshall and Park City (12/23)
    await expect(page.locator('.gpcard[data-gp="2026-8093"]')).toContainText('Victra 109861 - Salina, KS');
    await expect(page.locator('.gpcard[data-gp="2026-8093"]')).toContainText('Resolved');
    for (const id of ['2026-7142', '2026-8299', '2026-7761', '2026-6674', '2026-5436'])
      await expect(page.locator('.gpcard[data-gp="' + id + '"]')).toContainText('Resolved');
    await chip('none').click();
    await expect(gpCards(page)).toHaveCount(3);
    await chip('all').click();
    await expect(gpCards(page)).toHaveCount(25);
    await chip('out').click();
    await expect(gpCards(page)).toHaveCount(11);   // 7 Outstanding on the Feedback tab, Farmington and Great Bend from the Missing Imagery tab (12/23), and Junction City and Wichita, which Tim missed (12/7)
    // closing and opening again lands back on Outstanding
    await chip('all').click();
    await page.locator('#gpBack').click();
    await page.getByRole('button', { name: 'Go Backs' }).click();
    await expect(chip('out')).toHaveAttribute('aria-pressed', 'true');
    await expect(gpCards(page)).toHaveCount(11);   // 7 Outstanding on the Feedback tab, Farmington and Great Bend from the Missing Imagery tab (12/23), and Junction City and Wichita, which Tim missed (12/7)
  });

  test('Go Backs: a return visit shows as scheduled only when the stop itself is on a plan day that has not passed', async ({ page }) => {
    const KIRKSVILLE = '2026-5952', MOBERLY = '2026-5479';
    await open(page, state({
      days: [day({ id: 'dnext', date: tomorrow(), ids: [KIRKSVILLE, LEBANON], locked: { at: 1, by: 'tim' } }),
             day({ id: 'dold', date: yesterday(), ids: [MOBERLY] }),
             // TCC 74630 Lawrence is a different store: its plan day cannot make TCC 132065 Lawrence look scheduled
             day({ id: 'dlaw', date: shift(2), ids: ['2026-0747'] })],
    }));
    await page.getByRole('button', { name: 'Go Backs' }).click();
    const niceShort = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); };
    await expect(page.locator('.gpcard[data-gp="' + KIRKSVILLE + '"] .gpvisit')).toContainText('Scheduled · ' + niceShort(tomorrow()));
    await expect(page.locator('.gpcard[data-gp="' + KIRKSVILLE + '"] .gpvisit')).toContainText('plan locked');
    await expect(page.locator('.gpcard[data-gp="' + MOBERLY + '"] .gpvisit')).toContainText('No return visit scheduled');   // a day that has gone by plans nothing
    await expect(page.locator('.gpcard[data-gp="' + LAWRENCE_132065 + '"] .gpvisit')).toContainText('No return visit scheduled');
    expect(await ev(page, 'S.days.find(d=>d.id==="dlaw").ids.length'), 'Lawrence TCC 74630 is a live stop again (12/7)').toBe(1);
  });

  test('Go Backs: the known data problems are on the page, not hidden', async ({ page }) => {
    await open(page, state());
    await page.getByRole('button', { name: 'Go Backs' }).click();
    const issues = page.locator('#gpIssues');
    await expect(issues).toBeVisible();                                           // visible even though Salina is Resolved and filtered out
    await expect(issues).toContainText('Victra 109861 - Salina, KS');
    await expect(issues).toContainText('Marked Resolved here, but the Completed tab still says');
    await expect(issues).toContainText('return trip needed');
    await expect(issues).toContainText('TCC 132065 - Lawrence, KS');
    await expect(issues).toContainText('A different store from TCC 74630 - Lawrence, KS');
    await expect(issues).not.toContainText('TCC 133817 - Moberly, MO');            // 12/7: the run sheet carries Moberly's go-back now (interior VDS), so it agrees with the sheet
    await expect(issues).toContainText('Wireless Zone 125062 - Granite City, IL');
    await expect(issues).toContainText('No return trip needed');
    await expect(issues).toContainText('TCC 118085 - Collinsville, IL');
    await expect(issues).toContainText('TCC 138618 - Shiloh, IL');
    // and on the rows themselves
    await expect(page.locator('.gpcard[data-gp="' + LAWRENCE_132065 + '"] .gpflag')).toContainText('different store from TCC 74630');
    await page.locator('#s-gobacks [data-gpf="res"]').click();
    await expect(page.locator('.gpcard[data-gp="2026-8093"] .gpflag').first()).toContainText('Completed tab still says');
    await page.locator('#s-gobacks [data-gpf="none"]').click();
    await expect(page.locator('#gpList .gpflag', { hasText: 'No status on the tab' })).toHaveCount(3);
    // the run sheet's own list sits behind the row, with what is still owed
    await page.locator('#s-gobacks [data-gpf="out"]').click();
    await page.locator('.gpcard[data-gp="' + LAWRENCE_132065 + '"] .gpown summary').click();
    await expect(page.locator('.gpcard[data-gp="' + LAWRENCE_132065 + '"] .gpown')).toContainText('Sidewalk sign');
  });

  test('Go Backs: read-only — opening it, filtering and leaving it sends nothing anywhere', async ({ page }) => {
    const sent: string[] = [];
    await stubCrewCopy(page);
    await open(page, state({ sync: { key: 'test-crew-key-0925', v: 0, at: 0 } }));
    await page.waitForTimeout(2600);   // the boot's own save goes out 1.2 s after load: let it, so what follows is only this page
    page.on('request', r => { const u = r.url(); if (r.method() !== 'GET' || /sheets\.googleapis|docs\.google|drive\.google/.test(u)) sent.push(r.method() + ' ' + u); });   // a crew-copy pull is a read; a push or the sheet is not
    await page.getByRole('button', { name: 'Go Backs' }).click();
    for (const k of ['res', 'none', 'all', 'out']) await page.locator('#s-gobacks [data-gpf="' + k + '"]').click();
    await page.locator('#gpBack').click();
    await page.waitForTimeout(1800);   // longer than the save delay, so a push this page caused would show
    expect(sent, 'nothing is written or fetched from the sheet or the crew copy').toEqual([]);
  });

  test('Go Backs: a link made for the page opens it, and an ordinary link does not', async ({ page }) => {
    await open(page, state(), '#s-gobacks', ROUTE + '?page=gobacks');
    await expect(page.locator('#s-gobacks h2')).toHaveText('Go Backs');
    await expect(gpCards(page)).toHaveCount(11);   // 7 Outstanding on the Feedback tab, Farmington and Great Bend from the Missing Imagery tab (12/23), and Junction City and Wichita, which Tim missed (12/7)
    const p2 = await page.context().newPage();
    await p2.goto(ROUTE, { waitUntil: 'domcontentloaded' });
    await expect(p2.locator('#s-plan')).toBeVisible();
    await expect(p2.locator('#s-gobacks')).toBeHidden();
  });

  test('phone widths: Go Backs and the Plan with its follow-up card fit 320, 360 and 390 px', async ({ page }) => {
    await open(page, state());
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)), 'Plan at ' + width).toBeLessThanOrEqual(width);
      await page.getByRole('button', { name: 'Go Backs' }).click();
      for (const k of ['out', 'all']) {
        await page.locator('#s-gobacks [data-gpf="' + k + '"]').click();
        expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)), 'Go Backs (' + k + ') at ' + width).toBeLessThanOrEqual(width);
        const tiny = await page.evaluate(() => [...document.querySelectorAll('#s-gobacks button, #s-gobacks summary')].filter(e => (e as HTMLElement).offsetParent && e.getBoundingClientRect().height < 40).map(e => e.textContent!.trim().slice(0, 20)));
        expect(tiny, 'every control on the page is a thumb-sized target at ' + width).toEqual([]);
      }
      await page.locator('#gpBack').click();
    }
  });
});

const HOME_CITY = 'Gladstone, MO';                 // Option B: no street on the public page
const GLADSTONE = [39.2039, -94.5547];            // the neutral route origin (Gladstone centroid)
// Leaflet comes from its CDN. A machine that cannot reach the CDN points LEAFLET_JS at a local copy of leaflet.js (npm pack leaflet@1.9.4).
const LEAFLET_JS = process.env.LEAFLET_JS || '';
async function openMap(page: Page, seed: Record<string, unknown>) {
  if (LEAFLET_JS) await page.route(/leaflet(\.min)?\.js/, r => r.fulfill({ path: LEAFLET_JS, contentType: 'application/javascript' }));
  await open(page, seed);
  const hasL = await page.evaluate(() => typeof (window as any).L !== 'undefined' && !!(window as any).L.map);
  test.skip(!hasL, 'Leaflet did not load (no CDN and no LEAFLET_JS) — there is no map to draw pins on');
  await page.locator('#lmap').scrollIntoViewIfNeeded();
  await expect(page.locator('#lmap .leaflet-tile-pane')).toHaveCount(1);
}
const ev = (page: Page, code: string) => page.evaluate(c => (window as any).eval(c), code);
test.describe('run sheet — the map: home base, and no POTENTIAL stores (12/7)', () => {
  // Tim, 12/7: "Remove all the Illinois Possible Shots. We decided against them." The 41 stores are out of the table (archive/verizon/potential-removed-2026-12-07.json).
  test('the POTENTIAL stores are gone: no legend, no list, no pins, and a saved geocode for one leaves the state', async ({ page }) => {
    await openMap(page, state({ geo: { 'pot:80617': [39.4, -87.4] } }));
    expect(await ev(page, 'POTENTIAL.length')).toBe(0);
    await expect(page.locator('#potLeg')).toHaveCount(0);
    await expect(page.locator('#potList')).toHaveCount(0);
    await expect(page.locator('#lmap .leaflet-marker-icon.pot')).toHaveCount(0);
    expect(await ev(page, 'Object.keys(S.geo).some(k=>k.startsWith("pot:"))')).toBe(false);
    expect(await ev(page, 'LMAP.getBounds().contains(BASE)'), 'the map still opens on the route').toBe(true);
  });

  test('home base: city only, at the Gladstone centroid — never geocoded, and a saved house fix is dropped from the state', async ({ page }) => {
    await open(page, state());
    expect(await ev(page, 'HOME_ADDR')).toBe(HOME_CITY);
    expect(await ev(page, 'BASE')).toEqual(GLADSTONE);
    expect(await ev(page, "PLACES.home.name")).toBe('🥷 Home base — Gladstone MO');
    const asked: string[] = [];
    await page.route(/nominatim\.openstreetmap\.org/, r => {
      const q = decodeURIComponent(new URL(r.request().url()).searchParams.get('q') || ''); asked.push(q);
      return r.fulfill({ json: [{ lat: '39.3', lon: '-94.6', place_rank: 30 }] });
    });
    // a street-level fix saved by an older build: not applied, and scrubbed from the saved state
    await page.evaluate(([k, v]) => localStorage.setItem(k as string, JSON.stringify(v)), [LSKEY, state({ geo: { home: [39.3, -94.6], homeFor: 'an older address' } })] as const);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(async () => { const g = (await saved(page)).geo || {}; return 'home' in g || 'homeFor' in g; }, { timeout: 15_000 }).toBe(false);
    expect(await ev(page, 'BASE')).toEqual(GLADSTONE);
    await page.waitForTimeout(2_500);
    expect(asked.filter(q => q.includes(HOME_CITY) || /Gladstone/.test(q))).toEqual([]);
    expect(await page.content()).not.toMatch(/\d+\s+NE\s+\d+(st|nd|rd|th)\s+Ter/i);
  });
});

// ---- 12/9: Cody runs St. Louis to Cape Girardeau, Wed 12/9 to Fri 12/11 (Tim's route email to IDS, 12/8) ----
test.describe('Cody’s STL to Cape run 12/9 – 12/11', () => {
  const D1 = ['2026-7681', '2026-8161'];                                         // Fenton, Festus
  const D2 = ['2026-4622', '2026-6970', '2026-5006', '2026-5855', '2026-8272'];  // Potosi, Desloge, Farmington, Perryville, Cape
  const D3 = ['2026-5804', '2026-8820'];                                         // Dexter, Poplar Bluff
  const morning = (page: Page) => page.clock.setFixedTime(new Date('2026-12-09T13:00:00Z'));
  // since 12/11 all nine are shot and off the run sheet (SHOT_1211): Cody's days keep them in d.retired, in the order the day held them, so a day's stops are ids + retired
  const three = 'JSON.stringify(S.days.filter(d=>d.date>="2026-12-09"&&d.date<="2026-12-11").map(d=>[d.date,driverOf(d),d.vehicle,!!d.locked,d.startKey,d.endKey,d.ids.concat(d.retired||[])]))';
  const WANT = JSON.stringify([
    ['2026-12-09', 'cody', 'own', true, 'home', 'job:2026-8161', D1],
    ['2026-12-10', 'cody', 'own', true, 'job:2026-8161', 'job:2026-8272', D2],
    ['2026-12-11', 'cody', 'own', true, 'job:2026-8272', 'home', D3]]);

  test('done a day early (12/22): Thursday 12/10 ends at home with all four, the empty Friday goes, and the run still pays $650', async ({ page }) => {
    await morning(page);
    const p1 = [day({ id: 'dp1', date: '2026-12-09', ids: D1 }), day({ id: 'dp2', date: '2026-12-10', ids: D2 }), day({ id: 'dp3', date: '2026-12-11', ids: D3 })];
    await open(page, state({ days: p1, active: 0, activeDate: '2026-12-09', mig: migBut('cody1209run', 'cody1210home') }));
    expect(await ev(page, 'JSON.stringify(S.days.filter(d=>d.date>="2026-12-09"&&d.date<="2026-12-11").map(d=>[d.date,driverOf(d),d.startKey,d.endKey,d.ids.concat(d.retired||[]).sort()]))'))
      .toBe(JSON.stringify([['2026-12-09', 'cody', 'home', 'job:2026-8161', [...D1].sort()], ['2026-12-10', 'cody', 'job:2026-8161', 'home', [...D2, ...D3].sort()]]));
    expect(await ev(page, 'S.days.filter(d=>d.date>="2026-12-09"&&d.date<="2026-12-10").reduce((t,d)=>t+coPayOf(d),0)'), '250 + 400: Friday’s 150 rides Thursday').toBe(650);
    // the drive: no Friday on the road, and Thursday runs Perryville, Cape, Dexter, Poplar Bluff, then home
    await page.clock.setFixedTime(new Date('2026-12-22T16:00:00Z')); await page.reload();
    expect(await ev(page, 'drivenDays().some(d=>d.date==="2026-12-11"&&d.driver==="cody")')).toBe(false);
    expect(await ev(page, 'JSON.stringify(drivenDays().filter(d=>d.date==="2026-12-10").map(d=>[d.driver,d.ids]))')).toBe(JSON.stringify([['cody', ['2026-5855', '2026-8272', '2026-5804', '2026-8820']]]));
    expect(await ev(page, 'JSON.stringify([S.mig.cody1210home,S.days.filter(d=>d.date==="2026-12-11").length])'), 'a second boot changes nothing').toBe('[1,0]');
  });

  test('Tim’s Priority 1 days become three locked Cody days, in the email’s order, and the Ozarks Saturday stays Tim’s', async ({ page }) => {
    await morning(page);
    const p1 = [
      day({ id: 'dp1', date: '2026-12-09', ids: D1 }),
      day({ id: 'dp2', date: '2026-12-10', ids: [...D2].reverse() }),
      day({ id: 'dp3', date: '2026-12-11', ids: D3 }),
      day({ id: 'dsat', date: '2026-12-12', ids: ['2026-1546', '2026-1616', '2026-1823'] })];
    await open(page, state({ days: p1, active: 0, activeDate: '2026-12-09', mig: migBut('cody1209run') }));
    expect(await ev(page, three)).toBe(WANT);
    expect(await ev(page, 'S.days.some(d=>["dp1","dp2","dp3"].includes(d.id))'), 'Tim’s three days are gone').toBe(false);
    expect(await ev(page, 'JSON.stringify([driverOf(S.days.find(d=>d.id==="dsat")),S.days.find(d=>d.id==="dsat").ids.length])')).toBe('["tim",3]');
    expect(await ev(page, 'JSON.stringify(' + JSON.stringify([...D1, ...D2, ...D3]) + '.map(i=>[PLANNED(i),!!RETIRED[i]]))'), 'shot since 12/11: off the run sheet (Farmington is back for a return visit, 12/23), so none is PLANNED any more').toBe(JSON.stringify([...D1, ...D2, ...D3].map(i => [false, i !== '2026-5006'])));
    // $150 a day + $100 a room night, $650 for the run; since 12/22 Thursday carries the Friday Tim pays anyway (cody1210home drops the empty Friday)
    expect(await ev(page, 'JSON.stringify(S.days.filter(d=>d.date>="2026-12-09"&&d.date<="2026-12-10").map(d=>coPayOf(d)))')).toBe('[250,400]');
    expect(await ev(page, 'S.mig.cody1209run')).toBe(1);
    await page.reload();
    expect(await ev(page, three), 'a second boot does not run it again').toBe(WANT);
  });

  test('on Cody’s phone, signed in as Cody, Today opens on his day 1', async ({ page }) => {
    await morning(page);
    await open(page, state({ days: [day({ id: 'dfar', date: '2026-12-21' })], activeDate: '2026-12-21', who: 'cody', oath: { who: 'cody', at: 1 }, mig: migBut('cody1209run') }));
    expect(await ev(page, three)).toBe(WANT);
    expect(await ev(page, 'JSON.stringify([todayDay().date,driverOf(todayDay()),todayDay().ids.concat(todayDay().retired||[])])')).toBe(JSON.stringify(['2026-12-09', 'cody', D1]));
  });

  test('a SHOT tap already made on Fenton stays, and Fenton rides Cody’s day as shot', async ({ page }) => {
    await morning(page);
    const fenton = { d: '2026-12-09', pts: 100, by: 'cody', with: '', at: Date.parse('2026-12-09T12:30:00Z'), sd: '2026-12-09' };
    await open(page, state({ days: [day({ id: 'dp1', date: '2026-12-09', ids: D1 })], active: 0, activeDate: '2026-12-09', locks: { '2026-7681': fenton }, mig: migBut('cody1209run') }));
    expect(await ev(page, 'JSON.stringify([shot("2026-7681"),S.locks["2026-7681"].by,S.locks["2026-7681"].d])')).toBe('[true,"cody","2026-12-09"]');
    expect(await ev(page, 'JSON.stringify((d=>d.ids.concat(d.retired||[]))(S.days.find(d=>d.date==="2026-12-09")).sort())')).toBe(JSON.stringify([...D1].sort()));
    expect(await ev(page, 'driverOf(S.days.find(d=>d.date==="2026-12-09"))')).toBe('cody');
  });

  test('a Cody day already on 12/9 keeps its note and miles, and gives back a stop that belongs to another day', async ({ page }) => {
    await morning(page);
    const mine = day({ id: 'dcody', date: '2026-12-09', driver: 'cody', vehicle: 'own', ids: [...D1, '2026-5804'], note: 'Mine.', logMi: 120 });
    await open(page, state({ days: [mine], active: 0, activeDate: '2026-12-09', mig: migBut('cody1209run') }));
    expect(await ev(page, 'JSON.stringify(S.days.filter(d=>d.date==="2026-12-09").map(d=>[d.id,d.note,d.logMi,d.ids.concat(d.retired||[])]))')).toBe(JSON.stringify([['dcody', 'Mine.', 120, D1]]));
    expect(await ev(page, 'JSON.stringify((d=>d.ids.concat(d.retired||[]))(S.days.find(d=>d.date==="2026-12-11")))'), 'Dexter goes to Friday').toBe(JSON.stringify(D3));
  });

  test('a phone that first opens it on 12/10 does not keep Tim’s 12/9 beside Cody’s', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-10T15:00:00Z'));
    const p1 = [day({ id: 'dp1', date: '2026-12-09', ids: D1 }), day({ id: 'dp2', date: '2026-12-10', ids: D2 }), day({ id: 'dp3', date: '2026-12-11', ids: D3 })];
    await open(page, state({ days: p1, active: 1, activeDate: '2026-12-10', mig: migBut('cody1209run') }));
    expect(await ev(page, three)).toBe(WANT);
    expect(await ev(page, 'S.days.some(d=>["dp1","dp2","dp3"].includes(d.id))')).toBe(false);
  });

  test('a device that already applied it leaves the plan as it is', async ({ page }) => {
    await morning(page);
    await open(page, state({ days: [day({ id: 'dp1', date: '2026-12-09', ids: D1 })], active: 0, activeDate: '2026-12-09' }));
    expect(await ev(page, 'JSON.stringify(S.days.map(d=>[d.id,driverOf(d)]))')).toBe('[["dp1","tim"]]');
  });
});

test('west loop 12/9: Nevada, Butler, Clinton, Independence and Warrensburg are done — punch lists clear, off the 12/15 day, Resolved, still on their invoices', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-09T23:00:00Z'));
  const FIVE = ['2026-7142', '2026-8299', '2026-7761', '2026-6674', '2026-5436'];
  const wc = day({ id: 'dwc', date: '2026-12-15', ids: ['2026-8299', '2026-7142', '2026-7761', '2026-5436'] });
  const mix = day({ id: 'dmix', date: '2026-12-16', ids: ['2026-5264', '2026-6674'] });
  await open(page, state({ days: [wc, mix], active: 1, activeDate: '2026-12-16', mig: migBut('west1209') }));
  expect(await ev(page, 'JSON.stringify(' + JSON.stringify(FIVE) + '.map(i=>[GOBACK(i),BY[i].st,!!BY[i].inv]))')).toBe(JSON.stringify(FIVE.map(() => [false, 'Invoiced', true])));
  expect(await ev(page, 'S.days.some(d=>d.id==="dwc")'), 'the west-central day had only these four').toBe(false);
  expect(await ev(page, 'JSON.stringify(S.days.find(d=>d.id==="dmix").ids)')).toBe(JSON.stringify(['2026-5264']));
  expect(await ev(page, 'JSON.stringify(GOBACKS.rows.filter(r=>' + JSON.stringify(FIVE) + '.includes(r.id)).map(r=>r.status))')).toBe(JSON.stringify(Array(5).fill('Resolved')));
});
