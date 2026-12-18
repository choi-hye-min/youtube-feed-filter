const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../src/content-shared.js'), 'utf8');
const day = 86400000;
const processed = 'data-youtube-skip-home-processed';

function card(id, age) {
  const attributes = new Map();
  return {
    id, age, dataset: {}, isConnected: true, hidden: false,
    offsetWidth: 100, offsetHeight: 100, parentElement: null,
    getClientRects: () => [{}], closest: () => null,
    getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    querySelector(selector) {
      if (selector.includes('/watch?v=') && this.id) {
        return { href: `https://www.youtube.com/watch?v=${this.id}` };
      }
      return null;
    }
  };
}

function harness(cards, { repeat = false, counts = {}, page = 'home' } = {}) {
  const listeners = new Map();
  const timers = new Map();
  const results = new Map();
  const actions = [];
  const cancellations = [];
  const messages = [];
  let scans = 0;
  let onExposure;
  const visit = { id: 'home-visit', counts: new Map(), pending: new Set(), processed: new Set(), ready: false, registering: false, closed: false };
  let timerId = 0;
  let now = 0;
  const window = {
    location: { pathname: '/', href: 'https://www.youtube.com/', origin: 'https://www.youtube.com' },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
    }
  };
  const document = {
    querySelectorAll: () => cards,
    querySelector: selector => results.get(selector.match(/"([^"]+)"/)?.[1]) || null,
    createElement: name => ({ tagName: name.toUpperCase(), textContent: '' }),
    createTextNode: textContent => ({ textContent })
  };
  vm.runInNewContext(source, {
    window, document, chrome: { runtime: { sendMessage(message, callback) {
      if (message.action !== 'updateBadge') messages.push({ message, callback });
    } } }, URL, console, Date: { now: () => now },
    CustomEvent: class {
      constructor(type, init) { this.type = type; this.detail = init.detail; }
    },
    setTimeout(fn, delay) {
      const id = ++timerId;
      timers.set(id, { fn, at: now + delay });
      return id;
    },
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id)
  });
  const state = { threshold: '1week', enabled: true, homeEnabled: true, watchEnabled: true, loggingEnabled: false, repeatEnabled: repeat, repeatThreshold: 3 };
  const adapter = {
    key: page, matchesPath: () => true,
    findCandidates() { scans++; return cards; },
    normalizeCandidate: element => element, isEligible: () => true,
    extractAge: element => element.age === null ? null : { ms: element.age * day, text: `${element.age} days ago` },
    extractTitle: element => element.id, getActionDelay: () => 0,
    createExposureObserver(callback) {
      onExposure = callback;
      return { observe() {}, refresh() {}, disconnect() {} };
    }
  };
  const createRuntime = () => window.YouTubeSkipShared.createRuntime(adapter, state, visit);
  const runtime = createRuntime();
  window.addEventListener('youtube-skip-action', event => actions.push(event.detail));
  window.addEventListener('youtube-skip-cancel', event => cancellations.push(event.detail));
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  async function advance(ms) {
    const until = now + ms;
    await flush();
    while (true) {
      const next = [...timers].filter(([, value]) => value.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].fn();
      await flush();
    }
    now = until;
  }
  function respond(action, { success = false, method = 'missing_command', hidden = false, hiddenNodes = [] } = {}) {
    let result;
    if (hidden) {
      result = { querySelectorAll: () => hiddenNodes, setAttribute(name, value) { this[name] = value; } };
      results.set(action.videoId, result);
    }
    window.dispatchEvent({ type: 'youtube-skip-response', detail: { videoId: action.videoId, success, method } });
    return result;
  }
  function respondMessage(action, values = {}) {
    const entry = messages.find(entry => entry.message.action === action && !entry.responded);
    assert.ok(entry, `Missing ${action} request`);
    entry.responded = true;
    entry.callback({
      success: true, visitId: visit.id, count: counts[entry.message.videoId] ?? 1,
      expiresAt: now + 90 * day, ...values
    });
  }
  return { window, runtime, state, actions, cancellations, respond, flush, advance, createRuntime,
    visit, messages, respondMessage, expose: element => onExposure(element),
    stats: window.YouTubeSkipShared.getStats, scans: () => scans };
}

test('lowering the threshold re-evaluates checked cards after runtime reset', () => {
  const h = harness([card('two-weeks', 14)]);
  h.state.threshold = '1month';
  h.runtime.apply();
  assert.equal(h.actions.length, 0);
  h.runtime.stop();
  h.runtime.reset();
  h.state.threshold = '1week';
  h.createRuntime().apply();
  assert.equal(h.actions[0].targetVideoId, 'two-weeks');
  assert.equal(h.stats().detected, 1);
});

test('queued cards are checked against the latest threshold before executing', async () => {
  const h = harness([card('first', 14), card('pending', 14)]);
  h.runtime.apply();
  h.state.threshold = '1month';
  h.respond(h.actions[0]);
  await h.flush();
  assert.equal(h.actions.length, 1);
});

for (const method of ['missing_command', 'missing_resolver', 'command_failed', 'result_timeout', 'error']) {
  test(`terminal ${method} failure advances the queue without retrying on later scans`, async () => {
    const first = card('first', 14);
    const h = harness([first, card('next', 14)]);
    h.runtime.apply();
    h.respond(h.actions[0], { method });
    await h.flush();
    assert.deepEqual(h.actions.map(action => action.targetVideoId), ['first', 'next']);
    assert.equal(first.getAttribute(processed), 'failed');
    assert.equal(h.stats().skipped, 0);
    h.respond(h.actions[1], { success: true, method: 'api', hidden: true });
    await h.flush();
    h.runtime.apply();
    await h.advance(10000);
    h.runtime.apply();
    assert.equal(h.actions.length, 2);
    assert.equal(h.stats().skipped, 1);
  });
}

test('a timed out request is cancelled once and advances the queue without retrying', async () => {
  const first = card('first', 14);
  const h = harness([first, card('next', 14)]);
  h.runtime.apply();
  await h.advance(7999);
  assert.equal(h.actions.length, 1);
  assert.equal(h.cancellations.length, 0);
  await h.advance(1);
  assert.deepEqual(h.actions.map(action => action.targetVideoId), ['first', 'next']);
  assert.equal(h.cancellations.length, 1);
  assert.equal(h.cancellations[0].videoId, h.actions[0].videoId);
  assert.equal(first.getAttribute(processed), 'failed');
  assert.equal(h.stats().skipped, 0);
  h.respond(h.actions[1], { success: true, method: 'api', hidden: true });
  await h.advance(10000);
  h.runtime.apply();
  assert.equal(h.actions.length, 2);
  assert.equal(h.cancellations.length, 1);
  assert.equal(h.stats().skipped, 1);
});

test('a busy action is retried after 500ms and counts only its confirmed result', async () => {
  const target = card('old', 14);
  const h = harness([target]);
  h.runtime.apply();
  h.respond(h.actions[0], { method: 'action_busy' });
  await h.advance(499);
  assert.equal(h.actions.length, 1);
  assert.equal(h.stats().skipped, 0);
  await h.advance(1);
  assert.equal(h.actions.length, 2);
  assert.equal(h.actions[1].targetVideoId, 'old');
  h.respond(h.actions[1], { success: true, method: 'api', hidden: true });
  await h.advance(10000);
  h.runtime.apply();
  assert.equal(h.actions.length, 2);
  assert.equal(target.getAttribute(processed), 'done');
  assert.equal(h.stats().skipped, 1);
});

test('an open user menu defers the card until a later scan without immediate retries', async () => {
  const target = card('old', 14);
  const h = harness([target]);
  h.runtime.apply();
  h.respond(h.actions[0], { method: 'menu_busy' });
  await h.advance(10000);
  assert.equal(h.actions.length, 1);
  assert.equal(target.getAttribute(processed), null);
  assert.equal(h.stats().skipped, 0);
  h.runtime.apply();
  assert.equal(h.actions.length, 2);
  h.respond(h.actions[1], { success: true, method: 'api', hidden: true });
  await h.flush();
  assert.equal(target.getAttribute(processed), 'done');
  assert.equal(h.stats().skipped, 1);
});

test('stop cancels the pending request and prevents retries and delayed applies', async () => {
  const h = harness([card('first', 14)]);
  h.runtime.apply();
  h.runtime.stop();
  h.respond(h.actions[0], { method: 'menu_busy' });
  await h.advance(10000);
  h.runtime.apply();
  assert.equal(h.actions.length, 1);
  assert.equal(h.cancellations[0].videoId, h.actions[0].videoId);
});

test('stopping releases queued cards so they can be processed after re-enabling', async () => {
  const first = card('first', 14);
  const pending = card('pending', 14);
  const h = harness([first, pending]);
  h.runtime.apply();
  h.runtime.stop();
  assert.equal(pending.getAttribute(processed), null);
  first.isConnected = false;
  h.createRuntime().apply();
  await h.flush();
  assert.equal(h.actions[1].targetVideoId, 'pending');
});

test('metadata retries do not inflate detected and late metadata can still trigger filtering', () => {
  const live = card('live', null);
  const h = harness([live]);
  h.runtime.apply();
  h.runtime.apply();
  h.runtime.apply();
  assert.equal(h.stats().detected, 1);
  assert.equal(h.actions.length, 0);
  live.age = 14;
  h.runtime.apply();
  assert.equal(h.actions.length, 1);
  assert.equal(h.stats().detected, 1);
});

test('a recycled queued DOM cannot cause a different video to be filtered', async () => {
  const reused = card('old', 14);
  const h = harness([card('first', 14), reused]);
  h.runtime.apply();
  reused.id = 'new';
  reused.age = 1;
  h.respond(h.actions[0]);
  await h.flush();
  assert.equal(h.actions.length, 1);
  h.runtime.apply();
  assert.equal(reused.getAttribute(processed), 'checked');
});

test('a replacement card with the same video ID is reacquired', async () => {
  const original = card('pending', 14);
  const cards = [card('first', 14), original];
  const h = harness(cards);
  h.runtime.apply();
  original.isConnected = false;
  const replacement = card('pending', 14);
  cards[1] = replacement;
  h.respond(h.actions[0]);
  await h.flush();
  assert.equal(h.actions[1].targetVideoId, 'pending');
  assert.equal(replacement.dataset.youtubeSkipId, h.actions[1].videoId);
});

test('nested candidates cannot resubmit failed feedback until the card is replaced', async () => {
  const cards = [card('same', 14), card('same', 14)];
  const h = harness(cards);
  h.runtime.apply();
  h.respond(h.actions[0], { method: 'result_timeout' });
  await h.flush();
  h.runtime.apply();
  assert.equal(h.actions.length, 1);
  assert.equal(cards[0].getAttribute(processed), 'failed');
  assert.notEqual(cards[1].getAttribute(processed), 'queued');

  cards[0].isConnected = false;
  cards[0] = card('same', 14);
  h.runtime.apply();
  assert.equal(h.actions.length, 2);
  assert.equal(cards[0].dataset.youtubeSkipId, h.actions[1].videoId);
});

test('only a tagged hidden result increments skipped and receives the reason', async () => {
  const h = harness([card('old', 14)]);
  h.runtime.apply();
  const result = h.respond(h.actions[0], { success: true, method: 'api', hidden: true });
  await h.flush();
  assert.equal(h.stats().skipped, 1);
  assert.equal(result['aria-label'], '[14 days ago 업로드] old');
  h.runtime.stop();
  h.runtime.reset();
  h.createRuntime().apply();
  assert.equal(h.actions.length, 1);
  h.runtime.reset(true);
  h.createRuntime().apply();
  assert.equal(h.actions.length, 2, 'A refreshed home feed can reuse a previously completed card');
});

test('English and Korean hidden messages show the reason and title while preserving Undo and feedback controls', async () => {
  for (const [message, undoLabel, feedbackLabel] of [
    ['Video removed', 'Undo', 'Tell us why'],
    ['Video hidden', 'Undo', 'Tell us why'],
    ['동영상 숨김', '실행취소', '이유를 알려주세요']
  ]) {
    for (const page of ['home', 'watch']) {
      let undone = false;
      const undo = { textContent: undoLabel, click() { undone = true; } };
      const feedback = { textContent: feedbackLabel };
      const label = {
        textContent: message,
        closest: () => null,
        replaceChildren(...children) {
          this.children = children;
          this.textContent = children.map(child => child.textContent).join('');
        },
        setAttribute(name, value) { this[name] = value; }
      };
      const undoText = { textContent: undoLabel, closest: () => undo };
      const feedbackText = { textContent: feedbackLabel, closest: () => feedback };
      const h = harness([card('target-video', 14)], { page });
      h.runtime.apply();
      h.respond(h.actions[0], {
        success: true, method: 'api', hidden: true,
        hiddenNodes: [label, undoText, feedbackText]
      });
      await h.flush();
      assert.equal(label.textContent, '[14 days ago 업로드]target-video', `${page}: ${message}`);
      assert.equal(label.children[1].tagName, 'BR');
      assert.equal(label['aria-label'], '[14 days ago 업로드] target-video');
      assert.equal(undoText.textContent, undoLabel);
      assert.equal(feedbackText.textContent, feedbackLabel);
      assert.equal(undoText.closest(), undo);
      undo.click();
      assert.equal(undone, true);
      assert.equal(h.stats().skipped, 1);
    }
  }
});

test('an unconfirmed success response is not retried or counted as skipped', async () => {
  const target = card('old', 14);
  const h = harness([target]);
  h.runtime.apply();
  h.respond(h.actions[0], { success: true, method: 'api' });
  await h.flush();
  assert.equal(h.stats().skipped, 0);
  assert.equal(target.getAttribute(processed), 'failed');
  await h.advance(10000);
  h.runtime.apply();
  assert.equal(h.actions.length, 1);
  assert.equal(h.stats().skipped, 0);
});

test('a stale target response releases the card for a later scan', async () => {
  const target = card('old', 14);
  const h = harness([target]);
  h.runtime.apply();
  h.respond(h.actions[0], { method: 'stale_target' });
  await h.flush();
  assert.equal(target.getAttribute(processed), null);
  h.runtime.apply();
  assert.equal(h.actions.length, 2);
});

test('same-path navigation stops old queued work', async () => {
  const h = harness([card('first', 14), card('pending', 14)]);
  h.runtime.apply();
  h.window.location.href = 'https://www.youtube.com/?refresh=1';
  h.respond(h.actions[0]);
  await h.advance(1000);
  h.runtime.apply();
  assert.equal(h.actions.length, 1);
});

test('cards are counted and processed only once a stable video ID appears', () => {
  const video = card(null, 1);
  const h = harness([video, card(null, 14)]);
  h.runtime.apply();
  assert.equal(h.actions.length, 0);
  assert.equal(h.stats().detected, 0);
  assert.equal(video.getAttribute(processed), null);
  video.id = 'late-id';
  video.age = 14;
  h.runtime.apply();
  h.runtime.apply();
  assert.equal(h.stats().detected, 1);
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].targetVideoId, 'late-id');
});

test('exposure replies only recheck the qualifying card without scanning the feed', () => {
  const recent = card('recent', 1);
  const repeated = card('repeated', 1);
  const h = harness([recent, repeated], { repeat: true, counts: { repeated: 3 } });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  const scans = h.scans();
  h.expose(recent);
  h.respondMessage('recordHomeExposure');
  assert.equal(h.scans(), scans);
  assert.equal(h.actions.length, 0);
  h.expose(repeated);
  h.respondMessage('recordHomeExposure');
  assert.equal(h.scans(), scans);
  assert.equal(h.actions[0].targetVideoId, 'repeated');
});

test('exposure replies reacquire a replacement without acting on a recycled card', () => {
  const original = card('repeated', 1);
  const cards = [original];
  const h = harness(cards, { repeat: true, counts: { repeated: 3 } });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(original);
  original.id = 'different';
  const replacement = card('repeated', 1);
  cards.push(replacement);
  h.respondMessage('recordHomeExposure');
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].targetVideoId, 'repeated');
  assert.equal(replacement.dataset.youtubeSkipId, h.actions[0].videoId);
});

test('repeat filtering waits for actual exposure and persisted count even for checked or ageless cards', () => {
  for (const age of [1, null]) {
    const video = card('recent', age);
    const h = harness([video], { repeat: true, counts: { recent: 3 } });
    h.runtime.apply();
    h.respondMessage('beginHomeVisit');
    assert.equal(h.actions.length, 0);
    h.expose(video);
    h.expose(video);
    assert.equal(h.messages.filter(entry => entry.message.action === 'recordHomeExposure').length, 1);
    assert.equal(h.actions.length, 0);
    h.respondMessage('recordHomeExposure');
    assert.equal(h.actions[0].targetVideoId, 'recent');
  }
});

test('repeat reason and skipped require the target hidden result', async () => {
  const video = card('recent', 1);
  const h = harness([video], { repeat: true, counts: { recent: 3 } });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(video);
  h.respondMessage('recordHomeExposure');
  const result = h.respond(h.actions[0], { success: true, hidden: true });
  await h.flush();
  assert.equal(result['aria-label'], '[홈에서 누적 3회 노출] recent');
  assert.equal(h.stats().skipped, 1);
  assert.equal(h.visit.counts.get('recent').count, 3);
  assert.equal(h.visit.counts.get('recent').expiresAt, 90 * day);
});

test('a lower repeat threshold uses a visit snapshot only before its 90-day expiry', async () => {
  for (const elapsed of [90 * day - 1, 90 * day]) {
    const video = card('recent', 1);
    const h = harness([video], { repeat: true, counts: { recent: 2 } });
    h.runtime.apply();
    h.respondMessage('beginHomeVisit');
    h.expose(video);
    h.respondMessage('recordHomeExposure');
    await h.advance(elapsed);
    h.runtime.stop();
    h.runtime.reset();
    h.state.repeatThreshold = 2;
    h.createRuntime().apply();
    h.expose(video);
    assert.equal(h.actions.length, elapsed < 90 * day ? 1 : 0);
    assert.equal(h.messages.filter(entry => entry.message.action === 'recordHomeExposure').length, 1);
  }
});

test('queued cards recheck expiry and retain the independent upload-age rule', async () => {
  for (const age of [1, 14]) {
    const pending = card('pending', age);
    const h = harness([card('first', 14), pending], { repeat: true, counts: { pending: 3 } });
    h.runtime.apply();
    h.respondMessage('beginHomeVisit');
    h.expose(pending);
    h.respondMessage('recordHomeExposure', { expiresAt: 500 });
    assert.equal(pending.getAttribute(processed), 'queued');
    await h.advance(500);
    h.respond(h.actions[0]);
    await h.flush();
    assert.equal(h.actions.length, age === 14 ? 2 : 1);
    if (age === 14) {
      const result = h.respond(h.actions[1], { success: true, hidden: true });
      await h.flush();
      assert.equal(result['aria-label'], '[14 days ago 업로드] pending');
    }
  }
});

test('an expired duplicate reply prevents recording the same video again this visit', () => {
  const video = card('recent', 1);
  const h = harness([video], { repeat: true });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(video);
  h.respondMessage('recordHomeExposure', { count: 0, expiresAt: 0 });
  h.expose(video);
  assert.equal(h.messages.filter(entry => entry.message.action === 'recordHomeExposure').length, 1);
  assert.equal(h.actions.length, 0);
});

test('N changes reuse visit counts and queued work checks the latest N', async () => {
  const first = card('first', 14);
  const pending = card('pending', 1);
  const h = harness([first, pending], { repeat: true, counts: { pending: 3 } });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(pending);
  h.respondMessage('recordHomeExposure');
  h.state.repeatThreshold = 4;
  h.respond(h.actions[0]);
  await h.flush();
  assert.equal(h.actions.length, 1);
  h.runtime.stop();
  h.runtime.reset();
  first.isConnected = false;
  h.state.repeatThreshold = 2;
  h.createRuntime().apply();
  assert.equal(h.actions[1].targetVideoId, 'pending');
  assert.equal(h.messages.filter(entry => entry.message.action === 'recordHomeExposure').length, 1);
});

test('failed persistence and closed visit replies cannot trigger repeat actions', () => {
  const video = card('recent', 1);
  for (const close of [false, true]) {
    const h = harness([video], { repeat: true, counts: { recent: 3 } });
    h.runtime.apply();
    h.respondMessage('beginHomeVisit');
    h.expose(video);
    if (close) h.visit.closed = true;
    h.respondMessage('recordHomeExposure', { success: close });
    assert.equal(h.actions.length, 0);
    assert.equal(h.visit.counts.size, 0);
  }
});

test('repeat is disabled by default and never observes watch recommendations', () => {
  for (const options of [{}, { repeat: true, page: 'watch' }]) {
    const h = harness([card('recent', 1)], options);
    h.runtime.apply();
    assert.equal(h.messages.length, 0);
    assert.equal(h.actions.length, 0);
  }
});

test('an exposure during visit registration is recorded even if the card disappears before the reply', () => {
  const video = card('briefly-visible', 1);
  const h = harness([video], { repeat: true });
  h.runtime.apply();
  h.expose(video);
  video.isConnected = false;
  assert.deepEqual(h.messages.map(entry => entry.message.action), ['beginHomeVisit', 'recordHomeExposure']);
  h.respondMessage('beginHomeVisit');
  h.respondMessage('recordHomeExposure');
  assert.equal(h.visit.counts.get('briefly-visible').count, 1);
  assert.equal(h.actions.length, 0);
});

test('an old runtime may retain a committed count for the same visit but cannot act after stopping', () => {
  const video = card('recent', 1);
  const h = harness([video], { repeat: true, counts: { recent: 3 } });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(video);
  h.runtime.stop();
  h.runtime.reset();
  h.respondMessage('recordHomeExposure');
  assert.equal(h.visit.counts.get('recent').count, 3);
  assert.equal(h.actions.length, 0);
  h.createRuntime().apply();
  assert.equal(h.actions.length, 1);
});

test('both rules share one action and a successful visit is not repeated after runtime recreation', async () => {
  const video = card('both', 14);
  const h = harness([video], { repeat: true });
  h.visit.counts.set('both', { count: 3, expiresAt: 90 * day });
  h.visit.ready = true;
  h.runtime.apply();
  const result = h.respond(h.actions[0], { success: true, hidden: true });
  await h.flush();
  assert.equal(result['aria-label'], '[홈에서 누적 3회 노출] both');
  assert.equal(h.stats().skipped, 1);
  h.runtime.stop();
  h.runtime.reset();
  video.removeAttribute(processed);
  h.createRuntime().apply();
  assert.equal(h.actions.length, 1);
  assert.equal(h.visit.counts.get('both').count, 3);
});
