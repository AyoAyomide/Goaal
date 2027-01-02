//! `goaal self-check`: tries each part once. CI runs it on every system, on the file that ships.
use std::io::{Read as _, Write as _};
use std::net::TcpListener;
use std::thread;

use goaal_base::Json;
use hyper::Method;

use crate::{Error, http, runtime};

pub fn run() -> Result<(), Error> {
    const GOAL: &str = r#"{"title":"Zoë 👍","n":1e+21}"#;
    let written = GOAL.parse::<Json>().map_err(|_| "not ok - reads JSON")?.to_string();
    check(written == GOAL, "reads and writes JSON")?;

    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let server = thread::spawn(move || -> std::io::Result<String> {
        let mut stream = listener.accept()?.0;
        let mut asked = Vec::new();
        while !asked.ends_with(b"hello") {
            let mut part = [0; 1024];
            match stream.read(&mut part)? {
                0 => break,
                length => asked.extend_from_slice(&part[..length]),
            }
        }
        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi")?;
        Ok(String::from_utf8_lossy(&asked).into_owned())
    });
    let answer = runtime()?.block_on(async { http::text(http::ask(port, Method::POST, "/", &[], "hello").await?, http::SMALL_MAX_BYTES).await })?;
    let asked = server.join().map_err(|_| "not ok - asks a server")??;
    check(asked.starts_with("POST / HTTP/1.1") && answer == "hi", "asks a server")?;

    check(http::tls().is_ok(), "is ready for HTTPS")?;

    println!("Self-check passed.");
    Ok(())
}

fn check(passed: bool, what: &str) -> Result<(), Error> {
    if !passed {
        return Err(format!("not ok - {what}").into());
    }
    println!("ok - {what}");
    Ok(())
}
