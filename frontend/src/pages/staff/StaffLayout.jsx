/* The Staff area (/staff): every staff tool behind one door, with its own
 * side menu. Consolidation C7 (docs/PLAN_CONSOLIDATION_2026-11.md).
 *
 * Who gets in: super admins (every tool) and the Support Agent platform role
 * (the Overview and the Support console). Anyone else gets the plain 404, the
 * same answer /preview always gave, so a buyer never learns the area exists and
 * no staff request is ever sent for them. The server still guards every
 * endpoint; this door is only what the screen shows.
 *
 * The menu comes from STAFF_TOOLS (journeys/tools.js). The layout also loads
 * the "needs attention" counts once (useStaffAttention): the Overview shows
 * them and the menu carries them as small counts. */
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../AuthContext';
import {
  STAFF_SECTIONS, STAFF_TOOLS, canOpenStaffTool, staffToolNeedsTeam,
} from '../../journeys/tools';
import NotFound from '../NotFound';
import useStaffAttention from './useStaffAttention';
import './staff.css';

const impersonatingNow = () => document.cookie.split(';').some((c) => c.trim().startsWith('ca_impersonating='));

/* Who this person is to the Staff area. Super admins are known at once; for
 * anyone else the Support Agent probe answers, and until it does the answer is
 * "not known yet" (null), never "no": a support agent must not see a 404 flash. */
export function useStaffAccess() {
  const { user, activeTeamId } = useAuth();
  const isSuperAdmin = !!user?.is_super_admin;
  const [support, setSupport] = useState(isSuperAdmin ? true : null);
  useEffect(() => {
    if (!user) return undefined;
    if (isSuperAdmin) { setSupport(true); return undefined; }
    let cancelled = false;
    setSupport(null);
    api.get('/api/support/is-staff')
      .then(({ data }) => { if (!cancelled) setSupport(!!data.is_staff); })
      // A failed probe is not authorisation.
      .catch(() => { if (!cancelled) setSupport(false); });
    return () => { cancelled = true; };
  }, [user?.id, isSuperAdmin]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = support !== null;
  const ctx = { hasTeam: !!activeTeamId, isSuperAdmin, isSupportStaff: !!support, canContracts: false };
  return { ready, isStaff: isSuperAdmin || !!support, ctx };
}

/* The staff tool a path belongs to: Overview only on /staff itself. */
function toolForStaffPath(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/staff') return STAFF_TOOLS[0];
  let best = null;
  STAFF_TOOLS.forEach((t) => {
    if (t.path !== '/staff' && (path === t.path || path.startsWith(`${t.path}/`))) {
      if (!best || t.path.length > best.path.length) best = t;
    }
  });
  return best;
}

function Count({ n, urgent, title }) {
  if (n == null || n === 0) return null;
  return <span className={`st-count ${urgent ? 'st-urgent' : ''}`} title={title}>{n > 999 ? '999+' : n}</span>;
}

function StaffMenu({ ctx, current, attention, newsEnabled }) {
  const [params] = useSearchParams();
  const onNews = newsEnabled && current?.key === 'curation' && params.get('tab') === 'news';
  const tools = STAFF_TOOLS.filter((t) => canOpenStaffTool(t, ctx));
  const counts = attention.menuCounts || {};
  const link = (t) => {
    const on = current?.key === t.key && !(t.key === 'curation' && onNews);
    const waits = staffToolNeedsTeam(t, ctx);
    const c = counts[t.key];
    return (
      <Link key={t.key} to={t.path} className={`st-link ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined}
        title={waits ? `${t.desc}. Needs an active team.` : t.desc}>
        <span>{t.label}</span>
        {waits ? <span className="st-wait">needs a team</span> : c && <Count n={c.n} urgent={c.urgent} title={c.title} />}
      </Link>
    );
  };
  const overview = tools.find((t) => t.key === 'overview');
  // On a phone the menu is one scrolling row: bring the open tool into view
  // (only sideways, so the page itself does not jump).
  const navRef = useRef(null);
  const activeKey = onNews ? 'news' : current?.key;
  useLayoutEffect(() => {
    const nav = navRef.current;
    const el = nav?.querySelector('.st-link.on');
    if (!nav || !el || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = el.offsetLeft - nav.offsetLeft - (nav.clientWidth - el.offsetWidth) / 2;
  }, [activeKey]);
  return (
    <aside className="st-side">
      <nav className="st-side-in" aria-label="Staff menu" ref={navRef}>
        <div className="st-side-head">
          <div className="st-side-title">Staff</div>
          <div className="st-side-sub">Platform upkeep. Customers never see this area.</div>
        </div>
        {overview && link(overview)}
        {STAFF_SECTIONS.map((sec) => {
          const inSec = tools.filter((t) => t.section === sec.key);
          if (!inSec.length) return null;
          return (
            <Fragment key={sec.key}>
              <div className="st-side-label">{sec.label}</div>
              {inSec.map((t) => (
                <Fragment key={t.key}>
                  {link(t)}
                  {/* News profiles are Joseph's (components/NewsProfilesTab.jsx):
                      a link to their tab in Curation, behind the same preview flag. */}
                  {t.key === 'curation' && newsEnabled && (
                    <Link to="/staff/curation?tab=news" className={`st-link st-sub ${onNews ? 'on' : ''}`}
                      aria-current={onNews ? 'page' : undefined}>
                      <span>News profiles</span>
                    </Link>
                  )}
                </Fragment>
              ))}
            </Fragment>
          );
        })}
      </nav>
    </aside>
  );
}

function Note({ title, children }) {
  return (
    <div className="ca-page ca-fade-in">
      <div className="ca-card st-note">
        <div className="st-note-title">{title}</div>
        {children}
      </div>
    </div>
  );
}

export default function StaffLayout() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const { ready, isStaff, ctx } = useStaffAccess();
  const [impersonating] = useState(impersonatingNow);
  const attention = useStaffAttention(ready && isStaff ? ctx : null);
  const [newsEnabled, setNewsEnabled] = useState(false);
  useEffect(() => {
    if (!ready || !ctx.isSuperAdmin) return undefined;
    let cancelled = false;
    api.get('/api/news/enabled').then(({ data }) => { if (!cancelled) setNewsEnabled(!!data.enabled); }).catch(() => {});
    return () => { cancelled = true; };
  }, [ready, ctx.isSuperAdmin]);

  if (!ready) {
    return <div className="ca-page" aria-busy="true"><p className="ca-subtitle">Loading…</p></div>;
  }
  if (!isStaff) {
    // A super admin viewing the app as a customer: say how to come back
    // instead of a bare 404.
    if (impersonating) {
      return (
        <Note title="You are viewing the app as a customer">
          <p>
            {user?.display_name || user?.email} cannot open the Staff area. Stop impersonating with the bar at
            the bottom of the screen to come back here.
          </p>
        </Note>
      );
    }
    return <NotFound />;
  }

  const current = toolForStaffPath(pathname);
  let body = <Outlet context={{ attention, ctx }} />;
  if (!current) {
    body = <NotFound />;
  } else if (!canOpenStaffTool(current, ctx)) {
    body = (
      <Note title={`${current.label} is for super admins`}>
        <p>Your role opens the Overview and the Support console.</p>
        <Link to="/staff/support" className="ca-btn ca-btn-primary">Open the Support console</Link>
      </Note>
    );
  } else if (staffToolNeedsTeam(current, ctx)) {
    body = (
      <Note title={`${current.label} needs an active team`}>
        <p>
          {current.desc}. It reads through a team&apos;s permissions, so it opens once you have an active team.
          Pick one with the team switch at the top, or join or create one on the Team page.
        </p>
        <Link to="/team" className="ca-btn ca-btn-primary">Go to the Team page</Link>
      </Note>
    );
  }

  return (
    <div className="st-shell">
      <StaffMenu ctx={ctx} current={current} attention={attention} newsEnabled={newsEnabled} />
      <main className="st-main">{body}</main>
    </div>
  );
}

/* An old staff address (/admin, /curation …) lands on its tool in the Staff
 * area, query and anchor kept (/admin?tab=requests → /staff/users?tab=requests). */
export function StaffRedirect({ to }) {
  const { search, hash } = useLocation();
  return <Navigate to={`${to}${search}${hash}`} replace />;
}

/* /formulas and /intelligence/combos stay open to buyers (their own package
 * decides what a buyer sees there); only super admins are sent to the tool's
 * place in the Staff area. As a layout route it renders the nested routes
 * (the team check, then the page) for everyone else. */
export function StaffOrPage({ to, children }) {
  const { user } = useAuth();
  if (user?.is_super_admin) return <StaffRedirect to={to} />;
  return children ?? <Outlet />;
}
