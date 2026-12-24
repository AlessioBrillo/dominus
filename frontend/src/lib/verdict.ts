// SPDX-License-Identifier: AGPL-3.0-only

/** `undecided` means the engine has no market evidence: the owner decides. */
export function verdictLabel(verdict: string): string {
  return verdict === 'undecided' ? 'your call' : verdict;
}

export function verdictVariant(verdict: string): 'success' | 'warning' | 'danger' | 'outline' {
  switch (verdict) {
    case 'keep':
      return 'success';
    case 'reprice':
      return 'warning';
    case 'drop':
      return 'danger';
    default:
      return 'outline';
  }
}
