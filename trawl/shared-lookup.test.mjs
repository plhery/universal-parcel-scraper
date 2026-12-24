import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sharedLookup } from './shared-lookup.mjs';

const answer = (reason, extra = {}) => ({ tier: 2, status: 'success', durationMs: 20_000, capturedResponses: [{ body: 'found' }], ...(reason ? { reason } : {}), ...extra });
function asks({ settles = result => !result.reason } = {}) {
  const running = new Map(), reports = [], runs = [];
  const ask = (key, options = {}) => sharedLookup(key, { host: 'example.test', tier: 3, maxTimeout: 45_000, settles, running,
    report: fields => reports.push(fields), ...options }, () => new Promise((resolve, reject) => { runs.push({ key, resolve, reject }); }));
  return { running, reports, runs, ask };
}
const turn = () => new Promise(resolve => setImmediate(resolve));

test('a second ask for a number gets a copy of the running one\'s answer', async () => {
  const { running, reports, runs, ask } = asks();
  const first = ask('zto:1'), second = ask('zto:1');
  await turn();
  assert.equal(runs.length, 1);
  runs[0].resolve(answer());
  const [one, two] = await Promise.all([first, second]);
  assert.deepEqual(two.capturedResponses, one.capturedResponses);
  assert.notEqual(two.capturedResponses, one.capturedResponses);
  assert.equal(one.tier, 2); assert.equal(two.tier, 3);
  assert.ok(two.durationMs < 20_000);
  assert.deepEqual(reports.map(row => row.outcome), ['reused']);
  assert.equal(JSON.stringify(reports).includes('zto:1'), false);
  assert.equal(running.size, 0);
});

test('another number and a later ask run on their own', async () => {
  const { runs, ask } = asks();
  const first = ask('zto:1'), other = ask('zto:2');
  await turn();
  assert.deepEqual(runs.map(run => run.key), ['zto:1', 'zto:2']);
  runs.forEach(run => run.resolve(answer()));
  await Promise.all([first, other]);
  const later = ask('zto:1');
  await turn();
  assert.equal(runs.length, 3);
  runs[2].resolve(answer());
  assert.equal((await later).tier, 2);
});

test('after an answer that settles nothing, or a failure, one of the waiting asks runs and the rest wait for it', async () => {
  for (const end of [run => run.resolve(answer('deadline')), run => run.reject(new Error('closed'))]) {
    const { runs, ask } = asks();
    const first = ask('zto:1').catch(error => error.message), second = ask('zto:1'), third = ask('zto:1');
    await turn();
    end(runs[0]);
    await turn();
    assert.equal(runs.length, 2);
    runs[1].resolve(answer());
    await first;
    assert.deepEqual((await Promise.all([second, third])).map(result => result.status), ['success', 'success']);
    assert.equal(runs.length, 2);
  }
});

test('a waiting ask keeps to its own time and signal, and starts nothing it cannot finish', async () => {
  const { runs, reports, ask } = asks();
  const first = ask('zto:1'), stop = new AbortController();
  const short = ask('zto:1', { maxTimeout: 5 }), cancelled = ask('zto:1', { signal: stop.signal });
  assert.equal((await short).status, 'error');
  stop.abort();
  assert.equal((await cancelled).status, 'error');
  assert.equal(runs.length, 1);
  assert.deepEqual(reports.map(row => row.outcome), ['unfinished', 'unfinished']);
  const late = ask('zto:1', { maxTimeout: 20_000 });
  runs[0].resolve(answer('deadline'));
  assert.equal((await first).reason, 'deadline');
  assert.equal((await late).status, 'error');
  assert.equal(runs.length, 1);
});

test('the installer shares ZTO\'s lookups, and Docker ships the module', () => {
  assert.match(readFileSync(new URL('./install.mjs', import.meta.url), 'utf8'),
    /sharedLookup\('zto:' \+ ztoBrowserNumber\(url, capture\), .{0,200}settles: ztoSettled/s);
  assert.match(readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8'),
    /COPY shared-lookup\.mjs \/app\/packages\/tiers\/src\/utils\/shared-lookup\.mjs/);
});
