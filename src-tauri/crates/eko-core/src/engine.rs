//! Native bit-perfect audio engine.
//!
//! # Role in the one-engine architecture
//!
//! This module is EKO's single source of audio truth, and it has no UI dependency.
//! The frontend (TypeScript/React) calls the Tauri commands in
//! `eko-tauri`'s `commands::engine`, which are thin wrappers over the [`Engine`]
//! methods defined here; everything else — hardware negotiation, decoding, DSP, and
//! spectrum analysis — lives in Rust. No audio data crosses the IPC boundary.
//!
//! # Bit-perfect philosophy
//!
//! "Bit-perfect" means the PCM values the decoder produces reach the DAC unchanged.
//! Two things can break that guarantee:
//!
//! 1. **OS resampling.** macOS will silently resample any stream whose rate differs
//!    from the device's current nominal rate. We prevent this via [`crate::coreaudio`],
//!    which switches the device to the file's own sample rate before playback starts —
//!    exactly what Roon and Audirvana do.
//!
//! 2. **In-process DSP.** Every sample that passes through the EQ biquad chain or a
//!    volume multiplier is no longer bit-perfect. The callback detects when EQ is flat
//!    *and* volume is unity and takes a dedicated bypass path (`copy_from_slice`) that
//!    copies decoded samples verbatim. See `EqParams::active` and the bypass condition
//!    in `decode_and_play`'s cpal callback.
//!
//! When both conditions hold the signal path is: decoder → `Mutex<Vec<f32>>` →
//! `copy_from_slice` → cpal → CoreAudio HAL → DAC. No arithmetic is applied.
//!
//! # Streaming decode
//!
//! Decoding is streamed via [`symphonia`]: playback starts as soon as the first batch
//! of packets has been decoded, and a background decode loop appends to a growing
//! `Mutex<Vec<f32>>` while the cpal callback consumes from the front. The full decoded
//! buffer is retained in memory for the duration of the track so that seeking and the
//! FFT spectrum analyser both have O(1) random access.
//!
//! # Realtime-safety of the cpal audio callback
//!
//! An audio callback runs on a high-priority thread with a hard deadline. The OS
//! expects the callback to fill its output buffer and return before the next hardware
//! interrupt fires (typically every 5–15 ms on macOS). Violating that deadline causes
//! a buffer underrun — an audible glitch. The practical rules for safe audio callbacks
//! are:
//!
//! - **No allocation.** `malloc`/`free` can block on the global heap lock.
//! - **No unbounded blocking.** Any syscall, lock, or I/O that can block arbitrarily
//!   long can starve the callback past its deadline.
//! - **No priority inversion.** If the callback holds a lock that a lower-priority
//!   thread also tries to acquire, the high-priority callback can be preempted while
//!   it waits for the lower-priority thread to release — the classic real-time
//!   priority-inversion scenario.
//!
//! **What the current code actually does:**
//!
//! The callback acquires two `Mutex` locks on every invocation:
//!
//! 1. `cb.eq.lock()` — to read EQ parameters.
//! 2. `cb.samples.lock()` — to read decoded PCM samples.
//!
//! Both are held for a very short critical section (a parameter copy and a
//! `copy_from_slice` / per-sample arithmetic pass), and the only other thread that
//! contends for `samples` is the decode loop, which holds it briefly to `extend_from_slice`
//! a local chunk. There is no allocation inside either locked region.
//!
//! **Why this is acceptable in practice:**
//!
//! On macOS with a typical 512-sample buffer at 44.1 kHz the callback deadline is
//! ~11 ms. The decode thread holds `samples` for at most a few microseconds per
//! `extend_from_slice` call, and because `Vec::extend_from_slice` only reallocates
//! when the capacity is exhausted — and the Vec is pre-growing by 16-packet batches —
//! reallocation is rare and brief. In a single-producer / single-consumer pattern like
//! this the probability of the callback catching the decode thread mid-lock is low, and
//! the contention window is far shorter than any realistic deadline.
//!
//! **The known caveat:**
//!
//! This is still *not* formally realtime-safe. A sufficiently slow system, a large
//! reallocation, or OS scheduling jitter could in principle cause a contended lock to
//! exceed the callback deadline. In practice, on a modern Mac, glitches from this source
//! have not been observed.
//!
//! **The principled improvement (documented future option):**
//!
//! The textbook fix is a lock-free SPSC (single-producer, single-consumer) ring buffer:
//! the decode thread writes decoded frames into one end; the callback reads from the
//! other with no lock at all, using only atomic index updates. A triple-buffer scheme
//! achieves the same for the EQ parameters. Neither `std` nor the current dependency
//! set includes a production-quality SPSC ring, but crates such as `ringbuf` (Apache
//! 2.0) provide one. This is the right long-term direction if glitches are ever
//! observed or if EKO is ported to a stricter real-time host environment.

use std::io::{Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use rustfft::{num_complex::Complex, Fft, FftPlanner};
use std::f32::consts::PI;
use std::sync::Arc as StdArc;
use std::sync::Weak;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use triple_buffer::triple_buffer;

use crate::player::{EndReason, SessionView};

/// A [`symphonia::core::io::MediaSource`] backed by an in-progress HTTP download.
///
/// `engine_play_url` spawns a dedicated thread that pulls the response body into
/// `buf` in 64 KiB chunks. `HttpSource` implements [`std::io::Read`] on top of that
/// same buffer: if the decoder asks for bytes that haven't arrived yet the read blocks
/// in an 8 ms poll loop until they do (or the download thread sets `done`).
///
/// This lets symphonia start probing and decoding the file before it's fully
/// downloaded — the same streaming-decode latency benefit as local files, but over the
/// network. The design is forward-only: [`Seek`] is implemented (symphonia requires it)
/// but `is_seekable` returns `false` so symphonia never actually issues backward seeks.
///
/// # Stall guard
///
/// If the download thread stalls (no new bytes and `done` not set), consecutive empty
/// polls are counted. After ~15 s (1875 × 8 ms polls) with no progress, `read` returns
/// `Ok(0)` so symphonia aborts cleanly rather than looping forever.
struct HttpSource {
    /// Shared byte buffer filled by the download thread.
    buf: Arc<Mutex<Vec<u8>>>,
    /// Set to `true` by the download thread when the response body is exhausted.
    done: Arc<AtomicBool>,
    /// Current read position within `buf` (in bytes).
    pos: usize,
    /// Consecutive empty-poll counter for the stall guard (~15 s at 8 ms/poll).
    stall_count: u32,
}
impl Read for HttpSource {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        // ~15 s stall budget: 1875 × 8 ms = 15 000 ms.
        const STALL_LIMIT: u32 = 1875;
        loop {
            {
                let buf = self.buf.lock().unwrap();
                let avail = buf.len().saturating_sub(self.pos);
                if avail > 0 {
                    let n = avail.min(out.len());
                    out[..n].copy_from_slice(&buf[self.pos..self.pos + n]);
                    self.pos += n;
                    self.stall_count = 0; // progress made — reset the stall counter
                    return Ok(n);
                }
                if self.done.load(Ordering::Relaxed) {
                    return Ok(0);
                }
            }
            self.stall_count += 1;
            if self.stall_count >= STALL_LIMIT {
                // Network has been stalled for ~15 s with no new bytes and download
                // thread still running. Return EOF so symphonia aborts cleanly.
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "HttpSource: network stall timeout",
                ));
            }
            std::thread::sleep(Duration::from_millis(8));
        }
    }
}
impl Seek for HttpSource {
    fn seek(&mut self, from: SeekFrom) -> std::io::Result<u64> {
        let len = self.buf.lock().unwrap().len();
        let np = match from {
            SeekFrom::Start(n) => n as i64,
            SeekFrom::Current(n) => self.pos as i64 + n,
            SeekFrom::End(n) => len as i64 + n,
        };
        self.pos = np.max(0).min(len as i64) as usize;
        Ok(self.pos as u64)
    }
}
impl MediaSource for HttpSource {
    fn is_seekable(&self) -> bool {
        false
    }
    fn byte_len(&self) -> Option<u64> {
        None
    }
}

/// FFT window length in samples. 4096 gives ~10.8 Hz bins at 44.1 kHz (~23 Hz at 96 kHz),
/// fine enough that the 20–100 Hz region gets real bins of its own instead of the whole
/// bottom octave collapsing into one 43 Hz bin (which 1024 did).
const FFT_N: usize = 4096;

/// Number of log-spaced bands in the normalised 0..1 feed (`bands()`), used by the meter,
/// mini EQ and visualizers.
const N_BANDS: usize = 32;

/// Number of log-spaced bands in the calibrated dBFS analyzer feed (`spectrum_db()`).
pub const SPEC_BANDS: usize = 192;
/// Analyzer frequency range (Hz).
pub const SPEC_LO_HZ: f32 = 20.0;
pub const SPEC_HI_HZ: f32 = 20_000.0;
/// Floor for the dB feed.
const SPEC_FLOOR_DB: f32 = -120.0;

/// Centre frequencies (Hz) of the 10 EQ bands. Matches classic hardware parametric EQ
/// positions: 60 Hz sub, 170 Hz bass, 310 Hz low-mid, 600 Hz mid, 1 kHz presence,
/// 3/6/12/14/16 kHz air.
const EQ_FREQS: [f32; 10] = [
    60., 170., 310., 600., 1000., 3000., 6000., 12000., 14000., 16000.,
];

/// Maximum channel count the EQ state arrays are allocated for. Streams with more
/// channels than this fall back to copying channel `MAX_CH - 1` — intentionally
/// conservative; real-world content is ≤ 8 channels.
const MAX_CH: usize = 8;

/// Maximum number of biquad stages in the unified band_state array. When Pro is
/// disabled this is 10 (graphic EQ). When Pro is enabled it grows to MAX_PARAM_BANDS
/// to also serve the parametric EQ cascade — the same array serves both paths.
/// Advanced EQ needs up to `MAX_PEQ_STAGES` (8 bands × 4 sections).
#[cfg(not(feature = "pro"))]
const MAX_BAND_STATE: usize = crate::peq::MAX_PEQ_STAGES;
#[cfg(feature = "pro")]
const MAX_BAND_STATE: usize = if crate::pro::param_eq::MAX_PARAM_BANDS > crate::peq::MAX_PEQ_STAGES
{
    crate::pro::param_eq::MAX_PARAM_BANDS
} else {
    crate::peq::MAX_PEQ_STAGES
};

/// Snapshot of the EQ parameters written by `engine_set_eq` and read by the cpal
/// callback. Cloned in full each time the callback enters the DSP path.
#[derive(Clone)]
struct EqParams {
    /// Global EQ on/off switch. When `false`, [`EqParams::active`] is always `false`
    /// regardless of the band gains, and the callback bypasses all DSP.
    enabled: bool,
    /// Pre-amplifier gain applied before the biquad chain, in dB. Compensates for the
    /// headroom reduction that boosting EQ bands can cause.
    preamp: f32,
    /// Per-band peak gain in dB, one value per [`EQ_FREQS`] entry. `0.0` = flat.
    gains: [f32; 10],
}
impl Default for EqParams {
    fn default() -> Self {
        EqParams {
            enabled: true,
            preamp: 0.0,
            gains: [0.0; 10],
        }
    }
}
impl EqParams {
    /// EQ only colours the signal when it's actually doing something — otherwise the
    /// callback bypasses it entirely, keeping playback bit-perfect. (The callback now
    /// decides from the gliding `EqGlide`; this stays the definition tests pin.)
    #[cfg_attr(not(test), allow(dead_code))]
    fn active(&self) -> bool {
        self.enabled && (self.preamp != 0.0 || self.gains.iter().any(|&g| g != 0.0))
    }
}

// The biquad filter lives in `crate::biquad` (free DSP) so the
// graphic EQ here and the Pro parametric EQ build coefficients from one source.
use crate::biquad::Biquad;

// ── EQ mode (free: Graphic only; pro: Graphic | Parametric) ──────────────────

/// Which EQ is routed to the DSP path. Only one can be active at a time so the
/// bypass (bit-perfect) condition remains unambiguous.
#[derive(Clone, Copy, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EqMode {
    /// 10-band graphic EQ (the free / default mode).
    #[default]
    Graphic,
    /// N-band parametric EQ (Pro feature).
    #[cfg(feature = "pro")]
    Parametric,
    /// Free 8-band parametric "Advanced" EQ (`crate::peq`).
    Advanced,
}

// ── Lock-free DSP parameter handoff ───────────────────────────────────────────
//
// The cpal audio callback runs on a high-priority thread and must never block.
// All DSP parameters that the callback reads (EQ mode, graphic params, parametric
// params) are published through a `triple_buffer::Input` / `Output` pair:
//
//   Control side (Tauri command handlers):
//     Build a fresh `DspSnapshot` → `dsp_input.write(snapshot)` — wait-free.
//
//   Audio side (cpal callback):
//     `dsp_output.read()` — always returns the latest snapshot, wait-free.

/// A snapshot of all DSP parameters consumed by the cpal audio callback.
///
/// Written atomically by Tauri command handlers via a triple-buffer `Input`.
/// Read on the audio thread via `Output::read()` — wait-free, no allocation, no lock.
#[derive(Clone, Default)]
struct DspSnapshot {
    /// Which EQ is routed to DSP.
    mode: EqMode,
    /// Graphic EQ parameters (10-band).
    graphic: EqParams,
    /// Parametric EQ parameters (Pro). Only populated when `feature = "pro"`.
    #[cfg(feature = "pro")]
    parametric: crate::pro::param_eq::ParamEqParams,
    /// Advanced (parametric) EQ — free.
    advanced: crate::peq::PeqParams,
    /// Gentle soft clipper on the processed path (only ever touches samples above
    /// `SOFT_CLIP_KNEE`; the bit-perfect path is never clipped).
    soft_clip: bool,
    /// The effects chain and speed (see `crate::fx`).
    fx: crate::fx::FxSettings,
}

impl DspSnapshot {
    /// True when the currently-routed EQ is doing anything to the signal.
    /// Mirrors the per-type `active()` predicates; drives the bit-perfect bypass.
    #[cfg_attr(not(test), allow(dead_code))]
    fn eq_active(&self) -> bool {
        match self.mode {
            EqMode::Graphic => self.graphic.active(),
            #[cfg(feature = "pro")]
            EqMode::Parametric => self.parametric.active(),
            EqMode::Advanced => self.advanced.active(),
        }
    }
}

// ── EQ glide (audio thread) ──────────────────────────────────────────────────

/// The EQ the callback actually runs: it glides toward the published settings (≈250 ms),
/// so EQ edits, enabling / bypassing and profile switches never click. Fixed-size, Copy:
/// no allocation on the audio thread.
#[derive(Clone, Copy)]
struct EqGlide {
    g_gains: [f32; 10],
    g_pre: f32,
    bands: [crate::peq::PeqBand; crate::peq::MAX_PEQ_BANDS],
    p_pre: f32,
    #[cfg(feature = "pro")]
    pro_active: bool,
}

impl Default for EqGlide {
    fn default() -> Self {
        Self {
            g_gains: [0.0; 10],
            g_pre: 0.0,
            bands: [crate::peq::PeqBand::default(); crate::peq::MAX_PEQ_BANDS],
            p_pre: 0.0,
            #[cfg(feature = "pro")]
            pro_active: false,
        }
    }
}

#[inline]
fn glide(cur: &mut f32, target: f32, k: f32, eps: f32) {
    let d = target - *cur;
    *cur = if d.abs() < eps { target } else { *cur + d * k };
}

/// 4-point Hermite interpolation between `y1` and `y2` ("Slowed" reads).
#[inline]
pub(crate) fn hermite(y0: f32, y1: f32, y2: f32, y3: f32, t: f32) -> f32 {
    let c1 = 0.5 * (y2 - y0);
    let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    ((c3 * t + c2) * t + c1) * t + y1
}

impl EqGlide {
    /// Move toward `dsp`'s EQ by one callback of `frames` frames.
    fn step(&mut self, dsp: &DspSnapshot, frames: usize, rate: f32) {
        use crate::peq::PeqKind;
        let k = 1.0 - (-(frames as f32) / (crate::fx::TAU_PARAM * rate)).exp();
        // Graphic.
        let g = &dsp.graphic;
        let on = g.enabled;
        for (c, t) in self.g_gains.iter_mut().zip(g.gains.iter()) {
            glide(c, if on { *t } else { 0.0 }, k, 1e-3);
        }
        glide(&mut self.g_pre, if on { g.preamp } else { 0.0 }, k, 1e-3);
        // Advanced: a band being switched off fades out (gain to 0, or a cut to the edge of
        // the spectrum) before it stops; a band switched on fades in from there.
        let a = &dsp.advanced;
        let nyq = rate * 0.49;
        for (i, cur) in self.bands.iter_mut().enumerate() {
            let tgt = a.bands.get(i).copied().filter(|b| a.enabled && b.enabled);
            let kind = tgt.map(|b| b.kind).unwrap_or(cur.kind);
            let rest = |kind: PeqKind| match kind {
                PeqKind::LowCut => 10.0,
                PeqKind::HighCut => nyq,
                _ => 1000.0,
            };
            if cur.kind != kind || (!cur.enabled && tgt.is_some()) {
                // A new band (or a new type): start from silence-equivalent settings.
                if let Some(t) = tgt {
                    *cur = t;
                    cur.gain = 0.0;
                    if matches!(kind, PeqKind::LowCut | PeqKind::HighCut) {
                        cur.freq = rest(kind);
                    }
                    if kind == PeqKind::Notch {
                        cur.freq = t.freq;
                    }
                }
            }
            match tgt {
                Some(t) => {
                    cur.enabled = true;
                    glide(&mut cur.gain, t.gain, k, 1e-3);
                    let mut lf = cur.freq.max(1.0).ln();
                    glide(&mut lf, t.freq.max(1.0).ln(), k, 1e-4);
                    cur.freq = lf.exp();
                    glide(&mut cur.q, t.q, k, 1e-4);
                    cur.slope = t.slope;
                }
                None if cur.enabled => {
                    let done = match cur.kind {
                        PeqKind::Bell | PeqKind::LowShelf | PeqKind::HighShelf => {
                            glide(&mut cur.gain, 0.0, k, 1e-3);
                            cur.gain == 0.0
                        }
                        PeqKind::LowCut | PeqKind::HighCut => {
                            let r = rest(cur.kind);
                            let mut lf = cur.freq.max(1.0).ln();
                            glide(&mut lf, r.ln(), k, 1e-3);
                            cur.freq = lf.exp();
                            (cur.freq - r).abs() < r * 0.01
                        }
                        PeqKind::Notch => true,
                    };
                    if done {
                        cur.enabled = false;
                    }
                }
                None => {}
            }
        }
        glide(
            &mut self.p_pre,
            if a.enabled { a.preamp } else { 0.0 },
            k,
            1e-3,
        );
        #[cfg(feature = "pro")]
        {
            self.pro_active = dsp.parametric.active();
        }
    }

    fn active(&self, mode: EqMode) -> bool {
        match mode {
            EqMode::Graphic => self.g_pre != 0.0 || self.g_gains.iter().any(|&g| g != 0.0),
            #[cfg(feature = "pro")]
            EqMode::Parametric => self.pro_active,
            EqMode::Advanced => self.p_pre != 0.0 || self.bands.iter().any(|b| b.audible()),
        }
    }

    fn coeffs(&self, dsp: &DspSnapshot, rate: f32) -> (f32, [Biquad; MAX_BAND_STATE], usize) {
        let mut packed = [Biquad::default(); MAX_BAND_STATE];
        match dsp.mode {
            EqMode::Graphic => {
                let c = eq_coeffs(&self.g_gains, rate as u32);
                packed[..10].copy_from_slice(&c);
                (10f32.powf(self.g_pre / 20.0), packed, 10)
            }
            #[cfg(feature = "pro")]
            EqMode::Parametric => {
                let (pc, n) = dsp.parametric.build_coeffs(rate);
                packed[..n].copy_from_slice(&pc[..n]);
                (10f32.powf(dsp.parametric.preamp / 20.0), packed, n)
            }
            EqMode::Advanced => {
                let mut tmp = [Biquad::default(); crate::peq::MAX_STAGES_PER_BAND];
                let mut n = 0;
                for b in &self.bands {
                    let k = b.sections(rate, &mut tmp);
                    for s in &tmp[..k] {
                        if s.is_finite() && n < MAX_BAND_STATE {
                            packed[n] = *s;
                            n += 1;
                        }
                    }
                }
                (10f32.powf(self.p_pre / 20.0), packed, n)
            }
        }
    }
}

/// A queued next source for gapless continuation, set via [`engine_enqueue`] and consumed
/// by the decode loop at end-of-track when its sample rate matches the open stream.
///
/// `Source::Cached` is a Pro feature — it plays from the offline encrypted cache.
pub enum Source {
    File(String),
    Url(String),
    /// Play from the offline encrypted cache (Pro only). `plain_len` is the original
    /// plaintext file size stored in the cache index (required for seek).
    #[cfg(feature = "pro")]
    Cached {
        track_id: String,
        plain_len: u64,
    },
}

/// Index of the segment (track) that contains interleaved sample position `pos`.
fn segment_at(starts: &[usize], pos: usize) -> usize {
    let mut i = 0;
    for (k, &s) in starts.iter().enumerate() {
        if pos >= s {
            i = k;
        } else {
            break;
        }
    }
    i
}

/// What the decoder is told to join onto the end of the session.
pub enum Next {
    /// Nothing: let the session run out.
    Nothing,
    /// Open this, and join it if its sample rate matches. `rg_db` is the ReplayGain the
    /// engine applies to it, switched in at the exact sample where it starts.
    Open {
        uid: String,
        source: Source,
        rg_db: Option<f32>,
    },
    /// There is a next item, but it can't be played right now.
    Unplayable { uid: String },
}

/// Decides what follows the last decoded item. The decoder asks at most once per item,
/// and only once the playhead has reached that item.
pub trait Continuer: Send + Sync {
    fn next_after(&self, after: &str) -> Next;
}

pub(crate) struct NoNext;

impl Continuer for NoNext {
    fn next_after(&self, _after: &str) -> Next {
        Next::Nothing
    }
}

/// What one stretch of a session's buffer is.
#[derive(Clone, Debug, Default, PartialEq)]
struct SegMeta {
    uid: String,
    src_rate: u32,
    bits: u32,
    codec: String,
}

/// Whether the decoder may join another item: only while the playhead is in the last
/// decoded one, so a session never buffers more than one item ahead.
fn may_join(starts: &[usize], pos: usize) -> bool {
    segment_at(starts, pos) + 1 == starts.len()
}

/// Where to cut so that nothing after the playing item survives: the sample index, and
/// how many segments to keep. `None` when the playing item is already the last.
fn lookahead_cut(starts: &[usize], pos: usize) -> Option<(usize, usize)> {
    let i = segment_at(starts, pos);
    starts.get(i + 1).map(|&at| (at, i + 1))
}

/// Interleaved output samples for `n_frames` source frames at `file_rate`, resampled to
/// `out_rate`. 0 when the container does not say.
fn est_samples(n_frames: Option<u64>, file_rate: u32, out_rate: u32, out_ch: usize) -> usize {
    n_frames
        .map(|n| ((n as f64 * out_rate as f64 / file_rate.max(1) as f64) as usize) * out_ch)
        .unwrap_or(0)
}

/// What a rearm undid.
#[derive(Debug, PartialEq)]
enum Rearmed {
    /// Decoded audio after the playing item.
    Lookahead,
    /// An answer that ended the session early: nothing next, a failure, a rate change.
    Answer,
    /// Nothing: the decoder has not asked yet.
    Nothing,
}

/// Drop what the decoder was told about the playing item, so it asks again.
fn rearm(shared: &Shared) -> Rearmed {
    let found = {
        // Hold `samples` while reading `pos`: the callback moves `pos` under this lock,
        // so the playhead cannot cross into the audio being cut.
        let mut samples = shared.samples.lock().unwrap();
        let pos = shared.pos.load(Ordering::SeqCst);
        let mut starts = shared.seg_starts.lock().unwrap();
        match lookahead_cut(&starts, pos) {
            Some((at, keep)) => {
                samples.truncate(at);
                starts.truncate(keep);
                shared.seg_meta.lock().unwrap().truncate(keep);
                shared.total.store(at, Ordering::SeqCst);
                Rearmed::Lookahead
            }
            None if shared.done.load(Ordering::SeqCst) => Rearmed::Answer,
            None => return Rearmed::Nothing,
        }
    };
    shared.done.store(false, Ordering::SeqCst);
    shared.playing.store(true, Ordering::SeqCst);
    *shared.end.lock().unwrap() = EndReason::None;
    *shared.handover.lock().unwrap() = None;
    found
}

/// Commands sent from the Tauri command handlers to the decode/playback thread.
enum Cmd {
    Pause,
    Resume,
    Seek(usize),
    /// Drop decoded look-ahead and ask again what follows the playing item.
    Rearm,
    Stop,
}

/// State shared between the Tauri command handlers, the decode thread, and the cpal
/// audio callback.
struct Shared {
    pos: AtomicUsize,
    total: AtomicUsize,
    rate: AtomicU32,
    channels: AtomicU32,
    dev_rate: AtomicU32,
    paused: AtomicBool,
    playing: AtomicBool,
    done: AtomicBool,
    device: Mutex<String>,
    bands: Mutex<Vec<f32>>,
    /// Calibrated spectrum, dBFS per band (see `analyze`).
    spectrum: Mutex<Vec<f32>>,
    /// What the callback actually output (post-EQ/ReplayGain, pre-volume). Lock-free.
    tap: crate::meters::Tap,
    /// Latest loudness / peak / correlation / waveform-column state.
    meters: Mutex<crate::meters::Published>,
    /// Until when (epoch ms) a view wants the detailed meter data (waveform columns, band
    /// scope) and the FFT feeds. Nobody polling → that work is skipped.
    want_meters_until: std::sync::atomic::AtomicU64,
    want_spectrum_until: std::sync::atomic::AtomicU64,
    /// Decoded PCM, chunked (see `crate::sample_store`). Absolute sample positions.
    samples: Mutex<crate::sample_store::SampleStore>,
    /// Lock-free DSP parameter handoff.
    dsp_input: Mutex<triple_buffer::Input<DspSnapshot>>,
    vol: AtomicU32,
    rg_gain: AtomicU32,
    /// The playing track's loudness for the effects' level matching (f32 bits; NaN = unknown).
    fx_lufs: AtomicU32,
    /// ReplayGain (linear) for the next joined item, and the sample index where it starts
    /// (`usize::MAX` = none pending). Applied by the callback at that exact sample.
    pending_rg: AtomicU32,
    pending_rg_at: AtomicUsize,
    seg_starts: Mutex<Vec<usize>>,
    /// One per entry in `seg_starts`: which item that stretch is, and its stream facts.
    seg_meta: Mutex<Vec<SegMeta>>,
    /// The first source opened and the output started.
    opened: AtomicBool,
    /// `Engine::stop` was called. To the player, a stopped session is no session.
    stopped: AtomicBool,
    /// Why the decoder stopped offering audio.
    end: Mutex<EndReason>,
    /// A source the decoder opened for the next item but could not join (a different
    /// rate), left for the next session.
    handover: Mutex<Option<(String, OpenSource)>>,
    /// Who decides what follows the last decoded item.
    continuer: Arc<dyn Continuer>,
}

/// The engine. The app registers one at startup; the CLI makes its own.
///
/// All of its state lives in [`Inner`] behind an `Arc`, so the player's own thread
/// (see `crate::player`) can hold the same engine the commands do.
#[derive(Default)]
pub struct Engine {
    inner: Arc<Inner>,
}

impl std::ops::Deref for Engine {
    type Target = Inner;

    fn deref(&self) -> &Inner {
        &self.inner
    }
}

/// The engine's state. Opaque outside this crate.
#[derive(Default)]
pub struct Inner {
    cmd: Mutex<Option<Sender<Cmd>>>,
    shared: SharedHolder,
    now: Mutex<NowPlaying>,
    device_pref: Mutex<Option<String>>,
    /// The DSP settings chosen so far. Every new session starts from them, so a session
    /// the engine starts by itself sounds like the one before it.
    settings: Mutex<Settings>,
    /// The engine-owned player: queue, decisions, and its thread.
    pub(crate) player: crate::player::driver::PlayerState,
}

/// DSP and output settings that outlive any one session.
#[derive(Clone)]
struct Settings {
    eq: EqParams,
    #[cfg(feature = "pro")]
    param_eq: crate::pro::param_eq::ParamEqParams,
    advanced: crate::peq::PeqParams,
    soft_clip: bool,
    eq_mode: EqMode,
    /// Output gain from the volume dial, already squared.
    vol_gain: f32,
    fx: crate::fx::FxSettings,
    /// The playing track's loudness (LUFS, after normalization) for level matching.
    fx_lufs: Option<f32>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            eq: EqParams::default(),
            #[cfg(feature = "pro")]
            param_eq: crate::pro::param_eq::ParamEqParams::default(),
            advanced: crate::peq::PeqParams::default(),
            soft_clip: true,
            eq_mode: EqMode::default(),
            vol_gain: 1.0,
            fx: crate::fx::FxSettings::default(),
            fx_lufs: None,
        }
    }
}

impl Settings {
    /// What the audio callback should run with.
    fn dsp(&self) -> DspSnapshot {
        DspSnapshot {
            mode: self.eq_mode,
            graphic: self.eq.clone(),
            #[cfg(feature = "pro")]
            parametric: self.param_eq.clone(),
            advanced: self.advanced.clone(),
            soft_clip: self.soft_clip,
            fx: self.fx,
        }
    }
}

/// Now-playing metadata, set by the main window and read by any window.
#[derive(Default, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub cover_url: String,
    pub cover_path: String,
    pub theme: String,
    pub index: i64,
    pub total: i64,
}

#[derive(Default)]
struct SharedHolder(Mutex<Option<Arc<Shared>>>);

/// Snapshot of engine state returned by [`Engine::status`].
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub playing: bool,
    pub pos_ms: u64,
    pub dur_ms: u64,
    /// How far the decode buffer has filled, in ms within the current track. Equals
    /// `dur_ms` for a local / fully-decoded track; lags it while a server stream is still
    /// downloading. The frontend draws this as the "buffered" region on the scrubber and
    /// uses it to show when an armed forward-seek is still waiting for the download.
    pub buffered_ms: u64,
    pub rate: u32,
    pub channels: u32,
    pub device: String,
    pub src_rate: u32,
    pub dev_rate: u32,
    pub bits: u32,
    pub codec: String,
    pub seg: u32,
    /// Uid of the item under the playhead (empty for a session the player did not start).
    pub uid: String,
}

/// Re-channel `data` from `from`-channel interleaved PCM to `to`-channel interleaved PCM.
pub(crate) fn remix(data: &[f32], from: usize, to: usize) -> Vec<f32> {
    if from == to || from == 0 {
        return data.to_vec();
    }
    // Up-mixing goes to the first pair only: mono plays on both speakers, stereo stays
    // stereo, and every other output is silent. (Copying the song into outputs 3+ doubled
    // it on interfaces whose mixer routes every output pair to the monitors.)
    let frames = data.len() / from;
    let mut out = vec![0.0f32; frames * to];
    for f in 0..frames {
        let src = &data[f * from..f * from + from];
        let dst = &mut out[f * to..f * to + to];
        if from == 1 {
            dst[0] = src[0];
            if to > 1 {
                dst[1] = src[0];
            }
        } else {
            let n = from.min(to);
            dst[..n].copy_from_slice(&src[..n]);
        }
    }
    out
}

/// Streaming linear-interpolation resampler for the uncommon case where the hardware can't
/// run at the file's native rate (e.g. a Bluetooth sink locked to 48 kHz).
///
/// It keeps its phase and the previous chunk's last frame between calls. The earlier
/// stateless version restarted at phase 0 on every decoded packet and truncated each
/// packet's output length, which dropped a fraction of a frame per packet (audible as a
/// faint periodic click and a slight speed-up) and never interpolated across packet edges.
/// Only used when `file_rate != out_rate`; the matched-rate path never touches samples.
struct Resampler {
    ch: usize,
    step: f64,
    /// Read position in "virtual" frames, where index 0 is `prev` (when present).
    pos: f64,
    prev: Vec<f32>,
}

impl Resampler {
    fn new(ch: usize, from: u32, to: u32) -> Self {
        Self {
            ch,
            step: from as f64 / to.max(1) as f64,
            pos: 0.0,
            prev: Vec::new(),
        }
    }

    fn process(&mut self, data: &[f32]) -> Vec<f32> {
        let ch = self.ch.max(1);
        let has_prev = !self.prev.is_empty();
        let frames_in = data.len() / ch + usize::from(has_prev);
        if frames_in < 2 {
            if data.len() >= ch {
                self.prev = data[data.len() - ch..].to_vec();
            }
            return Vec::new();
        }
        let frame = |i: usize, c: usize| -> f32 {
            if has_prev {
                if i == 0 {
                    self.prev[c]
                } else {
                    data[(i - 1) * ch + c]
                }
            } else {
                data[i * ch + c]
            }
        };
        let mut out = Vec::with_capacity(((frames_in as f64 / self.step) as usize + 2) * ch);
        let last = (frames_in - 1) as f64;
        while self.pos < last {
            let i0 = self.pos.floor() as usize;
            let frac = (self.pos - i0 as f64) as f32;
            for c in 0..ch {
                let a = frame(i0, c);
                let b = frame(i0 + 1, c);
                out.push(a + (b - a) * frac);
            }
            self.pos += self.step;
        }
        // Re-base so the last input frame becomes virtual index 0 of the next call.
        self.pos -= last;
        self.prev = data[data.len() - ch..].to_vec();
        out
    }
}

/// One-shot convenience wrapper (tests).
#[cfg(test)]
fn resample(data: &[f32], ch: usize, from: u32, to: u32) -> Vec<f32> {
    if from == to || ch == 0 {
        return data.to_vec();
    }
    Resampler::new(ch, from, to).process(data)
}

/// Select a cpal `StreamConfig` that runs at the file's native rate.
///
/// Preference order: exact channel count at the native rate, then any F32 config at the
/// native rate with at least as many channels (the decoder up-mixes, which is lossless for
/// mono → stereo), then the device default. Before, a mono file on a stereo-only device fell
/// straight to the default config, which usually meant an unnecessary resample.
fn pick_config(
    device: &cpal::Device,
    rate: u32,
    channels: usize,
) -> Result<cpal::StreamConfig, String> {
    if let Ok(configs) = device.supported_output_configs() {
        let at_rate: Vec<_> = configs
            .filter(|c| {
                c.sample_format() == cpal::SampleFormat::F32
                    && c.min_sample_rate().0 <= rate
                    && rate <= c.max_sample_rate().0
            })
            .collect();
        let exact = at_rate.iter().find(|c| c.channels() as usize == channels);
        let wider = at_rate
            .iter()
            .filter(|c| c.channels() as usize >= channels)
            .min_by_key(|c| c.channels());
        if let Some(c) = exact.or(wider) {
            return Ok((*c).with_sample_rate(cpal::SampleRate(rate)).config());
        }
    }
    device
        .default_output_config()
        .map(|c| c.config())
        .map_err(|e| e.to_string())
}

/// FFT a window of the currently-playing audio into 32 log-spaced band magnitudes.
#[allow(clippy::needless_range_loop)]
/// Fade length for start / pause / resume / seek (seconds). Short enough to feel instant,
/// long enough that no transport action clicks.
const FADE_SECS: f32 = 0.006;
/// Time constant of the volume / ReplayGain smoothing (seconds).
const GAIN_SMOOTH_SECS: f32 = 0.010;
/// Soft clipper knee (linear, ≈ −0.45 dBFS). Samples below it are never touched.
const SOFT_CLIP_KNEE: f32 = 0.95;

/// Soft clipper: identity up to the knee, then a tanh curve that approaches but never
/// exceeds full scale — boosted peaks round off instead of hard-clipping in the DAC.
#[inline]
fn soft_clip_sample(x: f32) -> f32 {
    let a = x.abs();
    if a <= SOFT_CLIP_KNEE {
        return x;
    }
    let room = 1.0 - SOFT_CLIP_KNEE;
    let y = SOFT_CLIP_KNEE + room * ((a - SOFT_CLIP_KNEE) / room).tanh();
    y.copysign(x)
}

/// Frames per channel in the visualizer waveform snapshot.
pub const WAVE_FRAMES: usize = 1024;

/// How long a poll keeps the optional analysis running (ms).
const WANT_MS: u64 = 1500;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Peak level (dBFS) per log-spaced band from a one-sided power spectrum.
///
/// `amp2[k]` is the squared *sine amplitude* in bin `k` (a full-scale sine reads 1.0 at its
/// bin). Each band reports the strongest bin inside it, so a tone reads its true level
/// regardless of band width; a band narrower than one bin (the low end) interpolates the
/// spectrum at the band centre instead of repeating a neighbour's value.
fn band_levels_db(amp2: &[f32], df: f32, lo: f32, hi: f32, n: usize) -> Vec<f32> {
    let ratio = (hi / lo).ln();
    let last = amp2.len().saturating_sub(1);
    (0..n)
        .map(|b| {
            let f0 = lo * (ratio * b as f32 / n as f32).exp();
            let f1 = lo * (ratio * (b as f32 + 1.0) / n as f32).exp();
            let k0 = (f0 / df).ceil() as usize;
            let k1 = ((f1 / df).ceil() as usize).min(last + 1);
            let p = if k0 < k1 {
                amp2[k0..k1].iter().copied().fold(0.0f32, f32::max)
            } else {
                // No bin centre inside the band: linear interpolation at its (log) centre.
                let x = ((f0 * f1).sqrt() / df).min(last as f32);
                let i = x.floor() as usize;
                let t = x - i as f32;
                let a = amp2[i.min(last)];
                let c = amp2[(i + 1).min(last)];
                a + (c - a) * t
            };
            (10.0 * p.max(1e-12).log10()).max(SPEC_FLOOR_DB)
        })
        .collect()
}

fn hann() -> &'static [f32] {
    static W: std::sync::OnceLock<Vec<f32>> = std::sync::OnceLock::new();
    W.get_or_init(|| {
        (0..FFT_N)
            .map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / FFT_N as f32).cos())
            .collect()
    })
}

/// Spectrum analysis of what is currently audible.
///
/// * The window ENDS at the playhead (`pos`), i.e. it covers the last ~93 ms the listener
///   actually heard, rather than audio that has not played yet.
/// * Left and right are analysed separately and their powers averaged, so out-of-phase
///   content is not cancelled the way a mono sum would.
/// * Levels are calibrated to dBFS: Hann coherent gain is removed, so a full-scale sine
///   reads 0 dB.
/// * Two feeds are produced from the same FFT: a 96-band dBFS spectrum (20 Hz–20 kHz) for
///   the analyzer, and the legacy 32-band 0..1 feed for meters/visualizers, now with real
///   log spacing plus a 3 dB/octave tilt (pivot 1 kHz) mapped over a 72 dB range.
fn analyze(
    shared: &Shared,
    fft: &StdArc<dyn Fft<f32>>,
    fbuf: &mut [Complex<f32>],
    meters: &mut Option<crate::meters::Meters>,
    win_buf: &mut Vec<f32>,
) {
    // Meters consume every sample the output played since the last call.
    {
        let rate = shared.rate.load(Ordering::Relaxed);
        let ch = (shared.channels.load(Ordering::Relaxed) as usize).max(1);
        let seg = segment_at(
            &shared.seg_starts.lock().unwrap(),
            shared.pos.load(Ordering::Relaxed),
        );
        let m = meters
            .get_or_insert_with(|| crate::meters::Meters::new(rate, ch, shared.tap.written()));
        if m.segment != seg {
            m.segment = seg;
            m.reset_track();
        }
        // Loudness / true peak always run (integrated loudness must cover the whole track);
        // the waveform columns and band-split scope only while a meter view is polling.
        let detail = now_ms() < shared.want_meters_until.load(Ordering::Relaxed);
        m.update(&shared.tap, &mut shared.meters.lock().unwrap(), detail);
    }
    // The FFT feeds (analyzer, spectrogram, transport meter) only while something polls them.
    if now_ms() >= shared.want_spectrum_until.load(Ordering::Relaxed) {
        return;
    }
    if !shared.playing.load(Ordering::Relaxed) || shared.paused.load(Ordering::Relaxed) {
        for x in shared.bands.lock().unwrap().iter_mut() {
            *x *= 0.85;
        }
        for x in shared.spectrum.lock().unwrap().iter_mut() {
            *x = (*x - 3.0).max(SPEC_FLOOR_DB);
        }
        return;
    }
    let ch = (shared.channels.load(Ordering::Relaxed) as usize).max(1);
    let rate = shared.rate.load(Ordering::Relaxed).max(1) as f32;
    let win = hann();
    let half = FFT_N / 2;
    let mut power = vec![0f32; half + 1];
    let n_an = ch.min(2);
    {
        // The last FFT_N frames the output actually played (post-EQ, pre-volume).
        let end = shared.tap.written();
        let end = end - end % ch;
        if end < FFT_N * ch {
            return;
        }
        shared.tap.read(end - FFT_N * ch, end, win_buf);
        if win_buf.len() < FFT_N * ch {
            return;
        }
        for c in 0..n_an {
            for i in 0..FFT_N {
                fbuf[i] = Complex::new(win_buf[i * ch + c] * win[i], 0.0);
            }
            fft.process(fbuf);
            for (k, p) in power.iter_mut().enumerate() {
                *p += fbuf[k].norm_sqr();
            }
        }
    }
    // |X| of a sine of amplitude A with a Hann window is A·N/4 → A² = |X|²·16/N².
    let scale = 16.0 / (FFT_N as f32 * FFT_N as f32) / n_an as f32;
    for p in power.iter_mut() {
        *p *= scale;
    }
    let df = rate / FFT_N as f32;
    let hi = SPEC_HI_HZ.min(rate * 0.5);
    *shared.spectrum.lock().unwrap() = band_levels_db(&power, df, SPEC_LO_HZ, hi, SPEC_BANDS);

    let ratio = (hi / SPEC_LO_HZ).ln();
    let legacy = band_levels_db(&power, df, SPEC_LO_HZ, hi, N_BANDS)
        .into_iter()
        .enumerate()
        .map(|(b, db)| {
            let fc = SPEC_LO_HZ * (ratio * (b as f32 + 0.5) / N_BANDS as f32).exp();
            let tilted = db + 3.0 * (fc / 1000.0).log2();
            ((tilted + 72.0) / 72.0).clamp(0.0, 1.0)
        })
        .collect();
    *shared.bands.lock().unwrap() = legacy;
}

/// How a session gets its first item.
pub(crate) enum First {
    Source(Source),
    /// Already opened by the session before, which could not join it (a rate change).
    Opened(OpenSource),
}

/// Everything the decode loop needs for one source.
pub(crate) struct OpenSource {
    pub(crate) format: Box<dyn symphonia::core::formats::FormatReader>,
    pub(crate) decoder: Box<dyn symphonia::core::codecs::Decoder>,
    pub(crate) track_id: u32,
    pub(crate) file_rate: u32,
    pub(crate) file_ch: usize,
    src_bits: u32,
    codec: String,
    pub(crate) n_frames: Option<u64>,
}

/// A `reqwest` fetch error rendered safely for logging.
///
/// **`without_url` is the load-bearing call here, not a tidy-up.** The URL behind
/// [`Source::Url`] is the pre-signed Subsonic `stream` URL: it carries `u` (username),
/// `t` (the md5 of password + salt) and `s` (the salt). Under Subsonic's auth scheme that
/// triple is a **replayable credential** — anyone holding it can issue requests as the
/// user until the password changes. `reqwest`'s `Display` appends `" for url ({url})"` to
/// almost every error it produces, so a bare `{e}` here writes a live credential to
/// stderr, where it can reach a terminal scrollback, a log file, or a shared CI record.
///
/// This is the same hazard `eko_net::client::safe_message` exists to strip on the
/// Subsonic API path, and `pro::offline::safe_reqwest` on the download path — fixed the
/// same way. No scrubber is needed on top: this site never wraps the error in an
/// `io::Error`, so `without_url` reaches it directly.
///
/// Cost to diagnosis: none. The error's kind — `"error sending request"`,
/// `"error decoding response body"` — is what identifies the fault, and the server being
/// streamed from is already known to whoever started playback.
fn safe_fetch_message(e: reqwest::Error) -> String {
    e.without_url().to_string()
}

/// Open a local file, server URL, or cached encrypted file: start any download, probe the
/// container, and build a decoder. Returns `None` on any failure.
pub(crate) fn open_source(src: Source) -> Option<OpenSource> {
    let (mss, ext): (MediaSourceStream, Option<String>) = match src {
        Source::File(path) => {
            let file = std::fs::File::open(&path).ok()?;
            let ext = std::path::Path::new(&path)
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_string());
            (
                MediaSourceStream::new(Box::new(file), Default::default()),
                ext,
            )
        }
        #[cfg(feature = "pro")]
        Source::Cached {
            track_id,
            plain_len,
        } => {
            use crate::pro::offline::EncryptedFileSource;
            let cache_dir = {
                let base = std::env::var("HOME")
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|_| std::env::temp_dir());
                base.join("Library/Caches/com.reactivepixels.eko/offline")
            };
            let sanitized: String = track_id
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || c == '-' || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let enc_path = cache_dir.join(format!("{sanitized}.enc"));
            let codec_hint = {
                let idx_path = cache_dir.join("index.json");
                std::fs::read_to_string(&idx_path)
                    .ok()
                    .and_then(|s| {
                        let v: serde_json::Value = serde_json::from_str(&s).ok()?;
                        v["entries"].as_array()?.iter().find_map(|e| {
                            if e["trackId"].as_str()? == track_id {
                                e["codec"].as_str().map(|c| c.to_string())
                            } else {
                                None
                            }
                        })
                    })
                    .unwrap_or_default()
            };
            let src = EncryptedFileSource::open(&enc_path, plain_len).ok()?;
            let ext = if codec_hint.is_empty() {
                None
            } else {
                Some(codec_hint)
            };
            (
                MediaSourceStream::new(Box::new(src), Default::default()),
                ext,
            )
        }
        Source::Url(url) => {
            let buf = Arc::new(Mutex::new(Vec::<u8>::new()));
            let done = Arc::new(AtomicBool::new(false));
            {
                let (buf, done) = (buf.clone(), done.clone());
                std::thread::spawn(move || {
                    let client = reqwest::blocking::Client::builder()
                        .connect_timeout(Duration::from_secs(10))
                        .timeout(Duration::from_secs(60))
                        .build()
                        .unwrap_or_else(|_| reqwest::blocking::Client::new());
                    match client.get(&url).send().and_then(|r| r.error_for_status()) {
                        Ok(mut resp) => {
                            let mut chunk = vec![0u8; 65536];
                            loop {
                                match resp.read(&mut chunk) {
                                    Ok(0) | Err(_) => break,
                                    Ok(n) => buf.lock().unwrap().extend_from_slice(&chunk[..n]),
                                }
                            }
                        }
                        Err(e) => eprintln!("engine fetch: {}", safe_fetch_message(e)),
                    }
                    done.store(true, Ordering::SeqCst);
                });
            }
            let s = HttpSource {
                buf,
                done,
                pos: 0,
                stall_count: 0,
            };
            (
                MediaSourceStream::new(Box::new(s), Default::default()),
                None,
            )
        }
    };

    let mut hint = Hint::new();
    if let Some(e) = &ext {
        hint.with_extension(e);
    }
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .ok()?;
    let format = probed.format;
    let (track_id, file_rate, file_ch, n_frames, src_bits, codec) = {
        let t = format.default_track()?;
        let cp = &t.codec_params;
        let codec = symphonia::default::get_codecs()
            .get_codec(cp.codec)
            .map(|d| d.short_name.to_string())
            .unwrap_or_default();
        (
            t.id,
            cp.sample_rate.unwrap_or(44100),
            cp.channels.map(|c| c.count()).unwrap_or(2),
            cp.n_frames,
            cp.bits_per_sample.unwrap_or(0),
            codec,
        )
    };
    let decoder = symphonia::default::get_codecs()
        .make(
            &format.default_track()?.codec_params,
            &DecoderOptions::default(),
        )
        .ok()?;
    Some(OpenSource {
        format,
        decoder,
        track_id,
        file_rate,
        file_ch,
        src_bits,
        codec,
        n_frames,
    })
}

/// Build the 10 biquad coefficient sets for the current EQ gains at sample rate `fs`.
fn eq_coeffs(gains: &[f32; 10], fs: u32) -> [Biquad; 10] {
    let mut c = [Biquad::default(); 10];
    for i in 0..10 {
        c[i] = Biquad::peaking(EQ_FREQS[i], 1.0, gains[i], fs as f32);
    }
    c
}

/// Decide whether the cpal callback may take the untouched-samples bypass.
#[inline]
fn is_bitperfect(eq_active: bool, vol: f32, rg_gain: f32) -> bool {
    !eq_active && vol == 1.0 && rg_gain == 1.0
}

/// Convert an optional ReplayGain value in dB to a clamped linear multiplier.
fn rg_db_to_linear(gain_db: Option<f32>) -> f32 {
    match gain_db {
        Some(db) if db != 0.0 => 10f32.powf(db / 20.0).clamp(0.0, 4.0),
        _ => 1.0,
    }
}

/// Output streams whose audio unit still exists, across every session.
static LIVE_OUTPUTS: AtomicUsize = AtomicUsize::new(0);

/// Counts one output stream for as long as its audio callback exists. The callback owns
/// it, so the count only drops when the audio unit itself is freed, not merely stopped.
struct OutputAlive;

impl OutputAlive {
    fn new() -> Self {
        LIVE_OUTPUTS.fetch_add(1, Ordering::SeqCst);
        OutputAlive
    }
}

impl Drop for OutputAlive {
    fn drop(&mut self) {
        LIVE_OUTPUTS.fetch_sub(1, Ordering::SeqCst);
    }
}

/// How many output streams still have a live audio unit.
///
/// Exists for `tests/output_release.rs`. A stopped session has to free its audio unit, not
/// just stop feeding it: cpal 0.15 never freed one opened on a device chosen by name, so
/// every track change left the previous track playing, with its decoded audio in memory.
pub fn live_output_streams() -> usize {
    LIVE_OUTPUTS.load(Ordering::SeqCst)
}

fn decode_and_play(
    first: First,
    first_uid: String,
    start_ms: u64,
    shared: Arc<Shared>,
    rx: mpsc::Receiver<Cmd>,
    device_name: Option<String>,
    mut dsp_output: triple_buffer::Output<DspSnapshot>,
) {
    let fail = |shared: &Shared| shared.playing.store(false, Ordering::SeqCst);

    let opened = match first {
        First::Source(source) => open_source(source),
        First::Opened(opened) => Some(opened),
    };
    let opened = match opened {
        Some(o) => o,
        None => {
            fail(&shared);
            return;
        }
    };
    let mut format = opened.format;
    let mut decoder = opened.decoder;
    let mut track_id = opened.track_id;
    let mut file_rate = opened.file_rate;
    let file_ch = opened.file_ch;
    let n_frames = opened.n_frames;
    let src_bits = opened.src_bits;
    let codec_name = opened.codec;

    let host = cpal::default_host();
    let device = device_name
        .as_ref()
        .and_then(|name| {
            host.output_devices()
                .ok()
                .and_then(|mut ds| ds.find(|d| d.name().map(|n| n == *name).unwrap_or(false)))
        })
        .or_else(|| host.default_output_device());
    let device = match device {
        Some(d) => d,
        None => {
            fail(&shared);
            return;
        }
    };
    let dev_name = device.name().unwrap_or_else(|_| "Output".into());
    *shared.device.lock().unwrap() = dev_name.clone();

    #[cfg(target_os = "macos")]
    let matched_rate = crate::coreaudio::match_device_rate(Some(&dev_name), file_rate);

    let config = match pick_config(&device, file_rate, file_ch) {
        Ok(c) => c,
        Err(_) => {
            fail(&shared);
            return;
        }
    };
    let out_rate = config.sample_rate.0;
    let out_ch = config.channels as usize;
    #[cfg(target_os = "macos")]
    let dev_rate = matched_rate.unwrap_or(out_rate);
    #[cfg(not(target_os = "macos"))]
    let dev_rate = out_rate;

    let est_total = est_samples(n_frames, file_rate, out_rate, out_ch);
    shared.total.store(est_total, Ordering::SeqCst);
    shared.rate.store(out_rate, Ordering::SeqCst);
    shared.channels.store(out_ch as u32, Ordering::SeqCst);
    shared.dev_rate.store(dev_rate, Ordering::SeqCst);
    shared.seg_meta.lock().unwrap().push(SegMeta {
        uid: first_uid,
        src_rate: file_rate,
        bits: src_bits,
        codec: codec_name,
    });
    if start_ms > 0 {
        // A resumed session: start at the saved position. Past the decoded edge, the
        // callback holds there until the decoder catches up (the same arm-and-snap a
        // forward seek uses).
        let target = (start_ms as u128 * out_rate as u128 / 1000) as usize * out_ch;
        let target = if est_total > 0 {
            target.min(est_total)
        } else {
            target
        };
        shared.pos.store(target, Ordering::SeqCst);
    }

    let cb = shared.clone();
    let err_shared = shared.clone();
    // Unified per-band, per-channel biquad delay state. Sized to MAX_BAND_STATE so the
    // same array serves the graphic EQ (free) and the parametric EQ (pro).
    // Owned entirely by the audio thread — never shared, never locked.
    let mut band_state = [[(0.0f32, 0.0f32); MAX_CH]; MAX_BAND_STATE];
    // Click-free transport: a short fade envelope for start / pause / resume / seek, and
    // smoothed gains so volume drags and ReplayGain changes never step mid-waveform.
    let fade_step = 1.0 / (FADE_SECS * out_rate as f32);
    let smooth = 1.0 - (-1.0 / (GAIN_SMOOTH_SECS * out_rate as f32)).exp();
    let mut env = 0.0f32; // 0 = silent, 1 = full; sessions fade in
    let mut g_vol = f32::from_bits(shared.vol.load(Ordering::SeqCst));
    let mut g_rg = f32::from_bits(shared.rg_gain.load(Ordering::SeqCst));
    let mut last_p = usize::MAX;
    // Effects (all buffers built here, for this session's rate), EQ glides, and the
    // "Slowed" read position (fractional frames).
    // Interfaces can expose many outputs: process the first MAX_CH, keep the rest silent.
    let pc = out_ch.min(MAX_CH);
    let mut chain = crate::fx::Chain::prepare(out_rate, out_ch.min(2));
    let mut eqg = EqGlide::default();
    let mut speed;
    // Start settled: the EQ, effects and speed are at their settings from the first
    // sample (gliding in from flat let the opening play unprocessed, then "kick in").
    {
        let dsp0 = dsp_output.read();
        eqg.step(dsp0, out_rate as usize * 4, out_rate as f32);
        speed = crate::fx::Smooth::new(dsp0.fx.speed, 0.15, out_rate as f32);
        if dsp0.fx.audible() {
            let mut silent = [0.0f32; MAX_CH];
            let n = out_ch.min(2);
            for _ in 0..out_rate {
                silent[..n].iter_mut().for_each(|x| *x = 0.0);
                chain.pre(&mut silent[..n], &dsp0.fx);
                chain.post(&mut silent[..n], &dsp0.fx);
            }
            chain.reset();
        }
    }
    let mut fpos = 0.0f64;
    let mut lufs_bits = u32::MAX;
    let alive = OutputAlive::new();
    let stream = device.build_output_stream(
        &config,
        move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
            // Owned by the callback: it is released only with the audio unit.
            let _alive = &alive;
            let paused = cb.paused.load(Ordering::Relaxed);
            if paused && env <= 0.0 {
                data.iter_mut().for_each(|s| *s = 0.0);
                return;
            }

            // ── Lock-free DSP parameter read ──────────────────────────────────
            // `dsp_output.read()` is wait-free (atomic index swap + pointer read).
            let dsp = dsp_output.read();
            let fx = &dsp.fx;

            // EQ settings glide toward their targets (no zipper or click on edits and
            // profile switches); coefficients are built from the gliding values.
            eqg.step(dsp, data.len() / out_ch.max(1), out_rate as f32);
            let eq_active = eqg.active(dsp.mode);
            let (pre, coeffs, n_coeffs) = if eq_active {
                eqg.coeffs(dsp, out_rate as f32)
            } else {
                (1.0, [Biquad::default(); MAX_BAND_STATE], 0usize)
            };

            let lb = cb.fx_lufs.load(Ordering::Relaxed);
            if lb != lufs_bits {
                lufs_bits = lb;
                let v = f32::from_bits(lb);
                chain.set_track_loudness(v.is_finite().then_some(v));
            }

            let vol = f32::from_bits(cb.vol.load(Ordering::Relaxed));
            let mut rg = f32::from_bits(cb.rg_gain.load(Ordering::Relaxed));
            let fx_busy = chain.busy(fx) || !speed.settled() || speed.cur != 1.0;
            let mut bit_perfect = is_bitperfect(eq_active, vol, rg) && !fx_busy;
            let mut rg_switch_at = cb.pending_rg_at.load(Ordering::Relaxed);
            let buf = cb.samples.lock().unwrap_or_else(|e| e.into_inner());
            let len = buf.len();
            let done = cb.done.load(Ordering::Relaxed);
            let mut p = cb.pos.load(Ordering::Relaxed);
            if last_p == usize::MAX || p != last_p {
                if last_p != usize::MAX {
                    // The playhead jumped (a seek): fade in from silence rather than
                    // splicing two unrelated points of the waveform together, and drop
                    // the effects' tails from the old position.
                    env = 0.0;
                    chain.reset();
                }
                fpos = (p / out_ch) as f64;
            }
            let soft_clip = dsp.soft_clip;
            // Metering tap: what is output, after the EQ, effects and ReplayGain, before
            // the volume slider. Relaxed atomic stores only — nothing here can block.
            let tap = &cb.tap;
            let mut t = tap.written();
            let mut x = [0.0f32; MAX_CH];
            for frame in data.chunks_mut(out_ch) {
                if p >= rg_switch_at {
                    // Gapless seam reached: the next item's ReplayGain starts here.
                    rg = f32::from_bits(cb.pending_rg.load(Ordering::Relaxed));
                    cb.rg_gain.store(rg.to_bits(), Ordering::Relaxed);
                    cb.pending_rg_at.store(usize::MAX, Ordering::Relaxed);
                    rg_switch_at = usize::MAX;
                    bit_perfect = is_bitperfect(eq_active, vol, rg) && !fx_busy;
                }
                // Fade envelope (pause fades out over FADE_SECS, then the callback idles).
                if paused {
                    env -= fade_step;
                    if env <= 0.0 {
                        env = 0.0;
                        frame.iter_mut().for_each(|s| *s = 0.0);
                        continue;
                    }
                } else if env < 1.0 {
                    env = (env + fade_step).min(1.0);
                }
                // Smoothed gains: converge on the targets within ~10 ms.
                g_vol += (vol - g_vol) * smooth;
                g_rg += (rg - g_rg) * smooth;
                if (g_vol - vol).abs() < 1e-6 {
                    g_vol = vol;
                }
                if (g_rg - rg).abs() < 1e-6 {
                    g_rg = rg;
                }
                speed.set(fx.speed);
                let mut sp = speed.tick();
                if (sp - 1.0).abs() < 1e-5 {
                    sp = 1.0;
                }
                // Read one frame: straight from the buffer at normal speed, interpolated
                // between frames when slowed. Past the decoded edge, hold (silence) until
                // the decoder catches up — except at the very end of the song, where the
                // last frames are read straight so playback can finish.
                let base = (fpos as usize) * out_ch;
                let slowed = sp != 1.0 && base + 3 * out_ch <= len;
                let avail = if slowed {
                    let fr = (fpos - fpos.floor()) as f32;
                    let prev = base.saturating_sub(out_ch);
                    for (c, v) in x[..pc].iter_mut().enumerate() {
                        *v = hermite(
                            buf.get(prev + c),
                            buf.get(base + c),
                            buf.get(base + out_ch + c),
                            buf.get(base + 2 * out_ch + c),
                            fr,
                        );
                    }
                    true
                } else if p + out_ch <= len && (sp == 1.0 || done) {
                    for (c, v) in x[..pc].iter_mut().enumerate() {
                        *v = buf.get(p + c);
                    }
                    true
                } else {
                    false
                };
                if !avail {
                    frame.iter_mut().for_each(|s| *s = 0.0);
                    for _ in 0..out_ch {
                        tap.put(t, 0.0);
                        t += 1;
                    }
                    continue;
                }
                // Untouched samples only when nothing is ramping.
                let steady = env >= 1.0 && g_vol == vol && g_rg == rg;
                if bit_perfect && steady && !slowed {
                    frame[..pc].copy_from_slice(&x[..pc]);
                    frame[pc..].fill(0.0);
                    for &v in frame.iter() {
                        tap.put(t, v);
                        t += 1;
                    }
                } else {
                    let xs = &mut x[..pc];
                    for v in xs.iter_mut() {
                        *v *= g_rg;
                    }
                    if fx_busy {
                        chain.pre(xs, fx);
                    }
                    if eq_active {
                        for (c, v) in xs.iter_mut().enumerate() {
                            let cc = c.min(MAX_CH - 1);
                            let mut y = *v * pre;
                            for (b, coef) in coeffs.iter().enumerate().take(n_coeffs) {
                                y = coef.process(&mut band_state[b][cc], y);
                            }
                            *v = y;
                        }
                    }
                    if fx_busy {
                        chain.post(xs, fx);
                    }
                    if xs.iter().any(|v| !v.is_finite()) {
                        // A filter blew up: output silence for this frame and clear the
                        // state so it recovers instead of staying NaN.
                        xs.fill(0.0);
                        band_state = [[(0.0, 0.0); MAX_CH]; MAX_BAND_STATE];
                        chain.reset();
                    }
                    for (o, &y) in frame.iter_mut().zip(xs.iter()) {
                        tap.put(t, y);
                        t += 1;
                        let mut v = y * g_vol * env;
                        if soft_clip && v.abs() > SOFT_CLIP_KNEE {
                            v = soft_clip_sample(v);
                        }
                        *o = v;
                    }
                    frame[pc..].fill(0.0);
                }
                // Advance: whole frames at normal speed, fractional when slowed. `pos`
                // stays a position in the song, so seek, progress and seams are unchanged.
                if slowed {
                    fpos += sp as f64;
                    p = (fpos as usize) * out_ch;
                } else {
                    p += out_ch;
                    fpos = (p / out_ch) as f64;
                }
            }
            tap.commit(t);
            cb.pos.store(p, Ordering::Relaxed);
            last_p = p;
            drop(buf);
            if p >= len && done {
                cb.playing.store(false, Ordering::Relaxed);
            }
        },
        move |e| {
            eprintln!("cpal stream error: {e}");
            err_shared.playing.store(false, Ordering::SeqCst);
            err_shared.done.store(true, Ordering::SeqCst);
        },
        None,
    );
    let stream = match stream {
        Ok(s) => s,
        Err(_) => {
            fail(&shared);
            return;
        }
    };
    if stream.play().is_err() {
        fail(&shared);
        return;
    }
    shared.opened.store(true, Ordering::SeqCst);

    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(FFT_N);
    let mut fbuf = vec![Complex::<f32>::new(0.0, 0.0); FFT_N];
    let mut meters: Option<crate::meters::Meters> = None;
    let mut win_buf: Vec<f32> = Vec::with_capacity(FFT_N * MAX_CH);
    let mut last_analyze = Instant::now();
    let mut decoding = true;
    // The decoder has finished an item and not yet asked what follows it.
    let mut awaiting_next = false;
    let mut resampler =
        (file_rate != out_rate).then(|| Resampler::new(out_ch, file_rate, out_rate));

    loop {
        if decoding {
            let mut local: Vec<f32> = Vec::new();
            for _ in 0..16 {
                match format.next_packet() {
                    Ok(packet) => {
                        if packet.track_id() != track_id {
                            continue;
                        }
                        match decoder.decode(&packet) {
                            Ok(decoded) => {
                                let spec = *decoded.spec();
                                let mut sb =
                                    SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
                                sb.copy_interleaved_ref(decoded);
                                let mut chunk = sb.samples().to_vec();
                                // Trust the decoded packet's layout, not the container's:
                                // some mono AAC files declare 2 channels, and reading mono
                                // as stereo played them at double speed.
                                let ch = spec.channels.count().max(1);
                                if ch != out_ch {
                                    chunk = remix(&chunk, ch, out_ch);
                                }
                                if let Some(rs) = resampler.as_mut() {
                                    chunk = rs.process(&chunk);
                                }
                                local.extend_from_slice(&chunk);
                            }
                            Err(SymError::DecodeError(_)) => continue,
                            Err(_) => {
                                decoding = false;
                                break;
                            }
                        }
                    }
                    Err(_) => {
                        decoding = false;
                        break;
                    }
                }
            }
            if !local.is_empty() {
                shared.samples.lock().unwrap().extend_from_slice(&local);
            }
            if !decoding {
                awaiting_next = true;
            }
        }

        if awaiting_next
            && may_join(
                &shared.seg_starts.lock().unwrap(),
                shared.pos.load(Ordering::SeqCst),
            )
        {
            awaiting_next = false;
            let after = shared
                .seg_meta
                .lock()
                .unwrap()
                .last()
                .map(|m| m.uid.clone())
                .unwrap_or_default();
            let joined = match shared.continuer.next_after(&after) {
                Next::Nothing => {
                    *shared.end.lock().unwrap() = EndReason::QueueEnd;
                    None
                }
                Next::Unplayable { uid } => {
                    *shared.end.lock().unwrap() = EndReason::OpenFailed { uid };
                    None
                }
                Next::Open { uid, source, rg_db } => match open_source(source) {
                    None => {
                        *shared.end.lock().unwrap() = EndReason::OpenFailed { uid };
                        None
                    }
                    // Join when the next item shares the CURRENT item's native rate: both
                    // then resample to `out_rate` identically, so the join is seamless (and
                    // bit-perfect when out_rate == file_rate). Compare against `file_rate`,
                    // NOT `out_rate`: on a device locked to another rate (44.1k files on a
                    // 48k Bluetooth output) an `== out_rate` check fails on every track and
                    // silently kills gapless.
                    Some(nd) if nd.file_rate == file_rate => Some((uid, nd, rg_db)),
                    // A real rate change: this session can't play it. Leave it opened for
                    // the next one, so a stream is not downloaded twice.
                    Some(nd) => {
                        *shared.handover.lock().unwrap() = Some((uid.clone(), nd));
                        *shared.end.lock().unwrap() = EndReason::RateChange { uid };
                        None
                    }
                },
            };
            match joined {
                Some((uid, nd, rg_db)) => {
                    let boundary = shared.samples.lock().unwrap().len();
                    // Sample-accurate ReplayGain at the gapless seam: the callback switches
                    // to the next item's gain exactly when the playhead crosses `boundary`.
                    shared
                        .pending_rg
                        .store(rg_db_to_linear(rg_db).to_bits(), Ordering::SeqCst);
                    shared.pending_rg_at.store(boundary, Ordering::SeqCst);
                    shared.seg_starts.lock().unwrap().push(boundary);
                    shared.seg_meta.lock().unwrap().push(SegMeta {
                        uid,
                        src_rate: nd.file_rate,
                        bits: nd.src_bits,
                        codec: nd.codec,
                    });
                    shared.total.store(
                        boundary + est_samples(nd.n_frames, nd.file_rate, out_rate, out_ch),
                        Ordering::SeqCst,
                    );
                    format = nd.format;
                    decoder = nd.decoder;
                    track_id = nd.track_id;
                    file_rate = nd.file_rate;
                    // Keep the resampler's state across a gapless join: the next item
                    // continues the same waveform timeline at the same rate.
                    decoding = true;
                }
                None => {
                    let actual = shared.samples.lock().unwrap().len();
                    shared.total.store(actual, Ordering::SeqCst);
                    shared.done.store(true, Ordering::SeqCst);
                }
            }
        }

        release_played(&shared);

        if last_analyze.elapsed() >= Duration::from_millis(33) {
            analyze(&shared, &fft, &mut fbuf, &mut meters, &mut win_buf);
            last_analyze = Instant::now();
        }

        let timeout = if decoding {
            Duration::from_millis(0)
        } else {
            Duration::from_millis(33)
        };
        let mut stop = false;
        let mut first = rx.recv_timeout(timeout);
        loop {
            match first {
                Ok(Cmd::Pause) => shared.paused.store(true, Ordering::SeqCst),
                Ok(Cmd::Resume) => shared.paused.store(false, Ordering::SeqCst),
                Ok(Cmd::Seek(frame)) => {
                    let starts = shared.seg_starts.lock().unwrap().clone();
                    let cur = shared.pos.load(Ordering::SeqCst);
                    let i = segment_at(&starts, cur);
                    let track_start = starts[i];
                    let len = shared.samples.lock().unwrap().len();
                    // Seek upper bound:
                    //  - a non-final segment ends at the next boundary (fixed);
                    //  - the final segment, once fully decoded, ends at the real decoded `len`;
                    //  - the final segment while still STREAMING ends at the ESTIMATED track
                    //    length (`shared.total`), so a forward seek may land PAST the download
                    //    edge. The callback outputs silence and holds `pos` while it's beyond
                    //    the decoded buffer (it only advances when `p + out_ch <= len`), so
                    //    playback auto-resumes the instant the decoder reaches the target —
                    //    "arm-and-snap". This needs no realtime-callback change and stays
                    //    bit-perfect (we still decode the original file, never a transcode).
                    //    The frontend shows the buffered extent (`buffered_ms`) so the wait is
                    //    visible. See docs/architecture/overview.md + ROADMAP.
                    let done = shared.done.load(Ordering::SeqCst);
                    let end = match starts.get(i + 1).copied() {
                        Some(next) => next,
                        None if done => len,
                        None => (shared.total.load(Ordering::SeqCst)).max(len),
                    };
                    let target = track_start
                        .saturating_add(frame.saturating_mul(out_ch))
                        .min(end);
                    shared.pos.store(target, Ordering::SeqCst);
                }
                Ok(Cmd::Rearm) => match rearm(&shared) {
                    Rearmed::Lookahead => {
                        decoding = false;
                        awaiting_next = true;
                    }
                    Rearmed::Answer => awaiting_next = true,
                    Rearmed::Nothing => {}
                },
                Ok(Cmd::Stop) | Err(RecvTimeoutError::Disconnected) => {
                    stop = true;
                    break;
                }
                Err(RecvTimeoutError::Timeout) => break,
            }
            match rx.try_recv() {
                Ok(c) => first = Ok(c),
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    stop = true;
                    break;
                }
            }
        }
        if stop {
            break;
        }
    }
}

/// Free tracks that have finished playing in this gapless session. A seek never goes back
/// before the current track's start, and "previous track" starts a new session, so audio
/// before that point is never read again. Returns the chunks freed.
fn release_played(shared: &Shared) -> usize {
    let start = {
        let starts = shared.seg_starts.lock().unwrap();
        starts[segment_at(&starts, shared.pos.load(Ordering::SeqCst))]
    };
    shared.samples.lock().unwrap().release_before(start)
}

fn stop_current(engine: &Engine) {
    if let Some(tx) = engine.cmd.lock().unwrap().take() {
        let _ = tx.send(Cmd::Stop);
    }
}

fn new_shared(
    settings: &Settings,
    continuer: Arc<dyn Continuer>,
) -> (Arc<Shared>, triple_buffer::Output<DspSnapshot>) {
    let (dsp_input, dsp_output) = triple_buffer(&settings.dsp());
    let shared = Arc::new(Shared {
        pos: AtomicUsize::new(0),
        total: AtomicUsize::new(0),
        rate: AtomicU32::new(0),
        channels: AtomicU32::new(2),
        dev_rate: AtomicU32::new(0),
        paused: AtomicBool::new(false),
        playing: AtomicBool::new(true),
        done: AtomicBool::new(false),
        device: Mutex::new(String::new()),
        bands: Mutex::new(vec![0.0; N_BANDS]),
        spectrum: Mutex::new(vec![SPEC_FLOOR_DB; SPEC_BANDS]),
        tap: crate::meters::Tap::new(),
        meters: Mutex::new(crate::meters::Published::default()),
        want_meters_until: std::sync::atomic::AtomicU64::new(0),
        want_spectrum_until: std::sync::atomic::AtomicU64::new(0),
        samples: Mutex::new(crate::sample_store::SampleStore::new()),
        dsp_input: Mutex::new(dsp_input),
        vol: AtomicU32::new(settings.vol_gain.to_bits()),
        rg_gain: AtomicU32::new(1.0f32.to_bits()),
        fx_lufs: AtomicU32::new(settings.fx_lufs.unwrap_or(f32::NAN).to_bits()),
        pending_rg: AtomicU32::new(1.0f32.to_bits()),
        pending_rg_at: AtomicUsize::new(usize::MAX),
        seg_starts: Mutex::new(vec![0]),
        seg_meta: Mutex::new(Vec::new()),
        opened: AtomicBool::new(false),
        stopped: AtomicBool::new(false),
        end: Mutex::new(EndReason::None),
        handover: Mutex::new(None),
        continuer,
    });
    (shared, dsp_output)
}

fn start_session(
    engine: &Engine,
    continuer: Arc<dyn Continuer>,
) -> (
    Arc<Shared>,
    mpsc::Receiver<Cmd>,
    triple_buffer::Output<DspSnapshot>,
) {
    stop_current(engine);
    let (shared, dsp_output) = new_shared(&engine.settings.lock().unwrap(), continuer);
    *engine.shared.0.lock().unwrap() = Some(shared.clone());
    let (tx, rx) = mpsc::channel();
    *engine.cmd.lock().unwrap() = Some(tx);
    (shared, rx, dsp_output)
}

fn stub() -> EngineStatus {
    EngineStatus {
        playing: true,
        pos_ms: 0,
        dur_ms: 0,
        buffered_ms: 0,
        rate: 0,
        channels: 0,
        device: String::new(),
        src_rate: 0,
        dev_rate: 0,
        bits: 0,
        codec: String::new(),
        seg: 0,
        uid: String::new(),
    }
}

// ── Public API ────────────────────────────────────────────────────────────────
//
// These were `#[tauri::command]` functions before the engine moved into `eko-core`.
// The bodies are unchanged; each `engine: tauri::State<Engine>` parameter became
// `&self`, and every `engine.` became `self.`. `crates/eko-tauri/src/commands/engine.rs`
// re-exposes each one under its original command name so the IPC surface is identical.

impl Engine {
    /// Start a session for the player: its own continuer, the item's gain, and a start
    /// position.
    pub(crate) fn start_player_session(
        &self,
        uid: String,
        first: First,
        start_ms: u64,
        rg_db: Option<f64>,
        continuer: Arc<dyn Continuer>,
    ) {
        let (shared, rx, dsp_out) = start_session(self, continuer);
        shared.rg_gain.store(
            rg_db_to_linear(rg_db.map(|d| d as f32)).to_bits(),
            Ordering::Relaxed,
        );
        let dev = self.device_pref.lock().unwrap().clone();
        std::thread::spawn(move || decode_and_play(first, uid, start_ms, shared, rx, dev, dsp_out));
    }

    /// A session for an item nothing could resolve. It exists and never opens, so the
    /// player reports it on its next tick exactly like a file that would not open.
    pub(crate) fn start_dead_session(&self, uid: String) {
        let (shared, _rx, _dsp_out) = start_session(self, Arc::new(NoNext));
        shared.seg_meta.lock().unwrap().push(SegMeta {
            uid,
            ..SegMeta::default()
        });
        shared.playing.store(false, Ordering::SeqCst);
    }

    /// The source the live session opened for its successor, if it left one.
    pub(crate) fn take_handover(&self) -> Option<(String, OpenSource)> {
        self.shared
            .0
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|sh| sh.handover.lock().unwrap().take())
    }

    pub(crate) fn weak(&self) -> Weak<Inner> {
        Arc::downgrade(&self.inner)
    }

    pub(crate) fn from_inner(inner: Arc<Inner>) -> Engine {
        Engine { inner }
    }

    /// Play a local file.
    pub fn play(&self, path: String) -> EngineStatus {
        let (shared, rx, dsp_out) = start_session(self, Arc::new(NoNext));
        let dev = self.device_pref.lock().unwrap().clone();
        std::thread::spawn(move || {
            decode_and_play(
                First::Source(Source::File(path)),
                String::new(),
                0,
                shared,
                rx,
                dev,
                dsp_out,
            )
        });
        stub()
    }

    /// Play a remote URL (Navidrome stream) — downloaded + decoded natively (bit-perfect).
    pub fn play_url(&self, url: String) -> EngineStatus {
        let (shared, rx, dsp_out) = start_session(self, Arc::new(NoNext));
        let dev = self.device_pref.lock().unwrap().clone();
        std::thread::spawn(move || {
            decode_and_play(
                First::Source(Source::Url(url)),
                String::new(),
                0,
                shared,
                rx,
                dev,
                dsp_out,
            )
        });
        stub()
    }

    /// Play a cached offline track by Subsonic track ID (Pro only).
    #[cfg(feature = "pro")]
    pub fn play_cached(&self, track_id: String, plain_len: u64) -> EngineStatus {
        let (shared, rx, dsp_out) = start_session(self, Arc::new(NoNext));
        let dev = self.device_pref.lock().unwrap().clone();
        std::thread::spawn(move || {
            decode_and_play(
                First::Source(Source::Cached {
                    track_id,
                    plain_len,
                }),
                String::new(),
                0,
                shared,
                rx,
                dev,
                dsp_out,
            )
        });
        stub()
    }

    /// Choose the output device by name (None / empty = system default).
    pub fn set_device(&self, name: Option<String>) {
        *self.device_pref.lock().unwrap() = name.filter(|s| !s.is_empty());
    }

    /// Pause playback.
    pub fn pause(&self) {
        if let Some(sh) = self.shared.0.lock().unwrap().as_ref() {
            sh.paused.store(true, Ordering::SeqCst);
        }
        send(self, Cmd::Pause);
    }

    /// Resume playback from the current position.
    pub fn resume(&self) {
        if let Some(sh) = self.shared.0.lock().unwrap().as_ref() {
            sh.paused.store(false, Ordering::SeqCst);
        }
        send(self, Cmd::Resume);
    }

    /// Seek to `secs` seconds from the beginning of the track.
    pub fn seek(&self, secs: f64) {
        if let Some(sh) = self.shared.0.lock().unwrap().as_ref() {
            let rate = sh.rate.load(Ordering::SeqCst);
            let clamped = if secs.is_nan() {
                0.0
            } else {
                secs.clamp(0.0, 1.0e7)
            };
            let frame = (clamped * rate as f64) as usize;
            send(self, Cmd::Seek(frame));
        }
    }

    /// Stop playback and tear down the current session.
    pub fn stop(&self) {
        stop_current(self);
        if let Some(sh) = self.shared.0.lock().unwrap().as_ref() {
            sh.stopped.store(true, Ordering::SeqCst);
            sh.playing.store(false, Ordering::SeqCst);
        }
    }

    /// Update the 10-band graphic EQ parameters.
    pub fn set_eq(&self, enabled: bool, preamp: f64, gains: Vec<f32>) {
        {
            let mut s = self.settings.lock().unwrap();
            s.eq.enabled = enabled;
            s.eq.preamp = preamp as f32;
            for (i, g) in s.eq.gains.iter_mut().enumerate() {
                *g = gains.get(i).copied().unwrap_or(0.0);
            }
        }
        self.publish_dsp();
    }

    /// Set the Advanced (parametric) EQ. Takes effect when the mode is `Advanced`.
    pub fn set_advanced_eq(&self, mut params: crate::peq::PeqParams) {
        params.bands.truncate(crate::peq::MAX_PEQ_BANDS);
        self.settings.lock().unwrap().advanced = params;
        self.publish_dsp();
    }

    /// Switch which EQ mode is routed to the DSP path.
    /// Turn the output soft clipper on or off.
    pub fn set_soft_clip(&self, on: bool) {
        self.settings.lock().unwrap().soft_clip = on;
        self.publish_dsp();
    }

    pub fn set_eq_mode(&self, mode: EqMode) {
        self.settings.lock().unwrap().eq_mode = mode;
        self.publish_dsp();
    }

    /// Set the parametric EQ configuration (Pro only).
    ///
    /// The Pro *entitlement* check is NOT here: it needs a `tauri::AppHandle` to locate
    /// the licence file, so it stays in `eko-tauri`'s `engine_set_param_eq` wrapper and
    /// still runs before this method is ever called.
    #[cfg(feature = "pro")]
    pub fn set_param_eq(
        &self,
        enabled: bool,
        preamp: f64,
        bands: Vec<crate::pro::param_eq::ParamBand>,
    ) {
        {
            let mut s = self.settings.lock().unwrap();
            let p = &mut s.param_eq;
            p.enabled = enabled;
            p.preamp = preamp as f32;
            p.bands = [None; crate::pro::param_eq::MAX_PARAM_BANDS];
            let count = bands.len().min(crate::pro::param_eq::MAX_PARAM_BANDS);
            for (i, b) in bands
                .into_iter()
                .take(crate::pro::param_eq::MAX_PARAM_BANDS)
                .enumerate()
            {
                p.bands[i] = Some(b);
            }
            p.count = count;
        }
        self.publish_dsp();
    }

    /// Set playback volume from the dial position (0..1).
    pub fn set_volume(&self, vol: f64) {
        let v = vol.clamp(0.0, 1.0) as f32;
        let gain = v * v;
        self.settings.lock().unwrap().vol_gain = gain;
        if let Some(sh) = self.shared.0.lock().unwrap().as_ref() {
            sh.vol.store(gain.to_bits(), Ordering::Relaxed);
        }
    }

    /// Set the effects chain and speed (sanitized). Glides in on the audio thread.
    pub fn set_fx(&self, fx: crate::fx::FxSettings) {
        self.settings.lock().unwrap().fx = fx.sanitized();
        self.publish_dsp();
    }

    /// The effects chain currently set.
    pub fn fx(&self) -> crate::fx::FxSettings {
        self.settings.lock().unwrap().fx
    }

    /// The playing track's loudness (integrated LUFS, after normalization), for level
    /// matching ahead of the non-linear effects. `None` = not measured.
    pub fn set_fx_loudness(&self, lufs: Option<f32>) {
        let v = lufs.filter(|v| v.is_finite());
        self.settings.lock().unwrap().fx_lufs = v;
        if let Some(sh) = self.shared.0.lock().unwrap().as_ref() {
            sh.fx_lufs
                .store(v.unwrap_or(f32::NAN).to_bits(), Ordering::Relaxed);
        }
    }

    /// Hand the current DSP settings to the live session's audio callback.
    fn publish_dsp(&self) {
        let dsp = self.settings.lock().unwrap().dsp();
        if let Some(sh) = self.shared.0.lock().unwrap().as_ref() {
            sh.dsp_input.lock().unwrap().write(dsp);
        }
    }

    /// Apply a ReplayGain adjustment, in dB, as an output gain (off by default).
    pub fn set_replaygain(&self, gain_db: Option<f32>) {
        if let Some(sh) = self.shared.0.lock().unwrap().as_ref() {
            sh.rg_gain
                .store(rg_db_to_linear(gain_db).to_bits(), Ordering::Relaxed);
        }
    }

    /// Store the current track metadata for the mini player to read.
    pub fn set_now_playing(&self, np: NowPlaying) {
        *self.now.lock().unwrap() = np;
    }

    /// Read the current track metadata (used by the mini-player window).
    ///
    /// When the player has an item, its title, artist, cover and position win over what
    /// the main window last set: the player may have moved on while that window slept.
    pub fn now_playing(&self) -> NowPlaying {
        let mut np = self.now.lock().unwrap().clone();
        self.player.fill_now_playing(&mut np);
        np
    }

    /// Return the latest 32-band spectrum magnitudes (0.0–1.0, log-spaced).
    /// Calibrated analyzer feed: dBFS per band, [`SPEC_BANDS`] log-spaced bands from
    /// [`SPEC_LO_HZ`] to [`SPEC_HI_HZ`] (capped at Nyquist). Empty with no session.
    pub fn spectrum_db(&self) -> Vec<f32> {
        let guard = self.shared.0.lock().unwrap();
        guard
            .as_ref()
            .map(|sh| {
                sh.want_spectrum_until
                    .store(now_ms() + WANT_MS, Ordering::Relaxed);
                sh.spectrum.lock().unwrap().clone()
            })
            .unwrap_or_default()
    }

    /// Loudness, peaks, correlation, goniometer points and the waveform columns newer
    /// than `since` (see [`crate::meters::MeterFrame`]). Default/empty with no session.
    pub fn meters(&self, since: u64) -> crate::meters::MeterFrame {
        let guard = self.shared.0.lock().unwrap();
        guard
            .as_ref()
            .map(|sh| {
                sh.want_meters_until
                    .store(now_ms() + WANT_MS, Ordering::Relaxed);
                sh.meters.lock().unwrap().frame_since(since)
            })
            .unwrap_or_default()
    }

    /// The last `WAVE_FRAMES` frames the output played, as unsigned bytes centred on 128 —
    /// `[mono…, left…, right…]` — the time-domain format MilkDrop-style visualizers read.
    /// Silence (all 128) with no session.
    pub fn waveform_u8(&self) -> Vec<u8> {
        let mut out = vec![128u8; WAVE_FRAMES * 3];
        let guard = self.shared.0.lock().unwrap();
        let Some(sh) = guard.as_ref() else {
            return out;
        };
        let ch = (sh.channels.load(Ordering::Relaxed) as usize).max(1);
        let end = sh.tap.written();
        let end = end - end % ch;
        if end < WAVE_FRAMES * ch {
            return out;
        }
        let mut buf = Vec::with_capacity(WAVE_FRAMES * ch);
        sh.tap.read(end - WAVE_FRAMES * ch, end, &mut buf);
        let to_u8 = |x: f32| (x.clamp(-1.0, 1.0) * 127.0 + 128.0).round() as u8;
        for (i, fr) in buf.chunks_exact(ch).take(WAVE_FRAMES).enumerate() {
            let l = fr[0];
            let r = if ch > 1 { fr[1] } else { l };
            out[i] = to_u8(0.5 * (l + r));
            out[WAVE_FRAMES + i] = to_u8(l);
            out[2 * WAVE_FRAMES + i] = to_u8(r);
        }
        out
    }

    pub fn bands(&self) -> Vec<f32> {
        let guard = self.shared.0.lock().unwrap();
        guard
            .as_ref()
            .map(|sh| {
                sh.want_spectrum_until
                    .store(now_ms() + WANT_MS, Ordering::Relaxed);
                sh.bands.lock().unwrap().clone()
            })
            .unwrap_or_default()
    }

    /// Return an [`EngineStatus`] snapshot for the currently-active session.
    pub fn status(&self) -> Option<EngineStatus> {
        self.shared.0.lock().unwrap().as_deref().map(status_of)
    }

    /// The live session as the player sees it. A stopped session counts as none.
    pub fn session_view(&self) -> SessionView {
        let guard = self.shared.0.lock().unwrap();
        let Some(sh) = guard.as_deref() else {
            return SessionView::default();
        };
        if sh.stopped.load(Ordering::SeqCst) {
            return SessionView::default();
        }
        let st = status_of(sh);
        // Bound first: a guard taken in the tail expression would outlive `guard`.
        let end = sh.end.lock().unwrap().clone();
        SessionView {
            exists: true,
            opened: sh.opened.load(Ordering::SeqCst),
            playing: sh.playing.load(Ordering::SeqCst),
            paused: sh.paused.load(Ordering::SeqCst),
            uid: st.uid,
            pos_ms: st.pos_ms,
            dur_ms: st.dur_ms,
            end,
        }
    }

    /// Ask the live session to drop decoded audio after the playing item and ask again
    /// what follows it.
    pub fn rearm(&self) {
        send(self, Cmd::Rearm);
    }
}

/// Status of one session. The stream facts (source rate, bits, codec, uid) are the
/// playing item's, not the last decoded one's: with look-ahead buffered they differ.
fn status_of(sh: &Shared) -> EngineStatus {
    let rate = sh.rate.load(Ordering::SeqCst).max(1);
    let ch = sh.channels.load(Ordering::SeqCst).max(1);
    let pos = sh.pos.load(Ordering::SeqCst);
    let total = sh.total.load(Ordering::SeqCst);
    let playing = sh.playing.load(Ordering::SeqCst) && !sh.paused.load(Ordering::SeqCst);
    let device = sh.device.lock().unwrap().clone();
    let dev_rate = sh.dev_rate.load(Ordering::SeqCst);

    let starts = sh.seg_starts.lock().unwrap().clone();
    let seg = segment_at(&starts, pos);
    let track_start = starts[seg];
    let track_total = match starts.get(seg + 1) {
        Some(&next_start) => next_start.saturating_sub(track_start),
        None => total.saturating_sub(track_start),
    };
    let pos_in = pos.saturating_sub(track_start) as u64;
    let denom = rate as u64 * ch as u64;
    // Decoded-so-far point within the current track (the "buffered" extent on the scrubber).
    let buffered = sh.samples.lock().unwrap().len();
    let buffered_in = buffered.saturating_sub(track_start).min(track_total) as u64;
    let meta = sh
        .seg_meta
        .lock()
        .unwrap()
        .get(seg)
        .cloned()
        .unwrap_or_default();

    EngineStatus {
        playing,
        pos_ms: pos_in * 1000 / denom,
        dur_ms: track_total as u64 * 1000 / denom,
        buffered_ms: buffered_in * 1000 / denom,
        rate,
        channels: ch,
        device,
        src_rate: meta.src_rate,
        dev_rate,
        bits: meta.bits,
        codec: meta.codec,
        seg: seg as u32,
        uid: meta.uid,
    }
}

fn send(engine: &Engine, cmd: Cmd) {
    if let Some(tx) = engine.cmd.lock().unwrap().as_ref() {
        let _ = tx.send(cmd);
    }
}

/// List available output devices (DACs) by name.
/// The system's current default output device, by name.
pub fn default_device_name() -> Option<String> {
    cpal::default_host()
        .default_output_device()
        .and_then(|d| d.name().ok())
}

pub fn list_devices() -> Vec<String> {
    let host = cpal::default_host();
    host.output_devices()
        .map(|ds| ds.filter_map(|d| d.name().ok()).collect())
        .unwrap_or_default()
}

/// Compute the parametric EQ frequency-response curve for the on-screen preview
/// (Pro only). Returns `CURVE_POINTS + 1` summed-magnitude values (dB, clamped to
/// ±20) over a log-spaced grid from 20 Hz to 20 kHz at 48 kHz. Built from the SAME
/// `Biquad` coefficients the audio path uses, so the curve can't drift from what's
/// audible — there is no separate response math anywhere else.
#[cfg(feature = "pro")]
pub fn eq_curve(bands: Vec<crate::pro::param_eq::ParamBand>, preamp: f64) -> Vec<f32> {
    const CURVE_POINTS: usize = 200;
    const F_MIN: f32 = 20.0;
    const F_MAX: f32 = 20_000.0;
    const FS: f32 = 48_000.0;
    const DB_RANGE: f32 = 20.0;

    let preamp = preamp as f32;
    // Precompute coefficients once per active band (disabled / zero-gain bands
    // contribute nothing, exactly as the audio cascade skips them).
    let coeffs: Vec<Biquad> = bands
        .iter()
        .filter(|b| b.is_active())
        .map(|b| b.coeffs(FS))
        .collect();

    (0..=CURVE_POINTS)
        .map(|i| {
            let frac = i as f32 / CURVE_POINTS as f32;
            let f = F_MIN * (F_MAX / F_MIN).powf(frac);
            let db = coeffs
                .iter()
                .fold(preamp, |acc, c| acc + c.magnitude_db(f, FS));
            db.clamp(-DB_RANGE, DB_RANGE)
        })
        .collect()
}

/// Parse an AutoEQ `ParametricEQ.txt` text and return the bands + preamp (Pro only).
///
/// As with [`Engine::set_param_eq`], the Pro entitlement check stays in the
/// `eko-tauri` wrapper — it needs a `tauri::AppHandle` to find the licence file.
#[cfg(feature = "pro")]
pub fn parse_autoeq(text: String) -> Result<serde_json::Value, String> {
    let (preamp, bands) = crate::pro::param_eq::parse_autoeq(&text)?;
    let v = serde_json::json!({ "preamp": preamp, "bands": bands });
    Ok(v)
}

/// Read an AutoEQ `ParametricEQ.txt` file at the given absolute path and parse it (Pro only).
///
/// As with [`Engine::set_param_eq`], the Pro entitlement check stays in the
/// `eko-tauri` wrapper — it needs a `tauri::AppHandle` to find the licence file.
#[cfg(feature = "pro")]
pub fn import_autoeq_file(path: String) -> Result<serde_json::Value, String> {
    let text = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read file '{}': {}", path, e))?;
    let (preamp, bands) = crate::pro::param_eq::parse_autoeq(&text)?;
    let v = serde_json::json!({ "preamp": preamp, "bands": bands });
    Ok(v)
}
#[cfg(test)]
mod tests {
    use super::*;

    /// A signed Subsonic `stream` URL of exactly the shape [`Source::Url`] is handed:
    /// `t` is an md5 (32 hex chars) that, with `u` and `s`, replays as the user.
    const SIGNED_STREAM_URL: &str = "https://music.example.com/rest/stream.view\
         ?id=tr-1&u=rod&t=5f4dcc3b5aa765d61d8327deb882cf99&s=abc123&v=1.16.1&c=eko";

    /// The stderr write at the `Source::Url` fetch site must never carry the signed URL.
    ///
    /// This matters twice over: the token is a replayable credential, and `eko-cli`'s TUI
    /// never redirects fd 2 — so a stray stderr write also lands on the alternate screen
    /// mid-frame. Pinned against a *real* `reqwest::Error`, not a synthesised string.
    #[test]
    fn a_failed_fetch_never_logs_the_signed_url_or_auth_token() {
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_millis(500))
            .build()
            .expect("client builds");
        // Port 1 refuses instantly: no DNS, no network, no timeout.
        let url = SIGNED_STREAM_URL.replace("https://music.example.com", "http://127.0.0.1:1");
        let err = client
            .get(&url)
            .send()
            .expect_err("a connection to port 1 must fail");

        // The hazard is real: reqwest's own rendering does carry the token.
        assert!(
            err.to_string()
                .contains("t=5f4dcc3b5aa765d61d8327deb882cf99"),
            "reqwest stopped appending the URL — this test's premise needs rechecking: {err}"
        );

        let safe = safe_fetch_message(err);
        assert!(
            !safe.contains("t=5f4dcc3b5aa765d61d8327deb882cf99"),
            "leaked the auth token: {safe}"
        );
        assert!(!safe.contains("t="), "leaked a `t=` parameter: {safe}");
        assert!(!safe.contains("u="), "leaked a `u=` parameter: {safe}");
        assert!(!safe.contains("s="), "leaked an `s=` parameter: {safe}");
        assert!(!safe.contains("for url"), "leaked the URL clause: {safe}");
        assert!(!safe.contains("127.0.0.1:1"), "leaked the host: {safe}");
        let hex_run = safe
            .as_bytes()
            .windows(32)
            .any(|w| w.iter().all(|b| b.is_ascii_hexdigit()));
        assert!(!hex_run, "leaked a 32-char hex run: {safe}");

        // Non-vacuous: a message stripped to nothing would pass every assertion above.
        // `without_url` removes the URL, not the error — the diagnostic kind survives.
        assert!(
            safe.contains("error sending request"),
            "the message was stripped to nothing, so the assertions above prove nothing: \
             {safe:?}"
        );
    }

    #[test]
    fn remix_passthrough_when_equal() {
        let d = vec![0.1, 0.2, 0.3, 0.4];
        assert_eq!(remix(&d, 2, 2), d);
    }

    #[test]
    fn remix_mono_to_stereo_duplicates() {
        let mono = vec![0.5, -0.5];
        assert_eq!(remix(&mono, 1, 2), vec![0.5, 0.5, -0.5, -0.5]);
        // Extra outputs stay silent: no doubled signal on multi-output interfaces.
        assert_eq!(remix(&[0.1, 0.2], 2, 4), vec![0.1, 0.2, 0.0, 0.0]);
        assert_eq!(remix(&[0.3], 1, 4), vec![0.3, 0.3, 0.0, 0.0]);
    }

    #[test]
    fn resample_identity_when_equal() {
        let d = vec![0.0, 1.0, 0.0, -1.0];
        assert_eq!(resample(&d, 1, 48_000, 48_000), d);
    }

    #[test]
    fn soft_clip_leaves_normal_levels_alone_and_never_exceeds_full_scale() {
        for x in [0.0f32, 0.3, -0.7, 0.94, -0.95] {
            assert_eq!(soft_clip_sample(x), x);
        }
        let mut prev = 0.0;
        for i in 0..400 {
            let x = 0.95 + i as f32 * 0.01; // up to +12 dB over
            let y = soft_clip_sample(x);
            assert!(y <= 1.0 && y >= prev, "x {x} -> {y}");
            assert_eq!(soft_clip_sample(-x), -y);
            prev = y;
        }
    }

    #[test]
    fn analyzer_bands_read_a_tone_at_its_level_and_frequency() {
        // A -6 dBFS 1 kHz sine through the same window/FFT/scaling as `analyze`.
        let rate = 48_000.0f32;
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_N);
        let win = hann();
        let amp = 0.5f32;
        let mut buf: Vec<Complex<f32>> = (0..FFT_N)
            .map(|i| {
                Complex::new(
                    amp * (2.0 * PI * 1000.0 * i as f32 / rate).sin() * win[i],
                    0.0,
                )
            })
            .collect();
        fft.process(&mut buf);
        let scale = 16.0 / (FFT_N as f32 * FFT_N as f32);
        let power: Vec<f32> = buf[..=FFT_N / 2]
            .iter()
            .map(|c| c.norm_sqr() * scale)
            .collect();
        let db = band_levels_db(
            &power,
            rate / FFT_N as f32,
            SPEC_LO_HZ,
            SPEC_HI_HZ,
            SPEC_BANDS,
        );
        let (loudest, level) = db
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.partial_cmp(b.1).unwrap())
            .map(|(i, v)| (i, *v))
            .unwrap();
        let ratio = (SPEC_HI_HZ / SPEC_LO_HZ).ln();
        let f0 = SPEC_LO_HZ * (ratio * loudest as f32 / SPEC_BANDS as f32).exp();
        let f1 = SPEC_LO_HZ * (ratio * (loudest as f32 + 1.0) / SPEC_BANDS as f32).exp();
        assert!(
            f0 <= 1000.0 && 1000.0 < f1 * 1.05,
            "tone landed in {f0}..{f1} Hz"
        );
        // Hann scalloping is at most ~1.4 dB.
        assert!((level - -6.02).abs() < 1.6, "level {level} dBFS");
        // Far-away bands are far down (window sidelobes).
        assert!(db[0] < -80.0 && db[SPEC_BANDS - 1] < -80.0);
        // Low bands narrower than a bin still differ from each other (no duplicated bars).
        let mut low = power.clone();
        for (k, p) in low.iter_mut().enumerate() {
            *p = k as f32; // a ramp, so interpolation shows
        }
        let lowdb = band_levels_db(
            &low,
            rate / FFT_N as f32,
            SPEC_LO_HZ,
            SPEC_HI_HZ,
            SPEC_BANDS,
        );
        assert!(lowdb[0] < lowdb[3] && lowdb[3] < lowdb[6]);
    }

    #[test]
    fn streaming_resampler_keeps_length_across_chunks() {
        // 44.1k -> 48k in 1152-frame packets: the total must match the ratio (no per-packet
        // truncation drift) and the output must stay continuous across packet edges.
        let total_in = 1152 * 200;
        let src: Vec<f32> = (0..total_in).map(|i| (i as f32 * 0.01).sin()).collect();
        let mut rs = Resampler::new(1, 44_100, 48_000);
        let mut out = Vec::new();
        for chunk in src.chunks(1152) {
            out.extend(rs.process(chunk));
        }
        let expected = total_in as f64 * 48_000.0 / 44_100.0;
        assert!(
            (out.len() as f64 - expected).abs() < 3.0,
            "len={} expected={expected}",
            out.len()
        );
        let max_jump = out
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0f32, f32::max);
        assert!(max_jump < 0.02, "discontinuity {max_jump}");
    }

    #[test]
    fn resample_doubles_length_on_2x() {
        let d: Vec<f32> = (0..100).map(|i| i as f32).collect();
        let up = resample(&d, 1, 1000, 2000);
        assert!((up.len() as i32 - 200).abs() <= 2, "len={}", up.len());
        assert!(up[0].abs() < 1e-3);
    }

    #[test]
    fn biquad_0db_is_unity() {
        let bq = Biquad::peaking(1000.0, 1.0, 0.0, 48_000.0);
        let mut z = (0.0f32, 0.0f32);
        let mut y = 0.0;
        for _ in 0..2000 {
            y = bq.process(&mut z, 1.0);
        }
        assert!((y - 1.0).abs() < 1e-3, "y={y}");
    }

    #[test]
    fn biquad_boost_differs_from_flat() {
        let flat = Biquad::peaking(1000.0, 1.0, 0.0, 48_000.0);
        let boost = Biquad::peaking(1000.0, 1.0, 12.0, 48_000.0);
        assert!((boost.b0 - flat.b0).abs() > 1e-3);
    }

    #[test]
    fn eq_active_only_when_shaping() {
        let mut e = EqParams::default();
        assert!(!e.active(), "flat eq must bypass (bit-perfect)");
        e.gains[3] = 3.0;
        assert!(e.active());
        e.gains[3] = 0.0;
        e.preamp = -2.0;
        assert!(e.active());
        e.preamp = 0.0;
        e.enabled = false;
        e.gains[0] = 5.0;
        assert!(!e.active(), "disabled eq must bypass");
    }

    #[test]
    fn bitperfect_only_when_nothing_touches_samples() {
        assert!(is_bitperfect(false, 1.0, 1.0));
        assert!(!is_bitperfect(true, 1.0, 1.0));
        assert!(!is_bitperfect(false, 0.5, 1.0));
        assert!(!is_bitperfect(false, 1.0, 0.5));
        assert!(!is_bitperfect(false, 1.0, 1.9));
    }

    #[test]
    fn replaygain_off_is_unity() {
        assert_eq!(rg_db_to_linear(None), 1.0);
        assert_eq!(rg_db_to_linear(Some(0.0)), 1.0);
    }

    #[test]
    fn replaygain_db_to_linear_matches_formula() {
        assert!(
            (rg_db_to_linear(Some(-6.0206)) - 0.5).abs() < 1e-3,
            "−6 dB ≈ 0.5"
        );
        assert!(
            (rg_db_to_linear(Some(6.0206)) - 2.0).abs() < 1e-3,
            "+6 dB ≈ 2.0"
        );
    }

    #[test]
    fn segment_at_maps_position_to_track() {
        assert_eq!(segment_at(&[0], 0), 0);
        assert_eq!(segment_at(&[0], 999), 0);
        let starts = [0usize, 100, 250];
        assert_eq!(segment_at(&starts, 0), 0);
        assert_eq!(segment_at(&starts, 99), 0);
        assert_eq!(segment_at(&starts, 100), 1);
        assert_eq!(segment_at(&starts, 249), 1);
        assert_eq!(segment_at(&starts, 250), 2);
        assert_eq!(segment_at(&starts, 10_000), 2);
    }

    #[test]
    fn replaygain_clamps_extremes() {
        assert_eq!(rg_db_to_linear(Some(100.0)), 4.0);
        let low = rg_db_to_linear(Some(-300.0));
        assert!((0.0..=4.0).contains(&low) && low.is_finite());
    }

    #[test]
    fn httpsource_reads_then_eof() {
        let src_buf = Arc::new(Mutex::new(vec![1u8, 2, 3, 4]));
        let done = Arc::new(AtomicBool::new(true));
        let mut src = HttpSource {
            buf: src_buf,
            done,
            pos: 0,
            stall_count: 0,
        };
        let mut out = [0u8; 3];
        assert_eq!(src.read(&mut out).unwrap(), 3);
        assert_eq!(&out, &[1, 2, 3]);
        let mut out2 = [0u8; 8];
        assert_eq!(src.read(&mut out2).unwrap(), 1);
        assert_eq!(out2[0], 4);
        assert_eq!(src.read(&mut out2).unwrap(), 0);
    }

    #[test]
    fn httpsource_seek_clamps() {
        let src_buf = Arc::new(Mutex::new(vec![0u8; 10]));
        let done = Arc::new(AtomicBool::new(true));
        let mut src = HttpSource {
            buf: src_buf,
            done,
            pos: 0,
            stall_count: 0,
        };
        assert_eq!(src.seek(SeekFrom::Start(4)).unwrap(), 4);
        assert_eq!(src.seek(SeekFrom::End(0)).unwrap(), 10);
        assert_eq!(src.seek(SeekFrom::Start(999)).unwrap(), 10);
        assert_eq!(src.seek(SeekFrom::Current(-3)).unwrap(), 7);
    }

    // ── Lock-free DSP snapshot tests (free mode) ─────────────────────────────

    #[test]
    fn dsp_snapshot_default_is_bitperfect() {
        let snap = DspSnapshot::default();
        assert!(!snap.eq_active());
        assert!(is_bitperfect(snap.eq_active(), 1.0, 1.0));
    }

    #[test]
    fn dsp_snapshot_triple_buffer_roundtrip() {
        use triple_buffer::triple_buffer;

        let (mut input, mut output) = triple_buffer(&DspSnapshot::default());
        {
            let snap = output.read();
            assert!(!snap.eq_active());
            assert!(is_bitperfect(snap.eq_active(), 1.0, 1.0));
        }

        let mut gains = [0.0f32; 10];
        gains[3] = 6.0;
        let active_snap = DspSnapshot {
            mode: EqMode::Graphic,
            graphic: EqParams {
                enabled: true,
                gains,
                ..Default::default()
            },
            #[cfg(feature = "pro")]
            parametric: crate::pro::param_eq::ParamEqParams::default(),
            advanced: crate::peq::PeqParams::default(),
            soft_clip: true,
            fx: crate::fx::FxSettings::default(),
        };
        input.write(active_snap);

        {
            let snap = output.read();
            assert!(snap.eq_active());
            assert!(!is_bitperfect(snap.eq_active(), 1.0, 1.0));
        }

        input.write(DspSnapshot::default());
        {
            let snap = output.read();
            assert!(!snap.eq_active());
            assert!(is_bitperfect(snap.eq_active(), 1.0, 1.0));
        }
    }

    #[cfg(feature = "pro")]
    #[test]
    fn eq_curve_contract() {
        use crate::pro::param_eq::{ParamBand, ParamBandType};
        // Contract the frontend (`buildResponsePath`) relies on: a 201-point curve over
        // the log grid 20 Hz–20 kHz. If the point count or range drifts, the preview's
        // x-axis silently misaligns from the band markers.
        let flat = eq_curve(vec![], 3.0);
        assert_eq!(flat.len(), 201, "curve must be CURVE_POINTS + 1 points");
        assert!(
            flat.iter().all(|&db| (db - 3.0).abs() < 1e-3),
            "a flat config should equal the preamp at every point"
        );

        // A +6 dB peak at 1 kHz lifts the curve to ~+6 at its centre and ~0 at the edges.
        let band = ParamBand {
            filter_type: ParamBandType::Peaking,
            freq: 1000.0,
            gain_db: 6.0,
            q: 1.0,
            enabled: true,
        };
        let curve = eq_curve(vec![band], 0.0);
        let peak = curve.iter().copied().fold(f32::MIN, f32::max);
        assert!(
            (peak - 6.0).abs() < 0.5,
            "peak gain {peak:.2} dB should be ≈ +6"
        );
        assert!(
            curve[0].abs() < 0.5 && curve[200].abs() < 0.5,
            "curve edges should be ≈ 0 dB (got {} / {})",
            curve[0],
            curve[200]
        );
    }

    #[test]
    fn settings_chosen_before_any_session_are_kept() {
        let engine = Engine::default();
        engine.set_volume(0.5);
        engine.set_eq(true, 2.0, vec![1.0; 10]);
        let s = engine.settings.lock().unwrap();
        assert_eq!(s.vol_gain, 0.25);
        assert_eq!(s.eq.preamp, 2.0);
        assert_eq!(s.eq.gains, [1.0; 10]);
    }

    #[test]
    fn a_new_session_starts_with_the_settings_already_chosen() {
        let mut gains = [0.0f32; 10];
        gains[3] = 4.5;
        let settings = Settings {
            vol_gain: 0.25,
            eq: EqParams {
                gains,
                ..EqParams::default()
            },
            ..Settings::default()
        };
        let (shared, mut out) = new_shared(&settings, Arc::new(NoNext));
        assert_eq!(f32::from_bits(shared.vol.load(Ordering::SeqCst)), 0.25);
        assert_eq!(out.read().graphic.gains[3], 4.5);
    }

    /// A 44.1 kHz stereo session with the given segments, buffer length and playhead.
    fn session(starts: &[usize], metas: &[(&str, u32)], len: usize, pos: usize) -> Arc<Shared> {
        let (sh, _out) = new_shared(&Settings::default(), Arc::new(NoNext));
        sh.rate.store(44_100, Ordering::SeqCst);
        sh.channels.store(2, Ordering::SeqCst);
        *sh.seg_starts.lock().unwrap() = starts.to_vec();
        *sh.seg_meta.lock().unwrap() = metas
            .iter()
            .map(|(uid, bits)| SegMeta {
                uid: (*uid).to_string(),
                src_rate: 44_100,
                bits: *bits,
                codec: "flac".into(),
            })
            .collect();
        sh.samples.lock().unwrap().resize(len, 0.0);
        sh.total.store(len, Ordering::SeqCst);
        sh.pos.store(pos, Ordering::SeqCst);
        sh
    }

    #[test]
    fn eq_glide_reaches_its_target_and_fades_switched_off_bands_out() {
        use crate::peq::{PeqBand, PeqKind, PeqParams};
        let band = PeqBand {
            enabled: true,
            kind: PeqKind::Bell,
            freq: 100.0,
            gain: 6.0,
            q: 1.0,
            slope: 12,
        };
        let mut dsp = DspSnapshot {
            mode: EqMode::Advanced,
            advanced: PeqParams {
                enabled: true,
                preamp: -3.0,
                bands: vec![band],
            },
            ..DspSnapshot::default()
        };
        let mut g = EqGlide::default();
        // One 512-frame callback moves only part of the way: no step.
        g.step(&dsp, 512, 44_100.0);
        assert!(g.bands[0].gain > 0.0 && g.bands[0].gain < 6.0);
        for _ in 0..200 {
            g.step(&dsp, 512, 44_100.0);
        }
        assert_eq!(g.bands[0].gain, 6.0);
        assert_eq!(g.p_pre, -3.0);
        assert!(g.active(EqMode::Advanced));
        // Bypass: the band glides to 0 dB and only then stops.
        dsp.advanced.enabled = false;
        g.step(&dsp, 512, 44_100.0);
        assert!(g.bands[0].enabled && g.bands[0].gain > 0.0);
        for _ in 0..200 {
            g.step(&dsp, 512, 44_100.0);
        }
        assert!(!g.bands[0].enabled);
        assert!(
            !g.active(EqMode::Advanced),
            "fully bypassed again (bit-perfect)"
        );
    }

    #[test]
    fn slowed_reads_lower_the_pitch_by_the_speed() {
        // Read a 1 kHz sine at 0.8x with the callback's interpolation: 800 Hz comes out.
        let rate = 48_000.0f32;
        let src: Vec<f32> = (0..48_000)
            .map(|i| (i as f32 * 1_000.0 * std::f32::consts::TAU / rate).sin())
            .collect();
        let mut out = Vec::new();
        let mut fpos = 1.0f64;
        while (fpos as usize) + 3 < src.len() {
            let i = fpos as usize;
            let t = (fpos - fpos.floor()) as f32;
            out.push(hermite(src[i - 1], src[i], src[i + 1], src[i + 2], t));
            fpos += 0.8;
        }
        let crossings = out.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f32;
        let hz = crossings / (out.len() as f32 / rate);
        assert!((hz - 800.0).abs() < 2.0, "{hz} Hz");
        // A song read at 0.8x takes 1.25x as long.
        assert!((out.len() as f32 / src.len() as f32 - 1.25).abs() < 0.01);
        // Interpolation is exact on straight lines.
        assert!((hermite(0.0, 1.0, 2.0, 3.0, 0.25) - 1.25).abs() < 1e-6);
    }

    #[test]
    fn a_gapless_session_frees_played_tracks_and_keeps_the_current_one() {
        use crate::sample_store::CHUNK;
        // Three tracks of 4 chunks each; the playhead is inside the third.
        let t = CHUNK * 4;
        let sh = session(
            &[0, t, 2 * t],
            &[("a", 16), ("b", 16), ("c", 16)],
            3 * t,
            2 * t + 10,
        );
        assert_eq!(release_played(&sh), 8, "both finished tracks are freed");
        let store = sh.samples.lock().unwrap();
        assert_eq!(
            store.resident_chunks(),
            4,
            "only the playing track stays in memory"
        );
        assert_eq!(store.len(), 3 * t, "positions are unchanged");
        drop(store);
        // Seeking anywhere in the current track still reads real audio.
        assert_eq!(release_played(&sh), 0);
    }

    #[test]
    fn the_decoder_joins_another_item_only_from_the_last_decoded_one() {
        assert!(may_join(&[0], 10));
        assert!(!may_join(&[0, 100], 50));
        assert!(may_join(&[0, 100], 100));
    }

    #[test]
    fn a_cut_keeps_everything_up_to_the_end_of_the_playing_item() {
        assert_eq!(lookahead_cut(&[0, 100, 200], 150), Some((200, 2)));
        assert_eq!(lookahead_cut(&[0, 100, 200], 50), Some((100, 1)));
        assert_eq!(lookahead_cut(&[0, 100], 150), None);
    }

    #[test]
    fn status_reports_the_playing_item_not_the_last_decoded_one() {
        // Two seconds of a, two of b; the playhead is half a second into b.
        let sh = session(
            &[0, 176_400],
            &[("a", 16), ("b", 24)],
            352_800,
            176_400 + 44_100,
        );
        let st = status_of(&sh);
        assert_eq!((st.uid.as_str(), st.bits, st.seg), ("b", 24, 1));
        assert_eq!((st.pos_ms, st.dur_ms), (500, 2_000));
        // From inside a, a's facts, though b is already decoded.
        sh.pos.store(1_000, Ordering::SeqCst);
        let st = status_of(&sh);
        assert_eq!((st.uid.as_str(), st.bits), ("a", 16));
    }

    #[test]
    fn rearm_cuts_the_lookahead_and_reopens_the_question() {
        let sh = session(&[0, 100, 200], &[("a", 16), ("b", 16), ("c", 16)], 300, 150);
        assert_eq!(rearm(&sh), Rearmed::Lookahead);
        assert_eq!(sh.samples.lock().unwrap().len(), 200);
        assert_eq!(*sh.seg_starts.lock().unwrap(), vec![0, 100]);
        assert_eq!(sh.seg_meta.lock().unwrap().len(), 2);
        assert_eq!(sh.total.load(Ordering::SeqCst), 200);
    }

    #[test]
    fn rearm_reopens_an_answer_that_ended_the_session() {
        let sh = session(&[0], &[("a", 16)], 300, 250);
        sh.done.store(true, Ordering::SeqCst);
        sh.playing.store(false, Ordering::SeqCst);
        *sh.end.lock().unwrap() = EndReason::QueueEnd;
        assert_eq!(rearm(&sh), Rearmed::Answer);
        assert!(!sh.done.load(Ordering::SeqCst));
        assert!(sh.playing.load(Ordering::SeqCst));
        assert_eq!(*sh.end.lock().unwrap(), EndReason::None);
    }

    #[test]
    fn rearm_before_the_decoder_has_asked_changes_nothing() {
        let sh = session(&[0], &[("a", 16)], 300, 250);
        assert_eq!(rearm(&sh), Rearmed::Nothing);
        assert_eq!(sh.samples.lock().unwrap().len(), 300);
    }

    #[test]
    fn a_stopped_session_is_no_session_to_the_player() {
        let engine = Engine::default();
        let (sh, _out) = new_shared(&Settings::default(), Arc::new(NoNext));
        *engine.shared.0.lock().unwrap() = Some(sh);
        assert!(engine.session_view().exists);
        engine.stop();
        assert!(!engine.session_view().exists);
    }
}

