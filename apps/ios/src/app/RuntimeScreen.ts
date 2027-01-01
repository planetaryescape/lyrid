import { Native } from "@effect/ui-native";
import { AppState, Button, SafeArea } from "@effect/ui-native/kit";
import { Effect, Metric, Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { AppRoute } from "./Routes";

const PAPER_INK = "#252b22";

const State = Schema.Literals(["active", "inactive", "background", "unknown"]);
const Message = UiSchema.TaggedEnum({
  Check: {},
  Checked: { state: State },
  StateChanged: { state: State },
  OpenBuild: {},
  OpenServer: {},
  OpenGuestLibrary: {},
});

const checks = Metric.counter("lyrid.runtime.checks");
const duration = Metric.timer("lyrid.runtime.duration", {
  boundaries: [0.1, 0.5, 1, 5, 10, 50, 100, 500],
});
const check = Effect.fnUntraced(function* () {
  const [elapsed, state] = yield* Effect.timed(AppState.get);
  yield* Metric.update(checks, 1);
  yield* Metric.update(duration, elapsed);
  yield* Effect.annotateCurrentSpan("outcome", "success");
  yield* Effect.logInfo("runtime.checked").pipe(
    Effect.annotateLogs({ outcome: "success" }),
  );
  return Message.Checked({ state });
});
const CheckRuntime = Command.make("App.checkRuntime", {}, check);

export const RuntimeScreen = Native.component({
  name: "RuntimeScreen",
  model: Schema.Struct({ checks: Schema.Int, state: State }),
  message: Message,
}).make({
  init: () => ({ checks: 0, state: "unknown" }),
  update: {
    Check: ($) => $.run(CheckRuntime.make()),
    Checked: ($, { state }) =>
      $.evolve({ checks: (count) => count + 1, state }),
    StateChanged: ($, { state }) => $.evolve({ state }),
    OpenBuild: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Build()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    OpenGuestLibrary: ($) =>
      $.run(
        Router.push(AppRoute, AppRoute.GuestLibrary()).pipe(Command.asNoop),
      ),
  },
  subscriptions: () => [
    AppState.onChange((state) => Message.StateChanged({ state })),
  ],
  view: (h, model) =>
    SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.scroll.style({ flex: 1 }).children(
          h.view
            .style({ padding: 28, gap: 24, alignItems: "flex-start" })
            .children(
              h.text
                .style({ color: "#5e6659", fontSize: 14 })
                .children("LYRID EFFECT · DEVELOPMENT"),
              h.text
                .prop("accessibilityRole", "header")
                .style({ color: PAPER_INK, fontSize: 36 })
                .children("A new reading desk."),
              h.text
                .style({ color: "#5e6659", fontSize: 18, lineHeight: 27 })
                .children(
                  "An independent Effect UI build. Your Swift app and its library remain untouched.",
                ),
              h.text
                .style({ color: PAPER_INK, fontSize: 20 })
                .children("Runtime checkpoint"),
              h.text
                .style({ color: PAPER_INK })
                .children(`Checks: ${model.checks}`),
              h.text
                .style({ color: PAPER_INK })
                .children(`App state: ${model.state}`),
              Button(h, {
                props: {
                  label: "Check runtime",
                  symbol: "checkmark.circle",
                  tint: PAPER_INK,
                },
                onActivate: Message.Check(),
              }).prop("testID", "check-runtime"),
              Button(h, {
                props: {
                  label: "Build information",
                  bezel: "plain",
                  tint: PAPER_INK,
                },
                onActivate: Message.OpenBuild(),
              }).prop("testID", "open-build"),
              Button(h, {
                props: {
                  label: "Choose a server",
                  bezel: "plain",
                  tint: PAPER_INK,
                },
                onActivate: Message.OpenServer(),
              }).prop("testID", "open-server"),
              Button(h, {
                props: {
                  label: "Downloads",
                  bezel: "plain",
                  tint: PAPER_INK,
                },
                onActivate: Message.OpenGuestLibrary(),
              }).prop("testID", "open-guest-library"),
            ),
        ),
      ),
});
