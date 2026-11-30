/** Shimmer placeholders with the same shape as the real content, so lists don't jump when data arrives. */

export function RowsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <ul className="rows" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i}>
          <div className="row">
            <div style={{ display: "grid", gap: 8 }}>
              <span className="sk" style={{ width: `${34 + ((i * 11) % 22)}%`, height: 15 }} />
              <span className="sk" style={{ width: `${52 + ((i * 7) % 24)}%`, height: 12 }} />
            </div>
            <span className="sk" style={{ width: 88, height: 30, borderRadius: 999 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function GridSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-busy="true" aria-label="Loading">
      {Array.from({ length: cards }, (_, i) => (
        <li key={i} className="card overflow-hidden">
          <span className="sk aspect-square w-full" style={{ borderRadius: 0 }} />
          <div style={{ display: "grid", gap: 10, padding: 16 }}>
            <span className="sk" style={{ width: "70%", height: 14 }} />
            <span className="sk" style={{ width: "35%", height: 12 }} />
            <span className="sk" style={{ width: "100%", height: 36, borderRadius: 999 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function CardsSkeleton({ cards = 3 }: { cards?: number }) {
  return (
    <ul className="grid gap-4" aria-busy="true" aria-label="Loading">
      {Array.from({ length: cards }, (_, i) => (
        <li key={i} className="card card-pad" style={{ display: "grid", gap: 14 }}>
          <span className="sk" style={{ width: "30%", height: 18 }} />
          <span className="sk" style={{ width: "100%", height: 96, borderRadius: 12 }} />
        </li>
      ))}
    </ul>
  );
}
