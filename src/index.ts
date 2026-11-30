import { run } from 'probot';
import app from './app';

// Start the Probot server
run(app).catch((err) => {
  console.error('Failed to start Verdict:', err); // eslint-disable-line no-console
  process.exit(1);
});
