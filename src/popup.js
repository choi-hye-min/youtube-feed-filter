/**
 * popup.js
 * 
 * Popup script for extension control. Reads threshold selection and filter state,
 * sends to background script for processing.
 */

document.addEventListener('DOMContentLoaded', () => {
  const thresholdSelect = document.getElementById('threshold-select');
  const enableFilter = document.getElementById('enable-filter');
  const enableHomeFilter = document.getElementById('enable-home-filter');
  const enableWatchFilter = document.getElementById('enable-watch-filter');
  const enableRepeatFilter = document.getElementById('enable-repeat-filter');
  const repeatThreshold = document.getElementById('repeat-threshold');
  const enableMixFilter = document.getElementById('enable-mix-filter');
  const homeRuleControls = document.getElementById('home-rule-controls');
  const settingsError = document.getElementById('settings-error');
  const repeatError = document.getElementById('repeat-filter-error');
  const pageToggleGroup = document.querySelector('.page-toggle-group');
  const controlsPanel = document.querySelector('.controls-panel');
  const enableLogging = document.getElementById('enable-logging');
  const statusDiv = document.getElementById('status');
  const signinNotice = document.getElementById('signin-notice');
  const detectedCountSpan = document.getElementById('detected-count');
  const skippedCountSpan = document.getElementById('skipped-count');
  let authState = 'unknown';
  let savedRepeat = { enabled: false, threshold: 3 };
  let savingRepeat = false;
  let savingSetting = false;
  const thresholdLabels = {
    '1day': '1 Day',
    '2days': '2 Days',
    '3days': '3 Days',
    '4days': '4 Days',
    '5days': '5 Days',
    '1week': '1 Week',
    '2weeks': '2 Weeks',
    '1month': '1 Month',
    '3months': '3 Months',
    '6months': '6 Months'
  };
  
  // Load saved state from storage
  chrome.storage.local.get([
    'filter_threshold',
    'filter_enabled',
    'home_filter_enabled',
    'watch_filter_enabled',
    'repeat_filter_enabled',
    'repeat_exposure_threshold',
    'mix_filter_enabled',
    'logging_enabled'
  ], (result) => {
    const savedThreshold = result.filter_threshold || '1month';
    const savedEnabled = result.filter_enabled !== false;
    const savedHomeEnabled = result.home_filter_enabled !== false;
    const savedWatchEnabled = result.watch_filter_enabled !== false;
    const savedLogging = result.logging_enabled === true;
    savedRepeat = {
      enabled: result.repeat_filter_enabled === true,
      threshold: Number.isSafeInteger(result.repeat_exposure_threshold) && result.repeat_exposure_threshold >= 2
        ? result.repeat_exposure_threshold : 3
    };
    
    // Restore UI state
    thresholdSelect.value = savedThreshold;
    enableFilter.checked = savedEnabled;
    enableHomeFilter.checked = savedHomeEnabled;
    enableWatchFilter.checked = savedWatchEnabled;
    enableRepeatFilter.checked = savedRepeat.enabled;
    repeatThreshold.value = String(savedRepeat.threshold);
    enableMixFilter.checked = result.mix_filter_enabled === true;
    enableLogging.checked = savedLogging;

    bindSetting(thresholdSelect, threshold => ({ action: 'setThreshold', threshold }));
    bindSetting(enableFilter, enabled => ({ action: 'setFilterEnabled', enabled }));
    bindSetting(enableHomeFilter, enabled => ({ action: 'setPageFilterEnabled', page: 'home', enabled }));
    bindSetting(enableMixFilter, enabled => ({ action: 'setMixFilter', enabled }));
    bindSetting(enableWatchFilter, enabled => ({ action: 'setPageFilterEnabled', page: 'watch', enabled }));
    bindSetting(enableLogging, enabled => ({ action: 'setLoggingEnabled', enabled }));

    updateStatus(savedThreshold, savedEnabled, savedHomeEnabled, savedWatchEnabled);
    updateControlAvailability(savedEnabled);
    updateAuthState();
    updateStats();
  });

  // Periodically update stats while popup is open
  const statsInterval = setInterval(() => {
    updateStats();
    updateAuthState();
  }, 1000);
  
  // Cleanup interval when popup closes
  window.addEventListener('unload', () => {
    clearInterval(statsInterval);
  });

  function updateStats() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0] && tabs[0].url.includes('youtube.com')) {
        chrome.tabs.sendMessage(tabs[0].id, { action: 'getStats' }, (response) => {
          if (response) {
            detectedCountSpan.textContent = response.detected || 0;
            skippedCountSpan.textContent = response.skipped || 0;
          }
        });
      }
    });
  }

  function updateAuthState() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab?.url?.includes('youtube.com')) return;

      chrome.tabs.sendMessage(tab.id, { action: 'getAuthState' }, (response) => {
        if (chrome.runtime.lastError || !response?.authState) return;
        authState = response.authState;
        updateStatus(thresholdSelect.value, enableFilter.checked, enableHomeFilter.checked, enableWatchFilter.checked);
        updateControlAvailability(enableFilter.checked);
      });
    });
  }

  function bindSetting(control, createMessage) {
    const property = control === thresholdSelect ? 'value' : 'checked';
    let saved = control[property];
    control.addEventListener('change', () => {
      const next = control[property];
      control[property] = saved;
      if (next === '') return;

      savingSetting = true;
      settingsError.hidden = true;
      updateControlAvailability(enableFilter.checked);
      chrome.runtime.sendMessage(createMessage(next), (response) => {
        savingSetting = false;
        if (chrome.runtime.lastError || !response?.success) {
          settingsError.hidden = false;
        } else {
          saved = next;
          control[property] = saved;
        }
        updateStatus(thresholdSelect.value, enableFilter.checked, enableHomeFilter.checked, enableWatchFilter.checked);
        updateControlAvailability(enableFilter.checked);
      });
    });
  }

  function saveRepeatSettings() {
    if (savingRepeat) return;
    const enabled = enableRepeatFilter.checked;
    const threshold = enabled ? Number(repeatThreshold.value) : savedRepeat.threshold;
    if (!Number.isSafeInteger(threshold) || threshold < 2) {
      repeatThreshold.setAttribute('aria-invalid', 'true');
      repeatError.textContent = 'Enter a whole number of 2 or more.';
      repeatError.hidden = false;
      return;
    }

    repeatThreshold.removeAttribute('aria-invalid');
    repeatError.hidden = true;
    savingRepeat = true;
    updateControlAvailability(enableFilter.checked);
    chrome.runtime.sendMessage({ action: 'setRepeatFilter', enabled, threshold }, (response) => {
      savingRepeat = false;
      if (chrome.runtime.lastError || !response?.success) {
        repeatError.textContent = 'Could not save. Previous settings restored.';
        repeatError.hidden = false;
      } else {
        savedRepeat = { enabled, threshold };
      }
      enableRepeatFilter.checked = savedRepeat.enabled;
      repeatThreshold.value = String(savedRepeat.threshold);
      updateControlAvailability(enableFilter.checked);
      updateStatus(thresholdSelect.value, enableFilter.checked, enableHomeFilter.checked, enableWatchFilter.checked);
    });
  }

  enableRepeatFilter.addEventListener('change', saveRepeatSettings);
  repeatThreshold.addEventListener('change', saveRepeatSettings);

  function updateControlAvailability(enabled) {
    const requiresSignIn = authState === 'signed-out';
    controlsPanel.classList.toggle('is-disabled', requiresSignIn);
    signinNotice.hidden = !requiresSignIn;
    thresholdSelect.disabled = requiresSignIn || savingSetting;
    enableFilter.disabled = requiresSignIn || savingSetting;
    enableLogging.disabled = savingSetting;
    pageToggleGroup.classList.toggle('is-disabled', !enabled || requiresSignIn);
    enableHomeFilter.disabled = !enabled || requiresSignIn || savingSetting;
    enableWatchFilter.disabled = !enabled || requiresSignIn || savingSetting;
    const homeRulesUnavailable = !enabled || !enableHomeFilter.checked || requiresSignIn;
    homeRuleControls.classList.toggle('is-disabled', homeRulesUnavailable);
    enableMixFilter.disabled = homeRulesUnavailable || savingSetting;
    enableRepeatFilter.disabled = homeRulesUnavailable || savingSetting || savingRepeat;
    repeatThreshold.disabled = enableRepeatFilter.disabled || !enableRepeatFilter.checked;
  }

  function updateStatus(threshold, enabled, homeEnabled, watchEnabled) {
    const activePages = [homeEnabled && 'Main', watchEnabled && 'Watch'].filter(Boolean);
    const isActive = enabled && activePages.length > 0;
    const requiresSignIn = authState === 'signed-out';
    statusDiv.classList.toggle('is-inactive', !isActive && !requiresSignIn);
    statusDiv.classList.toggle('is-warning', requiresSignIn);

    if (requiresSignIn) {
      statusDiv.textContent = 'Sign in Required';
    } else if (!isActive) {
      statusDiv.textContent = 'Filter Inactive';
    } else {
      const thresholdLabel = thresholdLabels[threshold] || threshold;
      const repeatLabel = homeEnabled && savedRepeat.enabled ? ` · Home repeats ${savedRepeat.threshold}+` : '';
      const mixLabel = homeEnabled && enableMixFilter.checked ? ' · Mixes' : '';
      statusDiv.textContent = `${activePages.join(' + ')} · ${thresholdLabel}+${repeatLabel}${mixLabel}`;
    }
  }
});
