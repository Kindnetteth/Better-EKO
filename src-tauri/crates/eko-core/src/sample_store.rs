//! Decoded PCM for one playback session, in fixed-size chunks.
//!
//! The engine used to keep a session's audio in one `Vec<f32>` behind the mutex the audio
//! callback also takes. Growing that Vec could reallocate and copy the whole buffer (hundreds
//! of MB for a long gapless session) while holding the lock, stalling the callback. Here,
//! appending only ever writes into the last chunk or adds a new one, so the lock is held for
//! a bounded, small amount of work, and existing audio never moves.
//!
//! Positions stay **absolute** sample indices from the start of the session — exactly what
//! the Vec used — so seek bounds, gapless seams, ReplayGain switch points and `rearm`'s cut
//! keep their meaning. Chunks wholly before a given position can be released
//! ([`SampleStore::release_before`]); reads there return silence.

/// Samples per chunk (interleaved). 2^16 f32 = 256 KiB.
pub const CHUNK: usize = 1 << 16;

#[derive(Default)]
pub struct SampleStore {
    chunks: Vec<Option<Box<[f32]>>>,
    len: usize,
}

impl SampleStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Samples stored so far (released chunks still count).
    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Append `data`. Never moves existing samples.
    pub fn extend_from_slice(&mut self, mut data: &[f32]) {
        while !data.is_empty() {
            let ci = self.len / CHUNK;
            let off = self.len % CHUNK;
            if ci >= self.chunks.len() {
                self.chunks.push(Some(vec![0.0; CHUNK].into_boxed_slice()));
            }
            let chunk = self.chunks[ci].get_or_insert_with(|| vec![0.0; CHUNK].into_boxed_slice());
            let n = (CHUNK - off).min(data.len());
            chunk[off..off + n].copy_from_slice(&data[..n]);
            self.len += n;
            data = &data[n..];
        }
    }

    /// Drop everything from `len` on (no-op when already shorter).
    pub fn truncate(&mut self, len: usize) {
        if len >= self.len {
            return;
        }
        self.len = len;
        let keep = len.div_ceil(CHUNK);
        self.chunks.truncate(keep);
    }

    /// Grow with silence, or shrink, to exactly `len` samples (tests).
    pub fn resize(&mut self, len: usize, value: f32) {
        if len <= self.len {
            self.truncate(len);
            return;
        }
        let fill = vec![value; len - self.len];
        self.extend_from_slice(&fill);
    }

    /// The sample at `i`, or silence when it was released or isn't decoded yet.
    #[inline]
    pub fn get(&self, i: usize) -> f32 {
        if i >= self.len {
            return 0.0;
        }
        match &self.chunks[i / CHUNK] {
            Some(c) => c[i % CHUNK],
            None => 0.0,
        }
    }

    /// Free every chunk that lies entirely before `pos`. Returns how many were freed.
    pub fn release_before(&mut self, pos: usize) -> usize {
        let whole = (pos / CHUNK).min(self.chunks.len());
        let mut freed = 0;
        for c in &mut self.chunks[..whole] {
            if c.take().is_some() {
                freed += 1;
            }
        }
        freed
    }

    /// Chunks currently held in memory.
    pub fn resident_chunks(&self) -> usize {
        self.chunks.iter().filter(|c| c.is_some()).count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(n: usize, from: usize) -> Vec<f32> {
        (from..from + n).map(|i| i as f32).collect()
    }

    #[test]
    fn matches_a_vec_across_chunk_edges() {
        let mut s = SampleStore::new();
        let mut v: Vec<f32> = Vec::new();
        for n in [10, CHUNK - 10, 1, CHUNK * 2 + 7, 3] {
            let d = ramp(n, v.len());
            s.extend_from_slice(&d);
            v.extend_from_slice(&d);
        }
        assert_eq!(s.len(), v.len());
        for i in [0, 9, 10, CHUNK - 1, CHUNK, CHUNK + 1, v.len() - 1] {
            assert_eq!(s.get(i), v[i], "index {i}");
        }
        assert_eq!(s.get(v.len()), 0.0);
    }

    #[test]
    fn truncate_then_extend_continues_like_a_vec() {
        let mut s = SampleStore::new();
        s.extend_from_slice(&ramp(CHUNK * 2 + 100, 0));
        s.truncate(CHUNK + 5);
        assert_eq!(s.len(), CHUNK + 5);
        assert_eq!(s.get(CHUNK + 4), (CHUNK + 4) as f32);
        assert_eq!(s.get(CHUNK + 5), 0.0);
        s.extend_from_slice(&[-1.0, -2.0]);
        assert_eq!(s.get(CHUNK + 5), -1.0);
        assert_eq!(s.get(CHUNK + 6), -2.0);
        assert_eq!(s.len(), CHUNK + 7);
    }

    #[test]
    fn releasing_frees_only_whole_chunks_before_the_position() {
        let mut s = SampleStore::new();
        s.extend_from_slice(&ramp(CHUNK * 4, 0));
        assert_eq!(s.release_before(CHUNK * 2 + 3), 2);
        assert_eq!(s.resident_chunks(), 2);
        assert_eq!(s.get(CHUNK * 2 - 1), 0.0, "released");
        assert_eq!(s.get(CHUNK * 2), (CHUNK * 2) as f32, "kept");
        assert_eq!(s.len(), CHUNK * 4, "length is unchanged");
        assert_eq!(s.release_before(CHUNK * 2 + 3), 0, "idempotent");
    }

    #[test]
    fn resize_grows_with_silence_and_shrinks() {
        let mut s = SampleStore::new();
        s.resize(300, 0.0);
        assert_eq!(s.len(), 300);
        s.resize(200, 0.0);
        assert_eq!(s.len(), 200);
    }
}
