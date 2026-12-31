import { NativeApp, NativeRouter } from "@effect/ui-native";
import { AppState } from "@effect/ui-native/kit";
import { Layer } from "effect";
import { RouterStack } from "effect/ui";
import { AppRoot } from "./app/AppRoot";
import { AppRoute } from "./app/Routes";
import { telemetryLayer } from "./telemetry/Telemetry";

NativeApp.register(
  NativeApp.mount(AppRoot, RouterStack.props(AppRoute)).pipe(
    Layer.provide(
      Layer.mergeAll(
        AppState.layerVisibility,
        telemetryLayer,
        NativeRouter.layer({
          routes: AppRoute,
          prefixes: ["lyrid-effect://"],
        }),
      ),
    ),
  ),
);
