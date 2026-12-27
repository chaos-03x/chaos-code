import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg
      accessibilityLabel="Chaos"
      height={props.height}
      width={props.height}
      viewBox="0 0 100 100"
    >
      <ThemedPath
        d="M86.545 35.509A39.5 39.5 0 1 0 83.244 71.832A4.2 4.2 0 0 0 77.586 65.941A15 15 0 1 1 79.169 41.129A4.8 4.8 0 0 0 86.545 35.509Z M29.7 45.5A4 4 0 0 1 33.7 49.5V54.5A4 4 0 0 1 29.7 58.5A4 4 0 0 1 25.7 54.5V49.5A4 4 0 0 1 29.7 45.5Z M42.3 45.5A4 4 0 0 1 46.3 49.5V54.5A4 4 0 0 1 42.3 58.5A4 4 0 0 1 38.3 54.5V49.5A4 4 0 0 1 42.3 45.5Z M66.5 44.9C67.716 50.22 68.324 50.98 73.72 52.5C68.324 54.02 67.716 54.78 66.5 60.1C65.284 54.78 64.676 54.02 59.28 52.5C64.676 50.98 65.284 50.22 66.5 44.9Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
        fillRule="evenodd"
      />
    </Svg>
  );
}
