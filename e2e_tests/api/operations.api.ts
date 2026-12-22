import { APIRequestContext, expect } from '@playwright/test';
import apiEndpoints from '@helpers/apiEndpoints';
import { Timeouts } from '@helpers/timeouts';
import { GetNode, GetService, ServiceType } from '@interfaces/inventory';
import {
  OperationsCluster,
  OperationsMemberRole,
  OperationsPbmCluster,
  OperationsStack,
} from '@interfaces/operations';
import { PrometheusSample } from '@interfaces/prometheus';

interface BootstrapRun {
  cancel_requested?: boolean;
  hosts?: { finalize_steps?: { name: string; status: string }[] }[];
  replica_set_name: string;
  run_id: string;
  status: string;
}

interface InventorySetting {
  default_value: unknown;
  has_override: boolean;
  key: string;
}

interface InventoryHost {
  automation_eligible: boolean;
  executor_host?: string | null;
  name: string;
  node_id: string;
  observed?: { os_id?: string };
  pmm_agent_connected?: boolean;
  services?: { service_id: string }[];
  unregistered_mongods?: { port?: number }[];
}

interface ClusterCall {
  message: string;
  operationId: string;
  status: number;
}

interface Operation {
  cluster_id?: string | null;
  created_at: string;
  error_code?: string;
  id: string;
  kind: string;
  status: string;
  version: number;
}

interface OperationStep {
  status: string;
  step: string;
  target_id: string;
}

interface PbmSummary {
  backup_owner?: string;
  cluster_id: string;
  installed_by_operations?: boolean;
  members?:
    | {
        connection_form?: string | null;
        host: string;
        installed: boolean;
        member_id: string;
        unit_active?: string;
      }[]
    | null;
  state: string;
}

interface TopologyService {
  process_role?: string;
  service_id?: string;
  state?: string;
}

interface TopologyCluster {
  id: string;
  managed?: boolean;
  name: string;
  om_cluster_id?: string | null;
  services?: TopologyService[];
  type?: string;
}

type ClusterAction = 'installPbm' | 'release' | 'uninstall' | 'uninstallPbm';
type OperationAction = 'abandon' | 'cancel' | 'confirm' | 'resume';

export const operationsNodeLabels = { fault: 'operations_e2e_fault', installTarget: 'operations_e2e_target' };

const pmmInventorySyncer = 'app.extensions.sync.syncers.pmm.PMMSyncer';
const closedOperationStatuses = new Set(['abandoned', 'cancelled', 'external', 'rolled_back', 'succeeded']);
const pendingOperationStatuses = new Set(['awaiting_confirmation', 'checking', 'queued', 'verify_pending']);
const pbmKinds = new Set(['pbm.install', 'pbm.uninstall']);
const clusterTeardownKinds = new Set(['release', 'uninstall']);
const clusterKinds: Record<string, OperationsCluster['kind']> = {
  CLUSTER_TYPE_REPLICA_SET: 'replicaset',
  CLUSTER_TYPE_SHARDED: 'sharded',
  CLUSTER_TYPE_STANDALONE: 'standalone',
};
const memberStates = new Set<string>([
  'arbiter',
  'down',
  'primary',
  'recovering',
  'rollback',
  'secondary',
  'startup',
  'startup2',
]);

const memberRole = (
  service: TopologyService,
  kind: OperationsCluster['kind'],
  reportedState?: string,
): OperationsMemberRole => {
  if (service.process_role === 'PROCESS_ROLE_MONGOS') return 'mongos';
  if (service.process_role === 'PROCESS_ROLE_CONFIGSVR') return 'configsvr';

  const state = (reportedState ?? service.state ?? '').toLowerCase();

  if (memberStates.has(state)) return state as OperationsMemberRole;

  return kind === 'standalone' ? 'standalone' : 'unknown';
};

// PMM Extensions refuses Basic auth, so this client needs a login session.
export default class OperationsApi {
  constructor(private request: APIRequestContext) {}

  abortInstalls = async (replicaSetPrefix: string) => {
    for (const run of await this.runningInstalls(replicaSetPrefix)) {
      if (!run.cancel_requested) {
        const response = await this.request.post(
          `${apiEndpoints.operations.bootstrapRuns}/${run.run_id}:cancel`,
        );

        expect(response.status(), await response.text()).toEqual(200);
      }
    }

    await expect(async () => {
      expect(
        await this.runningInstalls(replicaSetPrefix),
        `installs of ${replicaSetPrefix}* still running after the abort`,
      ).toHaveLength(0);
    }).toPass({ intervals: [Timeouts.FIVE_SECONDS], timeout: Timeouts.TEN_MINUTES });
  };

  // Each call PMM keeps for an admin, sent as the signed-in user against ids nothing has.
  adminOnlyCallStatuses = async () => {
    const { bootstrapRuns, config, hosts, scans, services } = apiEndpoints.operations;
    const calls = {
      'abort an install': () => this.request.post(`${bootstrapRuns}/absent:cancel`),
      'change the settings': () => this.request.put(config, { data: {} }),
      'forget a node': () => this.request.delete(`${hosts}/absent`),
      'forget a service': () => this.request.delete(`${services}/absent`),
      'install MongoDB': () => this.request.post(`${hosts}:bootstrap`, { data: {} }),
      'scan nodes': () => this.request.post(`${scans}:trigger`, { data: { node_ids: [] } }),
    };

    return Object.fromEntries(
      await Promise.all(Object.entries(calls).map(async ([call, send]) => [call, (await send()).status()])),
    ) as Record<keyof typeof calls, number>;
  };

  adminOnlyPbmCallStatuses = async () => {
    const { clusters } = apiEndpoints.operations;

    return {
      'install PBM': (await this.request.post(`${clusters}/absent:installPbm`, { data: {} })).status(),
      'uninstall PBM': (await this.request.post(`${clusters}/absent:uninstallPbm`, { data: {} })).status(),
    };
  };

  clusterCall = async (clusterId: string, action: ClusterAction): Promise<ClusterCall> => {
    const response = await this.request.post(`${apiEndpoints.operations.clusters}/${clusterId}:${action}`, {
      data: {},
    });
    const body = (await response.json()) as { message?: string; operation_id?: string };

    return { message: body.message ?? '', operationId: body.operation_id ?? '', status: response.status() };
  };

  // PMM Extensions keeps a removed service until two of its pulls of PMM's inventory miss it, so each try asks for one.
  forgetServices = async (nodeIds: string[], inventoryToken: string) => {
    let hosts = await Promise.all(nodeIds.map(async (nodeId) => await this.getHost(nodeId)));

    await expect(async () => {
      const pull = await this.request.post(apiEndpoints.operations.inventorySync, {
        data: { syncer: pmmInventorySyncer },
        headers: { Authorization: `Bearer ${inventoryToken}` },
      });

      expect(pull.status(), `PMM Extensions takes the pull: ${await pull.text()}`).toEqual(202);

      for (const service of hosts.flatMap((host) => host.services ?? [])) {
        const response = await this.request.delete(
          `${apiEndpoints.operations.services}/${service.service_id}`,
        );

        expect([200, 404], `forgetting ${service.service_id}: ${await response.text()}`).toContain(
          response.status(),
        );
      }

      hosts = await this.rescanHosts(nodeIds);
      expect(
        hosts.flatMap((host) => host.services ?? []),
        `services the scan of ${nodeIds.join(', ')} still finds`,
      ).toHaveLength(0);
    }).toPass({ intervals: [Timeouts.THIRTY_SECONDS], timeout: Timeouts.TEN_MINUTES });

    return hosts;
  };

  getHost = async (nodeId: string) => {
    const response = await this.request.get(`${apiEndpoints.operations.hosts}/${nodeId}`);

    expect(response.status(), await response.text()).toEqual(200);

    return ((await response.json()) as { host: InventoryHost }).host;
  };

  getJson = async <T>(url: string) => {
    const response = await this.request.get(url);

    expect(response.status(), `GET ${url}: ${await response.text()}`).toEqual(200);

    return (await response.json()) as T;
  };

  getSetting = async (key: string) => {
    const response = await this.request.get(apiEndpoints.operations.config);

    expect(response.status(), await response.text()).toEqual(200);

    const { settings } = (await response.json()) as { settings: InventorySetting[] };
    const setting = settings.find((candidate) => candidate.key === key);

    expect(setting, `the setting ${key}`).toBeDefined();

    return setting as InventorySetting;
  };

  installPbm = async (clusterId: string) => {
    const call = await this.clusterCall(clusterId, 'installPbm');

    expect(call.status, `installing PBM on ${clusterId}: ${call.message}`).toEqual(200);

    return call.operationId;
  };

  installs = async (replicaSetPrefix: string) => {
    const response = await this.request.get(apiEndpoints.operations.bootstrapRuns, {
      params: { limit: 100 },
    });

    expect(response.status(), await response.text()).toEqual(200);

    const { runs = [] } = (await response.json()) as { runs?: BootstrapRun[] };

    return runs.filter((run) => run.replica_set_name.startsWith(replicaSetPrefix));
  };

  latestOperation = async (clusterId: string, kind: string) => {
    const [latest] = (await this.operations(clusterId))
      .filter((operation) => operation.kind === kind)
      .toSorted((a, b) => b.created_at.localeCompare(a.created_at));

    expect(latest, `a ${kind} operation on cluster ${clusterId}`).toBeDefined();

    return latest;
  };

  // Replica sets on nodes labelled for installs only, members in the order PMM runs their steps (member id).
  managedReplicaSets = async ({ clusters, installTargets }: OperationsStack) => {
    const { hosts = [] } = await this.getJson<{ hosts?: InventoryHost[] }>(apiEndpoints.operations.hosts);
    const { summaries = [] } = await this.getJson<{ summaries?: PbmSummary[] }>(
      apiEndpoints.operations.pbmSummaries,
    );
    const operations = await this.operations();
    const labelled = new Set(installTargets.map(({ nodeId }) => nodeId));

    return (await this.stackReplicaSets(clusters))
      .filter(
        ({ cluster, seen }) =>
          seen.managed && seen.om_cluster_id && cluster.members.every(({ nodeId }) => labelled.has(nodeId)),
      )
      .map(({ cluster, seen }) => {
        const clusterId = String(seen.om_cluster_id);
        const summary = summaries.find((candidate) => candidate.cluster_id === clusterId);
        const memberHosts = hosts.filter((host) =>
          cluster.members.some(({ nodeId }) => nodeId === host.node_id),
        );
        const pbmCluster: OperationsPbmCluster = {
          clusterId,
          members: (summary?.members ?? [])
            .map((member) => ({
              container: memberHosts.find((host) => host.name === member.host)?.executor_host ?? null,
              host: member.host,
              memberId: member.member_id,
            }))
            .toSorted((a, b) => a.memberId.localeCompare(b.memberId)),
          name: cluster.name,
          os: [...new Set(memberHosts.map((host) => host.observed?.os_id ?? null))].join(' ') || null,
        };

        return {
          cluster: pbmCluster,
          free:
            summary?.state === 'not_installed' &&
            !summary.backup_owner &&
            !summary.installed_by_operations &&
            !operations.some(
              (operation) =>
                operation.cluster_id === clusterId && !closedOperationStatuses.has(operation.status),
            ),
        };
      });
  };

  monitoredReplicaSets = async ({ clusters }: OperationsStack) =>
    (await this.stackReplicaSets(clusters)).filter(({ seen }) => !seen.managed).map(({ cluster }) => cluster);

  operation = async (operationId: string) =>
    await this.getJson<{ operation: Operation; steps?: OperationStep[] }>(
      `${apiEndpoints.operations.operations}/${operationId}`,
    );

  operationAction = async ({ id, version }: Operation, action: OperationAction) => {
    const response = await this.request.post(`${apiEndpoints.operations.operations}/${id}:${action}`, {
      data: { version },
    });

    expect(response.status(), `${action} operation ${id}: ${await response.text()}`).toEqual(200);
  };

  operations = async (clusterId?: string) => {
    const { operations = [] } = await this.getJson<{ operations?: Operation[] }>(
      apiEndpoints.operations.operations,
    );

    return operations.filter((operation) => !clusterId || operation.cluster_id === clusterId);
  };

  pbmMembers = async (clusterId: string) =>
    ((await this.pbmSummary(clusterId)).members ?? [])
      .toSorted((a, b) => a.member_id.localeCompare(b.member_id))
      .map((member) => ({
        connectionForm: member.connection_form ?? null,
        host: member.host,
        installed: member.installed,
        unit: member.unit_active ?? null,
      }));

  pbmSummary = async (clusterId: string) => {
    const { summaries = [] } = await this.getJson<{ summaries?: PbmSummary[] }>(
      apiEndpoints.operations.pbmSummaries,
    );
    const summary = summaries.find((candidate) => candidate.cluster_id === clusterId);

    expect(summary, `the backup summary of cluster ${clusterId}`).toBeDefined();

    return summary as PbmSummary;
  };

  rescanHosts = async (nodeIds: string[]) => {
    await this.waitForScan(await this.triggerScan(nodeIds));

    return await Promise.all(nodeIds.map(async (nodeId) => await this.getHost(nodeId)));
  };

  resetSetting = async (key: string) => {
    const response = await this.request.delete(`${apiEndpoints.operations.config}/overrides/${key}`);

    expect(response.status(), await response.text()).toEqual(200);

    return await this.getSetting(key);
  };

  // A removed host comes back with the next full scan while PMM still has its node.
  restoreHost = async (nodeId: string) => {
    const response = await this.request.get(`${apiEndpoints.operations.hosts}/${nodeId}`);

    if (response.status() === 404) await this.rescanHosts([]);

    return await this.getHost(nodeId);
  };

  runningInstalls = async (replicaSetPrefix: string) =>
    (await this.installs(replicaSetPrefix)).filter((run) => run.status === 'running');

  // Cancels a release or cluster uninstall, never confirms one.
  settleCluster = async (clusterId: string) => {
    await expect(async () => {
      for (const operation of (await this.operations(clusterId)).filter(
        ({ status }) => !closedOperationStatuses.has(status),
      )) {
        if (clusterTeardownKinds.has(operation.kind) && pendingOperationStatuses.has(operation.status)) {
          await this.operationAction(operation, 'cancel');
        }
        if (pbmKinds.has(operation.kind) && operation.status === 'failed') {
          await this.operationAction(operation, 'abandon');
        }
        if (operation.kind === 'pbm.uninstall' && operation.status === 'awaiting_confirmation') {
          await this.operationAction(operation, 'confirm');
        }
      }

      expect(
        (await this.operations(clusterId))
          .filter(
            ({ kind, status }) =>
              !closedOperationStatuses.has(status) && (pbmKinds.has(kind) || clusterTeardownKinds.has(kind)),
          )
          .map(({ id, kind, status }) => `${kind} ${id} ${status}`),
        `operations still open on cluster ${clusterId}`,
      ).toEqual([]);
    }).toPass({ intervals: [Timeouts.TEN_SECONDS], timeout: Timeouts.FIFTEEN_MINUTES });

    if ((await this.pbmSummary(clusterId)).installed_by_operations) {
      const call = await this.clusterCall(clusterId, 'uninstallPbm');

      expect(call.status, `uninstalling PBM from ${clusterId}: ${call.message}`).toEqual(200);
      await this.operationAction(
        await this.waitForOperation(call.operationId, ['awaiting_confirmation'], Timeouts.FIVE_MINUTES),
        'confirm',
      );
      await this.waitForOperation(call.operationId, ['succeeded'], Timeouts.TEN_MINUTES);
    }

    return await this.waitForPbmState(clusterId, 'not_installed', '');
  };

  // The clusters PMM's inventory names, without the fault nodes' own. A member's state and endpoint are what
  // its replica set reports (mongodb_members_self), not what Fleet renders, falling back to the topology's state.
  stack = async (
    nodes: GetNode[],
    services: GetService[],
    membersSelf: PrometheusSample[],
  ): Promise<OperationsStack> => {
    const reported = new Map(membersSelf.map(({ metric }) => [metric.service_id, metric] as const));
    const { hosts = [] } = await this.getJson<{ hosts?: InventoryHost[] }>(apiEndpoints.operations.hosts);
    const mongodb = services.filter((service) => service.service_type === ServiceType.mongodb);
    let topology = new Map<string, { cluster: TopologyCluster; service: TopologyService }>();

    // pmm-managed rebuilds the topology every 30 seconds, so a service added just now is not in it yet.
    await expect(async () => {
      topology = new Map(
        (await this.topologyClusters()).flatMap((cluster) =>
          (cluster.services ?? []).map(
            (service) => [String(service.service_id), { cluster, service }] as const,
          ),
        ),
      );
      expect(
        mongodb.filter((service) => !topology.has(service.service_id)).map((service) => service.service_name),
        'MongoDB services missing from the Operations topology',
      ).toEqual([]);
    }).toPass({ intervals: [Timeouts.FIVE_SECONDS], timeout: Timeouts.TWO_MINUTES });

    const faultNodes = nodes
      .filter((node) => node.custom_labels?.[operationsNodeLabels.fault])
      .map((node) => ({
        fault: String(node.custom_labels?.[operationsNodeLabels.fault]),
        nodeId: node.node_id,
        nodeName: node.node_name,
        serviceName: mongodb.find((service) => service.node_id === node.node_id)?.service_name ?? null,
      }));
    const faultNodeIds = new Set(faultNodes.map(({ nodeId }) => nodeId));
    const installTargets = nodes
      .filter(
        (node) =>
          node.custom_labels?.[operationsNodeLabels.installTarget] === 'install' &&
          !faultNodeIds.has(node.node_id),
      )
      .map((node) => ({
        empty: !mongodb.some((service) => service.node_id === node.node_id),
        nodeId: node.node_id,
        nodeName: node.node_name,
        os: hosts.find((host) => host.node_id === node.node_id)?.observed?.os_id ?? null,
      }));
    const clusters = [...new Set(mongodb.map((service) => service.cluster))]
      .map((name) => {
        const clusterServices = mongodb.filter((service) => service.cluster === name);
        const seen = clusterServices.map((service) => topology.get(service.service_id));
        const kind = clusterKinds[String(seen[0]?.cluster.type)];

        return {
          kind,
          members: clusterServices.map((service, index) => ({
            endpoint: reported.get(service.service_id)?.member_idx ?? null,
            nodeId: service.node_id,
            nodeName: service.node_name,
            port: service.port,
            replicaSet: service.replication_set || null,
            role: memberRole(
              seen[index]?.service ?? {},
              kind,
              reported.get(service.service_id)?.member_state,
            ),
            serviceId: service.service_id,
            serviceName: service.service_name,
          })),
          mongodbVersion: clusterServices.find((service) => service.version)?.version ?? null,
          name,
        };
      })
      .filter((cluster) => cluster.members.every(({ nodeId }) => !faultNodeIds.has(nodeId)));

    return { clusters, faultNodes, installTargets };
  };

  // Each replica set of the stack with the topology cluster that lists its first member.
  stackReplicaSets = async (clusters: OperationsCluster[]) => {
    const topology = await this.topologyClusters();

    return clusters
      .filter(({ kind }) => kind === 'replicaset')
      .flatMap((cluster) => {
        const seen = topology.find((candidate) =>
          candidate.services?.some(({ service_id }) => service_id === cluster.members[0]?.serviceId),
        );

        return seen ? [{ cluster, seen }] : [];
      });
  };

  stepStatuses = async (operationId: string, step: string) =>
    ((await this.operation(operationId)).steps ?? [])
      .filter((candidate) => candidate.step === step)
      .map(({ status }) => status);

  topologyClusters = async () => {
    const { environments = [] } = await this.getJson<{ environments?: { clusters?: TopologyCluster[] }[] }>(
      apiEndpoints.operations.topology,
    );

    return environments.flatMap((environment) => environment.clusters ?? []);
  };

  triggerScan = async (nodeIds: string[]) => {
    let scanId = '';

    await expect(async () => {
      const response = await this.request.post(`${apiEndpoints.operations.scans}:trigger`, {
        data: { node_ids: nodeIds },
      });

      expect(response.status(), `a scan already holds a node: ${await response.text()}`).toEqual(200);
      scanId = ((await response.json()) as { run_id: string }).run_id;
    }).toPass({ intervals: [Timeouts.FIFTEEN_SECONDS], timeout: Timeouts.TEN_MINUTES });

    return scanId;
  };

  unconfirmedInstalls = async (replicaSetPrefix: string) =>
    (await this.installs(replicaSetPrefix)).filter((run) =>
      run.hosts?.some((host) =>
        host.finalize_steps?.some(
          (step) => step.name === 'confirm_monitoring' && ['pending', 'running'].includes(step.status),
        ),
      ),
    );

  waitForAgentConnected = async (host: string, connected: boolean) => {
    await expect(async () => {
      const { hosts = [] } = await this.getJson<{ hosts?: InventoryHost[] }>(apiEndpoints.operations.hosts);

      expect(
        hosts.find((candidate) => candidate.name === host)?.pmm_agent_connected ?? false,
        `PMM sees the pmm-agent on ${host} connected`,
      ).toBe(connected);
    }).toPass({ intervals: [Timeouts.FIVE_SECONDS], timeout: Timeouts.FIVE_MINUTES });
  };

  // An operation that settles anywhere else than the statuses awaited fails the wait at once.
  waitForOperation = async (operationId: string, statuses: string[], timeout: number) => {
    let operation = (await this.operation(operationId)).operation;

    await expect(async () => {
      operation = (await this.operation(operationId)).operation;
      expect(
        statuses.includes(operation.status) ||
          closedOperationStatuses.has(operation.status) ||
          operation.status === 'failed',
        `operation ${operationId} is ${operation.status}`,
      ).toBe(true);
    }).toPass({ intervals: [Timeouts.FIVE_SECONDS], timeout });
    expect(
      statuses,
      `operation ${operationId} ended ${operation.status} ${operation.error_code ?? ''}`,
    ).toContain(operation.status);

    return operation;
  };

  // pmm-managed's copy of the members' backup facts trails PMM Extensions' scans by up to about 40 seconds.
  waitForPbmState = async (clusterId: string, state: string, backupOwner: string) => {
    let summary = await this.pbmSummary(clusterId);

    await expect(async () => {
      summary = await this.pbmSummary(clusterId);
      expect(
        { backupOwner: summary.backup_owner ?? '', state: summary.state },
        `the backup summary of cluster ${clusterId}`,
      ).toEqual({ backupOwner, state });
    }).toPass({ intervals: [Timeouts.FIVE_SECONDS], timeout: Timeouts.FIVE_MINUTES });

    return summary;
  };

  waitForScan = async (scanId: string) => {
    await expect(async () => {
      const response = await this.request.get(`${apiEndpoints.operations.scans}/${scanId}`);

      expect(response.status(), await response.text()).toEqual(200);
      expect(
        ((await response.json()) as { run: { status: string } }).run.status,
        `scan ${scanId}`,
      ).not.toEqual('RUN_STATUS_RUNNING');
    }).toPass({ intervals: [Timeouts.FIVE_SECONDS], timeout: Timeouts.TEN_MINUTES });
  };
}
