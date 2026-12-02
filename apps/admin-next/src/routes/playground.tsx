import { createFileRoute, redirect } from '@tanstack/react-router';
import PlaygroundPage from '@/pages/playground';
import { playgroundIdParam } from '@/lib/playground-id';

/** The selected room and the run pinned in the inspector live in the URL, so a reload or a deep link restores them. */
export const Route = createFileRoute('/playground')({
  component: PlaygroundPage,
  staticData: { fullBleed: true },
  beforeLoad: ({ search }) => {
    const room = playgroundIdParam(search.room);
    const run = playgroundIdParam(search.run);
    if (room !== search.room || run !== search.run) {
      throw redirect({
        to: '/playground',
        search: { ...(room === undefined ? {} : { room }), ...(run === undefined ? {} : { run }) },
        replace: true,
      });
    }
  },
  validateSearch: (search: Record<string, unknown>): { room?: string; run?: string } => {
    const room = playgroundIdParam(search.room);
    const run = playgroundIdParam(search.run);
    return { ...(room === undefined ? {} : { room }), ...(run === undefined ? {} : { run }) };
  },
});
