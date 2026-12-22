import { PbmHostFacts } from '@helpers/operationsBackup.helper';

export const pbmOperatingSystems = ['ubuntu', 'rocky'];

export const pbmHostFactsInstalled: PbmHostFacts = {
  agentCredential: 'present',
  credential: 'root 600',
  credentialDirectory: 'root 700',
  dropIn: '1',
  package: 'installed',
  secretFiles: '0',
  unit: 'active',
};

export const pbmHostFactsRemoved: Omit<PbmHostFacts, 'credentialDirectory'> = {
  agentCredential: 'absent',
  credential: 'absent',
  dropIn: 'absent',
  package: 'absent',
  secretFiles: '0',
  unit: 'inactive',
};
