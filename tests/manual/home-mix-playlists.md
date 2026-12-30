# Home Mix playlists

Run in English and Korean with a local fixture or a test account. Live “Not interested”
feedback changes recommendations. Use recent videos below the upload-age threshold.

1. With fresh settings, sign in and enable **Enable Filtering** and **Main Page**. Check that
   **Hide Mix playlists on Home** below **Home appearances** starts OFF. Leave repeats OFF.
   Confirm a Home Mix (`list=RD…`) remains visible.
2. Turn the Mix switch on with the card in view. Confirm one automatic hide, one Skipped
   increment, the [power-off effect](hidden-reason-message.md#home-power-off-effect), and
   `[믹스 재생목록]` followed by the playlist title. Use Undo and check the card returns.
   Reopen the popup to verify the saved switch.
3. Check that a regular playlist (`list=PL…`), a standalone video titled “Mix” or “믹스 재생목록”,
   and a sponsored card stay visible. Navigate to `/watch` without a full reload and confirm
   changing the Mix switch there leaves recommendations and pending age filtering alone.
4. In a fixture, show a Mix and its first video separately with the same `v` value.
   Enable [Home appearances](home-repeat-exposure.md) at 3 with fresh counts. Bring the Mix
   alone into view with the Mix switch OFF. Its video should have no recorded appearance.
   Show the standalone card, confirm its badge reads 1, then enable Mix filtering.
   Only the Mix should disappear. The video should retain its count of 1.
5. Try a Mix without a “Not interested” command or a confirmed hidden result. Check that
   Skipped does not increase and no effect plays. Turn the switch OFF and load another Mix.
   Confirm it stays visible. Check the switch is disabled when signed out or when either
   parent switch is off, and check the browser console for errors.
