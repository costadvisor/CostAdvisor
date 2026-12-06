import { useSearchParams, Link } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingPanel, fmt, useApi } from '../../../components/intel';
import ReportView from '../../../components/intel/report/ReportView';
import ReportCaveat from '../../../components/intel/report/ReportCaveat';
import { reportHref } from '../../../components/market/marketUtil';
import '../../../styles/j-market.css';

/* Product page, "Market report" (J3): the market report for the chemical's
 * product line, read where it is relevant — the same reader the line page
 * uses (contents rail, live numbers, the "written for the line then called…"
 * caveat and each section's "may be out of date" note), so nothing about the
 * report's own warnings changes. `?report=<slug>` picks one when several
 * cover the line. `footer` is the journey's next step. */
export default function ProductReportTab({ product, footer = null }) {
  const [params, setParams] = useSearchParams();
  const reports = product.reports || [];
  const wanted = params.get('report');
  const current = reports.find((r) => r.slug === wanted) || reports[0] || null;
  const { data: report, error, loading, reload } = useApi(
    current ? `/api/intel/reports/${encodeURIComponent(current.slug)}` : null,
  );

  if (!current) {
    return <EmptyState title="No market report for this product line yet" />;
  }

  const pick = (slug) => setParams((prev) => {
    const q = new URLSearchParams(prev);
    q.set('report', slug);
    return q;
  }, { replace: true });

  const bar = (
    <div className="jm-report-bar">
      <span className="jm-report-meta">
        {reports.length > 1 ? (
          <span className="jm-mk-filter" role="group" aria-label="Market reports for this line">
            <span className="jm-mk-filter-label">{reports.length} reports cover this line:</span>
            {reports.map((r) => (
              <button key={r.slug} type="button" className="jm-pill" aria-pressed={r.slug === current.slug} onClick={() => pick(r.slug)}>
                {r.name}
              </button>
            ))}
          </span>
        ) : (
          <>Market report for the line <strong>{product.line?.name || '—'}</strong>{current.as_of ? ` · written ${fmt.month(current.as_of)}` : ''}</>
        )}
      </span>
      {product.line?.id && (
        <Link className="jm-link" to={reportHref(product.line.id, current.slug)}>Open on the product line page</Link>
      )}
    </div>
  );

  if (error && !report) {
    return <div className="ix-stack">{bar}<ErrorState error={error} onRetry={reload} title="Could not load this report" /></div>;
  }
  if (loading || !report) {
    return <div className="ix-stack">{bar}<LoadingPanel lines={8} /></div>;
  }
  return (
    <div className="jm-report-tab">
      <ReportView
        key={report.slug}
        report={report}
        lead={(
          <>
            {bar}
            <ReportCaveat caveat={report.caveat} currentLineId={product.line?.id} />
          </>
        )}
      />
      {footer}
    </div>
  );
}
