//! `goaal __background start|stop|status|pair|unpair|config|events`: the commands of
//! packages/cli/bin/goaal.ts that are about the background app, to test it before phase 5 brings the
//! real command line. Only the parts that the tests use.
use std::path::Path;

use goaal_base::{Object, Text};
use goaal_server::preview::{open_in_browser, parse_port, resolve_directory, start, status, stop};
use goaal_server::{Pairing, Settings, listen_events};
use goaal_store::Repository;

use crate::{Error, VERSION};

pub async fn run(args: &[String]) -> Result<(), Error> {
    command(args).await.map_err(|error| format!("Error: {error}").into())
}

async fn command(args: &[String]) -> Result<(), Error> {
    let has = |flag: &str| args.iter().any(|arg| arg == flag);
    let after = |flag: &str| args.iter().position(|arg| arg == flag).and_then(|place| args.get(place + 1)).map(String::as_str);
    let directory = after("--data-dir").map(Path::new);
    let port = after("--port").map(parse_port).transpose()?;
    let folder = resolve_directory(directory)?;
    let repository = Repository::new(&folder)?;
    let settings = Settings::new(&folder);
    let pairing = Pairing::new(&folder);
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["status", ..] => println!("{}", status(directory).await?.to_json().to_pretty()),
        ["stop", ..] => println!("{}", stop(directory).await?.to_json().to_pretty()),
        ["events", ..] => listen_events(directory, has("--once")).await?,
        ["unpair", ..] => {
            let count = pairing.revoke_all()?;
            println!("Unpaired {count} browser{}.", if count == 1 { "" } else { "s" });
        }
        ["config", "get"] => println!("{}", settings.read(&*repository.rules()?)?.to_pretty()),
        ["config", "set", key, value] => {
            let key = if *key == "hosted-url" { "hostedUrl" } else { key };
            let change: Object = [(key, Text::from(*value))].into_iter().collect();
            println!("{}", settings.write(change, &*repository.rules()?)?.to_pretty());
        }
        ["pair", ..] => {
            let started = start(directory, port, VERSION).await?;
            let settings = settings.read(&*repository.rules()?)?;
            let code = pairing.create_code()?.code;
            let link = format!("{}#pair={code}&port={}", Text::from(settings["hostedUrl"].as_str().unwrap_or_default()), started.running.port);
            println!("Pairing code: {code} (works once, for 10 minutes)\nOr open: {link}");
            if has("--open") && open_in_browser(&link).await.is_err() {
                eprintln!("Could not open a browser.");
            }
        }
        _ => {
            if has("--hosted") && has("--local") {
                return Err("Use either --hosted or --local.".into());
            }
            let started = start(directory, port, VERSION).await?;
            let url = started.running.url();
            println!("Goaal {} at {url}", if started.already_running { "is already running" } else { "is running in the background" });
            if started.updated {
                println!("An older Goaal was still running. This version replaced it.");
            }
            println!("Use goaal status to check it, or goaal stop to shut it down.");
            if has("--no-open") {
                return Ok(());
            }
            let settings = settings.read(&*repository.rules()?)?;
            let hosted = settings["hostedUrl"].as_str().unwrap_or_default();
            let is_hosted = has("--hosted") || (!has("--local") && settings["open"] == "hosted");
            let link = if is_hosted { format!("{hosted}#pair={}&port={}", pairing.create_code()?.code, started.running.port) } else { url.clone() };
            if open_in_browser(&link).await.is_err() {
                eprintln!("Could not open a browser. Open {} yourself.", if is_hosted { hosted } else { &url });
            }
        }
    }
    Ok(())
}
