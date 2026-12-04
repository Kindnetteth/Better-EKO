//! Export a song with a sound applied: an offline render through the same EQ, Slowed and
//! effects code the player runs, then WAV and/or MP3 files.
//!
//! The render runs on its own thread, as fast as the CPU allows, entirely apart from the
//! playback session (its own decoder, filters and effect state), so the music never stops.
//! After the song ends it keeps rendering silence through the chain until the reverb and
//! echo tails have died away, so the file never cuts off mid-tail.

use crate::biquad::Biquad;
use crate::engine::{hermite, open_source, remix, Source};
use crate::fx::{Chain, FxSettings};
use crate::meters::OfflineLoudness;
use crate::peq::{PeqParams, MAX_PEQ_STAGES};
use std::sync::atomic::{AtomicBool, Ordering};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::errors::Error as SymError;

/// Exports are always stereo (reverb and width make even a mono source stereo).
pub const CH: usize = 2;
/// The tail is over once the output has stayed below this (−80 dBFS) for [`QUIET_SECS`].
const QUIET: f32 = 1e-4;
const QUIET_SECS: f32 = 0.5;
/// Longest tail rendered after the song's last sample, whatever the settings.
const MAX_TAIL_SECS: f32 = 30.0;
/// Silence run through the chain before the song so every glide has settled.
const PREROLL_SECS: f32 = 1.0;
/// A short fade on the very last samples of the tail (it's already below −80 dBFS).
const END_FADE_SECS: f32 = 0.02;

pub struct Decoded {
    /// Stereo interleaved.
    pub samples: Vec<f32>,
    pub rate: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ExportError {
    Cancelled,
    Failed(String),
}

impl std::fmt::Display for ExportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => f.write_str("Cancelled"),
            Self::Failed(m) => f.write_str(m),
        }
    }
}

fn check(cancel: &AtomicBool) -> Result<(), ExportError> {
    if cancel.load(Ordering::Relaxed) {
        Err(ExportError::Cancelled)
    } else {
        Ok(())
    }
}

/// Decode a whole song to stereo PCM at its own sample rate. `progress` gets 0‥1.
pub fn decode(
    src: Source,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(f32),
) -> Result<Decoded, ExportError> {
    let o = open_source(src).ok_or_else(|| ExportError::Failed("Couldn't open the song".into()))?;
    let (mut format, mut decoder) = (o.format, o.decoder);
    let total = o.n_frames.unwrap_or(0) as f32;
    let mut out: Vec<f32> = Vec::with_capacity(o.n_frames.unwrap_or(0) as usize * CH + CH * 4096);
    let mut sb: Option<SampleBuffer<f32>> = None;
    let mut n = 0usize;
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(_)) => break,
            Err(SymError::ResetRequired) => break,
            Err(_) => break,
        };
        if packet.track_id() != o.track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(d) => {
                let spec = *d.spec();
                let ch = spec.channels.count().max(1);
                let buf = match &mut sb {
                    Some(b) if b.capacity() >= d.capacity() * ch => b,
                    _ => {
                        sb = Some(SampleBuffer::<f32>::new(d.capacity() as u64, spec));
                        sb.as_mut().unwrap()
                    }
                };
                buf.copy_interleaved_ref(d);
                let s = buf.samples();
                if ch == CH {
                    out.extend_from_slice(s);
                } else if ch > CH {
                    // Surround: fold down to the front pair.
                    for f in s.chunks_exact(ch) {
                        out.extend_from_slice(&f[..CH]);
                    }
                } else {
                    out.extend_from_slice(&remix(s, ch, CH));
                }
            }
            Err(SymError::DecodeError(_)) => continue,
            Err(_) => break,
        }
        n += 1;
        if n.is_multiple_of(64) {
            check(cancel)?;
            if total > 0.0 {
                progress(((out.len() / CH) as f32 / total).min(1.0));
            }
        }
    }
    if out.is_empty() {
        return Err(ExportError::Failed("The song has no audio".into()));
    }
    progress(1.0);
    Ok(Decoded {
        samples: out,
        rate: o.file_rate,
    })
}

/// Integrated loudness of stereo PCM (LUFS), for the chain's level matching.
pub fn loudness(samples: &[f32], rate: u32) -> Option<f32> {
    let mut m = OfflineLoudness::new(rate, CH);
    m.push(samples);
    m.finish().lufs.map(|v| v as f32)
}

/// Run stereo PCM through the EQ, Slowed and the effects chain exactly as playback does,
/// and keep going after the end until the tail has died away. `progress` gets 0‥1.
pub fn render(
    input: &[f32],
    rate: u32,
    eq: Option<&PeqParams>,
    fx: &FxSettings,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(f32),
) -> Result<Vec<f32>, ExportError> {
    let fx = (*fx).sanitized();
    let fs = rate.max(1) as f32;
    let n_in = input.len() / CH;
    let get = |i: isize, c: usize| -> f32 {
        if i < 0 || i as usize >= n_in {
            0.0
        } else {
            input[i as usize * CH + c]
        }
    };

    // EQ: the same cascade the engine builds.
    let (coeffs, n_eq, pre) = match eq.filter(|e| e.active()) {
        Some(e) => {
            let (c, n) = e.build(fs);
            (c, n, 10f32.powf(e.preamp / 20.0))
        }
        None => ([Biquad::default(); MAX_PEQ_STAGES], 0, 1.0),
    };
    let mut z = [[(0.0f32, 0.0f32); CH]; MAX_PEQ_STAGES];

    let use_fx = fx.audible();
    let mut chain = Chain::prepare(rate, CH);
    chain.set_track_loudness(loudness(input, rate));

    let mut frame = [0.0f32; CH];
    let process = |x: &mut [f32; CH], chain: &mut Chain, z: &mut [[(f32, f32); CH]]| {
        if use_fx {
            chain.pre(x, &fx);
        }
        if n_eq > 0 {
            for (c, v) in x.iter_mut().enumerate() {
                let mut y = *v * pre;
                for (b, coef) in coeffs.iter().enumerate().take(n_eq) {
                    y = coef.process(&mut z[b][c], y);
                }
                *v = y;
            }
        }
        if use_fx {
            chain.post(x, &fx);
        }
        if x.iter().any(|v| !v.is_finite()) {
            *x = [0.0; CH];
        }
    };

    // Pre-roll: let every glide in the chain reach the settings, then clear the state.
    if use_fx {
        for _ in 0..(PREROLL_SECS * fs) as usize {
            frame = [0.0; CH];
            process(&mut frame, &mut chain, &mut z);
        }
        chain.reset();
        z = [[(0.0, 0.0); CH]; MAX_PEQ_STAGES];
    }

    let speed = fx.speed as f64;
    let est = (n_in as f64 / speed) as usize;
    let mut out: Vec<f32> = Vec::with_capacity((est + (4.0 * fs) as usize) * CH);
    let max_tail = (MAX_TAIL_SECS * fs) as usize;
    let quiet_need = (QUIET_SECS * fs) as usize;
    let (mut quiet, mut tail, mut last_loud) = (0usize, 0usize, 0usize);
    let mut fpos = 0.0f64;
    let mut k = 0usize;
    loop {
        let in_tail = fpos >= n_in as f64;
        if in_tail {
            if tail >= max_tail || quiet >= quiet_need {
                break;
            }
            tail += 1;
            frame = [0.0; CH];
        } else if speed == 1.0 {
            let i = fpos as usize;
            frame.copy_from_slice(&input[i * CH..i * CH + CH]);
        } else {
            let i = fpos.floor() as isize;
            let t = (fpos - fpos.floor()) as f32;
            for (c, v) in frame.iter_mut().enumerate() {
                *v = hermite(get(i - 1, c), get(i, c), get(i + 1, c), get(i + 2, c), t);
            }
        }
        process(&mut frame, &mut chain, &mut z);
        out.extend_from_slice(&frame);
        if in_tail {
            if frame.iter().any(|v| v.abs() >= QUIET) {
                quiet = 0;
                last_loud = out.len() / CH;
            } else {
                quiet += 1;
            }
        } else {
            last_loud = out.len() / CH;
        }
        fpos += speed;
        k += 1;
        if k.is_multiple_of(65_536) {
            check(cancel)?;
            progress((out.len() / CH) as f32 / est.max(1) as f32 * 0.97);
        }
    }
    // Drop the silent end of the tail and ease the last few milliseconds out.
    out.truncate(last_loud * CH);
    // The limiter's look-ahead delays everything a little: start the file on time.
    if use_fx {
        let lat = chain.latency().min(out.len() / CH);
        out.drain(..lat * CH);
    }
    let last_loud = out.len() / CH;
    let fade = ((END_FADE_SECS * fs) as usize).min(last_loud.saturating_sub(n_in.min(last_loud)));
    let len = out.len() / CH;
    for i in 0..fade {
        let g = i as f32 / fade as f32;
        let f = len - 1 - i;
        for c in 0..CH {
            out[f * CH + c] *= g;
        }
    }
    progress(1.0);
    Ok(out)
}

// ── WAV ─────────────────────────────────────────────────────────────────────────────

/// 24-bit PCM stereo WAV.
pub fn encode_wav(samples: &[f32], rate: u32) -> Vec<u8> {
    let bytes = samples.len() * 3;
    let mut w = Vec::with_capacity(44 + bytes);
    let u32le = |w: &mut Vec<u8>, v: u32| w.extend_from_slice(&v.to_le_bytes());
    let u16le = |w: &mut Vec<u8>, v: u16| w.extend_from_slice(&v.to_le_bytes());
    w.extend_from_slice(b"RIFF");
    u32le(&mut w, (36 + bytes) as u32);
    w.extend_from_slice(b"WAVEfmt ");
    u32le(&mut w, 16);
    u16le(&mut w, 1); // PCM
    u16le(&mut w, CH as u16);
    u32le(&mut w, rate);
    u32le(&mut w, rate * CH as u32 * 3);
    u16le(&mut w, (CH * 3) as u16);
    u16le(&mut w, 24);
    w.extend_from_slice(b"data");
    u32le(&mut w, bytes as u32);
    for &s in samples {
        let v = (s.clamp(-1.0, 1.0) * 8_388_607.0).round() as i32;
        w.extend_from_slice(&v.to_le_bytes()[..3]);
    }
    w
}

// ── MP3 ─────────────────────────────────────────────────────────────────────────────

/// MP3 sample rates LAME accepts.
const MP3_RATES: [u32; 9] = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

/// The rate an MP3 of a `rate` Hz source is written at (hi-res drops to 44.1 / 48 kHz).
pub fn mp3_rate(rate: u32) -> u32 {
    if MP3_RATES.contains(&rate) {
        rate
    } else if rate.is_multiple_of(44_100) {
        44_100
    } else {
        48_000
    }
}

/// High-quality downsample for MP3: an 8th-order Butterworth anti-alias filter at 45 % of
/// the new rate, then decimation (exact for 88.2 / 96 / 176.4 / 192 kHz; interpolated
/// otherwise).
pub fn downsample(samples: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to {
        return samples.to_vec();
    }
    let fs = from as f32;
    let cut = to as f32 * 0.45;
    // Butterworth 8th order: four sections with these Qs.
    let qs = [0.5098, 0.6013, 0.9000, 2.5629];
    let lp: Vec<Biquad> = qs.iter().map(|&q| Biquad::low_pass(cut, q, fs)).collect();
    let mut z = [[(0.0f32, 0.0f32); CH]; 4];
    let n = samples.len() / CH;
    let mut filtered = vec![0.0f32; samples.len()];
    for f in 0..n {
        for c in 0..CH {
            let mut y = samples[f * CH + c];
            for (s, b) in lp.iter().enumerate() {
                y = b.process(&mut z[s][c], y);
            }
            filtered[f * CH + c] = y;
        }
    }
    let step = from as f64 / to as f64;
    let n_out = (n as f64 / step) as usize;
    let mut out = Vec::with_capacity(n_out * CH);
    for i in 0..n_out {
        let p = i as f64 * step;
        let i0 = p as usize;
        let t = (p - i0 as f64) as f32;
        let i1 = (i0 + 1).min(n - 1);
        for c in 0..CH {
            let a = filtered[i0 * CH + c];
            let b = filtered[i1 * CH + c];
            out.push(a + (b - a) * t);
        }
    }
    out
}

/// 320 kbps CBR stereo MP3.
pub fn encode_mp3(
    samples: &[f32],
    rate: u32,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(f32),
) -> Result<Vec<u8>, ExportError> {
    use mp3lame_encoder::{Bitrate, Builder, FlushNoGap, InterleavedPcm, Mode, Quality};
    let fail = |m: &str| ExportError::Failed(format!("MP3 encoder: {m}"));
    let to = mp3_rate(rate);
    let pcm = downsample(samples, rate, to);
    let mut b = Builder::new().ok_or_else(|| fail("unavailable"))?;
    b.set_num_channels(CH as u8)
        .map_err(|e| fail(&e.to_string()))?;
    b.set_sample_rate(to).map_err(|e| fail(&e.to_string()))?;
    b.set_brate(Bitrate::Kbps320)
        .map_err(|e| fail(&e.to_string()))?;
    b.set_mode(Mode::JointStereo)
        .map_err(|e| fail(&e.to_string()))?;
    b.set_quality(Quality::NearBest)
        .map_err(|e| fail(&e.to_string()))?;
    let mut enc = b.build().map_err(|e| fail(&e.to_string()))?;
    let mut out = Vec::with_capacity(pcm.len() / 4);
    let chunk = 1152 * 64 * CH;
    let total = pcm.chunks(chunk).len().max(1);
    for (i, c) in pcm.chunks(chunk).enumerate() {
        check(cancel)?;
        let clamped: Vec<f32> = c.iter().map(|v| v.clamp(-1.0, 1.0)).collect();
        out.reserve(mp3lame_encoder::max_required_buffer_size(
            clamped.len() / CH,
        ));
        enc.encode_to_vec(InterleavedPcm(&clamped), &mut out)
            .map_err(|e| fail(&e.to_string()))?;
        progress((i + 1) as f32 / total as f32);
    }
    out.reserve(7200);
    enc.flush_to_vec::<FlushNoGap>(&mut out)
        .map_err(|e| fail(&e.to_string()))?;
    Ok(out)
}

// ── tags ────────────────────────────────────────────────────────────────────────────

/// Copy the source's tags and artwork onto an exported file, with `suffix` added to the
/// title (e.g. "Song (Slowed)"). Best-effort: a file without tags is still a good export.
pub fn copy_tags(from: Option<&str>, to: &std::path::Path, title: &str, mp3: bool) {
    use lofty::config::WriteOptions;
    use lofty::file::TaggedFileExt;
    use lofty::prelude::{ItemKey, TagExt};
    use lofty::tag::{Tag, TagType};
    let src = from.and_then(|p| lofty::probe::Probe::open(p).ok()?.read().ok());
    let src_tag = src
        .as_ref()
        .and_then(|f| f.primary_tag().or_else(|| f.first_tag()));
    let kinds: &[TagType] = if mp3 {
        &[TagType::Id3v2]
    } else {
        &[TagType::Id3v2, TagType::RiffInfo]
    };
    for &kind in kinds {
        let mut t = Tag::new(kind);
        if let Some(s) = src_tag {
            for item in s.items() {
                t.push(item.clone());
            }
            if kind == TagType::Id3v2 {
                for p in s.pictures() {
                    t.push_picture(p.clone());
                }
            }
        }
        t.insert_text(ItemKey::TrackTitle, title.to_string());
        let _ = t.save_to_path(to, WriteOptions::default());
    }
}

// ── the job ─────────────────────────────────────────────────────────────────────────

/// What to export: the sound (effects and EQ, as playing) and the formats.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub fx: FxSettings,
    /// The Advanced EQ, when it is on.
    pub eq: Option<PeqParams>,
    pub mp3: bool,
    pub wav: bool,
    pub title: String,
    pub artist: String,
    /// The sound's name ("Slowed"); added to the file name and title.
    pub profile: String,
}

/// Progress of one export, sent as it runs and once when it ends.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEvent {
    pub id: u32,
    /// 0‥1 over the whole job.
    pub progress: f32,
    pub done: bool,
    pub error: Option<String>,
    pub cancelled: bool,
    /// Files written (when done).
    pub files: Vec<String>,
}

/// A file name every OS accepts: no path or reserved characters, no trailing dots/spaces.
pub fn safe_name(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let t = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    let t: String = t.chars().take(150).collect();
    if t.is_empty() {
        "Export".into()
    } else {
        t
    }
}

/// "Artist - Title (Sound)", without repeating an empty artist or the Original sound.
pub fn base_name(req: &ExportRequest) -> String {
    let title = if req.title.trim().is_empty() {
        "Untitled"
    } else {
        req.title.trim()
    };
    let mut n = if req.artist.trim().is_empty() {
        title.to_string()
    } else {
        format!("{} - {}", req.artist.trim(), title)
    };
    if !req.profile.trim().is_empty() {
        n.push_str(&format!(" ({})", req.profile.trim()));
    }
    safe_name(&n)
}

/// `dir/base.ext`, or `dir/base 2.ext`, `base 3`… when taken.
pub fn unique_path(dir: &std::path::Path, base: &str, ext: &str) -> std::path::PathBuf {
    let mut p = dir.join(format!("{base}.{ext}"));
    let mut i = 2;
    while p.exists() {
        p = dir.join(format!("{base} {i}.{ext}"));
        i += 1;
    }
    p
}

/// Run one export start to finish: decode, render with the tail, write each format to
/// `dir`, copy the tags. Reports through `emit` (throttled) and always ends with one
/// `done` event. Files are written under a temporary name and renamed when complete, so a
/// cancelled or failed export never leaves a half-written file behind.
pub fn run(
    id: u32,
    req: &ExportRequest,
    src: Source,
    tag_from: Option<&str>,
    dir: &std::path::Path,
    cancel: &AtomicBool,
    emit: &mut dyn FnMut(ExportEvent),
) {
    let mut last = -1.0f32;
    let mut report = |p: f32, emit: &mut dyn FnMut(ExportEvent)| {
        if p - last >= 0.01 {
            last = p;
            emit(ExportEvent {
                id,
                progress: p.min(0.999),
                done: false,
                error: None,
                cancelled: false,
                files: Vec::new(),
            });
        }
    };
    let mut files = Vec::new();
    let result = (|| -> Result<(), ExportError> {
        if !req.mp3 && !req.wav {
            return Err(ExportError::Failed("Pick a format".into()));
        }
        // Weights of each stage in the overall progress.
        let (w_dec, w_ren) = (0.25, 0.45);
        let w_enc = 1.0 - w_dec - w_ren;
        let d = decode(src, cancel, &mut |p| report(p * w_dec, emit))?;
        let out = render(
            &d.samples,
            d.rate,
            req.eq.as_ref(),
            &req.fx,
            cancel,
            &mut |p| report(w_dec + p * w_ren, emit),
        )?;
        let rate = d.rate;
        drop(d);
        std::fs::create_dir_all(dir).map_err(|e| ExportError::Failed(e.to_string()))?;
        let base = base_name(req);
        let title = if req.profile.trim().is_empty() {
            req.title.clone()
        } else {
            format!("{} ({})", req.title.trim(), req.profile.trim())
        };
        let mut jobs: Vec<(&str, f32)> = Vec::new();
        if req.wav {
            jobs.push(("wav", 0.15));
        }
        if req.mp3 {
            jobs.push(("mp3", 0.85));
        }
        let sum: f32 = jobs.iter().map(|j| j.1).sum();
        let mut at = w_dec + w_ren;
        for (ext, w) in jobs {
            check(cancel)?;
            let w = w / sum * w_enc;
            let bytes = if ext == "wav" {
                encode_wav(&out, rate)
            } else {
                encode_mp3(&out, rate, cancel, &mut |p| report(at + p * w, emit))?
            };
            let path = unique_path(dir, &base, ext);
            // A hidden temporary name that keeps the extension (the tag writer goes by it).
            let tmp = dir.join(format!(".{base}.part.{ext}"));
            let write = || -> std::io::Result<()> {
                std::fs::write(&tmp, &bytes)?;
                copy_tags(tag_from, &tmp, &title, ext == "mp3");
                std::fs::rename(&tmp, &path)
            };
            if let Err(e) = write() {
                let _ = std::fs::remove_file(&tmp);
                return Err(ExportError::Failed(format!("Couldn't save the file: {e}")));
            }
            files.push(path.to_string_lossy().into_owned());
            at += w;
            report(at, emit);
        }
        Ok(())
    })();
    let (error, cancelled) = match result {
        Ok(()) => (None, false),
        Err(ExportError::Cancelled) => (None, true),
        Err(ExportError::Failed(m)) => (Some(m), false),
    };
    emit(ExportEvent {
        id,
        progress: 1.0,
        done: true,
        error,
        cancelled,
        files,
    });
}

#[cfg(test)]
#[allow(clippy::field_reassign_with_default)]
mod tests {
    use super::*;

    fn tone(rate: u32, secs: f32, hz: f32, amp: f32) -> Vec<f32> {
        let n = (rate as f32 * secs) as usize;
        let mut v = Vec::with_capacity(n * CH);
        for i in 0..n {
            let s = (i as f32 / rate as f32 * hz * std::f32::consts::TAU).sin() * amp;
            v.push(s);
            v.push(s);
        }
        v
    }
    fn peak(s: &[f32]) -> f32 {
        s.iter().fold(0.0f32, |m, v| m.max(v.abs()))
    }
    fn no_cancel() -> AtomicBool {
        AtomicBool::new(false)
    }

    #[test]
    fn original_sound_is_unchanged_and_not_padded() {
        let input = tone(48_000, 1.0, 440.0, 0.5);
        let out = render(
            &input,
            48_000,
            None,
            &FxSettings::default(),
            &no_cancel(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(out, input);
    }

    #[test]
    fn reverb_tail_is_kept_until_it_dies_away() {
        let rate = 48_000;
        let input = tone(rate, 0.5, 440.0, 0.5);
        let mut fx = FxSettings::default();
        fx.reverb.enabled = true;
        fx.reverb.decay = 2.0;
        fx.reverb.mix = 0.5;
        let out = render(&input, rate, None, &fx, &no_cancel(), &mut |_| {}).unwrap();
        let n_in = input.len() / CH;
        let tail = out.len() / CH - n_in;
        // A 2 s RT60 is ~80 dB below a −6 dBFS start in well under 3 s, and well over 1 s.
        assert!(tail as f32 > 1.0 * rate as f32, "tail {tail}");
        assert!((tail as f32) < 4.0 * rate as f32, "tail {tail}");
        // Audible reverb right after the song ends; nothing cut off at the end.
        assert!(peak(&out[n_in * CH..(n_in + 4800) * CH]) > 0.01);
        assert!(peak(&out[out.len() - 480 * CH..]) < 1e-3);
        assert!(out.iter().all(|v| v.is_finite() && v.abs() <= 1.0));
    }

    #[test]
    fn echoes_ring_out_too() {
        let rate = 44_100;
        let input = tone(rate, 0.3, 300.0, 0.5);
        let mut fx = FxSettings::default();
        fx.delay.enabled = true;
        fx.delay.time_ms = 400.0;
        fx.delay.feedback = 0.6;
        fx.delay.mix = 0.5;
        let out = render(&input, rate, None, &fx, &no_cancel(), &mut |_| {}).unwrap();
        let n_in = input.len() / CH;
        // At least a few repeats past the song's end (400 ms apart).
        assert!(out.len() / CH > n_in + (1.2 * rate as f32) as usize);
    }

    #[test]
    fn slowed_export_is_longer_by_the_speed() {
        let rate = 48_000;
        let input = tone(rate, 2.0, 440.0, 0.3);
        let fx = FxSettings {
            speed: 0.8,
            ..FxSettings::default()
        };
        let out = render(&input, rate, None, &fx, &no_cancel(), &mut |_| {}).unwrap();
        let secs = (out.len() / CH) as f32 / rate as f32;
        assert!((secs - 2.5).abs() < 0.6, "{secs}");
    }

    #[test]
    fn effects_start_settled_with_no_fade_in() {
        let rate = 48_000;
        let input = tone(rate, 1.0, 440.0, 0.5);
        let mut fx = FxSettings::default();
        fx.output_db = -6.0;
        fx.keep_loudness = false;
        let out = render(&input, rate, None, &fx, &no_cancel(), &mut |_| {}).unwrap();
        // −6 dB from the first cycle, not gliding down from 0 dB.
        let first = peak(&out[..(rate as usize / 100) * CH]);
        assert!((first - 0.25).abs() < 0.02, "{first}");
    }

    #[test]
    fn cancel_stops_the_render() {
        let input = tone(48_000, 5.0, 440.0, 0.5);
        let mut fx = FxSettings::default();
        fx.reverb.enabled = true;
        let c = AtomicBool::new(true);
        assert_eq!(
            render(&input, 48_000, None, &fx, &c, &mut |_| {}),
            Err(ExportError::Cancelled)
        );
    }

    #[test]
    fn wav_header_and_samples() {
        let w = encode_wav(&[0.5, -0.5, 1.0, -1.0], 44_100);
        assert_eq!(&w[..4], b"RIFF");
        assert_eq!(&w[8..16], b"WAVEfmt ");
        assert_eq!(u32::from_le_bytes(w[24..28].try_into().unwrap()), 44_100);
        assert_eq!(u16::from_le_bytes(w[34..36].try_into().unwrap()), 24);
        assert_eq!(w.len(), 44 + 4 * 3);
        let s0 = i32::from_le_bytes([w[44], w[45], w[46], 0]);
        assert_eq!(s0, 4_194_304);
    }

    #[test]
    fn mp3_encodes_and_decodes_at_a_valid_rate() {
        assert_eq!(mp3_rate(96_000), 48_000);
        assert_eq!(mp3_rate(88_200), 44_100);
        assert_eq!(mp3_rate(44_100), 44_100);
        let input = tone(96_000, 1.0, 1000.0, 0.5);
        let mp3 = encode_mp3(&input, 96_000, &no_cancel(), &mut |_| {}).unwrap();
        assert!(mp3.len() > 20_000, "{}", mp3.len()); // ~320 kbps × 1 s
                                                      // Decode it back with symphonia: 48 kHz, stereo, about a second, still a 1 kHz tone.
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("t.mp3");
        std::fs::write(&p, &mp3).unwrap();
        let d = decode(
            Source::File(p.to_string_lossy().into()),
            &no_cancel(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(d.rate, 48_000);
        let secs = (d.samples.len() / CH) as f32 / 48_000.0;
        assert!((secs - 1.0).abs() < 0.1, "{secs}");
        let mid = &d.samples[d.samples.len() / 2 - 4800..d.samples.len() / 2 + 4800];
        assert!((peak(mid) - 0.5).abs() < 0.05, "{}", peak(mid));
    }

    #[test]
    fn hi_res_downsample_keeps_the_band_and_removes_ultrasonics() {
        let keep = downsample(&tone(96_000, 0.5, 10_000.0, 0.5), 96_000, 48_000);
        let gone = downsample(&tone(96_000, 0.5, 30_000.0, 0.5), 96_000, 48_000);
        let skip = 4800 * CH;
        assert!((peak(&keep[skip..]) - 0.5).abs() < 0.03);
        assert!(peak(&gone[skip..]) < 0.01);
    }

    #[test]
    fn tags_are_copied_with_the_new_title() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("t.wav");
        std::fs::write(&p, encode_wav(&tone(44_100, 0.2, 440.0, 0.1), 44_100)).unwrap();
        copy_tags(None, &p, "Song (Slowed)", false);
        let m = crate::metadata::read_metadata(p.to_string_lossy().into()).unwrap();
        assert_eq!(m.title.as_deref(), Some("Song (Slowed)"));
    }

    #[test]
    fn a_whole_job_writes_both_files_to_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("in.wav");
        std::fs::write(&src, encode_wav(&tone(44_100, 1.0, 440.0, 0.3), 44_100)).unwrap();
        let out = dir.path().join("Downloads");
        let mut fx = FxSettings::default();
        fx.reverb.enabled = true;
        let req = ExportRequest {
            fx,
            eq: None,
            mp3: true,
            wav: true,
            title: "Song".into(),
            artist: "AC/DC".into(),
            profile: "Concert Hall".into(),
        };
        let mut events = Vec::new();
        let s = src.to_string_lossy().into_owned();
        for _ in 0..2 {
            run(
                7,
                &req,
                Source::File(s.clone()),
                Some(&s),
                &out,
                &no_cancel(),
                &mut |e| events.push(e),
            );
        }
        let last = events.last().unwrap();
        assert!(
            last.done && last.error.is_none() && !last.cancelled,
            "{last:?}"
        );
        assert_eq!(events.iter().filter(|e| e.done).count(), 2);
        let mut names: Vec<String> = std::fs::read_dir(&out)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "AC-DC - Song (Concert Hall) 2.mp3",
                "AC-DC - Song (Concert Hall) 2.wav",
                "AC-DC - Song (Concert Hall).mp3",
                "AC-DC - Song (Concert Hall).wav",
            ]
        );
        // Progress only goes up.
        let ps: Vec<f32> = events[..events.len() / 2]
            .iter()
            .map(|e| e.progress)
            .collect();
        assert!(ps.windows(2).all(|w| w[1] >= w[0]), "{ps:?}");
        let m = crate::metadata::read_metadata(
            out.join("AC-DC - Song (Concert Hall).mp3")
                .to_string_lossy()
                .into(),
        )
        .unwrap();
        assert_eq!(m.title.as_deref(), Some("Song (Concert Hall)"));
    }

    #[test]
    fn a_cancelled_job_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("in.wav");
        std::fs::write(&src, encode_wav(&tone(44_100, 1.0, 440.0, 0.3), 44_100)).unwrap();
        let out = dir.path().join("out");
        let req = ExportRequest {
            fx: FxSettings::default(),
            eq: None,
            mp3: true,
            wav: true,
            title: "S".into(),
            artist: String::new(),
            profile: String::new(),
        };
        let mut done = None;
        let s = src.to_string_lossy().into_owned();
        run(
            1,
            &req,
            Source::File(s),
            None,
            &out,
            &AtomicBool::new(true),
            &mut |e| {
                if e.done {
                    done = Some(e)
                }
            },
        );
        assert!(done.unwrap().cancelled);
        assert!(!out.exists() || std::fs::read_dir(&out).unwrap().next().is_none());
    }

    #[test]
    fn names_are_safe_everywhere() {
        assert_eq!(safe_name("a/b\\c:d*e?\"f<g>h|i. "), "a-b-c-d-e--f-g-h-i");
        assert_eq!(safe_name("  "), "Export");
    }
}
