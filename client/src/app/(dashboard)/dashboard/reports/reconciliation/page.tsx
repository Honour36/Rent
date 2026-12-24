"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api-client";
import { useCurrentUser } from "@/hooks/useCurrentUser";

type Issue = {
  id: string;
  month: number;
  property: string;
  unit: string;
  kind: string;
  amount: string;
  currency: string;
  receipt?: string;
  duplicate: boolean;
  recorder: boolean;
};
type Snapshot = {
  amount: string;
  currency: string;
  kind: string;
  date: string;
  method: string;
  reference?: string;
  voided: boolean;
  receipts: string[];
};
type Change = {
  id: string;
  action: string;
  payment_id: string;
  created_at: string;
  actor_id: string;
  reason: string;
  before: Snapshot;
  after: Snapshot;
};
type Review = { issues: Issue[]; changes: Change[] };

export default function Reconciliation() {
  const user = useCurrentUser();
  const now = Number(
    new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Africa/Harare" }).format(new Date()),
  );
  const [year, setYear] = useState(now);
  const [review, setReview] = useState<Review | null>(null);
  const [filter, setFilter] = useState("All");
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setReview(null);
    setError("");
    apiClient<Review>("/payments/review?year=" + year, { cache: "no-store" })
      .then((res) => {
        if (current) {
          if (res.success) setReview(res.data);
          else setError(res.error);
        }
      })
      .catch(() => {
        if (current) setError("Review unavailable. Refresh to try again.");
      });
    return () => {
      current = false;
    };
  }, [year]);
  const rows = (review?.issues ?? []).filter(
    (r) => filter === "All" || (filter === "Receipts" ? r.duplicate : r.recorder),
  );
  return (
    <main className="mx-auto max-w-5xl space-y-5 pb-10">
      <nav className="flex flex-wrap gap-5 text-sm font-medium underline">
        <Link href="/dashboard/rent">Rent register</Link>
        <Link href="/dashboard/payments">Payment history</Link>
        {user?.role === "admin" && <Link href="/dashboard/migrations">Compare a spreadsheet</Link>}
      </nav>
      <h1 className="text-3xl font-semibold tracking-tight">Payment review</h1>
      <p className="max-w-3xl text-sm text-muted-foreground">
        Check the original receipt, unit and payment date before correcting a record. A repeated reference can
        be a legitimate allocation. Recorder flags concern who entered the payment.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Year"
          className="rounded-lg border bg-background p-2"
          value={year}
          onChange={(e) => setYear(Number(e.target.value))}
        >
          {Array.from({ length: now - 1999 }, (_, i) => (
            <option key={i}>{now - i}</option>
          ))}
        </select>
        {["All", "Receipts", "Recorders"].map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={
              "rounded-full border px-4 py-2 text-sm " +
              (filter === f ? "bg-foreground text-background" : "hover:bg-muted")
            }
          >
            {f}{" "}
            {review?.issues.filter((r) => f === "All" || (f === "Receipts" ? r.duplicate : r.recorder)).length}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {!review && !error && <p>Checking payments…</p>}
      {review && (
        <>
          <section className="divide-y rounded-xl border bg-card">
            {!rows.length && <p className="p-6 text-sm">No matching flags for this year.</p>}
            {rows.map((r) => (
              <article
                key={r.id}
                className="grid items-center gap-3 p-4 text-sm md:grid-cols-[2fr_1fr_1fr_auto]"
              >
                <div>
                  <strong>
                    {r.property} · {r.unit}
                  </strong>
                  <p className="text-muted-foreground">
                    {year}-{String(r.month).padStart(2, "0")} · {r.kind.replace("_", " ")} ·{" "}
                    {r.receipt || "No number"}
                  </p>
                </div>
                <span className="tabular-nums">
                  {r.currency} {r.amount}
                </span>
                <span className="font-medium text-orange-800 dark:text-orange-200">
                  {[r.duplicate && "Repeated receipt", r.recorder && "Check recorder"]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <Link className="underline" href={"/dashboard/payments/" + r.id}>
                  View payment
                </Link>
              </article>
            ))}
          </section>
          <h2 className="text-xl font-semibold">Latest corrections</h2>
          <p className="text-sm text-muted-foreground">Up to 100 recent changes to payments allocated to {year}.</p>
          <section className="divide-y rounded-xl border bg-card">
            {review.changes.length === 0 && <p className="p-5 text-sm">No corrections recorded.</p>}
            {review.changes.map((c) => (
              <details key={c.id} className="p-4 text-sm">
                <summary className="cursor-pointer font-medium">
                  {c.created_at.slice(0, 10)} · {c.action} ·{" "}
                  {c.before.receipts.join(", ") || c.payment_id.slice(0, 8)} · {c.reason}
                </summary>
                <div className="mt-3 space-y-1 break-all text-muted-foreground">
                  <p>
                    Payment {c.payment_id} · User {c.actor_id}
                  </p>
                  {[c.before, c.after].map((s, i) => (
                    <p key={i}>
                      {i === 0 ? "Before" : "After"} ·{" "}
                      {s.voided
                        ? "Voided"
                        : s.currency +
                          " " +
                          s.amount +
                          " · " +
                          s.date +
                          " · " +
                          s.method +
                          " · " +
                          (s.reference || "No reference")}
                    </p>
                  ))}
                </div>
              </details>
            ))}
          </section>
        </>
      )}
    </main>
  );
}
