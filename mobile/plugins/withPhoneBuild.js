const { withGradleProperties } = require('expo/config-plugins');

// Keep development and emulator builds universal. The phone APK targets ARM64.
module.exports = function withPhoneBuild(config) {
  return withGradleProperties(config, config => {
    if (process.env.TABS_PHONE_APK === '1') {
      config.modResults = config.modResults.filter(item => item.key !== 'reactNativeArchitectures');
      config.modResults.push({ type: 'property', key: 'reactNativeArchitectures', value: 'arm64-v8a' });
    }
    return config;
  });
};
