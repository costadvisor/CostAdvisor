/* New sourcing (profiles round, Phase B): what the request screens share.
 *
 * The codes and their labels come from GET /api/sourcing/vocabulary (the
 * owner's words, kept in backend/app/models/sourcing.py), fetched once per
 * page load. The stage strip groups the nine stages into the owner's four
 * steps: Invited → Info → Sample → Quote; Declined and No response end a
 * supplier's part in the request. */
import { useEffect, useState } from 'react';
import api from '../../api';
import { normalizeRegion } from '../intel';

let vocabPromise = null;

export function loadVocab() {
  if (!vocabPromise) {
    vocabPromise = api.get('/api/sourcing/vocabulary').then((r) => r.data).catch((err) => {
      vocabPromise = null;
      throw err;
    });
  }
  return vocabPromise;
}

/* The vocabulary, or null while it loads. */
export function useVocab() {
  const [vocab, setVocab] = useState(null);
  useEffect(() => {
    let live = true;
    loadVocab().then((v) => { if (live) setVocab(v); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return vocab;
}

/* The label of a code in one vocabulary list ("quote_received" → "Quote received"). */
export function labelOf(list, code) {
  if (!code) return '';
  const hit = (list || []).find((x) => x.code === code);
  return hit ? hit.label : code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/* The strip's four steps, each with the stages it covers in order. */
export const STEPS = [
  { key: 'invited', label: 'Invited', stages: ['invited'] },
  { key: 'info', label: 'Info', stages: ['info_requested', 'info_received'] },
  { key: 'sample', label: 'Sample', stages: ['sample_requested', 'sample_received'] },
  { key: 'quote', label: 'Quote', stages: ['quote_requested', 'quote_received'] },
];
export const ENDED = ['declined', 'no_response'];

/* Where one stage sits on the strip: the step index and whether that step's
 * item was received (full) or only requested (half). Ended stages: null. */
export function stagePos(stage) {
  for (let i = 0; i < STEPS.length; i += 1) {
    const j = STEPS[i].stages.indexOf(stage);
    if (j >= 0) return { step: i, done: i === 0 || j === 1 };
  }
  return null;
}

/* Stages before "quote_received" on the way forward (a quote entered moves
 * the supplier there; never back, never out of Declined or No response). */
export function isBeforeQuoteReceived(stage) {
  const p = stagePos(stage);
  return !!p && !(p.step === 3 && p.done);
}

export const STATUS_TONE = {
  draft: 'neutral', open: 'info', comparing: 'warn', decided: 'good', closed: 'neutral', cancelled: 'neutral',
};
export const DECISION_TONE = { shortlisted: 'info', awarded: 'good', not_awarded: 'neutral' };
export const APPROVAL_TONE = {
  not_engaged: 'neutral', in_qualification: 'info', conditionally_approved: 'warn', approved: 'good', rejected: 'bad',
};

/* "/sourcing/new?pid=…&region=…" from what the starting row knows. */
export function newRequestHref({ pid, region, productId, supplierId, producerId } = {}) {
  const q = new URLSearchParams();
  if (pid) q.set('pid', pid);
  if (region) q.set('region', normalizeRegion(region));
  if (productId) q.set('product_id', productId);
  if (supplierId != null) q.set('supplier_id', String(supplierId));
  if (producerId) q.set('producer_id', producerId);
  const s = q.toString();
  return `/sourcing/new${s ? `?${s}` : ''}`;
}

export const requestHref = (id) => `/sourcing/${encodeURIComponent(id)}`;

/* Days from today to an ISO day (negative = past). */
export function daysTo(iso, today) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  let t;
  if (today) {
    const [ty, tm, td] = String(today).slice(0, 10).split('-').map(Number);
    t = new Date(ty, tm - 1, td);
  } else {
    t = new Date();
    t.setHours(0, 0, 0, 0);
  }
  return Math.round((new Date(y, m - 1, d) - t) / 86400000);
}
