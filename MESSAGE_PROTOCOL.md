# YouTube Feed Filter - Message Protocol Documentation

## Overview

The popup and content scripts use `chrome.runtime.sendMessage()` to contact the background. The popup and background use `chrome.tabs.sendMessage()` to reach a tab's content script.

The popup reads its initial settings from `chrome.storage.local` and sends all changes to the background for saving. Only a successful save triggers `applyFilter`. If a save fails or the reply is lost, the popup shows an error and displays the last confirmed value.

## Message Types

### 1. setThreshold
**From**: popup.js  
**To**: background.js  
**Purpose**: Update the time threshold filter value

```javascript
chrome.runtime.sendMessage({
  action: 'setThreshold',
  threshold: '1month' // See Storage Keys for all supported presets.
}, (response) => {
  console.log('Threshold updated:', response.success);
});
```

**Response** `{ success: true }` after saving or `{ success: false, error: 'storage_error' }` on failure.

---

### 2. setFilterEnabled
**From**: popup.js  
**To**: background.js  
**Purpose**: Enable or disable the filter

```javascript
chrome.runtime.sendMessage({
  action: 'setFilterEnabled',
  enabled: true  // true to enable, false to disable
}, (response) => {
  console.log('Filter state updated:', response.success);
});
```

**Response** `{ success: true }` after saving or `{ success: false, error: 'storage_error' }` on failure.

---

### 3. getState
**From**: content-script.js

**To**: background.js  
**Purpose**: Retrieve current filter settings

```javascript
chrome.runtime.sendMessage({
  action: 'getState'
}, (response) => {
  console.log('Current threshold:', response.threshold);
  console.log('Filter enabled:', response.enabled);
});
```

**Response**:
```javascript
{
  threshold: '1month',
  enabled: true,
  homeEnabled: true,
  watchEnabled: true,
  repeatEnabled: false,
  repeatThreshold: 3,
  mixEnabled: false,
  loggingEnabled: false
}
```

`repeatThreshold` is a safe integer of at least 2. Missing or invalid saved values use 3; repeat filtering defaults to OFF. This response contains settings only, not the cumulative exposure history or per-video counts.

---

### 4. applyFilter
**From**: background.js  
**To**: content-script.js (all YouTube tabs)  
**Purpose**: Reload settings and re-evaluate the current page. A changed time threshold recreates the active runtime and re-evaluates unfinished cards. Repeat and Mix settings restart only the home runtime, leaving pending `/watch` actions running. Disabling filtering cancels pending work. Unchanged settings retain the runtime. Runtime recreation preserves the current home visit and its already-recorded exposures, so settings changes do not increment exposure counts.

```javascript
// Automatically broadcast by background.js when state changes
// Content script listens and responds:
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'applyFilter') {
    // Re-fetch state and evaluate feed
    sendResponse({ success: true });
  }
});
```

**Response**:
```javascript
{ success: true }
```

---

### 5. getAuthState
**From**: popup.js  
**To**: content-script.js  
**Purpose**: Check whether the active YouTube tab is signed in before exposing filtering controls

```javascript
chrome.tabs.sendMessage(tab.id, {
  action: 'getAuthState'
}, (response) => {
  console.log('YouTube auth state:', response.authState);
});
```

**Response**:
```javascript
{ authState: 'signed-in' } // 'signed-in', 'signed-out', or 'unknown'
```

---

### 6. updateBadge
**From**: content-script.js  
**To**: background.js  
**Purpose**: Update the extension icon badge with the Skipped count

```javascript
chrome.runtime.sendMessage({
  action: 'updateBadge',
  detected: 12,
  skipped: 3
});
```

**Badge Text**:
```text
3
```

---

### 7. setPageFilterEnabled

**From**: popup.js

**To**: background.js

```javascript
{ action: 'setPageFilterEnabled', page: 'watch', enabled: false }
// page: 'home' or 'watch'
```

**Response** `{ success: true }` after saving or `{ success: false, error: 'storage_error' }` on failure.

### 8. setLoggingEnabled

**From**: popup.js

**To**: background.js

```javascript
{ action: 'setLoggingEnabled', enabled: true }
```

**Response** `{ success: true }` after saving or `{ success: false, error: 'storage_error' }` on failure. Existing runtimes receive the saved `loggingEnabled` value without reloading the page.

### 9. getStats

**From**: popup.js

**To**: content-script.js

```javascript
{ action: 'getStats' }
// Response:
{ detected: 12, skipped: 3 }
```

Counts accumulate for the current tab until a full page reload. Each scan evaluates the first eligible card per video ID or enabled Home Mix playlist ID. Cards without a usable ID and ad slots on either page are excluded from `detected`. Rechecking the same card and ID, including while upload metadata is unavailable, does not increase `detected`. `skipped` increases only after the target card's hidden result is confirmed.

### 10. setRepeatFilter

**From**: popup.js

**To**: background.js

```javascript
{ action: 'setRepeatFilter', enabled: true, threshold: 3 }
// Success:
{ success: true }
// Failure:
{ success: false, error: 'invalid_settings' } // or 'storage_error'
```

Both fields are required: `enabled` must be a boolean and `threshold` must be a safe integer of at least 2. The background saves both settings together and broadcasts `applyFilter` only after a successful save. Updating N re-evaluates cards already exposed during the current home visit without counting them again. The latest settings are checked again before a queued action executes.

### 11. beginHomeVisit

**From**: content-shared.js (home runtime)

**To**: background.js

```javascript
{ action: 'beginHomeVisit', visitId: 'home-visit-uuid' }
// Success:
{ success: true, visitId: 'home-visit-uuid' }
// Failure:
{ success: false, error: 'invalid_request' } // or 'storage_error'
```

Registers the current visit for `sender.tab.id`, retaining `sender.documentId` when available. Registering the same visit and document again preserves its recorded videos. A different visit replaces the tab's previous visit record without resetting cumulative counts. The content script creates a new visit for initial home entry, reload, home navigation/refresh, or a restored page after `pagehide`; scrolling, tab visibility changes, DOM updates, and settings changes preserve the visit.

### 12. endHomeVisit

**From**: content-script.js (navigation or pagehide)

**To**: background.js

```javascript
{ action: 'endHomeVisit', visitId: 'home-visit-uuid' }
// Success:
{ success: true, visitId: 'home-visit-uuid' }
// Failure:
{ success: false, error: 'stale_visit' } // or 'invalid_request', 'storage_error'
```

Removes only the matching tab/document visit record. A delayed end request cannot close a newer visit. Cumulative video counts remain unchanged. Later exposure requests for the closed visit return `stale_visit`.

### 13. recordHomeExposure

**From**: content-shared.js (home runtime)

**To**: background.js

```javascript
{ action: 'recordHomeExposure', visitId: 'home-visit-uuid', videoId: 'youtube-video-id' }
// Success:
{ success: true, visitId: 'home-visit-uuid', count: 3, expiresAt: 1800000000000 }
// Same visit, already counted and now expired:
{ success: true, visitId: 'home-visit-uuid', count: 0, expiresAt: 0 }
// Failure:
{ success: false, error: 'stale_visit' }
// Other errors: 'invalid_request', 'filter_disabled', 'storage_error'
```

The home adapter reports a card only while the document is visible and at least 50% of the card is inside the viewport, including after scrolling. Content-side recording requires signed-in state and enabled global, home, and repeat filters. Background recording independently checks the three switches, the tab/document visit identity, and a nonempty video ID containing only letters, digits, `_`, or `-`.

The content script sends registration before exposure records; it may send a record while the registration response is pending so a briefly visible card is still counted. The background serializes both operations in receipt order.

The first successful `(visitId, videoId)` record increments the shared count and sets `expiresAt` to 90 × 24 hours after that record, in Unix milliseconds. At `now >= expiresAt`, the previous count is no longer valid, even before storage cleanup. The next counted appearance on a new visit starts at 1 with a new expiry.

A duplicate request returns the current shared count and expiry, including updates from other tabs. If the visit already counted this video and its record has expired, the response contains `count: 0, expiresAt: 0`. Retries and settings changes never extend the deadline. The background acknowledges an increment only after saving the count and visit together. A lost reply or service-worker restart cannot cause a retry to count twice. Storage errors never return an estimated count.

The runtime retains the count and expiry as that video's snapshot for the current visit and rejects responses for a closed visit. Other tabs' later increments are not broadcast into existing snapshots. Before executing a queued action, the runtime checks that the snapshot is still valid. A card with no current exposure or an expired snapshot can still qualify by upload age.

A qualifying reply re-evaluates just that video. The runtime looks up the card from the latest scan, checks its eligibility and ID, and searches for a replacement only if the cached card is no longer valid.

### 14. setMixFilter

The popup sends the following message to the background.

```javascript
{ action: 'setMixFilter', enabled: true }
```

`enabled` must be a boolean. The background returns `{ success: true }` and broadcasts `applyFilter` after saving. On failure it returns `{ success: false, error: 'invalid_settings' }` or `{ success: false, error: 'storage_error' }`.

This rule defaults to OFF. With global and Home filtering enabled and YouTube signed in, it queues Home Mixes whose playlist ID starts with `RD`. A Mix uses its own playlist ID for deduplication and never contributes to its first video's appearance count. Upload age and repeat count apply independently to ordinary videos.

## MAIN World Events

Content and MAIN world scripts communicate through window `CustomEvent`s:

```javascript
// youtube-skip-action
{
  videoId: 'yt-skip-home-request-id', // Request ID, not the YouTube video ID
  targetVideoId: 'youtube-video-id', // First video for a Mix, null for a playlist-only link
  targetPlaylistId: 'RDexample', // Home Mix only, otherwise undefined
  pageType: 'home', // 'home' or 'watch'
  pageUrl: 'https://www.youtube.com/',
  loggingEnabled: false
}

// youtube-skip-cancel
{ videoId: 'yt-skip-home-request-id' }

// youtube-skip-response
{ videoId: 'yt-skip-home-request-id', success: true, method: 'api' }
```

Only one MAIN world action may run at a time. Overlapping requests return `action_busy`. The page URL and the card's video and Mix playlist IDs are checked before execution and after asynchronous waits. Cancellation and page navigation stop pending waits. An already submitted feedback request cannot be undone by cancellation.

Command discovery searches legacy renderer data (`data`, `__data.data`, and `__data`) and current view-model data (`rawProps.data` and `componentProps.data`), reading function-valued sources before searching for an explicitly identified "Not interested" feedback command.

The search checks explicit `videoId` values against `targetVideoId`. A Mix must match `targetPlaylistId` in the card link and in any explicit `contentId` or `playlistId`. For ordinary videos, `contentId` must match the video ID. Home video requests also reject stale Mix playlist IDs. A conflicting entry disqualifies the entire command batch, even if an earlier entry contains feedback. The search can still use a matching source. If it encounters a conflict and finds no usable command, it returns `stale_target`. The script rechecks the page URL and card link immediately before calling the resolver.

Execution uses the first callable YouTube method among `resolveCommand`, `resolve`, and `handleCommandWithCommandHandler`. The legacy methods receive the command alone. The last method also receives the card's menu button as its element context, falling back to the card itself when that button is absent. Missing capabilities return `missing_command` or `missing_resolver`; the card remains visible. There is no UI fallback: the extension does not open menus, click menu items, or dispatch Escape. If a user menu is already open, `menu_busy` defers feedback without changing that menu. These methods are YouTube internals, not a public API contract.

The extension temporarily suppresses `focus`, `scrollIntoView`, `window.scrollTo`, and `window.scrollBy` during the synchronous resolver call, then restores the previous methods in `finally` before waiting for its result. Separate persistent wrappers for `focus` and `scrollIntoView` guard only the actual hidden results belonging to this extension's actions. They block programmatic calls on a guarded result or its descendants while focus is outside that result; unrelated controls delegate to their native methods. This also covers delayed attempts to focus the result's Undo control after the command has returned.

A trusted `pointerdown`, `keydown`, or `focusin` event in a result releases protection for that automatic action, allowing direct user interaction and Undo. Protection records include the action ID; if YouTube reuses the same result element for a later automatic action, its protection is enabled again. The extension never restores saved scroll coordinates or focus after waiting. Asynchronous `window.scrollTo`/`scrollBy` calls and layout changes are outside this guard, and live browsing behavior requires browser verification.

Success (`method: 'api'`) requires a new visible `.ytDismissibleItemReplacedContent` belonging to the target card or its replacement. The confirmed result receives `data-youtube-skip-result-id` with the request ID; only that result receives its reason and title. The reason is the upload age or `[홈에서 누적 N회 노출]` for repeat filtering. If both conditions qualify when the action executes, the repeat reason takes precedence. This confirms YouTube's page result, not server-side persistence. Failures include `missing_command`, `missing_resolver`, `command_failed`, `result_timeout`, `cancelled`, `stale_page`, `stale_target`, `action_busy`, and `menu_busy`. A missing MAIN-world response is reported as `timeout` by the shared runtime.

Mix results display `[믹스 재생목록]` and the playlist title. Supported video, playlist and Mix labels such as `Video removed`, `Playlist hidden`, `동영상 숨김`, or `재생목록 숨김` are replaced with the reason and title on separate lines. Text inside buttons and links is excluded so Undo and feedback controls retain their labels and behavior. If no supported label is found, the result receives an accessible reason/title label without replacing other visible content.

Only `action_busy` is retried immediately, up to the queue's three-attempt limit. `menu_busy` releases the pending marker for a later scan; cancellation and stale page/target failures also release unfinished work. Command, result, and response-timeout failures prevent resubmission while the failed marker remains on the same card element for the same video. Runtime restart or card replacement can re-evaluate the video. Failed actions do not increment Skipped.

## Storage Keys

All extension state is stored in `chrome.storage.local`:

- **`filter_threshold`**: Current time threshold ('1day', '2days', '3days', '4days', '5days', '1week', '2weeks', '1month', '3months', '6months')
- **`filter_enabled`**: Boolean indicating if filter is active (true/false)
- **`home_filter_enabled`**: Boolean indicating if home feed filtering is active
- **`watch_filter_enabled`**: Boolean indicating if watch-page recommendation filtering is active
- **`repeat_filter_enabled`**: Boolean enabling cumulative home exposure filtering; defaults to `false`
- **`repeat_exposure_threshold`**: Minimum cumulative exposure count N; safe integer of at least 2, defaults to `3`
- **`mix_filter_enabled`** enables automatic feedback for Home Mix playlists and defaults to `false`.
- **`logging_enabled`**: Boolean indicating if debug logging is active
- **`home_exposure_history`** stores the active visit and recorded videos for each tab, plus the shared `legacyExpiresAt` deadline for undated records.
- **`home_exposure_counts_<prefix>`** stores each video's `{ count, expiresAt }` shared by tabs in the same Chrome profile. The prefix is `videoId.slice(0, 2)`.

```javascript
{
  home_exposure_counts_yo: { 'youtube-video-id': { count: 3, expiresAt: 1800000000000 } },
  home_exposure_history: {
    legacyExpiresAt: 1799000000000,
    visits: {
      '123': {
        id: 'home-visit-uuid',
        documentId: 'chrome-document-id', // null if unavailable
        seen: ['youtube-video-id']
      }
    }
  }
}
```

The background migrates legacy `home_exposure_history.counts` into prefix keys while preserving active visits. If migration fails, the original history remains available for the next attempt. Undated numeric counts, including those already in prefix keys, receive a shared 90-day grace period from the first cleanup. Subsequent cleanups and restarts preserve `legacyExpiresAt`. A new counted appearance gives that video its own `expiresAt`.

The background serializes exposure operations. Each new exposure updates only its prefix's counts and the visit history in one storage write. Concurrent tabs cannot overwrite an increment, and an A-tab → B-tab → A-tab retry does not increment A twice. A worker restart reloads this persistent state. Tab removal clears that tab's visit. Browser startup clears all visits.

The background removes expired records on installation, update, browser startup and daily via `chrome.alarms`, even with filtering disabled. Expiration preserves the current visit's `seen` list. Feedback success or failure leaves expiration unchanged. A failed storage write returns `storage_error` for the request and preserves the last committed values.

---

## Error Handling

- If content script is not loaded on a tab, `chrome.tabs.sendMessage()` fails silently (wrapped in `.catch()`)
- If storage keys are missing, defaults are applied (1month, enabled=true, repeatEnabled=false, repeatThreshold=3, mixEnabled=false)
- Filtering starts only after saved settings and the MAIN world script are loaded and YouTube is confirmed signed in
- If the YouTube page is signed out, content script stops the active runtime and shows a sign-in notice; unknown authentication pauses filtering without assuming sign-in
- Home and watch cards use upload metadata first, then a standalone age in the card's accessibility label. The adapters skip the title portion of a composite label. If neither source provides an age, a confirmed repeat count can still qualify a home card.
- Repeat settings/exposure messages return `{ success: false, error }` for invalid input, a disabled repeat filter, a stale visit, or a storage failure as documented above. Failed storage does not count the video or acknowledge a successful save

---

## Flow Examples

### User selects a new threshold

1. User clicks dropdown in popup
2. `popup.js` sends `setThreshold` message to `background.js`
3. `background.js` stores new threshold in `chrome.storage.local`
4. `background.js` queries all YouTube tabs and sends `applyFilter` message
5. `content-script.js` receives `applyFilter`, fetches new threshold, evaluates feed
6. Unfinished cards are re-evaluated; videos at least as old as the new threshold are queued

### User disables filter

1. User unchecks enable toggle in popup
2. `popup.js` sends `setFilterEnabled` message to `background.js`
3. `background.js` stores `enabled: false` in `chrome.storage.local`
4. `background.js` broadcasts `applyFilter` message to all YouTube tabs
5. `content-script.js` stops the runtime, cancels the pending action, and clears unfinished card markers

### A home video reaches its cumulative exposure threshold

1. With global, home, and repeat filtering enabled and YouTube signed in, the runtime registers the home visit with `beginHomeVisit`.
2. A card becomes at least 50% visible in the foreground document, initially or through scrolling.
3. `recordHomeExposure` saves its first exposure for that visit and returns the cumulative count and expiry. Re-scans and re-scrolling in that visit leave both unchanged.
4. The shared queue accepts a card when the upload-age condition OR the repeat count meets the current setting; satisfying both conditions creates one queued action.
5. The queue rechecks the video ID and latest settings before execution. A confirmed hidden result updates `Skipped` and displays the reason; exposure history is preserved.

For N=3, appearances on visits 1, 2, and 4 yield counts 1, 2, and 3 if each gap between counted appearances is under 90 days. If visit 4 is 90 days or more after visit 2, the count on visit 4 starts at 1. `/watch` uses its existing age filter and does not record home exposure counts.

---

## Debugging

Enable console logging in:
- **popup**: Open the popup, right-click it, then choose Inspect
- **background**: `chrome://extensions/` → YouTube Feed Filter → Service worker (Inspect)
- **content-script**: YouTube.com → F12 → Console (marked as "content-script")
