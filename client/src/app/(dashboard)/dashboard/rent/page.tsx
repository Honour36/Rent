"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api-client";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Search } from "@/components/icons";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

const filters = ["All", "No entry", "Partial", "Paid", "Review", "Vacant"] as const;
type State = (typeof filters)[number];
type Row = {
  unitId: string;
  propertyId: string;
  unit: string;
  property: string;
  address: string | null;
  tenant?: string;
  tenantId?: string;
  tenancyId?: string;
  currency?: string;
  rent: number;
  paid: number | null;
  balance: number | null;
  state: State;
  issue: string;
  receiptId?: string;
};
type Register = { today: string; period: string; rows: Row[] };
type Receipt = { paymentId: string; number: string };
type LastEntry = Receipt & { text: string; expires: number };
const methods = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  ecocash: "EcoCash",
  innbucks: "InnBucks",
  other: "Other",
};
const styles: Record<State, string> = {
  All: "",
  Paid: "bg-emerald-600/10 text-emerald-700 dark:text-emerald-300",
  Partial: "bg-amber-500/15 text-amber-800 dark:text-amber-200",
  "No entry": "bg-sky-500/10 text-sky-800 dark:text-sky-200",
  Review: "bg-orange-500/15 text-orange-800 dark:text-orange-200",
  Vacant: "bg-muted text-muted-foreground",
};
function money(r: Row, amount: number | null) {
  if (amount === null || !r.currency) return "—";
  const prefix = r.currency === "USD" ? "$" : r.currency + " ";
  return (
    prefix +
    (amount / 100).toLocaleString("en-US", {
      minimumFractionDigits: amount % 100 ? 2 : 0,
      maximumFractionDigits: 2,
    })
  );
}
const selectStyle = "h-10 rounded-lg border bg-background px-3 text-sm font-medium";
const columns =
  "grid grid-cols-[1fr_auto] gap-2 md:gap-3 md:grid-cols-[minmax(11rem,2fr)_minmax(7rem,1fr)_minmax(7rem,1fr)_minmax(11rem,1fr)] md:items-center";

export default function RentRegister() {
  const user = useCurrentUser();
  const [data, setData] = useState<Register | null>(null);
  const [period, setPeriod] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<State>("All");
  const [method, setMethod] = useState("cash");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [last, setLast] = useState<LastEntry | null>(null);
  const posting = useRef(false);
  const request = useRef(0);

  const load = useCallback(async (month: string) => {
    const seq = ++request.current;
    setLoading(true);
    try {
      const res = await apiClient<Register>("/payments/register" + (month ? "?period=" + month : ""), {
        cache: "no-store",
      });
      if (seq !== request.current) return;
      if (!res.success) {
        setError(res.error);
        setData(null);
        return;
      }
      setData(res.data);
      setPeriod(res.data.period);
    } catch {
      if (seq === request.current) {
        setData(null);
        setError("Register unavailable. Reconnect and refresh.");
      }
    } finally {
      if (seq === request.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load("");
    return () => {
      request.current++;
    };
  }, [load]);
  useEffect(() => {
    if (!last) return;
    const id = window.setTimeout(() => setLast(null), Math.max(0, last.expires - Date.now()));
    return () => window.clearTimeout(id);
  }, [last]);

  async function record(row: Row | null) {
    if (!data || posting.current || loading || (!row && !last)) return;
    posting.current = true;
    setBusy(row?.unitId ?? "undo");
    setError("");
    setNotice("");
    try {
      if (row) {
        const [periodYear, periodMonth] = data.period.split("-").map(Number);
        const res = await apiClient<Receipt>("/payments/confirm", {
          method: "POST",
          data: {
            tenantId: row.tenantId,
            tenancyId: row.tenancyId,
            unitId: row.unitId,
            periodYear,
            periodMonth,
            currency: row.currency,
            expectedRent: row.rent,
            expectedBalance: row.balance,
            method,
          },
        });
        if (res.success)
          setLast({
            ...res.data,
            expires: Date.now() + 300000,
            text: money(row, row.balance) + " recorded for " + row.property + " · " + row.tenant,
          });
        else setError(res.error);
      } else if (last) {
        const res = await apiClient("/payments/" + last.paymentId + "/undo", { method: "POST" });
        if (res.success) {
          setNotice("Payment reversed. The change is in the audit history.");
          setLast(null);
        } else setError(res.error);
      }
    } catch {
      setError("Connection interrupted. Check the refreshed balance before trying again.");
    } finally {
      await load(data.period);
      posting.current = false;
      setBusy("");
    }
  }

  const locked = loading || !!busy;
  const rows = data?.rows ?? [];
  const term = query.toLowerCase().trim();
  const matches = rows.filter((r) =>
    [r.property, r.address, r.unit, r.tenant].join(" ").toLowerCase().includes(term),
  );
  const visible = matches.filter((r) => filter === "All" || filter === r.state);
  const manager = user?.role === "admin" || user?.role === "senior_agent";
  const historical = data && data.period !== data.today.slice(0, 7);
  const title =
    period &&
    new Date(period + "-01T12:00:00Z").toLocaleDateString("en-GB", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  return (
    <main className="mx-auto max-w-6xl space-y-5 pb-10">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Rent register</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {title} {data && " · " + rows.length + " units"}
          </p>
        </div>
        <nav className="flex flex-wrap items-center gap-4 text-sm font-medium">
          {manager && (
            <Link className="hover:underline" href="/dashboard/reports/reconciliation">
              Review payments
            </Link>
          )}
          <Link className="hover:underline" href="/dashboard/payments">
            History
          </Link>
          <button
            className="text-muted-foreground hover:underline"
            type="button"
            disabled={locked}
            onClick={() => {
              setError("");
              void load(period);
            }}
          >
            Refresh
          </button>
          <Link className="rounded-lg border bg-card px-4 py-2.5 hover:bg-muted" href="/dashboard/payments/new">
            Other payment
          </Link>
        </nav>
      </header>
      <div className="flex flex-wrap items-end gap-3">
        <label className="relative w-full flex-1 basis-64">
          <span className="sr-only">Find a tenant, property or unit</span>
          <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            className="h-10 pl-9"
            placeholder="Find a tenant, property or unit"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          Rent month
          <input
            type="month"
            value={period}
            disabled={locked}
            min={data ? data.today.slice(0, 4) + "-01" : undefined}
            max={data?.today.slice(0, 7)}
            className={selectStyle}
            onChange={(e) => {
              const v = e.target.value;
              if (v && data && v.slice(0, 4) === data.today.slice(0, 4)) {
                setPeriod(v);
                setData(null);
                setError("");
                setFilter("All");
                setLast(null);
                void load(v);
              }
            }}
          />
        </label>
        {!historical && (
          <label className="grid gap-1 text-xs font-medium">
            Payment method
            <select
              className={selectStyle}
              disabled={locked}
              value={method}
              onChange={(e) => setMethod(e.target.value)}
            >
              {Object.entries(methods).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {data && (
        <p className="text-sm text-muted-foreground">
          {historical
            ? "This register shows active leases. Choose an account year above to see former tenants and their payments."
            : "Confirm records money received today, " +
              data.today +
              ". For part payments, advances or paper receipts, choose Other."}
        </p>
      )}
      <div role="group" aria-label="Payment status" className="flex flex-wrap gap-2">
        {filters.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={
              "rounded-full border px-3 py-2 text-sm font-medium " +
              (filter === f ? "border-foreground bg-foreground text-background" : "bg-card hover:bg-muted")
            }
          >
            {f}{" "}
            <span className="ml-1 tabular-nums opacity-75">
              {f === "All" ? matches.length : matches.filter((r) => r.state === f).length}
            </span>
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-muted p-3 text-sm">
          {notice}
        </p>
      )}
      {last && (
        <div
          role="status"
          className="sticky top-12 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-emerald-600/40 bg-card p-4 text-sm shadow-sm"
        >
          <strong className="mr-auto">{last.text}</strong>
          <Link href={"/dashboard/receipts/" + last.paymentId} className="underline">
            Receipt {last.number}
          </Link>
          <Button variant="outline" disabled={locked} onClick={() => record(null)}>
            Undo
          </Button>
        </div>
      )}
      {loading && !data && (
        <p role="status" className="py-10 text-center text-muted-foreground">
          Loading register…
        </p>
      )}
      {data && (
        <section
          className="divide-y overflow-hidden rounded-xl border bg-card"
          aria-label="Monthly rent"
          aria-busy={locked}
        >
          <div
            className={
              columns + " hidden bg-muted/60 px-4 py-3 text-xs font-medium text-muted-foreground md:grid"
            }
          >
            <span>Property / tenant</span>
            <span>Received / rent</span>
            <span>Status</span>
            <span className="text-right">Record payment</span>
          </div>
          {visible.length === 0 && (
            <div className="p-10 text-center text-sm text-muted-foreground">
              {rows.length ? "No units match this search and filter." : "No units in this account."}
            </div>
          )}
          {visible.map((r) => {
            const eligible = r.state === "Partial" || r.state === "No entry";
            const other =
              "/dashboard/payments/new?tenancy=" + r.tenancyId + "&period=" + period + "&method=" + method;
            return (
              <article key={r.unitId} className={columns + " px-4 py-4 hover:bg-muted/20"}>
                <div className="min-w-0 break-words col-span-2 md:col-span-1">
                  <h2 className="text-sm font-semibold">
                    {r.property}
                    {r.unit && r.unit !== "Main Unit" ? " · " + r.unit : ""}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">{r.tenant || (r.state === "Vacant" ? "Vacant" : "No tenant linked")}</p>
                </div>
                <div className="text-sm tabular-nums">
                  {r.currency && (
                    <>
                      <span className="mr-1 text-xs text-muted-foreground md:hidden">Received</span>
                      {money(r, r.paid)} <span className="text-muted-foreground">/ {money(r, r.rent)}</span>
                    </>
                  )}
                </div>
                <div className="self-center text-right md:text-left">
                  <span className={"rounded-md px-2.5 py-1 text-xs font-medium " + styles[r.state]}>
                    {r.state}
                  </span>
                  {r.issue && <p className="mt-1.5 text-xs text-muted-foreground">{r.issue}</p>}
                </div>
                <div className="col-span-2 flex flex-wrap items-center justify-end gap-2 text-sm font-medium md:col-span-1">
                  {!r.tenancyId && r.state === "Review" && r.propertyId && (
                    <Link className="underline" href={"/dashboard/properties/" + r.propertyId}>Review property</Link>
                  )}
                  {r.receiptId && (
                    <Link className="underline" href={"/dashboard/receipts/" + r.receiptId}>
                      Receipt
                    </Link>
                  )}
                  {r.tenancyId &&
                    (eligible || r.issue === "Use detailed entry" || r.issue === "Verify historical rate") && (
                      <Link href={other} className="text-muted-foreground hover:underline">
                        Other
                      </Link>
                    )}
                  {eligible && (
                    <Button
                      disabled={locked}
                      className="h-11 min-w-28 bg-emerald-700 px-3 text-white hover:bg-emerald-800 md:flex-none"
                      aria-label={"Confirm " + money(r, r.balance) + " for " + r.tenant + " at " + r.property}
                      onClick={() => record(r)}
                    >
                      {busy === r.unitId ? "Saving…" : "Confirm " + money(r, r.balance)}
                    </Button>
                  )}
                  {r.state === "Review" && manager && (
                    <Link className="underline" href="/dashboard/leases">
                      Leases
                    </Link>
                  )}
                  {r.state === "Vacant" && manager && (
                    <Link className="underline" href="/dashboard/tenants">
                      Tenants
                    </Link>
                  )}
                  {r.state === "Paid" && !r.receiptId && (
                    <Link className="underline" href="/dashboard/payments">
                      History
                    </Link>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}
    </main>
  );
}
