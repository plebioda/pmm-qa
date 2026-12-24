import CliHelper from '@helpers/cli.helper';
import { OperationsPbmCluster } from '@interfaces/operations';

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
}
