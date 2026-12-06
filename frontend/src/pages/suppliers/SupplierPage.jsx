/* /suppliers/:supplierId: the one supplier page (consolidation C2).
 *
 * Answer first (savings potential and spend with this supplier), one next
 * step, then the detail: spend by line as a chart, our lines (each opens the
 * product page, and its alternative producers in the Library), prices paid
 * by quarter (the old Purchases page), contracts and notice dates, the
 * grade, and the Library profile of the producer this supplier is.
 *
 * Below them, the supplier record (profiles round, Phase B): approvals by
 * product and site, trust & documents, contacts and the contact log, and the
 * sourcing requests it is on (SupplierRecord.jsx).
 *
 * One request for the supplier (GET /api/suppliers/{id}, the same row My
 * suppliers shows), plus the existing endpoints for prices by quarter and
 * the Library profile, and the record's own (loaded apart). */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAlert, useConfirm } from '../../components/ConfirmDialog';
import { NextStep, SummaryBand } from '../../components/lists/SummaryBand';
import { NEGOTIATION, fmtCompact, fmtPct, libraryProducerHref, thresholdText } from '../../components/lists/listMeta';
import { lineStep } from '../../components/product/nextStep';
import { HBars } from '../../components/charts';
import { PER_YEAR_LABEL, PER_YEAR_NOTE, SPEND_LABEL, SPEND_NOTE } from '../../utils/currency';
import ContractsCard, { SOON_DAYS } from './ContractsCard';
import GradeCard from './GradeCard';
import LibraryProfile from './LibraryProfile';
import LinesTable from './LinesTable';
import ProducerLink from './ProducerLink';
import QuarterPrices from './QuarterPrices';
import Section from './Section';
import SupplierRecord, { RecordNav, useSupplierRecord } from './SupplierRecord';
import '../../styles/j-lists.css';
import './supplier-page.css';

/* Spend by line, the chart before the table: bar length is the line's spend
 * over the last four quarters; red marks a line above threshold, amber one
 * within it. Shown with two lines or more. */
function SpendByLine({ lines }) {
  const rows = lines.filter((ln) => ln.spend_per_year != null && ln.spend_per_year > 0)
    .sort((a, b) => b.spend_per_year - a.spend_per_year);
  if (rows.length < 2) return null;
  const tone = (st) => (st === 'above' ? 'var(--accent2)' : st === 'watch' ? 'var(--accent3)' : 'var(--accent4)');
  return (
    <div className="sp-card sp-card-pad" style={{ marginBottom: 12 }}>
      <div className="sp-chart-title">{SPEND_LABEL} by line</div>
      <HBars labelWidth={window.matchMedia?.('(max-width: 600px)').matches ? 120 : 220}
        items={rows.map((ln) => ({
          key: ln.cost_model_id, label: ln.product_name,
          sub: [ln.destination && `→ ${ln.destination}`,
            ln.money_per_year > 0 && `${PER_YEAR_LABEL} ${fmtCompact(ln.money_per_year, ln.currency)}`].filter(Boolean).join(' · ') || undefined,
          value: ln.spend_per_year, color: tone(ln.status), display: fmtCompact(ln.spend_per_year, ln.currency),
        }))}
        ariaLabel={`${SPEND_LABEL} by line`} />
      <div className="sp-chart-key">
        <span><i style={{ background: 'var(--accent2)' }} /> Above threshold</span>
        <span><i style={{ background: 'var(--accent3)' }} /> Within threshold</span>
        <span><i style={{ background: 'var(--accent4)' }} /> At or below should-cost</span>
      </div>
    </div>
  );
}

function nextStep(s, data) {
  const above = s.lines.filter((ln) => ln.status === 'above')
    .sort((a, b) => (b.money_per_year || 0) - (a.money_per_year || 0));
  if (above[0]) {
    const ln = above[0];
    // The line's own next step: the one its product page header shows.
    const step = lineStep(ln);
    return {
      tone: 'red', eyebrow: 'Above threshold', to: step.primary.to, cta: step.primary.label,
      text: <><b>{ln.product_name}</b>: {fmtPct(ln.gap_pct)} over should-cost
        {ln.money_per_year > 0 && <>. {PER_YEAR_LABEL}: <b>{fmtCompact(ln.money_per_year, ln.currency)}</b></>}.
        {NEGOTIATION[ln.negotiation_state] && <> {NEGOTIATION[ln.negotiation_state]}.</>}</>,
    };
  }
  const due = (s.contracts || []).filter((c) => c.days_to_notice != null && c.days_to_notice >= 0 && c.days_to_notice <= SOON_DAYS)
    .sort((a, b) => a.days_to_notice - b.days_to_notice)[0];
  if (due) {
    return {
      tone: 'blue', eyebrow: 'Notice date coming up', to: `/contracts?contract=${due.id}`, cta: 'Contract',
      text: <>Notice on <b>{due.reference || 'the contract'}</b> due by {due.notice_deadline}, in {due.days_to_notice} days.</>,
    };
  }
  // A supplier with nothing bought yet (one just added from the Library's
  // producers): its next step is a first quote.
  if (!s.lines.length) {
    return {
      tone: 'blue', eyebrow: 'No line yet', to: `/supplier-documents?as=quote&supplier=${s.id}`, cta: 'Record a quote',
      text: <>Nothing bought from {s.name} yet. A quote gives a price to compare with should-cost.</>,
    };
  }
  if (!s.producer && data.rights?.link) {
    return {
      tone: 'blue', eyebrow: 'Not linked to the Library', to: '#library', cta: 'Link to Library producer',
      text: <>{s.name} is not linked to a Library producer yet.</>,
    };
  }
  if (s.producer) {
    return {
      tone: 'green', eyebrow: 'No line above threshold', to: libraryProducerHref(s.producer.id), cta: 'Library profile',
      text: <>No line with {s.name} is more than {thresholdText(data.threshold)} over should-cost.</>,
    };
  }
  return {
    tone: 'green', eyebrow: 'No line above threshold', to: null, cta: null,
    text: <>No line with {s.name} is more than {thresholdText(data.threshold)} over should-cost.</>,
  };
}

export default function SupplierPage() {
  const { supplierId } = useParams();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const showAlert = useAlert();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null);

  const load = useCallback(() => api.get(`/api/suppliers/${supplierId}`)
    .then(({ data: d }) => { setData(d); setError(null); })
    .catch((err) => { setStatus(err?.response?.status); setError(formatApiError(err)); }), [supplierId]);
  useEffect(() => { setData(null); setStatus(null); load(); }, [load]);
  const rec = useSupplierRecord(supplierId, data?.team_id);

  // Old links (/suppliers/:id/purchases) land on #prices: scroll once the
  // page is in, once per supplier and hash, so a reload after a save does
  // not jump back to the section top. The record's sections (#documents,
  // #contact…) come in with the record, so it tries again then.
  const loaded = !!data;
  const recordIn = !!rec.record && !!rec.vocab;
  const scrolledFor = useRef(null);
  useEffect(() => {
    const key = `${supplierId}${hash}`;
    if (!loaded || !hash || scrolledFor.current === key) return;
    const el = document.getElementById(hash.slice(1));
    if (el) {
      el.scrollIntoView({ block: 'start' });
      scrolledFor.current = key;
    }
  }, [loaded, recordIn, hash, supplierId]);

  const s = data?.supplier;
  const ourPids = useMemo(() => (s?.lines || []).map((ln) => ln.library_pid).filter(Boolean), [s]);

  if (error && !data) {
    const missing = [404, 422].includes(status);
    return (
      <div className="ca-page ca-fade-in">
        <Link className="sp-back" to="/suppliers">← Suppliers</Link>
        <div className="ca-card jl-empty">
          <div className="jl-empty-title">{missing ? 'Supplier not found' : status === 403 ? 'Not in this team' : "Couldn't load this supplier"}</div>
          <div className="jl-empty-text">
            {missing ? 'It may have been deleted, or the link is wrong.' : status === 403 ? 'This supplier belongs to another team.' : error}
          </div>
          <Link className="ca-btn ca-btn-primary" to="/suppliers">Suppliers</Link>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="ca-page ca-fade-in">
        <Link className="sp-back" to="/suppliers">← Suppliers</Link>
        <div className="ca-card jl-empty" role="status"><div className="jl-empty-text">Loading…</div></div>
      </div>
    );
  }

  const { rights } = data;
  const ccy = s.currency || data.currency;
  const step = nextStep(s, data);
  const nContracts = s.contracts?.length;

  const handleExport = () => {
    api.get(`/api/suppliers/${s.id}/export-excel`, { responseType: 'blob' })
      .then((res) => {
        const url = URL.createObjectURL(res.data);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${s.name.replace(/ /g, '_')}_Cost_Models.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
      })
      .catch((err) => showAlert({ title: "Couldn't export the supplier", message: formatApiError(err) }));
  };

  const handleDelete = async () => {
    if (s.lines.length > 0) {
      showAlert({
        title: `${s.name} is still in use`,
        message: `It is the supplier of ${s.lines.length} line${s.lines.length === 1 ? '' : 's'}. Move them to another supplier (open the product, then edit its cost model) before deleting it.`,
      });
      return;
    }
    // The supplier record would go with it: the server refuses (409), so say
    // so before asking.
    const r = rec.record;
    const held = r ? [
      [r.approvals.length, 'approval', 'approvals'], [r.documents.length, 'document', 'documents'],
      [r.contacts.length, 'contact', 'contacts'], [r.interactions.length, 'contact log entry', 'contact log entries'],
    ].filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`) : [];
    if (held.length) {
      showAlert({
        title: `${s.name} has a supplier record`,
        message: `${held.join(', ')}. Remove them on this page before deleting the supplier.`,
      });
      return;
    }
    const ok = await confirm({
      title: `Delete ${s.name}?`,
      message: 'Contracts with this supplier keep their terms but no longer name it.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    api.delete(`/api/suppliers/${s.id}`)
      .then(() => navigate('/suppliers'))
      .catch((err) => showAlert({ title: "Couldn't delete the supplier", message: formatApiError(err) }));
  };

  return (
    <div className="ca-page ca-fade-in">
      <Link className="sp-back" to="/suppliers">← Suppliers</Link>
      <div className="jl-head">
        <div>
          <div className="sp-title">
            <h1 className="ca-h1" style={{ margin: 0 }}>{s.name}</h1>
            {s.country && <span className="sp-country">{s.country}</span>}
          </div>
          <div className="sp-libline">
            {s.producer
              ? <>In the Library: <Link className="jl-lib-link" to={libraryProducerHref(s.producer.id)}>{s.producer.name} ↗</Link></>
              : s.producer_link?.state === 'suggested'
                ? <>Probably <b>{s.producer_link.suggestion.name}</b> in the Library, <a href="#library">not confirmed yet</a></>
                : <>Not linked to a Library producer yet.{rights.link && <> <a href="#library">Link it</a></>}</>}
          </div>
          <RecordNav record={rec.record} />
        </div>
      </div>

      {!rights.costing ? (
        <p className="jl-note"><b>This role can't see prices or should-costs:</b> lines, gaps and spend are hidden.</p>
      ) : s.lines.length === 0 ? null : (
        <SummaryBand
          value={s.money_per_year != null ? (s.money_per_year > 0 ? fmtCompact(s.money_per_year, ccy) : fmtCompact(0, ccy)) : '—'}
          label={<span title={PER_YEAR_NOTE}>{PER_YEAR_LABEL}</span>}
          sub={s.spend_per_year != null
            ? `${SPEND_LABEL}: ${fmtCompact(s.spend_per_year, ccy)}${s.share_of_spend != null ? ` · ${s.share_of_spend.toFixed(0)}% of team spend` : ''}`
            : 'No volumes recorded: no spend'}
          chips={[
            { label: `line${s.lines_above === 1 ? '' : 's'} above threshold`, value: s.lines_above, tone: s.lines_above ? 'red' : 'grey' },
            { label: `line${s.lines.length === 1 ? '' : 's'} bought`, value: s.lines.length, tone: 'blue' },
            { label: 'paid over should-cost, last 4 quarters', value: s.gap_pct_4q != null ? fmtPct(s.gap_pct_4q) : '—', tone: s.gap_pct_4q > 0 ? 'amber' : 'green' },
            ...(nContracts != null ? [{ label: `contract${nContracts === 1 ? '' : 's'}`, value: nContracts, tone: 'grey' }] : []),
          ]}
        />
      )}

      <NextStep tone={step.tone} eyebrow={step.eyebrow} to={step.to} cta={step.cta}>{step.text}</NextStep>

      {rights.costing && (
        <Section id="lines" title={`Lines bought from ${s.name}`}
          sub={s.lines.length > 0 && <span title={`${PER_YEAR_NOTE} ${SPEND_NOTE}`}>
            {data.latest_priced_quarter ? `Latest quarter with prices: ${data.latest_priced_quarter}. ` : ''}
            Each line opens its product page; “Alternative producers” opens the Library producers of that product.
          </span>}>
          {s.lines.length ? (
            <>
              <SpendByLine lines={s.lines} />
              <LinesTable supplier={s} />
            </>
          ) : (
            <div className="sp-card sp-empty">
              No line bought from {s.name} yet. <Link to="/portfolio">Portfolio</Link>
            </div>
          )}
        </Section>
      )}

      {rights.costing && s.lines.length > 0 && (
        <Section id="prices" title="Prices paid by quarter"
          sub="Price paid and volume bought, quarter by quarter: the source of every figure on this page and on Portfolio."
          tools={<Link className="ca-btn ca-btn-ghost ca-btn-sm" to={`/supplier-documents?as=prices&supplier=${s.id}`}>Quotes &amp; price lists</Link>}>
          <QuarterPrices supplierId={s.id} lines={s.lines} rights={rights} onSaved={load} />
        </Section>
      )}

      <div className="sp-two">
        <Section id="contracts" title="Contracts and notice dates">
          <ContractsCard supplier={s} rights={rights} />
        </Section>
        <Section id="grade" title="Grade">
          <GradeCard supplier={s} grade={data.grade} rights={rights} teamId={data.team_id} lines={s.lines} onComputed={load} />
        </Section>
      </div>

      <Section id="library" title="In the Library"
        sub={s.producer ? `${s.name}'s profile in the Library: what else they make, where, and in which families.` : undefined}
        tools={s.producer && <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={libraryProducerHref(s.producer.id)}>Library profile</Link>}>
        <ProducerLink supplier={s} rights={rights} onChanged={load} />
        {s.producer && s.producer.in_library !== false && (
          <div style={{ marginTop: 12 }}><LibraryProfile producerId={s.producer.id} ourPids={ourPids} /></div>
        )}
      </Section>

      <SupplierRecord supplier={s} teamId={data.team_id} showPrices={rights.costing && s.lines.length > 0} state={rec} />

      <div className="sp-tools">
        <div className="sp-tools-group">
          {rights.export && s.lines.length > 0 && (
            <button type="button" className="ca-btn ca-btn-ghost" onClick={handleExport}>Export to Excel</button>
          )}
          {rights.delete && (
            <button type="button" className="ca-btn ca-btn-ghost sp-danger" onClick={handleDelete}>Delete supplier</button>
          )}
        </div>
      </div>
    </div>
  );
}
