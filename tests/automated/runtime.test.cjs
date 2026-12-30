const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../src/content-shared.js'), 'utf8');
const homeSource = fs.readFileSync(path.join(__dirname, '../../src/content-home.js'), 'utf8');
const day = 86400000;
const processed = 'data-youtube-skip-home-processed';

function card(id, age) {
  const attributes = new Map();
  return {
    id, age, dataset: {}, isConnected: true, hidden: false,
    offsetWidth: 100, offsetHeight: 100, parentElement: null,
    getClientRects: () => [{}],
    closest(selector) {
      return selector === 'ytd-browse[page-subtype="home"]' && !this.outsideHome ? {} : null;
    },
    getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    querySelectorAll(selector) {
      return selector.includes('.ytContentMetadataViewModelMetadataRow') ? this.rows || [] : [];
    },
    querySelector(selector) {
      if (selector === '#metadata-line') return this.metadata || null;
      if (selector === '.youtube-skip-home-exposure') {
        return (this.rows || [this.metadata]).flatMap(row => row?.children || [])
          .find(child => child.className === 'youtube-skip-home-exposure') || null;
      }
      if (this.href && selector.includes('/watch?v=')) return { href: this.href };
      if (selector.includes('/watch?v=') && this.id) {
        return { href: `https://www.youtube.com/watch?v=${this.id}` };
      }
      return null;
    }
  };
}

function metadataRow(textContent, hasViewIcon = false) {
  return {
    textContent, children: [], getAttribute: () => null,
    querySelector: selector => hasViewIcon && selector === '.ytContentMetadataViewModelLeadingIcon' ? {} : null,
    appendChild(child) {
      this.children.push(child);
      child.remove = () => this.children.splice(this.children.indexOf(child), 1);
    }
  };
}

function harness(cards, { repeat = false, counts = {}, page = 'home', lang = 'ko' } = {}) {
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
    documentElement: { lang },
    querySelectorAll: selector => selector === '.youtube-skip-home-exposure'
      ? cards.map(element => element.querySelector(selector)).filter(Boolean) : cards,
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
  vm.runInNewContext(homeSource, { window, document });
  const state = { threshold: '1week', enabled: true, homeEnabled: true, watchEnabled: true, loggingEnabled: false, repeatEnabled: repeat, repeatThreshold: 3 };
  const adapter = {
    ...(page === 'home' ? window.YouTubeSkipHome : {}),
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
  return { window, adapter, runtime, state, actions, cancellations, respond, flush, advance, createRuntime,
    visit, messages, respondMessage, expose: element => onExposure(element),
    stats: window.YouTubeSkipShared.getStats, scans: () => scans };
}

function mixCard(list = 'RDCLAK5uy_example', seed = 'seed') {
  return { ...card('Morning Mix', null), href: `/watch?v=${seed}&list=${list}&start_radio=1` };
}

test('home Mixes are opt-in and excluded from video age and appearance filtering', () => {
  const mix = mixCard();
  mix.age = 14;
  const h = harness([mix], { repeat: true });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(mix);
  assert.deepEqual(h.messages.map(entry => entry.message.action), ['beginHomeVisit']);
  assert.equal(h.actions.length, 0);
  assert.equal(h.stats().detected, 0);
});

test('Mixes are keyed by playlist independently of the seed video and hide without age or exposure data', async () => {
  const mix = mixCard();
  const duplicate = mixCard('RDCLAK5uy_example', 'other');
  const video = card('seed', 14);
  const h = harness([mix, duplicate, video, mixCard('RDMMseed')], { repeat: true });
  h.state.mixEnabled = true;
  const effects = [];
  h.adapter.prepareDismissal = element => () => effects.push(element);
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(mix);
  h.expose(video);
  assert.deepEqual(h.messages.slice(1).map(entry => entry.message.videoId), ['seed']);
  assert.equal(h.stats().detected, 3);
  assert.equal(h.actions[0].targetPlaylistId, 'RDCLAK5uy_example');
  assert.equal(h.actions[0].targetVideoId, 'seed');
  const hidden = h.respond(h.actions[0], { success: true, hidden: true });
  await h.flush();
  assert.equal(hidden['aria-label'], '[믹스 재생목록] Morning Mix');
  assert.deepEqual(effects, [mix]);
  assert.equal(h.actions[1].targetVideoId, 'seed');
  assert.equal(h.actions[1].targetPlaylistId, undefined);
  h.respond(h.actions[1], { success: true, hidden: true });
  await h.flush();
  assert.equal(h.actions[2].targetPlaylistId, 'RDMMseed');
  h.respond(h.actions[2], { method: 'missing_command' });
  await h.flush();
  h.runtime.apply();
  assert.equal(h.actions.length, 3);
  assert.equal(h.stats().skipped, 2);
});

test('a playlist-only Mix link replaces English and Korean hidden labels and leaves Undo alone', async () => {
  for (const message of ['Playlist removed', 'Mix hidden', '재생목록 숨김', '믹스 재생목록 숨김']) {
    const mix = mixCard();
    mix.href = '/playlist?list=RDmix';
    const h = harness([mix]);
    h.state.mixEnabled = true;
    h.runtime.apply();
    assert.equal(h.actions[0].targetVideoId, null);
    assert.equal(h.actions[0].targetPlaylistId, 'RDmix');
    const label = {
      textContent: message, closest: () => null,
      replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this[name] = value; }
    };
    const undo = { textContent: 'Undo', closest: () => ({}) };
    h.respond(h.actions[0], { success: true, hidden: true, hiddenNodes: [label, undo] });
    await h.flush();
    assert.equal(label['aria-label'], '[믹스 재생목록] Morning Mix');
    assert.equal(label.children[1].tagName, 'BR');
    assert.equal(undo.textContent, 'Undo');
  }
});

test('the Mix rule ignores titles, ordinary playlists, cards outside Home and watch recommendations', () => {
  const outside = mixCard();
  outside.outsideHome = true;
  for (const page of ['home', 'watch']) {
    const cards = [card('믹스 재생목록', 1), card('Mix', 1), mixCard('PLordinary'), outside];
    if (page === 'watch') cards.push(mixCard('RDother'));
    const h = harness(cards, { page });
    h.state.mixEnabled = true;
    h.runtime.apply();
    assert.equal(h.actions.length, 0);
  }
});

test('a queued Mix cannot hide a replacement with the same seed video or run after being switched off', async () => {
  for (const change of ['disable', 'replace']) {
    const mix = mixCard();
    const h = harness([card('first', 14), mix]);
    h.state.mixEnabled = true;
    h.runtime.apply();
    assert.equal(mix.getAttribute(processed), 'queued');
    if (change === 'disable') h.state.mixEnabled = false;
    else mix.href = '/watch?v=seed&list=RDother';
    h.respond(h.actions[0]);
    await h.flush();
    assert.equal(h.actions.length, 1);
  }
});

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

test('only a confirmed hide plays the prepared effect on its own result without holding up the queue', async () => {
  const h = harness([card('failed', 14), card('missing', 14), card('hidden', 14), card('next', 14)]);
  const effects = [];
  const prepared = [];
  h.adapter.prepareDismissal = element => {
    const id = element.id;
    prepared.push([id, h.actions.length]);
    return result => effects.push([id, result['aria-label']]);
  };
  h.runtime.apply();
  h.respond(h.actions[0], { method: 'command_failed' });
  await h.flush();
  h.respond(h.actions[1], { success: true });
  await h.flush();
  assert.deepEqual(effects, []);
  h.respond(h.actions[2], { success: true, hidden: true });
  await h.flush();
  assert.deepEqual(effects, [['hidden', '[14 days ago 업로드] hidden']]);
  assert.deepEqual(prepared, [['failed', 0], ['missing', 1], ['hidden', 2], ['next', 3]]);
  assert.equal(h.actions[3].targetVideoId, 'next');
  h.runtime.stop();
  h.respond(h.actions[3], { success: true, hidden: true });
  await h.flush();
  assert.equal(effects.length, 1);
  assert.equal(h.stats().skipped, 1);
});

test('a failed thumbnail capture does not block filtering or the hidden reason', async () => {
  const h = harness([card('old', 14)]);
  h.adapter.prepareDismissal = () => { throw new Error('Image unavailable'); };
  h.runtime.apply();
  assert.equal(h.actions.length, 1);
  const hidden = h.respond(h.actions[0], { success: true, hidden: true });
  await h.flush();
  assert.equal(hidden['aria-label'], '[14 days ago 업로드] old');
  assert.equal(h.stats().skipped, 1);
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

test('the saved home count appears once beside views, including below the repeat threshold', () => {
  const video = card('recent', 1);
  const channel = metadataRow('채널 이름');
  const stats = metadataRow('조회수 5만회 · 1일 전');
  const h = harness([video], { repeat: true, counts: { recent: 2 }, lang: 'ko-KR' });
  video.rows = [channel, stats, metadataRow('4K')];
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(video);
  assert.equal(stats.children.length, 0);
  h.respondMessage('recordHomeExposure');
  assert.equal(stats.children[0]?.textContent, '홈 노출 2회');
  h.runtime.apply();
  h.expose(video);
  assert.deepEqual(video.rows.map(row => row.children.length), [0, 1, 0]);
  assert.equal(h.stats().detected, 1);
  assert.equal(h.actions.length, 0);
  assert.equal(h.messages.length, 2);
  h.runtime.stop();
  assert.equal(stats.children.length, 0);
  h.createRuntime().apply();
  assert.equal(stats.children[0]?.textContent, '홈 노출 2회');
});

test('the first appearance survives late metadata and duplicate cards but clears on reuse and expiry', async () => {
  const video = card('recent', 1);
  const duplicate = card('recent', 1);
  const h = harness([video, duplicate], { repeat: true, lang: 'en-US' });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(video);
  h.respondMessage('recordHomeExposure', { expiresAt: 500 });
  video.metadata = metadataRow('500 views · 1 day ago');
  duplicate.metadata = metadataRow('500 views · 1 day ago');
  h.runtime.apply();
  assert.equal(video.metadata.children[0]?.textContent, 'Home ×1');
  assert.equal(duplicate.metadata.children[0]?.textContent, 'Home ×1');
  video.id = 'replacement';
  h.runtime.apply();
  assert.equal(video.metadata.children.length, 0);
  await h.advance(500);
  h.runtime.apply();
  assert.equal(duplicate.metadata.children.length, 0);
});

test('compact view counts without an age get a badge, but a delayed reply cannot label a recycled video', () => {
  const video = card('stream', null);
  const stats = metadataRow('채널 이름 3.7천', true);
  video.rows = [stats];
  const h = harness([video], { repeat: true });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(video);
  video.id = 'other';
  h.respondMessage('recordHomeExposure');
  assert.equal(stats.children.length, 0);
  video.id = 'stream';
  h.runtime.apply();
  assert.equal(stats.children[0]?.textContent, '홈 노출 1회');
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
  video.metadata = metadataRow('조회수 10회 · 1일 전');
  for (const close of [false, true]) {
    const h = harness([video], { repeat: true, counts: { recent: 3 } });
    h.runtime.apply();
    h.respondMessage('beginHomeVisit');
    h.expose(video);
    if (close) h.visit.closed = true;
    h.respondMessage('recordHomeExposure', { success: close });
    assert.equal(h.actions.length, 0);
    assert.equal(h.visit.counts.size, 0);
    assert.equal(video.metadata.children.length, 0);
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
  video.metadata = metadataRow('조회수 10회 · 1일 전');
  const h = harness([video], { repeat: true, counts: { recent: 3 } });
  h.runtime.apply();
  h.respondMessage('beginHomeVisit');
  h.expose(video);
  h.runtime.stop();
  h.runtime.reset();
  h.respondMessage('recordHomeExposure');
  assert.equal(h.visit.counts.get('recent').count, 3);
  assert.equal(video.metadata.children.length, 0);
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
