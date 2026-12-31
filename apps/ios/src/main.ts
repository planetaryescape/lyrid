import "@effect/ui-native/networking";
import "./app/NativeBootstrap";
import { NativeApp, NativeRouter } from "@effect/ui-native";
import { AppState } from "@effect/ui-native/kit";
import { Layer } from "effect";
import { RouterStack } from "effect/ui";
import { AppRoot } from "./app/AppRoot";
import { AppRoute } from "./app/Routes";
import { CheckServer } from "./app/ServerSelection";
import { NativeDiscoveryTransportLive } from "./discovery/NativeDiscoveryTransport";
import { ServerDiscoveryLive } from "./discovery/ServerDiscovery";
import { telemetryLayer } from "./telemetry/Telemetry";

NativeApp.register(
  NativeApp.mount(AppRoot, RouterStack.props(AppRoute)).pipe(
    Layer.provide(
      Layer.mergeAll(
        AppState.layerVisibility,
        telemetryLayer,
        CheckServer.layer.pipe(
          Layer.provide(ServerDiscoveryLive),
          Layer.provide(NativeDiscoveryTransportLive),
        ),
        NativeRouter.layer({
          routes: AppRoute,
          prefixes: ["lyrid-effect://"],
        }),
      ),
    ),
  ),
);
