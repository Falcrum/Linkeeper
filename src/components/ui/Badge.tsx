export type BadgeTone = "neutral" | "accent" | "danger" | "warning" | "success";

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: React.ReactNode }) {
  return <span className={`badge ${tone !== "neutral" ? `badge--${tone}` : ""}`}>{children}</span>;
}
