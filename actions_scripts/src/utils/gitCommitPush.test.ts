import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import {
  commitAndPushFiles,
  GitCommandResult,
  writeGithubOutput,
} from './gitCommitPush'

function makeTempOutputFile(): { dir: string; filePath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vme-gha-output-'))
  return { dir, filePath: path.join(dir, 'github_output.txt') }
}

function runRawGit(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`)
  }
  return (res.stdout ?? '').trim()
}

describe('writeGithubOutput', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('向指定 GITHUB_OUTPUT 文件追加 key=value', () => {
    const { dir, filePath } = makeTempOutputFile()
    tempDirs.push(dir)

    writeGithubOutput('pushed', 'true', filePath)
    expect(fs.readFileSync(filePath, 'utf8')).toBe('pushed=true\n')
  })

  it('未设置 GITHUB_OUTPUT 时静默跳过', () => {
    expect(() => writeGithubOutput('pushed', 'false', undefined)).not.toThrow()
  })
})

describe('commitAndPushFiles (mocked git)', () => {
  const tempDirs: string[] = []
  let outputFilePath: string

  beforeEach(() => {
    const { dir, filePath } = makeTempOutputFile()
    tempDirs.push(dir)
    outputFilePath = filePath
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('无待提交文件时跳过 git 操作并写入 pushed=false', () => {
    const calls: string[][] = []
    const result = commitAndPushFiles({
      files: [],
      commitMessage: '自动更新 snapshot.sql',
      githubOutputPath: outputFilePath,
      runGit: (args) => {
        calls.push(args)
        return { status: 0 }
      },
    })

    expect(result).toEqual({ committed: false, pushed: false, attempts: 0 })
    expect(calls).toEqual([])
    expect(fs.readFileSync(outputFilePath, 'utf8')).toBe('pushed=false\n')
  })

  it('git diff --cached --quiet 返回 0（无变更）时跳过 commit 与 push，并写入 pushed=false', () => {
    const calls: string[][] = []
    const result = commitAndPushFiles({
      files: ['data/snapshot.sql'],
      commitMessage: '自动更新 snapshot.sql',
      githubOutputPath: outputFilePath,
      runGit: (args) => {
        calls.push(args)
        return { status: 0 }
      },
    })

    expect(result).toEqual({ committed: false, pushed: false, attempts: 0 })
    expect(calls).toEqual([
      ['add', '--', 'data/snapshot.sql'],
      ['diff', '--cached', '--quiet'],
    ])
    expect(fs.readFileSync(outputFilePath, 'utf8')).toBe('pushed=false\n')
  })

  it('git diff --cached --quiet 返回异常退出码时抛错且不提交推送', () => {
    const calls: string[][] = []
    expect(() =>
      commitAndPushFiles({
        files: ['data/snapshot.sql'],
        commitMessage: '自动更新 snapshot.sql',
        githubOutputPath: outputFilePath,
        runGit: (args) => {
          calls.push(args)
          if (args[0] === 'diff') {
            return { status: 128, stderr: 'fatal: not a git repository' }
          }
          return { status: 0 }
        },
      }),
    ).toThrow(/检查暂存区变更失败.*128/)

    expect(calls).toEqual([
      ['add', '--', 'data/snapshot.sql'],
      ['diff', '--cached', '--quiet'],
    ])
    expect(fs.existsSync(outputFilePath)).toBe(false)
  })

  it('有变更时正常执行 add -> diff -> commit -> pull --rebase -> push 并写入 pushed=true', () => {
    const calls: string[][] = []
    const result = commitAndPushFiles({
      files: ['data/snapshot.sql'],
      commitMessage: '自动更新 snapshot.sql',
      githubOutputPath: outputFilePath,
      runGit: (args) => {
        calls.push(args)
        if (args[0] === 'diff') {
          return { status: 1 }
        }
        return { status: 0 }
      },
    })

    expect(result).toEqual({ committed: true, pushed: true, attempts: 1 })
    expect(calls).toEqual([
      ['add', '--', 'data/snapshot.sql'],
      ['diff', '--cached', '--quiet'],
      ['commit', '-m', '自动更新 snapshot.sql'],
      ['pull', '--rebase', 'origin', 'main'],
      ['push', 'origin', 'main'],
    ])
    expect(fs.readFileSync(outputFilePath, 'utf8')).toBe('pushed=true\n')
  })

  it('首次 push 被拒后再次 pull --rebase 并重试 push 成功', () => {
    const calls: string[][] = []
    let pushCount = 0

    const result = commitAndPushFiles({
      files: ['data/snapshot.sql'],
      commitMessage: '自动更新 snapshot.sql',
      githubOutputPath: outputFilePath,
      runGit: (args): GitCommandResult => {
        calls.push(args)
        if (args[0] === 'diff') {
          return { status: 1 }
        }
        if (args[0] === 'push') {
          pushCount++
          if (pushCount === 1) {
            return {
              status: 1,
              stderr: '! [rejected] main -> main (fetch first)',
            }
          }
        }
        return { status: 0 }
      },
    })

    expect(result).toEqual({ committed: true, pushed: true, attempts: 2 })
    expect(calls).toEqual([
      ['add', '--', 'data/snapshot.sql'],
      ['diff', '--cached', '--quiet'],
      ['commit', '-m', '自动更新 snapshot.sql'],
      ['pull', '--rebase', 'origin', 'main'],
      ['push', 'origin', 'main'],
      ['pull', '--rebase', 'origin', 'main'],
      ['push', 'origin', 'main'],
    ])
    expect(fs.readFileSync(outputFilePath, 'utf8')).toBe('pushed=true\n')
  })

  it('push 重试耗尽（最多重试 2 次，共 3 次尝试）后抛错且不写入 pushed=true', () => {
    const calls: string[][] = []

    expect(() =>
      commitAndPushFiles({
        files: ['data/snapshot.sql'],
        commitMessage: '自动更新 snapshot.sql',
        maxPushRetries: 2,
        githubOutputPath: outputFilePath,
        runGit: (args) => {
          calls.push(args)
          if (args[0] === 'diff') {
            return { status: 1 }
          }
          if (args[0] === 'push') {
            return {
              status: 1,
              stderr: '! [rejected] main -> main (fetch first)',
            }
          }
          return { status: 0 }
        },
      }),
    ).toThrow(/git push 在 3 次尝试后仍然失败/)

    const pushCalls = calls.filter((c) => c[0] === 'push')
    const pullCalls = calls.filter((c) => c[0] === 'pull')
    expect(pushCalls).toHaveLength(3)
    expect(pullCalls).toHaveLength(3)
    expect(fs.existsSync(outputFilePath)).toBe(false)
  })

  it('pull --rebase 遇到冲突时执行 git rebase --abort 并抛出清晰错误', () => {
    const calls: string[][] = []

    expect(() =>
      commitAndPushFiles({
        files: ['data/snapshot.sql'],
        commitMessage: '自动更新 snapshot.sql',
        githubOutputPath: outputFilePath,
        runGit: (args) => {
          calls.push(args)
          if (args[0] === 'diff') {
            return { status: 1 }
          }
          if (args[0] === 'pull') {
            return {
              status: 1,
              stderr: 'CONFLICT (content): Merge conflict in data/snapshot.sql',
            }
          }
          return { status: 0 }
        },
      }),
    ).toThrow(/已执行 git rebase --abort 恢复现场/)

    expect(calls).toEqual([
      ['add', '--', 'data/snapshot.sql'],
      ['diff', '--cached', '--quiet'],
      ['commit', '-m', '自动更新 snapshot.sql'],
      ['pull', '--rebase', 'origin', 'main'],
      ['rebase', '--abort'],
    ])
    expect(fs.existsSync(outputFilePath)).toBe(false)
  })
})

describe('commitAndPushFiles (real temp git repo)', () => {
  const tempDirs: string[] = []

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  function setupBareAndTwoClones(): {
    remoteDir: string
    cloneA: string
    cloneB: string
    outputFile: string
  } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vme-git-real-'))
    tempDirs.push(root)

    const remoteDir = path.join(root, 'remote.git')
    const cloneA = path.join(root, 'clone-a')
    const cloneB = path.join(root, 'clone-b')
    const outputFile = path.join(root, 'github_output.txt')

    fs.mkdirSync(remoteDir)
    runRawGit(remoteDir, ['init', '--bare'])
    runRawGit(remoteDir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])

    runRawGit(root, ['clone', `file://${remoteDir}`, cloneA])
    runRawGit(cloneA, ['checkout', '-b', 'main'])
    runRawGit(cloneA, ['config', 'user.name', 'test-a'])
    runRawGit(cloneA, ['config', 'user.email', 'a@example.com'])
    fs.mkdirSync(path.join(cloneA, 'data'))
    fs.writeFileSync(path.join(cloneA, 'data', 'snapshot.sql'), 'v1\n')
    fs.writeFileSync(path.join(cloneA, 'README.md'), 'init\n')
    runRawGit(cloneA, ['add', '.'])
    runRawGit(cloneA, ['commit', '-m', 'init'])
    runRawGit(cloneA, ['push', '-u', 'origin', 'main'])

    runRawGit(root, ['clone', '--branch', 'main', `file://${remoteDir}`, cloneB])
    runRawGit(cloneB, ['config', 'user.name', 'test-b'])
    runRawGit(cloneB, ['config', 'user.email', 'b@example.com'])

    return { remoteDir, cloneA, cloneB, outputFile }
  }

  it('真实仓库：内容未变化时跳过 commit/push 并写入 pushed=false', () => {
    const { cloneB, outputFile } = setupBareAndTwoClones()
    const beforeHead = runRawGit(cloneB, ['rev-parse', 'HEAD'])

    const result = commitAndPushFiles({
      files: ['data/snapshot.sql'],
      commitMessage: '自动更新 snapshot.sql',
      cwd: cloneB,
      githubOutputPath: outputFile,
    })

    expect(result).toEqual({ committed: false, pushed: false, attempts: 0 })
    expect(runRawGit(cloneB, ['rev-parse', 'HEAD'])).toBe(beforeHead)
    expect(fs.readFileSync(outputFile, 'utf8')).toBe('pushed=false\n')
  })

  it('真实仓库：远端领先无关提交时通过 rebase 同步并成功推送', () => {
    const { cloneA, cloneB, outputFile } = setupBareAndTwoClones()

    // cloneA 先推送一个不冲突的提交
    fs.writeFileSync(path.join(cloneA, 'README.md'), 'updated by A\n')
    runRawGit(cloneA, ['add', 'README.md'])
    runRawGit(cloneA, ['commit', '-m', 'other change'])
    runRawGit(cloneA, ['push', 'origin', 'main'])

    // cloneB 修改 snapshot.sql 并执行 commitAndPushFiles
    fs.writeFileSync(path.join(cloneB, 'data', 'snapshot.sql'), 'v2\n')
    const result = commitAndPushFiles({
      files: ['data/snapshot.sql'],
      commitMessage: '自动更新 snapshot.sql',
      cwd: cloneB,
      githubOutputPath: outputFile,
    })

    expect(result).toEqual({ committed: true, pushed: true, attempts: 1 })
    expect(fs.readFileSync(outputFile, 'utf8')).toBe('pushed=true\n')
    expect(runRawGit(cloneB, ['log', '-n', '2', '--format=%s'])).toBe(
      '自动更新 snapshot.sql\nother change',
    )
  })

  it('真实仓库：双方同改 snapshot.sql 导致 rebase 冲突时自动 abort 并抛错', () => {
    const { cloneA, cloneB, outputFile } = setupBareAndTwoClones()

    fs.writeFileSync(path.join(cloneA, 'data', 'snapshot.sql'), 'from A\n')
    runRawGit(cloneA, ['add', 'data/snapshot.sql'])
    runRawGit(cloneA, ['commit', '-m', 'A update'])
    runRawGit(cloneA, ['push', 'origin', 'main'])

    fs.writeFileSync(path.join(cloneB, 'data', 'snapshot.sql'), 'from B\n')

    expect(() =>
      commitAndPushFiles({
        files: ['data/snapshot.sql'],
        commitMessage: '自动更新 snapshot.sql',
        cwd: cloneB,
        githubOutputPath: outputFile,
      }),
    ).toThrow(/git rebase --abort/)

    // 确认 rebase 已被中止，未卡在 REBASE_HEAD 状态
    expect(
      fs.existsSync(path.join(cloneB, '.git', 'rebase-merge')),
    ).toBe(false)
    expect(fs.existsSync(outputFile)).toBe(false)
  })
})
