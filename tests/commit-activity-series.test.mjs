import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRoute } from './helpers/route-loader.mjs';

process.env.GITHUB_TOKEN ||= 'test-token';

const DAY_MS = 86400000;
const todayUtc = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const isoDay = (offset) => new Date(todayUtc - offset * DAY_MS).toISOString().slice(0, 10);
// One item per commit, in the shape GitHub's commit listing answers with.
const commitItem = (date) => ({ commit: { author: { date } } });
const commitsOn = (offsets) => offsets.map((offset) => commitItem(`${isoDay(offset)}T12:00:00Z`));
const OLD_COMMIT = commitItem('2020-05-05T10:00:00Z');
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status });

/**
 * Fake GitHub: one GraphQL repo-list page that always claims another page exists
 * (so code that pages everything before applying the cap gets caught), plus a
 * canned commit listing per repo. A function answer receives the page number, so
 * a test can hand back a full first page and a short second one.
 */
function installGitHub(repos, repoCount = 4) {
  const calls = { graphql: [], rest: [] };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.includes('api.github.com/graphql')) {
      calls.graphql.push(JSON.parse(init.body).variables);
      const nodes = Array.from({ length: repoCount }, (_, i) => ({ nameWithOwner: `octocat/repo${i}` }));
      return jsonResponse({
        data: { repositoryOwner: { repositories: { nodes, pageInfo: { hasNextPage: true, endCursor: 'page-2' } } } },
      });
    }
    const query = new URL(href).searchParams;
    const repo = decodeURIComponent(new URL(href).pathname.split('/repos/')[1].split('/commits')[0]);
    const page = Number(query.get('page') ?? '1');
    calls.rest.push({ repo, page, author: query.get('author'), since: query.get('since') });
    const canned = repos[repo];
    if (canned === undefined) return jsonResponse({ message: 'Not Found' }, 404);
    return typeof canned === 'function' ? jsonResponse(canned(page)) : jsonResponse(canned);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const { fetchCommitDays } = loadRoute('lib/github.ts');

test('the commit line counts only the account, and credits the authored day', async () => {
  const fake = installGitHub({
    // 2020-05-05 sits outside the window and must not appear.
    'octocat/repo0': [...commitsOn([0, 1, 1, 3]), OLD_COMMIT],
    'octocat/repo1': (page) => (page === 1 ? commitsOn([2]).concat(commitsOn(Array.from({ length: 99 }, () => 4))) : commitsOn([2, 2, 5])),
    'octocat/repo2': jsonResponse({ message: 'Not Found' }, 404),
    // 23:30 at +13:00 is the previous day in UTC; GitHub credits the authored zone.
    'octocat/repo3': [commitItem(`${isoDay(6)}T23:30:00+13:00`)],
  });
  try {
    const series = await fetchCommitDays('octocat', 4, 365);
    assert.equal(series.days.length, 365);
    assert.equal(series.days.at(-1).date, isoDay(0));
    const byDate = new Map(series.days.map((d) => [d.date, d.contributionCount]));
    assert.equal(byDate.get(isoDay(0)), 1);
    assert.equal(byDate.get(isoDay(1)), 2, 'two commits on the same day count twice');
    assert.equal(byDate.get(isoDay(2)), 3, 'one from the first page, two from the second');
    assert.equal(byDate.get(isoDay(4)), 99);
    assert.equal(byDate.get(isoDay(6)), 1, 'the authored timezone day, not the UTC day');
    assert.equal(byDate.get(isoDay(7)), 0);
    assert.ok(!series.days.some((d) => d.date.startsWith('2020')), 'days outside the window are dropped');
    assert.deepEqual(series.repos, { loaded: 3, total: 4 });
    assert.equal(series.days.reduce((sum, d) => sum + d.contributionCount, 0), 1 + 2 + 3 + 1 + 99 + 1 + 1);
  } finally {
    fake.restore();
  }
});

test('every listing is filtered to the account from the window start', async () => {
  const fake = installGitHub({ 'octocat/repo0': commitsOn([0]) }, 1);
  try {
    await fetchCommitDays('octocat', 1, 90);
    assert.ok(fake.calls.rest.length > 0);
    for (const call of fake.calls.rest) {
      assert.equal(call.author, 'octocat', 'an unfiltered listing would count every contributor');
      assert.ok(call.since && Date.parse(call.since) <= todayUtc - 89 * DAY_MS, 'since covers the whole window');
      assert.ok(Date.parse(call.since) > todayUtc - 95 * DAY_MS, 'since does not reach back much further');
    }
  } finally {
    fake.restore();
  }
});

test('the repo cap stops paging instead of paging then slicing', async () => {
  const fake = installGitHub(
    {
      'octocat/repo0': commitsOn([0]),
      'octocat/repo1': commitsOn([0, 0]),
    },
    4,
  );
  try {
    const series = await fetchCommitDays('octocat', 2, 30);
    assert.equal(series.days.length, 30);
    assert.equal(fake.calls.graphql.length, 1, 'one page already fills the cap');
    assert.equal(fake.calls.graphql[0].cursor, null);
    assert.deepEqual(fake.calls.rest.map((call) => call.repo), ['octocat/repo0', 'octocat/repo1']);
    assert.deepEqual(series.repos, { loaded: 2, total: 2 });
    const byDate = new Map(series.days.map((d) => [d.date, d.contributionCount]));
    assert.equal(byDate.get(isoDay(0)), 3);
  } finally {
    fake.restore();
  }
});

test('a listing that is not a list is skipped whole', async () => {
  const fake = installGitHub(
    {
      'octocat/repo0': { message: 'Repository is empty' },
      'octocat/repo1': commitsOn([2]),
    },
    2,
  );
  try {
    const series = await fetchCommitDays('octocat', 2, 365);
    assert.deepEqual(series.repos, { loaded: 1, total: 2 });
    const byDate = new Map(series.days.map((d) => [d.date, d.contributionCount]));
    assert.equal(byDate.get(isoDay(2)), 1);
  } finally {
    fake.restore();
  }
});
