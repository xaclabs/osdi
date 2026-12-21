import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ComponentType, lazy, Suspense, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { LoadingState } from './components/States';
import { OrgProvider } from './context/OrgContext';
import { LocaleProvider, useLocale } from './i18n/LocaleContext';

const PulsePage = lazy(() =>
  import('./pages/PulsePage').then((module) => ({ default: module.PulsePage })),
);
const GovernancePage = lazy(() =>
  import('./pages/GovernancePage').then((module) => ({ default: module.GovernancePage })),
);
const ExplorePage = lazy(() =>
  import('./pages/ExplorePage').then((module) => ({ default: module.ExplorePage })),
);
const ContributorsPage = lazy(() =>
  import('./pages/ContributorsPage').then((module) => ({ default: module.ContributorsPage })),
);
const ContributorProofPage = lazy(() =>
  import('./pages/ContributorProofPage').then((module) => ({
    default: module.ContributorProofPage,
  })),
);
const StatusPage = lazy(() =>
  import('./pages/StatusPage').then((module) => ({ default: module.StatusPage })),
);
const NotFoundPage = lazy(() =>
  import('./pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })),
);

function RouteFallback() {
  const { t } = useLocale();
  return (
    <div className="py-8">
      <LoadingState label={t('layout.loadingPage')} />
    </div>
  );
}

function lazyRoute(Component: ComponentType) {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Component />
    </Suspense>
  );
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  });
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={lazyRoute(PulsePage)} />
        <Route path="/governance" element={lazyRoute(GovernancePage)} />
        <Route path="/explore" element={lazyRoute(ExplorePage)} />
        <Route path="/contributors" element={lazyRoute(ContributorsPage)} />
        <Route path="/c/:login" element={lazyRoute(ContributorProofPage)} />
        <Route path="/status" element={lazyRoute(StatusPage)} />
        <Route path="*" element={lazyRoute(NotFoundPage)} />
      </Route>
    </Routes>
  );
}

export default function App() {
  const [queryClient] = useState(() => createQueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider>
        <BrowserRouter>
          <OrgProvider>
            <AppRoutes />
          </OrgProvider>
        </BrowserRouter>
      </LocaleProvider>
    </QueryClientProvider>
  );
}
