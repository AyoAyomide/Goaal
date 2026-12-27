//! `goaal self-check`: tries each part once. CI runs it on every system, on the file that ships.
use std::sync::mpsc;
use std::time::Duration;

use goaal_rules::Rules;
use goaal_sharing::{crypto, net::Net};

use crate::{Error, codex};

pub async fn run() -> Result<(), Error> {
    let folder = tempfile::tempdir()?;

    let answer = Rules::new()?.call("mergeWorkspace", r#"[{"a":1,"b":1},{"a":2,"b":1},{"a":1,"b":3}]"#)?;
    check(answer.starts_with(r#"{"value":{"a":2,"b":3}"#), "runs the shared rules")?;

    let (sender, changes) = mpsc::channel();
    let watcher = goaal_server::watch(folder.path(), move || {
        let _ = sender.send(());
    })?;
    let database = goaal_store::open_database(&folder.path().join("goaal.db"))?;
    database.execute_batch("CREATE TABLE goals (title TEXT); INSERT INTO goals VALUES ('Zoë 👍');")?;
    let title: String = database.query_row("SELECT title FROM goals", [], |row| row.get(0))?;
    check(title == "Zoë 👍", "saves to a database")?;
    check(changes.recv_timeout(Duration::from_secs(10)).is_ok(), "notices a changed file")?;
    drop((watcher, database));

    let key = crypto::generate_key();
    let payload = crypto::encrypt_goal(&key, "share", &title)?;
    check(crypto::decrypt_goal(&key, "share", &payload)? == title, "encrypts and opens a goal")?;

    let listener = goaal_server::listen(0).await?;
    let address = listener.local_addr()?;
    let server = tokio::spawn(goaal_server::serve(listener));
    let net = Net::new()?;
    let page = net.http.get(format!("http://{address}/")).send().await?.error_for_status()?.text().await?;
    check(page.contains("<div id=\"app\""), "serves the web app")?;
    // There is no relay here, so a clear refusal is the right answer.
    check(net.socket(&format!("ws://{address}/api/none")).await.is_err(), "can ask for a WebSocket")?;
    server.abort();

    check(codex::with_server("", "goaal", &["mcp"])?.contains("[mcp_servers.goaal]"), "writes Codex settings")?;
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
