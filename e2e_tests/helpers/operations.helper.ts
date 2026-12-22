import Api from '@api/api';
import OperationsApi from '@api/operations.api';
import CliHelper from '@helpers/cli.helper';
import { OperationsNode } from '@interfaces/operations';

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
// Since a time: what the run-script task of each Nomad allocation kept, skipping scans (they prepare a Python
// environment), then the temporary files in /tmp.
const stepTracesScript = (since: number) =>
  [
    'dir=$(grep -h data_dir /usr/local/percona/pmm/tmp/nomad_agent/*/nomadConfig | head -1 | cut -d\\" -f2)',
    '[ -d "$dir/alloc" ] || exit 1',
    `for a in $(find "$dir/alloc" -mindepth 1 -maxdepth 1 -type d -newermt @${since}); do [ -d $a/prepare-env ] || echo folder $(cd $a/run-script/local 2>/dev/null && ls -d args_file script 2>/dev/null); done`,
    `find /tmp -maxdepth 1 -name "tmp.*" -newermt @${since} -printf "temp %p\\n"`,
  ].join('; ');
const repeated = (values: string[]) => values.filter((value, index) => values.indexOf(value) !== index);

export default class OperationsHelper {
  constructor(
    private readonly api: Api,
    private readonly cliHelper: CliHelper,
    private readonly operationsApi: OperationsApi,
  ) {}

  installFootprint = (nodeName: string) =>
    this.cliHelper.execSilent(`docker exec ${nodeName} sh -c '${installFootprintScript}'`).assertSuccess()
      .stdout;

  // The run id install_package writes as it starts, or nothing before then.
  installMarker = (nodeName: string) =>
    this.cliHelper.execSilent(`docker exec ${nodeName} cat /etc/mongod.om-bootstrap`).stdout.trim();

  removeInstall = (nodeName: string) =>
    this.cliHelper.execSilent(`docker exec ${nodeName} sh -c '${removeInstallScript}'`).assertSuccess();

  removeReplicaSet = async (replicaSetName: string, targets: OperationsNode[]) => {
    await this.api.inventoryApi.removeServicesOfReplicationSet(replicaSetName);

    for (const { nodeName } of targets) this.removeInstall(nodeName);

    return await this.operationsApi.forgetServices(targets.map(({ nodeId }) => nodeId));
  };

  // What an install run's steps left on its nodes since the run started, and the name and checksum of each script.
  stepTraces = async (replicaSetName: string, nodeNames: string[]) => {
    const run = await this.operationsApi.install(replicaSetName);
    const since = Math.floor(Date.parse(run.started_at) / 1_000);
    const scripts = await this.operationsApi.stepScripts(run.run_id);
    const names = scripts.map(({ name }) => name);
    const stepNodes = scripts.flatMap(({ nodeName }) => nodeName ?? []).sort();
    const traces = nodeNames.flatMap((nodeName) =>
      this.cliHelper
        .execSilent(`docker exec ${nodeName} sh -c '${stepTracesScript(since)}'`)
        .assertSuccess()
        .getStdOutLines()
        .map((line) => {
          const [kind, ...kept] = line.split(' ');

          return { kind, trace: [nodeName, ...kept].join(' ') };
        }),
    );
    const tracesOf = (kind: string) =>
      traces
        .filter((trace) => trace.kind === kind)
        .map(({ trace }) => trace)
        .sort();

    return {
      folders: tracesOf('folder'),
      names,
      nodesWithoutSteps: nodeNames.filter((nodeName) => !stepNodes.includes(nodeName)),
      repeatedChecksums: repeated(scripts.flatMap(({ checksum }) => checksum ?? [])),
      repeatedNames: repeated(names),
      stepNodes,
      tempFiles: tracesOf('temp'),
    };
  };
}
