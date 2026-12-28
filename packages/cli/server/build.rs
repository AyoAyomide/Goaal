// Builds the web app (dist/) into the program: a list of every file, its address and its bytes.
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::{env, fs};

fn main() {
    let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../dist");
    println!("cargo::rerun-if-changed={}", dist.display());
    let mut files = Vec::new();
    collect(&dist, &mut files);
    if !files.iter().any(|file| file.ends_with("index.html")) {
        println!("cargo::error=The web app is not built. Run `npm ci` and `npm run build:web` first.");
        return;
    }
    files.sort();
    let mut list = String::from("[\n");
    for file in files {
        let address = file.strip_prefix(&dist).unwrap().to_str().unwrap().replace('\\', "/");
        let path = file.canonicalize().unwrap();
        writeln!(list, "    ({address:?}, include_bytes!({:?})),", path.to_str().unwrap()).unwrap();
    }
    list.push(']');
    fs::write(PathBuf::from(env::var("OUT_DIR").unwrap()).join("files.rs"), list).unwrap();
}

fn collect(folder: &Path, files: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(&path, files);
        } else {
            files.push(path);
        }
    }
}
