// SPDX-License-Identifier: AGPL-3.0-only

/** An amount in the currency the registrar billed it in; nothing is converted. */
export function money(amount: number, currency: string | undefined): string {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currency ?? 'EUR',
    maximumFractionDigits: 2,
  }).format(amount);
}
