//! The effects chain: settings (plain data, part of every sound profile) and the processor
//! the audio callback runs.
//!
//! Fixed order (see `docs`/the plan): normalization gain → **level match in** → EQ (in the
//! engine) → Filter → Compressor → Saturation → Stereo width → Delay → Reverb → **level match
//! out** → keep loudness → output trim → limiter. Speed ("Slowed") is applied where the engine
//! reads the decoded song, before all of this.
//!
//! Real-time rules: every buffer is allocated in [`Chain::prepare`] (session start, once per
//! sample rate); `process` never allocates, locks or blocks. Every control glides (≈250 ms to
//! settle) and every module fades in/out (≈40 ms) when toggled, so neither edits nor profile
//! switches click.
//!
//! Adding an effect: a settings struct (with `Default`, so older profiles still load), a
//! processor with `prepare` / `process` / `reset`, one field here and one line in
//! [`Chain::post`].

mod hrtf;
mod modules;
mod reverb;

use modules::{
    AutoPan, Compressor, Delay, Filter, KeepLoudness, Limiter, Saturation, Vinyl, Width,
};
use reverb::Reverb;

/// Most channels the chain processes independently (matches the engine's `MAX_CH`).
pub const MAX_CH: usize = 8;
/// The level the effects are tuned for (integrated LUFS). See `set_track_loudness`.
pub const REFERENCE_LUFS: f32 = -18.0;
/// Assumed loudness of a track that hasn't been measured (typical modern master).
pub const UNMEASURED_LUFS: f32 = -14.0;
/// Slowest supported "Slowed" speed.
pub const MIN_SPEED: f32 = 0.5;
/// Fastest "Sped Up" playback.
pub const MAX_SPEED: f32 = 1.5;

macro_rules! fx_struct {
    ($(#[$m:meta])* $name:ident { $($(#[$fm:meta])* $f:ident : $t:ty = $d:expr),* $(,)? }) => {
        $(#[$m])*
        #[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
        #[serde(rename_all = "camelCase", default)]
        pub struct $name { $($(#[$fm])* pub $f: $t),* }
        impl Default for $name {
            fn default() -> Self { Self { $($f: $d),* } }
        }
    };
}

fx_struct!(
    /// High- and low-pass ("Low cut" / "High cut").
    FilterFx {
        enabled: bool = false,
        /// Hz; 20 = off.
        low_cut: f32 = 20.0,
        /// Hz; 20 000 = off.
        high_cut: f32 = 20_000.0,
        /// Resonance (filter Q). 0.707 = none.
        resonance: f32 = 0.707,
    }
);
fx_struct!(CompressorFx {
    enabled: bool = false,
    /// 0..1: how hard (threshold goes from −8 to −28 dB below the reference peak).
    amount: f32 = 0.4,
    ratio: f32 = 3.0,
    attack_ms: f32 = 15.0,
    release_ms: f32 = 180.0,
});
fx_struct!(SaturationFx {
    enabled: bool = false,
    /// dB of drive into the curve.
    drive: f32 = 6.0,
    /// 0..1: darkens the result (a high cut from 20 kHz down to 3 kHz).
    tone: f32 = 0.2,
    /// 0..1 blend of saturated over clean.
    mix: f32 = 1.0,
});
fx_struct!(WidthFx {
    enabled: bool = false,
    /// 0 = mono, 1 = unchanged, 2 = extra wide. Bass stays centred.
    width: f32 = 1.3,
});
fx_struct!(DelayFx {
    enabled: bool = false,
    time_ms: f32 = 320.0,
    /// 0..0.9
    feedback: f32 = 0.35,
    /// 0..1
    mix: f32 = 0.25,
    /// 0..1: darkens each repeat.
    tone: f32 = 0.4,
});
fx_struct!(
    /// "8D": the song circles your head (headphones).
    PanFx {
        enabled: bool = false,
        /// Turns per second (0.1 = once every 10 s).
        rate: f32 = 0.1,
        /// 0 = the song as it is, 1 = all of it circling.
        depth: f32 = 1.0,
    }
);
fx_struct!(
    /// A record: crackle and pops, surface noise and rumble, and the platter's slow wow.
    VinylFx {
        enabled: bool = false,
        crackle: f32 = 0.4,
        noise: f32 = 0.5,
        wow: f32 = 0.3,
    }
);
fx_struct!(ReverbFx {
    enabled: bool = false,
    /// 0..1
    size: f32 = 0.5,
    /// Seconds for the tail to fall 60 dB.
    decay: f32 = 2.2,
    /// 0..1: how quickly the highs die away.
    damping: f32 = 0.45,
    /// 0..1 wet / dry.
    mix: f32 = 0.25,
    pre_delay_ms: f32 = 15.0,
    /// 0..1 stereo width of the reverb.
    width: f32 = 1.0,
});

/// Every effect's settings. Part of each sound profile (with the EQ).
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FxSettings {
    /// Playback speed (pitch moves with it — "Slowed"). 1.0 = normal.
    pub speed: f32,
    /// The Output stage (loudness hold and final gain); off = both bypassed.
    pub output_on: bool,
    /// Hold the overall loudness steady whatever the effects do.
    pub keep_loudness: bool,
    /// Final gain, dB.
    pub output_db: f32,
    pub filter: FilterFx,
    pub compressor: CompressorFx,
    pub saturation: SaturationFx,
    pub width: WidthFx,
    pub delay: DelayFx,
    pub reverb: ReverbFx,
    pub pan: PanFx,
    pub vinyl: VinylFx,
}

impl Default for FxSettings {
    fn default() -> Self {
        Self {
            speed: 1.0,
            output_on: true,
            keep_loudness: true,
            output_db: 0.0,
            filter: FilterFx::default(),
            compressor: CompressorFx::default(),
            saturation: SaturationFx::default(),
            width: WidthFx::default(),
            delay: DelayFx::default(),
            reverb: ReverbFx::default(),
            pan: PanFx::default(),
            vinyl: VinylFx::default(),
        }
    }
}

fn fin(v: f32, lo: f32, hi: f32, d: f32) -> f32 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        d
    }
}

impl FxSettings {
    /// Every value inside its supported range (anything can arrive over IPC).
    pub fn sanitized(mut self) -> Self {
        let s = &mut self;
        s.speed = fin(s.speed, MIN_SPEED, MAX_SPEED, 1.0);
        s.output_db = fin(s.output_db, -12.0, 6.0, 0.0);
        let f = &mut s.filter;
        f.low_cut = fin(f.low_cut, 20.0, 2_000.0, 20.0);
        f.high_cut = fin(f.high_cut, 1_000.0, 20_000.0, 20_000.0);
        f.resonance = fin(f.resonance, 0.5, 4.0, 0.707);
        let c = &mut s.compressor;
        c.amount = fin(c.amount, 0.0, 1.0, 0.4);
        c.ratio = fin(c.ratio, 1.2, 10.0, 3.0);
        c.attack_ms = fin(c.attack_ms, 0.5, 100.0, 15.0);
        c.release_ms = fin(c.release_ms, 20.0, 1_000.0, 180.0);
        let t = &mut s.saturation;
        t.drive = fin(t.drive, 0.0, 24.0, 6.0);
        t.tone = fin(t.tone, 0.0, 1.0, 0.2);
        t.mix = fin(t.mix, 0.0, 1.0, 1.0);
        s.width.width = fin(s.width.width, 0.0, 2.0, 1.0);
        let d = &mut s.delay;
        d.time_ms = fin(d.time_ms, 20.0, 1_000.0, 320.0);
        d.feedback = fin(d.feedback, 0.0, 0.9, 0.35);
        d.mix = fin(d.mix, 0.0, 1.0, 0.25);
        d.tone = fin(d.tone, 0.0, 1.0, 0.4);
        let r = &mut s.reverb;
        r.size = fin(r.size, 0.0, 1.0, 0.5);
        r.decay = fin(r.decay, 0.2, 12.0, 2.2);
        r.damping = fin(r.damping, 0.0, 1.0, 0.45);
        r.mix = fin(r.mix, 0.0, 1.0, 0.25);
        r.pre_delay_ms = fin(r.pre_delay_ms, 0.0, 250.0, 15.0);
        r.width = fin(r.width, 0.0, 1.0, 1.0);
        s.pan.rate = fin(s.pan.rate, 0.02, 1.0, 0.1);
        s.pan.depth = fin(s.pan.depth, 0.0, 1.0, 1.0);
        let v = &mut s.vinyl;
        v.crackle = fin(v.crackle, 0.0, 1.0, 0.4);
        v.noise = fin(v.noise, 0.0, 1.0, 0.5);
        v.wow = fin(v.wow, 0.0, 1.0, 0.3);
        self
    }

    /// Any effect would change the sound (drives the bit-perfect bypass and the seal).
    pub fn audible(&self) -> bool {
        (self.speed - 1.0).abs() > 1e-4
            || self.pan.enabled
            || self.vinyl.enabled
            || (self.output_on && self.output_db.abs() > 1e-3)
            || self.filter.enabled
            || self.compressor.enabled
            || self.saturation.enabled
            || self.width.enabled
            || self.delay.enabled
            || self.reverb.enabled
    }

    /// The modules that need level-matched input (non-linear ones).
    fn nonlinear(&self) -> bool {
        self.compressor.enabled || self.saturation.enabled
    }
}

// ── smoothing ───────────────────────────────────────────────────────────────────────

/// Glide time constant for controls (≈250 ms to settle).
pub const TAU_PARAM: f32 = 0.08;
/// Fade time constant for toggles (≈40 ms).
pub const TAU_TOGGLE: f32 = 0.012;

/// A value that glides toward its target, one sample at a time.
#[derive(Clone, Copy, Debug)]
pub struct Smooth {
    pub cur: f32,
    pub target: f32,
    coef: f32,
}

impl Smooth {
    pub fn new(v: f32, tau: f32, rate: f32) -> Self {
        Self {
            cur: v,
            target: v,
            coef: 1.0 - (-1.0 / (tau * rate.max(1.0))).exp(),
        }
    }
    #[inline]
    pub fn set(&mut self, t: f32) {
        self.target = t;
    }
    #[inline]
    pub fn tick(&mut self) -> f32 {
        let d = self.target - self.cur;
        if d.abs() < 1e-6 {
            self.cur = self.target;
        } else {
            self.cur += d * self.coef;
        }
        self.cur
    }
    #[inline]
    pub fn settled(&self) -> bool {
        self.cur == self.target
    }
}

/// Fade in/out of one module. `on()` is false once fully faded out (skip the module).
#[derive(Clone, Copy, Debug)]
pub struct Gate(Smooth);

impl Gate {
    fn new(rate: f32) -> Self {
        Self(Smooth::new(0.0, TAU_TOGGLE, rate))
    }
    #[inline]
    fn step(&mut self, enabled: bool) -> f32 {
        self.0.set(if enabled { 1.0 } else { 0.0 });
        let g = self.0.tick();
        if !enabled && g < 1e-4 {
            self.0.cur = 0.0;
        }
        self.0.cur
    }
    #[inline]
    fn on(&self) -> bool {
        self.0.cur > 0.0 || self.0.target > 0.0
    }
}

#[inline]
pub(crate) fn flush(v: f32) -> f32 {
    // Denormals stall x86 CPUs in long feedback tails; nothing below this is audible.
    if v.abs() < 1e-20 {
        0.0
    } else {
        v
    }
}

#[inline]
pub(crate) fn db(v: f32) -> f32 {
    10f32.powf(v / 20.0)
}

// ── the chain ───────────────────────────────────────────────────────────────────────

/// The effects processor for one session (one sample rate / channel count).
pub struct Chain {
    rate: f32,
    ch: usize,
    level_in: Smooth,
    level_gain: f32,
    trim: Smooth,
    gates: [Gate; 8],
    filter: Filter,
    comp: Compressor,
    sat: Saturation,
    width: Width,
    delay: Delay,
    reverb: Reverb,
    keep: KeepLoudness,
    limiter: Limiter,
    pan: AutoPan,
    vinyl: Vinyl,
    /// Most make-up gain level matching may use now (linear): lowered while the limiter
    /// averages more than 3 dB of reduction, raised again while it's under 2 dB.
    keep_cap: f32,
    cap_down: f32,
    cap_up: f32,
    active: Smooth,
    dry: [f32; MAX_CH],
}

impl Chain {
    /// Build every buffer for `rate` Hz and `ch` channels. Not real-time: call at session start.
    pub fn prepare(rate: u32, ch: usize) -> Self {
        let r = rate.max(1) as f32;
        Self {
            rate: r,
            ch: ch.clamp(1, MAX_CH),
            level_in: Smooth::new(1.0, 0.05, r),
            level_gain: db(REFERENCE_LUFS - UNMEASURED_LUFS),
            trim: Smooth::new(1.0, TAU_PARAM, r),
            gates: [Gate::new(r); 8],
            filter: Filter::new(r),
            comp: Compressor::new(r),
            sat: Saturation::new(r),
            width: Width::new(r),
            delay: Delay::new(r),
            reverb: Reverb::new(r),
            keep: KeepLoudness::new(r),
            limiter: Limiter::new(r),
            pan: AutoPan::new(r),
            vinyl: Vinyl::new(r),
            keep_cap: 3.16,
            cap_down: db(-3.0 / r),
            cap_up: db(1.0 / r),
            active: Smooth::new(0.0, TAU_TOGGLE, r),
            dry: [0.0; MAX_CH],
        }
    }

    /// The current track's loudness (integrated LUFS, after normalization), or `None` when
    /// it hasn't been measured. Level matching brings it to [`REFERENCE_LUFS`] for the
    /// non-linear effects and back afterwards, so they act the same on every master.
    pub fn set_track_loudness(&mut self, lufs: Option<f32>) {
        let l = lufs.filter(|v| v.is_finite()).unwrap_or(UNMEASURED_LUFS);
        self.level_gain = db((REFERENCE_LUFS - l).clamp(-24.0, 24.0));
    }

    /// True while any effect is audible or still fading out (no bit-perfect bypass).
    pub fn busy(&self, s: &FxSettings) -> bool {
        s.audible() || self.active.cur > 0.0
    }

    /// Clear every tail (delay, reverb, detectors): after a seek, so the old position
    /// doesn't smear over the new one.
    pub fn reset(&mut self) {
        self.filter.reset();
        self.comp.reset();
        self.delay.reset();
        self.reverb.reset();
    }

    /// Before the EQ: level match in, and the loudness the chain receives.
    #[inline]
    pub fn pre(&mut self, frame: &mut [f32], s: &FxSettings) {
        let n = self.ch.min(frame.len());
        self.active.set(if s.audible() { 1.0 } else { 0.0 });
        self.active.tick();
        self.keep.measure_in(&frame[..n]);
        self.level_in
            .set(if s.nonlinear() { self.level_gain } else { 1.0 });
        let g = self.level_in.tick();
        if g != 1.0 {
            for x in &mut frame[..n] {
                *x *= g;
            }
        }
    }

    /// After the EQ: every effect in order, level match out, keep loudness, trim, limiter.
    #[inline]
    pub fn post(&mut self, frame: &mut [f32], s: &FxSettings) {
        let n = self.ch.min(frame.len());
        let f = &mut frame[..n];

        macro_rules! stage {
            ($i:expr, $en:expr, $body:expr) => {{
                let g = self.gates[$i].step($en);
                if self.gates[$i].on() {
                    self.dry[..n].copy_from_slice(f);
                    $body;
                    if g < 1.0 {
                        for c in 0..n {
                            f[c] = self.dry[c] + (f[c] - self.dry[c]) * g;
                        }
                    }
                }
            }};
        }
        stage!(0, s.filter.enabled, self.filter.process(f, &s.filter));
        stage!(1, s.compressor.enabled, self.comp.process(f, &s.compressor));
        stage!(2, s.saturation.enabled, self.sat.process(f, &s.saturation));
        stage!(6, s.vinyl.enabled, self.vinyl.process(f, &s.vinyl));
        stage!(3, s.width.enabled, self.width.process(f, &s.width));
        stage!(7, s.pan.enabled, self.pan.process(f, &s.pan));
        stage!(4, s.delay.enabled, self.delay.process(f, &s.delay));
        stage!(5, s.reverb.enabled, self.reverb.process(f, &s.reverb));
        if !self.gates[4].on() {
            self.delay.idle();
        }
        if !self.gates[5].on() {
            self.reverb.idle();
        }

        // Level match out: undo the level match in.
        let g_in = self.level_in.cur;
        if g_in != 1.0 {
            let inv = 1.0 / g_in;
            for x in f.iter_mut() {
                *x *= inv;
            }
        }
        // Keep loudness: slowly hold the output where the input was.
        let a = self.active.cur;
        // Keep loudness: a profile plays as loud as the original (its EQ headroom is made
        // back up), but never by leaning on the limiter: past ~3 dB of average limiting
        // the make-up backs off.
        let lim = self.limiter.avg_gain();
        if lim < 0.708 {
            self.keep_cap = (self.keep_cap * self.cap_down).max(1.0);
        } else if lim > 0.794 {
            self.keep_cap = (self.keep_cap * self.cap_up).min(3.16);
        }
        let k = self
            .keep
            .process(f, s.output_on && s.keep_loudness && s.audible())
            .min(self.keep_cap);
        let k = 1.0 + (k - 1.0) * a;
        self.trim
            .set(if s.output_on { db(s.output_db) } else { 1.0 });
        let t = self.trim.tick() * k;
        for x in f.iter_mut() {
            *x = flush(*x * t);
        }
        // Peaks never pass −1 dBFS while effects are on.
        if a > 0.0 {
            self.limiter.process(f, a);
        } else {
            self.limiter.clear();
        }
    }

    /// Frames of delay the chain adds while effects are on (the limiter's look-ahead).
    pub fn latency(&self) -> usize {
        self.limiter.latency()
    }

    pub fn rate(&self) -> f32 {
        self.rate
    }
}

#[cfg(test)]
mod tests;
