//! HTTP downloads of package parts with resume, retries and hash verification.

use std::borrow::Cow;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use crate::hash::blake3_file;
use crate::manifest::Part;
use crate::{Error, Result};

const CHECK_ATTEMPTS: u32 = 4;
const CHECK_RETRY_DELAY: Duration = Duration::from_millis(500);

/// Attempts in a row without a single new byte before a part download gives
/// up. With [`retry_delay`] that is a few minutes of lost connection; the
/// `.partial` file stays, so the next update continues from it.
const FETCH_ATTEMPTS: u32 = 10;

/// ureq has no idle timeout for reading a body, only a total one, and a
/// connection that died without a RST (Wi-Fi dropped, router rebooted) blocks
/// a read forever. So every GET may run this long and is then reopened with a
/// Range from where it stopped: costs a request every couple of minutes,
/// bounds a stall to the same time.
const REQUEST_WINDOW: Duration = Duration::from_secs(120);

/// A Range counts bytes of what the server sends. With gzip (ureq's default,
/// unpacked on the fly) those are not the bytes on disk: a resume asked for a
/// slice from the middle of the compressed stream, which failed to unpack on
/// the first read, a retry without data at the same offset until the download
/// gave up, and again after every restart. So ureq goes without gzip and asks
/// for the file as is; parts and mod archives are compressed anyway.
const IDENTITY: (&str, &str) = ("Accept-Encoding", "identity");

/// What [`Downloader::fetch_part`] reports while it works.
#[derive(Debug, Clone, PartialEq)]
pub enum PartEvent {
    /// Bytes of the part on disk now. Can go down when the server ignores a
    /// Range and the part starts over.
    Bytes(u64),
    /// The connection failed; attempt `attempt` follows after `delay`.
    Retry { attempt: u32, delay: Duration, error: String },
}

/// One failed GET: worth repeating (network, timeout, server overload) or not.
enum Attempt {
    Transient(Error),
    Fatal(Error),
}

pub struct Downloader {
    agent: ureq::Agent,
}

impl Default for Downloader {
    fn default() -> Self {
        Self::new()
    }
}

impl Downloader {
    pub fn new() -> Self {
        static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
        let agent = AGENT
            .get_or_init(|| {
                ureq::Agent::config_builder()
                    .http_status_as_error(false)
                    .timeout_connect(Some(Duration::from_secs(20)))
                    .timeout_recv_response(Some(Duration::from_secs(30)))
                    .user_agent(concat!("tessera/", env!("CARGO_PKG_VERSION")))
                    .build()
                    .new_agent()
            })
            .clone();
        Self { agent }
    }

    /// Small text resources (the manifest).
    pub fn get_text(&self, url: &str) -> Result<String> {
        let mut resp = self.agent.get(&*escape_uri(url)).call().map_err(|e| Error::Download(format!("{url}: {e}")))?;
        if !resp.status().is_success() {
            return Err(Error::Download(format!("{url}: HTTP {}", resp.status())));
        }
        resp.body_mut()
            .read_to_string()
            .map_err(|e| Error::Download(format!("{url}: {e}")))
    }

    pub fn get_bytes(&self, url: &str) -> Result<Vec<u8>> {
        let mut resp = self.agent.get(&*escape_uri(url)).call().map_err(|e| Error::Download(format!("{url}: {e}")))?;
        if !resp.status().is_success() {
            return Err(Error::Download(format!("{url}: HTTP {}", resp.status())));
        }
        resp.body_mut().read_to_vec().map_err(|e| Error::Download(format!("{url}: {e}")))
    }

    /// Checks that `part` is downloadable and has the expected size without
    /// fetching it: a HEAD request follows the GitHub redirect to the storage
    /// host, which reports the asset's Content-Length.
    ///
    /// Connection failures are retried: hundreds of HEAD requests in a row
    /// regularly hit one connect timeout, and a single one must not stop a
    /// publish. An HTTP status or a wrong size is an answer and is not retried.
    pub fn check_part(&self, part: &Part) -> Result<()> {
        match self.content_length(&part.url)? {
            n if n == part.size => Ok(()),
            n => Err(Error::Download(format!("{}: {n} bytes, expected {}", part.url, part.size))),
        }
    }

    /// Content-Length of `url` from a HEAD request, with the retries of
    /// [`Self::check_part`].
    pub fn content_length(&self, url: &str) -> Result<u64> {
        let mut attempt = 0;
        let resp = loop {
            match self.agent.head(&*escape_uri(url)).header(IDENTITY.0, IDENTITY.1).call() {
                Ok(resp) => break resp,
                Err(_) if attempt + 1 < CHECK_ATTEMPTS => {
                    attempt += 1;
                    std::thread::sleep(CHECK_RETRY_DELAY * attempt);
                }
                Err(e) => return Err(Error::Download(format!("{url}: {e} (after {CHECK_ATTEMPTS} attempts)"))),
            }
        };
        if !resp.status().is_success() {
            return Err(Error::Download(format!("{url}: HTTP {}", resp.status())));
        }
        resp.headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u64>().ok())
            .ok_or_else(|| Error::Download(format!("{url}: no Content-Length")))
    }

    /// Downloads `part` to `dest`, resuming from `<dest>.partial` and
    /// skipping the transfer when `dest` is already complete.
    ///
    /// A lost connection is retried with growing pauses for as long as each
    /// attempt brings new bytes, and up to [`FETCH_ATTEMPTS`] attempts when
    /// none do. Downloaded bytes are never thrown away except on a hash
    /// mismatch, so closing the launcher or losing the network costs nothing.
    pub fn fetch_part(
        &self,
        part: &Part,
        dest: &Path,
        cancel: &dyn Fn() -> bool,
        on: &mut dyn FnMut(PartEvent),
    ) -> Result<()> {
        if dest.is_file() && file_len(dest) == part.size && (part.blake3.is_empty() || blake3_file(dest)? == part.blake3) {
            on(PartEvent::Bytes(part.size));
            return Ok(());
        }
        let partial = partial_path(dest);
        self.fetch_partial(&part.url, part.size, &partial, cancel, on)?;
        if !part.blake3.is_empty() {
            let hash = blake3_file(&partial)?;
            if hash != part.blake3 {
                let _ = std::fs::remove_file(&partial);
                return Err(Error::Integrity(format!("{}: hash mismatch, file removed", part.url)));
            }
        }
        std::fs::rename(&partial, dest).map_err(|e| Error::io(dest, e))
    }

    /// Downloads `size` bytes from `url` to `dest` with the same resume and
    /// retries as [`Self::fetch_part`], checking only the size: Nexus gives no
    /// hash the launcher could check.
    pub fn fetch_file(
        &self,
        url: &str,
        size: u64,
        dest: &Path,
        cancel: &dyn Fn() -> bool,
        on: &mut dyn FnMut(PartEvent),
    ) -> Result<()> {
        let partial = partial_path(dest);
        self.fetch_partial(url, size, &partial, cancel, on)?;
        std::fs::rename(&partial, dest).map_err(|e| Error::io(dest, e))
    }

    /// Fills `partial` with the `size` bytes of `url`.
    fn fetch_partial(
        &self,
        url: &str,
        size: u64,
        partial: &Path,
        cancel: &dyn Fn() -> bool,
        on: &mut dyn FnMut(PartEvent),
    ) -> Result<()> {
        if let Some(dir) = partial.parent() {
            std::fs::create_dir_all(dir).map_err(|e| Error::io(dir, e))?;
        }
        let mut failures = 0;
        loop {
            let before = file_len(partial);
            match self.fetch_range(url, size, partial, cancel, on) {
                Ok(()) => break,
                Err(Attempt::Fatal(e)) => return Err(e),
                // A window ran out or the connection broke after some data:
                // continue at once, it is not a failure of the network.
                Err(Attempt::Transient(_)) if file_len(partial) > before => failures = 0,
                Err(Attempt::Transient(e)) => {
                    failures += 1;
                    if failures >= FETCH_ATTEMPTS {
                        return Err(Error::Download(format!("{e} (after {FETCH_ATTEMPTS} attempts)")));
                    }
                    let delay = retry_delay(failures);
                    on(PartEvent::Retry { attempt: failures + 1, delay, error: e.to_string() });
                    sleep(delay, cancel)?;
                }
            }
        }

        let got = file_len(partial);
        if got != size {
            return Err(Error::Download(format!("{url}: got {got} bytes, expected {size}")));
        }
        Ok(())
    }

    /// One GET appending to `partial` until the part is complete, the
    /// connection fails or [`REQUEST_WINDOW`] runs out.
    fn fetch_range(
        &self,
        url: &str,
        size: u64,
        partial: &Path,
        cancel: &dyn Fn() -> bool,
        on: &mut dyn FnMut(PartEvent),
    ) -> Result<(), Attempt> {
        let transient = |e: &dyn std::fmt::Display| Attempt::Transient(Error::Download(format!("{url}: {e}")));
        let mut have = file_len(partial);
        if have > size {
            std::fs::remove_file(partial).map_err(|e| Attempt::Fatal(Error::io(partial, e)))?;
            have = 0;
        }
        on(PartEvent::Bytes(have));
        if have == size {
            return Ok(());
        }
        if cancel() {
            return Err(Attempt::Fatal(Error::Cancelled));
        }

        let mut req = self.agent.get(&*escape_uri(url)).header(IDENTITY.0, IDENTITY.1);
        if have > 0 {
            req = req.header("Range", format!("bytes={have}-"));
        }
        let resp = req.config().timeout_recv_body(Some(REQUEST_WINDOW)).build().call().map_err(|e| match e {
            // Not the network: the same URL fails the same way on every attempt.
            ureq::Error::Http(_) | ureq::Error::BadUri(_) => Attempt::Fatal(Error::Download(format!("{url}: {e}"))),
            e => transient(&e),
        })?;
        let status = resp.status().as_u16();
        let resumed = status == 206 && have > 0;
        if resumed {
            // A range other than the one asked for would corrupt the part.
            let range = resp.headers().get("content-range").and_then(|v| v.to_str().ok());
            if range.is_some_and(|r| !r.trim().starts_with(&format!("bytes {have}-"))) {
                let _ = std::fs::remove_file(partial);
                return Err(transient(&format!("unexpected Content-Range {range:?}")));
            }
            // A server compressing despite `identity`: its range is of the
            // compressed stream, not of the file on disk, so the part starts over.
            let encoding = resp.headers().get("content-encoding").and_then(|v| v.to_str().ok());
            if encoding.is_some_and(|e| !e.trim().eq_ignore_ascii_case("identity")) {
                let _ = std::fs::remove_file(partial);
                return Err(transient(&format!("compressed range (Content-Encoding {encoding:?})")));
            }
        }
        let file = match status {
            _ if resumed => OpenOptions::new().append(true).open(partial),
            200 => {
                // Server ignored the range: start over.
                have = 0;
                on(PartEvent::Bytes(0));
                File::create(partial)
            }
            // The partial is longer than the file the server has now: it is not
            // a start of that file.
            416 if have > 0 => {
                let _ = std::fs::remove_file(partial);
                return Err(transient(&format!("HTTP {status} at {have} bytes")));
            }
            408 | 429 | 500..=599 => return Err(transient(&format!("HTTP {status}"))),
            _ => return Err(Attempt::Fatal(Error::Download(format!("{url}: HTTP {status}")))),
        };
        let mut file = file.map_err(|e| Attempt::Fatal(Error::io(partial, e)))?;

        let mut body = resp.into_body().into_reader();
        let mut buf = vec![0u8; 256 * 1024];
        let result = loop {
            if cancel() {
                break Err(Attempt::Fatal(Error::Cancelled));
            }
            match body.read(&mut buf) {
                Ok(0) => break Ok(()),
                Ok(n) => {
                    if let Err(e) = file.write_all(&buf[..n]) {
                        break Err(Attempt::Fatal(Error::io(partial, e)));
                    }
                    have += n as u64;
                    on(PartEvent::Bytes(have));
                }
                Err(e) => break Err(transient(&e)),
            }
        };
        file.flush().map_err(|e| Attempt::Fatal(Error::io(partial, e)))?;
        result?;
        if have < size {
            // The server closed the body early.
            return Err(transient(&format!("connection closed at {have} of {size} bytes")));
        }
        Ok(())
    }
}

/// `url` with what a URI can't hold percent-encoded. Nexus links to older
/// files carry the file name as is (`.../8694/Increased Level of Details
/// Distance-8694-5-1.zip?...`); browsers and MO2 encode the spaces, ureq
/// refuses the URL. `%` stays: what is already encoded is not encoded twice.
pub(crate) fn escape_uri(url: &str) -> Cow<'_, str> {
    let bad = |b: u8| b <= b' ' || b >= 0x7f || b"\"<>\\^`{|}".contains(&b);
    if !url.bytes().any(bad) {
        return Cow::Borrowed(url);
    }
    let mut out = String::with_capacity(url.len() + 16);
    for b in url.bytes() {
        if bad(b) {
            out.push_str(&format!("%{b:02X}"));
        } else {
            out.push(b as char);
        }
    }
    Cow::Owned(out)
}

/// `<dest>.partial`: where [`Downloader::fetch_part`] collects `dest`.
pub fn partial_path(dest: &Path) -> PathBuf {
    dest.with_extension(format!(
        "{}.partial",
        dest.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default()
    ))
}

/// 2, 4, 8, 16, then 30 seconds.
fn retry_delay(failures: u32) -> Duration {
    Duration::from_secs((1u64 << failures.min(5)).min(30))
}

fn sleep(d: Duration, cancel: &dyn Fn() -> bool) -> Result<()> {
    let until = std::time::Instant::now() + d;
    while std::time::Instant::now() < until {
        if cancel() {
            return Err(Error::Cancelled);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

pub(crate) fn file_len(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    /// Minimal HTTP server: serves `data` for every request, honoring
    /// `Range: bytes=N-`. Returns the base URL.
    fn serve(data: Vec<u8>, requests: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(requests) {
                let mut stream = stream.unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut start = 0usize;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
                        start = v.trim().trim_end_matches('-').parse().unwrap();
                    }
                }
                let body = &data[start..];
                let status = if start > 0 { "206 Partial Content" } else { "200 OK" };
                write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
                stream.write_all(body).unwrap();
            }
        });
        format!("http://{addr}/part")
    }

    fn part_for(data: &[u8], url: String) -> Part {
        Part { url, size: data.len() as u64, blake3: blake3::hash(data).to_hex().to_string() }
    }

    #[test]
    fn downloads_and_resumes() {
        let data: Vec<u8> = (0..100_000u32).map(|i| (i % 251) as u8).collect();
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("mod.tar.zst.001");
        let part = part_for(&data, serve(data.clone(), 1));

        // Simulate an interrupted earlier download.
        std::fs::write(dir.path().join("mod.tar.zst.001.partial"), &data[..30_000]).unwrap();

        let mut seen = Vec::new();
        Downloader::new().fetch_part(&part, &dest, &|| false, &mut |e| seen.push(e)).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), data);
        assert_eq!(seen.first(), Some(&PartEvent::Bytes(30_000)));
        assert_eq!(seen.last(), Some(&PartEvent::Bytes(data.len() as u64)));

        // Already complete: no request needed (server accepted only one).
        Downloader::new().fetch_part(&part, &dest, &|| false, &mut |_| {}).unwrap();
    }

    /// The connection breaks twice mid-body, then the server is unreachable
    /// for one attempt: the part still completes, nothing is downloaded twice.
    #[test]
    fn survives_lost_connection() {
        let data: Vec<u8> = (0..300_000u32).map(|i| (i % 253) as u8).collect();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let served = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = served.clone();
        let body = data.clone();
        std::thread::spawn(move || {
            for (i, stream) in listener.incoming().enumerate() {
                let mut stream = stream.unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut start = 0usize;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
                        start = v.trim().trim_end_matches('-').parse().unwrap();
                    }
                }
                log.lock().unwrap().push(start);
                if i == 2 {
                    continue; // no answer at all
                }
                let rest = &body[start..];
                let status = if start > 0 { "206 Partial Content" } else { "200 OK" };
                write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", rest.len()).unwrap();
                // The first two answers stop after 100 KB without closing cleanly.
                let n = if i < 2 { 100_000 } else { rest.len() };
                stream.write_all(&rest[..n]).unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("p.001");
        let part = part_for(&data, format!("http://{addr}/part"));
        let mut retries = 0;
        Downloader::new()
            .fetch_part(&part, &dest, &|| false, &mut |e| {
                if matches!(e, PartEvent::Retry { .. }) {
                    retries += 1;
                }
            })
            .unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), data);
        assert_eq!(*served.lock().unwrap(), [0, 100_000, 200_000, 200_000]);
        assert_eq!(retries, 1, "only the attempt without data waits");
    }

    type Requests = std::sync::Arc<std::sync::Mutex<Vec<(String, usize)>>>;

    /// A CDN that gzips for clients accepting it and serves ranges of the
    /// gzip stream. `always`: it compresses ranges even when asked for `identity`.
    /// The first answer breaks after `cut` bytes. Returns the URL and the
    /// requests' (Accept-Encoding, Range start).
    fn serve_gzip(data: Vec<u8>, always: bool, cut: usize) -> (String, Requests) {
        use flate2::{write::GzEncoder, Compression};
        let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
        enc.write_all(&data).unwrap();
        let gz = enc.finish().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for (i, stream) in listener.incoming().enumerate() {
                let mut stream = stream.unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut start, mut accept) = (0usize, String::new());
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    let lower = line.to_ascii_lowercase();
                    if let Some(v) = lower.strip_prefix("range: bytes=") {
                        start = v.trim().trim_end_matches('-').parse().unwrap();
                    }
                    if let Some(v) = lower.strip_prefix("accept-encoding:") {
                        accept = v.trim().to_owned();
                    }
                }
                log.lock().unwrap().push((accept.clone(), start));
                let compress = accept.contains("gzip") || (always && start > 0);
                let entity = if compress { &gz } else { &data };
                let Some(rest) = entity.get(start..) else {
                    write!(stream, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\n\r\n").unwrap();
                    continue;
                };
                let (status, range) = match start {
                    0 => ("200 OK", String::new()),
                    _ => ("206 Partial Content", format!("Content-Range: bytes {start}-{}/{}\r\n", entity.len() - 1, entity.len())),
                };
                let encoding = if compress { "Content-Encoding: gzip\r\n" } else { "" };
                let _ = write!(stream, "HTTP/1.1 {status}\r\n{range}{encoding}Content-Length: {}\r\nConnection: close\r\n\r\n", rest.len());
                let n = if i == 0 { cut.min(rest.len()) } else { rest.len() };
                // The client drops a range it can't use.
                let _ = stream.write_all(&rest[..n]);
            }
        });
        (format!("http://{addr}/mod.zip"), seen)
    }

    /// Text compresses well: the gzip stream is far shorter than the file.
    fn text_data() -> Vec<u8> {
        (0..400_000u32).flat_map(|i| format!("line {} ", i % 977).into_bytes()).take(400_000).collect()
    }

    /// A resume must not point into a compressed stream.
    #[test]
    fn resumes_without_compression() {
        let data = text_data();
        let (url, seen) = serve_gzip(data.clone(), false, data.len() / 2);
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("mod.zip");
        let mut retries = 0;
        Downloader::new()
            .fetch_file(&url, data.len() as u64, &dest, &|| false, &mut |e| {
                if matches!(e, PartEvent::Retry { .. }) {
                    retries += 1;
                }
            })
            .unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), data);
        assert_eq!(retries, 0);
        let seen = seen.lock().unwrap();
        assert!(seen.iter().all(|(accept, _)| accept == "identity"), "{seen:?}");
        assert_eq!(seen.iter().map(|s| s.1).collect::<Vec<_>>(), [0, data.len() / 2]);
    }

    /// A server that compresses a range anyway: it can't be appended, the
    /// download starts over instead of retrying the same offset to the end.
    /// Cut early, the range is a slice of the gzip stream; cut late, it starts
    /// past the end of the shorter gzip stream (416).
    #[test]
    fn restarts_on_compressed_range() {
        let data = text_data();
        for cut in [2_000, data.len() - 1_000] {
            let (url, seen) = serve_gzip(data.clone(), true, cut);
            let dir = tempfile::tempdir().unwrap();
            let dest = dir.path().join("mod.zip");
            Downloader::new().fetch_file(&url, data.len() as u64, &dest, &|| false, &mut |_| {}).unwrap();
            assert_eq!(std::fs::read(&dest).unwrap(), data);
            let starts: Vec<usize> = seen.lock().unwrap().iter().map(|s| s.1).collect();
            assert_eq!(starts.len(), 3, "{starts:?}");
            assert!(starts[1] > 0 && starts[2] == 0, "{starts:?}");
        }
    }

    #[test]
    fn check_retries_dropped_connections_but_not_answers() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for (i, stream) in listener.incoming().enumerate() {
                let mut stream = stream.unwrap();
                if i < 2 {
                    continue; // dropped without an answer
                }
                let mut line = String::new();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                while reader.read_line(&mut line).unwrap() > 2 {
                    line.clear();
                }
                let len = if i == 2 { 1000 } else { 999 };
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n").unwrap();
            }
        });
        let part = Part { url: format!("http://{addr}/part"), size: 1000, blake3: String::new() };
        Downloader::new().check_part(&part).unwrap();
        // A wrong size is an answer: reported at once, not retried into success.
        let err = Downloader::new().check_part(&part).unwrap_err();
        assert!(err.to_string().contains("999 bytes, expected 1000"), "{err}");
    }

    #[test]
    fn escapes_what_a_uri_cannot_hold() {
        let url = "https://supporter-files.nexus-cdn.com/3333/8694/Increased Level of Details-8694-5-1.zip?expires=1&md5=a_B";
        assert_eq!(
            escape_uri(url),
            "https://supporter-files.nexus-cdn.com/3333/8694/Increased%20Level%20of%20Details-8694-5-1.zip?expires=1&md5=a_B"
        );
        assert_eq!(escape_uri("http://h/a%20b{ü}"), "http://h/a%20b%7B%C3%BC%7D");
        assert!(matches!(escape_uri("http://h/a?b=c&d=%2F"), Cow::Borrowed(_)));
    }

    /// A file name with spaces in a Nexus link: downloaded, not retried as a lost connection.
    #[test]
    fn downloads_url_with_spaces() {
        let data = vec![5u8; 10_000];
        let dir = tempfile::tempdir().unwrap();
        let url = serve(data.clone(), 1).replace("/part", "/Iconic Vendors-9457-2-3.zip");
        let mut retries = 0;
        Downloader::new()
            .fetch_file(&format!("{url}?expires=1"), data.len() as u64, &dir.path().join("v.zip"), &|| false, &mut |e| {
                if matches!(e, PartEvent::Retry { .. }) {
                    retries += 1;
                }
            })
            .unwrap();
        assert_eq!(std::fs::read(dir.path().join("v.zip")).unwrap(), data);
        assert_eq!(retries, 0);
    }

    #[test]
    fn rejects_corrupt_data() {
        let data = vec![7u8; 1000];
        let dir = tempfile::tempdir().unwrap();
        let mut part = part_for(&data, serve(data.clone(), 1));
        part.blake3 = "0".repeat(64);
        let err = Downloader::new()
            .fetch_part(&part, &dir.path().join("x.001"), &|| false, &mut |_| {})
            .unwrap_err();
        assert!(matches!(err, Error::Integrity(_)), "{err}");
        assert!(!dir.path().join("x.001.partial").exists());
    }
}
