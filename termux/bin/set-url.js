#!/usr/bin/env node
// Saves the Apps Script web app URL in the local config (outside the repository).
// Usage: npm run set-url -- https://script.google.com/macros/s/<deployment id>/exec
import { configPath, readConfig, writeConfig } from '../src/config.js';
import { isWebAppUrl } from '../src/google.js';

const url = process.argv[2];
if (!isWebAppUrl(url)) {
  console.error('Usage: npm run set-url -- https://script.google.com/macros/s/<deployment id>/exec');
  process.exit(2);
}
await writeConfig({ ...(await readConfig()), webAppUrl: url });
console.log(`Saved in ${configPath()}`);
