/* The frame every guided start shares (journeys build). A flow hands it its
 * questions; the shell lays them out in one of two ways (variant
 * 'guided-start'):
 *
 *   stepper  one question per screen, a rail of steps on the left, Back and
 *            Continue; the rail ends on the page the start lands on
 *   cards    every question as a card, top to bottom, the next one unlocking
 *            when the one above is answered (used inside the home's
 *            Getting started card)
 *
 * step = { key, rail, title, why, body, canNext, nextLabel, onNext, aside }
 * The welcome pick is shown as a done first step, so the start reads as the
 * continuation of the choice the person just made. */
export default function StartShell({
  journey, steps, step, setStep, layout = 'stepper', busy = false, error = null,
  endLabel, footer = null, showPicked = true,
}) {
  const s = steps[step] || steps[0];
  const offset = showPicked ? 1 : 0;

  const actions = (st, i) => (
    <div className="jo-actions">
      {i > 0 && layout === 'stepper' && (
        <button type="button" className="ca-btn ca-btn-ghost" onClick={() => setStep(i - 1)} disabled={busy}>Back</button>
      )}
      <span className="jo-spacer" />
      {st.aside}
      {st.onNext && (
        <button type="button" className="ca-btn ca-btn-primary" disabled={!st.canNext || busy} onClick={st.onNext}>
          {busy && i === step ? 'Working…' : st.nextLabel}
        </button>
      )}
    </div>
  );

  if (layout === 'cards') {
    return (
      <div className="jo-cards" style={{ '--jc': journey.color }}>
        {steps.map((st, i) => (
          <section key={st.key} className={`jo-card ${i > step ? 'locked' : ''}`} aria-disabled={i > step}>
            <div className="jo-card-head">
              <span className={`jo-card-n ${i < step ? 'done' : ''}`}>{i < step ? '✓' : i + 1}</span>
              <h3 className="jo-card-q">{st.title}</h3>
            </div>
            {i <= step && st.why && <p className="jo-why">{st.why}</p>}
            {i <= step && st.body}
            {i === step && error && <div className="jo-error" role="alert" style={{ marginTop: 12 }}>{error}</div>}
            {i === step && actions(st, i)}
          </section>
        ))}
        {footer}
      </div>
    );
  }

  return (
    <div className="jo-stepper" style={{ '--jc': journey.color }}>
      <ol className="jo-rail" aria-label="Guided start steps">
        {showPicked && (
          <li className="jo-rail-item done">
            <span className="jo-rail-n">✓</span>
            <span><span className="jo-rail-title">Starting point</span><span className="jo-rail-sub">“{journey.inTheirWords}”</span></span>
          </li>
        )}
        {steps.map((st, i) => (
          <li key={st.key} className={`jo-rail-item ${i === step ? 'on' : ''} ${i < step ? 'done' : ''}`} aria-current={i === step ? 'step' : undefined}>
            <span className="jo-rail-n">{i < step ? '✓' : i + 1 + offset}</span>
            <span><span className="jo-rail-title">{st.rail}</span>{st.railSub && <span className="jo-rail-sub">{st.railSub}</span>}</span>
          </li>
        ))}
        {endLabel && <li className="jo-rail-end">Opens: <b>{endLabel}</b></li>}
      </ol>
      <section className="jo-panel" aria-labelledby="jo-q">
        <div className="jo-step-n">Step {step + 1 + offset} of {steps.length + offset}</div>
        <h1 className="jo-q wl-title" id="jo-q">{s.title}</h1>
        {s.why && <p className="jo-why">{s.why}</p>}
        {s.body}
        {error && <div className="jo-error" role="alert" style={{ marginTop: 14 }}>{error}</div>}
        {actions(s, step)}
        {footer}
      </section>
    </div>
  );
}
