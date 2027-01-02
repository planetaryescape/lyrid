import { Native } from "@effect/ui-native";
import { Effect, Layer, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { Playback, Voice } from "../../playback/ListenCommands";
import { ReadingSlider } from "../../reader/appearance/ReadingSlider";
import { problem, text } from "../../ui/pieces";
import { colorPair } from "../../ui/theme";
import { type } from "../../ui/type";
import { cell, infoCell, inputCell, pressCell, section } from "./rows";
import { curateVoices } from "./voiceCuration";

const sampleId = "voice-sample";
const sample =
  "At six, the train pulled out of Johannesburg. ‘Did we leave the window open?’ she asked. He smiled, then turned back to the rain.";
const stepsPerRate = 20;

const Opening = Schema.Union([
  Schema.TaggedStruct("DeviceVoices", {}),
  Schema.TaggedStruct("AccountVoice", {}),
]);

const Message = Schema.Union([
  Schema.TaggedStruct("Open", { page: Opening }),
  Schema.TaggedStruct("Opened", {
    playback: Playback,
    voices: Schema.Array(Voice),
  }),
  Schema.TaggedStruct("Changed", { playback: Playback }),
  Schema.TaggedStruct("Unavailable", {}),
  Schema.TaggedStruct("SelectRate", { rate: Schema.Finite }),
  Schema.TaggedStruct("SelectVoice", { voice: Schema.String }),
  Schema.TaggedStruct("SearchChanged", { value: Schema.String }),
  Schema.TaggedStruct("Preview", {}),
  Schema.TaggedStruct("StopPreview", {}),
]);

interface NarratorModule {
  readonly send: (
    request: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
  readonly watch: (revision: number) => Promise<unknown>;
  readonly voices: () => Promise<unknown>;
}

function isNarratorModule(value: unknown): value is NarratorModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "send" in value &&
    typeof value.send === "function" &&
    "watch" in value &&
    typeof value.watch === "function" &&
    "voices" in value &&
    typeof value.voices === "function"
  );
}

const narrator = Effect.gen(function* () {
  const device = yield* Native.Device;
  const native: unknown =
    device.os === "ios" ? device.module("LyridNarrator") : undefined;
  const call = <A>(
    run: (module: NarratorModule) => Promise<unknown>,
    result: Schema.ConstraintDecoder<A>,
  ) =>
    Effect.suspend(() =>
      isNarratorModule(native)
        ? Effect.tryPromise({
            try: () => run(native),
            catch: () => "unavailable",
          }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(result)),
            Effect.mapError(() => "unavailable"),
          )
        : Effect.fail("unavailable"),
    );
  return {
    send: (request: Readonly<Record<string, unknown>>) =>
      call((module) => module.send(request), Playback),
    watch: (revision: number) =>
      call((module) => module.watch(revision), Playback),
    voices: call((module) => module.voices(), Schema.Array(Voice)),
  };
});

const unavailable = () => ({ _tag: "Unavailable" as const });
const changed = (playback: typeof Playback.Type) => ({
  _tag: "Changed" as const,
  playback,
});

class OpenVoices extends Command.Service<OpenVoices>()("DeviceVoice.open", {
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      narrator,
      (speech) => () =>
        Effect.all({
          playback: speech.watch(-1),
          voices: speech.voices,
        }).pipe(
          Effect.match({
            onSuccess: (found) => ({ _tag: "Opened" as const, ...found }),
            onFailure: unavailable,
          }),
        ),
    ),
  );
}

class SetVoice extends Command.Service<SetVoice>()("DeviceVoice.set", {
  args: {
    action: Schema.Literals(["rate", "voice", "clear"]),
    rate: Schema.Finite,
    voice: Schema.String,
  },
  success: Message,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      narrator,
      (speech) => (request) =>
        speech
          .send(request)
          .pipe(Effect.match({ onSuccess: changed, onFailure: unavailable })),
    ),
  );
}

class PlaySample extends Command.Service<PlaySample>()("DeviceVoice.sample", {
  success: Message,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      narrator,
      (speech) => () =>
        speech
          .send({
            action: "load",
            articleId: sampleId,
            title: "Voice sample",
            source: "",
            paragraphs: [sample],
          })
          .pipe(
            Effect.andThen(
              speech.send({ action: "seek", index: 0, play: true }),
            ),
            Effect.match({ onSuccess: changed, onFailure: unavailable }),
          ),
    ),
  );
}

class WatchSample extends Command.Service<WatchSample>()("DeviceVoice.watch", {
  args: { revision: Schema.Finite },
  success: Message,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      narrator,
      (speech) =>
        ({ revision }) =>
          speech
            .watch(revision)
            .pipe(Effect.match({ onSuccess: changed, onFailure: unavailable })),
    ),
  );
}

const rateName = (rate: number) => `${Number(rate.toFixed(2))}×`;

const VoiceView = Native.component({
  name: "VoiceControls",
  props: Schema.Struct({
    choosing: Schema.Boolean,
    account: Schema.NullOr(Schema.String),
  }),
  events: Opening,
  model: Schema.Struct({
    playback: Schema.NullOr(Playback),
    voices: Schema.Array(Voice),
    search: Schema.String,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({ playback: null, voices: [], search: "" }).run(OpenVoices.make({})),
  update: {
    Open: ($, { page }) => $.emit(page),
    Opened: ($, { playback, voices }) => $.evolve({ playback, voices }),
    Changed: ($, { playback }) => {
      const next = $.evolve({ playback });
      if (playback.articleId !== sampleId) return next;
      if (playback.playing) {
        return next.run(WatchSample.make({ revision: playback.revision }));
      }
      return next.run(
        SetVoice.make({ action: "clear", rate: playback.rate, voice: "" }),
      );
    },
    Unavailable: ($) => $.evolve({ playback: null }),
    SelectRate: ($, { rate }) =>
      $.run(SetVoice.make({ action: "rate", rate, voice: "" })),
    SelectVoice: ($, { voice }) =>
      $.run(SetVoice.make({ action: "voice", rate: 1, voice })),
    SearchChanged: ($, { value }) => $.evolve({ search: value }),
    Preview: ($) => $.run(PlaySample.make({})),
    StopPreview: ($) =>
      $.run(SetVoice.make({ action: "clear", rate: 1, voice: "" })),
  },
  view: (h, { playback, voices, search }) => {
    const { choosing, account } = h.props;
    const sampling = playback?.articleId === sampleId;
    const chosen = voices.find((item) => item.id === playback?.voice);
    const unavailable =
      playback !== null && playback.voice !== "" && chosen === undefined;
    if (choosing) {
      const automatic = {
        id: "",
        name: "Automatic",
        detail: "Best installed voice for the text",
      };
      const needle = search.trim().toLowerCase();
      const showAutomatic =
        needle.length === 0 ||
        `${automatic.name} ${automatic.detail}`.toLowerCase().includes(needle);
      const rows = [
        ...(showAutomatic ? [automatic] : []),
        ...curateVoices(voices, search),
      ];
      return h.view.style({ gap: 22 }).children(
        section(h, { id: "find-voice" }, [
          inputCell(h, {
            label: "Find a voice",
            placeholder: "Find a voice",
            value: search,
            editable: true,
            onInput: (value) => ({ _tag: "SearchChanged", value }),
          }),
        ]),
        section(
          h,
          { id: "device-voices" },
          rows.length === 0
            ? [
                cell(h).children(
                  text(h, "No matching voices.", type.subheadline),
                ),
              ]
            : rows.map((item) => {
                const selected = item.id === (chosen?.id ?? "");
                return pressCell(h, {
                  id: `device-voice-${item.id}`,
                  title: item.name,
                  detail: item.detail,
                  symbol: selected ? "checkmark.circle.fill" : "circle",
                  selected,
                  onPress: { _tag: "SelectVoice", voice: item.id },
                });
              }),
        ),
      );
    }
    return h.view.style({ gap: 22 }).children(
      section(
        h,
        {
          id: "device-voice",
          header: "Listen",
          footer:
            "Device voices work offline. An account voice sends text to your chosen service. Listening and preparing text can use provider credit.",
        },
        [
          playback !== null &&
            h.view
              .style({
                minHeight: 52,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              })
              .children(
                text(h, `Speed, ${rateName(playback.rate)}`, type.body),
                ReadingSlider(h)
                  .prop("testID", "voice-speed")
                  .props({
                    value: Math.round(playback.rate * stepsPerRate),
                    minimum: 0.5 * stepsPerRate,
                    maximum: 2 * stepsPerRate,
                    label: "Speed",
                    valueText: rateName(playback.rate),
                    tint: colorPair("track"),
                  })
                  .on("change", ({ value }) => ({
                    _tag: "SelectRate",
                    rate: value / stepsPerRate,
                  }))
                  .style({ width: 190, height: 44 }),
              ),
          playback !== null &&
            pressCell(h, {
              id: "device-voice",
              title: "Device voice",
              value: unavailable
                ? "Voice unavailable"
                : (chosen?.name ?? "Automatic"),
              chevron: true,
              onPress: { _tag: "Open", page: { _tag: "DeviceVoices" } },
            }),
          playback !== null &&
            pressCell(h, {
              id: "preview",
              title: sampling ? "Stop preview" : "Preview device voice",
              symbol: "speaker.wave.2",
              disabled: !sampling && playback.articleId !== "",
              onPress: sampling ? { _tag: "StopPreview" } : { _tag: "Preview" },
            }),
          account !== null &&
            pressCell(h, {
              id: "voice",
              title: "Account voice",
              value: account,
              chevron: true,
              onPress: { _tag: "Open", page: { _tag: "AccountVoice" } },
            }),
        ],
      ),
      sampling &&
        playback !== null &&
        playback.problem !== "" &&
        problem(h, playback.problem),
    );
  },
});

export const VoiceControls = Component.provide(
  VoiceView,
  Layer.mergeAll(
    OpenVoices.layer,
    SetVoice.layer,
    PlaySample.layer,
    WatchSample.layer,
  ),
);
