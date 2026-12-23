import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, Text, View } from 'react-native';

import { colors } from '@/theme/tokens';

export function Wordmark({ size = 30 }: { size?: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: size * 0.05 }}>
        {[0.32, 0.64, 0.91, 0.62, 0.32].map((height, i) => (
          <View key={i} style={{
            width: size * 0.127, height: size * height, borderRadius: size,
            backgroundColor: ['#72D2FF', '#87C3FF', '#9CB5FF', '#B1A7FF', '#C698FF'][i],
          }} />
        ))}
      </View>
      <Text style={{ fontFamily: 'SpaceGrotesk', fontSize: size, letterSpacing: -1.5, color: colors.text }}>
        tabs
      </Text>
    </View>
  );
}

export function Signal({ size, listening = false }: { size: number; listening?: boolean }) {
  const phase = useRef(new Animated.Value(0)).current;
  const [reduce, setReduce] = useState(true);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (reduce) return;
    const move = (toValue: number) => Animated.timing(phase, {
      toValue, duration: listening ? 650 : 4100, easing: Easing.inOut(Easing.sin),
      useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    const loop = Animated.loop(Animated.sequence([move(1), move(0)]));
    loop.start();
    return () => { loop.stop(); phase.setValue(0); };
  }, [listening, phase, reduce]);
  return (
    <Animated.Image
      accessible={false}
      source={require('../../assets/signal.png')}
      style={{
        width: size, height: size,
        transform: [
          { scale: phase.interpolate({ inputRange: [0, 1], outputRange: [1, listening ? 1.12 : 1.035] }) },
          { rotate: phase.interpolate({ inputRange: [0, 1], outputRange: ['-2deg', '2deg'] }) },
        ],
      }}
    />
  );
}
