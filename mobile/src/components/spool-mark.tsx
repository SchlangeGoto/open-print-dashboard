import { StyleSheet, View } from "react-native";

import { useTheme } from "@/lib/theme";

interface SpoolMarkProps {
  size?: number;
  color?: string;
}

// Geometry mirrors brand/spool.svg (viewBox 0 0 256 256).
const VIEWBOX = 256;
const CENTER = 128;

const RINGS = [
  { radius: 119, strokeWidth: 10 }, // outer flange
  { radius: 63, strokeWidth: 38 }, // filament roll
  { radius: 17, strokeWidth: 14 }, // hub
] as const;

const SPOKE_ANGLES = [0, 60, 120, 180, 240, 300] as const;
const SPOKE_WIDTH = 9;
const SPOKE_INNER_RADIUS = CENTER - 106;
const SPOKE_OUTER_RADIUS = CENTER - 82;
const SPOKE_MID_RADIUS = (SPOKE_INNER_RADIUS + SPOKE_OUTER_RADIUS) / 2;
const SPOKE_LENGTH = SPOKE_OUTER_RADIUS - SPOKE_INNER_RADIUS;

/** The OpenPrintDash spool mark rendered with plain View geometry. */
export function SpoolMark({ size = 24, color }: SpoolMarkProps) {
  const theme = useTheme();
  const stroke = color ?? theme.colors.accentText;
  const scale = size / VIEWBOX;
  const spokeWidth = SPOKE_WIDTH * scale;
  const spokeLength = SPOKE_LENGTH * scale;
  const spokeMidRadius = SPOKE_MID_RADIUS * scale;

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size }}
    >
      {RINGS.map(({ radius, strokeWidth }) => {
        const outerRadius = (radius + strokeWidth / 2) * scale;
        const offset = (CENTER - radius - strokeWidth / 2) * scale;
        return (
          <View
            key={radius}
            style={[
              styles.ring,
              {
                width: outerRadius * 2,
                height: outerRadius * 2,
                borderRadius: outerRadius,
                borderWidth: strokeWidth * scale,
                borderColor: stroke,
                left: offset,
                top: offset,
              },
            ]}
          />
        );
      })}
      {SPOKE_ANGLES.map((angle) => {
        const radians = (angle * Math.PI) / 180;
        const centerX = CENTER * scale + spokeMidRadius * Math.sin(radians);
        const centerY = CENTER * scale - spokeMidRadius * Math.cos(radians);
        return (
          <View
            key={angle}
            style={[
              styles.spoke,
              {
                width: spokeWidth,
                height: spokeLength,
                left: centerX - spokeWidth / 2,
                top: centerY - spokeLength / 2,
                backgroundColor: stroke,
                transform: [{ rotate: `${angle}deg` }],
              },
            ]}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  ring: {
    position: "absolute",
  },
  spoke: {
    position: "absolute",
  },
});
