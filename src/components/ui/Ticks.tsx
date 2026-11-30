const PATHS: Record<string, string[]> = {
  QUEUED: ["M12 7v5l3 2"],
  PAUSED: ["M10 6v12", "M14 6v12"],
  SENT: ["M20 6 9 17l-5-5"],
  DELIVERED: ["M18 6 7 17l-5-5", "m22 10-7.5 7.5L13 16"],
  READ: ["M18 6 7 17l-5-5", "m22 10-7.5 7.5L13 16"],
  FAILED: ["M12 8v5", "M12 16h.01"],
};
const LABEL: Record<string, string> = {
  QUEUED: "Waiting to send",
  PAUSED: "Paused",
  SENT: "Sent",
  DELIVERED: "Delivered",
  READ: "Read",
  FAILED: "Failed to send",
};

/** WhatsApp's message status mark: one grey tick sent, two delivered, two blue read. */
export function Ticks({ status }: { status: string }) {
  const paths = PATHS[status] ?? PATHS.SENT;
  return (
    <span className="wa-ticks" data-read={status === "READ"} data-failed={status === "FAILED"} role="img" aria-label={LABEL[status] ?? status}>
      <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        {(status === "QUEUED" || status === "FAILED") && <circle cx={12} cy={12} r={9} />}
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </span>
  );
}
