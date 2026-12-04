//! The chain's simpler effects. Each is allocation-free after `new` and glides its controls.

use super::{
    db, flush, CompressorFx, DelayFx, FilterFx, PanFx, SaturationFx, Smooth, VinylFx, WidthFx,
    MAX_CH, TAU_PARAM,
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

// ── 8D (binaural orbit) ─────────────────────────────────────────────────────────────

const HEAD_RADIUS: f32 = 0.0875; // m, the average adult head
const SOUND_SPEED: f32 = 343.0; // m/s

/// Angle (0…π) between a source at azimuth `az` and an ear's axis (`ear` = ±π/2).
#[inline]
fn incidence(az: f32, ear: f32) -> f32 {
    let d = (az - ear).rem_euclid(std::f32::consts::TAU);
    if d > std::f32::consts::PI {
        std::f32::consts::TAU - d
    } else {
        d
    }
}

/// Arrival time at an ear (seconds, ≥ 0): Woodworth's spherical-head path — straight in
/// when the ear faces the source, around the head when it doesn't. 0…0.66 ms.
#[inline]
fn ear_delay(th: f32) -> f32 {
    let t = if th < std::f32::consts::FRAC_PI_2 {
        1.0 - th.cos()
    } else {
        1.0 + th - std::f32::consts::FRAC_PI_2
    };
    HEAD_RADIUS / SOUND_SPEED * t
}

/// 4-point Hermite read `d` samples behind the newest sample (d ≥ 1).
#[inline]
fn hermite_back(buf: &[f32], w: usize, d: f32) -> f32 {
    let n = buf.len();
    let d = d.clamp(1.0, (n - 3) as f32);
    let i = d as usize;
    let t = d - i as f32;
    let at = |k: usize| buf[(w + 2 * n - 1 - k) % n];
    let (xm1, x0, x1, x2) = (at(i - 1), at(i), at(i + 1), at(i + 2));
    let c1 = 0.5 * (x1 - xm1);
    let c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
    let c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    ((c3 * t + c2) * t + c1) * t + x0
}

/// Reflections of the virtual room 8D plays in: the listener at the centre of a
/// 4.4 × 5.3 m room (ears 1.2 m above the floor), the source orbiting at 1.6 m.
const ORBIT_R: f32 = 1.6;
const WALL_X: f32 = 2.2;
const WALL_FRONT: f32 = 2.8;
const WALL_BACK: f32 = 2.5;
const EAR_HEIGHT: f32 = 1.2;
/// Coefficient updates (HRTF interpolation, reflection geometry) every this many samples.
const PAN_BLOCK: usize = 16;

/// 8D: the centre of the mix rendered binaurally as a source circling the listener.
///
/// - **Measured head** (Neumann KU100, see `hrtf.rs`): minimum-phase HRIRs interpolated
///   every 16 samples between the 5° measurements, so it turns continuously, with the
///   direction cues above ~1.5 kHz deepened (spectral cue enhancement).
/// - **Interaural delay**: each ear hears the source after its own path around the head
///   (Woodworth, up to ~0.66 ms), through a Hermite fractional delay — the only timing cue,
///   so it moves smoothly.
/// - **Directional bands** (Blauert): listeners place a sound in front when it carries
///   extra energy near 500 Hz and 4 kHz, behind when it carries it near 1 kHz and 10 kHz.
///   The source is shaped along those bands as it turns — reinforcing what someone else's
///   ears (and a head that can't move) leave ambiguous.
/// - **A still room the source moves through**: five early reflections (side walls, front,
///   back, floor) from image sources whose paths, arrival directions and levels change as
///   it travels; a little more room and a little less level behind (farther).
/// - The mix's side (pads, room, doubles) stays put at half level.
///
/// Run before the reverb, so the diffuse tail stays still too.
pub struct AutoPan {
    rate: f32,
    phase: f32,
    set: std::sync::Arc<super::hrtf::HrtfSet>,
    /// Mono source history (for the interaural and reflection delays).
    buf: Vec<f32>,
    w: usize,
    /// Per-ear FIR input history, doubled for contiguous reads.
    hist: [Vec<f32>; 2],
    hpos: usize,
    /// Current interpolated HRIR per ear.
    coef: [Vec<f32>; 2],
    count: usize,
    itd: [f32; 2],
    /// Reflections: (delay L, delay R, gain L, gain R) samples / linear, and their wall
    /// absorption lowpass state.
    refl: [[f32; 4]; 5],
    refl_lp: [f32; 5],
    refl_a: f32,
    /// Directional-band filters and their state.
    bands: [Biquad; 4],
    band_z: [(f32, f32); 4],
    /// 0 ahead … 1 behind, and 1 ahead … 0 at the sides / behind.
    back: f32,
    front: f32,
    depth: Smooth,
}

/// Directional bands: (Hz, Q, dB in front, dB behind).
const DIR_BANDS: [(f32, f32, f32, f32); 4] = [
    (500.0, 1.2, 1.5, -0.5),
    (1_000.0, 1.4, -1.5, 3.0),
    (4_000.0, 1.0, 3.0, -4.0),
    (10_500.0, 1.5, -1.0, 2.0),
];

impl AutoPan {
    pub fn new(rate: f32) -> Self {
        let set = super::hrtf::for_rate(rate);
        let taps = set.taps;
        let n = ((0.040 * rate) as usize).max(64);
        let mut p = Self {
            rate,
            phase: 0.0,
            set,
            buf: vec![0.0; n],
            w: 0,
            hist: [vec![0.0; 2 * taps], vec![0.0; 2 * taps]],
            hpos: 0,
            coef: [vec![0.0; taps], vec![0.0; taps]],
            count: 0,
            itd: [1.0; 2],
            refl: [[1.0, 1.0, 0.0, 0.0]; 5],
            refl_lp: [0.0; 5],
            refl_a: one_pole(5_000.0, rate),
            bands: DIR_BANDS
                .map(|(hz, q, _, _)| Biquad::peaking(hz.min(rate * 0.45), q, 0.0, rate)),
            band_z: [(0.0, 0.0); 4],
            back: 0.0,
            front: 1.0,
            depth: Smooth::new(1.0, TAU_PARAM, rate),
        };
        p.update(0.0);
        p
    }

    /// Recompute the HRIRs, delays, band shaping and reflections for azimuth `az`
    /// (radians, clockwise from straight ahead).
    fn update(&mut self, az: f32) {
        use std::f32::consts::{FRAC_PI_2, TAU};
        let pos = az.rem_euclid(TAU) / TAU * super::hrtf::AZ_STEPS as f32;
        let i = pos as usize;
        let t = pos - i as f32;
        for ear in 0..2 {
            let a = self.set.get(i, ear);
            let b = self.set.get(i + 1, ear);
            for (k, c) in self.coef[ear].iter_mut().enumerate() {
                *c = a[k] + (b[k] - a[k]) * t;
            }
            let ear_az = if ear == 0 { -FRAC_PI_2 } else { FRAC_PI_2 };
            self.itd[ear] = 1.0 + ear_delay(incidence(az, ear_az)) * self.rate;
        }
        self.back = (-az.cos()).max(0.0);
        self.front = az.cos().max(0.0);
        for (k, &(hz, q, fr, bk)) in DIR_BANDS.iter().enumerate() {
            let g = fr * self.front + bk * self.back;
            self.bands[k] = Biquad::peaking(hz.min(self.rate * 0.45), q, g, self.rate);
        }
        // Image sources (x right, y ahead, z up; listener at the origin).
        let (sx, sy) = (ORBIT_R * az.sin(), ORBIT_R * az.cos());
        let images = [
            (2.0 * WALL_X - sx, sy, 0.0),
            (-2.0 * WALL_X - sx, sy, 0.0),
            (sx, 2.0 * WALL_FRONT - sy, 0.0),
            (sx, -2.0 * WALL_BACK - sy, 0.0),
            (sx, sy, -2.0 * EAR_HEIGHT),
        ];
        // A little more room behind: it reads as farther.
        let room = 0.8 + 0.8 * self.back;
        for (k, (x, y, z)) in images.into_iter().enumerate() {
            let dist = (x * x + y * y + z * z).sqrt();
            let raz = x.atan2(y);
            // Wall reflection ×0.7, spherical spreading relative to the direct path.
            let g = 0.7 * ORBIT_R / dist * 0.6 * room;
            let lat = raz.sin(); // −1 left … +1 right
            let extra = (dist - ORBIT_R) / SOUND_SPEED * self.rate;
            for ear in 0..2 {
                let ear_az = if ear == 0 { -FRAC_PI_2 } else { FRAC_PI_2 };
                self.refl[k][ear] = 1.0 + extra + ear_delay(incidence(raz, ear_az)) * self.rate;
                let side = if ear == 0 { -lat } else { lat };
                self.refl[k][2 + ear] = g * (0.5 * (1.0 + 0.6 * side)).sqrt();
            }
        }
    }

    #[inline]
    pub fn process(&mut self, f: &mut [f32], s: &PanFx) {
        if f.len() < 2 {
            return;
        }
        self.depth.set(s.depth);
        let depth = self.depth.tick();
        self.phase = (self.phase + s.rate / self.rate).fract();
        if self.count == 0 {
            self.update(self.phase * std::f32::consts::TAU);
        }
        self.count = (self.count + 1) % PAN_BLOCK;
        let mid = 0.5 * (f[0] + f[1]);
        let side = 0.5 * (f[0] - f[1]);
        let mut src = mid;
        for (b, z) in self.bands.iter().zip(self.band_z.iter_mut()) {
            src = b.process(z, src);
        }
        // Behind: −1.5 dB (farther).
        src *= 1.0 - 0.16 * self.back;
        let n = self.buf.len();
        self.buf[self.w] = src;
        self.w = (self.w + 1) % n;
        let mut refl = [0f32; 2];
        for (k, r) in self.refl.iter().enumerate() {
            // Wall absorption softens the reflection's top (shared by both ears).
            let x = hermite_back(&self.buf, self.w, 0.5 * (r[0] + r[1]));
            self.refl_lp[k] = flush(self.refl_lp[k] + (x - self.refl_lp[k]) * self.refl_a);
            let xl = hermite_back(&self.buf, self.w, r[0]);
            let xr = hermite_back(&self.buf, self.w, r[1]);
            let soft = self.refl_lp[k] - x;
            refl[0] += (xl + soft) * r[2];
            refl[1] += (xr + soft) * r[3];
        }
        let taps = self.set.taps;
        let p = self.hpos;
        for ear in 0..2 {
            let x = hermite_back(&self.buf, self.w, self.itd[ear]);
            let h = &mut self.hist[ear];
            h[p] = x;
            h[p + taps] = x;
            // Doubled ring: the sample `k` steps old is at h[p + taps - k].
            let c = &self.coef[ear];
            let mut y = 0f32;
            for k in 0..taps {
                y += c[k] * h[p + taps - k];
            }
            let wide = if ear == 0 { side } else { -side };
            f[ear] += (y + refl[ear] + 0.5 * wide - f[ear]) * depth;
        }
        self.hpos = (p + 1) % taps;
    }
}

// ── Vinyl ───────────────────────────────────────────────────────────────────────────

/// A record playing: crackle (random pops of every size, brighter than the music), a
/// faint surface hiss, the turntable's low rumble, and wow — the platter's slow pitch
/// drift (~0.55 Hz, up to ±0.15 %) made by a gently swinging delay.
pub struct Vinyl {
    rate: f32,
    rng: u32,
    buf: [Vec<f32>; 2],
    w: usize,
    phase: f32,
    click: f32,
    click_decay: f32,
    click_side: f32,
    click_hp: f32,
    click_hp_a: f32,
    hiss_hp: [f32; 2],
    rumble: f32,
    rumble_a: f32,
    pink: [f32; 3],
}

impl Vinyl {
    pub fn new(rate: f32) -> Self {
        let n = ((0.004 * rate) as usize).max(8);
        Self {
            rate,
            rng: 0x9e37_79b9,
            buf: [vec![0.0; n], vec![0.0; n]],
            w: 0,
            phase: 0.0,
            click: 0.0,
            click_decay: (-1.0 / (0.00025 * rate)).exp(),
            click_side: 0.5,
            click_hp: 0.0,
            click_hp_a: one_pole(700.0, rate),
            hiss_hp: [0.0; 2],
            rumble: 0.0,
            rumble_a: one_pole(25.0, rate),
            pink: [0.0; 3],
        }
    }
    #[inline]
    fn rand(&mut self) -> f32 {
        // xorshift32 → −1…1
        let mut x = self.rng;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng = x;
        (x as f32 / u32::MAX as f32) * 2.0 - 1.0
    }
    #[inline]
    pub fn process(&mut self, f: &mut [f32], s: &VinylFx) {
        let n = self.buf[0].len();
        // Wow: a delay swinging ±A around its middle; pitch deviation = A·2π·f.
        self.phase = (self.phase + 0.55 / self.rate).fract();
        let amp = s.wow * 0.0015 / (std::f32::consts::TAU * 0.55) * self.rate;
        let d = (n as f32 * 0.5
            + amp.min(n as f32 * 0.45) * (self.phase * std::f32::consts::TAU).sin())
        .clamp(1.0, (n - 2) as f32);
        let i = d as usize;
        let t = d - i as f32;
        // Crackle: two Poisson layers — a dense bed of tiny ticks (~20–80/s) and the odd
        // louder pop (~0.3–1.8/s) — each a bipolar burst of a fraction of a millisecond,
        // high-passed below, so they snap like dust in the groove rather than thump.
        if s.crackle > 0.0 {
            let u = self.rand() * 0.5 + 0.5;
            let ticks = (20.0 + 60.0 * s.crackle) / self.rate;
            let pops = (0.3 + 1.5 * s.crackle) / self.rate;
            let amp = if u < pops {
                let size = (self.rand() * 0.5 + 0.5).powi(3);
                (0.012 + 0.045 * size) * s.crackle.sqrt()
            } else if u < pops + ticks {
                let size = self.rand() * 0.5 + 0.5;
                (0.001 + 0.004 * size) * s.crackle.sqrt()
            } else {
                0.0
            };
            if amp > self.click.abs() {
                self.click = amp;
                self.click_side = self.rand() * 0.5 + 0.5;
            }
        }
        let burst = self.click * self.rand();
        self.click *= self.click_decay;
        let pop = burst - self.click_hp;
        self.click_hp = flush(self.click_hp + pop * self.click_hp_a);
        // Surface hiss (soft, pinkish, high-passed) and rumble (below ~25 Hz).
        let white = self.rand();
        self.pink[0] = 0.997 * self.pink[0] + 0.029 * white;
        self.pink[1] = 0.985 * self.pink[1] + 0.032 * white;
        self.pink[2] = 0.950 * self.pink[2] + 0.048 * white;
        let hiss = (self.pink[0] + self.pink[1] + self.pink[2] + 0.18 * white) * 0.0012
            * s.noise
            // the surface "swish" rises and falls once per turn of the record
            * (1.0 + 0.3 * (self.phase * std::f32::consts::TAU).cos());
        let rw = self.rand();
        self.rumble = flush(self.rumble + (rw - self.rumble) * self.rumble_a);
        let rumble = self.rumble * 0.02 * s.noise;
        for c in 0..f.len().min(2) {
            self.buf[c][self.w] = f[c];
            let a = self.buf[c][(self.w + n - i) % n];
            let b = self.buf[c][(self.w + n - i - 1) % n];
            let dry = a + (b - a) * t;
            let hp = hiss - self.hiss_hp[c];
            self.hiss_hp[c] = flush(self.hiss_hp[c] + hp * 0.02);
            let side = if c == 0 {
                1.0 - self.click_side
            } else {
                self.click_side
            };
            f[c] = dry + pop * (0.5 + side) + hp + rumble;
        }
        self.w = (self.w + 1) % n;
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
                .set((self.pin / self.pout).sqrt().clamp(0.355, 3.16));
        }
        self.gain.tick()
    }
}

// ── Limiter ─────────────────────────────────────────────────────────────────────────

/// Look-ahead peak limiter at −1 dBFS, built to stay clean while level matching leans on
/// it: it sees peaks 2 ms early and lowers the gain smoothly *before* they arrive (no
/// instant gain jumps inside a bass cycle, which is what made the old one crackle and
/// pump), holds through the look-ahead, and releases over ~150 ms. A last per-sample check
/// keeps the ceiling exact.
pub struct Limiter {
    buf: Vec<[f32; MAX_CH]>,
    need: Vec<f32>,
    pos: usize,
    min_need: f32,
    g: f32,
    att: f32,
    rel: f32,
    /// Slow average of the applied gain (~1 s), for the level matcher to watch.
    avg: f32,
    avg_k: f32,
    live: bool,
}

const CEILING: f32 = 0.891; // −1 dBFS

impl Limiter {
    pub fn new(rate: f32) -> Self {
        let l = ((0.002 * rate) as usize).max(1);
        Self {
            buf: vec![[0.0; MAX_CH]; l],
            need: vec![1.0; l],
            pos: 0,
            min_need: 1.0,
            g: 1.0,
            att: 1.0 - (-4.0 / l as f32).exp(),
            rel: 1.0 - (-1.0 / (0.15 * rate)).exp(),
            avg: 1.0,
            avg_k: 1.0 - (-1.0 / rate).exp(),
            live: false,
        }
    }

    pub fn latency(&self) -> usize {
        self.need.len()
    }

    /// Average gain over the last second or so (1.0 = not limiting).
    pub fn avg_gain(&self) -> f32 {
        self.avg
    }

    /// Forget everything (effects switched off): the next start fades in from fresh.
    pub fn clear(&mut self) {
        if self.live {
            self.buf.iter_mut().for_each(|b| *b = [0.0; MAX_CH]);
            self.need.iter_mut().for_each(|n| *n = 1.0);
            self.min_need = 1.0;
            self.g = 1.0;
            self.avg = 1.0;
            self.live = false;
        }
    }

    /// Limit `f` (delayed by the look-ahead). `a` (0…1) crossfades from the undelayed
    /// input while effects switch on, so the 2 ms delay never clicks in.
    #[inline]
    pub fn process(&mut self, f: &mut [f32], a: f32) {
        self.live = true;
        let n = f.len().min(MAX_CH);
        let peak = f[..n].iter().fold(0.0f32, |m, x| m.max(x.abs()));
        let need = if peak > CEILING { CEILING / peak } else { 1.0 };
        let slot = self.pos;
        let delayed = self.buf[slot];
        self.buf[slot][..n].copy_from_slice(&f[..n]);
        let old = self.need[slot];
        self.need[slot] = need;
        self.pos = (slot + 1) % self.need.len();
        // Sliding minimum of what the next 2 ms need.
        if need <= self.min_need {
            self.min_need = need;
        } else if old <= self.min_need {
            self.min_need = self.need.iter().copied().fold(1.0, f32::min);
        }
        let target = self.min_need;
        let k = if target < self.g { self.att } else { self.rel };
        self.g += (target - self.g) * k;
        let dpeak = delayed[..n].iter().fold(0.0f32, |m, x| m.max(x.abs()));
        let g = if dpeak * self.g > CEILING {
            CEILING / dpeak
        } else {
            self.g
        };
        self.avg += (g - self.avg) * self.avg_k;
        for c in 0..n {
            let y = delayed[c] * g;
            f[c] = if a < 1.0 { f[c] * (1.0 - a) + y * a } else { y };
        }
        if a < 1.0 {
            // The crossfade's undelayed part isn't limited: hold the ceiling for it too.
            let p = f[..n].iter().fold(0.0f32, |m, x| m.max(x.abs()));
            if p > CEILING {
                f[..n].iter_mut().for_each(|x| *x *= CEILING / p);
            }
        }
    }
}
