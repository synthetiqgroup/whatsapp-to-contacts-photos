#!/usr/bin/env node
// Validation tool: signed `ping`, then `list` summarized (counts only, no number printed).
// Read-only: changes nothing in Google Contacts.
// Usage: npm run google-check
import { webAppUrl } from '../src/config.js';
import { callWebApp } from '../src/google.js';

try {
  const url = await webAppUrl();
  const started = Date.now();
  const pong = await callWebApp(url, 'ping');
  console.log(`ping: ${JSON.stringify(pong)} (${Date.now() - started} ms)`);

  const t = Date.now();
  const { contacts } = await callWebApp(url, 'list');
  const states = {};
  let numbers = 0;
  for (const c of contacts) {
    states[c.photo.state] = (states[c.photo.state] || 0) + 1;
    numbers += c.numbers.length;
  }
  console.log(`list: ${contacts.length} contacts, ${numbers} numbers, photo states ${JSON.stringify(states)} (${Date.now() - t} ms)`);
} catch (err) {
  console.error('Google check failed:', err.message);
  process.exitCode = 1;
}
