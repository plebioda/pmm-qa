import pmmTest from '@fixtures/pmmTest';
import { expect } from '@playwright/test';
import { Timeouts } from '@helpers/timeouts';
import { pbmHostFactsInstalled, pbmHostFactsRemoved, pbmOperatingSystems } from '@testdata/operationsBackup';

pmmTest.beforeEach(async ({ grafanaHelper }) => {
  await grafanaHelper.authorizeSession();
});

pmmTest(
  'PMM-T00032 - Verify Operations offers no PBM install on a replica set it does not manage @backup',
  async ({ operationsFleetPage, operationsMonitoredCluster, page }) => {
    const { name } = operationsMonitoredCluster;

    await page.goto(operationsFleetPage.url);
    await expect(
      operationsFleetPage.builders.clusterCell(
        name,
        operationsFleetPage.clusterTypeLabels.replicaset,
        operationsFleetPage.notManagedBackup,
      ),
    ).toBeVisible();
    await expect(operationsFleetPage.builders.backupActionsButton(name)).toBeHidden();
  },
);

for (const role of ['Viewer', 'Editor'] as const) {
  pmmTest.describe(`PBM as ${role}`, () => {
    const user = { password: `${role}-pw-12345`, username: `operations-backup-${role.toLowerCase()}` };

    pmmTest.beforeEach(async ({ grafanaHelper }) => {
      const { id } = await grafanaHelper.findOrCreateUser(user.username, user.password);

      await grafanaHelper.setRole(id, role);
      await grafanaHelper.authorizeSession(user.username, user.password);
    });

    pmmTest.afterEach(async ({ grafanaHelper }) => {
      for (const { id } of (await grafanaHelper.listUsers()).users.filter(
        ({ login }) => login === user.username,
      )) {
        expect((await grafanaHelper.deleteUser(id)).status(), `Delete user ${user.username}`).toEqual(200);
      }
    });

    pmmTest(
      `PMM-T00033 - Verify a role below Admin sees the backup state but cannot install or uninstall PBM @backup | ${role}`,
      async ({ operationsApi, operationsFleetPage, operationsPbmCluster, page }) => {
        const { name } = operationsPbmCluster;

        await page.goto(operationsFleetPage.url);
        await expect(operationsFleetPage.builders.backupState(name)).toHaveText(
          operationsFleetPage.backupStates.noAgent,
          { timeout: Timeouts.THIRTY_SECONDS },
        );
        await expect(operationsFleetPage.builders.backupActionsButton(name)).toBeHidden();
        expect(
          await operationsApi.adminOnlyPbmCallStatuses(),
          `what PMM answers a ${role}'s PBM calls`,
        ).toEqual({
          'install PBM': 403,
          'uninstall PBM': 403,
        });
      },
    );
  });
}

pmmTest.describe('PBM on a managed replica set', () => {
  pmmTest.afterEach(async ({ operationsApi, operationsPbmCluster }) => {
    await operationsApi.settleCluster(operationsPbmCluster.clusterId);
  });

  for (const os of pbmOperatingSystems) {
    pmmTest.describe(`on ${os}`, () => {
      pmmTest.use({ operationsPbmClusterOs: os });

      pmmTest(
        `PMM-T00030 - Verify PBM installs from the Fleet backup menu, uninstalls leaving nothing behind and installs again @backup | ${os}`,
        async ({
          operationsApi,
          operationsBackupHelper,
          operationsFleetPage,
          operationsPbmCluster,
          page,
        }) => {
          pmmTest.setTimeout(Timeouts.THIRTY_MINUTES);

          const { clusterId, members, name } = operationsPbmCluster;
          const installTitle = operationsFleetPage.pbmDialogTitles.install(name);
          const uninstallTitle = operationsFleetPage.pbmDialogTitles.uninstall(name);

          await page.goto(operationsFleetPage.url);
          await expect(operationsFleetPage.builders.backupState(name)).toHaveText(
            operationsFleetPage.backupStates.noAgent,
            { timeout: Timeouts.THIRTY_SECONDS },
          );

          await pmmTest.step('Install PBM from the backup menu', async () => {
            await operationsFleetPage.openPbmAction(name, 'Install PBM');
            await expect(
              operationsFleetPage.builders.pbmDialogText(
                installTitle,
                operationsFleetPage.pbmTexts.install(name),
              ),
            ).toBeVisible();
            await expect(operationsFleetPage.builders.pbmDialogAlert(installTitle)).toHaveText(
              operationsFleetPage.pbmTexts.installNotice,
            );
            await operationsFleetPage.builders.pbmDialogButton(installTitle, 'Install PBM').click();
            await expect(
              operationsFleetPage.builders.pbmDialogText(
                installTitle,
                operationsFleetPage.pbmTexts.installing,
              ),
            ).toBeVisible({ timeout: Timeouts.FIVE_MINUTES });
            await expect(operationsFleetPage.builders.pbmDialogAlert(installTitle)).toHaveText(
              operationsFleetPage.pbmTexts.installed(name),
              { timeout: Timeouts.TEN_MINUTES },
            );
            await operationsFleetPage.builders.pbmDialogButton(installTitle, 'Close').click();
          });

          await pmmTest.step('Verify the Backup column reads the install as soon as it ends', async () => {
            await expect(operationsFleetPage.builders.backupState(name)).toHaveText(
              operationsFleetPage.backupStates.notConfigured,
              { timeout: Timeouts.TEN_SECONDS },
            );
          });

          await pmmTest.step(
            'Verify every member runs PBM from PMM with its connection encrypted',
            async () => {
              expect(
                (await operationsApi.waitForPbmState(clusterId, 'not_configured', 'operations'))
                  .installed_by_operations,
                `PMM installed the PBM on ${name}`,
              ).toBe(true);
              await expect
                .poll(async () => await operationsApi.pbmMembers(clusterId), {
                  intervals: [Timeouts.FIVE_SECONDS],
                  message: `the PBM members of ${name}`,
                  timeout: Timeouts.TWO_MINUTES,
                })
                .toEqual(
                  members.map(({ host }) => ({
                    connectionForm: 'encrypted',
                    host,
                    installed: true,
                    unit: 'active',
                  })),
                );
              await expect(operationsFleetPage.builders.backupState(name)).toHaveText(
                operationsFleetPage.backupStates.notConfigured,
                { timeout: Timeouts.TWO_MINUTES },
              );
              await operationsFleetPage.builders.backupActionsButton(name).click();
              await expect(operationsFleetPage.elements.backupMenuItems).toHaveText(['Uninstall PBM']);
              await page.keyboard.press('Escape');
            },
          );

          await pmmTest.step(
            'Verify no member keeps the PBM connection outside its credential',
            async (step) => {
              step.skip(
                members.some(({ container }) => !container),
                'Reads each member with docker exec, so every member must be a container on this host',
              );

              for (const { container, host } of members) {
                expect(operationsBackupHelper.pbmHostFacts(String(container)), `PBM on ${host}`).toEqual(
                  pbmHostFactsInstalled,
                );
              }
            },
          );

          await pmmTest.step('Uninstall PBM from the backup menu', async () => {
            await operationsFleetPage.openPbmAction(name, 'Uninstall PBM');
            await expect(
              operationsFleetPage.builders.pbmDialogButton(uninstallTitle, 'Uninstall PBM'),
            ).toBeVisible({
              timeout: Timeouts.FIVE_MINUTES,
            });
            await expect(
              operationsFleetPage.builders.pbmDialogText(
                uninstallTitle,
                operationsFleetPage.pbmTexts.uninstall(name),
              ),
            ).toBeVisible();
            await expect(operationsFleetPage.builders.pbmDialogAlert(uninstallTitle)).toHaveText(
              operationsFleetPage.pbmTexts.uninstallNotice(name),
            );
            await operationsFleetPage.builders.pbmDialogButton(uninstallTitle, 'Uninstall PBM').click();
            await expect(operationsFleetPage.builders.pbmDialogAlert(uninstallTitle)).toHaveText(
              operationsFleetPage.pbmTexts.removed(name),
              { timeout: Timeouts.TEN_MINUTES },
            );
            await operationsFleetPage.builders.pbmDialogButton(uninstallTitle, 'Close').click();
          });

          await pmmTest.step('Verify the Backup column reads the removal as soon as it ends', async () => {
            await expect(operationsFleetPage.builders.backupState(name)).toHaveText(
              operationsFleetPage.backupStates.noAgent,
              { timeout: Timeouts.TEN_SECONDS },
            );
          });

          await pmmTest.step(
            'Verify the cluster reads no PBM agent and nothing is left on the members',
            async (step) => {
              expect(
                (await operationsApi.waitForPbmState(clusterId, 'not_installed', '')).installed_by_operations,
                `PMM installed the PBM on ${name}`,
              ).toBe(false);
              await expect(operationsFleetPage.builders.backupState(name)).toHaveText(
                operationsFleetPage.backupStates.noAgent,
                { timeout: Timeouts.TWO_MINUTES },
              );
              step.skip(
                members.some(({ container }) => !container),
                'Reads each member with docker exec, so every member must be a container on this host',
              );

              for (const { container, host } of members) {
                expect(
                  operationsBackupHelper.pbmHostFacts(String(container)),
                  `PBM on ${host}`,
                ).toMatchObject(pbmHostFactsRemoved);
              }
            },
          );

          await pmmTest.step('Install PBM again and verify it passes its check', async () => {
            await operationsFleetPage.openPbmAction(name, 'Install PBM');
            await operationsFleetPage.builders.pbmDialogButton(installTitle, 'Install PBM').click();
            await expect(operationsFleetPage.builders.pbmDialogAlert(installTitle)).toHaveText(
              operationsFleetPage.pbmTexts.installed(name),
              { timeout: Timeouts.TEN_MINUTES },
            );
            expect(
              await operationsApi.stepStatuses(
                (await operationsApi.latestOperation(clusterId, 'pbm.install')).id,
                'pbm_verify',
              ),
              `the PBM check of the second install on ${name}`,
            ).toEqual(['succeeded']);
          });
        },
      );
    });
  }

  pmmTest(
    'PMM-T00031 - Verify a PBM install in progress is the one open operation and blocks releasing or uninstalling the cluster @backup',
    async ({ operationsApi, operationsFleetPage, operationsNodesPage, operationsPbmCluster, page }) => {
      pmmTest.setTimeout(Timeouts.THIRTY_MINUTES);

      const { clusterId, members, name } = operationsPbmCluster;
      const installTitle = operationsFleetPage.pbmDialogTitles.install(name);
      const operationId = await operationsApi.installPbm(clusterId);

      await operationsApi.waitForOperation(operationId, ['running'], Timeouts.FIVE_MINUTES);
      expect(
        await operationsApi.installPbm(clusterId),
        `installing again on ${name} while PBM installs`,
      ).toEqual(operationId);

      await pmmTest.step('Verify releasing and uninstalling the cluster are refused', async () => {
        for (const action of ['release', 'uninstall'] as const) {
          expect(
            await operationsApi.clusterCall(clusterId, action),
            `${action} ${name} while PBM installs`,
          ).toEqual({
            message: `cluster ${clusterId} is busy with pbm.install operation ${operationId}`,
            operationId: '',
            status: 400,
          });
        }
      });

      await pmmTest.step('Verify Fleet offers only to show the running install', async () => {
        await page.goto(operationsFleetPage.url);
        await operationsFleetPage.builders.backupActionsButton(name).click();
        await expect(operationsFleetPage.elements.backupMenuItems).toHaveText(['Show PBM install']);
        await operationsFleetPage.builders.pbmAction('Show PBM install').click();
        await expect(
          operationsFleetPage.builders.pbmDialogText(installTitle, operationsFleetPage.pbmTexts.installing),
        ).toBeVisible();
      });

      await pmmTest.step('Verify Nodes disables releasing and uninstalling the cluster', async () => {
        await page.goto(operationsNodesPage.url);
        await operationsNodesPage.builders.moreActionsButton(members[0].host).click();
        await expect(operationsNodesPage.builders.clusterAction('Stop managing', name)).toBeDisabled();
        await expect(operationsNodesPage.builders.clusterAction('Uninstall', name)).toBeDisabled();
      });

      await pmmTest.step('Verify the install succeeds and PMM refuses to install again', async () => {
        await operationsApi.waitForOperation(operationId, ['succeeded'], Timeouts.TEN_MINUTES);
        await operationsApi.waitForPbmState(clusterId, 'not_configured', 'operations');
        expect(
          await operationsApi.clusterCall(clusterId, 'installPbm'),
          `install PBM on ${name} again`,
        ).toEqual({
          message: `PMM already installed Percona Backup for MongoDB on cluster ${clusterId}; uninstall it before installing again`,
          operationId: '',
          status: 400,
        });
      });
    },
  );

  pmmTest.describe('with a member pmm-agent down', () => {
    pmmTest.afterEach(async ({ operationsBackupHelper, operationsPbmContainerCluster }) => {
      operationsBackupHelper.startPmmAgents(operationsPbmContainerCluster);
    });

    pmmTest(
      'PMM-T00034 - Verify a PBM install fails on a member whose pmm-agent is down and finishes on resume @backup @slow',
      async ({
        operationsApi,
        operationsBackupHelper,
        operationsFleetPage,
        operationsPbmContainerCluster,
        page,
      }) => {
        pmmTest.setTimeout(Timeouts.THIRTY_MINUTES);

        const { clusterId, members, name } = operationsPbmContainerCluster;
        const { container, host } = members[members.length - 1];
        const installTitle = operationsFleetPage.pbmDialogTitles.install(name);
        const operationId = await operationsApi.installPbm(clusterId);

        await pmmTest.step('Stop the pmm-agent of the member PMM installs on last', async () => {
          await expect
            .poll(async () => await operationsApi.stepStatuses(operationId, 'create_pbm_user'), {
              intervals: [Timeouts.TWO_SECONDS],
              message: `PMM created the PBM user on ${name}`,
              timeout: Timeouts.FIVE_MINUTES,
            })
            .toEqual(['succeeded']);
          operationsBackupHelper.stopPmmAgent(String(container));
          await operationsApi.waitForAgentConnected(host, false);
        });

        await pmmTest.step('Verify the install fails on that member and offers to resume', async () => {
          await operationsApi.waitForOperation(operationId, ['failed'], Timeouts.FIFTEEN_MINUTES);
          await page.goto(operationsFleetPage.url);
          await operationsFleetPage.openPbmAction(name, 'Resume PBM install');
          await expect(operationsFleetPage.builders.pbmDialogAlert(installTitle)).toContainText(
            operationsFleetPage.pbmTexts.installNotFinished,
          );
          await expect(operationsFleetPage.builders.pbmDialogFailureCause(installTitle)).toHaveText(
            operationsFleetPage.pbmTexts.failedOn(host, operationsFleetPage.pbmTexts.agentNotConnected),
          );
          await expect(operationsFleetPage.builders.pbmDialogButton(installTitle, 'Resume')).toBeEnabled();
        });

        await pmmTest.step('Start the pmm-agent and resume the install', async () => {
          operationsBackupHelper.startPmmAgent(String(container));
          await operationsApi.waitForAgentConnected(host, true);
          await operationsFleetPage.builders.pbmDialogButton(installTitle, 'Resume').click();
          await expect(operationsFleetPage.builders.pbmDialogAlert(installTitle)).toHaveText(
            operationsFleetPage.pbmTexts.installed(name),
            { timeout: Timeouts.TEN_MINUTES },
          );
          expect(
            await operationsApi.waitForPbmState(clusterId, 'not_configured', 'operations'),
            `the backup summary of ${name}`,
          ).toMatchObject({ installed_by_operations: true });
        });
      },
    );
  });
});
