import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { setUnauthorizedHandler } from '../api/client';
import { getAuthMe } from '../api/endpoints';
import { Spinner } from '../ui/Spinner';

function loginUrl(): string {
  const returnTo = window.location.pathname + window.location.search;
  return `/api/auth/login?return_to=${encodeURIComponent(returnTo)}`;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const me = useQuery({
    queryKey: ['auth-me'],
    queryFn: getAuthMe,
    staleTime: 30_000,
  });

  useEffect(() => {
    setUnauthorizedHandler(() => {
      window.location.assign(loginUrl());
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (me.data?.authMode === 'oauth' && !me.data.authenticated) {
      window.location.assign(loginUrl());
    }
  }, [me.data]);

  if (me.isPending) {
    return <Spinner label="检查登录状态" />;
  }
  if (me.isError) {
    return <>{children}</>;
  }
  if (me.data?.authMode === 'oauth' && !me.data.authenticated) {
    return <Spinner label="正在跳转登录" />;
  }
  return <>{children}</>;
}
