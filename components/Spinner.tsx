import React, { useEffect, useRef } from 'react';
import { View, StyleSheet, Animated, Platform } from 'react-native';
import { Colors } from '../constants/Colors';

interface SpinnerProps {
  size?: number;
  color?: string;
  duration?: number;
}

const SPOKES = 8;

export default function Spinner({
  size = 24,
  color = Colors.primary,
  duration = 800,
}: SpinnerProps) {
  const spin = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const step = duration / SPOKES;
    const useNative = Platform.OS !== 'web';
    const seq: Animated.CompositeAnimation[] = [];

    for (let i = 1; i <= SPOKES; i++) {
      seq.push(
        Animated.timing(spin, {
          toValue: i / SPOKES,
          duration: 1,
          useNativeDriver: useNative,
        })
      );
      seq.push(Animated.delay(step));
    }

    const loop = Animated.loop(Animated.sequence(seq));
    loop.start();
    return () => loop.stop();
  }, [spin, duration]);

  const rotation = spin.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  const barWidth = Math.max(2, size * 0.11);
  const barHeight = size * 0.3;

  return (
    <View style={[styles.container, { width: size, height: size }]}>
      <Animated.View
        style={[styles.wheel, { width: size, height: size, transform: [{ rotate: rotation }] }]}
      >
        {Array.from({ length: SPOKES }).map((_, i) => (
          <View
            key={i}
            style={[
              styles.spokeWrap,
              { width: size, height: size, transform: [{ rotate: `${i * (360 / SPOKES)}deg` }] },
            ]}
          >
            <View
              style={{
                width: barWidth,
                height: barHeight,
                marginTop: size * 0.06,
                borderRadius: barWidth / 2,
                backgroundColor: color,
                opacity: Math.max(0.15, 1 - i * 0.12),
              }}
            />
          </View>
        ))}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  wheel: {
    position: 'absolute',
    left: 0,
    top: 0,
  },
  spokeWrap: {
    position: 'absolute',
    left: 0,
    top: 0,
    alignItems: 'center',
  },
});
