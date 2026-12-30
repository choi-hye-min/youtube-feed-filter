(function() {
  const THRESHOLD_PRESETS = {
    '1day': 1 * 24 * 60 * 60 * 1000,
    '2days': 2 * 24 * 60 * 60 * 1000,
    '3days': 3 * 24 * 60 * 60 * 1000,
    '4days': 4 * 24 * 60 * 60 * 1000,
    '5days': 5 * 24 * 60 * 60 * 1000,
    '1week': 7 * 24 * 60 * 60 * 1000,
    '2weeks': 14 * 24 * 60 * 60 * 1000,
    '1month': 30 * 24 * 60 * 60 * 1000,
    '3months': 90 * 24 * 60 * 60 * 1000,
    '6months': 180 * 24 * 60 * 60 * 1000
  };

  const stats = { detected: 0, skipped: 0 };
  const detectedCards = new WeakMap();

  function updateBadge() {
    chrome.runtime.sendMessage({
      action: 'updateBadge',
      detected: stats.detected,
      skipped: stats.skipped
    });
  }

  function findAgeInText(text) {
    if (!text) return null;
    const match = text.match(/(\d+)\s*(minute|hour|day|week|month|year|시간|분|일|주|달|월|년|개월)s?\s*(ago|전)/i);
    if (!match) return null;

    const unitMap = {
      '분': 'minute', '시간': 'hour', '일': 'day', '주': 'week',
      '달': 'month', '월': 'month', '개월': 'month', '년': 'year'
    };
    const unitLabelMap = {
      minute: '분',
      hour: '시간',
      day: '일',
      week: '주',
      month: '개월',
      year: '년'
    };
    const unitToMs = {
      minute: 60 * 1000,
      hour: 60 * 60 * 1000,
      day: 24 * 60 * 60 * 1000,
      week: 7 * 24 * 60 * 60 * 1000,
      month: 30 * 24 * 60 * 60 * 1000,
      year: 365 * 24 * 60 * 60 * 1000
    };
    const value = Number.parseInt(match[1], 10);
    const unit = unitMap[match[2].toLowerCase()] || match[2].toLowerCase();
    return {
      ms: value * unitToMs[unit],
      text: match[0],
      displayText: `${value}${unitLabelMap[unit] || match[2]}전`
    };
  }

  function findAgeInElement(element, selectors = [], extractTitle) {
    for (const selector of selectors) {
      for (const node of element.querySelectorAll(selector)) {
        const age = findAgeInText(node.getAttribute('aria-label')) || findAgeInText(node.textContent);
        if (age) return age;
      }
    }

    // A card's title can itself contain a date. Only accept a standalone age
    // in the metadata portion of a composite accessibility label.
    const label = element.getAttribute('aria-label');
    if (!label) return selectors.length ? null : findAgeInText(element.textContent);
    const title = extractTitle?.(element);
    const parts = (title && label.startsWith(title) ? label.slice(title.length) : label).split(/[,•·]/);
    if (parts.length > 1) parts.shift();
    for (const part of parts) {
      const age = findAgeInText(part);
      if (age && age.text === part.trim()) return age;
    }
    return null;
  }

  function firstText(element, selectors) {
    for (const selector of selectors) {
      const node = element.querySelector(selector);
      const text = node?.getAttribute('title') || node?.getAttribute('aria-label') || node?.textContent;
      if (text?.trim()) return text.trim();
    }
    return '알 수 없는 제목';
  }

  function installStyles() {
    if (document.getElementById('youtube-skip-styles')) return;
    const style = document.createElement('style');
    style.id = 'youtube-skip-styles';
    style.textContent = `
      :where(.ytDismissibleItemReplacedContent:has(> .youtube-skip-home-crt)) { position:relative; }
      .ytDismissibleItemReplacedContent:focus-within > .youtube-skip-home-crt { display:none; }
      .youtube-skip-home-exposure { display:inline-block; flex:none; margin-inline-start:8px; padding:0 6px; border-radius:5px; background:#eaf4ff; color:#155da0; font:600 12px/20px Roboto,Arial,sans-serif; white-space:nowrap; pointer-events:none; }
      [dark] .youtube-skip-home-exposure { background:#18334d; color:#92c7ff; }
      #metadata-line:has(> .youtube-skip-home-exposure) { white-space:normal; word-break:keep-all; text-wrap:balance; -webkit-line-clamp:unset; }
      .youtube-skip-signin-notice { position:fixed; left:16px; bottom:16px; z-index:2147483647; max-width:min(360px, calc(100vw - 32px)); padding:12px 14px; border-radius:8px; background:var(--yt-spec-raised-background,#fff); border:1px solid rgba(0,0,0,.14); box-shadow:0 6px 18px rgba(0,0,0,.18); color:var(--yt-spec-text-primary,#0f0f0f); font:500 13px/1.4 Roboto,Arial,sans-serif; }
      .youtube-skip-signin-notice-title { margin-bottom:3px; font-size:14px; font-weight:700; }
      .youtube-skip-signin-notice-body { color:var(--yt-spec-text-secondary,#606060); font-weight:400; }
      html[dark] .youtube-skip-signin-notice, [dark] .youtube-skip-signin-notice { background:var(--yt-spec-raised-background,#212121); border-color:rgba(255,255,255,.18); color:var(--yt-spec-text-primary,#f1f1f1); }
      html[dark] .youtube-skip-signin-notice-body, [dark] .youtube-skip-signin-notice-body { color:var(--yt-spec-text-secondary,#aaa); }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function showSignInNotice() {
    installStyles();
    if (document.getElementById('youtube-skip-signin-notice')) return;

    const notice = document.createElement('div');
    notice.id = 'youtube-skip-signin-notice';
    notice.className = 'youtube-skip-signin-notice';
    notice.setAttribute('role', 'status');
    notice.innerHTML = [
      '<div class="youtube-skip-signin-notice-title">YouTube 로그인이 필요합니다</div>',
      '<div class="youtube-skip-signin-notice-body">로그인한 사용자에게만 자동 관심없음 필터링이 작동합니다.</div>'
    ].join('');
    document.body?.appendChild(notice);
  }

  function hideSignInNotice() {
    document.getElementById('youtube-skip-signin-notice')?.remove();
  }

  function createRuntime(adapter, filterState, homeVisit = null) {
    const processedVideos = homeVisit?.processed || new Set();
    const cardsById = new Map();
    const queuedVideos = new Set();
    const queue = [];
    const pageUrl = window.location.href;
    let processing = false;
    let currentItem = null;
    let activeRequest = null;
    let observer = null;
    let exposureObserver = null;
    let intervalId = null;
    let scrollTimer = null;
    let stopped = false;

    const attribute = (name) => `data-youtube-skip-${adapter.key}-${name}`;
    const debugLog = (...args) => {
      if (filterState.loggingEnabled) console.log(`[youtube_skip:${adapter.key}]`, ...args);
    };

    function isActive() {
      return !stopped && filterState.enabled &&
        filterState[`${adapter.key}Enabled`] !== false &&
        adapter.matchesPath(window.location.pathname) && window.location.href === pageUrl;
    }

    function canRecordExposure() {
      return isActive() && adapter.key === 'home' && filterState.repeatEnabled && homeVisit && !homeVisit.closed;
    }

    function exposureCount(videoId) {
      const snapshot = homeVisit?.counts.get(videoId);
      return snapshot && snapshot.expiresAt > Date.now() ? snapshot.count : 0;
    }

    function repeatCount(videoId) {
      const count = exposureCount(videoId);
      return count && canRecordExposure() && Number.isSafeInteger(filterState.repeatThreshold) &&
        filterState.repeatThreshold >= 2 && count >= filterState.repeatThreshold ? count : 0;
    }

    function getCardTarget(element) {
      const link = element.querySelector('a[href*="/watch?v="], a[href*="/watch?"][href*="list=RD"], a[href*="/playlist?list=RD"]');
      if (!link) return null;
      const params = new URL(link.href, window.location.origin).searchParams;
      const videoId = params.get('v');
      const playlistId = params.get('list');
      if (adapter.key === 'home' && playlistId?.startsWith('RD')) {
        if (!filterState.mixEnabled || !adapter.isHomeFeedCard(element)) return null;
        // A Mix can share its first video with another Mix or a standalone recommendation.
        return { element, id: `mix:${playlistId}`, playlistId, videoId };
      }
      return videoId ? { element, id: videoId, videoId } : null;
    }

    function videoDecision(target) {
      const { element } = target;
      if (target.playlistId) return { reason: '믹스 재생목록', title: adapter.extractTitle(element) };
      const count = repeatCount(target.videoId);
      const age = adapter.extractAge(element);
      const thresholdMs = THRESHOLD_PRESETS[filterState.threshold];
      if (!count && (!age || !thresholdMs || age.ms < thresholdMs)) return null;
      const reason = count ? `홈에서 누적 ${count}회 노출` : `${age.displayText || age.text || '기준 초과'} 업로드`;
      return { reason, title: adapter.extractTitle(element) };
    }

    function recordExposure(element) {
      if (!canRecordExposure() || (!homeVisit.ready && !homeVisit.registering)) return;
      const target = eligibleTarget(element);
      if (!target || target.playlistId) return;
      const videoId = target.videoId;
      if (homeVisit.counts.has(videoId) || homeVisit.pending.has(videoId)) return;
      homeVisit.pending.add(videoId);
      chrome.runtime.sendMessage({ action: 'recordHomeExposure', visitId: homeVisit.id, videoId }, (response) => {
        homeVisit.pending.delete(videoId);
        if (chrome.runtime.lastError || !response?.success || response.visitId !== homeVisit.id || homeVisit.closed) return;
        const { count, expiresAt } = response;
        if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(expiresAt) || expiresAt < 0) return;
        // Expired entries still prevent another record in the same visit.
        homeVisit.counts.set(videoId, { count, expiresAt });
        if (!canRecordExposure()) return;
        if (eligibleTarget(element)?.id === videoId) adapter.setExposureBadge(element, exposureCount(videoId));
        if (!repeatCount(videoId)) return;
        const current = findCurrentTarget(videoId);
        if (current) evaluateCard(current);
      });
    }

    function prepareExposureTracking() {
      if (!canRecordExposure()) return;
      if (!exposureObserver) exposureObserver = adapter.createExposureObserver(recordExposure);
      if (homeVisit.ready || homeVisit.registering) return;
      homeVisit.registering = true;
      // The background queues registration before subsequent exposure records.
      chrome.runtime.sendMessage({ action: 'beginHomeVisit', visitId: homeVisit.id }, (response) => {
        homeVisit.registering = false;
        if (chrome.runtime.lastError || !response?.success || response.visitId !== homeVisit.id || homeVisit.closed) return;
        homeVisit.ready = true;
        if (isActive()) apply();
      });
    }

    function setHiddenResultReason(result, videoInfo) {
      if (!result) return;
      const title = videoInfo.title || '알 수 없는 제목';
      const reason = videoInfo.reason;
      const ariaLabel = `[${reason}] ${title}`;
      const textNodes = Array.from(result.querySelectorAll('yt-formatted-string, h1, h2, h3, span'))
        .filter((node) =>
          !node.closest('button, tp-yt-paper-button, a') &&
          /(?:동영상|재생목록|믹스) 숨김|(?:Video|Playlist|Mix) (?:hidden|removed)/i.test(node.textContent?.trim() || '')
        );
      const target = textNodes[0];
      if (target) {
        const lineBreak = document.createElement('br');
        target.replaceChildren(
          document.createTextNode(`[${reason}]`),
          lineBreak,
          document.createTextNode(title)
        );
        target.setAttribute('aria-label', ariaLabel);
      } else {
        result.setAttribute('aria-label', ariaLabel);
      }
    }

    function isProcessableElement(element) {
      return Boolean(
        element &&
        element.isConnected &&
        !element.hidden &&
        element.getClientRects().length > 0 &&
        element.offsetWidth > 0 &&
        element.offsetHeight > 0 &&
        !element.closest('.ytDismissibleItemReplacedContent') &&
        !element.querySelector('.ytDismissibleItemReplacedContent')
      );
    }

    function reset(clearCompleted = false) {
      if (!homeVisit || clearCompleted) processedVideos.clear();
      const runtimeSelector = [
        `[${attribute('processed')}]`,
        `[${attribute('video-id')}]`
      ].join(', ');
      for (const element of document.querySelectorAll(runtimeSelector)) {
        if (!clearCompleted && element.getAttribute(attribute('processed')) === 'done') continue;
        element.removeAttribute(attribute('processed'));
        element.removeAttribute(attribute('video-id'));
        element.removeAttribute('data-youtube-skip-id');
      }
    }

    function performAction(target) {
      return new Promise((resolve) => {
        const requestId = `yt-skip-${adapter.key}-${Math.random().toString(36).slice(2, 11)}`;
        target.element.dataset.youtubeSkipId = requestId;
        const timeout = setTimeout(() => cancel('timeout'), 8000);
        let finished = false;

        function finish(success, method) {
          if (finished) return;
          finished = true;
          clearTimeout(timeout);
          window.removeEventListener('youtube-skip-response', onResponse);
          activeRequest = null;
          resolve({ success, method, requestId });
        }
        function cancel(method = 'cancelled') {
          finish(false, method);
          window.dispatchEvent(new CustomEvent('youtube-skip-cancel', {
            detail: { videoId: requestId }
          }));
        }
        function onResponse(event) {
          if (event.detail.videoId === requestId) {
            finish(event.detail.success, event.detail.method);
          }
        }

        activeRequest = { cancel };
        window.addEventListener('youtube-skip-response', onResponse);
        window.dispatchEvent(new CustomEvent('youtube-skip-action', {
          detail: {
            videoId: requestId,
            targetVideoId: target.videoId,
            targetPlaylistId: target.playlistId,
            pageType: adapter.key,
            pageUrl,
            loggingEnabled: filterState.loggingEnabled
          }
        }));
      });
    }

    async function processQueue() {
      if (processing) return;
      processing = true;
      while (queue.length && isActive()) {
        const item = queue.shift();
        currentItem = item;
        let actionMethod = null;
        try {
          let success = false;
          let hiddenResult = null;
          let playDismissal;

          for (let attempt = 0; attempt < 3 && !success && isActive(); attempt++) {
            const target = findCurrentTarget(item.cardId);
            if (!target || processedVideos.has(item.cardId)) break;
            const element = target.element;
            const decision = videoDecision(target);
            if (!decision) break;

            item.element = element;
            item.videoInfo = decision;
            element.setAttribute(attribute('processed'), 'queued');
            try {
              playDismissal = adapter.prepareDismissal?.(element);
            } catch (error) {
              playDismissal = null;
              debugLog('Could not prepare home animation', error);
            }
            const result = await performAction(target);
            if (!isActive()) break;
            hiddenResult = result.success
              ? document.querySelector(`[data-youtube-skip-result-id="${result.requestId}"]`)
              : null;
            success = Boolean(hiddenResult);
            actionMethod = result.method;
            if (!success && actionMethod !== 'action_busy') break;
            if (!success) await new Promise((resolve) => setTimeout(resolve, 500));
          }

          if (!isActive()) break;
          if (success) {
            processedVideos.add(item.cardId);
            stats.skipped++;
            updateBadge();
            setHiddenResultReason(hiddenResult, item.videoInfo);
            if (item.element.isConnected) {
              item.element.setAttribute(attribute('processed'), 'done');
              item.element.setAttribute(attribute('video-id'), item.cardId);
            }
            playDismissal?.(hiddenResult);
          } else if (getCardTarget(item.element)?.id === item.cardId) {
            if (actionMethod && !['menu_busy', 'action_busy', 'cancelled', 'stale_page', 'stale_target'].includes(actionMethod)) {
              item.element.setAttribute(attribute('processed'), 'failed');
              debugLog('Action failed', item.cardId);
            } else {
              item.element.removeAttribute(attribute('processed'));
            }
          }
        } catch (error) {
          console.error(`[youtube_skip:${adapter.key}] Queue error`, error);
        } finally {
          queuedVideos.delete(item.cardId);
          currentItem = null;
        }
        const actionDelay = adapter.getActionDelay?.(actionMethod) ?? 700;
        if (actionDelay > 0) {
          await new Promise((resolve) => setTimeout(resolve, actionDelay));
        }
      }
      processing = false;
    }

    function queueAction(element, videoInfo, cardId) {
      const state = element.getAttribute(attribute('processed'));
      if (!cardId || queuedVideos.has(cardId) || state === 'queued' || state === 'done') return;
      element.setAttribute(attribute('processed'), 'queued');
      queuedVideos.add(cardId);
      queue.push({ element, videoInfo, cardId });
      processQueue();
    }

    function eligibleTarget(element) {
      return element && adapter.isEligible(element) && isProcessableElement(element) ? getCardTarget(element) : null;
    }

    function findCurrentTarget(cardId) {
      const current = eligibleTarget(cardsById.get(cardId));
      if (current?.id === cardId) return current;
      for (const candidate of adapter.findCandidates(document)) {
        const target = eligibleTarget(adapter.normalizeCandidate(candidate));
        if (target?.id === cardId) {
          cardsById.set(cardId, target.element);
          return target;
        }
      }
      return null;
    }

    function evaluateCard(target) {
      const { element, id: cardId } = target;
      const previousId = element.getAttribute(attribute('video-id'));
      if (previousId && cardId !== previousId) {
        element.removeAttribute(attribute('processed'));
      }
      element.setAttribute(attribute('video-id'), cardId);

      if (processedVideos.has(cardId)) {
        element.setAttribute(attribute('processed'), 'done');
        return;
      }

      const state = element.getAttribute(attribute('processed'));
      if (['queued', 'done', 'failed'].includes(state)) return;
      if (state === 'checked' && !repeatCount(cardId)) return;
      if (detectedCards.get(element) !== cardId) {
        detectedCards.set(element, cardId);
        stats.detected++;
        updateBadge();
      }
      element.setAttribute(attribute('processed'), 'detected');

      const decision = videoDecision(target);
      if (decision) {
        queueAction(element, decision, cardId);
      } else if (adapter.extractAge(element)) {
        element.setAttribute(attribute('processed'), 'checked');
      }
    }

    function apply() {
      if (!isActive()) return;
      prepareExposureTracking();

      cardsById.clear();
      for (const candidate of adapter.findCandidates(document)) {
        const element = adapter.normalizeCandidate(candidate);
        if (!element) continue;
        const target = eligibleTarget(element);
        if (exposureObserver) adapter.setExposureBadge(element, exposureCount(target?.id));
        if (!target) continue;
        if (!target.playlistId) exposureObserver?.observe(element);
        if (cardsById.has(target.id)) continue;
        cardsById.set(target.id, element);
        evaluateCard(target);
      }
      exposureObserver?.refresh();
    }

    function onScroll() {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(apply, 500);
    }

    function start() {
      stopped = false;
      installStyles();
      const target = adapter.getObserverRoot(document) || document.querySelector('ytd-app') || document.body;
      observer = new MutationObserver((mutations) => {
        if (adapter.shouldReapply(mutations)) setTimeout(apply, 200);
      });
      observer.observe(target, { childList: true, subtree: true });
      window.addEventListener('scroll', onScroll, { passive: true });
      intervalId = setInterval(apply, 3000);
      debugLog('Started');
      apply();
    }

    function stop() {
      stopped = true;
      activeRequest?.cancel();
      observer?.disconnect();
      adapter.clearDismissal?.();
      exposureObserver?.disconnect();
      if (exposureObserver) adapter.clearExposureBadges();
      exposureObserver = null;
      clearInterval(intervalId);
      clearTimeout(scrollTimer);
      window.removeEventListener('scroll', onScroll);
      for (const item of [...queue, currentItem].filter(Boolean)) {
        if (item.element.getAttribute(attribute('processed')) === 'queued') {
          item.element.removeAttribute(attribute('processed'));
        }
      }
      queue.length = 0;
      queuedVideos.clear();
      cardsById.clear();
      debugLog('Stopped');
    }

    return { start, stop, apply, reset };
  }

  window.YouTubeSkipShared = {
    createRuntime,
    findAgeInElement,
    firstText,
    showSignInNotice,
    hideSignInNotice,
    getStats: () => ({ ...stats })
  };
})();
