import { expect, it, vi } from 'vitest';
import { durableObjectTransport } from '../../lib/store/durable-object';

const lost = (extra: object = {}) => Object.assign(new Error('Network connection lost.'), extra);
const transport = (methods: object) => durableObjectTransport(methods as never);

it('asks again when a read loses its connection', async () => {
  const doc = { path: 'a/b', id: 'b', data: {}, revision: 1 };
  const get = vi.fn().mockRejectedValueOnce(lost()).mockRejectedValueOnce(Object.assign(new Error('moved'), { retryable: true })).mockResolvedValue(doc);
  expect(await transport({ get }).get('a/b')).toBe(doc);
  expect(get).toHaveBeenCalledTimes(3);
});

it('gives up after three attempts', async () => {
  const list = vi.fn().mockRejectedValue(lost());
  await expect(transport({ list }).list('a')).rejects.toThrow('Network connection lost.');
  expect(list).toHaveBeenCalledTimes(3);
});

it('does not repeat other errors, nor calls to an overloaded object', async () => {
  const get = vi.fn().mockRejectedValue(new Error('Invalid document path'));
  await expect(transport({ get }).get('a')).rejects.toThrow('Invalid');
  expect(get).toHaveBeenCalledTimes(1);
  const getMany = vi.fn().mockRejectedValue(lost({ retryable: true, overloaded: true }));
  await expect(transport({ getMany }).getMany(['a/b'])).rejects.toThrow();
  expect(getMany).toHaveBeenCalledTimes(1);
});

it('never repeats a write, which may already have been applied', async () => {
  const commit = vi.fn().mockRejectedValue(lost({ retryable: true })), deleteTree = vi.fn().mockRejectedValue(lost({ retryable: true }));
  await expect(transport({ commit }).commit([], [])).rejects.toThrow();
  await expect(transport({ deleteTree }).deleteTree('a')).rejects.toThrow();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(deleteTree).toHaveBeenCalledTimes(1);
});
