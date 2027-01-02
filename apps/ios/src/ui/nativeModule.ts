import { TurboModuleRegistry } from "react-native";

export function nativeModule(name: string): unknown {
  try {
    return TurboModuleRegistry.get(name) ?? undefined;
  } catch {
    return undefined;
  }
}
