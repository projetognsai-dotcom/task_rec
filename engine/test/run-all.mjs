#!/usr/bin/env node
// Runs every engine test file one after the other (each starts its own engine + fixture servers).
//   node test/run-all.mjs            all suites
//   node test/run-all.mjs runner     only files whose name contains "runner"
// Set TR_SHOTS_DIR=<folder> to keep the screenshots/PDF previews used for the visual check.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const filter = process.argv[2] || '';
const files = fs.readdirSync(here).filter((f) => f.endsWith('.test.mjs') && f.includes(filter)).sort().map((f) => path.join(here, f));
if (!files.length) { console.error('Nenhum arquivo de teste encontrado.'); process.exit(1); }
if (process.env.TR_SHOTS_DIR) fs.mkdirSync(process.env.TR_SHOTS_DIR, { recursive: true });
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', ...files], { stdio: 'inherit', cwd: path.resolve(here, '..') });
process.exit(r.status ?? 1);
