try {
  process.loadEnvFile();
} catch (error) {
  if (error instanceof Error) {
    console.error(error.message);
  }
}

import { program } from '@commander-js/extra-typings';

import {
  destroy,
  listInstances,
  parseInstanceId,
  showStatus,
  start,
  stop
} from './instances.js';
import { getPackageInfo } from './package.js';
import { provision } from './provision.js';

/**
 * Wraps a command action so errors are printed and set a failing exit code.
 */
const handleErrors =
  <A extends unknown[]>(action: (...args: A) => Promise<void>) =>
  async (...args: A): Promise<void> => {
    try {
      await action(...args);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  };

try {
  const { name, version, description } = await getPackageInfo();

  program
    .name(name ?? 'vast-ai-provisioner')
    .version(version ?? '0.1.0')
    .description(description ?? '');

  program
    .command('deploy', { isDefault: true })
    .description('Deploy a template to a new instance (default)')
    .argument('[template]', 'Specify template to deploy')
    .option(
      '--min-vram <gb>',
      'Min. amount of GPU VRAM in GB',
      (val) => parseInt(val, 10),
      16
    )
    .option(
      '--num-gpus <num>',
      'Number of GPUs on target instance',
      (val) => parseInt(val, 10),
      1
    )
    .option(
      '--max-hourly-cost <cost>',
      'Max. instance cost in $/hr',
      (val) => parseFloat(val),
      1
    )
    .option(
      '--max-ports <count>',
      'Max. number of ports on machine',
      (val) => parseInt(val, 10),
      1000
    )
    .option(
      '--min-inet-down <mbps>',
      'Min. download bandwidth in Mbps',
      (val) => parseInt(val, 10),
      1000
    )
    .option(
      '--min-reliability <ratio>',
      'Min. host reliability from 0 to 1',
      (val) => parseFloat(val),
      0.95
    )
    .option(
      '--region <codes...>',
      'Only show offers in these country codes (e.g. US CA)'
    )
    .option('--no-exclude-rtx50', 'Include RTX 50-series GPUs in offers')
    .action((template, opts) =>
      provision({
        template,
        ...opts
      })
    );

  program
    .command('list')
    .description('List instances created by this tool')
    .option('--all', 'Include instances not created by this tool')
    .action(handleErrors((opts) => listInstances(opts)));

  program
    .command('status')
    .description('Show the state and links of an instance')
    .argument('<id>', 'Instance ID', parseInstanceId)
    .action(handleErrors((id) => showStatus(id)));

  program
    .command('start')
    .description('Start a stopped instance')
    .argument('<id>', 'Instance ID', parseInstanceId)
    .option('--no-wait', 'Do not wait for the instance to be running')
    .action(handleErrors((id, opts) => start(id, opts)));

  program
    .command('stop')
    .description('Stop a running instance')
    .argument('<id>', 'Instance ID', parseInstanceId)
    .action(handleErrors((id) => stop(id)));

  program
    .command('destroy')
    .description('Destroy an instance and all of its data')
    .argument('<id>', 'Instance ID', parseInstanceId)
    .option('-y, --yes', 'Skip the confirmation prompt')
    .action(handleErrors((id, opts) => destroy(id, opts)));

  await program.parseAsync();
} catch (error) {
  console.error(error);
  process.exit(1);
}
