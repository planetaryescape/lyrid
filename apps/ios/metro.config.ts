import { resolve } from "node:path";
import { NativeMetro } from "@effect/ui-native/node";
import { getDefaultConfig, mergeConfig } from "@react-native/metro-config";

const projectRoot = import.meta.dirname;
const workspaceRoot = resolve(projectRoot, "../..");

export default NativeMetro.withEffectUi(
  mergeConfig(getDefaultConfig(projectRoot), {
    watchFolders: [workspaceRoot],
    resolver: {
      nodeModulesPaths: [
        resolve(projectRoot, "node_modules"),
        resolve(workspaceRoot, "node_modules"),
      ],
    },
  }),
  { platforms: ["ios"] },
);
