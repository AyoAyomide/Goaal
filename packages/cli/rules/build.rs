// The rules are made by scripts/build-rules.ts. Say so when they are missing.
fn main() {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../generated/rules.js");
    println!("cargo::rerun-if-changed={file}");
    if !std::path::Path::new(file).exists() {
        println!("cargo::error=The shared rules are not built. Run `npm ci` and `npm run build:rules` first.");
    }
}
