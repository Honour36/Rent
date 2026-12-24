"use client";

import { useEffect, useState } from "react";
import { AccountYear } from "@/components/account-year";
import { apiClient } from "@/lib/api-client";
import { harareDate } from "@/lib/account-year";
import { AccountSwitcher } from "../../dashboard/_components/sidebar/account-switcher";

const sections = {
  payments: "Payments",
  leases: "Leases",
  activity: "Activity",
  reports: "Statements & trust",
};
type Section = keyof typeof sections;
type Lease = { unit: { property: { name: string }; unit_number: string }; tenant: { full_name: string } };
type Payment = {
  id: string;
  payment_type: string;
  period_month: number;
  currency: string;
  amount_paid: string;
  payment_date: string;
  tenancy: Lease;
  method: string;
  reference: string | null;
  receipts: { receipt_number: string }[];
  collection: string | null;
};
type Entry = { id: string; date: string; kind: string; name: string; detail: string };
type Records = {
  year: number;
  current: number;
  account: string;
  section: Section;
  manager: boolean;
  payments?: Payment[];
  leases?: (Lease & { id: string; lease_start: string; lease_end: string | null })[];
  activity?: Entry[];
  statements?: { id: string; period_month: number; owner: { full_name: string }; status: string }[];
  ledger?: {
    id: string;
    created_at: string;
    type: string;
    amount: string;
    currency: string;
    owner: { full_name: string } | null;
    description: string | null;
  }[];
};
type Row = {
  id: string;
  period: string;
  name: string;
  sub: string;
  kind: string;
  detail: string;
  amount?: string;
  pdf?: string;
  search?: string;
};
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const display = (v: string) => v.replace(/_/g, " ");
const money = (cents: number, currency: string) =>
  currency +
  " " +
  (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const place = (t: Lease) =>
  t.unit.property.name + (t.unit.unit_number === "Main Unit" ? "" : " · " + t.unit.unit_number);
const day = (date: string) => harareDate(new Date(date));

function paymentRows(payments: Payment[]): Row[] {
  return payments.map((p) => {
    const receipt = p.receipts.map((r) => r.receipt_number).join(", ");
    return {
      id: p.id,
      period: months[p.period_month - 1],
      name: place(p.tenancy),
      sub: p.tenancy.tenant.full_name,
      kind: display(p.payment_type),
      detail: [
        p.payment_date.slice(0, 10),
        display(p.method),
        receipt || p.reference,
        p.collection && "Collection " + p.collection,
      ]
        .filter(Boolean)
        .join(" · "),
      search: p.reference || "",
      amount: money(Math.round(Number(p.amount_paid) * 100), p.currency),
      pdf: receipt ? (process.env.NEXT_PUBLIC_API_URL || "/api") + "/receipts/" + p.id + "/pdf" : undefined,
    };
  });
}

function otherRows(data: Records): Row[] {
  if (data.leases)
    return data.leases.map((l) => ({
      id: l.id,
      period: l.lease_start.slice(0, 10),
      name: place(l),
      sub: l.tenant.full_name,
      kind: "Lease",
      detail: l.lease_end ? "Ends " + l.lease_end.slice(0, 10) : "No end date recorded",
    }));
  if (data.activity) return data.activity.map((a) => ({ ...a, period: day(a.date), sub: "" }));
  const statements = (data.statements ?? []).map((s) => ({
    id: s.id,
    period: months[s.period_month - 1],
    name: s.owner.full_name,
    sub: "",
    kind: "Owner statement",
    detail: s.status,
  }));
  const ledger = (data.ledger ?? []).map((t) => ({
    id: t.id,
    period: day(t.created_at),
    name: t.owner?.full_name || "Trust ledger",
    sub: display(t.type),
    kind: "Trust transaction",
    detail: t.description || "",
    amount: money(Math.round(Number(t.amount) * 100), t.currency),
  }));
  return [...statements, ...ledger];
}

const field = "h-10 rounded-lg border bg-background px-3 text-sm";
const help = {
  payments: "Find rent by the month it covers. Each row also shows the date the money was received.",
  leases:
    "Leases with dates or payments in this year, including former tenants. Dates and names reflect the records on file.",
  activity:
    "Dated records for maintenance, inspections, applications, messages, renewals, notices, deposits and levies.",
  reports:
    "Statements use the month they cover. Trust transactions use the date they were posted in Zimbabwe.",
};

function RecordList({ data }: { data: Records }) {
  const [query, setQuery] = useState("");
  const [month, setMonth] = useState(0);
  const [kind, setKind] = useState("");
  const [limit, setLimit] = useState(50);
  const payments = data.payments;
  const all = payments ? paymentRows(payments) : otherRows(data);
  const term = query.trim().toLowerCase();
  const matches = all.filter(
    (row) =>
      (!month || row.period === months[month - 1]) &&
      (!kind || row.kind === kind) &&
      [row.name, row.sub, row.kind, row.detail, row.search, row.amount]
        .join(" ")
        .toLowerCase()
        .includes(term),
  );
  const kinds = Array.from(new Set(all.map((r) => r.kind))).sort();
  const totals = new Map<string, number>();
  if (payments) {
    const selected = new Set(matches.map((m) => m.id));
    for (const p of payments)
      if (selected.has(p.id)) {
        totals.set(p.currency, (totals.get(p.currency) || 0) + Math.round(Number(p.amount_paid) * 100));
      }
  }
  return (
    <section className="space-y-4">
      <p className="text-sm text-muted-foreground">{help[data.section]}</p>
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          aria-label="Search records"
          className={field + " min-w-0 flex-1 basis-60"}
          value={query}
          placeholder={payments ? "Find a property, tenant or receipt" : "Search records"}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(50);
          }}
        />
        {payments && (
          <select
            aria-label="Allocation month"
            className={field}
            value={month}
            onChange={(e) => {
              setMonth(Number(e.target.value));
              setLimit(50);
            }}
          >
            <option value={0}>All months</option>
            {months.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
        )}
        {kinds.length > 1 && (
          <select
            aria-label="Record type"
            className={field + " capitalize"}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setLimit(50);
            }}
          >
            <option value="">All types</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm" aria-live="polite">
        <span>
          {matches.length.toLocaleString("en-US")} {matches.length === 1 ? "record" : "records"} ·{" "}
          {month ? months[month - 1] + " " : ""}
          {data.year}
        </span>
        {payments && totals.size > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-muted-foreground">{kind || "All payments"}</span>
            {Array.from(totals, ([currency, cents]) => (
              <strong key={currency} className="text-lg tabular-nums">
                {money(cents, currency)}
              </strong>
            ))}
          </div>
        )}
      </div>
      <div className="divide-y rounded-xl border bg-card">
        {matches.length === 0 && (
          <p className="p-8 text-center text-sm text-muted-foreground">
            {all.length
              ? "No matches. Try a different search or filter."
              : "No records in this section for " + data.year + "."}
          </p>
        )}
        {matches.slice(0, limit).map((row) => (
          <article
            key={row.id}
            className="grid grid-cols-[1fr_auto] items-center gap-2 p-4 text-sm md:grid-cols-[7rem_1.1fr_1.5fr_auto] md:gap-5"
          >
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {row.period}
              {payments && " " + data.year}
            </span>
            <div className="col-span-2 min-w-0 break-words md:col-span-1">
              <h2 className="font-medium">{row.name}</h2>
              {row.sub && <p className="text-muted-foreground">{row.sub}</p>}
            </div>
            <div className="col-span-2 min-w-0 break-words md:col-span-1">
              <p className="capitalize">{row.kind}</p>
              <p className="text-xs text-muted-foreground">{row.detail}</p>
            </div>
            <div className="col-start-2 row-start-1 text-right md:col-start-auto md:row-start-auto">
              {row.amount && <p className="font-semibold tabular-nums">{row.amount}</p>}
              {row.pdf && (
                <a
                  className="text-xs underline underline-offset-2"
                  href={row.pdf}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Receipt PDF
                </a>
              )}
            </div>
          </article>
        ))}
      </div>
      {matches.length > limit && (
        <button className={field} onClick={() => setLimit(limit + 50)}>
          Show more
        </button>
      )}
    </section>
  );
}

export function YearRecords({ year }: { year: number }) {
  const [section, setSection] = useState<Section>("payments");
  const [records, setRecords] = useState<Records | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    apiClient<Records>("/dashboard/years/" + year + "/" + section, { cache: "no-store" })
      .then((result) => {
        if (!active) return;
        if (!result.success) setError(result.error);
        else if (result.data?.year === year && result.data.section === section) setRecords(result.data);
        else setError("Could not verify the selected account year.");
      })
      .catch(() => {
        if (active) setError("Unable to load these records.");
      });
    return () => {
      active = false;
    };
  }, [year, section, attempt]);
  const ready = records?.section === section && records.year === year;
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-5 md:p-8">
      <header className="flex items-center justify-between gap-3 border-b pb-4">
        <a className="text-sm font-medium underline underline-offset-4" href="/dashboard/rent">
          Back to current register
        </a>
        <div className="flex items-center gap-3">
          <AccountYear value={String(year)} />
          <AccountSwitcher />
        </div>
      </header>
      <div>
        <p className="mb-1 text-sm font-medium text-muted-foreground">{records?.account}</p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">{year} records</h1>
          <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium">
            {records && year > records.current ? "Preview · " : ""}Read only
          </span>
        </div>
      </div>
      <nav aria-label="Annual records" className="flex flex-wrap gap-2">
        {(Object.keys(sections) as Section[])
          .filter((key) => key !== "reports" || records?.manager)
          .map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={key === section}
              onClick={() => setSection(key)}
              className={
                "rounded-lg px-3 py-2 text-sm font-medium " +
                (key === section ? "bg-foreground text-background" : "bg-muted hover:bg-muted/70")
              }
            >
              {sections[key]}
            </button>
          ))}
      </nav>
      {error ? (
        <div role="alert" className="space-y-2">
          <p>{error}</p>
          <button type="button" className={field} onClick={() => retry((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : ready ? (
        <RecordList key={section} data={records} />
      ) : (
        <p role="status">Loading {year} records…</p>
      )}
    </main>
  );
}
