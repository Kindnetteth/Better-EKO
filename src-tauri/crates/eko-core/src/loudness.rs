//! Whole-file loudness analysis for volume normalization.
//!
//! Decodes a file as fast as the CPU allows (no output) and measures its integrated
//! loudness and true peak with [`crate::meters::OfflineLoudness`].

use crate::meters::{Loudness, OfflineLoudness};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// Measure a local file. `None` if it can't be opened or decoded.
pub fn analyze_file(path: &str) -> Option<Loudness> {
    let p = std::path::Path::new(path);
    let file = std::fs::File::open(p).ok()?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .ok()?;
    let mut format = probed.format;
    let track = format.default_track()?;
    let track_id = track.id;
    let rate = track.codec_params.sample_rate?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .ok()?;
    let mut meter: Option<OfflineLoudness> = None;
    let mut sb: Option<SampleBuffer<f32>> = None;
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(_)) | Err(SymError::ResetRequired) => break,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                let ch = spec.channels.count();
                let buf = match &mut sb {
                    Some(b) if b.capacity() >= decoded.capacity() * ch => b,
                    _ => {
                        sb = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
                        sb.as_mut().unwrap()
                    }
                };
                buf.copy_interleaved_ref(decoded);
                meter
                    .get_or_insert_with(|| OfflineLoudness::new(rate, ch))
                    .push(buf.samples());
            }
            Err(SymError::DecodeError(_)) => continue,
            Err(_) => break,
        }
    }
    meter.map(OfflineLoudness::finish)
}
