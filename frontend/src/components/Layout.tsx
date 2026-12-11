// SPDX-License-Identifier: AGPL-3.0-only
import { FeedbackButton } from '@/components/FeedbackButton';
import { useEffect, useState } from 'react';
import { Outlet, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  ListChecks,
  BarChart3,
  ShoppingCart,
  Gavel,
  Briefcase,
  History,
  Settings,
  Menu,
  LogOut,
  Sun,
  Moon,
  Play,
  Search,
  Eye,
  TrendingUp,
  Clock,
  Server,
  CreditCard,
  ShieldCheck,
  Gauge,
  Users,
  ShoppingBag,
  Bot,
  Bell,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useMe } from '@/hooks/useMe';
import { useTheme } from '@/hooks/useTheme';
import { useHealth } from '@/hooks/useSettings';
import { LandingPage } from '@/pages/LandingPage';
import { Button } from '@/components/ui/button';
import { LegalFooter } from '@/components/LegalFooter';
import { cn } from '@/lib/utils';
import { useLegalContent } from '@/hooks/useLegalContent';
import { inviteTokenFromPath, rememberInvite, takeInvite } from '@/lib/pending-invite';

/** The decision-first destinations: one question per candidate or holding. */
const primaryNavItems = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/score', label: 'Score', icon: Search },
  { to: '/candidates', label: 'Candidates', icon: ListChecks },
  { to: '/portfolio', label: 'Portfolio', icon: Briefcase },
  { to: '/renewal-review', label: 'Renewal review', icon: Clock },
  { to: '/alerts', label: 'Renewal alerts', icon: Bell },
  { to: '/outcomes', label: 'Outcomes', icon: History },
  { to: '/watchlist', label: 'Watchlist', icon: Eye },
  { to: '/buy', label: 'Buy', icon: ShoppingBag },
] as const;

/** Operator and configuration surfaces, available but not in the first line. */
const advancedNavItems = [
  { to: '/runs', label: 'Runs', icon: Play },
  { to: '/listings', label: 'Listings', icon: ShoppingCart },
  { to: '/bids', label: 'Bids', icon: Gavel },
  { to: '/backtest', label: 'Backtest', icon: TrendingUp },
  { to: '/analytics', label: 'Analytics', icon: BarChart3 },
  { to: '/automation', label: 'Automation', icon: Bot },
  { to: '/sustainability', label: 'Sustainability', icon: Gauge },
  { to: '/credentials', label: 'Credentials', icon: ShieldCheck },
  { to: '/registrar', label: 'Registrar', icon: CreditCard },
  { to: '/providers', label: 'Providers', icon: Server },
  { to: '/billing', label: 'Billing', icon: CreditCard },
  { to: '/team', label: 'Team', icon: Users },
  { to: '/usage', label: 'Usage', icon: Gauge },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const;

/** Cross-tenant operator panel: only shown to platform operators. */
const operatorNavItems = [
  { to: '/admin', label: 'Admin', icon: ShieldCheck },
  // The scheduler drives the work of every tenant: it is behind the
  // operator role, so the link belongs to the operator group.
  { to: '/scheduler', label: 'Scheduler', icon: Clock },
] as const;

/**
 * The five decision-first destinations of the mobile shell (ADR-0114).
 * Labels are intentionally different from the desktop ones so the two
 * navigations never produce duplicate accessible names in the DOM.
 */
const mobileNavItems = [
  { to: '/', label: 'Today', icon: LayoutDashboard },
  { to: '/renewal-review', label: 'Renewals', icon: Clock },
  { to: '/portfolio', label: 'Holdings', icon: Briefcase },
  { to: '/alerts', label: 'Alerts', icon: Bell },
  { to: '/account', label: 'Account', icon: User },
] as const;

export function Layout() {
  const { isAuthenticated, isLoading, logout: authLogout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { isOperator } = useMe(isAuthenticated);
  // The badge reports the health endpoint, never a cosmetic constant.
  const health = useHealth();
  const healthy = health.data?.status === 'ok';
  const healthFailed = health.isError || (health.data !== undefined && !healthy);
  // A failed check wins over a stale cached "ok": a green dot must never
  // outlive the request that proved the API is reachable.
  const healthLabel = healthFailed ? 'Disconnected' : healthy ? 'Connected' : 'Connecting';
  const healthDot = healthFailed ? 'bg-red-500' : healthy ? 'bg-green-500' : 'bg-amber-500';
  // A self-hosted deployment has nothing to bill (ADR-0026).
  const { data: legal } = useLegalContent();
  // On a hosted instance the plan is a first-line concern: Billing sits with
  // the decisions. Elsewhere (community, waitlist) there is nothing to buy.
  const hosted = legal?.status === 'cloud_free' || legal?.status === 'cloud_paid';
  const billingItem = advancedNavItems.find((item) => item.to === '/billing')!;
  const primaryItems = hosted ? [...primaryNavItems, billingItem] : [...primaryNavItems];
  const advancedItems = advancedNavItems.filter((item) => item.to !== '/billing');
  const allNavItems = [...primaryItems, ...advancedItems];
  const visibleNav = isOperator ? [...allNavItems, ...operatorNavItems] : allNavItems;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => setMoreOpen(false), [pathname]);

  // An invitation link must survive the sign-in screen and the SSO round-trip
  // (the IdP sends the user back to the app root, not to /invite/...).
  useEffect(() => {
    const token = inviteTokenFromPath(pathname);
    if (token) {
      // Only park it while signed out. Once signed in the page itself is the
      // destination; parking it again would bounce the user back here forever.
      if (!isAuthenticated) rememberInvite(token);
      return;
    }
    if (isAuthenticated) {
      const pending = takeInvite();
      if (pending) navigate(`/invite/${pending}`, { replace: true });
    }
  }, [pathname, isAuthenticated, navigate]);

  const handleLogout = (): void => {
    authLogout();
    navigate('/', { replace: true });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-text-muted animate-pulse">Loading...</div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LandingPage />;
  }

  return (
    <div className="flex h-screen overflow-hidden bg-bg-primary">
      <aside
        className={cn(
          'hidden lg:flex flex-col border-r border-border bg-bg-elevated transition-all duration-200 shrink-0',
          sidebarOpen ? 'w-56' : 'w-14',
        )}
      >
        <div
          className={cn(
            'flex items-center border-b border-border',
            sidebarOpen ? 'p-4 justify-between' : 'p-3 justify-center',
          )}
        >
          {sidebarOpen && (
            <div>
              <h1 className="text-base font-bold text-brand-400 tracking-tight">DOMINUS</h1>
              <p className="text-[10px] text-text-muted leading-tight">Domain Investment</p>
            </div>
          )}
          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={sidebarOpen}
            className="text-text-muted hover:text-text-primary transition-colors shrink-0"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>

        <nav aria-label="Main" className="flex-1 p-2 space-y-1">
          {primaryItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              aria-label={label}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors',
                  isActive
                    ? 'bg-brand-100 text-brand-800 font-medium dark:bg-brand-900/40 dark:text-brand-300'
                    : 'text-text-muted hover:text-text-primary hover:bg-bg-hover',
                )
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {sidebarOpen && label}
            </NavLink>
          ))}
          <details className="pt-1 border-t border-border">
            <summary
              aria-label="Advanced settings"
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm text-text-muted hover:text-text-primary hover:bg-bg-hover',
                !sidebarOpen && 'justify-center px-2',
              )}
            >
              <Settings className="h-4 w-4 shrink-0" />
              {sidebarOpen && 'Advanced settings'}
            </summary>
            <div className="space-y-1 pt-1">
              {[...advancedItems, ...(isOperator ? operatorNavItems : [])].map(
                ({ to, label, icon: Icon }) => (
                  <NavLink
                    key={to}
                    to={to}
                    aria-label={label}
                    className={({ isActive }) =>
                      cn(
                        'flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors',
                        isActive
                          ? 'bg-brand-100 text-brand-800 font-medium dark:bg-brand-900/40 dark:text-brand-300'
                          : 'text-text-muted hover:text-text-primary hover:bg-bg-hover',
                      )
                    }
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {sidebarOpen && label}
                  </NavLink>
                ),
              )}
            </div>
          </details>
        </nav>
        <FeedbackButton />

        <div className={cn('border-t border-border space-y-2', sidebarOpen ? 'p-4' : 'p-2')}>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className={cn(
              'flex items-center gap-3 rounded-lg text-sm transition-colors w-full text-text-muted hover:text-text-primary hover:bg-bg-hover',
              sidebarOpen ? 'px-3 py-2' : 'p-2 justify-center',
            )}
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            {sidebarOpen && (theme === 'dark' ? 'Light Mode' : 'Dark Mode')}
          </button>

          <div
            role="status"
            aria-label={`API ${healthLabel}`}
            title={`API ${healthLabel}`}
            className={cn('flex items-center gap-2', sidebarOpen ? 'px-3 py-1' : 'justify-center')}
          >
            <span
              aria-hidden="true"
              className={cn('inline-block w-1.5 h-1.5 rounded-full shrink-0', healthDot)}
            />
            {sidebarOpen && <span className="text-[11px] text-text-muted">{healthLabel}</span>}
          </div>

          {sidebarOpen && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleLogout}
              className="w-full justify-start text-text-muted hover:text-red-400"
            >
              <LogOut className="h-4 w-4 mr-2" />
              Logout
            </Button>
          )}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-bg-elevated px-4 lg:hidden">
          <h1 className="text-sm font-bold text-brand-400 tracking-tight">DOMINUS</h1>
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-label="Open all sections"
            className="text-text-muted hover:text-text-primary"
          >
            <Menu className="h-5 w-5" />
          </button>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto px-4 pb-24 pt-4 lg:p-6">
          <Outlet />
          <LegalFooter />
        </main>

        <nav
          aria-label="Mobile"
          className="shrink-0 border-t border-border bg-bg-elevated px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:hidden"
        >
          <div className="grid grid-cols-5">
            {mobileNavItems.map(({ to, label, icon: Icon }) => {
              const active = to === '/' ? pathname === '/' : pathname.startsWith(to);
              return (
                <button
                  key={to}
                  type="button"
                  onClick={() => navigate(to)}
                  aria-label={label}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-lg text-[10px] transition-colors',
                    active
                      ? 'bg-brand-100 text-brand-800 dark:bg-brand-900/40 dark:text-brand-300'
                      : 'text-text-muted hover:text-text-primary hover:bg-bg-hover',
                  )}
                >
                  <Icon className="h-5 w-5 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      {moreOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close all sections"
            onClick={() => setMoreOpen(false)}
            className="absolute inset-0 h-full w-full bg-black/60"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="All sections"
            className="absolute bottom-0 left-0 right-0 max-h-[75vh] overflow-y-auto rounded-t-2xl border-t border-border bg-bg-elevated p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-text-primary">All sections</h2>
              <button
                type="button"
                aria-label="Close all sections"
                onClick={() => setMoreOpen(false)}
                className="text-text-muted hover:text-text-primary"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav aria-label="All sections" className="grid grid-cols-2 gap-2">
              {visibleNav.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setMoreOpen(false)}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-2 rounded-lg px-3 py-2 text-xs transition-colors',
                      isActive
                        ? 'bg-brand-100 text-brand-800 dark:bg-brand-900/40 dark:text-brand-300'
                        : 'text-text-muted hover:text-text-primary hover:bg-bg-hover',
                    )
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{label}</span>
                </NavLink>
              ))}
            </nav>
            <FeedbackButton />
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <Button variant="ghost" size="sm" onClick={toggleTheme} className="text-text-muted">
                {theme === 'dark' ? (
                  <Sun className="h-4 w-4 mr-2" />
                ) : (
                  <Moon className="h-4 w-4 mr-2" />
                )}
                {theme === 'dark' ? 'Light theme' : 'Dark theme'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleLogout}
                className="text-text-muted hover:text-red-400"
              >
                <LogOut className="h-4 w-4 mr-2" />
                Sign out
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
