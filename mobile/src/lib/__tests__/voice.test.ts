/// <reference types="jest" />

import { appendTranscript, speechChunks } from '@/lib/voice';

it('keeps typed text when dictating and rejects overflow', () => {
  expect(appendTranscript('Ask me ', ' tomorrow. ')).toBe('Ask me tomorrow.');
  expect(() => appendTranscript('a'.repeat(3998), 'ok')).toThrow('4,000');
});

it('reads labels instead of URLs, formatting or fenced code', () => {
  expect(speechChunks('**Read** [news](https://example.org)\n```js\nprivate()\n```'))
    .toEqual(['Read news Code is on screen.']);
});

it('respects speech limits even for unbroken text', () => {
  expect(speechChunks('I have a meeting', 8)).toEqual(['I have a', 'meeting']);
  expect(speechChunks('ABCDEFGHI', 4)).toEqual(['ABCD', 'EFGH', 'I']);
  expect(speechChunks('   ')).toEqual([]);
});
