/// <reference types="jest" />

import config from '../../../app.json';

type Plugin = string | [string, Record<string, unknown>];
const plugins = config.expo.plugins as Plugin[];
const blocked: string[] = config.expo.android.blockedPermissions;

// One such setting removed the microphone from version 2.0.0, so Jarvis couldn't hear at all.
it('never blocks a permission the app depends on', () => {
  const options = plugins.filter((p): p is [string, Record<string, unknown>] => Array.isArray(p)).map(p => p[1]);
  for (const o of options) {
    expect(o.microphonePermission).not.toBe(false);
    expect(o.cameraPermission).not.toBe(false);
  }
  for (const p of blocked) expect(p).not.toMatch(/RECORD_AUDIO|POST_NOTIFICATIONS|CAMERA/);
});

it('lets withPhoneBuild have the last word on the manifest', () => {
  expect(plugins[0]).toBe('./plugins/withPhoneBuild');
});
