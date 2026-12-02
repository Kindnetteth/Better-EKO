//! The chain's simpler effects. Each is allocation-free after `new` and glides its controls.

use super::{
    db, flush, CompressorFx, DelayFx, FilterFx, SaturationFx, Smooth, WidthFx, MAX_CH, TAU_PARAM,
};
use crate::biquad::Biquad;

/// Recompute filter coefficients every this many samples (from the gliding controls).
const COEF_EVERY: u32 = 32;

#[inline]
fn one_pole(fc: f32, rate: f32) -> f32 {
    1.0 - (-2.0 * std::f32::consts::PI * fc.min(rate * 0.49) / rate).exp()
}

// ── Filter ──────────────────────────────────────────────────────────────────────────

pub struct Filter {
    rate: f32,
    low: Smooth,
    high: Smooth,
    q: Smooth,
    hp: Biquad,
    lp: Biquad,
    zh: [(f32, f32); MAX_CH],
    zl: [(f32, f32); MAX_CH],
    n: u32,
}

impl Filter {
    pub fn new(rate: f32) -> Self {
        Self {
            rate,
            // Log-frequency (see `process`).
            low: Smooth::new(20f32.ln(), TAU_PARAM, rate),
            high: Smooth::new((20_000f32).min(rate * 0.45).ln(), TAU_PARAM, rate),
            q: Smooth::new(0.707, TAU_PARAM, rate),
            hp: Biquad::high_pass(20.0, 0.707, rate),
            lp: Biquad::low_pass(rate * 0.45, 0.707, rate),
            zh: [(0.0, 0.0); MAX_CH],
            zl: [(0.0, 0.0); MAX_CH],
            n: 0,
        }
    }
    pub fn reset(&mut self) {
        self.zh = [(0.0, 0.0); MAX_CH];
        self.zl = [(0.0, 0.0); MAX_CH];
    }
    #[inline]
    pub fn process(&mut self, f: &mut [f32], s: &FilterFx) {
        // Glide in log-frequency so sweeps sound even.
        self.low.set(s.low_cut.max(20.0).ln());
        self.high.set(s.high_cut.min(self.rate * 0.45).ln());
        self.q.set(s.resonance);
        let (l, h, q) = (self.low.tick(), self.high.tick(), self.q.tick());
        if self.n == 0 {
            self.hp = Biquad::high_pass(l.exp(), q, self.rate);
            self.lp = Biquad::low_pass(h.exp(), q, self.rate);
        }
        self.n = (self.n + 1) % COEF_EVERY;
        for (c, x) in f.iter_mut().enumerate() {
            let y = self.hp.process(&mut self.zh[c], *x);
            *x = self.lp.process(&mut self.zl[c], y);
        }
    }
}

// ── Compressor ──────────────────────────────────────────────────────────────────────

pub struct Compressor {
    rate: f32,
    env_db: f32,
    makeup: Smooth,
}

impl Compressor {
    pub fn new(rate: f32) -> Self {
        Self {
            rate,
            env_db: -120.0,
            makeup: Smooth::new(0.0, TAU_PARAM, rate),
        }
    }
    pub fn reset(&mut self) {
        self.env_db = -120.0;
    }
    #[inline]
    pub fn process(&mut self, f: &mut [f32], s: &CompressorFx) {
        let peak = f.iter().fold(0.0f32, |m, x| m.max(x.abs()));
        let lvl = 20.0 * peak.max(1e-6).log10();
        let ms = if lvl > self.env_db {
            s.attack_ms
        } else {
            s.release_ms
        };
        let a = 1.0 - (-1000.0 / (ms * self.rate)).exp();
        self.env_db += (lvl - self.env_db) * a;
        // Threshold relative to the level-matched reference (peaks around −6 dBFS).
        let thr = -8.0 - 20.0 * s.amount;
        let slope = 1.0 - 1.0 / s.ratio;
        let knee = 6.0;
        let over = self.env_db - thr;
        let gr = if over <= -knee / 2.0 {
            0.0
        } else if over >= knee / 2.0 {
            over * slope
        } else {
            slope * (over + knee / 2.0).powi(2) / (2.0 * knee)
        };
        // Automatic make-up: give back about half of what a typical passage loses. The
        // envelope is already smooth (attack / release); the make-up glides with edits.
        self.makeup.set((-thr - 6.0).max(0.0) * slope * 0.5);
        let g = db(self.makeup.tick() - gr);
        for x in f.iter_mut() {
            *x *= g;
        }
    }
}

// ── Saturation ──────────────────────────────────────────────────────────────────────

pub struct Saturation {
    rate: f32,
    drive: Smooth,
    tone: Smooth,
    mix: Smooth,
    lp: [f32; MAX_CH],
}

impl Saturation {
    pub fn new(rate: f32) -> Self {
        Self {
            rate,
            drive: Smooth::new(1.0, TAU_PARAM, rate),
            tone: Smooth::new(0.0, TAU_PARAM, rate),
            mix: Smooth::new(1.0, TAU_PARAM, rate),
            lp: [0.0; MAX_CH],
        }
    }
    #[inline]
    pub fn process(&mut self, f: &mut [f32], s: &SaturationFx) {
        self.drive.set(db(s.drive));
        self.tone.set(s.tone);
        self.mix.set(s.mix);
        let (g, t, m) = (self.drive.tick(), self.tone.tick(), self.mix.tick());
        let a = one_pole(20_000.0 * (0.15f32).powf(t), self.rate);
        for (c, x) in f.iter_mut().enumerate() {
            // tanh curve, unity at low level: quiet parts stay put, peaks round off.
            let wet = (g * *x).tanh() / g;
            self.lp[c] = flush(self.lp[c] + (wet - self.lp[c]) * a);
            *x += (self.lp[c] - *x) * m;
        }
    }
}

// ── Stereo width ────────────────────────────────────────────────────────────────────

pub struct Width {
    w: Smooth,
    lp: f32,
    a: f32,
}

impl Width {
    pub fn new(rate: f32) -> Self {
        Self {
            w: Smooth::new(1.0, TAU_PARAM, rate),
            lp: 0.0,
            a: one_pole(150.0, rate),
        }
    }
    #[inline]
    pub fn process(&mut self, f: &mut [f32], s: &WidthFx) {
        self.w.set(s.width);
        let w = self.w.tick();
        if f.len() < 2 {
            return;
        }
        let m = 0.5 * (f[0] + f[1]);
        let side = 0.5 * (f[0] - f[1]);
        // Bass stays centred: only the side above ~150 Hz is widened.
        self.lp = flush(self.lp + (side - self.lp) * self.a);
        let s2 = self.lp * w.min(1.0) + (side - self.lp) * w;
        f[0] = m + s2;
        f[1] = m - s2;
    }
}

// ── Delay ───────────────────────────────────────────────────────────────────────────

pub struct Delay {
    rate: f32,
    buf: [Vec<f32>; 2],
    w: usize,
    time: Smooth,
    fb: Smooth,
    mix: Smooth,
    tone: [f32; 2],
    a: Smooth,
    dirty: bool,
}

impl Delay {
    pub fn new(rate: f32) -> Self {
        let n = (rate * 1.05) as usize + 4;
        Self {
            rate,
            buf: [vec![0.0; n], vec![0.0; n]],
            w: 0,
            time: Smooth::new(320.0, 0.15, rate),
            fb: Smooth::new(0.35, TAU_PARAM, rate),
            mix: Smooth::new(0.25, TAU_PARAM, rate),
            tone: [0.0; 2],
            a: Smooth::new(1.0, TAU_PARAM, rate),
            dirty: false,
        }
    }
    pub fn reset(&mut self) {
        if self.dirty {
            self.buf[0].fill(0.0);
            self.buf[1].fill(0.0);
            self.tone = [0.0; 2];
            self.dirty = false;
        }
    }
    /// Faded out: clear once so a later fade-in starts clean.
    pub fn idle(&mut self) {
        self.reset();
    }
    #[inline]
    pub fn process(&mut self, f: &mut [f32], s: &DelayFx) {
        self.dirty = true;
        self.time.set(s.time_ms);
        self.fb.set(s.feedback);
        self.mix.set(s.mix);
        self.a
            .set(one_pole(18_000.0 * (0.12f32).powf(s.tone), self.rate));
        let (t, fb, mix, a) = (
            self.time.tick(),
            self.fb.tick(),
            self.mix.tick(),
            self.a.tick(),
        );
        let n = self.buf[0].len();
        let d = (t * 0.001 * self.rate).clamp(1.0, (n - 2) as f32);
        let rp = self.w as f32 + n as f32 - d;
        let i0 = rp.floor() as usize;
        let fr = rp - rp.floor();
        let chans = f.len().min(2);
        for c in 0..chans {
            let b = &self.buf[c];
            let y = b[i0 % n] + (b[(i0 + 1) % n] - b[i0 % n]) * fr;
            self.tone[c] = flush(self.tone[c] + (y - self.tone[c]) * a);
            let x = f[c];
            self.buf[c][self.w] = flush(x + self.tone[c] * fb);
            f[c] = x + self.tone[c] * mix;
        }
        if f.len() == 1 {
            self.buf[1][self.w] = 0.0;
        }
        self.w = (self.w + 1) % n;
    }
}

// ── Keep loudness ───────────────────────────────────────────────────────────────────

/// K-weighting (BS.1770 pre-filter + RLB high-pass), per channel.
struct KWeight {
    shelf: Biquad,
    hp: Biquad,
    z: [[(f32, f32); 2]; MAX_CH],
}

impl KWeight {
    fn new(rate: f32) -> Self {
        Self {
            shelf: Biquad::high_shelf(1_681.97, 0.7072, 3.9998, rate),
            hp: Biquad::high_pass(38.135, 0.5003, rate),
            z: [[(0.0, 0.0); 2]; MAX_CH],
        }
    }
    #[inline]
    fn power(&mut self, f: &[f32]) -> f32 {
        let mut p = 0.0;
        for (c, &x) in f.iter().enumerate() {
            let y = self.shelf.process(&mut self.z[c][0], x);
            let y = self.hp.process(&mut self.z[c][1], y);
            p += y * y;
        }
        p
    }
}

/// Compares the chain's input and output loudness (K-weighted, ~1.5 s) and slowly corrects
/// the difference (−9 dB to +3 dB: it never pushes a boosted sound hard into the limiter;
/// holds still through silence).
pub struct KeepLoudness {
    kin: KWeight,
    kout: KWeight,
    pin: f32,
    pout: f32,
    a: f32,
    gain: Smooth,
}

impl KeepLoudness {
    pub fn new(rate: f32) -> Self {
        Self {
            kin: KWeight::new(rate),
            kout: KWeight::new(rate),
            pin: 0.0,
            pout: 0.0,
            a: 1.0 - (-1.0 / (1.5 * rate)).exp(),
            gain: Smooth::new(1.0, 0.5, rate),
        }
    }
    #[inline]
    pub fn measure_in(&mut self, f: &[f32]) {
        let p = self.kin.power(f);
        self.pin = flush(self.pin + (p - self.pin) * self.a);
    }
    /// Measures `f` (the chain's output before the trim) and returns the correction.
    #[inline]
    pub fn process(&mut self, f: &[f32], on: bool) -> f32 {
        let p = self.kout.power(f);
        self.pout = flush(self.pout + (p - self.pout) * self.a);
        if !on {
            self.gain.set(1.0);
        } else if self.pin > 1e-7 && self.pout > 1e-9 {
            self.gain
                .set((self.pin / self.pout).sqrt().clamp(0.355, 1.41));
        }
        self.gain.tick()
    }
}

// ── Limiter ─────────────────────────────────────────────────────────────────────────

/// Peak limiter at −1 dBFS: instant attack (no look-ahead, so no added delay), smooth
/// ~60 ms release.
pub struct Limiter {
    g: f32,
    rel: f32,
}

const CEILING: f32 = 0.891; // −1 dBFS

impl Limiter {
    pub fn new(rate: f32) -> Self {
        Self {
            g: 1.0,
            rel: 1.0 - (-1.0 / (0.06 * rate)).exp(),
        }
    }
    #[inline]
    pub fn process(&mut self, f: &mut [f32]) {
        let peak = f.iter().fold(0.0f32, |m, x| m.max(x.abs()));
        let want = if peak > CEILING { CEILING / peak } else { 1.0 };
        self.g = if want < self.g {
            want
        } else {
            self.g + (want - self.g) * self.rel
        };
        if self.g < 1.0 {
            for x in f.iter_mut() {
                *x *= self.g;
            }
        }
    }
}
