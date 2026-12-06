/* One titled section of the supplier page: heading, an optional line under
 * it, tools on the right, then the content. */
export default function Section({ id, title, sub, tools, children }) {
  return (
    <section className="sp-section" id={id} aria-labelledby={`${id}-h`}>
      <div className="sp-section-head">
        <div>
          <h2 className="sp-section-title" id={`${id}-h`}>{title}</h2>
          {sub && <p className="sp-section-sub">{sub}</p>}
        </div>
        {tools && <div className="sp-section-tools">{tools}</div>}
      </div>
      {children}
    </section>
  );
}
