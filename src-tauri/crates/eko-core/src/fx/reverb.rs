//! Reverb: an 8-line feedback delay network.
//!
//! * **Size** scales the eight delay lengths (read with interpolation and glided, so size
//!   changes slide rather than click).
//! * **Decay** sets each line's feedback gain from the target RT60.
//! * **Damping** is a one-pole high cut inside each line's loop.
//! * **Pre-delay** delays the input (interpolated, up to 250 ms).
//! * **Width** blends the reverb's two outputs toward mono.
//! * **Mix** is an equal-power wet / dry blend.

use super::{flush, ReverbFx, Smooth, TAU_PARAM};

const LINES: usize = 8;
/// Base line lengths (ms), mutually prime-ish so the echoes never line up.
const BASE_MS: [f32; LINES] = [29.7, 37.1, 41.1, 43.7, 53.3, 59.9, 67.1, 73.3];
/// Size 0..1 scales lengths by 0.35..1.6.
const SIZE_MIN: f32 = 0.35;
const SIZE_MAX: f32 = 1.6;
const PRE_MAX_MS: f32 = 250.0;
const UPDATE_EVERY: u32 = 32;

pub struct Reverb {
    rate: f32,
    lines: [Vec<f32>; LINES],
    w: [usize; LINES],
    damp_z: [f32; LINES],
    gains: [f32; LINES],
    damp_a: f32,
    pre: [Vec<f32>; 2],
    pre_w: usize,
    size: Smooth,
    decay: Smooth,
    damping: Smooth,
    mix: Smooth,
    pre_ms: Smooth,
    width: Smooth,
    n: u32,
    dirty: bool,
}

impl Reverb {
    pub fn new(rate: f32) -> Self {
        let cap = |ms: f32| (ms * SIZE_MAX * 0.001 * rate) as usize + 4;
        let pre = (PRE_MAX_MS * 0.001 * rate) as usize + 4;
        Self {
            rate,
            lines: std::array::from_fn(|i| vec![0.0; cap(BASE_MS[i])]),
            w: [0; LINES],
            damp_z: [0.0; LINES],
            gains: [0.0; LINES],
            damp_a: 1.0,
            pre: [vec![0.0; pre], vec![0.0; pre]],
            pre_w: 0,
            size: Smooth::new(0.5, 0.25, rate),
            decay: Smooth::new(2.2, TAU_PARAM, rate),
            damping: Smooth::new(0.45, TAU_PARAM, rate),
            mix: Smooth::new(0.25, TAU_PARAM, rate),
            pre_ms: Smooth::new(15.0, 0.15, rate),
            width: Smooth::new(1.0, TAU_PARAM, rate),
            n: 0,
            dirty: false,
        }
    }

    pub fn reset(&mut self) {
        if !self.dirty {
            return;
        }
        for l in &mut self.lines {
            l.fill(0.0);
        }
        self.pre[0].fill(0.0);
        self.pre[1].fill(0.0);
        self.damp_z = [0.0; LINES];
        self.dirty = false;
    }

    /// Faded out: clear once so a later fade-in starts clean.
    pub fn idle(&mut self) {
        self.reset();
    }

    #[inline]
    fn read(buf: &[f32], w: usize, delay: f32) -> f32 {
        let n = buf.len();
        let rp = w as f32 + n as f32 - delay;
        let i = rp.floor() as usize;
        let fr = rp - rp.floor();
        let a = buf[i % n];
        a + (buf[(i + 1) % n] - a) * fr
    }

    fn line_len(&self, i: usize, size: f32) -> f32 {
        let scale = SIZE_MIN + (SIZE_MAX - SIZE_MIN) * size;
        (BASE_MS[i] * scale * 0.001 * self.rate).clamp(2.0, (self.lines[i].len() - 2) as f32)
    }

    #[inline]
    pub fn process(&mut self, f: &mut [f32], s: &ReverbFx) {
        self.dirty = true;
        self.size.set(s.size);
        self.decay.set(s.decay);
        self.damping.set(s.damping);
        self.mix.set(s.mix);
        self.pre_ms.set(s.pre_delay_ms);
        self.width.set(s.width);
        let size = self.size.tick();
        let decay = self.decay.tick();
        let damping = self.damping.tick();
        let mix = self.mix.tick();
        let pre_ms = self.pre_ms.tick();
        let width = self.width.tick();

        if self.n == 0 {
            for i in 0..LINES {
                let len_s = self.line_len(i, size) / self.rate;
                // Each pass through a line loses its share of 60 dB over `decay` seconds.
                self.gains[i] = 10f32.powf(-3.0 * len_s / decay.max(0.05));
            }
            // Damping 0 = no filter at all (a = 1); 1 = a high cut near 1.2 kHz.
            let a_min = 1.0 - (-2.0 * std::f32::consts::PI * 1_200.0 / self.rate).exp();
            self.damp_a = 1.0 - damping * (1.0 - a_min);
        }
        self.n = (self.n + 1) % UPDATE_EVERY;

        let l = f[0];
        let r = if f.len() > 1 { f[1] } else { l };

        // Pre-delay.
        let pn = self.pre[0].len();
        self.pre[0][self.pre_w] = l;
        self.pre[1][self.pre_w] = r;
        let pd = (pre_ms * 0.001 * self.rate).clamp(0.0, (pn - 2) as f32);
        let (pl, pr) = if pd < 0.5 {
            (l, r)
        } else {
            (
                Self::read(&self.pre[0], self.pre_w, pd),
                Self::read(&self.pre[1], self.pre_w, pd),
            )
        };
        self.pre_w = (self.pre_w + 1) % pn;

        // Read the lines, damp them, mix through a Householder matrix, feed back.
        let mut o = [0.0f32; LINES];
        let mut sum = 0.0;
        for (i, oi) in o.iter_mut().enumerate() {
            let y = Self::read(&self.lines[i], self.w[i], self.line_len(i, size));
            self.damp_z[i] = flush(self.damp_z[i] + (y - self.damp_z[i]) * self.damp_a);
            *oi = self.damp_z[i];
            sum += *oi * self.gains[i];
        }
        let k = 2.0 / LINES as f32;
        for i in 0..LINES {
            let input = if i % 2 == 0 { pl } else { pr } * 0.35;
            let fb = o[i] * self.gains[i] - k * sum;
            let n = self.lines[i].len();
            self.lines[i][self.w[i]] = flush(fb + input);
            self.w[i] = (self.w[i] + 1) % n;
        }

        // Two decorrelated outputs, then width.
        let wl = 0.5 * (o[0] - o[2] + o[4] - o[6]);
        let wr = 0.5 * (o[1] - o[3] + o[5] - o[7]);
        let mid = 0.5 * (wl + wr);
        let side = 0.5 * (wl - wr) * width;
        let (wl, wr) = (mid + side, mid - side);

        let th = mix * std::f32::consts::FRAC_PI_2;
        let (dry, wet) = (th.cos(), th.sin());
        f[0] = l * dry + wl * wet;
        if f.len() > 1 {
            f[1] = r * dry + wr * wet;
        }
    }
}
