//! The web app's own files, from memory: they are built into the program.
use std::path::Path;

use hyper::body::Bytes;
use hyper::header::{self, HeaderName};
use hyper::{Method, StatusCode};
use url::Url;

use crate::http::{Reply, empty, reply};

static FILES: &[(&str, &[u8])] = &include!(concat!(env!("OUT_DIR"), "/files.rs"));

/// Other sites must not frame the app (clickjacking) or have files sniffed as another type. Only
/// the app's own files may run; workspace text can never become script.
const SECURITY_HEADERS: [(HeaderName, &str); 4] = [
    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    (header::X_FRAME_OPTIONS, "DENY"),
    (header::REFERRER_POLICY, "no-referrer"),
    (
        header::CONTENT_SECURITY_POLICY,
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
         img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self'; \
         object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    ),
];

/// `target` is the address as the client sent it.
pub fn serve(method: &Method, target: &str) -> Reply {
    if !matches!(*method, Method::GET | Method::HEAD) {
        return reply(StatusCode::METHOD_NOT_ALLOWED, &[(header::ALLOW, "GET, HEAD")], Bytes::new());
    }
    let Some(path) = resolve(target).and_then(|url| percent_decode(url.path())) else { return empty(StatusCode::BAD_REQUEST) };
    let Some(name) = inside(&path) else { return empty(StatusCode::NOT_FOUND) };
    match find(&name) {
        Some(file) => send(&name, file, method),
        // Unknown addresses without a file extension get the app itself.
        None if Path::new(&path).extension().is_none() => match find("index.html") {
            Some(file) => send("index.html", file, method),
            None => empty(StatusCode::NOT_FOUND),
        },
        None => empty(StatusCode::NOT_FOUND),
    }
}

/// The address as a browser reads it: `new URL(target, 'http://localhost')`.
pub fn resolve(target: &str) -> Option<Url> {
    Url::parse("http://localhost").ok()?.join(target).ok()
}

/// `decodeURIComponent`: `None` for a broken escape, or bytes that are not UTF-8.
fn percent_decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.bytes();
    while let Some(byte) = rest.next() {
        if byte == b'%' {
            let mut digit = || rest.next().and_then(|byte| char::from(byte).to_digit(16));
            bytes.push((digit()? * 16 + digit()?) as u8);
        } else {
            bytes.push(byte);
        }
    }
    String::from_utf8(bytes).ok()
}

/// The name of a file inside the web app, or `None` when the path leads out of it. The names come
/// from the build, so no address can reach a file on disk.
fn inside(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()?),
            part => parts.push(part),
        }
    }
    let name = parts.join("/");
    // Back at the top without a slash is one step too far: `/assets%2f..`. As in Node.
    if name.is_empty() && path.ends_with("/..") {
        return None;
    }
    // `index.html/` is not a file.
    Some(if path.ends_with('/') && !name.is_empty() { name + "/" } else { name })
}

fn find(name: &str) -> Option<&'static [u8]> {
    FILES.binary_search_by_key(&name, |(name, _)| name).ok().map(|at| FILES[at].1)
}

fn send(name: &str, file: &'static [u8], method: &Method) -> Reply {
    let kind = match name.rsplit_once('.').map(|(_, extension)| extension) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
    // The service worker and page must revalidate so app updates are found; hashed assets can cache.
    let cache = if name.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    let [a, b, c, d] = SECURITY_HEADERS;
    let headers = [(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, cache), a, b, c, d];
    reply(StatusCode::OK, &headers, if method == Method::HEAD { Bytes::new() } else { Bytes::from_static(file) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(target: &str) -> u16 {
        serve(&Method::GET, target).status().as_u16()
    }

    #[test]
    fn serves_only_files_of_the_web_app() {
        for path in ["/", "/index.html", "/any/page", "/sw.js", "/assets/..%2findex.html", "/../index.html", "//other.example/", "/.env", "/assets", "/a%00b"] {
            assert_eq!(status(path), 200, "{path}");
        }
        for path in [
            "/missing.js",
            "/index.html/",
            "/..%2fpackage.json",
            "/%2e%2e%2f%2e%2e%2fetc%2fpasswd",
            "/x/..%2f..%2findex.html",
            "/preview.json",
            "/foo.",
            "/assets%2f..",
        ] {
            assert_eq!(status(path), 404, "{path}");
        }
        for path in ["/%", "/%zz", "/%ff"] {
            assert_eq!(status(path), 400, "{path}");
        }
        assert_eq!(serve(&Method::POST, "/").headers()[header::ALLOW], "GET, HEAD");
    }
}
