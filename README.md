<div align="center">

# Better EKO

**A native Mac music player for local files and self-hosted servers, built for people who listen closely.**

Rust audio engine · honest bit-perfect playback · calibrated meters · parametric EQ · Navidrome / OpenSubsonic

[![Release](https://img.shields.io/github/v/release/Kindnetteth/Better-EKO?label=download)](https://github.com/Kindnetteth/Better-EKO/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-ef6a1e.svg)](./LICENSE)
[![Platform: macOS 11+ · Windows 10+](https://img.shields.io/badge/platform-macOS%2011%2B%20%C2%B7%20Windows%2010%2B-2c2b27.svg)](#install)

<img src="./docs/screenshots/deck.jpg" alt="Now Playing: artwork, signal path with the bit-perfect seal, live spectrum analyzer and EQ" width="860" />

</div>

---

## Install

**macOS 11+** — download **`EKO_x.y.z_universal.dmg`** from the
[latest release](https://github.com/Kindnetteth/Better-EKO/releases/latest) (Apple Silicon and
Intel), open it and drag **EKO** into **Applications**. First launch only: the app isn't
notarized by Apple, so open it once, then go to **System Settings ▸ Privacy & Security** and
click **Open Anyway**.

**Windows 10/11** — download **`EKO_x.y.z_x64-setup.exe`** and run it (installs for your user,
no admin rights). Windows SmartScreen may warn that the publisher is unknown: click
**More info ▸ Run anyway**.

> **Windows audio note.** On macOS EKO switches the device to each file's sample rate. Windows
> mixes every app at one rate (set in *Sound settings ▸ your device ▸ Format*), so other rates
> are resampled and the signal path says **RESAMPLED** — set the device to your music's rate
> (e.g. 44.1 kHz) for untouched playback. Exclusive mode isn't supported yet.

After that EKO updates itself: when a new release is out, an **Update** button appears in the top
bar — one click downloads, installs and relaunches. Updates are signed; EKO refuses anything not
signed with this project's key.

## What it does

|                                                                                              |                                                                                                                                    |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| <img src="./docs/screenshots/eq.jpg" width="420" alt="Advanced parametric EQ" />             | **Advanced EQ** — 8 bands: bells, shelves, notch and 12 / 24 / 48 dB/oct cuts, drawn over the live spectrum. Click the curve to add a band, drag to move, scroll for Q. A 10-band graphic EQ is one click away. |
| <img src="./docs/screenshots/loudness.jpg" width="420" alt="Loudness meter" />               | **Loudness** — momentary, short-term and integrated LUFS (ITU-R BS.1770-4 / EBU R128), loudness range and 4× oversampled true peak, with a target line. |
| <img src="./docs/screenshots/stereo.jpg" width="420" alt="Stereometer" />                    | **Stereo** — band-coloured stereometer (lows red, mids green, highs blue) in polar or Lissajous form, phase correlation and channel peaks. |
| <img src="./docs/screenshots/waveform.jpg" width="420" alt="3-band waveform" />              | **3-Band waveform** — scrolling waveform coloured by low / mid / high balance, with each band's RMS level. |
| <img src="./docs/screenshots/spectrogram.jpg" width="420" alt="Spectrogram" />               | **Spectrogram** — time × frequency heat map from the same calibrated analysis. |
| <img src="./docs/screenshots/library.jpg" width="420" alt="Library" />                       | **Library** — albums, artists, tracks and folders from any number of music folders and individual files. Playlists, listening history, search. |
| <img src="./docs/screenshots/simple.jpg" width="420" alt="Simple Now Playing" />             | **Simple Now Playing** — click the artwork for a big-cover view; click again for the full deck. |
| <img src="./docs/screenshots/settings.jpg" width="420" alt="Settings" />                     | **Settings (⌘,)** — output device, ReplayGain, meters, library folders, servers, history. |

Every meter shows **what you hear**: they read the samples the output actually plays — after the
EQ and ReplayGain, before the volume slider — so EQ moves show up immediately and turning the
volume down never changes a loudness reading. Hover over a reading (M, S, I, LRA, correlation…)
for a short explanation.

## Audio, stated honestly

- **Sample rate.** EKO switches the output device to each file's own rate (44.1, 48, 96 kHz …)
  through CoreAudio and restores it when you quit. If a device can't run at the file's rate,
  EKO resamples and the signal path says **RESAMPLED**.
- **Bit-perfect** is shown only when nothing touches the samples: volume at 100 %, EQ off or
  flat, ReplayGain off and the device at the file's rate. Samples are decoded to 32-bit float,
  which is exact for 16- and 24-bit sources. EKO doesn't take exclusive (hog) control of the
  device, so other apps can still play through it.
- **ReplayGain** uses the gain and peak tags in your files (or from your server): track or album
  mode, limited so the tagged peak never exceeds 0 dBFS, switched at the exact sample where a
  gapless track starts. Files without tags are left alone.
- **Analyzer.** 4096-point Hann FFT of the audible output, 192 log-spaced bands from 20 Hz to
  20 kHz, calibrated to dBFS (a full-scale sine reads 0 dB), with an optional display slope.

**Plays** FLAC, ALAC, AAC / M4A, MP3, WAV, AIFF, Ogg Vorbis and CAF. Opus and WMA aren't
supported by the decoder.

## Everyday use

- **Open with EKO** — double-click audio files in Finder, use *Open With*, or drop them on the
  window. Files go to the running app and start playing (or queue — your choice in Settings).
- **Servers** — add a Navidrome / OpenSubsonic server in Settings ▸ Server. EKO remembers it,
  keeps the password in its private app data on your computer and reconnects quietly when the
  server comes back.
  Local playback never needs a server.
- **Closing the window** — on macOS the music keeps playing and the Dock icon brings the window
  back (⌘Q quits); on Windows closing quits.
- **Shortcuts** — Space play/pause · ← / → seek 5 s · ⇧← / ⇧→ previous / next · ↑ / ↓ volume ·
  M mute · ⌘O / Ctrl+O open · ⌘, / Ctrl+, settings.

## Build from source

Requires [Rust](https://rustup.rs) (stable) and Node 22, on macOS 11+ or Windows 10+ (with the
[Tauri prerequisites](https://tauri.app/start/prerequisites/)).

```sh
npm ci
npm run tauri dev                      # run in development
npm run tauri build -- --bundles app   # build EKO.app
```

Tests: `npm test` (frontend) and `cargo test` in `src-tauri/` (engine, metering, EQ, player).

## Releasing (maintainers)

Publish a release on GitHub with a tag like `v0.5.0`. The
[release workflow](./.github/workflows/release.yml) sets the version from the tag, builds the
universal Mac app and the Windows installer, and attaches them plus the signed updates
(`latest.json`) that installed copies pick up. It needs one repository secret, `TAURI_SIGNING_PRIVATE_KEY`, containing
`dev-keys/updater.key` (never commit that file — and keep a backup: without it, installed copies
can't receive updates). The key has no password, so `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` stays
unset.

## Credits & license

Better EKO is a fork of [EKO](https://github.com/reactivepixels/eko) by Reactive Pixels, used
under the [MIT License](./LICENSE). It is not affiliated with or endorsed by Reactive Pixels;
see [NOTICE](./NOTICE) for the EKO brand terms.

Built with [Tauri](https://tauri.app), [Symphonia](https://github.com/pdeljanov/Symphonia),
[cpal](https://github.com/RustAudio/cpal), [lofty](https://github.com/Serial-ATA/lofty-rs) and React.
The 8D effect uses the Neumann KU100 HRIR set by Benjamin Bernschütz, TH Köln ([CC BY 3.0](https://doi.org/10.5281/zenodo.3928297)).
