const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../src/background.js'), 'utf8');
const historyKey = 'home_exposure_history';
const countsKey = 'home_exposure_counts_vi';
const retention = 90 * 86400000;
const start = Date.UTC(2026, 0, 1);

function harness(storage = { repeat_filter_enabled: true }, now = start) {
  const listeners = {};
  const alarms = new Map();
  const broadcasts = [];
  const reads = [];
  const writeKeys = [];
  let readFailure = false;
  let writeFailure = false;
  const runtime = {
    onInstalled: { addListener: callback => { listeners.installed = callback; } },
    onStartup: { addListener: callback => { listeners.startup = callback; } },
    onMessage: { addListener: callback => { listeners.message = callback; } }
  };
  function complete(callback, value, failure) {
    queueMicrotask(() => {
      if (failure) runtime.lastError = { message: 'Storage unavailable' };
      callback?.(value);
      delete runtime.lastError;
    });
  }
  vm.runInNewContext(source, {
    console: { log() {} },
    Date: { now: () => now },
    chrome: {
      runtime,
      alarms: {
        create: (name, options) => alarms.set(name, options.periodInMinutes),
        onAlarm: { addListener: callback => { listeners.alarm = callback; } }
      },
      storage: { local: {
        get(keys, callback) {
          if (keys === null) keys = Object.keys(storage);
          reads.push([...keys]);
          const value = Object.fromEntries(keys.filter(key => Object.hasOwn(storage, key))
            .map(key => [key, structuredClone(storage[key])]));
          complete(callback, value, readFailure);
          readFailure = false;
        },
        async remove(keys) {
          for (const key of keys) delete storage[key];
        },
        set(values, callback) {
          writeKeys.push(Object.keys(values));
          const failure = writeFailure;
          writeFailure = false;
          if (!failure) Object.assign(storage, structuredClone(values));
          complete(callback, undefined, failure);
        }
      } },
      tabs: {
        query: (query, callback) => callback([{ id: 1 }, { id: 2 }]),
        sendMessage: (tabId, message) => {
          broadcasts.push({ tabId, action: message.action });
          return Promise.resolve();
        },
        onRemoved: { addListener: callback => { listeners.removed = callback; } }
      }
    }
  });
  function send(request, tabId = 1, documentId = 'document-1') {
    return new Promise(resolve => {
      const retained = listeners.message(request, { tab: { id: tabId }, documentId }, response => resolve(structuredClone(response)));
      if (retained !== true) resolve(undefined);
    });
  }
  return {
    storage, broadcasts, reads, listeners, send, alarms,
    advance: ms => { now += ms; },
    async sweep() {
      listeners.alarm({ name: [...alarms.keys()][0] });
      await new Promise(setImmediate);
    },
    begin: (visitId, tabId, documentId) => send({ action: 'beginHomeVisit', visitId }, tabId, documentId),
    end: (visitId, tabId, documentId) => send({ action: 'endHomeVisit', visitId }, tabId, documentId),
    record: (visitId, videoId = 'video-a', tabId, documentId) => send({ action: 'recordHomeExposure', visitId, videoId }, tabId, documentId),
    failRead: () => { readFailure = true; },
    failWrite: () => { writeFailure = true; },
    writeKeys, writes: () => writeKeys.length
  };
}

test('repeat settings default to OFF and three without returning exposure history', async () => {
  const h = harness({ [historyKey]: { counts: { 'video-a': 9 }, visits: {} } });
  const state = await h.send({ action: 'getState' });
  assert.equal(state.repeatEnabled, false);
  assert.equal(state.repeatThreshold, 3);
  assert.equal(Object.hasOwn(state, historyKey), false);
  assert.ok(h.reads.every(keys => !keys.includes(historyKey)));
});

test('installation initializes new settings without overwriting settings or cumulative history', async () => {
  const storage = { [historyKey]: { counts: { 'video-a': 9 }, visits: {} } };
  const h = harness(storage);
  h.listeners.installed();
  await new Promise(setImmediate);
  assert.equal(storage.repeat_filter_enabled, false);
  assert.equal(storage.repeat_exposure_threshold, 3);
  assert.equal(storage.mix_filter_enabled, false);
  storage.repeat_filter_enabled = true;
  storage.repeat_exposure_threshold = 7;
  storage.mix_filter_enabled = true;
  h.listeners.installed();
  await new Promise(setImmediate);
  assert.equal(storage.repeat_filter_enabled, true);
  assert.equal(storage.repeat_exposure_threshold, 7);
  assert.equal(storage.mix_filter_enabled, true);
  assert.equal(storage[countsKey]['video-a'], 9);
  assert.equal(storage[historyKey].legacyExpiresAt, start + retention);
  assert.deepEqual([...h.alarms.values()], [1440]);
});

test('repeat settings validate both fields and broadcast only after a successful save', async () => {
  const h = harness();
  for (const threshold of [undefined, '', '3', 1, 0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await h.send({ action: 'setRepeatFilter', enabled: true, threshold })).success, false);
  }
  assert.equal((await h.send({ action: 'setRepeatFilter', enabled: 'true', threshold: 3 })).success, false);
  assert.equal(h.writes(), 0);
  assert.equal(h.broadcasts.length, 0);
  assert.equal((await h.send({ action: 'setRepeatFilter', enabled: false, threshold: 5 })).success, true);
  const state = await h.send({ action: 'getState' });
  assert.equal(state.repeatEnabled, false);
  assert.equal(state.repeatThreshold, 5);
  assert.deepEqual(h.broadcasts, [{ tabId: 1, action: 'applyFilter' }, { tabId: 2, action: 'applyFilter' }]);
  h.failWrite();
  assert.equal((await h.send({ action: 'setRepeatFilter', enabled: true, threshold: 2 })).success, false);
  assert.equal(h.storage.repeat_exposure_threshold, 5);
  assert.equal(h.broadcasts.length, 2);
});

test('Mix filtering defaults to OFF and accepts only boolean settings', async () => {
  const h = harness();
  assert.equal((await h.send({ action: 'getState' })).mixEnabled, false);
  h.storage.mix_filter_enabled = 'true';
  assert.equal((await h.send({ action: 'getState' })).mixEnabled, false);
  for (const enabled of [undefined, 'true', 1, null]) {
    assert.deepEqual(await h.send({ action: 'setMixFilter', enabled }), { success: false, error: 'invalid_settings' });
  }
  assert.equal(h.writes(), 0);
  assert.equal(h.broadcasts.length, 0);
  assert.deepEqual(await h.send({ action: 'setMixFilter', enabled: false }), { success: true });
  assert.equal(h.storage.mix_filter_enabled, false);
  assert.equal(h.storage.repeat_filter_enabled, true);
});

test('other settings acknowledge and broadcast only committed changes', async () => {
  for (const [request, key, value] of [
    [{ action: 'setThreshold', threshold: '1week' }, 'threshold', '1week'],
    [{ action: 'setFilterEnabled', enabled: false }, 'enabled', false],
    [{ action: 'setPageFilterEnabled', page: 'home', enabled: false }, 'homeEnabled', false],
    [{ action: 'setPageFilterEnabled', page: 'watch', enabled: false }, 'watchEnabled', false],
    [{ action: 'setMixFilter', enabled: true }, 'mixEnabled', true],
    [{ action: 'setLoggingEnabled', enabled: true }, 'loggingEnabled', true]
  ]) {
    const h = harness();
    const before = await h.send({ action: 'getState' });
    h.failWrite();
    assert.deepEqual(await h.send(request), { success: false, error: 'storage_error' });
    assert.deepEqual(await h.send({ action: 'getState' }), before);
    assert.deepEqual(h.broadcasts, []);
    assert.deepEqual(await h.send(request), { success: true });
    assert.equal((await h.send({ action: 'getState' }))[key], value);
    assert.deepEqual(h.broadcasts, [{ tabId: 1, action: 'applyFilter' }, { tabId: 2, action: 'applyFilter' }]);
  }
});

test('legacy counts and active visits migrate together and remain deduplicated across restarts', async () => {
  const visits = { '1': { id: 'old', documentId: 'document-1', seen: ['video-a'] } };
  const counts = { 'video-a': 9, 'video-b': 6, 'other-video': 5 };
  const h = harness({ repeat_filter_enabled: true, [historyKey]: { counts, visits } });
  h.failWrite();
  assert.deepEqual(await h.record('old'), { success: false, error: 'storage_error' });
  assert.deepEqual(h.storage[historyKey], { counts, visits });
  assert.equal(h.storage[countsKey], undefined);
  assert.equal((await h.record('old')).count, 9);
  assert.deepEqual(h.writeKeys.at(-1).sort(), [historyKey, countsKey, 'home_exposure_counts_ot'].sort());
  assert.deepEqual(h.storage[historyKey], { visits });
  assert.deepEqual(h.storage[countsKey], { 'video-a': 9, 'video-b': 6 });
  assert.deepEqual(h.storage.home_exposure_counts_ot, { 'other-video': 5 });

  const restarted = harness(h.storage);
  assert.equal((await restarted.record('old')).count, 9);
  assert.equal(restarted.writes(), 0);
  assert.equal((await restarted.record('old', 'video-b')).count, 7);
  assert.equal((await restarted.record('old', 'other-video')).count, 6);
});

test('recording reads only the relevant counts and visits, and tab close touches only visits', async () => {
  const h = harness();
  await h.begin('visit-1');
  await h.record('visit-1', 'other-video');
  await h.record('visit-1');
  assert.ok(h.reads.at(-1).includes(countsKey));
  assert.ok(!h.reads.at(-1).includes('home_exposure_counts_ot'));
  assert.deepEqual(h.writeKeys.at(-1).sort(), [historyKey, countsKey].sort());
  assert.equal(h.storage[historyKey].counts, undefined);
  const index = h.reads.length;
  h.listeners.removed(1);
  await new Promise(setImmediate);
  assert.deepEqual(h.reads.slice(index), [[historyKey]]);
  assert.deepEqual(h.storage[historyKey], { visits: {} });
  assert.deepEqual(h.storage[countsKey]['video-a'], { count: 1, expiresAt: start + retention });
  assert.deepEqual(h.storage.home_exposure_counts_ot['other-video'], { count: 1, expiresAt: start + retention });
});

test('missing visits do not reset the cumulative count and a visit records a video once', async () => {
  const h = harness();
  await h.begin('visit-1');
  assert.equal((await h.record('visit-1')).count, 1);
  const writes = h.writes();
  assert.equal((await h.record('visit-1')).count, 1);
  await h.begin('visit-1');
  assert.equal((await h.record('visit-1')).count, 1);
  assert.equal(h.writes(), writes, 'Duplicate registration and exposure should not write again');
  await h.begin('visit-2');
  assert.equal((await h.record('visit-2')).count, 2);
  await h.begin('visit-3');
  await h.record('visit-3', 'another-video');
  await h.begin('visit-4');
  assert.equal((await h.record('visit-4')).count, 3);
  assert.equal(h.storage[countsKey]['video-a'].count, 3);
});

test('worker restart and a lost response cannot count a retried exposure twice', async () => {
  const first = harness();
  await first.begin('visit-1');
  await first.record('visit-1');
  const restarted = harness(first.storage);
  await restarted.begin('visit-1');
  assert.equal((await restarted.record('visit-1')).count, 1);
  assert.equal(restarted.writes(), 0);
  await restarted.begin('visit-2');
  assert.equal((await restarted.record('visit-2')).count, 2);
});

test('tabs share cumulative counts without lost updates or A-B-A duplicate increments', async () => {
  const h = harness();
  await Promise.all([h.begin('visit-a', 1), h.begin('visit-b', 2)]);
  const results = await Promise.all([h.record('visit-a', 'video-a', 1), h.record('visit-b', 'video-a', 2)]);
  assert.deepEqual(results.map(result => result.count), [1, 2]);
  assert.equal((await h.record('visit-a', 'video-a', 1)).count, 2);
  assert.equal(h.storage[countsKey]['video-a'].count, 2);
});

test('ending or replacing a visit rejects old requests without affecting the new visit', async () => {
  const h = harness();
  await h.begin('old');
  await h.record('old');
  await h.begin('new');
  await h.end('old');
  assert.equal((await h.record('old')).success, false);
  assert.equal((await h.record('new')).count, 2);
  assert.equal((await h.record('new', 'video-a', 1, 'other-document')).success, false);
  await h.end('new');
  assert.equal((await h.record('new')).success, false);
  assert.equal(h.storage[countsKey]['video-a'].count, 2);
});

test('invalid visit and video IDs cannot create exposure history', async () => {
  const h = harness();
  assert.equal((await h.begin('')).success, false);
  assert.equal((await h.begin(12)).success, false);
  assert.equal(h.writes(), 0);
  await h.begin('visit-1');
  for (const videoId of ['', null, 'watch?v=a']) {
    assert.equal((await h.record('visit-1', videoId)).success, false);
  }
  assert.equal(h.writes(), 1);
  assert.deepEqual(Object.keys(h.storage), ['repeat_filter_enabled', historyKey]);
});

test('OFF settings stop recording and re-enabling preserves the same visit deduplication', async () => {
  const h = harness();
  await h.begin('visit-1');
  await h.record('visit-1');
  for (const key of ['filter_enabled', 'home_filter_enabled', 'repeat_filter_enabled']) {
    h.storage[key] = false;
    assert.equal((await h.record('visit-1', 'video-b')).success, false);
    h.storage[key] = true;
  }
  assert.equal((await h.record('visit-1')).count, 1);
  assert.equal((await h.record('visit-1', 'video-b')).count, 1);
});

test('failed storage operations do not acknowledge or deduplicate an uncommitted count', async () => {
  const h = harness();
  await h.begin('visit-1');
  h.failRead();
  assert.equal((await h.record('visit-1')).success, false);
  h.failWrite();
  assert.equal((await h.record('visit-1')).success, false);
  assert.equal(h.storage[countsKey], undefined);
  assert.deepEqual(h.storage[historyKey].visits['1'].seen, []);
  assert.equal((await h.record('visit-1')).count, 1);
  assert.equal((await h.record('visit-1')).count, 1);
});

test('tab close and browser startup discard visits while preserving cumulative history', async () => {
  const h = harness();
  await h.begin('visit-a', 1);
  await h.begin('visit-b', 2);
  await h.record('visit-a', 'video-a', 1);
  h.listeners.removed(1);
  assert.equal((await h.record('visit-a', 'video-a', 1)).success, false);
  assert.equal((await h.record('visit-b', 'video-a', 2)).count, 2);
  h.listeners.startup();
  assert.equal((await h.record('visit-b', 'video-a', 2)).success, false);
  await h.begin('visit-c', 1);
  assert.equal((await h.record('visit-c', 'video-a', 1)).count, 3);
});

test('only a newly counted visit renews the 90-day deadline, even before a sweep', async () => {
  const h = harness();
  await h.begin('first');
  const first = await h.record('first');
  assert.equal(first.expiresAt, start + retention);
  h.advance(retention - 1);
  assert.deepEqual(await h.record('first'), first);
  await h.begin('second');
  const second = await h.record('second');
  assert.equal(second.count, 2);
  assert.equal(second.expiresAt, start + 2 * retention - 1);
  h.advance(retention);
  assert.deepEqual(await h.record('second'), { success: true, visitId: 'second', count: 0, expiresAt: 0 });
  await h.begin('third');
  await h.begin('fourth', 2);
  const replies = await Promise.all([h.record('third'), h.record('fourth', 'video-a', 2)]);
  assert.deepEqual(replies.map(reply => reply.count), [1, 2]);
});

test('daily cleanup deletes only expired videos while disabled and preserves active visit deduplication', async () => {
  const h = harness();
  h.listeners.installed();
  await h.begin('first');
  await h.record('first');
  await h.record('first', 'other-video');
  h.advance(retention - 1);
  await h.record('first', 'video-b');
  await h.sweep();
  assert.ok(h.storage[countsKey]['video-a']);
  h.storage.repeat_filter_enabled = false;
  h.advance(1);
  await h.sweep();
  assert.deepEqual(Object.keys(h.storage[countsKey]), ['video-b']);
  assert.equal(h.storage.home_exposure_counts_ot, undefined);
  assert.equal(h.storage.repeat_filter_enabled, false);
  assert.equal(h.storage.filter_threshold, '1month');
  h.storage.repeat_filter_enabled = true;
  assert.equal((await h.record('first')).count, 0);
  assert.equal(h.storage[countsKey]['video-a'], undefined);
  await h.begin('second');
  assert.equal((await h.record('second')).count, 1);
});

test('both undated formats receive one grace period, and startup catches up after Chrome was closed', async () => {
  const counts = { 'video-a': 7, 'video-b': 8 };
  for (const data of [{ [historyKey]: { counts, visits: {} } }, { [countsKey]: counts }]) {
    const h = harness({ ...data, repeat_filter_enabled: true });
    h.listeners.installed();
    await h.begin('first');
    h.advance(retention - 1);
    h.listeners.installed();
    assert.equal((await h.record('first', 'video-b')).count, 9);
    assert.equal(h.storage[countsKey]['video-a'], 7);
    const next = harness(h.storage, start + retention);
    next.listeners.startup();
    await new Promise(setImmediate);
    assert.deepEqual([...next.alarms.values()], [1440]);
    assert.equal(next.storage[countsKey]['video-a'], undefined);
    assert.equal(next.storage[countsKey]['video-b'].count, 9);
    assert.deepEqual(next.storage[historyKey].visits, {});
  }
});

test('a failed cleanup retries without losing fresh counts or overwriting queued recordings', async () => {
  const h = harness();
  h.listeners.installed();
  await h.begin('first');
  await h.record('first');
  h.advance(1);
  await h.record('first', 'video-b');
  h.advance(retention - 1);
  h.failWrite();
  await h.sweep();
  assert.equal(h.storage[countsKey]['video-a'].count, 1);
  await h.begin('second');
  const cleaning = h.sweep();
  assert.equal((await h.record('second', 'video-b')).count, 2);
  await cleaning;
  assert.deepEqual(Object.keys(h.storage[countsKey]), ['video-b']);
  assert.equal(h.storage[countsKey]['video-b'].count, 2);
});
