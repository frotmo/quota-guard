import fs from 'node:fs';
import path from 'node:path';

export function normalizeEvent(raw, now = Date.now()) {
  const e = raw && typeof raw === 'object' ? raw : {};
  const tsRaw = e.ts ?? e.timestamp ?? e.time ?? now;
  const ts = typeof tsRaw === 'number' ? tsRaw : Date.parse(tsRaw);
  return {
    ts: Number.isFinite(ts) ? ts : now,
    event: String(e.event ?? e.hook_event_name ?? e.hookEventName ?? 'unknown'),
    session: e.session ?? e.session_id ?? e.sessionId ?? null,
    model: e.model ?? e.model_name ?? e.modelName ?? null,
  };
}

// Appends one JSONL heartbeat line, keeping the file bounded to maxLines.
export function appendEvent(file, rawEvent, { maxLines = 2000, now = Date.now() } = {}) {
  const event = normalizeEvent(rawEvent, now);
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  let lines = [];
  try {
    lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  lines.push(JSON.stringify(event));
  if (lines.length > maxLines) lines = lines.slice(-maxLines);
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
  return event;
}

export function readEvents(file, { limit = 500 } = {}) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    return lines
      .slice(-limit)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}
