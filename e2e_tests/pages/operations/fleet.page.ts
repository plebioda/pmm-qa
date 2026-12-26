import BasePage from '@pages/base.page';
import { tableDataRows } from '@helpers/tableLocators';
import { Timeouts } from '@helpers/timeouts';
import { OperationsBackupStorage } from '@interfaces/operations';

export type PbmAction =
  | 'Back up now'
  | 'Configure PBM'
  | 'Delete backup'
  | 'Install PBM'
  | 'Resume PBM configuration'
  | 'Resume PBM install'
  | 'Show PBM configuration'
  | 'Show PBM install'
  | 'Uninstall PBM';
type BackupSettingsInput = 'Access key ID' | 'Bucket' | 'Path template' | 'Secret access key';
type PbmDialogButton =
  | 'Abandon'
  | 'Approve and apply'
  | 'Back up now'
  | 'Cancel change'
  | 'Close'
  | 'Confirm abandon'
  | 'Delete backup'
  | 'Install PBM'
  | 'Resume'
  | 'Review'
  | 'Save'
  | 'Show backup'
  | 'Show the operation'
  | 'Uninstall PBM';
type PbmConfigureStep =
  'Applying the configuration' | 'Checking every agent reports' | 'Refreshing the backup state';

export default class OperationsFleetPage extends BasePage {
  readonly url = 'pmm-ui/operations';
  readonly backupCells = {
    done: 'Done',
    foundInStorage: 'Found in storage',
    logical: 'Logical',
    size: /^\d+(\.\d+)? ([KMGT]i)?B$/,
    takenByPmm: 'PMM',
  };
  readonly backupSettingsTexts = {
    readOnlyStorage: 'Storage: set (cluster); details are for admins',
    saveRefused: (message: string) => `Could not save the storage: ${message}`,
    setOnCluster: 'Set on this cluster',
    typedKeys: 'Keys typed into PMM',
  };
  readonly backupStates = {
    configured: 'Configured',
    installed: /^(Configured|Not configured)$/,
    noAgent: 'No agent',
  };
  readonly backupTexts = {
    agentsReady: (count: number) => `Backup agents: ${count} of ${count} ready at PMM's last read`,
    backingUp: 'PMM is backing up this cluster. Another backup operation can start once it ends.',
    deleted: (backupName: string) => `Backup ${backupName} is deleted.`,
    done: (clusterName: string) =>
      `The backup of ${clusterName} is done. The list of backups shows its size and any warnings.`,
    foundWarning:
      'PMM did not take this backup. It may belong to another cluster: PMM cannot see every storage that clusters share. Delete it only if you know whose it is.',
    kept: 'Kept: until you delete it',
    notApplied: "This cluster's backup settings are not applied to PBM yet. Apply them first.",
    notEnabled: 'Backup is not enabled for this cluster. Turn it on in its backup settings.',
    running:
      'A running backup cannot be stopped from PMM yet; PBM finishes it. You can close this dialog, and PMM goes on watching.',
    stepsDone: '4 of 4 steps done.',
    storage: ({ s3, type }: OperationsBackupStorage) =>
      type === 's3'
        ? `Storage: S3 bucket ${s3?.bucket}`
        : `Storage: S3-compatible bucket ${s3?.bucket} at ${s3?.endpoint}`,
    takenByPmm: 'Taken by: PMM',
    takenOutsidePmm: 'Taken by: not PMM, found in the storage',
  };
  readonly clusterTypeLabels = { replicaset: 'Replica set', sharded: 'Sharded', standalone: 'Standalone' };
  readonly configureDiff = {
    bucket: 'Bucket',
    keysSet: 'Set',
    notKnown: 'Not known',
    prefix: 'Prefix',
    storageKeys: 'Storage keys',
  };
  readonly configureNotices = {
    awaiting: "A change to this cluster's backup settings awaits an admin's approval.",
    mayDiffer: 'PBM on this cluster may not have these settings.',
  };
  readonly configureStates = {
    awaiting: 'Awaiting approval',
    checkFailed: 'Check failed',
    pendingApply: 'Pending apply',
    storageError: 'Storage error',
  };
  readonly configureSteps: PbmConfigureStep[] = [
    'Checking every agent reports',
    'Applying the configuration',
    'Refreshing the backup state',
  ];
  readonly managedLabel = 'Managed';
  readonly noReplicationLag =
    'Not applicable — only a secondary trails the primary, so a primary, a standalone, a router and a single-member set have no replication lag';
  readonly notManagedBackup = 'Not managed — Operations reads backup state only for the clusters it manages';
  readonly pbmDialogTitles = {
    backups: (clusterName: string) => `Backups of ${clusterName}`,
    configure: (clusterName: string) => `Configure PBM on ${clusterName}`,
    deleteBackup: (clusterName: string) => `Delete a backup of ${clusterName}`,
    install: (clusterName: string) => `Install PBM on ${clusterName}`,
    runBackup: (clusterName: string) => `Back up ${clusterName}`,
    settings: (clusterName: string) => `Backup settings for ${clusterName}`,
    uninstall: (clusterName: string) => `Uninstall PBM from ${clusterName}`,
  };
  readonly pbmTexts = {
    agentNotConnected: 'pmm-agent is not connected',
    configureAbandoned:
      "The operation is abandoned. Configure PBM again to apply the cluster's backup settings.",
    configureApprovedNotFinished:
      'Configuring PBM did not finish. Resume to run it again. If the backup settings changed after this was approved, abandon this operation, then configure PBM again.',
    configureChecking: 'Checking the members…',
    configureCurrentUnknown:
      'PMM does not know which settings PBM has now, as an earlier change that did not finish may have reached it.',
    configured: (clusterName: string) => `PBM on ${clusterName} now uses this storage.`,
    configureImpact: {
      check: 'PBM stores the new configuration and then checks the storage from every backup agent.',
      location:
        'Backups in the previous storage stay there; PMM lists them again only when that storage is configured again.',
      pathFixed:
        'The storage path of this cluster was fixed at its first backup; the path template and a rename do not change it.',
    },
    configureNoChange:
      "PBM's configuration stays the same; applying it again checks the storage from every backup agent.",
    configureNotSent:
      "Configuring PBM did not finish, and PBM's configuration on this cluster was not changed. Resume to run it again.",
    configureStale:
      'The backup settings changed since this was proposed. Cancel it, then configure PBM again.',
    configureStepsDone: '3 of 3 steps done.',
    failedOn: (host: string, reason: string) => `Failed on ${host}: ${reason}`,
    install: (clusterName: string) =>
      `PMM installs Percona Backup for MongoDB on every data-bearing member of ${clusterName}: it creates the om_pbm database user with a password PMM generates, installs the release PMM ships, and starts pbm-agent on each member.`,
    installed: (clusterName: string) =>
      `Percona Backup for MongoDB is installed on ${clusterName} and every agent reports healthy.`,
    installing: 'Installing Percona Backup for MongoDB…',
    installNotFinished:
      'The install did not finish. Resume to run it again, or abandon it and uninstall PBM to remove what it put on the members.',
    installNotice:
      "It runs as root through each member's pmm-agent and checks first that every agent can become root and that no member already runs a backup agent. MongoDB is not restarted.",
    keyFileTooOpen: (host: string) =>
      `Cause: on ${host}, /etc/pbm-agent must be a directory (not a link) owned by root that only root can write, and the storage key file storage.env in it, if present, a regular file (not a link) owned by root with mode 0600`,
    removed: (clusterName: string) => `Percona Backup for MongoDB is removed from ${clusterName}.`,
    storageUnreachable:
      /^Cause: (PBM could not initialize the storage \(the bucket may be missing or not writable\); fix the storage, then resume|the backup agents( on .+)? cannot reach the storage)$/,
    uninstall: (clusterName: string) =>
      `This removes the Percona Backup for MongoDB that PMM installed on ${clusterName}: it stops pbm-agent and removes it, its connection file and the package from each member, then drops the om_pbm database user.`,
    uninstallNotice: (clusterName: string) =>
      `Without it, ${clusterName} cannot be backed up or restored until PBM is installed again. Backups already in storage are not deleted.`,
  };
  readonly percentage = /^\d+\.\d%$/;
  readonly processLabels = { arbiter: 'Arbiter', mongod: 'mongod' };
  readonly replicationLag = /^\d+[dhms]( \d+[dhms])?$/;
  readonly statusLabels = { healthy: 'Healthy', up: 'Up' };
  readonly stepStatuses = { succeeded: 'Succeeded' };
  builders = {
    backupActionsButton: (clusterName: string) =>
      this.page.getByRole('button', { exact: true, name: `Backup actions for ${clusterName}` }),
    backupCell: (clusterName: string, backupName: string, text: RegExp | string) =>
      this.builders.backupRow(clusterName, backupName).getByRole('cell', { exact: true, name: text }),
    backupFoundWarning: (title: string) =>
      this.builders.pbmDialog(title).getByTestId('om-backup-found-warning'),
    backupMenuButton: (backupName: string) =>
      this.page.getByRole('button', { exact: true, name: `Actions for backup ${backupName}` }),
    backupOpenOperation: (title: string) =>
      this.builders.pbmDialog(title).getByTestId('om-backup-open-operation'),
    backupRefusal: (title: string) => this.builders.pbmDialog(title).getByTestId('om-backup-refusal'),
    backupRow: (clusterName: string, backupName: string) =>
      this.builders
        .pbmDialog(this.pbmDialogTitles.backups(clusterName))
        .getByRole('row')
        .filter({ has: this.page.getByText(backupName, { exact: true }) }),
    backupsButton: (clusterName: string) =>
      this.builders
        .managedClusterRow(clusterName)
        .getByRole('button', { name: this.pbmDialogTitles.backups(clusterName) }),
    backupSettingsButton: (clusterName: string) =>
      this.page.getByRole('button', { exact: true, name: `Backup settings for ${clusterName}` }),
    backupState: (clusterName: string) =>
      this.builders.managedClusterRow(clusterName).getByTestId('om-pbm-state'),
    backupWarnings: (clusterName: string, backupName: string) =>
      this.builders.backupRow(clusterName, backupName).getByRole('img'),
    clusterCell: (clusterName: string, type: string, text: string) =>
      this.page
        .getByRole('row')
        .filter({ has: this.page.getByRole('cell', { exact: true, name: `${clusterName} ${type}` }) })
        .getByRole('cell', { exact: true, name: text }),
    configureState: (clusterName: string) =>
      this.builders.managedClusterRow(clusterName).getByTestId('om-pbm-configure'),
    managedClusterRow: (clusterName: string) =>
      this.page.getByRole('row').filter({
        has: this.page.getByRole('cell', {
          exact: true,
          name: `${clusterName} ${this.clusterTypeLabels.replicaset} ${this.managedLabel}`,
        }),
      }),
    memberCell: (serviceName: string, text: RegExp | string) =>
      this.builders.memberRow(serviceName).getByRole('cell', { exact: true, name: text }),
    memberRow: (serviceName: string) =>
      this.page.getByRole('row').filter({
        has: this.page.getByRole('cell', { exact: true, name: serviceName }),
        hasNot: this.page.getByRole('table'),
      }),
    memberText: (serviceName: string, text: string) =>
      this.builders.memberRow(serviceName).getByText(text, { exact: true }),
    pbmAction: (action: PbmAction) =>
      this.elements.backupMenu.getByRole('menuitem', { exact: true, name: action }),
    pbmConfigureDiffCells: (title: string) =>
      this.builders
        .pbmDialog(title)
        .getByTestId('om-pbm-configure-diff')
        .getByRole('row')
        .filter({ hasNot: this.page.getByRole('columnheader') })
        .getByRole('cell'),
    pbmConfigureImpact: (title: string) =>
      this.builders.pbmDialog(title).getByTestId('om-pbm-configure-impact').getByRole('paragraph'),
    pbmConfigureStep: (title: string, step: PbmConfigureStep, status: string) =>
      this.builders.pbmDialog(title).getByLabel(`${step}: ${status}`, { exact: true }),
    pbmDialog: (title: string) => this.page.getByRole('dialog', { exact: true, name: title }),
    pbmDialogAlert: (title: string) => this.builders.pbmDialog(title).getByRole('alert'),
    pbmDialogButton: (title: string, name: PbmDialogButton) =>
      this.builders.pbmDialog(title).getByRole('button', { exact: true, name }),
    pbmDialogError: (title: string) => this.builders.pbmDialog(title).getByTestId('om-error'),
    pbmDialogFailureCause: (title: string) =>
      this.builders.pbmDialog(title).getByTestId('om-pbm-failure-cause'),
    pbmDialogInput: (title: string, label: BackupSettingsInput) =>
      this.builders.pbmDialog(title).getByLabel(label, { exact: true }),
    pbmDialogNotice: (title: string, text: string) =>
      this.builders.pbmDialog(title).getByTestId('om-pbm-configure-notice').getByText(text),
    pbmDialogRadio: (title: string, label: string) =>
      this.builders.pbmDialog(title).getByRole('radio', { exact: true, name: label }),
    pbmDialogText: (title: string, text: string) =>
      this.builders.pbmDialog(title).getByText(text, { exact: true }),
    pbmStorageCaption: (title: string) =>
      this.builders.pbmDialog(title).getByTestId('om-backup-storage-caption'),
    serviceDetail: (serviceName: string, label: string) =>
      this.builders
        .serviceDetails(serviceName)
        .locator('div', { has: this.page.locator(':scope > p', { hasText: new RegExp(`^${label}$`) }) })
        .locator(':scope > div'),
    serviceDetails: (serviceName: string) =>
      this.page.getByRole('dialog', { exact: true, name: serviceName }),
    serviceOpenFailedScan: (serviceName: string) =>
      this.builders
        .serviceDetails(serviceName)
        .getByRole('link', { exact: true, name: 'Open the scan that failed' }),
    serviceScanFailure: (serviceName: string, reason: string) =>
      this.builders
        .serviceDetails(serviceName)
        .getByTestId('scan-failure')
        .getByText(`Scans failing: ${reason}`, { exact: true }),
  };
  buttons = {
    closeServiceDetails: this.page.getByRole('button', { exact: true, name: 'Close service details' }),
    expandAll: this.page.getByRole('button', { exact: true, name: 'Expand all' }),
    failingFilter: this.page.getByRole('button', { name: /^\d+ failing a scan$/ }),
    refresh: this.page.getByRole('button', { exact: true, name: 'Refresh' }),
    servicesTab: this.page.getByRole('tab', { exact: true, name: 'Services' }),
    showSearch: this.page.getByRole('button', { exact: true, name: 'Show/Hide search' }),
  };
  elements = {
    backupMenu: this.page.getByRole('menu'),
    backupMenuItems: this.page.getByRole('menu').getByRole('menuitem'),
    clusterRows: this.page.locator(tableDataRows),
    developerPreview: this.page.getByTestId('om-developer-preview'),
    navItem: this.page.getByTestId('navitem-om'),
    switchedOff: this.page.getByTestId('om-switched-off'),
    title: this.page.getByRole('heading', { exact: true, level: 1, name: 'Fleet' }),
  };
  inputs = {
    servicesSearch: this.page.getByRole('textbox', { exact: true, name: 'Search service or node' }),
  };
  messages = {
    fleetUpdated: this.page.getByText('Fleet updated', { exact: true }),
  };

  openBackupDelete = async (backupName: string) => {
    await this.builders.backupMenuButton(backupName).click();
    await this.builders.pbmAction('Delete backup').click();
  };

  openPbmAction = async (clusterName: string, action: PbmAction) => {
    await this.builders.backupActionsButton(clusterName).click();
    await this.builders.pbmAction(action).click();
  };

  saveBackupSetting = async (clusterName: string, input: BackupSettingsInput, value: string) => {
    const title = this.pbmDialogTitles.settings(clusterName);

    await this.builders.backupSettingsButton(clusterName).click();
    await this.builders.pbmDialogInput(title, input).fill(value);
    await this.builders.pbmDialogButton(title, 'Save').click();
  };

  // Confirms the open dialog and returns the id of the backup operation PMM starts, empty when it refuses.
  startBackup = async (clusterName: string) => {
    const response = this.page.waitForResponse((candidate) => candidate.url().endsWith(':runBackup'), {
      timeout: Timeouts.ONE_MINUTE,
    });

    await this.builders.pbmDialogButton(this.pbmDialogTitles.runBackup(clusterName), 'Back up now').click();

    return ((await (await response).json()) as { operation_id?: string }).operation_id ?? '';
  };
}
