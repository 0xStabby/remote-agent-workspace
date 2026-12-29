import type { SandboxPolicy } from '../../server/protocol-0.154/v2/SandboxPolicy';
import type { AskForApproval } from '../../server/protocol-0.154/v2/AskForApproval';

export const permissionModes = ['full', 'workspace', 'read-only'] as const;
export type PermissionMode = (typeof permissionModes)[number];
export function permissionSettings(mode: PermissionMode): {
  approvalPolicy: AskForApproval;
  sandboxPolicy: SandboxPolicy;
} {
  if (mode === 'full')
    return { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } };
  if (mode === 'read-only')
    return { approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly', networkAccess: false } };
  return {
    approvalPolicy: 'on-request',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    },
  };
}
export function permissionMode(settings: {
  approvalPolicy?: unknown;
  sandbox?: SandboxPolicy;
  sandboxPolicy?: SandboxPolicy;
}): PermissionMode | 'custom' {
  const policy = settings.sandboxPolicy || settings.sandbox;
  if (policy?.type === 'dangerFullAccess' && settings.approvalPolicy === 'never') return 'full';
  if (policy?.type === 'readOnly' && !policy.networkAccess && settings.approvalPolicy === 'never')
    return 'read-only';
  if (
    policy?.type === 'workspaceWrite' &&
    !policy.networkAccess &&
    !policy.writableRoots.length &&
    !policy.excludeTmpdirEnvVar &&
    !policy.excludeSlashTmp &&
    settings.approvalPolicy === 'on-request'
  )
    return 'workspace';
  return 'custom';
}
