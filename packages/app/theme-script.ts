// src/theme.ts must run as a plain (non-module) script before the page paints, so it is compiled on its own to
// /theme.js instead of joining the app bundle. The website uses it too: packages/website/build.ts.
import { readFileSync } from 'node:fs';
import ts from 'typescript';

export const compileTheme = (): string => ts.transpileModule(readFileSync(new URL('./src/theme.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None, removeComments: true },
}).outputText;
