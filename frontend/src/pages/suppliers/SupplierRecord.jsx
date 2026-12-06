/* The supplier record on /suppliers/:id (profiles round, Phase B): the team's
 * private relationship with this supplier, in the owner's four parts.
 *
 *   Approvals            by product and site
 *   Trust & documents    the documents checklist, with Request and expiry
 *   Contact              contacts, the contact log with follow-ups, and
 *                        "Request info, sample or quote"
 *   History              the sourcing requests it is on (prices paid by
 *                        quarter stay in their own section above)
 *
 * Reads GET /api/suppliers/{id}/record?team_id and the code→label lists of
 * GET /api/sourcing/vocabulary. Loaded apart from the page, so a failed
 * record leaves the rest of the page as it is. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import ApprovalsCard from './ApprovalsCard';
import ContactLog from './ContactLog';
import ContactsCard from './ContactsCard';
import DocumentsCard from './DocumentsCard';
import Section from './Section';
import SupplierRequests from './SupplierRequests';
import './supplier-record.css';

export function useSupplierRecord(supplierId, teamId) {
  const [record, setRecord] = useState(null);
  const [vocab, setVocab] = useState(null);
  const [vocabError, setVocabError] = useState(null);
  const [error, setError] = useState(null);
  const [products, setProducts] = useState(null);
  const [members, setMembers] = useState([]);
  const current = useRef(null);
  const key = `${supplierId}|${teamId}`;

  const reload = useCallback(() => {
    if (!teamId) return Promise.resolve();
    const k = `${supplierId}|${teamId}`;
    return api.get(`/api/suppliers/${supplierId}/record`, { params: { team_id: teamId } })
      .then(({ data }) => { if (current.current === k) { setRecord(data); setError(null); } })
      .catch((err) => { if (current.current === k) setError(formatApiError(err)); });
  }, [supplierId, teamId]);

  useEffect(() => {
    current.current = key;
    setRecord(null);
    setError(null);
    reload();
  }, [key, reload]);

  useEffect(() => {
    api.get('/api/sourcing/vocabulary')
      .then(({ data }) => setVocab(data))
      .catch((err) => setVocabError(formatApiError(err)));
  }, []);

  // For the forms only: the products an approval can name, and the people
  // a follow-up can be given to. A role that can't list them still writes
  // (an approval needs a product; a follow-up defaults to its author).
  const canEdit = !!record?.rights?.edit;
  useEffect(() => {
    if (!teamId || !canEdit) return;
    api.get('/api/products/', { params: { team_id: teamId }, _quiet403: true })
      .then(({ data }) => setProducts(data || []))
      .catch(() => setProducts([]));
    api.get(`/api/teams/${teamId}/members`, { _quiet403: true })
      .then(({ data }) => setMembers(data || []))
      .catch(() => setMembers([]));
  }, [teamId, canEdit]);

  return { record, vocab, products, members, error: error || vocabError, reload };
}

/* What the record holds that needs a look: expired or expiring documents,
 * overdue follow-ups. */
export function recordAlerts(record) {
  if (!record) return null;
  const expired = record.documents.filter((d) => d.expiry_warning === 'expired').length;
  const expiring = record.documents.filter((d) => d.expiry_warning === 'within_60_days').length;
  const overdue = record.interactions.filter((i) => i.overdue).length;
  const open = record.interactions.filter((i) => i.follow_up_open).length;
  // Document types with one received (several per type are allowed).
  const onFile = new Set(record.documents.filter((d) => d.status === 'received').map((d) => d.doc_type)).size;
  return { expired, expiring, overdue, open, onFile };
}

/* Links to the four parts, under the page title, each with what needs a look. */
export function RecordNav({ record }) {
  const a = recordAlerts(record);
  const n = (k) => (record ? record[k].length : null);
  return (
    <nav className="sr-nav" aria-label="Supplier record">
      <a href="#approvals">Approvals{n('approvals') ? <span className="sr-nav-n">{n('approvals')}</span> : null}</a>
      <a href="#documents">
        Trust &amp; documents
        {a?.expired ? <span className="sr-nav-flag sr-tone-red">{a.expired} expired</span> : null}
        {a?.expiring ? <span className="sr-nav-flag sr-tone-amber">{a.expiring} expiring</span> : null}
      </a>
      <a href="#contact">
        Contact
        {a?.overdue ? <span className="sr-nav-flag sr-tone-red">{a.overdue} overdue</span> : null}
      </a>
      <a href="#history">History{n('requests') ? <span className="sr-nav-n">{n('requests')}</span> : null}</a>
    </nav>
  );
}

export default function SupplierRecord({ supplier, teamId, showPrices, state }) {
  const { user } = useAuth();
  const { record, vocab, products, members, error, reload } = state;

  if (!record || !vocab) {
    return (
      <Section id="approvals" title="Supplier record">
        <div className="sp-card sp-empty" role={error ? 'alert' : 'status'}>
          {error ? <>Couldn't load the supplier record: {error}</> : 'Loading the supplier record…'}
        </div>
      </Section>
    );
  }

  const canEdit = !!record.rights?.edit;
  const a = recordAlerts(record);
  const common = { supplierId: supplier.id, teamId, record, vocab, onChanged: reload };
  return (
    <div className="sr-record">
      <Section id="approvals" title="Approvals"
        sub={canEdit ? 'By product and site.' : 'By product and site. Read-only for this role.'}>
        <ApprovalsCard {...common} lines={supplier.lines} products={products} />
      </Section>

      <Section id="documents" title="Trust & documents"
        sub={`${a.onFile} of ${vocab.document_types.length} on file${a.expired ? `, ${a.expired} expired` : ''}${a.expiring ? `, ${a.expiring} expiring within ${vocab.expiry_warning_days} days` : ''}.`}>
        <DocumentsCard {...common} />
      </Section>

      <Section id="contact" title="Contact"
        tools={canEdit && (
          <Link className="ca-btn ca-btn-primary ca-btn-sm" to={`/sourcing/new?supplier_id=${supplier.id}`}>
            Request info, sample or quote
          </Link>
        )}>
        <div className="sr-contact-grid">
          <div>
            <h3 className="sr-subhead">Contacts</h3>
            <ContactsCard {...common} />
          </div>
          <div>
            <h3 className="sr-subhead">
              Contact log
              {a.open > 0 && (
                <span className="sr-subhead-note">
                  {a.open} follow-up{a.open === 1 ? '' : 's'} open
                  {a.overdue > 0 && <>, <span className="sr-red">{a.overdue} overdue</span></>}
                </span>
              )}
            </h3>
            <ContactLog {...common} members={members} meId={user?.id} />
          </div>
        </div>
      </Section>

      <Section id="history" title="History" sub={`Sourcing requests with ${supplier.name}.`}
        tools={showPrices && <a className="ca-btn ca-btn-ghost ca-btn-sm" href="#prices">Prices paid by quarter</a>}>
        <SupplierRequests record={record} vocab={vocab} />
      </Section>
    </div>
  );
}
