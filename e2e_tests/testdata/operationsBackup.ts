import { PbmHostFacts, PbmStorageKeyFile } from '@helpers/operationsBackup.helper';

export const pbmOperatingSystems = ['ubuntu', 'rocky'];

export const pbmStoragePaths = ['open', 'fixed'] as const;

export const pbmInstalledStates = ['not_configured', 'read'];

export const pbmStorageKeyFileModes = { readableByGroup: '640', rootOnly: '600' };

export const pbmStorageKeyFileSafe: Omit<PbmStorageKeyFile, 'identity'> = {
  directory: 'root root 755 directory',
  file: 'root root 600 regular file',
};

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
