// The console as a company deploys it: admins only, signed in with the company's IdP.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LogIn } from 'lucide-react';
import type { User } from 'oidc-client-ts';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, CordonWordmark } from '@facet/ui';
import { AdminConsole } from './AdminConsole';
import { createSso, type SsoConfig } from './sso';

export function AdminApp({ config }: { config: SsoConfig }) {
  const sso = useMemo(() => createSso(config), [config]);
  const [user, setUser] = useState<User | null>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    sso.restore().then(setUser, (e: unknown) => { setUser(null); setError(e instanceof Error ? e.message : String(e)); });
  }, [sso]);
  const token = useCallback(async () => (user === undefined || user === null ? '' : sso.tokenOf(user)), [sso, user]);
  const name = user?.profile.name ?? user?.profile.email ?? user?.profile.sub;

  return (
    <div className="mx-auto grid max-w-[1600px] gap-4 p-4">
      <header className="flex items-center gap-3"><CordonWordmark /><span className="text-muted-foreground text-sm">Admin</span></header>
      {user === undefined && <p className="text-muted-foreground text-sm">Loading…</p>}
      {user === null && (
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle>Sign in to Cordon</CardTitle>
            <CardDescription>Use your company account. Cordon reads your role from your company's identity provider.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2">
            <Button onClick={() => void sso.signIn()} data-testid="sso-sign-in"><LogIn /> Sign in with your company account</Button>
            {error !== undefined && <p className="text-deny text-sm">The sign-in did not finish: {error}</p>}
          </CardContent>
        </Card>
      )}
      {user !== undefined && user !== null && <AdminConsole token={token} {...(name === undefined ? {} : { signedInAs: name })} onSignOut={() => void sso.signOut()} />}
    </div>
  );
}
