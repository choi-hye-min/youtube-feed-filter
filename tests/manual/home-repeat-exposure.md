# Cumulative home appearances

Use a test YouTube account for live verification: submitted feedback changes recommendations.
Run the scenarios in English and Korean. Use recent videos below the upload-age threshold so
the age rule does not submit feedback before the repeat rule can be tested.

## Settings and appearance counting

1. Reload the extension and YouTube. Confirm the Home appearances switch starts OFF with a count of 3.
2. Enable the global, Main Page, and Home appearances switches. Confirm 2 and larger integers save;
   empty, fractional, negative, and 1 values show validation and do not change the saved setting.
3. Set N to 3. Choose a video with no prior count (A) and bring at least half its card into view.
   Confirm one `Home ×1` or `홈 노출 1회` badge beside the view count and upload age.
   Scroll away and back several times. Confirm the badge stays at 1 with no repeat feedback.
4. Refresh the home feed using the logo, then expose A again. Confirm the badge shows
   `Home ×2` or `홈 노출 2회` and leaves the thumbnail and duration unobstructed.
5. On the next home visit, keep A offscreen or use a feed without A. Confirm its total stays 2.
6. On a fourth visit, expose A. Confirm one interest-feedback action and a hidden result showing
   `[홈에서 누적 3회 노출]` with A's title. Confirm Skipped increases only after the result appears.
7. Repeat with cards reached by scrolling. Loaded cards below the viewport and cards in a hidden
   tab must not be counted until the tab is visible and at least half the card is on screen.

To inspect a record, its effective count and active visits without editing storage, replace `youtube-video-id` with
video A's ID in the extension service worker console.

```javascript
const videoId = 'youtube-video-id';
const key = `home_exposure_counts_${videoId.slice(0, 2)}`;
const stored = await chrome.storage.local.get([key, 'home_exposure_history']);
const history = stored.home_exposure_history;
const record = stored[key]?.[videoId] ?? history?.counts?.[videoId];
const expiresAt = typeof record === 'number' ? history?.legacyExpiresAt : record?.expiresAt;
const count = expiresAt <= Date.now() ? 0 : record?.count ?? record ?? 0;
console.log({ record, count, expiresAt, visits: history?.visits });
```

## Visits, settings, and persistence

1. Change N and the upload-age threshold, toggle filtering OFF/ON, and switch tabs. Confirm these
   operations do not add appearances to the same visit. Lowering N re-evaluates already seen cards.
2. Test home → watch → home, browser Back/Forward, a full reload, and a home logo refresh.
   Each completed home visit counts a visible video once, even with duplicate navigation events.
3. Expose A on a second visible home tab. Confirm the profile total increases once for that tab's
   visit; returning to the first tab does not add another appearance.
4. Stop the service worker, resume use, and reopen the browser. Confirm committed totals survive.
   A new page visit can add one appearance, while retries in an existing visit cannot add another.
5. Disable Home appearances, Main Page, or the global switch during pending work. Confirm the
   badges disappear, repeat actions stop, and no new appearances are recorded. Re-enable and
   confirm the unexpired count returns without an extra appearance or duplicate badge.
6. Sign out and confirm no recording or feedback. Sign in and check normal activation.
7. Raise N while repeat actions are queued. Confirm cards below the new N are not processed by
   the repeat rule; cards matching the independent age rule may still be processed.
8. On a test profile with legacy numeric counts, note several totals before updating. After
   the first cleanup, confirm counts from `home_exposure_history.counts` moved to prefix keys.
   Undated counts share `home_exposure_history.legacyExpiresAt`, 90 days after that cleanup.
   Confirm a browser restart leaves this deadline unchanged.

## Expiration and cleanup

Use a local fixture with a controllable clock for the 90-day boundary checks. Keep the video
below the upload-age threshold so only the repeat rule can trigger feedback.

1. Record A on a new visit and check that `expiresAt` is 90 × 24 hours after the count. Re-scroll,
   retry the same request and change the threshold. Confirm the count and deadline stay unchanged.
2. Start another visit just before expiry and expose A. Confirm its count increases by one and
   the deadline moves to 90 days after the new appearance. Repeat with an undated legacy count.
3. Keep the tab open until the new deadline. Before cleanup runs, confirm an expired snapshot
   cannot trigger repeat feedback. A retry for that visit returns `count: 0, expiresAt: 0`.
   A new visit counts A as 1.
4. Disable filtering and check that the daily alarm removes expired records while retaining
   unexpired entries in the same prefix. Verify cleanup also runs on install, update and browser
   startup. In the worker console, confirm `await chrome.alarms.get('cleanup-home-exposures')`
   reports `periodInMinutes` of 1440.

## Regression and UI

1. Confirm `/watch` age filtering and existing home age filtering still work with repeat OFF.
2. When both rules match, confirm one action and one Skipped increment for the target card.
3. Confirm missing menu actions and unconfirmed results do not count as skipped or erase totals.
4. Confirm hidden-result Undo controls work and neighboring cards keep their own text.
5. Check the popup at normal zoom: labels, number input, disabled states, error text, and keyboard
   focus must fit within the popup without clipping. Capture the updated popup and hidden reason.
6. Check the browser console for extension errors after navigation and settings changes.
7. Change Home appearances or N while a `/watch` action is pending. Confirm the action continues
   without a second submission and no home exposure is recorded for that recommendation.
8. Check narrow cards in light and dark themes. Confirm badges remain readable, never appear on
   ads or `/watch` recommendations, and do not carry over when a card changes videos.

## Verification record

- 2026-10-31: all 79 Node tests and the extension reference/syntax check passed.
- Local Chrome fixture: actual DOM/IntersectionObserver plus background, content scripts, and inject.js
  confirmed A counts 1 → 2 → 2 → 3, one feedback command, one Skipped, the repeat reason, and Undo.
  Repeated scrolling, recycled DOM, and popstate/start/finish ordering did not double-count visits.
  All routes were fulfilled locally, with no live YouTube requests or console/page errors.
- Popup at 390px width: enabled/default height 538px, save error 557px, signed out 600px; no clipping.
- 2026-11-13: signed-in live YouTube displayed cumulative appearance reasons and titles with the
  repeat threshold set to 2. Pointer and keyboard Undo restored videos; successful filtering
  preserved search focus and scroll position. See [the live run record](filter-runtime-lifecycle.md#live-youtube-run--2026-11-13)
  for the tested scenarios and the cases covered only by automated fixtures.


## Local fixture screenshots

The popup uses mocked settings and authentication. The hidden-result card is a synthetic home
fixture showing the extension's actual reason rendering; it is not a capture of live YouTube.

![Home appearances popup](screenshots/home-repeat-popup.png)

![Cumulative hidden reason in the local fixture](screenshots/home-repeat-hidden-fixture.png)
