#![allow(clippy::field_reassign_with_default)]

use super::*;

const RATE: u32 = 44_100;

fn sine(i: usize, hz: f32, amp: f32, rate: u32) -> f32 {
    (i as f32 * hz * std::f32::consts::TAU / rate as f32).sin() * amp
}

/// Deterministic pseudo-noise in [-amp, amp].
fn noise(state: &mut u32, amp: f32) -> f32 {
    *state ^= *state << 13;
    *state ^= *state >> 17;
    *state ^= *state << 5;
    (*state as f32 / u32::MAX as f32 * 2.0 - 1.0) * amp
}

fn run(chain: &mut Chain, s: &FxSettings, input: &mut [f32; 2]) -> [f32; 2] {
    chain.pre(input, s);
    chain.post(input, s);
    *input
}

#[test]
fn with_every_effect_off_the_signal_is_untouched() {
    let s = FxSettings::default();
    assert!(!s.audible());
    let mut chain = Chain::prepare(RATE, 2);
    let mut st = 7u32;
    for _ in 0..RATE {
        let x = [noise(&mut st, 0.9), noise(&mut st, 0.9)];
        let mut f = x;
        run(&mut chain, &s, &mut f);
        assert_eq!(f, x, "bit-identical bypass");
    }
}

/// Largest step between consecutive output samples.
fn max_step(out: &[f32]) -> f32 {
    out.windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .fold(0.0, f32::max)
}

fn render(chain: &mut Chain, settings: &mut dyn FnMut(usize) -> FxSettings, n: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let s = settings(i);
        let x = sine(i, 220.0, 0.4, RATE);
        let mut f = [x, x];
        run(chain, &s, &mut f);
        out.push(f[0]);
    }
    out
}

#[test]
fn toggling_any_effect_never_clicks() {
    // A clean 220 Hz sine steps at most ~0.0125 per sample; a click would be far larger.
    let natural = 2.0 * std::f32::consts::PI * 220.0 / RATE as f32 * 0.4;
    let variants: [fn(&mut FxSettings); 7] = [
        |s| {
            s.filter.enabled = true;
            s.filter.low_cut = 800.0;
            s.filter.resonance = 2.0;
        },
        |s| {
            s.compressor.enabled = true;
            s.compressor.amount = 1.0;
        },
        |s| {
            s.saturation.enabled = true;
            s.saturation.drive = 20.0;
        },
        |s| {
            s.width.enabled = true;
            s.width.width = 0.0;
        },
        |s| s.delay.enabled = true,
        |s| {
            s.reverb.enabled = true;
            s.reverb.mix = 1.0;
        },
        |s| s.pan.enabled = true,
    ];
    for (k, v) in variants.iter().enumerate() {
        let mut chain = Chain::prepare(RATE, 2);
        let mut on = FxSettings::default();
        v(&mut on);
        let off = FxSettings::default();
        let n = RATE as usize;
        let out = render(
            &mut chain,
            &mut |i| {
                if (n / 4..n * 3 / 4).contains(&i) {
                    on
                } else {
                    off
                }
            },
            n,
        );
        let step = max_step(&out);
        assert!(
            step < natural * 4.0,
            "effect {k}: step {step} vs natural {natural}"
        );
    }
}

#[test]
fn switching_between_whole_profiles_glides() {
    let natural = 2.0 * std::f32::consts::PI * 220.0 / RATE as f32 * 0.4;
    let mut a = FxSettings::default();
    a.reverb.enabled = true;
    a.reverb.size = 0.2;
    a.filter.enabled = true;
    a.filter.high_cut = 3_000.0;
    let mut b = FxSettings::default();
    b.saturation.enabled = true;
    b.saturation.drive = 12.0;
    b.width.enabled = true;
    b.reverb.enabled = true;
    b.reverb.size = 0.9;
    b.reverb.decay = 6.0;
    b.output_db = -4.0;
    let mut chain = Chain::prepare(RATE, 2);
    let n = RATE as usize * 2;
    let out = render(&mut chain, &mut |i| if i < n / 2 { a } else { b }, n);
    let step = max_step(&out[n / 2 - 100..n / 2 + RATE as usize / 2]);
    assert!(step < natural * 4.0, "step {step}");
}

#[test]
fn extreme_settings_stay_finite_and_under_the_ceiling_at_any_rate() {
    for rate in [44_100u32, 96_000, 192_000] {
        let mut s = FxSettings::default();
        s.filter = FilterFx {
            enabled: true,
            low_cut: 2_000.0,
            high_cut: 1_000.0,
            resonance: 4.0,
        };
        s.compressor = CompressorFx {
            enabled: true,
            amount: 1.0,
            ratio: 10.0,
            attack_ms: 0.5,
            release_ms: 20.0,
        };
        s.saturation = SaturationFx {
            enabled: true,
            drive: 24.0,
            tone: 1.0,
            mix: 1.0,
        };
        s.width = WidthFx {
            enabled: true,
            width: 2.0,
        };
        s.delay = DelayFx {
            enabled: true,
            time_ms: 20.0,
            feedback: 0.9,
            mix: 1.0,
            tone: 0.0,
        };
        s.reverb = ReverbFx {
            enabled: true,
            size: 1.0,
            decay: 12.0,
            damping: 0.0,
            mix: 1.0,
            pre_delay_ms: 250.0,
            width: 1.0,
        };
        s.output_db = 6.0;
        let s = s.sanitized();
        let mut chain = Chain::prepare(rate, 2);
        let mut st = 99u32;
        for _ in 0..rate as usize * 3 {
            let mut f = [noise(&mut st, 1.0), noise(&mut st, 1.0)];
            chain.pre(&mut f, &s);
            chain.post(&mut f, &s);
            assert!(f.iter().all(|x| x.is_finite()), "rate {rate}");
            assert!(f.iter().all(|x| x.abs() <= 0.8915), "rate {rate}: {f:?}");
        }
    }
}

#[test]
fn garbage_settings_are_sanitized() {
    let mut s = FxSettings::default();
    s.speed = f32::NAN;
    s.reverb.decay = 1e9;
    s.delay.feedback = 5.0;
    let s = s.sanitized();
    assert_eq!(s.speed, 1.0);
    assert_eq!(s.reverb.decay, 12.0);
    assert_eq!(s.delay.feedback, 0.9);
}

fn reverb_only(decay: f32, pre_ms: f32) -> FxSettings {
    let mut s = FxSettings::default();
    s.keep_loudness = false;
    s.reverb = ReverbFx {
        enabled: true,
        size: 0.5,
        decay,
        damping: 0.0,
        mix: 1.0,
        pre_delay_ms: pre_ms,
        width: 1.0,
    };
    s
}

/// Energy envelope of the reverb's impulse response, in 10 ms windows (dB).
fn impulse_envelope(s: &FxSettings, secs: f32) -> Vec<f32> {
    let mut chain = Chain::prepare(RATE, 2);
    // Let the gates and glides settle on silence first.
    for _ in 0..RATE / 2 {
        let mut f = [0.0, 0.0];
        run(&mut chain, s, &mut f);
    }
    let n = (RATE as f32 * secs) as usize;
    let win = (RATE / 100) as usize;
    let mut env = Vec::new();
    let mut acc = 0.0f64;
    for i in 0..n {
        let x = if i == 0 { 0.5 } else { 0.0 };
        let mut f = [x, x];
        run(&mut chain, s, &mut f);
        acc += (f[0] as f64).powi(2) + (f[1] as f64).powi(2);
        if (i + 1) % win == 0 {
            env.push(10.0 * (acc.max(1e-30)).log10() as f32);
            acc = 0.0;
        }
    }
    env
}

#[test]
fn reverb_decay_matches_the_setting() {
    for decay in [1.0f32, 3.0] {
        let env = impulse_envelope(&reverb_only(decay, 0.0), decay * 1.5);
        // Fit the slope between −5 dB and −35 dB below the peak (T30), extrapolate to 60.
        let peak = env.iter().cloned().fold(f32::MIN, f32::max);
        let at = env.iter().position(|&e| e == peak).unwrap();
        let first = at + env[at..].iter().position(|&e| e < peak - 5.0).unwrap();
        let last = at + env[at..].iter().position(|&e| e < peak - 35.0).unwrap();
        let t30 = (last - first) as f32 * 0.01;
        let rt60 = t30 * 2.0;
        let err = (rt60 - decay).abs() / decay;
        assert!(err < 0.15, "decay {decay}: measured {rt60}");
    }
}

#[test]
fn pre_delay_shifts_the_onset() {
    let onset = |pre: f32| {
        let mut chain = Chain::prepare(RATE, 2);
        let s = reverb_only(1.0, pre);
        for _ in 0..RATE * 2 {
            let mut f = [0.0, 0.0];
            run(&mut chain, &s, &mut f);
        }
        (0..RATE as usize)
            .position(|i| {
                let x = if i == 0 { 0.5 } else { 0.0 };
                let mut f = [x, x];
                run(&mut chain, &s, &mut f);
                // The dry impulse is fully mixed out (mix = 1): anything here is the reverb.
                // (Everything is 2 ms late: the limiter's look-ahead.)
                i > (0.002 * RATE as f32) as usize && f[0].abs() > 1e-6
            })
            .unwrap()
    };
    let shift = onset(100.0) as f32 - onset(0.0) as f32;
    let want = 0.1 * RATE as f32;
    assert!((shift - want).abs() < 3.0, "shift {shift} vs {want}");
}

#[test]
fn level_match_makes_saturation_act_the_same_on_quiet_and_loud_masters() {
    let mut s = FxSettings::default();
    s.keep_loudness = false;
    s.saturation.enabled = true;
    s.saturation.drive = 18.0;
    s.saturation.tone = 0.0;
    // Squash relative to input (output / input peak) for a −6 dB and a −26 dB master.
    let squash = |amp: f32, lufs: f32| {
        let mut chain = Chain::prepare(RATE, 2);
        chain.set_track_loudness(Some(lufs));
        let mut peak_in = 0.0f32;
        let mut peak_out = 0.0f32;
        for i in 0..RATE as usize * 2 {
            let x = sine(i, 110.0, amp, RATE);
            let mut f = [x, x];
            run(&mut chain, &s, &mut f);
            if i > RATE as usize {
                peak_in = peak_in.max(x.abs());
                peak_out = peak_out.max(f[0].abs());
            }
        }
        peak_out / peak_in
    };
    let loud = squash(0.7, -6.0);
    let quiet = squash(0.07, -26.0);
    assert!(
        (loud - quiet).abs() / loud < 0.05,
        "loud {loud} vs quiet {quiet}"
    );
}

#[test]
fn keep_loudness_holds_the_level_without_pushing_into_the_limiter() {
    let measure = |keep: bool| {
        let mut s = FxSettings::default();
        s.keep_loudness = keep;
        s.compressor.enabled = true;
        s.compressor.amount = 1.0;
        s.saturation.enabled = true;
        s.saturation.drive = 20.0;
        s.filter.enabled = true;
        s.filter.high_cut = 2_500.0;
        let mut chain = Chain::prepare(RATE, 2);
        let mut st = 3u32;
        let mut lin = crate::meters::OfflineLoudness::new(RATE, 2);
        let mut lout = crate::meters::OfflineLoudness::new(RATE, 2);
        for i in 0..RATE as usize * 12 {
            let x = noise(&mut st, 0.2);
            let mut f = [x, x];
            run(&mut chain, &s, &mut f);
            if i > RATE as usize * 6 {
                lin.push(&[x, x]);
                lout.push(&f);
            }
        }
        (lin.finish().lufs.unwrap(), lout.finish().lufs.unwrap())
    };
    let (input, off) = measure(false);
    let (_, on) = measure(true);
    // It makes up lost level…
    assert!(on > off + 2.0, "off {off} LUFS, on {on} LUFS");
    // …but never ends up louder than the original.
    assert!(on < input + 0.5, "in {input} LUFS, out {on} LUFS");
}

#[test]
fn the_limiter_holds_peaks_at_minus_one_dbfs() {
    let mut s = FxSettings::default();
    s.output_db = 6.0;
    s.keep_loudness = false;
    let mut chain = Chain::prepare(RATE, 2);
    for i in 0..RATE as usize {
        let x = sine(i, 440.0, 0.95, RATE);
        let mut f = [x, x];
        run(&mut chain, &s, &mut f);
        assert!(f[0].abs() <= 0.8915, "{}", f[0]);
    }
}

#[test]
fn a_profile_with_eq_headroom_plays_as_loud_as_the_original() {
    // The engine's EQ sits between `pre` and `post`; a profile's preamp takes 8 dB off
    // (a +8 dB bass lift's headroom). Keep loudness must hand all of it back, cleanly.
    let mut s = FxSettings::default();
    s.width.enabled = true;
    s.width.width = 0.9;
    let mut chain = Chain::prepare(RATE, 2);
    let mut st = 11u32;
    let mut lin = crate::meters::OfflineLoudness::new(RATE, 2);
    let mut lout = crate::meters::OfflineLoudness::new(RATE, 2);
    let mut peak = 0.0f32;
    for i in 0..RATE as usize * 14 {
        let x = noise(&mut st, 0.25);
        let mut f = [x, x];
        chain.pre(&mut f, &s);
        f.iter_mut().for_each(|v| *v *= db(-8.0));
        chain.post(&mut f, &s);
        if i > RATE as usize * 8 {
            lin.push(&[x, x]);
            lout.push(&f);
            peak = peak.max(f[0].abs());
        }
    }
    let (i, o) = (lin.finish().lufs.unwrap(), lout.finish().lufs.unwrap());
    assert!((o - i).abs() < 1.0, "in {i} LUFS, out {o} LUFS");
    assert!(peak <= 0.8915, "peak {peak}");
}

#[test]
fn eight_d_carries_the_sound_all_the_way_round() {
    {
        // Noise through one full orbit (4 s): the louder ear swaps sides, both ways, by a lot,
        // and nothing blows up.
        let mut s = FxSettings::default();
        s.keep_loudness = false;
        s.pan = PanFx {
            enabled: true,
            rate: 0.25,
            depth: 1.0,
        };
        let mut chain = Chain::prepare(RATE, 2);
        let mut st = 3u32;
        let win = RATE as usize / 20;
        let (mut lo, mut hi) = (f32::MAX, f32::MIN);
        for w in 0..80 {
            let (mut l, mut r) = (1e-12f32, 1e-12f32);
            for _ in 0..win {
                let x = noise(&mut st, 0.3);
                let mut f = [x, x];
                run(&mut chain, &s, &mut f);
                assert!(f[0].is_finite() && f[1].is_finite() && f[0].abs() < 2.0);
                l += f[0] * f[0];
                r += f[1] * f[1];
            }
            if w >= 2 {
                let db = 10.0 * (r / l).log10();
                lo = lo.min(db);
                hi = hi.max(db);
            }
        }
        assert!(hi > 6.0 && lo < -6.0, "R/L swing {lo}..{hi} dB");
    }
}

#[test]
fn vinyl_crackles_over_silence_and_stays_under_the_ceiling() {
    let mut s = FxSettings::default();
    s.keep_loudness = false;
    s.vinyl = VinylFx {
        enabled: true,
        crackle: 1.0,
        noise: 1.0,
        wow: 1.0,
    };
    let mut chain = Chain::prepare(RATE, 2);
    let (mut peak, mut energy) = (0f32, 0f32);
    for i in 0..RATE as usize * 3 {
        let x = if i < RATE as usize {
            0.0
        } else {
            sine(i, 220.0, 0.95, RATE)
        };
        let mut f = [x, x];
        run(&mut chain, &s, &mut f);
        assert!(f[0].is_finite() && f[1].is_finite());
        peak = peak.max(f[0].abs()).max(f[1].abs());
        if i < RATE as usize {
            energy += f[0] * f[0];
        }
    }
    assert!(
        energy > 1e-4,
        "the surface is heard over silence ({energy})"
    );
    assert!(peak <= 0.892, "peak {peak}");
}

#[test]
fn eight_d_sounds_clearly_different_in_front_and_behind() {
    // Highs (first difference of noise) in front vs behind, both ears together.
    {
        let need = 6.0f32;
        let mut s = FxSettings::default();
        s.keep_loudness = false;
        s.pan = PanFx {
            enabled: true,
            rate: 0.25,
            depth: 1.0,
        };
        let mut chain = Chain::prepare(RATE, 2);
        let mut st = 11u32;
        let (mut front, mut back) = (1e-12f32, 1e-12f32);
        let mut prev = [0f32; 2];
        for i in 0..RATE as usize * 8 {
            let x = noise(&mut st, 0.3);
            let mut f = [x, x];
            run(&mut chain, &s, &mut f);
            let hf = (f[0] - prev[0]).powi(2) + (f[1] - prev[1]).powi(2);
            prev = f;
            let az = (i as f32 / RATE as f32 * 0.25 * 360.0) % 360.0;
            if i > RATE as usize * 4 {
                if !(15.0..345.0).contains(&az) {
                    front += hf;
                } else if (165.0..195.0).contains(&az) {
                    back += hf;
                }
            }
        }
        let db = 10.0 * (front / back).log10();
        assert!(db > need, "front {db} dB brighter than behind");
    }
}
