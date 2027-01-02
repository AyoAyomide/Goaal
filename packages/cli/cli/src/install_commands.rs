//! `goaal connect`, `disconnect` and `uninstall`.
use std::path::{Path, PathBuf};
use std::{env, fs};

use goaal_base::Json;

use crate::command_line::Call;
use crate::connect::{AGENTS, McpCommand, Status, agents_named, connect, disconnect, find_program, this_program};
use crate::goal_commands::confirm;
use crate::output::print;
use crate::server::{home_dir, saved_place, stop};
use crate::{App, Error, online, runtime};

/// The installer (packages/app/public/install.sh) adds this line, then a PATH line.
const PATH_MARKER: &str = "# Added by the Goaal installer";
const PROFILES: [&str; 5] = [".zshrc", ".bashrc", ".bash_profile", ".profile", ".config/fish/config.fish"];

/// Runs the command if it is one of these. False when it is not. The exit code of `connect` is 1 when
/// it found no agent.
pub fn run(app: &App, call: &Call) -> Result<Option<u8>, Error> {
    let data = call.global.get("dataDir").and_then(Json::as_str);
    let agent = call.args.first().and_then(Json::as_str);
    let is_on = |name: &str| call.options.get(name).is_some_and(Json::is_truthy);
    match call.path.as_str() {
        "connect" => {
            let command = McpCommand::new(data)?;
            if is_on("print") {
                print(&command.snippet())?;
                return Ok(Some(0));
            }
            let results = connect(&agents_named(agent)?, &command)?;
            for result in &results {
                print(&result.line())?;
            }
            if results.iter().all(|result| result.status != Status::Connected) {
                print("\nNo supported agent was found. Add Goaal to your agent with these settings:\n")?;
                print(&command.snippet())?;
                return Ok(Some(1));
            }
        }
        "disconnect" => {
            for result in disconnect(&agents_named(agent)?, None)? {
                print(&result.line())?;
            }
        }
        "uninstall" => uninstall(app, &McpCommand::new(data)?, is_on("yes"), is_on("deleteData"))?,
        _ => return Ok(None),
    }
    Ok(Some(0))
}

fn uninstall(app: &App, command: &McpCommand, is_sure: bool, delete_data: bool) -> Result<(), Error> {
    let program = this_program()?;
    if program.components().any(|part| part.as_os_str() == "node_modules") {
        return Err("This Goaal was installed with npm or runs from source. Remove it with npm uninstall -g goaal.".into());
    }
    let data = app.directory();
    let shown = data.display();
    if !is_sure {
        let what = if delete_data { format!("Goaal and ALL your goals in {shown}") } else { format!("Goaal (your goals in {shown} are kept)") };
        if !confirm(&format!("Remove {what}?"))? {
            return Ok(print("Nothing was removed. Pass --yes to skip this question.")?);
        }
    }
    let _ = runtime()?.block_on(stop(data));
    for result in disconnect(&AGENTS, Some(command))? {
        print(&result.line())?;
    }
    for file in remove_path_lines(&home_dir()?)? {
        print(&format!("Removed Goaal from PATH in {}", file.display()))?;
    }
    #[cfg(windows)]
    if let Some(folder) = program.parent()
        && windows::remove_path(folder)
    {
        print("Removed Goaal from your user PATH")?;
    }
    if let Some(cache) = remove_unpacked_app() {
        print(&format!("Removed the unpacked app from {}", cache.display()))?;
    }
    if let Ok(place) = saved_place() {
        let _ = fs::remove_file(place);
    }
    // It holds a key or a sign-in.
    let _ = online::forget();
    if delete_data {
        if data.exists() {
            fs::remove_dir_all(data)?;
        }
        print(&format!("Deleted your Goaal data in {shown}"))?;
    } else if data.exists() {
        print(&format!("Kept your goals in {shown}"))?;
    }
    #[cfg(windows)]
    windows::remove_program(&program)?;
    #[cfg(not(windows))]
    fs::remove_file(&program)?;
    print(&format!("Removed {}. Goaal is uninstalled.", program.display()))?;
    if find_program("goaal-server").is_some() {
        print("Its server is still installed. Remove it with: npm uninstall -g goaal-server")?;
    }
    Ok(())
}

/// Removes the two lines that install.sh added to shell profiles.
fn remove_path_lines(home: &Path) -> Result<Vec<PathBuf>, Error> {
    let mut changed = Vec::new();
    for name in PROFILES {
        let file = home.join(name);
        // A profile with bytes that are no text stays as it is: writing it back would change them.
        let Ok(text) = fs::read_to_string(&file) else { continue };
        let mut lines: Vec<&str> = text.split('\n').collect();
        let Some(index) = lines.iter().position(|line| line.trim() == PATH_MARKER) else { continue };
        lines.drain(index..(index + 2).min(lines.len()));
        if index > 0 && lines[index - 1].is_empty() && lines.get(index).is_none_or(|line| line.is_empty()) {
            lines.remove(index - 1);
        }
        fs::write(&file, lines.join("\n"))?;
        changed.push(file);
    }
    Ok(changed)
}

/// Goaal 1.x unpacked its web app to `app-<build>` in a cache folder. This version doesn't.
fn remove_unpacked_app() -> Option<PathBuf> {
    let variable = |name: &str| env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    let home = home_dir().ok()?;
    let cache = if let Some(folder) = variable("GOAAL_CACHE_DIR") {
        folder
    } else if cfg!(target_os = "macos") {
        home.join("Library").join("Caches").join("goaal")
    } else if cfg!(windows) {
        variable("LOCALAPPDATA").unwrap_or_else(|| home.join("AppData").join("Local")).join("goaal").join("cache")
    } else {
        variable("XDG_CACHE_HOME").unwrap_or_else(|| home.join(".cache")).join("goaal")
    };
    let mut removed = false;
    for entry in fs::read_dir(&cache).ok()?.flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with("app-")) {
        removed |= fs::remove_dir_all(entry.path()).is_ok();
    }
    // Only when nothing else is in it.
    let _ = fs::remove_dir(&cache);
    removed.then_some(cache)
}

#[cfg(windows)]
mod windows {
    use std::os::windows::process::CommandExt as _;
    use std::path::Path;
    use std::process::{Command, Stdio};

    use crate::Error;

    const NO_WINDOW: u32 = 0x0800_0000;

    /// Windows keeps PATH in the registry. install.ps1 added the program's folder to the user's PATH.
    pub fn remove_path(folder: &Path) -> bool {
        let script = "$p=[Environment]::GetEnvironmentVariable('Path','User'); $n=(($p -split ';') | Where-Object { $_ -and $_ -ne $env:GOAAL_FOLDER }) -join ';'; if ($n -ne $p) { [Environment]::SetEnvironmentVariable('Path',$n,'User'); 'changed' }";
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("GOAAL_FOLDER", folder)
            .creation_flags(NO_WINDOW)
            .output();
        output.is_ok_and(|output| String::from_utf8_lossy(&output.stdout).contains("changed"))
    }

    /// A running .exe can't delete itself: move it aside, and let a short-lived PowerShell process
    /// delete it once this program has ended.
    pub fn remove_program(file: &Path) -> Result<(), Error> {
        let mut aside = file.as_os_str().to_owned();
        aside.push(format!(".{}.old", std::process::id()));
        std::fs::rename(file, &aside)?;
        let script = "Start-Sleep -Seconds 2; Remove-Item -LiteralPath $env:GOAAL_OLD -Force -ErrorAction SilentlyContinue";
        Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("GOAAL_OLD", &aside)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(NO_WINDOW)
            .spawn()?;
        if let Some(folder) = file.parent() {
            let _ = std::fs::remove_dir(folder);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_only_the_lines_of_the_installer() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join(".zshrc");
        for (before, after) in [
            ("a\n\n# Added by the Goaal installer\nexport PATH=x\n", "a\n"),
            ("a\n\n# Added by the Goaal installer\nexport PATH=x\nb\n", "a\n\nb\n"),
            ("# Added by the Goaal installer", ""),
        ] {
            fs::write(&file, before).unwrap();
            assert_eq!(remove_path_lines(home.path()).unwrap(), std::slice::from_ref(&file));
            assert_eq!(fs::read_to_string(&file).unwrap(), after);
        }
        assert!(remove_path_lines(home.path()).unwrap().is_empty());
    }
}
