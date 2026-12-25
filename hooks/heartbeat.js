#!/usr/bin/env node
// Zero-dependency lifecycle hook: stdin JSON -> one line in activity.jsonl.
// Usage: node hooks/heartbeat.js <path-to-activity.jsonl>
// Wire it to UserPromptSubmit / PostToolUse / Stop (fail-open, always exits 0).
import { appendEvent } from '../src/activity.js';

const file = process.argv[2] || process.env.QUOTA_GUARD_ACTIVITY;
if (!file) process.exit(0);

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
});
process.stdin.on('end', () => {
  try {
    let raw = {};
    try {
      raw = JSON.parse(input || '{}');
    } catch {
      // non-JSON stdin: record a bare event
    }
    appendEvent(file, raw);
  } catch {
    // never block the host session
  }
  process.exit(0);
});
