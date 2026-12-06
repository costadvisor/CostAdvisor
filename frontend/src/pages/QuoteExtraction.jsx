import { Navigate, useLocation } from 'react-router-dom';

/* /quotes now lives in one "Read a supplier document" flow (consolidation C4):
 * /supplier-documents?as=quote. Old links and bookmarks land there, with any
 * query they carried. The quote review itself is pages/supplierdocs/QuoteReview. */
export default function QuoteExtraction() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set('as', 'quote');
  return <Navigate to={`/supplier-documents?${params.toString()}`} replace />;
}
