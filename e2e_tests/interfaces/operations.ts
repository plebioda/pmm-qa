export type OperationsMemberRole =
  | 'primary'
  | 'secondary'
  | 'arbiter'
  | 'configsvr'
  | 'mongos'
  | 'standalone'
  | 'startup'
  | 'startup2'
  | 'recovering'
  | 'rollback'
  | 'down'
  | 'unknown';

export interface OperationsNode {
  nodeId: string;
  nodeName: string;
}

export interface OperationsMember extends OperationsNode {
  endpoint: string | null;
  port: number;
  replicaSet: string | null;
  role: OperationsMemberRole;
  serviceId: string;
  serviceName: string;
}

export interface OperationsCluster {
  kind: 'replicaset' | 'sharded' | 'standalone';
  members: OperationsMember[];
  mongodbVersion: string | null;
  name: string;
}

export interface OperationsInstallTarget extends OperationsNode {
  empty: boolean;
  os: string | null;
}

export interface OperationsFaultNode extends OperationsNode {
  fault: string;
  serviceName: string | null;
}

export interface OperationsInstallShape {
  members: number;
  os?: string;
  port: number;
}

export interface OperationsStack {
  clusters: OperationsCluster[];
  faultNodes: OperationsFaultNode[];
  installTargets: OperationsInstallTarget[];
}

export interface OperationsPbmMember {
  container: string | null;
  host: string;
  memberId: string;
}

export interface OperationsPbmCluster {
  clusterId: string;
  members: OperationsPbmMember[];
  name: string;
  os: string | null;
}

export interface OperationsBackupStorage {
  credential_source?: string;
  filesystem?: { path: string };
  path_template?: string;
  s3?: { bucket: string; endpoint?: string; region?: string };
  type: string;
}

export type OperationsBackupScope = 'cluster' | 'global';

export interface OperationsPbmStorageCluster extends OperationsPbmCluster {
  scope: OperationsBackupScope;
  storage: OperationsBackupStorage;
}

export type OperationsStoragePath = 'fixed' | 'open';

export interface OperationsMadeBackups {
  names: string[];
  operationIds: string[];
}

export interface OperationsPbmBackup {
  name: string;
  status: string;
}

export interface OperationsBackupCluster extends OperationsPbmStorageCluster {
  before: { backups: OperationsPbmBackup[]; operationIds: string[] };
  enabled: boolean | null;
  made: OperationsMadeBackups;
}
