//! Real-time metering of what the output actually plays.
//!
//! The audio callback copies every sample it outputs — **after** EQ and ReplayGain,
//! **before** the volume slider — into a lock-free [`Tap`]. Everything visual reads from
//! that tap, so the analyzer and meters show what you hear (the EQ is visible), while the
//! monitoring volume never skews loudness or peak readings.
//!
//! [`Meters`] runs on the decode thread (never in the audio callback) and computes:
//!
//! * **Loudness per ITU-R BS.1770-4 / EBU R128:** K-weighting (the standard two-stage
//!   filter, recomputed for the actual sample rate), momentary (400 ms), short-term (3 s),
//!   gated integrated loudness (−70 LUFS absolute, −10 LU relative, 400 ms blocks with 75 %
//!   overlap) and loudness range (EBU Tech 3342: short-term values, −20 LU relative gate,
//!   10th–95th percentile).
//! * **True peak** with 4× oversampling (48-tap windowed-sinc interpolator, BS.1770 Annex 2
//!   style) and sample peak per channel.
//! * **Phase correlation** (−1…+1, ~300 ms integration) and goniometer points.
//! * **3-band waveform columns** (100/s): min/max of the mid signal plus RMS of low / mid /
//!   high bands split by Linkwitz-Riley 24 dB/oct crossovers at 250 Hz and 4 kHz.
//!
//! Integrated loudness, LRA and max true peak reset when the playing track changes.

use serde::Serialize;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};

// ── Lock-free output tap ────────────────────────────────────────────────────────────────

/// Ring length in samples (interleaved). ≈2.7 s of stereo at 48 kHz; the reader drains it
/// every ~33 ms, so even 192 kHz has ample headroom.
const TAP_LEN: usize = 1 << 18;

/// Single-writer (the audio callback), single-reader ring of output samples.
/// The writer only does relaxed atomic stores — no locks, no allocation.
pub(crate) struct Tap {
    buf: Box<[AtomicU32]>,
    /// Total samples ever written (monotonic).
    written: AtomicUsize,
}

impl Tap {
    pub(crate) fn new() -> Self {
        Self {
            buf: (0..TAP_LEN).map(|_| AtomicU32::new(0)).collect(),
            written: AtomicUsize::new(0),
        }
    }

    #[inline]
    pub(crate) fn written(&self) -> usize {
        self.written.load(Ordering::Acquire)
    }

    #[inline]
    pub(crate) fn put(&self, at: usize, v: f32) {
        self.buf[at & (TAP_LEN - 1)].store(v.to_bits(), Ordering::Relaxed);
    }

    #[inline]
    pub(crate) fn commit(&self, total: usize) {
        self.written.store(total, Ordering::Release);
    }

    /// Copy samples `[from, to)` (absolute indices). Clamps to what the ring still holds.
    pub(crate) fn read(&self, from: usize, to: usize, out: &mut Vec<f32>) {
        out.clear();
        let from = from.max(to.saturating_sub(TAP_LEN - 4096));
        out.extend(
            (from..to).map(|i| f32::from_bits(self.buf[i & (TAP_LEN - 1)].load(Ordering::Relaxed))),
        );
    }
}

// ── Filters (f64 for metering accuracy) ────────────────────────────────────────────────

#[derive(Clone, Copy, Default)]
struct Bq {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Bq {
    fn new(b: [f64; 3], a: [f64; 3]) -> Self {
        Self {
            b0: b[0] / a[0],
            b1: b[1] / a[0],
            b2: b[2] / a[0],
            a1: a[1] / a[0],
            a2: a[2] / a[0],
            ..Default::default()
        }
    }
    /// RBJ low-pass.
    fn lp(f: f64, q: f64, fs: f64) -> Self {
        let w = 2.0 * std::f64::consts::PI * f / fs;
        let (s, c) = w.sin_cos();
        let al = s / (2.0 * q);
        Self::new(
            [(1.0 - c) / 2.0, 1.0 - c, (1.0 - c) / 2.0],
            [1.0 + al, -2.0 * c, 1.0 - al],
        )
    }
    /// RBJ high-pass.
    fn hp(f: f64, q: f64, fs: f64) -> Self {
        let w = 2.0 * std::f64::consts::PI * f / fs;
        let (s, c) = w.sin_cos();
        let al = s / (2.0 * q);
        Self::new(
            [(1.0 + c) / 2.0, -(1.0 + c), (1.0 + c) / 2.0],
            [1.0 + al, -2.0 * c, 1.0 - al],
        )
    }
    #[inline]
    fn run(&mut self, x: f64) -> f64 {
        // Transposed direct form II.
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// BS.1770 K-weighting for sample rate `fs` (same derivation as libebur128).
fn k_weighting(fs: f64) -> (Bq, Bq) {
    use std::f64::consts::PI;
    // Stage 1: high-shelf "pre-filter".
    let f0 = 1681.974450955533;
    let g = 3.999843853973347;
    let q = 0.7071752369554196;
    let k = (PI * f0 / fs).tan();
    let vh = 10f64.powf(g / 20.0);
    let vb = vh.powf(0.4996667741545416);
    let a0 = 1.0 + k / q + k * k;
    let shelf = Bq::new(
        [
            (vh + vb * k / q + k * k) / a0,
            2.0 * (k * k - vh) / a0,
            (vh - vb * k / q + k * k) / a0,
        ],
        [1.0, 2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
    );
    // Stage 2: RLB high-pass.
    let f0 = 38.13547087602444;
    let q = 0.5003270373238773;
    let k = (PI * f0 / fs).tan();
    let d = 1.0 + k / q + k * k;
    let hp = Bq::new(
        [1.0, -2.0, 1.0],
        [1.0, 2.0 * (k * k - 1.0) / d, (1.0 - k / q + k * k) / d],
    );
    (shelf, hp)
}

/// Linkwitz-Riley 4th order = two cascaded Butterworth (Q = 1/√2) biquads.
#[derive(Clone, Copy)]
struct Lr4([Bq; 2]);
impl Lr4 {
    fn lp(f: f64, fs: f64) -> Self {
        Self([Bq::lp(f, std::f64::consts::FRAC_1_SQRT_2, fs); 2])
    }
    fn hp(f: f64, fs: f64) -> Self {
        Self([Bq::hp(f, std::f64::consts::FRAC_1_SQRT_2, fs); 2])
    }
    #[inline]
    fn run(&mut self, x: f64) -> f64 {
        let y = self.0[0].run(x);
        self.0[1].run(y)
    }
}

// ── True-peak interpolator ─────────────────────────────────────────────────────────────

const TP_OS: usize = 4;
const TP_TAPS: usize = 12; // per phase → 48-tap prototype

fn tp_coeffs() -> &'static [[f64; TP_TAPS]; TP_OS] {
    static C: std::sync::OnceLock<[[f64; TP_TAPS]; TP_OS]> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        let n = TP_OS * TP_TAPS;
        let mut c = [[0.0; TP_TAPS]; TP_OS];
        let centre = (n as f64 - 1.0) / 2.0;
        for i in 0..n {
            let t = (i as f64 - centre) / TP_OS as f64;
            let sinc = if t.abs() < 1e-12 {
                1.0
            } else {
                (std::f64::consts::PI * t).sin() / (std::f64::consts::PI * t)
            };
            // Blackman-Harris window keeps passband ripple well under 0.1 dB.
            let x = 2.0 * std::f64::consts::PI * i as f64 / (n as f64 - 1.0);
            let w =
                0.35875 - 0.48829 * x.cos() + 0.14128 * (2.0 * x).cos() - 0.01168 * (3.0 * x).cos();
            c[i % TP_OS][i / TP_OS] = sinc * w;
        }
        // Normalise each phase to unity DC gain.
        for ph in c.iter_mut() {
            let s: f64 = ph.iter().sum();
            for v in ph.iter_mut() {
                *v /= s;
            }
        }
        c
    })
}

// ── Output snapshot ────────────────────────────────────────────────────────────────────

/// One waveform column: `[min, max, low_rms, mid_rms, high_rms]` (linear).
pub const COLUMN_FIELDS: usize = 5;
/// Columns per second.
pub const COLUMNS_PER_SEC: f64 = 100.0;
const COLUMN_HISTORY: usize = 2048;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MeterFrame {
    /// Sequence number of the newest column (columns are numbered from 1).
    pub seq: u64,
    /// Columns newer than the requested `since`, flattened, oldest first.
    pub columns: Vec<f32>,
    /// LUFS; `None` until enough audio (or below the absolute gate).
    pub momentary: Option<f32>,
    pub short_term: Option<f32>,
    pub integrated: Option<f32>,
    /// LU.
    pub lra: Option<f32>,
    /// Max true peak per channel since the track started, dBTP.
    pub true_peak_max: Vec<f32>,
    /// Sample peak per channel over the last analysis interval, dBFS.
    pub peak: Vec<f32>,
    /// Phase correlation, −1…+1 (`None` for silence or mono).
    pub correlation: Option<f32>,
    /// Recent L/R pairs for the goniometer, flattened `[l0, r0, l1, r1, …]`.
    pub scope: Vec<f32>,
    /// The same recent frames split into bands (LR4 at 250 Hz / 4 kHz), flattened
    /// `[low_l, low_r, mid_l, mid_r, high_l, high_r, …]` — for the band-coloured stereometer.
    pub scope_bands: Vec<f32>,
    pub rate: u32,
    pub channels: u32,
}

/// Published state shared with the command thread.
#[derive(Default)]
pub(crate) struct Published {
    pub frame: MeterFrame,
    pub columns: VecDeque<[f32; COLUMN_FIELDS]>,
}

impl Published {
    pub(crate) fn frame_since(&self, since: u64) -> MeterFrame {
        let mut f = self.frame.clone();
        f.columns.clear();
        let newest = f.seq;
        let have = self.columns.len() as u64;
        let first = newest.saturating_sub(have) + 1; // seq of columns[0]
        let start = since.max(first.saturating_sub(1)) + 1;
        if newest >= start {
            let skip = (start - first) as usize;
            for c in self.columns.iter().skip(skip) {
                f.columns.extend_from_slice(c);
            }
        }
        f
    }
}

// ── The meter state machine (decode thread) ────────────────────────────────────────────

fn lufs(ms: f64) -> f64 {
    -0.691 + 10.0 * ms.max(1e-20).log10()
}

pub(crate) struct Meters {
    /// Which gapless segment (track) the playhead was in; a change resets track stats.
    pub(crate) segment: usize,
    rate: u32,
    ch: usize,
    read_at: usize,
    // loudness
    kw: Vec<(Bq, Bq)>,
    step_len: usize,
    step_fill: usize,
    step_acc: f64,
    steps: VecDeque<f64>, // last 30 step energies
    blocks: Vec<f64>,     // 400 ms gating blocks (energy), track-long
    shorts: Vec<f64>,     // short-term energies, track-long (for LRA)
    lra: Option<f64>,
    lra_dirty: usize,
    // peaks
    tp_hist: Vec<[f64; TP_TAPS]>,
    tp_max: Vec<f64>,
    // correlation
    corr: (f64, f64, f64),
    corr_a: f64,
    // waveform columns
    xo: (Lr4, Lr4, Lr4, Lr4), // low LP, mid HP, mid LP, high HP
    /// Per-channel (L, R) crossovers for the band-split scope.
    xo_lr: [(Lr4, Lr4, Lr4, Lr4); 2],
    /// Ring of the newest band-split frames (6 floats each).
    scope_ring: VecDeque<[f32; 6]>,
    col_len: f64,
    col_pos: f64,
    col: [f64; 5],
    col_n: usize,
    seq: u64,
    scratch: Vec<f32>,
}

const LOW_XO: f64 = 250.0;
/// Band-split scope history (frames).
const SCOPE_FRAMES: usize = 1024;
const HIGH_XO: f64 = 4000.0;

impl Meters {
    pub(crate) fn new(rate: u32, ch: usize, read_at: usize) -> Self {
        let fs = rate.max(1) as f64;
        let ch = ch.max(1);
        Self {
            segment: 0,
            rate,
            ch,
            read_at,
            kw: (0..ch).map(|_| k_weighting(fs)).collect(),
            step_len: (fs * 0.1).round() as usize,
            step_fill: 0,
            step_acc: 0.0,
            steps: VecDeque::with_capacity(31),
            blocks: Vec::new(),
            shorts: Vec::new(),
            lra: None,
            lra_dirty: 0,
            tp_hist: vec![[0.0; TP_TAPS]; ch],
            tp_max: vec![0.0; ch],
            corr: (0.0, 0.0, 0.0),
            corr_a: (-1.0 / (0.3 * fs)).exp(),
            xo: (
                Lr4::lp(LOW_XO, fs),
                Lr4::hp(LOW_XO, fs),
                Lr4::lp(HIGH_XO, fs),
                Lr4::hp(HIGH_XO, fs),
            ),
            xo_lr: [(
                Lr4::lp(LOW_XO, fs),
                Lr4::hp(LOW_XO, fs),
                Lr4::lp(HIGH_XO, fs),
                Lr4::hp(HIGH_XO, fs),
            ); 2],
            scope_ring: VecDeque::with_capacity(SCOPE_FRAMES + 1),
            col_len: fs / COLUMNS_PER_SEC,
            col_pos: 0.0,
            col: [f64::MAX, f64::MIN, 0.0, 0.0, 0.0],
            col_n: 0,
            seq: 0,
            scratch: Vec::new(),
        }
    }

    /// Integrated loudness / LRA / max true peak start over (a new track).
    pub(crate) fn reset_track(&mut self) {
        self.blocks.clear();
        self.shorts.clear();
        self.lra = None;
        self.tp_max.iter_mut().for_each(|m| *m = 0.0);
    }

    /// Consume everything the output played since the last call and publish a frame.
    /// `detail`: also compute the waveform columns and band-split scope (only needed while
    /// a meter view is visible).
    pub(crate) fn update(&mut self, tap: &Tap, out: &mut Published, detail: bool) {
        let ch = self.ch;
        let to = tap.written();
        let to = to - to % ch;
        if to <= self.read_at {
            return;
        }
        let mut buf = std::mem::take(&mut self.scratch);
        tap.read(self.read_at, to, &mut buf);
        // A lapped reader resumes on a frame boundary.
        let usable = buf.len() - buf.len() % ch;
        self.read_at = to;

        let mut peak = vec![0f64; ch];
        let coeffs = tp_coeffs();
        let a = self.corr_a;
        for frame in buf[..usable].chunks_exact(ch) {
            let mut e = 0.0;
            for (c, &s) in frame.iter().enumerate() {
                let x = s as f64;
                // K-weighted energy (channel weight 1.0 for L/R/C; surround weights are
                // not applied — EKO plays stereo).
                let (sh, hp) = &mut self.kw[c];
                let k = hp.run(sh.run(x));
                e += k * k;
                // Sample + true peak.
                peak[c] = peak[c].max(x.abs());
                let h = &mut self.tp_hist[c];
                h.copy_within(0..TP_TAPS - 1, 1);
                h[0] = x;
                let mut m = x.abs();
                for ph in coeffs.iter() {
                    let y: f64 = ph.iter().zip(h.iter()).map(|(c, v)| c * v).sum();
                    m = m.max(y.abs());
                }
                if m > self.tp_max[c] {
                    self.tp_max[c] = m;
                }
            }
            self.step_acc += e;
            self.step_fill += 1;
            if self.step_fill >= self.step_len {
                self.close_step();
            }

            let l = frame[0] as f64;
            let r = if ch > 1 { frame[1] as f64 } else { l };
            self.corr.0 = self.corr.0 * a + l * r;
            self.corr.1 = self.corr.1 * a + l * l;
            self.corr.2 = self.corr.2 * a + r * r;

            if !detail {
                continue;
            }
            let mut bands = [0f32; 6];
            for (c, x) in [l, r].into_iter().enumerate() {
                let xo = &mut self.xo_lr[c];
                bands[c] = xo.0.run(x) as f32;
                bands[2 + c] = xo.2.run(xo.1.run(x)) as f32;
                bands[4 + c] = xo.3.run(x) as f32;
            }
            if self.scope_ring.len() >= SCOPE_FRAMES {
                self.scope_ring.pop_front();
            }
            self.scope_ring.push_back(bands);

            let mid = 0.5 * (l + r);
            let lo = self.xo.0.run(mid);
            let md = self.xo.2.run(self.xo.1.run(mid));
            let hi = self.xo.3.run(mid);
            self.col[0] = self.col[0].min(mid);
            self.col[1] = self.col[1].max(mid);
            self.col[2] += lo * lo;
            self.col[3] += md * md;
            self.col[4] += hi * hi;
            self.col_n += 1;
            self.col_pos += 1.0;
            if self.col_pos >= self.col_len {
                self.col_pos -= self.col_len;
                let n = self.col_n.max(1) as f64;
                let c = [
                    self.col[0] as f32,
                    self.col[1] as f32,
                    (self.col[2] / n).sqrt() as f32,
                    (self.col[3] / n).sqrt() as f32,
                    (self.col[4] / n).sqrt() as f32,
                ];
                if out.columns.len() >= COLUMN_HISTORY {
                    out.columns.pop_front();
                }
                out.columns.push_back(c);
                self.seq += 1;
                self.col = [f64::MAX, f64::MIN, 0.0, 0.0, 0.0];
                self.col_n = 0;
            }
        }

        // LRA is a sort over the track's short-term values: once a second is plenty.
        self.lra_dirty += 1;
        if self.lra_dirty >= 30 {
            self.lra_dirty = 0;
            self.lra = loudness_range(&self.shorts);
        }

        let db = |v: f64| (20.0 * v.max(1e-10).log10()) as f32;
        let f = &mut out.frame;
        f.seq = self.seq;
        f.rate = self.rate;
        f.channels = ch as u32;
        f.momentary = self.window(4);
        f.short_term = self.window(30);
        f.integrated = integrated(&self.blocks).map(|v| v as f32);
        f.lra = self.lra.map(|v| v as f32);
        f.true_peak_max = self.tp_max.iter().map(|&v| db(v)).collect();
        f.peak = peak.iter().map(|&v| db(v)).collect();
        let (lr, ll, rr) = self.corr;
        f.correlation = (ch > 1 && ll > 1e-9 && rr > 1e-9).then(|| (lr / (ll * rr).sqrt()) as f32);
        // Goniometer: up to the last 512 frames.
        f.scope.clear();
        let frames = usable / ch;
        let take = frames.min(512);
        for fr in buf[(frames - take) * ch..usable].chunks_exact(ch) {
            f.scope.push(fr[0]);
            f.scope.push(if ch > 1 { fr[1] } else { fr[0] });
        }
        f.scope_bands.clear();
        // Thin to at most 512 points per band for the wire.
        let stride = (self.scope_ring.len() / 512).max(1);
        for b in self.scope_ring.iter().step_by(stride) {
            f.scope_bands.extend_from_slice(b);
        }
        self.scratch = buf;
    }

    fn close_step(&mut self) {
        let ms = self.step_acc / self.step_fill.max(1) as f64;
        self.step_acc = 0.0;
        self.step_fill = 0;
        if self.steps.len() == 30 {
            self.steps.pop_front();
        }
        self.steps.push_back(ms);
        if self.steps.len() >= 4 {
            let m: f64 = self.steps.iter().rev().take(4).sum::<f64>() / 4.0;
            if self.blocks.len() < 36_000 {
                self.blocks.push(m);
            }
        }
        if self.steps.len() == 30 {
            let s: f64 = self.steps.iter().sum::<f64>() / 30.0;
            if self.shorts.len() < 36_000 {
                self.shorts.push(s);
            }
        }
    }

    fn window(&self, n: usize) -> Option<f32> {
        (self.steps.len() >= n)
            .then(|| lufs(self.steps.iter().rev().take(n).sum::<f64>() / n as f64) as f32)
    }
}

/// Gated integrated loudness (BS.1770-4) from 400 ms block energies.
fn integrated(blocks: &[f64]) -> Option<f64> {
    let abs: Vec<f64> = blocks
        .iter()
        .copied()
        .filter(|&e| lufs(e) > -70.0)
        .collect();
    if abs.is_empty() {
        return None;
    }
    let rel = lufs(abs.iter().sum::<f64>() / abs.len() as f64) - 10.0;
    let gated: Vec<f64> = abs.into_iter().filter(|&e| lufs(e) > rel).collect();
    (!gated.is_empty()).then(|| lufs(gated.iter().sum::<f64>() / gated.len() as f64))
}

/// Loudness range (EBU Tech 3342) from short-term energies.
fn loudness_range(shorts: &[f64]) -> Option<f64> {
    let abs: Vec<f64> = shorts
        .iter()
        .copied()
        .filter(|&e| lufs(e) > -70.0)
        .collect();
    if abs.len() < 2 {
        return None;
    }
    let rel = lufs(abs.iter().sum::<f64>() / abs.len() as f64) - 20.0;
    let mut l: Vec<f64> = abs.into_iter().map(lufs).filter(|&v| v > rel).collect();
    if l.len() < 2 {
        return None;
    }
    l.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let pct = |p: f64| l[((l.len() - 1) as f64 * p).round() as usize];
    Some(pct(0.95) - pct(0.10))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(signal: impl Fn(usize) -> (f32, f32), secs: f64, fs: u32) -> MeterFrame {
        let tap = Tap::new();
        let mut m = Meters::new(fs, 2, 0);
        let mut out = Published::default();
        let total = (secs * fs as f64) as usize;
        let chunk = fs as usize / 30;
        let mut i = 0;
        while i < total {
            let n = chunk.min(total - i);
            let base = tap.written();
            for k in 0..n {
                let (l, r) = signal(i + k);
                tap.put(base + 2 * k, l);
                tap.put(base + 2 * k + 1, r);
            }
            tap.commit(base + 2 * n);
            m.update(&tap, &mut out, true);
            i += n;
        }
        out.frame_since(0)
    }

    #[test]
    fn a_minus_23_dbfs_1k_sine_in_both_channels_reads_minus_23_lufs() {
        // EBU Tech 3341: a stereo 1 kHz sine at -23 dBFS reads -23.0 LUFS (±0.1).
        let fs = 48_000;
        let a = 10f32.powf(-23.0 / 20.0);
        let s = |i: usize| {
            let v = a * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / fs as f32).sin();
            (v, v)
        };
        let f = run(s, 6.0, fs);
        for (name, v) in [("M", f.momentary), ("S", f.short_term), ("I", f.integrated)] {
            let v = v.unwrap();
            assert!((v - -23.0).abs() < 0.1, "{name} = {v}");
        }
        assert!(f.lra.unwrap_or(0.0) < 0.5);
        assert!((f.correlation.unwrap() - 1.0).abs() < 1e-3);
        // Sample/true peak of the sine ≈ -23 dB.
        assert!(
            (f.true_peak_max[0] - -23.0).abs() < 0.2,
            "{:?}",
            f.true_peak_max
        );
    }

    #[test]
    fn the_same_at_44_1_khz() {
        let fs = 44_100;
        let a = 10f32.powf(-23.0 / 20.0);
        let s = |i: usize| {
            let v = a * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / fs as f32).sin();
            (v, v)
        };
        let f = run(s, 4.0, fs);
        assert!(
            (f.integrated.unwrap() - -23.0).abs() < 0.1,
            "{:?}",
            f.integrated
        );
    }

    #[test]
    fn true_peak_catches_inter_sample_overs() {
        // fs/4 sine phased 45° so every sample sits at 0.707 of the real peak (1.0):
        // sample peak reads -3 dB, true peak must read ~0 dBTP.
        let fs = 48_000;
        let s = |i: usize| {
            let v = (std::f32::consts::FRAC_PI_2 * i as f32 + std::f32::consts::FRAC_PI_4).sin();
            (v, v)
        };
        let f = run(s, 1.0, fs);
        assert!(f.peak[0] < -2.5, "sample peak {:?}", f.peak);
        assert!(f.true_peak_max[0] > -0.3, "true peak {:?}", f.true_peak_max);
    }

    #[test]
    fn out_of_phase_reads_minus_one_and_bands_split_by_frequency() {
        let fs = 48_000;
        let s = |i: usize| {
            let v = 0.5 * (2.0 * std::f32::consts::PI * 100.0 * i as f32 / fs as f32).sin();
            (v, -v)
        };
        let f = run(s, 1.0, fs);
        assert!((f.correlation.unwrap() + 1.0).abs() < 1e-3);

        // A 100 Hz tone in phase lands in the LOW band; a 10 kHz tone in the HIGH band.
        for (hz, band) in [(100.0f32, 2usize), (1000.0, 3), (10_000.0, 4)] {
            let s = move |i: usize| {
                let v = 0.5 * (2.0 * std::f32::consts::PI * hz * i as f32 / fs as f32).sin();
                (v, v)
            };
            let f = run(s, 1.0, fs);
            let n = f.columns.len() / COLUMN_FIELDS;
            let last = &f.columns[(n - 1) * COLUMN_FIELDS..n * COLUMN_FIELDS];
            let loudest = (2..5)
                .max_by(|&a, &b| last[a].partial_cmp(&last[b]).unwrap())
                .unwrap();
            assert_eq!(loudest, band, "{hz} Hz → {last:?}");
            // ≈100 columns per second.
            assert!((95..=101).contains(&n), "{n} columns");
        }
    }

    #[test]
    fn frames_since_returns_only_new_columns() {
        let mut p = Published::default();
        for i in 0..10 {
            p.columns.push_back([i as f32; COLUMN_FIELDS]);
        }
        p.frame.seq = 10;
        assert_eq!(p.frame_since(7).columns.len(), 3 * COLUMN_FIELDS);
        assert_eq!(p.frame_since(10).columns.len(), 0);
        assert_eq!(p.frame_since(0).columns.len(), 10 * COLUMN_FIELDS);
        assert_eq!(p.frame_since(7).columns[0], 7.0);
    }
}

// ── Offline loudness (for normalization) ───────────────────────────────────────────────

/// Integrated loudness and true peak of a whole file, measured the same way as the live
/// meter (BS.1770-4 gating, 4× oversampled true peak).
#[derive(Debug, Clone, Copy, Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Loudness {
    /// Integrated loudness, LUFS. `None` for silence.
    pub lufs: Option<f64>,
    /// Max true peak across channels, dBTP.
    pub true_peak_db: f64,
}

/// Streaming integrated-loudness analyser: push interleaved samples, then `finish`.
pub struct OfflineLoudness {
    ch: usize,
    kw: Vec<(Bq, Bq)>,
    step_len: usize,
    step_fill: usize,
    step_acc: f64,
    steps: VecDeque<f64>,
    blocks: Vec<f64>,
    tp_hist: Vec<[f64; TP_TAPS]>,
    tp_max: f64,
}

impl OfflineLoudness {
    pub fn new(rate: u32, channels: usize) -> Self {
        let fs = rate.max(1) as f64;
        let ch = channels.max(1);
        Self {
            ch,
            kw: (0..ch).map(|_| k_weighting(fs)).collect(),
            step_len: (fs * 0.1).round() as usize,
            step_fill: 0,
            step_acc: 0.0,
            steps: VecDeque::with_capacity(5),
            blocks: Vec::new(),
            tp_hist: vec![[0.0; TP_TAPS]; ch],
            tp_max: 0.0,
        }
    }

    pub fn push(&mut self, interleaved: &[f32]) {
        let coeffs = tp_coeffs();
        for frame in interleaved.chunks_exact(self.ch) {
            let mut e = 0.0;
            for (c, &s) in frame.iter().enumerate() {
                let x = s as f64;
                let (sh, hp) = &mut self.kw[c];
                let k = hp.run(sh.run(x));
                e += k * k;
                let h = &mut self.tp_hist[c];
                h.copy_within(0..TP_TAPS - 1, 1);
                h[0] = x;
                let mut m = x.abs();
                for ph in coeffs.iter() {
                    let y: f64 = ph.iter().zip(h.iter()).map(|(c, v)| c * v).sum();
                    m = m.max(y.abs());
                }
                if m > self.tp_max {
                    self.tp_max = m;
                }
            }
            self.step_acc += e;
            self.step_fill += 1;
            if self.step_fill >= self.step_len {
                let ms = self.step_acc / self.step_fill as f64;
                self.step_acc = 0.0;
                self.step_fill = 0;
                if self.steps.len() == 4 {
                    self.steps.pop_front();
                }
                self.steps.push_back(ms);
                if self.steps.len() == 4 {
                    self.blocks.push(self.steps.iter().sum::<f64>() / 4.0);
                }
            }
        }
    }

    pub fn finish(self) -> Loudness {
        Loudness {
            lufs: integrated(&self.blocks),
            true_peak_db: 20.0 * self.tp_max.max(1e-10).log10(),
        }
    }
}

#[cfg(test)]
mod offline_tests {
    use super::*;

    #[test]
    fn offline_loudness_matches_the_ebu_reference_tone() {
        let fs = 48_000u32;
        let a = 10f32.powf(-23.0 / 20.0);
        let mut o = OfflineLoudness::new(fs, 2);
        let mut buf = Vec::new();
        for i in 0..fs as usize * 5 {
            let v = a * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / fs as f32).sin();
            buf.push(v);
            buf.push(v);
        }
        o.push(&buf);
        let l = o.finish();
        assert!((l.lufs.unwrap() - -23.0).abs() < 0.1, "{l:?}");
        assert!((l.true_peak_db - -23.0).abs() < 0.2, "{l:?}");
    }
}
