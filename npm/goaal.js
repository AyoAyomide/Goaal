// Runs the goaal program for this system. npm installs it as one of the optional packages below.
// `goaal connect` saves the path of that program, so agents start it without Node.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants } from 'node:os';

const SYSTEMS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'];

function program() {
  // Windows on Arm runs the x64 program.
  const system = process.platform === 'win32' ? 'win32-x64' : `${process.platform}-${process.arch}`;
  if (!SYSTEMS.includes(system)) throw new Error(`Goaal has no program for ${system}.`);
  const name = `goaal-cli-${system}/${process.platform === 'win32' ? 'goaal.exe' : 'goaal'}`;
  try { return createRequire(import.meta.url).resolve(name); }
  catch { throw new Error(`The package goaal-cli-${system} is missing. Install Goaal again without --omit=optional or --no-optional.`); }
}

export function run(args) {
  let child;
  try { child = spawn(program(), args, { stdio: 'inherit' }); }
  catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  child.on('error', error => {
    console.error(`Error: Goaal could not start (${error.message}).`);
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => { process.exitCode = code ?? 128 + (constants.signals[signal] ?? 0); });
}
