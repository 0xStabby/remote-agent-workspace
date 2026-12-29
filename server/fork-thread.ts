import type { HarnessConnection } from './adapters/types.js';

export async function forkThread(
  c: Pick<HarnessConnection, 'request'>,
  threadId: string,
  beforeTurnId?: string,
  onCreated?: (id: string) => void,
) {
  // Fork defaults come from host config, not the source thread's live settings.
  const source = await c.request('resumeSession', { threadId, excludeTurns: true });
  const profile = source.activePermissionProfile?.id;
  // A legacy custom sandbox can only be expressed exactly by settings/update.
  const initialPermissions = profile
    ? { permissions: profile }
    : {
        sandbox: source.sandbox.type === 'dangerFullAccess' ? 'danger-full-access' : 'read-only',
      };
  const out = await c.request('forkSession', {
    threadId,
    ...(beforeTurnId ? { beforeTurnId } : {}),
    deferGoalContinuation: true,
    ...(onCreated ? { excludeTurns: true } : {}),
    ...initialPermissions,
    approvalPolicy: source.approvalPolicy,
    approvalsReviewer: source.approvalsReviewer,
    runtimeWorkspaceRoots: source.runtimeWorkspaceRoots,
    cwd: source.cwd,
    model: source.model,
    modelProvider: source.modelProvider,
  });
  onCreated?.(out.thread.id);
  try {
    await c.request('updateSettings', {
      threadId: out.thread.id,
      approvalPolicy: source.approvalPolicy,
      approvalsReviewer: source.approvalsReviewer,
      ...(profile ? { permissions: profile } : { sandboxPolicy: source.sandbox }),
      model: source.model,
      effort: source.reasoningEffort,
    });
  } catch {
    throw new Error(
      `Fork ${out.thread.id} was created, but its settings could not be restored. It has not been sent a message.`,
    );
  }
  return {
    ...out,
    approvalPolicy: source.approvalPolicy,
    approvalsReviewer: source.approvalsReviewer,
    sandbox: source.sandbox,
    reasoningEffort: source.reasoningEffort,
  };
}
