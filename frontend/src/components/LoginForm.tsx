// SPDX-License-Identifier: AGPL-3.0-only
import { useState, useEffect } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { getSsoStatus, getMagicLinkStatus, requestMagicLink, startSsoLogin } from '@/api/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function LoginForm({
  embedded = false,
  signupHref = '/signup',
}: {
  embedded?: boolean;
  /** Where to send a new user; null hides the link (waitlist mode). */
  signupHref?: string | null;
}) {
  const { login } = useAuth();
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [ssoAvailable, setSsoAvailable] = useState(false);
  const [ssoChecking, setSsoChecking] = useState(true);
  const [magicAvailable, setMagicAvailable] = useState(false);
  const [email, setEmail] = useState('');
  const [magicSent, setMagicSent] = useState(false);
  // With a passwordless flow available it is the front door; the API key stays
  // for the CLI and automation, one click away (not the first thing a person sees).
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSsoStatus()
      .then(({ available }) => {
        if (!cancelled) setSsoAvailable(available);
      })
      .finally(() => {
        if (!cancelled) setSsoChecking(false);
      });
    getMagicLinkStatus()
      .then(({ enabled }) => {
        if (!cancelled) setMagicAvailable(enabled);
      })
      .catch(() => {
        /* community edition: no passwordless flow */
      });
    const params = new URLSearchParams(window.location.search);
    if (params.get('sso_error')) {
      setError('Single sign-on failed. Try again or use your API key.');
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!key.trim()) {
      setError('API key is required');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await login(key.trim());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className={
        embedded ? 'w-full' : 'flex min-h-screen items-center justify-center bg-bg-primary p-4'
      }
    >
      <Card className={embedded ? 'w-full border-0 shadow-none' : 'w-full max-w-sm'}>
        {/* Embedded in the landing page, the surrounding card carries the
            title: two "Sign In" headings on the same screen are a
            duplicated landmark for the screen readers too. */}
        {!embedded && (
          <CardHeader className="text-center">
            <div className="mb-2">
              <h1 className="text-2xl font-bold text-brand-400 tracking-tight">DOMINUS</h1>
              <p className="text-xs text-text-muted">Domain Investment Engine</p>
            </div>
            <CardTitle>Sign In</CardTitle>
            <CardDescription>Enter your API key to access the dashboard</CardDescription>
          </CardHeader>
        )}
        <CardContent>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            {(!magicAvailable || showKey) && (
              <Input
                type="password"
                placeholder="API Key"
                aria-label="API key"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            )}
            {error && (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
            {(!magicAvailable || showKey) && (
              <Button type="submit" disabled={loading} className="w-full">
                {loading ? 'Authenticating...' : 'Authenticate'}
              </Button>
            )}
            {!ssoChecking && ssoAvailable && (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={() => startSsoLogin()}
              >
                Sign in with SSO
              </Button>
            )}
            {magicAvailable && (
              <div className="order-first space-y-2">
                <p className="text-xs text-text-muted">
                  Sign in with the email of your workspace: we send you a link.
                </p>
                <Input
                  type="email"
                  placeholder="you@example.com"
                  aria-label="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <Button
                  type="button"
                  variant={showKey ? 'outline' : 'default'}
                  className="w-full"
                  disabled={!email.trim() || magicSent}
                  onClick={async () => {
                    setError('');
                    try {
                      await requestMagicLink(email.trim());
                      setMagicSent(true);
                    } catch (err: unknown) {
                      setError(err instanceof Error ? err.message : 'Could not send the link');
                    }
                  }}
                >
                  {magicSent ? 'Link sent' : 'Email me a sign-in link'}
                </Button>
                {magicSent && (
                  <p role="status" className="text-xs text-text-muted">
                    If that address has a workspace, a sign-in link is on its way.
                  </p>
                )}
                {!showKey && (
                  <button
                    type="button"
                    className="block w-full text-center text-xs text-text-muted underline hover:text-text-primary"
                    onClick={() => setShowKey(true)}
                  >
                    Use an API key instead
                  </button>
                )}
              </div>
            )}
            {signupHref && (
              <a
                href={signupHref}
                className="block w-full text-center text-xs text-text-muted hover:text-text-primary"
              >
                New here? Create a workspace
              </a>
            )}
            {/* The key is shown exactly once and only its hash is stored: a
                lost key is replaced by a link to the address of the
                workspace. */}
            <a
              href="/recover"
              className="block w-full text-center text-xs text-text-muted hover:text-text-primary"
            >
              Lost your API key? Recover it
            </a>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
