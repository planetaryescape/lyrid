import "@effect/ui-native/networking";
import "./app/NativeBootstrap";
import { NativeApp, NativeRouter } from "@effect/ui-native";
import { AppState } from "@effect/ui-native/kit";
import { Layer } from "effect";
import { RouterStack } from "effect/ui";
import { AccountSessionHostLive } from "./app/AccountSessionHost";
import { AccountApiLive } from "./account/AccountApi";
import { NativeOfflineReaderStoreLive } from "./auth/NativeOfflineReaderStore";
import { DownloadsLive } from "./downloads/Downloads";
import { AccountCleanupLive } from "./app/AccountCleanup";
import { DocumentUploadLive } from "./library/DocumentUpload";
import { AppRoot } from "./app/AppRoot";
import { AppRoute } from "./app/Routes";
import { GuestReadingHostLive, SelectGuestStory } from "./app/GuestReadingHost";
import { NativeLibraryStoreLive } from "./library/NativeLibraryStore";
import { ReadingLibraryLive } from "./library/ReadingLibrary";
import { SaveGuestText } from "./intake/AddTextCommand";
import { NativeGuestTextPreparationLive } from "./intake/NativeGuestTextPreparation";
import { ShareInboxLive } from "./intake/ShareInbox";
import { GuestLibraryCommandsLive } from "./reader/GuestLibraryCommand";
import { GuestReaderCommandsLive } from "./reader/GuestReaderCommand";
import { CheckServer, SelectServer } from "./app/ServerSelection";
import { RetrySavedServer, SavedServerHostLive } from "./app/SavedServerHost";
import { NativeSelectedServerStoreLive } from "./discovery/NativeSelectedServerStore";
import { NativeDeviceOwnerAuthenticationLive } from "./auth/NativeDeviceOwnerAuthentication";
import { NativeDiscoveryTransportLive } from "./discovery/NativeDiscoveryTransport";
import { ServerDiscoveryLive } from "./discovery/ServerDiscovery";
import { telemetryLayer } from "./telemetry/Telemetry";

const discoveryLayer = ServerDiscoveryLive.pipe(
  Layer.provide(NativeDiscoveryTransportLive),
);
const accountSessionLayer = Layer.merge(
  SelectServer.layer,
  AccountCleanupLive.pipe(
    Layer.provideMerge(DocumentUploadLive),
    Layer.provideMerge(AccountApiLive),
  ),
).pipe(
  Layer.provideMerge(AccountSessionHostLive),
  Layer.provide([
    NativeDeviceOwnerAuthenticationLive,
    NativeSelectedServerStoreLive,
    NativeOfflineReaderStoreLive,
    discoveryLayer,
  ]),
);
const savedServerLayer = RetrySavedServer.layer.pipe(
  Layer.provideMerge(SavedServerHostLive),
  Layer.provide(NativeSelectedServerStoreLive),
);
const readingLibraryLayer = ReadingLibraryLive.pipe(
  Layer.provide(NativeLibraryStoreLive),
);
const downloadsLayer = DownloadsLive.pipe(
  Layer.provide([
    accountSessionLayer,
    readingLibraryLayer,
    NativeDeviceOwnerAuthenticationLive,
    NativeSelectedServerStoreLive,
    NativeOfflineReaderStoreLive,
  ]),
);
const guestReadingLayer = Layer.mergeAll(
  SelectGuestStory.layer.pipe(Layer.provideMerge(GuestReadingHostLive)),
  GuestLibraryCommandsLive,
  GuestReaderCommandsLive,
  SaveGuestText.layer.pipe(Layer.provide(NativeGuestTextPreparationLive)),
).pipe(Layer.provideMerge(readingLibraryLayer));

NativeApp.register(
  NativeApp.mount(AppRoot, RouterStack.props(AppRoute)).pipe(
    Layer.provide(
      Layer.mergeAll(
        AppState.layerVisibility,
        telemetryLayer,
        ShareInboxLive,
        CheckServer.layer.pipe(Layer.provide(discoveryLayer)),
        accountSessionLayer,
        downloadsLayer,
        savedServerLayer,
        guestReadingLayer,
        NativeRouter.layer({
          routes: AppRoute,
          prefixes: ["lyrid-effect://"],
        }),
      ),
    ),
  ),
);
