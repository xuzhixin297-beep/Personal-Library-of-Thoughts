import { createHash } from 'node:crypto';
import { validateEntry, MAX_BATCH } from './store.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clone = value => structuredClone(value);
const required = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${label} is required`);
  return value;
};
export function validateEvidenceRef(ref) {
  required(ref, 'evidenceRef');
  if (ref !== ref.trim() || /[\\\x00-\x1f?#%:]/u.test(ref) || ref.startsWith('/') || ref.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new TypeError('evidenceRef must be a local relative path without traversal or URL');
  }
  return ref;
}
function exactDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
export function inspectObservation(observation) {
  const reasons = [];
  if (observation.datePrecision !== 'day' || !exactDate(observation.publishedAt)) reasons.push('uncertain-date');
  if (observation.textComplete !== true || observation.truncated !== false) reasons.push('incomplete-text');
  if (observation.expanded !== true) reasons.push('not-expanded');
  if (observation.authorVerified !== true || typeof observation.authorId !== 'string' || !observation.authorId.trim()) reasons.push('unverified-author');
  if (!['moments', 'wechat'].includes(observation.sourceType)) reasons.push('invalid-source');
  let entry;
  try {
    entry = validateEntry({ title: observation.title, body: observation.body, sourceType: observation.sourceType, sourceUrl: observation.sourceUrl, publishedAt: observation.publishedAt, topics: observation.topics });
  } catch { reasons.push('invalid-entry'); }
  return { reasons, entry: reasons.length ? null : entry };
}

/** Pure in-memory boundary. No desktop, network, filesystem, OCR or storage side effects. */
export class CaptureSession {
  #accountId; #limits; #state = 'running'; #reason = null; #pages = []; #items = new Map(); #fingerprints = new Set(); #idle = 0;
  constructor({ accountId, maxPages = 100, maxItems = 500, maxNoNewPages = 3 } = {}) {
    this.#accountId = required(accountId, 'accountId');
    for (const [name, value] of Object.entries({ maxPages, maxItems, maxNoNewPages })) {
      if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer`);
    }
    this.#limits = { maxPages, maxItems, maxNoNewPages };
  }
  #stop(reason) { this.#state = 'stopped'; this.#reason = reason; }
  #assertAccount(accountId) { if (accountId !== this.#accountId) throw new Error('account-mismatch'); }
  observePage(page) {
    if (this.#state !== 'running') throw new Error(`session-${this.#state}`);
    this.#assertAccount(page?.accountId);
    required(page.fingerprint, 'fingerprint');
    if (!Array.isArray(page.items)) throw new TypeError('page.items must be an array');
    // Validate the entire page before accepting anything: a foreign item cannot partially enter.
    for (const item of page.items) {
      this.#assertAccount(item?.accountId);
      if (!Array.isArray(item.evidenceRefs) || !item.evidenceRefs.length) throw new TypeError('evidenceRefs required');
      item.evidenceRefs.forEach(validateEvidenceRef);
    }
    const raw = clone(page);
    this.#pages.push(raw);
    if (this.#fingerprints.has(raw.fingerprint)) { this.#stop('repeated-fingerprint'); return this.snapshot(); }
    this.#fingerprints.add(raw.fingerprint);
    let added = 0;
    for (const observation of raw.items) {
      // Date is part of identity; whitespace/NFC differences across OCR pages are stable.
      const id = hash([this.#accountId, observation.sourceType, observation.authorId ?? '', observation.publishedAt ?? '', observation.datePrecision ?? '', String(observation.body ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim(), observation.sourceUrl ?? '']);
      const inspected = inspectObservation(observation);
      if (observation.authorId !== this.#accountId) {
        inspected.reasons.push('author-account-mismatch');
        inspected.entry = null;
      }
      const existing = this.#items.get(id);
      if (existing) {
        existing.observations.push(clone(observation));
        // A complete later observation can repair an incomplete candidate, never confirm it.
        if (existing.reasons.length && !inspected.reasons.length) Object.assign(existing, inspected);
        continue;
      }
      this.#items.set(id, { id, ...inspected, observations: [clone(observation)], confirmation: null });
      added++;
      if (this.#items.size >= this.#limits.maxItems) { this.#stop('max-items'); break; }
    }
    this.#idle = added ? 0 : this.#idle + 1;
    if (this.#state === 'running') {
      if (raw.endOfVisibleHistory === true) this.#stop('visible-history-end');
      else if (this.#pages.length >= this.#limits.maxPages) this.#stop('max-pages');
      else if (this.#idle >= this.#limits.maxNoNewPages) this.#stop('no-new-items');
    }
    return this.snapshot();
  }
  confirm(id, { accountId, by, reviewer } = {}) {
    if (this.#state === 'cancelled') throw new Error('session-cancelled');
    this.#assertAccount(accountId);
    if (by !== 'human') throw new Error('human-confirmation-required');
    required(reviewer, 'reviewer');
    const item = this.#items.get(id);
    if (!item) throw new Error('unknown-item');
    if (item.reasons.length) throw new Error(`needs-review: ${item.reasons.join(', ')}`);
    item.confirmation = { by, reviewer, accountId };
    return this.snapshot();
  }
  pause() { if (this.#state === 'running') { this.#state = 'paused'; this.#reason = 'paused'; } return this.snapshot(); }
  resume() { if (this.#state !== 'paused') throw new Error('session-not-paused'); this.#state = 'running'; this.#reason = null; return this.snapshot(); }
  cancel() { this.#state = 'cancelled'; this.#reason = 'cancelled'; return this.snapshot(); }
  toImportPayload() {
    if (this.#state === 'cancelled') throw new Error('session-cancelled');
    const entries = [...this.#items.values()].filter(item => item.confirmation && !item.reasons.length).map(item => clone(item.entry));
    // Importer accepts 1..MAX_BATCH; caller must not submit empty payloads.
    if (entries.length > MAX_BATCH) throw new Error('import-batch-limit');
    return { entries };
  }
  snapshot() {
    return clone({ accountId: this.#accountId, state: this.#state, reason: this.#reason, limits: this.#limits, coverage: { complete: false, scope: 'observed-visible-pages-only', pagesObserved: this.#pages.length, uniqueItems: this.#items.size }, pages: this.#pages, items: [...this.#items.values()].map(item => ({ ...item, status: item.reasons.length ? 'needs-review' : item.confirmation ? 'confirmed' : 'awaiting-confirmation' })) });
  }
}
