// SPDX-License-Identifier: AGPL-3.0-only
import { RenewalDemo } from '@/components/RenewalDemo';
import { Link } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { LoginForm } from '@/components/LoginForm';
import { WaitlistForm } from '@/components/WaitlistForm';
import { useLegalContent } from '@/hooks/useLegalContent';
import {
  ShieldCheck,
  Gauge,
  Briefcase,
  ArrowRight,
  ExternalLink,
  Clock,
  Smartphone,
  Bell,
} from 'lucide-react';
import { IS_STORE_BUILD } from '@/api/client';

/**
 * The public front door.
 *
 * The page answers three questions in order: what it does, whether the
 * hosted edition can be bought today, and how to start. The hosted edition
 * is not always on sale: when it is a waitlist, the page says so and does not
 * publish a price, a checkout or a signup that would create a workspace the
 * operator cannot serve.
 *
 * The sign-in stays on the page: a customer who already has a workspace must
 * not have to hunt for it.
 */
const REPOSITORY_URL = 'https://github.com/AlessioBrillo/dominus';

const PIPELINE_STAGES = [
  {
    label: 'Candidate generation',
    detail: 'Keyword combinations, brandable names, closeout imports.',
  },
  {
    label: 'DNS pre-filter',
    detail: 'DNSSEC-validated resolution; never available on an unverified answer.',
  },
  { label: 'RDAP confirmation', detail: 'The registry is asked, and premium names are rejected.' },
  {
    label: 'Scoring',
    detail: 'Maximum to pay, estimate and confidence — with the signals behind each one.',
  },
  {
    label: 'Trademark gate',
    detail: 'USPTO and EUIPO. A source that cannot answer blocks the recommendation.',
  },
];

const FEATURES = [
  {
    icon: Gauge,
    title: 'One question per domain',
    body: 'Buy or pass. The engine answers with the maximum you should pay, an estimate and a confidence — and shows which signals actually had data. It is designed to be conservative: when data is missing it lowers the estimate or refuses to answer.',
    // Without real comparable sales the engine never prints a price, so the
    // promise above would be empty: this is what the page says instead.
    bodyWithoutComps:
      'Buy or pass, keep or drop. The engine shows which signals had data and a confidence. A price appears only when comparable sales back it; this deployment has no comparable-sales source, so it answers "not calculable" instead of guessing.',
  },
  {
    icon: ShieldCheck,
    title: 'A trademark gate that fails closed',
    body: 'The check runs before any recommendation. If the source cannot answer, the verdict is unverified and the domain is never recommended.',
  },
  {
    icon: Briefcase,
    title: 'The portfolio, not the spreadsheet',
    body: 'A renewal clock per domain, a monthly keep/drop/reprice verdict, and the carry cost of every name you keep.',
  },
];

/** What DOMINUS answers, next to the tools a domain investor already knows. Facts about DOMINUS only. */
const COMPARISON = [
  {
    tool: 'Automated appraisals (Estibot, GoDaddy)',
    answers: 'What might this name be worth?',
  },
  {
    tool: 'Sales databases (NameBio)',
    answers: 'What did similar names sell for?',
  },
  {
    tool: 'DOMINUS',
    answers:
      'Should I renew, drop or buy this name — and what evidence says so? It uses reported sales as evidence, screens trademarks first, and records the renewal money you actually saved.',
  },
];

const FAQ = [
  {
    q: 'Is DOMINUS an appraisal service?',
    a: 'No. It answers keep, drop, reprice or buy, and shows the evidence behind the answer. A price appears only when at least three comparable sales back it; otherwise it says "not calculable".',
  },
  {
    q: 'What if there is no evidence for my domain?',
    a: 'The verdict is "your call", not a guess. You enter the price you would ask and see what share of it the renewal costs each year. DOMINUS never proposes that price.',
  },
  {
    q: 'Do my decisions last, and can I import the same list again?',
    a: 'Yes to both. A decision holds until the domain enters its next renewal cycle, and no rescore changes it. Importing a newer registrar list updates dates and prices and removes nothing. Dropped domains move to an archive that uses no allowance and keeps the saving you recorded.',
  },
  {
    q: 'What does the free hosted plan include?',
    a: '15 domains tracked (watchlist entries count too), 50 candidates scored per month, 1,000 API writes per month, renewal alerts at 30 and 7 days, a monthly digest and a monthly rescore. Every feature is included; the plans differ in capacity and cadence.',
  },
  {
    q: 'What do Pro and Portfolio add?',
    a: 'Capacity and cadence. Pro: 500 domains, 500 candidates per month, 3 people, a weekly digest and a daily rescore. Portfolio: the same cadence for 2,500 domains, 2,500 candidates and 5 people. No feature is reserved to a paid plan.',
  },
  {
    q: 'What happens if I cancel?',
    a: 'Your plan runs until the end of the paid period. After that every domain stays in your workspace, readable and exportable, and the 15 that renew first keep being monitored.',
  },
  {
    q: 'Which registrars can I import from?',
    a: 'GoDaddy, Namecheap and Cloudflare exports are recognised automatically, and any CSV with domain, renewal date and renewal cost works. Each price keeps its own currency; totals and verdicts use the dated ECB rate.',
  },
  {
    q: 'Can I leave, or run it myself?',
    a: 'Yes. The data export in Settings gives you everything, and the community edition is free software (AGPL v3) that reads the same data on your own machine.',
  },
];

/**
 * Published list prices, in euro, as the TOTAL payable at checkout.
 * Two hosted plans are self-service (ADR-0124); dedicated infrastructure is
 * arranged by agreement. Keep in sync with ADR-0111, ADR-0124 and Stripe.
 */
const PLANS = [
  {
    id: 'free',
    name: 'Community',
    net: 0,
    unit: 'forever',
    features: [
      'Self-hosted, AGPL v3',
      'One workspace',
      'No usage limits imposed by the project',
      'The full scoring engine and pipeline',
    ],
    cta: 'Self-host for free',
    href: REPOSITORY_URL,
  },
  {
    id: 'hosted-free',
    name: 'Hosted free',
    net: 0,
    unit: 'to evaluate',
    features: [
      '15 domains tracked, with the renewal clock (watchlist included)',
      '50 candidates scored per month',
      'Renewal alerts at 30 and 7 days, monthly digest and rescore',
      '1 seat, 1 machine key, 1,000 API writes per month',
      'Upgrade when your real list outgrows it',
    ],
    cta: 'Start free',
    href: '/signup',
  },
  {
    id: 'pro',
    name: 'Pro',
    net: 29,
    unit: 'per month',
    features: [
      '500 domains tracked (watchlist included)',
      '500 candidates scored per month',
      'Renewal alerts at 30 and 7 days, daily rescore, weekly digest',
      '3 people, 5 machine keys, 10,000 API writes per month',
      '€29/month, or €290/year (two months free)',
      'Email support answered within two business days',
    ],
    cta: 'Get Pro',
    href: '/signup?plan=pro',
    highlighted: true,
  },
  {
    id: 'portfolio',
    name: 'Portfolio',
    net: 79,
    unit: 'per month',
    features: [
      '2,500 domains tracked (watchlist included)',
      '2,500 candidates scored per month',
      'Same cadence as Pro: daily rescore, weekly digest',
      '5 people, 10 machine keys, 50,000 API writes per month',
      '€79/month, or €790/year (two months free)',
      'Email support answered within two business days',
    ],
    cta: 'Get Portfolio',
    href: '/signup?plan=portfolio',
  },
];

type VatRegime = 'ordinary' | 'forfettario' | 'none';

/** The published figure is what the customer pays, whatever the VAT regime. */
function displayPrice(totalEur: number): string {
  return `€${totalEur}`;
}

function priceNote(): string {
  return 'Total payable — VAT included where applicable';
}

function vatExplainer(regime: VatRegime): string {
  if (regime === 'ordinary') {
    return 'The price shown is the total payable: for Italian consumers it already includes 22% VAT. A business customer with a validated VAT ID is invoiced under the reverse charge mechanism and pays the same amount.';
  }
  if (regime === 'forfettario') {
    return 'The operator applies the Italian flat-rate regime: the price shown is the total payable and no VAT is added at checkout.';
  }
  return 'The operator is not subject to VAT: the price shown is the total payable.';
}

export function LandingPage() {
  const { data: legal } = useLegalContent();
  const status = legal?.status;
  // A store build never shows a price or a purchase path (ADR-0114).
  const isPaid = status === 'cloud_paid' && !IS_STORE_BUILD;
  const isWaitlist = status === 'cloud_waitlist';
  // Free hosted instance: the price is announced, nothing can be bought.
  const isFree = status === 'cloud_free' && !IS_STORE_BUILD;
  const showPricing = isPaid || isFree;
  // A community deployment has no tenant provisioning: sending a first-time
  // self-hoster to /signup produces a form that cannot succeed.
  const isCommunity = status === 'community';
  const waitlistHref = legal?.waitlistUrl ?? REPOSITORY_URL;
  const waitlistLabel = legal?.waitlistUrl ? 'Join the waitlist' : 'Follow the project';
  const firstPartyWaitlist = isWaitlist && !legal?.waitlistUrl && legal?.waitlistAvailable === true;
  const vatRegime: VatRegime = legal?.identity.vatRegime ?? 'ordinary';
  // The operator identity is configuration, never a hard-coded address. A
  // parked domain in the bundle would outlive the deployment it described.
  // Only a plain address is safe to interpolate into a mailto URI. Anything
  // else (query fragments, whitespace, control characters) falls back to the
  // repository instead of producing a broken or injected link.
  const contactEmail =
    legal?.identity.contactEmail?.trim().match(/^[^\s@?&#]+@[^\s@?&#]+$/)?.[0] ?? '';
  const dedicatedHref = contactEmail
    ? `mailto:${contactEmail}?subject=Dedicated%20infrastructure%20enquiry`
    : REPOSITORY_URL;

  return (
    <div className="min-h-screen bg-bg-primary text-text-primary">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-2">
            <span className="text-xl font-bold text-brand-400">DOMINUS</span>
            <span className="hidden text-xs text-text-muted sm:inline">
              Domain investment engine
            </span>
          </div>
          <nav aria-label="Main" className="flex items-center gap-4">
            <a href="#how" className="text-sm text-text-secondary hover:text-text-primary">
              How it works
            </a>
            <a href="#mobile" className="text-sm text-text-secondary hover:text-text-primary">
              Mobile
            </a>
            {showPricing && (
              <a href="#pricing" className="text-sm text-text-secondary hover:text-text-primary">
                Pricing
              </a>
            )}
            <a
              href={REPOSITORY_URL}
              rel="noreferrer"
              className="hidden items-center gap-1 text-sm text-text-secondary hover:text-text-primary sm:inline-flex"
            >
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
              GitHub
            </a>
            <a
              href="#signin"
              className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-text-secondary hover:text-text-primary"
            >
              Sign in
            </a>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto max-w-6xl px-4 py-16">
          <div className="grid gap-10 lg:grid-cols-[3fr_2fr] lg:items-center">
            <div>
              <Badge variant="outline" className="mb-4">
                Renewal decisions, with evidence
              </Badge>
              <h1 className="text-4xl font-bold leading-tight text-text-primary sm:text-5xl">
                Know which domains to keep before the renewal bill arrives.
              </h1>
              <p className="mt-4 max-w-2xl text-lg text-text-secondary">
                Import your registrar export and get a keep, drop or reprice decision for every
                domain, with the renewal date, the cost and the evidence behind it. When a domain is
                dropped before it renews, the saving is recorded - realised, never projected. Before
                you buy, the same method checks availability and screens the trademark. It shows
                which evidence is missing instead of filling the gap with a number, and it never
                recommends a domain whose trademark could not be checked.
              </p>
              <p className="mt-3 max-w-2xl text-sm text-text-muted">
                The output is an estimate, not an appraisal and not investment advice. Verify before
                you spend.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                {!status ? (
                  <span role="status" className="text-sm text-text-muted">
                    Checking service status…
                  </span>
                ) : isWaitlist && firstPartyWaitlist ? (
                  <WaitlistForm />
                ) : IS_STORE_BUILD ? (
                  <a
                    href={REPOSITORY_URL}
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90"
                  >
                    Self-host the community edition
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                ) : isWaitlist ? (
                  <a
                    href={waitlistHref}
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90"
                  >
                    {waitlistLabel}
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                ) : isCommunity ? (
                  <a
                    href={REPOSITORY_URL}
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90"
                  >
                    Self-host the community edition
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                ) : (
                  <Link
                    to="/signup"
                    className="inline-flex items-center gap-2 rounded-lg bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90"
                  >
                    Create a workspace
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                )}
                <a
                  href={isWaitlist ? REPOSITORY_URL : '#how'}
                  rel={isWaitlist ? 'noreferrer' : undefined}
                  className="rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-text-secondary hover:text-text-primary"
                >
                  {isWaitlist ? 'Self-host the community edition' : 'See how it works'}
                </a>
              </div>
              {isWaitlist && (
                <p className="mt-4 flex items-start gap-2 text-xs text-text-muted">
                  <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    The hosted edition is not on sale yet. No payment is collected and no workspace
                    is created from this page. The community edition is available now.
                  </span>
                </p>
              )}
            </div>

            <Card id="signin">
              <CardHeader>
                <CardTitle>Sign In</CardTitle>
                <CardDescription>
                  Already have a workspace? Sign in with your email, or with the API key you saved
                  when it was created.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <LoginForm
                  embedded
                  signupHref={IS_STORE_BUILD || isWaitlist || isCommunity ? null : '/signup'}
                />
              </CardContent>
            </Card>
          </div>
        </section>

        <section id="try" className="border-t border-border">
          <div className="mx-auto max-w-3xl px-4 py-16">
            <h2 className="mb-4 text-2xl font-bold text-text-primary">Try it without an account</h2>
            <RenewalDemo />
          </div>
        </section>

        <section id="how" className="border-t border-border bg-bg-secondary">
          <div className="mx-auto max-w-6xl px-4 py-16">
            <h2 className="text-2xl font-bold text-text-primary">Five checks, in order</h2>
            <p className="mt-2 max-w-2xl text-text-secondary">
              Each stage filters out the candidates the next one does not have to pay for, and a
              domain that fails one of them never reaches a recommendation.
            </p>
            <ol className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {PIPELINE_STAGES.map((stage, index) => (
                <li
                  key={stage.label}
                  className="rounded-lg border border-border bg-bg-elevated p-4"
                >
                  <span className="text-xs font-semibold text-brand-400">Step {index + 1}</span>
                  <h3 className="mt-1 text-sm font-semibold text-text-primary">{stage.label}</h3>
                  <p className="mt-2 text-xs text-text-muted">{stage.detail}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-16">
          <h2 className="text-2xl font-bold text-text-primary">What the decision is made of</h2>
          <div className="mt-8 grid gap-6 md:grid-cols-3">
            {FEATURES.map((feature) => (
              <Card key={feature.title}>
                <CardContent className="pt-6">
                  <feature.icon className="h-6 w-6 text-brand-400" aria-hidden="true" />
                  <h3 className="mt-3 text-base font-semibold text-text-primary">
                    {feature.title}
                  </h3>
                  <p className="mt-2 text-sm text-text-muted">
                    {'bodyWithoutComps' in feature && legal?.comparableSales === false
                      ? feature.bodyWithoutComps
                      : feature.body}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        <section id="mobile" className="border-t border-border bg-bg-secondary">
          <div className="mx-auto max-w-6xl px-4 py-16">
            <div className="grid gap-8 lg:grid-cols-[3fr_2fr] lg:items-start">
              <div>
                <Badge variant="outline" className="mb-4">
                  Installable on your phone
                </Badge>
                <h2 className="text-2xl font-bold text-text-primary">
                  The same method, in five decision screens
                </h2>
                <p className="mt-3 max-w-2xl text-text-secondary">
                  The mobile app is the installable web app, not a second product. Today gives you
                  the decisions that need you; Renewals asks keep, drop or reprice; Holdings keeps
                  the renewal clock; Alerts carries the verdicts; Account holds your devices and
                  data rights. Every screen shows which evidence was available instead of hiding a
                  gap behind a number.
                </p>
                <p className="mt-3 max-w-2xl text-sm text-text-muted">
                  The app is free and has no prices, checkout or upgrade button. It shows your plan
                  as a fact; account management stays on the web. Browser push works where the
                  platform supports it.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
                {[
                  {
                    icon: Smartphone,
                    title: 'Today, not a dashboard',
                    body: 'One inbox for renewals, watchlist changes and verdicts waiting on you.',
                  },
                  {
                    icon: ShieldCheck,
                    title: 'Evidence on every screen',
                    body: 'An estimate is labelled as an estimate, and missing signals are named.',
                  },
                  {
                    icon: Bell,
                    title: 'Alerts that open the decision',
                    body: 'A notification takes you to the domain, not to the app root.',
                  },
                ].map((item) => (
                  <Card key={item.title}>
                    <CardContent className="pt-4">
                      <item.icon className="h-5 w-5 text-brand-400" aria-hidden="true" />
                      <h3 className="mt-2 text-sm font-semibold text-text-primary">{item.title}</h3>
                      <p className="mt-1 text-xs text-text-muted">{item.body}</p>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          </div>
        </section>

        {isWaitlist ? (
          <section className="border-t border-border bg-bg-secondary">
            <div className="mx-auto max-w-3xl px-4 py-16">
              <h2 className="text-2xl font-bold text-text-primary">
                The hosted edition is not on sale yet
              </h2>
              <p className="mt-3 text-text-secondary">
                DOMINUS Cloud needs a registered business identity, a confirmed VAT regime and a
                checkout that meets the consumer rules before it can take money. Until then the
                hosted edition is a waitlist, and the community edition is the product you can use
                today: the same engine, your own infrastructure, AGPL v3.
              </p>
              {firstPartyWaitlist ? (
                <WaitlistForm />
              ) : (
                <div className="mt-6 flex flex-wrap gap-3">
                  <a
                    href={waitlistHref}
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90"
                  >
                    {waitlistLabel}
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                  <a
                    href={REPOSITORY_URL}
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-text-secondary hover:text-text-primary"
                  >
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                    Install the community edition
                  </a>
                </div>
              )}
              {!legal?.waitlistUrl && !firstPartyWaitlist && (
                <p className="mt-4 text-xs text-text-muted">
                  No waitlist form is active on this deployment. The repository is the announcement
                  channel; no email address is collected here.
                </p>
              )}
            </div>
          </section>
        ) : (
          showPricing && (
            <section id="pricing" className="border-t border-border bg-bg-secondary">
              <div className="mx-auto max-w-6xl px-4 py-16">
                <h2 className="text-2xl font-bold text-text-primary">Pricing</h2>
                <p className="mt-2 max-w-2xl text-text-secondary">
                  Every plan runs the same engine. The limits are the work you ask the platform to
                  do.{' '}
                  {isFree
                    ? 'The hosted service is free today. The paid prices are planned: they are not on sale and may change.'
                    : vatExplainer(vatRegime)}
                </p>
                <div className="mt-8 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
                  {PLANS.map((plan) => (
                    <Card
                      key={plan.id}
                      className={
                        plan.highlighted ? 'border-brand-500 bg-bg-elevated' : 'bg-bg-elevated'
                      }
                    >
                      <CardContent className="pt-6">
                        <h3 className="text-base font-semibold text-text-primary">{plan.name}</h3>
                        <p className="mt-2 flex items-baseline gap-1">
                          <span className="text-3xl font-bold text-text-primary">
                            {plan.net === 0 ? 'Free' : displayPrice(plan.net)}
                          </span>
                          <span className="text-sm text-text-muted">{plan.unit}</span>
                        </p>
                        {plan.net > 0 && (
                          <p className="mt-1 text-xs text-text-muted">
                            {isFree ? 'Planned price, not on sale yet' : priceNote()}
                          </p>
                        )}
                        <ul className="mt-4 space-y-2">
                          {plan.features.map((item) => (
                            <li
                              key={item}
                              className="flex items-start gap-2 text-sm text-text-secondary"
                            >
                              <span className="text-green-500" aria-hidden="true">
                                &#10003;
                              </span>
                              {item}
                            </li>
                          ))}
                        </ul>
                        {isFree && plan.net > 0 ? null : plan.href.startsWith('http') ? (
                          <a
                            href={plan.href}
                            rel="noreferrer"
                            className="mt-6 block rounded-lg border border-border px-3 py-2 text-center text-sm font-medium text-text-primary hover:bg-bg-hover"
                          >
                            {plan.cta}
                          </a>
                        ) : (
                          <Link
                            to={plan.href}
                            className={`mt-6 block rounded-lg px-3 py-2 text-center text-sm font-medium ${
                              plan.highlighted
                                ? 'bg-brand-700 text-white hover:opacity-90'
                                : 'border border-border text-text-primary hover:bg-bg-hover'
                            }`}
                          >
                            {plan.cta}
                          </Link>
                        )}
                      </CardContent>
                    </Card>
                  ))}
                </div>
                {isPaid && (
                  <p className="mt-6 text-xs text-text-muted">
                    Annual billing is ten monthly payments. More than 2,500 domains, or dedicated
                    infrastructure with a custom SLA and SSO, is arranged by agreement —{' '}
                    <a className="underline" href={dedicatedHref}>
                      contact us
                    </a>
                    . The consumer may withdraw within 14 days and pays only for the service
                    supplied.
                  </p>
                )}
              </div>
            </section>
          )
        )}
        <section id="compare" className="border-t border-border">
          <div className="mx-auto max-w-6xl px-4 py-16">
            <h2 className="text-2xl font-bold text-text-primary">Where it fits</h2>
            <div className="mt-6 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-text-muted">
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Tool
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      The question it answers
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {COMPARISON.map((row) => (
                    <tr key={row.tool} className="border-b border-border">
                      <th scope="row" className="py-3 pr-4 font-medium text-text-primary">
                        {row.tool}
                      </th>
                      <td className="py-3 text-text-secondary">{row.answers}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* The questions are about the hosted plans: a self-hosted page has none. */}
        {showPricing && (
          <section id="faq" className="border-t border-border bg-bg-secondary">
            <div className="mx-auto max-w-3xl px-4 py-16">
              <h2 className="text-2xl font-bold text-text-primary">Questions</h2>
              <div className="mt-6 space-y-3">
                {FAQ.map((item) => (
                  <details
                    key={item.q}
                    className="rounded-lg border border-border bg-bg-primary p-4"
                  >
                    <summary className="cursor-pointer font-medium text-text-primary">
                      {item.q}
                    </summary>
                    <p className="mt-2 text-sm text-text-secondary">{item.a}</p>
                  </details>
                ))}
              </div>
              <script
                type="application/ld+json"
                // Static, first-party text: no user input reaches this JSON.
                dangerouslySetInnerHTML={{
                  __html: JSON.stringify({
                    '@context': 'https://schema.org',
                    '@type': 'FAQPage',
                    mainEntity: FAQ.map((item) => ({
                      '@type': 'Question',
                      name: item.q,
                      acceptedAnswer: { '@type': 'Answer', text: item.a },
                    })),
                  }),
                }}
              />
            </div>
          </section>
        )}
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-8 text-xs text-text-muted">
          <span>
            DOMINUS - open-source domain investment decision support. Estimates, not appraisals.
          </span>
          <nav aria-label="Legal" className="flex flex-wrap gap-4">
            <Link to="/legal-notice" className="hover:text-text-primary">
              Legal notice
            </Link>
            <Link to="/terms" className="hover:text-text-primary">
              Terms
            </Link>
            <Link to="/privacy" className="hover:text-text-primary">
              Privacy
            </Link>
            <Link to="/accessibility" className="hover:text-text-primary">
              Accessibility
            </Link>
            <a
              href="/.well-known/security.txt"
              className="hover:text-text-primary"
              hidden={!legal?.securityContactAvailable}
            >
              Security
            </a>
            <a href={REPOSITORY_URL} rel="noreferrer" className="hover:text-text-primary">
              GitHub
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
