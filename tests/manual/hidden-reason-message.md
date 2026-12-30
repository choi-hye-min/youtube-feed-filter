# Hidden Reason Message

## Home and Watch Pages

1. Load `src/` as an unpacked extension and enable filtering.
2. Choose a threshold that will match visible recommendations.
3. Open the YouTube home page and wait for a matched card to be processed.
4. Confirm YouTube's hidden-video result card appears.
5. Confirm the previous `동영상 숨김` text changes to `[N일전 업로드]` on the first line and the video title on the second line.
6. Repeat on the `/watch` recommendation list.
7. Confirm undo and feedback buttons remain usable.
8. Confirm the browser console has no extension errors.

## Home power-off effect

1. In English and Korean, test a visible Home card that meets only the upload-age rule, then
   a recent card that reaches the [repeat threshold](home-repeat-exposure.md).
2. Once YouTube confirms each automatic hide, check for one 560 ms CRT power-off effect on that
   card. Confirm the reason and title remain visible, Skipped increases once, and YouTube’s
   Undo restores the video. Neighboring cards and the scroll position should stay put.
3. Confirm no effect on `/watch`, for offscreen cards, or when an action fails to hide a video.
4. In Chrome DevTools, open Rendering and emulate `prefers-reduced-motion: reduce`. Repeat the
   Home check. The reason, title and Undo should appear without animation.
