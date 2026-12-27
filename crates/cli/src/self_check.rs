//! `goaal self-check`: tries each part once. CI runs it on every system, on the file that ships.
use std::sync::mpsc;
use std::time::Duration;

use goaal_base::object;
use goaal_rules::Rules;
use goaal_sharing::{crypto, net::Net};
use goaal_store::Database;

use crate::{Error, codex};

pub async fn run() -> Result<(), Error> {
    let folder = tempfile::tempdir()?;

    let (base, mine, theirs) = (object! { "a": 1, "b": 1 }, object! { "a": 2, "b": 1 }, object! { "a": 1, "b": 3 });
    let answer = Rules::new()?.ask("mergeWorkspace", &[&base, &mine, &theirs])?;
    check(answer == object! { "a": 2, "b": 3 }, "runs the shared rules")?;

    let (sender, changes) = mpsc::channel();
    let watcher = goaal_server::watch(folder.path(), move |_| {
        let _ = sender.send(());
    })?;
    let database = Database::open(&folder.path().join("goaal.db"))?;
    database.exec("CREATE TABLE goals (title TEXT); INSERT INTO goals VALUES ('Zoë 👍');")?;
    let title = database.first("SELECT title FROM goals", [], |row| row.get::<_, String>(0))?.unwrap_or_default();
    check(title == "Zoë 👍", "saves to a database")?;
    check(changes.recv_timeout(Duration::from_secs(10)).is_ok(), "notices a changed file")?;
    drop((watcher, database));

    let key = crypto::generate_key();
    let payload = crypto::encrypt_goal(&key, "share", &title)?;
    check(crypto::decrypt_goal(&key, "share", &payload)? == title, "encrypts and opens a goal")?;

    let listener = goaal_server::listen(0).await?;
    let address = listener.local_addr()?;
    let server = {
        let data = folder.path().join("data");
        tokio::spawn(async move { goaal_server::serve(listener, &data, crate::VERSION).await })
    };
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
