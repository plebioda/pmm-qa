import { randomUUID } from 'node:crypto';
import pmmTest from '@fixtures/pmmTest';
import { expect, Response } from '@playwright/test';
import { Timeouts } from '@helpers/timeouts';
import {
  pbmHostFactsInstalled,
  pbmHostFactsRemoved,
  pbmInstalledStates,
  pbmOperatingSystems,
  pbmStorageKeyFileModes,
} from '@testdata/operationsBackup';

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
              operationsFleetPage.backupStates.installed,
              { timeout: Timeouts.TEN_SECONDS },
            );
          });

          await pmmTest.step(
            'Verify every member runs PBM from PMM with its connection encrypted',
            async () => {
              expect(
                (await operationsApi.waitForPbmState(clusterId, pbmInstalledStates, 'operations'))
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
                operationsFleetPage.backupStates.installed,
                { timeout: Timeouts.TWO_MINUTES },
              );
              await operationsFleetPage.builders.backupActionsButton(name).click();
              await expect(operationsFleetPage.builders.pbmAction('Uninstall PBM')).toBeVisible();
              await expect(operationsFleetPage.builders.pbmAction('Install PBM')).toBeHidden();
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
                (await operationsApi.waitForPbmState(clusterId, ['not_installed'], ''))
                  .installed_by_operations,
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
        await operationsApi.waitForPbmState(clusterId, pbmInstalledStates, 'operations');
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
            await operationsApi.waitForPbmState(clusterId, pbmInstalledStates, 'operations'),
            `the backup summary of ${name}`,
          ).toMatchObject({ installed_by_operations: true });
        });
      },
    );
  });
});

pmmTest.describe('PBM configuration on a managed replica set', () => {
  pmmTest.afterEach(async ({ operationsAdminApi, operationsPbmStorageCluster }) => {
    await operationsAdminApi.readyForConfigure(operationsPbmStorageCluster);
  });

  pmmTest(
    "PMM-T00035 - Verify an admin changes a cluster's backup storage from Fleet, approves the PBM change and PBM takes it @backup",
    async ({
      operationsApi,
      operationsBackupHelper,
      operationsFleetPage,
      operationsPbmStorageCluster,
      page,
    }) => {
      pmmTest.setTimeout(Timeouts.THIRTY_MINUTES);

      const { clusterId, members, name, storage } = operationsPbmStorageCluster;
      const configureTitle = operationsFleetPage.pbmDialogTitles.configure(name);
      const pathTemplate = `e2e-${Date.now().toString(36)}/{cluster_id}`;
      const keyFiles = members.map(({ container }) =>
        operationsBackupHelper.storageKeyFile(String(container)),
      );

      await page.goto(operationsFleetPage.url);
      await operationsFleetPage.saveBackupSetting(name, 'Path template', pathTemplate);

      await pmmTest.step('Verify the review shows the new prefix and what applying it does', async () => {
        await expect(
          operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply'),
        ).toBeEnabled({
          timeout: Timeouts.TWO_MINUTES,
        });

        const { changes = [] } = await operationsApi.configurePlan(
          (await operationsApi.latestOperation(clusterId, 'pbm.configure')).id,
        );

        expect(changes, `the PBM changes proposed for ${name}`).toHaveLength(1);
        await expect(operationsFleetPage.builders.pbmConfigureDiffCells(configureTitle)).toHaveText([
          operationsFleetPage.configureDiff.prefix,
          JSON.parse(changes[0].old_value),
          pathTemplate.replace('{cluster_id}', clusterId),
        ]);
        await expect(
          operationsFleetPage.builders.pbmDialogText(
            configureTitle,
            operationsFleetPage.pbmTexts.configureImpact.check,
          ),
        ).toBeVisible();
        await expect(
          operationsFleetPage.builders.pbmDialogText(
            configureTitle,
            operationsFleetPage.pbmTexts.configureImpact.location,
          ),
        ).toBeVisible();
      });

      await pmmTest.step('Approve the change and verify every step succeeds', async () => {
        await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply').click();
        await expect(
          operationsFleetPage.builders.pbmDialogText(
            configureTitle,
            operationsFleetPage.pbmTexts.configured(name),
          ),
        ).toBeVisible({ timeout: Timeouts.FIVE_MINUTES });
        await expect(
          operationsFleetPage.builders.pbmDialogText(
            configureTitle,
            operationsFleetPage.pbmTexts.configureStepsDone,
          ),
        ).toBeVisible();

        for (const step of operationsFleetPage.configureSteps) {
          await expect(
            operationsFleetPage.builders.pbmConfigureStep(
              configureTitle,
              step,
              operationsFleetPage.stepStatuses.succeeded,
            ),
          ).toBeVisible();
        }
      });

      await pmmTest.step('Verify the Backup column, the settings and the key files', async () => {
        await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Close').click();
        await expect(operationsFleetPage.builders.backupState(name)).toHaveText(
          operationsFleetPage.backupStates.configured,
        );
        await expect(operationsFleetPage.builders.configureState(name)).toBeHidden({
          timeout: Timeouts.ONE_MINUTE,
        });
        expect(
          (await operationsApi.backupStorage(clusterId)).storage,
          `the backup storage of ${name}`,
        ).toEqual({
          ...storage,
          path_template: pathTemplate,
        });
        expect(
          members.map(({ container }) => operationsBackupHelper.storageKeyFile(String(container))),
          'the storage key files',
        ).toEqual(keyFiles);
      });
    },
  );

  pmmTest(
    'PMM-T00036 - Verify cancelling a proposed backup storage change leaves the settings and PBM as they were @backup',
    async ({ operationsApi, operationsFleetPage, operationsPbmStorageCluster, page }) => {
      const { clusterId, name, storage } = operationsPbmStorageCluster;
      const configureTitle = operationsFleetPage.pbmDialogTitles.configure(name);
      const settingsTitle = operationsFleetPage.pbmDialogTitles.settings(name);

      await page.goto(operationsFleetPage.url);
      await operationsFleetPage.saveBackupSetting(
        name,
        'Path template',
        `e2e-${Date.now().toString(36)}/{cluster_id}`,
      );

      await pmmTest.step(
        'Cancel the change from its review and verify the settings are unchanged',
        async () => {
          await expect(
            operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply'),
          ).toBeEnabled({
            timeout: Timeouts.TWO_MINUTES,
          });
          await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Cancel change').click();
          await expect(operationsFleetPage.builders.pbmStorageCaption(settingsTitle)).toHaveText(
            operationsFleetPage.backupSettingsTexts.setOnCluster,
          );
          await expect(
            operationsFleetPage.builders.pbmDialogInput(settingsTitle, 'Path template'),
          ).toHaveValue(storage.path_template ?? '');
          await operationsFleetPage.builders.pbmDialogButton(settingsTitle, 'Close').click();
          await expect(operationsFleetPage.builders.configureState(name)).toBeHidden({
            timeout: Timeouts.ONE_MINUTE,
          });
        },
      );

      expect(
        (await operationsApi.latestOperation(clusterId, 'pbm.configure')).status,
        `the PBM configure cancelled on ${name}`,
      ).toEqual('cancelled');
      expect((await operationsApi.backupStorage(clusterId)).storage, `the backup storage of ${name}`).toEqual(
        storage,
      );
    },
  );

  pmmTest(
    'PMM-T00037 - Verify approving a PBM change whose member check is over five minutes old returns it to checking and approves it after a fresh check @backup @slow',
    async ({ operationsFleetPage, operationsPbmStorageCluster, page }) => {
      pmmTest.setTimeout(Timeouts.THIRTY_MINUTES);

      const { name } = operationsPbmStorageCluster;
      const configureTitle = operationsFleetPage.pbmDialogTitles.configure(name);

      await page.goto(operationsFleetPage.url);
      await operationsFleetPage.openPbmAction(name, 'Configure PBM');
      await expect(
        operationsFleetPage.builders.pbmDialogText(
          configureTitle,
          operationsFleetPage.pbmTexts.configureNoChange,
        ),
      ).toBeVisible({ timeout: Timeouts.TWO_MINUTES });

      const awaitingSince = Date.now();

      await expect
        .poll(() => Date.now() - awaitingSince, {
          intervals: [Timeouts.TEN_SECONDS],
          message: `the member check of the PBM change on ${name} is over five minutes old`,
          timeout: Timeouts.TEN_MINUTES,
        })
        .toBeGreaterThan(Timeouts.FIVE_MINUTES + Timeouts.THIRTY_SECONDS);

      await pmmTest.step('Approve the change and verify it returns to checking', async () => {
        await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply').click();
        await expect(
          operationsFleetPage.builders.pbmDialogText(
            configureTitle,
            operationsFleetPage.pbmTexts.configureChecking,
          ),
        ).toBeVisible();
        await expect(
          operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply'),
        ).toBeHidden();
        await expect(
          operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Cancel change'),
        ).toBeVisible();
      });

      await pmmTest.step('Approve the change after the fresh check', async () => {
        await expect(
          operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply'),
        ).toBeEnabled({
          timeout: Timeouts.TWO_MINUTES,
        });
        await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply').click();
        await expect(
          operationsFleetPage.builders.pbmDialogText(
            configureTitle,
            operationsFleetPage.pbmTexts.configured(name),
          ),
        ).toBeVisible({ timeout: Timeouts.FIVE_MINUTES });
      });
    },
  );

  pmmTest(
    'PMM-T00038 - Verify a PBM change to a missing bucket fails with a storage error and applies once the bucket is fixed @backup',
    async ({ operationsApi, operationsFleetPage, operationsPbmStorageCluster, page }) => {
      const { clusterId, name, storage } = operationsPbmStorageCluster;
      const configureTitle = operationsFleetPage.pbmDialogTitles.configure(name);
      const settingsTitle = operationsFleetPage.pbmDialogTitles.settings(name);
      const bucket = String(storage.s3?.bucket);
      const missingBucket = `${bucket}-missing-${Date.now().toString(36)}`;
      const operationId = await operationsApi.saveBackupStorage(
        { ...storage, s3: { ...storage.s3, bucket: missingBucket } },
        clusterId,
      );

      await operationsApi.waitForOperation(operationId, ['awaiting_confirmation'], Timeouts.FIVE_MINUTES);

      await pmmTest.step(
        'Approve the change to the missing bucket and verify it fails on the storage',
        async () => {
          await page.goto(operationsFleetPage.url);
          await expect(operationsFleetPage.builders.configureState(name)).toHaveText(
            operationsFleetPage.configureStates.awaiting,
          );
          await operationsFleetPage.openPbmAction(name, 'Show PBM configuration');
          await expect(operationsFleetPage.builders.pbmConfigureDiffCells(configureTitle)).toHaveText([
            operationsFleetPage.configureDiff.bucket,
            bucket,
            missingBucket,
          ]);
          await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply').click();
          await expect(operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Resume')).toBeVisible({
            timeout: Timeouts.FIVE_MINUTES,
          });
          await expect(operationsFleetPage.builders.pbmDialogAlert(configureTitle)).toContainText(
            operationsFleetPage.pbmTexts.configureApprovedNotFinished,
          );
          await expect(operationsFleetPage.builders.pbmDialogFailureCause(configureTitle)).toHaveText(
            operationsFleetPage.pbmTexts.storageUnreachable,
          );
          await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Close').click();
          await expect(operationsFleetPage.builders.configureState(name)).toHaveText(
            operationsFleetPage.configureStates.storageError,
          );
        },
      );

      await pmmTest.step('Abandon the configure and verify the settings wait to be applied', async () => {
        await operationsFleetPage.openPbmAction(name, 'Resume PBM configuration');
        await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Abandon').click();
        await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Confirm abandon').click();
        await expect(operationsFleetPage.builders.pbmDialogAlert(configureTitle)).toHaveText(
          operationsFleetPage.pbmTexts.configureAbandoned,
        );
        await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Close').click();
        await expect(operationsFleetPage.builders.configureState(name)).toHaveText(
          operationsFleetPage.configureStates.pendingApply,
          { timeout: Timeouts.ONE_MINUTE },
        );
      });

      await pmmTest.step('Put the bucket back in the backup settings and apply them', async () => {
        await operationsFleetPage.builders.backupSettingsButton(name).click();
        await expect(
          operationsFleetPage.builders.pbmDialogNotice(
            settingsTitle,
            operationsFleetPage.configureNotices.pendingApply,
          ),
        ).toBeVisible();
        await operationsFleetPage.builders.pbmDialogInput(settingsTitle, 'Bucket').fill(bucket);
        await operationsFleetPage.builders.pbmDialogButton(settingsTitle, 'Save').click();
        await expect(
          operationsFleetPage.builders.pbmDialogText(
            configureTitle,
            operationsFleetPage.pbmTexts.configureNoChange,
          ),
        ).toBeVisible({ timeout: Timeouts.TWO_MINUTES });
        await operationsApi.confirmOperation(
          (await operationsApi.latestOperation(clusterId, 'pbm.configure')).id,
          Timeouts.FIVE_MINUTES,
        );
        await operationsApi.waitForConfigureState(clusterId, 'applied');
      });

      await pmmTest.step('Verify Fleet shows the cluster configured with no configure open', async () => {
        await page.goto(operationsFleetPage.url);
        await expect(operationsFleetPage.builders.backupState(name)).toHaveText(
          operationsFleetPage.backupStates.configured,
        );
        await expect(operationsFleetPage.builders.configureState(name)).toBeHidden();
      });
    },
  );

  pmmTest.describe('with a storage key file open to more than root', () => {
    pmmTest.afterEach(
      async ({
        operationsAdminApi,
        operationsBackupHelper,
        operationsPbmStorageCluster: { clusterId, members },
      }) => {
        operationsBackupHelper.setStorageKeyFileMode(
          String(members.at(-1)?.container),
          pbmStorageKeyFileModes.rootOnly,
        );
        await operationsAdminApi.recheckFailedConfigure(clusterId);
      },
    );

    pmmTest(
      'PMM-T00039 - Verify a storage key file open to more than root fails the PBM configure check and the configure finishes on resume once it is fixed @backup @slow',
      async ({
        operationsApi,
        operationsBackupHelper,
        operationsFleetPage,
        operationsPbmStorageCluster,
        page,
      }) => {
        pmmTest.setTimeout(Timeouts.THIRTY_MINUTES);

        const { clusterId, members, name } = operationsPbmStorageCluster;
        const { container, host } = members[members.length - 1];
        const configureTitle = operationsFleetPage.pbmDialogTitles.configure(name);
        const keyFile = operationsBackupHelper.storageKeyFile(String(container));

        await expect
          .poll(async () => Date.now() - (await operationsApi.lastConfigureCheck(clusterId)), {
            intervals: [Timeouts.TEN_SECONDS],
            message: `the last PBM configure check on ${name} is over five minutes old`,
            timeout: Timeouts.TEN_MINUTES,
          })
          .toBeGreaterThan(Timeouts.FIVE_MINUTES + Timeouts.THIRTY_SECONDS);

        await pmmTest.step(
          'Open the key file to its group and verify the configure check fails on it',
          async () => {
            operationsBackupHelper.setStorageKeyFileMode(
              String(container),
              pbmStorageKeyFileModes.readableByGroup,
            );
            await page.goto(operationsFleetPage.url);
            await operationsFleetPage.openPbmAction(name, 'Configure PBM');
            await expect(operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Resume')).toBeVisible({
              timeout: Timeouts.TWO_MINUTES,
            });
            await expect(operationsFleetPage.builders.pbmDialogAlert(configureTitle)).toContainText(
              operationsFleetPage.pbmTexts.configureNotFinished,
            );
            await expect(operationsFleetPage.builders.pbmDialogFailureCause(configureTitle)).toHaveText(
              operationsFleetPage.pbmTexts.keyFileTooOpen(host),
            );
            await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Close').click();
            await expect(operationsFleetPage.builders.configureState(name)).toHaveText(
              operationsFleetPage.configureStates.checkFailed,
            );
          },
        );

        await pmmTest.step('Restore the key file and resume the configure', async () => {
          operationsBackupHelper.setStorageKeyFileMode(String(container), pbmStorageKeyFileModes.rootOnly);
          expect(
            operationsBackupHelper.storageKeyFile(String(container)),
            `the storage key file on ${host}`,
          ).toEqual(keyFile);
          await operationsFleetPage.openPbmAction(name, 'Resume PBM configuration');
          await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Resume').click();
          await expect(
            operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply'),
          ).toBeEnabled({ timeout: Timeouts.TWO_MINUTES });
          await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply').click();
          await expect(
            operationsFleetPage.builders.pbmDialogText(
              configureTitle,
              operationsFleetPage.pbmTexts.configured(name),
            ),
          ).toBeVisible({ timeout: Timeouts.FIVE_MINUTES });
        });
      },
    );
  });

  pmmTest(
    'PMM-T00040 - Verify a PBM configure awaiting approval refuses another storage change and blocks releasing or uninstalling the cluster @backup',
    async ({ operationsApi, operationsFleetPage, operationsPbmStorageCluster, page }) => {
      const { clusterId, name, storage } = operationsPbmStorageCluster;
      const configureTitle = operationsFleetPage.pbmDialogTitles.configure(name);
      const settingsTitle = operationsFleetPage.pbmDialogTitles.settings(name);
      const operationId = await operationsApi.configurePbm(clusterId);
      const busy = `cluster ${clusterId} is busy with pbm.configure operation ${operationId}`;

      await operationsApi.waitForOperation(operationId, ['awaiting_confirmation'], Timeouts.FIVE_MINUTES);
      expect(await operationsApi.configurePbm(clusterId), `configuring PBM on ${name} again`).toEqual(
        operationId,
      );

      await pmmTest.step(
        'Verify releasing, uninstalling and PBM installs or removals are refused',
        async () => {
          for (const action of ['release', 'uninstall', 'installPbm', 'uninstallPbm'] as const) {
            expect(
              await operationsApi.clusterCall(clusterId, action),
              `${action} ${name} while a PBM configure awaits approval`,
            ).toEqual({ message: busy, operationId: '', status: 400 });
          }
        },
      );

      await pmmTest.step(
        'Verify the backup settings refuse another change and cancel the open one',
        async () => {
          await page.goto(operationsFleetPage.url);
          await operationsFleetPage.saveBackupSetting(
            name,
            'Path template',
            `e2e-${Date.now().toString(36)}/{cluster_id}`,
          );
          await expect(operationsFleetPage.builders.pbmDialogError(settingsTitle)).toContainText(
            operationsFleetPage.backupSettingsTexts.saveRefused(busy),
          );
          await expect(operationsFleetPage.builders.pbmDialogButton(settingsTitle, 'Review')).toBeVisible();
          await operationsFleetPage.builders.pbmDialogButton(settingsTitle, 'Show the operation').click();
          await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Cancel change').click();
          await expect(
            operationsFleetPage.builders.pbmDialogInput(settingsTitle, 'Path template'),
          ).toHaveValue(storage.path_template ?? '');
        },
      );

      expect(
        (await operationsApi.operation(operationId)).operation.status,
        `the PBM configure ${operationId} on ${name}`,
      ).toEqual('cancelled');
    },
  );

  pmmTest.describe('that inherits the global storage', () => {
    pmmTest.use({ operationsPbmStorageScope: 'global' });

    pmmTest(
      'PMM-T00042 - Verify a global storage change makes a PBM change proposed on an inheriting cluster stale and blocks its approval @backup',
      async ({ operationsApi, operationsFleetPage, operationsPbmStorageCluster, page }) => {
        const { clusterId, name, storage } = operationsPbmStorageCluster;
        const configureTitle = operationsFleetPage.pbmDialogTitles.configure(name);
        const operationId = await operationsApi.configurePbm(clusterId);

        await operationsApi.waitForOperation(operationId, ['awaiting_confirmation'], Timeouts.FIVE_MINUTES);
        await operationsApi.saveBackupStorage({
          ...storage,
          path_template: `e2e-${Date.now().toString(36)}/{cluster_id}`,
        });

        await pmmTest.step('Verify the review says the change is stale and cannot be approved', async () => {
          await page.goto(operationsFleetPage.url);
          await operationsFleetPage.openPbmAction(name, 'Show PBM configuration');
          await expect(
            operationsFleetPage.builders.pbmDialogText(
              configureTitle,
              operationsFleetPage.pbmTexts.configureStale,
            ),
          ).toBeVisible();
          await expect(
            operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Approve and apply'),
          ).toBeDisabled();
          await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Cancel change').click();
          await expect(operationsFleetPage.builders.pbmDialog(configureTitle)).toBeHidden();
        });

        expect(
          (await operationsApi.operation(operationId)).operation.status,
          `the PBM configure ${operationId} on ${name}`,
        ).toEqual('cancelled');
      },
    );
  });

  pmmTest.describe('with storage keys typed into PMM', () => {
    pmmTest.use({ operationsPbmTypedKeys: true });

    pmmTest(
      'PMM-T00043 - Verify storage keys typed into PMM reach the review only as their state and no answer carries them @backup',
      async ({ operationsApi, operationsFleetPage, operationsPbmStorageCluster, page }) => {
        const { clusterId, name } = operationsPbmStorageCluster;
        const configureTitle = operationsFleetPage.pbmDialogTitles.configure(name);
        const settingsTitle = operationsFleetPage.pbmDialogTitles.settings(name);
        const keys = {
          accessKeyId: `E2E${Date.now().toString(36).toUpperCase()}`,
          secretAccessKey: randomUUID(),
        };
        const responses: Response[] = [];

        page.on('response', (response) => responses.push(response));

        await pmmTest.step(
          'Save typed keys for the storage and cancel the change from its review',
          async () => {
            await page.goto(operationsFleetPage.url);
            await operationsFleetPage.builders.backupSettingsButton(name).click();
            await operationsFleetPage.builders
              .pbmDialogRadio(settingsTitle, operationsFleetPage.backupSettingsTexts.typedKeys)
              .check();
            await operationsFleetPage.builders
              .pbmDialogInput(settingsTitle, 'Access key ID')
              .fill(keys.accessKeyId);
            await operationsFleetPage.builders
              .pbmDialogInput(settingsTitle, 'Secret access key')
              .fill(keys.secretAccessKey);
            await operationsFleetPage.builders.pbmDialogButton(settingsTitle, 'Save').click();
            await expect(operationsFleetPage.builders.pbmConfigureDiffCells(configureTitle)).toHaveText(
              [operationsFleetPage.configureDiff.storageKeys, operationsFleetPage.configureDiff.keysSet],
              { timeout: Timeouts.TWO_MINUTES },
            );
            await operationsFleetPage.builders.pbmDialogButton(configureTitle, 'Cancel change').click();
            await expect(operationsFleetPage.builders.pbmStorageCaption(settingsTitle)).toBeVisible();
          },
        );

        const operationId = (await operationsApi.latestOperation(clusterId, 'pbm.configure')).id;
        const answers = [
          ...(await Promise.all(
            responses
              .filter((response) => response.request().resourceType() === 'fetch')
              .map(async (response) => await response.text()),
          )),
          JSON.stringify(await operationsApi.configurePlan(operationId)),
          JSON.stringify(await operationsApi.operation(operationId)),
          JSON.stringify(await operationsApi.backupStorage(clusterId)),
        ];

        expect(
          answers.filter(
            (answer) => answer.includes(keys.accessKeyId) || answer.includes(keys.secretAccessKey),
          ),
          'answers carrying a typed key',
        ).toEqual([]);
      },
    );
  });
});

for (const role of ['Viewer', 'Editor'] as const) {
  pmmTest.describe(`PBM configuration as ${role}`, () => {
    const user = {
      password: `${role}-pw-12345`,
      username: `operations-backup-configure-${role.toLowerCase()}`,
    };

    pmmTest.beforeEach(async ({ grafanaHelper }) => {
      const { id } = await grafanaHelper.findOrCreateUser(user.username, user.password);

      await grafanaHelper.setRole(id, role);
      await grafanaHelper.authorizeSession(user.username, user.password);
    });

    pmmTest.afterEach(async ({ grafanaHelper, operationsAdminApi, operationsPbmStorageCluster }) => {
      for (const { id } of (await grafanaHelper.listUsers()).users.filter(
        ({ login }) => login === user.username,
      )) {
        expect((await grafanaHelper.deleteUser(id)).status(), `Delete user ${user.username}`).toEqual(200);
      }

      await operationsAdminApi.readyForConfigure(operationsPbmStorageCluster);
    });

    pmmTest(
      `PMM-T00041 - Verify a role below Admin sees a PBM configure awaiting approval but cannot review, approve or start one @backup | ${role}`,
      async ({
        operationsAdminApi,
        operationsApi,
        operationsFleetPage,
        operationsPbmStorageCluster,
        page,
      }) => {
        const { clusterId, name } = operationsPbmStorageCluster;
        const settingsTitle = operationsFleetPage.pbmDialogTitles.settings(name);
        const operationId = await operationsAdminApi.configurePbm(clusterId);

        await operationsAdminApi.waitForOperation(
          operationId,
          ['awaiting_confirmation'],
          Timeouts.FIVE_MINUTES,
        );

        await pmmTest.step('Verify Fleet shows the configure state and no backup action', async () => {
          await page.goto(operationsFleetPage.url);
          await expect(operationsFleetPage.builders.configureState(name)).toHaveText(
            operationsFleetPage.configureStates.awaiting,
            { timeout: Timeouts.THIRTY_SECONDS },
          );
          await expect(operationsFleetPage.builders.backupActionsButton(name)).toBeHidden();
        });

        await pmmTest.step('Verify the backup settings read only, with nothing to review', async () => {
          await operationsFleetPage.builders.backupSettingsButton(name).click();
          await expect(
            operationsFleetPage.builders.pbmDialogNotice(
              settingsTitle,
              operationsFleetPage.configureNotices.awaiting,
            ),
          ).toBeVisible();
          await expect(
            operationsFleetPage.builders.pbmDialogText(
              settingsTitle,
              operationsFleetPage.backupSettingsTexts.readOnlyStorage,
            ),
          ).toBeVisible();
          await expect(operationsFleetPage.builders.pbmDialogButton(settingsTitle, 'Review')).toBeHidden();
          await expect(operationsFleetPage.builders.pbmDialogButton(settingsTitle, 'Save')).toBeHidden();
        });

        expect(
          await operationsApi.adminOnlyConfigureCallStatuses(clusterId, operationId),
          `what PMM answers the PBM configure calls of a user with the ${role} role`,
        ).toEqual({
          'configure PBM': 403,
          'read the change': 403,
          'save the storage': 403,
        });
      },
    );
  });
}
