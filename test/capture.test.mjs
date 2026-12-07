import test from 'node:test';
import assert from 'node:assert/strict';
import { CaptureSession, validateEvidenceRef } from '../lib/capture.mjs';
import { LibraryStore } from '../lib/store.mjs';

const item = (overrides = {}) => ({ accountId: 'me', authorId: 'me', authorVerified: true, sourceType: 'moments', title: '一条记录', body: '完整正文', publishedAt: '2026-12-01', datePrecision: 'day', textComplete: true, truncated: false, expanded: true, evidenceRefs: ['evidence/page-1.png'], ...overrides });
const page = (fingerprint, items = [item()], overrides = {}) => ({ accountId: 'me', fingerprint, items, ...overrides });
const confirm = (session, id) => session.confirm(id, { accountId: 'me', by: 'human', reviewer: '本人' });

test('requires bound account and atomically rejects page/item account mismatches', () => {
  assert.throws(() => new CaptureSession(), /accountId/);
  const session = new CaptureSession({ accountId: 'me' });
  assert.throws(() => session.observePage(page('a', [], { accountId: 'other' })), /account-mismatch/);
  assert.throws(() => session.observePage(page('a', [item(), item({ accountId: 'other' })])), /account-mismatch/);
  assert.equal(session.snapshot().coverage.pagesObserved, 0);
  assert.equal(session.snapshot().items.length, 0);
});

test('verified foreign author cannot impersonate the bound self account', () => {
  const session = new CaptureSession({ accountId: 'me' });
  const result = session.observePage(page('a', [item({ authorId: 'other', authorVerified: true })]));
  assert.equal(result.items[0].status, 'needs-review');
  assert.ok(result.items[0].reasons.includes('author-account-mismatch'));
  assert.throws(() => confirm(session, result.items[0].id), /needs-review/);
  assert.deepEqual(session.toImportPayload(), { entries: [] });
});

test('uncertain, invalid dates and incomplete/unverified content remain review-only', () => {
  for (const change of [{ datePrecision: 'month' }, { publishedAt: '昨天' }, { publishedAt: '2026-02-30' }, { textComplete: false }, { truncated: true }, { expanded: false }, { authorVerified: false }, { authorId: '' }]) {
    const session = new CaptureSession({ accountId: 'me' });
    const result = session.observePage(page('a', [item(change)]));
    assert.equal(result.items[0].status, 'needs-review');
    assert.throws(() => confirm(session, result.items[0].id), /needs-review/);
    assert.deepEqual(session.toImportPayload(), { entries: [] });
  }
});

test('OCR flags do not constitute human confirmation; export matches existing import schema', () => {
  const session = new CaptureSession({ accountId: 'me' });
  const raw = page('a', [item({ humanConfirmed: true })]);
  const result = session.observePage(raw);
  raw.items[0].body = 'mutated';
  assert.equal(result.items[0].status, 'awaiting-confirmation');
  assert.equal(session.toImportPayload().entries.length, 0);
  assert.throws(() => session.confirm(result.items[0].id, { accountId: 'me', by: 'ocr', reviewer: 'engine' }), /human-confirmation/);
  assert.throws(() => session.confirm(result.items[0].id, { accountId: 'other', by: 'human', reviewer: 'x' }), /account-mismatch/);
  confirm(session, result.items[0].id);
  const payload = session.toImportPayload();
  assert.equal(new LibraryStore('unused').preview(payload).accepted, 1);
  payload.entries[0].body = 'mutated export';
  assert.equal(session.snapshot().pages[0].items[0].body, '完整正文');
  assert.equal(session.toImportPayload().entries[0].body, '完整正文');
});

test('deduplicates cross-page whitespace differences while preserving every observation', () => {
  const session = new CaptureSession({ accountId: 'me' });
  session.observePage(page('a', [item({ body: '完整 正文' })]));
  const result = session.observePage(page('b', [item({ body: '完整\n正文', evidenceRefs: ['evidence/page-2.png'] })]));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].observations.length, 2);
  assert.equal(result.pages.length, 2);
  assert.deepEqual(result.items[0].observations[1].evidenceRefs, ['evidence/page-2.png']);
});

test('later complete observation repairs a candidate without deleting raw OCR or auto-confirming', () => {
  const session = new CaptureSession({ accountId: 'me' });
  session.observePage(page('a', [item({ expanded: false })]));
  const result = session.observePage(page('b'));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].status, 'awaiting-confirmation');
  assert.equal(result.items[0].observations[0].expanded, false);
  result.pages[0].items[0].body = 'external mutation';
  assert.equal(session.snapshot().pages[0].items[0].body, '完整正文');
  assert.equal(session.toImportPayload().entries.length, 0);
});

test('same content on different dates remains distinct in collection and export', () => {
  const session = new CaptureSession({ accountId: 'me' });
  const result = session.observePage(page('a', [item(), item({ publishedAt: '2026-12-02' })]));
  assert.equal(result.items.length, 2);
  result.items.forEach(candidate => confirm(session, candidate.id));
  assert.deepEqual(session.toImportPayload().entries.map(entry => entry.publishedAt), ['2026-12-01', '2026-12-02']);
});

test('enforces max pages/items and no-new-item budgets with explicit reasons', () => {
  assert.throws(() => new CaptureSession({ accountId: 'me', maxPages: 0 }), /positive integer/);
  const pages = new CaptureSession({ accountId: 'me', maxPages: 1 });
  assert.equal(pages.observePage(page('a')).reason, 'max-pages');
  assert.throws(() => pages.observePage(page('b')), /session-stopped/);
  const items = new CaptureSession({ accountId: 'me', maxItems: 1 });
  const result = items.observePage(page('a', [item(), item({ body: 'second' })]));
  assert.equal(result.reason, 'max-items');
  assert.equal(result.items.length, 1);
  assert.equal(result.pages[0].items.length, 2);
  const idle = new CaptureSession({ accountId: 'me', maxNoNewPages: 2 });
  idle.observePage(page('a')); idle.observePage(page('b'));
  assert.equal(idle.observePage(page('c')).reason, 'no-new-items');
});

test('repeated fingerprint, including a loop to older page, stops and retains raw evidence', () => {
  const session = new CaptureSession({ accountId: 'me' });
  session.observePage(page('a')); session.observePage(page('b', []));
  const result = session.observePage(page('a'));
  assert.equal(result.reason, 'repeated-fingerprint');
  assert.equal(result.pages.length, 3);
  assert.equal(result.coverage.complete, false);
});

test('pause/resume/cancel and visible end never imply full coverage', () => {
  const session = new CaptureSession({ accountId: 'me' });
  assert.equal(session.pause().state, 'paused');
  assert.throws(() => session.observePage(page('a')), /session-paused/);
  assert.equal(session.resume().state, 'running');
  assert.equal(session.observePage(page('a', [], { endOfVisibleHistory: true })).reason, 'visible-history-end');
  assert.equal(session.snapshot().coverage.complete, false);
  assert.throws(() => session.resume(), /not-paused/);
  assert.equal(session.cancel().reason, 'cancelled');
  assert.throws(() => session.toImportPayload(), /session-cancelled/);
});

test('allows only safe local relative evidence paths', () => {
  for (const ref of ['../secret', 'evidence/../secret', '/tmp/a', 'C:/a', 'C:\\a', 'https://example.com/a', '//host/a', 'evidence/%2e%2e/a', 'a\\b', './a']) assert.throws(() => validateEvidenceRef(ref));
  assert.equal(validateEvidenceRef('evidence/朋友圈 1.png'), 'evidence/朋友圈 1.png');
});
