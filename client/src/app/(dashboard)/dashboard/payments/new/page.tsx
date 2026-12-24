"use client";

import { useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import Link from "next/link";
import { harareDate } from "@/lib/account-year";
import { ArrowLeft, MessageCircle, FileText, ExternalLink, CheckCircle2, Printer } from "@/components/icons";

import { usePayments, CreatePaymentDto } from "@/hooks/usePayments";
import { useTenants } from "@/hooks/useTenants";
import { useReceipts } from "../../receipts/_hooks/useReceipts";
import { apiClient } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";

interface PaymentResult {
  payment: any;
  receipt: any;
  collectionLink: string | null;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export default function RecordPaymentPage() {
  const router = useRouter();
  const { createPayment, loading: submitting } = usePayments();
  const { tenants, loading: loadingTenants } = useTenants();

  const activeTenancies = tenants
    .filter((t) => t.activeTenancy)
    .map((t) => ({
      tenantId: t.id,
      tenantName: t.full_name,
      tenancyId: t.activeTenancy!.id,
      unitNumber: t.activeTenancy!.unit.unit_number,
      propertyName: t.activeTenancy!.unit.property.name,
      currency: t.activeTenancy!.currency,
      rentAmount: t.activeTenancy!.rent_amount,
    }));

  const today = harareDate();
  const [formData, setFormData] = useState<Partial<CreatePaymentDto>>({
    currency: "USD",
    method: "cash",
    periodMonth: Number(today.slice(5, 7)),
    periodYear: Number(today.slice(0, 4)),
    paymentDate: today,
  });
  const [selectedTenancy, setSelectedTenancy] = useState<(typeof activeTenancies)[0] | null>(null);
  const { getSignedUrl } = useReceipts();
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || loadingTenants || !tenants.length) return;
    const query = new URLSearchParams(window.location.search);
    const target = query.get("tenancy");
    const period = query.get("period");
    if (!target || !period || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(period)) return;
    prefilled.current = true;
    const selected = activeTenancies.find(t => t.tenancyId === target);
    if (!selected) {
      toast.error("Check the active lease before entering this payment.");
      return;
    }
    const [year,month] = period.split("-").map(Number);
    const method = query.get("method") || "cash";
    setSelectedTenancy(selected);
    setFormData(prev => ({ ...prev, tenancyId: target, paymentType: "rent", periodMonth: month, periodYear: year,
      currency: selected.currency, method: ["cash","ecocash","bank_transfer","innbucks","other"].includes(method) ? method : "cash", amountPaid: undefined }));
  }, [loadingTenants,tenants,activeTenancies]);
  const [paymentResult, setPaymentResult] = useState<PaymentResult | null>(null);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [notifying, setNotifying] = useState(false);
  const [depositInfo, setDepositInfo] = useState<{ required_amount: number; paid_amount: number; balance: number; currency: string } | null>(null);
  const [depositError, setDepositError] = useState("");
  const [printAfterSave, setPrintAfterSave] = useState(false);
  const [printing, setPrinting] = useState(false);
  const printFrameRef = useRef<HTMLIFrameElement>(null);

  // Synchronous guard against double-submit - see note in
  // add-property-dialog.tsx for why the `submitting` state alone isn't
  // enough to stop a very fast double-click.
  const isSubmittingRef = useRef(false);

  /**
   * Signed receipt URLs point at Supabase Storage - a different origin
   * than this app. An iframe pointed straight at a cross-origin URL can't
   * be scripted (contentWindow.print() is blocked by the browser's
   * same-origin policy), which is why this fetches the PDF as a blob and
   * prints from a blob: URL instead - blob URLs created in this document
   * are same-origin, so the print call actually works. Falls back to
   * simply opening the PDF in a new tab (today's existing behavior) if
   * anything about that goes wrong, so this can never block recording the
   * payment itself.
   */
  const printReceipt = async (paymentId: string) => {
    setPrinting(true);
    try {
      const signedUrl = await getSignedUrl(paymentId);
      if (!signedUrl) throw new Error("No signed URL");
      const res = await fetch(signedUrl);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const iframe = printFrameRef.current;
      if (!iframe) throw new Error("No print frame");
      iframe.onload = () => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          window.open(signedUrl, "_blank");
        }
        setPrinting(false);
      };
      iframe.src = blobUrl;
    } catch {
      // Whatever went wrong, the payment is already safely recorded -
      // just fall back to the same "open the PDF" behavior the Receipts
      // page already uses.
      const fallbackUrl = await getSignedUrl(paymentId);
      if (fallbackUrl) window.open(fallbackUrl, "_blank");
      setPrinting(false);
    }
  };

  const fetchDepositInfo = async (tenancyId: string) => {
    setDepositError("");
    setDepositInfo(null);
    const res = await apiClient<{ required_amount: number; paid_amount: number; balance: number; currency: string }>(`/deposits/tenancy/${tenancyId}`);
    if (res.success) setDepositInfo((res as any).data);
    else setDepositError((res as any).error || "Could not load deposit info for this tenancy.");
  };

  const handleTenancyChange = (tenancyId: string) => {
    const sel = activeTenancies.find((t) => t.tenancyId === tenancyId);
    if (sel) {
      setSelectedTenancy(sel);
      setFormData({ ...formData, tenancyId, currency: sel.currency, amountPaid: Number(sel.rentAmount) });
      if (formData.paymentType === "deposit") fetchDepositInfo(tenancyId);
    }
  };

  const handlePaymentTypeChange = (type: "rent" | "deposit" | "lease_fee" | "levy" | "penalty" | "application_fee") => {
    if (type === "deposit" && formData.tenancyId) {
      fetchDepositInfo(formData.tenancyId);
      setFormData({ ...formData, paymentType: type, amountPaid: undefined });
    } else if (type === "rent" && selectedTenancy) {
      setDepositInfo(null);
      setDepositError("");
      setFormData({ ...formData, paymentType: type, amountPaid: Number(selectedTenancy.rentAmount) });
    } else {
      // lease_fee/levy/penalty/application_fee (or deposit/rent without a
      // tenancy selected yet) - amount varies per property/tenant, so
      // there's nothing to look up; the agent just enters it.
      setDepositInfo(null);
      setDepositError("");
      setFormData({ ...formData, paymentType: type, amountPaid: (type === "lease_fee" || type === "levy" || type === "penalty" || type === "application_fee") ? undefined : formData.amountPaid });
    }
  };

  const submitPayment = async (print: boolean) => {
    if (isSubmittingRef.current) return;
    if (!formData.tenancyId || !formData.amountPaid) {
      toast.warning("Please select a tenant and enter the amount paid.");
      return;
    }
    isSubmittingRef.current = true;
    setPrintAfterSave(print);
    try {
      const result = await createPayment(formData as CreatePaymentDto);
      if (result.success) {
        const data = (result as any).data as PaymentResult;
        setPaymentResult(data);
        toast.success("Payment recorded.", { description: `Receipt ${data.receipt?.receipt_number} generated.` });
        if (print && data.payment?.id) {
          printReceipt(data.payment.id);
        }
        // Show owner notification popup
        setNotifyOpen(true);
      } else {
        toast.error("Could not record payment", { description: (result as any).error });
      }
    } finally {
      isSubmittingRef.current = false;
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitPayment(false);
  };

  const handleNotify = async () => {
    if (!paymentResult) return;
    setNotifying(true);
    const owner = paymentResult.payment?.tenancy?.unit?.property?.owner;
    const tenant = paymentResult.payment?.tenancy?.tenant;
    const property = paymentResult.payment?.tenancy?.unit?.property;
    const receipt = paymentResult.receipt;

    const msg = `Dear ${owner?.full_name ?? "Owner"},\n\n${tenant?.full_name ?? "Your tenant"} has paid rent for ${property?.name ?? "the property"} - ${formData.currency} ${formData.amountPaid}. Receipt: ${receipt?.receipt_number}.` +
      (paymentResult.collectionLink ? `\n\nWhen would you like to collect this rent? Choose a date and time here: ${paymentResult.collectionLink}` : "") +
      `\n\nRental`;

    const phone = (owner?.phone ?? "").replace(/[^0-9]/g, "");
    if (phone) window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, "_blank");
    else toast.warning("Owner has no phone number on record.");

    setNotifying(false);
    setNotifyOpen(false);
    router.push(`/dashboard/receipts/${paymentResult.payment?.id}`);
  };

  const skipNotify = () => {
    setNotifyOpen(false);
    if (paymentResult) router.push(`/dashboard/receipts/${paymentResult.payment?.id}`);
    else router.push("/dashboard/payments");
  };

  const owner = paymentResult?.payment?.tenancy?.unit?.property?.owner;
  const tenant = paymentResult?.payment?.tenancy?.tenant;
  const property = paymentResult?.payment?.tenancy?.unit?.property;

  return (
    <div className="p-6 max-w-2xl mx-auto space-y-6">
      <Link href="/dashboard/payments" className="inline-flex items-center text-sm font-medium text-muted-foreground hover:text-primary">
        <ArrowLeft className="mr-2 h-4 w-4" />Back to Payments
      </Link>

      <Card>
        <CardHeader>
          <CardTitle>Record Payment</CardTitle>
          <CardDescription>Enter payment details to generate a receipt.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label>Tenant / Property <span className="text-destructive">*</span></Label>
  <SearchableSelect
                disabled={loadingTenants}
                value={formData.tenancyId ?? ""}
                onChange={handleTenancyChange}
                placeholder={loadingTenants ? "Loading tenants…" : "Search by tenant or property…"}
                searchPlaceholder="Type tenant name or property…"
                options={activeTenancies.map(t => ({
                  value: t.tenancyId,
                  label: t.tenantName,
                  sublabel: `${t.propertyName} · ${t.unitNumber} · ${t.currency} ${Number(t.rentAmount).toLocaleString()}/mo`,
                }))}
              />
              {selectedTenancy && (
                <p className="text-xs text-muted-foreground">
                  Rent: {selectedTenancy.currency} {Number(selectedTenancy.rentAmount).toLocaleString()}/mo
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Payment Type</Label>
              <div className="flex gap-2">
                <Button type="button" variant={(formData.paymentType ?? "rent") === "rent" ? "default" : "outline"} size="sm"
                  onClick={() => handlePaymentTypeChange("rent")}>
                  Rent
                </Button>
                <Button type="button" variant={formData.paymentType === "deposit" ? "default" : "outline"} size="sm"
                  onClick={() => handlePaymentTypeChange("deposit")}>
                  Deposit
                </Button>
                <Button type="button" variant={formData.paymentType === "lease_fee" ? "default" : "outline"} size="sm"
                  onClick={() => handlePaymentTypeChange("lease_fee")}>
                  Lease Fee
                </Button>
                <Button type="button" variant={formData.paymentType === "levy" ? "default" : "outline"} size="sm"
                  onClick={() => handlePaymentTypeChange("levy")}>
                  Levy
                </Button>
                <Button type="button" variant={formData.paymentType === "penalty" ? "default" : "outline"} size="sm"
                  onClick={() => handlePaymentTypeChange("penalty")}>
                  Penalty
                </Button>
                <Button type="button" variant={formData.paymentType === "application_fee" ? "default" : "outline"} size="sm"
                  onClick={() => handlePaymentTypeChange("application_fee")}>
                  Application Fee
                </Button>
              </div>
            </div>

            {formData.paymentType === "deposit" && (
              depositError ? (
                <p className="text-sm text-destructive">{depositError}</p>
              ) : depositInfo ? (
                <div className="rounded-md border bg-muted/40 p-3 text-sm space-y-1">
                  <p>Required: {depositInfo.currency} {Number(depositInfo.required_amount).toLocaleString()}</p>
                  <p>Paid so far: {depositInfo.currency} {Number(depositInfo.paid_amount).toLocaleString()}</p>
                  <p className="font-medium">Balance: {depositInfo.currency} {Number(depositInfo.balance).toLocaleString()}</p>
                </div>
              ) : formData.tenancyId ? (
                <p className="text-sm text-muted-foreground">Loading deposit info…</p>
              ) : (
                <p className="text-sm text-muted-foreground">Select a tenant first.</p>
              )
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Month</Label>
                <Select value={String(formData.periodMonth ?? "")} onValueChange={(v) => setFormData({ ...formData, periodMonth: Number(v) })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {MONTH_NAMES.map((name, i) => (
                      <SelectItem key={i + 1} value={String(i + 1)}>{name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Period Year</Label>
                <Input type="number" min={2000} value={formData.periodYear}
                  onChange={(e) => setFormData({ ...formData, periodYear: Number(e.target.value) })} required />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Amount Paid <span className="text-destructive">*</span></Label>
                <Input type="number" step="0.01" value={formData.amountPaid ?? ""}
                  onChange={(e) => setFormData({ ...formData, amountPaid: Number(e.target.value) })} required />
              </div>
              <div className="space-y-2">
                <Label>Currency</Label>
                <Select value={formData.currency} onValueChange={(v) => setFormData({ ...formData, currency: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="USD">USD</SelectItem>
                    <SelectItem value="ZiG">ZiG</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {formData.currency === "ZiG" && (
              <div className="space-y-2">
                <Label>ZiG to USD Rate</Label>
                <Input type="number" step="0.01" value={formData.zigUsdRate ?? ""}
                  onChange={(e) => setFormData({ ...formData, zigUsdRate: Number(e.target.value) })} />
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Payment Method</Label>
                <Select value={formData.method} onValueChange={(v) => setFormData({ ...formData, method: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="bank_transfer">Bank Transfer</SelectItem>
                    <SelectItem value="ecocash">EcoCash</SelectItem>
                    <SelectItem value="innbucks">InnBucks</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Reference</Label>
                <Input value={formData.reference ?? ""}
                  onChange={(e) => setFormData({ ...formData, reference: e.target.value })}
                  placeholder="Optional" />
              </div>
            </div>

            <div className="space-y-2">
              <Label>Receipt No.</Label>
              <Input value={formData.receiptNumber ?? ""}
                onChange={(e) => setFormData({ ...formData, receiptNumber: e.target.value })}
                placeholder="Leave blank to auto-number (REC-0001, REC-0002...)" />
              <p className="text-xs text-muted-foreground">Only fill this in if you need the digital receipt to match a number already written in a physical receipt book.</p>
            </div>

            <div className="space-y-2">
              <Label>Payment Date <span className="text-destructive">*</span></Label>
              <Input type="date" value={formData.paymentDate ?? ""}
                onChange={(e) => setFormData({ ...formData, paymentDate: e.target.value })} required />
            </div>

            <div className="pt-4 flex justify-end gap-2">
              <Button type="submit" variant="outline" disabled={submitting || !formData.tenancyId}>
                {submitting && !printAfterSave ? "Saving…" : "Record Payment"}
              </Button>
              <Button type="button" disabled={submitting || printing || !formData.tenancyId}
                onClick={() => submitPayment(true)} className="gap-1.5">
                <Printer className="h-4 w-4" />
                {submitting && printAfterSave ? "Saving…" : printing ? "Printing…" : "Record & Print"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Hidden iframe used to print the receipt PDF without opening a new
          tab - see printReceipt() for why this loads a blob: URL rather
          than the signed URL directly. Positioned off-screen instead of
          display:none, since some browsers refuse to print a display:none
          iframe's contents. */}
      <iframe ref={printFrameRef} title="Receipt print" className="fixed -left-[9999px] -top-[9999px] h-px w-px opacity-0" />

      {/* Owner notification popup */}
      <Dialog open={notifyOpen} onOpenChange={(v) => { if (!v) skipNotify(); }}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-green-600" />
              Payment Recorded
            </DialogTitle>
            <DialogDescription>
              {tenant?.full_name ?? "Tenant"} paid {formData.currency} {formData.amountPaid?.toLocaleString()} for{" "}
              <strong>{property?.name}</strong>. Receipt generated.
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-md border border-border bg-muted/30 px-4 py-3 text-sm space-y-1">
            <p><span className="text-muted-foreground">Owner:</span> <strong>{owner?.full_name ?? "-"}</strong></p>
            <p><span className="text-muted-foreground">Email:</span> {owner?.email ?? "Not on record"}</p>
            <p><span className="text-muted-foreground">Phone:</span> {owner?.phone ?? "Not on record"}</p>
          </div>

          <p className="text-sm text-muted-foreground">
            {owner?.email
              ? "An email has been sent to the owner automatically, with a link to choose when they'll collect this rent. You can also notify them on WhatsApp:"
              : "The owner has no email on record, so no automatic notification was sent. You can still notify them on WhatsApp:"}
          </p>

          <Button variant="outline" className="w-full" onClick={handleNotify} disabled={notifying || !owner?.phone}>
            <MessageCircle className="mr-2 h-4 w-4 text-green-600" />WhatsApp Owner
          </Button>

          <DialogFooter className="flex-col gap-2 sm:flex-row">
            {paymentResult && (
              <Button variant="secondary" asChild>
                <Link href={`/dashboard/receipts/${paymentResult.payment?.id}`} target="_blank">
                  <FileText className="mr-2 h-4 w-4" />View Receipt
                </Link>
              </Button>
            )}
            <Button onClick={skipNotify} variant="ghost">Skip for now</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
