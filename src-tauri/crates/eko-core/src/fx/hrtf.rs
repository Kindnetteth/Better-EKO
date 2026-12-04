//! Measured head-related impulse responses for the 8D effect.
//!
//! Data: the Neumann KU100 dummy head, circular far-field set (HRIR_CIRC360, 3.25 m,
//! ear level) — B. Bernschütz, "A Spherical Far Field HRIR/HRTF Compilation of the
//! Neumann KU 100", Fortschritte der Akustik – AIA-DAGA 2013, pp. 592–595; TH Köln,
//! doi:10.5281/zenodo.3928297, licensed CC BY 3.0.
//!
//! `ku100_e0.bin`: 72 directions in 5° steps clockwise from straight ahead (18 = right),
//! each the left then the right ear, 128 taps, 16-bit big-endian, 48 kHz.
//!
//! At load, for the device's sample rate, each response becomes:
//! - **minimum phase** (the measured onset delays are dropped; the interaural delay is
//!   applied separately and smoothly), so neighbouring angles can be interpolated without
//!   comb filtering,
//! - **diffuse-field equalised** (divided by the average of every direction and both
//!   ears, ⅙-octave smoothed), which removes the dummy head's own coloration and the
//!   measurement chain and leaves only what changes with direction — the pinna notches,
//!   the head shadow, the front/back colour,
//! - its direction cues above ~1.5 kHz deepened ×1.6 (spectral cue enhancement: with
//!   someone else's ears and no head tracking, front and back otherwise blur together),
//! - flat below ~200 Hz (128-point responses can't resolve the lows; a real head
//!   barely changes them),
//! - resampled to the device rate and cut to ~2.2 ms with a short fade.

use rustfft::{num_complex::Complex32, FftPlanner};
use std::sync::{Arc, Mutex};

const DATA: &[u8] = include_bytes!("ku100_e0.bin");
const SRC_RATE: f32 = 48_000.0;
const SRC_TAPS: usize = 128;
/// Azimuth steps around the full circle (5°).
pub const AZ_STEPS: usize = 72;
/// Kept length at 48 kHz (~2.2 ms, minimum phase); scaled with the rate.
const KEEP_TAPS_48K: f32 = 104.0;

/// `ir[(az * 2 + ear) * taps ..][..taps]`, az in 5° steps clockwise from straight ahead
/// (18 = right, 36 = behind, 54 = left), ear 0 = left, 1 = right.
pub struct HrtfSet {
    pub taps: usize,
    pub ir: Vec<f32>,
}

impl HrtfSet {
    #[inline]
    pub fn get(&self, az: usize, ear: usize) -> &[f32] {
        let o = ((az % AZ_STEPS) * 2 + ear) * self.taps;
        &self.ir[o..o + self.taps]
    }
}

/// The set for `rate`, built once per rate and shared.
pub fn for_rate(rate: f32) -> Arc<HrtfSet> {
    static CACHE: Mutex<Vec<(u32, Arc<HrtfSet>)>> = Mutex::new(Vec::new());
    let key = rate.round() as u32;
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, s)) = c.iter().find(|(r, _)| *r == key) {
        return s.clone();
    }
    let s = Arc::new(build(rate));
    c.push((key, s.clone()));
    s
}

/// Raw measured response: azimuth index 0..72 (5° steps), ear 0 = left, 1 = right.
fn raw(az: usize, ear: usize) -> [f32; SRC_TAPS] {
    let mut out = [0f32; SRC_TAPS];
    for (i, o) in out.iter_mut().enumerate() {
        let at = ((az * 2 + ear) * SRC_TAPS + i) * 2;
        *o = i16::from_be_bytes([DATA[at], DATA[at + 1]]) as f32 / 32_768.0;
    }
    out
}

fn build(rate: f32) -> HrtfSet {
    let mut planner = FftPlanner::<f32>::new();
    // 1. Magnitudes of every measured response on a 512-point grid at the data rate.
    const N0: usize = 512;
    let fft0 = planner.plan_fft_forward(N0);
    let half0 = N0 / 2 + 1;
    let mut mags = vec![[0f32; N0 / 2 + 1]; AZ_STEPS * 2];
    for az in 0..AZ_STEPS {
        for ear in 0..2 {
            let r = raw(az, ear);
            let mut buf: Vec<Complex32> = (0..N0)
                .map(|i| Complex32::new(if i < SRC_TAPS { r[i] } else { 0.0 }, 0.0))
                .collect();
            fft0.process(&mut buf);
            for k in 0..half0 {
                mags[az * 2 + ear][k] = buf[k].norm().max(1e-6);
            }
        }
    }
    // 2. Diffuse-field average (power over every direction and both ears), ⅙-octave smoothed.
    let mut avg = vec![0f32; half0];
    for m in &mags {
        for k in 0..half0 {
            avg[k] += m[k] * m[k];
        }
    }
    let smooth: Vec<f32> = (0..half0)
        .map(|k| {
            let lo = ((k as f32) / 2f32.powf(1.0 / 12.0)).floor() as usize;
            let hi = (((k as f32) * 2f32.powf(1.0 / 12.0)).ceil() as usize).min(half0 - 1);
            let (lo, hi) = (lo.min(k), hi.max(k));
            let s: f32 = avg[lo..=hi].iter().sum();
            (s / (hi - lo + 1) as f32 / (AZ_STEPS * 2) as f32)
                .sqrt()
                .max(1e-6)
        })
        .collect();
    let bin_hz0 = SRC_RATE / N0 as f32;
    let flat_below = (200.0 / bin_hz0).round() as usize;
    // Equalised log-magnitude per response, flat (held) below ~200 Hz.
    let logm: Vec<Vec<f32>> = mags
        .iter()
        .map(|m| {
            let mut l: Vec<f32> = (0..half0)
                .map(|k| (m[k] / smooth[k]).clamp(0.03, 6.0).ln())
                .collect();
            // Exaggerate the direction cues above ~1.5 kHz (×1.6 by 3 kHz): with someone
            // else's ears and no head movement, front and back blur together; deeper
            // pinna notches and a darker back separate them (spectral cue enhancement).
            for (k, v) in l.iter_mut().enumerate() {
                let hz = k as f32 * bin_hz0;
                let gain = 1.0 + 0.6 * ((hz - 1_500.0) / 1_500.0).clamp(0.0, 1.0);
                *v = (*v * gain).clamp(-4.6, 1.0); // −40 … +8.7 dB
            }
            let hold = l[flat_below];
            for (k, v) in l.iter_mut().enumerate().take(flat_below) {
                // Glide from 0 dB at DC to the 200 Hz value.
                *v = hold * k as f32 / flat_below as f32;
            }
            l
        })
        .collect();

    // 3. Minimum phase at the device rate (real cepstrum, folded).
    let keep = ((KEEP_TAPS_48K * rate / SRC_RATE).round() as usize).max(32);
    let n = (4 * keep).next_power_of_two().max(512);
    let fwd = planner.plan_fft_forward(n);
    let inv = planner.plan_fft_inverse(n);
    let bin_hz = rate / n as f32;
    let mut ir = vec![0f32; AZ_STEPS * 2 * keep];
    let fade = keep / 4;
    for (idx, l) in logm.iter().enumerate() {
        // Log-magnitude on the target grid (linear interpolation; above 24 kHz: held).
        let mut spec: Vec<Complex32> = (0..n)
            .map(|j| {
                let jj = if j <= n / 2 { j } else { n - j };
                let pos = (jj as f32 * bin_hz / bin_hz0).min((half0 - 1) as f32);
                let i = pos as usize;
                let t = pos - i as f32;
                let v = if i + 1 < half0 {
                    l[i] + (l[i + 1] - l[i]) * t
                } else {
                    l[half0 - 1]
                };
                Complex32::new(v, 0.0)
            })
            .collect();
        inv.process(&mut spec); // real cepstrum (×n)
        for (j, c) in spec.iter_mut().enumerate() {
            let w = if j == 0 || j == n / 2 {
                1.0
            } else if j < n / 2 {
                2.0
            } else {
                0.0
            };
            *c = Complex32::new(c.re * w / n as f32, 0.0);
        }
        fwd.process(&mut spec);
        for c in spec.iter_mut() {
            *c = c.exp();
        }
        inv.process(&mut spec);
        let out = &mut ir[idx * keep..(idx + 1) * keep];
        for (i, o) in out.iter_mut().enumerate() {
            let w = if i + fade >= keep {
                let x = (keep - i) as f32 / fade as f32;
                0.5 - 0.5 * (std::f32::consts::PI * x).cos()
            } else {
                1.0
            };
            *o = spec[i].re / n as f32 * w;
        }
    }
    HrtfSet { taps: keep, ir }
}

#[cfg(test)]
pub(crate) fn response_db(set: &HrtfSet, az: usize, ear: usize, hz: f32, rate: f32) -> f32 {
    let w = std::f32::consts::TAU * hz / rate;
    let (mut re, mut im) = (0f32, 0f32);
    for (k, c) in set.get(az, ear).iter().enumerate() {
        re += c * (w * k as f32).cos();
        im -= c * (w * k as f32).sin();
    }
    10.0 * (re * re + im * im).max(1e-12).log10()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn avg_db(set: &HrtfSet, az: usize, ear: usize, lo: f32, hi: f32) -> f32 {
        let f: Vec<f32> = (0..12)
            .map(|i| lo * (hi / lo).powf(i as f32 / 11.0))
            .collect();
        f.iter()
            .map(|&hz| response_db(set, az, ear, hz, 48_000.0))
            .sum::<f32>()
            / f.len() as f32
    }

    #[test]
    fn measured_head_cues_are_there() {
        let set = build(48_000.0);
        // Ahead and behind: both ears alike.
        for az in [0, 36] {
            let d = avg_db(&set, az, 0, 300.0, 15_000.0) - avg_db(&set, az, 1, 300.0, 15_000.0);
            assert!(d.abs() < 0.5, "az {az}: {d}");
        }
        // At the side: almost no level difference in the bass, a big one in the highs.
        let ild = |lo, hi| avg_db(&set, 18, 1, lo, hi) - avg_db(&set, 18, 0, lo, hi);
        assert!(ild(150.0, 300.0) < 3.0, "bass ILD {}", ild(150.0, 300.0));
        assert!(
            ild(800.0, 1_500.0) > 3.0,
            "1 kHz ILD {}",
            ild(800.0, 1_500.0)
        );
        assert!(
            ild(6_000.0, 14_000.0) > 12.0,
            "HF ILD {}",
            ild(6_000.0, 14_000.0)
        );
        // Behind is darker than ahead at the very top (the pinna's front/back cue).
        let top = |az| avg_db(&set, az, 0, 9_500.0, 16_000.0);
        assert!(top(36) < top(0) - 4.0, "front {} back {}", top(0), top(36));
        // Diffuse-field equalised: averaged over every direction, the tone is flat-ish.
        for hz in [500.0f32, 1_000.0, 3_000.0, 6_000.0] {
            let p: f32 = (0..AZ_STEPS)
                .flat_map(|az| (0..2).map(move |e| (az, e)))
                .map(|(az, e)| 10f32.powf(response_db(&set, az, e, hz, 48_000.0) / 10.0))
                .sum::<f32>()
                / (AZ_STEPS * 2) as f32;
            let db = 10.0 * p.log10();
            assert!(db.abs() < 2.5, "{hz} Hz diffuse {db}");
        }
    }

    #[test]
    fn builds_at_every_rate() {
        for r in [44_100.0f32, 48_000.0, 96_000.0, 192_000.0] {
            let s = build(r);
            assert!(s.ir.iter().all(|v| v.is_finite()));
            assert_eq!(s.taps, (KEEP_TAPS_48K * r / SRC_RATE).round() as usize);
        }
    }
}
