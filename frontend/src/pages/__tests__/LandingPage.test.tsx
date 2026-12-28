// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ login: vi.fn(), logout: vi.fn(), isAuthenticated: false, isLoading: false }),
}));

vi.mock('@/api/legal', () => ({
  getLegalContent: vi.fn(),
}));

import { LandingPage } from '../LandingPage';
import { getLegalContent } from '@/api/legal';

function renderLanding() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getLegalContent).mockReset();
  vi.mocked(getLegalContent).mockResolvedValue({
    mode: 'cloud',
    status: 'cloud_waitlist',
    version: '2026-11-20',
    contentHash: 'a'.repeat(64),
    documentHashes: { terms: 'a'.repeat(64), privacy: 'a'.repeat(64) },
    waitlistAvailable: false,
    updatedAt: '2026-11-20',
    securityContactAvailable: false,
    sourceCodeUrl: 'https://github.com/AlessioBrillo/dominus',
    identityPublished: true,
    identity: {
      entityName: 'Example Operator',
      tradingName: '',
      entityKind: 'individual',
      legalForm: '',
      shareCapital: '',
      registeredAddress: 'Via Roma 1',
      vatId: '',
      reaNumber: '',
      registroImprese: '',
      pec: '',
      contactEmail: 'hello@example.it',
      privacyEmail: 'privacy@example.it',
      supervisoryAuthority: 'Garante per la protezione dei dati personali (Italy)',
      vatRegime: 'none',
    },
    documents: [],
  });
});

describe('LandingPage', () => {
  it('says what the product does', () => {
    renderLanding();
    expect(
      screen.getByText(/Know which domains to keep before the renewal bill arrives/),
    ).toBeInTheDocument();
  });

  it('names the five checks of the pipeline', () => {
    renderLanding();
    expect(screen.getByText('Candidate generation')).toBeInTheDocument();
    expect(screen.getByText('DNS pre-filter')).toBeInTheDocument();
    expect(screen.getByText('RDAP confirmation')).toBeInTheDocument();
    expect(screen.getByText('Scoring')).toBeInTheDocument();
    expect(screen.getByText('Trademark gate')).toBeInTheDocument();
  });

  it('does not publish prices while the hosted edition is a waitlist', async () => {
    renderLanding();
    const notices = await screen.findAllByText(/The hosted edition is not on sale yet/);
    expect(notices.length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: 'Pricing' })).not.toBeInTheDocument();
    expect(screen.queryByText(/35\.38/)).not.toBeInTheDocument();
  });

  it('offers the waitlist and the community edition, and keeps the sign-in', async () => {
    renderLanding();
    const waitlistLinks = await screen.findAllByRole('link', { name: /Follow the project/ });
    expect(waitlistLinks.length).toBeGreaterThan(0);
    expect(
      screen.getByRole('link', { name: /Self-host the community edition/ }),
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText('API Key')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Authenticate' })).toBeInTheDocument();
    expect(screen.queryByText(/New here\? Create a workspace/)).not.toBeInTheDocument();
  });

  it('publishes prices only when the hosted edition is on sale', async () => {
    vi.mocked(getLegalContent).mockResolvedValue({
      mode: 'cloud',
      status: 'cloud_paid',
      version: '2026-11-20',
      contentHash: 'a'.repeat(64),
      documentHashes: { terms: 'a'.repeat(64), privacy: 'a'.repeat(64) },
      waitlistAvailable: false,
      updatedAt: '2026-11-20',
      securityContactAvailable: false,
      sourceCodeUrl: 'https://github.com/AlessioBrillo/dominus',
      identityPublished: true,
      identity: {
        entityName: 'Example Operator SRL',
        tradingName: 'DOMINUS',
        entityKind: 'company',
        legalForm: 'SRL',
        shareCapital: 'EUR 10,000.00 fully paid',
        registeredAddress: 'Via Roma 1',
        vatId: 'IT12345678901',
        reaNumber: 'RM-123456',
        registroImprese: 'Registro Imprese di Roma',
        pec: 'example@pec.it',
        contactEmail: 'hello@example.it',
        privacyEmail: 'privacy@example.it',
        supervisoryAuthority: 'Garante per la protezione dei dati personali (Italy)',
        vatRegime: 'ordinary',
      },
      documents: [],
    });
    renderLanding();
    expect(await screen.findByRole('heading', { name: 'Pricing' })).toBeInTheDocument();
    // One self-service paid price, shown as the total payable: no ×1.22
    // display multiplication. The hosted free tier is an evaluation, and
    // annual billing is the same plan paid for ten months.
    expect(screen.getByText('€29')).toBeInTheDocument();
    expect(screen.getAllByText(/€290/).length).toBeGreaterThan(0);
    expect(screen.getByText('Hosted free')).toBeInTheDocument();
    expect(screen.queryByText(/35\.38/)).not.toBeInTheDocument();
    expect(screen.queryByText(/96\.38/)).not.toBeInTheDocument();
    expect(screen.queryByText('Team')).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('link', { name: /Start free|Start Pro trial/ }).length,
    ).toBeGreaterThan(0);
  });

  it('links the legal documents', () => {
    renderLanding();
    expect(screen.getByRole('link', { name: 'Legal notice' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Terms' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy' })).toBeInTheDocument();
  });

  it('describes the installable mobile app without a purchase path', () => {
    renderLanding();
    expect(
      screen.getByRole('heading', { name: 'The same method, in five decision screens' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/The app is free and has no prices, checkout or upgrade button/),
    ).toBeInTheDocument();
  });

  it('uses the configured operator contact address, never a parked domain', async () => {
    vi.mocked(getLegalContent).mockResolvedValue({
      mode: 'cloud',
      status: 'cloud_paid',
      version: '2026-11-20',
      contentHash: 'a'.repeat(64),
      documentHashes: { terms: 'a'.repeat(64), privacy: 'a'.repeat(64) },
      waitlistAvailable: false,
      updatedAt: '2026-11-20',
      securityContactAvailable: false,
      sourceCodeUrl: 'https://github.com/AlessioBrillo/dominus',
      identityPublished: true,
      identity: {
        entityName: 'Example Operator',
        tradingName: 'DOMINUS',
        entityKind: 'individual',
        legalForm: '',
        shareCapital: '',
        registeredAddress: 'Via Roma 1',
        vatId: '',
        reaNumber: '',
        registroImprese: '',
        pec: '',
        contactEmail: 'operator@example.it',
        privacyEmail: 'privacy@example.it',
        supervisoryAuthority: 'Garante per la protezione dei dati personali (Italy)',
        vatRegime: 'none',
      },
      documents: [],
    });
    renderLanding();
    const contact = await screen.findByRole('link', { name: 'contact us' });
    expect(contact).toHaveAttribute(
      'href',
      'mailto:operator@example.it?subject=Dedicated%20infrastructure%20enquiry',
    );
    expect(document.body.textContent).not.toContain('dominus.app');
  });

  it('never sends a community self-hoster to a signup that is not mounted', async () => {
    vi.mocked(getLegalContent).mockResolvedValue({
      mode: 'community',
      status: 'community',
      version: '2026-11-20',
      contentHash: 'a'.repeat(64),
      documentHashes: { terms: 'a'.repeat(64), privacy: 'a'.repeat(64) },
      waitlistAvailable: false,
      updatedAt: '2026-11-20',
      securityContactAvailable: false,
      sourceCodeUrl: 'https://github.com/AlessioBrillo/dominus',
      identityPublished: false,
      identity: {
        entityName: '',
        tradingName: '',
        entityKind: 'individual',
        legalForm: '',
        shareCapital: '',
        registeredAddress: '',
        vatId: '',
        reaNumber: '',
        registroImprese: '',
        pec: '',
        contactEmail: '',
        privacyEmail: '',
        supervisoryAuthority: '',
        vatRegime: 'none',
      },
      documents: [],
    });
    renderLanding();

    expect(
      await screen.findByRole('link', { name: /Self-host the community edition/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Create a workspace/ })).not.toBeInTheDocument();
  });
});

describe('LandingPage on a free hosted instance', () => {
  it('opens signup, labels the paid prices as planned and offers no purchase', async () => {
    const base = await vi.mocked(getLegalContent)();
    vi.mocked(getLegalContent).mockResolvedValue({ ...base, status: 'cloud_free' });
    renderLanding();

    expect(await screen.findAllByText('Planned price, not on sale yet')).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: /Create a workspace/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: 'Get Pro' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Get Portfolio' })).not.toBeInTheDocument();
    expect(screen.queryByText(/may withdraw within 14 days/)).not.toBeInTheDocument();
  });
});
