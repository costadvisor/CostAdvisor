/* Company watchlist (profiles round, Phase C1): what the watchlist screens share.
 *
 * Kinds and event types come from GET /api/watchlist/vocabulary (labels kept
 * in backend/app/models/watchlist.py), fetched once per page load. */
import { useEffect, useState } from 'react';
import api from '../../api';

let vocabPromise = null;

export function loadVocab() {
  if (!vocabPromise) {
    vocabPromise = api.get('/api/watchlist/vocabulary').then((r) => r.data).catch((err) => {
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

export function labelOf(list, code) {
  if (!code) return '';
  const hit = (list || []).find((x) => x.code === code);
  return hit ? hit.label : code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/* Group headings, in the vocabulary's order. */
export const KIND_GROUP = {
  producer: 'Producers',
  competitor: 'Competitors',
  startup: 'Startups',
  other: 'Other companies',
};

export const EVENT_TONE = {
  new_plant: 'info',
  capacity: 'warn',
  closure: 'bad',
  merger_acquisition: 'accent',
  funding: 'good',
  product_technology: 'accent',
  regulation: 'info',
  other: 'neutral',
};

/* A link only when it is a web address: anything else is shown as text, never as an href. */
export function webHref(url) {
  const u = typeof url === 'string' ? url.trim() : '';
  return /^https?:\/\/\S+$/i.test(u) ? u : null;
}

/* "example.com" from "https://www.example.com/a/b", for a link's text. */
export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const companyHref = (id) => `/watchlist?company=${encodeURIComponent(id)}`;

export const todayIso = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
