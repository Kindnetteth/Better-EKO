# Changelog

All notable changes to EKO will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
EKO uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
The project is pre-1.0 — the API and feature set are still settling.

## [Unreleased]

## [0.7.3] - 2026-12-09

### Fixed

- 3-band waveform: scrolls at a constant speed in whole screen pixels (no speed wobble, no shimmer), the level lines never reshape once drawn, and the fill colour no longer flickers column to column.
- Sound profiles: switching off a stage that was doing nothing (Output at 0 dB on Original) no longer marks the profile as changed.

## [0.7.2] - 2026-12-09

### Fixed

- Mono files whose container claims two channels (some AAC/.m4a recordings) no longer play at double speed: playback now follows the decoded audio's real channel layout.

## [0.7.1] - 2026-12-09

### Fixed

- Sound editor: switching the Output card off now really bypasses it (no loudness levelling, no output gain).
- History: plays are recorded even when the first poll after a track change arrives before the queue has caught up (seen on Windows).

## [0.7.0] - 2026-12-04

### Added
- **Visualizer, per display:** the Displays menu sets each screen to Off, **Full screen** or
  **Background** (behind all your windows, like a live wallpaper — the opposite of always on
  top). The separate Background button is gone.
- **Visualizer tools without opening it:** right-click the ✦ button in the top bar for
  next / previous / random preset, favourite, hide, pop out, displays, how often presets
  change, crossfade, quality, highlights and favourites.
- **VJ Board** (right-click ✦ → VJ Board…, or J / the VJ button in the visualizer): play the
  visualizer live. Faders in three groups — **Feel** (react, speed, trails, wave),
  **Motion** (zoom, spin, warp), **Light** (strobe speed 2–20 flashes a second, strobe
  amount, hue, colour, brightness) — glide the picture rather than step it. Sixteen pads: a real **Strobe**, **Beat Flash** and **Kick** (the picture punches on every beat), **Flash**
  (snaps on, short tail when let go), **Blackout**, **Invert**, **Mirror** (left/right,
  top/bottom, four ways), **Rainbow**, **Freeze**, hold-to-play **Tunnel**, **Twist** and
  **Shake** (they work on every preset), **Hold Preset** and previous / random / next. A
  beat light and a steady BPM show what the visualizer hears. Every screen draws exactly
  the same frames, effects included.
- **Preset browser on the VJ Board** (Presets ▸): pick a preset and it plays in a preview
  with the music, without touching the screens; **Take** (or Enter, or double-click) sends
  it live. Search, Highlights / Favourites / All, and star favourites right there.
- **MIDI controllers on the VJ Board:** every connected controller is picked up; hit
  MIDI Learn, click a fader or pad, then move a knob or hit a pad to map it. Knobs drive
  faders, pads and buttons fire pads. Pads also have keyboard keys (1–4, Q–R, A–F, Z–V;
  Space flashes, 0 resets).
- **Pop the visualizer back in:** the pop-out window has a button (and P) to put it back in
  the player; the ✦ right-click menu offers "Pop Back In" too.
- **Highlights:** the visualizer now rotates through 62 hand-picked standout presets — the
  most reactive and detailed (Flexi, Martin, Geiss, Rovastar, Eo.S., Zylot …). Turn off
  "Highlights only" for all of them. Plus 28 classic MilkDrop 1 presets.

### Changed
- **A song's own sound is saved as it is:** "Save This Sound for This Song" keeps the sound
  playing at that moment, edits included. Picking or editing profiles later doesn't change
  it; save again to update it.

### Fixed
- **Background visualizer on Windows** now covers the whole screen (no strip uncovered at
  the left and top).
- **Visualizer windows stay in sync** when one opens or closes: the current preset restarts
  on every screen at once, instead of drifting until the next preset.
- Settings changed in one window (favourites, hidden presets, …) reach the visualizer windows.
- **Background from Off on macOS** fills the screen straight away (it needed Full screen first).
- Switching a display from Background to Full screen no longer crashes EKO; Full screen on
  macOS no longer opens a separate Space.
- **Reopening the visualizer joins what's already playing** on your other screens instead of
  picking a new preset.
- **Next / Previous resets the auto-change timer**, so the new preset gets its full time.
- Right-click ✦ → **Close Visualizer Everywhere** closes it on every screen at once.

## [0.6.2] - 2026-12-04

### Added
- **Six new sound profiles:** **Sped Up** (nightcore: faster, higher, brighter), **8D Audio**
  (the song circles your head, rendered binaurally from a measured Neumann KU100 dummy head with directional-band shaping so front and back are clear, in a room whose reflections move with it; use headphones),
  **Outside the Club** (the bass through the walls from the street), **Parking Garage** (a
  long, bright concrete tail with flutter echo), **Stadium** (from the stands: air-softened
  top, a slap off the far side, a huge wide tail) and **Vinyl** (crackle, surface hiss, platter
  wow and a warm, softened top).
- **New effects in Advanced Sound:** **8D** (orbit speed, depth) and **Vinyl** (crackle,
  surface noise, wow). **Speed** now goes up to 150% as well as down.
- **Per-song sound profiles:** in the sound picker, "Use this profile for this song only".
  That song switches to its profile whenever it plays; every other song keeps yours.
- **Visualizer on several displays:** the 🖥 button on the visualizer's bar lists your
  screens; switch any on to fill it with the visualizer. Every screen draws the identical
  frame: the leading window shares each frame's audio, clock and random seed.
- **Playlists:** drag songs to reorder (now works on Windows and macOS). **Select** on any
  album, playlist or folder page picks several songs (click, Shift-click for a range) to play,
  play next, queue, add to a playlist, add to the library, or remove from the playlist.
- **Add to Library** for playlist songs that aren't in your library (the playlist's ⋯ menu,
  or Select).
- **Remove Folder from Library** in a folder's menu; the library quietly rescans when you come
  back to EKO, so songs and folders deleted on disk disappear on their own.

### Changed
- **Meters are smooth:** they read the engine every frame instead of ~30×/s, the waveform
  and spectrogram scroll continuously by time (sub-pixel), and analyzer and loudness bars
  glide between readings. The waveform, spectrogram and loudness graph keep scrolling when
  paused, like a hardware meter. Full-screen meters are far cheaper to draw.
- **Simple Now Playing** has a new backdrop for songs with art: a soft wash of the cover's
  main colour rising from the bottom, instead of a heavy blur that flickered and ended in a
  hard frame. Songs without art keep the plain background.
- The **loudness meter's** big number is short-term loudness (integrated is listed below).
- The **stereo meter** draws at full screen resolution (it was soft on Retina screens).
- The visualizer's controls reliably hide after 2.5 s without mouse movement (Windows).
- Clicking a song in **History** plays just that song (the queue becomes that one song).

### Fixed
- **Profiles no longer play quieter than the original.** Each profile turns down by its
  biggest EQ boost to leave room (In the Car, Sub Heavy… up to −10 dB), and Keep loudness
  could only give 3 dB back. Now it restores the full level (up to +10 dB) through a new
  look-ahead limiter that sees peaks 2 ms early and stays clean, and it backs off on its
  own before the limiter would have to work hard. Shower and Underwater no longer turn
  down on purpose; Next Room still does (it's behind a wall).
- **Shuffle is a real shuffle:** turning it on reorders the queue (the playing song on top,
  the rest in random order), so Up Next shows exactly what plays next, top to bottom, and
  Previous goes back to the song you just heard. Turning it off restores the original
  order. Playing an album or playlist with shuffle on starts from the song you picked.
- **Normalization:** a song set to repeat no longer plays one repeat too loud (its loudness
  was measured after the repeat was already queued). A file played for the first time with
  normalization on is measured before it starts, so it never opens at the wrong level.
- **Effects and EQ apply from the first sample:** a new session starts with the sound
  profile, EQ and speed already settled instead of fading in from flat over the opening.
- **Windows:** the visualizer's pop-out button no longer freezes the player; the window can
  be dragged by its top edge while the visualizer is open; songs without artwork no longer
  all show the same cover (a stray Folder.jpg is only used in a folder that is one album).
- **Compact mode:** opening a file with EKO brings the mini player forward instead of also
  showing the full window.
- The **sound profile** popover on Now Playing stays on screen (flips above and scrolls when
  there's no room).

## [0.6.1] - 2026-12-01

### Fixed
- **Artwork:** a song without art no longer shows another song's cover (every song in an
  album used to show the album's first song's art). Album, artist and folder covers use the
  first song that actually has art.
- **Playlist covers** are a 2×2 of songs that have art, from different albums where possible;
  if fewer than four have art, the rest show the default art.
- **Folders** lists only the folders you added (each with everything inside it), not every
  subfolder as a folder of its own.
- Artists stored as several values in one tag now read as "A, B".
- **Audio interfaces:** on interfaces with more than two outputs, EKO copied the song into
  outputs 3 and up, which interface mixers usually send to the same monitors, so it played
  doubled (+6 dB) and clipped. Extra outputs are now silent, and interfaces with more than
  eight outputs no longer risk crashing the audio thread.
- **Switching output** while paused now moves playback to the new device (before, resuming
  carried on through the old one). With "System Default" chosen, EKO follows the system when
  the default output changes (an interface or headphones plugged in), at the same position,
  and the OUTPUT readout says "System Default".
- **No more limiter pumping:** built-in profiles leave headroom for their EQ boosts, and Keep
  loudness never adds more than 3 dB.

### Added
- Up Next: drag songs to reorder (now pointer-based, so it works reliably on macOS and
  Windows), and a full right-click menu: Play Now, Play Next, Add to Playlist, Add to
  Library, Show in Finder / File Explorer, Export with Sound, Remove.
- Right-click the playing song (Now Playing, or the bottom bar) for the same menu.

## [0.6.0] - 2026-11-29

### Added
- **Export a song with its sound.** Sound ⋯ ▸ Export Song with This Sound… (or Export song… in
  the sound picker): tick MP3 (320 kbps), WAV (24-bit) or both, and it's saved to Downloads
  with the song's tags and artwork, titled "Song (Slowed)". It renders in the background in a
  few seconds — the music keeps playing — and reverb and echo tails ring out in full instead
  of being cut off. Works on macOS and Windows.
- **Sound profiles and effects.** Pick a sound from the pill on Now Playing (or press E):
  Original; Vibes (Slowed, Dreamcore, Sub Heavy, Tape); Places (Next Room, In the Car,
  Festival, Club, Concert Hall, Bathroom, Shower, Underwater); Devices (Phone Call, Old Radio, Phone
  Speaker); or your own. Each one models the real thing — the measured transmission loss of a wall next
  door, cabin gain in a car, air absorption and slap-back at a festival, the 300 Hz – 3.4 kHz
  telephone band — and tests pin those traits. The Sound editor below
  the analyzer shows the whole chain — Slowed (speed), Equalizer, Filter, Compressor,
  Saturation, Stereo width, Delay, Reverb (room size, decay, damping, wet/dry, pre-delay,
  width) and Output (keep loudness, trim) — with a switch and a few controls per effect and
  more behind "More". Save, Save as New, Rename, Duplicate, Delete, Revert. Switching and
  editing glide smoothly with no clicks; loudness stays steady; peaks never pass −1 dBFS.
  "Original" stays bit-perfect. The Simple EQ is gone; an old one becomes a "My EQ" profile.
- **A cleaner library.** Albums, Artists, Tracks, Folders and Playlists were reworked:
  - Artists and Playlists are cover grids (playlists show a mosaic of their albums).
  - Tracks shows artwork, artist, album and length, with sorting.
  - Album, artist, playlist and folder pages have Play, Shuffle and a ⋯ menu.
  - Every song, album, artist, folder and playlist has a full right-click menu: Play, Play
    Next, Add to Queue, Add to Playlist ▸, Go to Album / Artist, Show in Finder, Remove.
  - Back returns to where you were, scrolled to the same place; clicking a sidebar section
    returns to its top level. Playlists can be reordered by dragging.
- **Import playlists** from Evermusic, Apple Music /
  iTunes, MusicBee, or .m3u / .pls / .xspf files: File ▸ Import Playlists… (Windows: ⋯ menu,
  or Settings ▸ Library). Songs are matched to your files or your library, and anything not
  found is listed.
- **Visualizer modes:** F full screen, P pop out into its own window, B background (behind all
  your windows, like a live wallpaper, at reduced cost), M cycles them. Favourite moved to S.
  The controls now hide properly on Windows.

### Removed
- Google Drive (added briefly during 0.6 development).

## [0.5.2 – 0.5.5] - 2026-11-28

### Added
- **MilkDrop visualizer** (Butterchurn, with the base and Extra preset packs), fed straight from
  the engine output. Press V or use Visualizer ▸ On. Keys: ←/→ presets, R random, F favourite,
  X hide, N name, Esc close. It has its own **Visualizer** tab in Settings (auto-change, blend,
  quality, favourites only, restore hidden presets). Meters now have their own **Meters** tab.
- **Volume normalization** replaces ReplayGain: a simple on/off, like streaming services.
  Each file is measured once (EBU R128 loudness and 4× true peak) and cached. The target
  defaults to −14 LUFS (the streaming standard; −16 and −18 available), and the gain never
  pushes a peak above −1 dBTP. Server tracks use their ReplayGain tags.
- **Soft clipper** on the output (Settings ▸ Audio, on by default). EQ boosts saturate gently
  instead of hard-clipping.
- Click the signal-path seal to see *why*: resampled, EQ, volume, normalized.
- Windows: **Play next in EKO** in Explorer's right-click menu for audio files.
- A visualizer button in the top bar.
- Windows: a "⋯" menu in the title bar with what macOS keeps in its menu bar: open files, add
  folder, visualizer, mini player, sleep timer, Settings and About.
- The NORM menu explains normalization, sets the target loudness, and shows how loud the
  current song measured and how much EKO changes it.

### Changed
- Volume, seek, pause and resume are click-free (short fades and gain smoothing). The output is
  still bit-perfect whenever nothing is changing the signal.
- History keeps one entry per song (newest play on top, with a play count).
- Playing a song that is already in Up Next jumps to it instead of adding it again.
- After a track ends, moving the slider and pressing Play starts from the slider position.
- Repeat-one shows a “1” on the repeat button.
- Clicking the now-playing strip while on Now Playing switches between the simple and
  advanced views, with a transition. The simple view is redesigned.
- Up Next never holds the same song twice; adding one that is already there moves it, and
  older saved queues are cleaned on launch.
- Opening files (double-click, Open With, drag and drop) replaces Up Next with what you opened.
- Space always plays/pauses, Tab no longer moves a focus highlight around the player, and
  clicked buttons don't stay highlighted.
- Visualizer buttons no longer also seek the song.
- The OUTPUT and NORM menus are no longer hidden behind the analyzer.
- Opening a file from Finder while EKO is closed no longer crashes it at launch.
- When the queue has played to the end, Play starts again from the top (move the slider back
  first to replay the last song from there instead).
- Turning normalization on applies to the song already playing (it used to wait for the next).
- The Now Playing signal card keeps showing SOURCE / OUTPUT while the path is re-checked
  instead of disappearing.
- Long gapless sessions no longer keep every played song in memory, and adding decoded audio
  can no longer stall playback.
- Reading covers, tags and file checks no longer happens on the main thread, so a slow or
  offline drive can't freeze the window.
- Playlist covers use the first albums that actually have artwork.
- Compact player: default artwork for tracks without art, and no dark square corners.
- About: describes EKO as a macOS and Windows player and links to Better EKO on GitHub.


Everything below reflects what has been built and verified to compile and run.

### Added
- **Settings (⌘,)** — EKO ▸ Settings… with General, Audio, Library, Playback, Server and About.
  Theme, accent, output device, ReplayGain, folders, servers and scrobbling moved here from the
  sidebar and top bar.
- **Open audio files from Finder** — EKO registers MP3, M4A/M4B (AAC/ALAC), AAC, WAV, AIFF/AIFC,
  FLAC, Ogg and CAF, so it appears in Open With and can be the default player. Files opened while
  EKO runs go to the running instance; several files at once play in order. File ▸ Open… (⌘O).
- **History** — every play is recorded (newest first, grouped by day) and can be replayed.
  Moved/deleted files are marked and never played; clearing history never touches files.
- **Local library** — multiple folders, individually added files, *Remove from Library* (hides
  the track, never deletes it), *Show in Finder*, and playlists for local files.
- Automatic, quiet reconnection to the saved server with backoff.
- **Spectrum analyzer** — a calibrated real-time analyzer replaces the LED display: 4096-point
  FFT of what is audible, 96 log bands from 20 Hz to 20 kHz on a true log axis with dBFS and Hz
  gridlines. Settings ▸ Audio: mono or split-band colours (lows red, mids green, highs blue),
  slope (0 / 3 / 4.5 dB/oct) and peak hold.
- History: *Add to Library* in the right-click menu for local tracks.
- **Meters** measured on what the output plays (after EQ and ReplayGain, before volume):
  Spectrum (bars/line, RGB split, cursor dB / Hz / note readout), Spectrogram, 3-Band scrolling
  waveform, Loudness (BS.1770-4 / EBU R128 momentary, short-term, integrated, LRA, 4× true
  peak, selectable target) and Stereo (goniometer, correlation, peaks).
- **Advanced EQ** — an 8-band parametric EQ with a graph editor: bell, shelves, notch and
  12/24/48 dB/oct Butterworth cuts over the live spectrum.

### Changed
- The volume knob is replaced by a compact slider with a mute button; mute is remembered.
- EKO remembers the chosen source (Local / Server) and no longer shows a connect popup at launch.
  First launch starts on Local; an unreachable server shows an inline notice with Retry.
- Sidebar: *Library* (Albums, Artists, Tracks, Folders) and *Your Music* (Playlists, History,
  Now Playing); configuration controls removed.
- Opening files from Finder switches to Now Playing.
- Closing the window hides it while music keeps playing; the Dock icon brings it back
  (it used to destroy the window, leaving nothing to reopen).
- Back-to-back replays of the same track fold into one History entry (×N).
- Meters polished: every view scales to its panel; Loudness redrawn fully in-panel; smoother
  192-band spectrum with a frequency-gradient option; bolder smoothed 3-band lines; stereometer
  with band-coloured points (polar on a dB radius, or Lissajous) and L/R peak meters.
- Advanced EQ: click-and-drag creates bands (edges create low/high cuts), nodes stay inside
  the graph, scrolling a node changes Q without scrolling the page, ±6/12/18/30 dB range,
  bandwidth marker.
- Switching the output device continues from the current position instead of restarting the
  track.
- ReplayGain switches to the next track's gain at the exact gapless seam sample (it could lag
  by a player tick before).
- Updates now come from github.com/Kindnetteth/Better-EKO releases, signed with this project's
  own key; an Update button appears in the top bar when one is available. Publishing a GitHub
  release builds the universal `.dmg` automatically.
- Advanced EQ: bands are placed by clicking the curve (ghost node preview) or double-clicking;
  shelves sit between the edge cut zones and the bell area.
- Hover explanations on meter readouts (M / S / I, LRA, true peak, correlation …).
- Click the artwork in Now Playing for a simple big-cover view.
- Tracks without artwork show a default cover instead of a grey square.
- 3-band waveform lines are vivid, saturated red / green / blue with a dark edge.
- **Windows build** — the release workflow also produces a per-user Windows installer with file
  associations; opening files while EKO runs goes to the running window; closing the window
  quits; Ctrl shortcuts replace the macOS menu. CI checks that Windows still compiles.
- Windows looks native: EKO's own dark title bar with Windows 11 caption buttons (no grey
  system bar), a proper multi-size app icon, thin themed scrollbars, publisher details in the
  installer, and media keys / the Windows media overlay control playback.
- "Download update" button in the top bar; updates are also checked when the window regains
  focus (at most every 30 minutes), in addition to launch and every 6 hours.
- Meters cost nothing when hidden: the engine computes the waveform/stereo detail and FFT only
  while a view polls, and polling pauses while the window is hidden.
- Hover explanations only on labels/readouts, after the pointer rests still for ~0.85 s.
- Wider EQ zones for quick low/high cuts and shelves.
- Paths with `\` separators are handled throughout the library, history and Now Playing.
- Now Playing redesigned: larger artwork with a placeholder, readable title and artist/album
  (folder name for untagged files), queue position, and a slimmer signal-path line. The EQ gets
  a dB scale, a 0 dB detent, per-band gain readouts, 0.5 dB snapping, double-click to reset,
  keyboard control and an on/off switch.
- An item that won't open during auto-advance (moved/deleted file) is skipped and named
  instead of stopping playback (up to 3 in a row).

### Fixed
- A boosted shelf with a high Q produced NaN filter coefficients, which silenced playback until
  the EQ was reset. Shelf Q is now capped to its valid range, invalid filters are never used, and
  the audio thread recovers from any non-finite sample.
- The server-password note claimed the macOS Keychain; passwords are actually kept in EKO's
  private app data (owner-only file). The wording now says so.
- The spectrum's lowest bands all read the same FFT bin (1024-point FFT, 43 Hz bins), bands were
  not tied to real frequencies, levels were uncalibrated, and the window sat ahead of the
  playhead. All four are fixed.
- The fallback resampler (used only when the device can't run at the file's rate) restarted its
  phase and truncated output on every decoded packet, dropping samples and clicking. It now
  streams continuously across packets.
- A mono (or narrower-than-device) file no longer forces the device default rate; EKO now keeps
  the file's native rate and up-mixes.
- Opus and WMA files were listed in the library but can't be decoded by the engine; they are no
  longer scanned. Raw `.aac` and `.caf` files, which play but have no tags lofty can read, are no
  longer silently dropped from scans and drops.
- Adding several files no longer fails entirely when one of them is unreadable.
- Removing a track that is queued twice removed both copies.
- Engine playback errors ("Couldn't play …") are shown in the transport instead of only the log.

## [0.4.38] - 2026-09-17

### Fixed
- **Playback no longer stops when EKO is in the background.** With the window hidden or
  minimised, EKO stopped at the end of each track and only carried on once you brought it back.
  The next track now starts on time whatever the window is doing, and ReplayGain, scrobbling,
  the sleep timer and the lock-screen card keep up with it.
- **The mini player moves on to the next track.** In mini-player mode, playback stopped at the
  end of every track.
- **Changing tracks with an output device selected no longer leaves the previous track
  playing.** With a specific output chosen, such as a DAC, every track change kept the old track
  running underneath the new one, and pause couldn't stop it.
- **Media keys and Control Center respond straight away** while the main window is hidden.

### Changed
- **Removing the track that's playing lets it finish,** then playback continues with the track
  that followed it. It used to jump back to the top of the queue.
- **The sleep timer's "End of track" stops at the end of the track** and leaves the next one
  ready, so pressing Play carries on from there.
- **Tracks reached through a gapless transition are scrobbled.** Previously only the first track
  of an uninterrupted run was.

## [0.4.37] — 2026-08-24

### Fixed
- **The window's close button works again.** Since 0.4.33 clicking the red button did nothing,
  leaving ⌘Q or the EKO menu as the only way to quit.

### Added
- **Tracks now lists your whole server library.** The section stayed empty until you typed a
  search; it now loads every track on your server the first time you open it, filling in as it
  goes. Searching still narrows to the server's own matches.

### Changed
- **Server search returns up to 200 matching tracks**, up from 50 — enough to find a song in a
  library too large to browse.

## [0.4.36] — 2026-07-30

### Fixed
- **Your whole server library now loads.** EKO fetched only the first 500 albums and stopped, so
  larger libraries silently appeared truncated. It now pages through every album, showing the
  first page immediately and filling in the rest behind it.
- **Search actually searches your server** — including by song title, which wasn't possible
  before. Previously the search box could only filter the albums already on screen.

### Changed
- The server address field no longer comes pre-filled with a placeholder address you had to
  clear first.

## [0.4.35] — 2026-07-28

### Changed
- **The visualizer now opens from the menu bar** (**Visualizer ▸ On**) instead of a top-bar
  button, matching the rest of EKO's native-menu design.

## [0.4.34] — 2026-07-28

### Added
- **Free GPU visualizer (Galaxy).** A full-window particle-galaxy visualizer, driven live by
  the audio, is now free — open it from **Visualizer ▸ On** in the menu bar. Two additional
  presets (Cymatics, Murmuration) remain Pro.

## [0.4.33] — 2026-07-28

### Fixed
- **Volume (and other settings) reset after quitting mid-playback.** Autosave was debounced
  (2500ms) and re-armed on every playback tick (~8x/sec), so the pending write could never
  fire while a track was playing — quitting during playback silently dropped whatever changed
  that session. State is now flushed synchronously right before the window closes.

## [0.4.32] — 2026-07-28

### Added
- **Accent color picker.** A free swatch row in the top bar (orange/violet/blue/teal/graphite/cyan)
  lets you pick an accent color without needing Pro — this was already free at the engine/store
  level but had no in-app control after the old Customize panel was removed.

## [0.4.31] — 2026-07-13

### Fixed
- **Paste now works in text fields (Cmd+V).** Added a native macOS Edit menu, so Cmd+X / C / V / A
  and Undo/Redo work in inputs — most importantly pasting a password on the server connect screen.
  (macOS routes these shortcuts through the app's Edit menu, which EKO was missing.) Thanks to
  @rtconner (#3).

## [0.4.30] — 2026-07-10

### Fixed
- **"Download & Install" button styling.** The update-panel button now shows its intended
  accent colour (it had been rendering muted grey) and no longer carries a stray hard-edged
  border — it's a clean raised pill matching the transport controls.

## [0.4.29] — 2026-07-10

### Fixed
- **Spectrum/EQ display now renders on older macOS.** On older macOS versions the Now Playing
  spectrum could appear frozen or blank (a modern canvas API was missing from the system
  WebView); it now draws everywhere EKO runs.
- **Lower CPU during playback on older Intel Macs.** The spectrum and level-meter animations are
  capped to ~30fps and no longer run a runaway redraw loop — noticeably easier on older hardware
  (calmer fans).

### Changed
- Evened out the sidebar module spacing.
- README: the prebuilt DMG is correctly described as **universal** (Apple Silicon + Intel).

## [0.4.28] — 2026-07-07

### Changed
- **Tidier "update available" panel.** Release notes are now a short teaser instead of a
  wall of text, and the "Download & Install" button sits on its own line (no more awkward
  wrapping), with "Later" beneath it.

## [0.4.27] — 2026-07-07

### Fixed
- **Connecting to servers on your local network (macOS 15+).** EKO now declares Local
  Network usage, so macOS prompts to allow it — previously a signed build could be silently
  blocked from reaching a Navidrome server by its LAN address. Allow EKO under System
  Settings → Privacy & Security → Local Network if prompted.
- **Readable in-app update notes.** The "Updates" panel now shows the release's changelog
  instead of a raw link.

## [0.4.26] — 2026-07-07

### Fixed
- **Clearer server connection errors.** When EKO can't reach a Navidrome server it now
  shows a short, actionable message (check the address / that the server is running / macOS
  Local Network permission) instead of a raw internal request dump.

## [0.4.25] — 2026-07-07

### Added
- **In-app auto-updates.** EKO now checks for new versions on launch and can download,
  install, and relaunch itself. Update packages are signed and verified against a key
  built into the app. (Previously download-only.)

### Changed
- **Universal build — now runs on Intel Macs too.** Releases ship a single universal
  (Apple Silicon + Intel) `.dmg`, so EKO runs natively on older Intel Macs as well as
  Apple Silicon.

## [0.4.24] — 2026-07-07

### Changed
- **Documentation** — updated the README install steps for signed & notarized builds
  (removed the obsolete `xattr` / Gatekeeper workaround). No app changes since 0.4.23.

## [0.4.23] — 2026-07-07

### Changed
- **Releases are now signed & notarized with an Apple Developer ID.** macOS builds are
  code-signed, notarized by Apple, and stapled (both the app and the DMG), so EKO opens
  with a normal double-click — no more right-click → Open or `xattr` workaround on first
  launch. (The in-app auto-updater remains disabled for now; releases are download-only.)

## [0.4.22] — 2026-07-06

### Fixed
- **Sidebar OFFLINE card spacing.** The storage usage bar sat flush against the
  "N B / N GiB (N%)" line above it; it now has a small gap so it no longer touches
  the text.

## [0.4.21] — 2026-07-06

### Fixed
- **Sidebar OUTPUT showed a placeholder DAC instead of the real device.** When connected
  to a server the sidebar hardcoded `Topping E50 · USB / EXCLUSIVE · 768k` regardless of
  the actual output hardware, so e.g. MacBook Pro Speakers users were told they were on a
  Topping DAC — a mismatch with the (correct) Now Playing signal path. The card now reads
  the real CoreAudio device and its live rate/seal, consistent with the deck.
  (Thanks to @tim-lo for the first-ever bug report — #1.)

## [0.4.1] — 2026-06-25

### Added
- **Auto-updater** — the in-app update check + one-click background update (`tauri-plugin-updater`)
  is now wired and shipping (previously deferred).
- **Sleep timer**, **lyrics**, and **scrobbling**.

### Changed
- **Unified biquad DSP.** The EQ filter math is consolidated into one module
  (`src-tauri/src/biquad.rs`), used by the 10-band graphic EQ (`engine.rs`); the EQ response
  curve is computed in Rust via `engine_eq_curve`.

## [0.3.1] — 2026-06-20

Patch release: ship a working, downloadable macOS build.

### Fixed
- **macOS release pipeline** — releases now produce a working DMG **without** a paid Apple
  Developer ID: an ad-hoc (unsigned) build that opens via right-click → **Open** (or
  `xattr -dr com.apple.quarantine /Applications/EKO.app`). The workflow auto-upgrades to a
  signed + notarized build the moment the Apple signing secrets are configured. Previously every
  release run died at the codesign step ("failed to import keychain certificate").

> The **light/dark theme × user-selectable accent** UI landed in the 0.3.0 commit; 0.3.1 is the
> first release you can actually download and run cleanly.

## [0.3.0] — 2026-06-20

### Added
- **System "Now Playing" + hardware media keys (macOS)** — the lock-screen / Control-Center
  now-playing card and the F7/F8/F9 keys (and headphone controls) now drive EKO, via
  `MPNowPlayingInfoCenter` / `MPRemoteCommandCenter` (the `souvlaki` crate, `src-tauri/src/media.rs`).
  Remote commands are routed into the existing `eko:cmd` event path, so one command channel
  serves the mini player and the OS alike. Metadata, play/pause and elapsed position push on
  every transition; server cover art appears on the card.
- **Right-click context menus** — albums (Play album / Play next / Add to queue), track rows
  (Play / Play next / Add to queue) and queue rows (Play now / Remove). One reusable
  `ContextMenu` component; viewport-clamped, theme-aware, closes on outside-click / Esc / scroll.

## [0.2.0] — 2026-06-20

Security + robustness hardening over the v0.1.0 preview (no feature regressions):

- **Security:** the `stream://` proxy is now restricted to the configured Navidrome
  origin (was an open SSRF); the broad `**` filesystem capability was removed; a
  Content-Security-Policy was added; the Navidrome password moved from plaintext
  `localStorage` to the macOS Keychain.
- **Engine:** the realtime audio callback recovers from a poisoned lock instead of
  crashing; seek arithmetic is clamped; network streams get timeouts + a stall guard;
  a device error clears playback state; **the DAC's sample rate is restored on quit.**
- **Frontend:** gapless session state resets on queue edits; a poll generation guard
  fixes an after-stop race; the file-open path carries all track metadata; faster,
  stickier seek bar; ReplayGain now also works for Navidrome.

### Added

#### Audio engine
- Native Rust audio engine (`src-tauri/src/engine.rs`) — replaces all use of the
  Web Audio API. `symphonia` decodes local files; `cpal` opens the output stream
  at the file's own sample rate. Both local files and Navidrome/Subsonic HTTP
  streams travel the same code path.
- Bit-perfect bypass: when EQ is flat AND software volume is at unity (1.0), the
  cpal callback uses `copy_from_slice` to write samples untouched rather than
  passing them through the DSP chain.
- 10-band RBJ biquad EQ in the engine (`engine_set_eq`); each band is a
  second-order parametric filter computed per-sample. The entire chain is skipped
  when all bands are at 0 dB.
- Software volume with square-law scaling (`engine_set_volume`). Unity (100%)
  preserves the bit-perfect bypass; any other value routes through the multiply
  path.
- 32-band Rust FFT spectrum analyser (`rustfft`); exposed via `engine_bands`
  command and polled by the frontend at animation-frame rate.
- Streaming decode into a growing `Mutex<Vec<f32>>` buffer — playback of server
  tracks starts as soon as enough samples are decoded; seek and FFT have random
  access into the full buffer without waiting for a complete download.
- `HttpSource` for Navidrome/Subsonic: `reqwest::blocking` streams server URLs
  directly into the symphonia decoder.
- `engine_list_devices` / `engine_set_device`: cpal device enumeration and
  explicit DAC selection, persisted across relaunches.
- `EngineStatus` struct exposed to the frontend: `rate` (stream rate), `src_rate`
  (file rate), `dev_rate` (actual device rate read back from CoreAudio), `bits`,
  `codec`, `device`.
- ReplayGain volume normalisation (**off by default**). Full
  stack: reads RG tags (`metadata.rs`: track/album gain + peak, tolerant `"-6.34 dB"`
  parser); `engine_set_replaygain` applies the chosen gain in dB as a linear multiplier
  folded into the volume stage; a store mode (`off`/`track`/`album`, persisted) selects
  track vs album gain and **peak-limits** positive gains to prevent clipping; an
  Off/Track/Album picker in the signal path drives it, and the seal honestly shows
  `REPLAYGAIN` when active. Unity (off / 0 dB) preserves the bit-perfect bypass — an
  invariant now pinned by a unit test (`is_bitperfect`, refactored out of the realtime
  callback). Works for **local files and Navidrome/Subsonic** (OpenSubsonic `replayGain` tags
  mapped through the same path).
- Gapless playback — same-rate tracks play through one continuous cpal
  stream with no seam (and bit-perfect); a rate change between tracks rebuilds the stream (tiny
  gap, bit-perfect preserved), exactly like Roon. Implemented by continuing the decode loop into
  a queued next source at end-of-track (`engine_enqueue` + `Source` + `open_source`), with
  per-track segment offsets (`seg_starts`) so position/seek/`seg` are reported relative to the
  current track. **The cpal callback is byte-identical** — it reads one contiguous buffer — so
  the bit-perfect path is untouched, and a single track collapses to the previous math. The
  frontend arms the next track ~12s before the end and advances the displayed track on the
  engine's `seg` without restarting. Unit-tested boundary math (`segment_at`).
- Resume last session (local queues) — the last local queue, current
  track, and position persist; on launch they're restored **paused** (never auto-playing),
  and the first play seeks to where you left off. Defensive: wrapped in the existing
  restore guard, server queues excluded (their stream URLs need a live login).

#### CoreAudio device-rate matching — macOS
- Hand-written CoreAudio HAL FFI (`src-tauri/src/coreaudio.rs`, macOS-only).
  Sets `kAudioDevicePropertyNominalSampleRate` on the selected output device to
  match the playing file's sample rate before the cpal stream opens.
- On a 44.1 kHz file the device switches to 44.1 kHz; on a 96 kHz file to 96 kHz.
  The OS mixer resample that Apple Music and most players silently apply is
  bypassed entirely — the same technique Roon and Audirvana use.
- `dev_rate` is read back from the device after the switch so the seal reflects the
  device's actual operating rate, not the intended one. If the device cannot match
  (e.g. a Bluetooth sink locked to 48 kHz) the seal honestly shows RESAMPLED.

#### Signal path display
- `SignalPath.tsx` (Concept G): SOURCE → ENGINE → OUTPUT chain rendered in the
  neumorphic deck. The ENGINE stage collapses into the bit-perfect seal — a ring
  that lights orange with a checkmark when the signal is untouched, and shows a
  warning glyph plus a label (RESAMPLED / EQ / VOLUME) for any deviation.
- Connector between SOURCE and OUTPUT is an engraved channel carved into the
  recessed panel, mask-faded at both ends.
- FORMAT badge in `DeckView.tsx` reflects the same logic: BIT-PERFECT when the
  bypass is active; PROCESSED otherwise.

#### Mini player
- `MiniWindow.tsx`: a compact always-on-top window that polls Rust state directly
  (`engine_status` / `engine_now_playing`) at 300 ms. Avoids the JS-timer-throttle
  macOS applies to hidden windows by bypassing the main-window event bridge.
- Play/pause and seek control Rust directly from the mini window; next/prev/expand
  are forwarded to the main window.
- Opened and closed via a TopBar button (`toggleCompact`).

#### Library and queue
- Queue panel (`QueuePanel.tsx`): drag-to-reorder rows, Clear button, Remove
  per-row.
- Play-Next and Add-to-Queue actions on the album detail view; backed by
  `addToQueue` / `playNext` in `usePlayerStore`.
- Library sort: Albums sortable by Artist, Title, or Year (`useUiStore.librarySort`).

#### Keyboard shortcuts
- `App.tsx` global key handler: Space/K play-pause · ← / → seek ±5 s · J / L
  seek ±10 s · ↑ / ↓ volume · N / B next / prev · Shift+← / → prev / next · M mute.
- Shortcuts are suppressed when focus is inside the search input.

#### UI and design system
- Neumorphic Braun-inspired design system in `src/player/neu.css`: dual soft
  shadows, `--out*` / `--in*` / `--bevel` tokens, `--ink*` text scale, accent
  orange `#ef6a1e`.
- Light theme (Porcelain) and dark theme (Graphite) via `[data-theme="dark"]`.
- macOS overlay titlebar (`titleBarStyle: "Overlay"`) with custom traffic-light
  header; `setDecorations` is never toggled at runtime (destroys the overlay).
- Window `minHeight` raised from 640 to 700 px to accommodate the signal-path row;
  the spectrum panel shrinks first (min 80 px) and the deck scrolls as a safety net.
- Mini-player button: four-corners SVG icon. Theme toggle: stroked crescent moon
  matching the sun glyph weight.
- IPC throttling on seek and volume drags (~20 invokes/sec) to prevent
  WKWebView bridge saturation.

#### Metadata and cover art
- `src-tauri/src/metadata.rs`: lofty-based tag reader (title, artist, album, year,
  track number). Embedded cover art extracted and served via a `stream://` custom
  protocol proxy; sidecar art (`cover.jpg` / `folder.jpg`) used as fallback.

#### Source support
- Local file playback (all formats symphonia decodes: FLAC, ALAC, MP3, AAC, WAV,
  AIFF, OGG, Opus).
- Navidrome / Subsonic streaming: album browse, track list, cover art proxy, server
  URL playback through the native engine.

### Changed
- Web Audio API removed entirely; the Rust engine is the sole audio path.

### Fixed
- ReplayGain (and any future per-track metadata) was dropped on the local-library path: the
  local scanner (`useLocal.ts`) had its own `ScannedTrack`/`toTrack` that didn't copy the new
  RG fields, so `engine_set_replaygain` always received no gain. Both track builders
  (`loader.ts` and `useLocal.ts`) now carry the ReplayGain fields through. (Caught by ear.)

[Unreleased]: https://github.com/reactivepixels/eko/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/reactivepixels/eko/compare/v0.3.3...v0.4.0
