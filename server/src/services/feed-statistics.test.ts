import { beforeEach, expect, it, vi } from 'vitest';
import { FeedService } from './feed';

const state = vi.hoisted(() => ({
  feed: undefined as Record<string, unknown> | undefined,
  find: vi.fn(),
  configure: vi.fn(),
  get: vi.fn(),
  persistDefault: vi.fn(),
  reserve: vi.fn(),
  insert: vi.fn(),
  aggregate: vi.fn(),
  burst: vi.fn(),
}));

vi.mock('../setup', async () => {
  const { default: Elysia } = await import('elysia');
  return { setup: () => new Elysia({ aot: false }).derive({ as: 'global' }, () => ({ uid: undefined, admin: false })) };
});
vi.mock('../utils/cache', () => ({ ClientConfig: () => state.configure(), PublicCache: () => ({}) }));
vi.mock('../utils/write-budget', () => ({ reserveBackgroundWrites: (...args: unknown[]) => state.reserve(...args) }));
vi.mock('../utils/rate-limit', () => ({ allowBurst: (...args: unknown[]) => state.burst(...args) }));
vi.mock('../utils/di', () => ({
  getEnv: () => ({ DB: {} }),
  getDB: () => ({
    query: { feeds: { findFirst: () => state.find() } },
    insert: () => ({ values: (...args: unknown[]) => state.insert(...args) }),
    select: () => ({ from: () => ({ where: () => state.aggregate() }) }),
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  state.feed = { id: 8, uid: 1, draft: 0, listed: 1, kind: 'article', title: 'Fixture article', content: 'Fixture body', hashtags: [] };
  state.find.mockImplementation(async () => state.feed);
  state.configure.mockReturnValue({ get: state.get, getOrDefault: state.persistDefault });
  state.get.mockResolvedValue(undefined);
  state.persistDefault.mockRejectedValue(new Error('Default persistence is forbidden'));
  state.reserve.mockResolvedValue(undefined);
  state.insert.mockResolvedValue(undefined);
  state.aggregate.mockResolvedValue([{ pv: 9, uv: 3 }]);
  state.burst.mockReturnValue(true);
});

const request = () => FeedService().handle(new Request('http://local.test/feed/8', {
  headers: { 'cf-connecting-ip': '192.0.2.1' },
}));

it('reads the default without persisting configuration and returns existing counters', async () => {
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ content: 'Fixture body', pv: 9, uv: 3 });
  expect(state.get).toHaveBeenCalledExactlyOnceWith('counter.enabled');
  expect(state.persistDefault).not.toHaveBeenCalled();
  expect(state.reserve).toHaveBeenCalledOnce();
  expect(state.insert).toHaveBeenCalledExactlyOnceWith({ feedId: 8, ip: '192.0.2.1' });
});

it.each([false, null, 0, ''])('preserves the disabled setting %s without reading or writing counters', async (value) => {
  state.get.mockResolvedValue(value);
  expect(await (await request()).json()).toMatchObject({ content: 'Fixture body', pv: 0, uv: 0 });
  expect(state.reserve).not.toHaveBeenCalled();
  expect(state.insert).not.toHaveBeenCalled();
  expect(state.aggregate).not.toHaveBeenCalled();
  expect(state.persistDefault).not.toHaveBeenCalled();
});

it.each(['construction', 'read'])('keeps authorized content available when configuration fails during %s', async (phase) => {
  const error = new Error('Private provider detail must not escape');
  if (phase === 'construction') state.configure.mockImplementation(() => { throw error; });
  else state.get.mockRejectedValue(error);
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ content: 'Fixture body', pv: 0, uv: 0 });
  expect(state.reserve).not.toHaveBeenCalled();
  expect(state.insert).not.toHaveBeenCalled();
  expect(state.aggregate).not.toHaveBeenCalled();
});

it.each(['budget', 'insert', 'burst'])('still reads existing counts after %s prevents recording', async (phase) => {
  if (phase === 'budget') state.reserve.mockRejectedValue(new Error('Budget unavailable'));
  if (phase === 'insert') state.insert.mockRejectedValue(new Error('Storage unavailable'));
  if (phase === 'burst') state.burst.mockReturnValue(false);
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ content: 'Fixture body', pv: 9, uv: 3 });
  expect(state.aggregate).toHaveBeenCalledOnce();
  expect(state.reserve).toHaveBeenCalledTimes(phase === 'burst' ? 0 : 1);
  expect(state.insert).toHaveBeenCalledTimes(phase === 'insert' ? 1 : 0);
});

it('falls back after aggregation fails without repeating a successful recording', async () => {
  state.aggregate.mockRejectedValue(new Error('Read quota unavailable'));
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ content: 'Fixture body', pv: 0, uv: 0 });
  expect(state.reserve).toHaveBeenCalledOnce();
  expect(state.insert).toHaveBeenCalledOnce();
  expect(state.aggregate).toHaveBeenCalledOnce();
});

it('checks record existence and permissions before statistics and does not hide body lookup failures', async () => {
  state.feed = undefined;
  expect((await request()).status).toBe(404);
  state.feed = { id: 8, uid: 1, draft: 0, kind: 'diary' };
  expect((await request()).status).toBe(403);
  state.find.mockRejectedValue(new Error('Body query failed'));
  expect((await request()).status).toBe(500);
  expect(state.configure).not.toHaveBeenCalled();
  expect(state.reserve).not.toHaveBeenCalled();
});
