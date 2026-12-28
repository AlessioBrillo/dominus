// SPDX-License-Identifier: AGPL-3.0-only

/** An amount in the currency the registrar billed it in; `convertedNote` adds the euro value. */
export function money(amount: number, currency: string | undefined): string {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currency ?? 'EUR',
    maximumFractionDigits: 2,
  }).format(amount);
}

/** "≈ €10.12 (ECB 2026-12-19)", or nothing when no conversion happened. */
export function convertedNote(
  converted: { eur: number; rateDate?: string } | undefined,
): string | undefined {
  if (converted?.rateDate === undefined) return undefined;
  return `≈ ${money(converted.eur, 'EUR')} (ECB ${converted.rateDate})`;
}
