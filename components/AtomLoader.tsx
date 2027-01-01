import React, { useEffect, useRef } from 'react';
import { View, StyleSheet, Animated, Easing, Platform } from 'react-native';
import { Colors } from '../constants/Colors';

interface AtomLoaderProps {
  size?: number;
  color?: string;
  duration?: number;
}

export default function AtomLoader({
  size = 60,
  color = Colors.primary,
  duration = 1500,
}: AtomLoaderProps) {
  const spin = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const spinLoop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== 'web',
      })
    );

    const pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: duration / 2,
          useNativeDriver: Platform.OS !== 'web',
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: duration / 2,
          useNativeDriver: Platform.OS !== 'web',
        }),
      ])
    );

    spinLoop.start();
    pulseLoop.start();

    return () => {
      spinLoop.stop();
      pulseLoop.stop();
    };
  }, [spin, pulse, duration]);

  const rotation = spin.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  const nucleusScale = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.85, 1.15],
  });

  const center = size / 2;
  const nucleusSize = size * 0.26;
  const electronSize = size * 0.16;
  const orbitRadius = size * 0.35;

  const electrons = [0, 120, 240].map((deg) => {
    const rad = (deg * Math.PI) / 180;
    return {
      key: deg,
      left: center + orbitRadius * Math.cos(rad) - electronSize / 2,
      top: center + orbitRadius * Math.sin(rad) - electronSize / 2,
    };
  });

  return (
    <View style={[styles.container, { width: size, height: size }]}>
      {/* Orbiting electrons */}
      <Animated.View
        style={[
          styles.orbitLayer,
          { width: size, height: size, transform: [{ rotate: rotation }] },
        ]}
      >
        {electrons.map((e) => (
          <View
            key={e.key}
            style={[
              styles.electron,
              {
                width: electronSize,
                height: electronSize,
                borderRadius: electronSize / 2,
                backgroundColor: color,
                left: e.left,
                top: e.top,
              },
            ]}
          />
        ))}
      </Animated.View>

      {/* Nucleus */}
      <Animated.View
        style={[
          styles.nucleus,
          {
            width: nucleusSize,
            height: nucleusSize,
            borderRadius: nucleusSize / 2,
            backgroundColor: color,
            left: center - nucleusSize / 2,
            top: center - nucleusSize / 2,
            transform: [{ scale: nucleusScale }],
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  orbitLayer: {
    position: 'absolute',
    left: 0,
    top: 0,
  },
  electron: {
    position: 'absolute',
    ...(Platform.OS === 'web'
      ? { boxShadow: '0px 1px 3px rgba(0,0,0,0.3)' }
      : { elevation: 4 }),
  },
  nucleus: {
    position: 'absolute',
    ...(Platform.OS === 'web'
      ? { boxShadow: '0px 1px 4px rgba(0,0,0,0.35)' }
      : { elevation: 6 }),
  },
});
