import { run } from './run.js'


const flatten = value => (Array.isArray(value) ? value : [value]).flatMap(page => Array.isArray(page) ? page : page?.items ?? [])
const names = issue => (issue.labels ?? []).map(label => typeof label === 'string' ? label : label.name)
function repoOf(issue) {
  if (issue.repository_url?.includes('/repos/')) return issue.repository_url.split('/repos/')[1]
  return /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\//.exec(issue.html_url ?? '')?.[1] ?? ''
}

export function createGitHub(options) {
  const owner = options.owner
  const label = options.label ?? 'dsh'
  const execute = options.run ?? run
  async function json(args, timeout = 60000) {
    const value = await execute('gh', args, timeout)
    return value.trim() ? JSON.parse(value) : null
  }
  async function auth() {
    const login = (await execute('gh', ['api', 'user', '--jq', '.login'], 30000)).trim()
    if (login !== owner) throw new Error('GitHub account does not match the configured owner')
  }
  function eligible(issue, repo) {
    return issue?.state === 'open' && issue.user?.login === owner && repo.startsWith(owner + '/') && names(issue).includes(label)
  }
  async function comments(repo, number) {
    const pages = await json(['api', '-X', 'GET', `repos/${repo}/issues/${number}/comments`, '-f', 'per_page=100', '--paginate', '--slurp'])
    return flatten(pages)
      .map(c => ({ id: `issue:${c.id}`, author: c.user?.login ?? '', body: c.body ?? '', at: c.created_at ?? '' }))
      .filter(c => c.body.trim())
      .sort((a, b) => a.at.localeCompare(b.at))
  }
  async function item(issue, repo) {
    return {
      key: `github:${issue.node_id}`,
      ref: { repo, number: Number(issue.number), kind: issue.pull_request ? 'pr' : 'issue' },
      title: issue.title ?? '', body: issue.body ?? '', url: issue.html_url ?? '',
      comments: await comments(repo, issue.number),
    }
  }
  return {
    name: 'github',
    owner,
    async scan() {
      await auth()
      const query = `user:${owner} author:${owner} label:${label} is:open`
      const pages = await json(['api', '-X', 'GET', 'search/issues', '-f', `q=${query}`, '-f', 'per_page=100', '--paginate', '--slurp'])
      if ((Array.isArray(pages) ? pages : [pages]).some(page => page?.incomplete_results)) throw new Error('GitHub search results are incomplete')
      const seen = new Set()
      const found = []
      for (const issue of flatten(pages)) {
        const repo = repoOf(issue)
        if (seen.has(issue.node_id) || !eligible(issue, repo)) continue
        seen.add(issue.node_id)
        found.push(await item(issue, repo))
      }
      return found
    },
    async get(ref) {
      await auth()
      const issue = await json(['api', `repos/${ref.repo}/issues/${ref.number}`])
      return eligible(issue, ref.repo) ? item(issue, ref.repo) : null
    },
    async post(item, text) {
      const result = await json(['api', '-X', 'POST', `repos/${item.ref.repo}/issues/${item.ref.number}/comments`, '-f', `body=${text}`])
      if (!result?.id) throw new Error('GitHub did not return a comment ID')
      return `issue:${result.id}`
    },
  }
}
