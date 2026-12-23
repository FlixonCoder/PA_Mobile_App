import { ActivityIndicator, StyleSheet, View } from 'react-native';

export default function IndexRoute() {
  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color="#60A5FA" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#070913',
  },
});
