//! Advanced (parametric) EQ — free.
//!
//! Up to [`MAX_PEQ_BANDS`] bands, each a bell, low/high shelf, low/high cut (12, 24 or
//! 48 dB/oct) or notch. Coefficients are RBJ biquads from [`crate::biquad`], the same
//! filters the graphic EQ runs. Cut slopes above 12 dB/oct cascade Butterworth sections
//! (correct Q per stage), so a 48 dB/oct cut is a true 8th-order Butterworth; the band's Q
//! sets the resonance of the last stage.

use crate::biquad::Biquad;
use serde::{Deserialize, Serialize};

pub const MAX_PEQ_BANDS: usize = 8;
/// Biquad stages per band at most (48 dB/oct cut = 4 sections).
pub const MAX_STAGES_PER_BAND: usize = 4;
pub const MAX_PEQ_STAGES: usize = MAX_PEQ_BANDS * MAX_STAGES_PER_BAND;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum PeqKind {
    #[default]
    Bell,
    LowShelf,
    HighShelf,
    LowCut,
    HighCut,
    Notch,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeqBand {
    pub enabled: bool,
    pub kind: PeqKind,
    pub freq: f32,
    /// dB (bell / shelves only).
    pub gain: f32,
    pub q: f32,
    /// dB/oct for cuts: 12, 24 or 48.
    #[serde(default = "default_slope")]
    pub slope: u8,
}

fn default_slope() -> u8 {
    12
}

impl Default for PeqBand {
    fn default() -> Self {
        Self {
            enabled: false,
            kind: PeqKind::Bell,
            freq: 1000.0,
            gain: 0.0,
            q: 1.0,
            slope: 12,
        }
    }
}

impl PeqBand {
    /// Does this band change the signal at all?
    pub fn audible(&self) -> bool {
        self.enabled
            && match self.kind {
                PeqKind::Bell | PeqKind::LowShelf | PeqKind::HighShelf => self.gain.abs() > 1e-3,
                PeqKind::LowCut | PeqKind::HighCut | PeqKind::Notch => true,
            }
    }

    /// Write this band's biquad sections for sample rate `fs` into `out`; returns how
    /// many (0 when inaudible). Allocation-free: runs on the audio thread.
    pub fn sections(&self, fs: f32, out: &mut [Biquad; MAX_STAGES_PER_BAND]) -> usize {
        if !self.audible() {
            return 0;
        }
        // Keep everything strictly below Nyquist and in a sane Q range.
        let f = self.freq.clamp(10.0, fs * 0.49);
        let q = self.q.clamp(0.025, 40.0);
        match self.kind {
            PeqKind::Bell => out[0] = Biquad::peaking(f, q, self.gain, fs),
            PeqKind::LowShelf => {
                out[0] = Biquad::low_shelf(f, shelf_q(q, self.gain), self.gain, fs)
            }
            PeqKind::HighShelf => {
                out[0] = Biquad::high_shelf(f, shelf_q(q, self.gain), self.gain, fs)
            }
            PeqKind::Notch => out[0] = Biquad::notch(f, q, fs),
            PeqKind::LowCut | PeqKind::HighCut => {
                let qs = butterworth_qs(self.slope);
                let last = qs.len() - 1;
                for (i, &bq) in qs.iter().enumerate() {
                    // Q scales the resonance of the final section (0.7071 = no bump).
                    let sq = if i == last { bq * q / std::f32::consts::FRAC_1_SQRT_2 } else { bq };
                    out[i] = if self.kind == PeqKind::LowCut {
                        Biquad::high_pass(f, sq, fs)
                    } else {
                        Biquad::low_pass(f, sq, fs)
                    };
                }
                return qs.len();
            }
        }
        1
    }
}

/// The largest shelf "Q" (slope) that is valid for `gain_db`.
///
/// The RBJ shelf takes `sqrt((A + 1/A)(1/Q − 1) + 2)`. Past this Q the radicand goes
/// negative and the coefficients become NaN — which silences the output and poisons the
/// filter state (it was reachable by cranking a big shelf's Q). The cap sits just below
/// the limit, where the shelf is at its steepest with a small resonant bump.
pub fn shelf_q(q: f32, gain_db: f32) -> f32 {
    let a = 10f32.powf(gain_db / 40.0);
    let s = a + 1.0 / a; // ≥ 2
    let q_max = if s > 2.0 + 1e-6 { 0.98 / (1.0 - 2.0 / s) } else { 4.0 };
    q.min(q_max).min(4.0)
}

/// Per-section Q values for an even-order Butterworth filter, lowest Q first.
fn butterworth_qs(slope: u8) -> &'static [f32] {
    match slope {
        48 => &[0.509_795_6, 0.601_344_9, 0.899_976_2, 2.562_915_4],
        24 => &[0.541_196_1, 1.306_563],
        _ => &[std::f32::consts::FRAC_1_SQRT_2],
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeqParams {
    pub enabled: bool,
    pub preamp: f32,
    pub bands: Vec<PeqBand>,
}

impl Default for PeqParams {
    fn default() -> Self {
        Self {
            enabled: true,
            preamp: 0.0,
            bands: Vec::new(),
        }
    }
}

impl PeqParams {
    pub fn active(&self) -> bool {
        self.enabled && (self.preamp != 0.0 || self.bands.iter().any(PeqBand::audible))
    }

    /// Build the cascade into a fixed array (no allocation on the audio thread).
    pub fn build(&self, fs: f32) -> ([Biquad; MAX_PEQ_STAGES], usize) {
        let mut tmp = [Biquad::default(); MAX_STAGES_PER_BAND];
        let mut out = [Biquad::default(); MAX_PEQ_STAGES];
        let mut n = 0;
        for b in self.bands.iter().take(MAX_PEQ_BANDS) {
            let k = b.sections(fs, &mut tmp);
            for s in &tmp[..k] {
                // Never hand the audio thread a filter that produces NaN/inf.
                if !s.is_finite() {
                    continue;
                }
                if n < MAX_PEQ_STAGES {
                    out[n] = *s;
                    n += 1;
                }
            }
        }
        (out, n)
    }

    /// Combined magnitude response (dB, including preamp) at `freqs` — the same
    /// coefficients the audio path runs, for tests and tooling.
    pub fn response_db(&self, freqs: &[f32], fs: f32) -> Vec<f32> {
        let (c, n) = self.build(fs);
        freqs
            .iter()
            .map(|&f| self.preamp + c[..n].iter().map(|b| b.magnitude_db(f, fs)).sum::<f32>())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn band(kind: PeqKind, freq: f32, gain: f32, q: f32, slope: u8) -> PeqBand {
        PeqBand { enabled: true, kind, freq, gain, q, slope }
    }

    #[test]
    fn a_bell_peaks_at_its_gain_and_frequency() {
        let p = PeqParams {
            enabled: true,
            preamp: 0.0,
            bands: vec![band(PeqKind::Bell, 1000.0, 6.0, 1.0, 12)],
        };
        let r = p.response_db(&[1000.0, 100.0, 10_000.0], 48_000.0);
        assert!((r[0] - 6.0).abs() < 0.01, "{r:?}");
        assert!(r[1].abs() < 0.5 && r[2].abs() < 0.5, "{r:?}");
    }

    #[test]
    fn cut_slopes_are_butterworth() {
        // Butterworth: -3.01 dB at the corner, and the slope an octave below ≈ order × 6 dB.
        for (slope, octave_down) in [(12u8, 12.3f32), (24, 24.1), (48, 48.2)] {
            let p = PeqParams {
                enabled: true,
                preamp: 0.0,
                bands: vec![band(PeqKind::LowCut, 1000.0, 0.0, std::f32::consts::FRAC_1_SQRT_2, slope)],
            };
            let r = p.response_db(&[1000.0, 250.0, 10_000.0], 96_000.0);
            assert!((r[0] + 3.01).abs() < 0.15, "{slope}: corner {}", r[0]);
            // Two octaves below: about 2 × slope.
            assert!((r[1] + 2.0 * octave_down).abs() < 2.0, "{slope}: {} at 250 Hz", r[1]);
            assert!(r[2].abs() < 0.1, "{slope}: passband {}", r[2]);
        }
    }

    #[test]
    fn cranked_shelves_never_produce_nan() {
        for kind in [PeqKind::LowShelf, PeqKind::HighShelf] {
            for gain in [-24.0f32, -18.0, -6.0, 6.0, 18.0, 24.0] {
                for q in [0.1f32, 0.71, 2.0, 4.0, 10.0, 40.0] {
                    let p = PeqParams {
                        enabled: true,
                        preamp: 0.0,
                        bands: vec![band(kind, 200.0, gain, q, 12)],
                    };
                    let (c, n) = p.build(48_000.0);
                    assert_eq!(n, 1, "{kind:?} {gain} dB Q {q} was dropped");
                    assert!(c[0].is_finite(), "{kind:?} {gain} dB Q {q}");
                    let r = p.response_db(&[20.0, 200.0, 2000.0, 20_000.0], 48_000.0);
                    assert!(r.iter().all(|v| v.is_finite()), "{kind:?} {gain} {q}: {r:?}");
                }
            }
        }
    }

    #[test]
    fn disabled_or_flat_bands_bypass() {
        let mut p = PeqParams {
            enabled: true,
            preamp: 0.0,
            bands: vec![band(PeqKind::Bell, 1000.0, 0.0, 1.0, 12)],
        };
        assert!(!p.active());
        p.bands[0].gain = 3.0;
        assert!(p.active());
        p.enabled = false;
        assert!(!p.active());
    }
}
