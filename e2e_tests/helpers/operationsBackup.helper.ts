import CliHelper from '@helpers/cli.helper';
import { Timeouts } from '@helpers/timeouts';
import { OperationsPbmBackup, OperationsPbmCluster } from '@interfaces/operations';

// File names only: the search never prints what it matched, and skips systemd's copy for the running agent.
const pbmHostFactsScript = [
  'cred=/etc/credstore.encrypted/pbm_connection.yaml',
  'agentcred=/run/credentials/pbm-agent.service/pbm_connection.yaml',
  'dropin=/etc/systemd/system/pbm-agent.service.d/50-pmm.conf',
  'echo "agentCredential=$(test -e $agentcred && echo present || echo absent)"',
  'echo "credential=$(stat -c "%U %a" $cred 2>/dev/null || echo absent)"',
  'echo "credentialDirectory=$(stat -c "%U %a" /etc/credstore.encrypted 2>/dev/null || echo absent)"',
  'if test -e $dropin; then echo "dropIn=$(grep -cx UnsetEnvironment=PBM_MONGODB_URI $dropin)"; else echo dropIn=absent; fi',
  'if command -v dpkg-query >/dev/null; then pkg=$(dpkg-query -W -f "\\${db:Status-Abbrev}" percona-backup-mongodb 2>/dev/null) || pkg=absent',
  'else rpm -q percona-backup-mongodb >/dev/null 2>&1 && pkg=ii || pkg=absent; fi',
  'case "$pkg" in ii*) pkg=installed;; rc*) pkg=config-files;; *) pkg=absent;; esac',
  'echo "package=$pkg"',
  'echo "secretFiles=$(grep -rlsF -D skip mongodb://om_pbm /tmp /var/tmp /run /dev/shm | grep -cvxF $agentcred)"',
  'echo "unit=$(systemctl is-active pbm-agent)"',
].join('; ');
// pbm gets the connection string in its environment, as in PMM's own steps, never as an argument. Its stderr is
// dropped, as an error may quote the string. The limit is inside the container, where killing docker exec leaves pbm.
const pbmCommandScript = (args: string) =>
  [
    `uri=$(sed -n "s/^mongodb-uri: '\\(.*\\)'$/\\1/p" /run/credentials/pbm-agent.service/pbm_connection.yaml)`,
    `PBM_MONGODB_URI=$uri timeout ${Timeouts.TWO_MINUTES / Timeouts.ONE_SECOND} pbm ${args} -o json 2>/dev/null || { echo "pbm exited with $?" >&2; exit 1; }`,
  ].join('; ');
const pbmStorageKeyDirectory = '/etc/pbm-agent';
const pbmStorageKeyFile = `${pbmStorageKeyDirectory}/storage.env`;

export interface PbmHostFacts {
  agentCredential: string;
  credential: string;
  credentialDirectory: string;
  dropIn: string;
  package: string;
  secretFiles: string;
  unit: string;
}

export interface PbmStorageKeyFile {
  directory: string;
  file: string;
  identity: string;
}

export default class OperationsBackupHelper {
  constructor(private readonly cliHelper: CliHelper) {}

  // Every backup PBM knows of in the cluster's storage, also one running or failed, oldest first.
  pbmBackups = (container: string) =>
    (
      this.pbm<{ backups: { snapshot: OperationsPbmBackup[] | null } }>(
        container,
        'status --sections=backups',
      ).backups.snapshot ?? []
    )
      .map(({ name, status }) => ({ name, status }))
      .toSorted((a, b) => a.name.localeCompare(b.name));

  pbmHostFacts = (container: string) =>
    Object.fromEntries(
      this.cliHelper
        .execSilent(`docker exec ${container} sh -c '${pbmHostFactsScript}'`)
        .assertSuccess()
        .getStdOutLines()
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    ) as unknown as PbmHostFacts;

  setStorageKeyFileMode = (container: string, mode: string) =>
    this.cliHelper.execSilent(`docker exec ${container} chmod ${mode} ${pbmStorageKeyFile}`).assertSuccess();

  startPmmAgent = (container: string) =>
    this.cliHelper.execSilent(`docker exec ${container} systemctl start pmm-agent`).assertSuccess();

  startPmmAgents = ({ members }: OperationsPbmCluster) => {
    for (const { container } of members) if (container) this.startPmmAgent(container);
  };

  stopPmmAgent = (container: string) =>
    this.cliHelper.execSilent(`docker exec ${container} systemctl stop pmm-agent`).assertSuccess();

  // Status only, never the file's contents: it holds storage keys.
  storageKeyFile = (container: string): PbmStorageKeyFile => {
    const [directory = '', file = '', identity = ''] = this.cliHelper
      .execSilent(
        `docker exec ${container} sh -c 'stat -c "%U %G %a %F" ${pbmStorageKeyDirectory} ${pbmStorageKeyFile}; stat -c "%i %Y" ${pbmStorageKeyFile}'`,
      )
      .getStdOutLines();

    return { directory, file, identity };
  };

  // A pbm that fails may have started a backup all the same: the error names what is new, which nothing deletes, as it
  // may be someone else's.
  takePbmBackup = (container: string, before: OperationsPbmBackup[]) => {
    try {
      return this.pbm<{ name: string }>(container, 'backup --type=logical').name;
    } catch (error) {
      const added = this.pbmBackups(container)
        .map(({ name }) => name)
        .filter((name) => !before.some((backup) => backup.name === name));

      throw new Error(
        `${String(error)}; backups PBM lists since, left in place: ${added.join(', ') || 'none'}`,
        {
          cause: error,
        },
      );
    }
  };

  private pbm = <T>(container: string, args: string) => {
    const { code, stderr, stdout } = this.cliHelper.execSilent(
      `docker exec ${container} bash -c ${CliHelper.shellQuote(pbmCommandScript(args))}`,
      Timeouts.FIVE_MINUTES,
    );

    if (code !== 0) throw new Error(`pbm ${args} in ${container}: ${stderr.trim()}`);

    return JSON.parse(stdout) as T;
  };
}
