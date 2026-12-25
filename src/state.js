import fs from 'node:fs';

export function defaultState({ thresholdRemainingCredits = 1000 } = {}) {
  return {
    version: 1,
    thresholdRemainingCredits,
    reasonTemplate: '',
    scheduler: {
      mode: 'idle',
      nextIntervalMin: 25,
      rateCreditsPerMin: null,
      computedAt: null,
    },
    lastSubmission: null,
    history: [],
  };
}

export function appendHistory(state, entry, { cap = 200 } = {}) {
  state.history = [...(state.history || []), entry].slice(-cap);
  return state;
}

export function loadState(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function saveState(file, state) {
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
}
