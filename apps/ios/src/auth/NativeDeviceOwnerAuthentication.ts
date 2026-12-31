import { Native } from "@effect/ui-native";
import { Effect, Layer, Match, Option, Schema } from "effect";
import { OfflineUnlockRejected } from "./AuthModels";
import { DeviceOwnerAuthentication } from "./AuthSession";

/** React Native native module name registered by the EffectHost iOS target. */
export const NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME =
  "LyridDeviceOwnerAuthentication";

interface NativeDeviceOwnerAuthModule {
  readonly evaluatePolicy: (
    requestId: string,
    policy: string,
    localizedReason: string,
  ) => Promise<unknown>;
  readonly cancelRequest: (requestId: string) => void;
}

function isNativeDeviceOwnerAuthModule(
  value: unknown,
): value is NativeDeviceOwnerAuthModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "evaluatePolicy" in value &&
    typeof value.evaluatePolicy === "function" &&
    "cancelRequest" in value &&
    typeof value.cancelRequest === "function"
  );
}

const decodeNativeReply = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("approved"),
    }),
    Schema.Struct({
      kind: Schema.Literal("rejected"),
      reason: Schema.Literals([
        "unavailable",
        "cancelled",
        "failed",
        "in_progress",
      ]),
    }),
  ]),
);

let nextRequestId = 0;

/**
 * Native iOS `DeviceOwnerAuthentication` Layer backed by
 * `LyridDeviceOwnerAuthentication` (`LAContext.evaluatePolicy(.deviceOwnerAuthentication)`).
 *
 * Fails closed with `OfflineUnlockRejected({ reason: "unavailable" })` when
 * running outside iOS or when the native module is absent. Cancels active
 * native evaluations on caller interruption or layer teardown and ignores any
 * late native success.
 */
export const NativeDeviceOwnerAuthenticationLive: Layer.Layer<DeviceOwnerAuthentication> =
  Layer.effect(
    DeviceOwnerAuthentication,
    Effect.gen(function* () {
      const device = yield* Native.Device;
      const native: unknown =
        device.os === "ios"
          ? device.module(NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME)
          : undefined;

      if (!isNativeDeviceOwnerAuthModule(native)) {
        return DeviceOwnerAuthentication.of({
          evaluatePolicy: Effect.fn("DeviceOwnerAuthentication.evaluatePolicy")(
            function* () {
              return yield* new OfflineUnlockRejected({
                reason: "unavailable",
              });
            },
          ),
        });
      }

      const pending = new Set<() => void>();
      let closed = false;

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed = true;
          for (const cancel of Array.from(pending)) {
            cancel();
          }
        }),
      );

      return DeviceOwnerAuthentication.of({
        evaluatePolicy: Effect.fn("DeviceOwnerAuthentication.evaluatePolicy")(
          function* (request) {
            if (closed) {
              return yield* new OfflineUnlockRejected({
                reason: "unavailable",
              });
            }

            return yield* Effect.callback<boolean, OfflineUnlockRejected>(
              (resume) => {
                const requestId = `device-owner-${++nextRequestId}`;
                let settled = false;

                const finish = (
                  result: Effect.Effect<boolean, OfflineUnlockRejected>,
                ) => {
                  if (settled) return;
                  settled = true;
                  pending.delete(onScopeClose);
                  resume(result);
                };

                const reject = (reason: OfflineUnlockRejected["reason"]) => {
                  finish(Effect.fail(new OfflineUnlockRejected({ reason })));
                };

                const cancel = (notifyCaller: boolean) => {
                  if (settled) return;
                  settled = true;
                  pending.delete(onScopeClose);
                  try {
                    native.cancelRequest(requestId);
                  } catch {
                    // Best-effort cancellation during interruption or teardown.
                  }
                  if (notifyCaller) {
                    resume(
                      Effect.fail(
                        new OfflineUnlockRejected({ reason: "cancelled" }),
                      ),
                    );
                  }
                };

                const onScopeClose = () => cancel(true);
                pending.add(onScopeClose);

                try {
                  native
                    .evaluatePolicy(
                      requestId,
                      request.policy,
                      request.localizedReason,
                    )
                    .then(
                      (raw) => {
                        if (settled) return;
                        const reply = decodeNativeReply(raw);
                        if (Option.isNone(reply)) {
                          reject("failed");
                          return;
                        }
                        Match.value(reply.value).pipe(
                          Match.when({ kind: "approved" }, () => {
                            finish(Effect.succeed(true));
                          }),
                          Match.when({ kind: "rejected" }, ({ reason }) => {
                            reject(reason);
                          }),
                          Match.exhaustive,
                        );
                      },
                      () => reject("failed"),
                    );
                } catch {
                  reject("failed");
                }

                return Effect.sync(() => cancel(false));
              },
            );
          },
        ),
      });
    }),
  );
