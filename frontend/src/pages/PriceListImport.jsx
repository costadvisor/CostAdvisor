import { Navigate, useLocation } from 'react-router-dom';

/* /price-lists now lives in one "Read a supplier document" flow (consolidation
 * C4): /supplier-documents?as=prices. Old links and bookmarks land there, with
 * any query they carried. The price-list review itself is
 * pages/supplierdocs/PriceListReview. */
export default function PriceListImport() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set('as', 'prices');
  return <Navigate to={`/supplier-documents?${params.toString()}`} replace />;
}
