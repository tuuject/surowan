import { getRouteApi } from '@tanstack/react-router';
import { type ReactElement, useRef, useState } from 'react';
import { CreateRoomDialog } from '@/components/playground/dialogs.tsx';
import { playgroundIdParam } from '@/lib/playground-id';
import { usePayloadKey } from '@/components/playground/shared.tsx';
import { PlaygroundWorkspace } from '@/components/playground/workspace.tsx';

const route = getRouteApi('/playground');

/**
 * The Playground page. The URL owns the selected room (`?room=`) and the run
 * pinned in the inspector (`?run=`); the create-room dialog and its key live
 * here so closing the room-keyed workspace never loses an in-flight request.
 */
export default function PlaygroundPage(): ReactElement {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const roomId = playgroundIdParam(search.room) ?? '';
  const runId = playgroundIdParam(search.run) ?? null;
  const roomKey = usePayloadKey('room');
  const [createOpen, setCreateOpen] = useState(false);
  const [createSession, setCreateSession] = useState(0);
  const sessionRef = useRef(0);

  const openCreate = (): void => {
    sessionRef.current += 1;
    setCreateSession(sessionRef.current);
    setCreateOpen(true);
  };

  return (
    <>
      <PlaygroundWorkspace
        key={roomId}
        roomId={roomId}
        runId={runId}
        onCreateRoom={openCreate}
        onSelectRoom={(next) => {
          void navigate({ search: { room: next } });
        }}
        onSelectRun={(originRoomId, next) => {
          void navigate({
            search: (previous) => {
              if (previous.room !== originRoomId) {
                return previous;
              }
              if (next === null) {
                return previous.room === undefined ? {} : { room: previous.room };
              }
              return { ...previous, run: next };
            },
          });
        }}
      />
      <CreateRoomDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        session={createSession}
        requestKey={roomKey}
        onCreated={(createdRoomId, session) => {
          // A late response must not pull the user back after they moved on or
          // reopened the dialog for another room.
          if (session !== sessionRef.current) {
            return;
          }
          setCreateOpen(false);
          void navigate({ search: { room: createdRoomId } });
        }}
      />
    </>
  );
}
