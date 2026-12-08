import fs from 'fs'
import { spawnSync } from 'child_process'

export interface GitCommandResult {
  status: number
  stdout?: string
  stderr?: string
}

export type GitRunner = (args: string[]) => GitCommandResult

export interface CommitAndPushOptions {
  files: string[]
  commitMessage: string
  remote?: string
  branch?: string
  maxPushRetries?: number
  githubOutputPath?: string
  cwd?: string
  runGit?: GitRunner
}

export interface CommitAndPushResult {
  committed: boolean
  pushed: boolean
  attempts: number
}

/** 创建基于本地 git CLI 的命令执行器。 */
export function createGitRunner(cwd?: string): GitRunner {
  return (args: string[]) => {
    const result = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
    })
    if (result.error) {
      throw result.error
    }
    return {
      status: result.status ?? 1,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    }
  }
}

/** 向 GitHub Actions `$GITHUB_OUTPUT` 写入单行输出；未设置路径时静默跳过。 */
export function writeGithubOutput(
  key: string,
  value: string,
  githubOutputPath = process.env.GITHUB_OUTPUT,
): void {
  if (!githubOutputPath) {
    return
  }
  fs.appendFileSync(githubOutputPath, `${key}=${value}\n`, 'utf8')
}

function formatGitOutput(result: GitCommandResult): string {
  return (
    [result.stderr?.trim(), result.stdout?.trim()].filter(Boolean).join(' | ') ||
    `exit ${result.status}`
  )
}

function runGitOrThrow(runGit: GitRunner, args: string[]): GitCommandResult {
  const result = runGit(args)
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} 失败: ${formatGitOutput(result)}`)
  }
  return result
}

function pullRebaseWithAbort(
  runGit: GitRunner,
  remote: string,
  branch: string,
): void {
  const pullResult = runGit(['pull', '--rebase', remote, branch])
  if (pullResult.status === 0) {
    return
  }

  // rebase 遇到意外冲突时立即恢复现场，避免仓库停留在中间状态
  const abortResult = runGit(['rebase', '--abort'])
  const abortNote =
    abortResult.status === 0
      ? '已执行 git rebase --abort 恢复现场'
      : `尝试 git rebase --abort 返回 exit ${abortResult.status}`

  throw new Error(
    `git pull --rebase ${remote} ${branch} 失败（${abortNote}）: ${formatGitOutput(pullResult)}`,
  )
}

/**
 * 暂存指定文件，仅在 `git diff --cached --quiet` 确认存在真实变更时提交并同步推送。
 * 推送前会执行 `git pull --rebase`，并在 push 被拒时进行有限次 rebase 重试。
 */
export function commitAndPushFiles(
  options: CommitAndPushOptions,
): CommitAndPushResult {
  const {
    files,
    commitMessage,
    remote = 'origin',
    branch = 'main',
    maxPushRetries = 2,
    githubOutputPath = process.env.GITHUB_OUTPUT,
    cwd,
    runGit = createGitRunner(cwd),
  } = options

  if (files.length === 0) {
    console.log('未指定待提交文件，跳过提交')
    writeGithubOutput('pushed', 'false', githubOutputPath)
    return { committed: false, pushed: false, attempts: 0 }
  }

  for (const file of files) {
    console.log(`正在添加: ${file}`)
    runGitOrThrow(runGit, ['add', '--', file])
  }

  const diffResult = runGit(['diff', '--cached', '--quiet'])
  if (diffResult.status === 0) {
    console.log('数据没有变化，跳过提交')
    writeGithubOutput('pushed', 'false', githubOutputPath)
    return { committed: false, pushed: false, attempts: 0 }
  }
  if (diffResult.status !== 1) {
    throw new Error(
      `检查暂存区变更失败 (exit ${diffResult.status}): ${formatGitOutput(diffResult)}`,
    )
  }

  console.log('检测到数据变更，开始提交并同步推送到仓库')
  runGitOrThrow(runGit, ['commit', '-m', commitMessage])

  const totalAttempts = 1 + Math.max(0, maxPushRetries)
  let lastPushResult: GitCommandResult = { status: 1 }

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    pullRebaseWithAbort(runGit, remote, branch)

    lastPushResult = runGit(['push', remote, branch])
    if (lastPushResult.status === 0) {
      console.log('数据变化已经提交到仓库')
      writeGithubOutput('pushed', 'true', githubOutputPath)
      return { committed: true, pushed: true, attempts: attempt }
    }

    if (attempt < totalAttempts) {
      console.warn(
        `git push 失败（第 ${attempt}/${totalAttempts} 次尝试），准备 rebase 后重试: ${formatGitOutput(lastPushResult)}`,
      )
    }
  }

  throw new Error(
    `git push 在 ${totalAttempts} 次尝试后仍然失败: ${formatGitOutput(lastPushResult)}`,
  )
}
