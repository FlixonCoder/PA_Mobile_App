const { AndroidConfig, withAndroidManifest, withGradleProperties } = require('expo/config-plugins');

// What the app can't work without. Another plugin once stripped the microphone from the whole app:
// Android then showed no prompt, and the switch in Settings turned itself back off.
const NEEDED = ['android.permission.RECORD_AUDIO', 'android.permission.POST_NOTIFICATIONS'];

module.exports = function withPhoneBuild(config) {
  // Keep development and emulator builds universal. The phone APK targets ARM64.
  config = withGradleProperties(config, config => {
    if (process.env.TABS_PHONE_APK === '1') {
      config.modResults = config.modResults.filter(item => item.key !== 'reactNativeArchitectures');
      config.modResults.push({ type: 'property', key: 'reactNativeArchitectures', value: 'arm64-v8a' });
    }
    return config;
  });
  return withAndroidManifest(config, config => {
    const { manifest } = config.modResults;
    manifest['uses-permission'] = (manifest['uses-permission'] ?? [])
      .filter(item => !NEEDED.includes(item.$['android:name']));
    NEEDED.forEach(name => AndroidConfig.Permissions.addPermission(config.modResults, name));
    return config;
  });
};
