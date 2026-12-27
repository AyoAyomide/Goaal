#!/usr/bin/env node
import { run } from './goaal.js';

run(['mcp', ...process.argv.slice(2)]);
