const INR_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

/**
 * Formats an integer/decimal amount in Indian Rupees (e.g. ₹1,24,500).
 */
export function formatINR(amount: number): string {
  return INR_FORMATTER.format(Math.round(amount));
}
