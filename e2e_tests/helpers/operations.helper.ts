import Api from '@api/api';
import OperationsApi from '@api/operations.api';
import CliHelper from '@helpers/cli.helper';
import { OperationsInstallNode } from '@interfaces/operations';

// Undoes an install by its run record: added packages, Percona repositories, the mongod account, new directories.
const removeInstallScript = [
  '[ -f /etc/mongod.om-bootstrap ] || exit 0',
  'r=/var/lib/om-bootstrap',
  '[ -s $r/packages ] || exit 1',
  'systemctl disable --now mongod || true',
  'rm -f /etc/mongod.conf /etc/mongod.key',
  'if command -v apt-get >/dev/null; then repos=/etc/apt/sources.list.d; added=$(dpkg-query -W -f "\\${db:Status-Abbrev} \\${binary:Package}\\n" | awk "\\$1 ~ /^.[^nc]/ { print \\$2 }" | grep -vxF -f $r/packages); [ -z "$added" ] || DEBIAN_FRONTEND=noninteractive apt-get purge -y $added || exit 1',
  'else repos=/etc/yum.repos.d; added=$(rpm -qa --qf "%{NAME}-%{VERSION}-%{RELEASE}%|ARCH?{.%{ARCH}}|\\n" | grep -vxF -f $r/packages); [ -z "$added" ] || dnf remove -y $added || exit 1; fi',
  'rm -f $repos/percona*',
  'for f in $r/repositories/*; do if [ -e "$f" ] || [ -L "$f" ]; then cp -P -p "$f" $repos/; fi; done',
  'if grep -qxF "user mongod" $r/created && getent passwd mongod >/dev/null; then userdel mongod; fi',
  'if grep -qxF "group mongod" $r/created && getent group mongod >/dev/null; then groupdel mongod; fi',
  'for p in $(sed -n "s/^directory //p; s/^file //p" $r/created); do rm -rf "$p"; done',
  'rm -rf $r /var/cache/om-bootstrap /etc/mongod.om-bootstrap',
  '! command -v mongod',
].join('; ');
// What an install adds to a node and a rollback must take away again.
const installFootprintScript = [
  'ls /etc/apt/sources.list.d /etc/yum.repos.d 2>/dev/null | grep -i percona | sort',
  'echo packages $( (dpkg-query -W 2>/dev/null || rpm -qa 2>/dev/null) | wc -l)',
  'getent passwd mongod >/dev/null && echo user mongod',
  'getent group mongod >/dev/null && echo group mongod',
  'ls -d /var/lib/mongo /var/log/mongo /var/log/mongodb 2>/dev/null',
  'true',
].join('; ');
// Each install step runs as run-script/local/script in a Nomad allocation under pmm-agent's Nomad data_dir.
const stepScriptsScript = [
  'dir=$(grep -h data_dir /usr/local/percona/pmm/tmp/nomad_agent/*/nomadConfig | head -1 | cut -d\\" -f2)',
  '[ -d "$dir/alloc" ] || exit 1',
  'find "$dir/alloc" -path "*/run-script/local/script" -type f 2>/dev/null | wc -l',
].join('; ');

export default class OperationsHelper {
  constructor(
    private readonly api: Api,
    private readonly cliHelper: CliHelper,
    private readonly operationsApi: OperationsApi,
  ) {}

  installFootprint = (nodeName: string) =>
    this.cliHelper.execSilent(`docker exec ${nodeName} sh -c '${installFootprintScript}'`).assertSuccess()
      .stdout;

  removeInstall = (nodeName: string) =>
    this.cliHelper.execSilent(`docker exec ${nodeName} sh -c '${removeInstallScript}'`).assertSuccess();

  removeReplicaSet = async (replicaSetName: string, targets: OperationsInstallNode[]) => {
    await this.api.inventoryApi.removeServicesOfReplicationSet(replicaSetName);

    for (const { nodeName } of targets) this.removeInstall(nodeName);

    return await this.operationsApi.forgetServices(targets.map(({ nodeId }) => nodeId));
  };

  stepScripts = (nodeName: string) =>
    Number(
      this.cliHelper.execSilent(`docker exec ${nodeName} sh -c '${stepScriptsScript}'`).assertSuccess()
        .stdout,
    );
}
