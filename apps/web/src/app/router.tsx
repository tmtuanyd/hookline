import { createBrowserRouter } from 'react-router';
import { LandingPage } from '../landing/landing-page.tsx';
import { CrashPage } from './crash-page.tsx';

/** The dashboard is a separate chunk: visitors of the landing page do not download it. */
export const router = createBrowserRouter([
  {
    errorElement: <CrashPage />,
    children: [
      { path: '/', element: <LandingPage /> },
      {
        path: '/app',
        lazy: async () => ({ Component: (await import('./app-shell.tsx')).AppShell }),
        HydrateFallback: () => null,
        children: [
          {
            // Inside the shell, so a broken page leaves the navigation usable.
            errorElement: <CrashPage />,
            children: [
              {
                index: true,
                lazy: async () => ({ Component: (await import('../board/board-page.tsx')).BoardPage }),
              },
              {
                path: 'deliveries',
                lazy: async () => {
                  const { DeliveriesPage } = await import('../deliveries/deliveries-page.tsx');
                  return { element: <DeliveriesPage key="all" view="all" /> };
                },
              },
              {
                path: 'dead-letters',
                lazy: async () => {
                  const { DeliveriesPage } = await import('../deliveries/deliveries-page.tsx');
                  return { element: <DeliveriesPage key="dead" view="dead" /> };
                },
              },
              {
                path: 'endpoints',
                lazy: async () => ({
                  Component: (await import('../endpoints/endpoints-page.tsx')).EndpointsPage,
                }),
              },
              {
                path: 'endpoints/:id',
                lazy: async () => ({
                  Component: (await import('../endpoints/endpoint-page.tsx')).EndpointPage,
                }),
              },
              {
                path: 'send',
                lazy: async () => ({ Component: (await import('../send/send-page.tsx')).SendPage }),
              },
            ],
          },
        ],
      },
    ],
  },
]);
