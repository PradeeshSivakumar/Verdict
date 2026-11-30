# Verdict

A GitHub App that automatically reviews pull requests for Node.js and TypeScript projects.

Verdict checks code changes, runs tests, and analyzes potential issues before posting review comments on GitHub. The goal is to keep reviews useful and avoid unnecessary comments. If no issues are found, Verdict leaves a simple LGTM instead of generating suggestions just for the sake of it.

## Features

- Reviews pull requests automatically when they are opened or updated.
- Checks code changes for potential bugs and issues.
- Runs builds, tests, TypeScript checks, and ESLint.
- Uses Docker containers to run project tests in an isolated environment.
- Compares test results with the base branch to identify newly introduced failures.
- Uses Claude to analyze code changes and provide review comments.
- Filters duplicate, low-confidence, and unsupported findings.
- Allows repository owners to configure review settings using `.verdict.yml`.
- Tracks whether developers resolve or dismiss review comments.
- Cancels outdated review jobs when a pull request receives new commits.

## Tech Stack

| Technology | Purpose |
|---|---|
| TypeScript | Main programming language |
| Node.js | Application runtime |
| Probot | GitHub App integration |
| Anthropic Claude API | Code analysis |
| BullMQ | Background job processing |
| Redis | Job queue storage |
| PostgreSQL / SQLite | Database |
| Docker | Isolated test execution |
| Knex.js | Database migrations |

## Architecture

```text
                  GitHub
                     |
                     | Pull Request Webhook
                     |
                     v
                Probot App
                (Port 3000)
                     |
                     v
                  BullMQ
                 Job Queue
                     |
                     v
                Review Worker
                     |
          +----------+----------+
          |          |           |
          v          v           v
       Claude      Docker     PostgreSQL
        API       Sandbox     Database
          |          |
          +----------+
                     |
                     v
              Review Validation
                     |
                     v
                GitHub API
                     |
                     v
              PR Review Comments
```

## How It Works

1. GitHub sends a webhook when a pull request is opened, reopened, or updated.
2. Probot receives the event and adds a review job to BullMQ.
3. The worker fetches the pull request diff, changed files, and repository configuration.
4. Unnecessary files such as generated files and lock files are filtered out.
5. The project is executed inside a Docker container.
6. Tests, builds, TypeScript checks, and linting are performed.
7. Results are compared with the base branch to identify new failures.
8. Claude analyzes the code changes and execution results.
9. Findings are checked for evidence, confidence, and duplicates.
10. The final review is posted to the pull request.

If no actionable issues are found, Verdict posts a single LGTM comment.

## Project Setup

### Requirements

- Node.js 20+
- Docker
- Redis
- PostgreSQL or SQLite
- Anthropic API key
- GitHub App credentials

### 1. Clone the repository

```bash
git clone https://github.com/PradeeshSivakumar/Verdict.git
cd Verdict
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Copy the example environment file:

```bash
cp .env.example .env
```

Add the required GitHub App credentials, Anthropic API key, Redis configuration, and database settings.

### 4. Run database migrations

For local SQLite development:

```bash
npm run migrate
```

For PostgreSQL, configure `DATABASE_DRIVER` and `DATABASE_URL` in `.env`, then run:

```bash
npm run migrate
```

### 5. Build the Docker sandbox

```bash
docker build -t verdict-sandbox -f Dockerfile.sandbox .
```

### 6. Start the application

Start the webhook server:

```bash
npm run dev
```

Start the worker in another terminal:

```bash
npm run worker
```

### 7. Configure the GitHub webhook

For local development, a webhook tunnel can be created using smee.io:

```bash
npx smee -u https://smee.io/YOUR_CHANNEL -t http://localhost:3000/api/github/webhooks
```

Add the generated URL to your GitHub App webhook configuration.

## Configuration

Verdict supports repository-specific settings through a `.verdict.yml` file.

Example:

```yaml
ignorePaths:
  - "*.lock"
  - "dist/**"
  - "__snapshots__/**"

severityFloor: warning

commentCap: 8

confidenceThreshold: 0.7

enableSandbox: true

enableCriticPass: true

customRules:
  - "All database queries must use parameterized statements"
```

| Setting | Description |
|---|---|
| `ignorePaths` | Files and directories excluded from review |
| `severityFloor` | Minimum severity required for a finding |
| `commentCap` | Maximum number of inline comments |
| `confidenceThreshold` | Minimum confidence required |
| `enableSandbox` | Enables Docker-based execution |
| `enableCriticPass` | Enables additional finding validation |
| `customRules` | Additional repository-specific review rules |

## Project Structure

```text
src/
├── index.ts
├── app.ts
│
├── config/
│   ├── index.ts
│   └── verdictConfig.ts
│
├── handlers/
│   └── pullRequest.ts
│
├── services/
│   ├── github.ts
│   ├── claude.ts
│   ├── diffParser.ts
│   ├── reviewer.ts
│   ├── sandbox.ts
│   └── testRunner.ts
│
├── analysis/
│   ├── evidenceValidator.ts
│   ├── noiseFilter.ts
│   └── tools.ts
│
├── jobs/
│   ├── queue.ts
│   ├── reviewWorker.ts
│   └── worker.ts
│
├── db/
│   ├── index.ts
│   ├── knexfile.ts
│   └── migrations/
│
├── eval/
│   └── benchmark.ts
│
└── types/
    └── index.ts
```

## Running with Docker Compose

To start the application services:

```bash
docker compose up -d
```

To build the production image:

```bash
docker build -t verdict:latest .
```

Make sure the required environment variables and services are configured before starting the application.

## License

MIT
