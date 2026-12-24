type RentPayment = {
  currency: string;
  status: string;
  amount_paid: { toString(): string };
};

// A tenant can settle one period with multiple receipts. Payment status
// belongs to each individual instalment, not the combined balance.
export function rentTotal(payments: RentPayment[], currency: string, due: number) {
  if (payments.some((payment) => payment.currency !== currency)) return null;
  const cents = payments.reduce((sum, payment) => sum + Math.round(Number(payment.amount_paid) * 100), 0);
  let status = 'unpaid';
  if (cents > 0) {
    status = cents < Math.round(due * 100) ? 'partial' : 'paid';
    if (status === 'paid' && payments.some((p) => p.status === 'late')) status = 'late';
  }
  return { amountCollected: cents / 100, status };
}
