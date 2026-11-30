/** Shown while a page loads: the same header and card layout, with a shimmer in place of content. */
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <header className="slate">
        <span className="sk" style={{ width: 90, height: 12, marginBottom: 14 }} />
        <span className="sk" style={{ width: 280, height: 38 }} />
      </header>
      <div className="card">
        <ul className="rows">
          {[0, 1, 2, 3].map((i) => (
            <li key={i}>
              <div className="row">
                <div style={{ display: "grid", gap: 8 }}>
                  <span className="sk" style={{ width: "32%", height: 15 }} />
                  <span className="sk" style={{ width: "55%", height: 12 }} />
                </div>
                <span className="sk" style={{ width: 84, height: 30, borderRadius: 999 }} />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
