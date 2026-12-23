/// <reference types="jest" />

jest.mock('expo', () => ({ requireOptionalNativeModule: () => null }));
jest.mock('react-native', () => ({
  AppState: { currentState: 'active' },
  Platform: { OS: 'android', Version: 36 },
  PermissionsAndroid: {
    PERMISSIONS: { RECORD_AUDIO: 'mic', POST_NOTIFICATIONS: 'notifications' },
    RESULTS: { GRANTED: 'granted' },
    check: jest.fn(),
    request: jest.fn(),
  },
}));

import { AppState, PermissionsAndroid } from 'react-native';

import { allowAudio } from '@/lib/nativeVoice';

const check = jest.mocked(PermissionsAndroid.check);
const request = jest.mocked(PermissionsAndroid.request);

beforeEach(() => {
  jest.useFakeTimers();
  check.mockReset();
  request.mockReset();
  Object.assign(AppState, { currentState: 'active' });
});

afterEach(() => jest.useRealTimers());

it('waits for Android to resume after a mic permission prompt', async () => {
  check.mockResolvedValue(false);
  request.mockImplementation(async () => {
    Object.assign(AppState, { currentState: 'background' });
    return 'granted';
  });
  const start = jest.fn();
  const ready = allowAudio(false).then(start);
  await jest.advanceTimersByTimeAsync(200);
  expect(start).not.toHaveBeenCalled();
  Object.assign(AppState, { currentState: 'active' });
  await jest.advanceTimersByTimeAsync(50);
  await ready;
  expect(start).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('mic');
});

it('reuses a granted mic permission and keeps notification access optional for manual dictation', async () => {
  check.mockResolvedValue(true);
  await allowAudio(false);
  expect(check).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
});

it('does not start a wake session without notification access', async () => {
  check.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  request.mockResolvedValue('denied');
  await expect(allowAudio(true)).rejects.toThrow(/notifications/);
  expect(request).toHaveBeenCalledWith('notifications');
});

it('rejects recording when the app stays in the background', async () => {
  check.mockResolvedValue(true);
  Object.assign(AppState, { currentState: 'background' });
  const result = expect(allowAudio(false)).rejects.toThrow(/Return to Tabs/);
  await jest.advanceTimersByTimeAsync(1600);
  await result;
});
