(function() {
  const Shared = window.YouTubeSkipShared;
  const candidateSelector = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-rich-grid-media',
    'yt-lockup-view-model',
    'ytd-grid-video-renderer'
  ].join(', ');

  function isHomeFeedCard(element) {
    return Boolean(element.closest('ytd-browse[page-subtype="home"]'));
  }

  function visibleCardRect(element) {
    if (document.visibilityState !== 'visible' || window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        !isHomeFeedCard(element) || window.getComputedStyle(element).visibility !== 'visible') return null;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.top >= window.innerHeight || rect.bottom <= 0 ||
        rect.left >= window.innerWidth || rect.right <= 0) return null;
    return rect;
  }

  // YouTube can replace the entire card. Keep only its loaded pixels and plain text,
  // never a second set of live renderers, video links or controls.
  function prepareDismissal(element) {
    const card = visibleCardRect(element);
    if (!card) return;
    const screen = document.createElement('div');
    const dark = document.documentElement.hasAttribute('dark');
    screen.style.cssText = `position:absolute;inset:0;overflow:hidden;background:${dark ? '#0f0f0f' : '#fff'}`;
    const parts = element.querySelectorAll(
      'img, #video-title, .ytLockupMetadataViewModelTitle, .yt-lockup-metadata-view-model-wiz__title, ' +
      '#metadata-line > span, .ytContentMetadataViewModelMetadataText, .yt-content-metadata-view-model-wiz__metadata-text, ' +
      '.youtube-skip-home-exposure, yt-thumbnail-badge-view-model, ytd-thumbnail-overlay-time-status-renderer'
    );
    for (const part of parts) {
      const box = part.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const image = part.tagName === 'IMG';
      const copy = document.createElement(image ? 'canvas' : 'div');
      const style = window.getComputedStyle(part);
      if (image) {
        if (!part.complete || !part.naturalWidth) continue;
        copy.width = part.naturalWidth;
        copy.height = part.naturalHeight;
        copy.getContext('2d')?.drawImage(part, 0, 0);
        copy.style.objectFit = style.objectFit;
        copy.style.borderRadius = box.width > card.width / 2 ? '12px' : '50%';
      } else {
        const font = window.getComputedStyle(part.querySelector('span') || part);
        copy.textContent = part.innerText;
        Object.assign(copy.style, {
          font: font.font, color: font.color, background: style.backgroundColor,
          borderRadius: style.borderRadius, textAlign: style.textAlign, padding: style.padding, boxSizing: 'border-box'
        });
      }
      Object.assign(copy.style, {
        position: 'absolute', overflow: 'hidden', left: `${box.left - card.left}px`,
        top: `${box.top - card.top}px`, width: `${box.width}px`, height: `${box.height}px`
      });
      screen.appendChild(copy);
    }

    return result => {
      const bounds = visibleCardRect(result);
      if (!bounds) return;
      const host = result.closest('ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer') || result;
      const height = Math.min(card.height, Math.max(host.offsetHeight, bounds.height));
      const layer = document.createElement('div');
      layer.className = 'youtube-skip-home-crt';
      layer.setAttribute('aria-hidden', 'true');
      layer.style.cssText = `position:absolute;inset:0 0 auto;height:${height}px;overflow:hidden;pointer-events:none;z-index:1;
        border-radius:12px;background:${dark ? '#222326' : '#f3f4f6'}`;
      const edge = dark ? '#50a0ff' : '#176beb';
      const spark = dark ? '#91ebff' : '#33b4ec';
      const light = document.createElement('div');
      light.style.cssText = `position:absolute;inset:0;margin:auto;height:2.4px;border-radius:50%;background:#e0ffff;
        box-shadow:0 0 7px ${spark},0 0 20px 4px ${edge}`;
      const flash = document.createElement('div');
      flash.style.cssText = `position:absolute;inset:0;background:radial-gradient(75px 3px,#fff,transparent),
        radial-gradient(circle,#fff 1px,${spark} 6px,${edge}66 22px,transparent 60px)`;
      layer.append(screen, light, flash);
      const timing = { duration: 560, fill: 'forwards' };
      screen.animate([
        { transform: 'scale(1)', filter: 'none', offset: .06, easing: 'ease-in-out' },
        { transform: 'scale(.95,.008)', filter: 'brightness(2.7) saturate(0)', offset: .46, easing: 'ease-in-out' },
        { transform: 'scale(0,.008)', offset: .64 },
        { transform: 'scale(0)' }
      ], timing);
      light.animate([
        { opacity: 0 }, { opacity: 0, offset: .18 },
        { opacity: 1, transform: 'scale(.9,1)', offset: .44, easing: 'ease-in-out' },
        { opacity: .85, transform: 'scale(.025,1)', offset: .62 },
        { opacity: 0, transform: 'scale(0)', offset: .82 }, { opacity: 0 }
      ], timing);
      flash.animate([
        { opacity: 0 }, { opacity: 0, offset: .45 },
        { opacity: 1, offset: .6 }, { opacity: 0, offset: .85 }, { opacity: 0 }
      ], timing);
      for (let i = 0; i < 2; i++) {
        const ring = document.createElement('div');
        ring.style.cssText = `position:absolute;inset:0;margin:auto;width:${i ? 32 : 50}%;aspect-ratio:1;
          border:1.5px solid ${dark ? '#8dd5ff' : '#1164ba'};border-radius:50%`;
        layer.append(ring);
        ring.animate([
          { opacity: 0 }, { opacity: 0, transform: 'scale(0)', offset: .55 + i * .07 },
          { opacity: .7, transform: 'scale(.28)', offset: .62 + i * .07, easing: 'ease-out' },
          { opacity: 0, transform: 'scale(1)' }
        ], timing);
      }
      const fade = layer.animate([{ opacity: 1, offset: .65, easing: 'ease-in-out' }, { opacity: 0 }], timing);
      fade.onfinish = fade.oncancel = () => layer.remove();
      result.appendChild(layer);
    };
  }

  function setExposureBadge(element, count) {
    const badge = element.querySelector('.youtube-skip-home-exposure');
    if (!count || !isHomeFeedCard(element)) {
      badge?.remove();
      return;
    }

    const text = /^ko\b/i.test(document.documentElement.lang) ? `홈 노출 ${count}회` : `Home ×${count}`;
    if (badge) {
      if (badge.textContent !== text) badge.textContent = text;
      return;
    }

    let row = element.querySelector('#metadata-line');
    if (!row) {
      const rows = Array.from(element.querySelectorAll(
        '.ytContentMetadataViewModelMetadataRow, .yt-content-metadata-view-model-wiz__metadata-row'
      ));
      row = rows.find(node => node.querySelector('.ytContentMetadataViewModelLeadingIcon') ||
        /조회수|\bviews?\b/i.test(node.textContent)) || rows.find(node => Shared.findAgeInElement(node));
    }
    if (!row) return;
    const label = document.createElement('small');
    label.className = 'youtube-skip-home-exposure';
    label.textContent = text;
    row.appendChild(label);
  }

  function createExposureObserver(onExposure) {
    const observed = new Set();
    const visible = new Set();
    let disconnected = false;

    function notify(element) {
      if (document.visibilityState !== 'visible' || !element.isConnected ||
          element.hidden || element.closest('[hidden]') ||
          !isHomeFeedCard(element) ||
          element.getClientRects().length === 0) return;
      const visibility = window.getComputedStyle(element).visibility;
      if (visibility === 'hidden' || visibility === 'collapse') return;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const width = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
      const height = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
      if (width * height >= rect.width * rect.height * 0.5) onExposure(element);
    }

    function remove(element) {
      observer.unobserve(element);
      observed.delete(element);
      visible.delete(element);
    }

    const observer = new IntersectionObserver((entries) => {
      if (disconnected) return;
      for (const entry of entries) {
        const element = entry.target;
        if (!observed.has(element)) continue;
        if (!element.isConnected) {
          remove(element);
        } else if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          visible.add(element);
          notify(element);
        } else {
          visible.delete(element);
        }
      }
    }, { threshold: 0.5 });

    function refresh() {
      if (disconnected) return;
      for (const element of observed) {
        if (!element.isConnected) remove(element);
      }
      for (const element of visible) notify(element);
    }

    document.addEventListener('visibilitychange', refresh);
    return {
      observe(element) {
        if (disconnected || observed.has(element) ||
            !isHomeFeedCard(element)) return;
        observed.add(element);
        observer.observe(element);
      },
      refresh,
      disconnect() {
        disconnected = true;
        observer.disconnect();
        document.removeEventListener('visibilitychange', refresh);
        observed.clear();
        visible.clear();
      }
    };
  }

  window.YouTubeSkipHome = {
    key: 'home',
    isHomeFeedCard,
    prepareDismissal,
    clearDismissal() {
      document.querySelector('.youtube-skip-home-crt')?.remove();
    },
    createExposureObserver,
    setExposureBadge,
    clearExposureBadges() {
      for (const badge of document.querySelectorAll('.youtube-skip-home-exposure')) badge.remove();
    },
    matchesPath: (path) => path === '/' || path === '',
    findCandidates: (root) => root.querySelectorAll(candidateSelector),
    normalizeCandidate(element) {
      if (element.tagName.toLowerCase() !== 'yt-lockup-view-model') return element;
      return element.closest('ytd-rich-item-renderer, ytd-video-renderer') || element;
    },
    isEligible: (element) => !element.closest('#secondary, ytd-ad-slot-renderer') &&
      !element.querySelector('ytd-ad-slot-renderer'),
    extractAge: (element) => Shared.findAgeInElement(element, [
      '#metadata-line span',
      'yt-content-metadata-view-model [aria-label]',
      'yt-content-metadata-view-model span',
      '.ytContentMetadataViewModelMetadataRow span'
    ], window.YouTubeSkipHome.extractTitle),
    extractTitle: (element) => Shared.firstText(element, [
      '#video-title',
      '#video-title-link',
      '.yt-lockup-metadata-view-model-wiz__title',
      '.ytLockupMetadataViewModelHeadingReset[title]',
      '.ytLockupMetadataViewModelTitle',
      'a[title]',
      'a[href*="/watch?v="][aria-label]'
    ]),
    getObserverRoot: (root) => root.querySelector('ytd-browse[page-subtype="home"]') || root.querySelector('ytd-app'),
    shouldReapply: (mutations) => mutations.some((mutation) => Array.from(mutation.addedNodes).some((node) =>
      node.nodeType === 1 && (node.matches?.(candidateSelector) || node.querySelector?.(candidateSelector))
    ))
  };
})();
