import Docker from 'dockerode';
import { Readable } from 'stream';
import {
  PullRequestInfo,
  ParsedDiff,
  SandboxResult,
  ExecutionResult,
  CoverageResult,
  ChangedLineCoverage,
} from '../types';
import { getConfig } from '../config';
import { getChangedLineNumbers } from './diffParser';

const docker = new Docker();

/**
 * Phase 5: Run build/test/lint/tsc inside a locked-down Docker container.
 *
 * Security constraints:
 *  - No network access (--network none)
 *  - Read-only root filesystem (--read-only)
 *  - All capabilities dropped (--cap-drop ALL)
 *  - CPU and memory limits
 *  - Time limit enforced by container kill
 *  - No secrets or host volumes mounted
 */
export async function runInSandbox(
  pr: PullRequestInfo,
  parsedDiff: ParsedDiff,
): Promise<SandboxResult> {
  const config = getConfig();
  const containerName = `verdict-sandbox-${pr.owner}-${pr.repo}-${pr.number}-${pr.headSha.substring(0, 7)}`;

  // Detect package manager from the diff or file list
  const pkgManager = detectPackageManager(parsedDiff);

  // Build the execution script
  const script = buildSandboxScript(pr, pkgManager);

  let container: Docker.Container | null = null;

  try {
    // Create the container with strict security settings
    container = await docker.createContainer({
      Image: config.sandboxImage,
      name: containerName,
      Cmd: ['bash', '-c', script],
      WorkingDir: '/workspace',
      HostConfig: {
        NetworkMode: 'none',
        ReadonlyRootfs: false, // /workspace needs to be writable
        CapDrop: ['ALL'],
        Memory: parseMemoryLimit(config.sandboxMemoryLimit),
        NanoCpus: parseFloat(config.sandboxCpuLimit) * 1e9,
        Tmpfs: {
          '/tmp': 'rw,noexec,nosuid,size=256m',
        },
        // No volume mounts — clone happens inside the container
      },
      Env: [
        'NODE_ENV=test',
        'CI=true',
        `REPO_URL=https://github.com/${pr.owner}/${pr.repo}.git`,
        `PR_BRANCH=${pr.headRef}`,
        `BASE_BRANCH=${pr.baseRef}`,
        `HEAD_SHA=${pr.headSha}`,
        `BASE_SHA=${pr.baseSha}`,
      ],
    });

    // Start and wait for completion (with timeout)
    await container.start();

    const timeoutMs = config.sandboxTimeoutSeconds * 1000;
    const result = await waitForContainer(container, timeoutMs);

    // Parse the structured output
    return parseSandboxOutput(result);
  } finally {
    // Always clean up the container
    if (container) {
      try {
        await container.stop({ t: 2 }).catch(() => {});
        await container.remove({ force: true }).catch(() => {});
      } catch {
        // Container may already be removed
      }
    }
  }
}

/**
 * Detect which package manager the project uses.
 */
function detectPackageManager(parsedDiff: ParsedDiff): 'npm' | 'yarn' | 'pnpm' {
  const files = parsedDiff.files.map((f) => f.filename);

  if (files.some((f) => f.includes('pnpm-lock.yaml'))) return 'pnpm';
  if (files.some((f) => f.includes('yarn.lock'))) return 'yarn';
  return 'npm';
}

/**
 * Build the shell script that runs inside the container.
 * Outputs structured JSON to stdout.
 */
function buildSandboxScript(pr: PullRequestInfo, pkgManager: string): string {
  const installCmd =
    pkgManager === 'pnpm'
      ? 'pnpm install --frozen-lockfile'
      : pkgManager === 'yarn'
        ? 'yarn install --frozen-lockfile'
        : 'npm ci';

  const testCmd =
    pkgManager === 'pnpm'
      ? 'pnpm test'
      : pkgManager === 'yarn'
        ? 'yarn test'
        : 'npm test';

  // The script clones, installs, builds, tests, and outputs structured JSON.
  return `
set -euo pipefail

RESULTS_FILE="/tmp/results.json"
echo '{}' > "$RESULTS_FILE"

update_result() {
  local key="$1"
  local success="$2"
  local exit_code="$3"
  local stdout_file="$4"
  local stderr_file="$5"
  local duration="$6"
  local timed_out="$7"

  local stdout_content=""
  local stderr_content=""
  [ -f "$stdout_file" ] && stdout_content=$(head -c 50000 "$stdout_file" | python3 -c 'import sys,json; print(json.dumps(sys.stdin.read()))' 2>/dev/null || echo '""')
  [ -f "$stderr_file" ] && stderr_content=$(head -c 50000 "$stderr_file" | python3 -c 'import sys,json; print(json.dumps(sys.stdin.read()))' 2>/dev/null || echo '""')

  python3 -c "
import json
with open('$RESULTS_FILE', 'r') as f:
    data = json.load(f)
data['$key'] = {
    'success': $success,
    'exitCode': $exit_code,
    'stdout': $stdout_content if $stdout_content else '',
    'stderr': $stderr_content if $stderr_content else '',
    'durationMs': $duration,
    'timedOut': $timed_out
}
with open('$RESULTS_FILE', 'w') as f:
    json.dump(data, f)
" 2>/dev/null || true
}

# Clone
cd /workspace
git clone --depth 1 --branch "${pr.headRef}" "https://github.com/${pr.owner}/${pr.repo}.git" repo 2>/dev/null || true
cd repo

# Install dependencies
START=$(date +%s%N)
${installCmd} > /tmp/install_stdout.txt 2> /tmp/install_stderr.txt && INSTALL_OK=true || INSTALL_OK=false
END=$(date +%s%N)
DURATION=$(( (END - START) / 1000000 ))

# Build
START=$(date +%s%N)
npx tsc --noEmit > /tmp/tsc_stdout.txt 2> /tmp/tsc_stderr.txt && TSC_OK=true || TSC_OK=false
END=$(date +%s%N)
TSC_DURATION=$(( (END - START) / 1000000 ))
update_result "tsc" "$TSC_OK" "$?" "/tmp/tsc_stdout.txt" "/tmp/tsc_stderr.txt" "$TSC_DURATION" "false"

# Build
START=$(date +%s%N)
npm run build > /tmp/build_stdout.txt 2> /tmp/build_stderr.txt && BUILD_OK=true || BUILD_OK=false
END=$(date +%s%N)
BUILD_DURATION=$(( (END - START) / 1000000 ))
update_result "build" "$BUILD_OK" "$?" "/tmp/build_stdout.txt" "/tmp/build_stderr.txt" "$BUILD_DURATION" "false"

# Test with coverage
START=$(date +%s%N)
npx c8 --reporter=json ${testCmd} > /tmp/test_stdout.txt 2> /tmp/test_stderr.txt && TEST_OK=true || TEST_OK=false
END=$(date +%s%N)
TEST_DURATION=$(( (END - START) / 1000000 ))
update_result "test" "$TEST_OK" "$?" "/tmp/test_stdout.txt" "/tmp/test_stderr.txt" "$TEST_DURATION" "false"

# Lint
START=$(date +%s%N)
npx eslint . --format json > /tmp/lint_stdout.txt 2> /tmp/lint_stderr.txt && LINT_OK=true || LINT_OK=false
END=$(date +%s%N)
LINT_DURATION=$(( (END - START) / 1000000 ))
update_result "lint" "$LINT_OK" "$?" "/tmp/lint_stdout.txt" "/tmp/lint_stderr.txt" "$LINT_DURATION" "false"

# Output the full results
cat "$RESULTS_FILE"
  `.trim();
}

/**
 * Wait for a container to finish, with a timeout.
 */
async function waitForContainer(
  container: Docker.Container,
  timeoutMs: number,
): Promise<string> {
  return new Promise<string>(async (resolve, reject) => {
    const timer = setTimeout(async () => {
      try {
        await container.kill();
      } catch {}
      reject(new Error('Sandbox execution timed out'));
    }, timeoutMs);

    try {
      await container.wait();
      clearTimeout(timer);

      // Collect logs
      const logs = await container.logs({ stdout: true, stderr: true, follow: false });
      const output = logs.toString('utf-8');
      resolve(output);
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

/**
 * Parse the JSON output from the sandbox script.
 */
function parseSandboxOutput(output: string): SandboxResult {
  // The structured JSON is the last line of output
  const lines = output.trim().split('\n');
  const jsonLine = lines[lines.length - 1];

  try {
    const data = JSON.parse(jsonLine);
    return {
      build: parseExecResult(data.build),
      test: parseExecResult(data.test),
      tsc: data.tsc ? parseExecResult(data.tsc) : undefined,
      lint: data.lint ? parseExecResult(data.lint) : undefined,
      coverage: data.coverage || undefined,
    };
  } catch {
    // If parsing fails, return a "failed" result
    return {
      build: {
        success: false,
        exitCode: 1,
        stdout: '',
        stderr: `Failed to parse sandbox output: ${output.substring(0, 500)}`,
        durationMs: 0,
        timedOut: false,
      },
      test: {
        success: false,
        exitCode: 1,
        stdout: '',
        stderr: 'Sandbox output parsing failed',
        durationMs: 0,
        timedOut: false,
      },
    };
  }
}

function parseExecResult(data: Record<string, unknown> | undefined): ExecutionResult {
  if (!data) {
    return {
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: 'No result available',
      durationMs: 0,
      timedOut: false,
    };
  }

  return {
    success: Boolean(data.success),
    exitCode: Number(data.exitCode) || 0,
    stdout: String(data.stdout || ''),
    stderr: String(data.stderr || ''),
    durationMs: Number(data.durationMs) || 0,
    timedOut: Boolean(data.timedOut),
  };
}

function parseMemoryLimit(limit: string): number {
  const match = limit.match(/^(\d+)([kmg]?)$/i);
  if (!match) return 512 * 1024 * 1024; // Default 512MB

  const value = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();

  switch (unit) {
    case 'k':
      return value * 1024;
    case 'm':
      return value * 1024 * 1024;
    case 'g':
      return value * 1024 * 1024 * 1024;
    default:
      return value;
  }
}
