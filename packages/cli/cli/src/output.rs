//! Printing. Text can come from a shared goal, and stdout can be a pipe that closes early.
use std::io::{ErrorKind, Write as _};
use std::thread::sleep;
use std::time::Duration;

use goaal_base::Json;

/// Writes all of it, also to a slow pipe.
pub fn write(text: &str) -> std::io::Result<()> {
    let mut out = std::io::stdout().lock();
    let mut rest = text.as_bytes();
    while !rest.is_empty() {
        match out.write(rest) {
            Ok(0) => break,
            Ok(written) => rest = &rest[written..],
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            // Another program made the pipe non-blocking, and it is full: give the reader a moment.
            Err(error) if error.kind() == ErrorKind::WouldBlock => sleep(Duration::from_millis(1)),
            // The reader has seen enough, such as `goaal export | head`.
            Err(error) if error.kind() == ErrorKind::BrokenPipe => return Ok(()),
            Err(error) => return Err(error),
        }
    }
    loop {
        match out.flush() {
            Err(error) if error.kind() == ErrorKind::WouldBlock => sleep(Duration::from_millis(1)),
            Err(error) if error.kind() == ErrorKind::BrokenPipe => return Ok(()),
            result => return result,
        }
    }
}

pub fn print(text: &str) -> std::io::Result<()> {
    write(&format!("{text}\n"))
}

pub fn print_json(value: &Json) -> std::io::Result<()> {
    print(&value.to_pretty())
}

/// Without control codes, which could change what the terminal shows.
pub fn plain(text: &str) -> String {
    text.chars()
        .filter(|character| !matches!(character, '\0'..='\u{8}' | '\u{a}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        .collect()
}
