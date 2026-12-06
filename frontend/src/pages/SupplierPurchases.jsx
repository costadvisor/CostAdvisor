/* /suppliers/:supplierId/purchases moved: prices paid by quarter are now a
 * section of the supplier page (consolidation C2). Old links and bookmarks
 * land there. */
import { Navigate, useParams } from 'react-router-dom';

export default function SupplierPurchases() {
  const { supplierId } = useParams();
  return <Navigate to={`/suppliers/${encodeURIComponent(supplierId)}#prices`} replace />;
}
