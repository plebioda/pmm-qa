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
const keyFilePath = '/etc/mongod.key';
const mongodbPaths = `/etc/mongod.conf ${keyFilePath} /etc/mongod.om-bootstrap /var/lib/om-bootstrap /var/cache/om-bootstrap /var/lib/mongo /var/lib/mongodb /var/log/mongo /var/log/mongodb /run/mongodb /etc/default/mongod /etc/sysconfig/mongod /var/run/mongod.pid /tmp/mongodb-27017.sock`;
// What an install adds to a node and a rollback must take away again.
const installFootprintScript = [
  'for f in /etc/apt/sources.list.d/* /etc/yum.repos.d/*; do if [ -L "$f" ]; then echo "repository $f -> $(readlink "$f")"; elif [ -f "$f" ]; then echo "repository $f $(sha256sum < "$f" | cut -d" " -f1)"; fi; done',
  'if command -v dpkg-query >/dev/null; then dpkg-query -W -f "package \\${binary:Package} \\${Version} \\${db:Status-Abbrev}\\n"; else rpm -qa --qf "package %{NAME}.%{ARCH} %|EPOCH?{%{EPOCH}:}:{}|%{VERSION}-%{RELEASE}\\n"; fi',
  'getent passwd mongod | sed "s/^/account /"',
  'getent group mongod | sed "s/^/account /"',
  `for p in ${mongodbPaths}; do if [ -e $p ] || [ -L $p ]; then stat -c "path %n %F %a %U:%G" $p; fi; done`,
  'echo service mongod $(systemctl is-active mongod)',
].join('; ');
const installStateScript = [
  'echo claim $(cat /etc/mongod.om-bootstrap 2>/dev/null)',
  'ls -A /var/lib/om-bootstrap 2>/dev/null | sed "s/^/record /"',
  'echo mongod $(systemctl is-active mongod)',
].join('; ');
// Prints each named package whose version after is newer than before, by the node's own package manager.
const newerPackagesScript = (packages: { after: string; before: string; name: string }[]) =>
  [
    'if command -v dpkg >/dev/null; then newer() { dpkg --compare-versions "$1" gt "$2"; }; else newer() { [ "$(rpm --eval "%{lua:print(rpm.vercmp([[$1]], [[$2]]))}")" = 1 ]; }; fi',
    ...packages.map(({ after, before, name }) => `if newer "${after}" "${before}"; then echo "${name}"; fi`),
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
const linesOf = (lines: string[], kind: string) =>
  lines.filter((line) => line.startsWith(`${kind} `)).map((line) => line.slice(kind.length + 1).trim());

const versionsByPackage = (packages: string[]) => {
  const versions = new Map<string, string[]>();

  for (const entry of packages) {
    const [name, ...version] = entry.split(' ');

    versions.set(name, [...(versions.get(name) ?? []), version.join(' ')].sort());
  }

  return versions;
};

export default class OperationsHelper {
  constructor(
    private readonly api: Api,
    private readonly cliHelper: CliHelper,
    private readonly operationsApi: OperationsApi,
  ) {}

  createKeyFile = (nodeName: string) =>
    this.cliHelper
      .execSilent(
        `docker exec ${nodeName} sh -c 'head -c 756 /dev/urandom | base64 -w 0 > ${keyFilePath}; chown 65534:65534 ${keyFilePath}; chmod 0440 ${keyFilePath}'`,
      )
      .assertSuccess();

  installFootprint = (nodeName: string) => {
    const lines = this.cliHelper
      .execSilent(`docker exec ${nodeName} sh -c '${installFootprintScript}'`)
      .assertSuccess()
      .getStdOutLines();

    return {
      accounts: linesOf(lines, 'account'),
      packages: linesOf(lines, 'package'),
      paths: linesOf(lines, 'path'),
      repositories: linesOf(lines, 'repository'),
      services: linesOf(lines, 'service'),
    };
  };

  installState = (nodeName: string) => {
    const lines = this.cliHelper
      .execSilent(`docker exec ${nodeName} sh -c '${installStateScript}'`)
      .assertSuccess()
      .getStdOutLines();

    return {
      claimedBy: linesOf(lines, 'claim').join(''),
      mongod: linesOf(lines, 'mongod').join(''),
      record: linesOf(lines, 'record').sort(),
    };
  };

  // Type, mode, owner and checksum of the node's keyFile, or nothing when it has none.
  keyFile = (nodeName: string) =>
    this.cliHelper
      .execSilent(
        `docker exec ${nodeName} sh -c 'stat -c "%F %a %u:%g" ${keyFilePath} && sha256sum < ${keyFilePath}'`,
      )
      .getStdOutLines()
      .map((line) => line.trim());

  // The packages added, removed or changed from before to after, apart from those that only gained a newer version,
  // which a rollback keeps since the older one is no longer on the node.
  packageChanges = (nodeName: string, before: string[], after: string[]) => {
    const was = versionsByPackage(before);
    const is = versionsByPackage(after);
    const changed = [...new Set([...was.keys(), ...is.keys()])]
      .sort()
      .filter((name) => String(was.get(name)) !== String(is.get(name)));
    const candidates = changed.flatMap((name) => {
      const [beforeEntry, ...moreBefore] = was.get(name) ?? [];
      const [afterEntry, ...moreAfter] = is.get(name) ?? [];

      if (!beforeEntry || !afterEntry || moreBefore.length > 0 || moreAfter.length > 0) return [];

      const [beforeVersion, ...beforeState] = beforeEntry.split(' ');
      const [afterVersion, ...afterState] = afterEntry.split(' ');

      return String(beforeState) === String(afterState)
        ? [{ after: afterVersion, before: beforeVersion, name }]
        : [];
    });
    const upgraded =
      candidates.length === 0
        ? []
        : this.cliHelper
            .execSilent(`docker exec ${nodeName} sh -c '${newerPackagesScript(candidates)}'`)
            .assertSuccess()
            .getStdOutLines()
            .map((line) => line.trim());

    return changed
      .filter((name) => !upgraded.includes(name))
      .map(
        (name) =>
          `${name}: ${was.get(name)?.join(', ') ?? 'absent'} -> ${is.get(name)?.join(', ') ?? 'absent'}`,
      );
  };

  removeInstall = (nodeName: string) =>
    this.cliHelper.execSilent(`docker exec ${nodeName} sh -c '${removeInstallScript}'`).assertSuccess();

  removeKeyFile = (nodeName: string) =>
    this.cliHelper.execSilent(`docker exec ${nodeName} rm -f ${keyFilePath}`).assertSuccess();

  removeReplicaSet = async (replicaSetName: string, targets: OperationsNode[]) => {
    await this.api.inventoryApi.removeServicesOfReplicationSet(replicaSetName);

    for (const { nodeName } of targets) this.removeInstall(nodeName);

    return await this.operationsApi.forgetServices(targets.map(({ nodeId }) => nodeId));
  };

  runProgress = async (replicaSetName: string, nodeName: string) => {
    const { hosts = [] } = await this.operationsApi.install(replicaSetName);

    return {
      ...this.installState(nodeName),
      steps: Object.fromEntries(
        hosts.flatMap(({ steps = [] }) => steps).map(({ name, status }) => [name, status]),
      ),
    };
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
