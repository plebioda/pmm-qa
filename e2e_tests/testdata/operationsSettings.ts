// The rule each integer setting states under its field, from PMM Extensions' bounds, by tab and field label.
export const operationsSettingRanges: Record<string, Record<string, string>> = {
  Advanced: {
    'Concurrent scans (jobs at once)': 'A whole number from 1 to 8.',
    'Consider a scan stuck after (seconds)': 'A whole number greater than zero, at most 86400.',
    'Job poll interval (seconds)': 'A whole number from 1 to 30.',
    'Scan job timeout (seconds)': 'A whole number from 60 to 300.',
    'Scans kept (rows)': 'A whole number from 10 to 1000.',
  },
  General: {},
  Scanning: {
    'MongoDB connect timeout (seconds)': 'A whole number from 1 to 30.',
    'Repository timeout (seconds)': 'A whole number from 2 to 30.',
  },
};

export const credentialFreeScanHelp =
  "Read each mongod's replica set state and running version without credentials, so a MongoDB 8.1 or later server that requires a login doesn't report its version. Turn off to collect only OS, process and installed version details.";
