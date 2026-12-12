import CliHelper from '@helpers/cli.helper';

// The same as the product's install rollback, plus the log directory; a no-op on a node without the install's marker.
const removeInstallScript = [
  '[ -f /etc/mongod.om-bootstrap ] || exit 0',
  'systemctl disable --now mongod || true',
  'rm -f /etc/mongod.conf /etc/mongod.key',
  'if command -v apt-get >/dev/null; then DEBIAN_FRONTEND=noninteractive apt-get purge -y percona-server-mongodb percona-server-mongodb-server percona-server-mongodb-mongos percona-server-mongodb-tools percona-mongodb-mongosh || true; else dnf remove -y --setopt=clean_requirements_on_remove=True percona-server-mongodb || true; fi',
  'rm -rf /var/lib/mongo /var/log/mongodb /etc/mongod.om-bootstrap',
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
  'find "$dir/alloc" -path "*/run-script/local/script" -type f 2>/dev/null | wc -l',
].join('; ');

export default class OperationsHelper {
  constructor(private readonly cliHelper: CliHelper) {}

  installFootprint = (container: string) =>
    this.cliHelper.execSilent(`docker exec ${container} sh -c '${installFootprintScript}'`).assertSuccess()
      .stdout;

  removeInstall = (container: string) =>
    this.cliHelper.execSilent(`docker exec ${container} sh -c '${removeInstallScript}'`).assertSuccess();

  stepScripts = (container: string) =>
    Number(
      this.cliHelper.execSilent(`docker exec ${container} sh -c '${stepScriptsScript}'`).assertSuccess()
        .stdout,
    );
}
