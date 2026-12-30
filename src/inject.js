/**
 * inject.js
 * Runs in the MAIN world. Robustly triggers "Not interested" action.
 */
(function() {
  let activeAction = null;
  const hiddenResultSelector = '.ytDismissibleItemReplacedContent';
  const popupSelector = 'ytd-menu-popup-renderer, tp-yt-iron-dropdown, yt-sheet-view-model';
  const resultProtection = new WeakMap();
  const isVisible = (element) => Boolean(
    element && element.isConnected && element.getClientRects().length > 0
  );

  function matchesTarget(obj, action) {
    const checkPlaylist = action.targetPlaylistId ||
      (action.pageType === 'home' && typeof obj.playlistId === 'string' && obj.playlistId.startsWith('RD'));
    if ((obj.videoId && obj.videoId !== action.targetVideoId) ||
        (obj.contentId && obj.contentId !== (action.targetPlaylistId || action.targetVideoId)) ||
        (checkPlaylist && obj.playlistId && obj.playlistId !== action.targetPlaylistId)) {
      action.staleData = true;
      return false;
    }
    return true;
  }

  function findFeedbackCommand(obj, action, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 30 || !matchesTarget(obj, action)) return null;
    const feedback = obj.feedbackEndpoint || obj.feedbackCommand;
    if (feedback) return matchesTarget(feedback, action) ? obj : null;
    const commands = obj.commandExecutorCommand?.commands;
    if (commands) {
      // YouTube executes the whole batch, so check even the entries after the first feedback.
      const batch = { pageType: action.pageType, targetVideoId: action.targetVideoId, targetPlaylistId: action.targetPlaylistId };
      const results = commands.map((command) => findFeedbackCommand(command, batch, depth + 1));
      if (batch.staleData) action.staleData = true;
      else if (results.some(Boolean)) return obj;
    }
    for (const key of ['serviceEndpoint', 'command', 'onTap', 'innertubeCommand', 'rendererContext', 'commandContext']) {
      const command = findFeedbackCommand(obj[key], action, depth + 1);
      if (command) return command;
    }
    return null;
  }

  /**
   * Helper: Recursive search for the feedback endpoint in data
   */
  function findNotInterestedEndpoint(obj, action, depth = 0) {
    if (!obj || depth > 30) return null;
    if (typeof obj !== 'object' || !matchesTarget(obj, action)) return null;

    // Only an explicit label or the specific icon identifies this feedback action.
    const isNotInterestedIcon = obj.icon?.iconType === 'NOT_INTERESTED' ||
                               obj.iconType === 'NOT_INTERESTED';
    const label = (
      obj.text?.simpleText || obj.text?.runs?.map((run) => run.text).join('') ||
      obj.title?.content || obj.title || obj.accessibility?.accessibilityData?.label ||
      obj.accessibilityText || ''
    ).toString();
    if (/^(관심없음|Notinterested|興味なし|不感兴趣)$/i.test(label.replace(/\s/g, '')) || isNotInterestedIcon) {
      const command = findFeedbackCommand(obj, action);
      if (command) return command;
    }

    // Optimization: avoid searching large irrelevant branches
    if (obj.playerResponse || obj.responseContext) return null;

    // First, try priority keys that usually lead to the menu
    const priorityKeys = [
      'content', 'lockupViewModel', 'metadata', 'lockupMetadataViewModel', 
      'menu', 'menuRenderer', 'menuViewModel', 'items', 'menuItemViewModel',
      'richItemRenderer', 'videoRenderer', 'onTap', 'command', 'serviceEndpoint'
    ];

    for (const key of priorityKeys) {
      if (obj[key] && typeof obj[key] === 'object') {
        const result = findNotInterestedEndpoint(obj[key], action, depth + 1);
        if (result) return result;
      }
    }
    
    // Fallback: search all other keys
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key) && !priorityKeys.includes(key) && obj[key] && typeof obj[key] === 'object') {
        const result = findNotInterestedEndpoint(obj[key], action, depth + 1);
        if (result) return result;
      }
    }
    return null;
  }

  function resolveWithoutMovingPage(app, resolver, command, target) {
    const originalFocus = HTMLElement.prototype.focus;
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const originalScrollTo = window.scrollTo;
    const originalScrollBy = window.scrollBy;

    // Limit suppression to this synchronous command call. User input and later
    // page work must retain their normal focus and scrolling behavior.
    HTMLElement.prototype.focus = function() {};
    Element.prototype.scrollIntoView = function() {};
    window.scrollTo = function() {};
    window.scrollBy = function() {};
    try {
      return resolver === app.handleCommandWithCommandHandler
        ? resolver.call(app, command, target)
        : resolver.call(app, command);
    } finally {
      HTMLElement.prototype.focus = originalFocus;
      Element.prototype.scrollIntoView = originalScrollIntoView;
      window.scrollTo = originalScrollTo;
      window.scrollBy = originalScrollBy;
    }
  }

  function actionFailure(method) {
    return Object.assign(new Error(method), { method });
  }

  function matchesCard(action, requireCard) {
    if (requireCard && !action.element.isConnected) return false;
    const link = action.element.querySelector('a[href*="/watch?v="], a[href*="/watch?"][href*="list=RD"], a[href*="/playlist?list=RD"]');
    if (!link) return !requireCard;
    const params = new URL(link.href, window.location.origin).searchParams;
    const list = params.get('list');
    const mix = action.pageType === 'home' && list?.startsWith('RD') ? list : undefined;
    return params.get('v') === action.targetVideoId && mix === action.targetPlaylistId;
  }

  function assertCurrent(action, requireCard = true) {
    if (action.controller.signal.aborted) throw action.controller.signal.reason;
    if (window.location.href !== action.pageUrl) throw actionFailure('stale_page');
    if (!matchesCard(action, requireCard)) throw actionFailure('stale_target');
  }

  function waitForResultChange(ms, action) {
    const signal = action.controller.signal;
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      // Start the home transition before the browser paints the replacement.
      // Keep polling for visibility changes that don't insert a new node.
      const observer = action.pageType === 'home' ? new MutationObserver(() => {
        if (findHiddenResult(action)) finish();
      }) : null;
      observer?.observe(action.element, { childList: true, subtree: true });
      if (action.parent) observer?.observe(action.parent, { childList: true });
      const timeout = setTimeout(finish, ms);
      function finish() {
        clearTimeout(timeout);
        observer?.disconnect();
        signal.removeEventListener('abort', finish);
        if (signal.aborted) reject(signal.reason);
        else resolve();
      }
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  function findHiddenResult(action) {
    const candidates = action.element.isConnected ? [action.element] : [];
    if (action.element.isConnected && !isVisible(action.element)) {
      const previous = action.element.previousElementSibling;
      const next = action.element.nextElementSibling;
      if (next && next !== action.nextSibling && next.nextElementSibling === action.nextSibling &&
          previous === action.previousSibling) candidates.push(next);
      if (previous && previous !== action.previousSibling && previous.previousElementSibling === action.previousSibling &&
          next === action.nextSibling) candidates.push(previous);
    }
    if (!action.element.isConnected && action.parent?.isConnected) {
      const replacement = action.parent.children[action.index];
      if (replacement && replacement.previousElementSibling === action.previousSibling &&
          replacement.nextElementSibling === action.nextSibling) candidates.push(replacement);
    }
    for (const candidate of candidates) {
      const results = candidate.matches(hiddenResultSelector)
        ? [candidate] : candidate.querySelectorAll(hiddenResultSelector);
      for (const result of results) {
        if (isVisible(result) && !action.existingResults.has(result)) return result;
      }
    }
    return null;
  }

  function protectResult(result, action) {
    if (resultProtection.get(result)?.actionId !== action.videoId) {
      resultProtection.set(result, { actionId: action.videoId, protected: true });
    }
  }

  function shouldPreserveBrowsingState(element) {
    const result = element.closest(hiddenResultSelector);
    if (!result) return false;
    if (activeAction && !activeAction.controller.signal.aborted &&
        matchesCard(activeAction, false) &&
        window.location.href === activeAction.pageUrl && findHiddenResult(activeAction) === result) {
      protectResult(result, activeAction);
    }
    return resultProtection.get(result)?.protected === true && !result.contains(document.activeElement);
  }

  // YouTube can focus Undo after the command has returned. Only automatic
  // feedback results are guarded; unrelated controls keep their native behavior.
  const nativeFocus = HTMLElement.prototype.focus;
  const nativeScrollIntoView = Element.prototype.scrollIntoView;
  HTMLElement.prototype.focus = function(...args) {
    if (!shouldPreserveBrowsingState(this)) return nativeFocus.apply(this, args);
  };
  Element.prototype.scrollIntoView = function(...args) {
    if (!shouldPreserveBrowsingState(this)) return nativeScrollIntoView.apply(this, args);
  };
  for (const eventName of ['pointerdown', 'keydown', 'focusin']) {
    document.addEventListener(eventName, (event) => {
      const result = event.target?.closest?.(hiddenResultSelector);
      if (event.isTrusted && result) {
        resultProtection.set(result, {
          actionId: activeAction?.videoId || resultProtection.get(result)?.actionId,
          protected: false
        });
      }
    }, true);
  }

  async function waitForHiddenResult(action) {
    for (let attempt = 0; attempt <= 16; attempt++) {
      assertCurrent(action, false);
      const result = findHiddenResult(action);
      if (result) {
        protectResult(result, action);
        return result;
      }
      if (attempt < 16) await waitForResultChange(100, action);
    }
    throw actionFailure('result_timeout');
  }

  window.addEventListener('youtube-skip-cancel', (event) => {
    if (activeAction?.videoId === event.detail.videoId) {
      activeAction.controller.abort(actionFailure('cancelled'));
    }
  });
  document.addEventListener('yt-navigate-start', () => {
    activeAction?.controller.abort(actionFailure('stale_page'));
  });
  window.addEventListener('popstate', () => {
    activeAction?.controller.abort(actionFailure('stale_page'));
  });

  window.addEventListener('youtube-skip-action', async function(e) {
    const { videoId, targetVideoId, targetPlaylistId, pageUrl, pageType = 'home', loggingEnabled = false } = e.detail;
    const debugLog = (...args) => {
      if (loggingEnabled) console.log('[youtube_skip]', ...args);
    };

    const currentPageType = window.location.pathname === '/watch'
      ? 'watch'
      : (window.location.pathname === '/' || window.location.pathname === '' ? 'home' : null);
    if (pageType !== currentPageType || pageUrl !== window.location.href) {
      sendResponse(false, 'stale_page');
      return;
    }

    const videoElement = document.querySelector(`[data-youtube-skip-id="${videoId}"]`);
    
    function sendResponse(success, method) {
      window.dispatchEvent(new CustomEvent('youtube-skip-response', {
        detail: { videoId, success, method }
      }));
    }

    if (activeAction) {
      sendResponse(false, 'action_busy');
      return;
    }
    if (!videoElement) {
      debugLog('Video element not found for action:', videoId);
      sendResponse(false, 'missing_element');
      return;
    }

    const action = {
      videoId, targetVideoId, targetPlaylistId, pageUrl, pageType, element: videoElement, controller: new AbortController(),
      parent: videoElement.parentElement,
      index: videoElement.parentElement ? Array.from(videoElement.parentElement.children).indexOf(videoElement) : -1,
      previousSibling: videoElement.previousElementSibling,
      nextSibling: videoElement.nextElementSibling,
      existingResults: new Set(Array.from(document.querySelectorAll(hiddenResultSelector)).filter(isVisible))
    };
    activeAction = action;
    let response = { success: false, method: 'failed' };

    try {
      assertCurrent(action);
      const pageSelectors = pageType === 'watch'
        ? 'yt-lockup-view-model, ytd-compact-video-renderer, yt-lockup-metadata-view-model'
        : 'ytd-rich-grid-media, ytd-video-renderer, yt-lockup-view-model, ytd-rich-item-renderer';
      const candidates = [videoElement, ...videoElement.querySelectorAll(pageSelectors)];
      const content = videoElement.querySelector('#content');
      if (content) candidates.push(content);
      let command = null;
      for (const candidate of candidates) {
        for (const source of [candidate.data, candidate.__data?.data, candidate.__data,
          candidate.rawProps?.data, candidate.componentProps?.data]) {
          const data = typeof source === 'function' ? source() : source;
          command = findNotInterestedEndpoint(data, action);
          if (command) break;
        }
        if (command) break;
      }
      if (!command) throw actionFailure(action.staleData ? 'stale_target' : 'missing_command');

      const ytdApp = document.querySelector('ytd-app');
      const resolver = [ytdApp?.resolveCommand, ytdApp?.resolve, ytdApp?.handleCommandWithCommandHandler]
        .find((handler) => typeof handler === 'function');
      if (typeof resolver !== 'function') throw actionFailure('missing_resolver');
      if (Array.from(document.querySelectorAll(popupSelector)).some(isVisible)) {
        throw actionFailure('menu_busy');
      }

      const target = videoElement.querySelector('yt-lockup-metadata-view-model button, ytd-menu-renderer button') || videoElement;
      assertCurrent(action);
      try {
        Promise.resolve(resolveWithoutMovingPage(ytdApp, resolver, command, target)).catch(() => {
          action.controller.abort(actionFailure('command_failed'));
        });
      } catch {
        throw actionFailure('command_failed');
      }
      debugLog('Not interested command submitted for:', targetVideoId);
      response.method = 'api';
      const result = await waitForHiddenResult(action);
      assertCurrent(action, false);
      if (!isVisible(result)) throw actionFailure('stale_target');
      result.setAttribute('data-youtube-skip-result-id', videoId);
      response.success = true;
    } catch (err) {
      response = { success: false, method: err.method || 'error' };
      if (err.method) debugLog('Action did not complete:', err.method);
      else console.error('[youtube_skip] Injection error:', err);
    } finally {
      activeAction = null;
    }
    sendResponse(response.success, response.method);
  });
})();
